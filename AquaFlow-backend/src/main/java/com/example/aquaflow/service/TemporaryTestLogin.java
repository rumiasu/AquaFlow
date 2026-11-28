package com.example.aquaflow.service;

import com.example.aquaflow.entity.Customer;
import com.example.aquaflow.entity.Staff;
import com.example.aquaflow.exception.BusinessException;
import com.example.aquaflow.mapper.CustomerMapper;
import com.example.aquaflow.mapper.StaffMapper;
import com.example.aquaflow.util.PasswordUtil;
import com.example.aquaflow.util.JwtUtil;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.jsonwebtoken.Claims;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import javax.sql.DataSource;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.Map;
import java.util.Set;

/** 试用库专用身份映射及会话校验。 */
@Component
public final class TemporaryTestLogin {
    public static final String SOURCE = com.example.aquaflow.util.JwtUtil.TEST_AUTH_SOURCE;
    private final Environment environment;
    private final CustomerMapper customers;
    private final StaffMapper staff;
    private final DataSource datasource;
    private final JdbcTemplate jdbc;

    public TemporaryTestLogin(Environment environment, CustomerMapper customers, StaffMapper staff, DataSource datasource) {
        this.environment = environment;
        this.customers = customers;
        this.staff = staff;
        this.datasource = datasource;
        this.jdbc = new JdbcTemplate(datasource);
    }

    public record Account(String name, String hash, String userType, long userId, long stationId) {}
    public record Identity(Account account, String role, Long stationId, String nickname, String phone, String staffRole) {}

    private void requireTrialDatabase() {
        if (!environment.getProperty("app.test-login.enabled", Boolean.class, false)
                || !environment.getProperty("app.payment.test-mode", Boolean.class, false))
            throw new BusinessException("测试账号登录未开启");
        // 当前云测试沿用 prod 配置名；明确的全测试开关和已核实库共同限制入口，不恢复旧 dev-login。
        String url = environment.getProperty("spring.datasource.url", "");
        String database = url.matches("jdbc:mysql://[^/\\s]+/aquaflow_trial(?:\\?[^\\s]*)?") ? "aquaflow_trial"
                : selfSignupEnabled() && isSignupSandbox(url) ? "aquaflow_signup_sandbox" : null;
        if (database == null) throw new BusinessException("测试账号登录不适用于当前数据库");
        try (var connection = datasource.getConnection(); var statement = connection.createStatement();
             var result = statement.executeQuery("SELECT DATABASE()")) {
            if (!url.equals(connection.getMetaData().getURL()) || !database.equals(connection.getCatalog())
                    || !result.next() || !database.equals(result.getString(1)))
                throw new BusinessException("测试账号登录不适用于当前数据库");
        } catch (BusinessException denied) { throw denied; }
        catch (Exception failure) { throw new BusinessException("暂时无法核实测试登录环境"); }
    }

    private boolean registrationEnabled() {
        return environment.getProperty("app.test-login.registration.enabled", Boolean.class, false);
    }

    // 正式上线前记得删除：无邀请码注册只可接入全新合成数据的专用测试库。
    private boolean selfSignupEnabled() {
        return registrationEnabled()
                && environment.getProperty("app.test-login.registration.self-service.enabled", Boolean.class, false);
    }

    private static boolean isSignupSandbox(String url) {
        return url.matches("jdbc:mysql://[^/\\s]+/aquaflow_signup_sandbox(?:\\?[^\\s]*)?");
    }

    private Map<String,Account> accounts() {
        requireTrialDatabase();
        try {
            JsonNode root = new ObjectMapper().readTree(environment.getProperty("app.test-login.accounts-json", "[]"));
            if (!root.isArray() || root.size() > 10) throw new IllegalArgumentException();
            Map<String,Account> result = new HashMap<>();
            Set<String> identities = new java.util.HashSet<>();
            for (JsonNode row : root) {
                if (!row.isObject()) throw new IllegalArgumentException();
                var fields = row.fieldNames();
                while (fields.hasNext()) if (!Set.of("account","passwordHash","userType","userId","stationId").contains(fields.next()))
                    throw new IllegalArgumentException();
                String name = row.path("account").asText("");
                String hash = row.path("passwordHash").asText("");
                String type = row.path("userType").asText("");
                if (!name.matches("[A-Za-z0-9._-]{1,48}") || !hash.matches("\\$2[aby]\\$(10|11|12|13|14)\\$[./A-Za-z0-9]{53}")
                        || !Set.of("customer","staff").contains(type) || !row.path("userId").isIntegralNumber()
                        || !row.path("stationId").isIntegralNumber() || !row.path("userId").canConvertToLong()
                        || !row.path("stationId").canConvertToLong()) throw new IllegalArgumentException();
                long id = row.path("userId").asLong(), station = row.path("stationId").asLong();
                if (id <= 0 || station <= 0 || !identities.add(type+":"+id)
                        || result.putIfAbsent(name, new Account(name,hash,type,id,station)) != null)
                    throw new IllegalArgumentException();
            }
            return result;
        } catch (Exception invalid) { throw new BusinessException("测试账号配置无效，请联系测试负责人"); }
    }

    public Identity login(String name, String password) {
        Account account = accounts().get(name);
        if (account == null && registrationEnabled()) account = findRegistered("account = ?", name);
        if (account == null || password == null || password.getBytes(StandardCharsets.UTF_8).length > 72
                || !PasswordUtil.matches(password, account.hash()))
            throw new BusinessException("测试账号或密码错误");
        return identity(account);
    }

    /** 角色与站别只读实际业务行；微信身份不得被测试密码入口接管。 */
    public Identity identity(Account account) {
        if ("customer".equals(account.userType())) {
            Customer customer = customers.getById(account.userId());
            if (customer == null || customer.getOpenid() != null && !customer.getOpenid().isBlank()
                    || account.stationId() != 0 && customers.countCustomerOfStation(account.userId(), account.stationId()) == 0)
                throw new BusinessException("测试账号关联无效");
            return new Identity(account,"customer",null,customer.getName(),customer.getPhone(),null);
        }
        Staff member = staff.getById(account.userId());
        if (member == null || !Integer.valueOf(1).equals(member.getStatus())
                || member.getOpenid() != null && !member.getOpenid().isBlank()
                || !Long.valueOf(account.stationId()).equals(member.getStationId())
                || member.getRole() == null || !Set.of("STATION_MANAGER","DELIVERY").contains(member.getRole()))
            throw new BusinessException("测试账号关联无效");
        return new Identity(account, "STATION_MANAGER".equals(member.getRole()) ? "manager" : "delivery",
                member.getStationId(),member.getName(),member.getPhone(),member.getRole());
    }

    public static boolean marked(Claims claims) {
        return claims.containsKey("authSource") || claims.containsKey("testAccount") || claims.containsKey("testBinding");
    }

    /** 每次请求与刷新都重验，关闭功能或移除/改密后，已发出的测试会话也失效。 */
    public Account requireSession(Claims claims) {
        if (!marked(claims)) return null;
        if (!SOURCE.equals(claims.get("authSource"))) throw new BusinessException("测试登录已失效，请重新登录");
        Map<String,Account> configured = accounts();
        if (!(claims.get("userId") instanceof Number id))
            throw new BusinessException("测试登录已失效，请重新登录");
        boolean compactRefresh = "refresh".equals(claims.get("tokenType")) && !claims.containsKey("testAccount");
        // Configuration forbids duplicate (userType,userId) mappings. The binding also covers
        // account name, password hash and station, so changing any still revokes this session.
        Account account = compactRefresh ? configured.values().stream()
                .filter(value -> value.userId() == id.longValue() && value.userType().equals(claims.get("userType")))
                .findFirst().orElse(null) : configured.get(claims.get("testAccount",String.class));
        if (account == null && registrationEnabled()) {
            account = compactRefresh ? findRegistered("user_type = ? AND user_id = ?", claims.get("userType"), id.longValue())
                    : findRegistered("account = ?", claims.get("testAccount", String.class));
        }
        if (account == null) throw new BusinessException("测试登录已失效，请重新登录");
        String expectedBinding = compactRefresh ? JwtUtil.compactTestBinding(binding(account)) : binding(account);
        if (!expectedBinding.equals(claims.get("testBinding",String.class))
                || !account.userType().equals(claims.get("userType"))
                || id.longValue()!=account.userId())
            throw new BusinessException("测试登录已失效，请重新登录");
        identity(account);
        return account;
    }

    public String binding(Account account) {
        try {
            String input=account.name()+"\n"+account.userType()+"\n"+account.userId()+"\n"+account.stationId()+"\n"+account.hash();
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(input.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception impossible) { throw new IllegalStateException("无法建立测试会话"); }
    }

    private Account findRegistered(String condition, Object... arguments) {
        return jdbc.query("SELECT account, password_hash, user_type, user_id, station_id FROM trial_registered_account WHERE " + condition,
                (row, index) -> new Account(row.getString(1), row.getString(2), row.getString(3), row.getLong(4), row.getLong(5)),
                arguments).stream().findFirst().orElse(null);
    }

    public String requireInvite(String account, String userType, String inviteCode) {
        if (!registrationEnabled()) throw new BusinessException("测试账号注册未开启");
        Map<String,Account> existing = accounts();
        if (inviteCode == null || inviteCode.isBlank()) {
            if (!selfSignupEnabled() || !isSignupSandbox(environment.getProperty("spring.datasource.url", "")))
                throw new BusinessException("当前环境未开放免邀请码注册");
            requireUnusedAccount(account, existing);
            byte[] nonce = new byte[32];
            new java.security.SecureRandom().nextBytes(nonce);
            return HexFormat.of().formatHex(nonce);
        }
        String role = "staff".equals(userType) ? "manager" : "customer";
        String code = environment.getProperty("app.test-login.registration." + role + "-code", "");
        String otherCode = environment.getProperty("app.test-login.registration." + ("staff".equals(userType) ? "customer" : "manager") + "-code", "");
        if (!code.isEmpty() && code.equals(otherCode)) throw new BusinessException("测试注册邀请码配置无效");
        if (code.length() < 12 || !MessageDigest.isEqual(code.getBytes(StandardCharsets.UTF_8), inviteCode.getBytes(StandardCharsets.UTF_8)))
            throw new BusinessException("注册邀请码无效");
        requireUnusedAccount(account, existing);
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(code.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (java.security.NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private void requireUnusedAccount(String account, Map<String,Account> existing) {
        if (existing.containsKey(account) || findRegistered("account = ?", account) != null)
            throw new BusinessException("测试账号已存在，请登录");
    }

    public void saveRegistration(Account account, String inviteHash) {
        jdbc.update("INSERT INTO trial_registered_account (account, password_hash, user_type, user_id, station_id, invite_hash) VALUES (?, ?, ?, ?, ?, ?)",
                account.name(), account.hash(), account.userType(), account.userId(), account.stationId() == 0 ? null : account.stationId(), inviteHash);
    }
}
