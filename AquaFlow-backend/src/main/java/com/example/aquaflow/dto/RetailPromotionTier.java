package com.example.aquaflow.dto;

import com.example.aquaflow.exception.BusinessException;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/** Quantity and price are specified per selling unit of one station SKU. */
public record RetailPromotionTier(BigDecimal minQty, BigDecimal unitPrice) {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final TypeReference<List<RetailPromotionTier>> TYPE = new TypeReference<>() {};

    public static List<RetailPromotionTier> read(String json) {
        if (json == null) return List.of();
        try {
            return JSON.readValue(json, TYPE);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("无法读取本站商品数量档位", ex);
        }
    }

    public static String validateAndEncode(List<RetailPromotionTier> input, BigDecimal regular, Integer maxPerOrder) {
        if (input.isEmpty()) return null;
        List<RetailPromotionTier> tiers = new ArrayList<>();
        for (var tier : input) {
            if (tier == null || tier.minQty == null || tier.minQty.stripTrailingZeros().scale() > 0
                    || tier.minQty.compareTo(BigDecimal.valueOf(2)) < 0
                    || tier.minQty.compareTo(BigDecimal.valueOf(Integer.MAX_VALUE)) > 0) {
                throw new BusinessException("每档起购数量须为至少2件的整数");
            }
            if (maxPerOrder != null && maxPerOrder > 0 && tier.minQty.intValueExact() > maxPerOrder) {
                throw new BusinessException("起购数量不能超过这款商品的单笔限购 " + maxPerOrder + " 件");
            }
            if (tier.unitPrice == null || tier.unitPrice.signum() <= 0 || tier.unitPrice.stripTrailingZeros().scale() > 2) {
                throw new BusinessException("每档单价须大于0元，最多两位小数");
            }
            tiers.add(new RetailPromotionTier(BigDecimal.valueOf(tier.minQty.intValueExact()), tier.unitPrice.setScale(2)));
        }
        tiers.sort(Comparator.comparing(RetailPromotionTier::minQty));
        BigDecimal previousPrice = regular;
        BigDecimal previousQty = null;
        for (var tier : tiers) {
            if (tier.minQty.equals(previousQty)) throw new BusinessException("各档起购数量不能重复");
            if (tier.unitPrice.compareTo(previousPrice) >= 0) {
                throw new BusinessException("促销单价须低于日常价，购买数量越多，单价应越低");
            }
            previousQty = tier.minQty;
            previousPrice = tier.unitPrice;
        }
        try {
            return JSON.writeValueAsString(tiers);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("无法保存本站商品数量档位", ex);
        }
    }
}
