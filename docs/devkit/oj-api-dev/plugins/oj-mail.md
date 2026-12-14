# oj-mail

## 概述

提供 `mail` 轴的 SMTP 投递 cdylib 插件，底层 `lettre` 0.11：连接池 + 有界队列 + worker 池 + 优雅排空。完整投递语义见 `../../mail-smtp.md` 与 `../api-manual.md` Mail 章节。

## 提供的后端轴

- 入口：`oj_plugin_entry!(init, mail => &VTABLE)`；配置段为 `smtp:`（非 `mail:`）。

## 设计与架构

- **有界队列 + worker 池**：`MailEngine` 持有 `tokio::sync::mpsc` 有界队列（满即返回 `code:4` 背压，不无界堆积）+ N 个串行投递 worker。
- **强引用释放顺序即契约**：lettre 的 `pool` 在 `AsyncSmtpTransport` 的 `Drop` 里调 `tokio::spawn`——transport 的**创建 / 使用 / 销毁**必须全程在引擎自己的 tokio runtime 上下文内，否则析构中 panic → 进程 abort。
- **销毁用 `shutdown_background`**：调用方常在 `current_thread` runtime 上下文里，不能直接 `Runtime::drop`（tokio 禁止在 runtime 上下文里阻塞等待销毁）。固定顺序为 `rt.enter()` 内释放 transport → `shutdown_background()` 非阻塞关闭 runtime。
- **控制报文优雅排空**：宿主停机路径经既有 `submit({"__ctl":"drain","timeout_ms":N})` 触发 drain，vtable 形状零变更。
- **结果归属与扇出**：投递结果经 `HostContext.deliver("mail.result", ...)` 上送宿主（本地存储限 1024 条 / TTL 1h + 跨模块 bus 通知）。

```mermaid
flowchart LR
    JS["Mail.submit() / mail.send()"] --> HOST["宿主 mail.rs<br/>附件读盘 + 上限校验"]
    HOST -->|FFI submit| Q["有界 mpsc 队列<br/>满 → code 4"]
    Q --> W["worker 池（插件自有 runtime）"]
    W --> T["lettre AsyncSmtpTransport<br/>aws-lc-rs rustls"]
    T --> SMTP[("SMTP Server / .eml")]
    W -. "deliver(mail.result)" .-> HOST
```

## 配置

```yaml
smtp:
  workers: 4
  queue_capacity: 256
  max_attachment_bytes: 10485760        # 单附件 10 MiB（宿主强制）
  max_total_attachment_bytes: 26214400  # 单封合计 25 MiB
  default:
    host: smtp.example.com
    port: 465
    tls: tls                # tls | starttls | none（none 必须显式 allow_none_tls: true）
    mechanism: login        # login | xoauth2（仅静态 access_token，不支持刷新）
    user: "noreply@example.com"
    pass: "ENC[...]"
    timeout: 30             # 单次 SMTP 命令超时（秒）
  local:
    host: localhost
    port: 25
    tls: none
    allow_none_tls: true
    file_transport: /var/log/mail-eml   # 落盘 .eml 不发网络
```

顶层除并发/附件上限键外的**每个键都是一个 profile**（未知键因缺 `host` 等必填项在解析期 fail-fast）；`tls: "none"` 且走网络的 profile 启动时打 warn 告警。

## 应用示例

```ts
// 注册后发欢迎信（同步等待投递结果；或 mail.submit 异步 + 订阅 bus "mail.result"）
const res = await Mail("default").send({
  from: "noreply@example.com",
  to: ["user@example.com"],
  subject: "欢迎注册",
  html: `<p>你好，${escapeHtml(name)}</p>`,
});
if (res.code === 4) {
  json.fail(503, "mail queue busy, retry later");
  return;
}
json.ok({ messageId: res.messageId });
```

## 依赖与构建红线

- `rustls` 锁 `=0.23.40` + `aws-lc-rs` provider（**不引 `ring`**）；`build_profiles` 首语句幂等安装默认 `CryptoProvider`，否则 `TlsParameters::new` 会 panic。
- 构建命令：`cargo xtask plugin mail`；单测：`cargo test --release -p oj-mail`。
