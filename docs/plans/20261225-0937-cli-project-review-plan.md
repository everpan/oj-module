# `packages/cli` 全包四角色评审与零行为变更优化计划

- 日期：2026-12-25 09:37
- 分支：`chore/cli-project-review`（基于 `chore/oj-0.2.10-align` 的 `a74e2eb5`，含站点首页路由与 oj 0.2.10 对齐成果）
- 原则：SOLID / DRY / INVEST、Ponytail（最小完整改动，宁缺毋滥）、**不改变原有功能**、先文档后代码、TDD / BDD
- 评审范围：`packages/cli` 整个子项目
  - `packages/cli/src/`（`ojm` 工具链：build / dev / preview / init / api / contract / upgrade / vendor / market / solution / keygen 等）
  - `packages/cli/shell/`（预构建宿主源码）
  - `packages/cli/templates/`（模板工程：后端 `src/app/api/**`、前端页面、`migrations` / `seed` / 多数据库方言、权限/多租户/站点管理/生命周期安装等）
  - `packages/cli/scripts/`、`package.json`、`vitest.config.ts`、`tsconfig` 相关配置
- 只读参考边界：`packages/runtime`、`web/`、根 `tests/`。允许为 `packages/cli` 新增/修改根 `tests/` 下对应测试；**不修改 `packages/runtime` 与 `web/` 的生产代码**。

## 1. 「不改变原有功能」准入标准（优化护栏）

| 编号 | 类别 | 准入结论 | 判定细则 |
| --- | --- | --- | --- |
| G-1 | 纯内部 DRY 提取 | 允许 | 把多处逐字/语义完全相同的片段（权限校验、参数解析、SQL 片段、路径处理、错误响应构造）提取为内部 helper 复用，对外输入输出逐字节一致 |
| G-2 | SRP 小步拆分 | 允许（保守） | 仅在函数内部拆纯私有子函数且不改变执行顺序、副作用次序、错误抛出类型与消息；不新建空壳抽象层/接口（Ponytail） |
| G-3 | 死代码/未用变量清理 | 允许（需证明） | 仅清理明确无引用的内部私有函数/导入/死分支；不删除可能被外部 import 或插件动态引用的导出，不改 CLI 对外导出契约 |
| G-4 | 等价性能优化 | 谨慎允许 | 只限不改变可观测结果的等价变换（如消除重复的同步文件读取/重复 JSON 序列化/循环内重复正则编译、请求内纯函数记忆化）；**不做**可能改变行序/并发时序/缓存新鲜度/事务边界的 SQL 合并、并发化或加缓存 |
| G-5 | 前端渲染优化 | 谨慎允许 | 仅消除明确多余的重复计算/无效重渲染且不改依赖语义、不改 hook 顺序、不改 effect 触发时机语义 |
| G-6 | 行为缺陷 / UX 不一致 / 文案或错误码差异 | **本轮不改代码，只记录** | 任何会改变可观测行为（含「修 bug」导致返回值、状态码、stdout 文案、跳转目标、时序改变）的项，统一列入第 5 节「待确认行为变更清单」，由用户决定是否另起任务 |
| G-7 | 契约与产物纪律 | 强制遵守 | 不改 `templates/src/**/__client`（生成物）、`templates/openapi.json`、`templates/bin/`（vendored 二进制/devkit）、`vendor/host-versions.json`；本轮不做版本 bump；若改动 `shell/`，完成后必须重建 `shell-dist` 并跑 lockstep 守卫 |

## 2. 四角色评审章程（只读并行）

四位专家同时后台运行，纪律统一：

1. **只读**：不得修改任何仓库文件、不得执行任何 git 写操作（checkout/commit/stash/clean 等一律禁止）。
2. **禁止并发重型任务**：不得运行 `pnpm build`、`build:shell`、`ojm dev/build/preview`、根 `uni-dev-smoke.test.ts` 或全量 vitest 多开并发；只允许静态阅读代码 + 跑轻量只读命令（`rg`、`tsc --noEmit` 单个检查、针对单个小测试文件的 vitest）。需要写分析产物时只写 `/tmp/`。
3. **防误报基线**（已知事实，不算本次评审发现）：
   - Node 25 下根测试有 5 个文件因 happy-dom `localStorage.setItem is not a function` 基线失败：`keep-alive-layer.test.tsx`、`mobile-menu-autoclose.test.tsx`、`layout-menu-open-keys.test.tsx`、`solution-routes-store.test.ts`、`portal-container.test.tsx`。
   - 测试 stderr 中 `AggregateError: connect ECONNREFUSED 127.0.0.1:3000` 是部分测试预期探测无服务器的噪音。
   - `packages/cli/src/__tests__/templates-schema-columns.test.ts` 只在 `packages/cli/vitest.config.ts` 下收集，不在根 vitest 收集。
   - `templates/src/app/api/**/__client` 与 `openapi.json` 是契约生成物，重复/样板代码归生成器（`src/contract/`）管，不直接手改生成物。
4. **产出要求**：每条发现必须给 `相对路径:行号` 证据、问题机理（SOLID/DRY/INVEST 对应哪条）、最小修复建议、**是否零行为变更（给出为什么不变的可论证理由，或指出哪里会变）**、预估收益与风险（P0/P1/P2/P3）。同时单列「明确不建议动」清单（避免过度设计/伤筋动骨重构）。
5. **防截断**：完整报告写入 `/tmp/ojm-cli-review-<role>.md`，最终回复只给 ≤2000 字精炼摘要 + Top 8 发现表。

| 角色 | 代号 | 重点视角 |
| --- | --- | --- |
| 全栈开发工程师 | `fs` | `src/`（CLI 命令与 `shell`/`templates` 交互层）跨模块重复代码、超长函数多职责、错误处理不一致的内部收敛空间、契约生成与 mock/build/dev 链路重复逻辑、shell 宿主源码重复与边界 |
| 站点优化专家 | `site` | `templates/` 站点/多租户/权限/菜单/配置/国际化/三方言 SQL（sqlite/mysql/pg）与迁移、seed、模块生命周期安装卸载中的跨模块重复实现与不一致维护风险；i18n 键一致性（只读发现）、文档与实现漂移 |
| 性能优化专家 | `perf` | `packages/cli` 内的确定性零风险性能点：CLI 构建/dev/api 流程中的重复同步 IO/重复编译/重复读盘、循环内正则与编译器重复创建、后端 handler 内循环单条 SQL（仅报告，默认不改时序）、React 端无 selector 订阅导致整树重渲染、模板页面包裹重复渲染 |
| 产品用例专家 | `uc` | 从用户旅程与用例完备性审查 `templates` 与 `ojm` 对外行为：登录/登出/首页回落、角色权限与菜单过滤、站点管理设置项校验与反馈、用户/角色/组织/字典等基础管理 CRUD 边界、CLI init/upgrade/vendor/api 错误提示与可恢复性；发现「测试没覆盖到的行为契约」→ 先补表征测试；发现「行为缺陷」→ 只记录不改 |

## 3. BDD 验证策略（先测试后实现）

- 纯重构（G-1/G-2/G-3/G-4/G-5）：
  1. 若目标逻辑现有测试覆盖薄弱，**先补表征测试并在重构前运行通过（GREEN on before）**，锁定既有输入→输出、抛错与副作用契约；若补表征测试时发现现状与直觉不符，以「现状即行为」为准（除非列入 G-6 待确认）。
  2. 若提取出新的独立内部模块/导出 helper 需要独立单测：先写单测验证导入失败（RED）→ 提取实现 → GREEN。注意这属于纯移动，不新增对外能力。
  3. 重构后同批测试必须全绿，且 ESLint（变更文件）、双 `tsc` 无新增错误。
- 不改行为的回归判据：CLI 命令 stdout/stderr 与退出码、HTTP 状态码/响应 JSON/SQL 写入集合、React 渲染 DOM 与回调次数均不变。

## 4. 回归门禁（三套 vitest 不可漏）

- [ ] 根 vitest（排除 5 个已知 Node 25 localStorage 基线坏档与本地重活 `uni-dev-smoke`；至少覆盖 `tests/cli/`、`tests/shell/`、`tests/templates/` 及所有被改文件相关测试）
- [ ] CLI 包内 vitest：`pnpm exec vitest run --config packages/cli/vitest.config.ts`（含 `templates-schema-columns.test.ts`）
- [ ] 模板后端 vitest：`pnpm exec vitest run --config packages/cli/templates/vitest.config.ts`（基线 73 文件 / 1376 用例）
- [ ] 类型检查：根 `pnpm typecheck` 与 `packages/cli/templates` 的 `tsc --noEmit`
- [ ] ESLint：所有变更文件 0 error（注意续行字符串规则陷阱：避免 `+` 多行拼接振荡，拆变量）
- [ ] 契约漂移门禁：`tests/templates/contract-drift-guard.test.ts`（若动了 handler response/路由必须保持 0 diff）
- [ ] 若改动 `packages/cli/shell/` 或依赖了 runtime 新构建产物：重建 `pnpm --filter @oj-module/cli build:shell`（不 bump 版本）并复跑 shell lockstep 测试

## 5. 任务清单与发现汇总（评审后回填）

- [x] **CLI-R1**：确认范围收敛为 `packages/cli`、建立分支 `chore/cli-project-review`、写评审计划文档（09:37）
- [ ] **CLI-R2**：四专家并行只读评审，报告落盘 `/tmp/ojm-cli-review-*.md`
- [ ] **CLI-R3**：汇总交叉去重，按第 1 节护栏筛选落地项（G-1~G-5）与「待确认行为变更清单」（G-6），补 BDD 场景表格
- [ ] **CLI-R4**：按逻辑小批实施（每批先表征测试/TDD，后实现，批内回归）
- [ ] **CLI-R5**：全量回归门禁执行并记录结果
- [ ] **CLI-R6**：回填问题分类（反常规/反常识/与业界不符等）、总结（关键过程与耗时），提交（中文 subject、禁用 Co-Authored-By）

### 5.1 落地优化 BDD 场景与任务映射（待 CLI-R3 回填）

（待回填）

### 5.2 发现但本轮不改的行为变更清单（G-6）（待 CLI-R3 回填）

（待回填）

### 5.3 上游附带问题记录（不在本分支处理）

- `oj-bin` tag `v0.2.10` 的 GitHub `release` 工作流（run `51702561577`）失败于 `fmt + clippy + typecheck` 的 `cargo fmt --check`：`oj/src/seed.rs:957`、`oj/src/seed.rs:971` 有 rustfmt 差异。导致后续打包与 `publish-npm` 未执行，npm `@oj-bin/oj` 最新仍为 `0.2.9`。ojm 门禁已钉 `0.2.10`（本地 vendored 二进制为自编译 0.2.10，功能验证通过），但 npm 闭环需上游补 fmt 并重触发发布（涉及推 main 与移动已推 tag，需用户确认后另做）。
