package com.example.aquaflow.service;

import com.example.aquaflow.constant.ExceptionCategory;
import com.example.aquaflow.constant.OrderStatus;
import com.example.aquaflow.constant.PaymentStatus;
import com.example.aquaflow.dto.ExceptionCloseoutDTO;
import com.example.aquaflow.entity.*;
import com.example.aquaflow.exception.BusinessException;
import com.example.aquaflow.mapper.*;
import com.example.aquaflow.util.AuthContext;
import com.example.aquaflow.util.OrderTaskAccess;
import com.example.aquaflow.util.StationUtil;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;
import java.math.BigDecimal;
import java.util.*;

/** Non-financial case workflow: no dependency on payments, bucket or ticket write services. */
@Service @RequiredArgsConstructor
public class CaseHandlingService {
    private final CaseHandlingMapper mapper;
    private final FeedbackMapper feedback;
    private final OrderBarrelExceptionMapper exceptions;
    private final BarrelExceptionRecoveryService recovery;
    private final OrderMapper orders;
    private final ConfirmedRefusalMapper refusals;
    private final BarrelBusinessPolicy barrelPolicy;

    private void ready() {
        if(mapper.schemaReady()!=1)throw new BusinessException("处理记录尚未准备好，请联系负责人核对服务更新");
    }
    private static boolean positive(Integer n){return n!=null&&n!=0;}
    private static boolean amount(BigDecimal n){return n!=null&&n.signum()!=0;}
    private static boolean canResolve(OrderBarrelException e) {
        return canRecordNonFinancial(e) && !positive(e.getDiscrepancy());
    }
    private static boolean canRecordNonFinancial(OrderBarrelException e) {
        return "STAFF_RECORDED".equals(e.getStatus()) && !"CUSTOMER_REFUSE".equals(e.getCategory())
            && !positive(e.getWaterOwed())
            && !positive(e.getSuggestedTicketQty()) && !amount(e.getSuggestedCashAmount())
            && !positive(e.getRefundTicketQty()) && !amount(e.getRefundCashAmount()) && !positive(e.getAdjustAssetQty());
    }
    private void authorizeException(OrderBarrelException e) {
        AuthContext.requireManager();
        if(e==null||!AuthContext.requireStationId().equals(e.getStationId()))throw new BusinessException("异常不存在或无权办理");
    }
    private Long authorizeFeedback(Feedback f) {
        if(f==null||f.getCustomerId()==null||f.getRefundType()!=null)throw new BusinessException("普通反馈不存在或无权办理");
        if("customer".equals(AuthContext.getUserType())) {
            if(!f.getCustomerId().equals(AuthContext.requireCustomerId()))throw new BusinessException("反馈不存在或无权查看");
            return null;
        }
        AuthContext.requireManager();Long station=AuthContext.requireStationId();
        if(mapper.related(f.getCustomerId(),station)!=1)throw new BusinessException("反馈不存在或不属于本水站");
        return station;
    }
    private static long version(List<Map<String,Object>> h) {
        return h.stream().mapToLong(x->((Number)x.get("version")).longValue()).max().orElse(0);
    }
    private static boolean closed(List<Map<String,Object>> h) {
        return !h.isEmpty()&&"CLOSE".equals(h.get(h.size()-1).get("action"));
    }
    private Map<String,Object> view(String kind,Long id,Long station) {
        var history=mapper.history(kind,id,station);var out=new LinkedHashMap<String,Object>();
        out.put("kind",kind);out.put("caseId",id);out.put("stationId",station);out.put("version",version(history));
        var visible=history.stream().map(row->{var action=new LinkedHashMap<String,Object>(row);
            action.put("actionText",switch(String.valueOf(row.get("action"))){case "VERIFY"->"已核实";case "RESOLVED"->"已解决";case "NO_ACTION"->"误报／无需处理";case "RETURN_EMPTY"->"已核实归还";case "REPLY"->"水站回复";case "CLOSE"->"回复并结案";default->"处理动作待核实";});return action;}).toList();
        out.put("actions",visible);out.put("closed",closed(history));
        return out;
    }
    public Map<String,Object> exceptionView(Long id) {
        var e=exceptions.getById(id);authorizeException(e);ready();var out=view("EXCEPTION",id,e.getStationId());
        var proof=recovery.evidence(e);
        Long owed=recovery.currentOwed(e,proof);
        boolean pending="STAFF_RECORDED".equals(e.getStatus());
        String topic=ExceptionCategory.handlingTopic(e.getCategory(),e.getType(),e.getStaffNote());
        boolean barrelDifference=Set.of(ExceptionCategory.RETURN_SHORT,ExceptionCategory.RETURN_OVER).contains(topic);
        Orders order=e.getOrderId()==null?null:orders.getById(e.getOrderId());
        boolean overRecorded=canRecordNonFinancial(e) && recovery.overReturnRecorded(e,order);
        boolean canOpenOrder=order!=null && Objects.equals(e.getStationId(),StationUtil.deliveryStation(order))
            && OrderTaskAccess.visibleToEmployee(order);
        out.put("canResolve",canResolve(e)||proof.returned());
        out.put("canRecordOutcome",canResolve(e)||overRecorded);
        out.put("canRecordNoAction",canResolve(e));
        out.put("status",e.getStatus());out.put("statusText",e.getStatusText());
        out.put("canReturnEmpty",BarrelExceptionRecoveryService.canReturnEmpty(proof,owed));
        if(barrelDifference && owed!=null)out.put("currentOwed",owed);
        if(barrelDifference && order!=null && Objects.equals(e.getStationId(),order.getStationId())
                && Objects.equals(e.getCustomerId(),order.getCustomerId()))out.put("customerId",e.getCustomerId());
        if(barrelDifference && e.getDiscrepancy()!=null && e.getDiscrepancy()!=0) {
            out.put("expectedReturn",e.getDeliveryQty());
            out.put("actualReturn",e.getReturnQty());
            out.put("barrelDifference",e.getDiscrepancy());
        }
        if(pending && canOpenOrder && Set.of(ExceptionCategory.RETURN_DAMAGE,ExceptionCategory.RETURN_REFUSE,
                ExceptionCategory.ReportReason.CUSTOMER_UNREACHABLE,ExceptionCategory.ReportReason.ADDRESS_NOT_FOUND).contains(topic)
                && order.getReceiverPhone()!=null && !order.getReceiverPhone().isBlank()) {
            out.put("receiverPhone",order.getReceiverPhone().trim());
        }
        if(order!=null && ExceptionCategory.CUSTOMER_REFUSE.equals(topic)) {
            boolean awaitingPayment=Integer.valueOf(PaymentStatus.PENDING).equals(order.getPaymentStatus());
            out.put("canContinueRefusal",pending && canOpenOrder && awaitingPayment
                && Integer.valueOf(OrderStatus.DELIVERED).equals(order.getStatus())
                && Objects.equals(e.getStationId(),StationUtil.settleStation(order)));
            if(canOpenOrder || Objects.equals(e.getStationId(),StationUtil.settleStation(order))) {
                out.put("paymentStatusText",PaymentStatus.textOf(order.getPaymentStatus()));
            }
            if("WRITE_OFF".equals(e.getManagerAction()) && barrelPolicy.hasSchema()) {
                var refusal=refusals.getCase(order.getId());
                if(refusal!=null && (ExceptionActionEvidence.number(refusal,"asset_station_id")==e.getStationId()
                        || ExceptionActionEvidence.number(refusal,"debt_station_id")==e.getStationId())) {
                    out.put("refusalOrderId",order.getId());
                    out.put("statusText","已确认拒付");
                }
            }
        }
        out.put("handlingHint",overRecorded?"本单多回桶已记入桶账":recovery.hint(e,proof));
        out.put("resolveActionText",proof.returned()?"核实归还并结案":"记录已解决");
        out.put("closed",Set.of("RETURNED","VERIFIED","EXECUTED","IGNORED").contains(e.getStatus()));
        out.put("subjectText",e.getStaffNote());
        out.put("subjectCategory",ExceptionCategory.handlingText(topic));
        out.put("orderId",canOpenOrder?e.getOrderId():null);
        out.put("orderActionText",switch(topic) {
            case ExceptionCategory.STATION_SHORTAGE -> "查看缺水订单";
            case ExceptionCategory.CUSTOMER_REFUSE -> "查看本单收款";
            default -> "查看订单";
        });
        out.put("blockReason",pending && !canResolve(e) && !proof.returned() && !barrelDifference
            && !ExceptionCategory.CUSTOMER_REFUSE.equals(topic)?"请先处理本单缺水或未完成的补偿":"");
        return out;
    }
    public Map<String,Object> feedbackView(Long id) {
        var f=feedback.getById(id);var station=authorizeFeedback(f);ready();var out=view("FEEDBACK",id,station);
        // Each station has its own handling line. Never label one station's closure as global closure.
        if(station==null){out.put("version",0L);out.remove("closed");}
        out.put("canReply",station!=null&&!Boolean.TRUE.equals(out.get("closed")));
        out.put("canClose",out.get("canReply"));
        // 匿名反馈只展示提交者主动填写的原内容，不下发身份、联系方式或客户资料。
        out.put("subjectText",f.getContent());out.put("subjectCategory",f.getCategory());
        out.put("statusText",station==null?"各水站回复记录":Boolean.TRUE.equals(out.get("closed"))?"本站已结案":"本站待处理");
        out.put("blockReason",station!=null&&Boolean.TRUE.equals(out.get("closed"))?"本站已登记结案结果，可查看原回复与处理记录。":"");
        return out;
    }
    private Map<String,Object> replay(String kind,Long id,Long station,ExceptionActionEvidence.Input input) {
        if(!input.key().matches("[A-Za-z0-9_-]{1,64}"))throw new BusinessException("办理编号格式无效，请重新核对原请求");
        var r=mapper.receipt(kind,id,station,AuthContext.getUserId(),input.key());
        if(r!=null){ExceptionActionEvidence.same(r,input);return ExceptionActionEvidence.receipt(r);}return null;
    }
    private Map<String,Object> append(String kind,Long id,Long station,String action,ExceptionActionEvidence.Input input) {
        if(mapper.append(kind,id,station,AuthContext.getUserId(),input.version()+1,action,input.reason(),input.key(),input.digest())!=1)
            throw new BusinessException("处理记录未保存，本次办理未生效");
        return Objects.requireNonNull(replay(kind,id,station,input));
    }
    @Transactional(isolation=Isolation.READ_COMMITTED,rollbackFor=Exception.class)
    public Map<String,Object> resolve(Long id,ExceptionCloseoutDTO dto) {
        AuthContext.requireManager();ready();
        String requested=dto==null || dto.getOutcome()==null?"VERIFY":dto.getOutcome();
        if(!Set.of("VERIFY","RESOLVED","NO_ACTION").contains(requested))
            throw new BusinessException("请选择处理结果");
        var input=ExceptionActionEvidence.input(dto,requested);
        if(input.reason().length()>500)throw new BusinessException("核实理由最多500字");
        var e=exceptions.getByIdForUpdate(id);authorizeException(e);Long station=e.getStationId();
        var old=replay("EXCEPTION",id,station,input);if(old!=null)return old;
        var proof=recovery.evidence(e);
        boolean verifyReturn="VERIFY".equals(requested) && proof.returned();
        boolean overRecorded="RESOLVED".equals(requested) && canRecordNonFinancial(e) && e.getOrderId()!=null
                && recovery.overReturnRecorded(e,orders.getById(e.getOrderId()));
        if(version(mapper.history("EXCEPTION",id,station))!=input.version()||(!canResolve(e)&&!verifyReturn&&!overRecorded))
            throw new BusinessException("异常已有变化或仍有差异、补偿待办，请刷新核对后办理");
        String action=verifyReturn?"RETURN_EMPTY":requested;
        String state=verifyReturn?"RETURNED":"NO_ACTION".equals(requested)?"IGNORED":"VERIFIED";
        if(exceptions.updateDecisionIf(id,"STAFF_RECORDED",action,null,null,null,null,input.reason(),state)!=1)
            throw new BusinessException("异常状态已变化，请刷新核对");
        if(verifyReturn) {
            String reason=input.reason()+"；"+proof.description();
            if(reason.length()>1000)throw new BusinessException("归还凭据较多，请联系水站逐项核对");
            input=new ExceptionActionEvidence.Input(input.key(),reason,input.version(),input.digest());
        }
        return append("EXCEPTION",id,station,action,input);
    }
    @Transactional(isolation=Isolation.READ_COMMITTED,rollbackFor=Exception.class)
    public Map<String,Object> feedbackAct(Long id,ExceptionCloseoutDTO dto,boolean close) {
        AuthContext.requireManager();ready();String action=close?"CLOSE":"REPLY";var input=ExceptionActionEvidence.input(dto,action);
        var f=mapper.lockFeedback(id);Long station=authorizeFeedback(f);
        var old=replay("FEEDBACK",id,station,input);if(old!=null)return old;
        var history=mapper.history("FEEDBACK",id,station);
        if(version(history)!=input.version()||closed(history))throw new BusinessException("反馈已有新回复或已结案，请刷新核对");
        return append("FEEDBACK",id,station,action,input);
    }
}
