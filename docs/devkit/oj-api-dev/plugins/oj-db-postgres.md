# oj-db-postgres

## 概述

提供 `db` 轴的 PostgreSQL 后端 cdylib 插件，底层 `sqlx` 0.9（纯 Rust，无原生库）。JS 侧 API 契约见 `../api-manual.md` db 章节与 `../db-guide.md`。

## 提供的后端轴

- 入口：`oj_plugin_entry!(init, db => &VTABLE)`（`init cfg = {}`，DSN 在 `connect` 按值传入）。
- 认领 scheme：`schemes() = ["postgres", "postgresql"]`；`describe()` 自报 `dialect: "postgres"`。

## 设计与架构

- **句柄化连接池 + 事务**：与 `oj-db-mysql` 同构（各自自包含、不抽共享 crate）；`Pool<Postgres>` 按 `handle` 管理，`tx_id → Tx` 承载事务。
- **语句缓存兼容**：插件自动给 DSN 补 `statement-cache-capacity=512`（用户显式配置优先），配合宿主 `/*oj:<形态>*/` 参数形态签名，避免同文本混用 `int4`/`int8` 触发 sqlx 协议错误。
- **i64 边界**：PG `bigint` 即 `i64`；`$oj$u64`（toUBigInt）超出范围时明确拒绝，不静默坍缩。
- **真取消**：`stream_cancel` 断开游标专用连接，触发服务端 `pg_cancel_backend`。
- **结构化错误**：sqlx 错误映射为 `{category, retryable, session_disposition, message, data:{vendor_code}}` JSON 信封（PG SQLSTATE 串原样透传）；非约束类按 SQLSTATE class 归类（与 `oj-db-mysql` / `oj-db-jdbc` 共用 `oj_plugin_ffi::strings::sqlstate_class`）：`08`→connection/close、`23`→constraint、`40`→timeout、`42`→syntax、`53`→capacity、`57`→cancelled、`0A`→unsupported（v0.2.9 起与 jdbc 同表，此前 pg 落 internal）、其余→internal。
- **类型解码**：`NUMERIC` → 十进制字符串；时间戳/日期 → ISO 8601；`UUID` → 文本；一维数组 → JSON 数组；未解码类型按 `$<type>:<base64>` 降级契约（见 `../db-guide.md` §10.6）。

```mermaid
flowchart LR
    JS["JS handler"] --> OP["宿主 src/bridge/db.rs"]
    OP --> FFI["oj-db-postgres<br/>Pool&lt;Postgres&gt; + tx 句柄表"]
    FFI --> RT["插件 tokio runtime<br/>statement-cache-capacity=512"]
    RT --> DB[("PostgreSQL")]
    DB -. "pg_cancel_backend" .-> RT
```

## 配置

```yaml
db:
  default: "ENC[...]"   # 原值 postgres://postgres:pw@127.0.0.1:5432/app
```

## 应用示例

```ts
// 写入 timestamptz + uuid 列（读回免 cast；写入未知类型建议显式 ::type）
const id = crypto.randomUUID();
await db.table("doc").insert({
  id,
  title: "hello",
  published_at: new Date().toISOString(),
}).execute();
const rows = await db.table("doc").select(["id", "title", "published_at"])
  .where({ field: "id", op: "eq", value: id }).all();
json.ok(rows[0]);
```

## 依赖与测试

- `cargo xtask plugin db-postgres` 产出 `bin/plugins/<host-triple>/liboj_db_postgres.*`。
- 真库测试：`OJ_TEST_PG='postgres://postgres:pw@127.0.0.1:5432/test' cargo test --release -p oj-db-postgres`。
