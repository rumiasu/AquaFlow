package com.example.aquaflow.service;

import com.example.aquaflow.constant.PayMethod;
import com.example.aquaflow.constant.PaymentStatus;
import com.example.aquaflow.dto.RetailPromotionTier;
import com.example.aquaflow.entity.PaymentRecord;
import com.example.aquaflow.exception.BusinessException;
import com.example.aquaflow.mapper.*;
import com.example.aquaflow.mapper.TicketGroupItemMapper.Item;
import com.example.aquaflow.payment.MockPaymentPolicy;
import com.example.aquaflow.util.BarrelScope;
import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.*;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** One receipt covers all selected tickets. Each line retains its product, quantity and paid price. */
@Service
@RequiredArgsConstructor
public class TicketGroupPurchaseService {
    private final RetailPromotionGroupService groups;
    private final ProductMapper products;
    private final StationMapper stations;
    private final InventoryMapper inventory;
    private final BarrelBusinessPolicy barrelPolicy;
    private final BarrelLedgerService barrels;
    private final TicketPurchaseFenceService fences;
    private final PaymentRecordMapper payments;
    private final TicketGroupItemMapper lines;
    private final MockPaymentPolicy mockPolicy;

    public record Selection(Long productId, Integer quantity, BigDecimal unitPrice) {}
    public record Request(Long stationId, String groupId, List<Selection> items, Integer paymentMethod,
                          String idempotencyKey, BigDecimal expectedAmount, List<Selection> expectedItems) {}
    public record Quote(Long stationId, String groupId, String groupName, int quantity, int minQty,
                        BigDecimal amount, List<Item> items) {}

    public void attachResult(PaymentRecord payment, Map<String,Object> result) {
        var saved = lines.snapshot(payment.getId());
        if (saved != null) {
            result.put("groupId", saved.groupId());
            result.put("groupName", saved.groupName());
            result.put("minQty", saved.minQty());
            result.put("items", lines.items(payment.getId()));
        }
    }

    public List<PaymentRecord> attachReceipts(List<PaymentRecord> payments) {
        var ids = payments.stream().filter(p -> p.getTicketWaterTypeId() == null && p.getTicketQty() != null && p.getTicketQty() > 0)
                .map(PaymentRecord::getId).toList();
        var details = receiptItems(ids);
        payments.forEach(p -> p.setTicketGroupItems(details.get(p.getId())));
        return payments;
    }

    /** Caller passes only the IDs on the page already scoped to the authenticated station/customer. */
    public Map<Long,List<Map<String,Object>>> receiptItems(List<Long> ids) {
        Map<Long,List<Map<String,Object>>> result = new HashMap<>();
        if (!ids.isEmpty()) {
            for (var row : lines.receiptItems(ids)) {
                long id = ((Number)row.remove("paymentId")).longValue();
                result.computeIfAbsent(id, unused -> new ArrayList<>()).add(row);
            }
        }
        return result;
    }

    private SortedMap<Long, Integer> quantities(Request request) {
        var result = new TreeMap<Long, Integer>();
        if (request.stationId() == null || request.groupId() == null || request.groupId().isBlank()
                || request.items() == null || request.items().isEmpty() || request.items().size() > RetailPromotionGroupService.MAX_TICKET_QUANTITY) {
            throw new BusinessException("请选择水站、活动和水票");
        }
        long total = 0;
        for (var item : request.items()) {
            if (item == null || item.productId() == null || item.quantity() == null || item.quantity() <= 0
                    || result.put(item.productId(), item.quantity()) != null) throw new BusinessException("请核对每款水票和张数");
            total += item.quantity();
        }
        if (total > RetailPromotionGroupService.MAX_TICKET_QUANTITY)
            throw new BusinessException("单次购买水票不能超过 " + RetailPromotionGroupService.MAX_TICKET_QUANTITY + " 张");
        return result;
    }

    @Transactional(readOnly = true)
    public Quote quote(long customer, Request request) {
        var quantities = quantities(request);
        var station = stations.getById(request.stationId());
        if (station == null || !Integer.valueOf(1).equals(station.getStatus())) throw new BusinessException("水站已停业，暂不能买票");
        var group = groups.activeTicketGroup(request.stationId(), request.groupId());
        int count = quantities.values().stream().mapToInt(Integer::intValue).sum();
        var memberTiers = new HashMap<Long, List<RetailPromotionTier>>();
        group.members().forEach(member -> memberTiers.put(member.productId(), member.promotionTiers()));
        List<Item> items = new ArrayList<>();
        BigDecimal total = BigDecimal.ZERO;
        int threshold = 0;
        for (var entry : quantities.entrySet()) {
            long productId = entry.getKey();
            var tiers = memberTiers.get(productId);
            if (tiers == null) throw new BusinessException("所选水票没有参加同一个活动");
            var tier = tiers.stream().filter(t -> t.minQty().intValueExact() <= count)
                    .max(Comparator.comparing(RetailPromotionTier::minQty))
                    .orElseThrow(() -> new BusinessException("所选张数还未达到活动门槛"));
            threshold = tier.minQty().intValueExact();
            var product = products.getById(productId);
            var inv = inventory.getByStationAndProduct(request.stationId(), productId);
            if (product == null || !BarrelScope.isBarrel(product) || !Integer.valueOf(1).equals(product.getStatus())
                    || product.getOwnerStationId() != null && !product.getOwnerStationId().equals(request.stationId())
                    || inv == null || !Integer.valueOf(1).equals(inv.getEnabled())) {
                throw new BusinessException("其中一款水已停售，请重新选择");
            }
            String name = inv.displayName(product);
            if (barrelPolicy.isEnabled() && barrels.rightQty(customer, request.stationId(), productId) <= 0) {
                throw new BusinessException("请先办理「" + name + "」的桶押金，再买这款水票");
            }
            BigDecimal amount = tier.unitPrice().multiply(BigDecimal.valueOf(entry.getValue()));
            total = total.add(amount);
            items.add(new Item(productId, name, entry.getValue(), tier.unitPrice(), amount));
        }
        if (total.signum() <= 0 || total.compareTo(new BigDecimal("99999999.99")) > 0) throw new BusinessException("本次购票金额超出支持范围");
        return new Quote(request.stationId(), group.id(), group.name(), count, threshold, total, items);
    }

    @Transactional
    public PaymentRecord purchase(long customer, Request request) {
        var selected = quantities(request);
        String key = request.idempotencyKey() == null ? null : request.idempotencyKey().trim();
        if (!Objects.equals(request.paymentMethod(), PayMethod.WECHAT) && !Objects.equals(request.paymentMethod(), PayMethod.CASH)) {
            throw new BusinessException("购票支持微信或现金收款");
        }
        fences.requireOpen(customer, key);
        var prior = payments.getByCustomerAndIdempotencyKeyForUpdate(customer, key);
        if (prior != null) {
            var snapshot = lines.snapshot(prior.getId());
            if (snapshot == null || !snapshot.groupId().equals(request.groupId()) || !request.stationId().equals(prior.getStationId())
                    || !request.paymentMethod().equals(prior.getPaymentMethod())) throw new BusinessException("该购买编号已经用于其他购买，请查回原款");
            requireConfirmed(request, selected, prior.getAmount(), lines.items(prior.getId()));
            return prior;
        }
        Quote quote = quote(customer, request);
        requireConfirmed(request, selected, quote.amount(), quote.items());
        var payment = new PaymentRecord();
        payment.setCustomerId(customer);
        payment.setStationId(request.stationId());
        payment.setPaymentMethod(request.paymentMethod());
        payment.setIdempotencyKey(key);
        payment.setStatus(PaymentStatus.PENDING);
        payment.setAmount(quote.amount());
        payment.setTicketQty(quote.quantity());
        payment.setNote("混款购票 · " + quote.groupName() + " · 满 " + quote.minQty() + " 张档");
        mockPolicy.prepare(payment);
        payment.setCreateTime(LocalDateTime.now());
        payment.setUpdateTime(payment.getCreateTime());
        payments.insert(payment);
        for (var item : quote.items()) lines.insert(payment.getId(), quote.groupId(), quote.groupName(), quote.minQty(), item);
        return payment;
    }

    private void requireConfirmed(Request request, Map<Long, Integer> selected, BigDecimal amount, List<Item> items) {
        var prices = new HashMap<Long, BigDecimal>();
        if (request.expectedItems() != null) {
            for (var item : request.expectedItems()) {
                if (item == null || item.quantity() == null || !item.quantity().equals(selected.get(item.productId()))
                        || item.unitPrice() == null || prices.put(item.productId(), item.unitPrice()) != null)
                    throw new BusinessException("请重新核对所选水票");
            }
        }
        if (request.expectedAmount() == null || amount.compareTo(request.expectedAmount()) != 0 || items.size() != selected.size()
                || prices.size() != selected.size() || items.stream().anyMatch(i -> !Integer.valueOf(i.quantity()).equals(selected.get(i.productId()))
                    || !prices.containsKey(i.productId()) || i.unitPrice().compareTo(prices.get(i.productId())) != 0)) {
            throw new BusinessException("水票数量或单价已有变化，请重新报价并确认");
        }
    }
}
