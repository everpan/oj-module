# oj-db-mysql

## 概述

提供 `db` 轴的 MySQL 后端 cdylib 插件，底层 `sqlx` 0.9（typed MySQL 驱动 + `Any` 回退，纯 Rust 无原生库），由核心 `SqlxAccessor` 迁出。JS 侧 API 契约见 `../api-manual.md` db 章节与 `../db-guide.md`。

## 提供的后端轴

- 入口：`oj_plugin_entry!(init, db => &VTABLE)`（`init cfg = {}`，DSN 在 `connect` 按值传入）。
- 认领 scheme：`schemes() = ["mysql"]`；`describe()` 自报 `dialect: "mysql"`。

## 设计与架构

- **进程级单例 + 句柄注册表**：`init` 建立 `OnceLock<DbPluginState>`（插件自有 tokio runtime + `AtomicU64` 句柄计数 + `handle → Pool<MySql>` 映射）；`close` 释放连接池。
- **typed 优先**：生产 `mysql://` 路径走 `Pool<MySql>` typed 驱动，精确承载 `BIGINT UNSIGNED`（编码为 `$oj$u64` 标记，不绕回负数）；`Any` 路径仅供离线测试编排复用。
- **事务句柄化**：`tx_id → Tx` 独立映射，避免跨 FFI 嵌套 trait object。
- **参数形态签名**：宿主在 SQL 前注入 `/*oj:<形态>*/`，规避 sqlx 语句缓存「同文本换参数类型 → 协议级错误」。
- **流式与取消**：`async-stream` 持有独立连接做真流式游标；`stream_cancel` 执行 `KILL QUERY <conn_id>` 并断开游标连接。
- **结构化错误**：sqlx 错误映射为 `{category, retryable, session_disposition, message, data:{vendor_code}}` JSON 信封（MySQL 原生 errno 如 1062 原样透传）。非约束类按 SQLSTATE class 归类（与 `oj-db-postgres` / `oj-db-jdbc` 共用 `oj_plugin_ffi::strings::sqlstate_class`）：`08`→connection/close、`23`→constraint、`40`→timeout、`42`→syntax、`53`→capacity、`57`→cancelled、`0A`→unsupported（v0.2.9 起与 jdbc 同表，此前 mysql 落 internal）、其余→internal。

```mermaid
flowchart LR
    JS["JS handler<br/>db.table() / db.query()"] --> OP["宿主 src/bridge/db.rs"]
    OP -->|vTable connect / query / stream| FFI["oj-db-mysql<br/>FfiFuture 异步桥"]
    FFI --> RT["插件自有 tokio runtime"]
    RT --> POOL["Pool&lt;MySql&gt;<br/>typed 驱动 / 句柄表"]
    POOL --> DB[("MySQL 8<br/>caching_sha2_password RSA")]
    FFI -. "Err 结构化信封<br/>category + vendor_code" .-> OP
```

## 配置

顶层 `db:` 段写 `mysql://...` DSN 即由本插件认领（推荐整串 `ENC[...]` 密封）：

```yaml
db:
  default: "ENC[...]"   # 原值 mysql://root:pw@127.0.0.1:3306/app?charset=utf8mb4
```

## 能力与边界

- 能力位：`placeholder_q`、`id_two_step`（`returning(['id'])` 池路径自动包短事务钉同连接）、`stream`、`cancel`。
- 类型解码：`DECIMAL` → 十进制字符串；`DATETIME` → ISO 8601；`JSON` 原生解析；`BIT` / `GEOMETRY` 等未解码类型响亮报错，绝不静默 `null`。

## 应用示例

```ts
// src/account/api.ts —— 查询构造器 + 两步取 id（自动钉同连接）
export default {
  async post() {
    const b = http.body || {};
    const id = await db.table("account").insert({
      name: String(b.name ?? ""),
      balance: "0.00",              // DECIMAL 写十进制字符串
    }).returning(["id"]);           // 无需外包 db.tx
    json.ok({ id });
  },
  async get() {
    const rows = await db.table("account")
      .select(["id", "name", "balance"])
      .where({ field: "id", op: "eq", value: Number(http.param("id")) })
      .all();
    json.ok(rows[0] ?? null);
  },
};
```

```bash
curl -s -X POST http://localhost:9778/v1/api/account/ -d '{"name":"demo"}'
curl -s 'http://localhost:9778/v1/api/account/?id=1'
```

## 依赖与测试

- `cargo xtask plugin db-mysql` 产出 `bin/plugins/<host-triple>/liboj_db_mysql.*`。
- 开启 `mysql-rsa` 以支持 MySQL 8 默认 `caching_sha2_password`。
- 真库测试：`OJ_TEST_MYSQL='mysql://root:pw@127.0.0.1:3306/test' cargo test --release -p oj-db-mysql`。
