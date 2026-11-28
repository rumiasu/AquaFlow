package com.example.aquaflow.integration;

import org.junit.jupiter.api.Test;
import org.springframework.test.context.TestPropertySource;
import static org.junit.jupiter.api.Assertions.*;

@TestPropertySource(properties={"aquaflow.barrel.independent-rights-enabled=true","aquaflow.barrel.maintenance-enabled=false","app.payment.test-mode=true"})
class CustomerPendingReturnsIntegrationTest extends CustomerConfirmationFlowFixture {
    @Test void managerRemindersFollowApprovalConfirmationAndActualHandover() {
        seed(); deliver(paidOrder()); long id=request("STORE");
        assertManagerStages(1, 0, 0);
        assertQueue("REVIEW", id);
        assertEquals(0, put("/api/barrels/records/"+id+"/approve", mgr, "{\"pickupFee\":0}").code());
        assertManagerStages(0, 1, 0);
        assertQueue("HANDOVER", id);
        assertEquals(0, status(id, 2).code());
        assertManagerStages(0, 0, 1);
        assertEquals(0, status(id, 3).code());
        assertManagerStages(0, 0, 0);
    }

    private void assertManagerStages(int review, int handover, int refund) {
        var summary = get("/api/manager/pending-summary", mgr);
        assertTrue(summary.isSuccess(), summary.toString());
        var expected = java.util.Map.of("barrelReturn", review, "returnHandover", handover, "returnRefund", refund);
        var seen = new java.util.HashSet<String>();
        for (var item : summary.data().path("items")) {
            String key = item.path("key").asText();
            if (expected.containsKey(key)) {
                assertEquals(expected.get(key).intValue(), item.path("count").asInt(-1), key);
                seen.add(key);
            }
        }
        assertEquals(expected.keySet(), seen);
    }

    private void assertQueue(String scope, long id) {
        var page = get("/api/manager/business-waiting/returns?scope=" + scope, mgr);
        assertTrue(page.isSuccess(), page.toString());
        assertEquals(1, page.data().path("items").size());
        assertEquals(id, page.data().path("items").get(0).path("id").asLong());
    }

    @Test void customerPendingConfirmationsAreLiveScopedAndVersioned() {
        seed(); deliver(paidOrder()); long id=request("PICKUP");
        String path="/api/barrels/return/pending-confirmations";
        assertEquals(0,get(path,cus).data().size(),"未批准不应提示");
        assertEquals(0,put("/api/barrels/records/"+id+"/approve",mgr,"{\"pickupFee\":5}").code());
        assertManagerStages(0, 0, 0);
        Api pending=get(path,cus); assertEquals(0,pending.code()); assertEquals(1,pending.data().size());
        assertEquals(id,pending.data().get(0).path("recordId").asLong());
        assertEquals(station,pending.data().get(0).path("stationId").asLong());
        long other=createCustomer("另一客户","confirmation-other");
        assertEquals(0,get(path,customerToken(other)).data().size(),"不能泄露其他客户申请");
        assertNotEquals(0,get(path,mgr).code(),"员工不可读取客户待办");
        assertEquals(0,put("/api/barrels/records/"+id+"/customer-confirm",cus,"{\"expectedVersion\":1}").code());
        assertManagerStages(0, 1, 0);
        assertEquals(0,get(path,cus).data().size(),"确认后立即消失");
        assertEquals(0,put("/api/barrels/records/"+id+"/manager-arrangement",mgr,change("STORE",null,1,"station-new")).code());
        assertEquals(0,get(path,cus).data().size(),"重新批准前不提示客户确认");
        assertEquals(0,put("/api/barrels/records/"+id+"/approve",mgr,"{\"pickupFee\":0,\"expectedVersion\":2}").code());
        assertEquals(1,get(path,cus).data().size(),"站长的新免费安排仍需客户确认");
        assertNotEquals(0,put("/api/barrels/records/"+id+"/customer-confirm",cus,"{\"expectedVersion\":1}").code());
        assertEquals(1,get(path,cus).data().size(),"旧版本确认不能消除新待办");
        assertEquals(0,put("/api/barrels/records/"+id+"/customer-confirm",cus,"{\"expectedVersion\":2}").code());
        assertEquals(0,get(path,cus).data().size());
    }

}
