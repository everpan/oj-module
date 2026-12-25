# oj 0.2.10 演练遗留问题清零与风险消除计划

> 日期：2026-12-25 14:22 ｜ 状态：已完成（14:38 收尾）
> 触发用户指令：`commit; 并修复发现的问题，消除风险`
> 前置计划：`docs/plans/20261225-1259-oj-0.2.10-playbook-drill-plan.md`（全剧本演练与文档回填已于 commit `277ca921` 完成，工作树干净）
> 分支：`verify/oj-0.2.10-playbook`（继续按本轮既定演练约定在该分支小步中文 conventional commit；**不 push、不合 `main`/`feat/ojm`、不发 npm**）

## 1. 范围与非目标

### 1.1 本次消除的遗留问题与风险

1. **根 vitest 5 个坏档共 12 例失败（测试环境基建 bug）**：本机 Node 无有效 `--localstorage-file` 时暴露无 `setItem` 方法的占位 `globalThis.localStorage`（启动打 `Warning: --localstorage-file was provided without a valid path`）；vitest happy-dom 未覆盖该已有全局，zustand `persist` 在 store 模块 import 初始化时一次性捕获此残废对象 → 后续任何 `setState` 写盘即抛 `TypeError: storage.setItem is not a function`。测试文件内再 `defineProperty` 替换 `localStorage` 已来不及（store 已缓存旧引用）。
2. **e2e 两条非 wecom 失败（测试用例自身腐化/前置错位）**：
   - `tests/e2e/templates/mcp-service.spec.ts:51` 硬编码 `共 119 个工具`，而模板 `openapi.json` 现为 **121** 个操作、页面渲染「共 121 个工具」。
   - `tests/e2e/templates/config-dark-theme.spec.ts:18` 断言仅 DSN 配置表模式才渲染的段列表 Menu（`.ant-menu-root.min-h-0.flex-1.overflow-auto`），但 Playwright `webServer` 起的是 YAML 配置模式站点（`/api/_system/config` 无 `dsn_mode`），`config-view.tsx` 按设计渲染 `yamlModeHint` Empty。
3. **多方案 `market publish --real` 拒绝时机靠后（反常识，白付全部打包成本）**：`packages/cli/src/market/publish.ts` `buildRealPackage` 先调 `buildBundle`（不带 `name`）把全部方案打成临时包，然后才判 `--name` 找不到或多方案拒绝。
4. **§7.6 B 信任空窗子路径「未覆盖」风险 + 文档误判事实**：前次收尾记录称「`platform.release` 为隐式信任不在 `/trust` 库表、`DELETE` 返回 `revoked:false`、该子路径不可达」。本轮源码核查 + 真机复测已推翻该误判：
   - `platform.release` 是 `seedBootstrapKey` 正常播种进 `.solutions/trusted-keys.yaml` 的普通信任条目（真机 `GET /api/oj-market/trust` 实测 `keys: ['platform.release']`）。
   - 先前 `keys:[]` 来自「信任库文件已被预置/初始化为空库」状态（`seedBootstrapKey` 遵循 G5 防复活纪律：库文件一旦存在即不再自动补种），并非不可吊销的隐式信任。
   - 本轮已在独立干净副本 `/tmp/ojm-verify-0210/ride-tofu`（预置 `.solutions/trusted-keys.yaml` = `trusted_keys: {}`，出厂未装 `oj-market`）真机走通全链：index 返回 `code:0`、任务 `needs_trust`/`stage=verifying`（`trust.key_id=platform.release`）、**无冷却文件** → `POST /trust/key` 返回 `{"result":"added"}` → 再请求 index 最新任务 `done` **11/11 段 ok**、index 中 `oj-market` `installed=0.2.10, enabled=true, trust_state=trusted`、`manifests.yaml` 前后逐字节一致。该结果需回填更正手册与计划中的错误表述。
5. **手册两处易踩坑提示缺失**：§4 未提示 `insert()` 须链 `.run()`（且后端 `src/*/api` 被 tsconfig exclude，`tsc` 查不到漏 `.run()`）；§0.3 未在命令旁明示 `sign --check` 会先重写 `.sig`（非 dry-run），对出厂 bundle 跑会覆盖 `platform.release` 签名污染 `prepack`。

### 1.2 非目标（红线）

- 不 push `oj-module`、不合 `main`/`feat/ojm`、不发任何 npm 包、不改上游 `oj-bin`。
- wecom W1/W6/W4/W5 四条跨轮既有 e2e 失败属独立存量问题，不在本次扩修范围（保留挂账并在基线写明精确 4 条）。
- 不改生产 `config-view.tsx` 的 YAML/DSN 分支逻辑（YAML 渲染 Empty 是设计行为）。

## 2. BDD 验收场景（先写测试看 RED，再实现看 GREEN）

| 编号 | Given / When / Then | 验证方式 | 验收判据 |
|---|---|---|---|
| B1（根 vitest localStorage） | **Given** 含 persist 的 runtime store 在 Node 残废 `localStorage` 全局下 import；**When** 调用 `setState` 触发持久化；**Then** 写入内存 Storage 成功不抛 `storage.setItem is not a function` | 现存 5 个失败文件即为 RED 基线（已实测 12 failed / 3 passed）；修改 `packages/runtime/src/setupTests.ts` 后复跑 | 5 文件 15/15 GREEN；全量 `pnpm exec vitest run` **0 failed**（1384 passed + 1 skipped，另加本次可能新增的测试） |
| B2（mcp-service 工具数动态锚点） | **Given** MCP 目录来自模板 `openapi.json`（121 操作）；**When** 检索无匹配关键字后清空；**Then** 摘要恢复 `共 <openapi 操作数> 个工具` | `pnpm exec playwright test --config tests/e2e/templates.playwright.config.ts mcp-service.spec.ts` | 该文件 3 条全 PASS；代码不再硬编码 119/121 字面量（从 `openapi.json` 动态计算） |
| B3（config-dark-theme 段列表前置） | **Given** YAML 模式 e2e 站点但测试页拦截 `/api/_system/config` 注入 `dsn_mode: true`（保留真实 `doc`）；**When** 切明亮再切暗黑；**Then** 段列表 Menu 从 `ant-menu-light`（白底）切为 `ant-menu-dark`（非白底） | 单跑 `config-dark-theme.spec.ts` → 再全量 `pnpm test:e2e` | 单文件 1 PASS；全量 e2e **37 passed / 4 failed**，失败清单恰为 wecom W1/W6/W4/W5 4 条挂账项 |
| B4（多方案/`--name` 预检先于打包） | **Given** 多方案工程 `alpha`（合法）+ `beta`（`solution.yaml` name 与目录名不符，一旦打包必在 `planBundle` 炸）：① 不带 `only` 调 `buildSignedPackage`；② `name: "alpha"` 调用；**Then** ① 直接抛「一次只发布一份方案…alpha、beta」而非 beta 打包错；② 只打包 `alpha` 成功返回签名包，不触碰坏 `beta` | 在 `packages/cli/src/market/__tests__/publish.test.ts`（或新 `publish-real-preflight.test.ts`）新增用例 | 两条先 RED（当前①抛 beta 打包错、②同样因 beta 炸失败）→ 改实现后 GREEN；原有 publish 测试全绿、多方案拒绝原文字面不变 |

## 3. 任务分解与勾选

- [x] T1 修复 `setupTests.ts` 残废 `localStorage` 占位污染，5 个根坏档 15/15 转绿（B1）
- [x] T2 修复 `mcp-service.spec.ts` 动态锚点与 `config-dark-theme.spec.ts` 前置（B2、B3），单 spec 先验证
- [x] T3 全量跑根 vitest（0 failed）与 `pnpm test:e2e`（37 passed / 4 failed 仅 wecom 挂账），跑前跑后确认端口空闲
- [x] T4 TDD 修 `buildRealPackage` 预检：先 `resolveContractTargets` 纯读扫描定方案，多方案/`--name` 未命中直接拒绝，`--name` 命中传 `name: only` 只打一份（B4）
- [x] T5 真机 §7.6 B 信任空窗子路径已闭环（见 1.1 第 4 条实测记录），更正手册文首结论、附录 A 首条与旧计划中的「未覆盖/隐式信任不可吊销」误判表述；更正旧计划 M1#15 关于 `-b /api` 与挂载「可共存」的不准确表述（实测仅给 `-b` 不带 `--api-path` 报 `requires --api-path`；config 已含 `/api` 挂载时直接 `oj serve -c config.yaml` 即可）
- [x] T6 手册补 §4 `.run()` 提示与 §0.3 `sign --check` 非 dry-run 警告；同步手册 §6.5/§8/文首/附录 A 的测试基线为本轮修复后精确数字；跑 `pnpm test:cli` 更新 cli 基线
- [x] T7 更新本计划勾选与总结（关键过程与耗时）；确认端口全空、无私钥/token 泄漏、`git status` 干净，中文 conventional commit 分逻辑提交（无 `Co-Authored-By`）

## 4. 分类记录（执行中追加）

- **反常规**：Node 运行时自身的实验性 Web Storage 占位全局（`setItem` 不存在）会「抢占」浏览器模拟环境的全局槽位，且因 zustand persist 在模块 import 期缓存 storage 引用，使测试文件内部的 storage mock 失效——测试环境修复必须在 `setupFiles`（早于测试模块 import）完成。
- **反常识**：`seedBootstrapKey` 的「库文件存在即不播种」防复活纪律同时意味着「已初始化的空信任库」会静默抑制出厂 BOOTSTRAP 免 TOFU——这本身是 G5 安全设计（防吊销后复活），但会让「先创建了空信任库文件、再触发 riding」的工程直接落进 `needs_trust`（行为自洽，手册应写明该触发条件，而非归因于隐式信任）。
- **反常识（追加执行中新发现）**：把 `config-dark-theme` 从「等 15s 超时失败」修成「2s 通过」后，全量 e2e 反而在 `top-nav-dropdown` 偶发失败——trace 拆包实锤是 `POST /api/auth/login` **HTTP 429**。`login-throttle.ts` 有 `login:ip:<ip>` **30 次/60s** per-IP 窗口（`sys_rate_window`），原 15s 超时意外起到了「限速」副作用；单跑 `top-nav-dropdown` 通过、全量串行密集登录必撞窗口。修复 = `enterTemplateApp` 登录前用 sqlite3 窄清 `rate_key LIKE 'login:ip:%'`（与 `resetAdminFixture` 既有清表口径一致；核实全仓库无 e2e 断言登录 429），仅清 `sys_rate_window` 登录 IP 键、不碰业务窗口键。修后全量一次过 **37 passed / 4 failed**。

## 5. 总结

- **起止时间与总耗时**：2026-12-25 **14:22:42** 起（计划文件前缀落盘），至 **14:38:46** 收尾完成，总耗时约 **16 分 04 秒**（不含 14:22 之前的根因定位与 `ride-tofu` 信任空窗真机复测）。所有工作均在 `verify/oj-0.2.10-playbook` 分支小步本地 commit，**未 push、未合 `main`/`feat/ojm`、未发 npm、未动上游 `oj-bin`**。
- **执行过程与 RED→GREEN 证据**：
  1. **先写计划再动代码**：计划文档先于一切代码改动单独提交（`7a37a31d`），BDD 用例表 B1–B4 作为验收锚点。
  2. **F1 根 vitest 12 例环境污染清零（T1，commit `86d0bd78`）**：先复跑 5 个坏档确认 RED（`12 failed / 3 passed`）→ 在 `packages/runtime/src/setupTests.ts` 检测 `localStorage?.setItem` 非函数时用 happy-dom `new Storage()` 同时替换 `globalThis`/`window` 属性（早于 store import）→ 5 文件 **15/15 GREEN**；全量 `pnpm exec vitest run` 实测 **1384 passed / 0 failed / 1 skipped（188 文件 passed / 1 skipped）**。
  3. **F2/F3 e2e 两条腐化用例修复 + 连带登录限流抖动根治（T2/T3，commit `3f656f50`）**：`mcp-service.spec.ts` 从 `packages/cli/templates/openapi.json` 动态统计 HTTP 方法数作工具数期望；`config-dark-theme.spec.ts` 用 `page.route("**/_system/config")` 透传真实响应注入 `dsn_mode:true`（若响应无 `doc` 则回退最小合法 `doc`），保留原明/暗切换全部断言。两条单跑 4/4 通过后，首轮全量暴露 `top-nav-dropdown` 429 抖动（连续两次全量 36/5，单跑 1 PASS）→ trace 定位为登录 429 → 夹具窄清 `login:ip:%` → **干净无并发全量 e2e 实测 37 passed / 4 failed**（41 条，失败精确为 wecom W1/W6/W4/W5）。
  4. **F4 `market publish --real` 预检提前到打包前（T4，commit `fa842d6a`）**：先写 `publish-real-precheck.test.ts` 3 例（夹具初轮因 `src/<name>/web/entry.ts` 布局探测与 C2-27 版本段要求报错，修夹具后拿到干净 RED——3 例全因先打包在坏 `beta` 处抛 `name「broken-beta」与目录名「beta」不一致`）→ 导出 `resolveContractTargets`/`peekContractName` 并在 `buildRealPackage` 打包前做选择预检、合法 `only` 传 `name` 给 `buildBundle` → **3/3 GREEN**，market 套件 76 例全绿；全量 `pnpm test:cli` 实测 **909 passed | 1 skipped（88 文件 passed / 1 skipped）**。
  5. **F5 信任空窗事实更正与手册防坑补齐（T5/T6/T7）**：更正手册文首结论、§7.6 B（补预置空库触发法与 `-b`/`--api-path`/config 挂载起站口径说明、`0.2.4` 陈旧版本号改 `0.2.10`）、§8 与附录 A 首条，以及旧演练计划 T4.3/T4.4/T5.4、M2 第 3/4/6 条与第 6 节总结中的「隐式信任/`revoked:false`/未覆盖/存量测试债」表述；手册 §4 补 `insert` 必须链 `.run()` 提示块、§0.3 命令块上方补 `sign --check` 非 dry-run 重写 `.sig` 警告；手册 §7.5 F 与 §7.6 B/文首/§6.5/§8/附录 A 基线数字同步为追加修复后实测值。
- **遗留与边界**：仅 wecom W1/W6/W4/W5 4 条跨轮既有 e2e 失败按非目标挂账未修；所有演练进程已停，收尾实测 5174 / 9778 无 LISTEN，仓库无私钥明文落库。
