# oj-xlsx-sheet

## 概述

`plugins/oj-xlsx-sheet` 是 `sheet` **泛型轴**的 cdylib 插件（descriptor/loader 名 `xlsx-sheet`），由仓内 `xlsx-sidecar` 引擎驱动。2026-12-17 从 oj-office 迁入上游统一管理，纳入 `cargo xtask build` 第一方插件清单与随包锁。

- **crate**：`plugins/oj-xlsx-sheet`（`cdylib + rlib`；`rlib` 供对拍 harness 直调 `dispatch_core_with_id`）
- **引擎**：根 workspace 成员 `xlsx-sidecar`（启用 `single-thread` feature：索引与重算内联执行，WASM/单线程环境同路径可测）
- **框架**：`plugins/oj-sheet-framework`（rlib 骨架，负责门禁/信封/暂存，见 [oj-sheet-framework.md](oj-sheet-framework.md)）
- **JS 契约**：见 [../api-manual.md](../api-manual.md) §6「sheet 轴」与 oj-office `docs/19-sheet-axis-dispatch-requirements.md`

## 提供的后端轴

- 入口：`oj_plugin_entry!(init, generic(sheet) => &SHEET_VT)`（须配 v0.1.156+ 宿主；当前 abi 14）。
- JS 调用面：`globalThis.sheet.<op>(args)`；绑定层已解包 §3.4 信封，成功返回 `result` 本体，失败抛 `Error`（`e.code` 为结构化错误码）。
- 配置段：无（`init` 忽略 `_cfg`，无需在 `config.yaml` 的 `plugins:` 下配置值）。
- **op 词表（19 个）**：`open` / `read_range` / `close` / `read_media` / `read_formula_cells` / `find_cells` / `filter_rows` / `read_row_outline` / `cancel` / `archive_manifest` / `read_entries` / `scan_entries` / `convert_workbook` / `save_archive` / `recalc_cells` / `update_external_links` / `read_external_links` / `list_external_links` / `read_external_link_usage`。

## 设计与架构

- **孤儿规则适配**：`XlsxEngine(pub xlsx_sidecar::protocol::Engine)` 新类型实现框架 `SheetEngine::handle_line`，`init` 内 `register_engine(XlsxEngine::new())` 注入实例。
- **单线程内联**：引擎开 `single-thread` feature，`handle_line` 恒同步返回 `Some(String)`，无需额外线程池或外部 sidecar 进程。
- **暂存生命周期**：inline `open`（base64 字节，上限 64 MiB；其余 op 256 KiB）由框架解码落 `sheet-stage-<pid>-*` 临时目录并登记 `sessionId → path`，`close` / 打开失败 / 同进程孤儿清扫（TTL 1h）回收。
- **互斥红线**：只声明 `generic(sheet)` 臂，不与 typed `SheetVtable` 槽同现（同现装配期整包拒载）。

```mermaid
sequenceDiagram
    participant JS as JS handler（sheet.<op>(args)）
    participant FW as oj-sheet-framework（rlib）
    participant AD as oj-xlsx-sheet（XlsxEngine）
    participant EN as xlsx-sidecar（Engine）
    JS->>FW: call("open", { name, base64 })
    FW->>FW: OPS 门禁 + 限额 + 暂存落盘
    FW->>AD: handle_line(request JSON)
    AD->>EN: Engine::handle_line
    EN-->>AD: result / error JSON
    AD-->>FW: §3.4 信封（含 requestId）
    FW-->>JS: 解包 result / throw e.code
```

## 构建、部署与测试

```bash
cargo xtask plugin xlsx-sheet            # 构建 release 并归置 bin/plugins/<host-triple>/libxlsx-sheet.{dylib,so,dll}
cargo xtask plugin xlsx-sheet --check    # PluginLoader 预检（ABI / 身份 / semver / 符号）
cargo xtask build                        # 全量发行构建：oj + 全部第一方插件，刷新 bin/plugins/<host-triple>/plugins.lock.json
```

测试电池（改 `xlsx-sidecar` 或 `oj-sheet-framework` 后必跑）：

```bash
cargo test --release -p oj-xlsx-sheet      # 6 passed：19 op 与 sidecar 逐字节对拍 + inline 暂存/close 回收/坏 base64/超大字节
cargo test --release -p xlsx-sidecar     # 引擎本体测试（363 passed）
cargo test --release -p oj-sheet-framework
```

> 对拍夹具 `plugins/oj-xlsx-sheet/tests/fixtures/blank.xlsx` 已内化入仓，不依赖仓外构建产物。

## 维护与同步纪律

- **唯一真源在本仓**：`xlsx-sidecar`（引擎）、`plugins/oj-xlsx-sheet`（适配层）、`plugins/oj-sheet-framework`（框架）均在 `oj-bin`。下游仓（oj-office）不保留引擎源码副本或本地部署脚本。
- 改 `OPS` 词表、§3.4 信封、限额或引擎协议时，同步检查下游 HTTP 桥（oj-office `ojm-platform/src/sheet/api/_shared/sheet-axis.ts` 的 `OPS` 白名单与 `packages/web-bridge` 的 `{op, args}` 调用方言），并重跑上述对拍测试。
