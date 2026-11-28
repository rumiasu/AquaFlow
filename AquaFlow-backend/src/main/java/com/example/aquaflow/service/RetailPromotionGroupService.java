package com.example.aquaflow.service;

import com.example.aquaflow.dto.RetailPromotionTier;
import com.example.aquaflow.entity.Inventory;
import com.example.aquaflow.exception.BusinessException;
import com.example.aquaflow.mapper.InventoryMapper;
import com.example.aquaflow.mapper.ProductMapper;
import com.example.aquaflow.util.PriceUtil;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.util.*;

@Service
public class RetailPromotionGroupService {
    public static final int MAX_TICKET_QUANTITY = 5000;
    public record Member(Long productId, List<RetailPromotionTier> promotionTiers) {}
    public record Group(String id, String name, Integer category, List<Member> members) {}

    private final InventoryMapper inventory;
    private final ProductMapper products;

    public RetailPromotionGroupService(InventoryMapper inventory, ProductMapper products) {
        this.inventory = inventory;
        this.products = products;
    }

    public List<Group> list(Long station) {
        Map<String,List<Inventory>> groups = new LinkedHashMap<>();
        for (Inventory member : inventory.promotionMembers(station, null)) {
            groups.computeIfAbsent(member.getPromotionGroupId(), ignored -> new ArrayList<>()).add(member);
        }
        return groups.values().stream().map(RetailPromotionGroupService::groupOf).toList();
    }

    private static Group groupOf(List<Inventory> rows) {
        Inventory first = rows.get(0);
        var members = rows.stream().map(row -> new Member(row.getProductId(),
                RetailPromotionTier.read(row.getGroupPromotionTiersJson()))).toList();
        return new Group(first.getPromotionGroupId(), first.getPromotionGroupName(), Integer.valueOf(first.getCategory()), members);
    }

    public Group get(Long station, String id) {
        if (id == null || id.isBlank()) throw new BusinessException("请选择活动");
        var rows = inventory.promotionMembers(station, id);
        if (rows.isEmpty()) throw new BusinessException("本站没有这项活动，请重新读取");
        return groupOf(rows);
    }

    public Group activeTicketGroup(Long stationId, String groupId) {
        Group group = get(stationId, groupId);
        if (!Integer.valueOf(1).equals(group.category())) throw new BusinessException("请选本站的水票活动");
        return group;
    }

    @Transactional(rollbackFor = Exception.class)
    public Group save(Long station, Group request) {
        String name = request.name() == null ? "" : request.name().strip();
        if (name.isEmpty() || name.length() > 100) throw new BusinessException("请填写不超过100字的活动名称");
        if (request.members() == null || request.members().size() < 2) throw new BusinessException("请至少选两款参加活动的商品");
        inventory.lockPromotionStation(station);
        Group previous = request.id() == null ? null : get(station, request.id());
        String id = previous == null ? UUID.randomUUID().toString() : previous.id();
        Map<Long,Member> ordered = new TreeMap<>();
        for (Member member : request.members()) {
            if (member == null || member.productId() == null || member.promotionTiers() == null || member.promotionTiers().isEmpty())
                throw new BusinessException("请为每款商品填写活动档位");
            if (ordered.put(member.productId(), member) != null) throw new BusinessException("参加活动的商品不能重复");
        }
        Map<Long,String> prices = new LinkedHashMap<>();
        List<BigDecimal> thresholds = null;
        long combinedLimit = 0;
        boolean allProductsLimited = true;
        Integer category = previous == null ? null : previous.category();
        for (Member member : ordered.values()) {
            var product = products.getByIdWithInventory(member.productId(), station);
            var row = inventory.getByStationAndProductForUpdate(station, member.productId());
            if (product == null || !Integer.valueOf(1).equals(product.getStatus()) || row == null || !Integer.valueOf(1).equals(row.getEnabled()))
                throw new BusinessException("请选择本站已上架的商品");
            if (row.getPromotionGroupId() != null && !id.equals(row.getPromotionGroupId()))
                throw new BusinessException(product.getName() + "已参加其他活动");
            if (!(Integer.valueOf(1).equals(product.getCategory()) || Integer.valueOf(2).equals(product.getCategory()))
                    || (category != null && !category.equals(product.getCategory())))
                throw new BusinessException("一次性包装和循环桶请分别设置活动");
            category = product.getCategory();
            Integer limit = product.getMaxPerOrder();
            if (limit == null || limit <= 0) allProductsLimited = false;
            else combinedLimit += limit;
            BigDecimal regular = PriceUtil.regularPrice(product.getPrice(), row.getSalePrice());
            BigDecimal base = category == 1 ? PriceUtil.ticketPrice(regular, product.getReferenceTicketPrice(), row.getTicketPrice()) : regular;
            String json = RetailPromotionTier.validateAndEncode(member.promotionTiers(), base, null);
            var quantities = RetailPromotionTier.read(json).stream().map(RetailPromotionTier::minQty).toList();
            if (category == 1 && quantities.get(quantities.size()-1).intValueExact() > MAX_TICKET_QUANTITY)
                throw new BusinessException("单次购票最多 " + MAX_TICKET_QUANTITY + " 张，请调低起购张数");
            if (thresholds != null && !thresholds.equals(quantities)) throw new BusinessException("同一活动的起购数量须一致");
            thresholds = quantities;
            prices.put(member.productId(), json);
        }
        if (Integer.valueOf(2).equals(category) && allProductsLimited
                && thresholds.get(thresholds.size()-1).longValueExact() > combinedLimit)
            throw new BusinessException("参加商品的单笔限购合计 " + combinedLimit + " 件，请调低起购数量");
        inventory.clearPromotionGroup(station, id);
        prices.forEach((product, tiers) -> inventory.setPromotionGroup(station, product, id, name, tiers));
        return get(station, id);
    }

    @Transactional(rollbackFor = Exception.class)
    public void end(Long station, String id) {
        inventory.lockPromotionStation(station);
        inventory.clearPromotionGroup(station, id);
    }
}
