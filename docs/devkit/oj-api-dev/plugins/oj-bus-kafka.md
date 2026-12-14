# oj-bus-kafka

## 概述

双轴 cdylib 插件：同时提供 `bus`（在线 WS 扇出广播）与 `mq`（`Kafka` 命名客户端的持久消费会话），底层 `rdkafka` 0.36。JS 契约见 `../api-manual.md` bus / Kafka 章节及 `../../api/09-bus.md`、`../../api/10-mq.md`。

## 提供的后端轴

- 入口：`oj_plugin_entry!(init, bus => &VTABLE, mq => axis::mq(&MQ_VTABLE))`。
- `bus`：`broker.kind: "kafka"` 时认领，push 扇出。
- `mq`：`kafkas:` 段命名客户端，pull 消费会话 + 显式 commit。

## 设计与架构

- **一个 `KafkaCore` + 两个薄适配面**：`KafkaCore` 持有 `brokers` / `group` / `FutureProducer`；bus 与 mq 的 handle 分开编号、各自维护 map。
- **消费语义分列**：
  - **bus 面（push）**：独立 `StreamConsumer` 后台任务消费，经 `HostContext.deliver` 回调上送宿主 fan-out；**手动 commit**（v0.1.140，本地投递完成后提交，崩溃窗口改为重复投递）。无显式 `group` 时 `auto.offset.reset=earliest`；`bus.subscribe(topic, { group })` 显式组时 `latest`。
  - **mq 面（pull）**：关闭 auto-commit，JS `poll` 拉取后显式 `commit`（at-least-once）。
- **任务回收**：`close` 通过 watch 信号停掉 detach 的 push 消费任务（防 consumer 泄漏）；mq `close` 从注册表移除实例即 drop consumer 离开消费组。

```mermaid
flowchart TB
    subgraph Plugin["oj-bus-kafka"]
        CORE["KafkaCore<br/>brokers / group / FutureProducer"]
        CORE --> SEND["send() → FutureProducer"]
        CORE --> BUS["bus 适配面<br/>StreamConsumer push → deliver 回调<br/>本地扇出后手动 commit"]
        CORE --> MQ["mq 适配面<br/>pull 会话 → JS poll / commit"]
    end
    HOST["宿主 bus / mq"] --> Plugin
    Plugin <--> K[("Kafka Brokers")]
```

## 配置

```yaml
broker:
  kind: kafka
  brokers: "127.0.0.1:9092"
  group: oj-ws-fanout
kafkas:
  default:
    brokers: "127.0.0.1:9092"
    group: order-consumer
```

## 能力与边界

- 消费会话实例级单 poller；首次 poll 固化订阅 topics；多分区主题须按分区各提交一次最大 offset。
- `bus.publish` 远程模式返回值恒 0（本地 fan-out 数）。

## 应用示例

```ts
// HTTP handler 生产事件
await Kafka("default").send({
  topic: "orders",
  key: "o-1001",
  value: { id: "o-1001", amount: 99.5 },
});
json.ok({ sent: true });

// 长任务（src/tasks/consumer.ts）拉取并显式提交
// const k = Kafka("default");
// for (const m of await k.poll({ topics: ["orders"], max: 50, timeoutMs: 1000 })) {
//   await handleOrder(m.value);
//   await k.commit(m);
// }
```

## 依赖与测试

- **Linux/macOS**：默认启用 SSL/SASL/zstd/lz4，构建机需装 OpenSSL、zlib、SASL 开发库（cmake 编 librdkafka）。
- **Windows**：仅保留 `tokio` + `cmake-build`，关闭外部原生库，仅供 CI 编译验证。
- 构建：`cargo xtask plugin bus-kafka`；真库测试：`OJ_TEST_KAFKA_BROKERS='127.0.0.1:9092' cargo test --release -p oj-bus-kafka`。
