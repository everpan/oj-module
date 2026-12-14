# oj 0.2.1 / devkit 升级缺口补齐与版本推进计划（2026-12-14 10:30）

## 背景

上游投递《REQ-UPG-2026-12-10：oj / ojm 升级链路缺失功能与工具链缺陷》
（`oj-wiki-docs/docs/upstream-issues/2026-12-10-ojm-0.2.104-upgrade-gaps.md`）。
对照 oj 0.2.1 devkit 与本仓现状逐项复核：

| 编号 | 诉求 | 现状复核 | 本轮动作 |
|---|---|---|---|
| REQ-UPG-01 | `init` 补发 `@dnd-kit/*` devDeps | **已闭环**（0.2.106，`init.ts` + `tests/cli/init-packagejson.test.ts`） | 回归验证 |
| REQ-UPG-02a | 运行期全局类型以 `bin/devkit/global.d.ts` 为单一真源 | **未闭环**：`vendor` 只同步 `.md`；`init` 步骤 1d 用滞后的 `templates/global.d.ts` 覆盖刷新 | 实现 `syncOjGlobalTypes`（`.bak` 备份 + 幂等），`vendor`/`init` 共用；`init` 1d 优先采用 `bin/devkit/global.d.ts` |
| REQ-UPG-02b | `info`/`build` 输出三元组并对超窗组合告警 | `ojm info` 已有完整矩阵 + 现场探针 + 低于门禁告警；`build`/`dev` 无提示 | `build`/`dev` 复用轻量检查：本地 oj 低于 `MIN_OJ_VERSION` 时输出 cli/runtime/oj 三元组与升级指引 |
| REQ-UPG-03 | 一键联动升级入口 | **已闭环**（0.2.105 `ojm upgrade` 只升部署产物：cli+runtime+bin/oj+cdn） | 回归验证 |
| REQ-UPG-04 | 跨路由 import `api.ts` 前置拦截 + 文档红线 | **未闭环**：oj ≥0.1.159 已在 `build`/`build --check` 拦 S009，但 `ojm api --check` 不拦、`manual.md` §1.7 未列 | `ojm api --check` 新增 S009 静态检查（附 `_shared` 下沉指引）；§1.7 扩为五红线 |
| 附录 5 项 | REQ-HNSW / CQ-01 / PARSE / A4 / PREDICT | **上游 0.1.159 已全部落地**（`vector.*` / `manifest jobs:` + `jobs.*` / `sql.parse` duckdb+`sourcesRecursive` / `db.describe()` / `predict.cancel`），随 0.2.1 devkit 分发 | 在 `manual.md` 补索引指引，回归验证 |

前置依赖：上一阶段「oj vendor 升级 0.2.1 与 devkit 适配」（`docs/plans/20261214-1012-oj-0.2.1-upgrade.md`）
已在工作区完成，`MIN_OJ_VERSION = 0.2.1`，0.2.1 devkit 快照已入库。

## 目标（SMART）

1. `ojm vendor` 升级 oj 后，工程根 `global.d.ts` 立即与已装 `bin/devkit/global.d.ts` 对齐
   （变更前备份 `global.d.ts.bak`，内容一致零写入）；`ojm init --yes` 不再用旧模板覆盖回退。
2. 已知上游 0.2.1 `StreamWriter.write` 类型收窄缺陷在同步出口统一修补，下游 `typecheck:api` 零报错。
3. `ojm build` / `ojm dev` 在本地 oj 低于 `MIN_OJ_VERSION` 时打印 cli / runtime / oj 版本三元组与 `ojm vendor` 指引。
4. 含跨路由 `api.ts` import 的工程在 `ojm api --check` 阶段即报 `api-import-forbidden` error，
   文案含 `_shared` 下沉指引；`manual.md` §1.7 与发布副本同步。
5. `@oj-module/cli` 与 `@oj-module/runtime` lockstep 推进 `0.2.108 → 0.2.201`（版本号配对 `oj@v0.2.1`），重建 `shell-dist`
   使 lockstep 守卫通过。

## 非目标

- 不修改 `ojm upgrade` 的「只升部署产物、不碰源码」边界（0.2.105 已拍板）。
- 不改动 `types/oj-modules.d.ts`；不为 S009 增加配置开关或豁免项（oj build 硬门禁，豁免只会延迟暴露）。
- 不执行 npm 实发（仅 bump + 本地重建验证）。

## BDD 用例（TDD 锚）

```gherkin
功能: global.d.ts 单一真源同步（REQ-UPG-02a）
  场景: vendor 安装新版 oj 后刷新 global.d.ts
    给定 工程 global.d.ts 为旧版（缺 secret 声明）
    当 ojm vendor 安装带新 bin/devkit/global.d.ts 的 oj
    那么 global.d.ts 更新为 devkit 内容，旧版备份为 global.d.ts.bak
  场景: 重复同步幂等
    当 global.d.ts 已与 devkit 一致时重跑同步
    那么 不写盘、不生成 .bak
  场景: init 重跑不回退新版 devkit 类型
    给定 bin/devkit/global.d.ts 比 cli 模板 global.d.ts 更新
    当 执行 ojm init --yes
    那么 global.d.ts 保持/刷新为 bin/devkit 版本而非模板旧版
  场景: bin/devkit 缺失时回退模板
    当 bin/devkit/global.d.ts 不存在时执行 init
    那么 使用 templates/global.d.ts（既有行为不变）

功能: 工具链版本三元组告警（REQ-UPG-02b）
  场景: build/dev 遇到低于门禁的本地 oj
    给定 bin/.oj-version 为 v0.1.158（MIN_OJ_VERSION=0.2.1）
    当 运行 ojm build 或 ojm dev
    那么 输出含 cli / runtime / oj 版本三元组与「ojm vendor」升级指引的警告

功能: ojm api --check 拦截跨路由 api.ts import（REQ-UPG-04）
  场景: 别名或相对路径 import 路由入口
    当 count/api.ts 含 import { x } from "#/order/search/api" 或 "../search/api"
    那么 checkApi 产出 level=error、kind=api-import-forbidden，消息含「_shared」
  场景: import _shared 或普通 service 文件
    当 文件仅 import "#/order/_shared/x" 或相对 _shared 文件
    那么 不产出 api-import-forbidden
```

## 任务（INVEST 切分）

- [x] T1 本计划文档
- [x] T2 REQ-UPG-02a：`vendor-devkit.test.ts` / `init.test.ts` 先写红用例 → `vendor.ts`
      实现 `normalizeOjGlobalDts` + `syncOjGlobalTypes` 并接入 `vendorCommand`；
      `init.ts` 步骤 1d 优先读 `bin/devkit/global.d.ts`、步骤 4 改走 `syncOjGlobalTypes`
- [x] T3 REQ-UPG-02b：`vendor.ts` 导出 `warnIfOjOutdated(projectRoot)`，`build/backend.ts` 与
      `dev.ts` 接入 + 单测
- [x] T4 REQ-UPG-04：`contract-check.test.ts` 先写红用例 → `check.ts` 新增
      `checkApiImports`（静态 import/export + 动态 import 字面量，支持相对与 `#`/`#/` 别名）；
      `manual.md` §1.7 四红线改五红线、§10.1 `global.d.ts` 口径与附录 5 项能力索引更新，
      跑 `sync-devkit.mjs`
- [x] T5 版本推进 `0.2.108 → 0.2.201`（cli + runtime 两包 lockstep，配对 oj@v0.2.1）+ 重建 runtime / shell-dist /
      `sync-host-versions.mjs` + `sync-devkit.mjs`
- [x] T6 全量门禁（`test:cli`、根仓相关测试对比基线、三套 typecheck、eslint、`package-guards` lockstep）
      + 回填任务状态与总结

## 风险与备注

- `global.d.ts` 覆盖沿用既有 `.bak` 约定：用户自定义全局扩展仍应放 `types/*.d.ts`，避免被刷新覆盖。
- `syncOjGlobalTypes` 内的 `StreamWriter.write` 修补仅匹配上游 0.2.1 的精确窄化签名
  `write(chunk: string): void;`，上游修复后该替换自然空转，无需版本分支。
- S009 检查只解析存在的目标文件（相对路径与 `#`/`#/` 别名），不做全程序类型检查，避免误报与性能开销。

## 变更记录

- 2026-12-14 10:30 初版。
- 2026-12-14 10:42 全部任务闭环；按用户要求版本号定为 `0.2.201` 以配对 `oj@v0.2.1`。

## 总结

- **关键过程**：
  1. REQ-UPG-02a：`vendor.ts` 新增 `normalizeOjGlobalDts` / `readDevkitGlobalDts` / `syncOjGlobalTypes`，
     `vendorCommand` 安装或幂等跳过时均同步工程根 `global.d.ts`（差异先备份 `.bak`，一致零写入）；
     `init.ts` 框架自治文件刷新优先读已装 `bin/devkit/global.d.ts`，步骤 4 复用同一出口，杜绝旧模板回退。
  2. REQ-UPG-02b：`vendor.ts` 新增 `warnIfOjOutdated(projectRoot)`，本地 `.oj-version` 低于
     `MIN_OJ_VERSION` 时输出 cli / runtime / oj 三元组与 `ojm vendor` 指引（只提示不阻断），
     接入 `build/backend.ts` 与 `dev.ts` 全栈分支。
  3. REQ-UPG-04：`contract/check.ts` 新增 `checkApiImports`（违规类型 `api-import-forbidden`，
     error 级），AST 扫描静态 `import` / `export ... from` 与动态 `import("...")` 字面量，
     解析相对路径、`#/<模块>/…`、`#…` 及 `?query`/`#frag` 后缀，命中存在的路由入口 `api.ts`/`api.js`
     即给出 `_shared` 下沉指引；`manual.md` §1.7 扩为五红线并补 oj 0.1.159+ 五项新能力索引，
     `SKILL.md` / `README.md` / `newcomer.md` 同步口径。
  4. 版本按配对约定 bump 为 `0.2.201`（cli + runtime lockstep，对应 `oj@v0.2.1`），
     重建 runtime 与 `shell-dist` 并同步 `host-versions.json`。
- **编码中发现的问题（已记录）**：
  - 工具链规则冲突（既有已知坑）：`init.ts` 三元 + `??` 多行续行触发 `style/indent-binary-ops`
    与 `style/no-mixed-spaces-and-tabs` 互斥；拆出 `devkitDts` 单行变量彻底消续行。
  - 文档守卫约束（反常识）：`devkit-docs.test.ts` 将 `S0\d{2}` 列为框架仓内部代号禁止出现在
    随 `init` 分发的手册中——`docs/devkit/` 发货文档改写为「api.ts 不可被 import」人话描述，
    上游错误码 `S009` 仅保留在 `oj-api-dev` 参考快照与 `check.ts` 报错文案里。
- **验证结果**：
  - `pnpm test:cli`：76 文件通过 / 1 跳过，762 用例通过 / 3 跳过（含 `package-guards` lockstep）。
  - 根仓 `pnpm exec vitest run`：165 文件通过 / 1 跳过，1131 用例通过 / 1 跳过，**0 失败**。
  - 根仓 + cli + runtime 三套 `tsc --noEmit` 全绿；`pnpm lint` 0 error（仅模板存量 7 条 warning）。
- **耗时**：本阶段约 12 分钟（10:30–10:42）；含上一阶段 oj 0.2.1 vendor 升级合计约 30 分钟。
