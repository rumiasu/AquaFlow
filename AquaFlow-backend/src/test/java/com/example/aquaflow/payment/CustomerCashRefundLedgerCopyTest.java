package com.example.aquaflow.payment;

import com.example.aquaflow.constant.PayMethod;
import com.example.aquaflow.constant.PaymentStatus;
import com.example.aquaflow.entity.PaymentRecord;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

import java.math.BigDecimal;

import static org.junit.jupiter.api.Assertions.*;

class CustomerCashRefundLedgerCopyTest {
    private final JsonMapper mapper = JsonMapper.builder().build();
    @Test
    void customerProjectionChangesOnlyStatusLabelForBothSigns() {
        for (String amount : new String[]{"20.00", "-20.00"}) {
            PaymentRecord record = new PaymentRecord();
            record.setPaymentMethod(PayMethod.CASH);
            record.setStatus(PaymentStatus.REFUNDED);
            record.setAmount(new BigDecimal(amount));
            record.setOrderId(42L);
            record.setCustomerCancelledCashRefund(true);
            var dto = mapper.valueToTree(record);
            assertEquals("现金退款已登记", dto.get("statusText").asText());
            assertEquals(PaymentStatus.REFUNDED, dto.get("status").asInt());
            assertEquals(0, new BigDecimal(amount).compareTo(dto.get("amount").decimalValue()));
            assertEquals(42L, dto.get("orderId").asLong());
            assertFalse(dto.has("customerCancelledCashRefund"));
        }
    }

    @Test
    void recordsWithoutTheCustomerProjectionRetainExistingStatusLabel() {
        var record = new PaymentRecord();
        record.setPaymentMethod(PayMethod.CASH);
        record.setStatus(PaymentStatus.REFUNDED);
        assertEquals(PaymentStatus.textOf(PaymentStatus.REFUNDED), record.getStatusText());
    }
}
