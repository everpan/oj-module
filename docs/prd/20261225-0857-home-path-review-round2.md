# 首页路由功能四专家评审与优化 Round2（BDD）

- 日期：2026-12-25 08:57
- 分支：`feat/site-home-path`（基于 `9b899591` 继续提交）
- 评审输入：全栈开发、站点优化、性能优化、产品用例四位专家并行只读评审报告
- 原则：SOLID / DRY / INVEST，**不改变原有功能**（默认配置 `/home` 下的行为、既有公开 API `getRedirectPath` 行为、既有 `closable` 自定义语义均不变）；只修本次新功能引入的缺陷、契约门禁漂移与重复订阅，不扩新产品需求。

## 1. 评审发现汇总与处置矩阵

| 来源 | 发现（去重合并） | 处置 | 理由 / 修复口径 |
| --- | --- | --- | --- |
| 全栈 H1、站点 1 | `openapi.json` 与 `system/__client` 未随 `login-methods` schema 重生成，`contract-drift-guard` 第 1 腿实测失败 | **修** | 仓库内 `./bin/oj openapi` + `node ../bin/ojm.mjs api` 重生成，两腿门禁转绿 |
| 站点评审 2、用例缺陷 1（P0）、全栈 | `routeList` 含 `baseRoutes` 的 `path: "*"`，且 B16 `filterRoutesByRoles` 已提前裁掉无权路由 → `matchRoutes` 恒命中 `*` 而非返回空，`resolveAccessibleHome` 对不存在/无权路径不回落 `/home`，404「返回首页」死循环（单测夹具漏 `*` 假绿） | **修** | `resolveAccessibleHome` 检查末级匹配路由 `path` 含 `*` 即判不可达返回 `fallback`；单测夹具补真实 `*` 与 B16 裁剪形态 |
| 用例缺陷 2（P0）、缺陷 5（P2）、站点 4 | `home_path` 配 `/` 或 `/login` 造成 `<Navigate>` 自指空白/登录无反应；配 `/exception/*` 使「返回首页」原地踏步 | **修** | **单点**在 `resolveAccessibleHome` 排除 `"/"`、`loginPath`、`exceptionPath + "/"` 前缀并回落 `fallback`；后端 `updateSetting` 保持纯格式校验不重复语义规则（SRP 单一口径，避免前后端规则分裂） |
| 全栈 H2、站点 3、用例缺陷 3 | `tabs.ts` 4 个 close action 用原始 `globalStore.homePath` 豁免/回退，与 tabbar 使用的可达 `useHomePath()` 分裂：不可达配置下「关闭全部」会删掉真默认 `/home` 并导航到受限 URL | **修** | `removeTab`/`closeLeftTabs`/`closeOtherTabs`/`closeAllTabs` 增可选 `homePath` 参数（缺省读 `globalStore.homePath` 保持其他调用方原行为），由已持解析后 `homePath` 的 `useDropdownMenu(homePath)` 传入；`CLOSE_ALL` 用 `() => closeAllTabs(homePath)` 包装防把 `nodeKey` 误传为 `homePath` |
| 站点 5、用例缺陷 4 | 登录提交/企微换票同步调 `getHomePath()` 时，token 订阅的 `hydrateUser`/`setAccessStore` 尚未完成（App `roles=[]`，shell demo `roles=["admin"]` 旧 `routeList`），受限首页被误判回落或错跳 404 | **修** | 抽 `getExplicitRedirectPath(search): string \| null` 复用解析规则（`getRedirectPath` 内部改调它，对外行为不变）；登录出口与 `AuthGuard` `/login` 分支无显式 redirect 时跳 `/`，交响应式解析：App 链 `/` 原本就在 `isAuthorized`/`isAccessChecked` 等待之后；shell `ShellHomeRedirect` 等 `lastRoleSyncPromise` 完成后计算 `<Navigate>`。企微换票 `replaceState` 保持原 `getRedirectPath`（其内部已回落 `getHomePath()`），避免改变既有 wecom 单测约定（测试桩恒返回 `/home`） |
| 全栈 M1、M2、用例 P3 shell 表 | `ShellHomeRedirect` 用 `accessStore.routeList`（含 `baseRoutes` 的 `/login`、未经 `applyRoutePrefix`）匹配，且 fallback 恒 `/home`：无 `/home` 模块外部工程 `/` 退化为 404 循环（原行为跳 `hostRoutes[0]?.path`） | **修** | `useHomePath(fallback?, routeList?)` 增可选匹配表参数；`ShellHomeRedirect` 传 `getHostRoutes()` 与兜底 `hostRoutes[0]?.path ?? "/home"`（模板内 `/home` 可达时结果与现在完全一致） |
| 全栈 M3 | 模板 `login.tsx` 已拉 `fetchLoginMethods()` 但只消费 `site_title`，SPA 不刷新重登录拿不到新 `home_path`；根 `web/exception` 4 页仍写死 `VITE_BASE_HOME_PATH` | **修** | `login.tsx` 同步 `r.home_path`（字符串含空串）入 `globalStore`；根 `web/exception` 4 页对齐 `getHomePath()`（默认 `/home` 下行为不变） |
| 性能 1 | `LayoutTabbar` 树上挂 3 份 `useHomePath()`（自身 + `useDropdownMenu` 内 + `TabOptions` 内 `useDropdownMenu`） | **修（DRY/收敛）** | `useDropdownMenu(homePath: string)` 改参数接收（未对外导出，仅 2 个调用点），`TabOptions` 增 `homePath` prop，`LayoutTabbar` 只调 1 次 `useHomePath()` |
| 站点 6、全栈类型注释 | 用户手册 `docs/guides/user-manual.md:36` 仍写「站点设置」；部分菜单指代注释旧称；`LoginMethods.home_path` 注释未说明空串语义 | **修（文档/注释）** | 同步用户手册菜单名、指代注释、`home_path?: string` 注释（`""` 表示默认 `/home`；保留可选兼容旧后端） |
| 站点 3 附带、用例 P3 tab 状态 | 改首页后旧默认 tab 在 `openTabs` 残留 `closable:false`/`draggable:false`（X 隐藏但右键可关）；tab 标题仅挂 index 叶子时默认 tab 插入 label 为裸路径 | **部分修** | tabbar 默认 tab title 查表补 `flatRouteList[`${homePath}/`]?.handle?.title` 兜底（1 行零副作用）；`closable` 残留不强行重算，避免覆盖业务自定义 `closable:false` 页签语义（记入已知非阻断外观项） |

### 明确不采纳 / 超本期非目标（记录防范围蔓延）

- 菜单下拉挑选首页、动态参数/带 query 首页、按用户/按角色分别配首页、保存首页后强拽当前页面、收紧 `?redirect=` 白名单（除已修 `resolveAccessibleHome` 排除 `/login` 外不动 `getExplicitRedirectPath` 规则）。
- 重构 `setAccessStore`/`routeList` 与 `applyRoutePrefix` 的既有全局口径（超出「不改变原有功能」边界；shell 侧已通过传入 `getHostRoutes()` 精准规避）。
- 引入 `closable` 全局重算机制（可能误改业务页显式声明的不可关页签）。

## 2. Round2 BDD 用例（先写测试后实现）

| 编号 | Given | When | Then |
| --- | --- | --- | --- |
| C1（门禁） | `login-methods` handler `response` 已含 `home_path` | 运行 `tests/templates/contract-drift-guard.test.ts` | `oj openapi --check` 与 `ojm api --check` 两腿全过，且 `api.schemas` zod schema 解析保留 `home_path` |
| R5（有 `*` 兜底） | 匹配表含 `{path:"*"}`，且 B16 已裁掉 `/system/framework/settings`，另有 `/missing` 不在表 | `resolveAccessibleHome` 分别解析 `/missing` 与 admin 角色的 `/system/framework/settings` | 均返回 `/home`；superadmin 且表中确有 settings 叶子时返回原路径 |
| R6（禁自指/异常页首页） | 匹配表含 `/login` 与非空 roles 的 `/home` | `resolveAccessibleHome` 解析 `/`、`/login`、`/login/`、`/exception/404`、`/exception/403`、`/exception/500` | 全部返回 `"/home"`（或传入的 `fallback`） |
| R7（自定义 fallback 与路由表覆盖） | `routes` 首路由 `/board`（无 `/home`） | `resolveAccessibleHome("/missing", routes, roles, "/board")` 与 `useHomePath("/board", routes)` | 返回 `/board` 而非 `/home` |
| R8（tabs 保护解析后首页） | `globalStore.homePath="/admin-only"`（raw 不可达），`openTabs` 含 `/home`、`/a`、`/b`，当前 `activeKey="/a"` | 调 `closeAllTabs("/home")` / `closeOtherTabs("/a", "/home")` / `removeTab("/home", "/home")` | `closeAllTabs("/home")` 后 `/home` 保留且 `activeKey === "/home"`；`closeOtherTabs` 只关 `/b`；`removeTab` 对 `/home` 拒绝关闭；不传第二参（旧调用）仍按 `globalStore.homePath` 原行为 |
| R9（显式 redirect 解析复用） | `search` 分别为 `""`、`"?redirect=/a"`、`"?redirect=//evil"`、`"?redirect=/login"` | `getExplicitRedirectPath` / `getRedirectPath` | 显式合法返回原值，非法返回 `null`（后者走 `getHomePath()`）；`getRedirectPath` 对外行为与原先一致 |
| S5（登录页同步 home_path） | 站点管理登录页挂载 `fetchLoginMethods` 返回 `{ site_title, home_path: "/wiki", methods }` | 渲染登录页等待请求完成 | `useGlobalStore.getState().homePath === "/wiki"`（若补登录页组件测试较重，则以生成的 client + 代码审查 + 既有用例回归兜底，并抽纯 helper 可单测） |
| H2′（shell 对齐宿主路由表） | `host.tsx` `ShellHomeRedirect` 源码 | 静态断言 | 传 `getHostRoutes()` 给 `useHomePath`、fallback 用 `hostRoutes[0]?.path`，并等待角色/路由同步 Promise 后渲染 `<Navigate>` |

## 3. 任务清单

- [x] R-T1 落盘本 round2 BDD 文档（完成：2026-12-25 08:57）
- [x] R-T2 先写 R5–R9、H2′、zod `home_path` 断言测试并确认 RED（C1 门禁已实测 RED）
- [x] R-T3 实现 `resolveAccessibleHome` 修复（`*` 兜底、自指/异常页排除、fallback 参数）、`useHomePath` 可选路由表参数、`getExplicitRedirectPath`、tabs 可选 `homePath` 参数与 dropdown 传参收敛（含 `TabOptions`）
- [x] R-T4 实现 shell `ShellHomeRedirect`（`getHostRoutes()` + 原首路由兜底 + 等 `lastRoleSyncPromise`）、登录出口 `explicit ?? "/"` 改造（App `auth-guard`、runtime 内置 login、模板 `login.tsx`；企微 `routes.ts` 经测试校准保留 `getRedirectPath`）、`login.tsx` 同步 `home_path`、根 `web/exception` 4 页与注释/用户手册对齐
- [x] R-T5 重生成 `openapi.json` 与 `__client`，核对 diff 仅限契约相关变更；`contract-drift-guard` 两腿转绿；重建 `shell-dist` + `runtime/dist`
- [x] R-T6 全量回归（两套 tsconfig、eslint、模板后端全量、parity、tabs/auth-guard 相关测试）+ 回写任务状态与总结 + 提交（无 Co-Authored-By）

## 4. 实施记录与总结

### 关键过程（总耗时约 10 分钟，08:57–09:07；另有评审并行等待期）

1. 四专家并行只读评审（未改工作区），将约 10 类有效发现去重合并为 9 项修复口径（见第 1 节矩阵），其中 3 项为 P0 级「配置看似生效、实则 404 或白屏」缺陷（`*` 兜底吞 `matchRoutes`、自指 `/` `/login`、tabs 豁免集与解析首页分裂）。
2. TDD：先写 R5–R9（`tests/runtime/home-path.test.tsx` 参数表与 tabs 用例）、H2′（`tests/shell/host-home-path.test.ts`）、契约 zod 断言（`settings/index.test.tsx`），先跑出 RED（C1 门禁本身已是 RED）；随后实现，首轮转绿后由模板后端全量抓出企微 `routes.ts` 行为偏移并回退校准。
3. 契约与构建同步：在 `packages/cli/templates` 用仓库内 `./bin/oj openapi` 与 `node ../bin/ojm.mjs api` 重生成（git diff 仅 `openapi.json` 与 `api.schemas.ts` 两个跟踪文件变化），随后 `pnpm --filter @oj-module/cli build:shell` 一并重建 `runtime/dist` 与 `shell-dist`（lockstep 防旧 runtime 坑）。

### 验证结果

- `pnpm typecheck` 与 `tsc -p packages/cli/templates/tsconfig.json --noEmit`：通过（`tests/cli/typecheck-coverage.test.ts` 亦通过）。
- ESLint（变更 ts/tsx 文件）：0 error（`login.tsx` 3 个 effect warning 为既有告警）。
- `contract-drift-guard` + 设置页测试 + 首页/tabs/导出/shell 等定向回归：50 文件 290 用例通过（另 1 文件跳过为套件固有 skip）。
- 模板后端全量：73 文件 **1376 用例全过**；迁移三方言 parity：8 用例全过。
- `tests/runtime` 其余套件（排除本机 Node 25 下 `localStorage.setItem is not a function` 基线即挂的 5 个文件）：58 文件 **425 用例全过**。

### 编码发现的问题（分类记录）

- **反常识（路由匹配）**：`routeList` 并非「纯业务路由表」而是含 `baseRoutes` 的完整表，`path: "*"` 使 `matchRoutes` 对任意不存在路径都返回非空；B16 又在生成 `routeList` 前裁掉了无权模块路由——因此「不在表里」与「匹配到 `*`」是两种独立的不可达信号，必须同时判。
- **反常规（测试夹具假绿）**：Round1 单测自建路由数组未放 `{ path: "*" }` 与 `baseRoutes`，恰好绕开了线上真实表的匹配语义，导致缺陷一路活到评审期才被专家实测抓出。教训：匹配类单测夹具必须复刻真实兜底路由结构。
- **工具链约束**：契约漂移门禁是「代码 schema ↔ openapi.json ↔ `__client` zod」三方比对，改 `api.ts` response 后必须手动跑仓库内 `oj openapi` + `ojm api` 重生成，CI/单测才会绿。
- **兼容取舍**：企微 `routes.ts` 试图一并改成 `explicit ?? "/"` 时被既有 `wecom-landing.spec.ts`（桩住 `getRedirectPath` 恒返 `/home`）抓住，因 `getRedirectPath` 已内建 `getHomePath()` 回落，保持原调用即可同时满足旧测试与新配置首页，属最小 diff 更优解。

### 覆盖说明与已知余项

- S5（模板 `login.tsx` 同步 `home_path` 入 `globalStore`）与 App `AuthGuard` `/login` 分支跳转改动，未单建重组件测试（需桩整套 router/请求层，成本高于收益），由 `typecheck`、两套模板/运行时全量回归与代码核对覆盖。
- 全栈评审报告末尾（M3 测试建议之后极少量文字）因消息平台截断未完整收齐，已用其余三位专家的交叉项覆盖同一批问题面，未阻断修复。
- 已知非阻断外观项：改首页后旧的默认页签在 `openTabs` 中保留历史 `closable:false`（右键菜单仍可关），刻意不做全局 `closable` 重算以免覆盖业务自定义。

---

## 5. 迟到评审尾报核对与补遗（2026-12-25 09:06–09:12）

背景：四位专家的 idle 尾报（含此前截断的全栈 M3–L3 段）在 Round2 提交 `44e47264` 后才送达。逐项核对源码后，绝大多数项（H1 契约、H2 tabs 对齐、M1 shell 首路由、M3 `login.tsx`/`web/exception`、M4 重复订阅部分、`/` 与 `/login` 自指、L1 `home_path` 注释）已在 Round2 覆盖。剩余增量处置如下：

| 尾报项 | 处置 | 说明 |
| --- | --- | --- |
| 全栈 M4 / 站点 3：`tabItems` 映射非首页 `closable:true` | **不采纳（维持 Round2 结论）** | 业务路由可显式声明 `closable:false`（经 `addTab` 写入 `openTabs`），映射层一刀切覆写为 `true` 会破坏业务页不可关语义，违反「不改变原有功能」。旧默认页签仅在未再次访问前残留无 X 按钮，右键菜单仍可关，属可接受外观项 |
| 全栈 M4 附带：`setHomePath` 与 `resolveAccessibleHome` 校验/去尾斜杠规则两处复制（加上后端共三处） | **补（DRY）** | 前端抽 `normalizeHomePathInput` 放在 `store/global.ts` 导出（`resolve-home-path.ts` 已依赖 `global.ts`，反向导出零循环依赖）；空串返回 `""` 由调用方各自决定「重置默认」还是「回落 fallback」，非法返回 `null`。后端跨包不强行共享 |
| 全栈 L2：`AuthGuard` 渲染期用非响应式 `getHomePath()` | **补** | 改在 `AuthGuard` 顶部 hook 区调 `useHomePath()`，两处 `<Navigate to={homePath}>` 共用；`home_path` 晚于守卫首帧加载完成（Boot 匿名请求后返回）时能自动更新跳转目标，且 `useHomePath` 已排除 `/login` 自指 |
| 全栈 L3：`home-path.test.tsx` 改 store 无 `afterEach` 恢复，且 `setHomePath("/wiki")` 后未断言已挂载 hook 的 `result.current` 更新 | **补（测试先行）** | 补 `afterEach` 复位 `homePath`/`routeList`/`roles`，补 `expect(result.current).toBe("/wiki")` 验证 hook 响应式，补 `normalizeHomePathInput` 用例 |
| 全栈 L3：`seed.pg.sql` 新增行 `ON CONFLICT (key) DO NOTHING` 与全文件 `ON CONFLICT DO NOTHING` 风格不一 | **补** | 去掉冲突列 `(key)`（`key` 为主键，PG 语义完全等价，统一文件风格） |
| 全栈 L1：`LoginMethods.home_path?: string` 可选 vs 后端 `required` | **不采纳改必填** | runtime 包可能对接未升级的旧后端（其 `login-methods` 不返 `home_path`），保留可选 + 注释说明「空串=默认首页」更安全 |

### 补遗 BDD 用例与任务

- 用例 N1：`normalizeHomePathInput(" /wiki/ ")` → `"/wiki"`、`normalizeHomePathInput("   ")` → `""`、`normalizeHomePathInput("//evil")` / `("a b")` → `null`。
- 用例 N2：`useHomePath()` 挂载在 `homePath="/home"` 时 `result.current === "/home"`，调用 `setHomePath("/wiki")` 后不重挂载即更新为 `"/wiki"`（先跑 RED：新函数未导出时测试失败）。

- [x] R-T7 迟到尾报核对、补遗文档落盘
- [x] R-T8 先写 N1/N2 与 `afterEach` 测试看 RED → 实现 `normalizeHomePathInput` 收敛 + `AuthGuard` 用 `useHomePath()` + PG seed 风格统一
- [x] R-T9 回归（eslint、两套 tsc、home-path/shell/模板后端/parity）、重建 `shell-dist`/`runtime/dist`、提交并回填本节总结

### 补遗实施总结（耗时约 8 分钟，09:06–09:14）

- TDD 执行：先补 `normalizeHomePathInput` 7 行参数表与 `result.current` 响应式断言跑出 RED（新导出不存在 + 外部 store 更新未经 `act` 不触发重渲染，测试用 `act` 修正后跑产品代码）。
- 编码发现并修正一处新用例预期偏差：`"///"` 在既有实现里因 `startsWith("//")` 本就判为非法（协议相对地址前缀），并非归一成 `"/"`；为恪守「不改变原有功能」，保留原判定、修正测试预期，未顺手放宽规则。
- 验证：`home-path`（32 用例）+ shell 静态断言 + `runtime-exports` + 登录/异常路由相关测试全过；根 `tsc` 通过；eslint 0 error；三方言迁移 parity 8/8 通过；已执行 `pnpm --filter @oj-module/cli build:shell` 同步 `runtime/dist` 与 `shell-dist`。
