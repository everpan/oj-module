# oj-bus-rabbitmq

## 概述

双轴 cdylib 插件：提供 `bus`（在线 WS 扇出广播）与 `mq`（`RabbitMQ` 命名客户端的队列消费），底层 `lapin` 2（纯 Rust，无 C 原生库）。JS 契约见 `../api-manual.md` bus / RabbitMQ 章节及 `../../api/09-bus.md`、`../../api/10-mq.md`。

## 提供的后端轴

- 入口：`oj_plugin_entry!(init, bus => &VTABLE, mq => axis::mq(&MQ_VTABLE))`。
- `bus`：`broker.kind: "rabbitmq"` 时认领；`mq`：`rabbits:` 段命名客户端。

## 设计与架构

- **一个 `RabbitCore` + 两个薄适配面**：`RabbitCore` 在 `connect` 时即拨号 `lapin::Connection`（装配期探活 fail-fast），bus 与 mq 各自开 `lapin::Channel`（复用 channel 防 `channel_max` 打满）。
- **消费语义分列**：
  - **bus 面（push）**：`basic_consume` 收到即 `basic_ack`，经 `HostContext.deliver` 上送；`close` 发 watch 信号停掉 detach 消费任务。
  - **mq 面（pull）**：逐条 `basic_get` + 手动 `ack` / `nack`；`close` 时未确认投递随实例 drop，由 broker 重投（at-least-once）。
- **URL 脱敏**：`mask_url` 把 `amqp://user:pass@host` 中的密码替换为 `***`，防止装配错误落 `logs/` 泄露凭据。

```mermaid
flowchart TB
    subgraph Plugin["oj-bus-rabbitmq（lapin）"]
        CORE["RabbitCore<br/>Arc&lt;Connection&gt;（装配期拨号探活）"]
        CORE --> BUS["bus 面<br/>basic_consume → deliver → 即 ack"]
        CORE --> MQ["mq 面<br/>basic_get → JS 处理 → ack / nack"]
    end
    HOST["宿主 bus / mq"] --> Plugin
    Plugin <--> R[("RabbitMQ")]
```

## 配置

```yaml
broker:
  kind: rabbitmq
  url: "ENC[...]"       # 原值 amqp://user:pass@127.0.0.1:5672/%2F
rabbits:
  default:
    url: "ENC[...]"
    exchange: events
    queue: order-events
```

## 能力与边界

- `poll` 为逐条 `basic_get`（非批量 prefetch），高吞吐注意 RTT 成本；目标队列须已存在，否则 404。
- `bus.subscribe(topic, { group })` 的 `group` 选项在 rabbitmq 臂忽略。

## 应用示例

```ts
// 发布 JSON 事件（value_b64 可传二进制）
await RabbitMQ("default").publish({
  exchange: "events",
  routingKey: "order.created",
  value: { orderId: "o-1001" },
  headers: { "x-trace": http.header("x-trace-id") ?? "" },
});
json.ok({ published: true });
```

## 依赖与测试

- `cargo xtask plugin bus-rabbitmq` 产出 `bin/plugins/<host-triple>/liboj_bus_rabbitmq.*`，无系统原生库依赖。
- 真库测试：`OJ_TEST_RABBITMQ_URL='amqp://guest:guest@127.0.0.1:5672/%2F' cargo test --release -p oj-bus-rabbitmq`。
