package com.example.aquaflow.mapper;
import org.apache.ibatis.annotations.*;
import java.util.*;
@Mapper
public interface BusinessWaitingMapper {
    /** 精确定位原申请仍按本站过滤，不能用历史列表上限判断申请不存在。 */
    @Select("select * from barrel_record where id=#{record} and station_id=#{station} and type=2")
    com.example.aquaflow.entity.BarrelRecord returnRecord(@Param("record") Long record, @Param("station") Long station);
    String RETURN_APPLICATIONS_FROM = " from barrel_record r left join barrel_return_detail d on d.record_id=r.id"
            + " left join barrel_return_arrangement a on a.record_id=d.record_id where r.station_id=#{station} and r.type=2";
    String RETURN_REVIEW = "d.station_id=r.station_id and d.status='APPLIED'";
    String RETURN_HANDOVER = "((d.record_id is null and r.status=1) or (d.station_id=r.station_id and d.status='APPROVED' and "
            + BarrelReturnDetailMapper.ARRANGEMENT_CONFIRMED + "))";
    String RETURN_REFUND = "d.station_id=r.station_id and d.status='RECEIVED'";
    String RETURN_DELAYED = "((" + RETURN_REVIEW + " and r.create_time<date_sub(now(),interval 2 hour)) or (" + RETURN_REFUND + "))";
    String RETURN_STAGE_FILTER = "<choose>"
            + "<when test=\"scope == 'REVIEW'\"> and " + RETURN_REVIEW + "</when>"
            + "<when test=\"scope == 'HANDOVER'\"> and " + RETURN_HANDOVER + "</when>"
            + "<when test=\"scope == 'ACTIVE'\"> and (d.status in ('APPLIED','APPROVED','RECEIVED') or (d.record_id is null"
            + " and (r.status in (1,2) or (r.status=3 and r.refund_paid_time is null))))</when>"
            + "</choose>";
    /** 分页清单和本站阶段提醒使用同一筛选。 */
    @Select("<script>select r.*" + RETURN_APPLICATIONS_FROM + RETURN_STAGE_FILTER
            + "<if test='before != null'> and r.id &lt; #{before}</if> order by r.id desc limit #{limit}</script>")
    List<com.example.aquaflow.entity.BarrelRecord> returnApplications(@Param("station") Long station,
            @Param("before") Long before, @Param("scope") String scope, @Param("limit") int limit);

    /** 未安装新模型的库仍可遍历原退桶申请；不查询不存在的明细表。 */
    @Select("<script>select r.* from barrel_record r where r.station_id=#{station} and r.type=2"
            + "<if test=\"scope == 'HANDOVER'\"> and r.status=1</if>"
            + "<if test=\"scope == 'ACTIVE'\"> and (r.status in (1,2) or (r.status=3 and r.refund_paid_time is null))</if>"
            + "<if test='before != null'> and r.id &lt; #{before}</if> order by r.id desc limit #{limit}</script>")
    List<com.example.aquaflow.entity.BarrelRecord> legacyReturnApplications(@Param("station") Long station,
            @Param("before") Long before, @Param("scope") String scope, @Param("limit") int limit);
    // 2026-10-02：列表曾混入已结案历史、且上限被当总数。列表/COUNT 共用谓词，
    // 当前站必须有下一步办理责任；不能按“两站之一”把对方责任也报成本站待办。
    int WAITING_LIMIT = 200;
    String STOCK_FROM = " from orders o join inventory_reservation r on r.order_id=o.id and r.status=1"
            + " where coalesce(o.delivery_station_id,o.station_id)=#{station} and o.status in (1,2)"
            + " and (o.payment_status=2 or o.payment_method=2 or exists(select 1 from order_ticket_payment tp where tp.order_id=o.id and tp.cash_method=2 and tp.state='HELD')) and r.need_qty>r.reserved_qty";
    String RECOVERY_FROM = " from inter_station_recovery r where r.status='PENDING' and"
            + " ((r.from_station_id=#{station} and r.sender_confirmed_time is null)"
            + " or (r.to_station_id=#{station} and r.sender_confirmed_time is not null))";
    String BARREL_FROM = " from dispatch_agreement d join orders o on o.id=d.order_id"
            + " where d.status='ACCEPTED' and o.status in (3,4) and d.actual_net_barrels is not null"
            + " and (d.actual_barrel_items<>'' or d.barrel_disputed=1 or d.barrel_amount>0) and"
            + " ((d.barrel_disputed=0 and ((d.source_station_id=#{station} and d.source_barrel_confirmed_by is null)"
            + " or (d.target_station_id=#{station} and d.target_barrel_confirmed_by is null)))"
            + " or (d.barrel_disputed=1 and ((d.source_station_id=#{station} and d.resolution_proposed_by is null)"
            + " or (d.target_station_id=#{station} and d.resolution_proposed_by is not null))))";
    @Select("select distinct o.id from orders o join barrel_right_reservation r on r.owner_type='ORDER' and r.owner_id=o.id where o.status=1 and o.payment_status in (0,1) and o.payment_method<>2 and not exists(select 1 from order_ticket_payment tp where tp.order_id=o.id and tp.cash_method=2) and o.create_time<date_sub(now(),interval #{minutes} minute) and not exists(select 1 from payment_record p where p.order_id=o.id and p.status in (1,2)) order by o.id limit 100")
    List<Long> unpaidExpired(int minutes);
    @Select("select count(*) from payment_record where order_id=#{order} and status in (1,2)") int hasActivePayment(Long order);
    // 2026-10-03：orders 以 id 编号，没有 order_no 列；旧查询连空列表也报 500。
    // 保留前端 orderNo 别名，按现有订单 ID 展示，不新增第二套编号。
    @Select("select o.id as orderId,cast(o.id as char) as orderNo,o.create_time as createTime,"
            + "o.create_time as waitingSinceTime,coalesce(o.delivery_station_id,o.station_id) as responsibleStationId,"
            + "sum(greatest(0,r.need_qty-r.reserved_qty)) as shortageQty" + STOCK_FROM
            + " group by o.id,o.create_time,o.delivery_station_id,o.station_id order by o.create_time,o.id limit " + WAITING_LIMIT)
    List<Map<String,Object>> waitingStock(Long station);
    @Select("select count(distinct o.id)" + STOCK_FROM)
    int countWaitingStock(Long station);
    @Select("select r.id as recordId,r.customer_id as customerId,d.status,d.refund_due_time as refundDueTime,"
            + "d.approved_time as approvedTime,r.deposit_refund-coalesce((select sum(pay.amount) from barrel_return_payout pay where pay.record_id=r.id),0) as refundAmount,r.station_id as responsibleStationId,"
            + "coalesce(d.received_time,r.create_time) as waitingSinceTime,"
            + "case when d.status='RECEIVED' and d.refund_due_time<now() then 1 else 0 end as overdue" + RETURN_APPLICATIONS_FROM
            + " and " + RETURN_DELAYED
            + " order by waitingSinceTime,r.id limit " + WAITING_LIMIT)
    List<Map<String,Object>> delayedReturns(Long station);
    @Select("select coalesce(sum(" + RETURN_DELAYED + "),0) as returnsTotal,"
            + "coalesce(sum(" + RETURN_REVIEW + "),0) as barrelReturn,"
            + "coalesce(sum(" + RETURN_HANDOVER + "),0) as returnHandover,"
            + "coalesce(sum(" + RETURN_REFUND + "),0) as returnRefund" + RETURN_APPLICATIONS_FROM)
    Map<String,Object> countWaitingReturns(Long station);
    @Select("select r.order_id as orderId,r.from_station_id as fromStationId,r.to_station_id as toStationId,"
            + "r.amount,r.status,r.sender_confirmed_time as senderConfirmedTime,#{station} as responsibleStationId,"
            + "coalesce(r.sender_confirmed_time,r.create_time) as waitingSinceTime,"
            + "case when r.sender_confirmed_time is null then 'sent' else 'received' end as nextAction" + RECOVERY_FROM
            + " order by waitingSinceTime,r.order_id limit " + WAITING_LIMIT)
    List<Map<String,Object>> waitingRecoveries(Long station);
    @Select("select coalesce(sum(r.sender_confirmed_time is null),0) as recoverySend,"
            + "coalesce(sum(r.sender_confirmed_time is not null),0) as recoveryReceive" + RECOVERY_FROM)
    Map<String,Object> countWaitingRecoveries(Long station);
    @Select("select d.order_id as orderId,d.source_station_id as sourceStationId,d.target_station_id as targetStationId,"
            + "d.actual_net_barrels as netBarrels,d.barrel_mode as barrelMode,d.barrel_amount as barrelAmount,"
            + "d.actual_barrel_items as barrelItems,d.barrel_disputed as disputed,d.dispute_note as disputeNote,"
            + "d.resolution_note as resolutionNote,d.accepted_time as waitingSinceTime,#{station} as responsibleStationId,"
            + "case when d.barrel_disputed=0 then 'barrels' when d.source_station_id=#{station} then 'proposal' else 'agree' end as nextAction"
            + BARREL_FROM + " order by waitingSinceTime,d.order_id limit " + WAITING_LIMIT)
    List<Map<String,Object>> waitingBarrels(Long station);
    @Select("select coalesce(sum(d.barrel_disputed=0),0) as barrelHandover,"
            + "coalesce(sum(d.barrel_disputed=1),0) as barrelDispute" + BARREL_FROM)
    Map<String,Object> countWaitingBarrels(Long station);
}
