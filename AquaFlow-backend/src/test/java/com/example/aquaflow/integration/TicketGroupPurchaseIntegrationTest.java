package com.example.aquaflow.integration;

import com.example.aquaflow.mapper.GrossProfitMapper;
import com.example.aquaflow.support.AbstractIntegrationTest;
import java.math.BigDecimal;
import java.time.LocalDateTime;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import static org.junit.jupiter.api.Assertions.*;

@TestPropertySource(properties = {"app.payment.test-mode=true", "aquaflow.barrel.independent-rights-enabled=true"})
class TicketGroupPurchaseIntegrationTest extends AbstractIntegrationTest {
    @Autowired GrossProfitMapper profit;
    long station, customer, a, b;
    String mgr, cus, group;

    @BeforeEach void setupGroup() {
        station = createStation("混款站");
        mgr = staffToken(createStaff("站长", "STATION_MANAGER", station, 1), "STATION_MANAGER", station);
        customer = createCustomer("顾客", "mixed-ticket-customer");
        cus = customerToken(customer);
        a = createProduct("甲款", 1, "23", "30", 0, "0");
        b = createProduct("乙款", 1, "27", "40", 0, "0");
        for (long p : new long[]{a, b}) {
            createInventory(station, p, 40);
            createBarrelLot("MIX-" + p, customer, station, p, "40", 1, 1);
            createBarrelAsset(customer, station, p, 1, "40");
        }
        var response = put("/api/manager/catalog/promotion-groups", mgr,
                """
                {"name":"两款任选","members":[{"productId":%d,"promotionTiers":[{"minQty":10,"unitPrice":16},{"minQty":20,"unitPrice":14}]},
                {"productId":%d,"promotionTiers":[{"minQty":10,"unitPrice":19},{"minQty":20,"unitPrice":17}]}]}
                """.formatted(a,b));
        assertTrue(response.isSuccess(), response.toString());
        group = response.data().path("id").asText();
    }

    String body(int first, int second, String key, int paidA, int paidB) {
        return """
            {"stationId":%d,"groupId":"%s","items":[{"productId":%d,"quantity":%d},{"productId":%d,"quantity":%d}],
            "paymentMethod":2,"idempotencyKey":"%s","expectedAmount":%d,
            "expectedItems":[{"productId":%d,"quantity":%d,"unitPrice":%d},{"productId":%d,"quantity":%d,"unitPrice":%d}]}
            """.formatted(station,group,a,first,b,second,key,first*paidA+second*paidB,a,first,paidA,b,second,paidB);
    }
    void money(int value, String sql, Object... args) {
        assertEquals(0, BigDecimal.valueOf(value).compareTo(decimalOf(sql,args)), sql);
    }
    void revenue(long product, int expected) {
        var rows = profit.ticketPurchaseRevenueByProduct(station, LocalDateTime.now().minusDays(1), LocalDateTime.now().plusDays(1), true);
        var row = rows.stream().filter(r -> ((Number)r.get("productId")).longValue()==product).findFirst().orElseThrow();
        assertEquals(0, BigDecimal.valueOf(expected).compareTo((BigDecimal)row.get("ticketRevenue")));
    }

    @Test void mixedReceiptCreditsEachProductOnceAndExitsAtLinePrices() {
        String body = body(6,4,"mixed-original",16,19);
        var created = post("/api/tickets/group-purchase",cus,body);
        assertTrue(created.isSuccess(),created.toString());
        long payment = created.data().path("paymentId").asLong();
        assertEquals(2,created.data().path("items").size());
        money(172,"select amount from payment_record where id=?",payment);
        for (String url : new String[]{"/api/payments?limit=200", "/api/payments/customer/"+customer+"?stationId="+station}) {
            var rows = get(url,mgr).data();
            assertEquals(2,rows.get(0).path("ticketGroupItems").size());
        }
        var pending = get("/api/payments/pending?pageSize=50",mgr).data().path("items").get(0);
        assertEquals(2,pending.path("ticketGroupItems").size());
        assertEquals(4,pending.path("ticketGroupItems").get(1).path("quantity").asInt());
        assertEquals(0,intOf("select count(*) from ticket_lot where payment_record_id=?",payment));
        assertTrue(put("/api/manager/catalog/promotion-groups/"+group+"/end",mgr,null).isSuccess());
        assertEquals(payment,post("/api/tickets/group-purchase",cus,body).data().path("paymentId").asLong());
        assertFalse(post("/api/tickets/group-purchase",cus,body(4,6,"mixed-original",16,19)).isSuccess());
        assertEquals(group,get("/api/tickets/purchase-result?idempotencyKey=mixed-original",cus).data().path("groupId").asText());
        var confirmed = put("/api/payments/"+payment+"/confirm",mgr,null);
        assertTrue(confirmed.isSuccess(),confirmed.toString());
        assertFalse(put("/api/payments/"+payment+"/confirm",mgr,null).isSuccess());
        money(96,"select right_amount from ticket_account where customer_id=? and product_id=?",customer,a);
        money(76,"select right_amount from ticket_account where customer_id=? and product_id=?",customer,b);
        revenue(a,96); revenue(b,76);
        var consume = post("/api/tickets/consume",mgr,"{\"customerId\":"+customer+",\"productId\":"+a+",\"quantity\":6,\"idempotencyKey\":\"used-all-a\"}");
        assertTrue(consume.isSuccess(),consume.toString());
        String exit = "{\"scope\":\"WATER\",\"expectedTicketQty\":4,\"expectedTicketAmount\":76,\"idempotencyKey\":\"mixed-return\"}";
        var refund = put("/api/payments/"+payment+"/refund",mgr,exit);
        assertTrue(refund.isSuccess(),refund.toString());
        assertTrue(put("/api/payments/"+payment+"/refund",mgr,exit).isSuccess());
        money(76,"select sum(amount) from ticket_exit_refund where original_payment_id=?",payment);
        revenue(a,96); revenue(b,0);
        assertEquals(0,intOf("select sum(remain_qty) from ticket_lot where payment_record_id=?",payment));
    }

    @Test void thresholdsAndQuotedPricesAreVerifiedBeforeCharging() {
        assertFalse(post("/api/tickets/group-quote",cus,body(5,4,"below",16,19)).isSuccess());
        for (int n : new int[]{10,19,20,21}) {
            var quote = post("/api/tickets/group-quote",cus,body(6,n-6,"tier",16,19));
            assertTrue(quote.isSuccess(),quote.toString());
            assertEquals(n<20?10:20,quote.data().path("minQty").asInt());
            assertEquals(6*(n<20?16:14)+(n-6)*(n<20?19:17),quote.data().path("amount").asInt());
        }
        assertFalse(post("/api/tickets/group-purchase",cus,body(5,5,"swapped",19,16)).isSuccess());
        assertFalse(post("/api/tickets/group-purchase",cus,body(6,4,"wrong-group",16,19).replace(group,"missing")).isSuccess());
        String other=customerToken(createCustomer("无桶客户","other-mix"));
        assertFalse(post("/api/tickets/group-purchase",other,body(6,4,"no-rights",16,19)).isSuccess());
        assertEquals(0,intOf("select count(*) from payment_record"));
    }

    @Test void simulatedReceiptAndItsRetryIssueExactlyOneBatchPerProduct() {
        String request = body(6,4,"mixed-simulation",16,19).replace("\"paymentMethod\":2","\"paymentMethod\":1");
        var paid = post("/api/tickets/group-purchase",cus,request);
        assertTrue(paid.isSuccess(),paid.toString());
        assertEquals(2,paid.data().path("status").asInt());
        assertTrue(paid.data().path("simulated").asBoolean());
        long payment = paid.data().path("paymentId").asLong();
        assertEquals(payment,post("/api/tickets/group-purchase",cus,request).data().path("paymentId").asLong());
        assertEquals(2,intOf("select count(*) from ticket_lot where payment_record_id=?",payment));
        assertEquals(10,intOf("select sum(remain_qty) from ticket_lot where payment_record_id=?",payment));
    }
}
