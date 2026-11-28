package com.example.aquaflow.controller;

import com.example.aquaflow.annotation.RequireRole;
import com.example.aquaflow.common.Result;
import com.example.aquaflow.service.DeliveryProblemReadService;
import com.example.aquaflow.util.BusinessTime;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/delivery")
public class DeliveryProblemReadController {
    private final DeliveryProblemReadService service;
    private final BusinessTime businessTime;
    public DeliveryProblemReadController(DeliveryProblemReadService service, BusinessTime businessTime) {
        this.service = service;
        this.businessTime = businessTime;
    }
    @RequireRole("DELIVERY")
    @GetMapping("/my-handover")
    public Result<?> handover() {
        return Result.success(Map.of("businessDate", businessTime.today(), "receipts", service.openForHandover()));
    }
    @RequireRole({"DELIVERY", "STATION_MANAGER"})
    @GetMapping("/my-problem-receipts")
    public Result<List<DeliveryProblemReadService.Receipt>> listMine(@RequestParam(required = false) Long partialCashOrderId) {
        return Result.success(service.listMine(partialCashOrderId));
    }
}
