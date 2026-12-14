# oj-ldap

## 概述

提供 `ldap` **泛型轴**（v0.1.54 由类型化轴迁入）的目录服务 cdylib 插件，底层 `ldap3` 0.12.1（纯 Rust tokio 客户端）。完整集成示例见 `../../ldap-integration.md` 与 `../api-manual.md` `axis("ldap")` 章节。

## 提供的后端轴

- 入口：`oj_plugin_entry!(init, config: "ldap", generic(ldap) => &LDAP_VT)`（不占 9 个类型化轴槽，零 ABI 变更；须配 v0.1.54+ 宿主）。
- JS 调用面：`axis("ldap").<op>(...)`。

## 设计与架构

- **参数校验收编插件内**：泛型通道无宿主校验层，原 typed 路径的 `validate_call` 职责迁入插件 `Engine::call`（同步拒绝坏 args / 未知 op，业务 op 走 `spawn_ffi_future`）。
- **每调用独立连接**：每次调用 `connect → （服务账号绑定）→ op → unbind`，**无连接池**——用户 `bind(dn, pw)` 的凭据绝不落到共享连接上（防串号）。
- **2-worker 轻量 runtime**：IO 转发无需占满 CPU 核数；`init` 时安装 aws-lc-rs 默认 `CryptoProvider`（插件独立链接一份 rustls 0.23，宿主 provider 不覆盖此 copy）。
- **二进制属性安全过线**：`bin` 属性值以 base64 编码进 JSON 返回。

```mermaid
sequenceDiagram
    participant JS as JS handler
    participant AX as 宿主 axis("ldap")
    participant P as oj-ldap Engine
    participant D as LDAP / AD
    JS->>AX: search("dc=example,dc=com", { filter, attrs })
    AX->>P: call("search", [base, opts])
    P->>P: 校验 op/参数 + 取实例 cfg（opts.key）
    P->>D: connect → service bind → search → unbind
    D-->>JS: [{ dn, attrs, bin(base64) }]
    Note over JS,P: 用户登录：先 search 找 DN，再 bind([dn, pw]) 鉴证
```

## 配置

```yaml
ldap:
  default:
    url: "ldaps://ad.internal:636"   # ldap:// 或 ldaps://
    bind_dn: "CN=svc,OU=svc,DC=example,DC=com"
    bind_pw: "ENC[...]"
    timeout_ms: 5000                 # 范围 100..=3600000
    start_tls: false                 # ldap:// 上升 TLS；ldaps:// 上禁止开
    tls_skip_verify: false
```

## op 词表（`call(op, args)`）

| op | args | opts | 结果 JSON |
|----|------|------|-----------|
| `bind` | `[dn, pw]` | `{key?}` | `true \| false` |
| `search` | `[base]` | `{key?, scope?, filter?, attrs?, bindDn?, bindPw?}` | `[{dn, attrs:{k:[v]}, bin:{k:[base64]}}]` |
| `search_paged` | `[base]` | 同上 + `{pageSize?}`（默认 500，1..=10000） | 同 `search` |
| `whoami` | `[]` | `{key?}` | authzid 字符串 |
| `compare` | `[dn, attr, val]` | `{key?}` | `true \| false` |

## 应用示例

```ts
// RFC 4515 转义（filter 无参数绑定，红线）
const esc = (s: string) => s.replace(/[\\*()\0]/g, (c) =>
  "\\" + c.charCodeAt(0).toString(16).padStart(2, "0"));
const entries = await axis("ldap").search("ou=people,dc=example,dc=com", {
  filter: `(uid=${esc(http.body.username)})`,
  attrs: ["dn", "mail", "department"],
});
if (entries.length !== 1) { json.fail(401, "invalid credentials"); return; }
const ok = await axis("ldap").bind(entries[0].dn, String(http.body.password));
if (!ok) { json.fail(401, "invalid credentials"); return; }
json.ok({ user: entries[0] });
```

## 安全与边界

- 只读 + 鉴证面（无 add/modify/delete）；不自动跟随 referral；超大目录请分批按 base/scope 拆。
- 构建命令：`cargo xtask plugin ldap`。
