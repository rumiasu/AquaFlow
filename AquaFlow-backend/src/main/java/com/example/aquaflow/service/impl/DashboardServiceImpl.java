package com.example.aquaflow.service.impl;

import com.example.aquaflow.constant.OrderStatus;
import com.example.aquaflow.constant.PayMethod;
import com.example.aquaflow.mapper.DashboardMapper;
import com.example.aquaflow.service.DashboardService;
import com.example.aquaflow.util.BusinessTime;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 站长数据看板报表实现。
 *
 * <p>设计要点：</p>
 * <ul>
 *   <li><b>环比自动对齐</b>：查 today 只比昨日同一时刻，查 7d 就比上一个 7 天 —— 同长度周期才有可比性。</li>
 *   <li><b>趋势补零</b>：没有订单的日期也要补 0，否则折线图的横轴会"跳日"，视觉上误判趋势。</li>
 *   <li><b>文案与涨跌方向由后端派生</b>（deltaText / deltaDir），前端只渲染，避免各端各写一套判断。</li>
 *   <li>所有数值在服务端做除零保护，前端不会拿到 NaN/Infinity。</li>
 * </ul>
 */
@Slf4j
@Service
public class DashboardServiceImpl implements DashboardService {

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("MM-dd");
    private static final DateTimeFormatter DAY_FULL = DateTimeFormatter.ofPattern("yyyy-MM-dd");
    private static final int TOP_N = 5;

    @Autowired
    private DashboardMapper dashboardMapper;

    /** [F-16] 注入时钟：这里原先是 {@code LocalDateTime.now()} 直连，跨零点会让"今天/近7天/近30天"的区间端点跟着 JVM 真实时间漂移，测试无法固定。 */
    @Autowired
    private BusinessTime businessTime;

    @Override
    public Map<String, Object> report(Long stationId, String range) {
        LocalDateTime now = businessTime.now();
        LocalDateTime todayStart = now.toLocalDate().atStartOfDay();

        LocalDateTime start;
        LocalDateTime end;
        LocalDateTime prevStart;
        String label;
        String rangeKey;

        switch (range == null ? "" : range) {
            case "today":
                start = todayStart;
                end = now;
                prevStart = start.minusDays(1);
                label = "今日";
                rangeKey = "today";
                break;
            case "30d":
                start = todayStart.minusDays(29);
                end = todayStart.plusDays(1);
                prevStart = start.minusDays(30);
                label = "近30天";
                rangeKey = "30d";
                break;
            case "7d":
            default:
                start = todayStart.minusDays(6);
                end = todayStart.plusDays(1);
                prevStart = start.minusDays(7);
                label = "近7天";
                rangeKey = "7d";
                break;
        }

        LocalDateTime prevEnd = "today".equals(rangeKey) ? now.minusDays(1) : start;
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("range", rangeKey);
        result.put("label", label);
        result.put("startText", start.format(DAY_FULL));
        result.put("endText", now.format(DAY_FULL));
        result.put("asOfText", now.format(DateTimeFormatter.ofPattern("HH:mm")));
        result.put("comparisonNote", "today".equals(rangeKey)
                ? "截至 " + now.format(DateTimeFormatter.ofPattern("HH:mm")) + " · 对比昨日同一时刻"
                : "对比上一完整周期（本期含今日）");
        result.put("orderAmountNote", "统计未取消订单的金额，按下单时间计入，不扣售后退款。时间为北京时间。");

        // ==================== 汇总 + 环比 ====================
        Map<String, Object> cur = dashboardMapper.summary(stationId, start, end);
        Map<String, Object> prev = dashboardMapper.summary(stationId, prevStart, prevEnd);
        int newCustomers = dashboardMapper.countNewCustomers(stationId, start, end);
        int prevNewCustomers = dashboardMapper.countNewCustomers(stationId, prevStart, prevEnd);

        Map<String, Object> barrelCur = toBarrelFlow(dashboardMapper.barrelFlow(stationId, start, end));
        Map<String, Object> barrelPrev = toBarrelFlow(dashboardMapper.barrelFlow(stationId, prevStart, prevEnd));

        Map<String, Object> summary = new LinkedHashMap<>();
        copyBucketMetric(cur, summary);
        summary.put("orderCount", num(cur.get("orderCount")));
        summary.put("completedOrders", num(cur.get("completedOrders")));
        summary.put("cancelledOrders", num(cur.get("cancelledOrders")));
        summary.put("grossAmount", dec(cur.get("grossAmount")));
        summary.put("paidAmount", dec(cur.get("paidAmount")));
        summary.put("pendingAmount", dec(cur.get("pendingAmount")));
        summary.put("activeCustomers", num(cur.get("activeCustomers")));
        summary.put("newCustomers", newCustomers);
        summary.put("barrelsIn", barrelCur.get("in"));
        summary.put("barrelsOut", barrelCur.get("out"));
        // 客单价 = 营业额 / 非取消订单数（服务端算好，前端不做除法）
        summary.put("avgOrderAmount", divide(dec(cur.get("grossAmount")), num(cur.get("orderCount")) - num(cur.get("cancelledOrders"))));
        // 完成率 = 已完成 / 总单
        summary.put("completeRate", rate(num(cur.get("completedOrders")), num(cur.get("orderCount"))));
        // 取消率
        summary.put("cancelRate", rate(num(cur.get("cancelledOrders")), num(cur.get("orderCount"))));
        result.put("summary", summary);

        /*
         * 口径说明（下发给站长界面原样展示）。
         *
         * 为什么必须有：看板上的「订单数 / 营业额」按**结算站**统计（营收归谁，见
         * {@code DashboardMapper.RANGE} 的 coalesce），而订单列表按**归属站**（单挂在谁名下）。
         * 站里一旦发生外派，两个数就不一样 —— **两个口径各自都对**，但页面上一句说明都没有，
         * 站长只能猜其中一个错了。2026-09-27 实测：站1 当天报表 80 单、订单列表 92 单，
         * 差的 12 张正是外派给站2 的单（结算站=2）。
         *
         * ⚠️ 这是**画面上的那一行**：只留"最容易被误读的那一句"，不要写成财务口径教材；
         * 也不要写 markdown 的星号（会原样渲染）。同 ManagerGrossProfitController 的两条提示。
         */
        result.put("scopeNote",
                "外派单计入接单站；订单列表仍按原下单站展示。");

        /*
         * 「订单已付款」这一格的口径说明（2026-09-27 产品裁定 1.b，正本 docs/design/32）。
         *
         * 为什么改的不是算法而是名字：`paidAmount` 的实现
         * （`sum(case when payment_status = 2 then total_amount else 0 end)`，见 DashboardMapper 类注释）
         * **与设计口径逐字一致**，是"已付款订单的金额合计"。错的是界面上的中文名「已收款」——
         * 站长读它 = "本站收到了多少钱"，而两者在**没有外派、也没有预售**时数值相同，
         * 所以一直没被看出来；一旦发生外派（接单站虚增 ¥168 而它一条流水都没有）或有在线购票
         * （¥960 完全看不到）就会分叉。改算法会牵出退款口径与预售口径两问（docs/design/32 §4.3/4.4），
         * 故按 §5 的方案 B：**保留算法、改名、把口径写在画面上**。
         *
         * ⚠️ 同 scopeNote：只留"最容易被误读的那一句"，不写财务教材，也不写 markdown 星号（会原样渲染）。
         */
        result.put("paidAmountNote",
                "订单已付款是已付订单金额，不是现金实收；未兑水票款不计入。");

        // 环比对比表：key -> {current, previous, deltaText, deltaDir}
        Map<String, Map<String, Object>> compare = new LinkedHashMap<>();
        compare.put("deliveryBucketQty", bucketDelta(cur, prev));
        compare.put("orderCount", deltaCount(num(cur.get("orderCount")), num(prev.get("orderCount")), "单", false));
        // 金额上涨是好事，不算 inverted；金额不乘 100 缩放，直接原值返回
        compare.put("grossAmount", deltaAmount(dec(cur.get("grossAmount")), dec(prev.get("grossAmount"))));
        compare.put("paidAmount", deltaAmount(dec(cur.get("paidAmount")), dec(prev.get("paidAmount"))));
        compare.put("newCustomers", deltaCount(newCustomers, prevNewCustomers, "人", false));
        compare.put("barrelsIn", deltaCount(num(barrelCur.get("in")), num(barrelPrev.get("in")), "个", false));
        // 取消率上升是坏事 → inverted=true
        compare.put("cancelledOrders", deltaCount(num(cur.get("cancelledOrders")), num(prev.get("cancelledOrders")), "单", true));
        // 2026-11-09：比较期间在标题说明一次；没有基准记录仍须与零金额区分。
        if (dec(prev.get("grossAmount")).signum() == 0 && num(prev.get("orderCount")) == 0) {
            compare.get("grossAmount").put("deltaText", "无对比记录");
        }
        result.put("compare", compare);

        // ==================== 按天趋势（补零，保证横轴连续） ====================
        List<Map<String, Object>> trend = fillTrend(
                dashboardMapper.dailyTrend(stationId, start, end), start.toLocalDate(), todayStart.toLocalDate().plusDays(1));
        result.put("trend", trend);
        result.put("trendMax", trend.stream().mapToInt(t -> (int) num(t.get("orders"))).max().orElse(0));
        result.put("trendAmountMax", trend.stream().map(t -> dec(t.get("amount")))
                .map(BigDecimal::doubleValue).max(Double::compare).orElse(0d));

        // ==================== 各维度分布 ====================
        result.put("statusDistribution", decorateStatus(dashboardMapper.statusDistribution(stationId, start, end)));
        result.put("payMethodDistribution", decoratePayMethod(dashboardMapper.payMethodDistribution(stationId, start, end)));

        List<Map<String, Object>> products = dashboardMapper.topProducts(stationId, start, end, TOP_N);
        long productQtyTotal = products.stream().mapToLong(p -> num(p.get("qty"))).sum();
        for (Map<String, Object> p : products) {
            long qty = num(p.get("qty"));
            p.put("share", productQtyTotal > 0 ? qty * 100 / productQtyTotal : 0);
            p.put("revenueText", dec(p.get("revenue")).toPlainString());
        }
        result.put("topProducts", products);

        List<Map<String, Object>> customers = dashboardMapper.topCustomers(stationId, start, end, TOP_N);
        for (Map<String, Object> c : customers) {
            c.put("amountText", dec(c.get("amount")).toPlainString());
        }
        result.put("topCustomers", customers);

        List<Map<String, Object>> staff = dashboardMapper.staffPerformance(stationId, start, end);
        for (Map<String, Object> s : staff) {
            copyBucketMetric(s, s);
            long total = num(s.get("totalOrders"));
            s.put("amountText", dec(s.get("amount")).toPlainString());
            s.put("completeRate", rate(num(s.get("completedOrders")), total));
        }
        result.put("staffPerformance", staff);

        // 时段分布补齐 0-23 点
        result.put("hourDistribution", fillHours(dashboardMapper.hourDistribution(stationId, start, end)));

        // 欠桶提醒（瞬时值，与时间段无关）
        result.put("owedCustomers", dashboardMapper.owedCustomers(stationId, TOP_N));

        // 待收款式提醒：待收款金额 > 0 时前端高亮
        result.put("hasPendingAmount", dec(cur.get("pendingAmount")).compareTo(BigDecimal.ZERO) > 0);
        return result;
    }

    // ==================== 私有工具 ====================

    /** Missing historical evidence must survive mapping/JSON as null, never become a false zero. */
    private void copyBucketMetric(Map<String, Object> source, Map<String, Object> target) {
        boolean known = bucketKnown(source);
        target.put("deliveryBucketQty", known ? num(source.get("deliveryBucketQty")) : null);
        target.put("deliveryBucketQtyKnown", known);
        target.put("deliveryBucketUnknownOrders", num(source.get("deliveryBucketUnknownOrders")));
    }

    private void fillBucketPoint(Map<String, Object> source, Map<String, Object> target) {
        if (source == null) {
            target.put("deliveryBucketQty", 0L);
            target.put("deliveryBucketQtyKnown", true);
            target.put("deliveryBucketUnknownOrders", 0L);
        } else {
            copyBucketMetric(source, target);
        }
    }

    private boolean bucketKnown(Map<String, Object> row) {
        return row.get("deliveryBucketQty") instanceof Number
                && num(row.get("deliveryBucketUnknownOrders")) == 0;
    }

    /** Compare only two complete snapshots; incomplete periods have no meaningful percentage or direction. */
    private Map<String, Object> bucketDelta(Map<String, Object> cur, Map<String, Object> prev) {
        boolean currentKnown = bucketKnown(cur), previousKnown = bucketKnown(prev);
        if (currentKnown && previousKnown) {
            Map<String, Object> result = deltaCount(num(cur.get("deliveryBucketQty")), num(prev.get("deliveryBucketQty")), "桶", false);
            result.put("known", true);
            return result;
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("current", currentKnown ? num(cur.get("deliveryBucketQty")) : null);
        result.put("previous", previousKnown ? num(prev.get("deliveryBucketQty")) : null);
        result.put("unit", "桶");
        result.put("known", false);
        result.put("deltaText", "历史桶数不完整");
        result.put("deltaDir", "flat");
        result.put("good", null);
        return result;
    }

    /** 数量型环比：方向与"是好是坏"由后端统一判定（inverted=true 表示上涨是坏事，如取消单数） */
    private Map<String, Object> deltaCount(long cur, long prev, String unit, boolean inverted) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("current", cur);
        m.put("previous", prev);
        m.put("unit", unit);
        if (prev == 0) {
            boolean up = cur > 0;
            m.put("deltaText", up ? "新增" : "持平");
            m.put("deltaDir", up ? "up" : "flat");
            m.put("good", up ? !inverted : null);
            return m;
        }
        long diff = cur - prev;
        if (diff == 0) {
            m.put("deltaPct", 0);
            m.put("deltaText", "持平");
            m.put("deltaDir", "flat");
            m.put("good", null);
            return m;
        }
        long pct = Math.round(Math.abs(diff) * 100.0 / prev);
        m.put("deltaPct", pct);
        m.put("deltaText", (diff > 0 ? "+" : "-") + pct + "%");
        m.put("deltaDir", diff > 0 ? "up" : "down");
        m.put("good", diff > 0 != inverted);
        return m;
    }

    /**
     * 金额型环比：current/previous 原值返回（不做任何缩放），只派生涨跌方向。
     * 金额上涨一律视为"好"。
     */
    private Map<String, Object> deltaAmount(BigDecimal cur, BigDecimal prev) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("current", cur);
        m.put("previous", prev);
        m.put("unit", "元");
        int cmp = cur.compareTo(prev);
        if (prev.signum() == 0) {
            m.put("deltaText", cmp > 0 ? "新增" : cmp < 0 ? "减少" : "持平");
            m.put("deltaDir", cmp > 0 ? "up" : cmp < 0 ? "down" : "flat");
            m.put("good", null);
            return m;
        }
        if (cmp == 0) {
            m.put("deltaText", "持平");
            m.put("deltaDir", "flat");
            m.put("good", null);
            return m;
        }
        long pct = cur.subtract(prev).abs()
                .multiply(BigDecimal.valueOf(100))
                .divide(prev.abs(), 0, RoundingMode.HALF_UP).longValue();
        m.put("deltaPct", pct);
        m.put("deltaText", (cmp > 0 ? "+" : "-") + pct + "%");
        m.put("deltaDir", cmp > 0 ? "up" : "down");
        m.put("good", cmp > 0);
        return m;
    }

    /** 趋势补零：缺数据的日期补 0，让折线横轴连续 */
    private List<Map<String, Object>> fillTrend(List<Map<String, Object>> rows, LocalDate start, LocalDate end) {
        Map<String, Map<String, Object>> byDate = new LinkedHashMap<>();
        if (rows != null) {
            for (Map<String, Object> r : rows) {
                Object dt = r.get("dt");
                byDate.put(dt == null ? "" : String.valueOf(dt).substring(0, 10), r);
            }
        }
        List<Map<String, Object>> out = new ArrayList<>();
        for (LocalDate d = start; !d.isAfter(end.minusDays(1)); d = d.plusDays(1)) {
            String key = d.format(DAY_FULL);
            Map<String, Object> row = byDate.get(key);
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("date", key);
            m.put("label", d.format(DAY));
            m.put("orders", row != null ? num(row.get("cnt")) : 0);
            m.put("amount", row != null ? dec(row.get("amount")) : BigDecimal.ZERO);
            fillBucketPoint(row, m);
            out.add(m);
        }
        return out;
    }

    /** 时段分布补齐 0-23 点 */
    private List<Map<String, Object>> fillHours(List<Map<String, Object>> rows) {
        Map<Integer, Map<String, Object>> byHour = new LinkedHashMap<>();
        if (rows != null) {
            for (Map<String, Object> r : rows) {
                byHour.put(((Number) r.get("hr")).intValue(), r);
            }
        }
        List<Map<String, Object>> out = new ArrayList<>();
        for (int h = 0; h < 24; h++) {
            Map<String, Object> row = byHour.get(h);
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("hour", h);
            m.put("label", String.format("%02d", h));
            m.put("orders", row != null ? num(row.get("cnt")) : 0L);
            fillBucketPoint(row, m);
            out.add(m);
        }
        return out;
    }

    private List<Map<String, Object>> decorateStatus(List<Map<String, Object>> rows) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (rows == null) return out;
        long total = rows.stream().mapToLong(r -> num(r.get("cnt"))).sum();
        for (Map<String, Object> r : rows) {
            int status = (int) num(r.get("status"));
            long cnt = num(r.get("cnt"));
            Map<String, Object> m = new LinkedHashMap<>(r);
            m.put("statusText", OrderStatus.textOf(status));
            m.put("share", total > 0 ? Math.round(cnt * 100.0 / total) : 0);
            out.add(m);
        }
        return out;
    }

    private List<Map<String, Object>> decoratePayMethod(List<Map<String, Object>> rows) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (rows == null) return out;
        long total = rows.stream().mapToLong(r -> num(r.get("cnt"))).sum();
        for (Map<String, Object> r : rows) {
            Object method = r.get("method");
            int m = method == null ? -1 : ((Number) method).intValue();
            long cnt = num(r.get("cnt"));
            Map<String, Object> x = new LinkedHashMap<>(r);
            x.put("methodText", m >= 0 ? PayMethod.textOf(m) : "其他");
            x.put("amountText", dec(r.get("amount")).toPlainString());
            x.put("share", total > 0 ? Math.round(cnt * 100.0 / total) : 0);
            out.add(x);
        }
        return out;
    }

    private Map<String, Object> toBarrelFlow(List<Map<String, Object>> rows) {
        long in = 0;
        long out = 0;
        if (rows != null) {
            for (Map<String, Object> r : rows) {
                int type = (int) num(r.get("type"));
                long qty = num(r.get("qty"));
                if (type == 1) in = qty;
                else if (type == 2) out = qty;
            }
        }
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("in", in);
        m.put("out", out);
        return m;
    }

    private long num(Object v) {
        return v instanceof Number ? ((Number) v).longValue() : 0L;
    }

    private BigDecimal dec(Object v) {
        if (v == null) return BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
        if (v instanceof BigDecimal) return ((BigDecimal) v).setScale(2, RoundingMode.HALF_UP);
        return new BigDecimal(String.valueOf(v)).setScale(2, RoundingMode.HALF_UP);
    }

    private BigDecimal divide(BigDecimal a, long b) {
        if (b <= 0) return BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
        return a.divide(BigDecimal.valueOf(b), 2, RoundingMode.HALF_UP);
    }

    /** 百分比（0-100）四舍五入，除零安全。11.76% 应显示 12% 而不是截断成 11% */
    private long rate(long part, long total) {
        if (total <= 0) return 0;
        return Math.round(part * 100.0 / total);
    }
}
