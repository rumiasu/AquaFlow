package com.example.aquaflow.mapper;

import com.example.aquaflow.entity.OrderBarrelException;
import org.apache.ibatis.annotations.*;

import java.util.List;

@Mapper
public interface OrderBarrelExceptionMapper {

    // 2026-10-24：这组 audit 行是普通反馈的持久业务回执，归档/清理普通审计时必须保留。
    // 不能用控制器预提交的 ORDER/REPORT_EXCEPTION 充当成功凭据；幂等唯一性由订单行锁串行保证。
    String REPORT_RECEIPT_MODULE = "DELIVERY_REPORT";
    String REPORT_RECEIPT_ACTION = "RECEIPT";

    /** 订单锁之后当前读，按 actor 索引限制扫描；多条凭据也须显式核实，不能静默择一。 */
    @Select("select detail from audit_log where user_id=#{actor} and module='" + REPORT_RECEIPT_MODULE
            + "' and action='" + REPORT_RECEIPT_ACTION + "' and target=#{target} order by id limit 2 for update")
    List<String> reportReceiptsForUpdate(@Param("actor") Long actor, @Param("target") String target);

    @Select("select * from order_barrel_exception where id=#{id} for update")
    OrderBarrelException getByIdForUpdate(@Param("id") Long id);

    /** 锁顺序固定为异常 ID → 桶账；不得在已持桶账锁后才锁异常。 */
    @Select("select * from order_barrel_exception where customer_id=#{customerId} and station_id=#{stationId} "
            + "and category='RETURN_SHORT' and status='STAFF_RECORDED' order by id for update")
    List<OrderBarrelException> pendingReturnsForUpdate(@Param("customerId") Long customerId, @Param("stationId") Long stationId);

    @Select("select count(*) from order_barrel_exception where order_id=#{orderId} and category='RETURN_SHORT' and discrepancy>0")
    int shortReturnsOfOrder(@Param("orderId") Long orderId);

    @Insert("insert into order_barrel_exception(" +
            "order_id, customer_id, station_id, delivery_staff_id, " +
            "delivery_qty, return_qty, discrepancy, category, type, " +
            "staff_action, staff_note, water_given, water_owed, " +
            "manager_action, refund_ticket_qty, refund_cash_amount, " +
            "adjust_asset_qty, adjust_product_id, manager_note, " +
            "suggested_ticket_qty, suggested_cash_amount, status, created_at) " +
            "values(" +
            "#{orderId}, #{customerId}, #{stationId}, #{deliveryStaffId}, " +
            "#{deliveryQty}, #{returnQty}, #{discrepancy}, #{category}, #{type}, " +
            "#{staffAction}, #{staffNote}, #{waterGiven}, #{waterOwed}, " +
            "#{managerAction}, #{refundTicketQty}, #{refundCashAmount}, " +
            "#{adjustAssetQty}, #{adjustProductId}, #{managerNote}, " +
            "#{suggestedTicketQty}, #{suggestedCashAmount}, #{status}, #{createdAt})")
    @Options(useGeneratedKeys = true, keyProperty = "id")
    void insert(OrderBarrelException exception);

    // 只返回本人现场反馈，且记录站和订单当前履约站都属于当前站。历史站点不明时宁可不显示。
    String MY_RECEIPTS = "select e.id, e.order_id, e.staff_note, e.status, e.created_at, e.decided_at, e.executed_at " +
            "from order_barrel_exception e join orders o on o.id=e.order_id " +
            "where e.type='DELIVERY_PROBLEM' and e.delivery_staff_id=#{staffId} " +
            "and e.station_id=#{stationId} and coalesce(o.delivery_station_id,o.station_id)=#{stationId} ";
    @Select(MY_RECEIPTS + "order by e.created_at desc, e.id desc limit 100")
    List<OrderBarrelException> listMyDeliveryProblems(@Param("staffId") Long staffId, @Param("stationId") Long stationId);

    @Select(MY_RECEIPTS + "and e.order_id=#{orderId} and e.category='OTHER' and e.staff_note like '部分收款待核实：本单累计实收 ¥%' " +
            "order by e.created_at desc, e.id desc limit 1")
    List<OrderBarrelException> lastMyPartialCash(@Param("staffId") Long staffId, @Param("stationId") Long stationId,
                                                @Param("orderId") Long orderId);

    @Select(MY_RECEIPTS + "and (e.status is null or e.status not in ('EXECUTED','IGNORED','RETURNED','VERIFIED')) " +
            "order by e.created_at desc,e.id desc")
    List<OrderBarrelException> openMyDeliveryProblems(@Param("staffId") Long staffId, @Param("stationId") Long stationId);

    @Select("select * from order_barrel_exception where id = #{id}")
    OrderBarrelException getById(@Param("id") Long id);

    @Select("select * from order_barrel_exception where order_id = #{orderId} order by created_at desc")
    List<OrderBarrelException> listByOrderId(@Param("orderId") Long orderId);

    @Select("select * from order_barrel_exception " +
            "where station_id = #{stationId} " +
            "and (#{status} is null or status = #{status}) " +
            "and (#{category} is null or category = #{category}) " +
            "and (#{staffId} is null or delivery_staff_id = #{staffId}) " +
            "order by created_at desc " +
            "limit #{offset}, #{size}")
    List<OrderBarrelException> listByStation(
            @Param("stationId") Long stationId,
            @Param("status") String status,
            @Param("category") String category,
            @Param("staffId") Long staffId,
            @Param("offset") int offset,
            @Param("size") int size);

    @Select("select count(*) from order_barrel_exception " +
            "where station_id = #{stationId} " +
            "and (#{status} is null or status = #{status}) " +
            "and (#{category} is null or category = #{category}) " +
            "and (#{staffId} is null or delivery_staff_id = #{staffId})")
    int countByStation(
            @Param("stationId") Long stationId,
            @Param("status") String status,
            @Param("category") String category,
            @Param("staffId") Long staffId);

    @Select("select * from order_barrel_exception " +
            "where customer_id = #{customerId} and station_id = #{stationId} " +
            "order by created_at desc")
    List<OrderBarrelException> listByCustomerAndStation(
            @Param("customerId") Long customerId,
            @Param("stationId") Long stationId);

    /** 客户全部异常记录（不限定水站，用于客户未选水站时的"我的异常"列表） */
    @Select("select * from order_barrel_exception " +
            "where customer_id = #{customerId} " +
            "order by created_at desc")
    List<OrderBarrelException> listByCustomer(@Param("customerId") Long customerId);

    /**
     * 带预期状态的站长决策（CAS）。
     * <p>[2026-09-13] 原实现是「先 getById 判状态、再 updateDecision」，属读后写：
     * 并发两次 handleException 都会通过守卫，把同一条异常重复补偿（重复退票 + 重复加押金）。
     * 这里把守卫下沉到 SQL，affected=0 即代表状态已被别人改走。
     * <p>无 expected-state 的旧方法 `updateDecision` 已删除：全仓零调用，
     * 留着只会成为绕过 CAS 的第二条写路径。</p>
     */
    @Update("update order_barrel_exception set " +
            "manager_action = #{managerAction}, " +
            "refund_ticket_qty = #{refundTicketQty}, " +
            "refund_cash_amount = #{refundCashAmount}, " +
            "adjust_asset_qty = #{adjustAssetQty}, " +
            "adjust_product_id = #{adjustProductId}, " +
            "manager_note = #{managerNote}, " +
            "status = #{status}, " +
            "executed_at = case when #{status}='RETURNED' then NOW() else executed_at end, " +
            "decided_at = NOW() " +
            "where id = #{id} and status = #{expectedStatus}")
    int updateDecisionIf(@Param("id") Long id,
                         @Param("expectedStatus") String expectedStatus,
                         @Param("managerAction") String managerAction,
                         @Param("refundTicketQty") Integer refundTicketQty,
                         @Param("refundCashAmount") java.math.BigDecimal refundCashAmount,
                         @Param("adjustAssetQty") Integer adjustAssetQty,
                         @Param("adjustProductId") Long adjustProductId,
                         @Param("managerNote") String managerNote,
                         @Param("status") String status);

    // [2026-09-30 F-19] 已删除无期望态的 updateStatus(id, status)：全仓零调用。
    // 它与紧邻的 updateStatusIf 干的是同一件事（status + executed_at），只差一个
    // `and status = #{expectedStatus}`；两条并存必然有人用错那条无守卫的。
    // 异常单的状态流转一律走下面的 updateStatusIf / updateDecisionIf（affected=0 必须当失败处理）。

    /**
     * 带预期状态的状态流转（CAS），用于「执行中 / 已执行」这两个终态守卫。
     * affected=0 表示状态已被并发改动，调用方必须据此拒绝，而不是继续执行副作用。
     */
    @Update("update order_barrel_exception set " +
            "status = #{status}, " +
            "executed_at = NOW() " +
            "where id = #{id} and status = #{expectedStatus}")
    int updateStatusIf(@Param("id") Long id,
                       @Param("expectedStatus") String expectedStatus,
                       @Param("status") String status);

    // [2026-09-16 修复] 区间上界必须用**半开**写法 `< endDate + 1 天`。
    // 原写法 `created_at <= #{endDate}` 把 endDate 当 DATE 比较，实际是"<= 今天 00:00:00"，
    // 于是**今天新增的异常一条都统计不到**（站长看板永远停在昨天，刚发生的问题显示为"无异常"）。
    @Select("select category, count(*) as cnt from order_barrel_exception " +
            "where station_id = #{stationId} " +
            "and created_at >= #{startDate} and created_at < DATE_ADD(#{endDate}, INTERVAL 1 DAY) " +
            "group by category")
    List<java.util.Map<String, Object>> countByCategory(
            @Param("stationId") Long stationId,
            @Param("startDate") java.time.LocalDate startDate,
            @Param("endDate") java.time.LocalDate endDate);

    @Select("select sum(refund_ticket_qty) as total_tickets, " +
            "sum(refund_cash_amount) as total_cash " +
            "from order_barrel_exception " +
            "where station_id = #{stationId} " +
            "and status = 'EXECUTED' " +
            "and created_at >= #{startDate} and created_at < DATE_ADD(#{endDate}, INTERVAL 1 DAY)")
    java.util.Map<String, Object> sumCompensation(
            @Param("stationId") Long stationId,
            @Param("startDate") java.time.LocalDate startDate,
            @Param("endDate") java.time.LocalDate endDate);
}
