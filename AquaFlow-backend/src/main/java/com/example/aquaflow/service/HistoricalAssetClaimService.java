package com.example.aquaflow.service;

import com.example.aquaflow.constant.AdjustType;
import com.example.aquaflow.dto.HistoricalAssetClaimDTO;
import com.example.aquaflow.entity.HistoricalAssetClaim;
import com.example.aquaflow.exception.BusinessException;
import com.example.aquaflow.mapper.*;
import com.example.aquaflow.util.AuthContext;
import com.example.aquaflow.util.BarrelScope;
import com.example.aquaflow.util.ProductImageResolver;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.validation.Validator;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.dao.PessimisticLockingFailureException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;

/**
 * 一次性历史资产追加认领。已提交清单不可由审核者改写；核对不一致则驳回重申请或沿既有调整订正。
 * 审核 CAS、建绑定与各账本写入共用一个事务，不产生订单、付款流水或渠道交易。
 */
@Service
public class HistoricalAssetClaimService {
    private final HistoricalAssetClaimMapper claims;
    private final CustomerStationConfigMapper bindings;
    private final StationMapper stations;
    private final CustomerMapper customers;
    private final ProductMapper products;
    private final InventoryMapper inventories;
    private final BarrelLedgerService barrels;
    private final StationAdjustmentService adjustments;
    private final ObjectMapper json=new ObjectMapper();
    private final Validator validator;
    private final ProductImageResolver images;
    private final PlatformTransactionManager transactions;

    public HistoricalAssetClaimService(HistoricalAssetClaimMapper claims,CustomerStationConfigMapper bindings,
        StationMapper stations,CustomerMapper customers,ProductMapper products,InventoryMapper inventories,BarrelLedgerService barrels,
        StationAdjustmentService adjustments,Validator validator,ProductImageResolver images,PlatformTransactionManager transactions) {
        this.claims=claims;this.bindings=bindings;this.stations=stations;this.customers=customers;this.products=products;
        this.inventories=inventories;this.barrels=barrels;this.adjustments=adjustments;this.validator=validator;this.images=images;this.transactions=transactions;
    }

    @Transactional(rollbackFor=Exception.class)
    public HistoricalAssetClaim submit(HistoricalAssetClaimDTO request) {
        Long customer=AuthContext.requireCustomerId();
        validate(request);
        var canonical=canonical(request);
        String payload=write(canonical), digest=digest(payload);
        lockCustomer(customer);
        var existing=claims.byToken(customer,canonical.clientToken());
        if(existing!=null) {
            if(!digest.equals(existing.getRequestDigest())) throw new BusinessException("同一申请凭据不能用于不同清单");
            return existing; // 原请求恢复不受后续商品/水站配置变化影响。
        }
        requireAssets(canonical);
        Long photoStation=claims.photoStation(customer,canonical.clientToken());
        if(photoStation!=null&&!photoStation.equals(canonical.stationId())) throw new BusinessException("照片与水站不一致，请重新选择照片");
        if(stations.getById(canonical.stationId())==null) throw new BusinessException("水站不存在");
        validateProducts(canonical);
        if(claims.active(customer,canonical.stationId())!=0) throw new BusinessException("本站已有待核对或已生效认领，请查看原申请");
        var claim=new HistoricalAssetClaim();
        claim.setCustomerId(customer);claim.setStationId(canonical.stationId());claim.setClientToken(canonical.clientToken());
        claim.setRequestDigest(digest);claim.setRequestJson(payload);
        if(claims.insert(claim)!=1) throw new BusinessException("申请未保存，请用原凭据重试");
        return claims.get(claim.getId());
    }

    public HistoricalAssetClaim mine(Long id) {
        Long customer=AuthContext.requireCustomerId();var claim=claims.get(id);
        if(claim==null||!customer.equals(claim.getCustomerId())) throw new BusinessException("申请不存在或无权访问");
        return claim;
    }
    public List<HistoricalAssetClaim> listMine(Long station) { return claims.mine(AuthContext.requireCustomerId(),station); }
    public List<HistoricalAssetClaimDTO.ProductOption> catalog(Long station) {
        AuthContext.requireCustomerId();
        if(station==null||stations.getById(station)==null) throw new BusinessException("水站不存在");
        return claims.catalog(station).stream().map(p -> new HistoricalAssetClaimDTO.ProductOption(
            p.id(),p.name(),p.spec(),p.category(),null,images.resolve(p.imageObjectName()))).toList();
    }
    public List<HistoricalAssetClaim> pending() {
        Long station = managerStation();
        var rows = claims.pending(station);
        attachManagerNames(rows, station);
        return rows;
    }

    public int pendingCount() { return claims.countPending(managerStation()); }

    public HistoricalAssetClaim managerDetail(Long id) {
        Long station=managerStation();var claim=claims.get(id);
        if(claim==null||!station.equals(claim.getStationId())) throw new BusinessException("申请不存在或无权访问");
        attachManagerNames(List.of(claim), station);
        return claim;
    }

    private void attachManagerNames(List<HistoricalAssetClaim> rows, Long stationId) {
        if (rows.isEmpty()) return;
        var station = stations.getById(stationId);
        var names = new HashMap<Long, String>();
        for (var row : customers.namesOfStationCustomers(rows.stream().map(HistoricalAssetClaim::getCustomerId).distinct().toList(), stationId)) {
            if (row.get("id") instanceof Number id && row.get("name") instanceof String name) names.put(id.longValue(), name);
        }
        for (var row : rows) {
            row.setStationName(station == null ? null : station.getName());
            row.setCustomerName(names.get(row.getCustomerId()));
        }
    }

    public HistoricalAssetClaim review(Long id,HistoricalAssetClaimDTO.Review request) {
        // 2026-11-08：不同客户的空批次区间仍可能发生死锁；必须完整回滚后重试原决定。
        // 被别的事务调用时不能在已失败事务中循环，异常交给真正的最外层处理。
        if(TransactionSynchronizationManager.isActualTransactionActive()) return reviewInternal(id,request);
        for(int attempt=0;attempt<5;attempt++) {
            try {
                return new TransactionTemplate(transactions).execute(status -> reviewInternal(id,request));
            } catch(PessimisticLockingFailureException conflict) {
                if(attempt==4) throw new BusinessException("认领正在处理中，请用原决定重试");
            }
        }
        throw new IllegalStateException("unreachable claim retry state");
    }

    private HistoricalAssetClaim reviewInternal(Long id,HistoricalAssetClaimDTO.Review request) {
        Long station=managerStation();validate(request);
        String note=request.note()==null?null:request.note().trim();
        if(!request.approve()&&(note==null||note.isEmpty())) throw new BusinessException("驳回请说明核对差异");
        var observed=claims.get(id);
        if(observed==null||!station.equals(observed.getStationId())) throw new BusinessException("申请不存在或无权访问");
        lockCustomer(observed.getCustomerId());
        var claim=claims.lock(id);
        String target=request.approve()?"APPROVED":"REJECTED";
        if(!"PENDING".equals(claim.getStatus())) {
            if(target.equals(claim.getStatus())&&Objects.equals(note,claim.getReviewNote())) return claim;
            throw new BusinessException("申请已处理，请查看原结果");
        }
        if(request.approve()) {
            var snapshot=read(claim.getRequestJson());
            validate(snapshot);
            // 旧快照仍原样留存；仅实物数量的旧申请不能变成空入账的“已生效”。
            snapshot=canonical(snapshot);requireAssets(snapshot);validateProducts(snapshot);
            // 不扩展通用资产调整的资格。只在本次核对事务中建关系；失败时关系也回滚。
            bindings.ensureExists(claim.getCustomerId(),station);
            for(var item:snapshot.items()) if(item.rights().signum()>0)
                barrels.lockRights(claim.getCustomerId(),station,item.productId());
            if(claims.decide(id,target,AuthContext.getUserId(),note)!=1) throw new BusinessException("申请已被处理");
            postAssets(claim,snapshot);
        } else if(claims.decide(id,target,AuthContext.getUserId(),note)!=1) throw new BusinessException("申请已被处理");
        return claims.get(id);
    }

    private void postAssets(HistoricalAssetClaim claim,HistoricalAssetClaimDTO snapshot) {
        for(var item:snapshot.items()) {
            int e=item.rights().intValueExact(),tickets=item.tickets().intValueExact();
            if(e>0) post(claim,AdjustType.BARREL_GRANT,item.productId(),e,null,item.unitPrice());
            // 2026-11-08：认领只追加资产，不能把旧 held 推成差额或重写已有 over。
            if(tickets>0) post(claim,AdjustType.TICKET_GRANT,item.productId(),tickets,null,null);
        }
        if(snapshot.depositBalance().signum()>0) post(claim,AdjustType.DEPOSIT_GRANT,null,null,snapshot.depositBalance(),null);
    }
    private void post(HistoricalAssetClaim claim,String type,Long product,Integer qty,BigDecimal amount,BigDecimal price) {
        // 服务端唯一凭据；真实历史押金走 MANUAL_GRANT，不当成新实收或虚构线上原款。
        String token="CLAIM-"+claim.getId()+"-"+type+"-"+(product==null?0:product);
        var adjustment=adjustments.create(claim.getCustomerId(),type,product,qty,amount,price,
            "历史资产认领 #"+claim.getId(),null,token);
        adjustments.execute(adjustment.getId());
    }

    private void validateProducts(HistoricalAssetClaimDTO request) {
        for(var item:request.items()) {
            var product=products.getById(item.productId());
            if(product==null||inventories.getByStationAndProduct(request.stationId(),item.productId())==null
                ||(product.getOwnerStationId()!=null&&!request.stationId().equals(product.getOwnerStationId())))
                throw new BusinessException("认领商品不属于本站");
            if(item.rights().signum()>0&&!BarrelScope.isBarrel(product))
                throw new BusinessException("非桶装商品不能认领桶资产");
        }
    }
    private HistoricalAssetClaimDTO canonical(HistoricalAssetClaimDTO r) {
        Set<Long> seen=new HashSet<>();
        List<HistoricalAssetClaimDTO.Item> items=new ArrayList<>();
        for(var item:r.items()) {
            if(!seen.add(item.productId())) throw new BusinessException("同一商品只能填写一行");
            int e=quantity(item.rights()),t=quantity(item.tickets());
            BigDecimal legacyHeld=item.held()==null?null:BigDecimal.valueOf(quantity(item.held()));
            if(item.unitPrice()!=null&&item.unitPrice().multiply(BigDecimal.valueOf(e)).compareTo(new BigDecimal("99999999.99"))>0)
                throw new BusinessException("桶金额超出可保存范围");
            items.add(new HistoricalAssetClaimDTO.Item(item.productId(),BigDecimal.valueOf(e),legacyHeld,BigDecimal.valueOf(t),
                item.unitPrice()==null?null:item.unitPrice().setScale(2)));
        }
        items.sort(Comparator.comparing(HistoricalAssetClaimDTO.Item::productId));
        return new HistoricalAssetClaimDTO(r.stationId(),r.clientToken(),true,r.depositBalance().setScale(2),r.note().trim(),List.copyOf(items));
    }
    private void requireAssets(HistoricalAssetClaimDTO request) {
        // 放在原键恢复之后，旧 held-only 申请仍能查回、驳回，但不能新建或批准空资产。
        if(request.depositBalance().signum()==0&&request.items().stream()
            .noneMatch(item -> item.rights().signum()>0||item.tickets().signum()>0))
            throw new BusinessException("请填写需要核对的历史桶资产、押金或水票；仅实物数量的旧申请请驳回后重新填写");
    }
    private int quantity(BigDecimal value) { try{return value.intValueExact();}catch(ArithmeticException e){throw new BusinessException("数量须为可保存的非负整数");} }
    private void validate(Object value) {
        if(value==null||!validator.validate(value).isEmpty()) throw new BusinessException("请完整确认认领清单，金额按分、数量按整数填写");
    }
    private void lockCustomer(Long customer) { if(claims.lockCustomer(customer)==null) throw new BusinessException("客户不存在"); }
    private Long managerStation() {
        if(!"STATION_MANAGER".equals(AuthContext.requireStaffRole())) throw new BusinessException("仅站长可核对认领");
        return AuthContext.requireStationId();
    }
    private String write(HistoricalAssetClaimDTO value) { try{return json.writeValueAsString(value);}catch(Exception e){throw new IllegalStateException("认领快照写入失败",e);} }
    private HistoricalAssetClaimDTO read(String value) { try{return json.readValue(value,HistoricalAssetClaimDTO.class);}catch(Exception e){throw new IllegalStateException("认领快照读取失败",e);} }
    private String digest(String payload) {
        try{return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(payload.getBytes(StandardCharsets.UTF_8)));}
        catch(java.security.NoSuchAlgorithmException e){throw new IllegalStateException(e);}
    }
}
