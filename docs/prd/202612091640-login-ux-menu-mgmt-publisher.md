# 登录友好提示 + 菜单管理 + publisher 角色（round1）

- 日期：2026-12-09 16:40
- 分支：`feat/menu-mgmt-publisher`（自 `feat/ojm`）
- 状态：进行中

## 1. 需求背景（Why）

三个来自部署现场（192.168.82.219 平台站）的反馈：

1. **登录错误提示不友好**：本地登录失败时，表单错误区直接显示 ky HTTPError 原文
   `Request failed with status code 401 Unauthorized: POST http://…/api/auth/login`，
   非 IT 用户无法理解。
2. **模块菜单无管控**：安装方案的根菜单顺序由包内 `entry.ts`/`solution.yaml` 的 `order`
   安装即定死（升级还会用包声明覆盖 `sys_solution_route.order`），且对所有用户可见，
   管理员无法排序、无法按角色控制可见性。
3. **oj-market 缺少准入角色**：市场菜单/页面对全员可见，需要一个 `publisher`
   角色把「方案市场」收拢为发布者可见。

## 2. 现状与根因（侦察结论）

| # | 现象 | 根因定位 |
|---|------|----------|
| 1 | 登录失败显示 ky 英文原文 | `templates/src/app/web/login/pages/login.tsx:164` `setError(e.message)` 透传 HTTPError；后端信封 msg（`invalid credentials`，D14 三合一 401）从未被读取。同文件 auth-provider 企微路径已用 `throwHttpErrors: false` + 读信封解决了同一坑（login/auth-provider.ts:28-36），本地登录未对齐 |
| 1b | 双份英文反馈 | `error-response.ts:41` 全局 toast `json.msg`（英文）+ 表单区 ky 原文 |
| 2 | 顺序/角色不可管 | 菜单数据源是模块 entry 声明（运行时 `getRoutes()`），`sys_solution_route` 仅治理登记；无 override 通道 |
| 2b | 角色过滤机制已备 | `module-loader/index.ts:439` `filterRoutesByRoles` 按 `handle.roles` 递归裁剪（菜单与路由同源），前端只差数据源 |
| 3 | 市场全员可见 | `oj-market/web/entry.ts` 根路由无 `handle.roles`；角色体系成熟（`sys_role`，保留名 superadmin/admin/editor/viewer，`roles.ts:37`） |

## 3. 用户故事（INVEST：三个需求各自独立可交付，T1 可先行）

- **US-1**：作为一名普通用户，当我输错密码时，我希望看到「用户名或密码不正确」这样的人话，
  而不是 HTTP 状态码原文。
- **US-2**：作为系统管理员，我希望在 系统管理/框架管理/菜单管理 页面里调整已安装模块
  根菜单的显示顺序，并指定哪些角色可以看到该菜单（默认全员可见）；我的调整在模块升级后不丢。
- **US-3**：作为超管，我希望只有被授予 `publisher` 角色的用户（及 superadmin）能看到并进入
  方案市场，发布职责与普通用户隔离。

## 4. 用例（BDD）

### UC-1 登录失败友好提示

```gherkin
功能: 登录失败时展示友好文案
  场景: 按失败类别映射文案
    假如 登录接口返回失败
    当 登录页捕获到错误
    那么 表单错误区显示与类别对应的本地化文案（见数据表），不出现 URL/状态码原文
    并且 全局 toast 不再重复报错（登录端点走 silentError）

  场景: 非 HTTP 失败
    假如 请求在网络层失败（无 response）
    那么 显示「无法连接服务器」文案
```

| 后端返回 | `e.status` | 展示文案（zh-CN） | en-US |
|---|---|---|---|
| `fail(401, "invalid credentials")` | 401 | 用户名或密码不正确，或账号已被停用 | Incorrect username or password, or the account is disabled |
| 限流 429 | 429 | 尝试次数过多，请稍后再试 | Too many attempts, please retry later |
| 其他 HTTP 状态 | 其他 | 登录失败，请稍后再试 | Login failed, please try again later |
| 网络失败（无 status） | — | 无法连接服务器，请检查网络 | Cannot reach the server, check your network |

### UC-2 菜单管理（排序 overload + 角色可见性）

```gherkin
功能: 模块根菜单管控
  背景:
    假如 已安装模块 oj-market（声明 order=200，无 roles）
    并且 覆盖表为空

  场景: 管理员覆盖顺序
    当 管理员把 oj-market 顺序改为 300 并保存
    那么 覆盖存储写入 { "/oj-market": { order: 300 } }
    并且 所有用户菜单里 oj-market 排序为 300（override 优先于包声明）

  场景: 管理员按角色收拢可见性
    当 管理员把 oj-market 可见角色设为 [publisher, superadmin] 并保存
    那么 持有 publisher 的用户可见该菜单，无角色用户菜单与路由均不出现（filterRoutesByRoles 前置裁剪）
    并且 直接敲 URL /oj-market 的无角色用户得到 404 兜底（路由未注入）

  场景: 清空角色 = 恢复全员可见
    当 管理员把可见角色清空并保存
    那么 覆盖记录 roles 为空数组，全员可见（语义: 显式放开）

  场景: 升级不冲掉管理员调整
    当 该模块发布新版本并升级（register 重写包声明列）
    那么 override 值不变（override 独立存储于 sys_setting，不与包声明同列）

  场景: 非管理员写被拒
    当 非 admin/superadmin 调用 PUT /api/system/menu-overrides
    那么 返回 403（assertSystemAdmin）

  场景: 未知角色被拒
    当 保存的 roles 含不存在于 sys_role 的角色名
    那么 返回 400（防手滑把菜单永久藏死）

  场景: 覆盖指向不存在的菜单路径
    当 覆盖表含未安装模块的路径
    那么 运行时应用时静默忽略该条（不报错）

  场景: 非平台部署（无该端点）
    当 运行时启动拉取覆盖返回 404/网络失败
    那么 静默跳过，行为与今日完全一致（default 可见、包声明顺序）
```

数据表——override 合并语义（`getRoutes()` 应用）：

| override 条目 | 应用于 handle.order | 应用于 handle.roles |
|---|---|---|
| `{ order: 300 }` | 300 | 保持包声明 |
| `{ roles: ["publisher"] }` | 保持包声明 | `["publisher"]` |
| `{ roles: [] }` | 保持包声明 | 删除角色限制（全员可见） |
| `{ order: 300, roles: ["publisher"] }` | 300 | `["publisher"]` |

### UC-3 publisher 角色

```gherkin
功能: publisher 角色收拢方案市场
  场景: seed 落地内置角色
    假如 全新站点初始化（seed.sql 执行）
    那么 sys_role 存在 builtin 行 publisher（module=framework，title=发布者）

  场景: publisher 是框架保留名
    当 管理员尝试创建名为 publisher 的 custom 角色
    那么 被拒（RESERVED 集合校验）

  场景: 市场菜单按角色可见
    假如 oj-market 根路由 handle.roles = ["publisher", "superadmin"]
    当 publisher 用户登录
    那么 可见「方案市场」菜单并可进入
    当 普通用户登录
    那么 菜单不出现，直敲 URL 得 404 兜底

  场景: 授权入口复用现有设施
    当 超管在 用户管理 → 成员资格 给账号挂 publisher
    那么 该用户重新登录后可见市场（判权缓存按 AC1-30 失效）
```

## 5. 架构说明（SOLID）

- **SRP**：登录错误文案映射收敛为单一纯函数（可独立测试）；菜单覆盖的「存储/校验」（平台后端
  domain）与「应用」（runtime `getRoutes()`）分离；publisher 只改角色声明面，不碰判权链。
- **OCP**：菜单应用走既有 `filterRoutesByRoles` / `handle.order` 扩展点，不新增过滤通道；
  新端点走既有 `assertSystemAdmin` + `respond` 信封编排模式。
- **LSP/ISP**：override 契约最小化 `{ order?, roles? }`，运行时对未知路径/未知字段宽容忽略；
  非平台部署取不到端点即退化为今日行为（接口隔离：runtime 不依赖平台特有类型）。
- **DIP**：runtime 不 import 平台代码，只依赖自身 `request` 抽象（silent 拉取，失败即无覆盖）。

## 6. 非目标（Non-goals）

- 不改 D14 登录语义（三合一 401 不泄露账号状态）。
- 不给 `/api/oj-market/*` 增设 publisher 判权：写端点已有 superadmin/归属者判权（0.2.8），
  目录浏览接口不泄露敏感数据。shortcut: 目录 API 仍对持有 token 者开放，若将来要求 API 级
  publisher 准入，在 oj-market api handler 加统一 guard。
- 不做框架自带页面（/system、/home 等）的排序管理——只管「已安装模块」的根菜单。
- 不做拖拽排序（InputNumber 改序即可，表格按当前顺序预览）。

## 7. 任务清单

| # | 任务 | 交付物 | 状态 |
|---|------|--------|------|
| T1 | 登录错误友好提示 | runtime `fetchLogin` 改 `throwHttpErrors:false` + silentError + 带 status 抛错；`loginErrorText` 纯函数 + authority.json 文案键；平台登录页与 web/login demo 接入；单测（UC-1 数据表 + fetchLogin 契约） | ✅ |
| T2 | publisher 角色 | seed 三方言 + RESERVED + oj-market 根路由 roles；源级守卫测试 | ✅ |
| T3a | 菜单覆盖存储与端点 | `_shared/service/domain/menu-overrides.ts`（形状校验 + roles 存在性 + 审计，sys_setting 单行 JSON）+ `api/system/menus/api.ts`（GET 数组行登录可读 / PUT admin 全量替换）；域单测（stub db/http） | ✅ |
| T3b | runtime 应用覆盖 | module-loader `setMenuOverrides`/`applyMenuOverride` + `getRoutes()` 合并后再裁剪；加载器 DIP 注入槽（防环）+ auth-guard 与 userInfo 并行拉取；单测（UC-2 数据表逐行断言） | ✅ |
| T3c | 管理页面 | `/system/framework/menus` 页面（模块根清单 + 顺序 InputNumber + 角色 Select 多选，保存后 fetchMenuOverrides 重拉）+ 路由/双语接线；`oj openapi --module-root src` + `ojm api` 重生成 openapi.json 与 client | ✅ |
| T4 | 回归与收尾 | 全量 vitest 1115 通过 / root+templates+api 三套 typecheck 通过 / eslint 0 error / shell-dist 重建 / oj vendor 0.1.137→0.1.158 | ✅ |

## 8. 过程记录（关键过程与耗时）

| 时段 | 事项 | 耗时 |
|------|------|------|
| 16:40–17:00 | 侦察（登录链路根因、角色体系、runtime 注入点）+ 建分支 + 本文档 | ~20min |
| 17:00–17:10 | T1/T2/T3a 实现（TDD：红→绿） | ~10min |
| 17:10–17:03 | T3b 破环（DIP 注入槽）+ 守卫接线 | ~10min |
| 17:03–17:05 | **T3c 契约管道排障（本阶段最大耗时）**：`-d api/src` 内省近乎全空、`-d dist` 静默丢新端点，二分定位后才确认正解是 `--module-root src` | ~20min |
| 17:05–17:12 | 管理页 + 双语 + client 重生成；全量回归暴露 2 个守卫抓漏（见 §9） | ~10min |
| 17:12–17:18 | oj vendor 升级 0.1.137→0.1.158（中途插入需求）→ openapi/client 重生成 → shell-dist 重建 → lint --fix → 三套 typecheck + 全量 1115 绿 | ~6min |

## 9. 过程问题记录（按 CLAUDE.md 分类）

- **反常规（工具静默失败）**：`oj openapi` 对无法内省的端点**静默丢弃**（无任何报错/警告），`-d dist` 打在 stale 产物上也不告警——排查只能靠 paths 数量对比。建议：oj openapi 对「routes.js 存在但未产出」的端点打 warning。
- **反常识（zod 语义）**：生成器对无 `properties` 的 `type:object` body 发严格空 `z.object({})`，运行时拒收一切动态键；必须显式声明 `additionalProperties` 才得到 catchall。动态键 API 的开发者极易踩坑。
- **与守卫纪律相符（防漂移链完整闭环）**：① seed 新增角色必须同步 `rolesPage.roleTitle.*` 双语（template-i18n 守卫抓）；② runtime 新出口必须同步进 cli `RUNTIME_STUB_SOURCE`（runtime-exports 守卫抓）；③ runtime dist 重建后 shell-dist 必须重建（sha256 守卫抓）。三处均为守卫先行发现，未流出到人工。
- **环境抖动（非缺陷）**：uni-dev-smoke 首跑因 `@oj-bin/oj` 下载失败挂 4 例，stash 对照干净树复跑通过，确认网络抖动。

## 10. 总结

本阶段交付三个独立可交付（INVEST）的需求：① 登录失败人话文案（fetchLogin 自管错误 + 状态码映射 + 双登录页接入，平台/demo 双侧生效）；② 菜单管理（sys_setting 单行 JSON 覆盖表 + GET/PUT 端点 + runtime `getRoutes()` 合并 + `/system/framework/menus` 管理页，升级永不覆写管理员调整）；③ publisher 内置角色（seed 三方言 + RESERVED + oj-market 根路由 `["publisher","superadmin"]`）。架构遵循 SOLID：覆盖表存储（平台 domain）与应用（runtime）分离、runtime 经 DIP 注入槽消费加载器、合并后复用既有 `filterRoutesByRoles` 零新增过滤通道。全程 TDD：UC-1/UC-2 数据表用例先红后绿；契约漂移门禁、i18n 完整性守卫、runtime 出口守卫三道闸全绿。中途按用户指示完成 oj vendor 0.1.137→0.1.158 升级（devkit 文档随装同步）。

用户侧文档已同步：[用户手册](../guides/user-manual.md)（§1 登录提示对照表 / §2 角色与 publisher / §3 菜单管理操作），2026-12-09 随本轮功能创建。
