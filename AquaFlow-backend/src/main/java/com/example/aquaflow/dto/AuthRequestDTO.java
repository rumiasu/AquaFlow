package com.example.aquaflow.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.Data;

/**
 * 认证/登录入口请求体（Phase F-1：LoginController + DevLoginController 由 Map 强类型化）。
 * <p>嵌套类按端点划分；校验注解将原 Controller 内的手工判空前移到 @Valid 边界，
 * 非法入参由 GlobalExceptionHandler 统一转 Result.error（code=1）。</p>
 */
public class AuthRequestDTO {

    /** POST /api/auth/wx-login：顾客微信登录 */
    @Data
    public static class WxLogin {
        @NotBlank(message = "登录凭据已失效，请重新登录")
        private String code;
        @Valid private AgreementLoginDTO agreement;
    }

    /** POST /api/auth/wx-login-staff：配送端微信登录（同 WxLogin 形状） */
    @Data
    public static class WxLoginStaff {
        @NotBlank(message = "登录凭据已失效，请重新登录")
        private String code;
        @Valid private AgreementLoginDTO agreement;
    }

    /** POST /api/auth/select-role：首次进入配送端选择角色 */
    @Data
    public static class SelectRole {
        @NotBlank(message = "请选择有效的身份")
        @Pattern(regexp = "STATION_MANAGER|DELIVERY", message = "请选择有效的身份")
        private String role;

        private String nickname;

        private String phone;

        /** 小程序发送的键为 _pendingOpenid（来自 wx-login-staff 的 UNSELECTED 会话） */
        @JsonProperty("_pendingOpenid")
        private String pendingOpenid;
    }

    /** POST /api/auth/create-station：站长创建水站并自绑 */
    @Data
    public static class CreateStation {
        @NotBlank(message = "水站名称不能为空")
        private String name;

        private String phone;

        private String province;

        private String city;

        private String district;

        private String address;

        /**
         * 地图选点的纬度 / 经度（2026-09-17 补，v34）。
         *
         * <p>⚠️ 这两个字段此前**根本不存在**：`miniapp-delivery` 的建站页从 2026-09-16 起
         * 就一直在发 {@code latitude}/{@code longitude}，而本 DTO 没有对应字段 ——
         * Jackson 对未知字段静默忽略，不报错也不进日志，于是站长选的点**凭空消失**，
         * 而 {@code station} 表当时也没有坐标列，等于三层都缺。
         * 这与 AGENTS.md §8 第 15 条（配送端 collected/note 被静默丢弃）是同一个形状。</p>
         *
         * <p>可空：站长可以不定位（V1 极简原则）。为空时配送范围校验会跳过而不是拒单。</p>
         */
        private java.math.BigDecimal latitude;

        /** 经度，语义同 {@link #latitude} */
        private java.math.BigDecimal longitude;
    }

    /**
     * POST /api/auth/bind-staff：员工绑定微信（wx 登录 code + **站长签发的一次性绑定码**）。
     *
     * <p>[2026-09-30 F-03③] 原来的凭据是「姓名 + 手机号」—— 两项都是**公开信息**，却能签发员工会话，
     * 已换成绑定码（决策正本 {@code docs/design/16} §9.3）。
     * <b>两个 code 别混</b>：{@code code} 是 {@code wx.login} 拿到的临时登录凭证（用来换 openid），
     * {@code bindCode} 是站长在员工管理里生成的 6 位数字码（用来证明"你是这名员工"）。</p>
     */
    @Data
    public static class BindStaff {
        /** {@code wx.login} 的临时登录凭证（换 openid 用）—— **不是**绑定码。 */
        @NotBlank(message = "登录凭据已失效，请重新登录")
        private String code;

        /** 站长签发的一次性绑定码（6 位数字、10 分钟有效、用一次即废）。 */
        @NotBlank(message = "绑定码不能为空")
        private String bindCode;
    }

    /** POST /api/auth/update-profile：更新资料（两字段均可选，仅强类型化） */
    @Data
    public static class UpdateProfile {
        private String nickname;

        private String phone;
    }

    /** POST /api/auth/login：管理后台账号密码登录 */
    @Data
    public static class Login {
        @NotBlank(message = "用户名和密码不能为空")
        private String username;

        @NotBlank(message = "用户名和密码不能为空")
        private String password;
    }

    /** 临时测试登录不收角色或业务ID；映射来自服务端环境配置。 */
    @Data
    public static class TestLogin {
        @NotBlank(message = "请输入测试账号")
        @Size(max = 48, message = "测试账号过长")
        private String account;

        @NotBlank(message = "请输入密码")
        @Size(max = 72, message = "密码过长")
        private String password;
    }

    @Data
    public static class TestRegistration {
        @NotBlank(message = "请输入测试账号")
        @jakarta.validation.constraints.Pattern(regexp = "[A-Za-z0-9._-]{3,48}", message = "测试账号须为3至48位字母、数字、点、下划线或短横线")
        private String account;
        @NotBlank(message = "请输入测试密码")
        @Size(min = 8, max = 72, message = "测试密码须为8至72位")
        private String password;
        @NotBlank(message = "请输入用户类型")
        @jakarta.validation.constraints.Pattern(regexp = "customer|staff", message = "测试用户类型无效")
        private String userType;
        @Size(max = 128, message = "注册邀请码过长")
        private String inviteCode;
        @Size(max = 95, message = "测试水站名称过长")
        private String stationName;
        @Size(max = 30, message = "联系电话过长")
        private String stationPhone;
    }

    /** POST /api/auth/refresh：刷新 token */
    @Data
    public static class Refresh {
        @NotBlank(message = "登录已失效，请重新登录")
        private String refreshToken;
    }

    /** POST /api/auth/change-password：员工修改密码 */
    @Data
    public static class ChangePassword {
        @NotBlank(message = "旧密码和新密码不能为空")
        private String oldPassword;

        @NotBlank(message = "旧密码和新密码不能为空")
        @Size(min = 6, message = "新密码长度不能少于6位")
        private String newPassword;
    }

    /** POST /api/auth/dev-login：开发模式登录（仅非 prod + 显式开关；字段全部可选，保持默认值语义） */
    @Data
    public static class DevLogin {
        private String role;

        private String openid;

        private String nickname;
    }
}
