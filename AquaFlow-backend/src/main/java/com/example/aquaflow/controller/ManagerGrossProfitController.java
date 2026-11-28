package com.example.aquaflow.controller;

import com.example.aquaflow.annotation.RequireRole;
import com.example.aquaflow.common.Result;
import com.example.aquaflow.mapper.GrossProfitMapper;
import com.example.aquaflow.util.AuthContext;
import com.example.aquaflow.util.BusinessTime;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.web.bind.annotation.*;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 进货成本与毛利：站长端。2026-09-17 新增（v39）。规格见 {@code docs/design/20} §2。
 *
 * <p><b>站点一律取自 {@code AuthContext.requireStationId()}</b> —— 成本价是每个水站自己的事，
 * 跨站能看到等于把 A 站的进货渠道泄露给 B 站。</p>
 *
 * <p>⚠️ <b>成本价不向顾客端暴露</b>：它是站长的商业机密（进价泄露 = 竞争对手知道你的底价）。
 * 本控制器所有端点都带 {@code @RequireRole("STATION_MANAGER")}。</p>
 *
 * <p>⚠️ 本版**不做**供应商表/采购单/应付账款/批次成本核算（{@code docs/design/16} §D4 明确不做上游供应链）。
 * 入库总成本可选填，出库按库存成本池分摊并留快照，历史缺失保持未知。响应以 {@code costBasisNote} 说明口径。</p>
 */
@RestController
@RequestMapping("/api/manager/gross-profit")
@RequireRole({"STATION_MANAGER"})
@Slf4j
public class ManagerGrossProfitController {

    @Autowired private com.example.aquaflow.service.CooperationOperatingReportService cooperationReports;

    /**
     * 成本口径提示：前端必须原样展示，不能让站长以为这是"当时的真实利润"。
     *
     * <p>⚠️ 这里是<b>画面上的那一行小字</b>，不是文档：[2026-09-26] 产品反馈"利润里太罗嗦了"，
     * 原来的四句长解释已**收进小程序页面的「利润怎么算」帮助弹窗**，这里只留一句最重要的
     * （出库成本快照，历史缺失不补写）。**不要再把这行写回一段话** —— 站长要的是数字，
     * 不是每次打开报表都读一遍口径论文。</p>
     *
     * <p>⚠️ 这里<b>不要写 Markdown 记号</b>（曾出现 {@code **当前**}）：这段文案是直接渲染到
     * 小程序界面上的，星号会原样显示成乱码一样的字符。要强调就用中文书名号或「」。</p>
     *
     * <p>⚠️ [2026-09-26 产品口径] 面向站长的用词是<b>利润</b>，不是「毛利」——
     * 本仓的用户是小水站（"不是大公司，都是一些小买卖"），"毛利"是财务术语。
     * 代码 / 端点 / 表名里的 GrossProfit 保持不变（改的是下发给站长看的文案）。</p>
     */
    private static final String COST_BASIS_NOTE =
            "利润使用出库时记录的成本；历史缺失不以新进货成本补写。";

    /**
     * 净利口径提示。[2026-09-19 新增净利] 前端必须原样展示 ——
     * 净利比利润更容易被误读成"今天到手的钱"。
     *
     * <p>⚠️ 同 {@link #COST_BASIS_NOTE}：这是<b>画面上的那一行</b>，只留"最容易被误读的那一句"
     * （按哪个时间统计、工钱什么时候产生）。明细口径、票单为何为负、人工调整为何不计入，
     * 都收进了页面的「利润怎么算」弹窗。</p>
     *
     * <p>⚠️ 与 {@link #COST_BASIS_NOTE} 同一个坑：这段文案直接渲染在小程序界面上，
     * <b>不要写 Markdown 记号</b>。</p>
     */
    private static final String PROFIT_BASIS_NOTE =
            "无水票的销售净利 = 退款后订单水费和服务费 − 出库成本 − 计件工钱。按下单时间统计这批订单，后续实际退款扣回原批次；未送达的订单暂不计件。";

    private static final String TICKET_PROFIT_NOTE = "购票与兑水成本未对应，利润暂不显示。";

    /**
     * 「利润怎么算」帮助弹窗里的**长解释**（[2026-09-26] 从上面两条口径提示里搬出来的）。
     *
     * <p>产品反馈"利润里太罗嗦了"：这两段原文加起来三百多字，每次打开报表都铺在屏幕上。
     * 现在屏幕上是两条**一行版**（{@link #COST_BASIS_NOTE} / {@link #PROFIT_BASIS_NOTE}），
     * 完整解释（含"为什么一张水票单的利润会是负的""人工调整为什么不计入"这些会被误读成
     * 报表坏了的口径）收进页面底部的「利润怎么算」，需要时点一下才看。</p>
     *
     * <p>⚠️ 口径文案只有这一个来源，<b>前端不要自己抄一份进 js</b>：抄一份就是两处口径，
     * 改了一边另一边必然漂移（本仓"计价双轨"的同形问题）。</p>
     *
     * <p>⚠️ 同样不要写 Markdown 记号（渲染在 wx.showModal 里，星号会原样显示）。</p>
     */
    private static final String HELP_NOTE =
            "收入与成本可对应且成本完整时，销售净利 = 订单水费和服务费 − 出库成本 − 计件工钱。\n\n"
                    + "1. 按「下单时间」统计这一批未取消订单（含尚未收款），另计本期已收购票款；后续实际退款扣回原批次。"
                    + "购票实收与订单水费、服务费分列核对，订单收入含尚未收款部分。\n"
                    + "2. 工钱在该单送到时才产生，还没送完的单暂时不计工钱 —— 那几天净利会偏高。\n"
                    + "3. 迟到扣款、高温补贴这类人工调整不计入净利。\n"
                    + "4. 水票收入只在客户买票那一刻计一次：用票下单不再重复计水费，另付的配送费、楼层费按实收计入，"
                    + "退出未用的真实购票批次仍按原退款口径扣回。现有报表无法逐批对应购票原款和兑水成本；本期有购票实收或票付订单时，即使同日、同数量，也只分列收入、成本和工钱，不显示合计利润及利润率。\n"
                    + "5. 明细里「卖出」与「成本合计」算的是本期实际履约的货（含用票兑出去的）；"
                    + "只卖票、本期还没兑货的商品会单列一行，只显示票款收入。\n"
                    + "6. 进货成本可在入库时选填，出库按库存成本分摊并留存快照，历史缺失保持未知。\n"
                    + "7. 期间涉及的成本不完整时，缺失成本保留待核实；已知收入、成本明细和工钱仍可查看，合计利润不显示。";

    @Autowired
    private GrossProfitMapper grossProfitMapper;

    @Autowired
    private com.example.aquaflow.service.BarrelBusinessPolicy refundPolicy;

    /**
     * [F-16] 业务时钟（时间源统一收在 util 里，Controller 不直接持有 {@code Clock}，
     * 见 {@code config/ClockConfig}）。报表缺省区间"本月 1 日 ~ 今天"由它给出。
     */
    @Autowired
    private BusinessTime businessTime;

    /**
     * 设置某商品在本站的进货成本价。
     *
     * <p>清除成本要**显式传 {@code clear: true}**；缺 {@code costPrice} 且没声明 clear 一律报错 ——
     * 详见 {@link com.example.aquaflow.dto.CostPriceDTO} 的注释（拼错的键不能变成一次静默清空）。</p>
     */
    @PutMapping("/cost")
    public Result<Void> setCost(@RequestBody com.example.aquaflow.dto.CostPriceDTO body) {
        return Result.error("进货成本为选填，请在补货入库时记录本次总成本");
    }

    /** 本站已上架但没填成本价的商品（报表里要显式提示"这些没算进利润"）。 */
    @GetMapping("/missing-cost")
    public Result<List<Map<String, Object>>> missingCost() {
        return Result.success(grossProfitMapper.listMissingCost(AuthContext.requireStationId()));
    }

    /**
     * 期间利润 + 净利报表。
     *
     * <p>首屏分列 {@code orderIncome} 与 {@code ticketRevenue}；利润展示同时要求成本完整且 {@code profitComparable}。
     * 兼容字段 {@code totalRevenue} 只含订单水费和购票收入，{@code totalProfit} 以它为收入基数。
     * 购票收入沿用原实收范围；本轮分列且无法逐批对应时隐藏利润，正本见 design/16 §12。</p>
     * <p>{@code deliveryBucketQty} 供员工端我的页展示，来自同一订单集合的下单快照。
     * {@code deliveryBucketQtyKnown} 与 {@code deliveryBucketUnknownOrders} 区分已核实的零和历史缺失。</p>
     *
     * <p>所选期间缺失出库成本时，成本合计与两个利润字段均为 null；客户端只展示收入。
     * 入库成本为选填，不要求事后补价，也不影响商品或营业。</p>
     *
     * @param from 起始日（含），缺省 = 本月 1 号
     * @param to   结束日（含），缺省 = 今天
     */
    @GetMapping
    public Result<Map<String, Object>> report(@RequestParam(required = false) String from,
                                              @RequestParam(required = false) String to) {
        Long stationId = AuthContext.requireStationId();
        // [F-16] 原先是 LocalDate.now() 直连：缺省区间"本月 1 日 ~ 今天"取 JVM 真实日期，
        // 跨零点会让"本月"和"今天"各自漂移（月初 0 点最明显），测试也无法固定这段期间。
        LocalDate start = (from == null || from.isEmpty()) ? businessTime.today().withDayOfMonth(1) : LocalDate.parse(from);
        LocalDate end = (to == null || to.isEmpty()) ? businessTime.today() : LocalDate.parse(to);
        if (end.isBefore(start)) {
            return Result.error("结束日期不能早于开始日期");
        }

        // ⚠️ 上界用「结束日 + 1 天」而不是 <= 结束日：endDate 为当天时 <= 当天 在 SQL 里
        // 等价于 <= 当天 00:00:00，当天的销量一条都统计不到（AGENTS §8.19）。
        List<Map<String, Object>> rows = grossProfitMapper.grossProfitByProduct(
                stationId, start.atStartOfDay(), end.plusDays(1).atStartOfDay());

        // [2026-09-20 产品口径] 水票收入**只在买票那一刻计一次**，用票下单/配送不再重算。
        // 所以收入有两个来源，必须分开统计再相加：漏了它水票收入就凭空消失（票单已从订单侧排除），
        // 按挂牌价再算一次又是重复计。
        //
        // [2026-09-25 架构评审问题 6] 这里按**商品**把票款与订单侧明细合并成同一张表：
        //   · 行「收入」= 订单侧水费 + 该商品本期购票实收（两个来源，同一维度）；
        //   · 行「成本」= 该商品本期全部履约销量 × 成本价（含用票兑出去的那些，见 GrossProfitMapper）；
        //   · 只有购票、本期没兑票的商品也要出行（否则站长看不到这笔收入的去向）。
        // 合计口径不变：totalRevenue = 订单侧 + 票款，totalCost = 全部履约成本。
        BigDecimal ticketRevenue = BigDecimal.ZERO;
        boolean hasTicketReceipts = false;
        Map<Long, BigDecimal> ticketRevenueByProduct = new LinkedHashMap<>();
        Map<Long, String> ticketProductNames = new LinkedHashMap<>();
        for (Map<String, Object> tr : grossProfitMapper.ticketPurchaseRevenueByProduct(
                stationId, start.atStartOfDay(), end.plusDays(1).atStartOfDay(), refundPolicy.hasSchema())) {
            Object pidRaw = tr.get("productId");
            if (pidRaw == null) continue;
            Long pid = ((Number) pidRaw).longValue();
            BigDecimal amount = dec(tr.get("ticketRevenue"));
            hasTicketReceipts |= dec(tr.get("ticketReceiptCount")).signum() > 0;
            ticketRevenueByProduct.merge(pid, amount, BigDecimal::add);
            if (tr.get("productName") != null) {
                ticketProductNames.put(pid, tr.get("productName").toString());
            }
            ticketRevenue = ticketRevenue.add(amount);
        }

        BigDecimal totalRevenue = BigDecimal.ZERO;
        BigDecimal totalCost = BigDecimal.ZERO;
        int missingCostKinds = 0;
        List<Map<String, Object>> items = new ArrayList<>();
        for (Map<String, Object> row : rows) {
            BigDecimal revenue = dec(row.get("revenue"));
            BigDecimal costAmount = dec(row.get("costAmount"));
            boolean missing = row.get("missingCost") != null
                    && Integer.valueOf(1).equals(((Number) row.get("missingCost")).intValue());
            Long pid = row.get("productId") == null ? null : ((Number) row.get("productId")).longValue();
            BigDecimal rowTicketRevenue = pid == null
                    ? BigDecimal.ZERO : ticketRevenueByProduct.getOrDefault(pid, BigDecimal.ZERO);
            if (pid != null) ticketRevenueByProduct.remove(pid);   // 已并入本行，剩下的就是"只卖票没兑票"的
            BigDecimal revenueTotal = revenue.add(rowTicketRevenue);
            // ⚠️ 缺成本时**不给出行利润数字**（前端把它渲染成「未填成本」）：把 costAmount 当 0 直接相减，
            // 站长会以为这一单赚了整整一个售价 —— 那是最坏的一种"看起来正确"。
            BigDecimal profit = missing ? null : revenueTotal.subtract(costAmount);

            Map<String, Object> item = new HashMap<>(row);
            item.put("revenue", revenue);                  // 订单侧水费（不含票款）—— 保持原字段语义
            item.put("ticketRevenue", rowTicketRevenue);    // 该商品本期购票实收
            item.put("revenueTotal", revenueTotal);         // 上两者之和：行利润用的就是它
            item.put("costPriceText", "出库成本快照");
            if (missing) item.put("costAmount", null);
            item.put("profit", profit);
            item.put("profitText", missing ? "未填成本，无法计算"
                    : profit.toPlainString());
            item.put("profitRateText", missing || revenueTotal.signum() == 0 ? "—"
                    : profit.multiply(BigDecimal.valueOf(100))
                            .divide(revenueTotal, 1, RoundingMode.HALF_UP).toPlainString() + "%");
            items.add(item);

            totalRevenue = totalRevenue.add(revenue);
            totalCost = totalCost.add(costAmount);
            if (missing) missingCostKinds++;
        }

        // 只卖了票、本期没有兑票记录的商品：也要成行，否则这笔收入的去向在明细里查不到。
        // 它的利润口径特殊 —— 钱已确认、货还没出，所以给 null + 说明，**不**编一个 100% 利润率。
        for (Map.Entry<Long, BigDecimal> e : ticketRevenueByProduct.entrySet()) {
            Map<String, Object> item = new HashMap<>();
            item.put("productId", e.getKey());
            item.put("productName", ticketProductNames.getOrDefault(e.getKey(), "商品" + e.getKey()));
            item.put("soldQty", 0);
            item.put("revenue", BigDecimal.ZERO);
            item.put("ticketRevenue", e.getValue());
            item.put("revenueTotal", e.getValue());
            item.put("costPrice", null);
            item.put("costPriceText", "本期未出库");
            // No order cost is missing here. Ticket matching is a separate profit eligibility fact.
            item.put("costAmount", BigDecimal.ZERO);
            item.put("missingCost", 0);
            item.put("profit", null);
            item.put("profitText", "本期只有购票收入，没有兑票记录");
            item.put("profitRateText", "—");
            items.add(item);
        }

        Map<String, Object> data = new HashMap<>();
        data.put("from", start.toString());
        data.put("to", end.toString());
        data.put("items", items);
        // 收入按来源分开给（站长能看出钱从哪来）：订单侧 = 水费，仅非水票单；
        // 水票侧 = 客户买票时的实收。totalRevenue 是两者之和，页面必须能对上这一层加法。
        BigDecimal orderRevenue = totalRevenue;
        BigDecimal revenueAll = orderRevenue.add(ticketRevenue);
        data.put("orderRevenue", orderRevenue);
        data.put("ticketRevenue", ticketRevenue);
        data.put("totalRevenue", revenueAll);
        data.put("incomeBasisNote", "含尚未收款的订单水费、服务费与已收票款，不等于到账现金。");
        // 日期范围沿用既有口径；购票与兑水成本的逐批对应不由日期或商品数量推定。
        data.put("periodBasisNote", "订单按下单日，购票按原入账日扣除该批已退票款。兑水成本可能跨期。");
        boolean costComplete = missingCostKinds == 0;
        data.put("totalCost", costComplete ? totalCost : null);
        data.put("costComplete", costComplete);
        data.put("missingCostKinds", missingCostKinds);
        data.put("costBasisNote", COST_BASIS_NOTE);
        // 缺失历史成本不催填、不追算；只说明本期采用收入视图。
        data.put("missingCostHint", missingCostKinds > 0
                ? "本期成本未完整记录，利润暂不显示；收入与合作款仍可单独核对。"
                : null);

        // ===== 净利（2026-09-19）：同一批订单的 收入 − 成本 − 工钱 =====
        // ⚠️ 三个数字必须来自**同一订单集合**（结算站 + 排除已取消 + 同一时间窗），
        // 混两批单算出来的净利没有意义 —— 前两个查询的判据与 grossProfitByProduct 逐字一致。
        Map<String, Object> fees = grossProfitMapper.orderCountAndFees(stationId,
                start.atStartOfDay(), end.plusDays(1).atStartOfDay());
        Map<String, Object> wageRow = grossProfitMapper.wageOfOrders(stationId,
                start.atStartOfDay(), end.plusDays(1).atStartOfDay());
        int orderCount = fees == null || fees.get("orderCount") == null
                ? 0 : ((Number) fees.get("orderCount")).intValue();
        Number bucketQty = fees == null ? null : (Number) fees.get("deliveryBucketQty");
        Number bucketUnknownOrders = fees == null ? null : (Number) fees.get("deliveryBucketUnknownOrders");
        boolean bucketKnown = bucketQty != null && bucketUnknownOrders != null && bucketUnknownOrders.longValue() == 0L;
        Long deliveryBucketQty = bucketKnown ? bucketQty.longValue() : null;
        BigDecimal deliveryFee = fees == null ? BigDecimal.ZERO : dec(fees.get("deliveryFee"));
        BigDecimal floorFee = fees == null ? BigDecimal.ZERO : dec(fees.get("floorFee"));
        BigDecimal wage = wageRow == null ? BigDecimal.ZERO : dec(wageRow.get("wage"));
        boolean hasTicketOrders = fees != null && dec(fees.get("ticketOrderCount")).signum() > 0;
        boolean ticketReceiptDateUnknown = grossProfitMapper.hasRefundedTicketWithUnknownReceiptDate(
                stationId, start.atStartOfDay(), end.plusDays(1).atStartOfDay()) > 0;
        boolean profitComparable = !hasTicketReceipts && !hasTicketOrders && !ticketReceiptDateUnknown;
        String unavailableReason = ticketReceiptDateUnknown ? "部分已退购票记录的原收款日期待核对，利润暂不显示。"
                : !profitComparable ? TICKET_PROFIT_NOTE
                : !costComplete ? "本期成本不全，利润暂不显示。" : null;
        boolean showProfit = costComplete && profitComparable;
        if (!showProfit) {
            for (Map<String, Object> item : items) {
                item.put("profit", null);
                item.put("profitText", unavailableReason);
                item.put("profitRateText", "—");
            }
        }
        // 收入合计 = 订单收入（水费 + 配送费 + 楼层费）+ 水票收入（买票实收）。
        // ⚠️ **不含押金**（押金是可退的负债，不是收入）。
        // 配送费 / 楼层费只算非水票单 —— 票单的那部分已被票抵掉、钱在购票时收过（见 GrossProfitMapper）。
        BigDecimal totalIncome = revenueAll.add(deliveryFee).add(floorFee);
        // ⚠️ 缺成本时净利**也必须为 null**（与 totalProfit 同一条命）：
        // 成本按 0 计会让净利凭空多出整整一个进货成本，那比不显示更糟。
        BigDecimal orderIncome = orderRevenue.add(deliveryFee).add(floorFee);
        BigDecimal netProfit = showProfit ? orderIncome.subtract(totalCost).subtract(wage) : null;

        data.put("orderCount", orderCount);
        data.put("deliveryBucketQty", deliveryBucketQty);
        data.put("deliveryBucketQtyKnown", bucketKnown);
        data.put("deliveryBucketUnknownOrders", bucketUnknownOrders);
        data.put("barrelCount", deliveryBucketQty); // 兼容旧员工端；新员工端必须确认快照契约。
        data.put("deliveryFee", deliveryFee);
        data.put("floorFee", floorFee);
        data.put("totalIncome", totalIncome);
        data.put("orderIncome", orderIncome);
        data.put("profitComparable", profitComparable);
        data.put("ticketReceiptDateUnknown", ticketReceiptDateUnknown);
        data.put("profitUnavailableReason", unavailableReason);
        data.put("totalProfit", showProfit ? revenueAll.subtract(totalCost) : null);
        data.put("wage", wage);
        data.put("netProfit", netProfit);
        data.put("cooperation", cooperationReports.report(stationId,start.atStartOfDay(),end.plusDays(1).atStartOfDay()));
        data.put("profitBasisNote", PROFIT_BASIS_NOTE + "此处为销售口径，合作报酬与登记实款另列，不与净利相加。");
        // 长解释：只给页面底部的「利润怎么算」弹窗用，**不要**铺在报表正文里（[2026-09-26] 产品反馈太罗嗦）
        data.put("helpNote", HELP_NOTE);
        return Result.success(data);
    }

    private static BigDecimal dec(Object v) {
        if (v == null) return BigDecimal.ZERO;
        if (v instanceof BigDecimal bd) return bd;
        return new BigDecimal(v.toString());
    }
}
