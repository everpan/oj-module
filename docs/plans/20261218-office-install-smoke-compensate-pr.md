# 上游 PR 需求：解决方案安装 smoke 探活对「有 api 段的 web 方案」误判 + 失败补偿未回滚 sidecar 导致同版本重装 tampered

> 状态：**待上游落实**（本仓 `oj-module` 侧为分析 + 提案；落地面在模板 `packages/cli/templates/src/app/api/_platform/_lifecycle/` 与 `packages/cli`）。
> 实测日期：2026-12-18；实测站点：`exp.wiz.top`（release 布局 `oj serve -c config-release.yaml`）；被装方案：`office@0.1.1`（多渲染器聚合方案，34MB）。
> 本仓上下文：`docs/devkit/solution-selfcheck.md`（方案自查）、`docs/plans/20261105-hot-apply-final.md` §3.5（补偿清单）与 §6（P0：smoke 收紧）。

## 0. 现象（一句话）

一个**合法**的方案包（manifest 同时声明了 `api` 段和 `routes[]` 页面路由，且 `routes` 是页面路由而非 API 路由），安装时 smoke 探针必然 404 → 判失败 → 触发补偿把已注册的路由/锁/清单全部回滚；再次安装又被 verifying 判 `tampered`，站点进入「装不上、回不退、sidecar 与锁互相打架」的死局。

## 1. 证据链（`exp.wiz.top`，2026-12-18）

**① 0.1.0 装上了、0.1.1 装不上**（同方案、同结构）：

| 时间/动作 | market_history id | 结果 |
|---|---|---|
| `install office@0.1.0` ×2 | 554 / 553 | `done`——**因 0.1.0 的 manifest 没有 routes** |
| `enable office@0.1.0` | 556 / 559 | success |
| 修 0.1.1（补 routes + handle.category）→ publish | 560 | success |
| `install office@0.1.1` | 561 | **smoke 失败被补偿回滚** |
| 重试 ×2 | 562 / 563 | **verifying 判 tampered 拒装** |

**② 失败任务 `install-1797586824458-c8f47a09`（561）完整 stages**：

```
preflight             true  预检通过（…health 安全预检全部通过）
downloading           true  下载 office-0.1.1.tgz 34386355 字节
verifying             true  sha256 + Ed25519 通过（发布方 office.wecom-everpan）
extracting            true  802 成员（C2-31 复核通过）
migrating             true  1 个模块、0 条迁移（office 只含 s3 表迁移，此前已应用）
lock_commit           true  dist/api/office-0.1.1 就位 + manifests.yaml upsert office: 0.1.1
registering           true  注册完成：0 角色、0 设置项、1 条路由          ← 路由写进去了
deploying_web         true  staging web/ → dist/web/modules/；物化 5 行 overlay（DB seq=309）
reloading             true  generation 0，已生效段 []；MCP 白名单未登记（缺锚点）
smoke                 FALSE 冒烟未通过：
                            【探活】探针 /api/office 返回 HTTP 404（期望 2xx；404/5xx 视为冒烟失败）
compensate.config.anonymous   true
compensate.lock               true
compensate.modules.json       true
compensate.db.registrations   true   ← 把刚注册的 1 条路由删掉了
compensate.reload             true
audit                 true  终态审计（status=partial）
```

**③ 失败后站点现态（互相矛盾的「半装」）**：

- `GET /api/_platform/solutions/routes` → 只有 `/oj-market`、`/wiz-pm`（**没有 /office**）；
- `POST /api/_platform/solutions/verify?name=office` → 404「方案「office」未安装或无路由注册」；
- `GET /modules.json` → **无 office 条目**（仅 app / oj-market 0.2.10 / wiz-equipment / wiz-plant / wiz-pm）；
- `GET /modules/office/0.1.1/entry.js` → 200（文件还在）；
- `GET /api/oj-market/index` → `{name:"office", installed:"0.1.1", enabled:true, latest:"0.1.1"}`（**sidecar 说 0.1.1 已装**）。

**④ 再装 0.1.1 被 verifying 拒绝**（562 / 563 message 原文）：

> 校验失败：重取包摘要与已装记录不符（tampered）——同版本 office@0.1.1 的包内容被替换，拒装。已装记录 `2de2ac86…9809f5`，本次重取 `72dd701f…ba98bfcd`；请发布方升版本号后重试

——`2de2ac86…` 是 **0.1.0** 的包摘要，`72dd701f…` 是 0.1.1 的包摘要。即 sidecar 里 `office` 条目是「`version: 0.1.1` + `archive.sha256 = 0.1.0`」的混合态。

## 2. 根因分析

### 根因 A：smoke 探活对「有 api 面的 web 方案」选错了探针目标

`packages/cli/templates/src/app/api/_platform/_lifecycle/steps/smoke.ts`：

```ts
const api = isObj(m.api) ? m.api : undefined;
const health = typeof m.health === "string" && m.health !== "" ? m.health : undefined;
const target = api === undefined ? undefined : (health ?? firstNonAnonymousRoute(m));
...
const url = probeUrlOf(ctx.apiPrefix, target);
```

- `firstNonAnonymousRoute(m)` 从 `m.routes` 里取**第一个非匿名 path**并当成 API 路由探（`probeUrlOf(apiPrefix, path)` → `/api/office`）；
- 但 `m.routes` 是**页面路由**（`/office`，前端菜单/深链），不是后端 API 路由。`/api/office` 永远 404（后端路由实际在 `/api/office/drive/save`、`/api/office/s3/status` 等）；
- 2026-11-07 的 oj-market 实锤只覆盖了「**纯 web** 方案（无 `api` 段）→ 跳过探活」这一半；本次是同一缺陷的**另一半**：方案同时有 `api` 段 + 页面 `routes` 时，`api !== undefined` 使跳过逻辑不生效，又无 `health` 可选 → 退回到拿页面路由去探 API → 必 404。
- 注：`smoke.ts` 自身注释已写明「404/5xx 视为冒烟失败（P0 §3.5）」；问题不在失败了要报，而在**探针 URL 取错了来源**。设计要求路由能连通（如 `/office` 页面 200 或 API 401），而非把前端页路径塞进 API 前缀。

### 根因 B：verifying 的「同版本复验真源」把**上一次安装的摘要**当成了**同一个版本**的摘要

`verify.ts` 同版本比对：

```ts
const prev = ctx.state.read().solutions[ctx.name];
if (prev !== undefined && prev.version === ctx.version && prev.archive !== undefined && prev.archive.sha256 !== expected) {
  return {... code: "tampered" ...}
}
```

这条守卫本身是对的（防「同名同版本换包」），但它依赖的不变量是「**sidecar 里站着的那个版本号对应它自己的摘要**」。本次这个不变量被破坏：sidecar 的 `version` 被改成了 0.1.1，`archive` 却还是 0.1.0 的摘要（见根因 C）。于是合法的 0.1.1 包被当成「0.1.1 的换包」拒掉，且提示「请发布方升版本号」把人引向错误方向。

### 根因 C（主因）：锁后失败补偿没回滚 sidecar，且 sidecar 写入与锁回滚不在同一原子事务里

- `installer.ts` 的注释明确写着：锁后失败（`terminalNote !== null`）时**不写 sidecar**（正确）；
- 但 `compensate.ts` 的步骤清单是：`config.anonymous → config.mcp → lock → modules.json → db.registrations → reload`——**没有 sidecar 这一步**（`state.yaml` 的 `solutions[name]` 既不在补偿清单里，也没有「本次失败不碰 sidecar」之外的残留清理）；
- 于是 561 失败后：锁/路由/清单回滚了，`modules/.solutions/state.yaml` 里 office 仍是旧内容（0.1.0 摘要）但后续又有地方把它按 0.1.1 落盘/推进（观测到 `index` 端返回 `installed: "0.1.1"`、`version: "0.1.1"`）→ 出现「version=0.1.1 + archive=0.1.0 摘要」的混合态；
- 值得指出：561 的补偿 stages 里 `compensate.*` 没有 sidecar 项，但失败后 sidecar 呈现 0.1.1 的 version——**写入点与回滚点不在同一处**（安装/启用/GC/reconcile 多处写 sidecar，补偿只回滚其中一半资产）。这是 `state.yaml` 与锁/路由/清单之间的**跨文件一致性缺口**，任何「半装 + 重试」场景都会踩到。
- 运维后果：**版本号锁死**——不搭新版本号就无法重试安装（tampered 要求 `prev.version !== ctx.version`），而站点已经处于「文件在、清单无、路由无」的半装态。

### 根因 D：reloading 报告 `已生效段 []` 且 `MCP 白名单未登记`（存量站点配置缺锚点）

- `reloading true  generation 0，已生效段 []；MCP 白名单未登记：config.yaml 缺锚点「# ojm:mcp-modules」`；
- 无守护进程形态下 `restartPending` 为空（`reload` 报 `applied []`），smoke 段又因 A 失败。即「已落锁但默认段没生效」时 smoke 仍会把整次安装判死并回滚——对「只需宿主重启/锚点缺失」这类环境性或可续作的状态，缺少可续作/可提示的分支（是否应判 restart_pending / partial-with-hint 而不是触发全量补偿值得上游拍板）。
- 存量站点 `config.yaml` 没有 `# ojm:mcp-modules` 锚点 → `ensureMcpModule` 失败但被吞成 message，只在文案里出现；建议明确其在安装结果中的级别（warning vs failed）。

### 根因 E（诱发）：manifest 无 `routes` 时注册 0 条路由，菜单永不出——但构建/安装期都没有拦住

- office 0.1.0 的 `solution.yaml` 没有 `routes`、`entry.ts` 根路由 handle 也没写 `category` → `ojm build --bundle office` 产出的包 `routes[]` 为空 → 安装 `registering: 0 条路由` → `sys_solution_route` 无 `/office` 行 → 前端菜单（数据源 = `sys_solution_route` + `modules.json`）不显示 Office 菜单。
- `registering` 明明报了「1 条路由」成功，但 smoke 之前的任何阶段都没有「web 方案至少有一条 visible 菜单路由」的检查；`ojm market verify` 也没报。
- 这是本次 0.1.1 的修复对象（补 `routes` + `handle.category: main`），但**上游门禁缺失**值得补：`routes[]` 为空、或 `routes.length > 0` 但所有路由 `category` 不在 `{main,admin,hidden}`、或 web 方案 0 条可见路由，构建期/预检期应给 warning（或 error）。

## 3. PR 需求与验收（按优先级）

### P0-1 smoke 探活：区分「页面路由」与「API 路由」，不再拿页面路由去探 apiPrefix

**需求**：`smoke.ts` 探活目标选择应只在**确有 API 路由**时走 `apiPrefix` 探针：

1. `m.api` 存在 + `m.health` 声明 → 探 `health`（现状，正确）；
2. `m.api` 存在 + 无 `health` → 仅当 `routes[]` 中有**属于 API 面**的路由（以模块名前缀段起头，或 manifest 的 `routes[]` 本身即 API 路由声明）时才探 `apiPrefix/<path>`；否则**跳过探活并记 note**（同纯 web 方案口径：「无 api 路由可探，探活跳过」），不得把页面路由（如 `/office`、`/oj-market`）传给 `probeUrlOf`；
3. 或在 manifest 契约里显式区分 `routes[].kind: page | api`（C2-17 扩展），smoke 只对 `kind: api` 或 `health` 探。

**证据锚点**：`packages/cli/templates/src/app/api/_platform/_lifecycle/steps/smoke.ts:72-86`（`firstNonAnonymousRoute`）、`:140`（`target = health ?? firstNonAnonymousRoute(m)`）、`:144`（`probeUrlOf(ctx.apiPrefix, target)`）、`:67-69`（`probeUrlOf`）。

**验收**：

1. 新增 BDD：`manifest.api 存在 + routes=[{path:"/office"}]（页面路由）+ 无 health` → smoke 不发起 `/api/office` 请求、探活跳过、`r.ok === true`；
2. 既有「无 api 段纯 web」与「health 声明」用例保持全绿；
3. 真实场景：`install office@<ver>` 不再因 `/api/office` 404 进补偿，达到 `done`（或合法 partial）；
4. 「API 路由存在且确实 404/500」仍判失败（不放水）。

### P0-2 补偿清单补 sidecar + 统一「version/archive」写入不变量

**需求**：

1. `compensate.ts` 增加 `state`（sidecar）步骤（放在 `lock` 之后、`modules.json` 之前或 `db.registrations` 之后），按 `lockBefore` 语义把 `solutions[name]` 恢复到**本次安装前**的值（首装则删 key）；
2. 或安装器在锁后失败（`terminalNote !== null`）路径**显式回滚**本次对 sidecar 的任何写入（若写入点不止一处，需收敛到单一出口）；
3. `verify.ts` 的 tampered 守卫加防御：`prev.archive.sha256` 与 `prev.version` 必须成对可信——若 `prev.archive` 的摘要与目录/锁记录的对应版本不一致，应视为「损坏态」给出可诊断文案（如「已装记录损坏（version 与摘要不符），请先修复 sidecar 或升版本号」），而不是一律把合法新包判成 tampered；
4. 不变量（建议加测试）：**任何失败补偿完成后，`state.solutions[name]` 要么不存在（首装失败），要么与 `lockBefore` 时点逐字段相等**（version / archive.sha256 / enabled / history）。

**证据锚点**：`installer.ts:890-930`（终态 sidecar 写入 + 注释「锁后失败不写 sidecar」）、`compensate.ts:53-60`（补偿步序无 state）、`compensate.ts:100-125`（`steps` 数组）、`steps/verify.ts:129-140`（tampered 分支）。

**验收**：

1. 失败补偿后读 `state.yaml`，`office` 条目回到装前（或不存在）；
2. 修复后同版本重试安装可成功（不再被「同版本摘要不符」卡死）；
3. 换包（同版本不同 sha）仍被拒（tampered 语义不放松）。

### P1-1 安装失败后的「半装态」可诊断/可自愈

**需求**：补偿完成后应保证**四份资产（lock / sidecar / modules.json / sys_solution_route）彼此一致**；任一方不一致时，`reconcile` / `GET /api/_platform/solutions/verify` / `GET /api/oj-market/index` 应能报出不一致点（例如「sidecar 记录 installed 但锁/清单无该方案」），并给出一键修复动作（如重新 `reconcile` 或 `uninstall --force` 清理 residues）。

**现象锚点**：失败后 `index` 仍显示 `installed: 0.1.1 / enabled: true`，但 `modules.json` 无条目、`solutions/routes` 无 `/office`、`verify` 404——三处真相互相矛盾，运维只能翻数据库。

### P1-2 `reloading` 的 `applied []` / `unchanged` / 缺锚点语义

**需求**：

1. 当 `reload` 返回 `applied []`（无守护形态 / 无热更能力 / unchanged）但锁已变更时，安装器应如实归类为「已落位待重启（restart_pending）」而非静默通过后把责任交给 smoke；
2. 存量站点缺 `# ojm:mcp-modules` / `# ojm:reload` 锚点是**可预期**的部署态（2026-10 之前初始化的站点），`ensureMcpModule` 失败应在 task message 明确 severity（建议 warning + 指引「手工登记或升级骨架」），并提供一个不阻断安装的选择（当前 561 的 message 已给出提示，但没把它与 smoke 失败的因果关系说清楚）。

### P1-3 构建期/预检期门禁：web 方案路由声明缺失

**需求**：`ojm build --bundle`（或 `ojm market verify`）对**有 web 段**的方案检查：

1. `manifest.routes` 为空 → **error**（或至少 warning）：提示「菜单不会有入口」，并给修复指引（`routes: [{path, category, order, title_key}]` + `entry.ts` 根路由 `handle.category: "main"`）；
2. `routes[].category` 不在三值 `{main, admin, hidden}` → error（preflight C2-17 已有，构建期提前拦更省事）；
3. `entry.ts` 的根路由 `handle` 缺 `category`（菜单不显示）→ warning（文档 `docs/devkit/menu-rules.md` 一再说 `handle.category` 是归组元数据真源，构建期却无校验）。

**证据锚点**：office 0.1.0 的 `solution.yaml` 无 `routes` → `ojm build --bundle office` 产出包 `routes[]` 空 → 安装 `registering: 0 条角色、0 个路由`（任务 553/554 的 stages 可复核）→ `sys_solution_route` 无 `/office` → 菜单不显示。文档 `docs/devkit/menu-rules.md` §「归组元数据的真源是 entry.ts 的路由 handle」。

### P2-1 发布体验

1. `ojm market publish` 推同版本同字节是幂等；但「同版本内容变了」被服务端 409（正确）——CLI 应在 push 前本地提示「同版本内容变更需 bump」，当前报错可读但靠用户踩；
2. 大包（office 34MB）安装报错时，任务记录/stages 要能在市场页直接看到 stage 级明细（目前 API 有，前端只展示 status/message 摘要）。

## 4. 本仓已完成 / 非上游项

- `oj-market` 0.2.10 已发布（含 install/uninstall 关超时），站点实测安装成功（history 552 / 558 done）；
- 本次 0.1.1 的发布侧动作（补 routes、bump、re-sign、push）都已按现行契约完成，**问题不在方案包本身**，而在上游 smoke/补偿/校验链路；
- 复现/验证用的 market task id 见正文（561 失败、562/563 tampered）；一层复现脚本：`POST /api/oj-market/install {name:"office", version:"0.1.1", source:"cdn"}` 后 `GET /api/oj-market/task?id=<task_id>` 读 stages。

### 4.1 本仓已落实：`ojm build` 编译期可运行性预警（2026-12-18）

上游 smoke/补偿/校验缺陷短期无法在站点侧根治，本仓先把**结构性征兆**前移到编译期，让方案作者 `ojm build` 时即被发现：

- 新增 `packages/cli/src/solution-readiness-guard.ts`，`checkSolutionReadiness()` 覆盖四类：
  1. `routes-empty`：web 方案 `routes[]` 空或全 hidden（根因 E：office 0.1.0 菜单永不出）；
  2. `route-no-category`：entry 根路由无合法 `handle.category` 且 manifest 也无 routes（R5 双空）；
  3. `permission-undeclared`：route `requiredPermissions` 引用未在 `permissions[]` 声明的码（运行时 getRoutes 前置过滤裁菜单）；
  4. `smoke-probe-risk`：api 段 + 页面路由 + 无 health（根因 A：office 0.1.1 探活误判进补偿）。
- 接入 `ojm build --bundle`（`bundle.ts` `planBundle` 派生 routes 后）与普通 `ojm build`（`assertSolutionFileContract`，均在任何产物写入前）。
- **默认 warn-only**，不阻断现有构建；`OJM_READINESS_STRICT=1` 升级为 fail-fast（与 `module-state-guard` 同哲学）。
- 单测 `src/__tests__/solution-readiness-guard.test.ts`（11 例）；对脚手架 templates、wiz-pm 工程跑门禁无误报（wiz-pm 的 smoke 风险为真实同型提示）。
- 边界：api 段/依赖存在性由 `validateContract`/C2-31 管辖，本门禁不重复；检测的是「能构建但一定跑不出菜单/会被 smoke 误杀」的面。

> 这是**预警前移**，不是上游缺陷的修复：smoke 探针选择、补偿补 sidecar、tampered 防御仍按 §3 待上游落实。门禁只能让方案作者在编译期避开已知结构性坑，不能替代安装链路的正确性。

## 5. 附：本次发布中暴露的「小坑」（顺带记录，不单独开需求）

- `registering` 成功报告里「已注册路由数 0」不会触发任何告警，只在安装完成后由前端表现（菜单不出现）才被发现；
- 补偿文案「已回滚到安装前状态（旧版本继续服务）」在首装（无旧版本）场景下会误导；
- `modules/.staging` 与版本目录残留（`/modules/office/0.1.1/entry.js` 仍 200）在失败回滚后未清理，容易让后续排障误判「已经装上了」。