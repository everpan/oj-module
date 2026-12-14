# oj-sheet-framework

## 概述

`plugins/oj-sheet-framework` 是 **rlib 框架骨架**（`crate-type = ["rlib"]`），**不是 cdylib 插件**：不声明 `oj_plugin_entry!`、不占轴、不单独产出动态库，供下游 sheet 插件（如 `oj-xlsx-sheet`）依赖装配。上游完整需求见 oj-office `docs/19-sheet-axis-dispatch-requirements.md` §7。

## 提供的轴

下游插件通过它声明 `generic(sheet)` 轴（`sheet` 自 v0.1.156 起走泛型轴，与 typed `SheetVtable` 互斥）。

## 设计与架构

- **框架与引擎解耦**：框架持有 `OnceLock<Mutex<Box<dyn SheetEngine>>>`，下游在 `init` 中 `register_engine(engine)` 注入实现；框架不依赖任何引擎源码，引擎适配与孤儿规则包装留在下游插件。
- **sheet 泛型协议特例**：`call(op, args)` 的 `args` 是**单个 JSON 对象字符串**（非位置参数数组），op 名走 `call` 第一参数；框架生成/注入 `requestId` 并按 §3.4 错误信封回包。
- **分档内联上限**：普通 op `MAX_INLINE_ARGS = 256 KiB`；`open` 专属 `MAX_INLINE_OPEN_ARGS = 64 MiB`（约装 48 MiB 原始工作簿）。
- **inline 字节暂存生命周期**：`open` 的 base64 字节解码落临时文件并登记 `sessionId → path`；框架在 `close`、引擎未就绪或打开失败时 best-effort 删除暂存文件（引擎 `close` 不删文件）。
- **文件名清洗防穿越**：只取 basename、剥 `/` `\` 与控制字符，**保留非 ASCII**（中文工作簿名），去尾点/尾空格兼容 Windows。

```mermaid
sequenceDiagram
    participant Host as 宿主（generic sheet 通道）
    participant FW as oj-sheet-framework（rlib）
    participant FS as 本地临时目录
    participant ENG as 下游 SheetEngine
    Host->>FW: call("open", { name, base64 })
    FW->>FW: 256KiB/64MiB 门禁 + 文件名清洗
    FW->>FS: 解码 base64 → 暂存文件
    FW->>ENG: handle_line(open JSON)
    ENG-->>Host: { ok:true, sessionId, name }
    Note over FW: 登记 sessionId → path
    Host->>FW: call("close", { sessionId })
    FW->>ENG: handle_line(close)
    FW->>FS: best-effort 删除暂存文件
```

## 下游插件最小骨架

```rust
struct MyEngine; // 实现 oj_sheet_framework::SheetEngine
impl oj_sheet_framework::SheetEngine for MyEngine {
    fn handle_line(&mut self, line: &str) -> Option<String> { /* ... */ }
}

fn init(_host: HostContext, _cfg: RString) -> RResult<PluginDescriptor, RString> {
    oj_sheet_framework::register_engine(MyEngine);
    oj_sheet_framework::descriptor("oj-xlsx-sheet", env!("CARGO_PKG_VERSION"))
}

oj_plugin_ffi::oj_plugin_entry!(init, generic(sheet) => &SHEET_VT);
```

> `descriptor(name, semver)` 自动钉死宿主 `ABI_VERSION` 与 `HOST_FINGERPRINT`，透传下游自身 name/semver（不能钉成框架版本，否则宿主 `oj-xlsx-sheet@0.1.x` pin 永远匹配不上）。

## 演进边界与测试

- 当前只限入站 args，出站结果仍内联 JSON；bit1（blob-key 大字节通道）与 JS 定点取消/进度事件属后续阶段。
- 改框架门禁/信封/限额必须重跑下游 19 op 与 sidecar 的逐字节对拍（oj-office `apps/sheets/native/oj-xlsx-sheet/tests/diff_sidecar.rs`）。
- 框架单测：`cargo test --release -p oj-sheet-framework`。
