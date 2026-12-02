package com.example.aquaflow.dto;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import lombok.Data;

import java.util.List;

/**
 * 配送端订单状态变更写请求的强类型载体集合（Phase D-C2）。
 *
 * <p>原来这些端点在 {@code DeliveryController}（F-18 拆分前）内用 {@code Map<String,Object>} 接参并强转，
 * 缺字段/类型错时静默 NPE 或记错账。现统一改为强类型 + {@code jakarta.validation}，
 * 非法入参在边界被 {@code MethodArgumentNotValidException} → {@code Result.error} 拒回。</p>
 *
 * <p>字段约束严格对齐改造前 Controller 的 null 校验与 miniapp-delivery 实际发送的 JSON：
 * 必填项（dispatch 的 targetStationId、transfer/assign/claim-pool 的 deliveryStaffId、resolve 的 reason）
 * 用 {@code @NotNull}；可选项保持原默认语义（如缺省 reason 回退到各端点既定文案）。</p>
 */
public final class DeliveryOrderActionDTO {
    /** Explicit consent command; a server without this route cannot silently ignore its token. */
    @Data
    public static class AcceptQuote {
        @jakarta.validation.constraints.NotBlank(message="请重新查看并确认外包报价")
        @jakarta.validation.constraints.Pattern(regexp="[a-f0-9]{64}",message="报价确认信息无效，请刷新")
        private String quoteToken;
    }


    private DeliveryOrderActionDTO() {}

    /** rejectOrder：站长/配送员拒单，reason 可选（后端默认「水站拒单」） */
    @Data
    public static class Reject {
        private String reason;
    }

    /** resolveOrder：拒单并取消订单触发退款，reason 必填 */
    @Data
    public static class Resolve {
        @NotNull(message = "拒单原因必填")
        private String reason;
    }

    /**
     * dispatchOrder：外派到指定水站。
     *
     * <p>{@code riskAcknowledged} = 外派方对「押金 / 桶权益」风险的**显式确认**（2026-09-18 产品裁定：
     * 「如果不拒单也只能指定水站外派，双方都特别提醒后<b>同意</b>才行」）。
     * 涉押金/桶权益的单（判据见 {@code OrderWorkflowServiceImpl.involvesDepositOrBarrelRights}）
     * 不带它即被拒（{@code code=1}，订单状态/履约站/备注都不动）；不涉押金的普通单不看它。
     * 前端应在拿到 {@code GET /api/delivery/orders/{id}/cross-station-risk} 的文案、用户确认后再置 true。</p>
     */
    @Data
    public static class Dispatch {
        @NotNull(message = "请选择接收水站")
        private Long targetStationId;
        private String reason;
        private Boolean riskAcknowledged;
    }

    /** transferOrder：转给本站同事 */
    @Data
    public static class Transfer {
        @NotNull(message = "请指定接收配送员")
        private Long deliveryStaffId;
        private String reason;
    }

    /** returnToStation：配送员退回站长，reason 可选 */
    @Data
    public static class ReturnToStation {
        private String reason;
    }

    @Data
    public static class CancelDecision {
        @NotNull(message = "请刷新取消申请后再处理")
        @Positive(message = "请刷新取消申请后再处理")
        private Long requestId;
    }

    /** 指定退回决策必须绑定用户在列表/弹窗中看到的那一轮申请。 */
    @Data
    public static class DirectedReturnDecision {
        @NotNull(message = "请刷新后重新打开指定退回申请再处理")
        @Positive(message = "请刷新后重新打开指定退回申请再处理")
        private Long requestId;
    }

    /**
     * assignOrder：站长分配配送员，deliveryStaffId 必填。
     *
     * <p>{@code riskAcknowledged} = <b>接收站</b>的确认（2026-09-18）：他站定向外派过来的
     * 涉押金/桶权益单，本站"分配配送员"就是真正受理这一单的动作，此时必须确认一次风险
     * （外派方在 DISPATCH/OUTSOURCE_DIRECT 已确认过，产品要求「双方都特别提醒后同意」）。
     * 本站自己的单、不涉押金/桶权益的单都不看这个字段。</p>
     */
    @Data
    public static class Assign {
        @jakarta.validation.constraints.Size(max=64,message="报价确认信息无效")
        private String quoteToken;
        @NotNull(message = "请指定配送员")
        private Long deliveryStaffId;
        private Boolean riskAcknowledged;
    }

    /**
     * outsourceOrder：站长指定外派，targetStationId 可空（空则入抢单池）。
     *
     * <p>{@code riskAcknowledged} 与 {@link Dispatch} 同一语义：<b>指定外派</b>涉押金/桶权益的单时必填 true。
     * <b>放入抢单池（targetStationId 为空）时该字段无效</b> —— 涉押金/桶权益的单无论确认与否都禁止入池
     * （池子没有"双方同意"这一步，出了纠纷找不到确认人）。</p>
     */
    @Data
    public static class Outsource {
        private Long targetStationId;
        private String reason;
        private Boolean riskAcknowledged;
    }

    /** claimPoolOrder：从抢单池抢单，deliveryStaffId 必填 */
    @Data
    public static class ClaimPool {
        @jakarta.validation.constraints.Size(max=64,message="报价确认信息无效")
        private String quoteToken;
        @NotNull(message = "请指定配送员")
        private Long deliveryStaffId;
    }

    /** stationReject：站长拒单，reason 可选；tryDispatch 布尔（是否尝试外派入池） */
    @Data
    public static class StationReject {
        private String reason;
        private Boolean tryDispatch;
    }

    /**
     * reportOrder：配送员上报「配送现场问题」（客户不接电话 / 地址找不到 / 客户拒收 / 水桶破损 / 其他）。
     *
     * <p>⚠️ [2026-09-27 改] 它**不再是"只留痕"**：带 {@code reasonKey} 时会在
     * {@code order_barrel_exception} 落一条 {@code STAFF_RECORDED} 的异常单，进站长"待处置"。
     * 产品口径原话：「配送遇到问题，不应该是异常单处理吗」—— 配送员能识别现场问题，
     * 而在这之前系统只收"回桶数量对不上"，现场问题只能靠站长事后手工补录。</p>
     *
     * <p>{@code reasonKey} 取值为 {@code constant/ExceptionCategory.ReportReason} 的常量
     * （**不由客户端传类别**：配送员分不清"当场拒收"与"收了但不给钱"，映射只有服务端一份）。
     * 省略 {@code reasonKey} 时仍按旧行为只写 {@code special_note}（兼容未更新的客户端）。</p>
     */
    @Data
    public static class Report {
        @NotNull(message = "异常原因必填")
        private String reason;
        /** 现场原因 key（见 ExceptionCategory.ReportReason）：给了就建异常单，省略则只留痕。 */
        private String reasonKey;
        /** 配送员可补一句说明，写进异常单备注。 */
        private String note;
        /** 同一次普通反馈重试须复用原编号；真实后续事件须使用新编号。旧端可省略。 */
        @jakarta.validation.constraints.Pattern(regexp = "[A-Za-z0-9_-]{8,64}", message = "反馈编号需为8-64位字母、数字、横线或下划线")
        private String clientRequestId;
    }

    // ==================== complete（回桶明细，Map 直传 service，需结构化） ====================

    /** complete 单条回桶明细：后端按 orderItemId 反查商品，客户端只给数量与原因 */
    @Data
    public static class CompleteItemReturn {
        @NotNull(message = "请选择本单商品")
        private Long orderItemId;
        @NotNull(message = "实际回收桶数必填")
        // 保留原始数值供工作流严格校验；Integer 会把 JSON 1.5 静默截成 1。
        private Number actual;
        private String productName;
        private Integer expected;
        @Valid
        private List<CompleteItemReturnReason> reasons;
    }

    /** complete 回桶异常原因明细（key 见 OrderWorkflowServiceImpl 的 switch 映射） */
    @Data
    public static class CompleteItemReturnReason {
        private String key;
        private Number qty;
    }

    /** completeOrder：回桶明细（可空，首桶订单免回桶核对）；兼容旧字段 returnBucketQty / barrelDiscrepancyNote */
    @Data
    public static class Complete {
        @Valid
        private List<CompleteItemReturn> itemReturns;
        private Number returnBucketQty;
        private String barrelDiscrepancyNote;

        /**
         * 货到付款是否已现场收款（配送完成页「已收款 / 未收款」选项）。
         *
         * <p>[2026-09-16 修复] 这两个字段此前**只存在于 service 层**：`OrderWorkflowServiceImpl`
         * 一直读 {@code params.get("collected")} / {@code params.get("note")}，配送端
         * `pages/order/complete.js` 也一直在发，但请求体在 f3e702f（2026-09-12）从裸 Map 收敛为
         * 这个强类型 DTO 时把它们漏了 —— 后端静默忽略未知字段，于是
         * 「已收款」永远为 false、`recordCashCollection` 与跨站收款护栏（AQ-043）**自那时起
         * 在 HTTP 路径上不可达**：现金单点「配送完成」只会停在 已送达(3) 且 payment_status 被写成
         * 未付(0)，钱不入账；配送备注也写不进 `special_note`。
         *
         * <p>⚠️ 改这里必须同步 `DeliveryTaskController.toCompleteParams`；漏一个字段不会报错，
         * 只会静默丢功能。新增字段后请补一条走 HTTP 的用例（见 DeliveryCompleteIntegrationTest）。
         */
        private Boolean collected;

        /** 配送员手填备注，service 侧写进 `orders.special_note`（前缀「[配送备注]」） */
        private String note;

        /**
         * 配送员**上报的楼层**（选填，v43）：有的填、没有的不填。
         *
         * <p>不填（null）→ 楼层补贴沿用**地址**里的楼层；填了 → 以他上报的为准，
         * 与地址不一致时在收益明细里标记。照片不强制，但可传（{@code order_image.type=3} 楼梯凭证，
         * [2026-09-26] 由"楼层凭证"改名），供站长与客户就楼层/爬楼有争议时核对（见 docs/design/18 §4）。</p>
         *
         * <p>⚠️ 完成配送页只在**有争议**时才让配送员看到这一项（默认收起；地址没写清有没有电梯时自动展开），
         * 所以这里收到 null 是**常态**，不是"他没填就是漏了"。</p>
         *
         * <p>⚠️ 同样必须同步 {@code DeliveryTaskController.toCompleteParams} —— 漏了不会报错，
         * 只会静默丢掉上报值（本文件里 {@code collected} 就是这么丢过一次，见上面的注释）。</p>
         */
        private Integer reportedFloor;
    }
}
