package com.example.aquaflow.integration;

import com.example.aquaflow.support.AbstractIntegrationTest;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import static org.junit.jupiter.api.Assertions.*;

class MixedProductPromotionIntegrationTest extends AbstractIntegrationTest {
    String groups = "/api/manager/catalog/promotion-groups";
    String manager(long station) {
        return staffToken(createStaff("站长","STATION_MANAGER",station,1),"STATION_MANAGER",station);
    }
    String member(long product, int p10, int p20) {
        return "{\"productId\":" + product + ",\"promotionTiers\":[{\"minQty\":10,\"unitPrice\":" + p10
                + "},{\"minQty\":20,\"unitPrice\":" + p20 + "}]}";
    }
    String activity(String left, String right) {
        return "{\"name\":\"精选水\",\"members\":[" + left + "," + right + "]}";
    }
    String line(long product, int qty) {
        return "{\"productId\":" + product + ",\"quantity\":" + qty + "}";
    }
    String cart(long station, long address, String... items) {
        return "{\"stationId\":"+station+",\"addressId\":"+address+",\"paymentMethod\":1,\"idempotencyKey\":\"group-mixed-order\",\"items\":["+String.join(",",items)+"]}";
    }
    void quoted(String body, String token, String expected) {
        var quote=post("/api/payments/quote",token,body);
        assertTrue(quote.isSuccess(),quote.toString());
        assertEquals(0,new BigDecimal(expected).compareTo(quote.data().path("waterAmount").decimalValue()));
    }
    @Test void groupedItemsChooseOneThresholdButKeepIndividualPricesAndOriginalOrderSnapshot() {
        long station=createStation("混款站"), other=createStation("另一站");
        String admin=manager(station), adminOther=manager(other);
        long a=createProduct("一次性甲",2,"20","0",0,"0"), b=createProduct("一次性乙",2,"30","0",0,"0"), c=createProduct("其他商品",2,"40","0",0,"0");
        long customer=createCustomer("顾客","mix-order"), address=createAddress(customer,"混款测试");
        String auth=customerToken(customer);
        for (long product : new long[]{a,b,c}) {createInventory(station,product,100);createInventory(other,product,100);}
        assertTrue(put("/api/manager/catalog/"+a,admin,"{\"promotionTiers\":[{\"minQty\":2,\"unitPrice\":19}]}").isSuccess());
        String payload=activity(member(a,18,16),member(b,26,24));
        var made=put(groups,admin,payload);assertTrue(made.isSuccess(),made.toString());
        String id=made.data().path("id").asText();assertEquals(2,made.data().path("category").asInt());
        assertFalse(put(groups,admin,payload).isSuccess());
        assertFalse(put(groups,adminOther,payload.replace("{\"name\"","{\"id\":\""+id+"\",\"name\"")).isSuccess());
        assertTrue(get(groups,adminOther).data().isEmpty());
        assertEquals(id,get("/api/products/"+a+"?stationId="+station,auth).data().path("promotionGroupId").asText());
        assertFalse(put("/api/manager/catalog/"+a,admin,"{\"promotionTiers\":[]}").isSuccess());
        quoted(cart(station,address,line(a,4),line(b,5),line(c,2)),auth,"310");
        quoted(cart(station,address,line(a,4),line(b,6),line(c,2)),auth,"308");
        quoted(cart(station,address,line(a,10),line(b,9)),auth,"414");
        quoted(cart(station,address,line(a,11),line(b,9)),auth,"392");
        String order=cart(station,address,line(a,12),line(b,9));
        quoted(order,auth,"408");
        var madeOrder=post("/api/orders/create",auth,order);assertTrue(madeOrder.isSuccess(),madeOrder.toString());
        long orderId=madeOrder.data().path("orderId").asLong();
        assertEquals(new BigDecimal("408.00"),decimalOf("select water_amount from orders where id=?",orderId));
        assertEquals(new BigDecimal("16.00"),decimalOf("select price from order_item where order_id=? and product_id=?",orderId,a));
        assertEquals(new BigDecimal("24.00"),decimalOf("select price from order_item where order_id=? and product_id=?",orderId,b));
        quoted(cart(other,address,line(a,12),line(b,9)),auth,"510");
        assertTrue(put("/api/manager/catalog/"+b,admin,"{\"enabled\":0}").isSuccess());
        quoted(cart(station,address,line(a,4),line(b,6)),auth,"80");
        assertTrue(put(groups+"/"+id+"/end",admin,"{}").isSuccess());
        quoted(cart(station,address,line(a,4)),auth,"76");
        assertEquals(new BigDecimal("408.00"),decimalOf("select water_amount from orders where id=?",orderId));
        assertEquals(orderId, post("/api/orders/create",auth,order).data().path("orderId").asLong());
    }
    @Test void separateGroupsDoNotPoolAndRejectedMembershipEditPreservesBothGroups() {
        long station=createStation("两项活动站"), customer=createCustomer("顾客","two-promotion-groups");
        String admin=manager(station), auth=customerToken(customer);
        long a=createProduct("甲",2,"20","0",0,"0"), b=createProduct("乙",2,"20","0",0,"0");
        long c=createProduct("丙",2,"20","0",0,"0"), d=createProduct("丁",2,"20","0",0,"0");
        long address=createAddress(customer,"地址");
        for(long product:new long[]{a,b,c,d})createInventory(station,product,40);
        jdbc.update("update product set max_per_order=8 where id in (?,?)",a,b);
        assertFalse(put(groups,admin,activity(member(a,18,16),member(b,18,16))).isSuccess());
        jdbc.update("update product set max_per_order=12 where id=?",b);
        String ab=activity(member(a,18,16),member(b,18,16)), cd=activity(member(c,17,15),member(d,17,15));
        var first=put(groups,admin,ab);
        assertTrue(first.isSuccess()); assertTrue(put(groups,admin,cd).isSuccess());
        String id=first.data().path("id").asText();
        String conflict=activity(member(a,18,16),member(c,18,16)).replace("{\"name\"","{\"id\":\""+id+"\",\"name\"");
        assertFalse(put(groups,admin,conflict).isSuccess());
        assertEquals(2,get(groups,admin).data().size());
        quoted(cart(station,address,line(a,6),line(c,5)),auth,"220");
        quoted(cart(station,address,line(a,6),line(b,4),line(c,5),line(d,5)),auth,"350");
    }
    @Test void groupedTicketTermsNeverDiscountTheCashWaterOrderAndTypesCannotMix() {
        long station=createStation("水票混款站"), customer=createCustomer("买水顾客","mix-ticket-role");
        long a=createProduct("循环甲",1,"20","30",0,"0"), b=createProduct("循环乙",1,"30","30",0,"0"), c=createProduct("一次性",2,"20","0",0,"0");
        long address=createAddress(customer,"地址");String admin=manager(station), auth=customerToken(customer);
        for(long product:new long[]{a,b,c})createInventory(station,product,30);
        assertFalse(put(groups,admin,activity(member(a,18,16),member(c,18,16))).isSuccess());
        assertFalse(put(groups,admin,activity(member(a,18,16),member(a,18,16))).isSuccess());
        assertFalse(put(groups,admin,activity(member(a,18,16),member(b,26,24).replace("20,","21,"))).isSuccess());
        assertFalse(put(groups,admin,activity(member(a,18,16),member(b,26,24)).replace("20,","5001,")).isSuccess());
        var made=put(groups,admin,activity(member(a,18,16),member(b,26,24)));assertTrue(made.isSuccess(),made.toString());
        assertEquals(1,made.data().path("category").asInt());
        quoted(cart(station,address,line(a,4),line(b,6)),auth,"260");
        var row=get("/api/products/"+a+"?stationId="+station,auth).data();
        assertEquals(made.data().path("id").asText(),row.path("promotionGroupId").asText());
        assertEquals(0,new BigDecimal("20").compareTo(row.path("effectivePrice").decimalValue()));
    }
}
