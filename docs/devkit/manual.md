# ojm 模块开发手册

> 面向用 `ojm` 开发前后端一体工程的开发者。
> **按章节号按需读章，不要盲读全文。** 章节目录见文末索引，速查表见 §8。

后端 handler 内部写法（`json` 信封、`db`、`kv`、`jwt`、`manifest.yaml`、`oj test`）
属于 **`oj-api-dev` skill** 的范围；本手册讲的是它到前端这一侧的对接。

---

## §1 工程结构

### 1.1 脚手架产物

`ojm init <目录>` 生成（幂等补缺，重跑只补缺失文件，**已有文件永不覆盖**；例外有二：
`--yes` 恢复语义见 §1.9；框架自治声明文件 `global.d.ts` / `env.d.ts` / `types/` 模板
下发件陈旧时**覆盖刷新 + `.bak` 备份**——它们不许手改，扩展类型请在 `types/` 下
新建自己的 `.d.ts`，见 §1.2 工程树标注）。
模板拷贝按框架内置的 **`init.include.yaml` 白名单**执行——未收录的路径一律不拷
（demo-only 演示模块、模板自运行产物都在清单外）。该清单是**框架侧文件**，`ojm init`
从 cli 包内读取，**不在你的工程里**——你在工程里找不到它，也改不到它。

布局是 **module-root：一个目录 = 一个模块**，前后端同处 `src/<name>/`，各占一侧
（`api/` 与 `web/` 可以只存在一侧，两侧皆无则不是模块）：

```
<工程根>/
├── README.md
├── package.json           # scripts: dev / build / preview / info / typecheck；devDeps 钉死真实版本
├── pnpm-workspace.yaml    # 构建审批（esbuild）+ redocly 钉版（init 生成，非模板拷贝）
├── config.yaml            # oj 服务配置（mounts / db / auth / fs / platform / secrets）
├── config/                # 现场签发：证书三件套（private/public.pem + cert.jws）+ secrets 密钥对
├── web.config.ts          # 前端模块清单（可选覆盖；真源是扫描 src/<name>/web/entry.ts）
├── openapi.json           # 契约唯一事实源（oj openapi 产物，模板随附，ojm api --check 开箱即过）
├── tsconfig.json          # 前端 typecheck 工程（include src，exclude src/*/api）
├── tsconfig.paths.json    # `#/<模块名>/*` 的 TS paths 投影（ojm 生成，勿手改，见 §1.8）
├── global.d.ts            # 后端 oj 全局对象（db/json/http…）类型声明（框架自治，勿手改）
├── env.d.ts               # ImportMeta.env 类型补丁（框架自治，勿手改）
├── types/oj-modules.d.ts  # `declare module "#*"` 别名兜底（框架自治，勿手改；自建扩展请新增 types/*.d.ts）
├── .ojm-api-exempt.json
├── vitest.config.ts       # 后端 BDD（include tests/**/*.spec.ts）
├── tests/                 # 后端 BDD 测试（node:sqlite 内存库 + 真实迁移建表）
├── src/
│   ├── tsconfig.json      # 后端 typecheck 工程（extends 上两者，exclude */web）
│   ├── README.md          # src 分区说明（内置模块自治契约的人话版，动手前必读）
│   ├── .ojm-builtin.json  # 框架自带方案名单（init 派生，可手改/删除；打包排除 + info 折叠 + build 门禁开关，见 §11）
│   ├── styles.css
│   ├── app/               # 整个应用（后端模块 + 前端聚合模块）
│   │   ├── api/           # 后端模块（模块名 = URL 前缀，各自仍是独立 oj 模块）
│   │   │   ├── _platform/ #   users 表 / rbac / 市场编排 / 生命周期 + _shared/
│   │   │   ├── auth/      #   login / refresh / logout / ldap-login
│   │   │   ├── system/    #   用户 / 角色 / 权限 / 设置 / oplog / login-methods
│   │   │   ├── notification/  # 通知互动（表 + push + del）
│   │   │   ├── personal-center/  # 头像上传
│   │   │   └── web/       #   root 级 /api/web（hello / user-info / get-async-routes）
│   │   └── web/           # 前端**多根聚合模块**（一个 entry 多个根）
│   │       ├── entry.ts   #   routes 聚合 + i18nNamespaces + 生命周期
│   │       ├── home/      #   /home（routes.ts + pages + locales + __client）
│   │       ├── login/     #   /login、/change-password
│   │       ├── personal-center/  # /personal-center/my-profile
│   │       ├── notification/     # /notification-center
│   │       ├── system/    #   /system/*（根上 handle.roles = 系统管理员）
│   │       ├── auth/      #   仅 __client（无页面）
│   │       ├── _platform/ #   仅 __client（oj-market 引用）
│   │       └── web/       #   仅 __client
│   ├── oj-market/         # 解决方案市场（Phase B 起分层；2026-11-07 策略变更「出厂即装」）
│   │   ├── api/           #   编排面随脚手架内置：/api/oj-market/*（安装/目录/下线/信任/回填；第一方专用）
│   │   └── web/__client/  #   生成物落点（ojm api --check 对账；页面源码随第一方方案包分发，不在脚手架）
│   ├── （方案包装后）      #   市场 UI = 纯 web 第一方方案包：随站 bundle 由 ojm dev/preview 后端就绪
│   │                      #   后自动收敛安装（BOOTSTRAP_KEY 免 TOFU；重建合并已装登记防 build/dev 冲掉）；
│   │                      #   升级走发布途径；superadmin「方案安装」首装页已退役
├── dist/api/              # 后端产物（release 根：<name>-<ver>/ + manifests.yaml + versions.json）—构建后才有
├── dist/web/              # 站点产物（shell + modules/ + modules.json）—构建后才有
├── bin/                   # oj 二进制 + plugins/ + devkit/（不入库）
└── .claude/skills/        # ojm-module-dev（本 devkit）+ oj-api-dev（随 oj 二进制）
```

几条容易踩的命名事实：

- **`config.yaml` 在工程根**，不是 `api/config.yaml`。oj 把「项目根」锚定在 **config
  所在目录**，所有 `fs.*` 相对路径、`db.default`、`platform.root`、`mounts[].web`
  都相对它解析；证书与密钥落在同级的 `config/`（`ojm` 侧由 `resolveConfigPath()` /
  `resolveCertDir()` 单点派生，你不需要自己拼路径）。
- **产物有两个根**：后端 `dist/api`（oj 扁平 release，`<name>-<ver>/` 与
  `manifests.yaml` 同层），站点 `dist/web`（`modules/` + `modules.json`）。
- **`src/` 下的顶层目录必须是一个模块**（`api/manifest.yaml` 或 `web/entry.ts`）：
  脚本 / 共享库请放在 `src/` 之外。应用容器 `src/app` 是唯一例外——它的 `api/<name>/`
  子目录各自是独立模块（模块名 = 子目录名 = URL 前缀，oj 的 `--module-root` 递归发现）。
- **前端 client 入口是 `__client/index.ts`**（0.2.54 起，旧名 `api.ts` 会被 oj dev
  当路由扫描）。页面导入写 `from "../__client"`。

> 模板里还有一批 demo-only 模块（`src/app/api/home`、`src/{about,access,exception,
> outside,route-nest}/web`）仅供模板自演示，**不进脚手架**；其 `web.config.ts` 条目带
> `// #region demo-only` 标记，init 拷贝时整段剥离。新布局的清单是「扫描 + 覆盖」并集，
> 注释掉不会让模块消失——要「不构建」必须写 `enabled: false`。

> **历史布局仍被识别**：`web/src/<name>`（uni-dev）与 `web/<name>`（框架根仓）照旧可用，
> 只是 `ojm init` 不再产出。两套源码树**互斥**——同时存在时 `ojm` 直接报错，而不是静默选一个。

登录账号：**账号名=内置角色名**一一对应，口令均 `aA123456`，且全部**免首登改密**（must_change=0，纯开发便利，勿用于生产）：

| 账号 | 角色 | 能干什么 |
|---|---|---|
| `superadmin` | superadmin | 全部能力（含安全组设置、成员资格管理） |
| `admin` | admin | 日常管理（不含 superadmin 专属项） |
| `editor` | editor | 页面门编辑级 |
| `viewer` | viewer | 页面门访客级 |

> 另有内置角色 `publisher`（发布者；seed 建好角色、无同名默认账号，由 superadmin 在用户管理里给账号挂上）：可进方案市场「发布管理」做离线包上传、信任审核确认，以及安装/升级/回滚/启停/卸载（§10.3、§11.4）。目录回填 `backfill`、手动增删信任库 key（`ojm trust add` / `revoke`）、失败历史清理仍仅 superadmin。

> 旧脚手架库（admin 绑 superadmin / must_change=1）**无需手工迁移**：seed 每次启动幂等重放，
> 自动收敛为账号名=角色名并清零 must_change（`DELETE` 旧绑定 + `UPDATE`，见 `_platform/api/seed.sql`）。
>
> ⚠️ **但口令不会被 seed 改**：建号语句是 `INSERT OR IGNORE`，已存在的账号行原样保留。
> 口令在 2026-11-01 由 `123456` 改为 `aA123456`（bcrypt cost=10、`$2y$` 前缀），
> **更早建好的 dev 库里仍是旧口令**——拿 `aA123456` 登不上时先怀疑这个，别去查登录链路。
> 要统一：删 `db.sqlite` 重跑 `oj migrate`（seed 随服务启动重放），或直接
> `UPDATE users SET password_hash = '<aA123456 的哈希>' WHERE username IN ('superadmin','admin','editor','viewer');`。
> 哈希现成值从 `src/app/api/_platform/seed.sql` 里 grep `$2y$10$` 即可。

端口：前端 devServer **5174**，oj 后端 **9778**
（以工程根 `config.yaml` 的 `server.port` 为准）。

### 1.2 两个模块体系，同名不同物

前后端各有自己的"模块"，在 module-root 布局里它们**同处一个目录的两侧**，目录名一致是
**约定**（线上前缀取 `manifest.yaml` 的 `name`，而生成的 client 以目录名作认领身份——
两者对齐才不会串，见 §3.2）：

| | 前端一侧 | 后端一侧 |
|---|---|---|
| 位置 | `src/<模块>/web/` | `src/<模块>/api/` |
| 入口 | `web/entry.ts`（`defineModule`） | `api/manifest.yaml` |
| 加接口 | 消费生成的 client | 写 `api/<路径...>/api.ts` handler |
| 注册处 | `web.config.ts`（可选覆盖，扫描为真源） | 目录存在即注册（无需清单） |

历史布局下两侧分居 `web/src/<模块>/` 与 `api/src/<模块>/`——**同一个名字、两个目录**，
是布局迁移时最容易对不上的地方。

#### manifest.yaml 与 solution.yaml：两种身份，别混淆

工程里会出现两个名字里带 "manifest" 的文件，用途**完全不同**，混用会出构建/运行期怪问题：

| 文件 | 层级 | 身份 | 谁读它 | 写什么 |
|---|---|---|---|---|
| `src/<模块>/api/manifest.yaml` | **模块级**（每个后端模块一份） | oj **原生七键**清单（`name`/`desc`/`version`/`tables`/…） | **oj 运行时**——按 `manifest.yaml` 枚举发现并校验 api 后端模块 | 模块名、版本、表清单（与 `schema.yaml` 双向一致，§1.5） |
| `solution.yaml`（`src/<模块>/` 或工程根） | **方案级**（整个方案一份） | 方案包契约（身份 / 路由 / api 段 / web 段 / 权限 / …） | **`ojm build --bundle`**——打包入口与契约校验 | 方案名、版本、`api` 段（模块+前缀+tables+deps+anonymous）、`web` 段（entry；`css` 手填已废弃 0.2.82——css 真源 = 安装器扫描包内版本目录顶层 `*.css` 自动登记，见 §11.1）、`routes`、`health` |

关键区别与红线：

- **模块级 `manifest.yaml` 是 oj 发现 api 后端的唯一真源**：`ojm dev/build` 递归扫描
  `src/<模块>/api/manifest.yaml` 认领后端模块；oj 启动也用它做强校验（`name ==` 目录名、版本同源）。
  它**只能有 oj 原生七键**，写任何方案级字段（`routes` / `permissions` / …）都会被拒启。
- **方案级契约以前也叫 `manifest.yaml`（工程根）**，但它会和上面的「oj 按 `manifest.yaml` 枚举 api 模块」
  撞名：**工程根再放一份 `manifest.yaml` 当 bundle 契约，会被 oj 的搜索枚举误当成 api 模块**，污染后端发现。
  所以解决方案统一改名为 **`solution.yaml`**，`ojm build --bundle` 优先认它（`manifest.yaml` 仅作旧方案回退）——
  **后端按 `manifest.yaml` 枚举 api、打包按 `solution.yaml` 取契约**，两条枚举互不干扰。
  **位置**：单模块方案推荐放 `src/<模块>/solution.yaml`（契约与所打包模块同位）；`ojm build --bundle`
  也兼容工程根 `solution.yaml`，以及两处的 `manifest.yaml` 回退。**模块级契约只认 `src/<模块>/` 根下、
  绝不进 `<模块>/api/`**——否则照样会和 oj 的 api 枚举撞车。
- 进包后文件名固定回到 `manifest.yaml`（安装侧只认这个名字）：`ojm build --bundle` 把工程根或
  `src/<模块>/` 下的 `solution.yaml`（或旧 `manifest.yaml`）拷贝进 tgz 内的 `<name>-<version>/manifest.yaml`，安装器/市场仍按老名字消费。

> 一句话：**`manifest.yaml` 是给 oj 认模块用的（模块级、七键、oj 枚举）；`solution.yaml` 是给 `ojm build --bundle`
> 打包用的（方案级、工程根）。两者文件名不同、层级不同、读者不同，别写错层。**

### 1.3 后端路由 = 目录镜像

```
src/<模块>/api/<路径...>/api.ts   →   /api/<模块>/<路径...>
```

`src/app/api/web/hello/api.ts` → `GET|POST /api/web/hello`。

注意中间的 `api` 是**布局分隔符，不是路由段**（`src/app/api/web/hello` ↔ `/api/web/hello`，
不是 `/api/web/api/hello`）——`ojm` 的契约扫描按「模块的 api 侧目录」逐模块进行，
不会把 `src` 整棵当扫描根（历史布局同理：`api/src/web/hello/api.ts`）。

`api.ts` 默认导出一个对象，**方法名就是 HTTP 方法名**：
`get/post/put/patch/del`（注意是 `del`，**不是 `delete`**——写成 `delete` 返回 405）。

### 1.4 重启边界（最容易卡住新人的一点）

| 改动 | 生效方式 |
|---|---|
| 已有 `api/**/api.ts` 的**文件内容** | 保存即热更 |
| **新增/删除**后端模块目录（`src/<模块>/api`） | **必须重启 `ojm dev`** |
| 改 `schema.yaml` / `migrations/` / `config.yaml` | **必须重启** |
| 前端 `src/<模块>/web/**` | 模块重建 + 浏览器自动刷新 |

### 1.5 建一张新表：三个文件，缺一不可

新手最容易在这里少写文件——**加表不是只写 `schema.yaml`**。给一个模块加表要动三处：

| 文件 | 角色 | 规矩 |
|---|---|---|
| `src/<模块>/api/migrations/{seq:04}__{desc}.sql` | **DDL 的真正定义（实际 SQL）** | **DDL 只能写在 migrations 里**。序号连续且唯一，`CREATE TABLE IF NOT EXISTS` |
| `src/<模块>/api/schema.yaml` | 声明式表结构（供归属图与列白名单使用） | 列名、null 性、默认值要与 migration **逐字段一致** |
| `src/<模块>/api/manifest.yaml` | `tables: [表名]` | **与 `schema.yaml` 双向一致**（约定），只写一边启动即失败 |

> 少了 migration → 表根本建不出来；少了 `schema.yaml` / `manifest.tables`
> → 启动归属校验失败，且任何经 `db.table("<表名>")` 访问该表的代码都会被 oj 的 DB 构造器以
> `unknown table` 拒绝（2026-10-19 演练实踩：仅由迁移建表、未声明的 `sys_rate_window` /
> `sys_login_throttle` 导致登录恒 500）；两边列定义漂移 → reconcile 报差异（`oj schema diff` 可见）。

### 1.6 迁移与 seed 的应用时机

| 文件 | 何时生效 |
|---|---|
| `migrations/*.sql` | 启动（dev `migrate_on_start: auto`）；release 默认 `verify`，账本落后则**拒绝启动** |
| `seed.sql` / `seed.<方言>.sql` | **每次启动都重放**——方言件（`.sqlite` / `.mysql` / `.pg`）存在即胜出、`seed.sql` 兜底、绝不双跑（oj ≥ 0.1.121）；必须幂等；**安装期重放走 `oj migrate --with-seed`（oj ≥ 0.1.125，见下）** |
| `schema.yaml` | 声明；加可空列 / 加表 reconcile 能收敛，但**改类型与改名必须走 migrations**；`oj migrate` 单模块路径会用 reconcile 把「账本已应用但表缺失」的表按声明重建（列序规范化，非迁移 DDL 原文）——**drop 表重跑 migrate ≠ 重放迁移，数据重建须 seed** |

> `seed.sql` 按 `;` 朴素切分，**注释里不许出现分号字面量**，否则语法错。

> **方言 seed 放好即生效（oj ≥ 0.1.121，已是 `ojm` 最低版本门禁）**：方言件按模块存放
> （`src/app/api/<模块>/seed.mysql.sql` / `seed.pg.sql`，与基础件同表同条数），启动时按当前库
> 方言自动选——方言件胜出、`seed.sql` 兜底、**绝不双跑**；成功日志打 `file=` / `dialect=`，
> 模块只有别的方言件或文件名拼错（如 `seed.postgres.sql`）会 warn，`oj check` 的 seed 检查会报错。
> 更早的 oj 只认字面 `seed.sql`（会把 sqlite 写法原样下发 mysql/pg → 1064），已低于门禁，
> `ojm vendor` / `ojm info` 会直接拒绝。工程根**不再**有方言 seed 副本（历史上那份只含部分
> 设置、且 mysql 侧裸写 `key`，已删除）。

> **安装期 seed 重放：`oj migrate --with-seed`（oj ≥ 0.1.125，2026-11-07 drill3 实机验证）**。
> 冷启动才灌 seed 的缺口补齐：迁移全部成功后对同一批模块同批重放各自 `seed.sql`，严格
> migrate→seed、同一目标库连接；`--module` 定向过滤同样生效。要点（api-manual §10 为准）：
> - **ojm preview/release 站点上 `-d` 指 `dist/api`**（release 锁聚合树）；`-d dist` 会把
>   `dist/web` 资产目录当模块扫，报 `module 'web' missing manifest.yaml`（0.1.125 实测）。
> - **幂等、可安全重试**：重复执行行数不翻倍；修复 seed.sql 后重跑即可。
> - **fail-closed 门禁**：只放行幂等 INSERT（`INSERT OR IGNORE` / `INSERT IGNORE` /
>   `ON CONFLICT DO NOTHING` 等），DDL / UPDATE / DELETE / REPLACE / 事务控制等语句头
>   整轮拒绝（执行前全量预扫、零副作用）、exit 非 0 且 stderr 前置诊断。
> - **ojm 安装器接线现状**：`ojm install` 的迁移命令暂未传 `--with-seed`（上游交付边界），
>   装完带 seed 的方案后数据面仍空——验收/演练时显式补跑一条：
>   `oj migrate --with-seed -c config.yaml -d dist/api <module>-<version>`（无需重启）。
>   schema reconcile 保证目标表存在（见上表 `schema.yaml` 行），seed 落库即 API/页面可见。

> **框架自带 `_platform` 模块的迁移已压平为单条基线**（`0001__baseline.sql` 及
> `.mysql.sql` / `.pg.sql` 两个方言版）：新工程按基线一次建表，不再有 0002…0018 的增量链。
> 老开发库的迁移账本里记着旧序号，**基线不会被重放**——若库结构落后（例如缺新列），
> 直接删 `api/db.sqlite` 重启即可（dev 自动重跑迁移 + seed），本项目**不提供兼容 shim**。
> 基线必须三方言同步：只写 sqlite 版会让同一模块在 mysql/pg 部署上建表失败。

### 1.7 handler 五红线（oj 运行时实测钉出，2026-10-16 RBAC 阶段；2026-12-14 补路由入口引用守卫）

以下五条都是真机冒烟（`ojm init` + `ojm dev`/`build`）或上游结构检查实测钉出的 oj 行为，
**dev 模式体感正常、一到构建/并发就炸**——vitest 直引 service 的测试结构性覆盖不到，
提交前必查。逐条展开：

1. **未捕获异常恒 500，不读 `err.status`。** handler 抛出任何异常，oj 运行时一律回
   `{"code":500,"msg":"Error: ..."}`——你在 service 层精心设计的 401/403/409 全被抹平。
   **红线**：handler 业务体必须收口成 `json.fail(status, msg, extra?)`；模板统一约定
   `_platform/_shared/respond.ts` 的 `respond(fn)`——service 抛 `Error & {status?, ...extra}`，
   handler 写 `await respond(async () => { ...; return data; })` 即自动映射
   （extra = error 的 own 可枚举属性除去 `status`/`message`，进信封 `data`）。
2. **跨模块引用优先用 `#` 别名；相对 import 按「目录」解析，不是按文件层级。**
   路由加载器以**含 `api.ts` 的目录**为基准解析相对路径——多写一层 `../` 在 dev 日志里
   是 route error（模块像没注册），vitest 直引 service 永远发现不了。新代码一律用 §1.8
   的别名（与嵌套深度无关）；存量相对 import 的正确深度（module-root 布局，基准 = 含
   `api.ts` 的目录）：

   | 文件位置 | 到 `_platform/_shared` 的写法 |
   |---|---|
   | `src/app/api/system/<x>/api.ts` | `../../_platform/_shared/...` |
   | `src/app/api/system/<x>/<y>/api.ts` | `../../../_platform/_shared/...` |
   | `src/app/api/auth/<z>/api.ts` | `../../_platform/_shared/...` |
   | `src/app/api/_platform/<x>/api.ts` | `../_shared/...` |
   | `src/app/api/_platform/<x>/<y>/api.ts` | `../../_shared/...` |

   > 历史布局把 `src/<m>/api` 换成 `api/src/<m>` 后同构，深度不变；内置模块收进
   > `src/app/api/<m>` 后比原 `src/<m>/api` **少一层**（上表已按新布局校准）。
3. **模块级可变状态的请求作用域要分层看（2026-11-30 修订）。** oj **每请求重建 handler
   模块实例**（实测：handler 里的模块级计数器连打三次恒为初值），所以 handler 里的
   `let` / `Map` / `Set` 是**单请求作用域**。但你 `import` 的
   `api/**/_shared/service/**` 在 isolate 内是 **ESM 单例、跨请求常驻**——它是多请求的
   「共享代理」，模块级 `WeakMap<http>` 缓存会把 A 用户的身份/权限带给 B 用户（实测
   wiz-pm 0.6.168：superadmin 打开方案市场后所有菜单权限丢失）。
   - **service 层禁止模块级可变状态**（`Map/WeakMap/WeakSet`、可变 `let`、会被写入的
     `Set`）；只读常量集 `const X = new Set([...])` 合法。
   - 判权直接复用平台 `_platform/_shared/service/infra/access` 出口，不要在方案里自带
     第二套缓存；请求内临时值以**每请求新建的 `http.user`** 为 key，不能用 `http` 全局。
   - 需要跨请求的状态（限速、节流、去重窗口、判权缓存）**必须落库**或走 oj 持久面。
     模板先例：迁移 `0009__sys_throttle`（`sys_login_throttle` 连败节流 +
     `sys_rate_window` 滑动窗口，三方言）。别想着「先内存后 Redis」——内存方案在 oj 下
     连单实例都跑不对。
   - `ojm build` / `ojm market publish --real` 会做静态预警（warn 模式；
     `OJM_MODULE_STATE_STRICT=1` 收紧为 fail-fast）。自查步骤、修复代码与发布包处置
     见同目录 `solution-selfcheck.md`。
4. **`oj build` 的 introspect 在无运行时配置的空沙箱里评估模块。** 构建期会加载
   handler 模块提取 `.schema`，此时 `jwt` / `axis` 等运行时全局**不存在**——模块级
   任何触碰运行时全局的语句（`createSession()`、`axis("ldap")`、`bcrypt.xxx`）
   直接炸构建：`introspect api.ts: Error: jwt not configured`。**红线**：handler 模块
   顶部只许 import 与纯常量声明；一切运行时全局的取用移进 handler 函数体内按需执行
   （无状态构造是纯闭包，每请求新建零成本）。
5. **路由入口 `api.ts` 不可被 import（oj ≥0.1.159 结构检查）。** `api.ts` 是路由表（`routes.js`）
   的聚合单元，被其它模块文件 import 会把 `.route` 声明与 handler 表拖进普通模块——
   `oj build` / `oj build --check` 直接报「api.ts 不可被 import」（相对路径、`#/<模块>/…`、`#…`、`?query`/`#frag`
   后缀均拦；npm 裸包 `pkg/api` 不受此限）。**红线**：共享逻辑下沉至
   `src/<模块>/api/_shared/*.ts`（经 `#/<模块>/_shared/x` 或 `#_shared/x` 引用），路由入口只导出
   handler。`ojm api --check` 已前置拦截（`api-import-forbidden`），不必等 `oj build` 才暴露。

> **oj 0.1.159+ 平台新能力索引**（随 0.2.1 `bin/devkit` 分发，细节查同目录 `oj-api-dev/`）：
> 向量检索 `vector.*`（REQ-HNSW）、后台池化任务 `manifest.yaml` `jobs:` + `jobs.*`（CQ-01）、
> 外部数据源解析 `sql.parse`（duckdb + `sourcesRecursive`，PARSE）、元数据直查 `db.describe()`（A4）、
> 预测取消 `predict.cancel`。附录 5 项上游缺口已由 oj 0.1.159 闭环，ojm 侧随 devkit 同步。

### 1.8 `#` 别名与 TS 投影（`tsconfig.paths.json`）

oj 的 `#` 导入与目录深度无关（后端解析规则见 `oj-api-dev` 手册「导入解析」）：

| 写法 | 锚点 | module-root 下实际位置 |
|---|---|---|
| `#x` | **本模块根** | `src/<本模块>/api/x` |
| `#/<模块名>/x` | **目标模块根** | `src/<模块名>/api/x` |

- 模板后端一律写跨模块别名（如 `import { respond } from "#/_platform/_shared/respond"`），
  不再数 `../`；目录搬动不用改引用。
- 运行期由 oj loader 解析；编辑器与 `tsc` 靠两份**静态投影**：
  - `tsconfig.paths.json`：`ojm init` 生成，`ojm build` / `ojm dev` 按
    `src/*/api/manifest.yaml` **现场重写**（模块增删自动跟随，**勿手改**）。
  - `types/oj-modules.d.ts`：非模块文件的 `declare module "#*"`，兜底那些静态定位不到的
    `#` 导入（降级 `any`，而不是 TS2307 一片红）。
- `tsconfig.paths.json` 每条规则的替换值只允许一个 `*`（`./src/*/api/*` 会被 TS5062 拒掉），
  所以按模块逐条枚举：`"#/<名>/*": ["./src/<名>/api/*"]`。`#x`（本模块根）每个模块各不相同、
  无法枚举，由上面的 ambient 兜底；想要真实类型就写 `#/<本模块名>/x`，它命中同一条 paths。
- **跨模块别名需在 `manifest.yaml` 的 `deps` 里声明依赖**，缺目标模块则 `oj build` 在构建期
  直接报错（与表归属校验同一套归属图）；模块名写错的别名同样在构建期被拦下。
- `#` 与 Node `package.json#imports` 共用命名空间：工程里若出现 `#` 开头的 imports 键，
  `oj build` 直接失败（避免两套解析器分叉）。

### 1.9 内置模块自治契约（build 门禁）

**`src/app/`（框架内置页面与后端）和 `src/oj-market/` 是上游自治的，下游不许改。**
`ojm build`（含 `--bundle`）与 `ojm market publish --real` 在任何产物写入前，把这两个目录
逐文件与**当前 cli 包内模板**比对（上游模板即基线；比较前行尾归一，git autocrlf 不误报）：

| 漂移 | 判定 |
| --- | --- |
| 改了内容 | `modified` — 拦 |
| 删了白名单文件 | `missing` — 拦 |
| 目录里多出文件 | `extra` — 拦 |

被拦时构建直接失败、**零产物**，报错点名全部差异文件，并给出唯一正路：

- 功能需求/缺陷 → **提交上游 issue**，等新版本下发；
- 确认放弃本地修改 → `ojm init --yes` 恢复上游版本（见下）。

没有绕过开关。这不是安全边界——删掉 `src/.ojm-builtin.json`（门禁开关）会整体退回旧行为，
但没人替你兜底升级时的功能漂移；`enabled: false` 是下线某个自带能力的正确姿势（不是删目录）。

**`ojm init --yes`（恢复/升级模式）**：日常重跑 init 永不覆盖（框架自治声明文件除外，
见 §1.1/§10.1）；`--yes` 额外把 `src/app`、
`src/oj-market` 恢复成当前 CLI 携带的上游版本（覆盖白名单文件、删除目录内多出文件、重写
`.ojm-builtin.json` 为上游名单）。**会丢弃这两个目录里的本地修改，执行前先备份**；下游自定义
模块（`src/<你的模块>/`）与工程配置（config.yaml / web.config.ts / package.json 等）不受影响。

**CLI 升级后必须先同步**：新版 CLI 的模板就是新基线，旧版默认模块（即使一行没改）与新模板
不一致即被拦——升级 cli 后先跑一次 `ojm init --yes` 再 build。dev 不拦，本地随便试验；
发布产物必须过门禁。

---

## §2 写前端模块

### 2.1 目录

```
src/<模块名>/web/
├── entry.ts          # 元数据唯一来源（没有 package.json / meta.json）
├── pages/            # 页面组件（按需）
├── locales/          # zh-CN.json / en-US.json（按需）
└── __client/         # ojm api 生成物（勿手改）
```

### 2.2 两件事：建档 + （可选）登记

1. **有文件**：`src/<模块>/web/entry.ts` 默认导出 `defineModule({...})`；
2. **登记**：`web.config.ts` 的 `modules` 数组加一项——module-root 布局里这份清单退化为
   **可选覆盖**：`ojm build/dev` 以扫描 `src/*/web/entry.ts` 为真源（字典序），登记项按声明
   顺序排前、其余按扫描顺序追加，**忘登记不会漏构建**；登记了不存在的前端入口才报错。
   要「不构建某个模块」得显式写 `enabled: false`（注释掉无效——扫描仍会捡到它）。

> 历史布局（`web/src/<模块>/`）没有扫描，登记是**必需**的。模板真出过这个 bug：模块文件都在，
> 就是忘了登记，结果模块安静地没加载、按钮安静地灰着，**全程没有一个报错**。

**建档顺序很重要**（有接口的模块）：先写 handler 的 `.schema` → 跑 `oj openapi` + `ojm api` → 再写 `entry.ts`。
生成前 `import { createXxxClient } from "./__client"` 必然 ts 报红，
那不是你写错了，是产物还没生成。完整流水线见 §3.4。

```ts
// web.config.ts
export default {
	baseUrl: "", // 模块产物 URL 前缀（可填 CDN 绝对域）；与站点部署位置无关
	// siteBase: "/oj", // 站点挂在 https://host/oj/ 下时才需要（默认根路径），见 §13 的路径空间一节
	modules: [
		// 框架内置页面聚合为一个**多根模块**（/home /login /personal-center
		// /notification /system）：一个 entry 多个根，各根按 handle.order 排菜单。
		// 缺 /home 会让登录回跳 / 点 logo 落错误边界；缺 /login 则登出无路由可跳。
		{ name: "app", entry: "src/app/web/entry.ts", enabled: true },
		{ name: "books", entry: "src/books/web/entry.ts", enabled: true },
	],
	// 多根聚合模块的 client 归属（生成物落 src/app/web/<api 前缀>/__client）：
	// clientOwners: { home: "app", "personal-center": "app", notification: "app", system: "app" },
};
```

**清单先后顺序 = 接管优先级**（§4.2）。

### 2.3 entry.ts 形状

```ts
import { BookOutlined } from "@ant-design/icons";
import { defineModule } from "@oj-module/runtime";
import { createElement, lazy } from "react";

import { createBooksClient } from "./__client";

const Books = lazy(() => import("./pages/index"));

export default defineModule({
	name: "books",
	description: "图书管理",
	version: "0.1.0",
	peerRuntime: ">=0.1.0",        // 声明兼容的宿主 runtime 版本
	routes: [
		{
			path: "/books",
			handle: {
				layout: "container",       // ⚠️ 布局级路由必填（见 §5.1）
				order: 5,                  // 菜单排序（≥0 主区升序；<0 入侧边栏底部固定区）
				title: "books:menu.books", // 命名空间语法 "<模块名>:<key>"
				icon: createElement(BookOutlined),
			},
			children: [
				{
					index: true,
					Component: Books,
					handle: { title: "books:menu.books", keepAlive: true },
				},
			],
		},
	],
	i18n: {
		"zh-CN": () => import("./locales/zh-CN.json"),
		"en-US": () => import("./locales/en-US.json"),
	},
	lifecycle: {
		async onInit(ctx) {
			createBooksClient(ctx);   // 构造即完成对接（连通），见 §3.4
		},
	},
});
```

`defineModule` 字段：`name`（= 目录名）、`description`、`version`、
`peerRuntime`、`routes`、`i18n?`、`lifecycle?`。

> 页面组件用**静态 import 或 `lazy()` 都行**：模板自带模块（`src/app/web/home/entry.ts` 等）
> 用静态 import，多页面模块可对非首屏页面用 `lazy(() => import("./pages/x"))` 做代码分割。
> 单个页面就用静态 import，少一层间接。

### 2.4 路由 handle 字段（RouteMeta）

| 字段 | 说明 |
|---|---|
| `layout` | `"container"`（完整壳）\| `"parent"`（嵌套父级）\| `"fullscreen"`（全屏）\| `"none"`（默认，裸渲染）\| 自定义名（§5） |
| `order` | 菜单排序值（双段序轴）：`≥0` 主菜单区升序；`<0` 底部固定区（pin 在侧边栏底部，区内仍按 order 升序）；未声明按登记下标兜底；同 order 按根 path 字母序 |
| `title` | 菜单标题，用 `"<模块名>:menu.<key>"` |
| `icon` | `createElement(XxxOutlined)` |
| `keepAlive` | 页面缓存（多 tab 开启时有效；与 layout 解绑；相对/绝对声明均可，key 取路由绝对路径） |
| `hideInMenu` | 不在菜单显示 |
| `roles` / `permissions` | 路由级权限（页面级 / 按钮级）；可绑定的角色/权限点目录由方案契约声明供给（§11.5） |
| `iframeLink` | 内嵌 iframe 的外链地址 |

> 另有**模块级** `config.requiredRoles` / `config.requiredPermissions`——它在路由
> **注入之前**就筛掉（模块级权限在路由注入前过滤），与上面的路由级 `roles` / `permissions` 不是一回事。

### 2.5 无页面模块

只接管框架功能、没有页面的模块（如通知）：`routes: []`，甚至整个 `lifecycle` 都可省略。

### 2.6 前端模块能 import 什么

**只有三类来源**：

1. `@oj-module/runtime`（含 `/contract`、`/contract/errors` 子路径）；
2. 共享依赖（写法上都是裸说明符 import，见下表的两个档位）；
3. 自身相对路径。

框架内部的 `#src/*` 在构建期被拦。

共享依赖按**谁出这份 JS** 分两档。两档写法一样，体积责任与失败形态完全不同——
把它们混为一谈，是「白屏」和「产物莫名变大一倍」的最常见来源：

| 档位 | 谁提供 | importmap 有键 | 典型包 |
| --- | --- | --- | --- |
| **宿主共享（单例）** | `shell-dist` 预构建资产 | 有 | `react` / `react-dom` / `react-router` / `antd`（含 `locale/*`）/ `@ant-design/icons` / `@ant-design/pro-components` / `i18next` / `react-i18next` / `zustand` / `dayjs` / `motion` / `@dnd-kit/*` / `keepalive-for-react` / `simplebar-react` / `nprogress` / `react-countup` / `ahooks` / `ky` / `clsx` / `tailwind-merge` / `pinyin-pro` |
| **模块自打包** | 模块自己的产物 | **无** | `echarts` 家族、`vditor`、`@plane/editor` |

- 第一档由宿主提供**单例**：模块工程**不得**打包自己的副本（多副本 = 双 store / 双 antd
  context 树），只在 `devDependencies` 里对齐版本供 `tsc` 用。
- 第二档宿主**不提供**：模块必须自带，体积记在模块产物上。依赖同样放 `devDependencies`
  （构建期能解析即可），但要自己控体积——见下面两节。

判定口径：`packages/cli/src/shared-deps.ts` 里带 `bundle: true` 的条目就是第二档。
版本矩阵查 `pnpm exec ojm info`（宿主 `versions.json`，两档都在里面，故它只回答「钉哪个版本」，
不回答「谁提供 JS」）。

#### vditor（Markdown 编辑器，模块自打包）

写法：`import Vditor from "vditor"` + `import "vditor/dist/index.css"`。

但这两个说明符**没有 importmap 键**——宿主不预构建 `/assets/vditor.js`，构建时整份打进
模块产物 `entry.js`（gzip ≈ 700 KiB）。由此有两条推论：

- 动态导入**不能**省这笔体积：模块产物是单文件（`codeSplitting: false`），
  `import("vditor")` 会被内联回同一个文件。要把它从首屏摘掉，只能把编辑器页拆成独立模块/方案。
- 运行期还要按需加载 lute / i18n / 图标 / 主题 CSS（默认走第三方 CDN，宿主 CSP 通常不放行）。
  这部分**不随产物分发**，由模块自行处理（自注入或指向宿主可服务的同源路径）；
  直接 `import "vditor/dist/..."` 其它深路径会命中前缀 external 但无 importmap 键，构建期报错。

#### echarts（图表，模块自打包 + 必须按需注册）

`echarts` / `echarts/charts` / `echarts/features.js` / `echarts-for-react` 同属第二档。
**默认写法会把整包打进去**：`import ReactECharts from "echarts-for-react"` 内部是
`import * as echarts from "echarts"`（index 全量），全部图表类型 + 组件 + 渲染器一起进
`entry.js`。脚手架实测：单文件 1,697,666 B 里 echarts 918 KB + zrender 221 KB，占 **87%**，
而首页只画折线/柱状/饼图三种。

按需注册写法（脚手架 `src/app/web/home/pages/components/echarts-setup.ts` 可整段照抄）：

```ts
// echarts-setup.ts —— 注册清单集中一处，新增图表类型只改这里
import { BarChart, LineChart, PieChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";

echarts.use([
  BarChart, LineChart, PieChart,
  GridComponent, LegendComponent, TooltipComponent,
  CanvasRenderer,
]);
export { echarts };
```

```tsx
import ReactEChartsCore from "echarts-for-react/esm/core";
import { echarts } from "./echarts-setup";

// 组件里渲染：把按需注册过的实例传进去（不传就走整包默认实例）
return <ReactEChartsCore echarts={echarts} option={option} opts={{ height: 320, width: "auto" }} />;
```

同一份页面实测：`entry.js` 1,697,666 → **918,319 B（−45.9%）**。

⚠️ 按需注册最容易踩的坑是**静默空白**：少 `use()` 一个图表类型或组件（例如柱状图漏了
`GridComponent`、图例漏了 `LegendComponent`），echarts 不抛错、只是画不出来。新增图时
先补注册清单，再用真页面看一眼。

### 2.7 共享依赖钉版（快照，以 `ojm info` 为准）

版本矩阵的真源是宿主 `versions.json`（`pnpm exec ojm info` 直接打印）。下表是撰写时的快照，
升级 cli 后会变——**别抄表格当真相**；`档位` 列才是长期有效的信息。

| 包 | 钉版 | 档位 |
| --- | --- | --- |
| `react` / `react-dom` | 19.2.8 | 宿主 |
| `react-router` | 7.18.2 | 宿主 |
| `@tanstack/react-query` | 5.102.8 | 宿主 |
| `antd` | 6.6.1 | 宿主 |
| `@ant-design/icons` | 6.3.2 | 宿主 |
| `@ant-design/pro-components` | 3.1.12-0 | 宿主 |
| `i18next` / `react-i18next` | 26.4.0 / 17.0.12 | 宿主 |
| `zustand` | 5.0.15 | 宿主 |
| `dayjs` | 1.11.23 | 宿主 |
| `echarts` / `echarts-for-react` | 6.1.0 / 3.0.6 | **自打包** |
| `motion` | 12.43.0 | 宿主 |
| `@dnd-kit/core` | 6.3.1 | 宿主 |
| `keepalive-for-react` | 5.0.11 | 宿主 |
| `simplebar-react` | 3.3.2 | 宿主 |
| `nprogress` | 0.2.0 | 宿主 |
| `react-countup` | 6.5.3 | 宿主 |
| `ahooks` | 3.9.7 | 宿主 |
| `ky` | 2.0.2 | 宿主 |
| `clsx` / `tailwind-merge` | 2.1.1 / 3.6.0 | 宿主 |
| `pinyin-pro` | 3.29.3 | 宿主 |
| `vditor` | 4.0.0 | **自打包** |

框架包版本：`@oj-module/runtime` / `@oj-module/cli` 为 **双包 lockstep**（当前 `0.2.214`，
以 `packages/*/package.json` 或 `ojm info` 为准——本表是撰写时快照）；
`@plane/kit` / `@plane/editor` 是独立版本线（当前 `0.1.20`，随宿主 importmap 提供，
不参与 lockstep）。`oj` 二进制最低版本门禁 `MIN_OJ_VERSION = 0.2.10`（真源
`packages/cli/src/vendor.ts`，ojm 只与最新 oj 组合、不做兼容分支）——0.2.9 的
`module_roots` dev 分支丢失 `ModuleIndex` 导致冷启动种子静默零重放，故不可回升；
`--module-root`（`src/<name>/{api,web}` 布局的源码树根，与 `-d/--api-path` **互斥**）
自 oj 0.1.85 起提供；契约流水线另要求 oj ≥ 0.1.73：平级 `.response` 出参声明位自
v0.1.72 起、`oj openapi` 的 `del`→`delete` 操作键归一自 v0.1.73 起（低版本 oj 生成
`openapi.json` 会丢出参类型或产出非法 `"del"` 键，`ojm api --check` 必漂移）。

> **`@oj-module/runtime` 到底导出哪些东西？** 权威清单随包发布在
> `node_modules/@oj-module/runtime/dist/index.d.ts`——直接 Read 它，或在编辑器里
> 对 `from "@oj-module/runtime"` 用「跳转到定义 / 自动补全」。**别靠猜**：
> `BasicContent` / `BasicTable` / `AccessControl` / `useAuthStore` / `useUserStore` /
> `usePreferences` / `useTabsStore` 都在里面（详见 §6.3）。猜不到的常见后果是白白退回 antd 原生
> `Table` 重新造轮子。

---

### 2.8 模块如何获取用户/角色等信息（读与写的边界）

模块常要读当前用户、角色、权限，甚至写改密/改角色。**正确姿势是走框架的「公共出口 + 契约客户端」，而不是 import 框架源码**——后者会把 runtime 内部实现打进模块 bundle，造成编译夹带、双份 store / 双 React、版本不一致。本节讲清楚边界与红线。

**读（用户/角色/权限）→ 用 `@oj-module/runtime` 导出的公共 hook/store**

这些是框架写入的同一份 zustand 单例，模块订阅即拿到实时状态，无需自己再拉一份：

- `useUserStore`：当前用户画像（`username` / `roles` / `permissions` / `email` …）；
- `useAuthStore`：`token`、登录/登出（`login` / `logout`）；
- `useAccess` + `AccessControl` 组件：基于 `roles` / `permissions` 的按钮/菜单门禁，别自己拿 `roles` 数组手算；
- 其它：`usePreferences`、`useTabsStore`、`useSlotNodes`（§5.5）等。
- 完整导出清单（含 `fetchUserInfosByIDs` 等批量 API、组件、工具与红线）见同目录的
  `runtime-api-reference.md` 专题。

```ts
import { useUserStore, useAccess, AccessControl } from "@oj-module/runtime";

const roles = useUserStore(s => s.roles);
// 或按权限门禁：<AccessControl permission="system:users:read"><Button>用户管理</Button></AccessControl>
```

**写（改密/改角色/改设置）→ 走契约 API client，不碰框架内部**

- 框架已把 `auth/*`、`system/*`、`web/*` 等端点经 OpenAPI 契约定义，并从 `@oj-module/runtime` 导出类型化 fetch（如 `api/rbac` 的 `fetchChangePassword`、`fetchRbacUpdateUserRoles`，`api/user` 的 `fetchUserInfo`）。要调框架内置写接口，直接复用这些导出。**但更推荐模块 own 自己的契约**：在**自己模块的 handler 动词**上写 `.schema`，跑 `oj openapi` + `ojm api` 生成 `src/<模块>/web/__client/index.ts`，模块经自己的 client 调框架端点——接口由契约（versioned OpenAPI）对齐，而非把框架源文件打进来。
- 底层都走同一个 `request` 单例 + 契约 URL；模块侧请求被 `defineModule` 的 `ctx` 收敛到登记过的 `apiPrefix`，越界 / `../` 穿越 / 逐请求 prefix 覆盖均被拒（请求边界见 §2.6 + `tests/runtime/scoped-request.test.ts`）。

**场景：模块记录自己的操作日志（写端）**

解决方案模块经常要审计自身的关键写操作（建单、改配置、删资源…）。**正确姿势：调 runtime 导出的 `fetchRbacOplogPost`，绝不在模块里 import 框架 `#src/audit` 的 `recordOp`**（那是框架内部，违反 §2.6 红线，且模块 bundle 会被夹带框架实现）。

```ts
import { fetchRbacOplogPost } from "@oj-module/runtime";

// 在模块自己的写操作成功后调用；module 取本模块名（defineModule 的 name），
// 用于后端按模块收敛查询与隔离；detail 脱敏红线：不得含口令 / 密钥 / token。
await fetchRbacOplogPost({
	action: "order.create",
	module: "order",              // 本模块名，非 "framework"
	target: String(orderId),
	detail: { sku, qty },
});
```

- 后端 `POST /api/system/oplog` 由框架提供，登录态即可写入（审计面向当前用户，非仅管理员）；`user_id` / `username` 由请求上下文自动落库，调用方无需传。
- 读取走 `fetchRbacOplog`（管理面 `system/oplog` 页，admin 可见）；模块自身只写不读自己的审计流。
- `module` 是隔离锚点：跨模块写别家审计流必须由后端按 `module` 收敛，前端传错模块名不会污染他模块数据。

**为什么不会「版本不一致」**

宿主（cli 内置 `shell-dist`）把 `react` / `antd` / `runtime` 等共享依赖预打包、经 importmap 提供**单例**——宿主与所有模块命中同一份实例。所以模块的 `useUserStore` 和框架的是**同一个 store**，antd `ConfigProvider` 也只有一个：不会出现两份 React / 两份 store 状态不同步。共享依赖版本以 `catalog:` 单一真相钉死（见 §2.7），模块只在 `devDependencies` 对齐版本供 `tsc` 用。

**红线**

- **绝不 `import … from "#src/*"`**：构建期直接拦（§2.6）。模块只 import 三类（§2.6）。
- **`@oj-module/runtime` 的出口是冻结契约**：有 `tests/runtime/runtime-exports.test.ts` 守护，加/删导出即红，属破坏性变更。要用的东西若在出口里没有，**提需求让它进公共出口**，别改成 import 框架内部——否则一发版就碎。
- 需要框架没暴露的能力（如接管某内置功能），走 §4 的 provider 接管，而非源码 import。

## §3 契约与代码生成

### 3.1 一句话

新版「契约代码生成」的**唯一权威源是 `oj` handler 上的 `.schema`（入参）+ `.response`（出参）**，
不再有 `contract.ts` / `defineApi`（旧 DSL + zod 翻译层已退役删除）。开发者在 handler 上手写
`.schema`（JSON Schema 严格子集）与平级 `.response`（`json.ok(data)` 的 data 载荷），
`oj v0.1.73+` 的 `oj openapi` 运行期内省并产出 `openapi.json`（OpenAPI 3.1，落工程根）；
`ojm api` 消费它生成前端 `__client`。整条链路：

```
oj handler .schema（入参，手写）+ .response（出参，平级）——唯一权威源
        │  oj 内省（含组级 .schema / .response 继承合并）
        ▼
oj openapi -c config.yaml --module-root src -b /api -o openapi.json   →  OpenAPI 3.1
        │
        ▼
ojm api   →  irFromOpenapi  →  emitZodFromJsonSchema / emitClient
        │
        ▼
src/<模块>/web/__client/{index.ts, api.schemas.ts}（+ stub / mock）
```

`openapi.json` 即权威文档源，`ojm api --docs` 直接聚合它渲染文档站。`.schema` / `.response`
写法、与 zod 表达力对照等后端侧细节见 `oj-api-dev` skill 的手册（`ojm init` 已装机在
`.claude/skills/oj-api-dev/`，随 oj 二进制更新）的「入参与出参契约 `.schema`」章节；
本文只讲它到前端这一侧的对接。

> 版本要求：平级 `.response` 声明位自 **oj v0.1.72** 起支持；`oj openapi` 把 `del` 动词归一为
> `delete` 操作键自 **v0.1.73** 起（含 `del` 端点的工程须 ≥ 0.1.73，否则 `--check` 必漂移）。
> 旧 `.schema.response` 写法继续生效（存量零破坏），新工程一律用平级 `.response`。

> 旧 `contract.ts` / `defineApi` 工程：翻译层已删除，`ojm api` **不再兼容读取** `contract.ts`
> （找不到 `openapi.json` 即报错）。迁移方法见 **§3.10**（本手册自包含迁移指南）。

### 3.2 产物落点（新口径）

| 工程形态 | 权威源 | 产物流向 |
|---|---|---|
| **module-root**（`ojm init` 产物，推荐） | 后端 `src/<模块>/api/**/api.ts` 上的 `.schema` | `src/<模块>/web/__client/{index.ts, api.schemas.ts}`（由 `ojm api` 消费 `openapi.json` 生成）；stub → `src/<模块>/api/<路径>/api.ts`（未实现 handler 时补骨架） |
| **uni-dev**（历史布局） | 后端 `api/src/<模块>/**/api.ts` 上的 `.schema` | `web/src/<模块>/__client/…`；stub → `api/src/<模块>/<路径>/api.ts` |
| 纯前端 | 仅消费他人 `openapi.json` | `__client/` 全部落前端侧，无 stub |

`openapi.json` 是项目级单文件、含全部模块，由 `oj openapi` 产出，ojm 不再自产 `routes.json` /
`openapi.yaml`。

**硬约束**：线上前缀来自模块 `manifest.yaml` 的 `name`（0.1.85 起与目录名脱钩，目录名只用于
定位）——`name: order` 的全部 handler 挂在 `/order` 下，即 `src/order/api/**` → `/order`
（历史布局 `api/src/order/**` 同一条约束）。**约定仍让两者保持一致**：`ojm api` 生成的 client
以目录名作 `MODULE_PREFIX`（跨模块认领护栏的对比基准），只改一边会让 dev 控制台报「正在认领
别人的 client」。与旧 `apiPrefix` 字面相等约束同源，只是不再手写字段。

> 工程里有两个 "web"：前端侧 `src/app/web/web/`，与后端 `src/app/api/web/`（提供 user-info 等内置接口）。
> 豁免清单里的 `"modules": ["web"]` 指的是**后者**。

### 3.3 handler `.schema`（入参）+ `.response`（出参）写法（JSON Schema 子集）

> 旧 `defineApi` / `contract.ts` 已删除。现在契约直接写在 oj handler 的动词上——这是唯一权威源。

每个动词（含嵌套组动词、子目录 handler）挂 `.schema` 放**入参**（三通道，对应旧
`params/query/body`）；**出参**走与 `.schema` 平级的 `.response`（oj v0.1.72+，对应旧
`defineApi` 的 `data`）：

```ts
// src/order/api/list/api.ts（oj v0.1.72+ 写法，.schema / .response 手写，勿由工具生成）
function get() {
	// ...业务逻辑，json.ok(...) / json.fail(...)
}
get.schema = {
	query: {                       // 入参 query（旧 defineApi 的 query）
		type: "object",
		required: ["page"],
		properties: { page: { type: "number", minimum: 1 } },
	},
};
get.response = {                  // 出参 data 载荷（旧 defineApi 的 data），与 .schema 平级
	type: "object",
	properties: { list: { type: "array", items: { type: "object" } }, total: { type: "number" } },
};

export default { get };
```

`.schema` 入参三通道：

| 通道 | 含义 | 对应旧字段 |
|---|---|---|
| `params` | 路径参数（与 route 的 `{id}` 段对应） | `params` |
| `query` | URL query | `query` |
| `body` | JSON 请求体 | `body` |

`.response`（平级）语义与旧 `.schema.response` 完全相同：响应 `data` 载荷（信封
`code/msg/data` 由 oj 自动包裹），对应旧 `data`。**优先级**（高 → 低）：动词 `.response` >
组 `.response` > 动词 `.schema.response` > 组 `.schema.response`；组级沿嵌套层层继承。
⚠️ 保留键：组对象上的 `response` 被当声明读走，不能用来命名嵌套子组（与 `schema`/`route` 相同）。

**`.schema` 是 oj JSON Schema 白名单子集**，关键字仅限：
`type / required / properties / items / additionalProperties / minimum / maximum /
minLength / maxLength / pattern / enum / nullable / minItems / maxItems / default`。
白名单外关键字（`$ref` / `oneOf` / `format` / `transform` 等）**fail-fast**，不静默降级。

- **`pattern` 是 Rust regex**：oj 运行期用于校验；ojm 生成前端 zod 时**不进运行时**
  （跨语言语义漂移 + ReDoS 风险），仅发 `// @oj-warn` 注释。需严格校验请下移到 handler。
- **`default` 不射前端 zod `.default()`**：oj 运行期不为缺参补默认值；前端若补会让可选字段
  变必填、掩盖契约漂移。仅发 `// @oj-note` 注释。
- **`nullable` / 类型数组**：`{ type: ["string", "null"] }` → 前端 `z.string().nullable()`；
  表达 union（如 `z.union([z.string(), z.number()])`）用类型数组 `["string", "number"]`
  （oj 白名单不支持 `oneOf`/`anyOf`）。
- **`additionalProperties: false`** → 前端 `.strict()`；`true` → `.catchall(z.unknown())`。
- 所有动态键名 / 枚举值经 `JSON.stringify` 字面量注入，防注入。

**端点方法名 / 类型名来自 `operationId`**（oj 由「去 base 子路径 + 方法」派生，非字母数字转 `_`）：
`order/list` + `get` → `order_list_get` → 前端 `orderListGet`、`OrderListGetData`、
`OrderListGetQuery` 等。这与旧 `defineApi` 的人类命名（`listBooks`）不同，迁移时用「逐字节比对」
识别为丢失面（见 §3.10）。

**上传文件（multipart/form-data）**：当前 `ojm api` 的 openapi 流水线**不生成** form 通道的
前端 client（文件部件是二进制，不进 JSON Schema）。惯例走 antd `Upload` **直连**后端
（不经 JSON client），handler 用 `http.files` / `http.file(i)` 读字节，仅平级声明
`.response`（见 `src/app/api/personal-center/upload/api.ts` 范本）。

**不要手写 `content-type`**：运行时（ky）见到 `FormData` 会自己补 `multipart/form-data;
boundary=…`，手写反而丢 boundary。

> 不返回数据的接口：**省略 `.response`** 声明（而非写空对象）。校验一律放后端（`.schema` 在 oj
> 侧于 handler 调用前校验入参，违反即 `400`，handler 不被调用）。

### 3.4 生成物使用契约

生成的 `src/<模块>/web/__client/index.ts` 导出：

- 裸请求函数（`fetchNotifications`、`markRead`…）——**直接 import 调用**；
- `API_PREFIX` 常量——契约前缀的唯一真源；
- `create<Module>Client(ctx)` 工厂——**构造即完成对接（连通）**，一行完成两件事：
  登记 `apiPrefix` + 把圈好前缀的 `ctx.utils.request` 绑给 client。

```ts
// entry.ts 的 onInit 里，创建一次
const booksClient = createBooksClient(ctx);
```

**关键约束**：

- **一模块一 client**，只在 `onInit` 创建一次。页面/组件/事件回调里**不要再创建**——
  生成物内部是 `let req` 单槽，后创建者覆盖先创建者。
- 创建后请求自动走 `/api/<前缀>/...`。**越界**调别家模块或 root 级接口、
  `../` 向外穿越、逐请求覆盖 prefix，都在发请求**之前**被客户端拒绝（前端请求前缀收敛校验）。
- 忘创建就调裸函数 → 人话报错「请求未绑定」，指路 `create<Module>Client(ctx)`。
- 重复构造幂等安全；`onInit` 每模块只跑一次（HMR / StrictMode 不重复执行）。

> **生成 ≠ 使用。** `ojm api` 为 **openapi.json 里出现的每个模块**（`tags[0]`）生成
> `src/<模块>/web/__client/`，**不看有没有人 import**。所以「handler 在、`__client/`
> 目录却不在」只有一种解释：那个模块的 `__client/` 从没生成过（模板里的
> personal-center 上传走 antd Upload 直连，不经过 JSON client，故没人 import 它的 `__client`）。
> 你在自己工程跑一次 `ojm api`，它就会出现。
> 判断某模块**要不要用** client 的标准只有一个：代码里有没有人 import `./__client`。
> 有就在 onInit 里 `create<Module>Client(ctx)` 一次；没有就什么都不写，
> 生成了但没人 import 也不报错。

> **只能创建（绑定）自己模块的 client。** 工厂构造时核对 `ctx.module.name` 与契约前缀；
> 在 A 的 onInit 里创建 B 的 client，DEV 控制台警告「模块 A 正在为 /b 路径创建 client（越界）」。
> 跨模块创建别的模块的 client 会共享同一个 request 单槽，且 A 被卸载时 B 的 client 跟着断线。
> 要用别家的接口，正路是 **B 自己创建 client、通过 provider 提供能力，A 消费 provider**。

### 3.5 生成物勿手改

`__client/index.ts`、`__client/api.schemas.ts` **重跑即覆盖**（eslint 已忽略这些路径）。
改需求 = 改 handler 的 `.schema`（或路由），重跑 `oj openapi` + `ojm api`。

**唯一例外：stub。** `src/<模块>/api/**/api.ts` 的 stub 文件头带指纹
（`// ojm-api:stub <name> sha256:...`）。人碰过的 stub，工具**永不写永不删**——
实现 handler 就是在 stub 里填业务逻辑（`.schema` 由开发者手写，工具不注入）。

生成是**幂等**的：内容逐字节比对，无变化不写盘，重复跑 `ojm api` 的 git diff 为空。

命名规则：生成的函数名 = `camelCase(operationId)`（如 `orderListGet`）；类型名 =
PascalCase(operationId) + `Query` / `Params` / `Body` / `Data`
（`OrderListGetQuery`、`OrderListGetData` 等）。这与旧 `defineApi` 的人类导出名（`listBooks`）
不同。

### 3.6 命令

```bash
# 1) oj 产出 OpenAPI 规范（base 缺省读 config 的 api 挂载前缀；dev 用 --module-root src 内省源码树）
oj openapi -c config.yaml --module-root src -b /api -o openapi.json
# 2) ojm 消费生成前端 __client（按 tags[0] 分组到各模块）
pnpm exec ojm api
# 3) 校验同步 / route 双向对账（只读）
pnpm exec ojm api --check
# 4) 聚合 openapi.json → redoc 静态文档站
pnpm exec ojm api --docs
```

> `oj openapi` 是 **oj 透传命令**（ojm 自动补 `-c config.yaml`），参数照 oj 原版语义。
> 历史布局把 `--module-root src` 换成 `-d api/src`（两者互斥，都是「源码树根」）。
> 找不到 `openapi.json` 时 `ojm api` 直接报错指引先跑 `oj openapi`（旧 `contract.ts` 不兼容读取）。

`--check` 对四件事（只读，绝不写盘、绝不修文件）：

```mermaid
flowchart TD
  C["ojm api --check（只读）"] --> L1["① 生成物同步：内存重跑 ojm api vs 磁盘 __client 逐字节 diff"]
  C --> L2["② route 双向对账：生成物 ⊄ handler 已实现 → route-not-implemented；handler ⊄ 生成物 → route-unregistered"]
  C --> L3["③ routes.js diff：oj build 产物路由表 vs 生成物（无 dist 只提示，不判违规）"]
  C --> L4["④ WS 路由鉴权：ws.ts 产生的 GET ws 路由不在 anonymous_paths → 只 warn"]
```

1. **生成物同步（artifact-stale）**：内存重跑 `ojm api` vs 磁盘逐字节 diff（`__client/{api.ts,api.schemas.ts}`）；
2. **route 双向对账**：生成物端点 ⊄ handler 已实现表 → `route-not-implemented`；handler 表 ⊄ 生成物 → `route-unregistered`（参数段不一致 error）；
3. **`routes.js` diff**：`oj build` 产物路由表 vs 生成物；无 dist 给提示不判违规；
4. **WS 路由鉴权**：目录里的 `ws.ts` 会产生 `GET {base}/<模块>/<路径>/ws`——oj v0.1.30 起
   WS 握手也过鉴权守卫，不在 `auth.anonymous_paths` 里的 WS 会让未带凭据的客户端握手 401
   （表现为「文件在却连不上」）。只 warn（带 Bearer/Cookie 的受保护 WS 是正当用法）；
   读不到 config 就不判。

`ojm dev` 内置 `openapi.json` 变更 watch：规范变更 → 自动重跑 `ojm api` → 产物写入 `web/` 树
触发模块重建 + 浏览器刷新。改完 handler `.schema` 需先重跑 `oj openapi` 更新规范。

> ⚠️ **新模块目录的诞生不在 watch 范围**——新建后端模块目录要先重启
> `ojm dev`（目录注册发生在启动期），之后该模块的 `.schema` 改动才走热更。

### 3.7 后端入参契约（`.schema`，v0.1.44+ 手写）

`.schema` 是**开发者手写**在 handler 动词上的（见 §3.3），oj 在 **JS 之前**校验入参：违反即
`400` 信封，handler 根本不会被调用。于是**一份 `.schema` 同时给出**：oj 运行期入参校验、
前端 DEV 期 zod 校验、OpenAPI 文档——前端 client 类型则来自 `oj openapi` 产出的 `openapi.json`。

```ts
// src/order/api/list/api.ts（.schema 由开发者手写，oj 运行期据此校验入参）
function get(): void {
	json.ok({ /* TODO */ });
}
get.schema = {
	query: {
		type: "object",
		properties: { page: { type: "number", minimum: 1 } },
		required: ["page"],
	},
};
export default { get };
```

开关在 `config.yaml` 的 `server.schema_validation`（默认 `true`，置 `false` 为逃生门）。
白名单裁剪规则与降级（无 `format`/`oneOf`、Rust regex 不支持零宽断言、params/query 只允许扁平
标量等）在 `oj openapi` 内省期或 ojm 生成期 fail-fast / 告警，详情见 §3.3 与 `oj-api-dev` skill
手册（`.claude/skills/oj-api-dev/`）。

### 3.8 豁免清单 `.ojm-api-exempt.json`

把"确认无害"的对账差异从 error 降级为 skip（**只降级，绝不引入新错误**）：

```jsonc
{
	"_comment": "说明文字写这里——本文件是严格 JSON，写 // 注释会解析失败、豁免静默全失效！",
	"modules": ["web"],      // 整模块跳过（值 = 模块目录名，module-root 下即 src/<名>/api 的 <名>）
	"paths": ["/auth/*"]     // /xxx/* 一层通配；其余为精确前缀
}
```

文件缺失或损坏时静默按空豁免处理。cli ≥ 0.1.5 的 `ojm init` 已内置该文件，落在**工程根**
（与 `config.yaml` 同级；历史布局在 `api/` 下）——`ojm api` 按布局探测自动找，写死位置会
让它**静默失效**（回退空豁免 → 内置端点一片「有 handler 无契约」）。

### 3.9 DDD 判据速查（oj v0.1.64 嵌套 handler 组）

| 场景 | 形态 |
|---|---|
| 同聚合多动词 | 单文件嵌套组（组名 = 路径段，`const login = { async post() {...} }`） |
| 不同聚合 | 各自目录/文件 |
| ≤3 动词单一聚合 | 可平铺单文件 |

规则与红线：组名即路径段（`login` → `POST /auth/login`，路由不变）；嵌套 ≤4 层；
`route`/`schema` 是保留键；**`del` 是保留动词键，不能作组名**（删通知这类端点目录
`del/` 是唯一例外形态）；组名可连字符（`"push-broadcast"`），checker 已支持字符串字面量键对账。

反例信号：文件过胖 = 聚合过胖，**拆聚合而不是回退动词目录**；出现动词子目录
（`read/api.ts` 这类）说明是旧形态，按上表 reshape。

### 3.10 从旧 `contract.ts` / `defineApi` 工程迁移

适用于 0.1.20 之前、用「`api/src/<模块>/contract.ts`（`defineApi` + zod）」声明契约的工程
（这类工程都是历史布局；迁移到 module-root 时同一套步骤，只是路径换成 `src/<模块>/api/`）。
翻译层已删除，`ojm api` 不再读取 `contract.ts`——不迁移则找不到 `openapi.json` 直接报错。

**前置条件**

- `oj` ≥ **0.1.73**（`oj openapi` 子命令 + 平级 `.response` + `del`→`delete` 归一；低版本会丢出参类型或产出非法方法键）；
  迁到 module-root 布局另需 **≥ 0.1.85**（`--module-root`）
- `@oj-module/cli` / `@oj-module/runtime` ≥ **0.1.20**（lockstep）
- `config.yaml` 的站点挂载已是顶层 `mounts:`（oj v0.1.58 起旧键 fail-fast）

**字段映射（旧 `defineApi` → 新声明位）**

| 旧 `defineApi` 字段 | 新声明位 | 说明 |
|---|---|---|
| `route` / `method` | handler 所在目录/文件名 + 动词函数名 | 路由由目录镜像推导，不再手写（前缀 = 后端模块目录名，见 §3.2 硬约束） |
| `params` | `.schema.params` | 路径参数，与 route 的 `{id}` 段对应 |
| `query` | `.schema.query` | URL query |
| `body` | `.schema.body` | JSON 请求体 |
| `data` | **平级 `.response`** | 出参 data 载荷（信封 `code/msg/data` 由 oj 自动包裹） |
| `form` | —（丢失面） | 文件上传，当前流水线不生成前端 client，改 antd `Upload` 直连 |
| `raw` | —（丢失面） | `openapi.json` 不携带 raw 标记，需人审 |
| `ignoreLoading` | —（丢失面） | 透传标记，需人审 |

**迁移步骤**

1. **盘点**：列出每个 `contract.ts` 的全部端点（route / method / 入参 / data / form / raw / ignoreLoading）。
2. **翻译**：对每个端点在对应 handler 动词上写 `.schema`（入参，JSON Schema 白名单子集）+
   平级 `.response`（出参）。zod → JSON Schema 手工对照：`z.string()` → `{type:"string"}`、
   `z.number()` → `{type:"number"}`、`z.enum([...])` → `{type:"string", enum:[...]}`、
   `z.union([z.string(),z.number()])` → 类型数组 `["string","number"]`、`.nullable()` →
   `["string","null"]`；`refine`/`transform` 必须下移到 handler 校验（丢失面）。
3. **生成规范**：`oj openapi -c config.yaml --module-root src -b /api -o openapi.json`
   （历史布局用 `-d api/src`；项目级单文件、含全部模块；组级 `.schema`/`.response` 已由
   oj 内省期合并）。
4. **生成 client**：`ojm api` → `src/<模块>/web/__client/{index.ts, api.schemas.ts}`
   （历史布局 `web/src/<模块>/__client/`）。
5. **改前端消费点**：函数名从旧人类命名（`fetchNotifications`）改为
   `camelCase(operationId)`（`notificationNotificationsGet`）——用「逐字节比对」识别，
   逐个改 import 与调用；`tsc --noEmit` 应收敛到 0 错误。
6. **删旧文件**：删除各 `contract.ts`，以及旧流水线产物 `routes.json` /
   `openapi.yaml`（模块目录下；ojm 不再自产。`ojm api --docs` 渲染的静态文档站另放：
   `<projectRoot>/src/docs/<name>/api`（与模块树同位、树外，不参与模块枚举与 handler 路由扫描，
   杜绝 docs 被当 handler 镜像导致端点翻倍；legacy 布局同形、落在 `api/src` 扫描树外，保留）。
7. **对账**：`ojm api --check` 应 `0 error / 0 warn`；内置端点（`auth/*`、`web/*`、
   `notification/*`）经 `.ojm-api-exempt.json` 豁免（init 已内置）。

**迁移后自检**

- [ ] 工程根有 `openapi.json`，`--check` 零漂移
- [ ] 每个 `__client` 的 `XxxData` 类型非 `unknown`（出参声明生效）
- [ ] 无 `contract.ts` / per-module `routes.json` / `openapi.yaml` 残留
- [ ] `ojm dev` 起服后接口联调通过（登录 / 列表 / 写操作 / 401）

---

## §4 接管框架内置功能（provider）

### 4.1 是什么

框架自带一批功能（登录、通知铃、头像上传、动态菜单…）。
Provider 就是：「这块别用框架自带的了，换成我的实现。」你的模块在 `onInit` 里跟框架说一声，
框架以后要用该功能时来找你；没说的地方继续用自带。**框架代码一行不用改。**

### 4.2 都能接管什么（`ctx.register.*`）

| 入口 | 接管什么功能 | 要提供什么 | 不接管时框架用啥 |
|---|---|---|---|
| `authProvider` | 登录、登出、查用户信息 | 3 个方法 | 自带登录接口 |
| `systemApi` | 角色、菜单管理 | 11 个方法 | 自带 |
| `notificationsApi` | 通知读和写 | 4 个方法：拉列表、标一条已读、全部已读、清空 | 自带**只读**接口（铃铛按钮变灰） |
| `uploadApi` | 头像/文件上传 | `action` + `headers()` | 自带 |
| `routesApi` | 登录后从后端拿菜单/路由 | `fetchAsyncRoutes` 1 个方法 | 自带 `web/get-async-routes` |
| `layout("名字", 组件)` | 换页面外壳 | 一个 React 组件 | 自带三种壳（§5） |
| `registerSlot(位置, 节点)` | 往页面头部塞自定义内容 | 一个 React 节点 | 空着 |
| `apiPrefix("/前缀")` | 声明本模块 API 的前缀范围（用于路由归属，并非接管框架功能） | `/` 开头的路径 | — |
| `store(名字, store)` | 注册额外 zustand store | 一个 store 实例 | — |

> `apiPrefix` 用生成 client 时**不用手写**——`create<Module>Client(ctx)` 构造时就替你登记了。

### 4.3 规矩

**① 什么时候报名：onInit 结束之前。** 框架等你 `onInit` 里的代码全部跑完
（含 `await`）才开始解析路由、渲染铃铛。所以 onInit 里直接注册稳，
先 `await import(...)` 加载个大组件再注册也稳；拖到 `onActivate` 或某个
不管不顾的异步回调里注册——不保证来得及。

**② 两个模块同时接管同一功能入口：先注册的生效。** 每个入口只认第一个报名的模块，第二个被忽略
并在控制台留一条警告（说清谁赢了）。**没有优先级数字可填——`web.config.ts`
里的排班顺序就是优先级。**

> 模块清单若是 `ojm merge` 合并出来的，谁前谁后取决于合并参数顺序。
> 两个团队合并顺序不同，赢的可能不是同一个——而且这事只在浏览器控制台里看得出来。

**③ 既然接管就整套接管。** 每个入口的方法一个都不能少——不能说"通知我只做读取、
写操作还用框架的"。接口以后升级加了新方法时，老模块会和新框架对不上，
这种升级要发版说明里专门提醒。

**④ 卸载自动归还。** 框架下线模块时会按模块名清掉它注册的 provider / 布局 / 插槽
（不误伤别人）。但**已渲染的页面不会自动换**——刷新才是全新开始。

**⑤ 老模块遇上新框架。** TypeScript 管不到已打包发布的老模块。框架用之前先挨个检查
方法在不在，缺了就提醒一次然后**降级成只读**，不会崩。你自己写模块时把
`peerRuntime` 标对版本就行。

### 4.4 案例：接管通知功能（标准四文件）

**① handler `.schema`**（`src/app/api/notification/api.ts` 上各动词挂的 `.schema`）——见 §3.3 与 §3.4。

**② handler**（`src/app/api/notification/api.ts`，模块根嵌套组——组名 = 路径段，oj v0.1.64）：

```ts
const notifications = {
	// POST /api/notification/notifications/read —— 单条通知已读。
	// body.id 为命名空间串 "u:<id>"（按人）/"b:<id>"（广播）；按人项校验归属，非本人 403。
	read: {
		async post() {
			const uid = http.user?.id;
			if (!uid) { json.fail(401, "unauthorized"); return; }
			const body = (http.body ?? {}) as { id?: unknown };
			const id = String(body.id ?? "");
			if (!id) { json.fail(400, "id is required"); return; }
			const ok = await markRead(id, uid);
			if (!ok) { json.fail(403, "forbidden"); return; }
			json.ok(null);
		},
	},
	// read-all / clear 子组同理（全部已读 / 清空，按当前用户）
};

export default { notifications, /* push, "push-broadcast" 等同理 */ };
```

> reshape 判据与嵌套组规则（保留键、层级上限）见 §3.9「DDD 判据速查」。

**③ 生成**：`pnpm exec ojm api`

**④ 对接**（`entry.ts`）：

```ts
import type { NotificationsApiProvider } from "@oj-module/runtime";
import { defineModule } from "@oj-module/runtime";
import { createNotificationClient } from "./__client";

export default defineModule({
	name: "notification",
	description: "通知模块",
	version: "0.1.0",
	peerRuntime: ">=0.0.0",
	routes: [],                        // 没有页面
	lifecycle: {
		async onInit(ctx) {
			const notificationClient = createNotificationClient(ctx);
			ctx.register.notificationsApi({
				fetchNotifications: () => notificationClient.fetchNotifications(),
				markRead: id => notificationClient.markRead({ id: Number(id) }).then(() => {}),
				markAllRead: () => notificationClient.markAllRead().then(() => {}),
				clearAll: () => notificationClient.clearAll().then(() => {}),
			});
		},
	},
});
```

**⑤ 跨模块发射原语（任何后端模块都能推通知）**

通知不是「只有通知模块自己用」的功能——下单、审核、@我等其它模块也需要给某个人推一条提醒。
把发射逻辑收敛成 `src/app/api/notification/_shared/notify.ts` 里的纯函数原语，其它模块**别名导入
直接调用，无需走 HTTP**：

```ts
// 在其它模块的 handler 里
import { pushNotice } from "#/notification/_shared/notify";

export default {
	async post() {
		// ...业务逻辑...
		const id = await pushNotice({ userId: 2, title: "你的订单已发货", message: "单号 SO123" });
		json.ok({ id }); // 返回命名空间 id "u:<id>"
	},
};
```

原语清单（`_shared/notify.ts`）：

| 原语 | 作用 | 返回 |
|---|---|---|
| `pushNotice({ userId, title, message, link?, avatar?, category? })` | 给指定用户推一条按人通知（一行 `notifications`） | 命名空间 id `"u:<id>"` |
| `pushBroadcastNotice({ title, message, ... })` | 广播一条（一行 `notifications_broadcast`，全员可见、一行存储） | 命名空间 id `"b:<id>"` |
| `delNotice(id, userId)` | 删按人项（校验归属，非本人返回 `false`）；广播项仅删本人回执 | `boolean`（是否命中） |
| `noticesFor(userId)` | 合并列表：广播 LEFT JOIN 回执算 `is_read` UNION 按人 `WHERE user_id=?` | `NoticeItem[]` |
| `markRead(id, userId)` | 按人项校验归属（非本人 `false` → 端点映射 403）；广播项 upsert 回执 | `boolean` |
| `markAllRead(userId)` / `clearNotices(userId)` | 全部已读 / 清空（按当前用户） | `void` |

约定：
- **原语不做业务判断**（不判空间/角色/可见性），收件人过滤是发送方责任（`pushNotice` 的 `userId` 谁都能传，按人隔离靠存储 `user_id` 保证）。
- **后端不要 `import '@oj-module/runtime'`**：它是浏览器侧包（React / 浏览器全局），且方案包 tgz
  不带 `node_modules`——dev 能跑、release 或装到站点后必炸。后端共享代码放本模块
  `api/_shared/`，跨模块走 `#/<模块名>/_shared/...` 别名；类型与 runtime 的
  `@oj-module/runtime/notify` 保持同形即可（共享契约类型单一真源在 runtime）。
- **`_shared` 必须嵌进所属模块的 api 侧**（`src/app/api/notification/_shared/`）：
  `src/` 下每个目录都得是模块（`api/manifest.yaml` 或 `web/entry.ts`），`src/_shared` 会被
  `ojm dev/build` 判成坏目录；放进模块内则是「无 `api.ts` 的纯工具目录」，不产生路由。
  （历史布局同理：`api/src/notification/_shared/`，而 `api/src/_shared` 会被 oj 当成缺
  `manifest.yaml` 的模块直接拒启。）
- **归属校验返回 403**：跨用户 `del` / `read` 他人按人项，原语返回 `false`，端点 `json.fail(403, "forbidden")`——
  与「按人隔离」对称（A 推给 B 后 A 不可见、B 不可删/读 A 的）。

**验证**：`pnpm dev` → `admin / aA123456` 登录 → 右上角铃铛有蓝点 → 点开 →
点任意一条蓝点消失 → 「全部已读」全清 → 「清空」列表变空。

**加接口的通用流水线**：

```
写 handler .schema → 写 handler 业务逻辑(api.ts) → oj openapi + ojm api 生成 client → entry.ts 里 create client + 注册
```

### 4.5 案例：接管头像上传（不写契约的最简入口）

`uploadApi` 只要两个字段，不用写契约、不用生成代码：

```ts
const provider: UploadApiProvider = {
	action: "/api/personal-center/upload",   // 上传直接发到这，不走过生成代码
	// ⚠️ headers 是个「方法」，点上传那一刻才被调用——
	// 因为 token 会刷新，不能提前写好固定值
	headers: () => {
		const token = useAuthStore.getState().token;
		return token ? { Authorization: `Bearer ${token}` } : {};
	},
};
ctx.register.uploadApi(provider);
```

**验证**：个人中心换头像 → 显示新头像 → 刷新页面还在（说明真存上了）。
报 401 九成是 `headers` 写成了固定对象而不是方法。

### 4.6 案例：菜单从后端下发（routesApi）

```ts
const menuClient = createMenuClient(ctx);   // 构造即登记 /menu 前缀 + 绑定 request
ctx.register.routesApi({
	fetchAsyncRoutes: () => menuClient.getAsyncRoutes(),
});
```

后端返回路由列表：

```ts
export default {
	async get() {
		// 表须按 §1.5 三件套在 schema.yaml + manifest.yaml 声明；db.table() 构造器要求表已声明
		const rows = await db.table("menus").select(["path", "title", "icon"]).orderBy([{ field: "sort" }]).all();
		json.ok(rows.map(r => ({
			path: String(r.path),
			handle: { layout: "container", title: String(r.title) },
			children: [{ index: true, Component: "exception/403" }],  // 页面只能引用框架已有的
		})));
	},
};
```

> **边界**：后端下发的页面组件**只能是框架里已有的**（按框架页面目录解析）。
> 推自己模块写的页面，走模块自己的 `routes` 静态注册。这条路适合做的是
> 「同一个框架页面，谁可见」的权限控制。

---

## §5 布局与插槽

布局决定一个路由「页面之外」长什么样：有没有顶栏、侧边栏、页签、页脚。框架内置四种布局，
模块用路由 `handle.layout` 选用，也可以自己注册新布局或覆盖内置布局。

> **适配总纲**：模块只负责**内容区**（`<Outlet/>` 渲染的页面），外壳由布局提供。
> 写页面时把它塞进 `BasicContent` 再进主内容滚动区——不要自己开第二根滚动条、
> 也不要把可滚动高度写死，外壳的顶栏 / 页签 / 页脚高度是可变的。

### 5.1 内置布局

| 名字 | 组件 | 用途 / 何时用 |
|---|---|---|
| `container` | `ContainerLayout` | **有页面的业务路由必写**。完整外壳：顶栏 + 侧边/顶部导航 + 页签（keepAlive）+ 主内容 + 可选页脚 + 回到顶部 + 水印 |
| `parent` | `ParentLayout` | 嵌套父级，自身只渲染 `<Outlet/>`（不挂任何 chrome），用于「菜单分组 / 多级路由」的父节点 |
| `fullscreen` | `FullscreenLayout` | 全屏外壳：占满视口 + 品牌区（logo + 应用标题）+ 右上角工具（布局预览/主题/语言）+ 横幅 + 页脚，**无侧边栏/页签**。登录页即用它 |
| `none` | 裸 `<Outlet/>` | 不挂任何外壳，页面裸渲染。普通路由不写 `layout` 时回落为此值；`category: "admin"` 未声明时默认 `container` |

> 红线（见 SKILL.md）：有页面的路由 handle 忘写 `layout: "container"`，页面会**裸奔**
> （无侧边栏/页签/顶栏），且 `keepAlive` 失效。唯一例外是 `category: "admin"`：未声明时默认
> `container`，需要其他布局时仍可显式覆盖。

### 5.2 路由如何选布局

```ts
// src/<模块>/web/entry.ts
routes: [
	{
		path: "books",
		handle: { layout: "container", title: "books:menu.books" }, // ✅ 有页面 → container
		children: [{ index: true, Component: () => import("./pages/books-list") }],
	},
	{
		path: "settings",
		handle: { layout: "parent" }, // 父级只做分组，不挂 chrome
		children: [/* … */],
	},
],
```

- `handle.layout` 接受内建四名，或模块经 `ctx.register.layout` 登记的名字（含覆盖内建名）。
- 模块路由**不再自己 import 布局组件**——框架在 module-loader 出口按 `handle.layout`
  统一包裹（见 `resolveRouteLayouts`）：父级路由若没写 `Component` 但有 `children`，就按
  `handle.layout` 注入布局；已写 `Component` 的页面路由不受影响。
- 后端下发的父级路由也必须在 `handle` 里带 `layout`，否则回落裸 `<Outlet/>`。
- 名字写错（既非内建也无模块登记）→ 控制台 warn-once 一次
  `[layout] 未知名布局 "xxx" … 回落 Outlet`，不崩但页面没壳。

### 5.3 容器外壳构成（适配必读）

`container` 在一条 `h-screen flex flex-col` 里分层（响应式、可配置）。从上到下：

1. **顶栏 `LayoutHeader`（高 48px）**：左侧是面包屑（侧边导航时）或顶部菜单（顶部/混合导航时）；
   右侧操作区依次是 **header-actions 插槽节点 → 全局搜索 → 偏好设置 → 主题 → 语言 →
   全屏 → 通知铃 → 用户菜单**；移动端最左侧多一个展开侧边栏的汉堡键。
2. **页签 `LayoutTabbar`（高 35px，可关）**：已打开页面的标签页，**keepAlive 缓存就活在它背后**。
3. **侧边栏 / 双列导航 / 移动抽屉**：按导航风格与设备类型切换（见 5.6）。
4. **主内容 `LayoutContent`**：`id="__react-antd-admin_main_content"`，是唯一的滚动容器
   （`overflow-y-auto`），页面内容应渲染在它内部。
5. **页脚（可选，可固定）** + **回到顶部悬浮按钮**（滚动目标就是这个主内容容器）。

外壳对外暴露的尺寸（CSS 变量，内容区实时同步，可直接在样式里 `var(...)` 读取）：

| CSS 变量 | 含义 |
|---|---|
| `--react-antd-admin-content-height` | 主内容区实时高度（ResizeObserver 同步） |
| `--react-antd-admin-content-width` | 主内容区实时宽度 |
| `--react-antd-admin-header-height` | 顶栏高度（最大化页签时退为 0） |
| `--react-antd-admin-footer-height` | 页脚高度 |

固定常量（参考，非变量）：`headerHeight=48`、`tabbarHeight=35`、`footerHeight=40`、`sidebarTitleHeight=52`。

**适配约定**：
- 页面内容放进 `BasicContent`（`import { BasicContent } from "@oj-module/runtime"`），
  它会处理内边距与背景，并自然落在主内容滚动区内。
- 需要「固定」在内容区内的浮层（抽屉、弹层、sticky 工具条）用 `position: fixed` 时，
  相对的是主内容容器而非整窗——高度参考 `--react-antd-admin-content-height`，
  避免被顶栏/页签遮挡或溢出。
- 不要自己再包一层 `overflow:auto` 的容器，否则会出现**双滚动条**、且「回到顶部」失效
  （回到顶部按钮的滚动目标是 `#__react-antd-admin_main_content .simplebar-content-wrapper`）。
- `ContainerLayout` **禁止用 `lazy()` 加载**（切换路由会闪屏，源码注释已标）。

### 5.4 自定义布局

**① 写组件**（普通 React 组件，**必须渲染 `<Outlet/>`**，否则子页面无处可去）：

```tsx
import { Outlet } from "react-router";

export default function ProLayout() {
	return (
		<div className="min-h-screen flex flex-col">
			<header className="h-12 flex items-center px-4 border-b">My Brand</header>
			<main className="flex-1 p-6"><Outlet /></main>
		</div>
	);
}
```

**② 起名**（某模块 onInit 里，同 provider 规则——先到先得、重名 warn、onInit 结束前报名、
模块卸载自动清理）：

```ts
ctx.register.layout("pro", ProLayout);
```

**③ 谁想用谁用**——任何路由（含后端下发的）在 `handle.layout` 写 `"pro"`。

**验证**：打开该路由只剩顶栏和内容区。名字写错会 warn-once
`[layout] 未知名布局 "por"`，然后按"没外壳"渲染，不会崩。

> ⚠️ **把 `container` 整个换掉 = 自己背起全部家当**：页签缓存（keepAlive）、通知铃、
> 头部操作区插槽、偏好设置抽屉、全局搜索、主题/语言切换、水印、回到顶部……全住在自带
> 外壳里。覆盖 `container` 后这些能力**一并消失**，你得自己重建。除非你确实想要极简壳
> （如大屏看板/嵌入式场景），否则别覆盖它——真要定制，优先用 **插槽（5.5）** 往内置
> 外壳里加东西，而不是换掉外壳。
>
> 补充：布局在**路由加载那一刻**定下来，改了组件要刷新页面才看到新的。

### 5.5 布局插槽（往内置外壳注入片段）

`ctx.registerSlot(slotName, node)` 往布局指定位置塞一个 React 节点；不注册就是空着。
模块卸载时节点自动消失（不会泄漏）。

目前内置外壳开放的位置：

| slotName | 位置 | 典型用途 |
|---|---|---|
| `"header-actions"` | 顶栏右侧、**全局搜索之前** | 跨模块的快捷操作按钮（如「新建」「刷新」「导入」） |

模块侧：

```ts
ctx.registerSlot("header-actions", <Button icon={<PlusOutlined />}>新建</Button>);
```

布局侧（内置外壳已接好，模块一般不用管；自建布局时这么消费）：

```tsx
import { useSlotNodes } from "@oj-module/runtime";
import { Fragment } from "react";

const actions = useSlotNodes("header-actions"); // 订阅：注册/卸载时自动重渲染
// <>{actions.map((node, i) => <Fragment key={i}>{node}</Fragment>)}</>
```

- 注册表按 `slotName → moduleName` 两级组织：同名重注册覆盖，卸载按模块清理。
- 多个模块往同一插槽注册，按注册顺序渲染（无优先级数字可填，先注册者在前）。

### 5.6 响应式与断点

外壳与导航风格按设备类型自适应。断点（ahooks `useResponsive`）：

| 断点 | 宽度 |
|---|---|
| `xs` | 0 |
| `sm` | 576 |
| `md` | 768 |
| `lg` | 992 |
| `xl` | 1200 |

设备判定（`useDeviceType`）：

- **移动端** `isMobile`：`xs && !sm`（<576）或 `sm && !md`（576–767）
- **iPad** `isIpad`：`md && !xl`（768–1199）
- **PC** `isPC`：`xl`（≥1200）

`ContainerLayout` 的自动行为：
- **iPad**（`lg && !xl`）→ 侧边栏自动折叠；
- **PC**（`xl`）→ 侧边栏自动展开；
- **移动端** → 导航风格强制为侧边导航，侧边栏收进**抽屉**（`LayoutMobileMenu`），
  顶栏出现汉堡键展开；此刻页签/最大化态下侧边栏宽度为 0。

**适配约定**：
- 页面布局用 Tailwind 响应式工具类（`md:` / `lg:` / `xl:`）而非媒体查询写死，与外壳断点对齐。
- 不要假设侧边栏常驻：移动端它进抽屉、iPad 默认折叠、用户也可在偏好里关掉侧边栏
  （`sidebarEnable`）。内容区宽度随这些状态变化——靠 `--react-antd-admin-content-width`
  取实时宽度，别硬编码。

### 5.7 用户偏好（preferences）与适配

用户在右上角「偏好设置」抽屉调的东西会 **localStorage 持久化**（key 带应用 namespace），
并实时驱动外壳。模块不需、也不应去「同步」这些状态——渲染在内容区里、让外壳自己变即可。
常用开关（默认值）：

| 分组 | 关键项 | 默认 | 对适配的影响 |
|---|---|---|---|
| 布局 | `navigationStyle` | `side`（侧边） | 还可选 `top` / `mixed` / `two-column`——顶栏会变菜单、侧边栏形态不同 |
| 布局 | `sidebarEnable` / `sidebarWidth` / `sideCollapsedWidth` / `sidebarCollapsed` | 开 / 210 / 56 / 关 | 内容区左缩进随它变 |
| 页签 | `tabbarEnable` | 开 | 关掉则无页签、keepAlive 失效 |
| 页脚 | `enableFooter` / `fixedFooter` | 开 / 固定 | 固定页脚会占内容区底部高度 |
| 通用 | `watermark` / `enableBackTopButton` / `pageLayout` | 关 / 开 / `layout-right` | 水印铺满、回到顶部悬浮、登录页品牌区左右/居中 |
| 主题 | `theme`(`auto`) / `themeColorPrimary` / `themeRadius` / `builtinTheme` | — | 暗色模式由外壳 `ConfigProvider` + CSS 变量统一，模块用 `bg-colorBgContainer` 等语义色即可 |

> 模块读偏好用 `usePreferences`（`import { usePreferences } from "@oj-module/runtime"`），
> 但**绝大多数情况不需要**——外壳已据偏好自适配，模块只管内容区。

### 5.8 适配陷阱速查

| 症状 | 原因 | 处置 |
|---|---|---|
| 页面无侧边栏/页签、keepAlive 失效 | 路由 handle 没写 `layout: "container"` | 补上 |
| 出现双滚动条 / 回到顶部点了没用 | 页面里自己又包了一层 `overflow:auto` | 删掉，让内容落在主内容滚动区（`BasicContent`） |
| 固定浮层被顶栏/页签挡住或溢出 | `position:fixed` 相对整窗算高度 | 用 `--react-antd-admin-content-height/width` 取实时高度 |
| 移动端侧边栏「不见了」 | 移动端侧边栏进抽屉、iPad 默认折叠 | 正常；点顶栏汉堡展开；别硬编码侧栏宽度 |
| 切路由内容闪一下 | 布局用了 `lazy()` 加载 | 改普通 import（ContainerLayout 已标禁 lazy） |
| 覆盖 `container` 后通知铃/页签没了 | 覆盖了内置外壳，自带 chrome 全失效 | 别覆盖；要加东西用 `header-actions` 插槽 |
| 后端下发的布局名页面没壳 | 提供该布局的模块没加载 | 看控制台 `[layout] 未知名布局` 提醒 |
| 自定义布局里子页面空白 | 组件没渲染 `<Outlet/>` | 补 `<Outlet/>` |

---

## §6 i18n 与样式

### 6.1 i18n

模块 i18n 自包含：每个模块有自己的 `locales/`，在 `entry.ts` 里按语言注册：

```ts
i18n: {
	"zh-CN": () => import("./locales/zh-CN.json"),
	"en-US": () => import("./locales/en-US.json"),
},
```

注册进 i18next 时**以模块名为 namespace**，所以引用一律带前缀：

```json
{ "menu": { "books": "图书管理" }, "title": "书名" }
```

```tsx
t("books:menu.books")   // ✅
t("menu.books")         // ❌ 会去 common namespace 找
```

框架级 `common.json` 只放共享 UI 字符串，**不放模块菜单文案**。

### 6.2 样式

- **Tailwind CSS 4**（`@tailwindcss/vite`），直接写 utility class；
- **antd** 主题定制走 `ConfigProvider` theme prop + CSS 变量；
- 动态主题相关样式用 **JSS**（`jss-theme-provider`）。

工程内的格式化约定：**Tab 缩进、双引号、必须有分号**（ESLint only，Prettier 已禁用）。

### 6.3 写一个 CRUD 页面

业务开发 90% 的工作量在这里。可用的框架组件（从 `@oj-module/runtime` 导入）：

| 组件 / 全局 | 用途 |
|---|---|
| `BasicContent` | 页面容器（内边距、背景），页面最外层 |
| `BasicTable` | antd Table 封装，自带 loading / 分页 / 搜索表单 |
| `AccessControl` | 按角色/权限控制按钮可见性 |
| `window.$message` | 全局 toast（runtime 的 antd-app 注入，模块内直接用，**无需 import**） |
| `useAuthStore` / `useUserStore` / `usePreferences` | 读 token / 用户 / 偏好 |
| `useTabsStore` | 页签（`setTableTitle(routePath, title)` / `resetTableTitle(routePath)`） |

**页签标题跟随内容**：页签文案默认取路由 `handle.title`（静态 i18n key），要让它跟随当前文档名等
**运行期数据**，在页面里把数据拿到后覆盖：

```tsx
import { useTabKey, useTabsStore } from "@oj-module/runtime";

const setTableTitle = useTabsStore(s => s.setTableTitle);
const tabKey = useTabKey(); // 本页自己的页签 key（见下方陷阱说明，**不要**用 useLocation 现取值）

useEffect(() => {
	if (doc?.name) setTableTitle(tabKey, doc.name);
}, [doc?.name, tabKey, setTableTitle]);
```

> 陷阱（keepAlive）：开启多页签后，keepalive-for-react 把页面缓存在隐藏容器里，而
> LocationContext 在 KeepAlive **之上**——切页签时缓存树随**激活页**位置重渲染，缓存页里的
> `useLocation()` 返回的是别家页签的路径。用它当 key 会把本页标题写到当前激活页签上
> （典型症状：最后打开的文档页把之后切换到的每个页签都改成自己的标题）。`useTabKey()`
> 首渲染捕获本页真实 key，存活期内稳定，是 `setTableTitle` / `resetTableTitle` / `addTab`
> 定位页签的**唯一**正确取口。runtime < 0.1.21 无此 hook 时，本地等价实现：首渲染
> `useRef(removeTrailingSlash(useLocation().pathname))` 捕获一次。

三点约束：

1. 页签 key 一律经 `useTabKey()` 取（= `removeTrailingSlash(location.pathname)` 归一后的值）；
2. `setTableTitle` 只改**已打开**的页签，故要在页面渲染后（数据就绪时）调用，不能提前于路由挂载；
3. 只在页签 key 与内容**一一对应**时这样用（如 `/doc/:id`——一个 id 一个页签）。若同一路径会被
   复用展示不同内容（列表页/`index` 路由），离开时必须 `resetTableTitle(tabKey)`，否则再进来看到
   上一个内容的标题。

推荐形态（照 `src/app/web/home/pages/`、`src/app/web/personal-center/pages/my-profile/` 抄）：
`BasicContent` 包一层 → 搜索区 + `BasicTable` → 新增/编辑用 antd `Modal` + `Form`
→ 提交后重新拉列表。数据来自 §3.4 的生成函数，**页面里直接 import 裸函数调用**。

> `window.$message` 的类型声明在工程根 `env.d.ts`——那里也放着 `ImportMeta.env` 补丁。

### 6.4 页签与未保存守卫（`beforeClose`，runtime ≥ 0.1.18）

页签有未保存内容时，关闭前弹确认框的完整链路：`addTab` 给页签挂 `beforeClose` 守卫，
五个关闭动作（单个/右/左/其他/全部）关闭前**顺序 await** 守卫，任一返回 false 或
抛错则**整批取消**（事务式）。守卫 await 期间页签保留、组件保持挂载，可安全弹 Modal。

```tsx
const TAB_KEY = "/demo/guard"; // 页签 key = 路由路径
const [confirmResolver, setConfirmResolver] = useState<((ok: boolean) => void) | null>(null);
const addTab = useTabsStore(s => s.addTab);
const dirty = form.isFieldsTouched();

useEffect(() => {
	addTab(TAB_KEY, {
		key: TAB_KEY,
		label: t("demo:menu.guard"),
		// 守卫应是稳定引用（useCallback 包裹）；去重按函数引用，
		// keep-alive 重挂载重复注册同一函数不会叠加
		beforeClose: dirty
			? () => new Promise<boolean>((resolve) => {
					setConfirmResolver(() => resolve);
				})
			: null, // null 清除该页签全部守卫（含他人注册的）；undefined 不动
	});
}, [dirty, addTab, t]);

<Modal
	open={confirmResolver !== null}
	onOk={() => { confirmResolver?.(true); setConfirmResolver(null); }}   // 放行关闭
	onCancel={() => { confirmResolver?.(false); setConfirmResolver(null); }} // 取消关闭
>
	有未保存的修改，确定关闭吗？
</Modal>
```

约定与陷阱：

- **守卫抛错 = 取消关闭 + console.error**（fail-safe：宁可不关门也不误关丢内容）；
  页签「怎么点都关不掉」先查控制台 `[tabs] beforeClose` 报错。
- **批量关闭串行弹 N 个确认框是语义正确结果**（每个有未保存内容的页签都须用户裁决）；
  任一否决整批回滚。
- home 页（`VITE_BASE_HOME_PATH`）永不可关、不在守卫范围；`resetTabs`（登出/401 下线）
  **显式绕过守卫**直接清空——业务守卫不得阻塞下线。
- **登出/刷新后守卫消失需重挂**：守卫只活在内存 store；重新打开页签时由页面
  `useEffect` 重新注册（上面的形态天然满足）。
- 同一 key 关闭流程进行中再次触发被忽略（per-key in-flight 去重），双击不会弹两个框。

可运行示例见模板工程 `src/app/web/*/pages/` 下的页面（layouts/权限门同源）；
模板侧对应 `src/<模块>/web/pages/`，表单 dirty → 关页签弹确认）。

### 6.5 两份 tsconfig：`typecheck` 与 `typecheck:api`

工程根 `tsconfig.json` 是**前端**工程：`include` 为 `src` + `web.config.ts` + `global.d.ts` +
`env.d.ts`，但 `exclude` 掉 `src/*/api`——后端那半用另一份工程，两边混在一起会让 `#` paths
与 oj 全局对象类型互相污染。

后端类型检查走 `pnpm typecheck:api`（`tsc --noEmit -p src/tsconfig.json`：extends 根配置 +
`tsconfig.paths.json`，`exclude` 掉 `*/web`）。

所以：

- 改 handler → 跑 `pnpm typecheck:api`（`pnpm typecheck` 看不到它）；
- 改契约 → **一定要跑一次 `ojm api`**：`.schema` 与 handler 动词不匹配这类错误 tsc 也不报，
  只有 `ojm api` 真正求值契约时才炸出来。

---

## §7 构建与发布

```bash
pnpm dev               # 开发：devServer + oj 后端（src/<模块>/api 保存即热更）
# 交互快捷键（仅 TTY 终端启用，类 Vite）：
#   r  强制重建并热更新    h  显示帮助    c  清屏    o  浏览器打开    q  退出（oj 一并终止）
# 提示行常驻终端最末行（滚动区），日志在其上方滚动不会被顶走（ojm ≥ 0.2.22）
# Ctrl+C（SIGINT）/ kill（SIGTERM）终止 dev 时，前端与后端 oj 一起终止：
# 先关 SSE 通道 → 停 oj 子进程 → 打印「后端 oj 已随前端一起终止」，不留 oj 孤儿占端口
pnpm build             # = ojm build：oj build（生成 routes.js）+ 前端全站合并到 web/dist
#   末尾打印用户方案摘要：哪些方案已构建、可 --bundle 打包；没进构建的方案点名（查登记/enabled）
pnpm preview           # = ojm preview：oj migrate（verify 闸）→ oj serve 单服务（API + 静态 SPA 同进程）
pnpm typecheck         # = tsc --noEmit（前端工程）
pnpm typecheck:api     # = tsc --noEmit -p src/tsconfig.json（后端工程，见 §6.5）
pnpm new               # = ojm new <name>：脚手架内生成用户方案骨架（见 §10.1）
pnpm bundle            # = ojm build --bundle：打包全部用户方案（自带方案自动排除，见 §11）
pnpm exec ojm info     # 版本矩阵 + 模块清单（报障用）
pnpm exec ojm vendor   # 下载/重装 oj 二进制
```

`ojm build` 的两条产物线与全站合并：

```mermaid
flowchart LR
  subgraph backend["后端线"]
    direction TB
    OJB["oj build --module-root src"] --> RD["api/dist/routes.js（release 下唯一路由来源，目录镜像不生效）"]
    OJB --> MV["api/dist/manifests.yaml + versions.json"]
  end
  subgraph frontend["前端线"]
    direction TB
    MB["逐模块构建（esbuild bundle）"] --> EN["web/dist/modules/模块名/版本/entry.js（带 integrity）"]
    MB --> MJ["web/dist/modules.json"]
  end
  HOST["cli 内置 shell-dist 宿主（importmap 单例）"] --> MERGE["全站合并 mergeSite"]
  MJ --> MERGE
  MERGE --> SITE["web/dist/ = index.html + assets/ + modules/ + modules.json + versions.json"]
```

- `web/dist/` = **站点产物根**（`index.html`、`assets/`、`modules/`、`modules.json`、`versions.json`）。
- `api/dist/` = **后端 release 根**（`routes.js`、`manifests.yaml`、`<name>-<ver>/`，外加从
  `shell-dist` 拷来的 `versions.json`——安装器的宿主版本真源）。**release 下只有 `routes.js`
  里的路由存在，目录镜像路由不生效**——所以参数路由要先 `oj build` 再测。
- 两个根**不同名同层**：config 上移到工程根后 `api/dist` 与 `web/dist` 才是它们的位置，
  旧口径里「工程根 `dist/` 就是站点产物」已不成立（工程根 `dist/` 只剩 `--bundle` 的方案包
  输出，见 §11.1）。
- 部署包 = `config.yaml` + `config/`（证书与密钥，只放部署机）+ `api/dist/` + `web/dist/`
  + 可选 `seed.sql`。
- **`oj` 子命令透传**：`ojm` 直接转发 `oj` 的 `test` / `exec` / `openapi` / `migrate` /
  `schema` 子命令，并自动补 `-c config.yaml`（oj 的 `-c` 缺省是 CWD 相对路径，从工程根跑
  会读不到另一个位置的 config）。
  例如 `ojm migrate -d api/dist`、`ojm schema diff` 等价于带绝对 `-c` 的 `oj` 调用——
  不用再手敲 `-c`。**完整命令参考与「oj 原生命令 vs ojm 透传」的差异区分见 §10。**

**静态层与传输（oj ≥ 0.1.116 内建，0.1.118 起支持 h2c）**：单服务部署时 `oj serve` 自己就是
静态服务器，压缩与缓存不必靠外挂 nginx，下面四条直接决定首屏体验：

- **压缩**：默认开，协商 br > gzip，可压资源恒带 `Vary: Accept-Encoding`；压缩产物落
  `<config_dir>/compress-cache/`（派生数据，可整删重建；只读根设 `compress_cache_dir: ""`
  走内存直压）。`server.static.brotli_quality` 默认 5（1..=11），q11 能再省约 12% 字节，
  代价是**每个新版本资产的第一个请求要在线冷压**（实测 antd 单文件 2.2MB 约 1.4s）——
  流量入口集中、首访敏感就别拉满。
- **缓存按文件名判**：stem 末段 ≥8 位且数字字母兼具 → `public, max-age=31536000, immutable`；
  其余一律 `no-cache` 恒校验（`config-production.js` 这类纯字母词不会被误钉）。**所以产物里的
  共享资产与入口 chunk 必须内容寻址命名**，否则跨版本要么全量重下、要么全量 304。
  本仓构建期已强制（`hashifySharedAssets` / `hashifyHostEntry`）。
- **传输**：0.1.118 起明文端口上 h2c（HTTP/2 prior knowledge）与 HTTP/1.1 **同端口共存**，
  零配置；但**只支持 prior knowledge，没有 `Upgrade: h2c` 路径**，且进程内无 TLS 终结——
  **浏览器连不上 h2c**。要让浏览器走 h2，必须前置 nginx/caddy 做 TLS-ALPN，反代到源站那一跳
  可选 h2c。WS 握手仍必须走 HTTP/1.1（无 RFC 8441）。
- **前置缓存层**：CDN/反代**必须按 `Vary: Accept-Encoding` 分键**；确认不了就让
  `server.static.compression: false`，压缩交给前置层一家做——两层都压等于白费 CPU 且易出
  「br 解成乱码」。

**按路由注入 HTML（`htmlTransform`，SEO / IM 链接预览）**：SPA 的服务端只有一份
`index.html`——想让 `/issues/<id>` 这类路由带自己的 `<title>`/`og:*`（微信、Slack、飞书预览
与不执行 JS 的爬虫只看服务端 HTML，客户端 `document.title` 无效），在 `web.config.ts` 配：

```ts
// web.config.ts
export default { baseUrl: "...", modules: [...], htmlTransform: "./html-transform.ts" }
```

```ts
// html-transform.ts（工程根）——default 导出即变换函数
export default async (path: string, html: string) => {
	if (!path.startsWith("/issues/"))
		return html;
	const id = path.slice("/issues/".length);
	const name = await fetchIssueTitle(id);          // 你的取数方式
	return {
		html: html.replace("<title>", `<title>${escapeHtml(name)} · `),
		cacheControl: "public, max-age=60",            // 逐路由缓存策略（可选）
	};
};
```

- 生效范围：`/`、`/index.html` 与 SPA history 回落的深链接（`path` 为**解码后**的请求路径）；
  顺序是 transform → dev 的 reload 脚本注入，`ojm dev` 照旧热更。
- 返回 `string` 或 `{ html, cacheControl? }`；**未配置时输出与历史逐字节一致**，抛错/坏返回只
  打日志并回退原文（不会 500），非 HTML 资产完全不受影响。
- 配置的模块缺失或 default 不是函数 → `ojm dev` **启动即报错**（不留半个 oj 进程）。
- **单服务 preview 例外**：preview 静态由 oj 二进制直出（web 挂载），不经 ojm 静态层，本钩子
  不生效（启动检测到配置即 WARN，不加载模块）；逐路由 meta 用 oj 的 `server.html_meta`
  （构建期 JSON）或 `server.html_meta_handler`（动态 handler）——见 oj devkit 手册
  「静态站点与 per-route meta」。

> release 的 `server.migrate_on_start` 默认 `verify`：迁移账本落后会**拒绝启动**，
> 先跑 `ojm migrate -d api/dist`（透传自动补 `-c config.yaml`）。

---

## §8 排查

### 8.1 五步清单（按顺序来，九成问题死在前两步）

1. **模块跑起来了吗**：`src/<name>/web/entry.ts` 在位吗（module-root 布局扫描为真源）？
   `web.config.ts` 的 `modules` 只管排序/覆盖；`pnpm exec ojm info` 能看到它吗？
   控制台有没有 `[module-loader]` 开头的报错？
2. **onInit 进了吗**：在 onInit 第一行写句 `console.log("我进来了")`——
   没打印就是加载问题，别怀疑注册代码。
3. **报名成功了吗**：控制台搜 `[api]`、`[layout]` 开头的黄字——
   「已由模块 A 提供，忽略 B」说明框架内置实现已被接管（替换）。
4. **请求发哪去了**：F12 → Network 看请求地址——带 `/api/你的模块名/`
   说明已接管（用了模块自己的实现）；打到不带前缀的地址说明还在用自带的。
5. **自带的也报错**：看响应里的 `{code, msg}`，后端把原因写在 msg 里了。

### 8.2 症状 → 病根 → 药方

| 症状 | 病根 | 药方 |
|---|---|---|
| 模块像不存在：没路由、没反应、也不报错 | module-root 布局以扫描 `src/<name>/web/entry.ts` 为真源；`web.config.ts` 缺 `entry.ts` 或未构建 | 确认 `src/<name>/web/entry.ts` 存在后重启 `ojm dev`（`web.config.ts` 只用于排序/覆盖） |
| 注册了却没效果 | 注册代码不在 `onInit` 里 | 挪进 `onInit` |
| 控制台「重复的 xx provider 忽略」 | 两个模块同时接管同一功能入口 | 排前面的生效；调顺序或撤一处 |
| 铃铛按钮全灰 | 没注册通知 provider，或只写了拉列表一个方法 | 4 个方法补齐；老模块见 §4.3⑤ |
| 调用报「请求未绑定」 | onInit 里没调 `create<Module>Client(ctx)` | onInit 里先 create 再发请求 |
| 在页面/组件里又 create 了一个 client | 创建只该发生在 onInit 一次 | 页面里直接 import 裸函数，不要再创建 |
| 控制台「模块 A 正在为 /b 路径创建 client（越界）」 | A 创建了 B 的 client | 由 B 创建并通过 provider 提供能力 |
| 改了契约，前端类型没变 | 没重新生成 | 跑 `ojm api`；生成确定，diff 应只含你改的部分 |
| `ojm api` 报「schema 超出白名单」 | 契约里写了白名单外关键字（`oneOf`/`$ref`/`format` 等） | 改用白名单子集（§3.3）；union 用类型数组、nullable 用 `["string","null"]`；校验放后端 |
| `ojm api` 报「模块 "x" 的端点线上前缀不一致」 | 同一模块的 handler 落在不同前缀下（`register.apiPrefix` 一模块一值） | 把落错目录的 handler 移回 `src/<模块>/api/**`，或拆成独立模块；dev 控制台还会就「认领别人的 client」告警（目录名与 `manifest.name` 不一致） |
| `ojm api` 报错「未发现 openapi.json」 | 没跑 `oj openapi` 生成规范 | 先 `oj openapi -c config.yaml --module-root src -b /api -o openapi.json`（历史布局 `-d api/src`），再 `ojm api`；旧 `contract.ts` 工程须先迁移（见 §3.10） |
| `--check` 报 artifact-stale | 改了契约没重跑 | 重跑 `ojm api` |
| `--check` 报 handler 未登记 | 内置/手写 handler 无契约 | 补契约，或登记豁免清单 |
| 豁免写了 `//` 注释后全部失效 | 严格 JSON 解析失败、静默回退 | 注释写进 `_comment` 字段 |
| 新建后端模块目录后 API 404 | 目录镜像路由未热更 | **重启** `ojm dev` |
| DELETE 返回 405 | 方法名写成了 `delete` | 改成 `del` |
| IM 预览/爬虫只有默认标题（页面 JS 改了没用） | 服务端没做 HTML 注入 | 配 `htmlTransform`（见 §7；单服务 preview 要改到 oj 侧 `server.html_meta`/`server.html_meta_handler`） |
| 配了 `htmlTransform` 但没生效 | 路径写错 / default 不是函数会**启动报错**；能起来却没效果 → 检查该请求是否命中静态层（`/api` 前缀与带扩展名的资源都不过钩子） | 见 §7 的生效范围 |
| 上传报 401 | `headers` 写成固定对象，token 过期 | 写成方法，用时现取（§4.5） |
| 后端菜单用了我的布局名，页面却没壳 | 注册该布局的模块没加载 | 看控制台 `[layout] 未知名布局` 提醒 |
| 后端下发的页面组件找不到 | 下发的组件名必须在框架页面目录里 | 自己模块的页面走模块 `routes` |
| 下线模块后页面没变 | 已渲染的页面不自动换 | 刷新页面 |
| 登录 401 且 msg 不是 `invalid credentials` | `/auth/*` 不在 `anonymous_paths` | 加进工程根 `config.yaml`，重启 |
| 登出/回登录页空白或 404 | 工程缺 `login` 模块（shell 无内置登录回落） | 在 `web.config.ts` 保留 `login` |
| 登录后 / 点 logo 落 React Router 错误边界 | 工程缺 `home` 模块 | 在 `web.config.ts` 保留 `home`（尽量靠前） |
| 通知铃 404 `no route matched`（`/api/notifications`） | 前端 `notification` 模块没加载 / 没注册 `notificationsApi`，回落到内置只读兜底——而脚手架不再提供 root 级 `/api/notifications` 模块 | 保留 `web.config.ts` 的 `notification` 登记，onInit 里注册四方法（模板 `src/app/web/notification/entry.ts`）；后端由 `src/app/api/notification` 提供 `/api/notification/*` |
| `@types/react` / `typescript` 装成 `*` | 宿主 versions.json 未列 | 安装后按实际版本钉死（`*` 不可复现） |
| 迁移账本落后、服务拒绝启动 | release `verify` 闸 | 先 `ojm migrate -d api/dist`（透传自动补 `-c`） |
| `seed.sql` 没生效 / 语法错 | 按 `;` 朴素切分，注释里有分号 | 去掉注释里的分号字面量 |
| 页面图标 / 关闭 × 空白 | 共享资源图标默认值回归 | 重建宿主 shell |
| curl 访问 SPA 路由返回 404 | SPA history 回落要求 `Accept: text/html` | 加 `-H 'Accept: text/html'`（浏览器自带，不是 bug） |
| `oj serve` 启动即退，报 `config uses removed server.* site keys (v0.1.58): api_prefix`（或 `app_path` / `app_prefix` / `static_sites` / `app_spa_fallback`） | 用了 oj v0.1.58 起删除的旧站点键 | 改 `server.api_prefix: /api` 为顶层 `mounts:`（一行=一个 URL 前缀+一个目录，`api`/`web` 恰好其一）：module-root 手写部署加 `{prefix: "/api", api: "api/dist"}`（产物摊到 config 同级时写 `"dist"`），历史布局写 `api: "src"`；迁移完整 YAML 由报错信息给出；详见后端 devkit「mounts 迁移」 |
| 改完 `mounts:` 仍报 `no route matched`（/api/* 全 404） | `api:` 指向的目录不对（相对 config 所在目录） | module-root 指向**产物目录**（`api/dist`；部署摊平后是 `dist`），历史布局指向源码树 `src`；`oj serve` 的 `-c` 指向工程根 `config.yaml`（ojm dev/preview 已内置正确路径）。**module-root 布局的模板故意不写 api 挂载**——源码树由 `--module-root src` 供给、产物树由 `--api-path api/dist` 供给，同时出现会报「module declared in multiple places」 |
| 业务错误恒返回 `{"code":500}`（401/403/409 全变 500） | handler 抛异常被 oj 一律抹成 500，不读 `err.status` | service 抛 `Error & {status}`，handler 经 `respond()` 收口（§1.7-1） |
| dev 起不来，日志一堆 route error（Cannot find module） | handler 相对 import 多写了一层——按**目录**解析不是按文件（§1.7-2） | 按 §1.7 深度表改 |
| 限速/节流/去重窗口在真实请求下永不累积（测试却全绿） | 模块级 `Map`/`let` 不跨请求存活——oj 每请求重建模块（§1.7-3） | 状态落库（模板 0009 先例）或走 oj 持久面 |
| `ojm build` 报 `introspect api.ts: Error: jwt not configured`（dev 模式正常） | 模块级语句触碰运行时全局，introspect 空沙箱里炸（§1.7-4） | 移进 handler 函数体内按需执行 |
| `ojm build` 报「config 里的密封值解不开，已停在出包前：.ojm-tmp-config.yaml」 | 合并产物里有解不开的密文：dev jwt 坏了，或 `config.local.yaml` 覆盖带进了外来 `ENC[...]`（预检兜底——oj build 读不动 config 退出码仍是 0，只 warn 两行） | 报错里附了 oj 原话与「单独验一条」的命令逐条排查；jwt 坏了删 `config.local.yaml` 的 `auth.jwt_secret` 行，重跑 `ojm dev` 重新密封 |
| `ojm build` 报「配置中 /… 是 ENC[...] 密文，但本机没有能解开的私钥」 | tracked config 里有**非 jwt** 的生产密文（如落库加密键；红线，dev 不会用随机密钥重封——否则破坏已加密数据） | 向团队取配对私钥放到 `config/secrets-private.pem`，或在 `config.local.yaml` 覆盖该字段为可解密的明文/ENC |
| 点登录页「企业微信」后页面只闪一下、Network 里一个 auth 请求都没有 | 整页跳转拼成了**站点 base**（根部署下得到 `/auth/wecom/login`，被 SPA 兜底页吞掉） | 改用 `resolveApiBase()` 拼后端端点：`window.location.assign(resolveApiBase() + wecomAuthorizePath(corp))` |
| 企微登录恒 400 `企业微信未配置：config vars 缺少 …` | 部署常量没填全（该来源的凭据任一为空即整体拒服务） | 代开发见 `wecom-daikaifa.md` §2.1，企业内部应用见 `wecom-internal-app.md` §2.1 的凭据表与缺项后果 |
| 在工程里**裸跑 `./bin/oj build`**（绕过 ojm）后，已装方案（含 oj-market）的市场菜单/页面全消失 | ojm 才有「快照已装方案 web 面 → build → 还原」机制；裸 oj build 直写产物树，把已装方案的 `dist/web/modules/` 整体冲掉（安装态本身完好） | 工程内重建一律 `ojm build`；已被冲掉时：`POST /api/oj-market/backfill` 补目录行 → 对每个方案重装同名同版本（web-only 包锁零变更，只补 web 面） |
| 对 `ojm init --yes` 落位的随站 bundle 包（出厂 tgz）按名安装报「市场目录中无方案」 | 随站 bundle 只落 `cdn/` 三件套（首装走 BOOTSTRAP_KEY 免信任），**不写市场目录库行**；按名安装（cdn 源）从目录库解析，查不到即拒 | 先 superadmin 调 `POST /api/oj-market/backfill` 扫 `cdn/` 补录目录行再装；经发布推送或页面上传入库的包无此问题（§11.2） |

---

## §9 参考

业务工程里**没有框架源码**——所有能抄的东西都在你自己的工程目录里：

| 想抄什么 | 抄这里 |
|---|---|
| 带页面的模块（路由 / i18n / order） | `src/app/web/home/entry.ts`、`src/app/web/entry.ts` |
| 接管通知 provider（四方法全量） | `src/app/web/notification/entry.ts` |
| 上传 provider（action + headers 方法） | `src/app/web/personal-center/entry.ts` |
| 无页面模块（`routes: []`） | 同 `src/app/web/notification/entry.ts` |
| handler `.schema` 入参 + 平级 `.response` 出参写法（GET + POST、参数段） | `src/app/api/notification/api.ts` |
| handler 写法（嵌套组列表 / 写入 / 403 归属） | `src/app/api/notification/api.ts`（模块根单文件，`read`/`read-all`/`clear` 子组） |
| 统一异常出口 `respond()`（service 抛 `Error & {status}` → 信封 `json.fail`） | 模板 `src/app/api/_platform/_shared/respond.ts` + 各 handler 用法（§1.7-1） |
| 生成物长什么样（含工厂） | `src/app/web/notification/__client/index.ts` |
| 建表三件套 | `src/app/api/notification/{schema.yaml,manifest.yaml,migrations/}` |
| 全局类型（`window.$message` 等） | 工程根 `env.d.ts` |

另有：

- **后端 handler 手册**：即 `oj-api-dev` skill 的手册——`ojm init` 已装到工程的
  `.claude/skills/oj-api-dev/`（权威源随 oj 二进制分发在 `bin/devkit/`，随 oj 版本更新）。
  写 handler 遇到 `json` / `db` / `kv` / `jwt` / 租户 / 测试的问题查它；
  站点挂载（`mounts`）、密钥信封（`secrets`）、配置变量（`vars`）、跨域（`cors`）、
  schema 校验（`schema_validation`）、`broker` / `tasks` / `oidc` / `ws` 等 oj 侧能力也都在这套手册里。
- **企业微信代开发对接**：本目录 `wecom-daikaifa.md`——八项部署常量（Tier A/B/C）从哪取/怎么填、
  可信域名与可信 IP 备案、首次开通顺序（`suite_ticket` 依赖回调先通）、
  用户 / 开发 / 部署三种角色各自的操作、按错误文案索引的故障速查、与自建应用共存的语义变化。
- **企业微信企业内部应用（自建）对接**：本目录 `wecom-internal-app.md`——五项 `wecom_corp_*` 从哪取、
  回调只填「通讯录同步 → 接收事件服务器」一处、「验证并接入」的四步自检、可见范围决定同步范围、
  单企业私有化的边界（自建应用收不到成员变更事件）、与代开发共存的配置。接企微时按客户形态选一本。
- **框架团队内部**：本目录 `framework-dev.md`（改 `packages/runtime`、`packages/cli` 用，
  业务工程不适用）。

> **oj v0.1.58 起的关键变更**：站点挂载从 `server.*` 的旧键（`api_prefix` / `app_path` /
> `app_prefix` / `static_sites` / `app_spa_fallback`）迁到顶层 **`mounts:`** 扁平表
> （一行=一个 URL 前缀+一个目录，`api`/`web` 恰好其一）。旧键出现即被 `oj serve` fail-fast 拒绝。
> ojm 模板 `config.yaml`（工程根）已落到 `mounts:`，`ojm dev/preview` 的 SPA 深链回落由 ojm 自建静态层负责，
> 不需要 oj 的 spa。详细迁移规则、vars/secrets/cors/schema 用法见 `oj-api-dev` skill 手册。

---

## §10 CLI 子命令参考

`ojm` 暴露两类命令，务必分清（这也是本手册 §7 反复强调的「oj 透传」指的是什么）：

> 每个命令都支持 **`ojm <cmd> --help`**（或 `ojm help <cmd>`）打印该命令的用法与全部选项——
> 记不住参数时直接加 `--help`，不必翻本节。

| 类别 | 命令 | 谁实现 | 一句话 |
|---|---|---|---|
| **ojm 原生** | `init` / `dev` / `build` / `preview` / `api` / `info` / `vendor` / `upgrade` / `merge` / `install` / `list` / `enable` / `disable` / `uninstall` / `trust` / `view` / `keygen` / `sign` / `publish` / `registry` | `ojm` 自己 | 前后端一体工程的脚手架、开发、构建、契约生成、版本/清单、oj 分发、清单合并；方案包安装面与签名信任（install/list/enable/disable/uninstall 见 §11，trust/keygen/sign 见 §12，publish 见 §11.2）；`registry` 是索引/吊销清单/离线包的外置签名与流转；整条 registry 链路（发版 / 安装 / 运维 / 查询）的图文流程见 [`prd/20261026-registry-cli-commands-design.md`](../prd/20261026-registry-cli-commands-design.md) |
| **oj 透传** | `test` / `exec` / `openapi` / `migrate` / `schema` | `oj`（ojm 仅转发） | 这 5 个**就是 oj 的同名子命令**，ojm 只负责定位 `bin/oj` 并补上 `-c config.yaml` |

> **为什么只有这 5 个走透传？** oj 还有 `serve` / `build` / `secret`（`keygen`/`seal` 等）
> 子命令——但它们被 `ojm` **内部调用并附带额外逻辑**（如 `ojm build` 在 `oj build`
> 之后还要做前端全站合并；`ojm preview` 在 `oj migrate` 之后起 `oj serve` 单服务），
> 所以不单独透传给用户，避免绕开 ojm 的工程化处理。需要原汁原味跑 oj 其它子命令时，
> 直接 `./bin/oj <sub> ...`（记得手动 `-c config.yaml`）。

### 10.1 ojm 原生命令

#### `ojm init [dir] [--yes]`

前后端一体工程脚手架。**幂等补缺**：重跑只补缺失文件，**永不覆盖已有文件**
（config、用户代码、`.ojm-api-exempt.json` 都不动）。唯一日常例外：框架自治声明
文件（`env.d.ts` / `types/` 模板下发件）陈旧时覆盖刷新并备份
`.bak`——这些文件属框架、不许手改（2026-12-04 下游实锤：陈旧 global.d.ts 让
`typecheck:api` 整片报错）。`global.d.ts` 以已装 `bin/devkit/global.d.ts` 为单一真源
（缺失时回退 cli 模板副本），`ojm init` 与 `ojm vendor` 都会同步刷新并备份 `.bak`。

- `dir`：目标目录（缺省 = 当前目录 `cwd`）。
- `--yes`：跳过交互确认，直接补缺。

产物见 §1.1（工程根 `config.yaml` + `config/` 证书 + `src/<模块>/{api,web}` 单树 + `bin/`、
`web.config.ts`、两份 tsconfig 等）。`tsconfig.paths.json` 与 `package.json` /
`pnpm-workspace.yaml` / `.gitignore` 由 init **现场生成**（不进白名单，模板目录里那份只服务模板自身）。
模板拷贝按框架内置 `init.include.yaml` 白名单——demo-only 演示模块
与模板自运行产物不在清单内，不会进工程（清单是框架侧文件，工程里看不到，见 §1.1）。
`bin/oj` 缺失时自动经 npm 包 `@oj-bin/oj` 下载（与 `ojm vendor` 同款，受
`MIN_OJ_VERSION` 门禁约束）；下载失败即报错——可先 `ojm vendor`，或把本机 oj
预置进 `bin/` 后重跑（`bin/oj` 已在则跳过下载，init 幂等）。

#### `ojm dev [port]`

启动开发服务器：前端 devServer + 反代 oj 后端（`/api` 前缀转发到 oj）+ 模块重建 + SSE 自动刷新。

- `port`：前端端口（缺省 **5174**；oj 后端端口以工程根 `config.yaml` 的 `server.port` 为准，默认 **9778**）。
- **开发模式快捷键**（仅 **TTY** 终端启用，类 Vite）：
  - `r` 强制重建并热更新
  - `h` 显示帮助
  - `c` 清屏（ANSI 复位）
  - `o` 浏览器打开（默认地址）
  - `q` 退出——前端与后端 oj **一并终止**
- **终止语义**：`Ctrl+C`（SIGINT）/ `kill`（SIGTERM）/ `q` 退出时，ojm 会先关 SSE 通道、
  再 `SIGTERM` 停 oj 子进程、打印「后端 oj 已随前端一起终止」，不留 oj 孤儿占端口；
  极端情况下（3s 未退）升级 `SIGKILL`，并在进程退出时以 `kill()` 强杀作为最后手段，防止 oj 孤儿化。
- 内置 `openapi.json` watch：规范变更 → 自动重跑 `ojm api` → 产物写入 `web/` 触发模块重建 + 刷新。
  **新模块目录的诞生不在 watch 范围**——新建后端模块目录要先重启 `ojm dev`（目录注册发生在启动期）。
- **配置合并（方案 A'，与 `ojm build` 同链路）**：起 oj 前自动供给本机密钥——`config/secrets-{private,public}.pem`
  缺失则 `oj secret keygen`；`config.local.yaml`（gitignored、可手编）缺 dev `jwt_secret` 则随机生成并密封。
  tracked `config.yaml` 与 local 深合并成 `.ojm-tmp-config.yaml`（git 不跟踪、与 config.yaml 同目录）交给
  `oj serve -c`——tracked 里的 prod `ENC[...]` 仅作 prod 资产，jwt 被本机 dev 密文覆盖；**非 jwt**
  的 ENC 解不开会红线报错（dev 不会用随机密钥重封，防破坏已加密落库数据）。

#### `ojm build`

构建后端与前端产物（设计 §5）：

1. **后端**：`oj build`——生成 `api/dist/routes.js`（目录镜像路由 + 参数路由在此确定）；
2. **前端**：模块构建 + **全站合并**到 `web/dist/`（仅 `build` 做清场合并）；
3. **配置**：与 dev 同一条合并链路（见 `ojm dev`）——tracked `config.yaml` + gitignored
   `config.local.yaml` 深合并成 `.ojm-tmp-config.yaml`，`-c` 指向合并产物。全新 clone 的机器只有
   本机 dev 密钥对，tracked 的 prod `ENC[...]`（如 init 密封的 `auth.jwt_secret`）按设计解不开——
   合并链路里 jwt 已被本机 dev 密文覆盖，build 不再误杀；编译本身不需要密文明文，产物也不嵌
   config（部署侧自带）。

> **出包预检（fail-closed）**：合并产物里每条 `ENC[...]` 先 `oj secret open` 试解一把——oj build
> 读不动 config 只 warn 两行、退出码仍是 0（`sql_guard` 关、`tasks` 镜像目录回落默认），ojm 必须
> 在出包前拦住。tracked 里**非 jwt** 的 `ENC[...]` 解不开则红线报错（真实生产数据密钥，dev 不会
> 用随机密钥重封）——把配对私钥放到 `config/secrets-private.pem`，或在 `config.local.yaml` 覆盖
> 该字段。处置速查见 §8 排障表。

> release 下只有 `routes.js` 里的路由存在，目录镜像路由不生效——所以参数路由要先
> `ojm build` 再测（见 §7）。

> **方案可运行性预警（编译期）**：`ojm build` 与 `ojm build --bundle` 在产物写入前扫一遍
> 用户方案契约的四类结构性征兆——① web 方案 `routes[]` 空或全 hidden（菜单无入口）；
> ② entry 根路由无合法 `handle.category` 且 manifest 也无 routes（双空）；
> ③ `requiredPermissions` 引用未声明的权限码（运行时菜单被前置过滤裁掉）；
> ④ 带 api 段 + 页面路由 + 无 health（安装期 smoke 会把页面路由当 API 探针，404 进补偿回滚）。
> 这些是「能构建但装到站点一定跑不出菜单/会被误杀」的坑（2026-12-18 office 事故），
> 默认 **warn 不阻断**；CI 要硬拦设 `OJM_READINESS_STRICT=1`。处置：在 `entry.ts` 根路由
> `handle` 写 `category: "main"` + `title`/`order`（单一真源：manifest.routes 由构建期从
> 路由 handle 派生），权限码在 `permissions[]` 声明，带 api 段的方案声明 `health` 指向
> 真实 API 路由。这是编译期预警，不替代安装链路的正确性。
>
> 另有一项 **error 级 fail-fast**：普通 `ojm build` 也校验方案契约的 `summary` 必填
> （1..200 字符单行非空字符串）——安装期预检与解包两处都会因缺它整包拒装，编译期提前
> 报同样的错。此前该校验只在 `ojm build --bundle` 段生效，普通 build 漏检。

#### `ojm build --bundle [name]`

打包**方案包**（solution bundle，可分发产物；语义细节见 §11）。只组装不构建，先 `ojm build` 再打包。

- `--bundle` 无参：工程根有 `solution.yaml` 则只打根契约（旧单方案行为零变化）；
  否则收集 `src/*/` 下全部**用户方案**契约逐个打包（框架自带方案自动排除，日志注明「框架自带，跳过」）。
- `--bundle <name>` / `--bundle=<name>`：只打 `src/<name>/solution.yaml` 这一份（manifest.yaml 回退）。
- 两段式：全部契约校验通过才开始写盘；零用户方案时报错指路 `ojm new`。

#### `ojm new <name> [--layout container|none] [--api]`

脚手架内生成一份用户方案骨架（module-root 布局）：`src/<name>/solution.yaml` +
`web/{entry.ts,pages/,locales/}`（`--api` 再加 `api/{manifest.yaml,api.ts}`）。
生成即被扫描收录，补产物后 `ojm build --bundle <name>` 直接可打（round-trip）。
非 module-root 布局拒绝（会先要求迁移）；名字撞内置方案 / 保留名 / 已存在目录都会拒绝。
```bash
ojm new crm --layout container   # 建 src/crm/ 骨架
pnpm dev                         # 看效果
ojm build --bundle crm           # 打包
```

> `--layout none` 不生成 `web/` 目录，但 solution.yaml 仍声明 `web.entry`（quirk，2026-11-10 实测）：
> `--bundle` 的成品存在性复核按声明查 `web/dist/modules/<name>/`，须先全量
> `ojm build`（站点构建为声明了 web 的方案合成 stub entry）再打包。


> 生成的 `src/<name>/solution.yaml` 不再写出 `web.route_prefix: /<name>`（与缺省重复），只在
> `web` 段留一行注释；要自定义根路径时取消注释改值即可（见 §13.1.1）。

#### `ojm preview [port]`

生产形态预览（设计 §6，2026-10-19 单服务化）：

1. 启动前 **fail-fast 四查**（缺 oj 二进制 / `config.yaml` / `web/dist/index.html` /
   `api/dist/manifests.yaml` 任一即报错并给补救指引，绝不留下 oj 孤儿）；
2. `oj migrate`（应用待执行迁移，非零退出即退、不起 server）；
3. 生成派生 config `.ojm-preview.yaml`（与 `config.yaml` 同目录；原 config 副本 + upsert `/` web 挂载 +
   `spa: true`；显式 `port` 时覆盖 `server.port`）；
4. `oj serve`（release/js，**单进程同时出 API 与静态**，SPA 深链回落）。

- `port`：preview 端口（缺省用 config 的 `server.port`，默认 9778）；显式传参经派生 config 覆盖。
- ojm 不再自建 http server、不反代、不传 `--app-path`——与「oj serve + web 挂载」的生产公式同形。
- 派生 config 为临时产物，退出三路清理（SIGINT / 进程退出兜底 / 编程式 stop），模板 .gitignore 已收录。
- `web.config.ts` 的 `htmlTransform` 在单服务 preview **不生效**（启动 WARN 指向 oj
  `server.html_meta` / `server.html_meta_handler`）。

#### `ojm api [dir] [--check] [--docs] [--exempt <path>]`

契约代码生成（详见 §3）：消费 `openapi.json`（oj v0.1.73+ `oj openapi` 产物）生成前端 `__client` / 后端 stub。

- `dir`：项目目录（缺省 `cwd`；显式目录必须先存在，否则报错）。
- `--check`：**四重对账**（只读、绝不写盘）：① 生成物同步 ② route 双向对账
  ③ `routes.js` diff ④ WS 路由鉴权（§3.6）。
- `--docs`：聚合 OpenAPI → redoc 自包含静态文档站（离线可看），落
  `<projectRoot>/src/docs/<name>/api`（与模块树同位、树外——不参与模块枚举与 handler 路由扫描，
  杜绝 docs 被当 handler 镜像导致端点翻倍 `wikiDocsDocs*`）。`name` 推导：cwd 为 `src/<name>/api`
  时取父目录名；module-root 单模块时取该模块名；否则回退工程目录名（legacy 布局同形，
  落在 `api/src` 扫描树外）。
- `--exempt <path>`：指定豁免清单，覆盖默认探测顺序 `.ojm-api-exempt.json` →
  `api/.ojm-api-exempt.json` → `api/.ram-api-exempt.json`（旧名回退），§3.8。

生成物重跑即覆盖（eslint 已忽略）；唯一例外是带 `// ojm-api:stub` 指纹的 stub，人碰过则工具永不写删。

#### `ojm info [--all]`

输出版本矩阵（`@oj-module/cli` / `@oj-module/runtime` / 钉版 `@plane/*` / `oj` 二进制）与模块清单。
module-root 下数据源是「扫描 + `web.config.ts` 登记」并集（未登记的用户模块也可见）。
框架自带方案默认折叠为一行计数（`--all` 展开平铺）。
**报障用**：拿不准「工程里到底装了什么版本、哪些模块被登记」时，先 `ojm info` 贴出来。

#### `ojm vendor [tag] [--force]`

下载 / 重装 oj 二进制（经 npm 包 `@oj-bin/oj`，落到 `bin/oj`，不覆盖 config 与用户代码）。

- `tag`：版本号，形如 `v0.1.13` 或 `0.1.13`（缺省追 npm latest）。非法形状即报错（防误把目录当版本）。
- `--force`：即使已存在也重新下载（覆盖旧版本）。

`ojm init` 与 `ojm vendor` 都受最低版本门禁约束（`src/vendor.ts` 的 `MIN_OJ_VERSION`）——
老版本 oj 装不上，保证与最新 oj 对齐。

> **命令面分工（必读）**：四命令按操作对象分成两对——
> **源码面** `ojm init`（搭建脚手架）/ `ojm update`（更新脚手架到最新 + 源码同步 + dist 重编译）；
> **产物面** `ojm deploy`（空目录首装发布二进制/编译产物/干净站点）/ `ojm deploy update`（升级站点编译产物，
> **不碰框架源码**）。升级源码用 `ojm update`，只换产物用 `ojm deploy update`，不要混用。
> **跨版本升级若目标版本改过内置模块源码，须先 `ojm update`（见下方「升级前置」判定），直接 `deploy update` 会被漂移门禁拦下并回滚。**
>
> **`--yes` 契约（三个执行类命令通用）**：不带 `--yes` 时只打印评估报告、**零写入**，并以
> **退出码 2（`UsageError`）报错退出**，不会静默成功——CI/脚本若只评估会拿到非 0，避免把
> 「什么都没执行」误当成部署成功。确认无误后加 `--yes` 才真正执行（退出码 0）。`ojm init` 的
> `--yes` 语义不同（恢复/升级模式，见 §1.9）。

#### `ojm update [dir] [--yes] [--to <version>] [--registry <url>]`

**更新脚手架为最新版本（源码同步 + dist 重编译）**：把已有 ojm 工程的框架源码与二进制同步到
目标版本。按「评估 → 备份 → 换版 → `vendor` 覆盖 `bin/` → `init --yes` 同步内置模块源码 →
`ojm build` 重编译 `dist/` → `cdn/` bundle 刷新」执行；失败自动回滚并报告阶段 + 原始错误 +
备份路径。

- **改动面**：`package.json` 两个 devDep（lockstep）+ `node_modules` + `bin/`（新 CLI 跑
  `ojm vendor` 覆盖）+ `src/` 内置模块（`init --yes` 把 `src/app`、`src/oj-market` 恢复为上游新版，
  会丢弃这两个目录的本地修改，先备份）+ `dist/`（`ojm build` 重编译）+ `cdn/` 随站 bundle。
- **不受影响**：`config.yaml`（需手动合并新顶层键）、自定义模块（如 `src/<你的模块>`）、站点 DB
  数据行——与 `ojm deploy update` 一致，源码同步范围严格限定为框架内置模块。
- **备份**：`.ojm-upgrade/backup-<ts>/`，含顶层文件 sha256 清单 + `src/` 整树 + `dist/` 整树
  （保留最近 3 份）。`src/` 整树纳入备份是因为 `init --yes` 会覆盖内置模块；`dist/` 整树是因为
  `mergeShellSite` 会先 `rmSync dist/`。两者都保证 S3–S6 失败可完整回滚。
- S3（`pnpm add`）/ S4（`vendor`）/ S5（`init --yes`）/ S6（`build`）失败回滚备份（含 `src/`、`dist/`
  恢复）+ 补 `pnpm install`；S7（`cdn/` bundle）刷新失败仅警告。`bin/` 前进-only 不回滚。
- `--to` 锁目标版本（缺省追 `latest`）。`--registry` 私仓场景显式传才转发给 `pnpm add` 并以
  `NPM_CONFIG_REGISTRY` 贯穿 ojm 子进程。`[dir]` 可选，缺省当前目录。
- 空目录请用 `ojm deploy` 首装；只升级编译产物、不同步源码请用 `ojm deploy update`。

#### `ojm deploy [dir] [--yes] [--to <version>] [--registry <url>] [--no-build]`

**空目录直接部署（发布二进制 + 编译产物 + 干净站点）**：目标目录不存在或严格为空时一次性
部署；非空目录拒绝（升级已有站点用 `ojm deploy update`）。流程：评估（只读）→ `pnpm add`
钉版 → 新 CLI `init --yes` 全量脚手架（`src/`、`config.yaml`、证书、`bin/` 二进制与 devkit、
`cdn/` 随站 bundle）→ `pnpm install` → `ojm build` 产出 `dist/`。`--no-build` 跳过最后一步。

- `[dir]` 可选，缺省当前目录；无既有物不备份，任一阶段失败清空目标目录回空并报告阶段
  + 原始错误。
- `--to` / `--registry` / `--yes` 语义同下方 `deploy update`。

#### `ojm deploy update [dir] [--yes] [--to <version>] [--registry <url>] [--no-build]`

**升级站点并同步最新版本**：以已发布最新版本为准，按「评估 → 备份 → 换版 → `vendor`
覆盖 `bin/` → `ojm build` 重建 `dist/` → `cdn/` bundle 刷新」执行；失败自动回滚并报告
阶段 + 原始错误 + 备份路径。

- **改动面**：`package.json` 两个 devDep（lockstep）+ `node_modules` + `bin/`（新 CLI 跑
  `ojm vendor` 覆盖）+ `dist/`（`ojm build` 重建，含站点静态与模块产物）+ `cdn/` 随站 bundle。
- **不受影响**：`config.yaml`、自定义模块、站点 DB 数据行；`src/` 保护根不做源码同步——
  如需把框架内置模块源码同步到最新版本，请用 `ojm update`（会覆盖保护根本地修改，先备份）。
- **备份**：`.ojm-upgrade/backup-<ts>/`，含顶层文件 sha256 清单 + `dist/` 整树（保留最近
  3 份）。`dist/` 整树纳入备份是因为 `mergeShellSite` 会先 `rmSync dist/`，build 失败必须
  能恢复。手写 `config-release.yaml`、`src/.ojm-builtin.json`、`.solutions/trusted-keys.yaml`
  仍不在备份面，升级前自行快照。
- S3（`pnpm add`）/ S4（`vendor`）/ build 失败回滚备份 + 补 `pnpm install`；`cdn/` bundle
  刷新失败仅警告。`bin/` 前进-only 不回滚。
- `--to` 锁目标版本（缺省追 `latest`；不在已发布版本里直接报错）。`--registry` 私仓场景
  **显式**传才转发给 `pnpm add` 并以 `NPM_CONFIG_REGISTRY` 贯穿 ojm 子进程。`--no-build`
  跳过 `dist/` 重建。
- `[dir]` 可选，缺省当前目录（旧 `ojm upgrade` 只认 cwd）。

> **升级前置：先看内置模块源码漂移，必要时先 `ojm update`。** `ojm deploy update` 只换产物、
> 不碰 `src/` 内置模块源码。若目标版本**改过框架内置模块**（`src/app`、`src/oj-market`），
> `ojm build` 的「框架默认模块与上游模板不一致」门禁会**拒绝构建并整体回滚**（版本退回旧版、
> `config.yaml`/`src/` 不变、备份保留、退出码 1）——这是正常 fail-safe，不是命令坏。跨版本升级前：
> 1. 先跑不带 `--yes` 的评估，看输出里的 `保护根相对新版本模板漂移预览：modified=X missing=Y extra=Z`；
> 2. 三项全 0 → 可直接 `ojm deploy update --yes`；
> 3. 任一非 0 → **先 `ojm update --yes`**（同步内置模块源码 + 重编译 `dist/`，源码面升级即完成），
>    之后无需再跑 `deploy update`（再跑只会 up-to-date 短路）。
>
> 实测 0.2.104 → 0.2.202 因 `src/app/api/auth/_shared/session.ts` 跨版本漂移被拦并正确回滚，
> 改跑 `ojm update --yes` 后一次成功。只有源码未变的版本对才适合单独 `deploy update`。

升级完成后用 `ojm info` 核对版本矩阵（cli === runtime）、确认 `dist/` 产物已更新。
手动等价步骤见 newcomer.md §6.A。

> 旧命令 `ojm upgrade` 已移除：空目录首装改用 `ojm deploy`，只升级站点编译产物改用
> `ojm deploy update`，更新脚手架源码（同步内置模块 + 重编译 dist）改用 `ojm update`。

**实战：release 站点从 0.2.95 升到 0.2.100（本仓编译产物 + 本地 registry）**

真实部署（手写 `config-release.yaml`、MySQL、`dist/api/<name>-<ver>/` 布局、已装 wiz-pm /
wiz-plant / oj-market）上的完整顺序；这是文档与实操的偏移清单，照做即可复现：

1. **自备备份**：`ojm deploy update` 只备份 `TOP_FILES` + `dist/` 整树，不含手写 `config-release.yaml`、
   `.solutions/trust`、`dist/web`、`manifests.yaml`。先整树快照到工程外（如 `/data/oj/_backups/`）。
2. **本地编译发布，别直接装 npmjs 同号包**：npmjs 可能已有目标版本但**不含本仓未发修复**。
   用 `scripts/publish-verdaccio.mjs --publish`（runtime build + cli `build:shell` + 守卫测试 +
   `pnpm publish` + 复核）；启动 verdaccio 时**对 `@oj-module/*` 不配 `proxy`**，否则它会代理
   npmjs 的同名版本，脚本判「已发布，跳过」，站点装到的就是上游包。发布后核对 tarball 内
   `templates/` 与 `shell-dist/` 的修复标记。
3. **换版前置**：停 `oj serve`（先停站再动 `bin/`/`node_modules`，规避 ETXTBSY）；工程
   `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 加新版本两条，外层用
   `PNPM_CONFIG_MINIMUM_RELEASE_AGE=0`（`npm_config_*` 不生效），否则 pnpm 12 供应链策略
   拒装刚发布的包。
4. **驱动命令**：老实例自带 CLI 可能没有 `deploy update` 子命令——用新仓 CLI、以实例为 cwd：
   `node <repo>/packages/cli/bin/ojm.mjs deploy update --to 0.2.100 --registry <本地> --yes`。
   `bin/ojm.mjs` 自解析 tsx，不依赖 cwd 的 node_modules。先跑不带 `--yes` 的评估，确认
   `extra=0` 再执行。
5. **`ojm build` 前恢复已装方案面**：`build` 会 `rmSync(dist/web)`，只从
   `dist/api/<name>-<ver>/web/modules/<name>/<ver>` + 根 `.ojm-module.json` 重物化；
   wiz-pm/wiz-plant 等版本目录常缺这两样，须先从 `cdn/<name>-<ver>.tgz` 补 `web/`、
   从 `dist/web/modules/<name>/<ver>/.ojm-module.json` 拷旁车（tgz 内没有旁车）。
   `locales/` 不在恢复范围，build 后从备份回拷；`manifests.yaml` 与 `.bak` 同时对齐。
6. **跨 overlay 化升级的硬坑（0.2.97 分水岭）**：老库没有 `sys_module_overlay` 行时，
   重启后 catch-up 物化会把方案轨条目全删，`modules.json` 只剩内置 `app`，菜单/卡片全丢。
   **补 overlay 行**（name/version/enabled=1/source=solution/face_ref=modules/<name>/<ver>/
   seq 递增/actor/changed_at）后再请求一次市场 `index` 触发物化，确认
   `dist/api/.solutions/overlay-cache.json` 的 `db_seq` 对齐，重启复核清单不再回退。
   也可用 `ojm enable <name>` 生成行，但它会把 oj-market 的 API 锁改回 sidecar 的 web 版本，
   需额外纠正锁版本与 `.bak`。

收尾验收：`/versions.json` = 目标版本、四模块 entry 与 locales 200、市场历史破百取全、
无租户头登录 401（非 400/500）、日志无 ERROR。

#### `ojm merge <out.json> <in1.json> [in2.json ...]`

合并多团队清单：把多个 `web.config.ts` 合并产出的清单合并为一个，输出到 `out.json`。
**注意**：清单先后 = 接管优先级（§4.3②）——合并参数顺序决定谁在前、谁生效。

### 10.2 ojm 封装的 oj 透传命令

`ojm test` / `exec` / `openapi` / `migrate` / `schema` —— **它们就是 oj 的同名子命令，ojm 不重写逻辑，只做两件事**：

1. **定位 `bin/oj`**：缺失给人话报错，指路 `ojm init` / `ojm vendor`；
2. **自动补 `-c`**：当用户没给 `-c` / `--config` 且 config 存在时，自动注入它的绝对路径——
   位置由布局决定（module-root = `<project>/config.yaml`，历史布局 = `<project>/api/config.yaml`），
   不写死，避免布局迁移后静默读不到配置。

> **oj 原生命令 vs ojm 透传的差异，仅此一点**：oj 的 `-c` 缺省是 `./config.yaml`（相对 CWD），
> 而从子目录跑、或历史布局从工程根跑，都会读不到 config。
> ojm 透传替你补上这个绝对路径，**其余参数原样转发**（含 `-d`/`--db` 等 oj 自己的选项，
> ojm 不替你猜）。
> 等价关系：`ojm migrate -d api/dist` ≡ `oj migrate -c <abs>/config.yaml -d api/dist`。

常用示例（参数照写 oj 原版语义）：

| 透传命令 | 说明 |
|---|---|
| `ojm test --anonymous` | 跑后端 handler 测试（oj 测试框架），匿名跑 |
| `ojm migrate --db report` | 应用 / 报告迁移（release `verify` 闸失败会拒绝启动，见 §7） |
| `ojm openapi --check` | 校验 OpenAPI 产出 |
| `ojm schema diff` | 比对 `schema.yaml` 与数据库实际结构差异 |
| `ojm exec "<sql>"` | 在数据库上执行 SQL |

`secret`（`keygen` / `seal` 等）**不在透传集合内**——它不需要 config，需直接 `./bin/oj secret ...`。

### 10.3 本地市场链路：`ojm market` 子命令

`market` 围绕两条链路：**发布**（`publish`/`yank`，缺省远端签名推送到目标站点的市场上传端点）
与**本机演练**（`verify`/`trial`/`walkthrough`，隔离站点跑完整安装，跑完即毁）。
演练产物落在工程根 `cdn/`（本地模拟），发布不经账号口令（签名头 + 信任库 + Ed25519），
CLI 没账号也能发。目标站点的市场目录由站点自己的库承载——不再有索引文件这层人工面。
**脚手架 seed 的 `framework.market_cdn_url` 缺省即相对路径 `/cdn`（本站点自供），起站即市场可用，
无需 setup**；只有指向外部真 CDN 时才需要 `market setup` 改写设置。

> `market setup` 已非必需（见上）；它只剩「指向外部真 CDN」一个场景。
> 想看「这个包到底能不能装」而不污染工程，用 `ojm market trial`（一次性隔离站点，跑完即毁）。
> 每个子命令都能 `ojm market <sub> --help` 单独看帮助。

| 子命令 | 一句话 |
|---|---|
| `ojm market setup [--site-url <站点>] [--user <u> --pass <p>] [--new-pass <p>]` | **外部真 CDN 场景才需要**：把 `framework.market_cdn_url` 改写为绝对地址；账号须 **superadmin**（该设置安全组仅 superadmin 可写，admin 角色会被 403）；首跑若账号处于首次改密期会先自动改密再写入 |
| `ojm market publish [--fixture <name>@<version>] [--real <方案工程>] [--site-url <站点>] [--id <key>] [--key <pem>] [--registry-id <身份>] [--check]` | **缺省链路 = 远端签名推送**：构建 + 包级签名后把 `.sig`/`.tgz` 按序推到站点 `/api/oj-market/cdn/upload`（pair 约束：旁车先行）；不经账号口令（`X-OJM-Key-Id`/`X-OJM-Signature` 头 + 信任库 + Ed25519）；同字节重传幂等，半成功重跑补齐；`--site-url` 缺省 `OJM_SITE_URL` |
| `ojm market yank <name> <version> [--site-url <站点>] [--id <key>] [--reason <r>] [--by <人>] [--restore]` | 远端下线/恢复目录版本（签名鉴权，canonical `market-yank:<站点 registry>:<产品>:<版本>`；仅发布者本人的 key 可操作）；yank 不动已装方案，只摘除目录 + 精确版本安装 409；重复操作幂等 |
| `ojm market verify --file <tgz>` | 离线验**单个包**（不起站点、不装、不要凭据）：manifest 结构 / 包级 Ed25519 验签 / 契约-迁移一致性分列输出 |
| `ojm market trial [--fixture <name>@<version>] [--keep]` | 在一次性隔离站点里跑完整安装，跑完即毁；`--keep` 保留现场供排查 |
| `ojm market walkthrough [--fixture <name>@<version>] [--only <op>] [--keep] [--strict]` | 隔离站点上 14 项全套自检（主链 9：index/install/reinstall/enable/verify/history/upgrade/rollback/uninstall；负向 5：tamper/nosig/badindex/stranger/evil——预期失败口径，防线没拦住才算 FAIL）；AC 表 + 失败文案脱敏落盘 `logs/walkthrough-<ts>.md`；`--only` 单跑验原子性 |

- `--fixture <name>@<version>`：用内置合成包（无需先 build）；`--real <方案工程>`：先 `ojm build --bundle` 再拿真实产物。
- `--id <key>` / `--key <pem>`：包级签名身份（与 `ojm sign` 同体系，默认取 `~/.ojm/keys`）。
- `--check`：离线自检签名（不必靠装失败发现签错）。
- `verify` 的边界声明保留：**校验通过只说明来源与完整性，不构成内容安全性背书**。

**离线包上传（2026-11-10，superadmin / publisher，内网手动升级）**：`POST /api/oj-market/upload?name=<n>-<v>.tgz`，multipart 双文件顺序 `[tgz, sig]` 即协议（oj http 面不透出文件名）。内网站点无私钥场景的入库面：门禁人（superadmin 或 publisher 角色）+ 旁车绑定双锚（服务端重算 sha256 重构包级 canonical 验签，首段 = 旁车自带 registry 身份）；行写语义与 `cdn/upload` 同源（同版本幂等 heal / 异字节 409 不碰盘 / name 所有权首发绑定 / manifestOfUpload 同一管线）；**未审指纹放行入库**（响应 `trusted:false`——目录 ≠ 信任，安装才是信任闸，unknown_key 停 needs_trust 走「信任审核」闭环）。UI 入口：「方案市场 → 发布管理 → 离线包上传」。部署注记：oj `server.max_upload_bytes` 默认 10MB。

---

## §11 方案包：打包与分发

「站点级构建」见 §7；本节讲**方案包**（solution bundle）——单方案的可分发产物与到达站点的方式。
一个脚手架可放多份用户方案（`ojm new` 逐个生成，各自一份 `src/<name>/solution.yaml`），
`ojm build --bundle` 无参时全部打包、逐个校验独立出包；框架自带方案自动排除（名单见
`src/.ojm-builtin.json`，`ojm info` 默认折叠自带模块）。
**从开发到发布的完整过程视角（新手照做版，含签名/私钥纪律与多人各自发包纪律）见本目录
[`publish-walkthrough.md`](./publish-walkthrough.md)**——那份文件同样随包分发、自包含，
发布链路只读它 + 本章即可闭环。

### 11.1 打包：`ojm build --bundle`

```bash
ojm build --bundle            # --out <dir> 缺省工程根 dist/（方案包输出目录，与后端产物 api/dist 无关）
ojm build --bundle crm        # 只打 src/crm/ 这一份；--bundle=crm 等价
# [ojm] 方案包已生成 → dist/<name>-<version>.tgz（多份用户方案时逐份输出，共打包 N 份）
# [ojm] sha256：…（确定性打包：同源同字节）
# 没有可打包的用户方案时：报错指向 ojm new（不静默产出空批次）
```

> `--bundle` 只**组装**，不重跑构建：入包内容取自 `api/dist/<name>-<version>/` 与
> `web/dist/modules/<name>/`——先 `ojm build` 再打包（`--layout none` 方案即靠这步合成
> web.entry 声明的 stub entry，见 §10.1）。

- **契约入口（按优先级）**：`src/<模块>/solution.yaml` ≻ 工程根 `solution.yaml` ≻
  `src/<模块>/manifest.yaml` ≻ 工程根 `manifest.yaml`（方案级；`manifest.yaml` 为旧方案回退）。
  **单模块方案推荐把契约放在 `src/<模块>/solution.yaml`**——契约与它所打包的模块同位，最直观。
  文件名刻意避开 `manifest.yaml`：oj 按 `manifest.yaml` 枚举发现 api 后端模块（§1.2），工程根若放一份
  bundle 契约会污染那条搜索枚举；故用 `solution.yaml` 隔开两条枚举——**后端按 `manifest.yaml` 枚举 api、
  打包按 `solution.yaml` 取契约**，不再冲突。模块级契约同样**只认 `src/<模块>/` 根下、绝不进 `<模块>/api/`**，
  否则会与 oj 的 api 枚举撞车。tgz 内固定写回 `manifest.yaml`（安装侧只认这个名字）。
- **两段式**：先对全部目标契约跑完校验（纯读零写盘），全绿才开始逐个写 tgz——任一校验失败
  dist/ 零增量，报错指名失败方案（发布者不会把半截批次扫进 CDN 索引）。校验项（fail-fast，
  坏清单出不了包）：方案 solution 契约（字段齐全 / 类型白名单 / 保留名 / 键空间 → 可读违规清单）
  → 文件面（`api.tables` ↔ `schema.yaml`、locales 双语齐备）→ 模块级契约 `name` 必须 === 目录名。
- 框架自带方案不参与打包：`src/.ojm-builtin.json` 名单内的模块契约被跳过（逐条日志）；
  该文件由 `ojm init` 从模板白名单派生，**可手改/删除**（删名 = 恢复参与打包），重跑 init 缺失才补写。
  它只是打包排除 / info 折叠提示，**不是安全边界**：文件永不入包，安装侧信任链（签名 + 信任库 + TOFU）与它无关。
- **只出包不签名**——签名见 §12（关注点分离：作者签名是显式动作，不是构建副产品）。
- **web.css 手填废弃（0.2.82）**：契约里 `web.css` 声明值被忽略、仅打印废弃告警——
  安装器部署 web 面时统一**扫描包内版本目录顶层 `*.css`** 自动登记（与站点构建/installed-merge
  同口径）。手填与 vite 产物名脱节是历史上「css 引用 404」的缺陷根源，故收走这层人工面；
  请把该字段从契约删除。`web.entry` 声明的成品存在性复核不受影响，仍然硬校验。
- 产物内 `manifest.yaml` 的 `archive` 段是 **Form A**（仅 `file`）；`sha256`/`size` 由
  file 源上传时点补齐（宿主安装器）或发布通道 Form B 自带。
- **入包红线**：`*.pem` / `*.key` / `*.p12` / `*.pfx` / `.env` 系 / `id_ed25519` / `id_rsa`
  等私钥形态文件禁入包（与 `modules.json` 禁入同款自检，0.2.23 起扩面）——私钥入包即信任根基烧毁。

#### 11.1.1 引用式方案：`api` 段省略 `tables` / `deps`

方案包契约的 `api` 段有两种合法形态：

- **全量形态**：给出 `tables` 与/或 `deps`（外加 `module` / `prefix` / `anonymous` 等），
  契约按全量校验，`api.tables` 须与 `api/src/<name>/schema.yaml` 表集逐一相等（oj 冗余校验同源）。
- **引用形态**：`api` 段只给 `module` / `prefix` 等、**省略 `tables` 与 `deps`**——表与依赖清单
  **引用包内** oj 原生 `<module>/manifest.yaml`（七键清单，tgz 打包时已随包携带）。契约**显式承认**
  此形态（不再仅靠字段可选性漏过），安装期 `extract` 阶段读回该原生 manifest 做占用检测与依赖装配
  （`_platform` 除外）；两字段任一给出即按全量优先。

`ojm build --bundle` 校验通过后会打印一行提示，避免把省略误读成漏配：

```
[ojm] 引用式方案：api.tables/api.deps 缺省，引用包内 api/<name>-<version>/manifest.yaml
       （安装期复核其存在，依赖装配据其回读，非漏配）
```

### 11.2 两种分发源

| 源 | 形态 | 说明 |
|---|---|---|
| **file** | `ojm install dist/<name>-<version>.tgz` | multipart 直传（同目录 `<tgz>.sig` 自动探测随包上传，§12） |
| **cdn** | `ojm install <name>[@version]` | 站点从自己的**目录库**解析（`market_release` 表：product+version 唯一行，含 sha256/size/签名四列/内嵌 manifest），再拉 `cdn/` 字节 |

进目录库（cdn 源可达）有三条入库通道：发布方 `ojm market publish` 签名推送（首选，上文）；
宿主侧 superadmin / publisher **页面上传入库**（内网/气隙交付，发布方包成对递入，见
`publish-walkthrough.md` §4.5）；灾备/存量自愈 `POST /api/oj-market/backfill`（扫 `cdn/` 补录）。
注意随站 bundle（`ojm init --yes` 落位的出厂包）**不在**目录库——按名安装前须先 backfill。

目录库是服务端在**签名推送完成时直写**的（发布方 `ojm market publish` 把 `.sig` 旁车与
`.tgz` 按序推到 `POST /api/oj-market/cdn/upload`，pair 约束：旁车先行、配对成功才写行）——
不再有索引文件这层人工面，也就没有「索引投毒/索引重建竞态」问题。同 `name@version`
同字节重传幂等、异字节 409、方案名绑定首发 key。存量包与灾备恢复由站点
`POST /api/oj-market/backfill` 扫 `cdn/` 自愈（superadmin，幂等可重入）；`.sig` 缺失的
行签名列为 NULL，安装验签 `sig_missing` 硬拒。目录分页读 `GET /api/oj-market/catalog`
（匿名可达），单方案全版本读 `GET /api/oj-market/catalog/detail`（含 yanked 标记）。

**作者侧**：发布 = `ojm market publish --real <方案工程> --site-url <站点> --id <key>
--registry-id <站点 registry_id>`（不经账号口令：签名请求头 + 站点信任库 + Ed25519）；
下线/恢复 = `ojm market yank <name> <version> --site-url <站点> --id <key> [--restore]`。
发布方 key 与 `ojm sign` 同身份体系（`~/.ojm/keys`）。

### 11.3 安装面速览

`ojm install`（file/cdn 双源）→ 站点编排端点 `POST /api/oj-market/install`
（需 superadmin 或 publisher 角色；仅绑定 `market_owner_key` 的归属者只能装卸自己名下方案）→ 十阶段状态机（§7 verify 闸语义的方案版，失败语义见下图）→
任务记录 `.install-tasks/<id>.json`（保留 10 条，800ms 轮询消费面）。市场页族端点
（install/task/index/meta/trust/uninstall…）已全量登记 openapi.json，
前端经 `src/oj-market/web/__client` 消费。

十阶段（阶段名如下）+ 失败语义：

```mermaid
flowchart TD
  A(["POST /api/_platform/market/install"]) --> P["1 preflight 预检"]
  P --> D["2 downloading 下载"]
  D --> V["3 verifying 验签"]
  V --> X["4 extracting 解包"]
  X --> M["5 migrating 迁移"]
  M --> L["6 lock_commit 落锁生效"]
  L --> R["7 registering 登记"]
  R --> W["8 deploying_web 部署前端"]
  W --> RL["9 reloading 热更"]
  RL --> SM["10 smoke 冒烟"]
  SM --> AU["audit 终态审计（恒末位，失败也审）"]
  AU --> OK(["done"])
  V -. "unknown_key 或吊销：预锁段即停，staging 不清场，公钥指纹交人核对" .-> NT(["needs_trust 第五终态"])
  P -. "① 锁前段（preflight–lock_commit）失败：清场重跑，什么都没发生" .-> F(["failed"])
  R -. "② 锁后段（registering–smoke）失败：partial 部分生效" .-> PA(["partial"])
```

- **needs_trust 确认后重试同一安装**即可续跑；一切消费面须把它当**非成功态**渲染。
- **`partial` 不都是失败**：oj 0.1.122+ 首装 11 段全 `ok` 也可以终态 `partial`（`restart_pending`
  正常语义——新模块的路由/模块注册要宿主重启，message 明示待重启段）；重启宿主后 retry 同一条
  install → `done`，冒烟三项（探活 / integrity / 注册一致性）全过。partial 仅在 `reloading` 段
  报 `unchanged` 时才是真失败（对着 dev 装的典型症状）。
- **preflight 含匿名面检查（`anonymous_residual`）**：实际匿名可达的端点必须在方案契约
  `api.anonymous` 里声明（`ojm new --api` 骨架已自带 ping 的声明）；漏声明的包拒装且不可自动重试。
- **preflight 含 RBAC 声明校验**：`permissions[]` / `roles[]` 的命名前缀、`title_key`
  必填、悬空引用双端拒绝——形状细则与注册/管理面见 §11.5。

**随站 bundle 自动收敛（对账即服务）运维口径**（第一方随站 bundle 场景，发布方流程见发布
walkthrough §7.5；**2026-11-07 策略变更：出厂即装**——市场方案默认安装好，升级走发布途径）：

- 触发时点：`ojm dev` / `ojm preview` 后端就绪后自动触发一次（fire-and-forget，幂等）；
  纯 `oj serve` 起站（无 ojm 在环）由首个市场编排请求触发（如 superadmin 打开方案市场页）。
  收敛规则：bundle 比已装新→升级、bundle ≤ 已装→跳过；**永不自动降级**（降级 = 站点产物回滚）。
- 出厂即装前提（全新脚手架自动齐备）：BOOTSTRAP_KEY 预置第一方发布方公钥（免信任确认）；
  dev 形态自动补安装器版本比对真源 `dist/api/versions.json`；重建 modules.json 时自动合并
  已装方案登记（web 面从版本目录重物化）——**例行 build/dev 不再冲掉已装方案的市场菜单**。
- 收敛失败落 `market_history` 审计（operator 记 `bundle-converge`）+ 10 分钟冷却文件
  `modules/.install-tasks/.bundle-converge-cooldown.json`；处置完（如推信任 key）删冷却文件
  即立即重试。
- 卸载第一方市场包会摘掉 `cdn/bundles.json` 意图条目（墓碑）——收敛不再自动装回，
  重装走方案市场页或 `ojm install <name>@<version>`。
- 旧工程注意：市场编排模块需双授权——exec 白名单有它的条目（与 `_platform` 逐字相同）、
  `platform.modules` 列表含它。模板自带（脚手架 0.2.71 起）；旧 config 需手工补，否则
  收敛/安装卡 reloading 段 NotCapable。
- 安装验证的起站形态：release 站点二选一——config 加 api 挂载（`platform.root: dist/api`
  + `- prefix: /api / api: dist/api`，零 CLI 旗标）或 CLI 旗标（`-b /api --api-path dist/api`，
  此形态 web 挂载必须绝对路径）。**不要**用 `--module-root`/dev 形态验证安装：十阶段可全
  done 但重启后方案 api/页面 404（src 树供给不含 dist 产物，装而不达）。

**启停/卸载的 overlay 口径（0.2.97+）**——modules.json 是**物化产物，不是真源，勿手改**：

- `dist/web/modules.json` = 构建基线（源码树模块，构建期产物）+ `sys_module_overlay` DB 表
  （运行时启停/安装/卸载状态）经物化计算出的派生物。**唯一合法写者**：构建面 `ojm build`/
  `ojm dev` 的清单重建；运行面站点物化（site-materialize）。手改会被下次物化整表重算覆盖，
  且手改后缓存序号对不上会被判滞后重算——要停用模块用 `ojm disable`/市场页开关，不是改文件。
- **写序 = 先 DB 后文件**：enable/disable/uninstall 先改 `sys_module_overlay` 行，再触发
  物化重算 modules.json（无 db.tx，顺序补偿 + 唯一索引兜底；中途崩溃残留不一致由下一次
  市场页刷新 riding catch-up 自愈，管理员无感）。
- **卸载是软删**：overlay 行不删，只置 `enabled=0`（审计保留 who/when/old_state）；
  重装走原位更新 + 原子换版，不残留重复行。版本目录与 sidecar 登记仍按原样清理。
- **升级 = 原子换版**：新版本的行启用与旧版本的行停用是同一批次（两行同 seq），
  部分唯一索引保证同名至多一行 `enabled=1`——不存在「双启用」中间态。
- **离线构建 fail-stale**：构建面重建清单时发现 sidecar 的序号落后于
  `dist/api/.solutions/overlay-cache.json` 记录的 DB 序号（上次在线物化的水位）→
  拒绝写 modules.json 并报警——断网不用过期货，联网任一生命周期动作即刷新水位。
- **物化观测**：结构化日志落 `dist/api/.solutions/site-materialize.jsonl`
  （event/actor/db_seq/changed/lag_sec/entries；catch-up 连续失败 5 次有 alarm 事件）。

### 11.4 生命周期命令与站点寻址约定

`install` / `enable` / `disable` / `uninstall` 需 **superadmin 或 publisher** 角色（仅绑定 `market_owner_key` 的归属者只能装卸自己名下方案）；`trust` 的 `ls` 只读，`add` / `revoke` 改信任库仍仅 superadmin。它们都是**瘦客户端**——把请求发到目标站点，本地只做「登录 → 提交 → 轮询任务至终态」并打印结果。三处寻址约定完全一致：

- `--site-url <站点地址>`：缺省 `http://127.0.0.1:9778`；
- `--user <账号>` / `--pass <密码>`：站点凭据；
- 等价环境变量 `OJM_SITE_URL` / `OJM_USER` / `OJM_PASS`（命令行缺省时回退读取，**凭据只走内存不落盘**）；
- `--locale <zh-CN|en-US>`：`install` 专用，切换失败文案双语（默认按站点 locale）。

| 命令 | 作用 | 注意 |
|---|---|---|
| `ojm install <file.tgz \| name[@version]> [--name <n>] [--version <v>]` | 安装方案包（file 直传 / cdn 拉取，见 §11.2），十阶段状态机见 §11.3 | `<name>-<version>.tgz` 文件名推导身份，可用 `--name`/`--version` 覆盖 |
| `ojm enable <name>` / `ojm disable <name>` | 启用 / 禁用已装方案 | 先写 `sys_module_overlay` 行（DB）后物化；崩溃窗由下次市场页刷新 catch-up 自愈 |
| `ojm uninstall <name>` | 卸载已装方案 | DB 软删（行留 `enabled=0`）+ 锁/sidecar/route 清理 + 版本目录移除 + 权限级联；**站点至少保留一个已锁模块** |
| `ojm trust ls\|add\|revoke\|confirm` | 站点信任库管理（§12.2） | `confirm --task <id>` 把 needs_trust 待确认 key 入库 |

> `enable`/`disable`/`uninstall` 失败多半是「站点地址/凭据没给对」或「站点没这个方案」——
> 先 `ojm info` 贴出版本矩阵与模块清单，确认目标站点与方案名无误再重试。

### 11.5 方案自管理角色/权限（声明 → 安装注册 → 管理面 → 多语言）

方案可以自带角色与权限点目录，装进站点后由管理员在「系统管理 → 角色权限」页分配——
**声明属方案契约（`solution.yaml`），不是 `api/manifest.yaml`**（后者是 oj 原生七键清单，
写方案级字段安装期被白名单拒装；见 §1.2）。

**声明面（`solution.yaml`，两段都可选）**：

```yaml
permissions:                       # code 强制 <name>. 前缀；title_key 必填 <name>:perm.*；包内唯一
  - code: wiki.doc.create
    title_key: wiki:perm.doc_create
  - code: wiki.doc.read            # 无角色引用也合法（系统预置点，管理员在管理面自行分配）
    title_key: wiki:perm.doc_read
roles:                             # name 强制 <name>.<role>；title_key 必填 <name>:role.*；
  - name: wiki.editor              # permissions ⊆ permissions[].code（悬空引用双端拒绝）
    title_key: wiki:role.editor
    permissions: [wiki.doc.create, wiki.doc.read]
```

**安装注册（registering 段，唯一出口 `upsertSolutionPerms`）**：

- **title 安装期解析**：`title` 由 `title_key` 经包内
  `web/modules/<name>/locales/<站点默认语言>.json` 解析落库（站点默认语言读 `sys_setting`
  `site.language`，缺省 zh-CN）；ns ≠ 本方案名不越界读；任何解析失败保留原文、**绝不拒装**。
- **title_key 随行落库（展示锚）**：`sys_role.title_key` / `sys_permission.title_key` 存原始 key，
  展示页按当前语言实时翻译、`title`/`code` 兜底。
- **升级即重解析**：新版本 locale 文案改进随升级覆写元数据（title/title_key）；
  存量站点的权限点补 title_key 也是同一条路——**重装同版本方案即触发覆写**。
- **只加法**：声明绑定 insert-if-absent（管理员撤过的绑定不复活）；声明消失 →
  行保留标 `deprecated`（装机告警清单）；**重声明复位 `deprecated=0`**；
  卸载双维级联清理。除该出口外不得直写 `sys_role`/`sys_permission`。
- **落库不产生任何授权**：声明权限点只建目录行，判权仍走角色绑定——别以为把 code 写进
  manifest 就等于拿到权限。

**管理面（`/api/system/*`，需系统管理员——superadmin 或 admin，其余角色 403；`custom`/`wiki.*` 命名空间互斥）**：

| 端点 | 作用 | 红线 |
|---|---|---|
| `GET /api/system/roles` | 角色清单（module 归属 / title+title_key / holders / 已绑权限） | `superadmin` 行前端展示层隐藏（后端原样返回） |
| `POST /api/system/roles` | 建自定义角色 | 机器名强制 `custom.<slug>`；未知权限码 400 |
| `PUT /api/system/roles/bindings?name=` | 整集替换角色↔权限绑定 | builtin 角色硬拒 403；写后按持有者失效判权缓存（撤销即强退） |
| `DELETE /api/system/roles?name=` | 删角色 | builtin 硬拒 403；有持有者 409（`holders` 明细） |
| `GET /api/system/permissions` | 权限点目录（含 deprecated 标记，UI 标灰） | 判权链不过滤 deprecated |
| `PUT /api/system/users/roles?uid=` | 整集替换用户角色（`sys_user_role` 唯一权威源） | 写后失效该用户判权缓存 |

**展示与多语言（「系统管理 → 角色权限」页，`/system/roles`）**：方案角色按当前语言实时渲染
`t(title_key, { defaultValue: title })`；builtin 角色回退框架词典 `system:rolesPage.roleTitle.<name>`；
custom 角色原样显示 title；权限点 tab 同理，title_key 不命中回退裸 code。
`title_key` 引用的键须在方案 `web/locales/{zh-CN,en-US}.json` 双语落齐（打包校验项）。

> 与前端路由权限的关系：路由级 `handle.roles` / `permissions` 与模块级
> `config.requiredRoles` / `requiredPermissions`（§2.4）是**消费端**过滤；本节是**供给端**
> 目录与管理面。判权本身在服务端按 `sys_user_role` → `sys_role_permission` 链路裁决。

---

## §12 签名与信任

方案的发布与安装建立在 **Ed25519 detached 签名 + 站点信任库** 之上。
**硬 fail-closed：未签名包拒装（sig_missing），无任何逃生开关。**
（fail-closed = 校验不过时**拒绝安装**，而不是放行、也不是告警后继续——
信任链上一律不做「先装了再说」的妥协。）

```mermaid
flowchart LR
  subgraph author["作者侧"]
    direction TB
    K["ojm keygen --id 发布方.密钥名"] --> S["ojm sign dist/name-version.tgz --id … --check"]
    S --> PUB["ojm publish 发布目录（索引重算 + .sig 侧车）"]
  end
  subgraph ops["运维侧（站点）"]
    direction TB
    INST["ojm install（file 直传 / cdn 拉取）"] --> VER["verifying 段验签"]
    VER -->|"签名缺失"| E1["sig_missing 拒装"]
    VER -->|"算法 / key_id 命名 / .sig 结构违约"| E2["sig_alg / sig_key / sig_format 拒装"]
    VER -->|"验签不过"| E3["tampered 拒装"]
    VER -->|"信任库无此 key"| TOFU["needs_trust：指纹已随任务提交，待 superadmin / publisher 审核"]
    TOFU -->|"发布管理「信任审核」列表确认（superadmin / publisher）"| LIB[".solutions/trusted-keys.yaml 入库"]
    LIB --> INST
    VER -->|"验签通过"| NEXT["继续 installing 后续阶段（§11.3）"]
  end
  BOOT["模板内置 BOOTSTRAP_KEY（第一方公钥）"] -. "market 方案首装免 TOFU" .-> VER
```

### 12.1 发布流程（作者侧，三步）

```bash
# ① 一次性：拿发布身份。站点有「方案市场 → 发布管理」页时，用页面签发的一次性凭证兑换（key_id 由站点算好下发，
#    CLI 不推导；兑换即作废；失败不落任何密钥文件；与 --id 互斥，同时给 exit 2）：
ojm keygen --credential <token> [--site-url <站点>]
OJM_PUBLISH_CREDENTIAL=<token> ojm keygen

# ①' 旁路：只在没有「发布管理」页（纯自建/离线 CDN）或 CI 临时密钥时自建 key_id——
#    站点侧没有这条身份记录，产品归属与申请人无从追溯，只能靠超管为陌生指纹手工放行：
ojm keygen --id <publisher>.<key-name>   # 私钥 ~/.ojm/keys/<id>/ 永不出目录；--out 指进工程树须 --yes

# ② 每次发布：签名（--id 填上一步拿到的 key_id；产物 = 同目录 <tgz>.sig；--check 离线自检）
ojm sign dist/<name>-<version>.tgz --id <key_id> --check

# ③ 安装/分发：.sig 自动探测随包上传
ojm install dist/<name>-<version>.tgz --site-url <站点> --user superadmin --pass …
```

凭证通道的站点地址：`--site-url` > `OJM_SITE_URL` > `http://127.0.0.1:9778`；兑换端点匿名可达，
不需要 `--user/--pass`。key_id 形如 `<产品名>.<编码后用户名>`（例：`demo-solution.wecom-everpan`），
由站点按申请时的产品名与账号算好。

宿主验签六码（失败文案双语，`--locale` 切换）：`sig_missing`（缺签）/ `sig_alg`（算法
不受接受）/ `sig_key`（key_id 命名空间违约）/ `tampered`（验签不过）/ `unknown_key`
（信任库无此 key → **needs_trust 第五终态**）/ `sig_format`（.sig 结构违约）。

### 12.2 信任库与 TOFU（运维侧）

**TOFU = Trust On First Use（首次使用即信任）**：陌生发布方的第一个包，安装器无法判断
该不该信，于是首装停在 `needs_trust`，把公钥指纹随任务提交，由 **superadmin 或 publisher 角色在方案市场
页面审核**——审核通过才入库，之后同一 key_id 直接放行。信任的建立因此有两条路：**模板
内置的 oj-market 方案**用内置公钥免审核（§12.3），其余来源（含你自己 keygen 的身份、
站点凭证下发的身份）一律走本节的页面审核——凭证只定 key_id 归属，站点在兑换时拿不到
你的公钥，无法代为建立信任。

- 信任库 = `.solutions/trusted-keys.yaml`（key_id → 公钥 + added_at；首次绑定不可改，
  轮换 = 新增 key_id）。
- **TOFU 审核流（2026-11-10 起）**：未知发布方首装 → 任务终态 `needs_trust`（非成功非
  崩溃，staging 不清场），**指纹已随任务隐式提交，无需人工核对**；superadmin 或 publisher 打开
  「方案市场 → 发布管理」，「信任审核」列表列出所有待确认的发布方指纹（方案/版本/
  key_id/指纹），核对后点「确认信任」即入库（该区仅 superadmin / publisher 可见，服务端判权）；
  安装人随后重跑原安装命令续跑：

```bash
ojm trust ls                     # 列已信任 key（含 sha256 指纹分组）
ojm trust add <key_id> [pubhex]  # 直接登记（离线旁路身份的人工放行入口；pubhex 省略时从本地 ~/.ojm/keys/<key_id>/ 派生）
ojm trust revoke <key_id>        # 吊销：阻断新装/升级，不动已装方案
```

### 12.3 第一方 bootstrap key（首装免 TOFU）

平台模板内置第一方发布方**公钥**（`src/app/api/_platform/market/bootstrap.ts` 的
`BOOTSTRAP_KEY`）：信任库文件首次初始化时自动播种一次——**market 方案首装免 TOFU 直接过
验签**。发布时序（平台发行人执行）：`ojm keygen` → 签 oj-market 首发包 → 公钥 + key_id
回填 `BOOTSTRAP_KEY` 随模板发布。播种纪律：库已初始化（含空库）不播种——运维 `revoke`
后不复活。**模板内只有公钥**（packages/cli 全树私钥零命中钉成测试；私钥只活在发行人
`~/.ojm/keys/`）。

---

## §13 方案菜单归组规则

> 适用：写方案（前后端一体模块）时让路由菜单按模块自动分组。归组是**纯视觉层**——
> 归组元数据（`category` / `order` / `module`）的真源是 **`entry.ts` 路由 handle**，因此
> **连 dev 形态（`sys_solution_route` 为空）也会归组**，不再依赖方案路由行就绪。
> 完整心智模型与流水线见 [`menu-rules.md`](./menu-rules.md)。

> **2026-10 起设计已变**：取消「`main` ≥2 条按模块收合成父菜单」的旧归组；改为**单根模块约定**
> （一个方案只有一个根路由，它本身就是第一级菜单），admin 走**路由层真重写**到
> `/system/<模块 root path>/*` 再视觉归组，管理子组与模块根菜单共用 `<模块>:menu.main` 一个 key。
> 完整规则、流水线、`currentActiveMenu`、模块内路径助手见 [`menu-rules.md`](./menu-rules.md)（自包含）。
> **路径写法另见同文件 §7「两个路径空间」**：模块内只产出**路由空间**路径（`/wiki/...`），
> 禁止拿 `window.location.pathname` 做匹配、禁止读 `import.meta.env.BASE_URL`；站点要挂到
> 非根前缀（`/oj`）时改 `web.config.ts` 的 `siteBase` 一项即可，用法与原理也在那一节
> （配好后用 `pnpm verify:subpath` 一键验收：真构建 + 真 `oj serve` + 深链刷新）。

### 13.1 单根模块约定（第一级菜单 = 模块根路由）

一个方案 `entry.ts` `routes` 只有**一个根路由**（如 `path: "wiki"`），它直接渲染为侧栏第一级菜单项；
其余页面是其 `children`。根路由 `handle.title` 用 `<模块>:menu.main`。不要为归组另写分组根路由。

```ts
export default defineModule({
  name: "wiki",
  routes: [{
    path: "wiki",
    handle: { title: "wiki:menu.main", layout: "container" },
    children: [
      { path: "space",       handle: { title: "wiki:menu.space",       layout: "parent" } },
      { path: "admin",       handle: { title: "wiki:menu.admin", category: "admin" } },
      { path: "status/detail", handle: { title: "wiki:menu.statusDetail", category: "hidden" } },
    ],
  }],
});
```

#### 13.1.1 自定义模块根路径：`web.route_prefix`

单根约定下，模块根路由首段默认就是模块名 `name`（即 `web.route_prefix` 缺省 `/<name>`）。
要换根（比如让 `wiki` 模块挂在 `/kb`），在 `src/<name>/solution.yaml` 的 `web` 段声明：

```yaml
web:
  route_prefix: /kb   # 形如 /<小写字母开头，字母数字短横线>
```

构建期 `ojm build` 会把**生效前缀段**（`kb`，去首斜杠）写进 `modules.json` 每个模块条目的
`routePrefix` 字段；运行时模块加载器据此**只改写路由根段**（单根约定下仅首段——
`applyRoutePrefix` 保持原 path 的前导斜杠风格：相对 `wiki`→`kb`、绝对 `/wiki`→`/kb`，
children 不变）。因此**缺省（不声明）= name 时路径字段逐字节不变（零漂移）**，已有模块升级无感。

改写后 `rewriteAdminPaths` 会自动跟随（它从顶层路径推导根），`category: "admin"` 的路由落到
`/system/<前缀>/admin`，菜单归组一并跟随——菜单、深链、模块内跳转、tab 键、admin 提升全部落在
同一个根。

模块内路径**不要硬编码根段**，统一经 `getModuleRoutePrefix(name)` 单点消费（运行时导出，读
`modules.json` 的 `routePrefix`，未声明回落 `name`）：

```ts
// paths.ts：把根段参数化，所有 navigate / Link / matchPath 都从它派生
export const createWikiPaths = (root: string) => ({
  home: `/${root}`,
  space: `/${root}/space`,
  admin: `/${root}/admin`,
});

// 使用时懒取（组件渲染 / 事件处理内），不要缓存到模块顶层常量——
// 模块静态求值期模块表尚未就绪，须等 loadAll 之后才取值
import { getModuleRoutePrefix } from "@oj-module/runtime";
const paths = createWikiPaths(getModuleRoutePrefix("wiki"));
```

> `ojm new` 生成的骨架不再写出 `route_prefix: /<name>`（与缺省重复），只留注释，需要时取消
> 注释改值即可（见 §10.1）。

### 13.2 category 三值语义

`handle.category`：

- 省略 / `""` / 旧 `"main"` → 普通可见菜单项。**`"main"` 不再产生合成父菜单**（扁平 main 归组已取消），新代码直接省略。
- `"hidden"` → 有效路由但**不进菜单**（等价于 `hideInMenu: true`），用于详情页等。
- `"admin"` → 路由层被 `rewriteAdminPaths` 真重写为 `/system/<模块 root path>/*`（运行时 URL 真正归到系统设置），菜单层再被 `groupSolutionMenus` 收进 `/system` 子组 `solgroup:admin:<模块>`；未声明 `layout` 时默认 `container`，显式配置优先。

下游主动导航时调用公开纯函数 `resolveRoutePath(route)` 获取最终 path，不复制重写规则。相对 admin path 会从 `getRoutes()` 生成的绝对 `id` 补全模块根；普通路由 path 原样返回，已重写 path 不重复添加 `/system`。

admin 子树内的后代路由自身不声明 `category`（继承自父级），调用时追加祖先链 `resolveRoutePath(child, moduleRoot, ..., parent)`（链从模块根到直接父级）：重写结果为 `/system + 原绝对路径`（与 admin 嵌套深度无关），原绝对路径优先取已生成的 `id`（index 路由含尾斜杠），无 id 按链拼接；链上无 admin 祖先时仅拼接绝对路径，已重写 id 幂等。

> `/system` 是框架侧断言，方案只标 `category: "admin"`，挂载点交给框架；宿主缺 `/system` 时告警一次。

### 13.3 menu.main 统一 + 路径助手

- 模块根菜单标题与 /system 下的管理子组标题**共用** `<模块>:menu.main` 一个 i18n key（嵌套在 `menu.main`，是模块级标题的唯一真源，缺则构建期 fail-fast）。
- 模块内所有前端路径——`navigate` / `Link to` / `useMatch`·`matchPath` / `currentActiveMenu` / SEO 正则——统一从模块基路径助手（如 `paths.ts` 的 `wikiPath(...)` / `wikiBase`）派生，不散落 `/wiki/...` 字面量；`currentActiveMenu` 必须写绝对路径（指向真实菜单 key）。`tree/bus.ts` 的 room 名是后端 WS 契约，非前端路由，不动。
- 模块基路径的真源是 `getModuleRoutePrefix(name)`（运行时导出，读 `modules.json` 的 `routePrefix`，缺省 `name`）——`paths.ts` 助手应以其为参数，而非写死 `/<name>`；自定义根路径见 §13.1.1。

### 13.4 开发者的该做 / 别做

该做（DO）：

- 在 `entry.ts` 路由 handle 直接声明归组/菜单元数据（**真源**）：
  `{ title: "wiki:menu.space", layout: "parent" }`、
  `{ title: "wiki:menu.admin", category: "admin" }`
- 模块只设一个根路由，根 `title` 用 `<模块>:menu.main`；`manifest.yaml` 的 `routes[]` 不必手写（构建期从 handle 派生覆盖）。
- 在 `locales/{zh-CN,en-US}.json` 里补嵌套的 `menu.main`。
- `admin` 路由统一 `category: "admin"`；模块内路径走 `paths.ts` 助手，`currentActiveMenu` 写绝对路径且从助手派生。

别做（DON'T）：

- 为归组父菜单手写额外分组根路由；用 `category:"main"` 想「归到一组」（扁平 main 归组已取消）；
- 直接写中文 `label`/`title`（必须 i18n key）；假设 `/system` 的 key/结构；给 hidden/禁用路由指望进菜单；
- 把 `currentActiveMenu` / `Link to` / `useMatch` 写成散落全路径字面量（统一走模块基路径助手）；
- 手工双写 `manifest.yaml` routes[] 与 entry.ts handle（单一真源是 entry.ts）；改 `tree/bus.ts` room 名当路由。

---

## §14 组织架构与通讯录（直接用现成底座，别自己搭）

站点内置一套组织架构底座：**部门 / 成员 / 归属权**由 `_platform` 内核负责，外部通讯录
（企业微信，将来 LDAP）只是往这套底座灌数据的**适配器**。模块的活儿只有两种：
**读**（谁在哪个部门）或**算**（某部门含下级一共有谁）。

命中任一条就来本章，别另起一套：

| 需求 | 该用 | 别做 |
|---|---|---|
| 页面要选人 / 选部门 | 共享读面 `/api/_platform/org/*`（§14.2） | 自己查 `users` 全表、前端自己拼树 |
| 通知 / 审批要「某部门及其下级的所有人」 | `POST /api/_platform/org/resolve`（或后端直调 `resolveUserIds`） | 前端拉全树、在 JS 里递归 |
| 只是「找个人」 | 通讯录 `searchContacts`（§14.6） | 拿组织架构树当通讯录用 |
| 要给组织架构接一个新来源（LDAP / 钉钉 / HR） | 领域层适配器接点（§14.5） | 另建一套表；或把外部字段写进 `sys_department` |

### 14.1 数据在哪：两张租户表 + `users` 加三列

| 表 | 关键列 | 语义 |
|---|---|---|
| `sys_department` | `id` / `parent_id` / `name` / `name_en` / `order_no` | 结构：**`parent_id` 是本地 id，不是外部 id** |
| | `origin` / `origin_id` | 归属权 + 外部主键。唯一约束是 `(tenant_id, origin, origin_id)` |
| | `sync_visible` / `deleted` / `seen_job_id` | 同步态：可见性只由同步轮次维护；软删只由外部源的删除事件置；`seen_job_id` 是墓碑回收的正面证据 |
| `sys_dept_member` | `user_id` / `dept_id` / `order_no` / `is_leader` / `is_main` | 多对多。**全是本地 id，与来源无关**——接任何适配器都不用动这张表 |
| `users` | `activated` / `position` / `external_status` | 见下方第二段 |

两条必须记住的语义：

1. **`parent_id` 是本地 id**。本地手建的部门可以和同步来的部门混挂在一棵树上，外部重构层级
   也不会打乱你本地的结构。
2. **`origin` 是归属权，不是「来源标签」**。`local` = 本站管理员全权 CRUD；
   `wecom` / `ldap` / `sso` = 对应适配器管辖。**任何同步与回收只作用于自己 `origin` 的行**——
   这是「本地建的部门不会被第一轮同步抹掉」的根本机制，也是适配器可插拔与本地 CRUD 能共存的唯一原因。

`users` 那三列的用途别搞混：`activated` 是「**这个号被真人用过**」的证据（管理员建号 / 各来源登录
建档置 1，**同步建档默认 0**）；`position` 是职务；`external_status` 是外部源的在职状态快照
（**绝不自动改写 `is_forbidden`**，否则会和本站管理员的手动启停互相覆盖）。

### 14.2 后端复用：共享读面（推荐直调领域函数）

7 个端点，全在 `_platform` 模块下（前缀 `/api/_platform`）：

| 端点 | 出什么 | 关键参数 |
|---|---|---|
| `GET /org/tree` | 部门**平表**（前端按 `parentId` 组装）+ 成员数 | `scope` |
| `GET /org/departments` | 部门平铺分页（大企业别一次拉全树） | `scope`、`parent`（`0` = 只取根层）、`keyword`、`page`、`size`≤200 |
| `GET /org/members` | 成员分页 + 部门名路径 | `scope`、`dept`、`includeSub`、`keyword`、`page`、`size` |
| `GET /org/user` | 某人的部门路径 / 主部门 / 职务 | `scope`、`uid`（不给即自己） |
| `GET /org/picker` | 人 + 部门混合（选人组件一次拿全） | `keyword`（**必填且 ≥2**）、`limit`≤50 |
| `POST /org/resolve` | 部门（含子部门）→ `userIds`（去重升序） | body `deptIds` / `userIds` / `includeSub` |
| `GET /org/is-member` | 某人是否在某部门（含子部门）下 | `dept` 必填、`uid`（不给即自己） |

**两级门禁**（默认最小集，要全量请申请权限点）：

- `scope=self`（默认）：只看「我在哪」——我所在部门 + 它的祖先链，以及这些部门里的直属成员。
  **不含兄弟部门**：组织架构含层级 + 人名，比通讯录敏感得多，且同步会把「从未登录本站、
  无从同意」的全员灌进来。
- `scope=all`：全量，需权限点 `platform.org.read.all`（`superadmin` / `admin` 天然通过）。

三条硬限制（踩了只会觉得「接口坏了」）：

- 限速 60 次/分/人（键 `org:<uid>`）；批量场景用 `resolve` / 分页，别循环打单条。
- `keyword` 一律 ≥2 字：读面是**枚举面**，单字能把整份名册拖走——与通讯录同一条红线。
- `includeSub` 在 `self` 档**只对「我所在部门」生效**：对祖先部门请求展开会 **400**。
  这是刻意的——祖先一展开就是整棵子树，等于绕过自身路径限制；宁可报错也不静默截断成
  「看着对其实少人」的结果。

字段口径：读面**一律不出** `origin` / `is_leader` / `external_status`，且**返回字段与 `scope` 无关**。
消费方不用按档位分支解析——归属与在职是管理语义，不归消费面。

**后端直调**（同进程内，不走 HTTP，省一次序列化与鉴权）：

```ts
import { resolveReadFace, resolveUserIds } from "#/_platform/_shared/service/domain/org-read";

async function post() {
	await respond(async () => {
		// 登录态 → 租户自洽 → 限速 → scope 解析 → all 档验权限 → 算可见集，一次做完
		const reader = await resolveReadFace((http.query as Record<string, unknown>).scope);
		const userIds = await resolveUserIds(reader, { deptIds: [42], includeSub: true });
		return { userIds };
	});
}
```

`resolveReadFace` 是那 7 个端点**共用的守卫入口**——自己写 handler 也用它，别重抄一遍守卫
（重抄必然长歪；它内部的顺序是「先租户自洽再限速」，伪造租户头的人不该消耗别人的限速窗口）。

> ⚠️ 跨模块别名要在**自己模块** `manifest.yaml` 的 `deps` 里声明 `_platform: ^0.1.0`，
> 否则 `oj build` 构建期直接报错（§1.8）。这是「跨模块依赖」的门禁，不是可选的注释。

### 14.3 前端怎么用：给自己的模块出端点，别借别人的 client

前端模块能 import 的只有三类（§2.6），**别人的 `__client` 与 `#/_platform` 都不在其中**。
所以前端消费组织架构的唯一正路是「借壳」：

1. 在**自己模块**的 handler 里调 `resolveReadFace` + 需要的那几个读函数（§14.2）；
2. 跑 `oj openapi` + `ojm api`，生成本模块的 `src/<模块>/web/__client/index.ts`；
3. 页面用本模块 client 调。

多一层 handler 换来三件事：接口形状由**你自己的契约**决定（只出页面要的字段）、框架内部实现不进你的
bundle、契约变更走你自己的版本号。仓库里 `src/app/web/system/pages/departments` 的组织架构页就是这条路的
另一个方向（它消费的是管理端 `/api/system/departments`，见 §14.4）。

### 14.4 管理端 CRUD：只有「管组织架构」的模块才该碰

管理端在 `system` 模块下，一律 `assertSystemAdmin` 门禁：

| 端点 | 用途 |
|---|---|
| `GET /api/system/departments` | 部门平表 + 成员数（**含**不可见与软删壳，管理员要看全量） |
| `POST` / `PUT` / `DELETE /api/system/departments` | 增 / 改 / 删（本地部门才可删；**有子部门或有成员时拒绝**而不是级联删） |
| `PUT /api/system/departments/move` | 改父节点 |
| `PUT /api/system/departments/reorder?id=&direction=up\|down` | 同级部门上移 / 下移（按 `order_no DESC, id ASC` 与相邻兄弟交换序号；首尾越界 400） |
| `POST /api/system/departments/detach?id=` | **「转为本地维护」**：`origin` 改为 `local`，此后同步不再改写这一行 |
| `GET` / `POST` / `PUT` / `DELETE /api/system/departments/members?id=` | 部门成员的增删查改 |

四条归属规则（写在领域层，绕不过去）：

1. **本地的行**（`origin='local'`）：全权 CRUD。
2. **外部源的行**：结构字段（名称 / 层级 / 删除）**不可本地改**——改了下一轮同步就被覆盖，
   所以直接拒。加人/移人不受限：「谁在这个部门」本站始终可调。
3. **要接管某一行**就用「转为本地维护」（`detach`）；反向操作（转回外部源）**不提供**——
   转回去后下一次同步立刻按源口径改写，语义不可控。
4. **删本地部门是软删壳还是真删**：本地删除走真删（有子部门或仍有成员则 400 拒绝，须先移出成员、
   删除子部门）；`deleted=1` 只由外部源的删除事件置，两者别混用——「看不见」和「没了」不是一回事。
5. **结构约束（对齐企业微信帮助中心 17413）**：部门名 ≤ 64 字、同级同名互斥、层级深度 ≤ 15、
   总部门数 ≤ 30000、单部门节点数 ≤ 30000；`move` 禁止把父部门挂到自己的子孙下（判环）。
   这些约束写在领域层，管理端 UI 与后端共用一套口径。

### 14.5 自己写一个源适配器（企微是现成范本）

领域层**完全不认企微**：所有写路径都以「源」为参数。新适配器只需实现「取快照 → 喂给这几个函数」，
领域层与读面一行都不用改。

| 接点（`#/_platform/_shared/service/domain/...`） | 用途 | 纪律 |
|---|---|---|
| `org::upsertDepartment({ origin, originId, parentId, name, orderNo })` | 按 `(origin, origin_id)` 幂等写部门，返回本地 id | 只写结构字段；**不动** `sync_visible` / `deleted` / `origin` |
| `org::upsertMember({ userId, deptId, ... })` | 按 `(user_id, dept_id)` 幂等写成员关联 | |
| `org::markSeen(origin, deptIds, jobId, deps)` | 标记「本轮同步命中」，并把 `sync_visible` 拉回 1 | 必带 `origin`，否则会误伤本地行 |
| `org::reconcileHidden(origin, jobId, deps)` | 墓碑回收：上一轮见过、这一轮没见 → 置不可见 | **只在调用方确认本轮完整（零跳过）后调用** |
| `org::markDeleted(origin, originId, deps)` | 外部源侧的删除事件 → `deleted=1`，**级联整棵子树** | 这是 `deleted=1` 的唯一写入点 |
| `users::upsertSourceUser({ username, displayName, source, corpId })` | 外部源建档，返回 uid | `activated=0`（目录档）；已「转为本地维护」的行一个字段都不改 |

**一次全量同步的顺序**（照抄即可）：

```
抢锁（本地租约，可抢回崩溃残留）
  → 遍历部门：upsertDepartment → markSeen
  → 遍历成员：upsertSourceUser → applyMemberDetail（写姓名/职务/在职 + 部门关联）
  → 只有「本轮完整且零跳过」才 reconcileHidden
  → 放锁，记录统计
```

三条禁令（每一条都对应一次真实事故形状）：

1. **墓碑回收前必须确认本轮完整**。上游抖一下就被读成「这些部门被删了」，表现是组织架构大面积消失。
   权限类错误（接口无权限）要**计数并跳过**、限流类要退避重试，别混进「完整」的判据里。
2. **事件增量是加速器，不是权威**。事件处理**任何失败都不回非 `success`**——上游拿不到 `success`
   会重推三次，而重推补不回一次已经判死的失败，只会让企业管理员在后台看到「应用安装失败」；
   真正的兜底永远是下一轮全量同步。这条与「回调必须回 `success`」是一体两面。
3. **别复用别家的任务表**。企微那对 `wecom_sync_job` / `wecom_sync_lock` 带 `corp_id` / `agent_id` 列，
   LDAP 直接复用会被这两个字段绑死——**先另建 `ldap_sync_*` 把模型跑通**，两个源都成立再谈泛化
   （泛化要改已发布的迁移，代价远大于两张小表）。

**接 LDAP 前必须先回答的问题**：oj 的 `axis("ldap")` 有没有等价 `ldapsearch` 的遍历能力。
现状 `auth/.../ldap-login` 只有**认证**、没有目录同步；没有 search 就只能裸连或自带 client。
这是开工第一天的第一个问题，别边写边猜。

**验收**（这组断言能同时证明「适配器隔离」与「本地 CRUD 保底」）：
LDAP 侧改名 / 删人后，`origin='ldap'` 的行跟着变，而 `origin='wecom'` 的行与本地手建的行
**一行不动**；本地手建的部门没有被同步覆盖。

### 14.6 通讯录 ≠ 组织架构

| | 通讯录 `searchContacts` / `contactDetail` | 组织架构读面 `/org/*` |
|---|---|---|
| 形状 | 扁平（id / username / 显示名；详情才给 email / 头像） | 层级（部门树 + 成员归属 + 部门路径） |
| 谁可见 | 登录即可，`keyword` ≥2、限速 | 登录 + `scope` 门禁（默认只看自己那条路径） |
| **只出活人** | ✅ 只出 `activated=1` | 出全部可见成员（含同步灌进来的目录档） |
| 典型用途 | 「找个人」「选人」 | 「算收件人」「按部门做访问控制」 |

通讯录那条「只出 `activated=1`」不是优化而是**红线**：同步会把从未登录本站的全员建档，
若通讯录也出这批号，任何登录账号都能用 `keyword`（60 次/分）把整份企业名册遍历走。
所以「同步来的号不出现在通讯录里」是**正确行为**，不是 bug——要全员可见，让那个人先登录一次，
或者走组织架构读面（有 `scope` 门禁）。

### 14.7 症状 → 病根 → 药方

| 症状 | 病根 | 药方 |
|---|---|---|
| 读面 403「该部门不在可见范围内」 | `scope` 是默认的 `self`，那部门不在你自己那条路径上 | 换成 `scope=all`（需 `platform.org.read.all`），或改问自己所在部门 |
| 读面 400「只展开自己所在部门」 | `includeSub` 撞上了祖先部门或兄弟部门 | 只在「我所在部门」上展开；要全量就申请权限点 |
| `oj build` 报 `#/_platform/...` 找不到模块 | `manifest.yaml` 的 `deps` 没声明 `_platform` | 加 `_platform: ^0.1.0` |
| 同步后本地手建的部门「不见了」 | 适配器漏了 `origin` 条件（`markSeen` / `reconcileHidden` 都必带） | 带上 `origin`；回收只在完整轮次执行 |
| 管理员改不动某个部门（400） | 该行 `origin` 不是 `local` | 先「转为本地维护」（`POST /api/system/departments/detach?id=`） |
| 组织架构页有人、通讯录搜不到他 | 那人是同步建档（`activated=0`），从没登录过本站 | 正确行为，见 §14.6 |
| 同步进度条一开就 429 | 限速按「单片 12 秒打满 → 天然 5 次/分」配平（给 10 次余量），自己并发打就超了 | start/cancel 串行驱动；status 不限速，可 1~2 秒轮询 |

---

## 附录：章节目录

| 章 | 内容 | 什么时候读 |
|---|---|---|
| §1 工程结构 | 脚手架产物（module-root 单树）、两处产物根、两个模块体系、目录镜像路由、重启边界、建表三件套、迁移与 seed、handler 五红线、`#` 别名与 TS 投影 | 新人第一遍；改后端目录结构 |
| §2 写前端模块 | 目录、两步注册、entry.ts 形状、路由 handle、import 红线、共享依赖钉版 | 加页面 / 加模块 |
| §3 契约与代码生成 | `.schema` 入参 + 平级 `.response` 出参、生成物契约、命令、豁免清单、DDD 判据、**§3.10 旧 contract.ts 工程迁移** | 加接口；从旧工程迁移 |
| §4 接管框架内置功能 | provider 机制、通知 / 上传 / 菜单三案例 | 接管通知铃、头像上传、动态菜单 |
| §5 布局与插槽 | 内置布局、容器外壳、自定义布局、插槽、响应式、偏好 | 改页面外壳 / 适配 |
| §6 i18n 与样式 | 命名空间 i18n、样式约定 | 加文案 / 改样式 |
| §7 构建与发布 | build / preview、htmlTransform、verify 闸 | 发布前 |
| §8 排查 | 五步排查法、症状速查表 | 任何「没生效」 |
| §9 参考 | 可抄的工程内文件、oj-api-dev 手册指引 | 找范本 |
| §10 CLI 子命令参考 | ojm 原生命令 vs oj 透传命令；`market` 子命令（本地模拟 CDN） | 查命令用法；`ojm <cmd> --help` 看单命令帮助 |
| §11 方案包：打包与分发 | build --bundle、Form A/B、分发源、索引规范、引用式方案（api 段省略 tables/deps，引用包内原生 manifest）、**方案自管理角色/权限（声明/注册/管理面/多语言 §11.5）** | 发布方案包；方案要自带角色/权限目录 |
| §12 签名与信任 | keygen/sign/install 发布流程、信任库、TOFU、bootstrap key | 首次签名发布；管理信任 |
| §13 方案菜单归组规则 | 单根模块约定（根路由=第一级菜单）、自定义根路径 `web.route_prefix`（构建写 modules.json、运行时只改根段、getModuleRoutePrefix 单点消费）、category 三值（普通/hidden/admin）、admin 真重写 `/system/<模块 root>/*` + 视觉归组、menu.main 统一、模块内路径助手、开发者 DO/DON'T | 写方案要让菜单按模块分组、admin 归系统设置 |
| §14 组织架构与通讯录 | 内置底座（两张租户表 + `users` 三列）、共享读面 7 端点与两级 `scope` 门禁、前端怎么「借壳」出自己端点、归属权四条规则与管理端 CRUD、源适配器接点与三条禁令（企微为范本，LDAP 前置）、通讯录与组织架构的分工 | 页面要选人/选部门、通知要按部门算收件人、要接新的组织数据来源 |
