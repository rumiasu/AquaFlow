package com.example.aquaflow.mapper;

import java.math.BigDecimal;
import java.util.List;
import org.apache.ibatis.annotations.*;

@Mapper
public interface TicketGroupItemMapper {
    record Item(Long productId, String productName, int quantity, BigDecimal unitPrice, BigDecimal amount) {}
    record Snapshot(String groupId, String groupName, int minQty) {}

    @Insert("insert into ticket_group_item(payment_id,product_id,product_name,group_id,group_name,min_qty,quantity,unit_price) "
          + "values(#{payment},#{item.productId},#{item.productName},#{groupId},#{name},#{minQty},#{item.quantity},#{item.unitPrice})")
    void insert(long payment, String groupId, String name, int minQty, Item item);

    @Select("select product_id,product_name,quantity,unit_price,quantity*unit_price amount from ticket_group_item "
          + "where payment_id=#{payment} order by product_id")
    List<Item> items(long payment);

    @Select("<script>select payment_id paymentId,product_id productId,product_name productName,quantity,unit_price unitPrice,quantity*unit_price amount "
          + "from ticket_group_item where payment_id in "
          + "<foreach collection='ids' item='id' open='(' separator=',' close=')'>#{id}</foreach> order by payment_id,product_id</script>")
    List<java.util.Map<String,Object>> receiptItems(@Param("ids") List<Long> ids);

    @Select("select group_id,group_name,min_qty from ticket_group_item where payment_id=#{payment} limit 1")
    Snapshot snapshot(long payment);

    @Update("update ticket_group_item set credited_at=now() where payment_id=#{payment} and credited_at is null")
    int markCredited(long payment);

    @Update("update ticket_group_item set refunded_amount=refunded_amount+#{amount} where payment_id=#{payment} and product_id=#{product} "
          + "and credited_at is not null and refunded_amount+#{amount}<=quantity*unit_price")
    int addRefund(long payment, long product, BigDecimal amount);
}
