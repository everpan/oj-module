# vite 配置告警清理计划（native loader 兼容 + code-inspector 测试期零加载）

- 创建时间：2026-12-25 12:50
- 分支：`fix/vite-config-warnings`（基于 `fix/cli-review-g6-defects` 当前 HEAD 切出）
- 范围来源：用户指令 `fix`，对应 dry-run 告警归因结论中**建议修复的两项**；明确**不改** A22/A23 自修复日志、`node:sqlite` 实验标记、`shell: true`（受控参数）三类。

## 1. 背景与目标（SMART）

`node ./scripts/publish-packages.mjs --dry-run` 的 stderr 中有两类本可避免的配置告警：

1. **Vite `configLoader: 'native'` 预告警告（3 段）**：
   - `packages/runtime/vite.config.ts:10`：`import { license, name, version } from "./package.json"` 缺 `with { type: "json" }`（每次发布 dry-run 报 2 次）。
   - 根 `vite.config.ts:18`：同样缺 JSON 导入属性；`vite.config.ts:22` `./packages/cli/src/shared-deps` 缺文件扩展名（在 vitest 加载根配置时报）。
   - 实测：在 Node 25 原生 ESM 下直接 `import()` 两个配置文件，立刻抛 `ERR_IMPORT_ATTRIBUTE_MISSING`。未来 Vite 默认切 native loader 时将直接构建失败，现在补齐导入属性与扩展名即可彻底免疫。
2. **`code-inspector-plugin` 顶层副作用导致的 Node `--localstorage-file` 警告（1 条）**：
   - 根 `vite.config.ts:10` 静态 `import { codeInspectorPlugin } from "code-inspector-plugin"`，即使 `VITEST` 下不调用插件函数，`@code-inspector/core` 模块顶层副作用仍会执行 `localStorage.getItem/removeItem`（触发 Node 25 localStorage 空代理告警）及一次 `git rev-parse` 子进程调用。
   - 目标：`VITEST` 为真时**完全不 import `code-inspector-plugin`**；非测试环境（dev/build）照常加载插件功能不变。

## 2. BDD 验收场景

### 场景 1：原生 ESM 直接加载两个 vite 配置（锁定 native loader 兼容）

| 条件 | 操作 | 期望 |
| --- | --- | --- |
| Node 25 原生 ESM（不经 esbuild 打包配置） | `import("./packages/runtime/vite.config.ts")` | 成功解析，default 配置对象存在，无 `ERR_IMPORT_ATTRIBUTE_MISSING` |
| 同上 | `import("./vite.config.ts")` | 成功解析（`shared-deps` 带 `.ts` 扩展名、JSON 带导入属性） |

### 场景 2：VITEST 下零 code-inspector 副作用、无 localstorage 告警

| 条件 | 操作 | 期望 |
| --- | --- | --- |
| `process.env.VITEST = "true"`，子进程原生 `import()` 根 `vite.config.ts` 并解析配置 | `execFileSync(process.execPath, ["--input-type=module", "-e", ...])` | 子进程 exit 0；stderr 不含 `--localstorage-file`、不含 `configLoader`；解析后 plugins 不含 code-inspector 插件 |

### 场景 3：非测试构建路径仍正常加载 code-inspector 插件（防误伤 dev）

| 条件 | 操作 | 期望 |
| --- | --- | --- |
| `VITEST` 未设置（模拟真实 dev/build） | 经 Vite `loadConfigFromFile` 加载根 `vite.config.ts` | 成功，plugins 中包含 code-inspector 插件，JSON/扩展名改动不影响 esbuild 打包加载 |

## 3. 任务拆解

- [x] T1 先写 BDD 用例 `tests/cli/vite-config-warnings.test.ts`（中文标题），运行确认 RED（原生导入报 `ERR_IMPORT_ATTRIBUTE_MISSING`）。
- [x] T2 修改 `packages/runtime/vite.config.ts` 与根 `vite.config.ts`（JSON 默认导入 + 导入属性、`.ts` 扩展名、`code-inspector-plugin` 仅在非 VITEST 时动态 import），跑用例转 GREEN。
- [x] T3 门禁验证：`pnpm typecheck`、变更文件 ESLint、相关测试、实跑 dry-run 确认目标两类警告归零且非测试配置加载正常。
- [x] T4 回填本文档任务勾选与总结（关键过程与耗时），中文 conventional commit 顺序提交（禁用 Co-Authored-By）。

## 4. 非目标（明确不做）

- 不把 `console.warn` 形式的 A22/A23 自修复日志降级或删除。
- 不改 `db-seed.ts` 的 `node:sqlite` 静态 import（消除 SQLite 实验标记警告）。
- 不改 `publish-packages.mjs` `sh()` 与 `release-manifest.test.ts` 的 `shell: true`（消除 DEP0190）。

## 5. 编码过程发现的问题分类记录

- **【反常识 / 官方警告提示不完整】JSON 加 `with { type: "json" }` 后具名导入在原生 ESM 下仍报错**：Vite 警告只提示「Add `with { type: 'json' }`」，但实测加上后 Node 原生 ESM 直接抛 `SyntaxError: The requested module './package.json' does not provide an export named 'license'`。原因是 Node 原生 JSON 模块**只导出 `default`**（具名导出是 esbuild 打包器额外合成的）。若只按提示加导入属性而不改默认导入，未来 Vite 真切 `configLoader: 'native'` 时照样炸。故两处统一改为 `import pkg from "./package.json" with { type: "json" }` 再解构，在 esbuild 与原生 ESM 下均通过。
- **【反直觉】配置插件「条件排除调用」不等于「不加载模块」**：`vite.config.ts` 原写法虽在 `VITEST` 下不把 `codeInspectorPlugin()` 放进 plugins 数组，但顶层 `import` 已执行 `@code-inspector/core` 全部顶层副作用。必须改为按 `process.env.VITEST` 条件 `await import()`，测试进程才真正零加载。

## 6. 执行记录与总结

- **关键过程**：
  1. 12:50 建分支 `fix/vite-config-warnings`、写 BDD 计划文档（先文档后代码）。
  2. 写 `tests/cli/vite-config-warnings.test.ts`（2 用例：子进程原生 ESM 直导两个配置 + VITEST 零副作用零告警；非测试 `loadConfigFromFile` 仍挂载 `@code-inspector/vite`）。首轮 RED 复现 `ERR_IMPORT_ATTRIBUTE_MISSING`（exit 1）。
  3. 第一轮改 JSON `with { type: "json" }` 后仍 RED，暴露上面「原生 JSON 只有 default 导出」问题，改为默认导入 + 解构并给根配置加顶层条件 `await import("code-inspector-plugin")` 后转 GREEN。
- **门禁实测**：
  - 新用例 2 passed（eslint `--fix` 后重跑仍 2 passed），变更 3 个代码/测试文件 ESLint 0 error 0 warning，`pnpm typecheck`（`tsc --noEmit`）0 error。
  - `pnpm --filter @oj-module/runtime build` 与 `build:shell` exit 0 且无 `configLoader` 警告；生产模式根 `vite build` 配置经 `loadConfigFromFile` 加载含 14 个插件（含 `@code-inspector/vite`）。
  - 实跑 `node ./scripts/publish-packages.mjs --dry-run`：**exit 0**，`configLoader` 警告由 3 段降为 **0**、`--localstorage-file` 警告由 1 条降为 **0**；剩余仅为计划保留的 A22/A23 10 条、SQLite 实验警告 1 条、DEP0190 2 条，第 3 步守卫测试全部通过。
- **耗时**：12:50 建分支写计划 → 12:53 全部门禁与 dry-run 验收通过，净耗时约 **4 分钟**（含两轮 RED/GREEN 定位与一次全量 dry-run）。
