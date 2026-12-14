# `ojm deploy` 命令面设计（2026-12-14 15:24）

> **后续补充（2026-12-14）**：本计划落地后，用户进一步把命令面按「操作对象」明确为两对——
> **源码面** `ojm init` / `ojm update`（更新脚手架到最新 + 源码同步 + dist 重编译，实现 `src/update.ts`）、
> **产物面** `ojm deploy` / `ojm deploy update`（只发布/升级编译产物与二进制，不碰框架源码）。
> 即本计划里的 `ojm deploy update` = 用户口头说的「原 ojm update」，现在明确只管产物；
> 源码升级由新增的 `ojm update` 承担。D1–D5 保持不变，`ojm upgrade` 已移除，未留兼容别名。
> 实现版本随本次 feat bump 到 **0.2.203**；oj 0.2.2 已发布，D0 解除。

## 背景

1. **语义混在一起**：空目录首装目前埋在 `ojm upgrade` 里（0.2.105 引入，见
   `docs/plans/20261210-0922-ojm-upgrade-deployment-artifacts.md`）。`upgrade` 一个命令既做
   「已有部署实例升级」又做「空目录全量首装」，用户口头把它叫 `ojm update`，说明命令面本身
   没有把两件事分开。
2. **真机核查（2026-12-14）**：空目录跑 `ojm upgrade --yes` 确实进入 deploy 分支，`pnpm add`
   成功；但 S4 的新 CLI `init --yes` → `vendor` 被 oj 版本门禁拦下
   （npm latest `@oj-bin/oj` = 0.2.1 < 本仓 `MIN_OJ_VERSION` = 0.2.2）→ 回滚成空目录。
   在本机临时目录把门禁降到 0.2.1 后，init 顺利落 370 个文件（src/、config.yaml、证书、
   bin/、cdn/ 齐全），**说明 deploy 链路本身完好，卡的是发布时序**。用户已决定等 oj 0.2.2
   发布、自行验证后再讨论修复，暂不改代码（见决策 D0）。
3. **需要明确的两个动作**：
   - `ojm deploy` —— 在空目录/空文件夹一次性发布「二进制 + 编译产物 + 干净站点」；
   - `ojm deploy update` —— 升级既有站点，并把站点同步到最新版本。

## 目标（SMART）

1. 新增命令面 `ojm deploy`（首装/发布）与子命令 `ojm deploy update`（升级/同步），中英文帮助
   双语齐备；两者语义互斥、各司其职。
2. `ojm deploy` 的目标 = **空目录直接部署**（承接 `ojm upgrade` 现有空目录分支），一次产出
   可运行站点：脚手架源码、配置与证书、`bin/` 二进制与 devkit、`cdn/` 随站 bundle，以及
   `dist/` 编译产物。
3. `ojm deploy update` 的目标 = **既有站点升级并同步到最新**：cli/runtime 依赖、`bin/` 二进制、
   `cdn/` bundle、`dist/` 编译产物全部对齐目标版本；自定义源码、config.yaml、站点 DB 不动。
4. 失败语义明确：首装失败清空回空目录；升级失败按阶段回滚并报告；`dist/` 重建做备份保护。
5. 本轮**只出方案文档，不动实现代码**（用户 2026-12-14 拍板「先出方案文档」；「要方案不实现」）。

## 非目标

- 不降低或绕过 `MIN_OJ_VERSION`（D0：等 oj 0.2.2 发布，不发兼容兜底）。
- 不做远端 HTTP 推送/registry 上传——用户已确认发布目标就是「空目录直接部署」，`--site-url`
  那类推送不在本命令范围。
- 不改自定义模块源码、`config.yaml`、站点 DB（与 0.2.105「只升部署产物」边界一致）。
- 不在本轮改 `ojm upgrade` 的代码；其去留是待拍板决策 D1。

## 命令面（建议）

```
ojm deploy [--yes] [--to <version>] [--registry <url>] [--no-build]
  空目录首装/发布：评估（只读）→ pnpm add 钉版 → 新 CLI init --yes 全量脚手架
  → pnpm install 补齐 → ojm build 产出 dist/ → 完成。失败清空回空目录。

ojm deploy update [--yes] [--to <version>] [--registry <url>] [--no-build]
  既有站点升级/同步：评估（只读）→ 备份（顶层文件 + dist/）→ pnpm add 钉版
  → 新 CLI vendor 覆盖 bin/ → ojm build 重建 dist/ → cdn/ bundle 刷新（best-effort）
  → 完成。S3/S4/build 失败回滚，S5 失败仅警告。
```

选项口径：

| 选项 | 含义 | deploy | deploy update |
|---|---|---|---|
| `--yes` | 非交互确认；无则只打印评估、零写入 | ✓ | ✓ |
| `--to <version>` | 钉目标版本，缺省 registry `dist-tags.latest` | ✓ | ✓ |
| `--registry <url>` | registry 地址，贯穿 `pnpm add` 与子进程 `NPM_CONFIG_REGISTRY` | ✓ | ✓ |
| `--no-build` | 跳过 `ojm build`，不产出/重建 `dist/`（见 D2） | ✓ | ✓ |

`deploy` 不带子命令 = 首装；`deploy update` = 升级。目标目录缺省为当前 cwd（见 D4）。

## 执行流程

### `ojm deploy`（首装，空目录）

1. **前置判定**：目标目录不存在或严格为空（`readdir` 零项）才进首装；非空且非 ojm 工程
   报「不是空目录，请用 `ojm deploy update` 升级；或清空目录后重试」。
2. **评估（只读）**：解析 cli/runtime latest + 配对版本；预告 oj 门禁要求；零写入，无 `--yes`
   只打印。
3. **S3 钉版**：`pnpm add -D cli@<to> runtime@<rt>` 在空目录生成 `package.json`/lock/node_modules。
4. **S4 全量脚手架**：`node <proj>/node_modules/@oj-module/cli/bin/ojm.mjs init --yes`
   ——落 `src/`、`config.yaml`、证书、`bin/`（含 vendor 下载 oj + devkit）、`cdn/` bundle。
5. **S5 补齐依赖**：`pnpm install`（init 合并进来的 devDeps 如 `@dnd-kit/*` 需落盘）。
6. **S6 编译产物**：`ojm build` 产出 `dist/`（干净站点，无旧产物被删的风险）。`--no-build` 跳过。
7. **完成**：输出版本三元组 + 下一步（`pnpm dev` / `ojm preview`）。
8. **失败**：任一阶段抛错 → 清空目标目录回空，报告阶段 + 原始错误；无备份（空目录无既有物）。

### `ojm deploy update`（升级既有站点）

1. **前置判定**：目标目录非空且 `package.json` 钉了 `@oj-module/cli`；空目录报「空目录请用
   `ojm deploy` 首装」。
2. **评估（只读）**：当前 cli/runtime/oj → 目标版本；声明受影响面
   （`package.json`/node_modules/`bin/`/`cdn/`/`dist/`）与不受影响面（自定义 `src/`、
   `config.yaml`、DB）；无 `--yes` 只打印。
3. **S2 备份**：顶层清单文件（同 0.2.105 的 `.ojm-upgrade/backup-<ts>/` + sha256，保留 3 份）
   **外加 `dist/` 整树**——因为 `ojm build` 的 `mergeShellSite` 会先 `rmSync dist/`，必须能恢复。
4. **S3 换版**：`pnpm add -D cli@<to> runtime@<rt>`（显式 `--registry` 透传）。
5. **S4 二进制**：新 CLI `ojm vendor` 覆盖 `bin/`（`NPM_CONFIG_REGISTRY` 贯穿）。
6. **S5 编译产物**：`ojm build` 重建 `dist/`，把编译产物同步到新版本。`--no-build` 跳过。
7. **S6 bundle**：`cdn/` 随站 bundle 刷新（best-effort，失败仅警告）。
8. **完成**：输出升级前后版本三元组 + 受影响面摘要。
9. **失败**：S3/S4/S5 失败 → 恢复备份（含 `dist/`）+ `pnpm install`，报告阶段 + 原始错误 +
   备份路径；S6 失败仅警告；`bin/` 前进-only 不回滚（与 0.2.105 一致）。

## 与现有命令的关系

| 命令 | 职责 | 与本设计的关系 |
|---|---|---|
| `ojm init` | 幂等补缺脚手架；`--yes` 恢复保护根 | 仍是 `deploy` 首装 S4 的底层动作，不变 |
| `ojm build` | 产出 `dist/`（API + 模块 + 合并站点） | 成为 `deploy`(S6) / `deploy update`(S5) 的编译产物步骤 |
| `ojm vendor` | 下载/覆盖 `bin/` 二进制 | `deploy update`(S4) 的二进制步骤；`deploy` 由 init 间接调用 |
| `ojm upgrade` | 现：升级部署产物 + 空目录首装 | 语义被拆分到 `deploy` / `deploy update`，去留见 D1 |
| `ojm preview` | 生产形态起服 | 不变，作为两个命令的「下一步」提示 |

## 关键决策点（待拍板）

- **D0（已定，暂缓）**：oj 门禁 0.2.2 未发布 → 两个命令的真机验证都被卡。等 oj 0.2.2 发布后
  再实现/验证，不降门禁。**本方案的可行性前提**。
- **D1：`ojm upgrade` 去留**。建议**移除** `upgrade` 命令入口，用 `deploy` / `deploy update`
  取代，CHANGELOG 与文档写明迁移；按本仓「不做向后兼容兜底」惯例不加 alias。备选：保留
  `upgrade` 作为 `deploy update` 的别名过渡（需用户明确要求才做）。
- **D2：`deploy` 是否默认跑 `ojm build`**。用户口径含「编译产物」，建议默认跑；`--no-build`
  仅用于只要脚手架/只要二进制的场景。需确认「干净站点」是否等同于含 `dist/`。
- **D3：`deploy update` 是否同步内置模块源码**（`init --yes` 恢复 `src/app`/`src/oj-market`）。
  建议**不同步**（延续 0.2.105），`init --yes` 作为手动后续步骤；若「同步最新版本」要求连
  内置模块源码一起更新，则需加开关并明确会丢弃保护根本地修改。
- **D4：是否接受目标目录位置参数** `ojm deploy [dir]`。现有 `upgrade` 只认 cwd；建议首装支持
  可选 `[dir]`（便于 `ojm deploy ./empty-dir`），升级仍认 cwd；需确认。
- **D5：`dist/` 备份与原子换**。建议升级前整树备份 `dist/`，`ojm build` 失败即恢复；更稳妥的
  做法是 build 到暂存目录再整体换位（避免失败时站点处于半更新态），但改动面更大，需确认取舍。

## 风险与阻塞

1. **发布时序阻塞（硬）**：`MIN_OJ_VERSION=0.2.2` 但 npm latest=0.2.1，两个命令当前都无法
   真机跑通；等 oj 0.2.2 发布是前置条件（D0）。
2. **`dist/` 破坏性重建**：`mergeShellSite` 先 `rmSync dist/`，升级失败若不备份会留下半截站点；
   D5 必须落实。
3. **回滚边界**：`bin/` 前进-only；首装失败清空目录；升级失败恢复顶层文件 + `dist/` + 重装
   依赖。边界要在文档与测试里钉死。
4. **重复/漂移**：`deploy update` 跑 `ojm build` 前需确认源码与 config 未漂移（已有
   `scaffold-guard` / `module-state-guard` 门禁，build 自带），无需重复实现。
5. **幂等**：`deploy` 对非空目录必须拒绝而非静默覆盖；`deploy update` 已是最新版应零写入退出。

## BDD 用例（TDD 锚，供后续实现）

```gherkin
功能: ojm deploy 空目录首装
  背景: 目标目录为空/不存在，registry 最新 cli=0.2.202、runtime 同版
  场景: 只评估（无 --yes）
    当 ojm deploy
    那么 输出目标版本与 oj 门禁预告、零写入、提示加 --yes
  场景: 首装成功
    当 ojm deploy --yes
    那么 pnpm add 钉版 → init --yes 全量脚手架 → pnpm install → ojm build
    且 bin/ 有 oj、cdn/ 有 bundle、dist/ 有编译产物
    且 输出「部署完成」+ 版本三元组，无 .ojm-upgrade 备份目录
  场景: --no-build
    当 ojm deploy --yes --no-build
    那么 不产出 dist/，其余步骤不变
  场景: 首装失败回滚
    当 init --yes 或 ojm build 以非零退出
    那么 目录清空回空、报告阶段与原因、退出码 1
  场景: 非空目录被拒
    当 目标目录有文件但无 ojm 脚手架
    那么 报「非空目录请用 deploy update」、零写入

功能: ojm deploy update 升级并同步
  背景: 既有工程钉 cli=0.2.97，registry 最新=0.2.202
  场景: 只评估
    当 ojm deploy update
    那么 输出 当前→目标 版本、受影响/不受影响面、零写入
  场景: 升级成功并同步最新
    当 ojm deploy update --yes
    那么 pnpm add → vendor 覆盖 bin/ → ojm build 重建 dist/ → cdn bundle 刷新
    且 自定义 src/ 与 config.yaml 逐字节不变
    且 输出升级前后版本三元组
  场景: build 失败回滚 dist
    当 ojm build 以非零退出（dist 已被 rmSync 清空）
    那么 从备份恢复 dist/ 与顶层文件、pnpm install、报告阶段与原因
  场景: 已是最新版
    那么 零写入、提示如需单独升二进制用 ojm vendor
  场景: bundle 刷新失败
    那么 仅警告、升级保持成功

功能: 命令面
  场景: ojm --help
    那么 列出 deploy 命令组及 update 子命令，中英文按 OJM_LANG 切换
  场景: ojm upgrade（D1 移除后）
    那么 报未知命令并给出 deploy / deploy update 迁移指引
```

## 任务切分（后续实现用，本轮不执行）

- T1 决策 D1–D5 拍板（尤其 D0 的 oj 0.2.2 发布前提）。
- T2 `usage.ts`：新增 `deploy` 命令组（含 `update` 子命令详解与选项），按 D1 处理 `upgrade`。
- T3 `cli.ts`：`makeAction` 新增 `deploy` 分发（bare=首装 / `update`=升级），仿 `market`/`registry`
  子命令解析。
- T4 新增 `deploy.ts`：从 `upgrade.ts` 抽出首装/升级核心，补 `pnpm install`、`ojm build` 步骤、
  `dist/` 备份恢复；注入点沿用 `fetchFn`/`runCmd`/`spawnOjm`/`stageNewCli`，新增 build 注入。
- T5 测试：新增 `deploy.test.ts`（上表用例），迁移/删除 `upgrade.test.ts`（按 D1）。
- T6 门禁：cli 单测全量 + typecheck + eslint + `check:circular-deps`；oj 0.2.2 发布后做一次
  真机空目录首装与升级冒烟。
- T7 文档与 CHANGELOG：命令面迁移说明；回填本计划任务状态与总结。

## 变更记录

- 2026-12-14 15:24 初版（用户定调：`deploy` = 空目录直接部署发布，`deploy update` = 升级站点
  并同步最新；先出方案文档，不实现）。
