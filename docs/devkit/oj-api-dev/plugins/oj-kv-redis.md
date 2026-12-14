# oj-kv-redis

## 概述

提供 `kv` 轴的真 Redis 后端 cdylib 插件，底层 `redis` 0.27（`ConnectionManager` 复用连接），迁自核心 `RedisKV`。JS 侧 API 契约见 `../api-manual.md` kv 章节。

## 提供的后端轴

- 入口：`oj_plugin_entry!(init, kv => &VTABLE)`（`init cfg = {}`；`connect({"url": ...})` 按值传入）。
- 认领顶层 `redis:` 段（`HashMap<name, URL>`）。

## 设计与架构

- **单次探活 fail-fast**：`ConnectionManager` 内部断连会无限重试，直接构造会把「Redis 宕机」变成启动挂死。插件先 `get_multiplexed_tokio_connection()` 单次探活，失败即装配报错。
- **原子原语服务端化**（v0.1.138）：`cas` / `lock` / `unlock` / `extend` 通过 `EVAL` Lua 脚本在 Redis 内原子完成，避免读改写竞态。
- **URL 脱敏**：插件本地实现与宿主 `secret::redact` 同口径的 `redact_url`，把 `scheme://` 与 `@` 之间的凭据替换为 `***`，防止错误串经终端镜像落 `logs/` 泄露 `ENC[...]` 明文。
- **TTL 防回绕**：`expire` 的 `u64 → i64` 越界响亮报错，防止负数 `EXPIRE` 变成立即删键。

```mermaid
sequenceDiagram
    participant Host as 宿主 serve_cmd
    participant KV as oj-kv-redis
    participant R as Redis
    Host->>KV: connect({"url":"redis://..."})
    KV->>R: 单次连接探活
    alt 连接失败
        KV-->>Host: Err（URL 脱敏，启动 fail-fast）
    else 连接成功
        KV->>R: 建立 ConnectionManager
        KV-->>Host: handle
    end
    Host->>KV: cas(key, expected, value)
    KV->>R: EVAL Lua（原子比较并写入）
    R-->>Host: true / false
```

## 配置

```yaml
redis:
  default: "ENC[...]"   # 原值 redis://:password@127.0.0.1:6379/0
```

- **整体缺省 `redis:` 段** → 宿主回落内置进程内 `InMemoryKV`（多实例部署不可用）。
- **配置了 `redis:` 段** → 必须加载 `oj-kv-redis` 且存在所选 profile，否则启动 fail-fast。

## 能力与边界

- 值为字符串；`kv.incr` 走 f64，超 `2^53` 丢精度（宿主无 KV 护栏）。
- `set` 覆盖写会清掉 TTL，需要保留请重设 `expire`；内存 KV 的原子原语与锁是进程本地的。

## 应用示例

```ts
// 幂等键 + 短期缓存
const key = `idem:order:${http.header("x-request-id")}`;
if (await kv.get(key)) {
  json.fail(409, "duplicate request");
  return;
}
await kv.setNX(key, "1", 60);   // 仅当不存在时写入并设 60s TTL
const n = await kv.incr("stats:orders");
json.ok({ orderSeq: n });
```

## 依赖与测试

- `cargo xtask plugin kv-redis` 产出 `bin/plugins/<host-triple>/liboj_kv_redis.*`。
- 真库测试：`OJ_TEST_REDIS='redis://127.0.0.1:6379/15' cargo test --release -p oj-kv-redis`。
