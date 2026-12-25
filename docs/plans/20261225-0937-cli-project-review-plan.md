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
- [x] **CLI-R2**：四专家并行只读评审完成（约 09:38–09:53），四份完整报告归档至 `docs/reviews/20261225-0937-cli-review-{fs,site,perf,uc}.md`；全程工作区未被评审专家改动
- [x] **CLI-R3**：汇总交叉去重（09:59），按第 1 节护栏筛选落地项 OPT-1~OPT-8（G-1~G-5），明确不落地清单与 G-6 行为变更清单
- [ ] **CLI-R4**：按逻辑小批实施（每批先表征测试/TDD，后实现，批内回归）
- [ ] **CLI-R5**：全量回归门禁执行并记录结果
- [ ] **CLI-R6**：回填问题分类（反常规/反常识/与业界不符等）、总结（关键过程与耗时），提交（中文 subject、禁用 Co-Authored-By）

### 5.1 落地优化 BDD 场景与任务映射（CLI-R3 选定，08 批）

> 通用验收（Then-0）：每批落地后，CLI 命令 stdout/stderr 与退出码、后端 HTTP 状态码/响应 JSON/审计字段、SQL 结果集合与行序、前端渲染 DOM 均与改动前一致；`package.json` `exports` 公共子路径导出成员**零新增**（`esm-exports.ts`、`info.ts`、`index.ts`、`build.ts`、`manifest.ts`、`config.ts` 不新增任何 export）。

| 批次 | BDD Given / When / Then（含多条件数据表） | 最小改动落点 | TDD / 表征测试策略 |
| --- | --- | --- | --- |
| **OPT-1** 后端 `fail`、base64、公钥字节收敛 | Given 任意 `status`、`message` 与可选 `extra`；When 调共享 `fail(status, message, extra)`；Then 抛出 `Error` 实例，`message` 原值，可枚举自有键两参时为 `["status"]`、三参时为 `["status", ...Object.keys(extra)]`，`failWith` 信封 data 键值与原私有实现一致。<br/>Given 长度 0..80 及全字节值 `0..255` 的 `Uint8Array`；When 经 `sha384.ts::bytesToBase64` 与 `crypt.ts::bytesToB64` 编码；Then 均与 `Buffer.from(b).toString("base64")` 逐字相等。<br/>Given 64 位 hex 或非 hex 字符（含 `zz`）串；When 调 `publicKeyBytes32`；Then 返回长度 32 的 `Uint8Array`，非 hex 段 `parseInt(NaN)` 写 Uint8Array 归 0（保留旧循环现状，外层各自 try/catch 不变） | `templates/src/app/api/_platform/_shared/respond.ts` 新增 `export function fail`；收敛 site A-1 核实 17 处私有副本（保留 `bot.ts` 的 `botFail` 导出别名、`cdn/shared.ts` 的 `fail` 导出绑定；`trust.ts` 用 `import { fail as failStatus }` 或替换私有名）；`sha384.ts`/`crypt.ts` 保留导出函数名改委托 `_shared/base64.ts`；`_lifecycle/trust.ts` 导出原名 `PUBLIC_KEY_HEX` 与 `publicKeyBytes32` 供 `steps/verify.ts`（已 import `../trust`，无环）与 `cdn/shared.ts` 复用 | 先写 `fail` 与 `publicKeyBytes32` 单测看导入失败 RED → 实现导出 GREEN；base64 对拍测试为纯等价表征测试（重构前后均 GREEN）；后端全量 `.spec.ts` 回归信封/状态码 |
| **OPT-2** 部门 `.response` schema 工厂收敛 | Given 4 个组织路由入口（`tree`/`departments`/`picker`/`members`）的 handler `.response`；When 用 `org-read.ts` 的 `deptItemSchema()`/`memberItemSchema()` 工厂替代本地字面量；Then 序列化 JSON（含 `required` 顺序、`properties` 键序、`type` 数组顺序）与基线逐字一致，工厂每次返回新引用避免共享对象被原地改 | `org-read.ts` 导出 `deptItemSchema()`、`memberItemSchema()`；4 个非生成物 `api.ts` 改为 `const DEPT_ITEM = deptItemSchema()` 形式别名，`.response` 结构行不动 | 先写表征用例：断言 4 个入口 `.response` 与基线固定 JSON 快照 `toEqual`（或序列化字符串相等）→ 重构前 GREEN → 重构后 GREEN；跑 `contract-drift-guard.test.ts` 证 `openapi.json` 0 diff |
| **OPT-3** `oj-market/api` 内 `cdn/shared.ts` 共享件收敛 | Given 注入的 env 面或缺省全局回落；When 经共享 `execOf`/`sha256Of`/`verifyEd25519Of` 取函数面；Then **先构造闭包、后给 `globalThis.crypto`/`exec` 打桩**仍能调到新桩（惰性 `??` 回落不变），`env` 面显式给出时 `===` 返回原引用。<br/>Given `healIfMissing` 目标已存在 0 字节文件 / 不存在文件；When 调用；Then 0 字节存在文件**不重写**，不存在才写（`=== null` 语义不变）。<br/>Given `uploadFileBytesAt(i)` 在 `files` 非数组/越界/有 `key`/无 `key` 下；Then 前两种零 `blob.get`/`http.file` 副作用返回 `null`，`meta.key` 为真走 `blob.get(key)` 否则 `http.file(i)`；`uploadPairBytes`/`uploadSig` 外层 `<2` 守卫与严格串行 await 顺序不变。<br/>`isObj` 5 处同模块谓词收敛到 `cdn/shared.ts` | `templates/src/oj-market/api/cdn/shared.ts` 导出上述内部 helper（签名用最小结构类型）；`api.ts`、`upload.ts`、`cdn/api.ts`、`backfill.ts`（`verifyEd25519Of as verifyOf`）、`mcp-catalog.ts`、`cdn/api.ts`、`cdn/signed-auth.ts` 删私有副本改同模块 import；`backfill.ts` 的注入式 `readFileOrNull(f, path)` 不动 | 先写 `cdn/shared.ts` 新导出纯单测看导入失败 RED → 实现 GREEN；`fsFace` 经 `globalThis.fs` 桩、`http`/`blob` 全局桩测试；复跑现有 `upload-package`/`cdn-upload`/`backfill`/`market-api`/`mcp-catalog` spec |
| **OPT-4** CLI YAML 解析报错与匿名面 force-union 收敛 | Given 不存在的 `configPath` 或非法 YAML 文本；When 经 `readServerBlock`/`readOjApiPrefix`/`preview-config::parseConfigDoc` 读取；Then 统一抛 `[ojm] <path> 解析失败（不是合法 YAML）：<cause>\n该文件由 ojm init 生成…`（**保留 `readFileSync` 在 try 内的现状：ENOENT 也包成 YAML 报错**）；`preview-config` 解析出非数组对象/null 的后置分支（`null→{}`、数组 `TypeError`）原样保留。<br/>Given `forceUnionBuiltinAnonymous(target, fn?)` 被调用且未传 `fn`；Then 在函数调用时才惰性读 `readBuiltinAnonymous(templatesRoot())`，按先 `auth` 后 `tenant` 顺序原地 union `anonymous_paths`（非对象段不建键） | `src/oj-config.ts` 导出内部 `parseOjYamlWithHint(readText: () => string, configPath: string): unknown`（非包 `exports` 子路径目标文件）；`readServerBlock`、`readOjApiPrefix` 与 `preview-config.ts` 复用；软回退的 `readOjPluginsDir`/`readOjAnonymousPaths` 保留各自外层 try/catch 不硬套。`src/config-anonymous.ts` 导出 `forceUnionBuiltinAnonymous`，替换 `dev-secrets.ts` 与 `preview-config.ts` 逐字块 | 先补表征用例：不存在路径抛错含 `不是合法 YAML` 且带 ENOENT 详情（锁现状）、非法 YAML 报错文案前缀一致、`preview` 数组输入仍抛 `TypeError`；对 `forceUnionBuiltinAnonymous` 写新导出单测（RED→GREEN） |
| **OPT-5** registry / dev-secrets / vendor 纯函数 DRY 与私有死符号 | Given 字符串哈希与任意 JSON 值；When 调共享 `sha256Hex(text)`/`asRecord(v, what)`；Then 哈希与 `Buffer` sha256 hex 相等，非对象抛 `UsageError("[ojm] <what> 必须是对象")`（**保留 B4 `readLedger` 现状抛错类型不变**）；`registry-export.ts` 的 `Uint8Array` 哈希函数**不合入**。<br/>Given `config.local.yaml` 缺失/非法 YAML/`null` 文档；When 经 `readLocal(configPath)`（删死参 `projectRoot`）读取；Then 均返回 `{}`；`sealWithOj` 不 catch 异常（`keyPairUsable` 外层 catch 返 false、`provision` 向外抛不变）。<br/>Given `version` 字段为 `0`/`null`/缺失或文件不存在；When 调 `readPkgVersionOrUnknown`；Then 分别返回 `"0"`/`"unknown"`/`"unknown"`/`"unknown"`（锁 `??` 而非 `||`） | `src/publish.ts` 导出 `sha256Hex`/`asRecord`（内部 2 处内联哈希同步复用），`registry-import.ts`/`registry-sign.ts` 删本地副本并 import（`publish.ts` 不在包 `exports`）；`registry-sign.ts` 私有 `loadKeyPair` 收敛同文件两处私钥 PEM 加载；`src/dev-secrets.ts` 私有 `readLocal` 删 `projectRoot` 形参并供 `:161` 复用、私有 `sealWithOj`（不 catch，`keyPairUsable`/`canOpenWith` 的 `ojBin` 来源不动以保留 fs B5 现状）；`src/vendor.ts` 导出 `readPkgVersionOrUnknown`，`src/info.ts` 删私有 `readPkgVersion` 改 import（不新增 `info.ts` export）；`src/market/setup.ts` 删私有恒等 `pathOf` 与私有 `obtainToken` 未用尾参 `projectRoot` | 新导出 `sha256Hex`/`asRecord`/`readPkgVersionOrUnknown` 写单测（RED→GREEN）；`deepMerge` 用已有 export 补表征用例（数组替换、不改入参引用、`undefined` 键现状、primitive/object 冲突）；`registry-*`、`dev-secrets`、`info` 既有测试全回归 |
| **OPT-6** `deploy`/`update` 公共升级段与 `src` 零散去重 | Given S3 `pnpm add` 或 S4 `vendor` 抛错；When `deploy update` 或 `updateProject` 触发 `rollback(stageNo, err)`；Then `restoreBackup` 后执行 `runCmd("pnpm", ["install"], projectRoot)`，成功抛 `…已回滚至升级前状态（备份保留在 …）`，`restoreBackup`/`pnpm install` 自身抛错时抛 `…⚠️ 自动回滚也失败：…`（闭包捕获变量与文案逐字一致）；bundle 刷新保留 best-effort `try/catch` 与原文案。<br/>`esm-lexer.ts` 懒 `initSync` + `parse` 首次调用才初始化 wasm，连续解析含静态/动态 import 源码两次结果一致 | `src/deploy.ts` 导出内部（非包导出）`makeUpgradeRollback`、`refreshBundledSolutions`、`runUpgradeS3S4`（或等价最小参数函数，仅抽完全逐字部分；`config.yaml` 顶层键提示两文案括号内短语不同，不强合——避免间接拼接，跳过该小项），`src/update.ts` 调用复用。`src/manifest-contract.ts` 导出已有 `isObj` 供 `solution-readiness-guard.ts` 与 `market/cdn-layout.ts` 复用（无环前提下）；`src/install.ts` 相邻同正则 `SLUG_RE` 并入 `SEGMENT_RE`（错误消息 `.source` 不变）；新建约 12 行纯内部 `src/esm-lexer.ts` 供 `esm-exports.ts`（不新增公共导出）与 `build/module-build.ts` 共用；`src/oj.ts` 抽私有 stderr 尾部提示拼块（保持 `portInUseHint` 先算、`readLatestLogError` 后读顺序），`src/dev.ts` 删纯转发 `fallbackStarter` 直接用 `startOj` | 补 `makeUpgradeRollback` / bundle 刷新三分支（placed 有值 / null / 抛错）日志与异常消息表征测试（用依赖注入桩）；复用现有 `deploy.test.ts`、`update.test.ts`、`bare-specifier-scan.test.ts`、`shell-importmap.test.ts`、`port-check.test.ts`、`oj-health-host.test.ts` 回归 |
| **OPT-7** 零行为变化等价性能小项 | Given 同一 `.tgz` 目录含多版本同迁移/异迁移与坏压缩包；When `verifyMarket` 同步跑完；Then `checks` 项内容、顺序、`byName` 版本数组顺序与 `passed` 完全不变（首遍成功 `readTgz` 的 entries 存局部 Map，失败项不入 Map 走第二遍原 try/catch `continue`，全程同步无 `await`）。<br/>Given `planStubWrites` 多次调用同一 `apiRootOf(m)`；Then 单次闭包内 `Map<string,string>` 复用 `apiSrcOf` 结果（仅限单次 `planStubWrites` 调用存活，`run.ts` 在 `applyStubWrites` 前闭包已销毁）。<br/>Given `implementedRouteKeys` 已读 `text`；When 调 `scanHandlerFile(f, dir, name, text)`（可选第 4 参缺省仍自读）；Then 同一文件不再二次 `readFileSync`，返回路由行完全一致。<br/>Given `buildModules` 单次循环多个模块（`entryFile` 均在 `modulesSrc` 内）；When 循环外懒算一次 `collectBareImportedNames` 经可选第 3 参传入 `readModuleDefinition`；Then `Map` 键序与数组值与逐模块重算一致，树外 entry 回落原双参行为，不跨 `buildModules` 调用缓存，不改 `bundle.ts` 循环与 fail-fast 顺序 | `src/market/verify.ts`（私有函数局部传 Map，不改对外返回类型）、`src/contract/check.ts` 与 `src/contract/run.ts` 的 `apiRootOf` 闭包（`checkFromOpenapi` 签名不动）、`src/contract/handler-scan.ts`（`scanHandlerFile` 可选 `text`、`implementedRouteKeys` 复用已读 `text`；`handlers` 第二遍扫描不合并以避免签名大改）、`src/build/module-def.ts`（可选第 3 参 `bareNames`）与 `src/build/module-build.ts` 循环内懒算一次（`bundle.ts` 不动） | 补表征测试：对拍 `verifyMarket` 构造包（同迁移、异迁移顺序、坏包）优化前后等价预期；`apiRootOf` 聚合布局返回值一致；`scanHandlerFile` 传/不传 `text` 结果 `toEqual`；`readModuleDefinition` 传/不传预计算 `bareNames` `toEqual`（含 `module-def-jsx-stub.test.ts` 现有夹具）；`contract-drift-guard` 全过 |
| **OPT-8** 产品用例纯逻辑表征测试补齐（只加测试不改生产码） | 覆盖 uc 报告 Top 10 中非缺陷、无外部依赖的纯函数既有契约：<br/>`buildTreeData`（常规链、孤儿提根、自环/互指环不丢节点、超深 `depth>32` 分段现状）、`subtreeIds`（多根并集、成环终止、种子含不存在 id 现状保留）、`toCsv`（逗号/引号转义+末尾 `\r\n`、字段内 `\n` 保留、空数据仅表头）、`aliasPathEntries`/`renderAliasPaths`（manifest `name` 与目录名分叉、manifest 缺失/坏 YAML/`name` 空白回退目录名、非 `module-root` 布局空 paths）、`isReferenceApiForm`（`null`/数组/`{}`/`{foo:1}`/`{tables:{}}` 边界表） | 纯新增测试文件，不改生产代码 | 先写测试并在未改生产码状态下直接跑绿（GREEN on baseline，验证测试断言基于真实输出）；**故意不写入** `jsonSchemaToSample` `maximum:0`、`roleLabel` `title:""` 等缺陷现状的「锁 bug」断言，避免后续修 bug 被表征测试拦路；前端纯函数测试放在根 `tests/templates/`（根 vitest 收集域，已验证收集 `tests/**`） |

### 5.1.1 评审提出但本轮明确不实施的 A 类项（Ponytail 取舍）

| 来源项 | 不实施理由 |
| --- | --- |
| fs A10（`module-build.ts` `entry.js` sha384 去重） | perf C-1 实测单模块仅省 0.17~1.85ms、7 模块合计 2~4ms，收益低于噪声门槛，回归 C |
| fs A11（`cli.ts` `makeAction` `case "registry"` 140 行拆 4 私有函数） | 纯视觉搬移、无重复逻辑消除，闭包参数多且依赖 `return exit(...)` 的 spy 调用细节，churn 风险大于收益 |
| fs A7.3（`install.ts` 与 `sign.ts` 共享 `TGZ_STEM_RE`） | 单行正则字面量，跨文件共享会让 `sign.ts` 新引入 `install.ts`（拉入 site 依赖链）模块边，代价大于 1 行去重 |
| site A-9（`org-read.ts` `pageSlice` 泛型映射收尾）、site A-10（`DEFAULT_ORG_DEPS` 共享常量） | A-9 为消 6 行引入泛型 mapper 分支不划算；A-10 把 4 处独立字面量改为共享可变对象引用，收益 4 行却引入跨调用方共享可变状态风险 |
| site C-1（`_lifecycle` 12+ 处三行 `isObj` 再铺一轮） | 单行谓词跨 12 个核心生命周期文件改动 churn 远大于省 30 行 |
| perf A2 完整版（合并 `handlers` 与 `implemented` 两次全量扫描并贯穿 `checkFromOpenapi` 签名） | 已采纳其中零风险的 `implementedRouteKeys` 内部去重读盘部分；贯穿私有函数签名改两集合构建留后续需要时再做（节省仅 ~15–30ms 于契约检查） |
| perf A1 的 `bundle.ts` 多循环传参改造 | 只保留 `buildModules` 单次循环内的局部复用（覆盖 `ojm build`/`ojm dev` 热重建主路径），`bundle.ts` 多循环与 fail-fast 顺序不动 |

### 5.2 发现但本轮不改的行为变更清单（G-6，只记录不改代码）

> 下表去重合并了四位专家的 B 类发现（同一问题被多人独立发现的已合并标注），全部证据链与复现步骤见 `docs/reviews/20261225-0937-cli-review-*.md` 各报告 B 节。本轮严格未改任何一项的可观测行为，建议按优先级另行立项。

| 优先级 | 编号/主题 | 核心问题一句话与位置 | 详细报告出处 |
| --- | --- | --- | --- |
| **P1** | 强制改密成功未清本地会话 | `login/pages/change-password.tsx:30-32` 改密成功直接 `navigate("/login")`，不 `logout()` 也不用后端新签发 token；App 链 AuthGuard 见旧 token 立即把 `/login` 弹回首页（对照 `my-profile/index.tsx:49-57` 正确 `logout()` 模式） | uc B-01 |
| **P1** | 菜单覆盖 JSON 行泄漏进站点管理 Input 可静默清空 | `menu-overrides.ts:88-99` 惰性写入 `framework.menu_overrides`（`type:"json"`）→ `listSettings` 全表返回 → 站点管理只按 `module` 过滤渲染普通 Input → `updateSetting` 绕过 `validateMenuOverridesShape` 原样写入 → `getMenuOverrides` catch 静默返 `{}` | uc B-02 |
| **P1** | 自定义角色全局共享表 vs 租户级 `admin` 可写（跨租户串改/删角色） | `sys_role`/`sys_role_permission` `tenant:false` 全局共享，但 `assertSystemAdmin` 放行租户 `admin`：`createRole` 撞名全局 PK、`updateBindings` 改他租户角色绑定且 `invalidateHolders` 只刷本租户缓存、`deleteRole` 只数本租户持有者就删全局行留下他租户悬空授权 | site B-1 |
| **P2** | 隐式 `default_limit=100` 静默截断漏用 `allRows`（6 处） | `listPermissions`（权限 >100 时授权目录静默缺项）、`assertCodesExist`（一次绑 >100 权限码误报 unknown）、`solutions/api.ts:92-96,109` 深检漏行、`solutions/api.ts:179-183` 前端方案路由归并超 100 静默丢路由、`journalHeads` 超 100 模块 | site B-2 |
| **P2** | 壳链首页不可达/空配置回落 `hostRoutes[0]` 而非 `/home`，且静态字符串测试锁错 | `shell/src/host.tsx:187` 无条件给 `useHomePath` 传 `fallback=hostRoutes[0]?.path`，与本函数 `:185` 注释及 PRD「有 `/home` 回落 `/home`，仅无 `/home` 模块才退首路由」冲突；`tests/shell/host-home-path.test.ts` 纯 `toContain` 断言不执行组件还锁死该写法 | uc B-04（假绿 #1） |
| **P2** | 安全：登录限速 key 直接用未解析的整串 `X-Forwarded-For` | `login-throttle.ts:8-14` 把整串 XFF 作限速键；追加模式代理下客户端轮换伪造左段即可绕过 30/min 与连败锁；`publish/api.ts:40` 取首段却注释自称与 login 同口径；可信代理跳数需产品/部署决策 | site B-3、uc B-10 |
| **P2** | `updateMember` 忽略 `isMain:false`，UI 假成功且审计记已改 | `org.ts:371-379` `cols` 不含 `is_main` 且 `if (patch.isMain)` 挡掉 `false`，而 `departments/index.tsx:213` 点击「是」标签发 `isMain: !isMain`（即 `false`），`recordOp` 却写入 `isMain:false` | uc B-03 |
| **P2** | `moveDepartment` 不校验目标父部门存在（孤儿提根） | `org.ts:266-293` 只判自挂与环不查 `target` 存在，而 `createDepartment`（`:192-194`）明确 `findDepartment(parentId)` 404 防孤儿；写不存在父 id 后前端 `buildTreeData` 将其提为根 | uc B-05 |
| **P2** | Bot 绑定/OBO CSV 导出与导入格式三套互不一致 | 前端 `toCsv`（RFC4180 + `\r\n`）与后端 `importBindings`（裸 `split(",")`、滤空行后行号偏移、引号不剥）无法可靠互导；后端流式导出 `\n` 不转义；OBO 后端导出与前端 `toCsv` 不同字节，前端 `pageSize:1_000_000` 疑被 `max_limit` 截断 | site B-6、uc B-06 |
| **P2** | `ojm deploy` 拼错子命令当目录首装、吞多余位置参数 | `cli.ts:147-152` 仅 `sub==="update"` 走升级，其余任何字符串 `path.resolve(sub)` 建新目录跑首装并忽略 `dir`；与 `new` 命令 `:208-210` 显式拒绝多余参数（注释「是事故」）冲突 | uc B-07 |
| **P2** | `ojm init` help/报错文案/非空门禁三方矛盾，首次失败残留致原命令不可重入 | `usage.ts:85` 承诺「幂等补缺、永不覆盖」，`init.ts:116-122` 非空无 `--yes` 直接拒，而 `--yes` 下覆盖保护根并删多余文件；下载 oj 居中失败留下无 `package.json` 非空目录，原命令重跑必被非空门禁拒 | uc B-08 |
| **P2** | `update`/`deploy` 回滚漏恢复根 `global.d.ts`/`tsconfig.paths.json`、无旧 `dist/` 时残留却报「已回滚至升级前状态」 | `deploy.ts:45-54` `TOP_FILES` 未含两个根文件（`init --yes` 会改写它们）；`distBackedUp=false` 时 `restoreBackup` 不清残留 `dist/`；与 B-09 关联，改回滚面需独立缺陷任务（本轮 OPT-6 原样保留此回滚行为） | uc B-09 |
| **P2** | `registry import --site` 手搓 YAML 解析（`prefix` 不剥引号、`web` 相对路径未相对 config 目录 resolve） | `registry-import.ts:226-231,257-259`：`prefix: "/cdn"` 带引号时误判缺 `static_mount`；返回 `"../cdn/registry"` 相对路径随 CWD 漂移到站外；注释谎称不引 yaml（已是正式依赖） | fs B1 |
| **P2** | `market/verify.ts` `lastIndexOf("-")` 拆 tgz 名，带 prerelease 包验签假阴性 | `verify.ts:201-212` 对 `demo-1.0.0-beta.1.tgz` 切出 `name="demo-1.0.0"`、`version="beta.1"`，与 `sign.ts`/`install.ts` 的 `TGZ` 正则 canonical 错配（注意 OPT-6 未碰此函数） | fs B2 |
| **P3** | `explainError` 先判 `isForbidden`(403) 再判 `isMustChange`(也是 403) 死分支 | `web/system/pages/errors.ts:36-40` 顺序导致 must_change toast 恒显示「无权限」（与 `forbidden.tsx:18` 先判 `isMustChange` 不一致），`settings/index.tsx:100` 对悬挂态也可能误切 403 面板 | site B-4、uc B-11 |
| **P3** | `roleLabel` 用 `??` 回退遇 `title:""` 产空白角色标签 | `role-label.ts:22-25` 注释写「title 空回退 name」但用 `??`；后端 `createRole` 允许写 `title:""` | uc B-12（Top10 #7） |
| **P3** | `jsonSchemaToSample` 忽略 `maximum` 生成违例 mock，测试 `maximum:5` 恒过假绿 | `json-schema-sample.ts:50-55` 只读 `minimum ?? 1`，`maximum:0` 返回 `1`；`contract-mock.test.ts` F4 用 `1<=5` 恒真断言 | uc B-13（假绿 #2） |
| **P3** | `--json` 失败信封 `command` 归因错误，非 `--json` 命令报错也吐 JSON | `cli.ts:119-124` 用 `argv.find(a => !a.startsWith("-"))`：`config ls` 归成 `"config"`，`view --user bob ...` 归成 `"bob"`；`build --json` 报未知选项时也往 stdout 输出 JSON 信封 | uc B-14 |
| **P3** | `site_title` 空白值在当页 store、登录页标签、重启后三处不一致 | 后端 `settings.ts` 不 trim 原样入库；runtime `setSiteTitle` 空串忽略保留旧值而页面仍弹保存成功；`login.tsx:109` `if(r.site_title)` 对 `"   "` 判真赋空标题；`host.tsx:365` trim 忽略 | uc B-15 |
| **P3** | 签名/错误类退出码不一致（`UsageError` exit 2 vs `Error` exit 1 等） | 缺签名身份同文案在 `publish.ts` 抛 `UsageError`(exit 2)、在 `sign.ts`/`market/publish.ts` 抛 `Error`(exit 1)；`readLedger` 非对象 JSON 账本抛 `UsageError` 绕开设计的 `"corrupt"`→`revocations_not_monotonic` 分支；`dev --port` 用 `isFinite` 而 `preview --port` 用 `isInteger` | fs B3、B4、B6 |
| **P3** | 其余契约/字段/查询口径问题（只记录） | `settings` 组 `label_key`/`item.group_label_key` 漏声明进 `.response` 被 `__client` zod 运行时剥离且 `listSettings` `!==null` 漏判空串（site B-5 + uc 简记 1）；`contract` `orderNo`「越小越靠前」描述与实现 `order_no desc` 相反、`username` 描述「全局唯一」与 `(tenant_id, username)` 库约束不符（site B-9）；`searchOboAudit` `op:"like"` 未转义 `%`/`_`（site B-7）；`recordDeny` 脏 `detail` JSON 异常被吞丢审计（site B-10）；企微页/部门同步栏多处错误与 placeholder 硬编码中文未走 i18n（site B-8）；`market/setup.ts` `unwrap` 错误文案与 `site.ts` `unwrapEnvelope` 漂移（fs B7）；`dev-secrets` `deps.ojBin` 未传给 `keyPairUsable`/`canOpenWith` 致注入桩失真（fs B5） | 各报告 B 节 |

### 5.3 上游附带问题记录与处理进展（不在本分支改动上游代码）

- 背景：ojm 门禁已钉 `0.2.10`（`MIN_OJ_VERSION = "0.2.10"`，本地 vendored 二进制为自编译 0.2.10），但上游 npm 自动发布受阻于 CI。
- 处理经过（用户授权后在本会话并行完成）：
  1. 第 1 次失败（run `51702561577`）：`cargo fmt --check` 报 `oj/src/seed.rs:957/971` 测试代码格式差异（本地推前漏跑 `cargo fmt`）。本地 `cargo fmt` 修复，推 `main`（`2f00bfa4`）并强推移动 annotated tag `v0.2.10`（经用户明确授权强推覆盖远端）。
  2. 第 2 次失败（run `51703766054`）：CI `dtolnay/rust-toolchain@stable` 已升到 **Rust 1.101.0**，新 lint `clippy::unnecessary_box_pin` 命中 `src/bridge/db_query.rs:724/725/808/809` 既有的 4 处 `Box::pin`（本机默认 Rust 为 1.99.1 故本地首轮 clippy 未报）。本地独立安装 1.101.0 工具链（不改用户默认 `stable`），4 处改为 `std::pin::pin!`，本地 1.101 下 `cargo fmt --check` 与全 workspace `cargo clippy --release --workspace --all-targets -- -D warnings` 全部 exit 0 后，推 `main`（`57b3042d`）并再次强推 `v0.2.10`。
  3. 新 release 工作流 run `51705710921`（head `57b3042d`）已启动，后台监视器跟踪至 `publish npm (@oj-bin)` 结束或中途失败自动通知；npm 出现 `0.2.10` 即外部闭环完成。
- 经验记录（问题分类：反常规/工程环境漂移）：CI 浮动 `@stable` Rust 工具链会在上游无代码改动时引入新 lint 阻断发版；本地 lint 门禁版本应与 CI 当前 stable 对齐，且推 tag 前必跑 `cargo fmt --check` 与 `cargo clippy --workspace --all-targets` 全量而非仅 `-p oj --lib`。
