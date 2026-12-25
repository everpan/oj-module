# 站点管理可配置首页路由（BDD 设计 + 任务计划）

- 日期：2026-12-25 08:44
- 分支：`feat/site-home-path`（基于 `feat/ojm`）
- 范围：`packages/runtime`、`packages/cli/shell`、`packages/cli/templates`

## 1. 背景与需求

现状：

- 站点标题（`framework.site_title`）配置在 **系统管理 → 基础管理 → 站点设置**（`/system/framework/settings`，仅 `superadmin` 可见可改）。用户确认入口即该页，并要求将菜单名由「站点设置」改为「站点管理」。
- 首页路径写死在预构建宿主的编译期常量 `import.meta.env.VITE_BASE_HOME_PATH`（固定 `/home`），运行期无法按站点调整。

需求：

1. 在 **系统管理 → 基础管理 → 站点管理** 页面可配置首页路由（`framework.home_path`，默认 `/home`），无需重打包宿主，保存即生效；其他用户下次启动经匿名端点获取。
2. 若配置的首页路由不存在、当前用户角色无权访问（或落在仅分组无页面的父路由），回落到真实内置首页 `/home`。
3. 未配置、置空或接口失败时行为与现状一致（`/home`）。显式 `?redirect=/xxx` 合法回跳仍优先于首页路由。

## 2. 非目标

- 不放开非 superadmin 的设置读写权限（沿用 `assertSuperAdmin` 与路由 `roles: ["superadmin"]`）。
- 不支持动态参数路径（如 `/wiki/:id`）或外链首页（拒绝非站内路径与 `//` 协议相对地址）。
- 不做「从当前用户可访问菜单里挑选首页」的下拉框（本期沿用文本输入，非目标扩展可后补）。

## 3. 方案要点

| 层 | 改动 | 关键约束 |
| --- | --- | --- |
| DB seed + migration | 新增幂等迁移 `0013__site_home_path`（sqlite/mysql/pg 三方言）+ 同步 `seed.sql` 三方言，插入 `framework.home_path`（module `framework`、group `general`、默认 `/home`、`label_key = system:setting.home_path`） | 迁移保证老站升级补行（fixture 与升级均走 migrations）；mysql 保留字 `key`/`group` 反引号；sqlite `INSERT OR IGNORE` 不进 mysql/pg 件 |
| 后端 domain / API | `listLoginMethods()` 增回 `home_path`（缺行回 `"/home"`，空串原样回传表示默认）；`updateSetting` 对 `framework.home_path` 校验站内路径（空串允许 = 恢复默认；非空须 `/` 开头非 `//`，禁空白、反斜杠、`?`、`#`），非法抛 400 | `/api/system/login-methods` 匿名端点已在宿主启动链路拉取，零新增接口与握手白名单 |
| runtime `globalStore` | 新增 `homePath`（初值 `VITE_BASE_HOME_PATH || "/home"`）与 `setHomePath`（trim、空串重置默认、非法忽略） | 与 `siteTitle` 同一「DB 为权威、env 兜底」模式 |
| runtime 解析出口 | 新增纯函数 `resolveAccessibleHome(homePath, routeList, roles)` + 读 store 的 `getHomePath()` / hook `useHomePath()` | 可达性判定：`matchRoutes` 命中、整条匹配链 `handle.roles`（非 `ignoreAccess` 时）与 `userRoles` 有交集、末级非「仅含非 index 子路由的分组」；任一不满足回落 `FALLBACK_HOME_PATH = "/home"` |
| runtime 消费点替换 | `auth-guard.tsx`（`/login` 已登录与 `/` 重定向）、`get-redirect-path.ts`（无合法 redirect 时的兜底）、logo 点击、tabbar 默认 tab 与可关/可拖判定、`use-dropdown-menu.tsx`（去掉模块顶层常量快照）、`store/tabs.ts`（4 处）、内置 404/page-error/unknown-component/not-found 回首页按钮 | 全部改走动态 home；事件回调内可调 `getHomePath()`，渲染期用 `useHomePath()` / `useGlobalStore` 订阅 |
| shell 宿主 | `host.tsx` Boot 拉 `login-methods` 后同步注入 `home_path`；`buildShellChildren()` 的 `/` index 重定向改为订阅 `useHomePath()` 的 `<ShellHomeRedirect />`（原 `hostRoutes[0]?.path` 忽略配置） | 模板跑在宿主壳链（无 AuthGuard），`/ → /home` 的跳转发生在 shell，必须一并改 |
| 模板前端 | 菜单 `system:menu.settings` 改「站点管理」/ `Site Management`；`system:setting.home_path` 补「首页路由」/ `Home Route`；站点管理页保存 `framework.home_path` 成功后调 `setHomePath(vars.value)`，输入框 placeholder `/home`；exception 模块 4 个错误页回首页按钮改 `getHomePath()` | 站点管理页 `FRAMEWORK_MODULES` 过滤已含 `module='framework'`，列表 UI 自动出现 |

## 4. BDD 用例（Given / When / Then）

### 4.1 后端设置与匿名发现（templates `rbac-settings.spec.ts`）

| 编号 | Given | When | Then |
| --- | --- | --- | --- |
| B1 | 全新内存库重放 migrations | 查 `listLoginMethods()` 与 `sys_setting` | `home_path === "/home"`，`sys_setting` 存在 `framework.home_path` 行且 `module='framework'`、`group='general'` |
| B2 | 已写入 `framework.home_path = /wiki` | 调 `listLoginMethods()` | 返回 `home_path === "/wiki"` |
| B3 | 已存在 `framework.home_path` | `updateSetting` 写 `/ops/board-1` 后写 `""` | 合法值入库；空串允许入库（前端视为默认 `/home`） |
| B4 | 当前值为 `/wiki` | `updateSetting` 依次写 `//evil.com`、`foo`、`javascript:alert(1)`、`/a b`、`/a\\b`、`/a?x=1` | 全部 reject `status: 400`，DB 中值保持 `/wiki` 不被覆盖 |

### 4.2 runtime store 与可达性解析（根 vitest `tests/runtime/home-path.test.tsx`）

| 编号 | Given | When | Then |
| --- | --- | --- | --- |
| R1 | 初始 `globalStore` | 读 `homePath` | 默认 `/home` |
| R2 | 任意时刻 | `setHomePath(" /wiki/ ")` / `setHomePath("")` / `setHomePath("//evil")` | `/wiki`（去尾斜杠）/ 重置默认 `/home` / 非法忽略保持原值 |
| R3 | 路由表含 `/home`、`/wiki`、受限 `/admin-only`（roles `["superadmin"]`）、链上父级受限 `/sys`（roles `["admin","superadmin"]`）及无角色子页、纯分组 `/group`（仅非 index 子路由） | `resolveAccessibleHome` 输入不同配置与角色 | 见参数化表格：可达返回配置路径；不在路由表、角色不符、纯分组父路径、`//evil`、空路由表初态等按规则返回配置或回落 `/home` |
| R4 | `useAccessStore.setState({ routeList })` + `useUserStore.setState({ roles })` + `globalStore.setHomePath(...)` | `getHomePath()` / `getRedirectPath("")` | 可达配置返回配置路径；无 redirect 时 `getRedirectPath` 兜底为该结果；带合法 `?redirect=/wiki` 仍返回 `/wiki` |

### 4.3 站点管理页与菜单（`settings/index.test.tsx`）

| 编号 | Given | When | Then |
| --- | --- | --- | --- |
| S1 | mock `systemSettingsGet` 返回含 `framework.home_path` 的 `general` 组 | 渲染站点管理页 | 出现「站点标题」与「首页路由」标签，输入框值为配置路径 |
| S2 | 输入新首页路径 `/wiki` | 点保存且 `systemSettingsPut` 成功 | PUT 收到 `{ key: "framework.home_path", value: "/wiki" }`，且 `useGlobalStore.getState().homePath === "/wiki"`（即时生效） |
| S3 | 词典与路由定义 | 读 zh-CN / en-US 词典 | `menu.settings` 为「站点管理」/ `Site Management`，`setting.home_path` 为「首页路由」/ `Home Route` |

### 4.4 宿主壳链静态回归（`tests/shell/host-home-path.test.ts`）

| 编号 | Given | When | Then |
| --- | --- | --- | --- |
| H1 | `host.tsx` 源码 | Boot 拉取 `login-methods` 响应 | 解析 `home_path` 并调用 `setHomePath` |
| H2 | `host.tsx` 源码 | `buildShellChildren` 的 index 路由 | 使用消费 `useHomePath()` 的动态重定向组件，不再写死 `hostRoutes[0]?.path` |

## 5. 任务清单

- [x] T1 编写并保存本 BDD 文档（完成：2026-12-25 08:44）
- [x] T2 后端测试先红（B1–B4）→ migration 三方言 + seed 三方言 + domain/api schema → 转绿（18/18 通过，全量后端 1376/1376 通过）
- [x] T3 runtime store / 解析出口 / 消费点测试先红（R1–R4）→ 实现并替换全部 `VITE_BASE_HOME_PATH` 运行期读取点 → 转绿
- [x] T4 站点管理页测试先红（S1–S3）→ 菜单更名、词典、保存即时生效、模板 exception 错误页替换 → 转绿
- [x] T5 shell 宿主测试先红（H1–H2）→ 注入 `home_path` 与动态 index 重定向 → 重建 `shell-dist`（含 runtime dist）→ 转绿
- [x] T6 全量相关测试 + typecheck + eslint + 循环依赖门禁；同步受影响的既有 e2e 断言（`system-route-repatch.spec.ts` 菜单名）；回写任务状态与总结

## 6. 编码过程问题记录与总结

### 6.1 过程中发现的问题（按类归档）

1. **【架构关键差异】宿主壳链（shell）没有 `AuthGuard`，且 `/` index 重定向原先取 `hostRoutes[0]?.path`**：
   - 若只改 runtime `auth-guard.tsx` 与 `getRedirectPath`，模板跑在 shell 预构建宿主里时访问根路径 `/` 仍落第一个模块路由 `/home`。
   - 处理：`buildShellChildren()` 的 index 改为订阅 `useHomePath()` 的 `<ShellHomeRedirect />`，保证壳链根路径也走「配置首页 + 角色可达性解析」。
2. **【既有架构耦合】`store/access` 经 `#src/router` barrel 拉入 `router` 单例与布局树**：
   - `resolve-home-path.ts` 引入 `useAccessStore` 后，`ds`（`check:circular-deps`）报告的循环链计数由基线 210 增至 426（信息性脚本，不做失败门禁）。直接读 store 保持实现直白、无初始化顺序注入 hack；该指标变化如实记录。
   - 同理 `store/tabs.ts` 只用 `useGlobalStore.getState().homePath`（不引入 `store/access` 依赖链）。
3. **【门禁耦合】runtime 新增导出需同步 `packages/cli/src/build/module-def.ts` 的 `RUNTIME_STUB_SOURCE`**：
   - `tests/runtime/runtime-exports.test.ts` 的导出-stub 一致性门禁立刻捕获缺失，已补 `getHomePath` / `useHomePath` 桩导出。
4. **【门禁耦合】模块顶层常量快照陷阱**：
   - `use-dropdown-menu.tsx` 与 `not-found` / `unknown-component` 原先在模块顶层取 `import.meta.env.VITE_BASE_HOME_PATH`，编译期常量下无害，动态 store 下会固化初值；已全部改为 hook 订阅或函数内 `getHomePath()`。
5. **【预置环境问题，非本次引入】本机 Node v25 happy-dom `localStorage` 异常（`--localstorage-file was provided without a valid path`）**：
   - 在干净基线（`git stash -u` 后）单独重跑同样 5 个文件，仍同样失败 12 个用例：`tests/runtime/keep-alive-layer.test.tsx`、`mobile-menu-autoclose.test.tsx`、`layout-menu-open-keys.test.tsx`、`solution-routes-store.test.ts`、`portal-container.test.tsx`（后者含超时失败）。
   - 本次未改动这些文件，验证后已 `stash pop` 完整恢复。

### 6.2 验证结果

- `tsc --noEmit`（根 `pnpm typecheck`）与 `tsc -p packages/cli/templates/tsconfig.json --noEmit`（含 `typecheck-coverage.test.ts` 覆盖门禁）均通过。
- ESLint 所有改动/新增 `.ts(x)` 文件零错误零告警。
- 新增测试：后端 3 用例（`rbac-settings.spec.ts` 共 18 过）、runtime `home-path.test.tsx`（R1–R4 + 参数化表共 18 断言场景全过）、设置页 `settings/index.test.tsx` 2 过、宿主 `host-home-path.test.ts` 2 过（eslint 自动规则将部分标题前缀小写化，不影响锚点识别）。
- 定向回归：runtime tabs/tabbar/exports/exception + shell + 模板前端 + `build-time-globals` 共 40 文件 231 用例通过；模板后端全量 73 文件 1376 用例通过；三方言迁移/seed parity 门禁 8 用例通过。
- `pnpm --filter @oj-module/cli build:shell` 成功，已重建 `shell-dist` 与 `runtime/dist` 并确认产物含 `setHomePath` 与 `home_path` 逻辑。

### 6.3 关键过程与耗时

- 08:42 建特性分支 `feat/site-home-path`、确认 `sys_setting` 迁移/seed 幂等与 `siteTitle` 链路；08:44 落盘 BDD 文档。
- 08:44–08:46 按 TDD 先写四组测试并确认红灯（缺模块 / 缺 migration 文件 / `setHomePath` 非函数 / 宿主旧 index 逻辑），随后实现后端 → runtime → 模板 → shell 转绿。
- 08:47–08:52 跑 typecheck、循环依赖对比、全量/定向测试、eslint，补齐 `RUNTIME_STUB_SOURCE` 与两处测试类型细节，执行 `build:shell` 重建产物，最后回写本文档。总计约 **10 分钟**。
