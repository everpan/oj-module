# oj TS API 开发手册

适用版本：API 面 v0.2（二进制版本号见 `oj --version`）

本手册写给**用 oj 框架开发业务项目**的开发者与 AI agent，内容包括：怎么组织模块、
怎么写 `api.ts` / `ws.ts` handler、怎么用注入的全局对象、怎么写测试、怎么配服务、
怎么构建发布与日常运维。
oj 是把 V8（deno_core）嵌进 Rust 的低代码后端框架：业务逻辑用 TS handler 编写，
运行时注入 `json` / `db` / `http` / `kv` / `blob` / `bus` / `es` 等全局对象，
所有响应统一套 `{code,msg,data}` 信封写回 HTTP。这里说的「信封」就是那层固定的
JSON 外壳：`code` 是状态码、`msg` 是消息、`data` 装业务数据。本手册随版本包 `devkit/`
一同独立发布，内容自洽（不依赖 oj 仓库内路径）；API 签名以同目录 `global.d.ts` 为类型权威。

> **上下文独立性**：本文档（及同目录 `scenarios.md` / `SKILL.md` / `README.md`）随
> `devkit/` 单独分发。文中示例路径（`src/...` / `tests/...` / `config.yaml` 等）均相对
> **你的项目根**；完整可运行样例（sample 项目）见 oj 仓库
> `sample/` 目录（github.com/everpan/oj-bin）。

目录：1 快速开始 / 2 项目结构与模块约定 / 3 模块数据层 / 4 编写 api.ts /
5 导入解析 / 6 全局对象 API 参考 / 7 响应信封与错误码 / 8 鉴权与多租户 / 9 测试 /
10 配置 config.yaml / 11 构建与发布 / 12 运维要点 / 13 安全红线与已知限制

> **想直接抄代码**：同目录 `scenarios.md` 是场景速查（公开分享页匿名读租户数据 /
> SPA 深链回落与每页 meta / 测试库隔离 / LIMIT 分页陷阱 / 匿名路径通配），
> 每篇都是「配置 + 代码 + 验证 + 常见坑」。本手册讲「有什么、为什么」，场景集讲「怎么写」。

## 1. 快速开始

> 何时读我：第一次接触 oj，要从零跑通一个请求。

### 前置

二选一拿到可执行物：

- **发行包**：解包 `oj-v<version>.tar.gz`，得到 `oj`（主程序）、`plugins/<平台>/`
  （cdylib 插件）、`devkit/`（本手册）。
- **自建**（仓库内）：`cargo xtask build` —— 以 release 构建并归置
  `bin/oj` + `bin/plugins/<host-triple>/`。注意本项目禁止 debug 构建。

### 证书必配（无逃生口）

证书校验强制开启：`server.public_key_path` 与 `server.certificate_path` 缺任一路径，
启动直接报错退出，没有任何 config / CLI 开关可跳过。用 `oj-cert` 工具生成三件：

```bash
cargo run -p oj-cert -- gen -o config --days 365
# → config/private.pem（私钥，仅签发端保管，勿放服务器）
#   config/public.pem（公钥，放服务器）
#   config/cert.jws （JWS 证书，放服务器）
```

config 指向其中两件（公钥 + 证书）：

```yaml
server:
  public_key_path: "./config/public.pem"
  certificate_path: "./config/cert.jws"
```

### 最小项目

```
myproj/
├── config.yaml
├── config/
│   ├── public.pem
│   └── cert.jws
└── src/
    └── hello/
        ├── manifest.yaml
        └── api.ts
```

`config.yaml`（全部字段可省，仅证书两路径必配；生产建议显式写端口）：

```yaml
server:
  port: 9778                       # 监听端口（代码默认即 9778；<1024 属特权端口）
  public_key_path: "./config/public.pem"
  certificate_path: "./config/cert.jws"
db:
  default: "sqlite://db.sqlite"    # 相对 config 所在目录；缺文件自动建空库
```

`src/hello/manifest.yaml`（`name` 必须等于目录名，违反启动失败）：

```yaml
name: "hello"
desc: "第一个模块"
version: "0.1.0"
```

`src/hello/api.ts`：

```ts
export default {
  get() {
    json.ok({ hello: "oj" });
  },
};
```

### 启动与验证

```bash
./bin/oj serve -c config.yaml --api-path src
# 仓库内：先 cargo xtask build 产出 bin/oj，再从仓库根执行同形命令
# v0.1.85：模块不在 src 首层时改用 --module-root（子树内递归发现 manifest.yaml）
./bin/oj serve -c config.yaml --module-root services
```

`serve` 按 `--api-path` 目录**自动判定模式**：目录里有 `dist/manifests.yaml`（即「构建锁」，
记录每个模块锁定用哪个版本）就跑 release——跑预构建的 `.js`，不转译；否则是 dev——服务
`.ts` 源码，按需转译，改文件即生效。
启动时日志会写判定结果（`dev/ts` / `release/js` / `static-only`）、模块清单和路由统计
（`method-row / pattern / api file` 计数，v0.1.27 起替代逐行路由表）；
路由错误与冲突仍逐条打出具体 method/pattern/文件。
**终端默认静默（`server.console_log` 缺省 false）**。启动时会打一行日志路径的提示，
随后一切输出只落盘。想让终端同时输出，加 `--console-log` 或配 `server.console_log: true`。
**例外**：启动失败的最终退出原因总是直写终端（console 关闭也不例外），便于立即调整。
**后台运行**：加 `--daemon` 脱离终端（unix 用 setsid，windows 用 DETACHED_PROCESS），
stdio 重定向到空设备，父进程打印子 pid 后退出。日志照常落 `server.logs_dir`，停机用
`kill <pid>`。unix 上父进程会**等子进程就绪信号**（30s 上限）：子进程监听绑定后才打印
`daemonized (pid …)` 并退 0；启动失败（config/证书/插件/端口任一环节）父进程**带真因
报错并非零退出**——不再有「报了 daemonized 但其实没起来」的假成功。自带 glibc 发行包
的 re-exec **直接 exec 随包 ld-linux + `oj.bin`**：子进程从 fork 后第一个 exec 起全程
跑随包 glibc，不经系统 `/bin/sh`（宿主 sh/coreutils 异常不再能静默杀死 daemon 子进程）。
**准入门（v0.1.58）**：`mounts:`（config + CLI 折叠后）为空 → 退出并提醒。挂载目录的
存在性在**装配期**统一检查。「装配期」指启动时把配置、插件、路由拼起来、请求还没进来的
那个阶段；「fail-fast」指这个阶段一发现问题就立即报错退出，不带病启动。重复前缀或目录
缺失的报错里都含挂载序号与前缀。

验证信封返回：

```bash
curl 'http://localhost:9778/v1/api/hello/'
# → {"code":0,"msg":"ok","data":{"hello":"oj"}}
```

### 交付（release）跑法

```bash
./bin/oj build -d src -o dist        # 生成 dist/<module>-<version>/ + manifests.yaml 锁 + tgz
./bin/oj migrate -c config.yaml -d dist          # release 默认 verify 门禁：先迁移后启动
./bin/oj serve -c config.yaml --api-path dist
```

**多库项目**（config `db:` 声明了 `default` 之外的命名库）：上面前两条默认只作用
`default`，其余库要加 `--db <name>` 逐库各跑一遍（`oj test fixture` / `oj schema diff` 同旗标）。
模块各自绑不同库（`manifest.yaml` 的 `db:`）时，还须配 `--module` 逐组合跑——见
`scenarios.md` 场景 6。

构建细节见第 11 章；完整可跑样例见 oj 仓库 `sample/` 目录（github.com/everpan/oj-bin）。

## 2. 项目结构与模块约定

> 何时读我：建新项目或新模块前。

### 源码树（dev 服务目录）

```
<project>/
├── config.yaml          # 服务配置（第 10 章）
├── ext_boot.js          # 可选，运行时创建期加载一次（扩展全局对象，§6 末）
├── src/                 # dev 服务目录（release 用 dist/，见第 11 章）
│   ├── user/            # 首层子目录 = 模块名
│   │   ├── manifest.yaml          # 模块清单（必配）
│   │   ├── schema.yaml            # 声明式表结构（有表模块必配，第 3 章）
│   │   ├── migrations/            # 手写迁移 {seq:04}__{desc}[.方言].sql
│   │   ├── fixtures/              # 演示数据，仅 oj test / oj test fixture 灌入
│   │   ├── _shared/validate.ts    # 无 api 文件 → 纯工具代码目录，不产生路由
│   │   ├── account/api.ts         # → {base}/user/account/
│   │   ├── profile/api.ts         # → {base}/user/profile/
│   │   └── profile/detail/api.ts  # → {base}/user/profile/detail/（任意深度）
│   └── order/
│       ├── manifest.yaml
│       └── list/api.ts            # → {base}/order/list/
├── tests/               # L1 测试（*.test.ts，第 9 章）
└── node_modules/        # 裸 specifier 解析起点（第 5 章）
```

约束：

- **首层子目录 = 模块**，每个必须有 `manifest.yaml`；缺失启动失败。
- 任意深度的子目录放 `api.ts`（dev）/ `api.js`（release）即成为一条路由；
  没有 `api` 文件的目录不是路由，可作共享工具目录（如 `_shared/`）。
- 同目录可放 `ws.ts` 产生一条 WebSocket 路由（第 4 章）。

#### 模块根可配置：`--module-root`（v0.1.85）

模块不必再钉在 src 首层。给 `--module-root <dir>` 即在该目录子树内**递归**找
`manifest.yaml`，命中即停（不再深入，模块根互不嵌套；跳过 `node_modules` 与点目录、
不跟随目录符号链接）：

```bash
# 存量 monorepo：模块在任意深度的目录下，目录名只作定位
./bin/oj serve -c config.yaml --module-root services
# services/user/api/manifest.yaml（name: user）→ GET {base}/user/…
# services/order/api/manifest.yaml（name: order）→ GET {base}/order/…
```

- **模块身份取 `manifest.yaml` 的 `name`**（产物目录 `dist/<name>-<version>/`、锁键、
  tgz 名、URL 前缀、`#/m/x` 别名解析，全部按 name）；目录名与 name 不必一致。
- **URL 前缀由 `prefix` 决定**（见下节），dev 与 release 同口径。
- `-d`/`--api-path` 与 `--module-root` **互斥**（clap 层报错）——两者都是「源码树根」。
- 显式指定却命中 0 个 manifest → 非零退出（`no manifest.yaml under module root …`，
  下一步：确认该目录是后端源码树根）；指向 release 树（含 `manifests.yaml`）同样
  fail-fast——`--module-root` 只认源码树。
- 树内就地 build 过的 `dist/`（与模块根同级或在下层）会被扫描**整棵跳过**（锁目录剪枝）：
  产物里的 manifest 是原样副本，不跳过会把同一模块重复登记成第二个模块根。

### manifest.yaml（模块清单）

```yaml
name: "user"        # 模块名：平铺树（-d src）须等于父目录名；--module-root 下任意（递归发现）
desc: "用户信息相关，记录账号、地址等个人信息"
version: "0.1.0"
# prefix: "sys/user"  # 可选（v0.1.85）：URL 前缀，可含 / 分段；缺省/空串 = 用 name
# tables: [account]   # 有表模块必配：拥有的表清单（与 schema.yaml 双向一致 S005）
# deps: { user: "^0.1.0" }  # 跨模块表访问声明（ownership_guard 校验依据）
# config: {}        # 可选，本模块的其他设置
```

- 平铺树（`-d src`，不带 `--module-root`）：`name` ≠ 目录名 → 启动报
  `manifest name "x" != directory name "y"` 退出（防止模块名与路由脱节）——
  **与既往行为一致**。
- `--module-root` 递归模式：`name` 不再受「== 目录名」约束（发现期改过白名单
  `[A-Za-z0-9_-]`——它要进产物目录名与路由 pattern）。
- **`prefix`（v0.1.85）**：该模块 URL 的第一段（们）。缺省或空串 = `prefix = name`；
  非空时允许 `/` 分段（如 `sys/user`），每段 `[A-Za-z0-9_-]`，禁空段 / `.` / `..` /
  首尾斜杠——前缀进路由 pattern，不得借路径段逃逸挂载根。**全局唯一**：两个模块
  （含默认 = name 的）争同一条 URL → 拒启
  （`url prefix "x" declared by both module "a" (…) and "b" (…)`）。
  URL 因此由前缀而非目录结构决定：`<prefix>/xxx/yyy/api.ts` → `GET <prefix>/xxx/yyy`，
  dev 与 release 一致。
- **同一口径覆盖 `ws.ts`（v0.1.87）**：模块根内的 `ws.ts` 同样取
  `{prefix}/{模块根内路径}/ws`——`src/wiki/api/ws.ts`（manifest 在 `src/wiki/api/`）
  → `GET {base}/wiki/ws`，**不是** `{base}/wiki/api/ws`（`api` 是模块根即布局分隔符，
  不是路由段）。v0.1.86 及以前 WS 多出这一层，前端按文档连即 404。
- **`jobs:`（v0.1.159，REQ-CQ-01）**：模块级定时任务声明（可选），每实例均投递、
  由 `jobs.*` DB 租约网关去重（每租户每轮至多一次 + 可恢复）。字段：

  ```yaml
  jobs:
    nightly:
      cron: "0 2 * * *"        # 5 段 cron（与站点 crontab 共用解析器）
      handler: "./jobs/nightly.ts"  # 模块内存在的相对 .ts/.js
      tenantScope: per-tenant # per-tenant（默认）| global
      overlap: skip           # skip（默认）| queue
      timeoutMs: 600000       # 单轮超时，缺省 600000，须 > 0
  ```

  `jobs:` 经结构检查 **S010** 静态校验（cron 5 段、handler 存在且未越出模块根、
  overlap/tenantScope 枚举、timeoutMs > 0、job 名安全），非法在 `oj build --check`
  / 启动前置拦截。同名 job 被站点级 `crontab.yaml` 与模块 `jobs:` 同时声明 →
  启动 fail-fast（站点 crontab 是单机权威 `resume` 闸，模块 jobs 每实例投递，二者
  语义不同不可同名）。handler 内在副作用前用 `jobs.check` 比对 fence，详见 §6「jobs.*」。

### seed.sql / seed.<方言>.sql（可选，v0.1.121 起分方言）

- 模块 seed 启动时对 `default` 库重放（**三方言**；建库结构演进归
  `migrations/` / `schema.yaml`）。
- **按文件名选方言件**：`seed.sqlite.sql` / `seed.mysql.sql` / `seed.pg.sql`
  （标签同迁移文件，注意 pg 写 `pg` 不是 `postgres`）。同一目录内
  **方言件胜出、`seed.sql` 兜底、绝不双跑**：有 `seed.mysql.sql` 就只跑它，
  `seed.sql` 被跳过（启动日志 warn 列出被跳过的文件）。
- 只有**别的方言**的 seed（如只有 `seed.mysql.sql` 却在 pg 上启动）→ 跳过并 warn，
  不报错；文件名不规范（`seed.postgres.sql` / `Seed.Sql` / `seed..sql`）→ 忽略并
  warn 提示规范名，`oj check` 报 S006。
- 语句按 `;` 切分 → **语句内不得含分号字面量**。
- 幂等 INSERT 保证可重复执行（每次启动都重放）：通用件写 sqlite 惯用法
  `INSERT OR IGNORE INTO …`，引擎按目标方言自动改写（mysql → `INSERT IGNORE`、
  pg → 句尾 `ON CONFLICT DO NOTHING`）；`OR REPLACE` / `ON CONFLICT` /
  `ON DUPLICATE KEY` 不翻译。**方言件可用本方言原生幂等写法**（sqlite 件：
  `OR IGNORE` / `OR REPLACE` / `ON CONFLICT`；mysql 件：`INSERT IGNORE` /
  `ON DUPLICATE KEY`；pg 件：`ON CONFLICT`），S006 按文件所属方言判定，
  不会把 mysql 写法拿到 pg 件上误判。
- 成功日志打印实际执行的模块、锁版本、相对路径与方言：
  `seed ok module=… version=… file=… dialect=mysql stmts=N`。
- **release 模式（v0.2.9 起）只重放 `manifests.yaml` 锁定的活跃版本目录**：历史版本目录
  残留不再触发旧 seed（避免升级/重启后旧角色权限回弹）；`oj migrate --with-seed` 同口径。
  空锁 `{}` / 坏锁 / 锁指向缺失或软链的版本目录 → **fail-closed**（退出码 1，错误文案形如
  ``release mode: <dir>/manifests.yaml missing or empty — run oj build first``），绝不回退
  扫描历史版本；活跃版本目录不得是软链。热更复用（空锁 = 卸载全部）不重放 seed。
  dev(TS) 树无锁（`manifests.yaml` 整个文件不存在即判 dev，`--module-root` 有索引覆盖按索引模块根、否则按首层模块目录扫描；此时日志
  `version=` 为空串 `""`，因 dev 模块目录名不含 `-<version>` 后缀）。
- `oj build` 不执行 seed（构建零磁盘副作用，db 用内存库）。

### dist 产物布局（预览）

```
dist/
├── manifests.yaml        # 模块 → 锁定版本（release 按此加载）
├── user-0.1.0/           # 版本目录 = <module>-<version>
├── user-0.1.0.tgz        # 确定性发布包
└── …                     # 多版本目录可共存
```

版本目录内部结构、锁语义与发布流程见第 11 章。

## 3. 模块数据层

> 何时读我：模块要建表、改表、跨模块取数、接存量库时。
> 运维视角的完整 runbook 见 `docs/migration.md`；这里只写开发要点。

### 心智模型

- **声明为源**：每模块可选 `schema.yaml` 声明自己拥有的表。启动 / `oj migrate` 时自动
  收敛到声明（**安全前向**：缺表 CREATE、缺可空列 ALTER ADD、缺索引 CREATE INDEX）。
- **演进靠迁移**：无法安全推导的变更（NOT NULL 列新增、疑似改名、类型变更、数据回填）
  一律 fail-fast 并打印迁移模板——手写 `migrations/{seq:04}__{desc}[.{sqlite|mysql|postgres}].sql`。
- **账本记账**：平台表 `_oj_migrations` 是「账本」，记录每个模块已经应用过哪些迁移
  （`module` 列区分模块）；带方言后缀的文件只在对应方言的库上执行。
- **表归属**：schema.yaml 喂归属图（表 → 模块，同表双声明拒启 S002）与 `SchemaRegistry`
  （`db.table()` 列白名单）；跨模块表访问须 manifest `deps:` 声明。

### schema.yaml

```yaml
tables:
  account:
    pk: id                                    # 可选；主键列须在 columns 声明；联合主键写 pk: [a, b]
                                              # （联合主键不支持 autoincrement；reconcile 对缺失主键列 fail-fast）
    columns:
      id: { type: integer, autoincrement: true }
      name: { type: text, null: false }
      role: { type: text }
```

- 列类型最小集：`integer | bigint | text | boolean | double | blob`；`null` 缺省可空。
- 与 manifest `tables:` 双向一致（S005）：声明了表就要进 manifest，反之亦然。

### 三层 SQL 文件

| 文件 | 时机 | 纪律 |
|---|---|---|
| `migrations/{seq:04}__{desc}[.方言].sql` | 启动（auto）/ `oj migrate` | 只前向；账本 `_oj_migrations`（`module` 列区分模块）；序列空洞/乱序 S007 报错 |
| `seed.sql` / `seed.<方言>.sql`（模块级） | 每次启动重放 / `oj migrate --with-seed`（v0.1.125，随安装即时灌） | 方言件（`.sqlite` / `.mysql` / `.pg`）胜出、`seed.sql` 兜底，**绝不双跑**（v0.1.121）；幂等 `INSERT OR IGNORE`（方言件可用本方言原生幂等写法）；按 `;` 切分，语句内不得含分号字面量（S006）；语句前置 `--` 注释行允许（v0.1.66 起，改写判定先剥注释）。`--with-seed` 新入口另有 fail-closed 运行期白名单（只放行幂等 INSERT，见下节） |
| `fixtures/*.sql` | 仅 `oj test` / `oj test fixture` 灌入 | 演示/测试数据，不进 release 产物 |

### 命令

| 命令 | 用途 |
|---|---|
| `oj migrate -c config.yaml -d <dir>` | 应用待执行迁移（`--baseline`：存量库接入，≤head 记为已应用不执行） |
| `oj migrate --with-seed -c config.yaml -d <dir> [module]` | （v0.1.125）迁移成功后，对同一批模块（含 `--module` 过滤）紧接着重放各自 `seed.sql`，严格 migrate→seed；v0.1.142 起 seed 随 `manifest.yaml` 的 `db:` 绑定逐组落到各绑定库；opt-in，与 `--baseline` 互斥，详见下节 |
| `oj schema diff -c config.yaml -d <dir>` | 声明 vs 实库对账（D001 漂移 / D002 未声明表），只读，漂移 exit 1 |
| `oj test fixture -c config.yaml -d <dir>` | 灌 `fixtures/*.sql` 演示数据（dev/test 用，不进 release 产物）。v0.1.52 起有**幂等门禁**：非幂等 INSERT（判据同 S006）灌入前报错，改 `INSERT OR IGNORE` / `ON CONFLICT DO NOTHING` 写法即可重复灌 |
| `oj openapi -c config.yaml [-d dir] [--base B] [-o out.json]` | 从路由表生成 OpenAPI 3.1（dev 内省 `.route` / release 读 `dist/routes.js`），打印或落盘（v0.1.43）；v0.1.52 起 dev 分支内省失败同样 fail-fast（对齐 release，不再静默缺路由）；**v0.1.70 起补齐响应侧**：`.schema.response`（v0.1.72 起亦可写平级 `.response`，优先级 动词 `.response` > 组 `.response` > 动词 `.schema.response` > 组 `.schema.response`）→ `responses.200`（外裹 `{code,msg,data}` 信封）、每个 operation 与 spec 根带 **`tags: [<module>]`**、生成前审计全部 `.schema`（非法契约不再原样进 spec）、`operationId` 重复即报错、**v0.1.73 起 `del` 动词归一为 `delete` 操作键**（OpenAPI 3.x 只认标准 HTTP 方法） |
| `oj build --check` | 只跑结构检查 S001–S009 不落盘（CI 门禁）。S009（v0.1.159）：api.ts 不可被模块内 import |
| `oj openapi -c config.yaml --check` | 生成物与已提交 `openapi.json` 比对，键序规范化后不一致即非零退出（CI 漂移门禁，v0.1.43）；`--check` 时 `-o` 为待比对文件，缺省 `<dir>/openapi.json` |
| `oj mcp -c config.yaml [-d dir \| --module-root root] [--base B] [-o mcp/mcp-server.js]` | （v0.1.110）离线生成零依赖 Node.js stdio MCP server（内嵌 tool 数组 + dispatch 表 + spec_hash）；运行时 env：`OJ_BASE`（必）、`OJ_TOKEN`（Bearer，选）、`OJ_TENANT`（租户值，config 声明租户头时）；路由变更须重新生成 |

三条数据类命令（`migrate` / `test fixture` / `schema diff`）都按模块 `manifest.yaml`
的 `db:` 绑定路由（v0.1.142；`db:` 段此前只是运行期路由）：每个模块的迁移 / fixtures /
schema 收敛 / `--baseline` / `--with-seed` 落到它绑定的 config `db:` 段 profile，
无绑定 = `default`；绑定库未声明 → 装配期 fail-fast 点名模块与库名。`--db <name>`
（v0.1.21）从 v0.1.142 起是**过滤器**：只跑绑定到该库的模块（未声明的库名照旧报错；
已声明但无绑定模块报 `--db "x" 无绑定模块`——**不再**把全部模块灌进指定库）。
多库项目一条 `oj migrate` 即可全覆盖，收尾按组打印 `→ db "<name>"` 供核对。

### `oj migrate` 输出格式与模块定向

**`--format json`**（机器可读，安装器/CI 收敛用）：continue-and-collect——单模块失败**不中断**其余模块，
全部结果聚合成**一行 JSON** 打到 stdout（人读行改走 stderr，保证 stdout 纯净可解析）。输出契约：

```json
{ "results": [ { "module": "modA", "ok": true,  "applied": [ { "version": 1, "name": "init" } ] },
               { "module": "modB", "ok": false, "error": "at seq 1: ..." } ],
  "error": null }
```

- `results[]`：每模块一条；`ok=false` 时 `error` 携**脱敏后**原因（凭据段 `<scheme>://***@host`，
  同 `secret::redact` 语义）。装配期（开库/目录解析）全局失败则 `results` 为空、`error` 携原因。
- `applied[]`：本轮**新应用**的迁移（`version`/`name` 与账本一致，`name` 即 `V{seq}__{desc}` 的
  `{desc}`）；幂等重跑为空数组；`--baseline` 记账不执行 → 空数组。
- 退出码：任一模块失败即非 0（人读格式同样）；安装器**必须校验 exit code**，不能只凭 JSON 解析成功。
- 错误脱敏：`error` 字段里的 `<scheme>://user:pass@host` 一律抹为 `<scheme>://***@host`（host/端口保留），
  纯文本逐字节原样——日志/报错绝不外泄库密码。失败位点：`error` 形如 `at seq {账本最高 seq+1}: …`
  （该模块账本空时即 `at seq 1:`），点名首败迁移序号。

**`--module <M>`**（定向迁移）：两级匹配，命中唯一才收——
① 裸模块名精确匹配（dev 树目录名即裸名）；② 未命中时按 dist 版本目录名 `<module>-<version>`
定向（release 锁聚合形态 `<dir>/<m>-<v>/`）。**不解析 `<m>-<v>` 字符串**（version 可含 `-` 如
`0.1.0-beta`，拆分有歧义），直接对已发现目录名匹配：`--module modA` 与 `--module modA-1.0.0`
在 release 下等价只动 modA。多库项目：`--db X --module M` 逐组合跑（场景 6）。

### `oj migrate --with-seed`：迁移后同批重放 seed（v0.1.125）

补 U7 缺口：过去 `ojm install` 装完带 seed 的模块，要等**下次冷启动**（`app.rs` 的
`!reused` 门禁）才灌 seed 数据。加 `--with-seed` 后，一条命令把迁移与 seed 一起做完：

```bash
./bin/oj migrate --with-seed -c config.yaml -d dist              # 全模块
./bin/oj migrate --with-seed -c config.yaml -d src --module books  # 定向单模块
./bin/oj migrate --with-seed --format json -c config.yaml -d dist books  # 安装器/CI
```

- **执行顺序严格 migrate→seed**：迁移全部成功提交后，才在**同一条命令、同一目标库连接**
  上重放 seed（seed 的 INSERT 目标表须由迁移先建好，与冷启动顺序一致）。迁移有任一模块
  失败即**整轮跳过 seed**。
- **作用域 = 迁移的同一批模块**：复用 `s.modules`（`--module` 过滤同样生效），每个模块
  只在自己的模块根 `pick` 本模块的 `seed.sql` / `seed.<方言>.sql`；不整树扩散、不跨模块
  串台、不递归子目录。无 seed 文件即 no-op。
- **opt-in、缺省关**：不传旗标行为逐字节不变；与 `--baseline` 互斥（同参即 clap 报参数冲突）。
- **幂等**：seed 走 `INSERT OR IGNORE` / `INSERT IGNORE` / `ON CONFLICT DO NOTHING` 等
  幂等写法，重复执行不翻倍；修复 seed.sql 后重跑本命令即安全重试。
- **fail-closed 运行期门禁（新入口纵深防御）**：`--with-seed` 只放行**幂等 INSERT**，拒绝
  DDL / `UPDATE` / `DELETE` / `REPLACE` / `PRAGMA` / `ATTACH` / 事务控制 / `INSERT … SELECT`
  等一切其它语句头（含 `/*x*/ DROP TABLE t` 这类行首注释绕过——语句头取
  `code_tokens(stmt)[0]`）。执行前对全部 seed 文本**完整预扫**，任一语句不合规即整轮拒绝、
  **零副作用**。方言以**目标库**为准；冷启动既有 S006 仍按文件方言，两者互不干扰。
  这是 opt-in 新入口的纵深防御，不是针对已签名恶意包的完整沙箱。
- **JSON 契约**：`--format json` 在保留 `results` 的前提下，顶层新增可选 `seed` 对象
  （**不污染** `results`，顶层 `error` 仍只表迁移装配失败）：

  ```json
  { "results": [ { "module": "books", "ok": true, "applied": [ { "version": 1, "name": "0001__init" } ] } ],
    "seed": { "results": [ { "module": "books", "ok": true, "file": "seed.sql", "dialect": "sqlite", "stmts": 3 } ] } }
  ```

  `seed.results[]` 逐模块一条：`ok` / `file`（仅文件名，不含绝对路径）/ `dialect` /
  `stmts`（本轮执行语句数）/ `error`（失败原因，脱敏、裁剪）。**seed 失败使整条命令退非 0**，
  并在 **stderr 前置人类可读诊断**（`oj migrate --with-seed 失败：…` + 重试指引）——下游
  安装器以 `code !== 0` 为成败真源、先于 JSON 解析返回，故 stdout 的 `seed` 字段主要面向
  运维 / CI 直跑；未加 `--with-seed` 时输出不含 `seed` 字段。

> **交付边界**：本轮只交付 oj-bin 侧 CLI 能力。下游 `ojm install` 尚未在 `buildMigrateCmd`
> 传入 `--with-seed`，`platform.exec` 白名单（argv 逐 token 精确模板）与 `MIN_OJ_VERSION`
> 也需联动，装完即数据面就绪的安装端到端闭环留待下游单独交付——运维 / CI 直跑本命令
> 不受影响。

### 门禁配置（第 10 章 server 表）

- `server.migrate_on_start`：`auto`（dev 默认，启动即应用）/ `verify`（release 默认，
  账本落后拒启 M004，报错附 `oj migrate` 命令）/ `off`。
- `server.ownership_guard`：`warn`（默认，跨模块表访问仅告警）/ `deny`（未声明 deps
  拒绝执行，500 附修复指引）。灰度建议：先 warn 观察日志，声明补齐后切 deny。
- **无主表语义**：模块未部署时其表无主，运行时不设防（部分部署/灰度属设计语义）。

### 跨模块取数（deps）

```yaml
# manifest.yaml
deps:
  user: "^0.1.0"     # 模块名 → 版本范围；裸 SQL join 对方表前必须声明
```

误报逃生门：SQL 注释 `/* oj:allow-table=x,y */`。

### 回滚

schema 回滚**没有自动机制**（refinery 语义，只前向）：破坏性变更前备份数据文件；
反向变更手写新 seq 迁移前向执行。应用回滚 = `dist/manifests.yaml` 指回旧版本目录 + 重启。

## 4. 编写 api.ts

> 何时读我：写第一个 handler 时。

### 动词 → 方法名映射

`api.ts` 导出一个对象，键是 HTTP 动词对应的方法名：

| HTTP 动词 | 方法名 |
|---|---|
| GET | `get` |
| POST | `post` |
| PUT | `put` |
| DELETE | `del` |
| PATCH | `patch` |
| HEAD | `head` |
| OPTIONS | `options` |

**DELETE 的方法名是 `del`，不是 `delete`**——写错时该请求返回 405
（`method DELETE not allowed`）。注意这是**运行期**命名；`oj openapi` 的生成物
（v0.1.73 起）会把 `del` 归一为 OpenAPI 标准操作键 `delete`（operationId 同步
`..._delete`），下游 client 方法名为 `deleteXxx()`。

### 两种 handler 写法

**写法一：同步函数 + `.then().catch()`**。方法体同步返回，异步调用走 Promise 链；
runtime 会泵 event loop 直到所有 Promise 落定后再写回响应（摘自 `src/user/account/api.ts`）：

```ts
function get(): void {
  const id = Number(http.param("id", 0));
  db.table("account").select(["id", "name", "role"]).where({ field: "id", op: "eq", value: id })
    .all()
    .then((r) => json.ok(r))
    .catch((e) => json.fail(500, String(e)));
}
export default { get };
```

**写法二：`async` 函数**（driver 会 `await fn()`；摘自 `src/news/api.ts`）：

```ts
export default {
  async post(): Promise<void> {
    const b = http.body as { text?: string };
    await bus.publish("news", { text: b?.text ?? "hello" });
    json.ok({ published: true });
  },
};
```

两种写法等价可用；同一文件可混用。响应一律通过 `json.ok` / `json.fail` 统一返回（第 7 章）。

### 请求体 http.body

解析规则：空 body → `null`；能按 JSON 解析 → 对象/数组；否则 → UTF-8 字符串。
multipart 请求时 `http.body` 是文本字段对象（`{name: value}`），文件走 `http.files`（第 6 章）。

```ts
const b = http.body as { name?: string };
if (!b.name) { json.fail(400, "name required"); return; }
```

**二进制帧（v0.1.16，仅 WS `message` 钩子）**：客户端发 Binary 帧时 `http.body` 为
`null`（不做 UTF-8 有损转换），原始字节一律走 `http.bodyBytes()`（文本帧同样可用，
返回原始帧字节）：

```ts
// ws.ts：帧型忠实回显（可运行案例 src/echo-bin/ws.ts）
export default {
  async message() {
    const text = http.body; // 二进制帧为 null
    ws.send(text === null ? await http.bodyBytes() : text);
    // Uint8Array → Binary 帧（0x2）；string → Text 帧（0x1）
  },
};
```

### 路由：目录镜像与 `.route` 参数路由

URL = `{base}/{module}/{...path}/{feature}/` → `<dir>/{module}/{...path}/{feature}/api.ts|js`。
尾斜杠有无皆可；`{base}` = api 挂载的 `prefix`（v0.1.58 挂载模型；缺省挂载即 `/v1/api`）。

handler 函数挂 `.route` 属性即**替换**目录镜像路由，支持 matchit 语法
（摘自 `src/user/item/api.ts`）：

```ts
function detail(): void {
  const id = Number(http.param("id", 0));
  if (!(id > 0)) { json.fail(400, "id required"); return; }
  db.table("account").select(["id", "name", "role"]).where({ field: "id", op: "eq", value: id })
    .all()
    .then((r) => (r.length ? json.ok(r[0]) : json.fail(404, "no such account")))
    .catch((e) => json.fail(500, String(e)));
}
detail.route = "{id}";
export default { get: detail };
```

| 语法 | 匹配 | 示例 |
|---|---|---|
| `{id}` | 单段（不含 `/`） | `/user/item/42` → `http.param("id") === "42"` |
| `{*path}` | 尾部一段及以上（含 `/`） | `/file/a/b/c` → `http.param("path") === "a/b/c"` |
| `"/x/{id}"` | 以 `/` 开头挂到 base 根下 | 挂 `/x/{id}` 而非当前目录下 |
| `""` | 视同未挂载 | 目录镜像路由保留 |

`.route` 规则：

- **目录段 `_name_` 即路径参数（v0.1.27）**：把目录名写成整段 `_name_`（首尾各一个下划线），
  URL 里这一段就变成 `{name}`。例：`user/_id_/api.ts` → `/user/{id}`，用 `http.param("id")`
  取值；模块段同样适用（`_aa_/bb/api.ts` → `/{aa}/bb`）。判定规则：必须是整段、内部名非空
  且不以 `_` 开头/结尾、不含 `{}`。不满足的（`__x__`、`___`、`_a{b}_`）保持字面；`_shared`
  （无尾下划线）不受影响。可与 `.route` 自由组合：`_id_/api.ts` 挂 `.route = "{sub}"` →
  `{id}/{sub}`。注意：URL 里字面写 `_id_` 会被 `{id}` 当实参吃掉（不再有静态 `_id_` 路由）。
- 挂载后**目录镜像被替换**：`/user/item`（镜像路径）→ 404，只有参数路由可达。
- **静态段优先于参数段**（与注册顺序无关）：`/x/{pk}` 与 `/x/me` 共存时，`GET /x/me` 必落
  `me` 的 handler 且 `http.param("pk")` 为空；只有 `/x/abc` 之类非静态名才进 `{pk}`。
- 同位置**异名**参数（`/x/{id}` 与 `/x/{name}` 并存）是结构性冲突。后来者在启动时被丢弃：
  dev 模式日志告警且该 URL 404，release 模式**启动失败**。同一位置只用一个参数名。
- `{*path}` catch-all 至少匹配一段：`/file`（零段）→ 404。
- **参数段内不得混字面**：`{id}.json`、`v{major}.{minor}` 均属非法 pattern，
  启动时被丢弃并记日志 `InvalidParamSegment`。需要前缀/后缀字面的 URL 拆成静态多段，
  由 handler 自行校验扩展名。
- TS 项目把 `global.d.ts` 拷进源码根即可获得 `Function.route` 声明，编辑器不报错。
- `oj build` 会把 `.route` 从产物中剥离——**release 下路由事实唯一来源是构建生成的
  `routes.js`**（第 11 章）。

解析顺序（v0.1.58 挂载模型）：请求路径按**前缀最长命中**选挂载（跨挂载不回落）→
api 挂载内：路由表（含 `.route` 参数路由与 `_name_` 目录参数）→ dev 目录镜像兜底
（dev 模式）→ 同前缀配对 web（无 spa 回落）→ 404；web 挂载直接静态服务（仅 GET/HEAD，
其余方法 405）。API 永远优先于静态文件。内建端点 `{api挂载prefix}/health`、
`{api挂载prefix}/plugins`、`{api挂载prefix}/blob/{key}` 逐 api 挂载注册。
目录穿越 / 空段 / 非法段（`..`、`.`、`\`、NUL）→ 404。

### 嵌套 handler 组（v0.1.64）

default 导出里**非动词键 + 对象值**即一个嵌套 handler 组：一个文件挂多个同动词端点，
不再必须拆子目录。组名即路径段（与目录镜像同构），组可再嵌子组（上限 4 层）。

**何时采用（以领域驱动设计为参照，先读这段再决定形态）**。DDD 概念到 oj 落点的对应：

| DDD 概念 | oj 落点 | 说明 |
|---|---|---|
| 限界上下文 | **模块**（`manifest.yaml`） | 先按业务边界分模块，不在一个模块里堆多个上下文 |
| 聚合根 | **实体组**（`asset`） | 同一聚合的操作（动词）聚在组内——这是嵌套组的主用例 |
| 聚合内的子实体 / 从属资源 | **子组**（`asset.upload`） | 没有独立生命周期，随聚合根一起路由 |
| 独立聚合 | **独立目录 / 文件** | 不塞进别人的组——各自演化、各自鉴权 |

三档形态按聚合判据选择：

| 形态 | 适合 | 代价 |
|---|---|---|
| 拆子目录（`asset/get/api.ts`、`asset/post/api.ts`） | **不同聚合**：端点各自独立演化、多人分权、权限面不同 | 目录膨胀：一个聚合三五个动词就占三五行 `find` 结果；跨端点共享 helper 要走 `_shared` |
| **嵌套组（同一聚合的多操作，推荐）** | 同一聚合根的多个同动词端点（资产的 读/建/上传），或一组共享前缀的对外端点 | 单文件变大——按聚合分段即可控；文件仍然过胖是**聚合过胖**的信号（DDD：拆聚合），不是回退动词目录的理由 |
| 单文件平铺所有动词 | 模块根本身就是单一聚合且操作极少（≤3 个） | 动词一多，`.route`/`.schema` 在文件里交错难读 |

一句话：**同一聚合的操作进同一个实体组，不同聚合才拆目录**——在「多文件夹」与「大文件」
之间取平衡。可运行示例：`src/nest/api.ts`（L1 用例 `tests/nest.test.ts`）。

```ts
// src/nest/api.ts —— 实体为根：asset 的集合读/建/上传聚在一组
function get(): void { json.ok({ where: "get" }); }              // GET  /nest/

const asset = {
  get: () => { json.ok({ where: "asset.get", state: http.query.state }); }, // GET  /nest/asset
  post: () => { json.ok({ where: "asset.post" }); },             // POST /nest/asset
  upload: {                                                      // 子资源（再嵌一层）
    post: async () => { json.ok({ where: "asset.upload.post" }); }, // POST /nest/asset/upload
  },
};
asset.get.schema = { query: { type: "object", required: ["state"],
  properties: { state: { type: "string" } } } };                 // 元数据只挂函数，不是路由

export default { get, asset };
```

组级 `.route` 作**整组默认前缀**，动词自身 `.route` 优先覆盖（规则与顶层 `.route` 相同：
绝对 `/` 开头挂 base 根下，否则相对本层前缀）——适合把整组实体挂到对外根级 URL：

```ts
const anchor = {
  post: async () => { json.ok({ anchor: http.param("anchor", "") }); },
};
anchor.route = "/x/{anchor}/upload";   // 组前缀：POST /x/{anchor}/upload 命中 anchor.post
export default { anchor };             // 组内动词未单独挂 .route 时沿用之前缀
```

组级 `.schema` 与组级 `.route` **同等地位**：组对象上挂 `.schema` 作整组默认入参契约，
组内动词无自身 `.schema` 时继承之；动词自身 `.schema` 在其上**合并**（通道级，与
`oj openapi` / 运行期守卫同源——合并发生在内省期，结果落到 `RouteRow.schema`）：

- 同通道（`params` / `query` / `body`）`required` 取**并集**；
- 同 `properties` **动词逐键覆盖**、组值兜底；
- 其余通道级关键字（如 `additionalProperties`）动词优先。

组 `.schema` 非法 → `server.schema_validation` 装配期硬失败（不静默跳过）。

> 与 oj-module 对齐：`.schema` 的首要目的是**让接口符合 OpenAPI 并生成文档**（`oj openapi`
> 从 `RouteRow.schema` 出 parameters / requestBody）。因此组级 `.schema` 适合承载**跨端点共享
> 的 query 契约**（分页 / 租户 / 公共过滤），而**路径参数（`params`）留给各 verb 自挂**——
> 因为 `oj openapi` 对 path 参数做**双向一致**硬校验：组级 `.schema` 若声明了某路径参数，
> 组内**每个**动词的路由 pattern 都必须含它，否则装配期失败。把 `params` 放组级只适用于
> 「整组动词都带同一路径参数」的情况（组 `.route` 以该参数为固定前缀时最自然）。

```ts
const asset = {
  get:  () => { json.ok({ where: "asset.get" }); },   // GET  /nest/asset
  post: () => { json.ok({ where: "asset.post" }); },   // POST /nest/asset
};
// 组级默认契约：本聚合所有端点的公共 query（分页）——不碰路径参数，避免与部分动词的 {id} 冲突
asset.schema = {
  query: { type: "object", properties: { page: { type: "integer", minimum: 1 }, pageSize: { type: "integer", maximum: 100 } } },
};
// 建端点叠加 body 契约：最终 = 组 query(page/pageSize) ∪ 动词 body.title（不是替换）
asset.post.schema = {
  body: { type: "object", required: ["title"], properties: { title: { type: "string", maxLength: 80 } } },
};
export default { asset };
```

判别红线（**启动/`oj build` 期可操作报错，不再静默丢弃**）：

| 键 | 值 | 语义 |
|---|---|---|
| 动词键（`get/post/put/del/patch/head/options`） | 函数 | handler 端点；`.route` / `.schema` 等属性一律读作元数据 |
| 动词键 | 对象 / 数组 / 基元 / null | **报错**（动词键下不允许挂子组或常量） |
| 非动词键 | 普通对象 | 子组，递归解析 |
| 非动词键 | 函数 / 数组 / 基元 / null | **报错**（此前的静默丢弃陷阱） |

- 组名可以是连字符等非标识符（`"audit-log"`），经计算式访问命中；段名不得含 `/`、
  不得为 `__proto__` / `constructor` / `prototype`（手改 `routes.js` 注入这些段 →
  release 启动失败）。
- 组对象的 `.route`（字符串）/ `.schema`（对象）/ `.response`（对象，v0.1.72）是本层
  前缀/默认契约/默认出参声明，不当子键；`route` 与 `schema` 与 `response` 因此是
  **保留键**（组对象上这几个名字不会被当作子组解析）。
- 嵌套上限 4 层；自引用（`const a = {}; a.self = a;`）在内省期即失败，不会拖死启动。
- 挂 `.route` 的组动词同样**替换目录镜像**：镜像 URL 不再可达（404）。
- release：`oj build` 为嵌套行写入 `handler` 链字段（顶层动词行不写，旧产物无此字段
  照常启动）；路由事实唯一来源仍是 `routes.js`（第 11 章）。

### 入参与出参契约 `.schema`（v0.1.44，响应通道 v0.1.70，平级 `.response` v0.1.72）

与 `.route` 同构：在导出的函数对象上挂 `.schema`，分**四通道**声明——入参三通道
（`params` / `query` / `body`，对应 `http.params` / `http.query` / `http.body`）
加出参 `response`（v0.1.70；v0.1.72 起出参也可写在 `.schema` **之外**的平级 `.response`，
见下节）。
`.schema` 的首要目的是**让接口符合 OpenAPI 并生成文档**（`oj openapi` 从 `RouteRow.schema`
出 parameters / requestBody；与 oj-module 的「前端契约 → 后端 `.schema` → OpenAPI」管线同源
对齐——关键字白名单、三通道 `params`/`query`/`body` 形态完全一致）。它既可挂在**动词函数**
上（单端点契约），也可挂在**组对象**上（整组默认契约，见上节「嵌套 handler 组」的组级
`.schema`——组内动词继承并合并）：

```js
export default { get, post };

get.schema = {
  params: { type: "object", required: ["id"], properties: { id: { type: "integer" } } },
};

post.schema = {
  query: { type: "object", properties: { page: { type: "integer", minimum: 1 } } },
  body: {
    type: "object",
    required: ["name"],
    properties: { name: { type: "string", maxLength: 20 } },
  },
};
```

- **声明即执行**：校验发生在 JS **之前**，违反 → `400` 信封
  （`{"code":400,"msg":"..."}`），handler 不会被调用。
- **字符串强转**：`params` / `query` 在 HTTP 里只有字符串形态，声明为
  `integer` / `number` / `boolean` 时会显式强转，转不动即 400；`body` 是真
  JSON，**不**强转。
- **受支持关键字**（白名单）：`type` / `required` / `properties` / `items` /
  `additionalProperties` / `minimum` / `maximum` / `minLength` / `maxLength` /
  `pattern` / `enum` / `nullable` / `minItems` / `maxItems` / `default`。
  `default` 是纯注解关键字（无校验语义，v0.1.65 起放开）：声明后装配期不再 fail-fast，但
  **oj 不会替你填值**——缺省钳制仍须 handler 自行做（应用层 `?? default`）。
  白名单外（`$ref` / `oneOf` / `format` …）一律 **fail-fast，绝不静默跳过**
  —— 静默放行等于把声明变成不生效的东西。非法契约在**装配期**即报错（启动失败）。
- **`pattern` 用 Rust regex**，不是 ECMA-262：lookahead / 反向引用不支持，
  非法 pattern 同样装配期报错。
- `params` / `query` 只允许扁平标量（string/number/integer/boolean/null）：
  底层是 `HashMap<String,String>`，声明 array/object 是永远无法满足的死契约，
  装配期即拒。
- `additionalProperties: false`（body 通道）运行期**拒掉未声明字段**；不写则放行额外字段。
  其余白名单关键字按 JSON Schema 语义生效（`required` / `enum` / `minimum`·`maximum` /
  `minLength`·`maxLength` / `items` + `minItems`·`maxItems` / `nullable` / `pattern`）。
- **数值 `enum` 按值比较**：`query`/`params` 经强转后 `number` 声明得到浮点（如 `?x=1`
  → `1.0`），`enum` 成员判定按**数值**而非 serde_json 数字变体——`1` 与 `1.0` 等价，
  故 `type:"number"/"integer"` + `enum:[1,2]` 配合 `?x=1` 直接命中，**不要**为绕过误报
  而在 handler 内重校验（那是对已修复根因的临时壳）。越界值（如 `3`、`1.5`）仍被拒。
- 开关 `server.schema_validation`：**默认 true**（声明了就会执行）；
  置 `false` 为逃生门——**它只关「是否执行运行期校验」，不关「声明是否合法」**：
  拼错通道名、白名单外关键字这类**声明错误**在该开关关闭时**照样启动失败**。
  不要用这个开关去绕启动报错（那会同时关掉全部入参校验）。
- 同一份声明喂给 `oj openapi`，补出 `parameters` / `requestBody` / `responses`；其中
  `params` 声明必须与路由 pattern 的实参**双向一致**，否则 `oj openapi` 报错
  （避免契约与 URL 变成两份真源）。

#### `response` 通道：出参声明（v0.1.70，平级 `.response` v0.1.72）

```js
get.schema = {
  // 入参照旧……
  // 出参：声明 `json.ok(data)` 的 **data payload**
  response: {
    type: "object",
    required: ["list", "total"],
    properties: {
      list: { type: "array", items: { type: "object", properties: { id: { type: "integer" } } } },
      total: { type: "integer", minimum: 0 },
    },
  },
};

// v0.1.72：出参也可写在 .schema 之外的平级 .response——.schema 只放入参，
// 入参与出参不再混在同一对象里。语义与 .schema.response 完全一致。
get.response = {
  type: "object",
  required: ["list", "total"],
  properties: { list: { type: "array" }, total: { type: "integer" } },
};
get.schema = { query: { type: "object" } }; // 现在只放入参
```

生效优先级（四个位置并存时）：**动词 `.response` > 组 `.response` > 动词
`.schema.response` > 组 `.schema.response`**。组级 `.response` 与组级 `.schema`
同机制：作整组默认沿嵌套层层继承，动词自身 `.response` 整体覆盖。两位置并存时
`.response` 优先；`.schema.response` 继续生效，存量零破坏。`oj openapi` 的
生成逻辑完全不变（仍取最终生效者裹信封），未声明任何 response 的端点保持占位 200。
（v0.1.74：各声明位值为 `null` 与缺失同义——回落继承链 / 占位；声明了但非法
如布尔 schema 照旧装配期 fail-fast。另：`response` 是组对象**保留键**，不能用来
命名嵌套子组——被当声明读走，子组会静默不产生路由，与 `schema`/`route` 相同。）

四件事必须说清楚（否则一定会被误解）：

1. **只声明、不校验。** 运行期**不**校验返回值——少返回字段不会 400/500，也不会有
   任何告警。把它当**写给前端的类型注释**，不是守卫。理由：响应由 JS 产生，校验失败时
   请求已执行完、无处可去；把出参变成硬约束会让「少返回一个字段」升级成 500 级故障。
   产物里带了 `x-oj-response-enforced: false` 就是这个意思。
2. **它 = `json.ok(data)` 的 data payload**，不是整包信封。`oj openapi` 输出的是
   **完整信封** `{code,msg,data}`（oj 的 wire 恒为信封，公开产物不该对字节撒谎）。
3. **`json.raw` / `json.stream` / `json.sse` 端点不要声明 `response`**——它们绕过信封
   出裸 body，声明了就与 wire 不符（这类端点不声明即保持占位）。
4. **声明合法性照旧 fail-fast**：关键字白名单 / 类型字面值 / `pattern` 可编译，写错即
   启动失败。`response` 允许 object / array / 嵌套（与 `body` 同），**不**受
   `params`/`query` 那套「仅扁平标量」限制。

组级 `.schema` 的 `response` 与入参合并规则**不同**：`response` 走「动词级**整体覆盖**、
无则继承组级」，不做 `required` 并集 / `properties` 逐键覆盖——响应是动词各不相同的，
组级必填被某动词继承会让文档声称返回并不存在的字段。

> **不得把 `response` 当脱敏 / 裁剪边界**：按声明裁字段是字段级越权的伪保证
> （声明窄于实际返回时，多出来的数据照样到了客户端）。

#### 表达力边界：与 zod 的对照表（v0.1.71）

`.schema` 是 **JSON Schema 的严格子集**，不是 zod 的超集也不是其等价物。下游拿
`openapi.json` 生成 zod 时按下表映射；**表外的构造一律 fail-fast**（装配期/生成期报错），
不会静默降级——宁可写不了，也不给你一份「声明了但没生效」的契约。

| `.schema` 关键字 | zod 写法 | 备注 |
|---|---|---|
| `type: "string"/"number"/"integer"/"boolean"/"null"` | `z.string()` / `z.number()` / `z.number().int()` / `z.boolean()` / `z.null()` | `integer` 在 JSON Schema 与 OpenAPI 里都是「整型」，映射到 zod 是 `z.number().int()` |
| `type: ["string","null"]`（类型数组） | `z.string().nullable()` | 类型数组是 nullable 的标准写法 |
| `type: "object"` + `properties` | `z.object({...})` | 递归生效 |
| `type: "array"` + `items` | `z.array(...)` | `items` 必配 |
| `required: ["a"]` | 字段不加 `.optional()` | OpenAPI 里 `required` 是**父级**字段，不是字段级 |
| `additionalProperties: false` | `z.object({}).strict()` | 运行期（body 通道）真的拒未声明字段 |
| `minimum` / `maximum` | `.min()` / `.max()`（数值） | |
| `minLength` / `maxLength` | `.min()` / `.max()`（字符串） | 按**字符数**（`chars().count()`）算，不是字节 |
| `pattern` | `.regex(new RegExp(...))` | **见下方跨语言红线** |
| `enum: [...]` | `z.enum([...])` / `z.literal()` 联合 | 非空数组；**数值按值比较**（`1` 与 `1.0` 等价） |
| `nullable: true` | `.nullable()` | |
| `minItems` / `maxItems` | `.min()` / `.max()`（数组） | |
| `default` | `.default(...)`（仅 zod 侧） | oj 侧**纯注解**：不替你填值，缺省钳制仍须 handler 自己做 |

**不支持且 fail-fast**（`$ref` / `oneOf` / `allOf` / `anyOf` / `not` / `format` /
`patternProperties` / `dependencies` / 以及 zod 的 `refine` / `transform` /
`discriminatedUnion` / `record`）。其中高频的两条怎么改写：

- **联合类型 / discriminated union**：写不了。用「可选字段 + 单形态」表达
  （例如 `{ kind: {type:"string", enum:["a","b"]}, aOnly?: ..., bOnly?: ... }`），
  判别逻辑放 handler。
- **`format`（email / date-time / uuid 等）**：写不了。改成 `pattern`
  （`pattern` 是唯一的字符串形状约束手段）。别指望 oj 帮你校验邮箱——那需要真解析器。

**跨语言红线（`pattern`）**：`.schema` 的 `pattern` 是 **Rust regex**，不是 ECMA-262。
下游把它搬进前端 zod 的 `new RegExp(...)` 时：

- Rust-only 语法（lookahead `(?=` `(?!` `(?<=` `(?<!`、反向引用 `\1`）在 JS 里要么
  **编译失败**、要么**语义漂移**——漂移尤其危险：Rust 里拒绝的字符串在 JS 里被放行，
  等于前端校验被绕过；
- 反过来 JS 支持而 Rust 不支持的写法，在 oj 侧装配期就报错（不会静默）。
- 实践建议：`.schema` 里只写**两边都成立**的保守正则（字符类、量词、锚点、`\d`/`\w` 等），
  复杂校验下移到 handler。

**下游 codegen 的三条注意事项**（openapi.json 里的值是任意 JSON 字符串，可含 `` ` ``、
`*/`、换行、`${`）：

1. 属性名已是合法 JSON 键，但**不保证**是合法 JS 标识符——生成对象键请一律
   `JSON.stringify(name)` 后嵌入，不要裸插值；
2. `enum` 元素与 `default` 值同理，必须序列化后嵌入；
3. `required` 里的项**可能不在 `properties` 中**（JSON Schema 允许「只声明必填、不约束
   类型」），codegen 取值前先判存在。

#### `.schema` 顶层通道白名单（v0.1.70 收紧；v0.1.130 起含 `description`）

顶层键白名单 = `params` / `query` / `body` / `response` / `description`（v0.1.130 起，string-only 组级说明，见下）；其余键（`param` / `bodys` /
`responce` / `title` / `$schema` …）**装配期硬失败**（报错带 method / pattern /
handler 链 / 文件）。以前这类键被**静默忽略**——拼错的通道意味着接口一直在裸奔，
而「声明了但没生效」是本项目最重的缺陷类。报 `unsupported channel` 就改名或删除。
（v0.1.72 的平级 `.response` 不在此列：它在 `.schema` 之外，胜出者会被写回
`schema.response` 通道，同样过这道审计。）

`description`（spec 2026-11-11 P1，v0.1.130+）：**组级说明，string-only**（写成对象/
数组即 `description must be a string` 拒装），声明后由 `oj openapi` 透传为
`operation.description`，并经 `spec_to_tools` 成为 MCP 工具 description（未声明则
回落合成 summary）——想让工具目录带可读说明，就在 `.schema` 顶层写它。误删它会让
MCP 工具失去描述；已有业务工程因此误删 197 条后恢复（2026-11-13）。

### ws.ts（WebSocket 生命周期钩子）

> 系统学习（心智模型 / 实现走读 / 鉴权现状 / 测试映射）见仓库 `docs/websocket.md`
>（devkit 包内不含，仓库查看）。

目录内放 `ws.ts`（dev）/ `ws.js`（release，约定同 `api.ts`）即产生一条 WebSocket 路由
`GET {base}/{...path}/ws`：`src/news/ws.ts` → `/v1/api/news/ws`；根级 `ws.ts` → `/v1/api/ws`。
同目录 `ws.ts` 与 `ws.js` 并存时 `.ts` 优先（release 下 `.js` 优先）。

> **WS 握手走 HTTP/1.1 Upgrade**（v0.1.118）：明文 h2c 连接上不提供 WS（RFC 8441
> extended CONNECT 未实现）——常规 WS 客户端本就以 1.1 发起握手，无需改动；勿把 WS
> 握手塞进 h2 连接。见 §13 限制表「入站传输协议」与 `scenarios.md` 场景 70。

**路径口径与 `api.ts` 同源（v0.1.87）**：`--module-root` 布局下由模块索引给出
`{prefix}/{模块根内路径}`——中间的 `api` 是**布局分隔符**（模块根本身），不是路由段：

```text
src/wiki/api/manifest.yaml   # 模块根 = src/wiki/api（name: wiki）
src/wiki/api/ws.ts        →  GET /api/wiki/ws        ✅（不是 /api/wiki/api/ws）
src/wiki/api/tree/ws.ts   →  GET /api/wiki/tree/ws
```

v0.1.86 及以前 WS 按「文件父目录相对挂载根」平铺计算，比 `api.ts` 多一层 `api` 段
（`/api/wiki/api/ws`），前端按文档连 `/api/wiki/ws` 恒 404；且守卫面同为 `/wiki/api/ws`，
`anonymous_paths` 里写 `/wiki/ws` 也命中不了（握手 401）。v0.1.87 起两口径统一。

**契约（v0.1.9 起，钩子签名不变；v0.1.140 增 `upgrade`）**：default 导出生命周期钩子对象，按事件触发：

```ts
export default {
  upgrade()    { /* v0.1.140 握手期恰一次（101 前）：可读 http.query/header/user；
                    json.fail(n, msg) 即拒绝——无 101、不入房间、不进帧池、connection()
                    不触发（响应沿用该状态码）；json.ok 或缺席 = 放行。页面级 ACL 在此 */ },
  connection() { /* 连接建立后恰好一次：bus.subscribe 在此 */ },
  message()    { /* 每帧一次：http.body 读帧（JSON 自动 parse；Binary 帧 → null，字节走 http.bodyBytes()） */ },
  error(e)     { /* 任一钩子抛异常时兜底，之后连接继续 */ },
  close()      { /* 收尾恰好一次：客户端断 / socket 断 / ws.close() 三来源统一 */ },
};
```

**执行模型（v0.1.10 帧池）**：每路由 W 个无状态 Worker（`ws.workers_per_route`，默认 2）
共享执行该路由所有连接的帧。连接状态放 `sess.state`（Rust 会话表持久，按连接隔离，
**必须可 JSON 序列化**——函数等不可序列化值静默丢失）；`sess.id` 为连接 id。
模块作用域相当于 Worker 本地的只读缓存（W 个 Worker 就有 W 份副本）：可变的跨帧状态
禁止放模块作用域，路由级可变状态用 kv/bus。

帧超时断开**该连接**（毒化只影响执行帧的 Worker，池自动补员，其它连接无感）。
`ws.max_connections`（默认 1000，0=不限）超限 upgrade 返 503。

- 五钩子全部可选，但**至少导出一个**（全缺 → 连接建立即断）。
- 钩子内用既有全局（`json`/`http`/`ws`/`bus`/`sess`/…），与 HTTP handler 一致；**返回值一律忽略**，
  回帧必须显式 `json.ok` / `ws.send`。
- 可变跨帧状态一律放 `sess.state`（顶层 `const`/`let` 只是 Worker 本地只读缓存，
  不可依赖其跨帧写入生效）；跨连接共享走 kv / bus。
- 帧超时 = 断开该连接（钩子收不到该事件）；`error(e)` 是唯一带参钩子（e 为异常对象）。

注意客户端**主动断连**（先发 Close 帧）的情况：`close()` 钩子仍会触发，服务端副作用
（如 kv 写入）照常生效；但钩子里的 `ws.send` 离帧受 RFC 6455 关闭握手限制，无法送达
客户端。需要离帧可见时，用服务端 `ws.close()` 收尾。

运行案例（摘自 `src/news/ws.ts`）：

```ts
export default {
  connection() {
    sess.state.ready = true;   // 会话状态外置：跨帧持久、按连接隔离
    bus.subscribe("news");
    json.ok({ subscribed: true });
  },
};
```

注意：release 下 root=dist，WS URL 含模块版本段（如 `…/news-0.1.0/ws`）——**dev 与 release
的 WS 路径不同源**（dev `…/news/ws`），前端按环境配前缀，勿硬编码；v0.2 已知限制
（第 13 章）。bus 的发布/订阅方向约定见第 6 章 bus 小节。

**WS 不进路由表、不进 `openapi.json`**：唯一权威面是 `oj serve` 启动时打印的挂载清单
（`ws: N mount(s)` + 每条 `GET <路径> → <源文件>`，命中 `auth.anonymous_paths` 的标
`[anonymous]`）。下游工具据此核对，不要从目录结构自行推算 WS 路径。
新增/删除 `ws.ts` 需**重启**进程（dev 无文件监听，`api.ts` 的 `?v=mtime` 热重载不覆盖 WS）。

### 帧内发布：`ws.ts` 里直接 `bus.publish`

`bus.publish` 没有上下文限制（只有 `bus.subscribe` 限 WS 连接），帧处理器可以直接当
「广播泵」用。可运行案例 `src/news/chat/ws.ts`——聊天室，任意连接发帧，
所有订阅者收广播：

```ts
// connection = 进房，订阅每连接一次；message = 每帧
export default {
  connection() {
    bus.subscribe("chat");
    json.ok({ joined: true });
  },
  message() {
    const frame = http.body;              // JSON 文本帧已自动 parse 成对象
    if (frame && frame.text) {
      bus.publish("chat", { from: frame.from ?? "anon", text: frame.text });
      json.ok({ sent: true });
    }
  },
};
```

帧内发布特有的三条语义（系统学习见仓库 `docs/websocket.md`）：

1. **自回声**：本连接若订阅了同一主题，会收到自己发布的广播帧（fan-out 不排除
   自己）。客户端按 `from` 字段过滤，或者发布到别的 topic。
2. **钩子可直接 `await`**：钩子会被驱动至 Promise 落定才捕获回帧——要拿 `publish`
   返回的「本地接收方数」，直接 `await bus.publish(...)`（kafka/rabbitmq broker 下
   该数恒 0）。
3. **无状态也够用**：钩子共享该路由的 Worker 池，模块作用域只是只读缓存——可变跨帧
   状态放 `sess.state`（按连接隔离）或 kv/bus（跨连接）；聊天室本例全靠 bus 广播，
   无需任何本地状态。

## 5. 导入解析

> 何时读我：import 报错或想抽公共代码时。

### 别名导入（共享库推荐写法；**跨模块首选 `#/m/x`**）

`#x` 锚在**本模块根**、`#/m/x` 锚在 **src 根**（`m` = 模块名，v0.1.85 起 =
`manifest.yaml` 的 `name`，与目录名无关）。与目录深度无关，目录搬动不用改引用：

```ts
// src/user/profile/detail/api.ts —— 无论嵌套多深，写法完全一样
import { positiveId } from "#_shared/validate";        // → src/user/_shared/validate.ts
import { v } from "#_shared";                          // → src/user/_shared/index.ts（目录索引）
import { p } from "#_shared/validate.ts";              // 显式后缀
import { requireRole } from "#/user/_shared/validate"; // 跨模块：首段是模块名（manifest name）
```

**跨模块导入请首选 `#/m/x` 别名**（而非相对路径）：按模块名寻址，不随目录结构调整
失效；dev / release 共用同一套解析逻辑，产物里实化为版本目录相对路径。
相对跨模块导入仅建议用于「目标模块目录固定且相邻」的存量代码。

规则与边界：

- 后缀补全与相对导入同序；别名路径禁 `..` / 空段。
- **只能在模块内的文件里用**：模块根由**文件自身位置**派生——从所在目录向上找最近的
  `manifest.yaml` 祖先。`src/tests` 用例目录与任务池在模块外 → 没有锚点，继续用相对路径。
  运行期与构建期**共用同一套路径解析逻辑**（`resolve_relative` / `resolve_alias`），所以 dev 与
  release 对同一 specifier 必然命中同一文件（含目录索引）。
- **`#/m/x` 的 `m` 是模块名**：平铺树下 = 首层目录名；`--module-root` 递归发现下 =
  manifest `name`（目录名不再参与身份，v0.1.85）。
- **跨模块别名需声明依赖**：`manifest.yaml` 的 `deps` 缺目标模块 → `oj build` 报 S008
  （与表归属 S003 同一套归属图）。既有**相对**跨模块引用不追溯（升级不破坏）。
- **`api.ts` 不可被 import（S009，v0.1.159）**：`api.ts` 是路由入口（`routes.js` 的聚合单元），
  被其它模块文件 import 会把 `.route` 声明与 handler 表拖进普通模块 → `oj build` / `oj build --check`
  报 `S009`。相对、别名（`#/m/api`、`#item/api`）、带 `?query`/`#frag` 后缀均拦截；npm 裸包
  `pkg/api`（第三方包内子路径）不在守卫面。**共享逻辑下沉至 `src/<module>/api/_shared/*.ts`，
  路由入口只导出 handler**——报错文案附此指引。既有相对跨模块引用同样受此约束（无豁免）。
- release：build 期实化为版本目录相对路径，跨模块目标按 `dist/manifests.yaml` 锁钉版本，
  产物内不含 `#`。落盘后有两道断言：单文件无残留别名；本次产出目录内的本地 specifier
  都必须落到已落盘文件。任务池是非版本化资产 → 别名一律拒绝，且池内 import 不得越池根。
- 约束：`manifest.yaml` 只能出现在模块根（嵌套会改写别名锚点 → S008）；release 模式不解析
  别名（`ts=false` 直接报错）。
- **本地导入目标必须是 `.ts`**：`./x.js` / `./d.json` 在产物里没有对应文件（只转译 `.ts`）→
  `oj build` fail-fast（此前静默悬空，release 运行期才炸）。
- 编辑器/测试工具对齐：`tsconfig.json` 的 `paths` 按同规则镜像
  （`"#/*": ["./src/*"]` + `"#*": [各模块 /*]`）。值须带 `./` 前缀——无 `baseUrl` 时非相对值
  会被 vite/esbuild 警告（见 `tsconfig.json`）。L2 vitest 走
  `unit/vitest.config.ts` 的 `resolveId` 插件（同规则镜像）。
- `#` 与 Node `package.json#imports` 共用命名空间：项目若声明 `#` 开头的 imports 键，
  `oj build` 直接失败（避免 Node/vite 与 oj 两套解析器分叉）。

### 相对导入

`./x`、`../x` 自动补全，顺序：`.ts` → `.js` → `/index.ts` → `/index.js`。

```ts
import { positiveId, requireRole } from "../_shared/validate";   // → ../_shared/validate.ts
```

**跨模块相对导入**（如 `idp` 引 `auth` 的工具）：dev 下直接可跑；build 时改写为指向
目标模块版本目录的相对路径——目标模块未构建过则报错，先 `oj build auth` 再
`oj build idp`（摘自 `src/idp/login/api.ts`）：

```ts
import { nowSecs } from "../../auth/_shared/util";
```

### 裸 specifier（node_modules）

`import { escapeHtml } from "escape-goat"` —— 从当前文件目录**逐级向上**找
`node_modules/<pkg>`（至 project root；**全程不 realpath**，pnpm 的符号链接
`.pnpm/<pkg>@<ver>/node_modules/<pkg>` 布局因此可用）。

**入口解析（v0.1.30 起完整支持 `exports`）**：`package.json` 有 `exports` 字段即由它
**完全接管**（Node 封闭语义，未命中报错、**不回落** legacy）——支持字符串形态、
条件对象（import/require 二选一按解析侧取、node/default 恒命中）、子路径键、
`./x/*` 与裸 `*` 模式键、数组 fallback（逐项尝试）。无 `exports` 才走 legacy
`module` → `main` → `index.js`。报错文案：
`Package subpath 'x' is not defined by "exports" in <pkg>/package.json`。
`@scope/name` 与子路径 `pkg/lib/util.js` 同前。

### CJS 互操作

CJS 包自动包装：`module.exports` → `default`；`require("pkg")` 走 `__ojRequire`
（进程级缓存）。**v0.1.30 起**相对 require 可用：`require("./x")` 候选
`x` → `x.js` → `x.json`（JSON 模块）→ `x/index.js` → `x/index.json`；
循环 require 返回部分 exports（Node 语义）；解析结果被钳制在 project root 内。
裸 specifier 的 require 同样读 `exports`（条件取 `require`）。
`require("path")` 等 Node 内建报 `Node builtin 'path' is not available in oj runtime`
——**例外（v0.1.150 P1a）**：`crypto`/`buffer`/`zlib` 三个名字已迁出该语义（裸名在
node_modules 未命中时回落 shim，见下「node: 内建 shim」节），其余内建报错不变。

### node: 内建 shim（v0.1.150 P1a）

> 何时读我：要在 oj runtime 里跑依赖少量 Node 内建的第三方代码（officecrypto 类
> xlsx 解密、压缩/哈希工具函数），想知道哪些成员可用。

oj 对 `node:` 内建的对接是**定向 shim**——三个模块、逐成员承诺（承诺面冻结，
`probe-nodecompat` 探针钉住）：

| 模块 | 承诺成员 | 说明 |
|---|---|---|
| `node:crypto` | `createHash` / `createHmac` / `pbkdf2Sync` / `randomBytes` / `createCipheriv` / `createDecipheriv` | `createHash`/`createHmac` 只支持 **md5/sha1/sha256**（`update()` 可链、`digest('hex'\|'base64')` 或省略回 Buffer）。**编码参数口径**：`update(data, enc)` 的 `enc` 被忽略（string 恒按 utf8 假定）、cipher `final(enc)` 的 `enc` 被忽略（**恒返 Buffer**）——只有 `digest(enc)` 是响亮的（未知编码 throw `digest encoding must be 'hex', 'base64' or omitted`）；`createCipheriv`/`createDecipheriv` 只支持 **aes-128-cbc / aes-192-cbc / aes-256-cbc**（key 16/24/32B + iv 16B，PKCS#7 填充在 op 侧）与 **rc4**（无 iv、无填充；key 非空）；`pbkdf2Sync(password, salt, iterations, keylen, digest)`（digest 缺省 sha1；**keylen 上限 1 MiB**——超限抛 `pbkdf2: keylen exceeds 1MiB limit`，v0.1.151）；`randomBytes(n)` 回 Buffer。**薄壳语义**：cipher 的 `update()` 只累积并返回空 Buffer，真正运算发生在 `final()` 的一次 op 调用（CBC/RC4 一次性）——分块流式 update 的 IV 链语义不在承诺面，`setAutoPadding` 不承诺（PKCS#7 固定） |
| `node:buffer` | `Buffer`（vendored feross/buffer 6.0.3，**冻结清单**，与探针同源） | `Buffer.from` / `alloc` / `allocUnsafe` / `concat` / `isBuffer` / `isEncoding` / `byteLength` / `Buffer.Buffer`（解构形态 `const { Buffer } = require('buffer')` 可用）+ 原型 read/write 族；无 `process` 依赖。`INSPECT_MAX_BYTES`/`kMaxLength`/`SlowBuffer` **不在面**（vendor 内活在被丢弃的 exports 对象上） |
| `node:zlib` | `inflateRawSync` / `deflateRawSync` | **raw deflate only**——zlib/gzip 容器成员（`gzipSync` 等）不在面内；`0x78` 容器头载荷喂 `inflateRawSync` 按 node raw 语义拒绝 |

**映射规则**（ESM `import` 与 CJS `require` 同一口径）：

- `node:<name>` **精确名** ∈ 承诺面 → 映射到内嵌 shim（不落盘、编译期内嵌源）。
- 裸名（`import "buffer"` / `require("buffer")`）：**node_modules 优先**——装了同名
  npm 包即命中包，全程未命中才回落 shim。装包前后行为会变。
- **未承诺成员 throw 冻结文案**（Proxy 白名单，逐字）：
  `node:<mod>.<name> is not in oj's shim surface (see probe-nodecompat)`——
  `zlib.gzipSync`、`crypto.scrypt` 之类直接抛，连 `.constructor`/`.toString` 这类
  原型成员都拦（own members only；symbol 探针读 undefined 不抛）。
- **ESM 命名空间通道不代理（v0.1.150 披露）**：命名空间对象挂不了 Proxy——
  `import * as ns from 'node:zlib'` 后读 `ns.gzipSync` 等承诺面之外的成员得
  **undefined，不抛** 冻结文案（冻结 throw 只在 require / default import 通道）。
  诊断或探测未承诺成员走 **default import（`import z from 'node:zlib'`）或
  `require`** 通道；probe 与 node_compat 测试有意钉 `.default` 通道。
- 子路径不映射：`node:crypto/sub`、裸名 `buffer/sub` 保持既有报错（unsupported scheme
  / 包未安装）。
- `ojshim:` 命名空间是映射层内部产物，项目里直接 `import('ojshim:…')` 拒绝：
  `'<specifier>' is an internal oj shim namespace; import 'node:<name>' instead`。

承诺面之外的 Node API 不提供、也无渐进兼容承诺——先跑 `oj probe runtime nodecompat`
验证承诺面（官方测试向量）覆盖你的依赖，缺的成员自己补等价实现或换依赖。

### 安全边界

所有解析结果被**钳制在 project root 内**——`..` 逃逸直接报错。

## 6. 全局对象 API 参考

> 何时读我：写任何 handler 期间，查签名与语义。

签名与 `global.d.ts` 一致（类型权威）。**`?` 是三引擎统一绑定参数占位符（0.1.67 起）**；
值一律经参数数组绑定。

#### 统一占位符（0.1.67）

同一段 SQL、三引擎跑通——写 `?` 即可，postgres 由宿主 op 层自动改写为 `$n`，业务代码
**无需 `db.dialect()` 分支**：

```ts
// 以下三 DSN（sqlite:./a.db / mysql://… / postgres://…）跑同一段 SQL：
const rows = await db.query("select * from user where age > ? and name = ?", [18, "a"]);
const n = await db.exec("update user set name = ? where id = ?", ["b", 1]);
```

- **存量 `$n` 写法继续有效**：postgres 上 `$n`+`?` 混用时，`?` 按已有最大序号续接
  （`where a = $1 and b = ?` → `b = $2`）；不改也不报错。
- **参数计数校验仅 postgres**：改写后占位符数 ≠ 参数数即报
  `placeholder count N != params M`（附正解 hint），比引擎侧报错更早、文案更可读；
  sqlite/mysql 的同类不匹配仍由引擎在执行期报错（提示文本见各引擎错误表）。
- **PG × JSONB `?` × 参数 行为矩阵**（`?` 运算符与占位符共用一个字符，宿主按下表处理）：

| 写法 | params 空 | params 非空 | 说明 |
| --- | --- | --- | --- |
| `doc ?\| 'a','b'`（及 `?&`/`?#`/`?-`/`?<`/`?>`/`?=`/`?~`） | 可用 | 可用 | 后跟运算符字符的 `?` 一律豁免不改写 |
| `doc ? 'key'`（裸 jsonb 存在性） | **可用** | **禁止**——`?` 会被当占位符改写，静默错绑 | 空参短路不误伤；带参必须换 `jsonb_exists` |
| `E'a\'?b'` 等字符串字面量 | 可用 | 可用 | E-string 反斜杠转义已感知；但仍建议少用 |

  **铁律：PG 下 jsonb 存在性判断一律写 `jsonb_exists(doc, 'key')`**（PG 内建同名函数），
  不写裸 `?` 运算符——它无法与占位符区分。

### 总表（38 组）

| 全局 | 说明 |
|---|---|
| `json.ok(data?)` / `json.fail(code, msg, data?)` / `json.header(name, value)` / `json.redirect(url, code?)` | 统一响应信封、响应头与 3xx 重定向原语（v0.1.26） |
| `http.method / query / headers / body / params / param / tenantId / user / module / files / file(i)` | 当前请求上下文（只读、懒加载、每请求最新；`module` = 只读模块身份 `{name, version}`，v0.1.76） |
| `db.query / exec / table / tx` | 默认库（`db === DB("default")`） |
| `db.sqlProfile()` / 信封 `_sql` | SQL 执行追踪（v0.1.51，dev 默认开）：本请求画像快照 `{count,totalMs,slow,byDb,events}`；dev 信封自动附加 `_sql` 字段 |
| `DB(name)` | 命名库实例（未配置的名字返回 `undefined`） |
| `kv.get/set/del/expire/incr` | KV 存储（配 `redis.default` → 真 Redis，否则进程内存 KV） |
| `redis.get/set/del/expire/incr` | 与 `kv` 同源同面（真连时二者同栈，auth 会话同库） |
| `blob.put/get/del/url/contentType/copy/move/readRange`（可调用：`blob("name")`） | 对象存储（`blob:` 段启用）；`copy` / `move` / `readRange` 自 v0.1.47 起。v0.1.147 起增**动态注册 / 枚举 / 元数据 / 批量 / 分片 / 带参预签名**全能力面，见下「blob」 |
| `fs.readFile/readTextFile/writeFile/writeTextFile/mkdir/remove/rename/stat/readDir` | 本地文件系统（`fs:` 段启用，v0.1.53）；jail 到 `fs.root`，未配置/越界抛 `NotCapable` |
| `exec.run(argv, opts?)` | 外部命令执行（v0.1.75，`platform.exec` 段授权）：argv 模板白名单 + 路径占位符校验，无 shell；未配置/未授权抛 `NotCapable`，见下「exec」 |
| `yaml.parse(text)` / `yaml.stringify(value)` | YAML 读写原语（v0.1.75，无特权，始终可用）：三预算防炸弹解析（1 MiB 输入 / 10 万节点含 alias 展开 / 深度 128）+ Rust 阻塞池执行不卡 isolate；stringify 仅承诺机器产物往返，见下「yaml」 |
| `sql.parse(sqlText, opts?)` | 一等 SQL 解析服务（v0.1.143，v0.1.159 增 duckdb + 递归血缘；无特权，始终可用）：多方言结构化 `{dialect,tables,columns,ctes,lineage,sourcesRecursive,ast}`（vendored node-sql-parser，纯函数无副作用），列级血缘直接供查询历史摄入等场景替换掩码正则；见下「sql.parse」 |
| `server.reloadConfig(force?)` | 进程内触发热更（v0.1.75，`platform.modules` 特权；v0.1.123 起 `force` 参）：与 `POST {base}/_system/config` 同一 executor 与串行锁，返回恒定形状（`generation` + 三清单 `applied`/`restart_pending`/`kept_listener`，`unchanged` 时三清单空）；`force=true` 跳过幂等闸门强制换代（`unchanged` 恒 false、`applied` 可空）；v0.2.8 起 supervisor 形态 force = **恒物理换代**且 `applied` 含 manifests `±name@ver`（装模块免手动重启，见第 10 章）；`oj test` / 嵌入式抛 `reload not available`，见下「server」 |
| `bus.publish / subscribe / kind` | 主题广播（HTTP 发布、WS 订阅） |
| `es.search / index / del` | Elasticsearch 薄客户端（`es:` 段启用） |
| `Mail(key)` / `mail` | 邮件投递（`smtp:` 段 + `oj-mail` 插件启用）：`send / sendSync / enqueue / result / sendRaw`，见下「mail」 |
| `axis(name)` | 泛型插件轴调用面（v0.1.54）：`axis("cache").get("k")`；未知轴抛错并列出可用轴名，见下「axis(name)」 |
| `sheet` | 表格轴泛型分发（v0.1.156，docs/19 S1/S2）：`sheet.<op>(args)` 经 `generic(sheet)` 插件分发 + §3.4 信封解包（`e.code` 结构化错误）；19 op 词表、args 顶层 `Uint8Array` 自动 base64、内联 256KiB 上限；缺插件调用 fail loud，见下「sheet 轴」 |
| `predict.run(opts)` | 预测执行合规网关（v0.1.145，REQ-PREDICT；`predict:` 段 + 预测引擎插件启用）：宿主侧三闸（dataScope 白名单 fail-closed / consent 静态授权表 / 引擎在位 + 有界超时 + ticket 回显契约），引擎轴装配期**收编**出 `axis()` 公开面——只可经网关触达；PREDICT_AUDIT/PREDICT_DENY 全程审计（零凭据、无 PQL 原文），见下「predict.run」 |
| `predict.cancel(opts)` | 阶段 3：有界（≤1s）取消在途 ticket（owner/tenant 门；跨主体抛 `OJ_PREDICT_FORBIDDEN`，未知票 `{cancelled:false}` 幂等）；置位注册表丢弃迟到结果（审计 `cancelled_late`），引擎未实现 cancel 记 capabilityMissing 靠 `deadlineMs` 兜底 |
| `vector.createCollection / upsert / search / migrate / progress` | 向量检索合规网关（v0.1.159，REQ-HNSW；`vector:` 段 + 泛型轴后端插件启用）：核心不内嵌 HNSW，后端接 pgvector/外部服务/内存；collection 白名单 fail-closed（`OJ_VECTOR_SCOPE`）、维度/数量/metric 上限 fail-loud（`OJ_VECTOR_DIM`）；后端轴装配期**收编**出 `axis()` 公开面——只可经网关触达；`migrate` 返 ticket 立返、`progress(ticket)` 轮询长任务进度，见下「vector.*」 |
| `jobs.acquire / check / renew / release / audit / auditQuery` | 模块 jobs 的 DB 租约 + fencing 网关（v0.1.159，REQ-CQ-01；需 `config.db.default`）：每实例投递、DB 租约去重，多租户每轮「至多一次 + 可恢复」；fencing token 持久化单调、副作用前 `check` 比对拒绝迟到重放；`overlap=skip\|queue`（queue 入 `oj_job_queue` 串行化）；审计落 `oj_job_audit` 可按 job/tenant 检索。无 DB / DB 故障 fail-fast（`OJ_JOB_DB`），见下「jobs.*」 |
| `new Worker(spec, opts?)` | **worker isolate 执行体**（v0.1.149 P0 契约；**v0.1.150 起 serve/exec/test 接线可用**）：独立 OS 线程 + 独立 isolate 承载重计算/可能崩溃/超时的作业，拉取式消息（`post` resolve 首条回报 / `recv` 拉缓冲 / `terminate` / `onerror` 死亡类），错误信封按 `kind` 分流。`work:` 配置段生效（嵌套 worker 计入同配额），见下「Worker」 |
| `chrome.navigate / evaluate / printToPDF / screenshot / setViewport / setScriptExecutionDisabled` | **headless Chrome/Chromium 原语**（v0.1.153 P4，REQ-U7a；v0.2.7 增截图与视口；serve/exec/test 可用）：CDP over `--remote-debugging-pipe`（unix 主路径）或 `port_mode` WS；错误信封 kind=`chrome`。`chrome:` 段未配也**自动探测系统 Chrome**（`CHROME_PATH` → 平台候选），全落空 reject 冻结文案，见下「chrome」 |
| `LDAP(key)` / `ldap` | LDAP 目录查询与鉴证（`ldap:` 段 + oj-ldap 插件启用）。**v0.1.54 起 oj-ldap 迁移泛型轴**：JS 调用面为 `axis("ldap").bind/search/search_paged/whoami/compare`（见下「ldap」与「axis(name)」）；类型化 `ldap`/`LDAP` 全局为遗留双轨面 |
| `Kafka(name)` / `RabbitMQ(name)` | 命名 MQ 客户端（`kafkas:`/`rabbits:` 段；未配置的名 → `undefined`；消费方法仅任务上下文，见下「命名 MQ 客户端与长任务」） |
| `tasks.stopping() / tasks.sleep(ms)` | 长任务上下文：停机信号 + 等待原语（见下「命名 MQ 客户端与长任务」） |
| `log.debug / info / warn / error` | 结构化日志 |
| `fetch(url, options?)` | WHATWG fetch（deno 官方实现，v0.1.8；真 `Response`/`Headers`，https 无需额外配置） |
| `bridge.call({method, path, headers?, body?})` | **进程内 dispatch**（v0.1.131）：调用本进程另一 endpoint（业务路由/`{base}/mcp`/`{base}/rpc`/`{base}/health`/`{base}/plugins`）并返回标准 `Response`；目标 handler 在**隔离的内部分发池**上执行，不占公共 actor 槽——代理/编排 handler 的进程内转发**用它而不是 `fetch` 回环**（后者并发 ≥ pool_size 全池挂死），见下「bridge」 |
| `ws.send / close` | WebSocket 帧控制（HTTP 路径下 no-op） |
| `sess.id / sess.state` | WS 连接 id 与会话状态（仅 ws.ts 钩子内；state 须可 JSON 序列化）；二进制态走 `sess.binSet/binGet`（v0.1.140，断连自动释放） |
| `new WebSocket(url)` | WHATWG 出站 WS 客户端（任务与 handler 均可用，见下「WebSocket —— 出站客户端」） |
| `plugins()` | 已加载插件自省 + 宿主 ABI |
| `ojInfo()` | 装配期固化诊断（v0.1.54；与 `oj info` CLI 同源）：build/abi/plugins/backends/config 五段，config 只出键名，见下「ojInfo()」 |
| `vars.get(name)` | 部署期常量（顶层 `vars:` 段，v0.1.25）：**同步**返回该键的字符串，未声明键 → `null` |
| `jwt.sign / verify / accessDuration / refreshDuration` | JWT 签发与验签（`auth:` 段注入；未配置调用报错，见第 8 章） |
| `bcrypt.hash / verify` | 密码哈希与校验（Rust 侧 `spawn_blocking`，不卡 isolate） |
| `oidc.sign / verify / jwks` + `oidc.issuer / rp / clients` | RS256 JWS 原语与装配期配置（`oidc:` 段启用；私钥留在 Rust，见第 10 章） |
| `sso.providers` | HTTP 表单 / CAS SSO 提供者注册表（v0.1.61，`http_sso:` 段启用；段缺省调用报 `http sso not configured`）。登录端点是**业务模块**（src/sso/ 参考实现），详见第 10 章「sso」 |
| `cert.generate / cert.renew` | JWS 证书生成/重签（RSA + RS256，纯内存不落盘；`oj-cert` 工具同源于此）。部署期证书签发用 `oj-cert`，运行期此全局仅当内存自签发/续期通道；详见第 10 章「证书门禁」 |
| `crypto.sha256Hex / md5Hex / randomHex` | sha256/MD5 十六进制摘要 / 随机 hex（增补进原生 `crypto`，原生成员保留；**MD5 仅限非安全场景**，见第 13 章限制） |
| `toBigInt(v)` / `toUBigInt(v)` / `toDouble(v)` | **64 位整数转换**：DB 的 i64 超界（雪花 id）读出为十进制字符串，回写用 `toBigInt()`；无符号 64 位（仅 MySQL `BIGINT UNSIGNED`）用 `toUBigInt()`（v0.1.24）；见下「大整数与 i64」 |
| 测试 SDK（`client.*` / `describe / it / expect / beforeEach` / `finish`） | **仅测试文件可用**，见第 9 章 |

### json —— 信封与响应头

| API | 签名 | 说明 |
|---|---|---|
| `json.ok` | `ok(data?: unknown): void` | 成功信封 `{code:0,msg:"ok",data}`，HTTP 200 |
| `json.fail` | `fail(code: number, msg: string, data?: unknown): void` | 失败信封，HTTP 状态 = `code`（`code<=0` 映射 500） |
| `json.header` | `header(name: string, value: string): void` | 追加响应头（v0.1.46）：同名可重复——`Set-Cookie` 双发（登录端点同响应下发 `oj_sess` + `oj_csrf`）合法落多个值；其余头同名最后一个生效 |
| `json.raw` | `raw(data: unknown): void` | **裸 JSON 200（无 `{code,msg,data}` 信封）**，content-type 默认 `application/json`（`json.header` 可覆盖）。对外标准协议端点用（OIDC discovery/jwks/token/userinfo）；错误仍走 `json.fail` 信封 |
| `json.redirect` | `redirect(url: string, code?: number): void` | **3xx 重定向原语**（v0.1.26）：`Location` + RFC 9110 §15.4 短超文本注记（HEAD 请求为空 body），content-type 默认 `text/html; charset=utf-8`。`code` 非 3xx **回落 302**（杜绝「200 + Location」畸形响应）；空 url 忽略 `Location`。具名封装：`movedPermanently`(301) / `found`(302) / `seeOther`(303，跟随后改 GET) / `temporaryRedirect`(307，方法/体保持) / `permanentRedirect`(308，永久 + 方法保持)。典型：302 到 `blob.url()` 预签名 URL（`scenarios.md` 场景 8） |
| `json.stream` | `stream(opts?: { status?: number; contentType?: string; fileName?: string; disposition?: "attachment" \| "inline" }): StreamWriter` | **流式响应**（v0.1.35）：打开裸 body 流（绕过信封），返回 `{ write(chunk), end() }`；默认 HTTP 200，可经 `opts.status` / `opts.contentType` 覆盖。`write` 按入参类型分发：`Uint8Array`/`ArrayBuffer`/类型化数组（如 `Int32Array`）/`DataView` 走**字节通道**（二进制无损，附件/图片下载用；v0.1.66 起后三者在分发层转为 `Uint8Array` 后进字节 op，0.1.65 实测会 TypeError）；其余（`string` 等）走 UTF-8 文本通道（CSV/JSON/SSE 行）。`opts.fileName`（v0.1.65）写入 `Content-Disposition: <disposition>; filename*=UTF-8''<pct-encoded>`（`disposition` 默认 `attachment` 下载，传 `inline` 内联展示）——浏览器另存为原名而非安全化名，且**无需 302 到免鉴权 blob 路由**即可把鉴权后的字节流式回源 |
| `json.sse` | `sse(opts?: { status?: number; contentType?: string; fileName?: string; disposition?: "attachment" \| "inline" }): StreamWriter` | **SSE 流**（v0.1.35）：等同 `json.stream` 但强制 `Content-Type: text/event-stream`，每次 `write` 的「数据」自动包成 `data: <内容>\n\n` 帧；`opts` 同 `json.stream` |

> **流式 / SSE 响应（v0.1.35）**：`json.stream` / `json.sse` 返回 `StreamWriter`（`{ write(chunk), end() }`）。
> 数据通道解耦于 isolate 生命周期——handler 退出后 isolate 归还池、但响应继续向客户端推送；
> **不调用 `end()` 也会在 `read_capture` 阶段自动关流**（心跳任务经 `Notify` 退出）。
> 限制：流式响应**绕过** `{code,msg,data}` 信封（直接写裸 body）；心跳保活间隔 15s（`:\n\n`）；
> `opts` 支持 `status` / `contentType` / `fileName` / `disposition` 四字段；
> **二进制须传 `Uint8Array`/`ArrayBuffer`/`TypedArray`/`DataView`**——传 `string` 会被当 UTF-8 文本而失真（如图片/压缩包）；
> 不支持额外 SSE 字段（如 `event:` / `id:` 需自行拼进 `write` 内容）。

```ts
json.ok({ created: true });
json.fail(400, "name required");
json.fail(404, "no such account", { id });
json.header("X-Request-Id", "abc");
// 重定向（v0.1.26）：不要再用 header+fail 拼——那是失败信封体，非标准形态。
json.redirect.found(await blob.url(key)); // 302 到预签名 URL，浏览器两跳直取
json.redirect.seeOther("/v1/api/order/list/"); // POST 提交后跳转：跟随后一律 GET

// v0.1.35：流式 / SSE（绕过信封，直接写裸 body）
const s = json.stream({ contentType: "text/csv" });
s.write("a,b\n"); s.write("1,2\n"); s.end();          // 普通流式（文本通道）
const e = json.sse();
e.write("hello"); e.write("world");                    // 自动包成 data: hello\n\n / data: world\n\n

// v0.1.65：二进制附件下载（鉴权后流式回源，无需 302 到免鉴权 blob 路由）
const bytes = await db.query(...);                     // Uint8Array
const dl = json.stream({ contentType: "application/octet-stream", fileName: "报告.pdf" });
dl.write(new Uint8Array(bytes)); dl.end();             // 字节通道：逐字节无损
// → Content-Disposition: attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf
```

### http —— 请求上下文

| API | 类型 / 签名 | 说明 |
|---|---|---|
| `http.method` | `string` | 请求方法（`GET`/`POST`/…） |
| `http.query` | `Record<string, string>` | query 参数对象（form-urlencoded 解码：`+`→空格、`%XX`） |
| `http.headers` | `Record<string, string>` | 请求头对象 |
| `http.body` | `any` | 请求体（解析规则见第 4 章）；WS Binary 帧时为 `null` |
| `http.bodyBytes` | `bodyBytes(): Promise<Uint8Array>` | 原始请求体字节（WS 帧场景 v0.1.16 起；HTTP 大体亦可经此取字节） |
| `http.params` | `Record<string, string>` | 路径参数对象（已 percent-decode；目录镜像路由下恒空） |
| `http.param` | `param(name: string, def?: unknown): any` | **路径参数优先，query 兜底**，均缺失返回 `def` 原值 |
| `http.tenantId` | `string \| null` | 租户 id（`tenant.enable` 时从租户头提取；未启用为 `null`） |
| `http.user` | `AuthUser \| null` | 已验签用户 `{id, roles, claims}`；auth 启用且请求通过 Bearer 守卫（进 handler 前统一验 token 的那道检查）才有值，否则 `null` |
| `http.module` | `{ name: string; version: string } \| null` | **模块身份**（v0.1.76）：路由分发时按 handler 文件所在模块目录注入 `{name, version}`（dev 取 `src/<m>/manifest.yaml`，release 取 `dist/<m>-<v>/manifest.yaml`）。无模块上下文（任务桥 / WS 帧 / `run_with` / 启动期内省）为 `null`；页面 meta 合成派发在模块目录内**有值**。**只读**：对象已冻结，strict 下写抛 TypeError（详见 §6.1） |
| `http.files` | `UploadedFileMeta[]` | multipart 上传元信息 `[{field, filename, content_type, size, key, url}]`；非 multipart 为空数组。**`key`/`url`（v0.1.38）**：流式大文件（> `max_upload`，服务端直落 blob）的 blob 对象 key 与下载地址；小文件为 `null` |
| `http.file` | `file(i: number): Promise<Uint8Array>` | 第 i 个上传文件的字节（越界报错 `no such file`；**流式大文件报错**并指路 `files[i].key`/`.url`——小文件行为不变） |

```ts
const id = Number(http.param("id", 0));   // /item/42?id=9 → "42"（路径优先）
const page = http.param("page", 1);       // 无路径参数 → query 兜底 → 默认 1
```

#### http.module —— 只读模块身份（v0.1.76）

模块路由分发时注入，让业务知道请求落在哪个模块/哪个版本：

```ts
// 典型用途：按模块版本做观测打点 / 兼容分支（版本分流本身在 manifests 锁与挂载层）
log.info("hit", "module", http.module.name, "version", http.module.version);
if (http.module.version.startsWith("0.1.")) { /* 旧版兼容分支 */ }
```

- **判定依据是 handler 文件所在目录**（祖先目录命中模块目录），不是请求来源：
  - 有值：普通 api.ts 路由、**页面 meta 合成派发**（handler 在模块目录内时）；
  - `null`：任务桥、WS 帧（含模块目录内的 `ws.ts`）、`run_with`、启动期内省期。
- **只读**：返回对象已 `Object.freeze`。`module` 是框架授信依据（跨模块表归属守卫 /
  bound_db 重定向 / 平台特权换装都按它裁决），故冻结；`http.user` 不冻（维持现状）。
  strict（ESM / api 文件 CJS 包装）下写属性抛 `TypeError: Cannot assign to read only
  property ...`；`require()` 引入的 CJS 代码（`new Function`，sloppy）写它静默无效。
  两条路径都改不了框架状态——JS 拿到的只是快照拷贝。
- **勿回显 version 给外部客户端**：版本号是指纹面，日志/内部打点用即可。
- dev 与 release 的 version 同源同值（`src/<m>/manifest.yaml` 与 `dist/<m>-<v>/` 内
  manifest）；release 装配期校验二者一致，不一致（stale/手改 dist）启动即 fail-fast。

db 的**全部操作与相关内容**已并入 `db-guide.md`（随 devkit 发布，与本手册同源）：
`DB(name)` / `db.query` / `db.exec` / `db.table` / `db.tx`（请求内事务）/ `db.stream` / `db.explain` 执行计划归一（G3 v0.1.108）/ `db.ddlDiff` 反向 DDL（U-14 v0.1.109）/ `db.export` 任务式导出三件（v0.1.104）/ 
`db.cancel`（跨请求取消，v0.1.96）/ `db.session`（跨请求事务，v0.1.95）/ 结构内省（含
`db.catalog`，v0.1.100；库/schema 清单 + `forSchema` 受限视图，REQ-04 v0.1.105）/ `db.client` 动态数据源登记（含 `serverVersion` 探测，v0.1.100）/
`db.import` 任务式批量导入三件（v0.1.115）/
`db.access` 运行期动态授权 / `db.epoch` 跨 isolate 失效、查询构造器、SQL 执行追踪等，
统一见 `db-guide.md`（DB API 参考章；`db.session` 见其 §4.5，`db.cancel` 见其 §3.1，
`db.catalog` 见其 §6 与能力矩阵）。
安全审计检索 `audit.query`（v0.1.98，全局对象）见 `db-guide.md` §11.7；管理面 connector
`globalThis.mgmt`（v0.1.100，特权面）见 `db-guide.md` §11.8；运行期凭据
`secret.seal/open`（v0.1.101，U-10）见 `db-guide.md` §11.9。

### 大整数与 i64（v0.1.22）——雪花 id / 长主键必读

JS 的 `number` 只有 f64 精度（安全整数上界 **`2^53-1`**，约 9007199254740991）。雪花 id、
跑到后期的自增主键都远超它，所以平台按**值域**分流：

| DB 值（BIGINT） | JS 侧 | 例 |
|---|---|---|
| `\|v\| ≤ 2^53-1` | `number` | `42` |
| `\|v\| > 2^53-1` | **十进制字符串**（逐字精确） | `"4886674138783273204"` |

（REAL/DOUBLE 列仍是 `number`；`es.search` 的 long 字段同规则。）

- **`toBigInt(v): bigint`** —— 字符串/安全范围内的 number/bigint → 精确 64 位整数。
  **无法精确转换时直接报错**：`Number("<大整数串>")` 的产物、`1.5`、`"007"`、超 i64 等一律 **throw**。
- **`toUBigInt(v): bigint`** —— 同上但为**无符号** 64 位 `[0, 2^64-1]`（v0.1.24）。
  **只有 MySQL `BIGINT UNSIGNED` 列能承载**；PG / SQLite 传它会明确报错（它们的 bigint 就是
  i64），请把这类值存成 text 或换库。跨 op 编码为 `{"$oj$u64":"<十进制>"}`。
- **`toDouble(v): number`** —— 显式接受 f64（可能丢精度）。没有 `toFloat`（JS 无 f32 语义）。

```ts
// ✅ 取号首选：平台序列（v0.1.24）——原子、并发安全，无需自己拿锁
const id = await db.nextSeq("order_no");                    // 1, 2, 3…（超出 2^53-1 给字符串）

// ✅ 需要自己维护一张业务序列表时（读出来是字符串，算完用 toBigInt 写回）
const rows = await db.query("select max(id) as m from seq");
const next = toBigInt(rows[0]?.m ?? "0") + 1n;
await db.exec("insert into seq (id) values (?)", [next]);   // bigint → 精确绑定 i64
json.ok({ id: next });                                      // 出线是字符串

// ✗ 事故写法：Number() 静默坍缩到 f64 网格 → 下次分配撞主键 dup 500
const seq = Number(rows[0].m) + 1;
```

- **字符串是文本意图，BigInt 是整数意图**：平台不做启发式猜测。回传**字符串**写 bigint 列在
  PostgreSQL 上必然报错（`column "x" is of type bigint but expression is of type text`）；
  MySQL/SQLite 会隐式转换，但不要依赖方言差异。
- `json.ok / json.raw / json.fail / log 字段 / mail` 容忍 bigint（自动出十进制字符串）；
  **`es` / `bus` / `mq` / `jwt` / `ws.sess.state` 不容忍**——跨这些边界先 `String(v)`。
- `max+1` 并发下有竞态（会分配出相同序号）——**用 `db.nextSeq(name)`**（v0.1.24）。
  序列值不随调用方事务回滚而回退，按「只增不复用」理解；平台表 `_oj_sequences` 由平台自建自管，
  业务不要手工读写或迁移它。
- **保留键红线**：`$oj$` 前缀是平台内部线格式（`toBigInt()` 编码为 `{"$oj$i64":"<十进制>"}`，
  `toUBigInt()` 为 `{"$oj$u64":"<十进制>"}`）——业务 JSON 数据不得以这类 `$oj$` 键为唯一键，
  否则在**参数位置**会被当作整数绑定。
- **MySQL 读侧的列类型边界（v0.1.94 起扩到十进制/时间/JSON/位串；v0.1.112 二进制改信封）**：**可读** = 整数家族（含
  `BIGINT UNSIGNED`）、文本家族（`TEXT`/`VARCHAR`/`CHAR`/`ENUM`）、`FLOAT`/`DOUBLE`、
  `DECIMAL`（十进制**字符串**）、`DATE`/`TIME`/`DATETIME`/`TIMESTAMP`/`YEAR`（ISO 8601，
  `TIMESTAMP` 带 `Z`；`YEAR` 数字）、`JSON`（**JSON 文本**，不自动 `JSON.parse`）、
  `BIT(n)`（**位串**，`b'10101'` → `"10101"`）；`BLOB`/`BINARY`/`VARBINARY` 自 v0.1.112 起输出
  **cellenv 信封** `$blob:`/`$binary:`/`$varbinary:<base64>`（**含合法 UTF-8 内容**，breaking）——
  判别依据：sqlx 对 binary charset 拒 String 解码，TEXT 永不落入二进制臂；
  **其余一律报错**：`GEOMETRY` 家族、`SET` 等。
  报错会点名列名与 MySQL 类型并给指路（`cast(x as char)` / `ST_AsText(x)`），
  **不会静默变 `null`**。另：`BOOLEAN`/`TINYINT(1)` 读出的是 **`1`/`0`（number）**，
  不是 `true`/`false`。
- **PostgreSQL 读侧的列类型边界（v0.1.94 起扩到 numeric/时间/JSON/UUID/数组；v0.1.112 bytea 改信封）**：**可读** =
  `boolean`、整数家族（`smallint`/`integer`/`bigint`）、`float4`/`float8`、文本家族
  （`text`/`varchar`/`char`）、`numeric`（十进制**字符串**，去尾零）、`date`/`time`/`timestamp`/`timestamptz`（ISO 8601，
  后者带 `Z`）、`json`/`jsonb`（**JSON 文本**）、`uuid`（规范文本）、**一维数组**（→ JSON
  数组，元素同口径，元素 `NULL` → `null`）。`bytea` 自 v0.1.112 起输出 **cellenv 信封**
  `$bytea:<base64>`（**含合法 UTF-8 内容**，breaking——原 lossy 裸串形态废止）；
  **其余一律报错**：`timetz`、`bit`/`varbit`、
  范围类型、几何、复合类型、多维数组——点名列名与 PG 类型并给 `cast` 指引，**不会静默变
  `null`**。
  `db.query` / `db.tx` 内的查询 / `db.stream` 用**同一套判据**（v0.1.94 起 `query`/`exec`/
  `tx_*` 也走 typed `Pool<Postgres>`；此前只有流式能读这些类型，同一列在两条路径结论不同）。
- **新增的这些类型只读**：写侧没有对称编码，回写须在 SQL 里显式转换
  （`insert into t (n) values (?::numeric)`；PG 直接绑字符串报 `42804`）。
- 完整契约（含 PG `numeric` 去尾零的成因、MySQL/PG 的标度差异）见
  `docs/devkit/db-guide.md` §10.6；判据表与排障另见仓库 `docs/numeric-limits.md`；
  `JSON.parse` 用法与读写范式见 `scenarios.md` 场景 48。

### kv / redis —— KV 存储

| API | 签名 | 说明 |
|---|---|---|
| `kv.get` | `get(key: string): Promise<string \| null>` | 取值（缺失 `null`） |
| `kv.set` | `set(key: string, value: string): Promise<boolean>` | 写值 |
| `kv.del` | `del(key: string): Promise<boolean>` | 删键 |
| `kv.expire` | `expire(key: string, ttlSec: number): Promise<boolean>` | 设过期（秒）；真 Redis 走 EXPIRE，内存 KV 惰性过期。`ttlSec` 越出 i64 值域**报错**（v0.1.84——此前回绕成负数会被 Redis 理解为「立即删键」） |
| `kv.incr` | `incr(key: string): Promise<number>` | 自增返回新值（键不存在从 0 起） |
| `kv.cas` | `cas(key: string, expected: string \| null, value: string \| null, ttlSec?: number): Promise<boolean>` | **原子比较写（v0.1.138，ABI 13）**：`expected=null` 表「键不存在才写」（此时 `value=null` 为幂等 noop——键不存在返回 `true` 且不写）；`value=null` 表「匹配则删除」（解锁原语）；值不匹配返回 `false` 且不写。`ttlSec` 缺省 = 无 TTL。真 Redis 走单条 EVAL Lua（GET 比较 → SET/DEL 同脚本执行，无 get→set 竞态窗口）；内存 KV 单写锁内完成。典型用法：锁句柄的 `unlock`/`extend`（见 `kv.lock`）与压实提交护栏（先 `cas(代际键, expected, new)` 再动数据——kv CAS 失败则禁止一切后续写） |
| `kv.setNX` | `setNX(key: string, value: string, ttlSec?: number): Promise<boolean>` | **原子占位（v0.1.138）**：键（存活视图中）不存在才写，返回是否写入；`ttlSec` 到期自动释放（真 Redis 走 `SET NX EX`）。锁与单飞的占位原语 |
| `kv.getSet` | `getSet(key: string, value: string, ttlSec?: number): Promise<string \| null>` | **原子换写（v0.1.138）**：无条件覆盖并返回旧值（缺失 `null`）；真 Redis 走 `SET … GET`（GETSET 自 6.2 废弃，不用） |
| `kv.lock` | `lock(key: string, opts?: { ttlSec?: number, retry?: { tries?: number, delayMs?: number } }): Promise<Lock>` | **租约锁（v0.1.138，JS 糖，`kv.lock` 与 `redis.lock` 同面）**：`setNX` 占位随机 token（`ttlSec` 缺省 30s 租约）；获取失败**抛错** `kv.lock: not acquired: <key>`（无 retry 时立即抛；`retry: { tries, delayMs }` 逐次重试，间隔经 `tasks.sleep`——本 runtime 无 timer 全局）。`Lock.unlock(): Promise<boolean>` = token 匹配才删（错 token/已过期返回 `false`，**不误删他人锁**）；`Lock.extend(): Promise<boolean>` = 同值续租。**unlock/extend 返回 `false` 即租约已失（过期或被夺）——调用方必须立即放弃所守护的工作**；正确性不得依赖锁（提交点再 `cas` 校验代际，锁只是吞吐优化） |

（`redis.get / redis.set / redis.del / redis.expire / redis.incr / redis.cas / redis.setNX / redis.getSet / redis.lock` 与上表同签名——二者同源同面。）

```ts
// 读穿缓存（摘自 src/order/detail/api.ts，改编）
const hit = await kv.get(key);
if (hit !== null) { json.ok({ cached: true, data: JSON.parse(hit) }); return; }
```

`redis` 全局与 `kv` 同源：`redis.default` 配置即真连（fail-fast），此时两者都走 Redis，
auth 会话也在同一 Redis（多实例共享的前提）；未配置时均为进程内存 KV。

### blob —— 对象存储（`blob:` 段启用，未配置调用即报错）

blob 的**全部内容**已收敛进独立单册 [`blob-guide.md`](blob-guide.md)（随 devkit 发布，
与本手册同源）：配置面（local/s3 双驱动 + 动态旋钮）、静态 JS 面、s3/MinIO 部署要点、
动态注册（register/unregister/ping/listRegistered）、枚举与元数据
（list/buckets/bucketInfo/metadata/versions，分页与弱一致口径）、批量
（deleteBatch/copyBatch/moveBatch）、分片直传（multipart 五件 + uploadLimits）、
带参预签名（url opts/urlCapabilities）、错误码表（`Error.code` + `[blob.<code>]`
前缀）、陷阱速查与 MinIO 真机冒烟配方。

速查（详语义一律见 blob-guide.md 对应节）：

```ts
blob(name?)                                  // 命名实例；裸调用 = blob("default")
blob.put(key, bytes, contentType?)           // §2；幂等 del；服务端 copy/move/readRange 同节
blob.url(key, opts?)                         // §8：opts {expiresIn 60..=604800, disposition, fileName}
blob.list({prefix?, delimiter?, maxKeys?,    // §5：只按 isTruncated+token 翻页（弱一致）
           continuationToken?, includeVersions?})
blob.buckets() / bucketInfo(bucket) /        // §5：尽力而为 errors 逐项；metadata 无 URL 字段
  metadata(key) / versions(key)              //    versions 未开版本 = []
blob.deleteBatch(keys) / copyBatch(pairs) /  // §6：同序逐项；上限 1000；并发 clamp 1..8
  moveBatch(pairs)                           //    deleteBatch 幂等（不存在 = ok:true）
blob.uploadUrl(key, {kind:"multipart"})      // §7：→ {uploadId}；uploadPartUrl 逐 part 预签名；
  multipartParts / multipartComplete /       //    断点续传（跳已完成 part）；abort 幂等 =
  multipartAbort / uploadLimits()            //    「无未完成分片」；maxBytes 对分片是咨询值
blob.putStreamOpen(key, contentType?)        // 流式上传会话（v0.1.151，本节自足）→ **不透明
                                             //    BigInt uploadId**（原样回传，无结构可探测）
blob.putStreamChunk(uploadId, bytes)         // 逐笔追加；**8MiB/笔上限**（超限 op 层拒，
                                             //    文案见 §13 错误表；大件分块循环见场景 89）
blob.putStreamFinish(uploadId) /             // finish 提交；abort 清理（临时文件回收）。
  putStreamAbort(uploadId)                   //    **行为变更（v0.1.151）：finish 后 abort =
                                             //    Err `already finished`**（不复写已转正对象；
                                             //    墓碑 FIFO 1024）——multipartAbort 的
                                             //    「abort 幂等」口径不变（那是 §7 的
                                             //    multipart 面，与 putStream 面无关）
blob.register(name, cfg) / unregister(name)  // §4：动态后端（blob.allow_dynamic_backends 开启）；
  ping(name) / listRegistered()              //    secretRef 宿主解封；租户作用域；SSRF 底线
blob.urlCapabilities()                       // §8：{maxTtlSeconds, supportsDisposition,
                                             //     returnsUnauthenticatedLink}
blob.readChunks(key, opts?)                  // 分块读 helper（v0.1.152 起 **blob global 方法**，
                                             //    handler/worker 通用；v0.1.151 的 lazy 内嵌通道
                                             //    仅探针可达，已接线解除）：async 迭代器、
                                             //    `for await` 消费；opts {chunkBytes?} 默认 4MiB/块、
                                             //    短读仍 yield、下一 next done
blob.writeChunks(key, chunks, opts?)         // 分块写 helper：chunks 任意同步/异步 iterable
                                             //    （async function* 产块时堆里任意时刻只有一块），
                                             //    逐笔过 putStreamChunk（**8MiB/笔**）→
                                             //    `Promise<{bytes}>`；opts {contentType?}；失败
                                             //    abort 后原样重抛。helper 固定走 **default 后端面**
                                             //    （与裸 blob 一致）——命名实例直用 putStream 族 +
                                             //    readRange 写同款循环（骨架照抄场景 89）
```

下载/直传路由与 multipart 流式落盘（`http.files[i].key`）见 blob-guide.md §2；
`PUT {base}/blob/{key}` 直传上限 `server.blob_upload_max_bytes`（默认 1 GiB）。
（v0.1.148）同源分片代理 `PUT {base}/blob/{key}/part?uploadId=&partNumber=`（REQ-G，
浏览器绕开 CSP/CORS 的分片直传，宿主预签并服务器侧转发）见 blob-guide.md §7。

### fs —— 本地文件（`fs:` 段启用，未配置调用即报错）

一次性读写 API（移植自 Deno `deno_fs`），**无 fd/流式句柄**——op 内自开自关，
池化 runtime 无跨请求 fd 泄漏面。与 `blob` 分工：blob 走对象存储（大文件/共享），
fs 走服务进程本地磁盘（配置、模板、落盘导出等小对象）。

| API | 签名 | 说明 |
|---|---|---|
| `fs.readFile` | `(path: string) => Promise<Uint8Array>` | 读二进制 |
| `fs.readTextFile` | `(path: string) => Promise<string>` | 读 UTF-8 文本 |
| `fs.writeFile` | `(path: string, data: Uint8Array) => Promise<void>` | 写二进制（覆盖） |
| `fs.writeTextFile` | `(path: string, data: string) => Promise<void>` | 写文本（覆盖） |
| `fs.mkdir` | `(path: string, opts?: {recursive?: boolean}) => Promise<void>` | 建目录 |
| `fs.remove` | `(path: string, opts?: {recursive?: boolean}) => Promise<void>` | 删除 |
| `fs.rename` | `(oldPath: string, newPath: string) => Promise<void>` | 移动/重命名 |
| `fs.stat` | `(path: string) => Promise<FileInfo>` | 元数据（`size` / `mtime` / `isFile` / `isDirectory` …） |
| `fs.readDir` | `(path: string) => Promise<AsyncIterable<DirEntry>>` | 列目录：迭代项 `{name, isFile, isDirectory, isSymlink}`（**不是字符串数组**）；迭代完自动关闭目录句柄 |

路径规则：**相对路径解析到 jail 根（`fs.root`）之下**（不是进程 cwd）；绝对路径必须在
root 内。越界（`..`、root 外绝对路径、root 内指向外部的 symlink）→ `NotCapable`；
readonly 下写类 API → `NotCapable`；路径不存在 → `NotFound`。
大文件不要走 fs（一次性 API 整体进内存）——GB 级请用 `blob`。

```yaml
fs:
  root: ./data     # jail 根；相对路径按 config.yaml 所在目录解析（缺省 "data"）
  readonly: false  # true = 写类 API 全拒
```

> **平台特权 fs 扩展（v0.1.75，`platform:` 段）**：`platform.modules` 名单中的特权模块
> （归属 = 请求级模块身份，URL/JS 侧不可伪造）的 fs 读写授权面 = **`fs.root ∪ platform.trusted_paths`**
> （门面裁决与 deno 内建 op 的第二道防线同口径放行）；非特权模块行为不变。
> 前提：**`fs:` 段已配置**（fs 未配置时恒非特权——trusted_paths 不会在无 jail 的前提下放行任何
> 路径）；`fs.readonly: true` 时写类 API 对 trusted_paths 同样全拒。越出集合报
> `NotCapable: path escapes fs.root: …`（文案不变，判定集合已扩为并集）。
> 配置写法见 §10「platform」。

### exec —— 外部命令执行（v0.1.75，`platform.exec` 段授权）

```ts
exec.run(argv: string[], opts?: {
  timeoutMs?: number;   // 缺省 30_000，硬上限 600_000（传更大值被钳到上限，不报错）
  stdin?: string;       // 可选，一次性写入后关闭写端（子进程读到 EOF）
}): Promise<{ code: number; stdout: string; stderr: string; encoding?: "lossy" }>
// encoding 仅在输出含非法 UTF-8 字节（有损解码过）时出现，见下「返回 vs 抛错边界」
```

另有流式消费形态：句柄式 `exec.spawn`（`for await` 消费 stdout/stderr）+ `exec.run` 的 `onStdout`/`onStderr` 回调，详见下方「exec 流式形态（v0.1.78）」小节。`stdin?` 自 v0.1.83 起**三形态一致支持**（含回调与 `exec.spawn`）。

外部命令原语：**无 shell**——spawn 只接受「授权模板匹配后重建的 argv」。安全形态 =
config 白名单 + argv 模板 + 平台特权限定，全部 fail-closed：

```yaml
platform:
  exec:
    ojm-installer:              # 模块名 → exec 授权；列出该模块 = 授权其 exec
      allow:                    # argv 模板：literal token 逐字相等，JS 只能填占位符
        - "tar -xzf ${path:archive} -C ${path:dest}"
        - "tar -tzf ${path:archive}"
      env: ["OJ_SECRET_KEY"]    # 透传环境变量白名单（值不进 JS 面）
```

- **授权与 `platform.modules` 相互独立**：exec 特权只看 `platform.exec.<模块>` 是否列出该
  模块——「有平台 API 特权无 exec」或反之都合法；两处都未配 = 该面全 deny。
- **模板匹配**：argv 逐 token 对 `allow` 条目匹配。literal token 必须**逐字相等**（tar 的
  `--use-compress-program` / 任意 `-f` 之类 option 注入因此无从下手）；占位符**恰吸收一个
  token**；token 数不齐 / literal 失配 → 0 命中，报 `exec template mismatch`；同一 argv
  命中 ≥2 条模板 → `exec template ambiguous`（歧义拒绝，不静默择一）。
- **两类占位符**：
  - `${path:NAME}`：吸收一个 token，值按**路径**校验——相对路径按 fs.root 折叠 +
    canonicalize，解析结果必须落在 **`fs.root ∪ trusted_paths`** 内（与 fs 轴特权扩展同一
    实现，无第二套语义）；放行后以 canonical 绝对路径传给子进程。
  - `${raw:NAME}`：仅字面收集，拒 `-` 开头（option 注入）与绝对形态（`/`、`\`、盘符起手），
    拒收以 `exec template mismatch` 报出（中段 `-`/`/` 合法，只看起手形态）。
  - 占位符名须匹配 `[A-Za-z_][A-Za-z0-9_]*`；未知占位符类型 / 一个 token 含多占位符 /
    未闭合 / 非法名等模板语法错在**调用期** fail-closed 抛
    `exec template parse failed (<raw>): …`（配置面原样保存、解析期报错是设计约定的时点）。
  - 占位符可带**字面前后缀**（同一 token 内，v0.1.79），用于 Windows `cmd /c echo %VAR%`
    的 `%…%` 变量定界：`cmd /c echo %${raw:NAME}%` 中 `%` 为字面定界符，占位符吸收中间子串
    `NAME`，重建时以模板前缀/后缀原样还原为 `%NAME%`；安全不变量不变——占位符仍吸收恰一个
    argv token，前后字面量来自受信模板、不引入注入面。`${raw:}` 的 option-like / 绝对形态
    校验作用在**中间子串**上（`%…%` 内填 `-x` / `/abs` 同样被拒）。
  - **同位置不要既配裸 raw 又配带定界符的 raw**：`cmd /c echo ${raw:word}` 是
    `cmd /c echo %${raw:NAME}%` 的**超集**，两条并存时任何 `%X%` 形态 argv 都同时命中 →
    恒报 `exec template ambiguous`（只给命中条数）。要同时支持「echo 任意词」与
    「echo 环境变量」，就把其中一条写成全字面模板（`cmd /c echo hello`）或换用不同的
    命令名 / literal 段落错开。
- **命令解析（模板首 token）**：必须是**裸名**——不接受占位符、不含 `/` `\` 路径分隔符。
  `"oj"` 特判解析为服务进程自身（`current_exe()`，serve 进程即 bin/oj，同版本自保证）；
  **linux glibc 打包形态例外**（v0.1.126，OJ-10）：该形态启动器以「ld-linux 作程序」拉起
  `oj.bin`（绕开宿主 glibc 版本限制），进程映像是随包加载器，`current_exe()` 不能当可执行体——
  双闸门（启动器导出的 `OJ_BUNDLED_LD` 在 **且** 进程映像确为 `ld-linux*` / `ld-*.so*`）命中时
  `"oj"` 自动重定向为 `随包 ld-linux --library-path <bin>/lib <bin>/oj.bin`（与 daemon re-exec
  同一判定、候选序与理由），用户 argv 原样接在前缀之后；`oj.bin` 缺失回退 `<bin>/oj` 启动器
  脚本，两者皆缺 → 解析期 fail-fast 点名（不静默回落，杜绝 ld 把子命令当共享对象加载的
  exit 127）；非打包形态（macOS / Windows / musl）行为逐字节不变。
  其余裸名在**宿主侧**按父进程 PATH 解析为**绝对路径**后 spawn（子进程 env 已清空、不继承
  PATH，宿主侧解析消除 execvp 回落默认路径的不确定性）。**Windows 额外按 `PATHEXT`
  补全扩展名**（`tar` → `tar.exe`、`cmd` → `cmd.exe`；`PATHEXT` 缺失时回落系统默认列表；
  同一目录先精确名、再逐扩展名；名字本身已带已知扩展名（`tar.exe`）则不再追加，不会出现
  `tar.exe.exe`）——只搜 PATH 目录（空条目跳过，**绝不搜当前目录**）。
  解析失败 → `exec: command resolve failed for '<name>': …`。注意：**子进程拿到的 argv[0]
  是解析后的绝对路径**，不是模板首 token 原文。
- **返回 vs 抛错边界**：进程正常跑到退出（**含非 0 退出码**）= 返回 `{code, stdout, stderr}`
  （信号终止映射 `code = 128 + signal`，TERM=15 → 143）；执行环境失败 = **抛错**——未授权 /
  模板失配 / 歧义 / 占位符路径越界为 `NotCapable` 类，超时 / 输出超限 / spawn 失败为普通
  Error 类（文案见下表）。**非 UTF-8 输出不再抛错**：缓冲形态与回调形态一致，按有损解码
  （非法序列 → U+FFFD）返回，并在结果上标记 `encoding: "lossy"`（仅此时出现）。
- **硬限制**：
  - stdout + stderr **流式合计 10MB 上限**（边读边计数；超限 kill 进程组 + 抛错，已收部分
    不随错返回）；
  - `timeoutMs` 缺省 30_000、硬上限 600_000（超出钳制）；到期先 `kill(-pgid, SIGKILL)` 整组
    击杀（含孙进程）再兜底杀直接子进程（Windows 无进程组对应物，仅杀直接子进程）；**stdin
    写入也在超时窗口内**——子进程不读 stdin 且输入大时 write 阻塞 → 超时兜底组杀（大 DDL /
    大输入显式调大 `timeoutMs`）；
  - stdout / stderr 按 UTF-8 解码，非法序列**有损替换为 U+FFFD** 并在结果标记
    `encoding: "lossy"`（二进制输出请用 `exec.spawn` 取原始字节）；
  - 子进程 cwd = **fs.root**；env 默认**空表**，仅 `env` 白名单透传（值不进 JS 面，PATH
    不继承）。cwd 钉定**不构成隔离边界**（无 OS 级 chroot）——文件可达性由 `${path:}` 校验
    承载，**不要**给子进程传越出授权集合的路径；
  - **未配 `fs:` 段 → exec 整体不可用**（`NotCapable: exec requires fs.root …`）；
  - tasks / WS 上下文无模块归属 → 恒拒（`exec requires module ownership …`）。
- **tar 解压范式**：`tar -tzf` 预检只是快速失败优化；**权威校验 = 解压后对目标目录全量
  walk**（symlink/hardlink/设备零容忍、组件级拒 `..`、总体积对账），配合 `.staging` 原子
  落位——完整三步范式见 `scenarios.md` 场景 34。

#### Windows 平台命令形态

Windows 无独立 `echo` / `cat` / `sh` 等可执行（这些只是 shell 内建），且**不自动探测 Git Bash /
WSL / MSYS**：

- 需要 shell 语义时，模板直接写成 `cmd /c <语句>`——例如   `["cmd","/c","echo","hello"]`、
  `["cmd","/c","type","__JAIL__/in.txt"]`；`cmd` 经 resolver 解析为绝对路径（如
  `C:\Windows\System32\cmd.exe`）后 spawn，与 unix 同语义。
- 命令名按 PATH 或 resolver 解析为绝对路径，跨平台一致；裸名 `sh` / `bash` 在 Windows 上
  不存在 → 解析失败抛 `command resolve failed`——**不要**在跨平台模板里写 `sh -c ...`，否则
  同一份配置在 Windows 部署即失败；unix 面用 `sh -c` 的模板，Windows 面须改写为 `cmd /c`
  等价形态（路径占位符、`${raw:}` 注入规则完全一致，只换最外层命令）。
- **刻意不引入 Git Bash 自动探测**：自动探测会 (1) 扩大命令解析面、引入 PATH / 注入歧义；
  (2) 与「命令名由配置白名单显式声明」的安全边界冲突；(3) 使同一模板在有无 Git Bash 的机器
  上行为不一致。Windows 命令形态请在模板里直接写 `cmd /c`，不要依赖 sh 仿真层。
- kill_tree 在 Windows 上无进程组对应物，仅 `start_kill()` 杀直接子进程（与 unix 整组击杀
  语义不同）；超时 / 输出超限仍触发兜底 kill，但孙进程可能残留——设计已声明此差异。
- **输出行尾随平台不同，oj 刻意不做归一**（v0.1.79）：`cmd /c echo x` 的 stdout 是
  `"x\r\n"`（cmd 的 `echo` 恒以 CRLF 收尾），而 `cmd /c type <file>` **原样吐文件字节**、
  不补行尾（文件无行尾 → 输出亦无行尾）。exec 返回子进程**原始字节**（与
  `Deno.Command.output` / Node `child_process` 同口径），不做 CRLF→LF 归一——
  二进制 / 压缩包管道必须保真；跨平台文本比对请用 `trimEnd()` 或 `split(/\r?\n/)`，
  **不要**在跨平台代码里写死 `"\n"`。
- **Windows 子进程输出是本地代码页（GBK / CP1252 等），不是 UTF-8**（v0.1.79 起；
  有损解码自 v0.1.117）：输出含非 ASCII（中文路径、中文报错、`ping` 的本地化文案、`tar -tvzf`
  的本地化月份名等）时，缓冲形态与回调形态一致，按**有损解码**返回（非法序列 → U+FFFD），
  并在结果上标记 `encoding: "lossy"`；`exec.spawn` 仍给原始字节由 JS 自行解码。
  **`chcp 65001` 只改控制台代码页，不改变子进程写入管道的编码**（管道走进程 ACP）——
  不能作为跨平台输出转 UTF-8 的可靠手段；需精确字节请用 `exec.spawn` 取原始
  `Uint8Array` 并按实际代码页解码（如 `new TextDecoder("gbk")`）。
- **`%VAR%` 要用带字面前后缀的占位符**（v0.1.79）：`cmd /c echo %VAR%` 的 `%…%` 是 cmd 的
  变量定界符、无法拆成独立 token，模板写成 `cmd /c echo %${raw:NAME}%`，JS 侧照旧传
  `["cmd","/c","echo","%VAR%"]`。**别与 `cmd /c echo ${raw:word}` 并存**——后者是前者的
  超集，`%X%` 形态 argv 恒判 `exec template ambiguous`；两者要共存就把其一写成全字面
  模板或换不同命令名。

#### exec 流式形态（v0.1.78）：exec.spawn 句柄 + exec.run 回调

**exec** 提供两种消费形态，统一建在 Rust 侧「spawn 到 双管道并发 drain 到 边读边推进」的流式底座之上；A（回调）是 B（句柄）之上的 JS 糖，不引入第二套读循环、不新增命令构造面（安全闸门全复用）。

    // B：句柄式（新增）——stdout/stderr 为 AsyncIterable<Uint8Array>
    const h = await exec.spawn(
      ["sh", "-c", "for i in 1 2 3; do echo $i; sleep .2; done"],
      { timeoutMs: 30000 },
    );
    // 逐块解码多字节文本（含中文）时**复用同一个 decoder 实例**或攒够字节再解：
    // 每块 new 一个 TextDecoder 会在块边界把 UTF-8 序列切坏 → U+FFFD。
    const dec = new TextDecoder();
    for await (const chunk of h.stdout) log(dec.decode(chunk, { stream: true }));
    const code = (await h.exit()).code;   // 信号终止 128+sig（TERM=15 到 143）
    h.kill();                            // 主动整组击杀（unix: kill(-pgid, SIGKILL)）

    // A：回调式（扩展现有）——逐块转发给回调，**同时**攒下全量；返回
    // { code, stdout, stderr }（stdout/stderr 为全量 merge 后的**有损**解码，
    // 非法 UTF-8 → U+FFFD，不抛；受 10MB 合计上限约束——v0.1.79 订正）
    const r = await exec.run(["sh", "-c", "..."], {
      onStdout: (chunk) => process.stdout.write(chunk),
      onStderr: (chunk) => process.stderr.write(chunk),
      timeoutMs: 5000,
    });

- **exec.spawn(argv, opts?)** 返回句柄 { rid, pid, stdout, stderr, kill, exit }：h.stdout / h.stderr 为 AsyncIterable<Uint8Array>，EOF 时迭代自然结束；h.exit() 等待子进程退出返回 { code }；h.kill() 主动整组击杀。
- **exec.run(argv, opts?)** 向后兼容：无 onStdout / onStderr 时返回 { code, stdout, stderr }（非 UTF-8 输出**有损解码**、结果带 `encoding: "lossy"`，不再抛错）；带回调时逐块转发给回调，返回形状**同样是 { code, stdout, stderr }**（v0.1.79 订正：此前文档称「返回 { code }、不缓冲整段」，实现实际是把全部分块攒在内存后 merge，只是解码改走**有损** TextDecoder、非法 UTF-8 变 U+FFFD 而**不抛**）。要真正的逐块流式（不占内存、拿原始字节）请用 `exec.spawn`。
- **opts 差异**：timeoutMs?（缺省 30_000，硬上限 600_000，超出钳制）两形态共用；**stdin? 三形态都支持**（v0.1.83 订正：此前仅无回调的 `exec.run` 支持，回调 / `exec.spawn` 形态传了会被**静默丢弃**、子进程 stdin 恒为 null）——语义一致：一次性写入后关闭写端；子进程不读且输入大导致 write 阻塞时，由超时兜底组杀（与缓冲形态同窗口）。
- **背压（重要）**：stdout/stderr 经有界 mpsc（16 槽 x 8KiB）送消费端；JS 不 for await 拉取 到 通道满 到 drain 在 send 上挂起 到 子进程管道满 到 子进程自然暂停（真实子进程语义，正确背压）。不消费流 = 子进程在输出填满管道时阻塞，不是 bug，也别指望 exit() 在流未消费时返回——先消费（或 break）再 exit()。
- **资源回收（每请求）**：句柄 rid 进 OpState.resource_table；close()（JS 释放 / runtime 归还 / 异常丢弃都覆盖）同步整组击杀子进程，杜绝跨请求/租户泄漏与 next_rid 回绕 panic。drain 任务与子进程同生命周期：handle close 到 kill 到 管道 EOF 到 drain 自然结束。
- **rid 仅本 runtime 可达**：进程内 ResourceId，跨模块/跨请求无法凭 rid 触达他人会话；kill 只能杀自己 spawn 的会话（无 pid 入参，只接受本会话 rid）。
- cwd = fs.root、env 空表（仅 `env` 白名单透传）、命令解析与全部安全闸门，三形态**完全一致**（见上「硬限制」）。
- **差异只在「超限时怎么告诉你」**（v0.1.79 订正：此前称「与缓冲形态完全一致」，不准确）：

  | 情形 | 无回调 `exec.run`（缓冲） | `exec.run` 带回调 | `exec.spawn` 流式 |
  |---|---|---|---|
  | 输出合计 > 10MiB | **抛** `exec output limit exceeded` | 不抛：整组击杀，`code = 137`，回调收到的块被截断 | 同左（流提前 EOF，`code = 137`） |
  | `timeoutMs` 到期 | **抛** `exec timed out after N ms` | 不抛：整组击杀，`code = 137` | 同左（`code = 137`） |
  | 输出非 UTF-8 | 不抛：有损解码（U+FFFD），结果标记 `encoding: "lossy"` | 不抛：`stdout` / `stderr` 为有损解码（U+FFFD），同样标记 `encoding: "lossy"` | 不抛：给原始 `Uint8Array`，JS 自行解码（无 `encoding` 字段） |
  | 内存占用 | 全量（≤10MiB 封顶） | 全量（≤10MiB 封顶） | 仅当前块（16 槽 × 8KiB 背压） |

  **别用 `try/catch` 的成功当「跑完了」**：回调 / 流式形态下超时与超限不抛错，只把 `code` 打成 137 并截断输出——必须同时校验 `code`，且不要拿被截断的 stdout 当完整结果（安全判定只认原始字节，见上表）。

错误文案速查**（文案以实现为准；「类」= 错误分类，`NotCapable` 为授权面，其余为普通
Error）：

| 文案 | 类 | 触发 |
|---|---|---|
| `exec not configured (config platform.exec section missing)` | NotCapable | 未配 `platform.exec` 段 |
| `exec requires module ownership (request has no module context)` | NotCapable | tasks / WS 等无模块归属的上下文 |
| `module '<m>' is not authorized for exec` | NotCapable | 模块不在 `platform.exec` 授权表 |
| `exec requires fs.root (config fs: section missing)` | NotCapable | 未配 `fs:` 段 |
| `exec template mismatch: <reason>` | NotCapable | 0 命中：literal 失配 / token 数不齐 / `${raw:}` 拒 `-` 开头或绝对形态 |
| `exec template ambiguous: argv matches <N> authorized templates` | NotCapable | ≥2 条模板同时命中（不静默择一） |
| `exec ${path:NAME}: path outside fs.root and trusted_paths: <p> (resolved <abs>)` | NotCapable | 路径占位符越出 `fs.root ∪ trusted_paths` |
| `exec template parse failed (<raw>): <e>` | Error | 模板语法错（未知占位符类型 / 未闭合 / 非法名 / 首 token 含路径分隔符等） |
| `exec: command resolve failed for '<name>': …` | Error | 命令名解析失败（含 `command '<name>' not found in PATH`；v0.1.126 起打包形态还含 `oj: packaged layout broken under <dir>: neither oj.bin nor oj launcher found`——`OJ_BUNDLED_LD` 在但 `<bin>` 下两个候选都缺，属部署破损，点名而非回落） |
| `exec: spawn failed for '<abs>': <e>` | Error | 进程启动失败 |
| `exec timed out after <N> ms (process group killed)` | Error | 超时到期（整组击杀）——**仅无回调的 `exec.run` 抛**；回调 / `exec.spawn` 形态不抛，只把 `code` 打成 137 并截断输出（v0.1.79 订正） |
| `exec output limit exceeded (10485760 bytes cap, stdout+stderr combined)` | Error | 输出合计超 10MB——**仅无回调的 `exec.run` 抛**；回调 / `exec.spawn` 形态同上为 `code = 137` + 截断（v0.1.79 订正） |
| `exec: stdin write failed: <e>` | Error | stdin 写入失败 |

> v0.1.117 起，非 UTF-8 输出**不再抛** `exec: stdout/stderr is not valid UTF-8`：缓冲形态与回调
> 形态都改为有损解码（U+FFFD）并在结果标记 `encoding: "lossy"`；`exec.spawn` 仍给原始字节。
> 该错误文案已废止（Windows 本地代码页 / `tar -tvzf` 本地化月份名等均走有损路径）。

### yaml —— YAML 读写原语（v0.1.75，无特权，始终可用）

```ts
yaml.parse(text: string): Promise<unknown>;      // 只读解析（异步：Rust 阻塞池执行，须 await）
yaml.stringify(value: object): Promise<string>;  // 仅承诺机器产物（manifests.yaml）往返（异步）
```

纯解析原语，不占 platform 授权面（所有模块、tasks/WS 上下文均可用）。parse 在 Rust
阻塞池执行（不卡 isolate），带独立 5s deadline 与**三预算**，超限一律抛错点名：

- **输入 1 MiB**：超限报 `yaml.parse: input exceeds 1 MiB limit (N bytes)`；
- **节点总数 100_000**（含 alias 引用展开出的每个节点）：billion laughs 链式放大
  （`a1: &a1 [*a0,*a0]` 逐层翻倍）在展开侧计节点，超限报
  `yaml.parse: node budget exceeded`；serde_yaml 内建的 alias 重放上限先触发时映射为
  `yaml.parse: alias budget exceeded (alias replay amplification)`；
- **嵌套深度 128**：约 20 万 `[` 即合法 1MB 输入而递归下降栈溢出不可捕获——超限报
  `yaml.parse: nesting depth limit exceeded (128)`（进程存活，不崩）。

语义细则（实测钉死，serde_yaml 0.9.34）：

- **重复键**：后键覆盖（`a: 1\na: 2` → `{a: 2}`），不报错；
- **多文档**（`---` 分隔）→ 抛 `expected a single YAML document`；
- **非字符串键**（`1: a` / `null: a`）→ 抛 `non-string mapping key not supported`；
- **NaN / `.inf` / `.nan`** → 抛 `non-finite number (NaN/Inf) not supported`（取更严取向）；
- **大整数**：超出 2^53-1 一律十进制字符串（i128/u128 级在解析器内即转；i64/u64 级出口过
  数值护栏，与「大整数与 i64」一节同形态），`json.ok` 不会 500；
- **空文档**（空串/纯空白）→ `null`；
- **非法 YAML** → `yaml.parse: invalid YAML at line N column M: <detail>`（带行列）。

> ⚠️ **stringify 禁用于 config.yaml 回写**：serde_yaml 往返丢注释与空白。改 config 只走
> 文本手术三步模式（`fs.readTextFile` → 只改目标段 → `yaml.parse` 语义复检 → 写回，
> 路径授权见第 10 章 `trusted_paths`）。stringify 只承诺**机器产物**（manifests.yaml
> 形状的 map/list/标量）往返；**对象键输出保留 JS 对象键插入序（整数型键先行），
> 不排序**——需确定序请在 stringify 前自行归序（键序由单测钉死，运行时依赖
> deno_core 传递开启的 serde_json `preserve_order`，该 feature 撤销即测试红）。

| 错误文案 | 说明 |
|---|---|
| `yaml.parse: input exceeds 1 MiB limit (N bytes)` | 输入超限 |
| `yaml.parse: node budget exceeded` / `yaml.parse: alias budget exceeded (alias replay amplification)` | 节点 / alias 重放预算超限 |
| `yaml.parse: nesting depth limit exceeded (128)` | 嵌套超深 |
| `yaml.parse: expected a single YAML document (multi-document input rejected)` | 多文档输入 |
| `yaml.parse: non-string mapping key not supported` | 非字符串键 |
| `yaml.parse: non-finite number (NaN/Inf) not supported` | NaN / `.inf` / `.nan` |
| `yaml.parse: invalid YAML at line N column M: <detail>` | 语法错（带行列） |
| `yaml.parse: timed out after 5s` | hang 兜底（预算内正常解析为毫秒级） |
| `yaml.stringify: <e>` | 不可序列化值 |

### sql.parse —— 一等 SQL 解析服务（v0.1.143，v0.1.159 增 duckdb + 递归血缘；无特权，始终可用）

```ts
sql.parse(sqlText: string, opts?: { dialect?: string }): {
  dialect: string;
  tables: { name: string; schema: string | null; alias: string | null }[];
  columns: { table: string | null; column: string }[];
  ctes: string[];
  lineage: {
    output: { table: string | null; column: string | null };
    sources: { table: string; column: string }[];
  }[];
  sourcesRecursive: {
    output: { table: string | null; column: string | null };
    sources: { table: string; column: string; path: string[] }[];
  }[];
  ast: object;
};
```

纯函数解析原语（vendored node-sql-parser 5.4.0，Apache-2.0，二进制内嵌懒加载）——无 I/O、
无副作用、不取租户数据，**同步**返回（解析跑在当前 runtime，预算内输入为毫秒级）。多方言
把 SQL 解析为结构化结果，直接替换模块内掩码正则 / 手写 tokenizer 路径（典型：查询历史
`registerSql` 的列级血缘摄入）。

**方言**（`opts.dialect` 必填，无魔法默认）：`mysql` `mariadb` `postgresql` `sqlite`
`snowflake` `transactsql` `trino` `bigquery` `hive` `flinksql` `db2` `redshift` `athena`
`noql`、`duckdb`（v0.1.159）；别名 `pg → postgresql`、`mssql → transactsql`。

**duckdb 兼容子集（v0.1.159）**：5.4.0 无 duckdb 方言，本服务把 duckdb 走「转写为
postgresql 再解析」——覆盖标准 SELECT / CTE / JOIN / WHERE / GROUP BY / ORDER BY / LIMIT、
pg 风格 `::` cast 与 `ILIKE`、反引号标识符（转写为 pg 双引号，跳过单引号字符串）；返回
`dialect:"duckdb"`（回显调用方方言）。**子集外构造 fail-loud**：`QUALIFY` / `PIVOT` /
`UNPIVOT`、`read_*()` 表函数、duckdb 专有时间函数、`::STRUCT/LIST/...` 集合 cast 一律抛
 `reason:"unsupported_duckdb_syntax"`（附 `construct` / `snippet` / `offset`），绝不静默按 pg
解析出误导 AST。扫描前先屏蔽单引号字符串、双引号/反引号标识符与 `--`/`/* */` 注释
（等长空格替换，真实构造的 `offset` 不漂移），故 `'QUALIFY'` 字面量或注释里的关键字不误报。
duckdb 下语法错误的 `location` 偏移基于转写后 SQL。

**返回字段**：

- `tables`：基表（含 create/insert/update 目标与嵌套子查询内的基表）；**CTE 名与派生子查询别名不入列**；基表别名如实保留（`FROM customers c` → `alias:"c"`；自连接 `FROM emp a JOIN emp b` 两条别名条目都在，裸列相应诚实降级 null）。
- `columns`：全语句引用到的列（含 WHERE/ON）；限定列经别名归一，裸列在单源作用域归属、多源（join）降级 `table:null`（无 schema 知识，不猜）；去重，语句级平面投影（不做逐作用域解析——逐作用域精度看 `lineage`）。
- `ctes`：**语句级** WITH 名（按出现序）——子查询/CTE 体内声明的 WITH 不入列、不遮蔽同名基表。
- `lineage`：仅顶层 SELECT，每个输出列一条。**口径冻结（v0.1.143 起不变）**：`output.table` 记**别名背后的来源名**（CTE 名保留如 `recent`；匿名派生子查询为 null），不记别名本身；`sources` 为穿透**单层** CTE / 派生子查询后的基表来源，链式 CTE 停在边界名（不递归第二层）；`SELECT *` 以 `output.column:"*"` 呈现（含全列语义）；`COUNT(*)` 等表达式输出 `output.column` 为 null。**既有摄入继续读本字段，语义不变。**
- `sourcesRecursive`（v0.1.159）：与 `lineage` **平行同序**的递归血缘，每个输出列一条 `{output, sources:[{table,column,path}]}`；沿 CTE / 派生子查询**递归穿透到基表**，`path` 为输出列到该基表经过的别名链（如链式 `b→a→t1` 的 `path:["b","a"]`）；DAG 两路引用同一 CTE 不误判环（去重键含 path，两路都保留）；自引用 CTE 抛 `lineage_cycle`、深度超 32 抛 `lineage_depth`（绝不栈溢出）。`SELECT *` / 未物化列停在边界名。**要全量递归血缘用本字段，不要再对 `lineage.sources` 自行展开。**
- `ast`：解析器原生 AST（JSON 安全克隆）。体积可达输入 ~10 倍——契约含 `ast` 即调用方付费，**不截断**；预算按输入字符计。

**口径与限制**：

- **单语句**：一次一句；多语句（`;` 分隔）报 `syntax`（附 `statements` 计数）。
- **预算 1 MiB 输入**（1048576 字符），先于解析拒绝；解析同步跑在 runtime 线程（长解析由调用方超时面兜底）。
- **DDL（create/alter/drop）**：tables 含目标表，**columns/lineage/sourcesRecursive 恒空**（create_definitions 是 schema 定义而非引用）。
- **postgresql 双引号标识符**按列引用处理（pg 双引号即标识符）；标识符一律去引号**逐字保留**（中文名原样；mysql 反引号同）。
- **每 runtime 各自懒加载**：vendored 包 ~2.5MB，首次 `sql.parse` 每 runtime 拉取一次（loader 自带 memo）——池化 N 个 runtime 各持一份已解析代码，内存代价换冷启动零回退。

**错误**（Error own props：`code:"OJ_SQL_PARSE"` + `reason` + 上下文字段；`reason` ∈
`input|dialect|budget|syntax|engine|unsupported_duckdb_syntax|lineage_cycle|lineage_depth`）：

| reason | 触发 | 附加字段 |
|---|---|---|
| `input` | sqlText 非字符串 / 空串纯空白 | — |
| `dialect` | dialect 缺失 / 非字符串 / 不在支持表 | `supported`（全表）；未知/非串时附原始 `dialect` |
| `budget` | 输入 > 1 MiB（1048576 字符） | `length`、`max`、`dialect` |
| `syntax` | 解析失败（含多语句；纯注释 = 0 条语句同样拒绝） | `location`（{start,end}×{offset,line,column}，解析器给出行列时）、`dialect`；多语句附 `statements` |
| `engine` | 解析器/契约抽取的资源限制（深嵌套栈耗尽），进程不受影响 | `dialect` |
| `unsupported_duckdb_syntax` | duckdb 子集外构造（QUALIFY/PIVOT/UNPIVOT/read_*()/专有时间函数/集合 cast） | `dialect:"duckdb"`、`construct`、`snippet`、`offset` |
| `lineage_cycle` | 递归血缘遇自引用 CTE（v0.1.159） | `cte`、`path` |
| `lineage_depth` | 递归血缘深度 > 32（v0.1.159） | `max`、`path` |

```ts
// 查询历史血缘摄入（替换掩码正则路径的典型形态）
const r = sql.parse(sqlText, { dialect: db.dialect() }); // 方言随连接
for (const e of r.lineage) {
  // e.output {table, column} ← e.sources [{table, column}]（单层，口径不变）
  await db.table("query_lineage").insert({
    output_table: e.output.table, output_column: e.output.column,
    source_table: e.sources[0]?.table ?? null, source_column: e.sources[0]?.column ?? null,
  });
}
// 要全量递归血缘（穿透链式 CTE 到基表）：读平行字段 sourcesRecursive
for (const e of r.sourcesRecursive) {
  for (const s of e.sources) {
    // s.path 为别名链，如 ["b","a"]：s.table 即穿透后的基表
    await db.table("query_lineage_recursive").insert({
      output_column: e.output.column, source_table: s.table,
      source_column: s.column, path: s.path.join(">"),
    });
  }
}
```

> **迁移说明（v0.1.159）**：`sourcesRecursive` 是**新增**字段，`lineage` / `lineage.sources` 口径
> 逐字不变——既有摄入代码无需改动；只有需要穿透到基表的场景（如跨层血缘图谱）才切到
> `sourcesRecursive`。DuckDB 查询历史现可解析（`dialect:"duckdb"`）；子集外构造显式失败，
> 不会静默产出错误血缘。

### server —— 平台级控制（v0.1.75，platform 特权）

```ts
server.reloadConfig(force?: boolean): Promise<{
  generation: number; unchanged: boolean;
  applied: string[]; restart_pending: string[]; kept_listener: string[];
}>
```

进程内触发热更，与 `POST {base}/_system/config` 调**同一 executor 实例、同一把串行
锁**（响应三清单语义见第 10 章「配置热更新（reload_api）」）：

- **特权**：仅 `platform.modules` 名单内的模块可调（特权是请求级归属，见 `platform:`
  段说明）；tasks/WS 上下文无归属恒 `NotCapable`。
- **返回形状恒定**：`unchanged=true` 时三清单为空数组，JS 无需分支。
- **`force`（v0.1.123；v0.2.8 supervisor 形态语义统一）**：`force=true` 跳过 unchanged 幂等闸门强制换代（`unchanged` 恒 false）。单进程形态零差异照常影子装配（无段 diff 且锁未变时 `applied=[]`）；**supervisor 形态（`oj serve` 默认）恒执行物理换代**——config 与 manifests 锁双双未变也滚新一代 worker（「重启业务子进程」语义）。与 HTTP `?force=1` 同源；
  busy（并发 409）与空 body 校验（HTTP 侧 400）**不豁免**；force 不改变闸门基线
  （强制换代后，无 force 调用仍按幂等判定）。缺省/非布尔 = 未强制，行为与旧版一致。
- **不可用形态**：`oj test` / 嵌入式（无热更执行器）抛 `reload not available`。
- **并发**：与 HTTP POST 共享串行锁——撞锁一方抛 busy 错误，**不静默排队**。
- **⚠️ actor 占用**：热更在独立线程跑影子装配（**秒级**：DB verify + 模块转译），
  **触发 reload 的 handler 所在 actor 在此期间被占用**、不归还池；大规模热更期间
  该 actor 的后续请求短暂排队。避免在流量高峰频繁触发。

| 错误文案 | 说明 |
|---|---|
| `NotCapable: module 'x' is not platform-privileged` | 调用模块不在 `platform.modules` |
| `NotCapable: platform APIs require module ownership (request has no module context)` | tasks/WS 上下文无归属 |
| `reload not available (not running under oj serve)` | `oj test` / 嵌入式无执行器 |
| `server.reloadConfig: reload in progress (busy)` | 并发触发撞串行锁（HTTP 侧同语义 409） |
| `server.reloadConfig: HTTP 400: <原因>` | 归一/装配失败（旧代继续服务，不破坏在跑实例） |
| `server.reloadConfig: HTTP 400: platform module '<name>' must not be hot-installed …`（v0.1.122） | 热装 `platform.modules` 特权名被抢注拦截——特权模块只能放入 `platform.root` 后重启（失败零副作用，代际不动） |
| `server.reloadConfig: HTTP 500: old task pool did not stop within 10s — reload aborted`（v0.1.123） | 旧代任务池停滞超时——reload 拒绝、代际不动；已闭门装配的新代任务**就地收场**（置位换代 flag + 停池 join，不泄漏空转线程），旧代继续服务 |
| `server.reloadConfig: HTTP 500: spawn cron-driver: …`（v0.1.123） | cron driver 线程拉起失败（线程资源耗尽）——装配中止、旧代继续服务（**不静默降级**为无 cron 运行） |
| `server.reloadConfig: HTTP 400: manifests: …`（v0.2.8） | 锁解析失败/类型错（`manifests: parse <path>: …`）或挂载解析失败（目录缺失/前缀重复，`manifests: mounts[i]: …`）——supervisor 换代预检 fail-fast，**不换代**、旧代码续服务；修复后重调（对照：能解析但模块树不完整走 500 回滚腿，见下）。注意：挂载目录在 boot 后被删的站会**每次 reload 都 400**，直到目录恢复 |
| `server.reloadConfig: HTTP 500: slot <n> failed to restart after 3 attempts`（v0.2.8） | 锁可解析但模块树不完整（版本目录缺 `manifest.yaml`/`routes.js` 等）——新 worker 装配失败 3 次重试后**整代回滚**：旧 worker 恢复、旧代码续服务；文件落盘完整后重调 |

### bus —— 订阅发布

| API | 签名 | 说明 |
|---|---|---|
| `bus.publish` | `publish(topic: string, data?: unknown \| Uint8Array): Promise<number>` | 广播给订阅该 topic 的**全部 WS 会话**，返回接收方数（无订阅返回 0）：JSON 数据 → Text 帧 `{"topic":…,"data":…}`；Uint8Array/ArrayBuffer → **Binary 帧原字节**（不包信封，v0.1.16 起，wire 约定见第 13 章） |
| `bus.subscribe` | `subscribe(topic: string, opts?: { group?: string }): Promise<void>` | 当前 WS 会话订阅 topic（**HTTP 路径调用报错**——订阅对象是连接本身）。`opts.group`（v0.1.139）：分布式 broker 显式消费组——**kafka 臂**覆盖 `group.id` 并置 `auto.offset.reset=latest`，同组跨实例**分摊消费**（一个事件恰一个实例处理）；缺省/空串 = 插件缺省（cfg `broker.group`，offset 语义维持 earliest）。进程内总线（订阅即进程本地广播）与 rabbitmq 臂（匿名排他队列天然广播）**忽略 group**——跨实例分摊必须 kafka + 显式 group |
| `bus.kind` | `kind(): Promise<string>` | 活跃 broker 类型：`"local"` / `"kafka"` / `"rabbitmq"`（异步 op，判等须 `await`） |

方向约定：**HTTP handler 发布，WS 会话订阅**。订阅在连接断开自动清除；同一会话重复订阅
幂等去重。`bus.kind()` 为异步，返回 `Promise<string>`，判等须 `await bus.kind()`。

```ts
// HTTP 发布（任意 api.ts）
const n = await bus.publish("news", { text: "hi" });
json.ok({ receivers: n });

// WS 订阅（ws.ts 内，见第 4 章 ws.ts 小节）
bus.subscribe("news");

// 跨实例分摊（v0.1.139，kafka 臂）：N 个实例同 group 共同消费同一 topic，
// 每个事件只被组内一个实例处理；不传 group = 插件缺省组（广播面按 cfg）。
bus.subscribe("jobs", { group: "worker" });
```

缺省 `broker` 为进程内总线（跨实例不互通）；`broker.kind: kafka|rabbitmq` 需对应插件。
**rabbitmq 推送订阅自愈**（v0.1.84）：消费循环遇连接/通道级错误按退避重建（0.5s 起、上限
10s、成功收信即重置），不再一次抖动即 topic 永久停摆；**首次**搭建失败仍同步报错（失败回滚
语义不变）。自愈窗口内消息会延迟，至多 ~10s 一轮。

### es —— Elasticsearch（`es:` 段启用，未配置调用报 `es not configured`）

| API | 签名 | 说明 |
|---|---|---|
| `es.search` | `search(index: string, dsl?: unknown): Promise<Json>` | `POST {endpoint}/{index}/_search`，直通 ES 响应体 |
| `es.index` | `index(index: string, id: string, doc?: unknown): Promise<Json>` | `PUT {endpoint}/{index}/_doc/{id}?refresh=true`（写完即可查） |
| `es.del` | `del(index: string, id: string): Promise<Json>` | `DELETE` 同路径（幂等，缺失返回 404 体） |

index / id 限 `[a-zA-Z0-9_-]+`（防路径注入）；非 2xx 报错带 ES 返回体。

### mail —— 邮件投递（`smtp:` 段 + `oj-mail` 插件启用）

> 完整手册（架构/插件内幕/附件与 raw 语义/反馈通道/安全清单/运维与已知限制）：
> `docs/mail-smtp.md`。本节为业务速查。

配顶层 `smtp:` 段即启用全局 `Mail` / `mail`（`mail === new Mail("default")`）；未配置时调用报
`mail not configured (config smtp: section missing, or oj-mail plugin not loaded)`。
**投递**在 `oj-mail` 插件内（lettre 连接池 + 有界队列 + worker 池）；**宿主**（即 oj 进程
本身）负责入参校验（CRLF 剥离/地址强校验/白名单）、附件字节解析、结果存储与 bus 反馈。
凭据只在 config → 插件，**不进 JS**（`Mail.profiles()` 只列 profile 名）。

| API | 签名 | 说明 |
|---|---|---|
| `new Mail(key)` | `Mail(key?: string)` | profile 实例；`key` = `smtp:` 段里的 profile 名（缺省 `"default"`），未声明的 key 报错（不回落 default） |
| `mail.send` | `send(m: SendRequest): Promise<Envelope>` | 异步 transport；resolve 投递结果信封 |
| `mail.sendSync` | `sendSync(m: SendRequest): Promise<Envelope>` | 同步 transport（插件 worker 内 `spawn_blocking` 投递） |
| `mail.enqueue` | `enqueue(m: SendRequest): Promise<Envelope>` | 入队即回 `{code:0,data:{jobId}}`；真实完成经 `mail.result` 与 bus 上送。**jobId 由宿主生成**（调用方传入值被剥离） |
| `mail.result` | `result(jobId: string): Promise<Json \| null>` | 查宿主侧结果（未命中/已过期/**非本归属** → `null`）。归属 = `new Mail(key)` 的 key + 模块 + 租户：跨 profile/模块/租户都拿不到（用 bus `mail.result` 做跨模块通知） |
| `mail.sendRaw` | `sendRaw(o: SendRawRequest): Promise<Envelope>` | 原始 MIME 投递（`raw` 原文 + 结构化 `from`/`to` 作信封；与 `attachments` 互斥） |
| `Mail.profiles` | `Mail.profiles(): Promise<string[]>` | 已配置 profile 名清单（**非密钥面**） |

`SendRequest` 字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `from` | `string` | 必填，发件人（`user@domain`；须命中 `allowed_from`） |
| `to` / `cc` / `bcc` | `string[]` | `to` 至少一个；三者全部须命中 `allowed_recipients` |
| `subject` | `string?` | 主题（换行被**剥离**，非拒绝） |
| `text` / `html` | `string?` | 正文（换行原样保留）；两者至少给一个，或带附件 |
| `headers` | `Record<string,string>?` | 自定义报头（值剥 CRLF）；**不得**覆盖 From/To/Cc/Bcc/Subject |
| `attachments` | `Attachment[]?` | 见下 |
| `sync` / `enqueue_only` | — | **JS 侧无效**：宿主按调用方法（`send`/`sendSync`/`enqueue`）覆写 |

附件（**引用式**，字节不进 JS、不走 base64；`filename` 必填，来源二选一）：

```ts
attachments: [
  { filename: "report.pdf", blobKey: "r2d2" },              // blob 后端（blob 字段选后端，缺省 default）
  { filename: "note.txt", path: "reports/note.txt", mime: "text/plain" },  // 项目根内本地文件
]
```

- `path` 必须落在**项目根**内（`../` 越界即拒；符号链接经 canonical 化覆盖，读盘用同一
  canonical 句柄防 TOCTOU）。
- MIME 三源决议：显式 `mime` → 文件扩展名 → 字节嗅探 → `application/octet-stream`。
- **大小上限**（`smtp.max_attachment_bytes` 默认 10 MiB / `smtp.max_total_attachment_bytes`
  默认 25 MiB）：超限 `code:5`；`path` 路先看长度，超限文件不读进内存。
- `sendRaw` 与 `attachments` **互斥**（原文自带内容）。

信封与错误码：所有方法都 resolve 信封（**只有「未配置 mail」抛异常**）：

| `code` | 含义 |
|---|---|
| `0` | 成功：`data.messageId` 为投递凭据（异步 transport 为 SMTP 应答文本，FileTransport 为落盘 `.eml` 文件名主干）；`data.jobId` 为作业号 |
| `1` | 网络/连接/超时，**以及一切投递期失败**（含 SMTP 5xx/鉴权失败；原始错误只出脱敏分类文案）；亦含「投递未能送达插件」 |
| `2` / `3` | **当前未启用**：首版不细分 SMTP 5xx（`2`）与鉴权失败（`3`），两类均归 `1`（保持 `msg` 脱敏、不泄露 SMTP 对话）。按错误码分支的代码请以 `code !== 0` 判失败 |
| `4` | 队列满（背压，`enqueue` 亦回同一 jobId） |
| `5` | 入参校验失败（地址非法/白名单未命中/缺正文/附件形态错/路径越界/超限/未知 profile） |

**`code !== 0` 一律不得自动重试**：`2`/`3` 未启用，永久失败（SMTP 5xx / 鉴权）与瞬时失败
（连接/超时）都归 `1`，从 `code` 分不出可重试性；自动重试会把永久失败反复重投。

**白名单是唯一控制点，且 fail-closed**（宁可全拒也不误放行）：`allowed_from`/`allowed_recipients`
为**全等**匹配（大小写不敏感），**空表 = 拒绝**——不写白名单就发不出任何信。

- 条目两种合法写法：**完整地址**（`noreply@x.com`，只命中该地址自身，**不**命中
  `evil-noreply@x.com`）与 **`@domain`**（`@x.com`，只命中域全等，**不**命中子域
  `a@sub.x.com`；子域须显式写 `@sub.x.com`）。**不做**子域通配。
- 条目格式在启动期校验：空串、裸域（`x.com`）、首尾空白一律让配置解析失败
  （不会退化成「静默不命中」）。

异步反馈（`enqueue` 的双通道之一）：真实完成经 bus topic `mail.result` 扇出**扁平结果**
（`{jobId, code, msg, messageId?}`，**不含**收件人/主题）：

```ts
const res = await mail.enqueue({ from: "noreply@x.com", to: ["a@x.com"], text: "hi" });
if (res.code !== 0) return json.fail(res.code, res.msg);
const jobId = res.data.jobId;          // 入队成功；真实结果稍后到位
// WS 会话侧订阅（见第 4 章 ws.ts）：
bus.subscribe("mail.result");
```

配置（详见 `config.yaml`；`smtp:` 顶层除 `workers`/`queue_capacity` 外每个键都是一个 profile）：

```yaml
smtp:
  workers: 4
  queue_capacity: 256
  max_attachment_bytes: 10485760        # 单附件上限（字节，默认 10 MiB；超限 → code:5）
  max_total_attachment_bytes: 26214400  # 单封附件合计上限（字节，默认 25 MiB）
  default:
    host: smtp.example.com
    port: 465
    tls: tls                 # tls（隐式 TLS）| starttls（强制升级）| none（明文，须 allow_none_tls: true）
    mechanism: login         # login（user + pass）| xoauth2（user + xoauth2.access_token）
    user: api@example.com
    pass: "change-me"
    timeout: 30
    allowed_from: ["noreply@x.com"]
    allowed_recipients: ["@x.com", "@partner.com"]
  mock:                      # 本地落盘通道：不发网络（目录须先存在），测试/归档用
    host: localhost
    port: 25
    tls: none
    allow_none_tls: true
    mechanism: login
    file_transport: "/tmp/oj-mail-eml"
    allowed_from: ["noreply@x.com"]
    allowed_recipients: ["@x.com"]
```

```ts
export default {
  async post() {
    const r = await new Mail("default").send({
      from: "noreply@x.com",
      to: ["a@x.com"],
      subject: "欢迎",
      text: "正文",
      attachments: [{ filename: "note.txt", path: "reports/note.txt" }],
    });
    if (r.code !== 0) return json.fail(r.code, r.msg);   // 校验失败也是 resolve（不抛）
    json.ok({ messageId: r.data.messageId, jobId: r.data.jobId });
  },
};
```

门禁与常见坑：`tls: none` 必须显式 `allow_none_tls: true`（fail-closed）；`mock` 等
FileTransport profile 也须写 `host`/`port`/`tls`/`mechanism`（插件 schema 必填，只是不联网）；
`file_transport` 目录**须先存在**（lettre 不建目录）；未装插件先跑 `cargo xtask plugin mail`。

**「试发/健康检查」怎么写**（管理端「发送测试邮件」这类需求）：直接用本 profile 的
**`mail.send`**——它 resolve 的就是**投递结果**，`code !== 0` 即失败并带脱敏原因，
正确凭据必然真发（不是「配置齐备性检查」）：

```ts
const r = await mail.send({ from: "noreply@x.com", to: [adminEmail], subject: "test", text: "ping" });
json.ok({ sent: r.code === 0, messageId: r.data?.messageId });
```

**凭据只在 config → 插件，不支持按调用方传入凭据**（不是缺口，是红线：一旦 JS 能传 SMTP 凭据，
任何越权 handler 都能把平台当开放中继用）。要「换凭据立刻生效」= 改 config 的 `smtp:` 段后重启/
热加载配置，不是从请求体里带。

**要「投递成功」才算数**（邮件审计表的 `sent_at` 这类）：别只写 `enqueue`——用 `mail.send` /
`sendSync` 拿**同步结果**再落库（`enqueue` 的语义是「已入队」，不是「已送达」）；需要事后通知
则订阅 bus `mail.result`（只覆盖 `enqueue` 路，且跨 profile/模块/租户归属收窄）。

### ldap —— LDAP 目录与鉴证（`ldap:` 段 + `oj-ldap` 插件启用）

> 完整手册（鉴证模式/filter 注入防护/二进制属性/运维/已知限制）见 `docs/ldap-integration.md`。

配顶层 `ldap:` 段并装配 `oj-ldap` 插件即启用。**v0.1.54 起 oj-ldap 已迁移泛型轴**：
JS 调用面为 **`axis("ldap")`**（`generic(ldap)` 声明，走泛型轴通道），5 个 op 与旧
类型化 API 语义一致；宿主类型化 `ldap`/`LDAP` 全局保留但装配迁移版插件后调用报
`ldap not configured`（双轨期；加载旧版 typed oj-ldap 时 `ldap.*` 仍可用）。
**协议交互**在 `oj-ldap` 插件内（ldap3 客户端：每调用独立 connect → 服务账号绑定 →
操作 → unbind，无连接池）；入参校验与错误文案与旧版逐字一致。错误模型同 `db`：
**除「未配置」外，校验/协议/网络错一律抛异常（Promise reject）**——别用 `try/catch`
当业务分支，只有 `bind` 的「凭据被拒」是正常返回 `false`。

| op（`axis("ldap")`） | 调用 | 说明 |
|---|---|---|
| `bind` | `axis("ldap").bind(dn, pw, opts?): Promise<boolean>` | simple_bind 鉴证。`true` = 绑定成功；`false` = LDAP 拒绝该凭据（含 rc 49 invalidCredentials）；连接/协议错误**抛异常** |
| `search` | `axis("ldap").search(base, opts?): Promise<Entry[]>` | 目录查询；大结果集请用 `search_paged`（无分页时服务端可拒超量返回） |
| `search_paged` | `axis("ldap").search_paged(base, opts?): Promise<Entry[]>` | RFC 2696 分页聚合（逐页取回后合并；服务端不支持分页控制时原样回落单次 search）。`pageSize` 1..=10000，默认 500 |
| `whoami` | `axis("ldap").whoami(opts?): Promise<string>` | whoami 扩展（RFC 4532）→ `"dn:cn=svc,…"` 形式的 authzid |
| `compare` | `axis("ldap").compare(dn, attr, val, opts?): Promise<boolean>` | 属性值比对（compareTrue/False），不读出整条目 |

```ts
type LdapOpts = {
  key?: string;                     // 实例名（ldap: 段的顶层键；缺省 "default"）
  scope?: "base" | "one" | "sub";   // search/search_paged；默认 "sub"（整棵子树）
  filter?: string;                  // RFC 4515 过滤器，默认 "(objectClass=*)"
  attrs?: string[];                 // 要读的属性名；缺省/空数组 = 服务端默认属性集
  pageSize?: number;                // 仅 search_paged；1..=10000，默认 500
  bindDn?: string;                  // 覆盖本次查询的绑定凭据（与 config 合并，取一即可；
  bindPw?: string;                  //   另一个回落 config）。仅 search / search_paged 支持
};
type LdapEntry = {
  dn: string;
  attrs: Record<string, string[]>;  // 文本属性（多值即多元素）
  bin: Record<string, string[]>;    // 二进制属性（jpegPhoto 等），base64 编码字符串
};
```

鉴证（最常见用途——用 AD/OpenLDAP 校验登录）：

```ts
export default {
  async post() {
    const { username, password } = http.body();
    const found = await axis("ldap").search("ou=users,dc=example,dc=com", {
      filter: `(uid=${username})`,   // 用户名 → DN（filter 注入见下）
      attrs: ["uid"],
    });
    if (found.length !== 1) return json.fail(401, "invalid credentials");
    const ok = await axis("ldap").bind(found[0].dn, password);   // false = 密码错，不抛
    if (!ok) return json.fail(401, "invalid credentials");
    json.ok({ uid: found[0].attrs.uid[0] });
  },
};
```

配置（`ldap:` 段，每个顶层键 = 一个实例；未知键/坏 url 启动即报错）：

```yaml
ldap:
  default:
    url: ldaps://dc.example.com:636      # ldap://（明文）或 ldaps://（隐式 TLS）
    bind_dn: cn=svc,ou=app,dc=example,dc=com   # 服务账号：search/whoami/compare 前置绑定
    bind_pw: "change-me"                 # 凭据只在 config → 插件，不进 JS
    timeout_ms: 5000                     # 连接与操作超时（100..=3600000，默认 5000）
  ad:
    url: ldap://ad.internal:389
    start_tls: true                      # 明文口上 StartTLS 升级（ldaps:// 上配置即报错）
    tls_skip_verify: true                # 自签 CA 测试用；生产关掉
```

- `bind_dn`/`bind_pw` 不再强制成对：`bind_dn` 可单独配（服务账号 DN 非密码，可留配置）；
  `bind_pw` 缺失时可在每次 `search`/`search_paged` 用 `opts.bindPw` 作为运行时参数补上
  （与 config 的 `bind_dn` 合并，取一即可）。**只为「有 `bind_pw` 却无 `bind_dn`」报错**
  （凭据无绑定目标）。都不配时 search 以匿名绑定执行（多数目录默认拒匿名读，届时报
  「insufficient access rights」类错误）。
- 错误文案：`ldap: unknown instance 'x'（known: …）`（key 未声明）、`ldap.bind: 'dn' must
  be a non-empty string`（入参校验）、`ldap: connect ldap://…: io error`（网络/拒连）、
  `ldap: service bind …: rc=49 …`（服务账号凭据错）、`ldap.search: 'bindDn'/'bindPw' must
  be a string`（opts 类型校验）、`bind_pw requires bind_dn (set both in config, or supply
  bindPw per search call)`（config 只有密码无 DN）。全部 reject，不会 resolve 半个信封。
- **filter 注入**：`filter` 是拼进 LDAP 查询的字符串，`(uid=${username})` 若 `username`
  含 `*`/`()`/`\` 会改变查询语义（LDAP 无参数绑定）。**先转义**（把 `*` `(` `)` `\` NUL
  前缀 `\`）或用 `axis("ldap").compare` 做精确比较。

### log —— 结构化日志

| API | 签名 |
|---|---|
| `log.debug` | `debug(msg: string, ...kv: unknown[]): void` |
| `log.info` | `info(msg: string, ...kv: unknown[]): void` |
| `log.warn` | `warn(msg: string, ...kv: unknown[]): void` |
| `log.error` | `error(msg: string, ...kv: unknown[]): void` |

键值对交替传参（zap SugaredLogger 风格）：`log.info("order created", "id", id, "amount", amount)`。
输出经 `tracing-subscriber` 结构化打印（第 12 章日志）。

### fetch —— HTTP 客户端（WHATWG，v0.1.8）

标准 WHATWG `fetch`（deno 官方 deno_fetch 实现，v0.1.8 起整体替换自研 reqwest 版）：
`fetch(url | Request, init?)` → 真 `Response`——`ok / status / statusText /
headers: Headers / json() / text() / arrayBuffer() / body（ReadableStream）`。
`Headers` 大小写不敏感：`r.headers.get("content-type")`。`method / headers /
body / signal / redirect` 均按标准语义：body 支持 `string | Uint8Array`（不再限于
字符串），字符串 body 默认 `Content-Type: text/plain;charset=UTF-8`，取消走
`AbortController`（全局已挂载，如 `AbortSignal.timeout(5000)`）。

https/wss 无需额外配置：webpki-roots 根集编译进二进制（`bridge::ws_client_extensions`
注入 `FetchOptions`，https fetch 与 wss 握手共用）。网络错误折叠为 `TypeError`
（`Invalid URL…` / `error sending request…`），非 2xx 照常返回 `Response`
（`ok === false`），都不抛 HTTP 状态错。

```ts
const r = await fetch("https://api.example.com/v1/ping", {
  signal: AbortSignal.timeout(5000),
});
if (r.ok) {
  json.ok(await r.json());
}
```

### predict.run —— 预测执行合规网关（v0.1.145，REQ-PREDICT；`predict:` 段 + 预测引擎插件启用）

上游 REQ-PREDICT：平台接受一段 PQL + 声明式数据范围 + 授权，在**受控数据面**执行并回给
模块，全程审计留痕。调用面（纯 JSON 进出，可直接当 ReAct 工具输出）：

```ts
const out = await predict.run({
  pql: "FORECAST revenue NEXT 3",                         // 语义归引擎，网关不解析
  dataScope: { sources: ["db:crm.orders"], maxRows: 10 }, // 声明式范围（闸 1）
  consent:  { grantId: "g-forecast-2026", scopes: ["forecast.monthly"] }, // 闸 2
});
// out.result → 引擎返回（内置 mock：{engine:"mock", deterministic:true, rows:[{period,value}…]}）
// out.trace  → { id:"pt-…", status:"ok", engineMs, grantId, sources, ticket:"gt-…", cancelled:false, violations:[] }
```

在途 ticket 可有界取消（阶段 3）：

```ts
const { cancelled } = await predict.cancel({ ticket: out.trace.ticket });
// 或裸字符串：await predict.cancel(out.trace.ticket)
// cancelled=true（首次/重复均 true，幂等）；未知票 false；跨 owner 抛 OJ_PREDICT_FORBIDDEN
// 取消后引擎迟到结果由网关丢弃并落 PREDICT_AUDIT status=cancelled_late
```

三闸全部在**宿主侧**（插件不可绕过），按序执行：

1. **引擎在位（闸 0）**：引擎轴在装配期**收编**出 `axis()` 公开面（`mgmt.axes` 同款机制）——
   `axis("predict")` 报 `unknown generic axis 'predict'`，`ojInfo().generic_axes` 不含它。
   引擎缺席时抛 `code:"OJ_PREDICT_ENGINE"`、message
   `"predict engine plugin not assembled (install plugins/oj-predict or a contract-compatible engine; axis is gateway-reserved and not reachable via axis())"`
   ——**能力缺席，绝不静默降级**（落 PREDICT_AUDIT status=denied reason=no_engine；
   此腿无 trace）。装配期 fail-fast：`predict.axis` 与 `mgmt.axes` 重叠 → 拒启
   （重叠会让引擎静默归 mgmt——`mgmt.call` 可零三闸触达引擎 = 合规旁路）；
   `predict.timeout_ms: 0` → 拒启（恒立即超时）；`grants` 出现重复 id → 拒启
   （first-wins 会静默遮蔽其余授权）。`policy` 非空但无引擎提供该轴 → 装配期
   WARN 提示（运行期首调才报 not assembled）。
2. **dataScope 白名单（闸 1，fail-closed）**：`sources` 逐条对 `predict.policy.allowed_sources`
   （精确串——**区分大小写**——或 `db:<库名>.*` 尾通配）；**任一条越界 → 整体拒绝**
   （绝不裁剪放行）：抛
   `code:"OJ_PREDICT_SCOPE"`、message
   `"predict.run: dataScope exceeds policy.allowed_sources (violations: […]); the whole request is denied, not trimmed"`、
   `e.data.violations` 点名全部越界项。落 `PREDICT_DENY` reason=scope（无 trace）。
3. **consent 授权表（闸 2）**：grant 存在 → 未过期（`now >= not_after_ms` 即过期，fail-closed）
   → 声明 `scopes` 覆盖请求 `scopes`；任一不过抛 `code:"OJ_PREDICT_CONSENT"`、message
   `"predict.run: consent not granted (reason: <no_such_grant|expired|scopes_insufficient>); execution skipped and audited"`、
   `e.data.reason` 三值之一。落 `PREDICT_DENY` reason=consent.*（无 trace）。
   `dataScope` 整体缺省或 `sources` 为空数组 = **声明零触达**，闸 1 恒过（闸 2 照常）——
   引擎拿不到任何声明源，读什么由引擎契约自律（见下「合规边界」）。

通过后 dispatch 引擎（`predict.timeout_ms` 毫秒有界，缺省 15000，入参透传
`deadlineMs` = `predict.serverTimeoutMs` 供引擎自中断）：

- 超时：抛 `OJ_PREDICT_ENGINE`；宿主先置位注册表（迟到结果丢弃）再有界通知引擎
  `cancel`（≤1s），`e.data` 回传 `ticket` / `cancelAcknowledged` / `capabilityMissing`。
- 引擎 Err / 回包 ticket 缺失或不符：抛 `OJ_PREDICT_ENGINE`；ticket 不符 message
  `"predict.run: engine did not echo the gateway ticket (contract violation; see docs/devkit/plugins/predict.md engine contract)"`。
  引擎错误消息经**脱敏**（剥 PQL 原文精确子串 + 300 字符截断）后才回 JS——只剥精确整条
  回显，故引擎契约同时规定**错误消息不得嵌入 PQL/请求数据**。

**审计**（`audit.query({kind:"PREDICT_AUDIT"|"PREDICT_DENY"})`）：成功 / 失败 / 超时 /
拒绝 / 坏 payload 全部留痕。公共键 = `status` + `pqlSha256`（前 12 hex）+ `sources` +
`grantId` + `ms`；`denied` 另带 `reason`（scope / consent.* / no_engine / bad_payload）与
`violations`；`timeout` 另带 `timeoutMs` / `ticket` / 取消实况；取消相关状态另有
`cancelled` / `cancelled_late` / `cancel_unknown`。detail **零凭据、无 PQL 原文、无引擎消息文本**。

**配置、引擎契约与合规边界（单一来源）**：`predict:` 配置参考、引擎侧 `run`/`cancel` op
契约（ticket 回显、`deadlineMs` 资源回收责任）、内置 mock（`plugins/oj-predict`）行为与
合规边界声明（handler 自建 `fetch` 外呼预测服务 = 绕过合规治理；grants 为部署期静态治理；
`dataScope` 为声明式校验不解析 PQL）见 [plugins/predict.md](plugins/predict.md)。

### vector.* —— 向量检索合规网关（v0.1.159，REQ-HNSW；`vector:` 段 + 泛型轴后端插件启用）

上游 REQ-HNSW：平台提供集合级向量建集合、写入、检索、维度迁移/重建索引与进度观测原语，
替代 pgvector 手工 psql runbook。**核心不内嵌 HNSW**（依赖 spike 结论：核心依赖树无
HNSW/vector crate）：算法与数据面归部署侧自备的泛型轴后端插件（pgvector / 外部服务 /
内存实现），核心只做校验核 + 收编网关。调用面（纯 JSON 进出）：

```ts
await vector.createCollection({ name: "docs", dimension: 768, metric: "cosine" });
await vector.upsert({ collection: "docs", vectors: [
  { id: "v1", vector: [/* 768 floats */], metadata: { title: "..." } },
]});
const hits = await vector.search({ collection: "docs", vector: q, topK: 10, includeMetadata: true });
const { ticket, total } = await vector.migrate({ collection: "docs", dimension: 768, rebuildIndex: true });
// migrate 立即交付 ticket（不占宿主超时窗口）；后端异步跑长任务，网关轮询进度：
const p = await vector.progress(ticket); // { state:"running", processed, total }
// state: pending → running → done | failed
```

进度票据存于进程级有界注册表（容量 4096，超出按 FIFO 淘汰最老票据，防长跑进程频繁
migrate 无限涨内存）；被淘汰或重启前的旧票查询报 `OJ_VECTOR` unknown ticket。

宿主侧闸（插件不可绕过），按序执行：

1. **后端在位（闸 0）**：后端轴经 `vector.axis`（默认 `vector`）在装配期**收编**出
   `axis()` 公开面——`axis("vector")` 报 `unknown generic axis 'vector'`，
   `ojInfo().generic_axes` 不含它。后端缺席抛 `code:"OJ_VECTOR"`、message
   `"vector backend plugin not assembled (install a contract-compatible vector axis; axis is gateway-reserved and not reachable via axis())"`
   ——**能力缺席，绝不静默降级**。装配期 fail-fast：`vector.axis` 与 `mgmt.axes` /
   `predict.axis` 重叠 → 拒启（重叠会让后端绕过网关零校验触达）。
2. **collection 白名单（闸 1，fail-closed）**：`name` / `collection` 逐条对
   `vector.collections`（**精确串、区分大小写**）；任一不在白名单 → 整体拒绝：抛
   `code:"OJ_VECTOR_SCOPE"`、message
   `"vector.<op>: collection not in policy.collections (violations: […]); fail-closed"`、
   `e.data.violations` 点名。空白名单 = **一切 collection 被拒**（默认 fail-closed）。
   collection 名**只做白名单匹配，绝不拼进 SQL 标识符**。
3. **资源上限（闸 2，fail-loud）**：`dimension ∈ [1, maxDimension]`（缺省 4096）、
   `upsert.vectors` 数量 `∈ [1, maxVectors]`（缺省 1,000,000）、`search.vector` 维度
   `≤ maxDimension`、`metric ∈ cosine|l2|ip` ——越界抛 `code:"OJ_VECTOR_DIM"`、
   `e.data` 带 `dimension`/`max` 或 `count`/`max` 或 `metric`。维度一致性
   （写入/检索向量维度 = 建集合维度）由后端校验，不一致抛错、不静默裁剪。
   `migrate` 进度票据在进程级注册表跨 bridge 共享；`progress` 先 fail-closed 校验票据
   已知，再委托插件读回真实进度（GenericVtable 单向 call，网关按需轮询），落入注册表后回包。

配置（config `vector:` 段；整段缺省 = 白名单空、max 用缺省、后端缺席即拒）：

```yaml
vector:
  axis: vector            # 后端泛型轴名（收编目标；与 mgmt.axes/predict.axis 重叠 fail-fast）
  collections: ["docs"]   # collection 白名单（空 = 一切被拒，fail-closed）
  max_dimension: 4096     # 单向量最大维度（OOM 保护）
  max_vectors: 1000000    # 单 collection 最大向量数（OOM 保护）
```

**后端契约**（部署侧自备，替换内置 mock）：泛型轴插件（`generic(vector)`）、单 `call`
入口按 op 名分派五 op — `createCollection({name,dimension,metric})` /
`upsert({collection,vectors})` / `search({collection,vector,topK,filter,includeMetadata})` /
`migrate({collection,dimension,rebuildIndex})` → 回 `{ticket,total}`（ticket 可回显，
缺省网关生成）/ `progress({ticket})` → 回 `{state,processed,total}`（state ∈
pending|running|done|failed，契约外值 fail-loud）。插件是长任务执行方、持有真实进度，
耗时工作在插件自有 runtime 异步做（`call` 快速返回）。**reembed（跨数据重嵌入）在 JS
侧编排**（task handler 自行 search→upsert），避免 FFI 回调缺口（`GenericVtable` 仅单向
`call`，`HostContext` 无 handler 回调）；原生 reembed 需单独 spike 并承认 ABI bump。
重建期间是否在线可查、索引参数等高级调参归插件契约，本期收窄不做。

**红线**：handler 自建 `fetch` 外呼向量服务 = 绕过白名单/资源上限治理；向量操作必须走
本网关。collection 名只走白名单匹配，绝不拼进 SQL（SQL 标识符仍只来自 SchemaRegistry）。

### jobs.* —— 模块 jobs 的 DB 租约 + fencing 网关（v0.1.159，REQ-CQ-01；需 `config.db.default`）

上游 REQ-CQ-01：模块级多租户定时执行，在多实例部署下保证「每租户每轮至多一次 +
可恢复执行」，失败可按 job/tenant 从落盘日志定位。一致性机制（D2）经 KV CAS spike
实证后定为 **DB 租约 + fencing**：KV CAS/setnx 虽能跨实例互斥/续期，但无队列原语、
审计天然属 DB，故 KV 只作单机/无 DB 降级快路径，不作主路径。**DB 是信任根**：租约、
队列、审计、fencing 计数器全在 DB，跨实例一致；无 `default` 库或 DB 故障即
fail-fast（`code:"OJ_JOB_DB"`），绝不静默退化为单机假单飞（内存互斥在多实例下各自
成功 = 数据损坏级错误）。调用面（纯 JSON 进出）：

```ts
// key = { job, tenant?, slot? }；三元组 (job, tenant, slot) 唯一标识一把租约。
const a = await jobs.acquire({ job: "nightly", tenant: "t1", slot: "r1",
                               owner: "inst-A", overlap: "skip", ttlMs: 30000 });
// Won: { acquired:true, queued:false, fence:1, owner:"inst-A", instance:"..." }
// SKIPPED: { acquired:false, queued:false, skipped:true, fence:1 }（fence 回传当前持有人）
// QUEUED:  { acquired:false, queued:true, depth:1 }
if (a.acquired) {
  try {
    // 每次副作用前 fencing 校验：fence 仍是当前有效令牌才放行。
    if (!(await jobs.check({ job: "nightly", tenant: "t1", slot: "r1", fence: a.fence })).valid) {
      return json.fail("fence stale"); // 租约已过期被接管，旧实例不得再写
    }
    // …执行业务（长任务可周期性 jobs.renew 续期）…
    await jobs.renew({ job: "nightly", tenant: "t1", slot: "r1", fence: a.fence });
    await jobs.audit({ job: "nightly", tenant: "t1", slot: "r1",
                       event: "JOB_STEP", detail: { rows: 42 } });
  } finally {
    await jobs.release({ job: "nightly", tenant: "t1", slot: "r1", fence: a.fence });
    // → { released:true, promoted:null }（无排队）
    // → { released:true, promoted:{ owner, fence } }（overlap=queue 提升了最老排队项）
    // 陈旧 fence → { released:false }（不得误提升队列）
  }
}
const { events } = await jobs.auditQuery({ job: "nightly", tenant: "t1", limit: 100 });
```

**六原语**：

| 方法 | 语义 |
|---|---|
| `acquire(opts)` | 抢租约。`owner` 缺省 = 本实例身份（`hostname-pid-random`）；`overlap` ∈ `skip`（默认）\| `queue`；`ttlMs` 缺省 30000、上限 3600000。Won 返回单调 `fence`；SKIPPED 回传当前持有人 `fence`（败方无独立令牌）；queue 满抛 `OJ_JOB_CAPACITY`。同一 `owner` 持有未过期租约时幂等返回既有 `fence`——被提升的排队实例在 30s TTL 内轮询 `acquire` 即领到 `release` 配发的同一令牌 |
| `check(opts)` | fencing 校验：`fence` 仍是当前有效令牌（且未过期）→ `{valid:true}`；否则 `{valid:false}` 并落 `JOB_FENCED_REJECT` 审计。**任何副作用前必调** |
| `renew(opts)` | 续期（同 fence 不换号）：过期令牌拒续（`{renewed:false}`），陈旧 owner 无权复活 |
| `release(opts)` | 释放 + 队列提升：`{released:true, promoted}` 或 `{released:false}`（陈旧/已失效 fence）。`overlap=queue` 时把最老排队项提升为新持有人、预留 30s 租约并配发新 fence（落 `JOB_PROMOTED` 审计）；排队方须在 TTL 内轮询 `acquire` 领取该 fence 后执行，超期未领租约自动回收可重放 |
| `audit(opts)` | 显式补审计事件（抢约/跳过/提升/释放由网关自动落盘）；`event` 1..64 字符 |
| `auditQuery(opts)` | 审计检索：`job`/`tenant` 过滤（空 = 不过滤），`limit` 缺省 100、钳 1..1000。DB 持久化，重启后仍可按 job/tenant 定位 |

**触发路径**：模块 `manifest.yaml` 的 `jobs:` 声明的 job 由**每实例投递**（各实例都收到
cron 触发），去重靠本网关的 DB 租约；这**不同于**站点级 `crontab.yaml` 的单机权威
（`resume` 闸）。同名 job 同时出现在站点 crontab 与模块 `jobs:` → 启动 fail-fast
（沿用任务池同名拒启）。模块声明的 `jobs:` 经结构检查 **S010** 静态校验（cron 5 段、
handler 须模块内存在的 `.ts`/`.js`、`overlap` ∈ skip\|queue、`tenantScope` ∈
per-tenant\|global、`timeoutMs` > 0、job 名安全）——非法声明在 `oj build --check` /
启动前置拦截，不留到运行期变成不可检索的丢单。`timeoutMs`（缺省 600000）作为该 cron
一次性执行的看门狗预算在运行期生效，超时强杀并标记任务失败。

**框架表**（自动建，不进业务 schema）：`oj_job_lease`（租约，PK=`(job,tenant,slot)`）、
`oj_job_queue`（overlap=queue 等待队列）、`oj_job_audit`（落盘审计）、复用 `_oj_sequences`
分配 durable fencing token（单调递增）。标识符全是框架自有固定串、值一律绑定参数
——杜绝 SQL 注入（与 db 构造器同纪律）。

**红线 / 错误码**：`OJ_JOB_DB`（无 `default` 库或 DB 故障，fail-fast）、`OJ_JOB_ARG`
（参数非法：`job` 1..128、`tenant`/`slot` ≤128、`overlap` 越界、`ttlMs` 超限）、
`OJ_JOB_CAPACITY`（队列满，默认 10000）。fencing 是「至多一次 + 可恢复」语义——
租约过期即可能重放，业务须幂等；`check` 通过 ≠ 全局唯一，仍要配合业务幂等键。
`release` 返回 `released:true` 仅表示**本次**确实释放了租约，不代表业务一定只执行一次
（崩溃后租约过期会被接手重放）。

### bridge —— 进程内 dispatch（v0.1.131，代理/编排 handler 必读）

`bridge.call` 把一次「虚拟 HTTP 请求」派发给**本进程**的另一 endpoint，返回标准
WHATWG `Response`。语义与外部 HTTP 完全一致（准入/租户头/超时/`.schema` 契约/
MCP 协议处理走同一管线），但目标 handler 在**独立内部分发池**（单独一组
JsActor 线程，`server.dispatch_pool_size` 配置，缺省 = `pool_size`）上执行，
**不占公共 actor 槽**。

**为什么存在**：handler 作为代理/编排层在进程内转发（典型：bot 代理完成 obo
换签后把 `tools/call` 转给 `POST {base}/mcp`）时，若用 `fetch` 回环本进程，
内层 handler 还要占一个公共槽——并发 ≥ pool_size 时全池互相等待、永久挂死
（看门狗熔断不了 host 侧 await）。`bridge.call` 内层不占公共槽，自环并发任意
高也不死锁。

| API | 签名 | 说明 |
|---|---|---|
| `bridge.call` | `call(req: { method: string; path: string; headers?: Record<string, string>; body?: string \| Uint8Array }): Promise<Response>` | 进程内派发。`path` 以 `/` 开头、可带 `?query`（走本进程路由表，不支持绝对 URL）。返回真 `Response`：`status / headers.get() / json() / text() / arrayBuffer()` |

```ts
// 代理 handler：obo 换签后进程内转发 tools/call（完整可照抄场景见 scenarios.md）
export default {
  post: async () => {
    const obo = /* ...换签得员工 token... */;
    const body = await http.bodyBytes();
    const r = await bridge.call({
      method: "POST",
      path: "/v1/api/mcp",
      headers: {
        "content-type": "application/json",
        accept: "application/json, application/json-seq",
        authorization: `Bearer ${obo.accessToken}`,
      },
      body,
    });
    const text = await r.text(); // 原样透传（含 content-type）
    json.header("content-type", r.headers.get("content-type") ?? "application/json");
    json.ok(JSON.parse(text));   // 或按状态码分支处理
  },
};
```

限制与报错（fail-closed，均点名）：

- **可用形态**：`oj serve` 与 **`oj test` 均可用**——后者同样经 `App::from_config`
  装配 dispatch hook，测试里 `bridge.call` 走真实管线（与测试 SDK `client.*`
  同哲学；有真实副作用，测试数据自理）。裸嵌入式（不经 App 自建
  `Bridge`）槽空，调用抛
  `dispatch not available (not running under an App — oj serve / oj test)`。
- **二级嵌套 503**：已在内部分发池上运行的 handler（即 `bridge.call` 的目标）
  再 `bridge.call` → 目标侧 503 `nested bridge.call is not supported`。
  编排链请压扁为深度 1：代理一次 `bridge.call` 直达最终端点。
- **内部池禁 loopback fetch**：已在内部分发池上运行的 handler（dispatch
  目标）`fetch` loopback 地址（`localhost` / `127.*` / `::1` / `0.0.0.0`，
  v0.1.136 补 IPv6 全形 `0:0:0:0:0:0:0:1`/`::ffff:127.0.0.1`，input 归一化
  支持 `URL`/`Request` 对象）在发真实请求前即被拒（TypeError 点名
  `fetch to loopback is not supported on the internal dispatch pool (use bridge.call for in-process endpoints)`）——否则外层公共槽等内部池 handler、内部 handler 又
  占公共槽，与公共池 fetch 回环死锁同构重现。runtime 不知自身监听地址，故
  loopback 一律拦（其他本地端口服务同受此限）；同进程端点请用 `bridge.call`，
  出进程转发走对外地址。
- **非流式**：响应体整体缓冲（上限 64 MiB、缓冲等待 30s；请求体同限 64 MiB，
  v0.1.136），SSE / 长下载类端点不适合经它转发（超限/超时收敛 502
  `dispatch response is streamed or exceeds the body cap`；请求超限抛
  `bridge.call: request body exceeds the 64 MiB dispatch cap`）。
- body 经 base64 载体过 op 边界：大 body 有内存放大（约 4/3），超大上报类
  转发请走 `fetch` 出进程或 blob 中转。
- 非法 method / 非 `/` 起始路径 → 400 信封（不抛）。

### ws —— WebSocket 帧控制

| API | 签名 | 说明 |
|---|---|---|
| `ws.send` | `send(data: string \| Uint8Array): void` | 向当前连接发一帧：string → Text 帧（0x1），Uint8Array → Binary 帧（0x2，v0.1.16 起）；HTTP 路径下 no-op |
| `ws.close` | `close(code?: number, reason?: string): void` | 结束当前连接。带码（v0.1.140）只放行 **1000 与 4000-4999**（3xxx/系统保留段报错），reason ≤123 字节；4xxx 语义 = **不可重试关闭**（y-websocket 类客户端在该段停 provider——批量撤销授权不产生重连风暴的前提）；**无参 = 1000 正常关闭**（v0.1.147 doc 更正——枚举层面无「无码 Close」形态，旧文案「无码关闭」与实现不符） |
| `ws.join` | `join(room: string): void` | 当前连接加入房间（v0.1.30；仅 ws handler 内，连接身份自动取） |
| `ws.leave` | `leave(room: string): void` | 当前连接离开房间（v0.1.30；仅 ws handler 内；断连自动摘除，无需兜底） |
| `ws.broadcast` | `broadcast(room: string, data: string \| ArrayBuffer \| Uint8Array): number` | 房间扇出（v0.1.30）：**除己**送达成员数（socket.io 语义，发送者要回声自己在 JS 里发）；HTTP handler 也可调（无连接身份 = 不排除任何人）。v0.1.52 起 data 与 `ws.send` 对称：string → Text 帧、ArrayBuffer/Uint8Array → Binary 帧；其余类型**报错**而非发垃圾帧 |
| `ws.roomSize` | `roomSize(room: string): number` | 房间当前成员数（v0.1.30；presence 最小原语，任意上下文可调） |
| `ws.roomStateSet` | `roomStateSet(room: string, key: string, data: ArrayBuffer \| Uint8Array): void` | 房间域二进制状态镜像（v0.1.140）：进程本地、**最终一致**（集群模式经中继对齐靠 awareness beacon 自愈，非强一致）。值帽 1 MiB；**键布局约定：awareness 聚合一律按连接键入 `"<connId>"`**——单键单 blob 无合并语义，多客户端共写同一键即互踩；迟到者全量读各键逐个 apply。**身份键随断连回收（v0.1.147）**：键 = `<connId>` 或 `<connId>/…` 前缀的条目在连接断开（含帧超时/池回收等 close 钩子不跑的异常路径）时自动清理——此前异常断连会永久泄漏；非身份键仍由模块 close 钩子 `roomStateDel` 清理 |
| `ws.roomStateGet` | `roomStateGet(room: string, key: string): Uint8Array \| null` | 房间域读取（不存在 = null） |
| `ws.roomStateDel` | `roomStateDel(room: string, key: string): boolean` | 房间域删除（`close()` 钩子里清 awareness 死条目；整房清空自动回收） |

房间是**进程内**单例 hub。`ws.rooms_cluster: true`（v0.1.140）时 `ws.broadcast` 自动跨实例：
本地成员直投（延迟 0）+ 单共享中继 topic 扇出他实例（`inst == self` 回环丢弃，不重复）——
**模块代码零改动**；返回值仍为本地送达数（远程不统计）。关闭时跨实例扇出走 `bus.publish` 手工接线。
| `sess.id` | `number`（只读） | 当前连接 id（路由内自 1 递增） |
| `sess.state` | 读写属性 | 连接会话状态（Rust 会话表持久，按连接隔离）；**必须可 JSON 序列化**——函数等不可序列化值静默丢失 |
| `sess.binSet / sess.binGet` | `binSet(key: string, data: ArrayBuffer \| Uint8Array): void` / `binGet(key: string): Uint8Array \| null` | 连接域二进制状态（v0.1.140）：Yjs awareness/会话二进制放这里——**断连自动释放**，不经 JSON 序列化（sess.state 的「不可序列化静默丢失」坑在此豁免）。值帽 1 MiB，大对象走 blob/kv |

仅在 `ws.ts` 钩子内有意义（第 4 章 §ws.ts——帧池执行模型与 sess 约束）。

### WebSocket —— 出站客户端（WHATWG，v0.1.7 起）

标准 WHATWG `WebSocket`（deno 官方实现）：`new WebSocket(url)`、
`onopen/onmessage/onclose/onerror`、`send/close`。**任务文件与 HTTP handler 均可用**，
无 MQ 式 task 门禁（连接无 offset/ack 消费会话语义）。

长任务里作消费端取数（`src/tasks/task_*.ts`，写法同「命名 MQ 客户端与长任务」，
可运行案例 `src/tasks/task_wsclient.ts`）：

```ts
const ws = new WebSocket("ws://localhost:9778/v1/api/news/ws");
await new Promise((ok, err) => { ws.onopen = ok; ws.onerror = err; });
ws.send("{}");                                  // 连上即已订阅（connection 钩子）；此帧触发 message（无则 no-op）
ws.onmessage = (e) => log.info("frame " + e.data);
```

**重连 = 崩溃监督，不手写 reconnect**：`onerror`/`onclose` 后让任务抛错（或像案例那样
在下一轮 `if (closed) throw`）→ `Crashed` → 监督器指数退避重启（1s→2s→…cap 60s）→
新实例重连。停机时在 `stop_grace_secs` 内 `ws.close()` 自然收场（`Stopped`）。

三条硬约束（全部来自真实踩坑）：

1. **鉴权（v0.1.30 起）在握手，不在帧内**：WS 升级握手**过 oj-auth 守卫**
   （`verify(path_no_base, "GET", authorization, headers JSON)`，401 不升级）——
   Cookie 头浏览器自动带（cookie 会话形态天然覆盖 WS）；Bearer 客户端可挂
   Authorization 头。**存量升级注意**：此前 WS 天然匿名，v0.1.30 起要把 ws 路径加进
   `anonymous_paths` 才恢复匿名（sample 已配 `/news/ws`）。受保护数据的订阅鉴别
   因此不再需要首帧 token 握手。
2. **URL 主机名要匹配服务端绑定语义**：服务端缺省监听 `[::1]`（IPv6 回环），写
   `127.0.0.1` 会 connection refused，改用 `localhost`。
3. **等帧必须与停机信号竞速**：挂在 `await` 上没人 wake，会拖到看门狗强杀记 `killed`；
   用 `Promise.race([wake, tasks.sleep(250)])`，轮询间隔 ≪ `stop_grace_secs`
   （与 MQ poll 的 `timeoutMs` 纪律同源）。

wss 自 v0.1.8 起可用（webpki-roots 根集，见上「fetch」节）。`oj test` 运行时
同样挂载该全局。出站客户端教学见 [docs/websocket.md](../websocket.md) §7。

### plugins —— 插件自省

签名：`plugins(): any[]`。返回已加载插件清单
`[{name, semver, abi_version, fingerprint, description, host_abi_version, caps}]`
（`caps` 仅 db 轴插件有值，v0.1.88 起；形态 `{dialect, capabilities[]}`，与插件 `describe()` 同词汇）——用于升级核对窗口
（第 11 章插件升级）；`description` 为插件作者自述。v0.1.54 起插件**自报轴清单**
（`oj_plugin_axes()`）；v0.1.58 起插件声明了但宿主不认识的类型化轴名在装配期 stderr 告警后忽略（不再出现在 `plugins()`/`{base}/plugins` 输出里）
（旧插件无此字段）。同一清单经内置端点 `GET {base}/plugins` 公开（不走 Bearer，运维/监控用）。

```ts
json.ok(plugins());
```

`caps.capabilities` 的串是**闭集（8 个）**，含义与三内置方言取值：

| 能力串 | 含义（声明 = 承诺） | sqlite | mysql | postgres | jdbc（oj-db-jdbc 插件，v0.1.141） |
|---|---|---|---|---|---|
| `placeholder_q` | 原生占位符 `?` | ✅ | ✅ | — | ✅ |
| `placeholder_dollar` | 原生占位符 `$n`（宿主把 `?` 改写成 `$1..$n`） | — | — | ✅ | — |
| `placeholder_colon` | 原生占位符 `:n`（宿主不改写，插件内部改） | — | — | — | — |
| `id_returning` | insert 单语句 `RETURNING` 取自增 | — | — | ✅ | — |
| `id_two_step` | 取自增需二次查询（`LAST_INSERT_ID()` / `last_insert_rowid()`） | ✅ | ✅ | — | ✅ |
| `id_none` | 不提供自增 id（主键由客户端 / `db.nextSeq` 生成） | — | — | — | — |
| `stream` | 真逐行流式（`db.stream` 的内存优势来自它） | ✅ | ✅ | ✅ | ✅ |
| `cancel` | 语句级真取消（`signal` 中止能打到服务端） | — | ✅ | ✅ | ✅（达梦 8.1.1.49 mid-fetch 结构性不可达，见 `docs/devkit/plugins/jdbc.md` 限制节） |

- 组约束：`placeholder_*` 三选一**必选**、`id_*` 三选一**必选**；`stream` / `cancel` 可选。
  写错/漏项插件**装配期即被拒载**并点名（`unknown capability "…"` / `missing capability group "…"`）。
- **哪个位影响执行**：`placeholder_*`（决定占位符改写）、`stream`、`cancel` 影响执行；
  `id_*` 只是**登记与对账**——取 id 由构造器按具体方言决定（只有 mysql 走两步
  `LAST_INSERT_ID()`，且 v0.1.120 起宿主把两步钉在同一连接），别自己据 `caps.id` 分派。
- 三内置方言的完整串（与启动横幅 `[oj-serve] plugin … | caps: …`、`oj info` 逐字同源）：
  `placeholder=? id=two_step stream`（sqlite）/ `placeholder=? id=two_step stream cancel`（mysql）
  / `placeholder=$ id=returning stream cancel`（postgres）。
- **jdbc 列（oj-db-jdbc 插件，v0.1.141）**：完整串
  `placeholder=? id=two_step stream cancel`。该后端 `db.dialect()` 恒 `"jdbc"`——
  构造器/`listTables`/`nextSeq`/`oj migrate`/seed/`db.import` 一律结构化
  `OJ_DB_UNSUPPORTED`（`e.data.capability` 点名），**受支持路径**是裸 SQL
  `db.query`/`db.exec`（`?` 绑参直通）+ `db.stream` + `db.export`（导出走流式泵，
  不受 known-dialect 门控）。**七方言覆盖（v0.1.144，REQ-A4）**：Snowflake /
  Databricks / ClickHouse / Trino / Kyuubi / HeavyDB / DuckDB 经同一桥接入——
  随包三件套 `cargo xtask jdbc-drivers`（Trino/ClickHouse/Kyuubi），其余自备
  （DuckDB 内存库离线可用，HeavyDB 上游废弃）；错误信封 `data.vendor` 与日志按
  URL 前缀透出诊断方言族（snowflake/databricks/clickhouse/trino/kyuubi/heavydb/
  duckdb；多 vendor 共处排障定位锚点），`db.dialect()` 恒 `"jdbc"` 不变。
  注意 Trino connect 是懒连接（只建对象不开 TCP）——连通性探针至少补一刀
  `select 1`，勿以 connect 成功为判据。元数据摄取（catalog 形态）用 `db.query` 跑
  `information_schema` 查询，见场景 84。完整手册见仓库 `docs/devkit/plugins/jdbc.md`
  七方言分发矩阵。

  **`db.describe()`（v0.1.159，REQ-A4）**：返回装配期冻结的方言描述符
  `{dialect, capabilities, idQuoting, vendorDialect?, vendorCapabilities?}`。JDBC 后端
  `dialect` 仍 `"jdbc"`，但 `vendorCapabilities` 给出七方言矩阵
  `{duckdb: ["catalog","list_tables"], snowflake: [...], ...}`——下游据此识别 JDBC 实际
  服务的厂商方言族，**vendor 值仅作能力路由，绝不拼进 SQL 标识符**。`idQuoting` 复用
  `returning/two_step/none` 词表。旧插件/内置库无 `vendorDialect`/`vendorCapabilities` 两键
  （LSP 兼容）。当前七方言的 `db.catalog`/`db.listTables` 仍受 known-dialect 门控，
  元数据摄取继续走 `db.query` + `information_schema`；统一 catalog 面待后续阶段放开。

### axis(name) —— 泛型插件轴调用面（v0.1.54）

插件经入口宏 `generic(name) => &VT` 声明的**泛型轴**（不占 10 个类型化轴槽、零 ABI 变更）
经统一通道暴露给 JS：`axis(name)` 返回一个 Proxy，任意方法名 = 该轴的一个 op：

```ts
await axis("cache").get("k");                       // op "get"，args ["k"]
await axis("cache").set("k", 42, { ttl: 60 });      // 末位对象 = opts（轴自定义）
await axis("ldap").search_paged("dc=example,dc=com", { pageSize: 1000, key: "ad" });
```

- **同步返回 Promise**；args 经 BigInt-safe `ojStringify` 序列化（plain `JSON.stringify`
  遇 BigInt 会抛，这里安全）。
- 未知轴抛 `unknown generic axis '<name>' (available: [<可用轴名>])`；op 本身的语义/校验/错误
  文案归插件（如 oj-ldap 的 `ldap: unknown op 'x'（known: …）`），future Err 原样 reject。
- **信任边界**：泛型轴是插件自报的任意调用面——参数与返回值都是跨 FFI 边界的 JSON，
  插件自身负责校验（与类型化轴同一信任模型）；handler 侧把 axis 当「带名字的
  `fetch`」对待，别把不可信输入直接拼进 op 语义。
- 泛型轴名**应避开** 10 个保留名（es/db/blob/bus/kv/auth/mq/mail/ldap/sheet）；确要
  撞名（如 oj-ldap 即 `ldap`）须部署宿主 ≥ v0.1.54——旧宿主会经 per-axis 符号把泛型轴
  误 cast 成类型化轴，UB。`sheet` 自 v0.1.156 起即泛型分发通道（见下「sheet 轴」），
  与 typed SheetVtable 槽互斥。

### sheet 轴 —— 泛型轴分发（docs/19 S1/S2，v0.1.156）

sheet 表格轴的分发通道自 v0.1.156 起按**泛型轴**落地：插件经 `generic(sheet)` 声明
（GenericVtable，零 ABI 变更），`sheet.<op>(args)` 即分发到该轴并解包 docs/19 §3.4
响应信封：

```ts
const s = await sheet.open({ path: "staged.xlsx" });          // -> result 本体 {sessionId:...}
const r = await sheet.read_range({ sessionId: s.sessionId, sheetId: 1, range: "A1:B2" });
await sheet.close({ sessionId: s.sessionId });                // 会话/handle 生命周期绑定 close
```

- **op 词表 19 个**（docs/19 §3.2，op 名逐字透传）：open / read_range / close /
  read_media / read_formula_cells / find_cells / filter_rows / read_row_outline /
  cancel / archive_manifest / read_entries / scan_entries / convert_workbook /
  save_archive / recalc_cells / update_external_links / read_external_links /
  list_external_links / read_external_link_usage。词表外 op → 结构化错误 `unknown_op`
  （fail-fast，拒绝拼写漂移）。**args 必须是单个普通对象**（或缺省）：非对象/数组/
  `Date`/TypedArray → 绑定层立即 throw（`e.code = "invalid_request"`），不做索引对象
  整形（`sheet.open("f.xlsx")` 拒绝而非静默丢 path）。
- **响应信封**（docs/19 §3.4）：插件返回 `{version, requestId, ok, result?|error?}`；
  `ok:true` → 解包 resolve `result` 本体；`ok:false` → throw `Error`（`e.message` =
  `error.message`，`e.code` = `error.code`——`unknown_op` / `payload_too_large` /
  `invalid_request` / `invalid_json` 等）。非信封形态的返回值原样透传（容忍手写轴）。
- **字节面（S2 约定）**：args 顶层 `Uint8Array`/`ArrayBuffer` 字段由绑定自动 base64
  编码进 JSON（仅一层字段，嵌套不转）；内联 JSON 上限 **256 KiB**（`open` 放宽至
  **64 MiB**，约装 48 MiB 原始工作簿），超限 →
  `payload_too_large`。更大字节按约定走 blob 键（`blob.writeChunks`）传递，不内联进
  JSON 消息。响应侧不自动解码——base64 字段由 handler 自行 `atob` 还原。
- **第一方引擎插件 `oj-xlsx-sheet`（v0.2.7 迁入上游）**：仓内 `xlsx-sidecar` 引擎 +
  `oj-sheet-framework` 骨架，19 op 同步内联执行；inline `open` 落
  `sheet-stage-<pid>-*` 临时目录，**用毕必须 `sheet.close`**（或等 1h 孤儿清扫）。
  部署/限额/对拍见 [`plugins/oj-xlsx-sheet.md`](plugins/oj-xlsx-sheet.md)。
- **缺插件 fail loud**：调用抛 `unknown generic axis 'sheet' (available: [...])`——与
  旧抛错桩同哲学，handler 引用 sheet 不得静默得 undefined；属性**访问**不抛（懒派发，
  返回派发函数）；`sheet.then === undefined`（不可 thenable，`await sheet` 不误派发）。
- **typed SheetVtable 槽仍在**（ABI 面，能力探测/对拍用）但**无 JS 分发**；typed 槽与
  `generic(sheet)` 声明**互斥**——同现装配期整包拒载，文案
  `[oj-plugin] '<plugin>': axis 'sheet' is provided both by typed slot ('<typed>') and generic declaration — sheet dispatch rides the generic axis (docs/19); remove one of the two declarations`（`<plugin>` = 泛型声明方插件名，`<typed>` = typed 槽占用方插件名）。
- **SheetVtable 提案形态**（ABI 面已冻结，两字段）：`caps: u64`（能力协商字，**首槽
  偏移 0**，宿主可零调用读协商位；bit0 = 基础 open/inspect/apply 语义占位，后续位随
  追认任务分配）+ `call(op, args) -> FfiFuture`。分发契约与 19 op 词表见 oj-office
  `docs/19-sheet-axis-dispatch-requirements.md`。

### ojInfo() —— 装配期固化诊断（v0.1.54）

与 `oj info [-c config.yaml]` CLI **同一装配体**（`assemble_ojinfo` 单一事实源）的
JS 出口：handler 里 `ojInfo()` **同步**返回五段诊断对象（装配期冻结，无 IO）：

```jsonc
{
  "build":   { "oj": "0.1.54", "profile": "release", "host_triple": "…", "v8": "…", "exe": "…",
               "capabilities": ["reload.assemble_modules","reload.anon_per_reload","reload.cron_survives"] },  // config_path 仅 oj info CLI 出，JS ojInfo() 无此字段；capabilities 为 v0.1.122 增量能力位（闭集，客户端按位探测）
  "abi":     { "abi_version": 12, "host_fingerprint": "…" },
  "plugins": [ { "name": "…", "semver": "…", "abi_version": 12, "fingerprint": "…",
                 "description": "…", "host_abi_version": 12,
                 "caps": { "dialect": "postgres", "capabilities": ["placeholder_dollar","id_returning","stream"] } } ],
  "backends":{ "db_schemes": {"declared": ["default"]}, "blob_configured": true, "kv_plugin": true,
               "auth_plugin": true, "mail_plugin": false, "ldap_plugin": false, "es_plugin": false,
               "mq_plugins": ["kafka"], "bus_kinds": ["local"], "dbs_registered": ["sqlite", "mysql", "postgres", "memory"] },
  "config":  { "sections": ["auth", "db", "server", …], "unconsumed": ["cahce"] },
  "generic_axes": ["ldap", "cache"],
  "unconsumed_sections": ["cahce"]
}
```

- **零值泄漏安全语义**：只报**声明面**——不 connect 任何库/broker；config 只出**段名/键名**，
  值一律不出（DSN、密钥、ENC[...] 明文都不可能经此泄漏）。
- **没有公共 HTTP 端点**（与 `plugins()` 不同）：要对外透出就自己包一个业务路由
  （加鉴权），handler 进程内直接调即可。
- `unconsumed_sections` / `config.unconsumed`：装配期诊断——顶层 config 段没被宿主也没被
  任何已加载插件消费（`config: "key"` 自报或 `plugins:<name>` 非空透传才算消费）。
  典型成因：段名拼错，或对应插件没装。启动时 stderr 也会打同名告警。

### vars —— 部署期常量（顶层 `vars:` 段，v0.1.25）

「换域名 / 换环境就得重新构建产物」的老问题的正解：把这类常量写进 config 的 `vars:` 段，
handler 用 `vars.get(name)` 读。**同步**（装配期冻结的表，无 IO，同 `plugins()`），
所以可以直接当普通值用：

```ts
const web = vars.get("WEB_URL") ?? "http://localhost:3000";
json.ok({ reset_link: `${web}/reset-password?token=${t}` });
```

| API | 签名 | 说明 |
|---|---|---|
| `vars.get` | `get(name: string): string \| null` | 已声明键 → 该字符串；**未声明 / 未配置 `vars:` 段 → `null`**（不抛错，用 `??` 兜底即可） |

**fail-closed（安全边界）**：只有 `vars:` 段里声明的键可读，且平台**没有**「读任意 OS env /
读任意 config 键」的通道——`db:` 的 DSN、`server.public_key_path`、`smtp:` 的凭据因此不可能
经此泄漏到 JS。旧的「三层 env 叠加」早已删除，单文件 config 是唯一真相源。

**值只能是标量**：字符串/数字/布尔按 YAML 字面量成串读（`PORT: 3000` → JS 收到 `"3000"`，
`FLAG: true` → `"true"`）；嵌套 map/list 属配置解析错误（启动即报错）。要区分「没配」与
「配了空串」，注意空串原样返回、不是 `null`。

```yaml
vars:
  WEB_URL: "https://app.example.com"
  SUPPORT_EMAIL: "support@example.com"
```

### jwt —— JWT 签发与验签（`auth:` 段启用）

secret / 算法 / 有效期由 config `auth:` 段在装配期注入，handler 不接触密钥；
`auth:` 未配置时调用报 `jwt not configured`。`iat` / `exp` 由 Rust 侧补（JS 不可控有效期），
`exp` 取 access 时长。

| API | 签名 | 说明 |
|---|---|---|
| `jwt.sign` | `sign(payload: { sub: string; roles?: string[]; claims?: object; ttl_secs?: number }): string` | 签发 access token（payload 至少含 `sub`，`roles` 缺省空数组）。v0.1.130：`claims` 对象**平铺**进 JWT 顶层（保留键 `{sub,roles,iat,exp}` 报错——不得伪造时效）；`ttl_secs` 指定有效期（秒），服务端钳制上限 **90 天**（越界按上限取，不报错） |
| `jwt.verify` | `verify(token: string): { sub, roles, iat, exp }` | 验签 + 过期检查（leeway 0）；篡改 / 过期 / 算法不符直接抛错 |
| `jwt.accessDuration` | `readonly number` | 配置的 access 有效期（秒；getter 惰性求值） |
| `jwt.refreshDuration` | `readonly number` | 配置的 refresh 有效期（秒） |

```ts
const token = jwt.sign({ sub: user.id, roles: user.roles });   // 登录端点签发
const claims = jwt.verify(token);                               // 受守卫保护的端点一般直接读 http.user
// v0.1.130 自定义 claims + 可控 TTL：claims 平铺进 JWT 顶层，守卫侧 http.user.claims 读回
const svc = jwt.sign({
  sub: "svc:bot", roles: ["bot"],
  claims: { svc: "bot", jti: "t-1234", scopes: ["read", "write"] },
  ttl_secs: 3600,
});
```

> **claims 约定**（v0.1.130）：`svc`（机器凭据标记）/`jti`（凭据 id，admin 端点
> 可吊销）/`scopes`（三档权限，见第 14 章）/`act`（代操作标记，obo 换签写入）/
> `tenant`（租户门只认验签后 claim——`tenant.require_signed_claim: true` 部署下
> 裸租户头不自证）。守卫把平铺字段孪生回 `http.user.claims`——旧 token（无自定义
> claims）的 `http.user.claims` **仅含标准四键** `{sub,roles,iat,exp}`（不是空对象；
> 有自定义 claims 时是全量孪生，勿硬编码键集假设），旧 token 行为零变化。

### bcrypt —— 密码哈希（始终可用）

哈希与校验在 Rust 侧 `spawn_blocking` 执行，CPU 密集不卡 isolate；**不依赖 `auth:` 段，
未配置鉴权也可用**（校验不需密钥）。

| API | 签名 | 说明 |
|---|---|---|
| `bcrypt.hash` | `hash(password: string, cost?: number): Promise<string>` | 生成 bcrypt 哈希（cost 缺省库默认） |
| `bcrypt.verify` | `verify(password: string, hash: string): Promise<boolean>` | 校验；非法 hash 返回 `false`（不抛错） |

```ts
const ok = await bcrypt.verify(password, row.password_hash);   // false = 口令不符或 hash 非法
```

### crypto —— 摘要与随机数（增补进原生 crypto）

bootstrap 对 `crypto` 做 `Object.assign` 合并。**不依赖 `auth:` 段，始终可用。**
v0.1.30 起补齐 Web 面：`crypto.getRandomValues(view)` 为 oj 实现（原生不存在）——
任意 TypedArray view 填充后返回原 view，非 view 抛 TypeError，单次 ≤65536 字节
（对齐 WebCrypto）；wasm-bindgen 胶水（`WebAssembly.instantiate` + getRandomValues +
atob/btoa）经 L1 实测可用，wasm 引擎包可进 oj runtime（v0.1.151 起
`oj probe runtime wasm` 钉住装载/实例化/线性内存验收；**heap guard 不覆盖 wasm
backing store**——边界与绕行见 §13 限制表）。

| API | 签名 | 说明 |
|---|---|---|
| `crypto.sha256Hex` | `sha256Hex(data: string \| Uint8Array \| ArrayBuffer): string` | UTF-8 编码后的 sha256 十六进制摘要；v0.1.75 起支持二进制入参（`Uint8Array`/`ArrayBuffer` 自动归一，非 UTF-8 字节不炸）。**行为变更（v0.1.75）**：非 string/二进制入参（number/null 等）旧版经 `String()` 强转求摘要，现抛 TypeError（fail-loud） |
| `crypto.md5Hex` | `md5Hex(data: string \| Uint8Array \| ArrayBuffer): string` | MD5 十六进制摘要（v0.1.75）。入参分流同 `sha256Hex`：string 走 UTF-8；`Uint8Array`/`ArrayBuffer` 走原始字节摘要（非 UTF-8 字节安全）；其余抛 TypeError。**MD5 已密码学破损，仅限非安全场景（缓存键/etag/旧系统兼容），不得用于凭据/签名/完整性校验** |
| `crypto.randomHex` | `randomHex(nBytes?: number): string` | `nBytes` 字节随机数的 hex（缺省 32 字节） |
| `crypto.getRandomValues` | `getRandomValues(view: ArrayBufferView): ArrayBufferView` | 填充随机字节（v0.1.30） |
| `crypto.aesGcmEncrypt` | `aesGcmEncrypt(plaintext: string, key: string): string` | AES-GCM 对称加密（v0.1.35）：明文 UTF-8，密钥 16/32 字节 hex 或 base64，返回 `base64(nonce ‖ ct ‖ tag)` |
| `crypto.aesGcmDecrypt` | `aesGcmDecrypt(ciphertext: string, key: string): string` | AES-GCM 解密（v0.1.35）：输入 `aesGcmEncrypt` 的密文，返回原文；密钥/密文错抛错 |
| `crypto.verifyEd25519` | `verifyEd25519(publicKey: string, msg: string, sigBase64: string): boolean` | Ed25519 验签原语（v0.1.75，bundle 签名校验用），双层语义见下 |

另：全局 `atob(s)` / `btoa(s)` 标准 base64（v0.1.30；非法输入抛
`InvalidCharacterError`），wasm 胶水常用。

> **AES-GCM 应用层加解密（v0.1.35）**：`crypto.aesGcmEncrypt` / `aesGcmDecrypt` 为纯应用层
> 对称加密——**密钥由调用方自行保管**（不进 config、不托管）。适合对落库前/传输前的字段做加密。
> 密钥仅支持 **16 字节（AES-128）或 32 字节（AES-256）**的 hex / base64 编码；**不支持
> AES-192**（上游 crate 未提供），传入 24 字节密钥会明确报错。nonce 由运行时随机生成（12 字节），
> 与密文、GMAC tag（16 字节）一并 base64 拼接返回，解密方无需单独传 nonce。

> **Ed25519 验签（v0.1.75）**：`crypto.verifyEd25519(publicKey, msg, sigBase64)` 为纯验签
> 原语（bundle 签名校验用）。**双层语义**：格式错抛错（文案均以 `verifyEd25519: ` 起头——
> `signature not base64` / `public key must be 32 raw bytes (got N)` /
> `signature must be 64 bytes (got N)` / `key not hex/base64`）；格式合法但验签不过
> （错公钥/错 msg/无效曲线点）返回 `false` 而非抛错。编码限制：
> ① `sigBase64` 仅**标准 base64**（STANDARD / NO_PAD，**base64url 不支持**）；
> ② `msg` 仅 UTF-8 字符串；③ `publicKey` 须是 hex / base64 编码的 **32 字节原始公钥**
> （**PEM/SPKI 不支持**）。作者侧密钥生成：`oj secret keygen --alg ed25519`（v0.1.80，
> 产 PKCS#8 私钥 PEM + `ed25519-public.hex` 原始公钥 hex，见「secrets」一节）。

bundle 签名校验典型用法（规范串 `"<name>@<version>:<sha256>"` + Ed25519；发布方对规范串
签名，安装方用发布方公钥验签）：

```ts
const bundleBytes = await fs.readFile(`${name}-${version}.tgz`);      // 二进制直接求摘要
const canon = `${name}@${version}:${crypto.sha256Hex(bundleBytes)}`;  // 规范串
if (!crypto.verifyEd25519(publisherPubKey, canon, sigBase64)) {
  json.fail(400, "bundle signature mismatch");                        // 验签不过 → false
}
```

```ts
const sessionKey = "AUTH-SESSION:" + crypto.sha256Hex(refreshToken);   // 见第 8 章轮换
const token = crypto.randomHex();                                      // 64 字符不透明串

// v0.1.35：应用层 AES-GCM（密钥自行保管，例如从 env / KMS 注入，不进 config）
const key = "2b7e151628aed2a6abf7158809cf4f3c";                        // 16 字节 hex
const blob = crypto.aesGcmEncrypt(userId + ":" + ssn, key);           // 落库前加密
const plain = crypto.aesGcmDecrypt(blob, key);                         // 取出时解密
```

### ext_boot.js —— 运行时补充全局对象

上表全局由 `bootstrap.js` 在**编译期**装配，改它要重编 `oj`。`ext_boot.js` 是运行时补充：
放在 **config.yaml 同级目录**即被加载，可在已有全局上做组合增补（如 `json.page()`、
`log.trace`），不重编二进制。

```js
// ext_boot.js —— 每个新建的 JsRuntime 执行一次（不是每个请求）
export {};
json.page = (rows, total) => json.ok({ list: rows, total });
globalThis.APP_ENV = "prod";
```

| 项 | 行为 |
|---|---|
| 位置 | `<config_dir>/ext_boot.js`（config.yaml 同目录）；不存在即不加载 |
| 执行时机 | **每新建一个 JsRuntime 执行一次**；请求复用池中的 runtime 不重跑 |
| 模块形态 | ESM，支持顶层 `await` 与 `import` 项目内模块（解析规则同第 5 章） |
| 副作用范围 | boot 期写的 `json.ok` 等每请求状态随后即被重置，不会泄漏到请求 |
| 热重载 | **不做**——改动后须重启进程（启动日志打印已冻结的路径与 `?v=`） |
| `oj build` / `oj test` | 同样加载，保证 dev / build / release 行为一致 |
| 失败 | 启动期失败 → 服务拒绝启动；运行期新建 runtime 失败 → 该请求报错、服务存活 |

四条硬边界（不是建议）：

- **必须幂等且无外部副作用**。执行次数 = 模块数 + `pool_size` + WS Worker 数（每路由
  `ws.workers_per_route` 个，与连接数无关），在里面写库 / 发广播 / 打外部接口会被放大同样倍数。
- **只能组合已有全局，拿不到新能力**。`import "ext:core/ops"` 会被 deno_core 拒绝
  （`ext:` 只允许从 `ext:`/`node:` 模块导入）；需要新 op 属于改 bootstrap，不走这条路。
- **用顶层 `await` 必须带一句 `export {};`**（或有真实 import/export）。否则文件被 CJS
  启发式（§5 CJS 互操作）判定为 CJS、包进非 async 函数，顶层 `await` 直接 SyntaxError。
- **boot 里不做长等待**。同步死循环 2s 后被熔断（该 runtime 丢弃）；
  `await` 永不落定的 Promise 由引擎直接报 `Top-level await promise never resolved`。

注入的全局默认可写，handler 覆盖/删除后该 runtime 内后续请求都受影响（boot 不重跑）。
需要防改就用 `Object.defineProperty(..., {writable: false, configurable: false})`。

### 命名 MQ 客户端与长任务（Kafka / RabbitMQ / tasks）

> 何时读我：要接 Kafka/RabbitMQ 消费，或写 `src/tasks/` 下的长任务。
> 教学走读（心智模型 / 实现分层 / 测试地图）见仓库 `docs/mq-tasks.md`
>（devkit 包内不含，仓库查看）。

**命名客户端**：`kafkas:`/`rabbits:` 段（config §10）每个键装配为一个实例，
`Kafka("default")` / `RabbitMQ("default")` 取用（同名实例进程内同一对象；未配置的
名返回 `undefined`）。底层经 oj-bus-kafka / oj-bus-rabbitmq 插件的 `mq` 轴——「轴」是
插件提供能力的一类接口（db / kv / mq / blob 各算一轴），一个插件可实现多个轴。

| 客户端 | 生产面 | 消费面（**仅任务上下文**） |
|---|---|---|
| `Kafka(name)` | `send(topic, {value, key?, headers?})`；`value` 传 Uint8Array/ArrayBuffer → **base64 编码进 `value_b64`**，record 载荷 = 原始字节（v0.1.16） | `poll(topics, {max?, timeoutMs?})` → `{messages}`；`commit(m)`（按 m.offset+1 提交） |
| `RabbitMQ(name)` | `publish(exchange, routingKey, value, {headers?})`（`value` 二进制语义同 Kafka） | `poll(queues, {max?, timeoutMs?})`（= 循环 basic.get）；`ack(m)`；`nack(m, requeue?)` |
| 两者 | `kind()` / `metadata()` | —— |

消息形状（`OjMqMessage`）：`{topic, partition?, offset?, key?, value, value_b64?, headers?, ts?}`。
载荷为 UTF-8 时 `value` 是解析后的 JSON（解析失败为字符串）；**非 UTF-8 载荷** → `value` 为
`null`、`value_b64` 为 base64 字符串（v0.1.16 起，自行 `atob`/解码还原字节）。

**消费门禁（评审 M2）**：`poll/commit/ack/nack` 只在长任务上下文可用。HTTP/WS
handler 里调用直接报错——消费会话归属任务实例，实例级单 poller，第二个并发 poll
报 `instance busy`。任务 = `src/tasks/`（`tasks.dir` 可改）下符合命名约定的文件：
`task_{name}.ts/.js` 或 `{name}_task.ts/.js`。递归扫描；其余文件视为共享库，不执行；
同名双写、超 `max` 直接拒启。每任务一条专用线程 + 独立 V8 runtime。

**任务骨架**（顺序语义：poll → 处理 → commit；commit 按 offset+1，重复处理至
少一次）：

```ts
export {};
const k = Kafka("default");
while (!tasks.stopping()) {
  const { messages } = await k.poll(["orders"], { max: 100, timeoutMs: 1000 });
  // commit(offset+1) 只推进该消息所在分区——多分区主题必须按分区各提交一次
  // （取该分区最大 offset 的消息提交），只提交最后一条会丢其余分区的进度。
  const deepest = new Map(); // partition → 该分区最深的消息
  for (const m of messages) {
    /* 业务处理（幂等） */
    const cur = deepest.get(m.partition);
    if (!cur || m.offset > cur.offset) deepest.set(m.partition, m);
  }
  for (const m of deepest.values()) await k.commit(m);
}
```

** RabbitMQ 拉取骨架**：

```ts
export {};
const r = RabbitMQ("default");
while (!tasks.stopping()) {
  const { messages } = await r.poll(["q1"], { max: 10, timeoutMs: 1000 });
  for (const m of messages) { /* 处理 */ await r.ack(m); }
}
```

硬规则：

- **运行时无 timer 全局**：`setTimeout/setInterval` 不可用；任务里等待一律
  `await tasks.sleep(ms)`。
- **任务文件是 ES 模块**：用顶层 `await` 必须带一句 `export {};`（否则按 CJS 包装
  直接 SyntaxError，见 §5）。
- **`timeoutMs` 与 `stop_grace_secs` 的互动（评审 N3）**：停机 flag 置位后任务有
  `stop_grace_secs`（默认 30s）宽限自然收场；`timeoutMs` 应显著小于宽限（如 ≤1s），
  否则任务在一次长 poll 中错过退出窗口，到点被看门狗强杀（记 Killed）。
- **崩溃自动重启**：异常退出按 1s→2s→4s…（cap 60s）退避重启，成功运行 ≥60s 归零；
  启动/重启/停机逐条落日志（`task: <name> … → started / stopped / crashed`）。
- **热重载无**：改任务文件需重启进程（转译缓存按 mtime 自动失效）。
- **消费会话 topic 固化**：kafka 首次 `poll` 按当时的 topics 建立订阅，其后换
  topics 被忽略（会话不重建）；需换主题就换实例名。
- 与 `bus.*` 的关系：`bus` 是进程内/分布式**广播**（fire-and-forget），MQ 客户端是
  **持久队列消费**（有 offset/ack 语义）。需要可靠逐条消费用后者。

最小无 broker 示例见 `src/tasks/task_demo.ts`（每秒心跳）。

### 池化任务与 cron（v0.1.28）

> 何时读我：写**每轮被驱动**的轮询/心跳/对账任务，或要按 crontab 定时跑一段 JS。
> 设计依据见仓库 `docs/prds/event-cqrs.md` v2。

任务文件按**导出探测**自动分流：导出 `loop_body` 命名导出 → **池化任务**（本节）；
否则 → 上一节的 TLA 监督器。TLA 即 top-level await（顶层 await 循环写法），MQ 消费写法不变。
两种模式可共存于同一 `src/tasks/` 目录。

**池化任务三钩子**（均为命名导出，模块在 worker runtime 上预载一次）：

```ts
// src/tasks/task_watch.ts
export async function setup() {
  // 可选：连接/建会话时执行一次
}
export async function loop_body() {
  // 每轮被 worker 调用一次；单轮超时 loop_body_timeout_ms（默认 5s）
  // 抛错或超时会触发 teardown 收场并记 Failed（退避重启见下）
}
export async function teardown() {
  // 可选：停止/失败/停机时执行（尽力而为，超时不保证跑完）
}
```

- **不需要 `tasks.stopping()` 轮询 / `tasks.sleep()`**：每轮 `loop_body` 返回后
  worker 按管理面 desired 位决定是否再调一轮；停机时先跑 `teardown` 再退出。
- **轮间节奏 `tasks.pool.interval_ms`（默认 100ms；`0` = 不限制）**：每轮返回后框架
  sleep 这么久再调下一轮。目的是防 trivial loop_body 空转独占 Worker——那会让同 Worker
  上的其他任务挨饿。要更快节奏调小它，长轮询任务别用池化。`0` 表示忙扫结束立即轮转
  （压测语义，生产会被空转打满多核）。
- 单轮异常/超时 → teardown → 状态 `failed`；管理面 `start` 后按 1s→2s→4s…
  （cap 60s）退避重连（对齐存量 TLA 退避语义）。
- 任务静态分配到 `tasks.pool.workers`（默认 4）个 worker 线程之一，本地轮转。
- 其余约定与 TLA 任务相同：无 timer 全局、文件须为 ES 模块（顶层 await 的 TLA
  文件仍需 `export {};`——池化文件靠命名导出天然是模块）、无热重载（管理面
  `reload` 可重连单个任务）。

**性能特征与调优（v0.1.28 同机实测；单任务 = sample `task_watch` kv get+set +
`log.info`，多任务 = 4 × kv get+set）**：

| 配置 | 轮率 | 进程 CPU 峰值 | KV/日志写放大 |
|---|---|---|---|
| 单任务，无节奏（旧行为） | ~60,000 轮/s | ~55% | 6 万行日志/s + 12 万次 kv/s |
| 单任务，`interval_ms: 100`（默认） | ~9 轮/s（上限 10/s） | ~5% | 按需 |
| 4 任务，`interval_ms: 0`（不限制） | 聚合 ~247,800 轮/s（每任务 ~62,000） | ~134%（**>1 核**） | 4 × 12 万次 kv/s |
| 4 任务，`interval_ms: 100`（默认） | 聚合 ~39 轮/s（每任务 ~10） | ~12.5% | 按需 |

- **吞吐由 `interval_ms` 一个旋钮决定**（默认 100ms → 每任务 ≈10 轮/s 上限）。
  轮率是**每任务**的，不是全局的——同 Worker 上 N 个任务交替轮转（多任务公平性
  有 BDD 测试钉住）；不同 Worker 的任务互不相干（4 任务 4 Worker 时空转轮率 ×4，
  CPU 可超 100% = 多核一起烧）。
- **调小 `interval_ms` 前先算写放大**：每轮的 kv/db/日志 IO 会乘以轮率。心跳类
  任务保持默认或调大（如 1000ms）；确需高频轮询才往下调。
- **单轮等待超过 `loop_body_timeout_ms`（默认 5s）的任务不要用池化**（看门狗
  会 teardown + failed 退避）——长轮询（MQ 消费、外部接口长连接）留在 TLA 模式，
  用 `tasks.sleep()` 自定节奏。
- **每轮做增量、别全量**：loop_body 里用 kv 存游标/水位（如 `watch:last`），
  每轮只处理游标之后的部分；全量扫描的任务轮率一上来就是灾难。
- **观测面**：`GET {base}/tasks` 的 `runCount` 增速即实际轮率；进程 CPU 突高先查
  是不是 `interval_ms` 太小/为 0，或 loop_body 内有隐藏循环。

**cron 定时任务**：`tasks.crontab`（默认 `task/crontab.yaml`，**相对 `tasks.dir`**）
逐行 `分 时 日 月 周  任务文件路径`（路径同样相对 `tasks.dir`；5 字段：支持 `*/n`、
列表 `1,3`、区间 `1-5`，周字段 7=周日；`#` 注释与空行忽略）：

```yaml
# src/tasks/task/crontab.yaml
*/5 * * * *  ./jobs/report.ts   # 每 5 分钟跑一次 report.ts（整模块跑一次）
30 2 * * 1   ./jobs/backup.ts   # 每周一 02:30
```

cron 文件是**脚本式**的：到点整模块跑一次（顶层 await 即执行体，跑完释放 Worker），
**不是**三钩子任务。命名用普通文件名（如 `jobs/report.ts`）——用 `task_*.ts` 会被
任务扫描器同时收编成长任务，同名直接拒启。到点由单驱动调度器派发**一次性作业**
（复用 worker 池，先推进 next_run 再派发，进程内不重入）。cron 任务的启停/改表达
式走管理面（见下）。

**任务管理 API（v0.1.28）**：`{base}/tasks` 控制面，鉴权（AuthGuard）与租户头语义
与业务路由**完全一致**（守卫/匿名路径/租户头缺省 400 同 §8）；无用户可传脚本路径
的入口（结构性满足脚本路径白名单）：

| 端点 | 说明 |
|---|---|
| `GET {base}/tasks?type=long\|cron` | 任务清单（名称/类型/状态/运行次数/上次错误/nextRun） |
| `GET {base}/tasks/{name}` | 单个任务详情；不存在 404 |
| `PATCH {base}/tasks/{name}` | 仅接受 `{enabled, cron}`（cron 表达式校验）；其余字段 400 |
| `DELETE {base}/tasks/{name}` | 运行时注销（文件仍是事实源，重启后按文件重建） |
| `GET {base}/tasks/{name}/logs?limit=` | 该任务的事件（见下） |
| `POST {base}/tasks/{name}/start\|stop` | 长任务启/停；cron 任务 400（用 enable/disable） |
| `POST {base}/tasks/{name}/enable\|disable` | cron（或长任务）启/停开关 |
| `POST {base}/tasks/{name}/reload` | 重连该任务（重跑 setup） |
| `POST {base}/tasks/{name}/run-once` | **仅 cron 任务**：立即派一轮（long 任务 400）；运行中 409，无任务池 503 |

**任务事件（v0.1.28）**：薄信封 `{eventId, eventType, timestamp, payload}`
（`eventType` 如 `task.started`/`task.failed`/`task.timeout`）。内存池 = JSONL 日志
（`tasks.event_log.path`，超 `max_mb` 轮转 `.jsonl.1`）+ 1000 条环形缓冲；
`logs` 端点从环形缓冲读。仅内存，无 MQ 后端接入（入 backlog）。

### Worker —— worker isolate 执行体（v0.1.149 P0 契约；v0.1.150 接线，serve/exec/test 可用）

> 何时读我：要把重计算/可能崩溃/可能超时的 JS 作业挪出请求 isolate（格式转换、渲染、
> 大文件解析类作业），或要接 `oj probe runtime` 做 CI 门禁。设计依据见仓库
> `docs/superpowers/specs/2026-12-06-engine-inruntime-design.md` §5.1/§5.9。

**可用范围（v0.1.150 P1a 接线，解 v0.1.149 的「未接线」披露）**：`oj serve` / `oj exec` /
`oj test` 三形态 `new Worker` 均可用——worker manager 随 Backend 在统一装配点
（`assemble_backend`）装配为单例，`work:` 配置段生效；manager 跨热更代际存活，
reload 换代交接做 generation bump + sweep 清扫（旧代 worker 按 terminate 语义收敛，
不悬挂）。**嵌套 worker**（worker 内再 `new Worker`）可用，计入同一 manager 配额
（`work.max_workers` 全局共享）。唯一例外是裸嵌入式 Bridge（不经 `App::from_config`）：
无 worker 平面，`new Worker` 抛 `worker plane not configured`（§13 限制表）。

一个 Worker = 一个常驻 isolate：独立 OS 线程 + 独立 `JsRuntime`（全套 bootstrap 全局与
独立模块 loader）。per-isolate 堆上限 + 任务级预算超时回收 + 崩溃隔离——worker 内
OOM/超时/panic 不触主进程，错误可取。

**构造与消息面（拉取式）**：

```ts
const w = new Worker("./convert-worker", { heapLimitBytes: 256 * 1024 * 1024, budgetMs: 30_000 });
const first = await w.post({ op: "convert", args: ["a.docx"] }); // resolve = worker 首条回报
const next = await w.recv();                                     // 拉后续缓冲回报（无则挂起）
w.onerror = (e) => { /* 死亡通告：kind ∈ oom/crashed/terminated */ };
w.terminate();                                                   // 显式回收（即时收敛）
```

| 成员 | 签名 | 说明 |
|---|---|---|
| `constructor` | `new Worker(spec, {heapLimitBytes?, budgetMs?})` | spec 为**项目内本地路径、不写扩展名**（见下）；`heapLimitBytes` 缺省 = `server.js_heap_limit_bytes`，显式值（或该缺省值）< 32MiB 同步拒绝；`budgetMs` 为该 Worker 的缺省任务预算，缺省 = `work.budget_ms`（30s）；`budgetMs: 0` 视为未声明（回落缺省，不武装 0ms 看门狗秒杀首跑）。构造同步阻塞至 entry 装载回执（spawn 失败同步可见） |
| `post` | `await w.post(msg, {budgetMs?, bytes?})` | 投递工单，resolve **首条回报**：纯 JSON 回报 resolve 为消息本体；带字节回报 resolve 为 `{message, bytes}`（bytes 是 Uint8Array）。`bytes` 传 ArrayBuffer/TypedArray 视图；`budgetMs` 只覆盖本笔工单预算（`0` 或非法值回落 Worker 缺省）。**永不同步 throw**——门禁失败（busy/overweight/死亡）一律以错误信封 **reject** |
| `recv` | `await w.recv()` | 拉取后续缓冲回报（无则挂起；worker 死亡则以信封 reject）。**无推送回调**——回报缓冲在 slab，主 isolate 是池化的（请求间隙归还池闲置），只能在当前已 checkout 的 isolate 内拉取消费 |
| `onerror` | `w.onerror = (e) => {}` | **只收死亡类**（oom/crashed/terminated）；同一信封同时 reject 在途 post/recv。handler/busy/overweight 类**不经 onerror**，只走 reject/throw |
| `terminate` | `w.terminate()` | 即时收敛：忙者（在跑脚本）跨线程 terminate 在跑 isolate、不等预算边界，在途工单落 kind=terminated；空闲者走唤醒收敛。terminate 后同句柄 post/recv 报 kind=terminated（非 crashed） |

**spec 不写扩展名**：`new Worker("./convert-worker")`——loader 按 `.ts` → `.js` 候选序列
探测（dev 命中 `.ts` 走转译、release 命中 `.js`），dev/release 双形态零改写；**写了扩展名
则逐字解析**——release/dist 形态下 `"./x.ts"` 字面量必 404（`oj build` 只改写 import 语句
specifier，不改字符串字面量）。解析锚点 = 调用方模块文件所在目录；仅限本地项目内路径
（不接受 URL / 远程 mounts 形态）。worker 内相对/`#` 别名/裸导入沿用同一 loader 规则。

**worker 侧形状**（worker 模块与主侧同一 bootstrap 全局；`db`/`kv`/`blob`/`log`/`crypto` 等
非请求态全局可用）：

```ts
// convert-worker.ts
onmessage = async (e) => {        // e = { message, bytes? }
  const reply = await doConvert(e.message);
  postMessage(reply);             // 首条 → resolve 主侧 post()；后续 → 进 recv() 缓冲
};
```

- `postMessage(msg, bytes?)` 只能在 onmessage **处理期内**调用；处理期外报
  `postMessage outside worker message handling`（抛出的 Error 带 `.kind` / `.envelope`，
  可按 kind 分流，不必解析 message 字符串）。
- onmessage 正常返回但没调 `postMessage` → 工单以 kind=handler（message =
  `worker handler returned without postMessage`）落定；onmessage 抛异常同样落
  kind=handler（message = 异常文本）——两者都**不杀 isolate**，worker 继续接单。
- worker 内请求态全局（`http.user` / `finish` / `json.redirect` 等）为**抛错桩**
  （`no request context in worker`），不做 undefined 静默。

**错误信封与七 kind**：`{error:true, kind, message, data?}`——**kind 是唯一判别字段**
（文案可演进、kind 不可改名）：业务靠 kind 区分「可重试」（handler）与「须重建」
（budget/oom/crashed/terminated）：

| kind | 触发 | 消费方处置 |
|---|---|---|
| `handler` | onmessage 抛异常 / 正常返回但未 postMessage | 可重试：worker 存活，直接再 post |
| `budget` | 本笔工单超预算（`budgetMs` / `work.budget_ms`）到点回收 | 须重建：isolate 已毒化丢弃，名额即释 |
| `oom` | 超过 `heapLimitBytes` 堆上限回收 | 须重建；调大堆或把大载荷改走 bytes 分块 |
| `crashed` | 线程 panic / 消息不可序列化（循环引用）等 | 须重建；检查消息可 JSON 化 |
| `terminated` | `w.terminate()`（含 terminate 后再 post/recv） | 重建 = `new Worker`（唯一入口，不自动补员） |
| `overweight` | 消息/回包超 `max_message_bytes` 或缓冲超 `max_slab_bytes` | 分块（bytes 通道）或调大闸 |
| `busy` | 上一笔工单未落定再 post（处理深度 1） | 有界重试或消费方自己排队 |

busy 的实际行为务必分清：`w.post` **从不同步 throw**，busy 以 **Promise reject（异步）**
上抛——「收到回包立刻 post 下一笔」的串行消费不会撞 busy；两笔并发 post（不等上一笔
落定）必有一笔 busy。失败好过排队：批量排队由消费方承担，框架不排队。

**配置 `work:` 段**（五个键；v0.1.150 起 serve/exec/test 均消费生效）：

```yaml
work:
  max_workers: 2            # 进程级 Worker 并发上限；超限报 worker limit reached (live=N, max=M)
  budget_ms: 30000          # Worker 缺省任务预算（ms），w.post 可逐笔覆盖
  max_message_bytes: 134217728   # 128MiB：单条消息字节上限（双向，见下）
  max_slab_bytes: 268435456      # 256MiB：在途回报缓冲总字节预算
  idle_ttl_secs: 300        # 空闲 Worker 回收 TTL
```

`max_message_bytes` 语义**双向**：工单载荷与回包同闸——回包超限时首条以 kind=overweight
完成工单（消费方 reject 可见）、后续回包向 worker 侧 postMessage 抛 kind 信封。
`max_message_bytes`/`max_slab_bytes` 是通道字节闸（ArrayBuffer backing store 不进堆上限
账本，这是 heap guard 盲区的显式防线）。

**heap 50% 前置闸（v0.1.150）**：post 的 overweight 判定阈值 =
**`min(max_message_bytes, 生效堆/2)`**（生效堆 = `heapLimitBytes` 显式值，缺省 =
`server.js_heap_limit_bytes`；堆未限额时仅 `max_message_bytes`）——消息先于 handler
在堆上爬高，投递口前置拦掉一半堆量级的爬升。生产缺省（256MiB 堆 / 128MiB 消息）下
min 后仍是 128MiB，**缺省配置行为不变**；调小 `heapLimitBytes` 会同步收紧消息闸
（如 64MiB 堆 → 32MiB 消息闸）。

**限制清单（P0 冻结；嵌套项与可用范围 v0.1.150 更新）**：

- **诚实版结构化克隆**：JSON 走 serde_v8、`ArrayBuffer`/`Uint8Array` 走字节通道；
  **Map/Set/Date 不承诺**（勿塞进消息）、无 transferable（字节通道是拷贝语义）。
- **处理深度 1**：每 worker 串行邮箱，无并发工单；在途再 post → busy reject。
- **worker 代码钉死构造时刻**（`?v=<mtime>` 快照）：dev 热重载不波及已存 worker——
  改了 worker 代码要生效 = **重建 `new Worker`**。
- **worker 内嵌套 `new Worker`**：v0.1.150 起支持，计入同一 manager 配额
  （`work.max_workers` 全局共享，嵌套层各自占名额）。
- **worker 后端 = 系统作用域**：db/kv/blob 等全局与 task worker/cron 同级（非请求执行体
  既有口径），**不继承创建者 handler 的租户上下文**——按用户隔离留在作业平面（归属 id 进
  消息参数/结果走 blob key），勿在 worker 里做按租户的数据操作。
- **可用范围（v0.1.150 接线）**：serve/exec/test 三形态可用；裸嵌入式 Bridge（不经
  `App::from_config`）无 worker 平面，`new Worker` 抛 `worker plane not configured`
  （§13 限制表）。

### chrome —— headless Chrome/Chromium 原语（v0.1.153 P4，REQ-U7a；serve/exec/test 可用）

CDP（DevTools 协议）直连一个 **headless Chrome/Chromium**：unix 主路径走
`--remote-debugging-pipe`（fd3/fd4，父进程死则 Chrome 读 EOF 自杀），`port_mode: true`
或非 unix 走 `--remote-debugging-port=0` + WebSocket。Chrome 进程按进程组管理
（`kill(-pgid)` 收敛含孙进程），profile 目录按实例隔离（`<config_dir>/.oj-chrome/p<pid>/chrome-profile/inst-<id>`），spawn 前自动清残留；重启换 pid 后无主的兄弟 `p<pid>` 目录在单例创建时 kill 探活清扫（best-effort）。

```js
// 六原语（均 Promise；隐式作用于「当前活跃实例」，无实例先懒启动）
await chrome.navigate("https://example.com/report");      // 就绪等待 = document.readyState
const v = await chrome.evaluate("1+1");                    // 2 —— JSON 值；页面异常 → reject 带异常文本
const pdf = await chrome.printToPDF({ paperWidth: 8.27, paperHeight: 11.69 }); // A4 英寸；Uint8Array（opts 原样透传 Page.printToPDF——format 不是 CDP 参数，透传下被静默忽略）
await chrome.setViewport({ width: 794, height: 1123, deviceScaleFactor: 2, mobile: false }); // v0.2.7：opts 原样透传 Emulation.setDeviceMetricsOverride；resolve undefined
const png = await chrome.screenshot({ format: "png", captureBeyondViewport: true }); // v0.2.7：opts 原样透传 Page.captureScreenshot；resolve PNG/JPEG Uint8Array（>256MiB 拒）
await chrome.setScriptExecutionDisabled(true);             // 会话级页面脚本开关（导航间保持）
```

**错误信封与 kind=`chrome`（判别值，勿改名）**：reject 值为
`{error:true, kind:"chrome", message}`——kind 是唯一判别字段，message 分级如下：

| message 形态 | 触发 | 处置 |
|---|---|---|
| `chrome: no Chrome/Chromium found (set chrome.path or CHROME_PATH)`（冻结文案） | `chrome.path` 未配且 `CHROME_PATH`/系统候选全落空 | 配 `chrome.path` 或装 Chrome |
| `chrome launch: …` | spawn 失败 / 实例数满 / 退避重拉熔断（3 次） | 看 message 细节（含路径与 last stderr） |
| `chrome transport: …` | 通道断开 / RPC 报错 / 管道帧损坏 | 重试；持续出现查 Chrome 版本 |
| `chrome: operation timed out` | 单 RPC 超时（导航 15s / PDF、截图 60s / 其余 15s） | 页面过重或 Chrome 卡死，重试 |
| `chrome: payload exceeds <n>MiB limit`（冻结文案） | evaluate 返回 > 10MiB / printToPDF、screenshot > 256MiB | 分块或调小产物（截图可调小 clip/视口或改 jpeg） |
| `chrome: screenshot missing data` / `chrome: screenshot base64: …` | Chrome 截图回包缺 `data` 字段或 base64 非法 | 检查 `format`/`clip` 参数并重试 |
| `chrome: target closed` | 实例死亡 / 目标 tab 被外部关闭 | 下一次调用自动重拉 |
| `chrome: blocking pool: {e}` | `spawn_blocking` JoinError（manager 线程 panic / 池已关闭时可达） | 重试；持续出现查 oj 日志（内部故障，非 Chrome 侧） |
| 页面异常裸文本（如 `Uncaught ReferenceError: x is not defined`——**非 `chrome:` 前缀**） | `chrome.evaluate` 页面脚本抛异常（exceptionDetails 文本透传，值归 Null） | 修页面/表达式；判别仍看 `kind:"chrome"`，勿按 message 前缀分流 |

**单实例语义（JS 面）**：`chrome.*` 原语隐式作用于当前活跃实例（无实例 → 懒启动 +
复用；崩溃自动退避重拉）。**chrome.* 无内置排队——并发调用在同一 tab 交错会串页
产出错误结果，消费方必须单飞**（常驻 Worker 单发派发，pdfium 单飞模式即此）。
**maxInstances > 1 的多实例分派不在 JS 承诺面**——多实例经
Rust API（`ChromeManager::launch` 显式拿实例 id）。

**配置 `chrome:` 段**（段缺省 = 全默认，自动探测系统 Chrome；serve/exec/test 均生效）：

```yaml
chrome:
  path: /usr/bin/google-chrome   # 缺省：CHROME_PATH env → 平台候选（macOS /Applications/…）
  args: ["--no-sandbox"]         # 附加参数（在后，重复 flag 后者胜——容器场景在此显式声明）
  port_mode: false               # true = 强制 WS 通道（pipe 不通的排障逃生口）
  max_instances: 1               # 并发实例上限（JS 面单实例语义；超限报 chrome launch: instance limit reached）
```

- **配置以进程内首次装配为准**：manager 是进程级单例，热更沿用同一实例（profile/会话
  跨代存活）；改 `chrome:` 段须重启进程。
- **sandbox 默认保留**：默认参数不含 `--no-sandbox`；root/容器内跑不了时经 `chrome.args`
  显式声明。

## 7. 响应信封与错误码

> 何时读我：设计错误返回或排查非 200 时。

统一信封 `{code, msg, data}`；**HTTP 状态码 = `code`**（`code=0` → 200；
`code<=0` 映射 500）。业务错误直接 `json.fail(400, "…")` 返回对应状态码，
无需另设错误通道。`code > 65535` 时 HTTP 状态 **clamp 到 65535**（v0.1.52 起，
此前按位回绕成错值）；信封 body 里的 `code` 保留全精度。

| 场景 | HTTP | 信封示例 |
|---|---|---|
| 成功 | 200 | `{"code":0,"msg":"ok","data":…}` |
| 无路由匹配 / 目录穿越 | 404 | `{"code":404,"msg":"no route matched","data":null}` |
| 路径命中但动词未注册 | 405 | `{"code":405,"msg":"method DELETE not allowed","data":null}` |
| 非映射动词（`TRACE` 等） | 405 | `{"code":405,"msg":"method TRACE not allowed","data":null}` |
| 路由冲突（同 pattern 同方法双声明） | 500 | `{"code":500,"msg":"route conflict: GET /v1/api/user/{id} declared in a/api.ts and b/api.ts","data":null}` |
| TS 编译错误 / 模块解析失败 | 500 | `{"code":500,"msg":"…/api.ts: 语法错误…","data":null}` |
| handler 死循环 / 超时 | 408 | `{"code":408,"msg":"handler execution timed out","data":null}` |
| 上传超 `max_upload_bytes` | 413 | `{"code":413,"msg":"upload too large","data":null}` |
| blob 不存在 | 404 | `{"code":404,"msg":"blob not found","data":null}` |
| 证书过期进宽限期（仅 GET） | 403 | `{"code":403,"msg":"certificate expired: service available in grace period, but GET requests are restricted","data":null}` |
| 证书已过期（Expired，仅 GET，运行中热替换所致） | 403 | `{"code":403,"msg":"certificate expired: service unavailable","data":null}` |
| 租户头缺失/为空（`tenant.enable`） | 400 | `missing tenant header: X-TENANT-ID` |
| `tenant.require_signed_claim`（v0.1.41）开启后：裸头自证被拒 | claim 缺失/不符 | 403 `tenant requires a signed claim (user.claims.tenant missing)` / `tenant header does not match signed claim`——JWT 里放 `claims.tenant`，头仅作一致性复核 |
| Bearer 缺失/无效/过期（`auth:` 启用） | 401 | `missing or invalid bearer token` |
| cookie 会话 CSRF 校验失败（v0.1.30，非安全方法） | 401 | `missing or invalid csrf token` |
| blob 直传超 `blob_upload_max_bytes`（v0.1.30） | 413 | `{"code":413,"msg":"upload too large","data":null}` |
| 同源分片代理（v0.1.148）`partNumber` 越界/非整数、`uploadId` 空 | 400 | `{"code":400,"msg":"partNumber must be an integer in 1..=10000" / "uploadId is required (<=512 chars)","data":null}` |
| 同源分片代理后端无 multipart 预签（local） | 501 | `{"code":501,"msg":"multipart not supported by this blob backend","data":null}` |
| 同源分片代理转发存储失败 | 502 | `{"code":502,"msg":"blob part forward failed","data":null}` |
| blob Range 越界 / 空文件（v0.1.30） | 416 | `Content-Range: bytes */<len>` |
| WS 握手未过守卫（v0.1.30） | 401 | HTTP 401，不升级 |
| fs 未配置 `fs:` / 越出 `fs.root` / readonly 写（v0.1.53） | 500 | `{"code":500,"msg":"NotCapable: …","data":null}`（未捕获异常走 500 信封） |

业务层常用码约定：400 入参不合法、404 资源不存在、401 未认证、403 已认证但无权、
500 服务器内部错误。`json.fail` 的 `msg` 会原样进入信封，勿把内部细节（堆栈、SQL）
透给客户端。

> 3xx 不属于错误通道：重定向走 `json.redirect(url, code?)`（v0.1.26，见 §6 json），
> 响应**无 `{code,msg,data}` 信封**——body 是 RFC 9110 §15.4 短超文本注记（HEAD 为空），
> HTTP 状态即所给 3xx（非 3xx 回落 302）。不要拿 `json.fail(302, …)` 当跳转用。

## 8. 鉴权与多租户

> 何时读我：接口要登录态或多租户隔离时。

### auth：块存在即启用（oj-auth 守卫 + JS 端点）

config `auth:` 段存在即启用两层能力：**Bearer 守卫**（oj-auth 插件在前置管线完成，即请求
进 handler 之前统一验 `Authorization: Bearer` token 的那道检查）与
**`jwt` / `bcrypt` 全局注入**（供 JS 侧实现登录端点，API 细节见第 6 章 jwt / bcrypt / crypto）。
`jwt_secret` 配了却为空串 → 启动 fail-fast（不静默跳过）。

**auth 端点是业务路由，不是内置路由**：`login` / `refresh` / `logout` 由普通 JS 模块实现
（sample 提供参考实现 `src/auth/`，目录镜像路由 `POST /auth/login|refresh|logout`）：
`db` 查用户表、`bcrypt.verify` 校验密码、`jwt.sign` 签发 access token，refresh 为不透明
随机串 + KV session（轮换）。框架不内置这些路由——业务可整模块替换或改名。

| 端点（src/auth/） | 请求体 | 响应 data |
|---|---|---|
| `POST /auth/login` | `{"username","password"}` | `{"access_token","refresh_token","expires_in"(秒),"user":{"id","roles"}}` |
| `POST /auth/refresh` | `{"refresh_token"}` | 同上（**轮换**：旧 refresh 立即失效） |
| `POST /auth/logout` | `{"refresh_token"}` | `null`（删 refresh session；access 到期前仍有效） |

因为是普通业务路由，这三个路径**必须在 `auth.anonymous_paths` 里显式匿名**，否则会被
自己的 Bearer 守卫拦成 401。

**Bearer 守卫**：路由表命中后、进 handler 前，oj-auth 插件对非匿名路径验签
`Authorization: Bearer <access_token>`（缺失 / 验签失败 / 过期 → 401）。通过后 handler 里读
`http.user`（`{id, roles, claims}`）。登录失败统一报 `invalid credentials`（不区分用户
不存在/密码错）。

**cookie 会话（v0.1.30，浏览器形态）**：`auth.cookie` 段缺省关闭（= 纯 Bearer 行为）：

```yaml
auth:
  jwt_secret: "..."
  cookie:                      # 可选；缺省整块不写 = 关闭
    enabled: true
    name: oj_sess              # HttpOnly 会话 cookie
    same_site: Lax             # Lax / Strict / None
    secure: false              # 生产 HTTPS 建议 true
    ttl_secs: 86400
    csrf_cookie: oj_csrf       # 非 HttpOnly，JS 可读
    csrf_header: x-csrf-token
```

判定序（守卫内）：匿名路径 → Bearer → cookie 会话 → 统一 401
（`missing or invalid bearer token`，不泄露哪条路失败）。cookie 会话的 cookie 值是
**同 `jwt_secret` 签的 JWT**（签发是登录端点的职责：`json.header` 写
`Set-Cookie: oj_sess=<jwt>; HttpOnly; SameSite=Lax; Path=/`，sample 有参考实现）。
**`oj_csrf` 与 `oj_sess` 同响应双发**（v0.1.46 起 `json.header` 同名头可重复，
`Set-Cookie` 合法落多个值；此前响应头单值，csrf 只能经 body 下发再由 JS 写
`document.cookie`——sample 旧 workaround 已废）：登录端点第二个 `json.header`
写 `Set-Cookie: oj_csrf=<随机>; SameSite=Lax; Path=/`（**非 HttpOnly**——JS 要读）；
登出端点把两个 cookie 都以 `Max-Age=0` 清掉；
**非安全方法**（非 GET/HEAD/OPTIONS）再叠 CSRF 双提交：`csrf_header` 值必须等于
`csrf_cookie` 值，否则 401 `missing or invalid csrf token`（Bearer 命中的请求不查）。
浏览器 WS 握手自动带 Cookie——cookie 形态是 WS 鉴权的主通道（WS 升级过同一守卫，
401 不升级；v0.1.30 起 ws 路径要在 `anonymous_paths` 里才匿名，见 §6 ws 硬约束 1）。
CLI/MCP 继续用 Bearer，两者并存。

**匿名路径** `auth.anonymous_paths`：去 `{base}` 前缀的路径列表，四种通配形态（字面 / 尾
`/*` 严格一层 / 中段 `*` 恰好一段 / `**` 跨任意层）。条目写字符串即可，需要显式声明
「这一层是有意的」时改写成对象形态 `- { path: "/pub/*", one_layer: true }`（消音迁移
WARN，见下）。`{base}` 之外的路径（静态站点）不设防。

**保留段黑名单（v0.1.122）**：`auth.anonymous_paths` 条目落在保留前缀 `_platform` /
`_system` / `_lifecycle` / `tasks` 之下 → **装配期 fail-fast**，报错点名：
`auth.anonymous_paths: anonymous path "…" under reserved prefix /<seg> — denied`——
平台保留面（`_system/config` 热更端点、任务管理 API 等）有自己的守卫（回环/Bearer），
匿名豁免进不来。`auth` 段**不在**黑名单（`/auth/login` 这类端点本就是业务匿名路由）。
`tenant.anonymous_paths` 不受此限（它只豁免租户头、不免验签，见下）。

**命中即短路（v0.1.122）**：命中 `auth.anonymous_paths` 的请求在前置管线**直接放行**，
不再调用守卫 `verify`（无 auth 插件往返）；未命中照常验签。语义对请求方不变（匿名照旧
匿名），变化只有两点：守卫侧不再看到匿名请求的验签调用（自研守卫的调用计数会少）；
清单随热更换代即时生效（`reload.anon_per_reload`）。**注意 `tenant.anonymous_paths`
不免验签**——它只豁免「缺租户头 400」，Bearer 验签照走；免验签只能配
`auth.anonymous_paths`。

**用户表是业务约定，没有配置项**：框架不管用户表（不存在 `auth.user_table`），JS 端点
按约定查询 `users` 表（`_platform` 伪模块持有归属），最小 schema：

```sql
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,   -- bcrypt
  roles TEXT NOT NULL DEFAULT '[]'  -- JSON 数组串，如 '["admin"]'
);
```

auth 段其余字段（`jwt_secret` 生产必改且空串启动 fail-fast、`signing_method`、
access/refresh 时长）见第 10 章配置表。

```ts
// 受保护路由：读验签后的用户身份（src/auth_demo/me/api.ts）
export default {
  get() {
    json.ok({ user: http.user });
  },
};
```

### tenant：多租户头

```yaml
tenant:
  enable: true
  header_key: "X-TENANT-ID"   # 默认即此名
  sql_guard: deny             # 多租户 SQL 防护：false（默认，不改写 SQL）| "warn" | "deny"/true
  shared_allow: [dict]        # 共享表白名单（schema.yaml 里 tenant: false 的表须在此列出才生效）
  allow_as_tenant: false      # v0.1.20：允许匿名请求用 db.asTenant(id) 声明身份（默认关）
  anonymous_paths:            # 豁免缺租户头的路径（去 base 前缀、去尾斜杠后的形态）
    - /public/*               # 尾 /* ：严格一层（/public/a 命中，/public/a/b 不命中）
    - /idp/**                 # 中段/尾 ** ：跨任意层（/idp 到 /idp/a/b/c 全命中）
    - /report/*/export        # 中段 * ：恰好一段（/report/7/export 命中，/report/a/b/export 不命中）
```

启用后所有 `{base}` 请求必须带该 header（缺失/空 → 400），值注入 `http.tenantId`
供 handler 做数据隔离。`tenant.anonymous_paths`（与 `auth.anonymous_paths` 同语义）是
**去 base 前缀**后的路径列表，支持四种通配形态：字面、`/*`（严格一层）、`**`（跨任意层）、
中段 `*`（恰好一段）。豁免命中且确实没带租户头的请求被标记为**匿名**
（`RequestInfo.anonymous`），不再因缺头而 400——这是给 OIDC 302 跳转请求用的（浏览器带不了
自定义头）。已带的头仍照常注入。

**租户声明的服务端绑定（`tenant.require_signed_claim`，v0.1.41，默认 false）**：开启后
`http.tenantId` **只认验签后的 JWT claim `claims.tenant`**——裸租户头不再自证：带头仅作与
claim 的一致性复核（不符 → 403 `tenant header does not match signed claim`），无 claim →
403 `tenant requires a signed claim (user.claims.tenant missing)`（即使带头）。claim 命中时
无头也放行（claim 即来源）。`anonymous_paths` 豁免语义不变（OIDC 回跳逃生口）。装配期
fail-fast：开关开启但缺 `tenant.enable` 或缺 auth 守卫 → 拒绝启动。作用面为 HTTP 前置
管线（WS 帧/任务桥为系统上下文，不经此绑定）。

**迁移 WARN 只针对 `auth.anonymous_paths`**（v0.1.23 订正）：v0.1.20 的「尾 `/*` 从任意深度
收紧为严格一层」**只发生在 oj-auth 侧**；`tenant.anonymous_paths` 自引入起就是严格一层
（旧 server 实现即 `!rest[1..].contains('/')`，`git show v0.1.19:server/src/lib.rs`）。
对租户条目提「收回了面」是伪前提，故该列表不再参与启动期告警。

对 `auth.anonymous_paths`，**两个条件同时成立才打**聚合 WARN：

1. 条目是**旧式前缀形态**——只有尾段那一个 `*`，其余段全是字面量（`/idp/*`、`/users/me/accounts/*`）。
   旧 oj-auth 实现是「砍掉尾 `*` 再 `starts_with`」（任意深度），只有这种形态当时能命中
   真实请求；**含中段 `*` 的结构条目**（`/public/anchor/*/issues/*`）那时根本匹配不上，
   只能诞生于 v0.1.20 的四形态语义，是刻意写的形状。对它们提「改 `**`」是错的，故静默。
2. 该条目**确实丢了面**——存在一条已注册路由比严格一层更深：
   - `/idp/*` 而项目里注册了 `/idp/.well-known/openid-configuration`（深两层）→ **告警**
     （收紧确实收回了既有免鉴权面，应改 `/idp/**` 或把深路径单列）；
   - `/auth/oidc/*` 这类**本就没有更深路由**的条目 → **静默**。
   - 若唯一「更深」只是 `**` 多出的**零层**（裸 `/user/account` 配 `/user/account/*`）→ 旧语义
     也没覆盖它，**不算丢面**，同样静默。

确属「有意一层」时把条目写成对象形态并标 `one_layer: true`，永久退出该 WARN：

```yaml
auth:
  anonymous_paths:
    - /auth/login
    - { path: "/idp/*", one_layer: true }   # 明知 ** 更宽，就要一层（discovery 另行单列）
```

对象形态只认 `path` 与 `one_layer` 两个键：**写错键名会报错**（不再是静默失配）。`one_layer`
标在末段不是 `*` 的条目上无意义，装配期直接报错（fail-fast，防配置撒谎）。`tenant.` 段同样
接受对象形态，但那里不告警，标记等于备注。

**`sql_guard`（v0.1.15 起）**：开 `enable` 只是识别租户头；`sql_guard` 才自动防护 SQL。
`db.table()` 构造器查询自动注入 `tenant_id` 条件（join 进 ON、子查询递归）、insert 强制
当前租户、update/delete 自动收窄、sets 显式改 tenant_id 拒绝。裸 SQL 查「完全遗漏
tenant_id」时 warn 告警 / deny 拦截。guard 非 Off 时 schema.yaml 声明的表必须有 `tenant_id` 列
（共享表 `tenant: false` + `shared_allow` 双声明豁免），serve 启动 / `oj build` /
`oj migrate` 三处校验。跨租户操作（对账、运营报表）走 `db.asSystem()`（请求级、打审计日志）。
**`tenant_id` 列类型（v0.1.24 起）**：只能是 `text` / `integer` / `bigint`，其余类型在
**serve 启动 / `oj build` / `oj migrate` 三处 fail-fast**（`double`/`boolean`/`blob` 没有
「等值租户 id」语义）。守卫按**声明类型**绑值：`text`（及旧装配路径的「未声明类型」）→ 字符串；
`integer` / `bigint` → **数值**：`≤2^53-1` 用 number，更宽用 i64 标记，`> i64::MAX` 用
`$oj$u64`（只有 MySQL `BIGINT UNSIGNED` 能承载，PG/SQLite 会在绑定前报错）。insert / update
的租户等值判定接受**四种形态**（字符串 / 数字 / `toBigInt` / `toUBigInt`）。**注意**：数值列上
租户头必须是**十进制字面量**，否则直接报错——**即使 `sql_guard: warn` 也硬失败**（warn 只放行
「无法判定」的情形，不放行「判定为不匹配」）。
**`db.asTenant(id)`（v0.1.20 起）**：与 `asSystem` 方向相反——不是绕过防护，而是给
**匿名请求**补上租户身份。三道门禁全过才生效：① `tenant.allow_as_tenant: true`
（默认 false）；② 该请求是匿名的（`anonymous_paths` 命中且未带租户头，或 `oj test
--anonymous`）；③ `id` 非空。生效后 `tenant_id` 被填为 `id`，构造器查询照常强制注入
租户条件；**请求级且只能设一次**（已带租户头 / 已设过 → 抛错，防运行期切换身份）。
典型用途：公开分享页、OIDC 回调等无头请求仍需按 URL 里的租户读取数据。

**`db.table(t).forTenant(id)`（语句级，v0.1.129 起）**：与上两个请求级逃生口不同，这是
**语句级**身份——只让**这一条**构造器语句以租户 `id` 执行，同请求其他语句仍注入当前
请求租户。租户条件**照常注入**（只是注入值换成 `id`）：where 收窄、insert 强制写、update
sets 校验、join ON、fromSelect 常量列全走覆盖值。`id` 必须**服务端派生**（企微回调
`corp_id`、租户管理员重设等），绝不可取请求参数——误用即跨租户数据泄露。典型用途：
普通请求里对**非当前租户**做窄范围写（删该租户的 refresh token），又不想关整个请求的
防护。语义与边界：
- **无配置门**（与 `asSystem` 同信任模型：仍强制结构化注入，比请求级全关更严）；命中记
  审计事件 `DB_TENANT_OVERRIDE`（`audit.query({kind:"DB_TENANT_OVERRIDE"})` 可检索，
  detail 带 `from=<请求租户> to=<覆盖值> cross=<bool> verb=<动词>`）。
- **只许顶层语句**：union 臂 / where 子查询 / exists / cte / fromSelect 源 / case-when
  任一内层 req 自带 `tenant_id` → 报错
  `tenant guard: forTenant is only valid on the top-level statement`（单条语句内不允许
  出现两个租户身份）。
- 空 / 空白 id → 报错 `tenant guard: forTenant id must not be empty`。
- `db.asSystem()` 的请求里 forTenant 为 **no-op**（全关语义不变，不报错，warn 提示）。
- `toJSON()` 快照**原样携带**覆盖（fromJSON 恢复后仍以该租户执行）——快照即语句语义的
  延续，**跨租户持久化快照是危险动作**。
- **限制**：forTenant 语句的 `toSQL()` 产物不可经 `db.query` 回放——裸 SQL 守卫要求
  参数含当前请求租户，会 fail-closed 拒绝。要执行就直接 `.run()` / `.all()`。
- `db_access` 的 `allow.tenants` 维只认**请求身份**，不约束 forTenant 语句实际读到的行
  （与 asSystem 先例同构）——「这个库只有 A 的数据能被读」的正确手段是不开逃生口。

两个逃生口都是**请求级**（`ReqState` 重置即失效）。注意 `tx.asSystem()` / `tx.asTenant(id)`
返回的是**外层池句柄**（丢掉 `isTx` 标记）——别指望借它「离开事务」：执行路由按库名判定，
语句仍在事务会话里跑，反倒是靠 `isTx` 认事务域的共享库（DDL 拒绝）会因此失明。要绕租户就
在进 `db.tx` 之前调 `db.asSystem()`。

新人向白话文档见 `docs/tenant-guide.md`；**注意租户头目前是客户端自报，防伪造需 JWT claims
绑定（规划见设计文档 §7）**。

### auth_demo 走读（sample）

`src/auth_demo/`：`me`（受保护，返回 `http.user`）与 `health`（匿名，
在 `anonymous_paths`）两个路由；`seed.sql` 已建 `users` 表并写入 demo 用户
（`demo` / `demo1234`，角色 admin）。走读顺序：login 拿 token → 带 Bearer 打
`/auth_demo/me/` → refresh 轮换 → logout 失效。sample 同时开了 tenant，
curl 需另带 `-H 'X-TENANT-ID: acme'`（完整命令见 `src/auth_demo/README.md`）。

### OIDC 演示走读（sample：idp + oidc）

`src/idp/` 是同进程 **OP**（`/.well-known/openid-configuration`、`jwks.json`、
`authorize`、`login`、`token`、`userinfo`——标准协议端点用 `json.raw` 出裸 JSON）；
`src/oidc/` 是 **RP**（`login` → 302 授权 → `callback` 换会话桥接成本地
`auth` token → `logout`）。OIDC 的 302 跳转请求带不了自定义头，故 demo 在
`tenant.anonymous_paths` 与 `auth.anonymous_paths` **两条列表**里都匿名
`/oidc/*`、`/idp/*`、`/idp/.well-known/*`（窄面：discovery 比 `/idp/*` 深一层，故单列；
auth 的 `/idp/*` 标 `one_layer: true` 确认「有意一层」；键见第 10 章 tenant/auth）；
`oidc.rp`/`oidc.clients` 配置驱动，对接外部 IdP 只改 config。curl 全链路见
oj 仓库 `sample/`（github.com/everpan/oj-bin）的「OIDC 演示」；实现走读（含 mermaid 时序图）与接入手册见
`oidc-implementation.md` / `oidc-integration.md`（仓库在 `docs/` 下，发行包随 devkit
同目录附带）。

> 分层注记：`oj-auth` 插件只是**守卫**（Bearer/cookie 验签 + 匿名路径 + CSRF），
> `src/auth/`、`src/oidc/` 这些登录端点全是**普通业务模块**——守卫对
> 登录来源不可见。新增一种登录来源（企业 HTTP 表单 / CAS SSO 等）= 新写一个业务
> 模块 + 匿名路径放行跳转请求，不改插件、不动 ABI；JIT 建号用「来源前缀键 +
> 非法占位 password_hash（`bcrypt.verify` 恒 false）」。可照抄见 `scenarios.md` 场景 28。

## 9. 测试

> 何时读我：写模块测试或搭 CI 时。本章只列契约（旗标 / 注入 API 表）；**写法走读**——
> 运行生命周期、测试库隔离口径、可照抄样板、fixtures/seed 纪律与坑——见专题篇
> `oj-test-guide.md`。

两层测试互补：**L1 `oj test`**（进程内真实 v8 + 真实路由/鉴权/租户管线 + 真实后端，
零 TCP）；**L2 vitest 纯 mock**（Node 直调 handler，mock 全局，毫秒级）。
一句话：**L2 测 handler 纯逻辑（快、稳），L1 测端到端行为（真、全）**。

### L1：`oj test`

目录约定：测试文件放 `tests/*.test.ts`（目录由 `-t/--tests` 指定，相对 config 所在目录，
默认 `tests`）。v0.1.52 起**递归扫描**子目录（`_` 前缀目录跳过，其余按路径排序收集）——
此前只扫首层，子目录里的 `*.test.ts` 会被静默忽略。

```bash
./bin/oj test -c config.yaml -d src                       # human 摘要
./bin/oj test -c config.yaml -d src --format junit --output l1.xml # CI 报告
```

| 旗标 | 说明 |
|---|---|
| `-c/--config` | 配置文件（v0.1.57 起可省：CWD 逐级向上 → `$HOME/.oj/config.yaml` 搜索，未找到用内置默认） |
| `-b/--base` | API 基础前缀覆盖（server：`--api-path` 折叠挂载的 prefix，默认 `/v1/api`，裸 `-b` 报错；openapi/test：覆盖路由前缀） |
| `-d/--dir` | 源码目录 `src` 或产物 `dist`（默认自动判定） |
| `--module-root` | 源码树根（v0.1.85）：子树内递归发现模块（模块名取 manifest `name`）；与 `-d` 互斥。serve / build / openapi / test / migrate / exec / schema diff 同口径 |
| `-t/--tests` | 测试目录，相对 config 目录（默认 `tests`） |
| `--format` | `human`（默认）/ `tap` / `junit` / `json` |
| `--output` | 报告落盘文件；省略打到 stdout（机器格式 stdout 纯净） |
| `--db` | 测试库（v0.1.20）：缺省取 config 的 `db.test`（未声明则 WARN + 用 `default`）。字面 `default` 的库调用改指向该库，建表/seed/fixtures 一并跟随；未声明即报错 |
| `--redis` | 选中 `config.redis.<profile>` 为默认源（v0.1.34）；未声明即 fail-fast（不回落 default） |
| `--blob` | 选中 `config.blob.backends.<profile>` 为默认源（v0.1.34）；未声明即 fail-fast |
| `--es` | 选中 `config.es.<profile>` 为默认源（v0.1.34）；未声明即 fail-fast |
| `--broker` | 选中 `config.broker.<profile>` 为默认源（v0.1.34）；未声明即 fail-fast |
| `--kafka` | 选中 `config.kafkas.<profile>` 为默认源（v0.1.34）；未声明即 fail-fast |
| `--rabbit` | 选中 `config.rabbits.<profile>` 为默认源（v0.1.34）；未声明即 fail-fast |
| `--anonymous` | 以匿名请求身份跑（v0.1.20）：等同生产 `tenant.anonymous_paths` 命中，便于测公开面 handler |

> `oj test --db` 与 `oj migrate --db` **同名不同义**：前者重定向「字面 `default` 的库调用」，
> 后者是整轮迁移的目标库（第 3 章「命令」）。
>
> `--redis/--blob/--es/--broker/--kafka/--rabbit`（v0.1.34）把 config 对应段里**命名 profile**
> 选为默认源，装配期别名为字面 `"default"`——JS 侧 `redis()` / `blob()` / `es()` / `bus()` /
> `kafka("default")` / `rabbit("default")` 无需改代码即指向选中源。给定 profile 不在 config 段中
> 直接 fail-fast（列出可用 profile），不静默回落 default。各段缺省回退字面 `default`。

退出码：**全部通过 = 0，任一失败 = 1**——可直接做 CI 门禁。

测试文件用注入的全局 `client` 与 `describe/it/expect`（类型见 `global.d.ts`）：

```ts
describe("user account", () => {
  it("lists accounts (auth + tenant)", async () => {
    const token = await client.login("demo", "demo1234", { "X-TENANT-ID": "default" });
    const r = await client.get("/user/account", {
      headers: { Authorization: "Bearer " + token, "X-TENANT-ID": "default" },
    });
    expect(r.status).toBe(200);
    const body = JSON.parse(r.body);   // 信封：{ code, msg, data }
    expect(body.code).toBe(0);
    expect(Array.isArray(body.data)).toBeTruthy();
  });
});
```

注入的全局 API：

| API | 说明 |
|---|---|
| `client.get/post/put/del/patch/head/options(path, opts?)` | 进程内派发；`opts = { headers?, body? }`，返回 `ClientResp { status, headers, body, upgrade }`；`path` 相对 base（如 `"/user/account"`） |
| `client.login(username, password, headers?)` | POST 业务路由 `/auth/login`（src/auth/）→ 返回 `access_token`（失败抛错；`headers` 透传，如租户头） |
| `client.ws(path)`（v0.1.16） | WS 帧测试面：`send(string\|Uint8Array)` / `next(ms?) → {binary,data}\|{closed:true}\|null` / `close()`；首次使用惰性起 127.0.0.1:0 本地服务（真实路由 + 帧循环）。**`send`/`next`/`close` 任一个都能建连**——`next()` 可单独读服务端主动推的首帧（connection 钩子 `ws.send` / bus 广播），不必先 `send`；文本帧 `data` 为 string（运行时无 `TextDecoder`，测试面自带 UTF-8 解码）。用例见 `tests/ws-bin.test.ts` |
| `describe(name, fn)` / `it(name, fn)` / `beforeEach(fn)` | vitest 风格子集 |
| `expect(actual)` | `.toBe / .toEqual / .toBeTruthy / .toBeFalsy / .toContain` |
| `finish()` | 标记会话结束 |

**两个必知约束（由 config 决定）**：

1. 多租户：config 启用 `tenant` 后，每个请求都必须带 `X-TENANT-ID` 头，否则 400。
2. 鉴权：config 启用 `auth` 后，除匿名路径外都要带 `Authorization: Bearer <token>`，否则 401。

> `beforeEach` 注册的是**单一全局钩子**，跨多个 `describe` 会被覆盖；多 describe 文件建议
> 在各 `it` 内联准备（如每个用例自己 `client.login`），避免互相干扰。

适用：API 端到端行为（路由/鉴权/租户/真实 DB/bus 广播/信封）与契约回归；
代价是启动开销，适合 CI 与关键链路守护。

### L2：vitest 纯 mock（`unit/` 独立 npm 包）

```bash
cd sample && npm run test:unit    # 统一入口（等价 cd unit && npm ci && npx vitest run）
cd sample && npm run typecheck    # 类型检查（src + tests + unit 共用一个 tsconfig；CI 门禁）
```

结构：`mocks/oj-globals.ts` 提供 `installGlobals(opts?)`——把 `db/json/http/bus/log`
换成可控桩，返回响应捕获 `{code,msg,data}`。`lastPublished()` 取 `bus.publish` 记录，
`lastSqlCalls()` 取 `db` 发出的 SQL（query/exec/构造器）与绑定参数，可据此断言 handler
走了哪个分支。`invoke.ts` 提供 `invoke(handler, method, opts?)`（装桩 → 调 handler →
flush 微任务 → 返回 `{ ...capture, published }`）；`*.spec.ts` 直接 import 真实
`../src/.../api` 的 handler。

```ts
import { describe, it, expect } from "vitest";
import account from "../src/user/account/api";
import { invoke } from "./invoke";
import { lastSqlCalls } from "./mocks/oj-globals";

describe("user/account (L2 分支 + SQL)", () => {
  it("post 缺 name → 400，且不落任何 SQL", async () => {
    const r = await invoke(account, "post", { body: { role: "admin" } });
    expect(r.code).toBe(400);
    expect(r.msg).toBe("name required");
    expect(lastSqlCalls()).toEqual([]);
  });
});
```

适用：handler **内部分支**与边界（入参校验分支、默认值回落、纯函数如
`requireRole`/`positiveId`/`lineLength` 的固定日期期望值）、「发出了什么 SQL」、
bus 事件**内容**，以及 TDD 快速回归；
局限：mock 不是真实后端，发现不了鉴权/租户/路由装配等集成层问题。

> **与 L1 分工（避免双写）**：契约类断言（字段结构、分页包装、状态码、camelCase）只放
> L1；分支类（输入 X 得 Y、边界、纯函数）只放 L2。判据见 `docs/modules/08-testing.md` §4。

### 选型与推荐组合

| 维度 | L1 `oj test` | L2 vitest |
|---|---|---|
| 运行时 | 真实 deno_core(v8) + axum | Node + vitest（无 v8） |
| 后端 | 真实 DB/KV/bus | mock 桩 |
| 速度 | 较慢（启动开销） | 极快 |
| 覆盖 | 路由/鉴权/租户/DB/总线 | handler 内部分支与纯函数 |
| 稳定性 | 受后端/配置影响 | 稳定、无副作用 |

**推荐组合：开发期 L2 快速验证逻辑，CI 用 L1 守护端到端契约；两层都绿才有信心发布。**

CI 已内置（`.github/workflows/plugin-matrix.yml` 的 `sample-tests` job，发版门禁另见
`release.yml` 的 `lint`）：`npm ci`（`unit/`）→ `npm run typecheck` →
`cargo run --release -p xtask -- build`（workspace 构建，产出 `bin/oj` + 全部第一方插件。
勿用 `cargo build -p oj`，那会按不同 feature 归一化重编 rusty_v8）→
`./bin/oj test -c config.yaml -d src --format junit` → `npx vitest run`。

依赖管理：L2 的 vitest 与 typescript（类型检查用）声明在 `unit/package.json` 的
`devDependencies`，与运行时依赖（如 `escape-goat`）隔离——被测物不携带测试工具；
统一入口在 `package.json`（`npm run test` = `typecheck` + `test:unit` + `test:api`）。

## 10. 配置 config.yaml

> 何时读我：起服务前定配置，或排查启动 fail-fast 时。

**`-c` 可选与搜索路径（v0.1.57）**：除 `secret keygen` 本就不需要配置外，所有子命令的
`-c/--config` 均可省略。省略时按序搜索：① CWD 逐级向上找 `config.yaml`（项目根或任意
上级目录有一份即可）；② `$HOME/.oj/config.yaml`（用户级兜底）。两处都没找到 → **不报错**，
用内置默认 Config 继续：`oj build` / `oj openapi` / `oj exec`（纯计算脚本）/ `oj info` /
纯静态 `oj serve`（`--api-path` + `--app-path` 俱足时）无需配置文件即可运行；需要后端的
命令（`migrate` / `test` / `schema diff` 等）会在用到具体后端时给出「未声明 default 库」
类错误。显式 `-c` 指向缺失文件仍是 fail-fast。stderr 会打出 `note: no config.yaml found …`
提示回落了默认值。全字段可省（均有默认），除证书两路径**必配**。
相对路径相对 **config 所在目录**（回落默认时相对 CWD）；命令行相对路径相对 CWD。

### mounts（v0.1.58）

顶层挂载表：**一行 = 一个绝对 URL 前缀 + 一个目录**（api/web 恰好其一；值空串报错）。
路由按前缀**最长命中、跨挂载不回落**（`/v2/typo` 只会命中 `/v2` 挂载的 404 JSON，
不会被 `/` web 挂载吞成 200）。旧 `server.api_prefix` / `app_path` / `app_prefix` /
`static_sites` / `app_spa_fallback` 已删除——config 里出现即报错并输出迁移 YAML
（见 user-manual §3.1）。

```yaml
mounts:
  - prefix: "/v1/api"     # api 挂载：/v1/api/<module>/...（目录相对 config 所在目录）
    api: "src"            #   dev/release 逐条目自动判定（目录含 manifests.yaml → release）
  - prefix: "/"           # web 挂载：静态服务，仅 GET/HEAD（其余方法 405）
    web: "public"
    spa: true             # SPA 深链回落（默认 false；显式开启）
    headers: { X-Frame-Options: "DENY" }   # 挂载级响应头，覆盖全局同名（框架头永远优先）
  - prefix: "/app1"       # 同前缀 api+web 配对合法（api 优先；配对 web 不开 spa 回落）
    web: "app1-dist"
  - prefix: "/app1/api"   # 嵌套 api 挂载：最长前缀命中使其路由优先于 /app1 的 web
    api: "./app1/api"
```

| 规则 | 说明 |
|---|---|
| api 挂载 | 服务该目录的模块路由；目录缺失启动报错。内建 `/health`、`/plugins`、`/blob/{key}` 跟各自 api 挂载前缀走（与既往部署零 URL 变化） |
| web 挂载 | 前缀根 → `index.html`；穿越段（含 `%2F`）404；无 Range；**仅 GET/HEAD**（其余方法 405）。v0.1.116 起：非 HTML 资产带强 ETag（可 304）、HTML 带 meta 注入；压缩与两档制缓存策略默认开（`server.static:` 子段，见配置参考）——未哈希资产默认 `no-cache` 恒校验，要长缓存用 `mounts[].headers` 显式配 |
| `spa: true` | 静态未命中 + 无扩展名 + `Accept` 含 `text/html`/`*/*`/缺失 → 送**本挂载根** `index.html`。默认 false（静默把 404 变 200 会掩盖错配）；要求同前缀无 api 挂载（嵌套 api 挂载经最长前缀命中本来就吞不掉） |
| 同前缀重复 | 同类（api×api / web×web）报错；一条 api + 一条 web 合法（配对，api 优先） |
| 根 `/` | 允许：api 挂载路由 `/<module>`；web 挂载全路径兜底 |
| CLI 折叠 | `--api-path d [-b B]` → upsert `{prefix: B(默认 /v1/api), api: d}`（裸 `-b` 报错）；`--app-path d` → upsert `{prefix: "/", web: d}`、`--app-path /p=d` → upsert 同前缀 web 条目（保留 headers/spa） |

#### 远程 dist 挂载（v0.1.77）

`api` 字段除了本地目录，还可以是 `http(s)://` URL：装配期按 URL 拉取「dist 根 tarball」
（产物根须含 `manifests.yaml`，否则视为非法 dist 根拒启），解压到**内容寻址缓存**
`<cache>/<sha256>/`（`cache` 缺省 `<config_dir>/.oj-cache`），以 release 语义服务。

```yaml
mounts:
  - prefix: '/remote'
    api: 'https://cdn.example.com/app/dist.tgz'   # 远程 dist 根 tarball
    sha256: 'a1b2c3d4e5f6...64hex'                 # 完整性锚（必填，64 hex）
    cache: '.oj-cache'                              # 可选，相对 config 目录；绝对路径原样用
```

- **完整性锚 = 声明 `sha256`**：下载内容 sha256 与声明不符即拒启（防篡改 / CDN 漂移 /
  缓存投毒）；缺 `sha256` 或 scheme 非 http/https → 装配期 fail-fast。
- **解压 fail-fast**：逐条目拒绝 tar-slip（路径逃逸 `/` 父目录 / 盘符前缀）、符号链接 /
  硬链接 / 字符·块·FIFO 特殊文件、pax·gnu 扩展元数据；并对下载量（512 MiB）/ 解压总量
  （4 GiB）/ 条目数（10 万）/ 单条目（1 GiB）设上限防炸弹。命中缓存按 sha256 复用，
  损坏自动重拉；同 URL 物化按 sha256 互斥串行化。
- **`--api-path` 不接受 URL**：远程挂载的 sha256 上下文只在 config 声明期存在，CLI 折叠期
  无此上下文，故 `oj serve --api-path <url>` 直接报错并引导改走 config 的 `mounts[].api`。


### server

| 字段 | 默认 | 说明 |
|---|---|---|
| `host` | `"localhost"` | 监听地址 |
| `port` | `9778` | 监听端口；<1024 属特权端口（需 root），不要配成 `778` 之类 |
| `timeout` | `"30s"` | 单请求执行超时（超时熔断 → 408）；单位支持 `s/sec/secs/ms/m/min/h/d`。路由级覆盖见 `route_timeouts` |
| `route_timeouts` | `[]` | （v0.1.30）路由级超时覆盖：`[{pattern: "/v1/api/convert/**", timeout: "5m"}]`；pattern 段语义同匿名路径（字面 / `*` 一段 / `**` 跨段），按声明序首个命中，匹配**含 base 全路径**；超时语义同全局（408）。pattern 空/时长非法 → 启动 fail-fast。（v0.1.102）装配期校验 fail-fast：pattern **匹配不到任何已注册路由** → 拒启动并点名（保留路径 `/health`、`/plugins` 与 WS 挂载不经此机制、不受约束）；pattern 含 `{param}` 段 → 拒（匹配的是真实请求路径，请用 `*`/`**`）；热更后悬空同样拒绝该次 reload。**粒度**：看门狗 25ms 轮询，短于 ~25ms 的 timeout 不保证精确（验收探针 ≥100ms）。**边界**：管得住 JS 忙循环；已下推到数据库的慢语句**跑完后**才回 408——慢 SQL 护栏须等语句级真取消（上游 REQ-05） |
| `pool_size` | `4` | JS 执行线程数 = 并行请求上限 |
| `dispatch_pool_size` | 无（= `pool_size`） | （v0.1.131）`bridge.call` 内部分发池线程数：进程内 dispatch 的目标 handler 在该独立池上执行，不占公共槽；显式配置时最小生效 1 |
| `max_upload_bytes` | `10485760`（10MB） | handler 面（multipart 进 `http.file`）上传体积上限；超限 413。axum 层对非 blob 路径再乘 2 做硬顶（双闸，见第 13 章）。**不经 handler 的直传不受它管**——见 `blob_upload_max_bytes` |
| `blob_upload_max_bytes` | `1073741824`（1 GiB） | （v0.1.30）直传路由 `PUT {base}/blob/{key}` 的体积上限（过鉴权守卫、不经 JsActor/30s）；超限 413 信封 |
| `response_headers` | `{}` | （v0.1.30）全局自定义响应头 `{name: value}`，施加动态信封/静态站点/blob 响应面；**框架自有头永远优先**（只补缺，Content-Type/Location 等不可覆盖）；默认空 = 行为不变 |
| `html_meta` | 无 | （v0.1.20）**构建期** per-route meta 目录名（相对各 web 挂载根）：送 HTML 前读 `<挂载根>/<dir>/<path>.json`，把 `title`/`description`/`canonical`/`og:*`/`twitter:*` 注入 `<head>`（值 HTML 转义、**不注入脚本**；目录自身不可公开访问）。只覆盖构建期已知路由 |
| `html_meta_handler` | 无 | （v0.1.25）**动态** meta 源 = 业务 handler 的路由路径，见下「静态站点与 per-route meta」。静态 JSON 打底、动态按 key 覆盖；装配期校验它必须命中一个 **GET** 路由（拼错启动即报错） |
| `html_cache_control` | 无 | （v0.1.25）HTML 响应的 `Cache-Control`（**只管 HTML**，js/css/图片不受影响）。动态 handler 返回的 `cache_control` 优先；两项都没有 = 不加头 |
| `content_security_policy` | 无 | （v0.1.148，REQ-G）站点级 CSP meta 改写：`{connect_src_append: ["https://s3.example.com"], upgrade_insecure_requests: false}`——送 HTML 时就地改既有 `<meta http-equiv="Content-Security-Policy">`（connect-src 追加去重、uir 按显式布尔增删，其余指令原样保留）；页面无 CSP meta 且需追加源时注入一条**只含 connect-src** 的新 meta（不发明 default-src）。未配置 = 零行为变化。用途：放行预签名直传 URL 的源，绕开 CSP connect-src 拦截 |
| `static` | 全默认 | （v0.1.116）静态层压缩与默认缓存策略子段，七键：`compression: true`（false = 不协商不压缩，连 Vary 也不加，逐字节同 v0.1.115）/ `compress_min_length: 1024` / `compress_types: []`（缺省=内置集 html/htm/css/js/mjs/json/map/txt/md/svg/xml/yaml/yml/woff/ttf；给出=全量替换）/ `brotli_quality: 5`（1..=11 越界启动报错）/ `gzip_level: 6`（1..=9）/ `compress_cache_dir`（未配置=`<config_dir>/compress-cache`；显式 `""`=纯内存直压；相对→相对 config 目录；**目录是派生数据可整删**；v0.1.119 起缓存文件按 `<键前 2 hex>/` 子目录分层落盘，旧版平铺文件启动时自动迁入子目录，语义不变）/ `web_cache_policy: auto`（`auto`=两档制：文件名哈希段→`immutable` 一年、**其余一律 `no-cache` 恒校验**；`none`=不加任何 Cache-Control）。图片/pdf/woff2 硬排除即列 `compress_types` 也不压。压缩协商 br>gzip、压缩产物落盘缓存 + single-flight 并发钳、可压资源恒带 `Vary: Accept-Encoding`（identity 变体亦带）、ETag 弱化 `W/` + 弱比较 304。默认行为变更见 CHANGELOG v0.1.116 |
| `logs_dir` | 无（= config 目录下 `./logs`） | 日志目录（终端输出完整镜像落盘；每次启动新建文件 `server-<启动秒>_<pid>.log`，按 `logs_max_m` 滚动、保留 `logs_keep_files` 个）；不存在自动创建 |
| `logs_max_m` | `100` | 单个日志文件大小上限（单位 M；**<100 按 100 生效**），超过滚动为 `base.1.log` 依次后移 |
| `logs_keep_files` | `10` | 日志文件保留个数（含活动文件，超出删除；最小生效值 2） |
| `console_log` | `false` | 终端输出开关。**默认 false = 只落盘**，终端保持干净（stdout 与 stderr 一起静默，因为 tracing 控制台层写的是 stderr）。`true` = 额外回写终端；CLI `--console-log` 亦可打开（与配置取「或」）。**非 unix 平台无落盘，此时强制保留终端输出并告警**。启动失败的最终退出原因无论开关都直写终端（`echo_terminal`，原始 stderr fd 副本） |
| `public_key_path` | **必配** | 证书校验公钥（SPKI PEM；仅验签，私钥不落服务器） |
| `certificate_path` | **必配** | JWS 证书（`Base64URL(Header).Payload.Signature`，RS256） |
| `grace_days` | `30` | 证书过期后宽限天数（缩窄可加速告警） |
| `migrate_on_start` | `auto`（dev）/ `verify`（release） | 迁移门禁：auto 启动即应用；verify 账本落后拒启（M004，先 `oj migrate`）；`off` 迁移完全归运维 |
| `ownership_guard` | `"warn"` | 表归属守卫：`warn` 跨模块表访问仅告警；`deny` 未声明 deps 拒绝执行（500 附修复指引） |
| `reload_api` | `false` | （v1 配置热更新）开启后 `oj serve` 走「永生 listener + 外层单一 fallback」形态：监听 `POST {base}/_system/config` 触发热更、`GET {base}/_system/config` 看当前代际、`GET {base}/_system/health` 看健康 + 代际。详见下「配置热更新（reload_api）」。关闭则维持原 `serve_graceful` 行为（零变化） |
| `mcp` | 无（= 不挂） | （v0.1.110）`{base}/mcp` streamable HTTP MCP 端点：`{enabled: bool, modules?: string[], allow_anonymous?: bool}`。`enabled && 无 auth 插件 && !allow_anonymous` → 启动 fail-fast；`modules` 为模块 tag 白名单，fail-closed（无交集 = 空 catalog）；详见 §14 |
| `rpc` | `{enabled: false}` | （v0.1.110）`{base}/rpc` 裸 JSON-RPC 2.0 端点：`{enabled: bool, allow_anonymous?: bool}`（与 mcp 同口径 auth fail-fast），method = operationId；详见 §14 |

#### 配置热更新（reload_api）

`server.reload_api: true` 时，`oj serve` 启动「热更新服务形态」：监听 socket 永生（不被热更/优雅停机外的信号关闭），所有请求经一层**外层 fallback** 分流——`_system` 相关路径由平台处理，其余原样 `oneshot` 转发给「当前内层 Router」（由 `watch` 通道持有，热更时整体替换）。热更**零停机**：旧内层 Router 随在途请求完成自然 drain，新请求命中新 Router。

> **保留路径**：`_system` 是平台保留前缀，业务模块勿占用；`{base}/_system/config`（`GET`/`POST`）与 `{base}/_system/health` 由外层 fallback 直接响应，不经业务路由，也不走证书过期门禁（运维换证窗口仍可探活）。

**触发**：`POST {base}/_system/config`（**空 body**，非空 body 一律 400，`?force=1` 不豁免），或特权模块在 JS 侧调 `server.reloadConfig(force?)`（同一 executor 实例与同一把串行锁，见「server」一节）。**`?force=1`（v0.1.123）**：query 取 `force=1`/`force=true`（值不区分大小写，键名精确匹配；其余值 `force=0`/`force=yes` 等视同未强制；裸旗 `?force`——query 中只有键没有 `=`——同样视同未强制，v0.1.124 收紧：未记载的输入绝不触发特权强制）——跳过幂等闸门强制换代。服务端重新 `load_cfg` → `fold_cli_mounts` 重放 CLI 覆盖 → 证书/公钥路径重放 → `admission_gate`，再与当前代做幂等/段 diff：

- **幂等**：归一后落盘文件 sha256 **与 manifests 锁（`dist/manifests.yaml`，release 树）双双未变** → 返回 `{"code":0,"msg":"unchanged","generation":<n>}`，不装配、不 swap。（v0.1.122 起锁纳入变化检测：只改锁不改 config 也会触发装配——装/卸模块免重启的检测面。）`unchanged` 的语义是「**活代已与盘上一致**」（闸门状态只在 commit 成功时更新）——调用方（如安装器）应把它当**幂等成功**处理，要强制重装配用 `?force=1`，不要改 config 凑 diff。force 不改变闸门基线。
- **段 diff 三清单**（每次成功 swap 返回）：
  - `restart_pending`：后端段（`db`/`redis`/`blob`/`es`/`broker`/`smtp`/`ldap`/`kafkas`/`rabbits`/`plugins`/`plugins_dir`/`secrets`）、**特权面段（`platform`/`fs`）**、**冻结段（`vars`/`oidc`/`db_query`/`db_trace`/`ws`，v0.1.122 起）**与**装配期冻结段（`db_access`/`db_client`/`db_session`/`audit`/`mgmt`/`predict`/`vector`/`work`/`chrome`——网关与 `WorkerManager`/`ChromeManager` 进程级单例均装配期冻结，热改须重启生效，不再假 `applied`）**——已验证合法，但本代沿用旧连接池/旧插件后端/旧授权面/旧装配期常量，**重启后生效**。特权面段不热生效是安全语义：特权模块不能热改自己的 API/exec/fs 白名单（防自提权）；冻结段不热生效是「装配期冻结」红线（**v0.1.122 行为修正**：旧版把 `vars` 等静默误标进 `applied`，实际并未热生效——现如实归入 `restart_pending`）。
  - **`auth` 段键粒度（v0.1.146）**：`auth.anonymous_paths` 自 v0.1.122 起随换代即时生效（宿主前置管线随影子装配 per-App 重建）——**仅 anonymous_paths 变化归 `applied`**（市场首装给新模块接线匿名端点不再产生无谓的重启要求）；`jwt_secret`/`signing_method`/token 时长/`cookie` 走 oj-auth 插件 init 期冻结 cfg（热更复用 Backend 不重 init），**任一冻结键变化仍整段报 `restart_pending`**（含混合变化，fail-closed 一次性重启生效）。剥离 anon 后剩余为空 mapping 视同段缺席（缺席 = 全缺省，不算冻结键变化）。
  - `kept_listener`：`server` 段（port/host/证书路径）——listener 永生，本代沿旧，改了也**下个进程**才生效。
  - `applied`：其余段（`mounts`/`tenant`/`tasks`）——本代即生效；v0.1.122 起追加 **manifests 锁 diff 条目**（见下「热装配」）。

成功响应：`{"code":0,"data":{"generation":<n>,"applied":[...],"restart_pending":[...],"kept_listener":[...]}}`。

**热装配（v0.1.122，release 锁装/卸免重启）**：release 树（`oj build` 产 `dist/` + `manifests.yaml` 锁）运行中，部署方改锁（装/卸/升级模块的版本目录 + `manifests.yaml` 条目，即 ojm 安装器的落盘动作）后 `POST reload` 即生效，**无需重启**：

- **`applied` 模块条目契约**：`+<name>@<ver>`（安装/升级后新版本上线）、`-<name>@<ver>`（卸载）；按模块名排序；**升级 = `-旧@v` + `+新@v` 成对出现**。段 diff 条目与模块条目同列一数组。
- **空锁 = 卸载全部**：reload 路径放行空 `manifests.yaml`（合法空装配，模块路由全 404、health 仍 200）；**冷启动空锁仍 fail-fast**（忘跑 `oj build` 的报错不变）。
- **抢注拦截**：`platform.modules` 名单内的模块名**不可热装**——新代新增的特权名（旧代没有）→ reload 返回 **400 点名**：`platform module '<name>' must not be hot-installed (deploy it in a platform-controlled directory under platform.root, then restart)`。特权模块只能由部署方放入 `platform.root` 后重启；失败零副作用（代际不动、路由不上树）。
- **换代原子性**：registry/modules 白名单每请求钉住单一快照（卸载模块的在途请求按旧代语义 drain，不混代）；cron 任务跨换代**仍触发且恰一次**（换代闸：新代任务池 hold 到旧代收场统一放闸）。
- **可观测**：`GET {base}/_system/config` 新增 **`modules`** 键——当前生效代挂载模块清单（`["a@0.1.0","b@1.0.0"]` 按名排序）；`ojInfo()` / `oj info` 的 `build` 段新增 **`capabilities`**：`reload.assemble_modules`（锁热装配）、`reload.anon_per_reload`（匿名清单随换代生效）、`reload.cron_survives`（cron 换代存活）——客户端按位探测再依赖。

**supervisor 形态换代语义（v0.2.8）**：`oj serve` 以 supervisor/worker 形态运行时（默认；`OJ_SUPERVISOR=off` 回退单进程热更形态），reload 触发由 worker 经控制通道转发 supervisor 执行 **N+1 滚动换代**——起新一代 worker 继承同一监听 socket → Ready → 排空旧 worker（零停机，存活 worker ≤ N+1，调用方槽先答完本次响应再排空；换代最坏时长 ≈ N×(装配 Ready + `drain_timeout`)）。与单进程形态的差异与对齐点：

- **manifests 锁 diff 并入换代判定**：装/卸/升级模块（只改 `dist/manifests.yaml` 与版本目录，config 未动）在 supervisor 形态同样判 changed——`applied` 含 `±name@ver`（升级 = `-旧@v` + `+新@v` 成对），**非 force reload 亦生效**（v0.2.7 及此前 supervisor 形态锁 diff 缺席、装模块误报 `unchanged` 须手动重启——已修复）。
- **`?force=1` = 「重启业务子进程」接口**：config 与锁双双未变也恒执行物理换代（新 worker 从盘上 manifests 重新装配；YAML supervisor 模式此前 force 零变更只推代际号不换代——现与 DSN/单进程对齐）。装完模块调一次即生效，无需手动重启。
- **锁快照口径**：URL api 挂载**不进锁快照**（resolve 需 materialize 整包下载/re-hash，不得进换代临界区；URL 内容重发布且 config 未变不自动检测，需显式 force）；dev(TS) 挂载不进锁快照（TS 按 mtime 逐请求失效 + notify 热重载，本不需换代）。
- **失败两腿**：`manifests.yaml` 解析失败/类型错 → **预检 400**、不换代、旧代码续服务；锁可解析但模块树不完整（版本目录缺 `manifest.yaml`/`routes.js`）→ 换代启动、新 worker 装配失败 → 3 次重试 → **整代回滚 500**、旧 worker 恢复、旧代码续服务。调用方契约：**文件全部落盘后再调 reload**（安装中途触发会命中失败腿）。
- **差异登记**：supervisor 形态 `GET _system/config` 无单进程形态的 `modules` 键（代际与 worker 清单看 `workers[]`）；`restart_pending` 段（`db`/`plugins` 等）在 supervisor 形态随滚动换代由新 worker 重建生效——报告语义不变，兑现方式由「重启进程」变为「滚动换代」。staged CAS 段随 reload/force 连带提交（既有契约，显性化）。
- **崩溃补员的基线漂移（无害，自愈）**：worker 崩溃补员直接按盘上 manifests 重装配、**不刷新换代基线**——补员可能把新模块代码带上线而基线仍旧；下一次非 force reload 会把已在跑的模块**再报一遍 `±name@ver` 并多滚一代**（无害；该次 reload 成功后基线同步，force reload 亦兜底）。运维读到「重复 applied 条目」先查最近是否发生过 worker 崩溃，不必怀疑安装器。

**守卫**：`server.reload_api` 开启后 `_system/config` 受保护——`auth:` 配置了 → 需 Bearer 验签（401 详情在响应体）；未配 `auth:` → 仅**回环地址**（loopback）可调，非回环 403（响应体 `"reload_api requires loopback or auth"`）。`GET` 同样受此守卫。**v0.2.2 收紧**：写/触发端点（PUT/DELETE/POST 全部形态）在验签之上还要求 payload `roles` 含 `superadmin`（普通用户 403，文案带 roles 自诊）——此前仅 POST 触发不设 superadmin 门禁；读端点（GET）维持验签即可。远程调度器若以服务令牌 POST 触发热更，令牌须携 `roles:["superadmin"]`。

**并发**：同一时刻只允许一个热更（HTTP POST 与 JS `server.reloadConfig()` 共享同一把串行锁）；第二个并发触发在拿不到锁时返回 **409 `reload in progress`**（JS 侧抛 `server.reloadConfig: reload in progress (busy)`）。

#### v0.2.0：DSN 表配置 + CRUD（`--config` 指向 DB DSN 时）

`-c` 指向 DB DSN（`mysql://`/`postgres://`/`sqlite://…`）时配置存 `_oj_config` 表，
`oj serve` 以 supervisor/worker 形态启动（默认；Windows 恒单 worker——nginx 策略），
`_system/config` 升级为完整 CRUD：

| 动词 | 语义 | 成功 | 失败 |
|---|---|---|---|
| `GET` | 脱敏 `doc` + 元数据（`sha256`/`apply_status`/`generation`/`workers[]`/`leader_status`）。**v0.2.3 元数据读门禁**：`workers[]`（含 pid）/`leader_status` 与 `platform` 段（`doc.platform` 与暂存态 `pending.platform`）仅 `superadmin` 可见——普通认证用户**字段省略**（`doc`（脱敏）/ `pending`（脱敏）/ `sha256`/`generation` 保留，只读视图不受影响） | 200 | 匿名 401（即使命中 `anonymous_paths`）；非回环且无 `auth:` 403 |
| `PUT` | `{"patch": {段: 值\|null}}` 或整份**脱敏 doc 回写**（`******` 占位按 masked 路径自动还原为库存原值） | 200（同步换代完成）/ `202` + `rollout_id`（`?wait=0` 仅暂存） | 匿名 401；无 `superadmin` 角色 403；YAML 模式恒 409；body 非 doc/patch 400 |
| `DELETE ?section=<名>` | 段置空墓碑（等同 patch 值 `null`） | 200 | `auth`/`db`/`server` 保护段缺 `&confirm=reset-<名>` → 400 |
| `POST ?revert=1` | 清除未提交暂存 | 200 | — |
| `POST ?rollback=1` | 回滚到上一代 doc（supervisor 内存） | 200（换代执行） | 无上一代 409 |
| `POST`（空 body） | v1 触发语义；DSN 模式下合并已暂存段一并换代（**v0.2.2 起进 superadmin 门禁**——触发与写入同权，防止普通用户使暂存段生效/强制换代） | 200 `{unchanged/applied/restart_pending/kept_listener/generation}` | 匿名 401；无 `superadmin` 角色 403；非回环且无 `auth:` 403；body 非空 400 |
| `GET /audit?limit=N`（v0.2.3） | **服务端配置审计流水**（`_oj_config_audit` 表，行新→旧）：`{id,ts,actor,action,sections,generation,sha256_before,sha256_after,patch}`；`action` ∈ `put`/`delete`/`stage`/`revert`/`rollback`/`reload`/`import`；`patch` 落库前过统一脱敏（审计表无明文密钥）；`sha256` 与 GET 同口径（脱敏 sha），可互相对账 | 200 `{code:0,data:[行…]}` | 非 `superadmin` 403（与写门禁同源）；YAML 模式 409 |

**服务端审计（v0.2.3）**：全部写动词（PUT/DELETE/`?wait=0` 暂存/revert/rollback/POST 触发）
成功后由 supervisor 落一行审计，操作者 `actor` 取 JWT `sub`（`<verb>:<sub>`；回环豁免记
`loopback`；POST 触发与 JS `server.reloadConfig` 走同一 `reload` 路径，记 `reload_api`，
其 `sections` 为本次 `applied` 清单）——**CLI（`oj config init` 导入记 `import` 行）、
curl 直调不再绕过留痕**；`oj config export` 只读不记。仅 **SQL 直写** `_oj_config` 表无法
审计（绕开了 oj，属部署纪律）。rollback 先清在途 staged 账再写表回滚（表/内存同步、不
撒谎 200），且 `previous_doc` 轮转以支持连续回滚。页面侧 `system/config-audit` 保留为
老站点兼容层，服务端端点可用时优先。

**写门禁**：`auth:` 已配 → 必须验签通过且 `roles` 含 `superadmin`（匿名 401、普通用户
403，先于任何写副作用）；未配 `auth:` → 仅回环可写（运维自举）。**角色契约（v0.2.2 显性化）**：
判权读的是 **JWT payload 顶层的 `roles` 数组**——签发方必须经 `jwt.sign` 的 `roles`
一等参数携带角色（如 `jwt.sign({sub, roles:["superadmin"]})`）；按「roles 走 DB/资料接口、
不进 payload」口径签发的生态方将**恒 403**，且 403 文案自带自诊线索：
`role superadmin required (token payload roles=[...], expected ["superadmin"] in JWT payload; sign via jwt.sign roles)`。
（角色撤销即时性 = access token TTL；更细的动态判权请在业务 handler 内自行查库。）
**特权面段语义（v0.2.3 起分化）**：`platform` 已转为**表管理段**——superadmin 可经
`PUT {base}/_system/config` 在线维护特权面拓扑（modules/root/trusted_paths/exec），修改
**随滚动换代生效**（非 superadmin 的 GET 摘除 `doc.platform`/`pending.platform`，坏段由
装配期形状校验 + reload 3 连败自动回滚兜底）；`fs` 仍为 LOCAL_ONLY 本机禁改段——YAML
修改只报 `restart_pending` 且**不随换代生效**，supervisor 重启后才生效。YAML 热更模式下
`platform` 变更仍按受保护特权段对待（不随换代生效），表配置修改走 DSN 表管理路径生效。
`oj config init --dsn <DSN> [--from config.yaml] [--dry-run]` 离线初始化配置表
（无 `--from` 用内置最小配置，无需额外文件）；`oj config export --dsn <DSN>
[--include-pending] [-o file]` 导出。

**代际与可观测**：`GET {base}/_system/config` 返回 `{config_path, sha256, loaded_at, generation, modules}`（`modules` v0.1.122 起；`loaded_at` 为数值 epoch 秒，v0.1.127 起由字符串改为数值——按字符串解析该字段的消费方需适配；YAML 模式摘要；**DSN 模式**则返回 `{doc, pending, sha256, apply_status, generation, dsn_mode, …}`，`workers[]`/`leader_status`/`platform` 仅 superadmin——见上表 v0.2.3 门禁；**`platform`（表管理段）**：`doc.platform` 逐字段展示/可写（superadmin PUT 维护特权面拓扑，非 superadmin 的 `doc` 与暂存态 `pending` 内该段省略；upgrade 站点由 supervisor 启动期自本机 config.yaml 播种基线，表值优先；写表失败只打 error 日志且不把表里没有的段塞进运行时 doc））；`GET {base}/_system/health` 返回 `{status:"OK", generation, config_path, cfg_sha256, loaded_at, config_age_secs, uptime_secs, pid, cpus, modules}`（诊断字段：进程/运行时信息 + 热更代际指纹，均为低敏无凭据；首次启动 `cfg_sha256` 为空，首次热更后填入；旧路径 `{base}/health` 仍可用，但会告警建议改用 `_system/health`）。**v0.2.3 `config_path` 打码**：`-c` 为 DB DSN 时，`config_path` 恒为 `scheme://user:******@host/…` 形态（health 端点匿名可访问，绝不回显明文口令；YAML 路径原样）。

**限制（v1 边界）**：
- 热更**复用首代已建立的连接池与插件后端**——不重建后端、不二次 `init` 插件、迁移强制 `verify`-only（dev 默认 `auto` 会打生产库，故热更路径强制 `verify`）、不重放 seed。需要新后端/新迁移的改动请走 `restart_pending` 提示并**重启进程**。
- 触发源是**落盘配置文件**：进程生命周期内 CLI 覆盖（`--api-path`/`--cert-path`）不变，故以文件内容为热更真触发源。改文件 → `POST` 即生效。
- 装配失败（如 `admission_gate` 不通过、新模块编译错、热装特权名抢注）→ `POST` 返回 400 + 原因，**旧代继续服务**（失败不破坏在跑实例，代际不动）；任务池交接为先建新池 fail-fast（cron driver 拉起失败同样中止，不静默无 cron）、再停旧池，新池建不起来则旧池仍跑（回滚完整）；旧池 **10s** 内停不下来 / join 失败 → 500 `old task pool did not stop within 10s — reload aborted`，已闭门装配的新代任务**就地收场**（置位换代 flag + 停池 join，不泄漏空转线程），代际不动。

| `reload_api` | `false` | （v1 配置热更新）开启后 `oj serve` 走「永生 listener + 外层单一 fallback」形态：监听 `POST {base}/_system/config` 触发热更、`GET {base}/_system/config` 看当前代际、`GET {base}/_system/health` 看健康 + 代际。详见下「配置热更新（reload_api）」。关闭则维持原 `serve_graceful` 行为（零变化） |

### 静态站点与 per-route meta（SEO / IM 预览）

静态托管只做三件事：按目录镜像发文件（含 SPA 壳）、可选深链回落、可选按路由注入 `<head>`。
**平台不引入 SSR 运行时**——注入的是「壳 + 一个 JSON 键值表」，不是服务端渲染的页面。

> **多 web 挂载（v0.1.58）**：`mounts:` 配多个 web 挂载后，下文的「站点根」均按
> **命中挂载**理解——meta JSON 目录、SPA 回落的 `index.html` 都读命中挂载自己的根；
> 命中挂载内未命中**不跨挂载**回落。最长前缀命中（`/docs/api/x` 胜过 `/` 挂载），
> `http.query.path` 是已剥**命中挂载前缀**的站内路径。

> **注入是「替换」不是「追加」**：浏览器与爬虫只认**第一个** `<title>` / 同名 `<meta>`，
> 所以注入前会先把 head 里**同名**的既有标签摘掉（`<title>`、`description`、`canonical`、
> `og:*`、`twitter:*`），再放新标签。壳里写死 `<title>App</title>` 也能被接管——不必改前端
> 产物。`<script>`/`<style>` 的内容当不透明文本整段跳过（里面的 `<title>` 字符串不会被误摘）。
> 只在 `</head>` 之前动刀，head 之外原样。

两级 meta 源，可同时开、按 key 合并（静态打底、**动态覆盖**）：

| 源 | 配置 | 适用 |
|---|---|---|
| 构建期 JSON | `html_meta: "__meta"` → `<挂载根>/__meta/<path>.json` | 路由清单固定（首页、栏目页） |
| 运行期 handler | `html_meta_handler: "/v1/api/html-meta"` | **按数据**（issue 标题、分享页正文、公开页 OG） |

> 只想给壳挂缓存头、**不做注入**也行：单配 `html_cache_control` 即生效（三键彼此独立）。

动态 handler 的约定：

- 送静态 HTML 前**内部派发**它（HTTP 动词恒 GET，JS 方法名 `get`）；
- **`http.query.path` 是已剥命中 web 挂载前缀的站内路径**（挂载 `prefix: "/site"` 时
  `/site/issues/7` → `/issues/7`；SPA 回落的深链接即它本身），仍 percent-encoded，
  需要明文自己 `decodeURIComponent`；
- 返回对象（或标准信封 `json.ok({...})` 的 `data`）里的键与 `html_meta` **同一白名单**：
  `title` / `description` / `canonical` / `og:*` / `twitter:*`（`og:*` 出 `property`，其余出
  `name`；值一律 HTML 转义、**不注入脚本**）；未列出的键被忽略；
- 保留键 **`cache_control`**：字符串，作为本响应的 `Cache-Control`（优先级最高），不进 `<head>`；
  类型写错只丢这个键（WARN），其余 meta 照常注入；
- **恒以匿名身份运行**：不经前置守卫（页面请求带不了 `Authorization`，走守卫等于恒 401），
  **租户头/请求头/请求体一律不传递**（`http.tenantId` 恒 `null`）。这不是省事，是安全边界：
  页面请求的头由客户端决定。若透传 `X-Tenant`，① `sql_guard: deny` 下构造器会把**攻击者指定的
  租户**当过滤条件；② `db.asTenant` 的门禁要求 `tenant_id` 为空，透传会让它必抛。
  要按租户取数只有一条正路：**handler 从 URL 派生 id → `await db.asTenant(id)`**
  （需 `tenant.allow_as_tenant: true`）。
  该 handler **不需要**写进 `anonymous_paths`；它被外部直接访问时仍受守卫约束（要连外部访问
  也放开才需加）；
- **fail-open**：未命中 / 非 2xx / 超时 / 非 JSON / 信封 `code != 0` → 打 WARN 后按静态结果
  原样送出（注入面坏了不能让页面跟着坏）；装配期则 **fail-fast**（路径必须命中 GET 路由）。
- **预算与缓存**：每次送 HTML 都会派发一次（平台侧无缓存层），超时按 `server.timeout`
  （默认 30s）——页面请求会跟着等。让 handler 只做**轻查询**/读缓存，并用返回的 `cache_control`
  让中间层替你挡住重复请求；不确定就 `no-cache` 或 `private, max-age=…`。
  **meta 若随身份/租户而异，禁用 `public`**（共享 CDN 会把 A 的标题发给 B；本版已把
  「租户头」这条来源掐掉，但 URL 派生租户 + `public` 的组合仍要自己判断）。

> **部署形态提醒**：注入由 **oj 自己送静态文件时**生效。生产若由前置反代/CDN 直出 SPA
> （nginx `try_files` / Caddy `file_server` / 对象存储静态站），本能力不生效——要么让站点走
> oj 托管（web 挂载），要么在反代层做同样的注入。

```yaml
mounts:
  - prefix: "/"                 # web 挂载（原 server.app_path: dist）
    web: "dist"
    spa: true                   # 深链刷新不 404
server:
  html_meta: "__meta"             # 可选：构建期 JSON 打底
  html_meta_handler: "/v1/api/html-meta"   # 运行期数据驱动
  html_cache_control: "no-cache"  # 壳随路由而异，别让中间层盲缓存
```

```ts
// src/html-meta/api.ts —— 只做「读数据 → 出键值表」，不碰 HTML
export default {
  async get() {
    const path = decodeURIComponent(String(http.query.path ?? ""));
    const slug = path.replace(/^\/issues\//, "");
    if (!slug) {
      json.ok({ title: "App" });
      return;
    }
    const rows = await db.table("issues").select(["name"]).where({ field: "id", op: "eq", value: slug }).limit(1).all();
    const name = rows.length > 0 ? String(rows[0].name) : "Not found";
    json.ok({
      title: `${name} · App`,
      "og:title": name,
      "og:type": "article",
      cache_control: "public, max-age=60",
    });
  },
};
```

验收（爬虫视角，不执行 JS）：

```bash
curl -s -H 'Accept: text/html' http://127.0.0.1:9778/issues/abc | grep -i '<title>\|og:'
```

库级访问控制（`db_access:` 段）、动态数据源登记（`db_client:` 段）与跨请求事务会话
（`db_session:` 段）的完整说明已并入 `db-guide.md` §11.5 / §11.6 / §4.5（含运行期动态授权
`db.access` 与跨 isolate 失效 `db.epoch`）。

### redis

```yaml
redis:
  default: "redis://127.0.0.1:6379/1"
```

`default` **配置存在即真连**（启动 fail-fast：连不上直接报错退出，不静默退回内存），
需 oj-kv-redis 插件；未装插件 → 启动报 `no kv plugin loaded`。段缺失/全注释 →
进程内存 KV。真连后 `kv`/`redis` 全局与 auth 会话共享同一 Redis（多实例水平扩展的前提）。
仅 `default` 被使用，其余键 warn 忽略（warn 里的 URL **凭据段打 `***`**）。

URL 带密码时写成 `"ENC[…]"` 密文（v0.1.33，见「secrets —— 凭据密封」）。

### es

```yaml
es:
  endpoint: "http://127.0.0.1:9200"   # 块存在即启用；尾斜杠自动剪除
```

存在即启用 `es.search/index/del`，需 oj-es 插件；缺失时调用报 `es not configured`。
config 声明了 `es` 但无 es 插件 → 启动 fail fast。

### blob —— 对象存储

```yaml
blob:
  driver: "local"        # local | s3（s3 需 oj-blob-s3 插件）
  root: "uploads"        # local 专用：存储根（相对 config 目录绝对化，缺目录自动建，需写权限）
  # s3：endpoint / access_key / secret_key 可选，bucket / region 必填（缺失 fail-fast）
  # path_style: true     # MinIO/自建 S3 需 true（默认 virtual-hosted）
```

块存在即启用 `blob.*` 全局与 `{base}/blob/{key}` 下载路由。命名多后端：
`blob.backends.<name>` 各写一段（与平铺字段互斥，并存且平铺非默认 → 歧义报错），
JS 侧 `blob("name")` 取用。

### fs —— 本地文件系统

```yaml
fs:
  root: ./data     # jail 根（相对 config 目录绝对化；不存在/非目录 → 启动 fail-fast）
  readonly: false  # true = 写类 API 全拒（read 轴仍放行）
```

块存在即启用 `fs.*` 全局；缺省不启用（`fs.*` 抛 `NotCapable`，fail-closed）。

### platform —— 平台特权（v0.1.75，ojm 批次）

```yaml
platform:
  modules: ["ojm-installer"]      # 平台特权模块名单
  root: "./platform-modules"      # 受控挂载根（modules 非空时必配，须同时列为 mounts[].api 条目）
  trusted_paths: ["./config.yaml", "./dist"]   # 额外授权路径根（canonical，装配期 fail-fast）
  exec:                           # exec 授权（v0.1.75 生效；与 modules 相互独立，缺省 = 全 deny）
    ojm-installer:
      allow:                      # argv 模板：literal 逐字 + ${path:}/${raw:} 占位符（见 §6「exec」）
        - "tar -xzf ${path:archive} -C ${path:dest}"
        - "tar -tzf ${path:archive}"
      env: ["OJ_SECRET_KEY"]
```

**fail-closed**：不配 `platform:` 段 = 全部平台特权不可用（运行期裁决报
`NotCapable: platform not configured (config platform: section missing)`）。
段存在而某键缺省 = 该键为空名单（同样 deny）。

特权面（归属 = 请求级模块身份，URL/JS 侧不可伪造；tasks/WS 上下文无模块归属 →
特权恒不可用）：

| 键 | 语义 |
|---|---|
| `modules` | 平台特权模块名白名单。非名单模块报 `NotCapable: module 'x' is not platform-privileged` |
| `root` | 受控挂载根：特权模块的**唯一**正经部署目录（相对 config_dir 解析）。`modules` 非空时必配，且该目录必须同时列为 **`mounts[].api` 条目**——模块归属与路由只能来自挂载 discover。特权模块只能由部署方放入该目录 |
| `trusted_paths` | 额外授权路径根（相对 config_dir 解析；canonical 化，路径不存在 → 装配 fail-fast）。生效面 = 特权模块的 **fs 读写范围**（`fs.root ∪ trusted_paths`，见 §6 fs「平台特权 fs 扩展」；`fs:` 未配置时 fs 轴不生效，非特权模块行为不变）与 **exec `${path:}` 占位符的校验集合**（§6「exec」） |
| `exec` | **exec 全局授权**（v0.1.75 生效）：模块名 → `{ allow: [argv 模板], env: [透传环境变量白名单] }`。列出该模块 = 授权其 `exec.run`；**与 `modules` 相互独立**（只配一边拿不到另一边）。模板 literal token 逐字相等、`${path:NAME}`/`${raw:NAME}` 占位符恰吸一 token；模板语法错在调用期 fail-closed 点名。签名、语义与错误文案见 §6「exec」 |

装配期抢注/绊线防护（全部启动 fail-fast，不等第一个请求）：

- **抢注（anti-squatting）**：特权名出现在任何其他 api 挂载树 →
  `platform module 'x' must not come from an install tree (deploy it in a platform-controlled directory under platform.root)`——「安装名为 X 的 bundle = 继承 X 特权」被装配校验阻断。
- **受控根互斥**：`platform.root` 与其他 api 挂载树同径或互为父子 →
  `platform.root (…) must not overlap another api mount (…) — the anti-squatting tripwire would be silently disabled`（防部署方误把受控根指到市场安装树；父目录形态会让市场产物静默穿透绊线）。
- **root 未挂载**：`platform.root (…) must be mounted as an api mount to give platform modules routes and ownership`。
- **root 缺失**：`platform.modules is set but platform.root is missing — privileged modules need a controlled mount root`。
- **名单悬空**（root 下无此模块）：`platform module 'x' is not deployed under platform.root (dangling privilege: no module implementation)`。
- **trusted_paths 不存在**：`platform.trusted_paths canonicalize failed (…): …`。

### broker —— 事件总线（三种 kind）

```yaml
broker:
  kind: kafka                       # local（默认，进程内）/ kafka / rabbitmq
  brokers: ["127.0.0.1:9092"]       # kafka 必需；rabbitmq 可省（取 url，再取 brokers[0]）
  # group: "oj-bus"                 # kafka 消费组默认
  # topic_prefix: "oj-bus"          # kafka 物理 topic 前缀 / rabbitmq 交换名，默认 oj-bus
  # url: "amqp://…"                 # rabbitmq 用
```

缺省（无 `broker:` 段）= 进程内 Bus（跨实例不互通）。`kind: kafka`/`rabbitmq` 需对应
插件，未装 → 启动报 `unknown broker kind`。

### tasks —— 任务池（v0.1.28）

```yaml
tasks:
  # dir: tasks                # 任务目录（api-path 相对；递归扫描 task_{name}.* / {name}_task.*）
  # max: 64                   # 任务数上限（同名双写拒启）
  # stop_grace_secs: 30       # 停机宽限（TLA 任务看门狗/池化 teardown 共用）
  pool:
    workers: 4                # 池化/cron 任务 worker 线程数（静态轮转分配）
    loop_body_timeout_ms: 5000  # 单轮 loop_body 看门狗超时（超时 → teardown → failed）
    interval_ms: 100          # 轮间节奏：每轮返回后 sleep 这么久再下一轮（防空转独占 Worker）
                             #   0 = 不限制（立即轮转——压测语义，生产会打满多核）
  crontab: task/crontab.yaml  # cron 清单（相对 tasks.dir，5 字段：分 时 日 月 周  相对路径）；缺省不启用
  event_log:
    enabled: true             # 任务事件 JSONL 日志（内存池的落盘侧）
    path: logs/task-events.jsonl
    max_mb: 16                # 超量轮转 .jsonl.1（朴素单备份）
```

双模分流：导出 `loop_body` 的任务文件走池化（§6「池化任务与 cron」）；其余走存量
TLA 监督器。两者皆无（无 loop_body 导出、无 crontab 文件）则不创建任务池。

### ws —— WebSocket 运行时（v0.1.10）

```yaml
ws:
  # max_connections: 1000      # 全局并发连接闸门：超限 upgrade 返 503；0 = 不限
  # workers_per_route: 2       # 每路由无状态 Worker 数（共享执行该路由全部连接的帧）
  # idle_linger_ms: 0          # 路由连接归零后 Worker 池保活毫秒数（0 = 立即退役）
  # rooms_cluster: false       # 跨实例房间扇出（v0.1.140）：见下方语义与门禁
```

段缺省 = 全默认。语义：内存与连接数解耦——每连接只持会话态（sess.state ≈KB 级），
V8 runtime 按 Worker 数常驻；单帧超时只断该连接（毒化 Worker 由池补员）。
执行模型详见第 4 章 §ws.ts。

**rooms_cluster（v0.1.140）**：`true` 时 `ws.broadcast` 本地直投 + 经 broker 单共享
topic（逻辑名 `ws-relay`，跟随 `broker.topic_prefix`）跨实例扇出——每实例一条订阅
（kafka = boot-uuid 独立消费组 + `auto.offset.reset=latest`，**不回放历史、实例间无
rebalance 抢消费**；rabbitmq = 匿名排他队列）。启动探针走**自回声**（发布探针帧并等
自己收到，broker 不可达/权限错/消费未起任一即启动失败）。**门禁（缺一启动拒绝）**：
broker 必须是集群后端（`broker.kind: kafka|rabbitmq`）、kv 必须配 `redis.default`
（内存 KV 的锁/CAS 进程本地，跨实例协调假成功）；反向：broker 已配集群而旗未开 =
启动 WARN（回静默单实例是原始故障模式，不无声）。**规模上界（诚实声明）**：单 topic
广播 = 每实例收所有活跃房间全部帧，适合「活跃房间 ≪ 总页面数」的 wiki 型负载，超出
再议 per-room topic；topic 名漂移（实例间配置不一致）无法自动检测，运维须知。单实例
部署**不应**开启此旗。投递语义直陈：中继为「本地投递完成后提交」的 at-least-once
（kafka 手动 commit，v0.1.140 起全 bus 臂生效）——消费侧须幂等；CRDT 帧丢失兜底 =
`oj-collab` 库层周期 resync（缺口检测 + 快照重放对账）。

### tenant / auth

字段与语义见第 8 章。tenant：默认关闭、header 默认 `X-TENANT-ID`、`anonymous_paths`
跳转请求豁免；v0.1.15 起增 `sql_guard`（false|"warn"|"deny"）与 `shared_allow` 共享表
白名单，语义与建表要求见第 8 章与 `docs/tenant-guide.md`。auth：`jwt_secret`（空串
启动 fail-fast，生产必改）、`signing_method`（HS256|HS384|HS512，默认 HS256）、
`access_token_duration`（默认 60s）、`refresh_token_duration`（默认 720h）、
`anonymous_paths`。无 `user_table` 配置——用户表是业务约定。

### oidc —— 内置 OP/RP 原语（段存在即启用）

RS256 签名/验签原语与装配期配置（第 6 章 `oidc` 全局）；缺 `oidc:` 段调用报
`oidc not configured`。

| 键 | 说明 |
|---|---|
| `issuer` | OP 标识/发现基址（如 `http://localhost:9778/v1/api/idp`） |
| `private_key_path` | RS256 私钥（PKCS#8 PEM，相对 config 目录；demo 用 `config/oidc_rs256.pem`，与示例证书同性质，勿用于生产） |
| `rp` | RP 侧 `tenant → IdP` 映射：`issuer` / `client_id` / `client_secret` / `scope` |
| `clients` | OP 侧 client 白名单：`secret` / `redirect_uris`（**精确串**，未命中绝不重定向）/ `tenant` |

私钥只在 Rust 侧解析使用；`client_secret` 经 `oidc.rp`/`oidc.clients` 对 JS 可读——
与 `auth.jwt_secret` 同一信任级（能跑 handler 即能拿鉴权密钥）。

### sso —— HTTP 表单 / CAS SSO 提供者注册表（段存在即启用）

顶层 `http_sso:` 段（map：提供者名 → 配置）装配期注入；缺段调用 `sso.providers` 报
`http sso not configured`。**登录端点是普通业务模块**（`src/sso/` 参考实现，
守卫只认签出的 token）——form 登录端点与 CAS 302 跳转请求都要进 `auth.anonymous_paths` 与
`tenant.anonymous_paths` 两条列表。

| 键 | 说明 |
|---|---|
| `kind` | `form`（转发凭据到企业端点，按响应判成败）\| `cas2`（302 跳转 + ticket 回校） |
| `login_url` | form: 凭据校验端点；cas2: CAS `/login` |
| `cas_validate_url` / `callback_url` | cas2 必填：ticket 校验端点 / 本站回跳绝对 URL（装配期固定，**禁从请求 Host 派生**，两处请求的 service 必须同串） |
| `user_field` / `pass_field` | 凭据字段名，缺省 `username` / `password` |
| `body_encoding` | form 出站编码：`form`（urlencoded，缺省）\| `json` |
| `extra_fields` | 附加固定字段（app_id 等；secret 类值写 `ENC[...]`，装载期自动解封） |
| `success_when` | 成功判定：点路径 → 期望值，全部命中即成功；form 必填 |
| `profile` | 用户信息映射：本地 users 列 → 上游响应点路径 |
| `allow_http` | 显式允许 `http://` 上游（内网联调）；缺省拒绝（与 smtp `allow_none_tls` 行为一致） |

判定语义：点路径只支持 `.` 分隔对象遍历；**缺失/null 仅当期望值为 `null` 时命中**；其余
`String(actual) === String(expected)`（`0` 与 `"0"` 互命中）。mm-wiki 判据
`message == ""` → `success_when: { message: "" }`。JIT 键
`sso:<provider>:<tenant>:<username>` + `"!sso"` 占位 hash（该号永不可密码登录）；
provider 必须命中已配置名（未命中 400 `unknown sso provider`）。CAS 交接红线：token 不进
URL（httpOnly 双 cookie），302 目标只认 `/` 开头且非 `//` 的相对路径。可照抄：
`scenarios.md` 场景 28。

### plugins / plugins_dir —— 插件装配（map 一段三用）

`plugins:` 为 **map**，一段三用：

- **键 = 加载清单**：非空 map → 严格模式，只装配列出的插件（缺文件/身份不符/`@semver`
  pin 不符 fail fast）。
- **值 = 插件 cfg**：必须是 YAML 映射（对象）——非空对象**原样透传**为该插件 init cfg
  （跳过回落，第三方插件正规通道）；空对象 `{}` = 不覆盖，回落轴适配器/默认来源；
  字符串/列表等非对象值视为未提供，静默回落。
- **缺省/空 map = 扫描模式**：加载插件目录全部（目录不存在/为空 = 零插件，仅内置后端）。
  旧 list 写法 `plugins: [a, b]` 已废弃（解析报错）。

**cfg 三级解析（v0.1.54）**：插件 init 收到的 cfg 字符串按序取第一个命中——

1. `plugins:<name>` 非空对象 → 原样透传（如上）；
2. 插件自报 **config key**（入口宏 `config: "key"`）→ 顶层 `<key>` 段的**全量 Value**
   （段是「读」不是「占」——撞宿主已知的段名合法；段未配置给 `{}`，段可选是既有语义）；
3. 按名遗留臂（es/auth/mail/ldap 等第一方适配器）。

未被子报 key 或 `plugins:<name>` 非空透传消费的**未知顶层段**，启动打
`unconsumed config sections: […] (typo? or plugin not loaded)` 诊断，并可经
`oj info` CLI / JS `ojInfo()` 复查（见第 6 章「ojInfo()」）。

```yaml
plugins:
  kv-redis: {}                     # 只要清单不要覆盖 → 回落轴适配器（顶层 redis: 段仍生效）
  auth: { jwt_secret: "..." }      # 非空对象 = 原样透传，跳过回落
```

命名契约：插件文件 stem == descriptor name == `plugins:` 键（如 `libauth.dylib` ↔ `auth`）；
扫描模式以文件 stem 命中配置键。

`plugins_dir` 目录五级发现（先到先得），最终目录 = `<plugins_dir>/<host-triple>/`：

1. 环境变量 `OJ_PLUGINS_DIR`
2. config `plugins_dir`（相对 config 目录）
3. 打包布局：`OJ_BUNDLED_LD` 上溯两级得 `<bin>/plugins`（仅打包形态，v0.1.56 起）
4. `<exe>/plugins`（`bin/oj` 旁即 `bin/plugins`）
5. `<workspace_root>/bin/plugins`

已装配插件的清单可查：JS `plugins()`（第 6 章）与内置端点 `GET {base}/plugins`
（公共端点，不走 Bearer；`plugins` 为保留路径，业务模块勿占用该目录名）。

### vars —— 部署期常量（顶层 `vars:` 段，v0.1.25）

```yaml
vars:
  WEB_URL: "https://app.example.com"   # handler: vars.get("WEB_URL")
  SUPPORT_EMAIL: "support@example.com"
```

- **唯一读口**是 JS 的 `vars.get(name)`（第 6 章「vars」）：**同步**返回字符串，未声明键 → `null`。
- **fail-closed**：只有本段声明的键可读，平台没有「读任意 OS env / 任意 config 键」的通道。
- 值只能是**标量**（数字/布尔按 YAML 字面量成串，`PORT: 3000` → `"3000"`）；嵌套 map/list
  在解析期报错。
- 典型用途：邮件里拼的站点基址（`WEB_URL`）、对外展示的联系方式——**换环境只改 config，
  不必重新 `oj build`**。

### secrets —— 凭据密封（`ENC[...]`，v0.1.33）

把 config 里的明文密码换成密文，**配置文件可以进 git，私钥不行**。

```bash
# 生成 X25519 密钥对（私钥自动 0o600，已存在则拒绝覆盖）：
./bin/oj secret keygen --out-dir keys   # keys/secrets-private.pem + secrets-public.pem
# 生成 Ed25519 签名密钥对（v0.1.80；bundle 签名校验的作者侧，与密封密钥互不可用）：
./bin/oj secret keygen --alg ed25519 --out-dir sign-keys
echo -n 'hunter2' | ./bin/oj secret seal -k keys/secrets-public.pem   # → ENC[BASE64…]
./bin/oj secret open -c config.yaml 'ENC[BASE64…]'  # 排障：确认密文与私钥对得上
```

```yaml
secrets:
  private_key_path: keys/secrets-private.pem   # 相对 config 目录；**只放部署机**
  public_key_path:  keys/secrets-public.pem    # 可选，`oj secret seal` 缺省取它

db:
  default: "ENC[Ab3…]"          # 整条 DSN 密封（含密码）
auth:
  jwt_secret: "ENC[Ab3…]"
ldap:                            # 不透明段里的 bind_pw 同样支持
  default:
    url: ldap://dc.example:389
    bind_dn: "cn=admin,dc=example,dc=com"
    bind_pw: "ENC[Ab3…]"
```

- **算法（单信封，X25519 + AES-256-GCM，密文都带 `ENC[` 前缀）**：X25519 ECDH（临时私钥 ×
  收件方公钥）+ HKDF-SHA256 派生 32 字节会话密钥，正文由 AES-256-GCM 加密。明文长度无上限
  （不再受 RSA 单次 190 字节限制），密文被改一个 bit 会**解密失败**（GCM 校验）而不是解出垃圾。
  **固定地板仅约 62B**（版本 1 + 算法 1 + 临时公钥 32 + nonce 12 + tag 16），密文长度≈明文+62B，
  8 字密码约 95 字符（早期 RSA4096 同例会 ~735 字符，现已不会撑大）。
  RSA(v1) 信封已**移除**——`oj secret keygen` 只生成 X25519 密钥，config 里只有一种密钥，
  不再有「RSA 还是 X25519」的歧义；遇到存量 v1 密文解密时明确报错提示以 X25519 重封。
- **覆盖范围**：解密发生在配置解析的 Value 层（`Config` 结构体之前），**任何段、任意
  深度的字符串值**都支持——包括 `ldap` / `plugins` / `kafkas` 这类不透明段。将来新增
  配置段自动生效。没有 `ENC[...]` 的旧配置**完全不碰密钥路径**，行为不变。
- **私钥三通道**（优先级从高到低）：`OJ_SECRET_KEY`（PEM 内联）> `OJ_SECRET_KEY_FILE`
  （文件路径）> 本段 `private_key_path`。**常态用后两者**——内联 PEM 会出现在
  `/proc/<pid>/environ`、`docker inspect`、k8s pod spec 与 CI 的 env 回显里，只适合临时
  排障。
- **每环境用独立密钥对**：信封里没有 key-id，同一密钥对下**把 dev 的密文粘进 prod 照样
  能解**（反之亦然）。这不是缺陷，是刻意不做 key-id 与 AAD——代价是「环境隔离」要靠密钥
  分离来兑现，别多环境共用一对密钥。
- **fail-closed**：配置里有 `ENC[...]` 却找不到私钥（或解密失败）→ **启动报错退出**，
  绝不静默把密文当明文用（那会连上一个名叫 `ENC[…]` 的密码）。
- **能防什么**：配置文件泄漏（误提交 git / 镜像层 / 备份 / 工单附件）——泄漏者拿不到
  私钥就解不出密码。把「N 个密码」收敛成「1 个私钥」，且加密权（公钥，可进仓库）与
  解密权（私钥，只在部署机）分离。
- **不防什么**：私钥本身泄漏（那就全完了）、内存取证（明文必然在内存里）。
  **私钥请 chmod 600（`keygen` 已自动设置）、加进 `.gitignore`、不要和 config 放同一处。**
- **换密码/轮密钥**：`oj secret seal` 出新密文粘回去即可，密文互不相关（X25519 临时公钥 +
  随机 nonce，同一明文两次加密结果不同，且密文不可重放）。轮换密钥对须重封**全部**密文
  （旧私钥解密不了新密文）。
- **只能加密字符串值**：解密结果是字符串，落到 `port` / `limit` 这类数值字段会
  `invalid type: string` 报错（加密非敏感值也不报错——平台不判断「该不该加密」，只判断
  「是不是密文」）。字面量恰好以 `ENC[` 开头且以 `]` 结尾的明文会被当密文硬失败，报错
  里会提示换写法。密文也不能当**键**用（`ENC[...]: 1` 直接报错）。
- **日志面**：DSN / URL 出现在错误信息与 warn 里时**凭据段打 `***`**
  （如 `mysql://***@127.0.0.1:3306/app`），排障认得 host 就够。
- `keygen` 密钥算法族（`--alg`，v0.1.80）：缺省 `x25519` = 密封密钥对（`secrets-private.pem`
  / `secrets-public.pem`，`BEGIN OJ X25519 …` 标签，供 `seal`/`open`），行为零变化；
  `--alg ed25519` = 签名密钥对，产出三文件——`ed25519-private.pem`（标准 PKCS#8
  `BEGIN PRIVATE KEY`，openssl / Node `crypto.createPrivateKey` 可直接读；0600）、
  `ed25519-public.hex`（32 字节**原始公钥**的 64 hex 字符——**必须 raw 32B**，
  `crypto.verifyEd25519` 喂 PEM/SPKI 会抛 `key not hex/base64`）与 `ed25519-public.fp`
  （sha256(rawPublicKey) hex，运维核对 / 信任库 mismatch diff 用）。
  **两算法族不可互用**：X25519 是密钥协商（ECDH）、做不了签名；ed25519 密钥拿去
  `seal`/`open`/`secrets.private_key_path` 会报 `not a OJ X25519 … PEM`。覆盖拒绝同规
  （已存在须 `--force`）。密文格式仍固定为 X25519 + AES-256-GCM，密文长度≈明文+62B。
  RSA(v1) 信封已整体移除（v1 无人使用，移除以避免密钥配置歧义）；手上若有旧版 RSA(v1)
  密文，用 `oj secret seal` 以 X25519 重新加密。

完整手册（威胁模型、密文格式、轮换与迁移步骤、排障）见仓库 `docs/secrets.md`。

### 证书三字段：必配不可绕过

- `public_key_path` / `certificate_path` 缺任一 → 启动报错退出；**没有任何 config/CLI
  开关可跳过证书校验**；CLI `--cert-path` / `--key-path` 可覆盖路径，但不豁免校验。
- 证书有效期内正常；过期进入宽限期（`grace_days`，默认 30 天）→ **所有 GET 返回 403**
  （其余方法正常），替换证书即恢复，服务不中断。
- 宽限期结束再启动 → 记 ERROR 后进程退出（不服务）。
- 证书 / 公钥文件被覆盖即**热加载**（notify 事件驱动，无需重启）。

证书生成/续期见第 1 章与第 12 章。

### fail-fast 行为清单（启动即退，不等第一个请求）

| 触发 | 表现 |
|---|---|
| 证书两路径缺任一 | `certificate is mandatory but not configured` / `certificate not configured` 退出 |
| 证书过期且宽限期尽 | `certificate has expired and grace period elapsed` 退出 |
| `redis.default` 配置但连不上 | 报连接错误退出（不静默退回内存） |
| 未知 db scheme | `unknown db scheme` 退出 |
| db 方案冲突（内置与插件 scheme 交集） | fail fast 退出 |
| `broker.kind` 非法或声明但无对应插件 | `unknown broker kind` 退出 |
| `blob.driver` 非 local/s3；s3 缺 bucket/region | 启动报错退出 |
| `auth.jwt_secret` 为空串 | `auth.jwt_secret must not be empty` 退出 |
| `oidc.issuer` / `oidc.private_key_path` 为空，或私钥非 PKCS#8 PEM | `oidc: …` 报错退出（`oidc:` 段存在即校验） |
| config 声明 `es:` 但无 es 插件 | fail fast 退出 |
| `-d` 目录不存在 | 启动即报错 |
| 首层子目录缺 `manifest.yaml` | `missing manifest.yaml` 退出 |
| `manifest.yaml` 的 `name` ≠ 目录名 | `manifest name "x" != directory name "y"` 退出（仅平铺树 `-d`；v0.1.85 起 `--module-root` 递归模式下 name 与目录名无关，发现期改过白名单） |
| 版本目录名碰撞 | `version dir collision` 退出 |
| release：`manifests.yaml` 缺失/损坏/指向不存在版本 | 报错提示先 `oj build` |
| `no mounts configured — …` | 准入门（v0.1.58）：`mounts:`（config + CLI 折叠后）为空——加一条挂载或传 `--api-path`/`--app-path` |
| `api path not found: …` | `--api-path` 指定了就必须存在（静态站点存在性不在此判，见下行） |
| `mounts[i]: duplicate … mount prefix` / `mounts[i]: 挂载目录 …: No such file or directory` | （v0.1.58）装配期挂载解析 fail-fast：同类前缀重复或挂载目录缺失/非目录（api+web 同前缀配对合法） |
| `mounts[i]: URL api requires sha256 integrity anchor` | （v0.1.77）`api` 为 `http(s)://` 但未提供 64 hex `sha256` —— 装配期 fail-fast（防未锚定的远程 dist 被静默替换） |
| `mounts[i]: <url> scheme not allowed (only http/https)` | （v0.1.77）`api` URL 的 scheme 非 http/https（如 `ftp:`、`file:`）→ 拒启 |
| `mounts[i]: <url> sha256 mismatch (got …, expected …)` | （v0.1.77）下载内容 sha256 与声明不符 → 拒启（不静默当明文 / 降级） |
| `mounts[i]: dist root missing manifests.yaml` / `extraction rejected: <reason>` | （v0.1.77）远程 dist 根解压后无 `manifests.yaml`，或单条目触发 tar-slip / 符号链接 / 特殊文件 / 超预算 → 拒启（解压器 fail-fast） |
| `api path '<url>' is a URL — declare remote dist via mounts[].api in config` | （v0.1.77）`--api-path` 收到 URL → 报错引导走 config（CLI 折叠期无 sha256 上下文） |
| `-d` 与 `--module-root` 同时给 | （v0.1.85）clap 层 `conflicts_with` 报错（exit 2）——两者都是「源码树根」，二选一 |
| `no manifest.yaml under module root … (--module-root)` + `下一步：…` | （v0.1.85）显式指定模块根却命中 0 个 manifest → 非零退出（配置错误而非空项目，防 CI 假绿）。确认该目录是后端源码树根，或改指正确的目录 |
| `--module-root is a source-tree option: … is a release tree (contains manifests.yaml)` | （v0.1.85）`--module-root` 指向 build 产物树 → 非零退出；指回 src 树或去掉该旗标 |
| `illegal url prefix '<p>'` | （v0.1.85）manifest 的 `prefix` 形状非法（空段 / `.` / `..` / `\` / 首尾斜杠 / 段内白名单外字符）→ 发现期拒启 |
| `url prefix '<p>' declared by both module '<a>' (…) and '<b>' (…)` | （v0.1.85）两个模块 URL 前缀相同（含默认 = name 的）→ 拒启；给其中一个加 `prefix` 改名 |
| `module '<n>' declared in multiple module roots (… and …)` | （v0.1.85）同名模块出现在两个模块根下 → 拒启（重名会抢产物目录与锁键） |
| `illegal module name '<n>'` / `illegal version '<v>'` | （v0.1.85）`--module-root` 递归发现期白名单（name：`[A-Za-z0-9_-]`；version：`[A-Za-z0-9._-]`、拒连续点）——它们要进产物目录名与路由 pattern，不留给运行期 |
| `--module-root` 下嵌套 manifest.yaml | （v0.1.85）S008：模块根之下再出现 `manifest.yaml` 即报（嵌套会改写别名锚点）；`too many module roots (> 上限)` 同理——确认指向的是模块树而非仓库根 |

| release 启动 `manifests.yaml missing or empty` / `lock points to missing version dir` / `lock points to symlinked version dir` | （v0.2.9）seed 重放与路由同口径 fail-closed（退出码 1）：只重放锁定的活跃版本目录，不回退扫描历史版本目录；先 `oj build` 刷新锁与活跃目录，活跃目录不得是软链；热更复用空锁放行 |
| `server.html_meta_handler` 未命中 GET 路由 | `server.html_meta_handler: "…" 不在路由表（拼错了？）` / `未映射 GET 方法` 退出（v0.1.25；后果只在爬虫侧可见，故不留到运行期） |
| config 里有 `ENC[…]` 但找不到私钥 / 解密失败 | `config has ENC[...] sealed values but …` 退出（v0.1.33；**不静默把密文当明文用**） |
| `vars:` 段值不是标量（嵌套 map/list） | 解析期报错（值只能是字符串/数字/布尔） |
| 同一张表被两个模块 schema.yaml 声明 | 表归属单射违反（S002），启动拒启 |
| release 下迁移账本落后（verify 门禁） | M004 拒启，报错附 `oj migrate` 命令 |
| `ext_boot.js` 存在但语法错/导入失败/顶层 await 抛错 | 启动期预热即 `ext_boot: …` 退出（服务不监听） |
| crontab.yaml 坏行（非 5 字段 cron + 路径 / 路径不存在） | fail-fast 退出，报错带 `:行号:`（v0.1.28） |
| cron driver 线程拉起失败（线程资源耗尽） | **不静默降级**：启动期 fail-fast 退出 / reload 500，报错 `spawn cron-driver: …`（下一版；旧版 eprintln 吞错会静默无 cron） |
| `server.cors.credentials: true` 且 `server.cors.origins` 为空 | `cors: credentials requires explicit origins (wildcard '*' is rejected by browsers)` 退出（v0.1.35；带凭据的 `*` 非法）。其余字段缺省回落安全值 |
| `platform.modules` 非空但 `platform.root` 缺失 / root 未列为 api mount / 与其他挂载树同径或父子 / 名单悬空 | platform 段装配 fail-fast 退出（v0.1.75，报错原文见 §10「platform」——抢注绊线必须在装配期生效，运行期拦截为时已晚） |
| `platform.trusted_paths` 条目不存在 | `platform.trusted_paths canonicalize failed (…): …` 退出（v0.1.75） |

## 11. 构建与发布

> 何时读我：dev 跑通后要交付时。

### `oj build [module] [-d src] [-o dist] [--no-minify] [--module-root DIR]`

```bash
./bin/oj build -d src -o dist          # 全部模块
./bin/oj build user -d src -o dist     # 单模块
./bin/oj build user --no-minify        # 排障：多行可读产物（含内联 sourcemap）
# v0.1.85：模块在任意深度目录下（递归发现，模块名取 manifest.yaml 的 name）
./bin/oj build --module-root services -o dist      # 全部模块
./bin/oj build user --module-root services -o dist # 单模块（位置参数 = 模块名，不是目录名）
```

`--module-root`（v0.1.85）与 `-d` 互斥；位置参数是**模块名**（manifest `name`）而非
目录名。URL 前缀取 manifest 的 `prefix`（缺省 = `name`）——routes.js 的 pattern 由它决定，
与 dev 路由表同口径。

`oj build` 内建结构检查 S001–S008：S001 模块目录/manifest 合法性、S002 表归属唯一、
S003 跨模块 SQL 须声明 deps、S004 deps 版本范围可满足、S005 `tables` 与 schema.yaml
一致、S006 seed 纪律（禁 DDL/禁非幂等 insert/只碰本模块及 deps 表；覆盖
`seed.sql` 与各 `seed.<方言>.sql`，幂等判据按文件所属方言）、S007 迁移
序列合法、S008 导入别名（`#` 目标存在、跨模块须在 deps 声明、manifest.yaml 只在模块根）。
违规 fail build；`oj build --check` 只查不落盘，作 CI 门禁。

每个模块构建为版本目录 `dist/<module>-<version>/`（版本读自模块 `manifest.yaml`；
同版本重建先清空旧目录）。构建零磁盘副作用（db 用内存库，不执行 seed）。

| 产物 | 说明 |
|---|---|
| `<module>-<version>/api.js` 等 | 全部 `.ts` 原路径换 `.js`（api.ts → 同目录 api.js）；默认转译 + **全量 minify**（v0.1.28：swc minifier，单行剥注释 + 死码消除/表达式压缩 + **函数内局部变量名混淆**；顶层/导出名与 `json`/`db`/`http` 等注入全局不受影响）。minify 同时剥掉转译尾部自带的内联 sourcemap——那行 base64 里藏着整份 TS 源码和构建机绝对路径，发布物不应带它；`--no-minify` 产物则保留（排障时可映射回源码，但别外发） |
| `<module>-<version>/routes.js` | 本模块路由表（pattern 无首斜杠、不含 base、含模块名段）；**`.route` 已从 api.js 剥离**——release 下路由事实唯一来源 |
| `<module>-<version>/manifest.yaml` | 原样复制 |
| `dist/manifests.yaml` | 模块 → 锁定版本（原子写，保留其他模块条目）；多版本目录可共存，锁决定 release 加载哪个 |
| `dist/<module>-<version>.tgz` | 确定性发布包（同输入字节一致，可校验完整性） |

#### `oj build --bundle`（v0.1.77）

把整棵已构建 `dist/`（根 `manifests.yaml` + 各 `<module>-<version>/`）打成**空前缀**
tarball `<out>/<name>.tgz`（`name` 取输出目录名）并打印 sha256 —— 产物可直接声明为上面
远程挂载的 `sha256` 完整性锚（手工等价 `tar czf app.tgz -C dist .`）。

```bash
./bin/oj build -d src -o dist
./bin/oj build --bundle -d src -o /tmp/sd     # 产出 /tmp/sd/sd.tgz + 打印 sha256
```

- 要求 `dist/manifests.yaml` 存在（先 `oj build`）；只收目录与 `manifests.yaml`，跳过各
  per-module `*.tgz`，保证解压后根即 dist 根（空前缀 → 解压落到 `<cache>/<sha256>/` 即为
  合法 dist 根）。
- 与 `oj build` 普通产物（`dist/<module>-<version>.tgz`）的区别：普通产物是单模块包；
  `--bundle` 是「整站 dist 根」包，专供远程挂载分发。


跨模块相对导入构建期改写为指向目标模块版本目录的相对路径；目标模块未构建过则报错
（先 `oj build user`）。npm 依赖不打包进 tgz（裸 specifier 运行时沿 `node_modules`
解析，发布物需自带）。

### release 加载语义

`serve --api-path dist`（含 `manifests.yaml` → 自动 release）按锁逐模块加载各版本目录的
`routes.js` 聚合路由；锁缺失/损坏、指向不存在的版本、任何条目非法 → 直接报错
（提示先 `oj build`）。**目录镜像路由在 release 不存在**——路由只认 routes.js，
所以发布前必须 `oj build`。

### 发行包布局与打包脚本

按平台选用脚本（两者产物布局一致，仅归档格式不同）：

```bash
bash scripts/deploy.sh     # macOS / Linux → dist/oj-v<version>-<triple>.tar.gz
scripts\deploy.bat         # Windows (cmd) → dist/oj-v<version>-<triple>.zip
```

`<triple>` 取自 `rustc -vV` 的 host 行（如 `aarch64-apple-darwin`、
`x86_64-unknown-linux-gnu`、`x86_64-pc-windows-msvc`），与插件加载器的发现路径
`<exe>/plugins/<triple>/` 同形。版本取自发布流程（与 `oj --version` 一致）。每个包附带同名
`.sha256` 校验文件。

包内容（解包后，根路径 = 包名）：

```
oj-v<version>-<triple>/
├── oj                    # 主程序（Windows 上为 oj.exe；独立二进制，deno_core 内嵌）
├── plugins/<triple>/     # 插件 cdylib（oj-es、oj-db-*、oj-kv-redis、oj-blob-s3、oj-bus-*）
└── devkit/               # 本手册 + SKILL.md + global.d.ts（agent/编辑器类型提示）
```

目标机部署：解包 → 项目目录放 `config.yaml` + `dist/` + `seed.sql`（可选，或分方言的
`seed.<方言>.sql`）+
vendored `node_modules/`（不打进 tgz）→ `./oj migrate -c config.yaml -d dist`
（release 默认 `migrate_on_start: verify`，账本落后会拒启 M004；config `db:` 段有命名库时
加 `--db <name>` 逐库跑）→ `./oj serve -c config.yaml --api-path dist`。
启动时把模块清单 + 路由表写入日志，可据此核对发布是否完整（终端默认静默：
`tail -f logs/server-*.log`，或启动时加 `--console-log`）。

### 安装脚本（scripts/install.sh）

从仓库 `dist/` 取发行包解包覆盖安装到本机（维护侧便捷工具，非运行期 API）：

```bash
scripts/install.sh                                    # 自动选 dist/ 下 mtime 最新的 oj-v*.tar.gz
scripts/install.sh oj-v0.1.69-aarch64-apple-darwin    # 按包名（自动补 .tar.gz）
scripts/install.sh path/to/oj-v0.1.69-xxx.tar.gz      # 按 tar.gz 路径
scripts/install.sh <包> /custom/oj                    # 第二参数指定安装位置
```

- 安装位置可用 **第二位置参数**显式指定（优先级高于环境变量 `OJ_INSTALL_DIR`，
  见 `scripts/install.sh` 头部），用于隔离安装。
- **安全约束**：显式指定的安装位置必须**已存在且为空**，否则报错退出；脚本**不会**
  主动清空 / 删除目标，避免误指向含数据的目录被整体覆盖。默认安装目录
  （`~/.local/share/oj`）仍走 `mkdir -p` + 合并的旧升级语义。

### npm 分发（@oj-bin/*，v0.1.13）

除 tarball 外还有 npm 渠道，最终布局与解包一致：

```bash
npm i @oj-bin/oj     # 主包；optionalDependencies 自动带平台子包 @oj-bin/oj-<triple>
# 一次性运行（不落盘）：pnpm dlx @oj-bin/oj / npx @oj-bin/oj —— 经 bin.js 启动器直 exec 子包 oj
```

- `postinstall` 按当前平台取子包内容落盘 `<项目根>/bin/`（`oj` / `plugins/<triple>/` /
  `devkit/` / `lib`），原子替换（rename，可覆盖运行中的旧二进制）；**不支持全局安装**
  （没有确定的项目根，装全局直接报错）。被 `--omit=optional` / `ignore-scripts` 排除
  时 fail-fast 并提示。
- 发布由仓库 `scripts/npm-publish.sh` 单一来源：装配 + 幂等（`npm view` 已发布即
  skip）+ 门禁（tag 与 Cargo.toml 版本一致性、同 `(os,cpu)` 撞车、包根布局断言）+
  发布后置信断言（os/cpu/tarball 文件清单）。`DRY_RUN=1` 只装配断言不发布，本地自检用。
- npm 包不可撤回：CI 上 release 草稿期不发 npm（人工核对 release 后幂等补发），
  版本一经发布不可复用——改代码必须递增版本。

### `oj exec` —— 直接执行脚本（v0.1.29；内联代码/REPL v0.1.50；输出通道分离 + 缺省 REPL v0.1.55）

不起 HTTP 服务，直接在一个装配好完整后端的运行时里跑 ts/js 代码：一次性数据
修复、迁移后对账、定时任务原型、批处理脚本、临时调试求值。后端全局与 handler 同源
（`json`/`db`/`kv`/`blob`/`bus`/`es`/`fetch`/`ws`/`log`/`plugins`/`cert`/`jwt`/`bcrypt`/
`crypto`/`oidc`/`ldap`/`mail`/`mq`），经 `assemble_backend` 装配，db/kv/es/blob/bus/插件
全部可用。专题手册：仓库 `docs/exec-integration.md`。

**config.yaml 不是必需的**（v0.1.57 起 `-c` 可省）：省略时按「CWD 逐级向上 `config.yaml`
→ `$HOME/.oj/config.yaml`」搜索，都没有就用内置默认值（**v0.1.60 起 `oj exec` 静默回落、
不再向 stderr 打 `note:`**，与 `oj info` 行为一致；仅 `serve`/`migrate`/`openapi` 等依赖后端配置
的场景保留该提示）——纯计算脚本（`-e '1'` 之类，不碰 db/表白名单）零配置可跑。目录解析
（`-d` 缺省时）：取 config/mounts 的第一条 api 挂载，无挂载才向上探测（只认「像业务树」的候选，
见 `-d` 参数行）；在源码仓根这类「祖先带非业务 `src/`」的地方裸跑，会得到 `service dir not
found` 指路 `-d`/`-c`，而不是把别人的树当模块扫。

**`-e` / REPL 默认回显单表达式求值结果**（v0.1.60，devtools 风格）：仅当整段是**单个顶层
表达式语句**时才包裹 `console.log((<expr>));` 输出其值——`oj exec -e '1'` 输出 `1`、
`oj exec -e '({a:1})'` 输出 `{"a":1}`；多语句 / 声明（如 `const x=1; x`）/ 已显式 `console.log`
等场景**不回显**，避免污染输出。需要显式控制输出时照常用 `console.log`。

三种用法互斥（**三者缺省——裸 `oj exec`——v0.1.55 起进 REPL**）：

- **`<file>`**：执行磁盘上的 `.ts`/`.js` 文件（`file + --code` / `file + --repl` 由 clap 报错）。
- **`-e, --code <code>`**（v0.1.50）：直接执行字符串里的 TypeScript（JS 子集亦合法），不落盘。
- **`--repl`**（v0.1.50）：进入交互式 REPL，逐行读 stdin 求值（Ctrl-D 退出）。

```bash
./bin/oj exec scripts/fix.ts -c config.yaml                  # 完整后端（文件）
./bin/oj exec scripts/fix.ts -c config.yaml --log-file a.jsonl
./bin/oj exec scripts/fix.ts -c config.yaml -- --dry-run id=7  # -- 后 argv 注入 globalThis.args
./bin/oj exec -e 'console.log(await db.query("select 1", []))' -c config.yaml   # 内联代码
./bin/oj exec --repl -c config.yaml                                        # 交互式 REPL
./bin/oj exec -c config.yaml                                              # 裸 exec：缺省进 REPL（v0.1.55）
```

| 参数 | 默认值 | 说明 |
|---|---|---|
| `<file>` | 三选一，缺省 REPL | 脚本路径；仅 `.ts`/`.js`，其他扩展名报错退出（exit 1）；与 `--code`/`--repl` 互斥 |
| `-e, --code` | 三选一，缺省 REPL | 内联代码（TypeScript 语法）；不落盘、自包含——**不支持相对 import**（无基准目录，合成 `file:///oj-eval.ts` specifier）；与 `<file>`/`--repl` 互斥 |
| `--repl` | 三选一，缺省 REPL | 交互式 REPL：逐行读 stdin 求值，后端全局可用；每行独立模块、顶层绑定作用域隔离，**跨行共享状态须显式 `globalThis.x = …`**；与 `<file>`/`--code` 互斥。真终端下由 **rustyline** 接管原始终端（方向键 / 行内编辑 / ↑↓ 翻历史，不再把 `\x1b[A` 等转义序列回显成乱串）；管道 / 重定向输入走普通回放（CI、测试、文件回放）。**裸 `oj exec`（无 file/-e/--repl）缺省即进 REPL（v0.1.55）** |
| `-c` | `config.yaml` | 配置文件路径 |
| `-d` | 自动探测 | schema 白名单来源目录（自 config 同级/CWD 向上逐级搜，同 `oj test`；只认「像业务树」的候选——首层 `*/manifest.yaml`、`manifests.yaml` 或空树，源码仓自己的 `src/` 会被跳过）；无合格候选 → 报 `service dir not found` 指路 `-d`/`-c`（纯 kv/log/fetch 脚本不受影响，给了 `-d` 或空树即可跑） |
| `--db` | 无 | 默认库重定向（同 `oj test`；未声明的库名 fail-fast，不回落 default） |
| `--redis` | 无 | 选中 `config.redis.<profile>` 为默认源（v0.1.34）；未声明即 fail-fast |
| `--blob` | 无 | 选中 `config.blob.backends.<profile>` 为默认源（v0.1.34）；未声明即 fail-fast |
| `--es` | 无 | 选中 `config.es.<profile>` 为默认源（v0.1.34）；未声明即 fail-fast |
| `--broker` | 无 | 选中 `config.broker.<profile>` 为默认源（v0.1.34）；未声明即 fail-fast |
| `--kafka` | 无 | 选中 `config.kafkas.<profile>` 为默认源（v0.1.34）；未声明即 fail-fast |
| `--rabbit` | 无 | 选中 `config.rabbits.<profile>` 为默认源（v0.1.34）；未声明即 fail-fast |
| `--log-file` | 不落盘 | 追加 JSONL（`{"ts","level","msg"}`）；打开失败仅 stderr warn 一次，终端输出继续 |
| `-- arg...` | 无 | `--` 之后的 argv 原样注入 `globalThis.args: string[]`（无 `--` 为空数组；REPL 下同样注入） |

> `--redis/--blob/--es/--broker/--kafka/--rabbit`（v0.1.34）把 config 对应段里**命名 profile**
> 选为默认源（装配期别名为字面 `"default"`），JS 侧对应全局无需改代码即指向选中源；给定
> profile 不在 config 段中直接 fail-fast，不静默回落 default。各段缺省回退字面 `default`。

**与 serve 的装配差异（有意为之，勿拿 server 直觉套 exec）**：

- **无证书门禁**：`server.certificate_path` 等不校验（exec 不起 HTTP 面）。
- **迁移默认 off**：serve dev 缺省 `auto`、exec 缺省**全跳过**（apply/verify/
  reconcile 都不做）；仅 config 显式写 `migrate_on_start: auto|verify` 时才执行对应项。
- **无 KillSwitch**：手工 runtime 不过 RuntimePool，同步死循环（`while(true){}`）
  会无限挂起——Ctrl-C 是唯一兜底；长任务请用 `src/tasks/` 任务池。
- **租户/归属守卫不设防**：exec 无 HTTP 请求上下文（租户 id 恒 None），视同匿名
  系统操作员；`sql_guard: "deny"` 的库上脚本须 `await db.asSystem()`。
- **`console` 仅 exec 可用**：serve/test 的 runtime 无 `console` 全局——同一脚本
  拷进 handler 会 `ReferenceError`。
- **`json.*`/`finish` 空转**：`json.ok(x)` 不会打印 x（没有 HTTP 消费方）；要输出
  用 `console.log`/`log.*`。

输出语义（**v0.1.55 通道分离**：结果走 stdout、诊断走 stderr）：`console.log`/`info`
**原样** stdout——无级别前缀，管道消费方拿到的就是消息本体（装配期 tracing 日志也只走
stderr，stdout 保持纯净）；`console.debug`/`warn`/`error` 与 `log.*`（zap 结构化日志，
含 info 级）走 **stderr**（保留 `INFO    消息` 式级别标签）；`--log-file` 时同一事件
双写 JSONL（全部级别照旧带级别标签落盘，语义不变）。退出码：成功 settle 0；脚本未捕获
异常 / 加载失败 / 装配失败 → stderr 报错，exit 1。

相对导入：脚本可 import 项目根（config 所在目录）内的 `.ts`/`.js`，**必须带显式
扩展名**（`import "./util.ts"`）；`import "../x"` 上跳出项目根即被拒。脚本放项目外
（如 `/tmp/foo.ts`）则连 `./util.ts` 都导不了（解析上界 = 项目根）。

### `oj probe runtime` —— 运行期能力探针（v0.1.149，REQ-U8；v0.1.153 起七探针；CI/发布门禁）

不起服务、不读 config、不装插件：在当前机器上跑运行期能力探针，逐项给出
pass/fail/skip 与量测值。给迁移/升级/发布流水线当机器可判的验收门禁用（探针结果可直接
进 release notes）。

```bash
./bin/oj probe runtime                          # 全量七探针（registry 顺序）
./bin/oj probe runtime bundle worker budget     # 指名跑（无 probe- 前缀）
./bin/oj probe runtime --format json            # stdout 单行 JSON（CI 消费）
./bin/oj probe runtime --allow-missing cdp      # 豁免 cdp 的 skip（不触发退码 3）
```

| 探针 | 内容 |
|---|---|
| `bundle` | 合成 3MB 级单文件自包含 ESM 冷加载（import 成功 + 计时） |
| `worker` | worker isolate 六腿（v0.1.150 起补 OOM/延迟两腿）：roundtrip 往返 / 死循环超预算回收且错误可取 / overweight 拒绝 / 死后名额释放 / OOM 回收专名额可再取用 / worker 忙 10s 主 loop 最大 tick 延迟 < 500ms |
| `budget` | 任务级看门狗预算：长预算任务不被池级闸杀、超预算落 Failed |
| `nodecompat`（v0.1.150） | node shim 承诺面验收：crypto/buffer/zlib 三模块逐成员（官方测试向量：md5/sha1/sha256、RFC 4231 HMAC、RFC 7914、NIST SP 800-38A AES-CBC、RC4 经典向量）+ 未承诺成员 throw 文案逐字 + 裸名回落 shim + node_modules 优先 |
| `wasm`（v0.1.151） | `WebAssembly` 两腿：手工字节模块 `instantiate` → `exports.run() === 42`（装载/实例化/执行三面一次覆盖）+ `WebAssembly.Memory({initial:1}).grow(1)` → `buffer.byteLength` 2 页×64KiB（线性内存面）。metrics：`wasm_bytes` / `exports_ok` / `mem_pages` |
| `channel`（v0.1.151） | blob chunk 通道 48MiB 往返（4MiB×12 笔）：helper `writeChunks` 写入 → `readChunks` for await 全量 → 滚动 FNV-1a 校验和相等；**判据绑 heap guard `heap_fired=false`**（探针 runtime 限 128MiB 预算内跑完，非「跑完没崩」）。**判据边界**：守护的是 JS 编排回路在限内；载荷缓冲驻留（typed-array backing store）不在 heap guard 判据内（同 wasm backing store 边界）——负例对照实测：48MiB 全量攒单 Uint8Array 再逐笔写出，guard 看不见驻留（fired=false）照样跑完；整包一口吞的堆驻留靠 8MiB/笔上限与分块循环纪律防（§13 wasm 行）。metrics：`bytes` / `chunk_bytes` / `heap_limit` / `heap_fired` |
| `cdp`（v0.1.153） | headless Chrome CDP 全链路五腿：launch → navigate（data: URL）→ `evaluate("1+1")===2` → `setScriptExecutionDisabled(true)` 后页面脚本失效（marker undefined）→ re-enable 恢复（marker 7）→ printToPDF 非空 `%PDF` 头 → close + shutdown_join。**无 Chrome（`chrome.path`/`CHROME_PATH`/系统候选全落空）→ skip verdict，不 fail**——CI 门禁传 `--allow-missing cdp` 后 exit 0；有 Chrome 时 metrics：`transport`（pipe\|port）/ `pdf_bytes` / `legs_failed`。**skip≠fail**：任何环境下探针不红，环境缺只挡 exit code |

前六探针全部**裸跑**（无 config、无插件、无后端，InMemory make，temp 目录合成输入，
跑完尽力清理）——CI 里直接可用，不需要业务工程目录。`cdp` 探针同样无 config（默认
ChromeCfg + 自动探测系统 Chrome），有 Chrome 时会临时拉起一个 headless Chrome 实例
（per-instance profile 目录，跑完 kill 进程组 + 清理）。

| 参数 | 默认 | 说明 |
|---|---|---|
| `<probes>...` | 全量七个 | 探针名（`bundle`\|`worker`\|`budget`\|`nodecompat`\|`wasm`\|`channel`\|`cdp`）；未知名报错（exit 2） |
| `--format human\|json` | `human` | human = 逐行 `probe: verdict detail metrics` + summary 行；json = stdout **单行**（诊断走 stderr） |
| `--allow-missing <probe>` | 无 | 可重复：列出的探针 skip 不再触发退出码 3（`cdp` 是首个真用者——CI 无 Chrome 机器上传 `--allow-missing cdp` 后 skip 不挡门禁） |

**退出码契约（冻结，CI 按它分流，勿解析 stdout 文案）**：

| 退码 | 语义 |
|---|---|
| `0` | 全部 pass |
| `1` | 任一探针 fail |
| `2` | clap 参数错误 / 未知探针名 / 非法 `--format`（用法错，与探针结论错开） |
| `3` | 任一探针 skip 且未被 `--allow-missing` 豁免 |

`--format json` 的 stdout 单行 schema（**键名冻结**：`probe`/`verdict`/`metrics`/`detail`；
`metrics` 内键随探针演进——**消费者只按 `verdict` 分流**，勿对 metrics 键做等值断言）：

```json
{"results":[{"probe":"worker","verdict":"pass","metrics":{...},"detail":"..."}],"summary":{"pass":7,"fail":0,"skip":0}}
```

CI 消费配方（只按 verdict 分流）见 `scenarios.md` 场景 86。

## 12. 运维要点

> 何时读我：服务跑起来之后的证书/日志/排障/升级。

### 证书生命周期

```bash
# 首次签发（三件：private.pem / public.pem / cert.jws）
cargo run -p oj-cert -- gen -o config --days 365
# 到期续签：用现有私钥重签（公钥不变，服务器无需换公钥）
cargo run -p oj-cert -- renew -k config/private.pem --days 365
```

- 私钥**仅签发端保管**；服务器只放 `public.pem` + `cert.jws`。
- CLI `--cert-path` / `--key-path` 仅覆盖路径，**不豁免校验**。
- 运行中替换证书文件 → **热加载**即时生效（无需重启）；重载失败保留旧状态并记 warn。
- 探测：`GET {base}/health` 实时返回证书状态（宽限/过期仍可访问，便于监控）：

```json
{ "status": "OK", "certificate_status": "valid|grace|expired",
  "certificate_expiry": "2027-01-01T00:00:00Z", "grace_remaining_secs": 123456 }
```

- 宽限语义：过期 → GET 全部 403（其余方法正常）；宽限尽再启动 → 进程退出。
  调大 `grace_days` 仅延长宽限、不改 `exp`。

### 热重载语义

| 变更 | 是否热生效 |
|---|---|
| dev 模式改 `api.ts` 及其依赖 | 是（mtime 版本化 specifier 失效缓存，下次请求用新代码） |
| release 同版本重建 dist（清场重写同目录） | 是（同样按 mtime 失效） |
| release 换版本（改锁指向新版本目录） | **否**——`dist/manifests.yaml` 仅启动时读取，需重启 |
| 证书 / 公钥文件被覆盖 | 是（notify 事件驱动，不轮询 mtime） |
| `config.yaml` | 否（重启生效） |
| `seed.sql` / `seed.<方言>.sql` | 否（仅启动重放） |
| `manifest.yaml` 新增/删除模块 | 否（重启生效） |
| schema.yaml / migrations 变更 | 否（重启或 oj migrate 生效；dev auto 在下次启动收敛） |
| `node_modules` 新增包 | 否（已加载包缓存于进程，重启生效） |
| `ext_boot.js` | **否**——装配期冻结 `file://…?v=<mtime>`，改了必须重启。启动日志会打印 `ext_boot: loaded <绝对路径> (<spec>)`，这是核对「跑的是不是改过的那份」的唯一依据 |

### 超时与资源

- 超过 `server.timeout` 的 handler 被 `terminate_execution` 强杀，HTTP 返回 408；
  被杀的 JsRuntime **丢弃不回池**，server 不崩、后续请求正常（这是对死循环的唯一熔断手段）。
- `RuntimePool` 最大空闲 16，负载后自动收缩；`pool_size` 等于并行请求上限
  （过高吃内存，过低排队）。

### PostgreSQL 语句缓存（v0.1.24，DBA 视角）

PG 插件会给**实际执行的 SQL 前置一段块注释签名** `/*oj:<形态>*/`（形态字母表 `t/i/f/b/m/u`，
分别对应字符串/整数/浮点/布尔/标记/无符号），使「同一条 SQL 文本 + 不同参数 Rust 类型」落到
**不同** prepared statement 缓存条目。这正是 v0.1.24 之前
`invalid byte sequence … 0x00` / `insufficient data left in message` 的病根：sqlx 的缓存 key
只有 SQL 文本，命中后会复用旧的 param OIDs。

- **可见性**：`pg_stat_activity.query` / PG 日志 / `EXPLAIN` 里会看到该前缀；`toSQL()` 与业务
  自己写的 SQL 字符串**不含**前缀。看到它请勿以为被篡改。
- **容量**：连接补了 `statement-cache-capacity=512`（条目数会随「SQL 数 × 参数形态数」增长）。
- **MySQL / SQLite 无此问题**（前者每次 execute 重发参数类型，后者无声明参数类型），故不打签名。

### 日志

`tracing-subscriber` 结构化输出：启动横幅（模块/路由表）、请求日志（方法/路径/状态/耗时）、
handler 内 `log.debug/info/warn/error(msg, ...kv)`。生产用 `RUST_LOG` 控制级别：

```bash
RUST_LOG=oj=info ./oj serve -c config.yaml --api-path dist
```

访问日志目录见第 10 章 `logs_dir`。

冷启动排障（v0.1.127）：serve 启动逐相位打印累计耗时到 `stderr`（不受 `RUST_LOG` 影响）——
`oj: startup: migrate gate (auto|verify) …`、`seed replay …`、`fixtures …`、`ext_boot prewarm …`、
`route tables …`，listening 行追加 `startup …` 总耗时（自进程装配起算）。排「重启越来越慢」先看这组数；
`oj exec` 不打印启动横幅与 audit unrestricted 告警（`oj serve` / `oj test` / `oj migrate` 输出不变）。

### 排障表（高频条目）

| 症状 | 原因 | 处置 |
|---|---|---|
| 启动报 `missing manifest.yaml` | 首层子目录缺清单或残留空目录 | 补齐 / 删除空目录 |
| 启动报 `manifest name "x" != directory name "y"` | `name` ≠ 目录名 | 对齐 |
| 启动报 `manifests.yaml … run oj build first` | release 锁缺失/损坏/指向不存在版本 | 跑 `oj build <module>` |
| 404 | 无对应 api 文件，或穿越/非法段 | 核对路径与 `-b` 前缀；release 确认模块在锁内 |
| 405 `method 'del' not exported` | DELETE 请求但没导出 `del`（不是 `delete`） | 改导出名 |
| 500 信封含 `api.ts` 字样 | TS 编译/解析错误 | 看 msg 定位行号 |
| 408 | handler 死循环/超时 | 查死循环，或调大 `server.timeout` |
| 413 | 超 `max_upload_bytes` | 调上限或压缩上传 |
| GET 全部 403 `certificate expired` | 证书进入宽限/过期 | 替换证书文件（热加载即时生效）；查 `{base}/health` |
| 启动报 `certificate …` 系列错误 | 缺路径/密钥不匹配/JWS 格式错 | 见第 10 章证书门禁；`oj-cert` 重签 |
| 启动报 `redis 'default': …` | Redis 不可达（fail-fast） | 起 Redis 或核对 URL；不想依赖就注释掉 `redis:` 段 |
| 400 `missing tenant header` | `tenant.enable` 且未带租户头 | 客户端补 header |
| 401 `missing or invalid bearer token` | auth 启用且路径不匿名 | 走 `/auth/login` 换 token |
| 500 `transaction already active` | 嵌套 `db.tx` | 合并为一个事务回调 |
| 日志 `open transaction … rolled back at request end` | `db.tx` 漏 await | 修 handler；数据已按未提交丢弃 |
| 500 `db session: cross-request transactions are disabled (set db_session.enabled: true and declare db_session.allow)` | `db_session.enabled` 缺省为 false（能力不存在） | 按文案开 `db_session.enabled: true` 并配 `allow`（见 `db-guide.md` §4.5） |
| 500 `db session: not granted to this caller (module=…, roles=…, tenant=…, source=…)` | `db_session.allow` 四维都没命中该主体；或运行期被撤权 | 按报错里的维度补 `allow`；撤权即刻生效（每个 op 重判），无需重启 |
| 500 `tx session tx_ab12_… not found (unknown, expired, or owned by another caller)`（未知 / 他人 / 畸形 id **同一文案**） | id 拼错、已 commit/rollback、已被回收，或跨主体使用 | 核对 id；id 是 **bearer 凭据**——日志/报错只回显 `tx_ab12_…` 前缀，别把完整 id 打进前端日志。自己的已结束会话会得到更具体的 `tx session … is closed (commit); …` / `expired (idle_timeout); it was rolled back` |
| 500 `db session: BEGIN is not allowed inside a cross-request transaction (use db.session.commit/rollback to end it)` | 在会话里手写事务控制/会话状态 SQL（MySQL 隐式提交会让 rollback 变假回滚） | 改用 `db.session.commit/rollback`；`SET`/`USE` 类语句放会话外 |
| 500 `db session is attached to db 'x', not 'y' (detach first)` | attach 后跨别名查询：一个会话只锁一个连接/别名 | 先 `db.session.detach()`，或用原别名 |
| 500 `db session lifetime exhausted during query` / `… while waiting for the connection` | 单会话超过 `max_lifetime_secs`（或在等连接时耗尽） | 拆批/缩短事务；进程内还停在事务里的长查询会被判死并 **回滚丢弃**（不归还连接） |
| 日志 `DB_SESSION_TIMEOUT` / `DB_SESSION_DISCARD` | reaper 回收空闲/超寿命会话（已 rollback）；后者是别名被 `db.client.delete`/`reRegister` 或世代号变化 | 长流程要续期就在每步之间 `db.session.touch(id)`；别把会话当持久存储 |
| 开了会话后同别名其它请求卡住（sqlite） | sqlite 池只有 **1** 条连接，会话独占它 | 装配期已 warn；跨请求事务用 `mysql`/`postgres` 别名 |
| `bus.publish` 收不到广播 | bus 缺省为进程内，跨实例不互通 | 发布与订阅须同实例 |
| `GET {base}/…/ws` 404 | release 未重新 build，或 URL 含版本段 | 先 `oj build`；release URL 为 `…/news-0.1.0/ws` |
| 改 `api.ts` 不生效 | release 下 dist 未更新 / 换版本未重启 | 同步 dist；必要时重启 |
| `blob not configured` / `es not configured` | config 无对应段 | 加 `blob:` / `es.endpoint` |
| 启动报 M004 / 迁移账本落后 | release verify 门禁：有迁移未应用 | 先 `oj migrate -c config.yaml -d dist` 再启动；非 default 库加 `--db <name>` |
| 500 报跨模块表访问被拒 | `ownership_guard: deny` 且未声明 deps | manifest 补 `deps:`；或临时 SQL 注释 `/* oj:allow-table=x */` |
| `oj schema diff` exit 1 | 声明与实库漂移（D001/D002） | 按输出对齐 schema.yaml 或补迁移；存量库用 `oj migrate --baseline` |
| `oj migrate` 报 `--db "x" not declared in config (db keys: [...])` | `--db` 的库名不在 config `db:` 段（工具**不**回落 default，防迁错库） | 按报错里的 `db keys` 核对拼写；多库逐 profile 各跑一遍 |
| `oj migrate --with-seed` 报 `seed <模块>/<文件> 第 N 条语句被 --with-seed 运行期门禁拒绝：语句类型 … 不在白名单` / `非幂等 INSERT（… 方言）` | 新入口 fail-closed 白名单只放行幂等 INSERT；seed.sql 里有 DDL / UPDATE / DELETE / REPLACE / PRAGMA / ATTACH / 事务控制 / `INSERT … SELECT` / 裸 `INSERT`，或 INSERT 不带幂等写法（v0.1.125） | 把 seed.sql 改成幂等 INSERT（`INSERT OR IGNORE` / `INSERT IGNORE` / `ON CONFLICT DO NOTHING` / `ON DUPLICATE KEY` / `OR REPLACE`）后重跑 `oj migrate --with-seed`；或去掉 `--with-seed` 交由下次冷启动重放。全量预扫命中即零行落库 |
| `oj migrate --with-seed 失败：…` / `--with-seed: seed 重放失败（详见上方 stderr 诊断）` | 迁移已成功提交但某模块 seed 执行失败（表不存在 / 约束冲突 / 方言不支持），整条命令退非 0 | 看 stderr 前置诊断点名的模块 / 文件 / 语句；修复后重跑本命令（幂等、安全重试），`--format json` 的 `seed.results[]` 里 `ok=false` 携脱敏、裁剪原因 |
| 同时传 `--with-seed` 与 `--baseline` | clap 参数冲突（两者互斥：baseline 只记账不执行，不该连带灌 seed） | 去掉其中一个；存量库接入用 `--baseline`，要灌 seed 单独再跑 `oj migrate --with-seed` |
| 启动报 `ext_boot: …` 并拒启 | ext_boot.js 语法错/导入失败/顶层 await 抛错 | 看报错定位；改完重启 |
| 启动没打印 `ext_boot: loaded` | 文件不在 config.yaml 同目录，或文件名不是 `ext_boot.js` | 挪到 config 同级；核对文件名 |
| 改了 `ext_boot.js` 没生效 | 不做热重载，装配期已冻结 spec | 重启进程 |
| `ext_boot.js` 里 `await` 报 SyntaxError | 文件无 import/export，被 CJS 启发式包进非 async 函数 | 加一句 `export {};` |
| `ext_boot.js` 里 `import "ext:core/ops"` 失败 | deno_core 硬拦，设计如此 | 用已有全局组合；要新 op 属改 bootstrap |
| 运行期偶发 500 且 msg 含 `ext_boot` | boot 依赖外部服务抖动，或文件被删/替换 | boot 改为幂等无外部依赖；恢复文件后重启 |

| `http sso not configured` | `http_sso:` 段缺省 | 加段即启用；不用就别调 `sso.providers` |
| 400 `unknown sso provider: x` | provider 未命中 `http_sso` 已配置名 | 核对 config 键名与请求 `provider` |
| 启动报 `http_sso.x: … must be https` | 非 https 上游且未 `allow_http` | 上游改 https，或内网联调显式 `allow_http: true` |
| 409 `version conflict` | versions 乐观锁：`expect` 与当前 head 不符，或并发双 commit 撞 UNIQUE | 重读 head 重试；不带 `expect` 即 last-write-wins |
| `diff too large (line budget exceeded)` | versions.diff 修剪后格子数超 4M | 缩小对比范围或整删整加 |
| `search.ensureIndex: DDL inside db.tx` | ensureIndex 在 `db.tx` 内调用 | 移到事务外（MySQL DDL 会隐式提交调用方事务） |
| `search.*: call ensureIndex('t') first` | index/remove/query 先于 ensureIndex | 先 ensureIndex（进程内每表一次） |

完整排障表见 oj 仓库 `docs/ops-manual.md` §7（github.com/everpan/oj-bin）。

### 插件升级与回滚

- 插件替换用 `.new` / `.bak` **原子换名**；升级前 `cargo xtask plugin <name> --check`
  预检（ABI / 身份 / semver / 符号）。
- **ABI bump 部署顺序：先升插件到新 ABI 并验证，再升宿主**（或同版本原子升级）。
  升级窗口内可用 `plugins()` 自省核对（第 6 章）。
- 多版本共存回滚（代码）：`dist/` 内旧版本目录不被构建清除，回滚单模块 =
  把 `dist/manifests.yaml` 该模块指回旧版本 + 重启 serve（锁仅启动时读）。
- 回滚（二进制）：换回上一版打包产物；保持二进制与 `dist/` 同版本发布。
- 升级前备份 sqlite 数据文件（`db.default` 路径）；配了 Redis/ES 的实例，它们的可用性
  进入启动契约（fail-fast），发布/巡检时先确认可达。

## 13. 安全红线与已知限制

> 何时读我：任何写 SQL / 拼路径 / 处理上传的时刻；发布前自查。

### SQL 注入红线（置顶，不可违反）

- **动态标识符（表名/列名）只来自 `db.table()` 查询构造器**（SchemaRegistry 白名单），
  **绝不来自 JS 字符串**。
- **值只通过绑定参数传递**（`db.query("... where id = ?", [id])` 或构造器的 `value`），**绝不字符串拼接**。

```ts
// 正确：标识符走构造器，值走绑定参数
const rows = await db.table("account").select(["id", "name"])
  .where({ field: "id", op: "eq", value: id }).all();

// 正确：裸 SQL 也必须参数化
await db.query("select id, name from account where id = ?", [id]);

// 错误：字符串拼接值（注入入口）
await db.query("select id from account where id = " + id, []);   // 禁止
```

排序/过滤白名单同理：构造器的表、列、可排序列都经白名单校验，绕过即失守。

### 路径安全

- 路由路径里的 `..` / `.` / `\` / NUL / 空段 → 404；静态兜底与 blob key 先 percent-decode
  再校验——解码出 `/`（`%2F` 走私）、`..`（`%2e%2e` 走私）同样 404。
- 路径参数（`http.param` / `http.params`）**已解码**（可含 `/`、`..` 字面）——仅用于
  参数化查询与类型转换，**勿拼接文件路径 / URL**。
- blob key 白名单：按 `/` 分段，`.` / `..` / `\` / NUL / 空段拒绝。下载路由
  `{base}/blob/{key}` **公开免鉴权**——不要把需鉴权的对象放进去。
- import 解析结果钳制在 project root 内，`..` 逃逸报错（第 5 章）。
- manifest 的 `prefix`（v0.1.85）与模块 `name` 是**进路由 pattern / 产物目录名**的
  仓库内容：发现期即过形状白名单（`prefix` 分段禁 `.`/`..`/`\`/空段；`name` 限
  `[A-Za-z0-9_-]`），且前缀全局唯一——不把合法性检查留到运行期。
- handler 链段名（嵌套组，v0.1.64）禁 `/`、空段与 `__proto__`/`constructor`/`prototype`：
  内省期权威校验，运行期 driver 与 release `from_entries` 双保险——手改 `routes.js`
  注入这些段 → 记 failure 不注册（dev）/ 启动失败（release）。

### v0.2 已知限制全表

| 限制 | 说明 / 绕行 |
|---|---|
| `_system/config` 写门禁的角色契约（v0.2.2 显性化） | 判权读 **JWT payload 顶层的 `roles` 数组**（auth 守卫验签产物原样透传 payload `roles`；payload **缺** `roles` 键按 `[]` 解码，不再 401）：签发方必须经 `jwt.sign` 的 `roles` 一等参数携带角色；按「roles 走 DB/资料接口、不进 payload」口径签发的生态方对**全部写/触发端点**（PUT / DELETE / POST 含 `?revert` / `?rollback` / `?force=1`）恒 403，文案自带自诊：`role superadmin required (token payload roles=[…], expected ["superadmin"] in JWT payload; sign via jwt.sign roles)`。门禁语义不放宽（远程 DB DSN 下回环豁免 = 本地提权面）；角色撤销即时性 = access TTL，更细判权在业务 handler 内查库。可选临时通道（运维铸签）未提供——押后项 |
| `bridge.call`（v0.1.131）非流式 + 深度 1 + `oj test` 同样可用 | 进程内 dispatch 整体缓冲（响应 64 MiB / 30s，超限 502）；**请求体同限 64 MiB**（v0.1.136，超限抛 `bridge.call: request body exceeds the 64 MiB dispatch cap`——dispatch 是第三条入站通路，不得绕开入站 413）；打保留端点（health/plugins/mcp/rpc）方法不匹配回 **405 + `Allow` 头**、HEAD 按 GET 语义空体（v0.1.136，与 HTTP 面一致）；嵌套（dispatch 目标再 call）503；`oj test` 走 `App::from_config` 真管线可用（有真副作用）；只有裸嵌入式 Bridge 才抛 `dispatch not available`。SSE/长下载转发走 `fetch` 出进程；编排链压扁成一次直达 |
| svc 凭据自动轮换（R6，v0.1.132；评审收口 v0.1.133）边界 | 宽限 24h 固定（无配置项）；服务端主动续签（`rotates_at`/`rotation_policy`）未做——消费方惰性 rotate 已覆盖诉求；「永不过期」另立 R 项；新 jti 过 SvcGate **即时可见**（miss 穿透重查——否则轮换后新 bearer 要等满 30s TTL，"无感知续期"不成立）；伪造/未知 jti 记 2s 负缓存（v0.1.136 细化：**窗内只抑全量扫描**、miss 走 PK 点查
`WHERE jti = ?`/`$1`（方言感知占位符，绑定参数）——探测不放大全表扫，窗内新签发 jti
即时可见；并发 miss 经单飞锁双检，全窗至多一次全扫）；吊销/宽限移出仍 ≤30s 生效；并发 rotate 由条件 UPDATE 栅栏收口（行锁串行化，后到者 0 行 → 409，不产生两行 active）；明文 token 落库后暴露面 = create 响应 + svc 自认证 `current`（**只认当前 active bearer**，v0.1.136——宽限中的旧 bearer 也 40311，被轮换凭据无权读出新令牌；admin list 永不回显）——**整表即凭据，库导出/备份按凭据物料管控** |
| ~~相对 `require("./x")` 不支持~~（v0.1.30 已支持） | 相对 require / JSON 模块 / 循环 require 均可用；`exports`/`conditions` 与 pnpm 布局完整支持。残留限制：`exports` 的 `types`/`browser` 条件不命中；CJS `module.exports` 替换函数式写法启发式识别 |
| blob multipart 预签名（v0.1.30） | `blob.uploadUrl` 的 multipart 形态暂返回 Err（object_store 无 multipart presign API）；单发 PUT 预签名 + `PUT {base}/blob/{key}` 直传路由（≤1 GiB）已覆盖大文件场景，>100MB 分片需求出现再补 |
| build 剥 `.route` 仅识别语句起始的标准赋值写法 | `fn.route = "…"` 顶层标准写法可用；花式写法可能漏剥 |
| 嵌套 handler 组上限 4 层、`route` 为保留键（v0.1.64） | 链长 >4 或自引用（`a.self=a`）内省期即失败；组对象的字符串 `.route` 是本层前缀声明，故子组不能命名 `route` |
| `.schema` 顶层只允许四通道（v0.1.70） | 白名单 = `params`/`query`/`body`/`response`，其余键装配期硬失败（旧版静默忽略 = 接口裸奔）。报错带 method/pattern/handler/文件；**不要**用 `schema_validation: false` 绕 |
| `.schema.response` / 平级 `.response` 运行期**不校验**（v0.1.70；平级声明位 v0.1.72） | 只作文档与生成真源（产物带 `x-oj-response-enforced: false`）：少返回字段不报错、不裁剪。`json.raw`/`json.stream`/`json.sse` 端点无信封，**不要**声明 `response`。出参四个声明位并存时优先级：动词 `.response` > 组 `.response` > 动词 `.schema.response` > 组 `.schema.response` |
| `oj openapi` 生成期审计 + `operationId` 唯一（v0.1.70） | 非法 `.schema`（含拼错通道）在生成期即失败，不再进 spec；`/user/profile` 与 `/user-profile` 派生同名 `user_profile_get` → 报错（下游按它命名符号会互相覆盖） |
| npm 依赖不打包进 tgz | 发布物需自带 `node_modules/` |
| 旧版本目录不自动回收 | 锁不指向即为死数据，手工删 |
| 端口 <1024（如 778）属特权端口 | 需 root 才能 bind，用 ≥1024（默认 `9778`） |
| `_system/config` 审计只覆盖 oj 通道的写动词（v0.2.3） | PUT/DELETE/暂存/revert/rollback/触发（含 POST 与 JS `server.reloadConfig`，记 `reload` 行）与 `oj config init` 导入均落 `_oj_config_audit` 服务端流水；**SQL 直写配置表不产生流水**（绕开 oj 的路径审计不到——表级写权限只给 oj 服务账号，属部署纪律）；审计 `patch` 已脱敏（无明文密钥），需要明文取证走库表 `value_json` 侧的 DB 备份链路 |
| `_system/config` 元数据读门禁（v0.2.3） | `workers[]`（含 pid）/`leader_status` 与 `platform` 段（`doc.platform`/`pending.platform`）仅 `superadmin`；普通认证用户**字段省略**（非 403）——只读 `doc`/`generation` 的消费方无感，按字段存在性判断拓扑的脚本须用 superadmin 凭据 |
| `config_path` 回显对 `-c DSN` 恒打码（v0.2.3） | `GET {base}/_system/health`（匿名可访问）与 `GET {base}/_system/config` 摘要回显的 `config_path` 对 DSN 形参数恒为 `scheme://user:******@host/…`——按它定位配置文件的运维路径请改用 YAML 模式或部署清单 |
| `.tsx` / `.mts` 不转译 | 直通 V8；统一用 `.ts` |
| 本地导入目标必须是 `.ts` | `./x.js`、`./d.json` 在产物里没有对应文件（只转译 `.ts`）→ `oj build` 直接失败 |
| 别名只能在**模块内**用 | 模块外的文件（`tests/` 用例、`src/tasks/` 任务池）没有模块根可锚定 → 继续用相对路径 |
| 跨模块别名必须声明 `deps` | 别名跨模块引用省略 `manifest.deps` → S008 fail（既有**相对**跨模块引用不追溯） |
| `manifest.yaml` 只能出现在模块根 | 嵌套声明会改写 `#` 别名的锚点 → S008 fail |
| tasks 池禁用别名 / 不得越池根 | 任务池是非版本化资产（只镜像 `dist/<tasks.dir>/`），无法绑定模块版本 |
| web 挂载无目录列表 / Range | 未知扩展名按 `application/octet-stream`；SPA 深链回落需挂载显式 `spa: true`（v0.1.58 起逐挂载，默认关——静默把 404 变 200 会掩盖错配，见 `scenarios.md` 场景 2）；HTML 缓存头可配 `server.html_cache_control`（v0.1.25，只作用于 HTML）；ETag/压缩/默认缓存 v0.1.116 起内建（见 `server.static:` 配置参考与限制表）；Range 仍经前置反代补；web 挂载仅 GET/HEAD（其余方法 405） |
| 静态压缩与默认缓存（v0.1.116 OJ-9/10） | 默认开：br>gzip 协商 + 压缩产物落盘缓存（`server.static.compress_cache_dir`，派生数据可整删；只读根设 `""` 走纯内存直压）+ 两档制缓存（哈希段→immutable 一年、**其余 no-cache 恒校验**——`config-production.js` 类纯字母词不会被误钉）。前端缓存层/CDN **必须按 `Vary: Accept-Encoding` 分键**，不能确认就 `server.static.compression: false` 让前置层独揽压缩。`off`/`none` 逐字节回退 v0.1.115 |
| API HEAD 镜像 GET（v0.1.116 OJ-11） | 仅声明 `get()` 的端点 HEAD 不再 405：以 GET 语义贯穿（`http.method` 见 `"GET"`）、同状态码/同头/空体、显式 `head()` 恒优先、非安全方法 405（带 `Allow`）。**HEAD 真实执行 handler**——重查询/副作用随探针触发，探针选轻路由；按状态码族判活（401≠服务不可用；过期期 HEAD 同 403）；`HEAD /blob/{key}` 维持 404，下载型健康检查用 `/health` |
| 入站传输协议（v0.1.118） | 明文端口上 **h2c（HTTP/2 prior knowledge）与 HTTP/1.1 共存**，零配置（服务端按连接前导自动识别）。仅 prior knowledge——无 `Upgrade: h2c` 升级路径，升级式客户端（普通 `curl --http2`、浏览器）按 HTTP/1.1 完成，不报错。**进程内无 TLS 终结**：浏览器场景的 h2 由前置反代（nginx/caddy）TLS-ALPN 承担。WS 握手必须走 HTTP/1.1（无 RFC 8441），见第 4 章「ws.ts」注 |
| 多挂载（v0.1.58） | 同类前缀归一后重复 → 启动报错；挂载目录缺失/非目录 → 启动报错；命中挂载内 miss **不跨挂载**回落；`spa` 逐挂载显式（配对 web 恒无回落）；`html_meta`/`html_cache_control` 是全局键、按命中挂载根生效 |
| search 引擎原生 FTS（v0.1.61） | sqlite trigram 对 **<3 字符查询静默零命中**（共享模块自动 LIKE 回退）；sqlite 实现仅支持整型自增 PK（外部内容表只认 rowid）；`sql_guard: deny` 模式与 FTS 裸查询互斥（deny 部署要么关守卫要么不用 search）；mysql InnoDB FULLTEXT 同事务可见性需实测（文档含糊区）；score 为引擎原始分不可跨引擎比较；`docs_fts*`/`oj_ver*` 影子表会进 `oj schema diff` 的 D002 噪音；pg 实现 v0.1.68 修复（自写 `$n` 与统一占位符计数校验冲突 + `ts_headline` 签名错——highlight 的 fragments 键为 `_doc` 文档级片段）；短词回退大小写三方言一致（pg 用 `ILIKE`，v0.1.68 起） |
| 动态 meta 每次 HTML 请求**多派发一次 JS** | `server.html_meta_handler`（v0.1.25）：每次送 HTML 都调一次该 handler（无缓存层）。高流量站点请让 handler 只读缓存/轻查询，并用返回的 `cache_control` 让中间层替你挡住重复请求 |
| release 下 WS URL 含版本段（v0.2） | `…/news-0.1.0/ws`，与 dev 的 `…/news/ws` **不同源**；客户端发现 WS 地址时按环境拼（勿硬编码）。WS 路径不做 `_name_` → `{param}` 转换（`_id_/ws.ts` 是字面段）；新增/删除 `ws.ts` 需重启（dev 无文件监听）。WS 不在路由表与 `openapi.json` 内，唯一权威面是启动打印的 `ws: N mount(s)` 清单 |
| `{base}/mcp`、线路 A 产物的已知边界（v0.1.110） | stateless 子集：无 session 恢复/sampling/roots；SSE 流式 handler（`json.stream`/`json.sse`）经 MCP 调用恒 isError「streaming endpoint」；tool 名 = 净化 operationId（`[^a-zA-Z0-9_-]`→`_`，>64 截断 + 散列后缀），契约任意深度 `$ref` → 生成失败（须内联）；线路 A 是文件型快照——路由变更须重跑 `oj mcp`，线路 B 则每次请求读活路由表 |
| expose 三态的客户端策略（v0.1.134） | `routed` 下 `tools/list` 只回 `oj_search_tools`/`oj_list_groups` 两个元工具——**spec 允许 call 名不在 list 内**，但只认 list 白名单的客户端看不到业务工具（warden/Codex 先例；调用面业务直呼不变）。`grouped` 的分组面在 `_meta` 扩展位（反域名点分键），result 顶层**无**新键——严格客户端 `FAIL_ON_UNKNOWN` 安全 |
| `oj_search_tools` 检索口径（v0.1.134） | 大小写不敏感**子串**匹配（非分词/语义检索）：score = name 2 / description 1 / group 1，score desc + name asc；limit 缺省 10 钳 50；检索与 tools/list 同一**展示裁剪后**集合——无权≡不存在同形状（防探测；隐藏上下文占用，不隐藏存在性：被裁 tool 直呼 403、未知名 -32601）。线路 A 快照面为全量 tools（无 per-request 裁剪，act/scopes 仍在执行侧拦） |
| `db.tx` 每请求至多一个；嵌套报错 | 合并事务回调 |
| `db.session` 缺省**关闭**（v0.1.95） | `db_session.enabled: false` 时该能力不存在——`db.session.begin()` 直接报错点名怎么开（兼容优先，不做隐式放行）。开启须过装配期 fail-loud：`allow` 四维不能全空、`max_sessions`/`max_per_owner` 非 0、`max_per_owner ≤ max_sessions`、`idle_timeout_secs` 非 0、`max_lifetime_secs ≥ idle_timeout_secs` |
| `db.session` = 一个 id 锁**一个别名**的一条连接 | attach 后跨别名查询报 `attached to db 'x', not 'y' (detach first)`；换别名须先 detach。会话内**禁止**事务控制/会话状态 SQL（`BEGIN/COMMIT/ROLLBACK/SAVEPOINT/RELEASE/START/SET/USE/ATTACH/DETACH/PRAGMA`）——MySQL 的隐式提交会让 `rollback()` 变成假回滚，故一律拒绝而不是"尽力而为" |
| `db.session` 与 `db.tx` 互斥；`db.stream` 不可用 | 请求内已 attach 会话 → `db.tx` 报 `cannot nest inside it (detach first)`；反之 `db.tx` 存活时 `db.session.begin()` 报已有请求内事务。会话内 `db.stream` 按事务目标处理（`not supported (streaming queries run on the connection pool only)`），大结果集请分页 `db.query` |
| `db.session` 生命周期由 host 管，**不自动提交** | 空闲 `idle_timeout_secs`（默认 300s）/ 总寿命 `max_lifetime_secs`（默认 1800s）到期 → reaper 先 `ROLLBACK` 再丢弃（日志 `DB_SESSION_TIMEOUT`），连接**不归还**（状态不可信）。容量满时拒绝新会话，绝不驱逐他人会话。id 是 **bearer token**：未知 / 他人 / 畸形 id 一律同一文案，日志只打 `tx_ab12_…` 前缀 |
| `db.stream` 仅非事务目标 + 后端能力分档（v0.1.37；v0.1.38 起插件后端真流式） | 在 `db.tx` 内调用报 `db.stream within an active transaction is not supported (streaming queries run on the connection pool only)`。核心 sqlite/mysql/postgres 连接与 `oj-db-mysql` / `oj-db-postgres` 插件后端**真流式**（逐行拉，内存恒定）；没有逐行能力的后端**回落 `db.query` 全量**（内容等价、不报错，仅失去内存优势）；彻底不支持时报 `backend does not support streaming`，改走 `db.query` 分页 |
| 流式取消（`signal`）= 干净提前结束（v0.1.39；v0.1.42 起 pg/mysql 真取消） | abort 后**停止后端拉取**（有界行缓冲背压），缓冲行交付完即 done。**第一方插件 `oj-db-postgres`/`oj-db-mysql` 在 `postgres://`/`mysql://` DSN 下走专用连接，取消 = `pg_cancel_backend`/`KILL QUERY` + 断连 → 服务端查询立即终止（真取消）**；core（sqlite）与 Any 回退路径为协作式（批间生效）。已回调的行不回滚 |
| `db.export` 任务式导出（U-18，v0.1.104）：发起即返 taskId，自驱消费任务落 blob | `await db.export({sql, params?, format:"csv"\|"jsonl", fileName?, maxBytes?})` → `{taskId}`（开游标轻、查询下推异步，大结果集 200ms 内回执）；`db.exportStatus(taskId)` 轮询 `{taskId, state:"running"\|"done"\|"failed"\|"cancelled", alias, rows, bytes, truncated, truncatedReason, startedAtMs, finishedAtMs, error, blobKey}`；`db.exportCancel(taskId)` 幂等（半成品经 put_stream_abort 清，防 s3 orphan parts）。配额：全局 4 / 每主体 2（`db_export:` 段，错误文案区分「全局满/本人满」）；**maxBytes 超限 → failed（不静默截断）**；`max_rows` 策略截断 → done + `truncated:true` + `truncatedReason:"max_rows"`（错误 ≠ 策略双轨）。产物 key = `export/<taskId>.<ext>`（随机不可预测），TTL 24h 宿主清扫（live 任务豁免，`db_export.ttl_secs/sweep_interval_secs` 可调）；local 首方下载带 Content-Disposition 原名（`fileName` 存 sidecar），s3 腿尽力（无此元数据）。重启后旧 taskId 一律 not found（不是 failed）；他人 id 不可见（bearer 语义，日志只出前 8 字符）；发起/终态落审计事件（SQL 全文不入审计） |
| `db.export` 与 REQ-05 护栏的分工（v0.1.104） | 导出是**长任务**：不吃 `statement_timeout_ms`（合法导出天然超语句窗口——超时竞速只罩「发起→开游标」的同步段）；`max_result_bytes` 是查询响应闸、导出自己的闸是 `maxBytes`（产物字节）。导出与 db.query 同门过 db_access 判权 + `max_rows` 策略截断可见化。`format` 只注册 csv/jsonl，未知格式报 `OJ_DB_UNSUPPORTED`（`e.data.capability="format"`，含 format 值）；xlsx/parquet = 格式注册表扩展位，本期不做 |
| `oj-db-jdbc` 泛型 JDBC 后端（v0.1.141） | `jdbc:` DSN 接达梦/金仓/Oracle/H2（sidecar：cdylib spawn Java 桥进程，NDJSON over stdio，目标机需 Java 11+）。方言恒 `"jdbc"`：**生成 SQL 全门控**——构造器/`listTables`/`nextSeq`/`oj migrate`/seed/`db.import` 报 `OJ_DB_UNSUPPORTED`，正面路径 = 裸 `db.query`/`db.exec`（`?`）+ `db.stream` + `db.export`（导出走流式泵照常可用）。DECIMAL/NUMERIC scale>0 回 string、scale==0 走整数族；`''` 读回驱动特定（达梦实测原样保留）；信封内嵌 `ENC[...]` 不解密——config 静态 DSN 整串 `oj secret seal`。慢查询钉死（非 stream 无取消，给 `socketTimeout`）；LOB 单列 16MB；随包三件套（自包含 shaded）可同目录共处、非自包含驱动建议单厂商（v0.1.144 实测口径）；DuckDB 全量内存无流式 + 约束冲突无 SQLState 落 internal 兜底 + DDL 计数 -1（均为 v0.1.144 实测钉死）。完整手册见仓库 `docs/devkit/plugins/jdbc.md` |
| `db.cancel` 跨请求取消（v0.1.96；v0.1.114 起受理池执行） | `executionId` 来自 `db.stream` 的 `onOpen`/`executionId()`，或带 `onOpen` 回调的 `db.query`/`db.exec`；同一主体任意请求可消，重复取消幂等。流：取消后发起方**下一次拉取抛错** `db stream exec_… was cancelled via db.cancel`（不是静默 done）；池执行：reject `OJ_DB_CANCELLED`。未知/已结束/他人 id 一律 `execution exec_… not found`（不泄露存在性，日志/错误只出前 8 字符）。见 `db-guide.md` §3.1 |
| REQ-11 执行回调面（v0.1.114）：`db.query`/`db.exec` 的 `opts.onOpen`/`onProgress` + `db.stream` 的 `opts.onProgress` | 进度相位 `sent`→`fetching`→`done`（done **恒发一次**、必含行数/受影响数；同相位 100ms 节流）。带 `onOpen`/`onProgress` 即走 begin/poll/take 登记模型（= 跨请求取消入口，`onOpen` 拿 executionId）；不带回调维持原直路返回形态（挂断联动登记面同样覆盖，见 G2 行）。`onOpen` 抛异常只记 warn、**不杀执行** |
| REQ-11 G2 挂断即取消（v0.1.114，**尽力而为**） | HTTP 客户端断开（真 FIN）→ 按请求的执行登记尽力取消在飞执行。**已提交的结果不写回**（客户端已走）；pg/mysql in-flight 语句经 `pg_cancel_backend`/`KILL QUERY` 尽量真杀（被取消的连接报废、绝不回池）。v0.1.114 起**直连池 `db.query`/`db.exec` 全量登记**（含无回调直路）——挂断取消覆盖全部池执行；不覆盖 `db.tx`/`db.session` 会话内执行（无请求 token）与 WS/内部派发（不挂 guard）；sqlite 无服务端语句 = 客户端早停 |
| REQ-11 取消的错误口径：`OJ_DB_CANCELLED` vs `OJ_DB_TIMEOUT`（v0.1.114） | CANCELLED = 主动取消（`db.cancel`/挂断联动）：`retryable=false`、`sessionDisposition=close`（连接报废）；TIMEOUT = 预算到点：`retryable=true`（重试合法）。分流按 `retryable`，勿按文案猜。插件轴 `exec`（DML）取消不可达——插件 `query_cancelable` 经宿主侧 stream vtable 真杀，exec 真杀记 **ABI 13 车**（见 `db-guide.md` §11.6.5 错误码表） |
| `db.import` 任务式批量导入（REQ-12，v0.1.115）：发起即返 taskId，自驱 consumer 分批落库 | `await db.import({table, blobKey?\|rows?, format:"csv"\|"jsonl", columns?, mode?, conflictKeys?, batchSize?, header?, onError?, maxErrors?})` → `{taskId}`（`imp_` 前缀，与 `exp_`/`exec_` 隔离）；`db.importStatus(taskId)` 轮询 `{taskId, state:"running"\|"done"\|"failed"\|"cancelled", alias, table, rows, errors, bytes, samples?, startedAtMs, finishedAtMs, error}`；`db.importCancel(taskId)` 幂等。源：`blobKey`（blob `read_range` 1MiB 窗口流式读）或内联 `rows`（≤ `db_import.max_rows`，登记前拒）。**守卫**：sql_guard 下目标表已登记且 tenant-scoped → fail-closed——Warn 档 `OJ_DB_UNSUPPORTED`（`e.data.capability="import_under_guard"`）、Deny 档报 `import_under_guard`；Deny + 未登记 → 拒（同裸 SQL「cannot verify tenant scope」）；放行绝不宽于等效裸 INSERT。replace = 先删后插，truncate 同档（`allow_ddl` + 危险写确认 token）。配额：全局 4 / 每主体 2 / max_rows 100 万 / max_bytes 512MiB（`db_import:` 段；超限 failed 点名键，不静默截断）。格式只注册 csv/jsonl。标识符只走 `quote_ident` + SchemaRegistry 白名单，csv 表头只用于列序匹配（与登记列名不符 → 参数错误 fail-fast）。审计 `db.import.start/done/failed/cancelled` 全量；他人 id 不可见（bearer，日志只出前缀）；重启后旧 taskId not found。见 `db-guide.md` §3.4 |
| `db.import` 方言路径与事务语义（REQ-12，v0.1.115） | 全部多值 INSERT 全参数化。append 直插；upsert = PG `ON CONFLICT (keys) DO UPDATE` / MySQL `ON DUPLICATE KEY UPDATE`（**要求表上有唯一键**，缺 → 参数错误）/ sqlite `INSERT OR REPLACE` 仅 `conflictKeys=["rowid"]`；replace = 显式 `DELETE` + 多值 INSERT（单事务；不用 `REPLACE INTO`——FK 语义不同）。批收敛按方言变量上限/列数——PG/MySQL 65535、**sqlite 32766**（7 列宽表默认批压到 4680 行/批）。**sqlite append/upsert 全单事务**（性能关键）：cancel/fail 整回滚 `rows=0`、库空——**与网络方言「已提交批保留」语义不同，跨方言代码勿假设 rows>0**。skip 模式批内逐行 INSERT：坏行进 `samples`（≤20，`line`=源文件绝对行号含 header 偏移，1-based）行不落库继续，`errors > maxErrors`（默认 10）→ 整任务 Failed；abort（默认）批错 → 整批回滚 Failed，网络方言已提交前序批保留（`rows`=已提交）。cancel 批间协作：已提交批不回退。append 不误称幂等（重复导入 = 约束错照常）；幂等只由 upsert/replace 承担。实测 500k×10 CSV：PG 1.8s / MySQL 3.3s（预算 <60s） |
| `db.client` 配额三件（U-7，v0.1.97） | ① 同主体登记数达 `db_client.max_per_owner` → register 报 `per-owner cap N reached`（delete 释放）；② 动态库全局流预算达 `db_client.max_streams` → `db.stream` 报 `stream budget exhausted`（随流结束自动释放，不排队）；③ `test/register/reRegister` 拨号 5s 超时，同主体**连续 8 次 connect 失败锁退 60s**（拨号前即拒，错误带 retry 秒数；成功清零）。拒绝落 `DB_CLIENT_DENY` 日志。详见 `db-guide.md` §11.6 |
| G9 服务端防护门三件（v0.1.99，op 层强制——不经任何包 handler 直发 op 也拦得住） | ① **只读会话位**：`db.session.begin({readOnly: true})` → 该会话 Write/DDL 拒，错误 `db session on alias '…' is read-only; …`，`e.sessionDisposition === "keep"`（会话保留）；② **写拦截**即①的 op 层强制（attach 路径与 `db.session.query/exec` 双入口）+ 既有 `db_access.read_only` 文本级拦截（v0.1.112 起 `KILL` 语句分类为 Write——只读面/只读会话一律拒绝，不再漏过）；③ **危险语句确认门**：`db_access.<alias>.dangerous_confirm_token` 配置后，危险写（无 WHERE/恒真）须请求头 `x-oj-confirm` 精确匹配，否则报 `… requires confirmation for dangerous statements…`；放行即落 `DB_DANGEROUS_CONFIRM` 审计。见 `db-guide.md` §4.5 / §11.5 |
| `db.catalog` 能力矩阵与 unsupported（v0.1.100；`ddl` 全量 v0.1.109；v0.1.112 扩 processlist/users/roles/triggers + truncated + ddl 路由） | kind × 方言不支持 → 结构化 `OJ_DB_UNSUPPORTED`（`e.data.capability` 点名），**不静默回落**。矩阵：sqlite 仅 `views`/`ddl`；mysql 全部（`sequences` 为 auto_increment 模拟）+ `processlist`/`users`/`roles`/`triggers`；pg 除 mysql 式 `sequences` 外全部 + 同四新 kind。信封新增 **`truncated` 旗标**（行数超 1000 上限为 true，截断不静默）。`ddl`（v0.1.109 全量；v0.1.112 对象路由）：pg 普通表 → **拼接器**（serial/identity/约束/索引/列注释+表注释还原，30s 整体预算，行数触顶 `OJ_DB_CAPACITY` 拒产不完整 DDL；best-effort 快照 5 查询无事务，Pool 臂可落不同连接），pg 视图/物化视图 → `pg_get_viewdef` **补壳**（`CREATE [OR REPLACE] VIEW`，可执行），pg 函数/过程 → `pg_get_functiondef` 兜底（`objectType` 透传 `"function"`/`"procedure"`），分区表（relkind 'p'）附 `PARTITION BY`（pg_get_partkeydef 尽力而为，子分区不产出），序列等其余对象 → 空结果；mysql → 按对象类型选 SHOW 动词（`SHOW CREATE TABLE/VIEW/FUNCTION/PROCEDURE`；**低权限账号 SHOW CREATE VIEW 可能拒**——报错 fail-loud，换高权限或 INFORMATION_SCHEMA 绕行；输出含 `AUTO_INCREMENT=<当前计数值>`，实时计数器非纯定义）。**scoped `forSchema`**：`processlist`/`users`/`roles`/`triggers` 拒绝 scope（`OJ_DB_UNSUPPORTED(for_schema)`，全实例/全库语义无范围谓词）；**仅 mysql `ddl` 放开**（两段白名单 `[A-Za-z0-9_$]` 内联 `` `schema`.`table` ``——零内联铁律唯一成文例外；类型探测恒查当前库，跨库视图回退 TABLE 动词 → MySQL 报错 fail-loud）。未知 kind → `db catalog: unknown kind …`（文案含全部 kind 名）。行数上限 1000；`stats` 只估算。见 `db-guide.md` §3.3 |
| `secret.seal/open`（v0.1.101，U-10） | 装配无密钥 → `secret axis not configured`（fail-closed，**不静默当明文**）；只有公钥（seal-only）→ `open` 报 `no private key`；每次 `open` 落 `SECRET_OPEN` 审计；同一明文两次 seal 密文不同（**不能拿密文判等**，要比对先 `open`）。见 `db-guide.md` §11.9 |
| `db.explain` 归一计划（G3，v0.1.108） | 跨方言执行计划归一：`{plan: PlanNode}`（`category` 枚举 + 原文 `operation` + 字段级 null 的 cost/rows/width）。授权面与 db.query 同门（守卫/REQ-05 配额/trace 复用同一通路），「能 explain」不蕴含「能真跑」（EXPLAIN 归只读，无 ANALYZE 不执行内层语句）；Deny 租户站点内层语句剥前缀过守卫；Tx 臂（attached session）无语句超时，opts.timeout_ms 不生效。sqlite/未知方言 → `OJ_DB_UNSUPPORTED`（`e.data.capability="explain"`）；版本错位用 `typeof db.explain === "function"` 探测。见 `db-guide.md` §3.2 |
| `db.ddlDiff` 反向 DDL（U-14，v0.1.109；v0.1.112 加 rename/schema 定向；v0.1.113 REQ-09 剩余收口） | `{objectType:"table", name, from, to}` → `{diff, statements, warnings}`：结构化四维 diff（columns/constraints/indexes/foreignKeys × added/removed/changed）+ 有序可重放 statements（DROP：FK→约束→索引→列 → 列变更 → ADD → 约束/索引 → FK 最后；`from=null` → CREATE TABLE 主键内联）。**纯渲染零 DB I/O**，执行走 `db.exec` + `allow_ddl`。**缺省维度 = 不参与 diff；空数组 = DROP 全量**（省略 `indexes` 绝不生成 DROP INDEX 全家桶）。注入防线：标识符方言引号+翻倍（NUL/控制字符拒，不复用 charset 白名单）；verbatim 片段（nativeType/default/definition）拒含 `;`。方言差：pg 改类型 `USING col::type`；mysql 位置差 `AFTER`/`FIRST`（pg 无列位置 DDL → 忽略）；identity 翻转出 changed（field=`identity`）+ PG ADD/DROP IDENTITY（identity 为 pg-only，mysql 参数错误）；同名 changed 约束/索引/FK 先 DROP 再 ADD；mysql 约束 DROP 按类型（pk→DROP PRIMARY KEY / uq→DROP INDEX / ck→DROP CHECK）；建表路径 diff 同 alter 形状（四维 added/removed/changed）；列维度任一端缺省 = 不参与（不产全量 ADD/DROP COLUMN）；不生成序列对象。**列改名（REQ-13，v0.1.112）**：`to.columns[].previousName` 产单条 `RENAME COLUMN`（PG/MySQL 8.0+，改名不动数据，索引/约束成员自动跟随）——六类边界报错（from 找不到/一对多/目标冲突/占用旧名/两列互换/同名列跳过），`diff.columns.renamed` 恒在（含 `from`/`to`）；**不填 `previousName` 的同型一删一增 = 疑似改名 → `warnings`**（数据会按删+增丢失，告警不静默；多列场景按 removed 列聚类——一列一条，列名给出全部同型新增候选）；列定义比较时 definition 里的旧列名做词边界替换（窄窗：字符串字面量撞列名可能漏发 DDL）。**schema 定向（REQ-09-2）**：可选 `schema` 段 → 表引用渲染 `"schema"."name"` / `` `schema`.`name` ``（NUL/控制字符拒，报错点名 schema；diff 输出键仍裸名）。**建表保真（REQ-09 §4.2，v0.1.113）**：`to` 顶层 `partitionBy`（文本原样拼 `)` 后，两方言）+ `options`（仅 MySQL，`engine`/`charset`/`collate`/`comment` 固定序，comment 单引号翻倍；PG 出现 → 参数错误；非对象/非字符串值/NUL 同参数错误，不静默忽略）；与 `catalog("ddl")` 互为逆运算。**分区/表选项变更（§4.3）**：`from != null` 有差异 → `OJ_DB_UNSUPPORTED`（`capability="ddl_diff_partition"`/`"ddl_diff_table_options"`）。**非表对象（§4.4）**：`objectType` 扩 `"view"\|"index"\|"sequence"\|"routine"\|"trigger"`——view 支持 create/definition 文本 diff（PG `CREATE OR REPLACE VIEW`、MySQL `ALTER VIEW`，挂 `diff.definition`）/drop；其余四型 create（`definition` 原样）+ drop（MySQL index drop 需 `from.table`；routine drop 需 `from.type`+`from.args` 签名——MySQL 分支裸 `DROP FUNCTION/PROCEDURE name`（签名是 PG 专属语法）；MySQL 无序列，sequence 在任何路径都参数错误）；`definition`/`partitionBy` 是**语句体**——含 `;`/换行合法（拒 NUL/限 64 KiB），与列 default 等**嵌入片段**的 `;` 拒绝不同档。**表改名（§4.1）**：spec 顶层 `previousName` → `ALTER TABLE old RENAME TO new` 恒首条（RENAME TO 目标恒裸名，schema 段只限定旧引用；`diff.renamed` 恒在与 diff.columns 平级）。**table 的 `to:null` 参数错误**（不产 DROP TABLE）。**限制**：MySQL 分区 DDL 不受 prepared 协议支持——`db.exec` 重放含分区的建表语句会 1064，走迁移/raw 通道。create 路径不渲染 `FIRST`/`AFTER`（位置由声明序决定）。sqlite/未知方言 → `OJ_DB_UNSUPPORTED`（`capability="ddl_diff"`）；版本错位探 `typeof db.ddlDiff === "function"`。MySQL DDL 隐式提交（Tx 臂断事务，同 explain 表口径）。见 `db-guide.md` §3.3 |
| `mgmt` 管理面（v0.1.100，M1 宿主面） | 缺省 disabled（`mgmt.*` 报 `mgmt is disabled…`）；`mgmt.axes` 收编的轴从 `axis()` 公开面消失（旁路封堵）；未声明 op → 结构化 `OJ_DB_UNSUPPORTED`（`e.data.capability` = op 名）；register 探活失败即拒；双档 allow（read/write，缺省 fail-closed，enabled 时 allow 全缺拒启）。**readOnly 是插件自报、宿主不可验证**（connector 须第一方）。mongo 真 connector（M2）未交付。见 `db-guide.md` §11.8 |
| `predict` 预测网关边界（v0.1.145，REQ-PREDICT） | 引擎缺席报 `OJ_PREDICT_ENGINE`（能力缺席不静默降级）；`predict.axis` 收编出 `axis()`（`axis("predict")` 报 `unknown generic axis 'predict'`，`ojInfo().generic_axes` 不含）——引擎只可经 `predict.run` 三闸触达；**grants 是部署期静态治理**（config + `not_after_ms` unix 毫秒，过期 fail-closed；改授权须重启），非交互式 consent；**dataScope 是声明式**——校验「声明 ⊆ 白名单」不解析 PQL 验证取数一致（引擎契约自律）；阶段 3 起超时有界下发引擎 cancel（≤1s）+ `deadlineMs` 透传自中断，迟到结果丢弃（`cancelled_late`）；审计 detail 零凭据、PQL 只出 sha256 前 12 hex。引擎契约与合规边界见 `docs/devkit/plugins/predict.md` |
| `vector` 向量网关边界（v0.1.159，REQ-HNSW） | 核心不内嵌 HNSW，后端泛型轴经 `vector.axis` 收编出 `axis()`（`axis("vector")` 报 `unknown generic axis 'vector'`，`ojInfo().generic_axes` 不含）——只可经 `vector.*` 网关触达；后端缺席报 `OJ_VECTOR`（能力缺席不静默降级）；collection 白名单 fail-closed（`OJ_VECTOR_SCOPE`，空名单 = 一切被拒，名只匹配不拼 SQL）；维度/数量/metric 上限 fail-loud（`OJ_VECTOR_DIM`，缺省 maxDimension=4096 / maxVectors=1,000,000）；`migrate` 返 ticket 立返（免宿主超时窗口），进度由插件持有、网关 `progress(ticket)` 按需轮询（进程级注册表跨 bridge 共享）；reembed 在 JS 侧编排（GenericVtable 单向 call，无 handler 回调），原生 reembed 需 ABI spike |
| `jobs.*` 模块级调度边界（v0.1.159，REQ-CQ-01） | DB 是信任根（租约/队列/审计/fencing 计数器全在 DB），需 `config.db.default`——无库或 DB 故障 fail-fast（`OJ_JOB_DB`），绝不静默退化为单机假单飞（KV CAS 仅单机/无 DB 降级快路径，不作主路径）。每实例投递 + DB 租约去重，fencing token 持久单调、副作用前 `check` 比对拒迟到重放；`overlap=skip\|queue`（queue 入 `oj_job_queue`，上限 10000 满报 `OJ_JOB_CAPACITY`）；审计落 `oj_job_audit` 可按 job/tenant 检索。「至多一次 + 可恢复」——租约过期即可能重放，业务仍须幂等；`release.released:true` 仅表示本次释放成功，不代表全局只执行一次 |
| `sheet.*` 泛型轴分发（v0.1.156，docs/19 S1/S2） | `sheet.<op>(args)` 经 `generic(sheet)` 插件分发并解包 docs/19 §3.4 信封：`ok` → resolve `result` 本体，`ok:false` → throw `Error`（`e.code` = `error.code`：`unknown_op` / `payload_too_large` / `invalid_request` / `invalid_json`…）；词表外 op fail-fast。args 顶层 `Uint8Array`/`ArrayBuffer` 字段自动 base64（浅层；响应侧 handler 自行 `atob` 还原），内联 JSON 上限 256 KiB。缺插件调用抛 `unknown generic axis 'sheet' (available: [...])`（fail loud）；属性访问不抛（懒派发）。见 §6「sheet 轴」 |
| typed sheet 槽与 `generic(sheet)` 声明互斥（v0.1.156，取代 v0.1.152 保留名拒载） | typed SheetVtable 槽（探测面）与泛型声明同现 → **装配期整包拒载**：`[oj-plugin] '<plugin>': axis 'sheet' is provided both by typed slot ('<typed>') and generic declaration — sheet dispatch rides the generic axis (docs/19); remove one of the two declarations`（`<plugin>` = 泛型声明方，`<typed>` = typed 槽占用方）——JS 分发权威通道是泛型轴；两个泛型 `sheet` 提供者仍受单提供者规则拒绝（v0.1.54 原口径） |
| Worker 执行体可用范围（v0.1.149 P0 契约；**v0.1.150 接线**） | `oj serve` / `oj exec` / `oj test` 三形态 `new Worker` 均可用（解 v0.1.149「探针与测试可用」披露）——worker manager 随 Backend 在 `assemble_backend` 装配单例、`work:` 配置段生效、跨热更代际存活（reload 换代 generation bump + sweep 清扫）；嵌套 worker 计入同 manager 配额。裸嵌入式 Bridge（不经 `App::from_config`）无 worker 平面，见下行 |
| Worker 消息模型限制（v0.1.149 P0 契约） | 诚实版结构化克隆：JSON 走 serde_v8、`ArrayBuffer`/`Uint8Array` 走字节通道——**Map/Set/Date 不承诺**、无 transferable（拷贝语义）；处理深度 1（在途再 post → busy reject）；worker 代码**钉死构造时刻**（dev 热重载不生效，重建 = `new Worker`）；worker 内嵌套 `new Worker` 自 v0.1.150 支持且计入同配额（`work.max_workers` 全局共享）；worker 后端全局（db/kv/blob…）运行于**系统作用域**、不继承创建者租户；请求态全局（`http.user`/`finish`…）为抛错桩。spec 不写扩展名（写了在 release/dist 形态逐字解析必 404） |
| `new Worker` 报 `worker plane not configured`（v0.1.149 P0；v0.1.150 起仅剩裸嵌入式） | 该进程未装配 worker 平面——v0.1.150 起 serve/exec/test 已接线装配，**只剩裸嵌入式 Bridge**（不经 `App::from_config` 直建 Bridge）会触发；升级后 serve/exec 里见此错说明跑的是旧二进制 |
| `new Worker` 报 `worker entry has no parent directory: <path>`（v0.1.150） | worker spec 解析出的 entry 没有父目录（合成/畸形路径）——装配期显式报错代替静默，检查 spec 相对路径与调用方模块位置 |
| `new Worker` 报 `worker limit reached (live=N, max=M)` | 进程级并发上限 `work.max_workers`（默认 2）已满——显式失败好过排队，排队语义由消费方承担；先 `terminate()` 释放名额或调大配置。崩溃/超时的 worker 死亡即释放名额，重建唯一入口 = `new Worker`（不自动补员） |
| `new Worker` 报 `worker heapLimitBytes below minimum (32MiB)` | per-isolate 堆下限 32MiB（与主 isolate 同纪律）；缺省 = `server.js_heap_limit_bytes`，装配侧配了低于下限的缺省值同样拒绝（同一文案）。不做上限钳制（信任部署者意图），钳的只是误配置 |
| `w.post` reject `kind:"busy"` | 处理深度 1：上一笔工单未落定再 post 即 busy。**实际行为是 Promise reject（异步），不是同步 throw**——try/catch 抓不到，要 `await` + catch；两笔并发 post 必有一笔 busy，消费方按 kind 有界重试或自己排队 |
| `w.post`/`w.recv` reject 或 worker 侧 `postMessage` throw `kind:"overweight"` | 通道字节双闸：**投递口（`w.post`）的 overweight 阈值 = `min(max_message_bytes, 生效堆/2)`**（v0.1.150 heap 50% 前置闸——**heap/2 只作用于投递口**；生效堆 = `heapLimitBytes` 显式值或缺省 `server.js_heap_limit_bytes`，未限额时投递口仅 `max_message_bytes`）；**回包向仍按 `max_message_bytes` 单闸**（载荷与回包对 `max_message_bytes` 双向同闸，heap/2 不参与回包判定）；回报缓冲在途总字节超 `work.max_slab_bytes`（默认 256MiB）同归 overweight 语义。生产缺省 256MiB 堆/128MiB 消息下投递闸 = 128MiB 不变，**调小 heapLimitBytes 只收紧投递闸（回包闸不动）**。回包超限：首条以 kind=overweight 完成工单（消费方 reject 可见）、后续回包向 worker 侧 postMessage 抛带 `.kind`/`.envelope` 的 Error。大载荷分块走 `bytes` |
| 工单以 `kind:"handler"` 落定，message = `worker handler returned without postMessage` | worker 的 onmessage 正常返回但没调 `postMessage`——工单按 handler 错误收口（worker 存活可继续接单，可重试）；onmessage 抛异常同样落 kind=handler（message = 异常文本），不杀 isolate |
| worker 侧 `postMessage` 报 `postMessage outside worker message handling` | `postMessage` 只能在 onmessage **处理期内**回报（首条完成工单、同一次处理内的后续回报进 `recv()` 缓冲）；处理期外（异步回调迟到等）一律拒。异步产出先存闭包变量，回到处理期再 post，或改多条回报让消费方 `recv()` 拉 |
| import/require shim 内建报 `node:<mod>.<name> is not in oj's shim surface (see probe-nodecompat)`（v0.1.150） | 访问了 node:crypto/buffer/zlib 承诺面之外的成员（含 `.constructor` 等原型成员）——shim 是白名单 Proxy，**照抄 Node 全 API 会炸**；先看 §5「node: 内建 shim」承诺表或跑 `oj probe runtime nodecompat`，缺的成员自己补等价实现 |
| `node:crypto` 报 `unsupported cipher: <algo>` | `createCipheriv`/`createDecipheriv` 只承诺 aes-128/192/256-cbc 与 rc4（算法名小写比对）——CBC 族外的模式（gcm/ctr…）与其它算法不在面 |
| `node:crypto` 报 `rc4: key must not be empty` | rc4 的 key 不能是 0 字节（node 同文案） |
| `node:crypto` 报 `pbkdf2: iterations and keylen must be positive` | `pbkdf2Sync` 的 iterations/keylen 必须 > 0 |
| `node:crypto` 解密报 `bad decrypt` | aes-cbc 解密遇坏 padding / 密文长度不成块（key/iv/数据不对，或数据被截断）——先核对密钥字节与 iv 16 字节 |
| `node:crypto` 报 `pbkdf2: keylen exceeds 1MiB limit`（v0.1.151） | `pbkdf2Sync` 的 keylen 单笔派生大分配防线：上限 **1 MiB**（排除式 `>`，恰好 1 MiB 放行）。真需要更多派生材料就分段派生再拼接 |
| `blob put_stream_chunk: chunk exceeds 8MiB limit`（v0.1.151） | `blob.putStreamChunk` 单笔 > 8MiB——上限在触碰后端之前判（8 MiB 恰好放行），超限会话留给调用方 `putStreamAbort` 清理。大件走分块循环（helper 同款口径：read 4MiB/块起步），骨架见场景 89 |
| `blob put_stream_abort: upload N already finished`（v0.1.151 **行为变更**） | local 后端 `putStreamAbort` 在 `putStreamFinish` 之后由幂等成功改为 **Err**——不复写已转正对象（与 s3 NoSuchUpload 同语义）。finish 后保留已终结墓碑（FIFO 上限 1024，~0.4MB 内存封顶）；窗口外的老 id（从未开过 / 墓碑已淘汰）abort 仍幂等成功。`multipartAbort` 的「abort 幂等 = 无未完成分片」口径**不变**（§7 multipart 面，与 putStream 面无关） |
| `WebAssembly` 线性内存不计 heap guard（v0.1.151 登记边界） | `WebAssembly` 可用（`oj probe runtime wasm` 验收装载/实例化/线性内存两腿），但堆闸——主 isolate 的 `server.js_heap_limit_bytes` 与 worker 的 `heapLimitBytes` 都一样——**只盯 JS 堆，不盯 wasm backing store**：`Memory({initial:N}).grow()` 的线性内存多大都不触发 `js heap limit exceeded`（堆闸只拦得住 JS 侧搬运的字节）。**typed-array 载荷驻留同类**（v0.1.151 终审负例实测）：大 ArrayBuffer 的 backing store 也不在堆闸内——48MiB 全量攒单 Uint8Array 再逐笔写出，128MiB 堆预算 runtime 下 `heap_fired=false` 照样跑完（`probe runtime channel` 判据因此只承诺 JS 编排回路，见 §11 channel 行）。大线性内存的页数预算靠消费侧自律；V8 进程级 flag `--wasm-max-mem-pages` 登记为边界、**不预防性启用**（影响全进程） |
| 直接 `import('ojshim:…')` 被拒：`'<specifier>' is an internal oj shim namespace; import 'node:<name>' instead`（v0.1.150） | `ojshim:` 是映射层内部产物，不可由项目文件书写/伪造——一律写 `node:<name>` 精确名 |
| `http.file(i)` 对流式大文件报错（v0.1.38） | > `max_upload` 的 multipart 文件由服务端流式落 blob（字节不进 handler）——报错文案指路 `files[i].key`/`.url`；小文件行为不变 |
| `bus` 缺省进程内，跨实例不互通 | 需要跨实例广播配 `broker.kind` |
| `kv.cas/setNX/getSet/lock` 在内存 KV（未配 `redis.default`）下**进程本地**（v0.1.138） | 内存 KV 的原子原语与锁只在**本进程内**互斥——多实例部署下 `kv.lock` 会**各自成功**（假单飞）。需要跨实例协调（锁/单飞/序号去重）必须配 `redis.default`；用「锁是本地」的内存 KV 跑多实例压实类任务是数据损坏级错误 |
| `db.tx` 无隔离级别控制（v0.1.139 明示） | `db.tx` 固定使用后端缺省隔离级别（MySQL REPEATABLE READ / PG READ COMMITTED / sqlite 串行），**没有** `isolation` 参数；也不要在事务回调里手写 `SET TRANSACTION`。跨方言并发一致读不要依赖 RR——用「宽限删除 + 读者按 seq 缺口检测重读快照」的方言无关契约兜底（见 scenarios 场景 79） |
| 两阶段压实 tx2 删除边界（v0.1.139） | 压实/快照类配方的日志清理谓词必须**双条件**：`seq <= 本快照.upto_seq AND created_at < now() - 宽限`（宽限 > 读者读窗口，配方缺省 60s）——只按 seq 删会让读窗口内的读者拿到日志空洞（重建缺编辑），且**永不删高于自己快照 upto_seq 的行**。完整配方与读者并发验证见 scenarios 场景 79 |
| `ws.rooms_cluster` 假集群门禁（v0.1.140） | 开旗但 broker 为进程内 Bus / kv 为内存 InMemoryKV → **启动拒绝**（中继出不了进程 / 锁与 CAS 假单飞——多实例部署跑压实类任务是数据损坏级错误）；修法进错误文案（配 `broker.kind` + `redis.default`）。broker 已配集群而旗未开 → 启动 WARN。单实例部署不应开旗。规模上界与 topic 漂移见 §10 ws 段 |
| bus/kafka 手动 commit（v0.1.140） | kafka 臂消费改为「本地投递完成后提交」——**crash-restart 窗口从丢帧变重复投递**（此前 at-most-once：poll 后 auto-commit 前崩溃 = 帧永久丢失）。跨实例扇出与业务订阅一致适用；**消费侧逻辑必须幂等**（CRDT applyUpdate 天然幂等；业务帧自建去重键）。重启后滞后由 per-group offset 决定：显式组 latest（只收新）、缺省组 earliest（回放未提交段） |
| bus 二进制 wire 约定（v0.1.16） | JSON → record/信封文本帧；字节 → record payload = 原始字节、投递为 Binary 帧。消费侧启发式：UTF-8 且为含 `topic`+`data` 的 JSON 对象才按文本信封，否则按二进制透传——**恰为该形状 JSON 的二进制载荷会以文本帧投递**（无害，自辨） |
| WS 二进制状态（Yjs awareness 等）不进 `sess.state`（v0.1.140 起首选 `sess.binSet`） | `sess.state` 必须可 JSON 序列化；二进制走 `sess.binSet/binGet`（连接域、断连自动释放、值帽 1 MiB）或房间域 `ws.roomStateSet`；超大对象走 blob/kv |
| `WhereCond.and/or` 嵌套未展开 | 多个 `where()` 即 AND；复杂条件用 `db.query` 参数化 SQL |
| `orIgnore()` + `fromSelect()`（v0.1.128 起三方言全支持） | sqlite 渲染 `INSERT OR IGNORE INTO … SELECT …`、mysql 渲染 `INSERT IGNORE INTO … SELECT …`（不要求主键）、pg 渲染 `… ON CONFLICT DO NOTHING`。**只幂等唯一键冲突**——目标表须真有唯一约束，否则冲突子句是空操作、连跑两次重复落；**语义宽度跨方言相反**——pg 上 NOT NULL/CHECK 违例照常报错，sqlite/mysql 的宽形态（OR IGNORE / INSERT IGNORE）对同样脏数据静默丢行（降级为跳过/告警）。mysql VALUES 形态仍渲染 `ON DUPLICATE KEY UPDATE pk=pk`（要求主键）。渲染形态表见 `sql-builder-guide.md` §3.2 |
| schema 回滚无自动机制 | 迁移只前向；破坏性变更前备份，反向变更写新 seq 迁移 |
| fixtures/ 不进 release 产物 | 演示数据走 fixtures（oj test / oj test fixture）；参考数据走模块 seed（`seed.sql`，或分方言的 `seed.<方言>.sql`） |
| `db param: u64 value … is not supported on this path`（v0.1.24） | 在 PG/SQLite 上用了 `toUBigInt()`——它们的 bigint 是 i64；改存 text，或把该列放到 MySQL `BIGINT UNSIGNED` |
| `_name_` 目录段必须整段且参数名合法（v0.1.27） | `__x__`/`___`/`_a{b}_` 不转换（保持字面）；转换产物由 `oj build` 期 pattern 试插校验把关，非法/同位异名即构建失败 |
| 同层异名 `_x_` 目录是结构性冲突（v0.1.27） | `_aa_/` 与 `_bb_/` 并存 → 后者启动丢弃并告警（matchit 同位异名规则，与 `.route` 同） |
| handler 分配超限 → `js heap limit exceeded`（v0.1.40） | 单 isolate 堆限额 `server.js_heap_limit_bytes`（默认 256 MiB，下限 32 MiB）：V8 near-heap-limit 触发即终止该 isolate 并**丢弃不回池**，请求 5xx 信封、进程存活。已知边界：单个 > 限额的巨型分配仍可能触发 V8 Fatal（V8 二次逼近语义） |
| WS 目录镜像不转换 `_name_`（v0.1.27） | `_name_/ws.ts` 暴露字面 URL；WS 侧暂不支持动态段（v0.2 评估） |
| `tenant guard: tenant id "acme" is not a valid integer for numeric column …`（v0.1.24） | `tenant_id` 列声明为 integer/bigint，但租户头不是十进制字面量；数值租户列请用数字租户 id，或把列改成 text |
| i64 超界读出来是字符串，不是 number（v0.1.22） | `\|v\| > 2^53-1`（雪花 id 常态）按值域分流为十进制字符串——改过 `typeof id === "number"` 判断的代码要复查；回写用 `toBigInt()`，别用 `Number()`（会静默坍缩） |
| `Number("<大整数串>")` 平台拦不住 | 语言语义，只能靠范式：`toBigInt(rows[0].m) + 1n`（`toBigInt` 对已坍缩的值会抛错） |
| `db(mysql): column 'x' has MySQL type 'GEOMETRY' which this plugin does not decode yet`（v0.1.24，v0.1.94 收窄到剩余类型；**v0.1.111 起 MySQL 侧维持报错**：sqlx-mysql 0.9 无公开原始字节出口，未随 PG 降级） | MySQL 读侧**仍未支持**的类型（`GEOMETRY` 家族、`SET` 等）**报错而非给 `null`**；在 SQL 里显式转换：`cast(x as char) as x` 或 `ST_AsText(x) as x`。`DECIMAL`/时间/`JSON`/`BIT` 自 v0.1.94 起可直接读，不必再 cast |
| `db(postgres): column 'x' has type 'POINT' …`（v0.1.94；**v0.1.111 起仅「原始字节也拿不到」的窄场景才出现**） | PG 未覆盖类型（`inet`/`cidr`/`macaddr`/`interval`/`money`/`point` 等）自 v0.1.111 起**降级为 `$<type>:<base64>` 前缀标量**（按列声明类型判别，base64 = 协议原始字节、可逆），响应带 `X-OJ-Degraded` 头（按 `{col,type}` 去重）——**权威判定面是头/清单，前缀只是单元格编码**（TEXT 字面量可能撞前缀）；导出任务 `exportStatus` 有同名 `degraded` 字段（干净导出 `[]`）。要文本可读仍 `cast(x as text) as x`；红线：原始字节拿不到仍整行报错，不产空信封 |
| PG 的 `numeric` 读出来尾零没了（`12.30` → `"12.3"`，v0.1.94） | 有意为之：sqlx 解 numeric 会丢服务端 dscale（硬算成 4 的倍数，`1.5` 会变 `1.5000`），统一 `normalized()` 去尾零。数值精确，只是不再保留声明标度；要固定小数位请在 SQL 里 `to_char(n, 'FM999999990.00')` |
| `column "n" is of type numeric but expression is of type text`（`42804`） | 新支持的类型**只读**：回写要显式转换 `insert into t (n) values (?::numeric)`；`jsonb`/`uuid`/数组同理 |
| MySQL `BOOLEAN`/`TINYINT(1)` 读出是 `1`/`0` 而不是 `true`/`false`（v0.1.24） | MySQL 没有独立 boolean 类型（`BOOLEAN` 即 `TINYINT(1)`），协议层无列长度元数据可区分；按整数读。需要 boolean 语义就在 SQL 里转：`select flag = 1 as flag from t` |
| 迁移工具 `--db` 不解析模块级 `manifest.db`（v0.1.21） | `oj migrate` / `test fixture` / `schema diff --db X` 把**全部**模块作用于 X（运行期绑定只影响路由）；模块各自绑不同库的项目须 `--db X --module M` 逐组合跑——见 `scenarios.md` 场景 6 |
| ldap 无连接池（每调用独立 connect/bind/unbind） | 设计取向：bind(dn,pw) 用户凭据绝不共享连接；LAN 上 AD 连接建立为毫秒级。热路径（每请求多次 LDAP 调用）先用 `search` 一次取全所需字段，仍不够再评估给插件加 ldap3 pool |
| ldap `search` 不做分页 | 服务端可拒超量返回（AD 默认 1000 条上限）；大结果集用 `axis("ldap").search_paged` |
| ldap referral 不自动跟随 | `search` 返回 referral 引用（`ResultEntry::Refer`）时插件收集进结果 refs 并跳过——目录树跨 ref 分片的场景先确认 base 落在目标分区内 |
| ldap `filter` 无参数绑定 | 字符串直拼，用户输入须先按 RFC 4515 转义（见 §6 ldap 节），否则是 LDAP 版注入 |
| 二进制属性（`jpegPhoto` 等）出 `bin` 为 base64 字符串 | `entry.bin.jpegPhoto[0]` 是 base64 文本；落库/出 HTTP 前自行解码，勿当 UTF-8 原文 |
| `ext_boot.js` 用顶层 `await` 须带 `export {};` | 否则被 CJS 启发式包进非 async 函数 → SyntaxError（§6 末） |
| `ext_boot.js` 拿不到 `ext:core/ops` | deno_core 拒绝 `file://` → `ext:` 导入；只能在已有全局上做组合，新 op 属改 bootstrap |
| `ext_boot.js` 不做热重载 | 装配期冻结 spec，改动必须重启；池内可能新旧混杂 |
| `oj exec` 无执行超时 / KillSwitch（v0.1.29） | 手工 runtime 不过 RuntimePool：同步死循环（`while(true){}`）无限挂起，Ctrl-C 是唯一兜底；常驻轮询用 `src/tasks/` 任务池 |
| `oj exec` 租户/归属守卫不设防（v0.1.29） | 无 HTTP 请求上下文（租户 id 恒 None）= 匿名系统操作员；`sql_guard: "deny"` 的库上脚本须 `await db.asSystem()` |
| `oj exec` 相对导入上跳被拒（v0.1.29） | import 被钳制在项目根（config 所在目录）内且须显式扩展名——`import "../x"` 报 escapes project root；脚本在项目外则连 `./util.ts` 都导不了 |
| `oj exec -e/--code` 与 `--repl` 不支持相对 import（v0.1.50） | 内联代码/REPL 行无基准目录（合成 `file:///oj-eval.ts` / `file:///oj-repl/<n>.ts` specifier），**应自包含**；需要 import 复用请改走 `<file>` 模式 |
| `oj exec --repl` 顶层绑定不跨行持久（v0.1.50） | 每行是独立模块、作用域隔离；`const x=1` 下一行读不到，跨行共享须显式 `globalThis.x = 1` |
| `blob.readRange` 是短读（v0.1.47） | 越尾只返回实际可读字节、`offset` 过尾返回**空数组**——先判 `head.length` 再分支，不要假设一定拿满 `len`；`offset` / `len` 为负 / 小数 / NaN 报错 `blob readRange: offset must be a non-negative integer` |
| `blob.copy` / `blob.move` 的 `src == dst`（v0.1.47） | 明确 **no-op**（`fs::copy` 同文件语义未定义、会截断文件）——不是「复制一份给自己」；`move` 后 src 一定不存在，`copy` 后 src 一定还在 |
| blob 搬运 / 区间读的能力回落（v0.1.47） | 后端不支持时宿主回落：`copy` → `get`+`put`（**2× 峰值，字节进 V8**）、`readRange` → `get` 全量切片。JS 侧永不因后端能力失败，但回落不便宜——local/s3 均原生支持，回落只是第三方后端的保险 |
| `crypto.verifyEd25519` 编码面（v0.1.75） | `sigBase64` 仅标准 base64（STANDARD/NO_PAD，**base64url 不支持**）；`msg` 仅 UTF-8 字符串；`publicKey` 须 hex/base64 编码的 **32 字节原始 key**（**PEM/SPKI 不支持**）。格式错抛错（文案 `verifyEd25519: …` 起头），格式合法验签不过返回 `false` |
| Ed25519 签名密钥 ≠ 密封密钥（v0.1.80） | `oj secret keygen --alg ed25519` 产的是**签名**密钥（PKCS#8 私钥 + raw 32B 公钥 hex/fp），拿去 `seal`/`open`/`secrets.private_key_path` 会报 `not a OJ X25519 … PEM`——密封只认 X25519；反之 X25519 公钥喂 `verifyEd25519` 也不合法（两算法族不同，不可互用） |
| `crypto.sha256Hex` 非 string/二进制入参抛 TypeError（v0.1.75 **行为变更**） | 旧版把 number/null 等经 `String()` 强转求摘要（静默产出垃圾摘要）；现 fail-loud 抛 TypeError——旧脚本传非 string/二进制入参的要先改（`String(x)` 显式转或改传 `Uint8Array`） |
| `crypto.md5Hex` 已密码学破损（v0.1.75） | MD5 仅限**非安全场景**（缓存键/etag/旧系统兼容），**不得用于凭据/签名/完整性校验**；入参分流同 `sha256Hex`（string 走 UTF-8，`Uint8Array`/`ArrayBuffer` 走原始字节，其余抛 TypeError） |
| `platform:` 段 fail-closed（v0.1.75） | 不配 = 全部平台特权不可用（`NotCapable: platform not configured …`）；特权面 = 特权模块 fs 读写扩展（`fs.root ∪ trusted_paths`，且 `fs:` 须已配置）+ `exec.run`（见下两条）；tasks/WS 上下文无模块归属 → 特权恒不可用 |
| `exec.run` 授权 ≠ `platform.modules`（v0.1.75） | **两名单相互独立**：exec 特权只看 `platform.exec.<模块>` 是否列出该模块——只配 `modules` 不配 `exec`（或反之）拿不到对应面；未授权/模板失配/歧义/`${path:}` 越界一律 `NotCapable` 点名（文案见 §6「exec」错误表） |
| `exec.run` 运行面硬限制（v0.1.75） | stdout+stderr **流式合计 10MB** 上限（超限杀进程组抛错，已收部分不返回）；`timeoutMs` 缺省 30s、硬上限 600s（超出**钳制**不报错）；输出按 UTF-8 解码，非法序列**有损替换为 U+FFFD** 并标记 `encoding:"lossy"`（二进制请用 `exec.spawn`）；cwd 钉在 fs.root 但**非隔离边界**（路径防线在 `${path:}` 占位符校验，勿传越界相对路径）；未配 `fs:` → exec 整体不可用；子进程 argv[0] 是宿主解析后的**绝对路径**（非模板首 token 原文）；信号终止 `code = 128 + signal`，非 0 退出码**不抛错**照常返回 |
| `yaml.parse` 三预算（v0.1.75） | 输入 1 MiB / 节点 100_000（含 alias 展开）/ 深度 128，超限抛错点名**不崩进程**；重复键后键覆盖，多文档 / 非字符串键 / NaN·Inf 一律拒绝（不静默强转）；**stringify 禁用于 config.yaml 回写**（serde_yaml 丢注释，回写走文本手术三步模式） |
| `platform.root` 不得与其他 api 挂载树同径或互为父子（v0.1.75） | 启动报错（`… anti-squatting tripwire would be silently disabled`）——受控根必须独立于市场安装树；特权模块只能由部署方放入 `platform.root` 并把该目录列为 `mounts[].api` 条目 |
| `http.module` 写属性抛 `TypeError: Cannot assign to read only property …`（v0.1.76） | `http.module` 是框架授信依据（归属守卫 / bound_db / 平台特权换装）故冻结只读：strict（ESM / api 文件 CJS 包装）下写 / delete 抛 TypeError；`require()` 引入的 CJS 代码（`new Function`，sloppy）写它**静默无效**。两条路径都改不了框架状态（JS 只持快照拷贝）——只读用即可，测试要伪造模块身份走真实路由（e2e 同款），无可写变体 |
| `http.module` 为 `null` 的上下文（v0.1.76） | 任务桥、WS 帧（含模块目录内的 `ws.ts`）、`run_with`、启动期内省期——按 handler 文件所在目录判定，不是请求来源。访问前判 `null`（与 `http.user` 匿名时同款体验）；页面 meta 合成派发在模块目录内**有值** |
| `db_access` 是**宿主侧护栏层**，不是数据库权限（v0.1.89） | `read_only` 是**文本级**判定（对 JS 提交的 SQL 做词法分类），真正的写防线仍是 DB 账号 GRANT——两个都配才算设防。`max_rows` 对 `db.query` 是**取回后截断**（全量扫描/传输已发生），不是限流 / DoS 防线；只有 `db.stream` 是真提前终止。**不做** SQL 改写（不自动加 LIMIT、不注入谓词） |
| `db_access.max_rows` 无法表达「该库显式不限」（v0.1.89） | `Option` 被「继承 defaults」占掉了。defaults 设了上限而某库要放开时，改为 defaults 不设、逐库声明——不提供 `0=不限` 之类的暗号 |
| `statement_timeout_ms` 的架构边界（v0.1.103，REQ-05） | 语句 deadline 在**驱动让步点**生效：网络型后端（mysql/pg 插件轴，I/O 驱动）准点触发；sqlite 内置的**单条 CPU 密集语句**（同步步进的递归 CTE 等）会饿死 current_thread 定时器——跑完才返回，与 `server.timeout` 对下推语句的既有真相同类。超时后 `data.cancelled` 诚实标注（v0.1.114 口径）：**内置 sqlx 三方言（sqlite/mysql/pg DSN）= `true`**——取消/超时经 `close_on_drop()` 真关 TCP，服务端语句即死；**插件轴 = `false`**（宿主弃 FfiFuture 只 free state，语句可能仍在跑）；mysql/pg 插件轴真取消（KILL QUERY / pg_cancel_backend）= ABI 13 车 |
| `max_result_bytes` 字节口径与防线差异（v0.1.103，REQ-05） | 行 **JSON 编码字节**累加（≥ 线上原始字节，更严）。sqlite 内置边拉边计、触顶**真早停**；未覆盖 metered 拉取的后端（内存 fake / 回落路径）是「拉完再计」——fail 仍拒、truncate 交付全量 + 信令照打，但无 OOM 防线。`on_exceed: truncate` 必须随 `max_result_bytes` 一起配（单独配 = 装配拒启） |
| `db_access.allow` 四维是并集，多维只会放宽（v0.1.89） | 「模块 X **且**角色 admin 才可访问」本阶段做不到：写两维 = 任一命中即过。需要「且」语义请在 handler 里自己判 |
| 语句风险分类是 best-effort 词法（v0.1.89） | 不是 SQL 解析器：CTE / 窗口函数 / 存储过程体 / 串未闭合等复杂形态会落 `unknown` 并**按最严档拒**（fail-closed）。`deny` 档上线前先用 `warn` 灰度看日志，别直接 deny |
| `db_access` 不约束平台自生成 SQL 与 CLI 通道（v0.1.89） | `db.nextSeq` 的序列表 DDL、`db.listTables` 的内省查询不适用；`oj migrate` / `oj schema` / `oj build` 不经 bridge，也不适用 |
| `oj migrate --with-seed` 的门禁是词法白名单、非完整沙箱（v0.1.125） | 只放行幂等 INSERT、按语句头（`code_tokens[0]`）词法判定：复杂形态（CTE / 串未闭合 / 注释断词）会 fail-closed 按「拒绝」处理。它拦的是**不合规/误写的 seed.sql**，不是对抗已签名恶意包——模块包的完整性由安装侧 `verifyEd25519` 负责，别把这道门禁当签名校验替代品 |
| `oj migrate --with-seed` 不自动接进 `ojm install`（v0.1.125，交付边界） | 本轮只交付 CLI 能力；安装器 `buildMigrateCmd` 未传 `--with-seed`、`platform.exec` 白名单（argv 逐 token 精确模板）与 `MIN_OJ_VERSION` 未联动，装完即数据面就绪的安装端到端闭环留待下游单独交付。运维 / CI 直接调 `oj migrate --with-seed` 不受影响 |
| `sql_guard=deny` 下 raw SELECT 未登记表的敞口**原样保留**（v0.1.89） | 本策略只管「库别名 + 风险类别」，只读语句一律放行——不要把 `db_access` 读成「该敞口已修」 |
| 结构内省默认钉在当前库 / 当前 schema；跨 schema 走 `forSchema`（v0.1.90 → v0.1.105 REQ-04） | 默认件 PG 走 `current_schema()`、mysql 走 `DATABASE()`；`db.forSchema(name)` 受限句柄（只读五件内视，scope 走绑定参数）可跨 schema/mysql 跨库。**边界**：sqlite 无 schema 概念（forSchema 各件 `OJ_DB_UNSUPPORTED`，capability=`for_schema`）；pg 的 forDatabase 视图同 unsupported（database=独立连接）——`listDatabases()` 只出清单。视图 / 触发器 / 数据类型字典 / CHECK 不在内省范围（待做） |
| 内省是目录读，不是标识符白名单（v0.1.90） | `listColumns` 的列名不可回填构造器或裸 SQL；构造器只认 `SchemaRegistry`。`information_schema` 只返回**当前连接账号可见**的对象，不等于「库的完整结构」 |
| 内省与 `db.listTables` 一并过 `db_access` 授权维（v0.1.90） | `deny` 档 + 未授权主体无法枚举任何表结构；`asSystem()` 不豁免、`warn` 档放行并落 `DB_ACCESS_DENY`。内省恒只读，不受 `read_only` 限制（只读库也要能看结构） |
| `db.access.grant` 只注入放行维，不放松 config（v0.1.93） | 运行期 grant 只动 `allow`，不放开 config 的 `read_only` / `max_rows` / `allow_ddl` / `allow_dangerous`——防提权；config 未限制主体时 grant 成为白名单（并把 `off` 抬到 `deny`），已有白名单时逐维并集追加 |
| `enforce: deny` 被当成「拒所有人」（v0.1.93 校正） | `deny` = **拒绝违规**：写了 `allow` 就是白名单（命中放行），没写 `allow` 则主体全放行但策略位（`read_only` / DDL / 危险写 / `unknown`）照常执行。要「拒所有人」用动态库未声明或 `allow: {roles: []}` |
| `db.access.revoke` 回落 config，非删 config（v0.1.93） | 撤销的是运行期表项，别名回到 config 兜底；对纯 config 兜底项 `revoke` 显式报错（不静默），防越权/DoS 撤销他人静态授权 |
| 改 `db_access` / `db_client` 段须重启（v0.1.93） | 两段纳入热更 diff 的 `restart_pending`（不再误标 `applied` 静默盲区）；运行期零重启改授权请用 `db.access.grant/revoke` |
| supervisor 形态装完模块仍手动重启（v0.2.8 已消） | 装模块 = manifests 锁变 → reload 判 changed 触发 N+1 滚动换代（`applied` 含 `±name@ver`）；`?force=1` 零变更也恒换代（「重启业务子进程」接口）。**契约：文件全部落盘后再调**——锁/挂载解析失败=预检 400 不换代；模块树不完整=500 整代回滚（旧代码续服务）。**同版本号重建不产生锁 diff**：改代码不升版本 → 锁内容不变 → 非 force 判 `unchanged`，需升版本号或显式 force；跨挂载移动同名同版本同理（per-file 判变但 merged diff 空，报 unchanged，下次真实变更/force 自愈） |
| URL api 挂载不进 manifests 锁快照（v0.2.8） | supervisor 换代判定基于锁 diff，URL 挂载 resolve 须整包下载/re-hash（不得进换代临界区）——URL 内容重发布且 config doc 未变**不自动检测**，需显式 `?force=1`；doc 的 sha256 锚定变化仍正常触发 |
| dev(TS) api 挂载不进 manifests 锁快照（v0.2.8） | TS 源码树走 per-request mtime 失效 + notify 热重载，改代码本就即时生效，无需换代——锁 diff 只覆盖 release 树 |
| supervisor 形态 `GET _system/config` 无 `modules` 键（v0.2.8 登记） | 单进程形态的 `modules`（挂载模块清单）在 supervisor 形态缺席——代际与 worker 清单看 `workers[]`（superadmin），模块生效凭证看 reload 响应的 `applied` 条目 |
| `db.epoch` 仅优化 JS 缓存新鲜度，正确性不依赖它（v0.1.93） | 查询 op 始终按名从 host registry 重解析 accessor；即便 JS 覆写缓存 epoch 跳过失效，也拿不到已删连接（host 直接报未登记） |
| svc scopes 三档与 POST 档位（v0.1.130；R6 豁免 v0.1.132） | `claims.scopes` 三档按**动词**映射：get→read、post/put/patch→**write**（含按 POST 发查询的业务路由——POST 一律 write 档）、delete/del→destructive；缺席=全量随 roles（旧 token 零破坏）、`[]`=全拒、未知档=拒（`missing scope: <tier>`，MCP/RPC 面 `[code=403] ` 前缀）。绕行：查询路由改 GET+query，或签发时纳入 write。三面对 `/mcp`、`/rpc`、直连 REST 同规则（tools/list 只是展示裁剪，调用面不裁——被裁 tool 直呼得 403 非 -32601）；`/ws` 升级与线路 A 静态快照不经 scopes 门。**v0.1.132 豁免**：`/system/service-token/rotate`·`/current`（svc 自轮换端点，凭 bearer 自身认证；jti 门照常） |
| `jwt.sign` 的 `ttl_secs` 上限 90 天（v0.1.130） | `claims` 平铺进 JWT 顶层（保留键 `{sub,roles,iat,exp}` 报错）；`ttl_secs` 越界按 90d 上限钳（不报错）——长时效凭据要可控吊销用 admin service-token（jti 在册核销，吊销 ≤30s 生效滞后；新签发 jti 即时可见——miss 穿透重查） |
| obo 换签错误码是信封 `code` 契约（v0.1.130） | 40310 未绑定 / 40311 jti 已吊销 / 40312 非 svc / 40313 员工停用；HTTP 状态恒 500（code>599 钳制）——**勿按 HTTP 状态分流**，按 code 分流。svc 的 scopes 不约束换签面：受托 token 按**员工本人 roles** 生效（10min、带 `claims.act`） |
| `/mcp` isError 与 `/rpc` error 的 `[code=<n>] <msg>` 前缀已冻结（v0.1.130） | 业务信封错误与非 2xx 信封体统一前缀（非信封体原样）——agent 按正则 `^\[code=(\d+)\] ` 解析，**勿做文案等值断言**；`tools/list` 结果勿跨会话缓存（scopes 裁剪因 token 而异，展示面每请求实时算） |

### 常见陷阱清单

- `del` 不是 `delete`——DELETE 请求映射方法名 `del`，写错返回 405。
- 大整数（雪花 id / i64）：读出来是**字符串**，算之前 `toBigInt()`，回写也用它的结果；
  `Number("<大整数串>")` 会静默坍缩成 f64 网格值（后续撞主键 dup 500），详见 §6「大整数与 i64」。
- 同一条 SQL 文本别混用不同类型的参数（一会儿字符串、一会儿数字/大整数）——PG 的
  prepared statement 缓存会给出协议级报错（`invalid byte sequence for encoding "UTF8": 0x00`
  等）；换 SQL 文本或保持参数形态稳定。
- `{id}.json` 混字面 pattern 非法——matchit 参数段不得混字面，拆成静态多段由 handler 校验。
- seed 不得含分号字面量（按 `;` 切分）；用 `INSERT OR IGNORE` 保证幂等。方言相关的
  写法别混装进通用件——拆成 `seed.<方言>.sql`（v0.1.121 起方言件胜出、`seed.sql` 兜底）。
- postgres 占位符 **0.1.67 起也用 `?`**（宿主自动改写 `$n`；`$n` 存量写法继续有效）；jsonb 存在性用 `jsonb_exists(doc, 'key')`，勿写裸 `?` 运算符。
- 上传 413 双闸：`max_upload_bytes`（信封 413）+ axum 层 2x 硬顶（裸 413）——客户端看到
  的 413 未必带 oj 信封。
- 未配置 `blob:` / `es:` 段时调用 `blob.*` / `es.*` 即报错（配置即启用）。
- 挂 `.route` 后目录镜像路径 404（替换语义）；`{*path}` 至少匹配一段。
- `redis.default` 配置即真连且 fail-fast——CI/离线环境注释掉该段即用内存 KV。
- 每请求至多一个 `db.tx`；漏 await 会在请求结束时自动回滚并打 warn。
- 要跨请求保持事务用 `db.session`（v0.1.95）：id 是 **bearer 凭据**（不回给客户端、不写日志、
  不进 URL），会话只锁一个别名，会话内禁事务控制/会话状态 SQL，与 `db.tx` 双向互斥，
  **无自动提交**（空闲/超寿命由 host 回滚判死）——详见 `db-guide.md` §4.5。
- `db_access` 里给某库写了 `read_only: true` 却只加这一条 → 该库的 `enforce` 仍继承
  `defaults`（若 defaults 是 `off`，**等于没设防**）。要设防就把 `enforce: deny` 写在
  `defaults` 里，或在该库条目里显式写一遍（v0.1.89）。
- 配了 `allow: { sources: [ws] }` 或 `[anon]` 却永不命中：source **只有** `http` / `task`
  两个取值，WS 帧按 `http` 计（v0.1.89）。
- 定时任务访问被授权的库报 `db_not_granted`：任务桥没有 user/module/tenant，只能靠
  `sources: [task]` 授权（v0.1.89）。
- `db.asSystem()` 救不了 `db_access` 的拒绝——它只绕过**租户**防护，不豁免访问控制
  （v0.1.89 有意的行为变更，升级到 `deny` 档前先查存量 `asSystem` handler）。
- `db.listColumns(c).nativeType` 是方言**原始声明文本**、零归一化（sqlite `INTEGER`、
  mysql `varchar(64)`、pg `character varying(32)`/`integer[]`）——要跨方言判断类型请
  自己写映射，别假设三方言给出同一种串（v0.1.90）。
- 内省结果**不是标识符白名单**：`listColumns` 返回的列名**禁止**回填 `db.table()` 构造器
  或拼进裸 SQL——构造器只认 `SchemaRegistry`（未登记表报 `unknown table`）。内省是目录读，
  不是授权后的建表契约（v0.1.90）。
- `listColumns/Indexes/ForeignKeys` 对「表不存在 / 不可见 / 在别的 schema」一律返回**空数组**
  （不报错、不区分原因）；sqlite 表名含 `.`（跨库前缀）或畸形（超长 / 控制字符）也返回空数组。
  别把空数组当成「查询出错」——要校验表名先用 `db.listTables(prefix)`（v0.1.90）。
- `listColumns("foo_bar")` 里的 `_` 是**字面量**（等值匹配），不是 LIKE 通配符——能精确查到
  名为 `foo_bar` 的表；误以为它会「前缀模糊匹配」是常见错（v0.1.90）。
- `beforeEach` 是单一全局钩子，跨 `describe` 被覆盖——多 describe 文件在各 `it` 内联准备。
- WS Binary 帧 `http.body` 是 `null` 不是乱码——取字节用 `http.bodyBytes()`（v0.1.16）。
- `ws.send` 的帧型由**参数类型**决定：string → Text、Uint8Array → Binary——回显二进制协议时
  别把字节先 decode 成 string 再发（帧型就变了）。
- `ext_boot.js` 里别写库/发广播/打外部接口——执行次数是「模块数 + `pool_size` + WS Worker 数
  （每路由 `ws.workers_per_route`）」，副作用按此放大；boot 只做全局装配。
- `ext_boot.js` 顶层 `await` 忘了 `export {};` → 看起来莫名的 SyntaxError（CJS 启发式误判）。
- 静态站深链刷新 404：web 挂载没写 `spa: true`（默认关，刻意为之）。
- IM 预览/爬虫只看到默认标题：`html_meta`（构建期 JSON）覆盖不了**按数据**的路由 —— 用
  `server.html_meta_handler` 指一个 GET handler（v0.1.25），见 §10「静态站点与 per-route meta」。
- `vars.get("X")` 恒 `null`：`X` 没写进 config 的 `vars:` 段（fail-closed，不读 OS env）。
- 动态 meta 的 handler 要读**原始请求路径**得看 `http.query.path`（percent-encoded，自己
  `decodeURIComponent`）；它不经守卫、拿不到 `http.user`（页面请求本来也没有 Bearer）。
- `oj exec` 脚本里 `json.ok(x)` 不打印 x——`json.*`/`finish` 空转（没有 HTTP 消费方）；
  要输出用 `console.log`/`log.*`（`console` 仅 exec 运行时提供，拷进 handler 是
  `ReferenceError`；v0.1.55 起通道分离——`console.log`/`info` 原样 stdout，
  `console.debug`/`warn`/`error` 与 `log.*` 走 stderr）。`oj exec` 迁移默认 off
  （serve dev 缺省 auto，两命令相反）。

## 14. MCP 与 JSON-RPC（agent 接入，v0.1.110）

> 何时读我：要让 Claude / Cursor / 其他 agent 工具直接调 oj 接口，或想要裸 JSON-RPC 通道时。

oj 从 OpenAPI 链一键出 agent 接口，两条线路共享同一份 tool 定义（`oj openapi` 的
生成链 + tool 净化/拼装），应对不同分发场景：

| 线路 | 形态 | 适合 | 路由变更 |
|---|---|---|---|
| **B：serve 内建** | `server.mcp.enabled: true` → `{base}/mcp`（MCP streamable HTTP）；`server.rpc.enabled: true` → `{base}/rpc` | 服务在线、client 可直连 | **自动**——端点每次请求读活路由表（热更/reload 代际即时生效；dev 裸新增目录路由不进 RouteTable，与 HTTP 直访同口径） |
| **A：离线 codegen** | `oj mcp` 生成零依赖 Node.js stdio server | 服务在别处 / 不给直连 / 要经 MCP client 配置分发 | 须**重跑 `oj mcp`**（文件型快照，头注释带 spec_hash 可比对） |

### 运作方式：从路由表到一次工具调用

单一来源：**没有独立的「MCP 层」**——tool 定义就是路由表的投影，链路为：

```
路由表（src/ 目录镜像或 dist manifests）
  → serve::openapi::generate            # 与 oj openapi 同一份 spec
  → serve::mcp::spec_to_tools           # spec → tool 数组（净化名 + 嵌套三键 inputSchema + tags）
  → 线路 B：每请求现算                   # 热更/reload 即时生效
     线路 A：oj mcp 时内嵌进 JS 快照     # 路由变更须重跑 oj mcp
```

**tool 定义怎么来**：每个路由一行 tool。`name` = 净化 operationId
（`[^a-zA-Z0-9_-]`→`_`，>64 截断 + 散列后缀；v0.1.134 起 `oj_` 前缀保留——
撞名启动 fail-fast）；`inputSchema` 恒为嵌套三键 `{path?, query?, body?}`
（path 键内全必填；未声明契约的端点 description 标注
`(no declared input contract — inspect source)`）；`tags[0]` = 模块名
（分组/检索的 group 维度）；`annotations` 由动词派生（GET →
`readOnlyHint`，DELETE → `destructiveHint`——agent 的确认链靠它生效）。

**tools/list 的决策点**（线路 B `handle()`；线路 A 模板同逻辑）：

```
tools_for（openapi→spec_to_tools，modules 白名单 fail-closed 过滤）
  → filter_tools_for_display（scopes 档位 + act_mask 只裁**可见性**）
  → expose 三态分面：
       flat    → { tools }
       grouped → { tools, _meta["com.only-js.groups"] }   # 分组面同一裁剪后集合
       routed  → { tools: [oj_search_tools, oj_list_groups] }
```

**tools/call 的执行链**（两线零语义漂移）：`oj_` 前缀**先**短路进元工具
（不经 tools_for——catalog 生成错误不得误报 -32601）→ 业务名进
`tools_for` 全集查找（**调用面不裁**，展示裁剪只影响 list/search）→
raw pattern 填充（单段 `encodeURIComponent`；catch-all 逐段编码、跨段 `/`
保留）→ normalize → 路由表 lookup（命中行必须即本 tool 的行，防
catch-all 阴影穿越）→ **admit 单点**以 scopes 三档动词映射终审（被裁
tool 直呼 403，未知名 -32601）→ handler 执行 → Capture 映射
（`code==0` → content+structuredContent；`code!=0` → isError +
`[code=<n>]` 冻结前缀；SSE → isError 不缓冲）。

**元工具执行**（routed 模式）：`run_meta_tool` 内部重跑
`tools_for` + 同一 `filter_tools_for_display`——**search/list/groups 三个
面共享同一集合**：无权工具在三面都不存在（命中/无命中/未授权同形状，
防探测；隐藏的是上下文占用，不是存在性）。检索为纯本地全量扫描
（大小写不敏感子串；name 2 / description 1 / group 1 叠加；score desc +
name asc；limit 缺省 10 钳 50），每次记 INFO 命中率日志
（`mcp search: query=.. group=.. limit=.. returned=.. zero=.. elapsed_ms=..`
——线路 A 模板走 stderr 同字段）。结果经统一封装
`{content:[{type:"text",text:JSON}], structuredContent}`——两线同形状。

**响应缓存**：`/mcp`、`/rpc` 全部响应（含 JSON-RPC error）统一
`cache-control: no-store`——list 按凭据裁剪，防共享中介缓存把甲的
可见集回给乙。

### 配置

```yaml
server:
  mcp:
    enabled: true          # 挂 {base}/mcp（缺省不挂）
    modules: [user, order] # 可选：模块 tag 白名单（fail-closed，无交集 = 空 catalog）
    allow_anonymous: false # enabled 且未装配 auth 插件时缺省拒启；显式 true 才放行
    act_mask_destructive: true  # v0.1.130 代操作遮蔽（缺省 false；推荐开启）：
                                # claims.act 存在的会话（obo 换签的机器人代员工）
                                # 一律拒 delete 且 tools/list 隐藏 destructive tool
    expose: flat           # v0.1.134 列表面三态：flat（缺省）/ grouped / routed，见下
                          # 「工具分组与检索路由」。`oj mcp --expose` 覆盖 config 值
  rpc:
    enabled: true          # 挂 {base}/rpc（缺省 false）
    allow_anonymous: false # 与 mcp 同口径：enabled 且未装配 auth 插件时缺省拒启
```

`mcp.enabled`/`rpc.enabled` 而 config 无 `auth:` 段且未写对应 `allow_anonymous: true`
→ **启动 fail-fast**（tool 枚举面绝不静默匿名外露；两端共用执行链，门控口径一致）。

**arguments 形状**：`tools/call` 的 arguments 与公布的 inputSchema 逐字同构——
顶层三键 `path`（path 参数对象，键内全部必填）、`query`（query 参数对象，
required 随契约）、`body`（requestBody schema）。

### 线路 B：`{base}/mcp`

MCP 2025-06-18 streamable HTTP 的 **stateless 子集**（无 `Mcp-Session-Id` 概念，JSON
响应合法）。方法集：`initialize`（协议协商：客户端版本在
`2024-11-05 / 2025-03-26 / 2025-06-18` 内则回显，否则回最新）+ `capabilities` +
`serverInfo`；`ping`；`tools/list`；`tools/call`。通知（无 `id`）→ 202 空响应；
batch → `-32600`（MCP 已移除 batch）；`Accept: */*` → 406（须显式
`Accept: application/json`）；非 JSON Content-Type → 415；体超 `server.max_upload` → 413。

**tool 名** = 净化后的 operationId：`[^a-zA-Z0-9_-]` → `_`，超 64 字符截断 + 散列后缀
（如 `file/{*path}` GET → `file___path__get`）。**输入**（嵌套三键，见上）：
path 参数键内恒必填（单段值 `encodeURIComponent`——含 `/` 会正确 miss；catch-all
`{*name}` 逐段编码、跨段 `/` 保留）；未声明契约的端点 description 标注
`(no declared input contract — inspect source)`。

**结果映射**（与 HTTP 语义解耦——解析从不 gate 在 HTTP 状态码）：

| 上游 | tools/call 结果 |
|---|---|
| 信封 `code==0` | `content`（text）+ `structuredContent`（= data） |
| 信封 `code!=0`（业务错） | `isError: true` + `[code=<n>] <msg>` 前缀 text（HTTP 200，**不**是 JSON-RPC error；v0.1.130 起前缀**文案冻结**——agent 侧可程序化解析 `code`，正则 `^\[code=(\d+)\] `） |
| 非 envelope（如 `json.raw`） | 原样 text content，无 structuredContent（raw 响应**豁免**信封检测——裸业务数据恰好带 code/msg/data 键也不误判）；非 2xx 信封体同样加前缀，非信封体原样 |
| `json.stream`/`json.sse`（SSE） | `isError`「streaming endpoint, not supported via MCP」（不缓冲） |
| 传输失败 / 超时（30s） | `isError` |

### 工具分组与检索路由（expose 三态，v0.1.134）

工具数量膨胀后（方案市场多模块安装），`tools/list` 全量枚举既吃 client 上下文
又难找工具。`server.mcp.expose`（线路 A 同形：`oj mcp --expose`，CLI 覆盖
config）给列表面三态：

| 模式 | tools/list 形态 | 适用 |
|---|---|---|
| `flat`（缺省） | 全量 tools，零变化 | 工具少（几十个内） |
| `grouped` | 全量 tools + `_meta["com.only-js.groups"]` 分组面 | 人浏览/按模块折叠 |
| `routed` | 只回两个**元工具**（见下）；业务工具经检索发现后直呼 | 工具多、client 支持检索流 |

- **grouped**：`_meta` 是 MCP 协议**扩展位**（反域名点分键），不是 result 顶层
  新键——严格客户端（如 Jackson `FAIL_ON_UNKNOWN`）不炸；groups 为
  `[{name, tool_count}]`（模块 tag 首现序），与 tools **同一展示裁剪后集合**
  （scopes/act_mask 裁掉的工具不进组——分组信息不放大暴露面）。
- **routed**：list 恰好两个元工具——
  `oj_search_tools`（args：`query` 必填**且非空**——空串是任意串子串，不拦则一次
  call 拉平整个目录、routed 不枚举形同虚设，v0.1.135 起 -32602 两线同拒；
  `group`/`limit` 选填）与
  `oj_list_groups`。检索语义：对**展示裁剪后**集合大小写不敏感子串匹配，
  score = name 2 / description 1 / group 1 可叠加，score desc + name asc；
  limit 缺省 10、上限 50，**仅 JSON 整数参与钳制**（`3.5`/`"5"` 按缺省 10，
  两线一致——v0.1.135 对齐；下限钳 1 防 `limit=0` 伪造命中假零信号）；match 项带完整 `inputSchema`（直呼所需契约）+
  `group` + `annotations`（destructiveHint 透传不丢）。返回
  `content` + `structuredContent`（两线同形状）。**call 面不变**：list 之外的
  业务 tool 名照呼（spec 允许 call 名不在 list 内——客户端策略差异，
  warden/Codex 先例；e2e 钉）。
- **防探测口径**：search 与 tools/list 跑**同一**裁剪后集合——无权/不存在/无命中
  同形状（`matches: []`）。隐藏的是**上下文占用**，不是工具存在性：已知工具名
  直呼被 scopes 裁 → 403（`[code=403] `），未知名 → -32601（存在性 oracle 是
  有意保留的文档化策略）。
- **元工具保留名（v0.1.135 由前缀收窄为精确名）**：业务 tool 净化名**恰好等于**
  `oj_search_tools` / `oj_list_groups` 才启动 fail-fast（装配与 `oj mcp` 双路扫描；
  报错列 sanitized name + operationId + method + oa_path）。`oj_` 前缀本身不再有
  特殊含义——模块名以 `oj` 开头（如 `oj-market` → `oj_market_*`）合法，call 面
  直呼照常；派生 operationId 恒带 `_<method>` 后缀，精确撞名仅可能来自未来的
  operationId 覆盖能力。扫描先经 `server.mcp.modules` 白名单裁剪——**被排除的
  模块不参与校验**（不暴露就不阻断启动）。
- **命中率日志**：每次检索记 INFO
  `mcp search: query=.. group=.. limit=.. returned=.. zero=.. elapsed_ms=..`
  （线路 A 模板走 stderr 同字段）——零命中与耗时突增是后续排序/索引优化信号源。
- **线路 A 已知分歧**：`oj mcp` 产物在**生成期**应用 `server.mcp.modules` 白名单
  （静态固化，v0.1.135 起——此前产物含全量模块，配置的暴露限制被静默放大；
  保留名检查亦在裁剪后集合上跑，与 serve 装配同口径）；无 per-request user，
  分组/检索面聚合**全量（白名单内）** tools（act/scopes 仍在执行侧拦，仅分组
  统计预可见——名称/计数级）；`searchTools` 本地实现与 serve 侧**共享一致性
  向量**钉语义（`serve/src/fixtures/mcp_search_vectors.json`）；元工具名单经
  `META` 单源派生（与 serve `meta_tool_defs` 同源注入，新增元工具无需改模板
  拦截逻辑）。
- **缓存**：`/mcp`、`/rpc` 响应统一 `cache-control: no-store`（tools/list 按凭据
  裁剪，防中介缓存把甲的可见集回给乙）。

### `{base}/rpc`：裸 JSON-RPC 2.0

method = operationId（如 `user_account_get`），params 形如
`{"path": {...}, "query": {...}, "body": {...}}`（与 MCP arguments 同构）。成功：
`result` = 信封 `data`；业务错误：JSON-RPC **error 对象**（code 取业务 code、message
取业务 msg 带 `[code=<n>] ` 前缀（v0.1.130 冻结文案）——MCP 用 isError 而裸 RPC 没有该
概念，error 对象才是正确载体）。同一
`initialize`/`ping`/通知/batch 纪律。

```bash
curl -s http://localhost:9778/v1/api/rpc -H 'content-type: application/json' \
  -H 'accept: application/json' -d \
  '{"jsonrpc":"2.0","id":1,"method":"user_account_get","params":{"query":{"id":"1"}}}'
# → {"jsonrpc":"2.0","id":1,"result":[...]}
```

### 机器人凭据：svc 三档 scopes + obo 换签（v0.1.130）

`claims.scopes` 非缺席时，凭据按**三档动词映射**收口（对 `/mcp`、`/rpc`、直连
REST 三面同规则，服务端单点判定——客户端侧不判权限）：

| 档位 | 动词 | 说明 |
|---|---|---|
| `read` | GET | 只读面 |
| `write` | POST / PUT / PATCH | 含**按 POST 发查询**的业务路由（企业 admin 惯例）——POST 一律按 write 档判定 |
| `destructive` | DELETE / DEL | 破坏面 |

语义细则：**缺席** = 全量随 roles（旧 token 零破坏）；present-but-empty（`[]`）=
全拒；显式 `null` 同 present-but-invalid 全拒（fail-closed）；未知档名 = 档位不符拒（文案逐字 `missing scope: <tier>`，HTTP 403 信封 /
`[code=403] missing scope: <tier>` isError）。两条绕过 POST-as-query 判定的正路：
① 查询类业务路由改 GET + query 参数（首选）；② 该机器人签发时纳入 `write` 档。
`/ws`（WebSocket 升级）**不经** scopes/jti/act_mask 门（升级面只过守卫 verify）。

**svc 凭据与 jti 吊销**：`claims.svc` 存在的凭据逐请求查 `oj_svc_token` 表核销
（30s TTL 正缓存 + miss 穿透 v0.1.132、2s 负缓存 v0.1.133——吊销/宽限移出后最长 30s
全网失效；**新签发/轮换的 jti 即时可过门**，miss 穿透重查；穿透仍 miss 的
伪造/未知 jti 开**全局 2s 负缓存窗**（所有未知 jti 共享：窗内一律不打库直接
fail-closed，整窗至多 1 次真查——探测量与 DB 查询解耦；shortcut 不变：窗内
新签发 jti 最长拖 2s 才可见）；
查库失败/无行 fail-closed 恒拒）。行有效判定（v0.1.132）：无 `status`（存量行）/
`active` 恒有效；`superseded` 仅在 `grace_until`（epoch 秒）未过时有效——宽限
过期**自动移出有效集**（= 吊销，40311 同路径，无需删行）。运营走 admin 端点：
`POST /v1/api/admin/service-token/`（`{name, scopes}` → `{token, jti, expires_at}`，
v0.1.132 起明文落库——暴露面不变：admin list 永不回显 token，明文只在 create
响应与 svc 自认证的 `current`）、`GET /v1/api/admin/service-token/`（列表含
status/grace_until/expires_at，无明文）、`DELETE /v1/api/admin/service-token/{jti}`
（吊销=删行，立即生效）、`bot-binding`（provider+external_sub ↔ 员工 id 绑定
CRUD + CSV）、`obo-audit`（换签审计分页 + CSV）。`svc` 的 scopes **不约束换签
面**——scopes 收口的是机器人直连工具/路由的动词档位；换签产物（受托 token）
按**员工本人 roles** 生效（"够用，最终以员工本身的权限为准"）。

**svc 凭据自动轮换（R6，v0.1.132）**：90d 定长凭据的到期续签**不需要 admin 重
配**——由「当前有效 svc bearer 自身」认证的两个端点完成（新 token 仍由
`jwt.sign` 同一 secret 签发，密钥不出 oj；消费方零 admin 介入、零密钥暴露）：

| 端点 | 认证 | 行为 |
|---|---|---|
| `POST /v1/api/system/service-token/rotate` | 该 name **active** 的 svc bearer（守卫验签 + jti 门 + claims.svc/jti） | 旧行置 `superseded` + **24h 宽限**（宽限内旧 bearer 在途仍放行，过期自动 40311）→ 同 name/scopes 签新 token（新 jti，exp 重新计 90d）落库 → 返回 `{token, jti, expires_at}`。**幂等护栏**：宽限内的旧 bearer 再 rotate → 409；**并发栅栏**：两个并发 rotate 持同一 active bearer 时，条件 UPDATE（仅 active/存量 NULL 行可翻转，按影响行数判胜负）经行锁串行化——后到者命中 0 行 → 同一 409，不产生两行 active；翻转 + 插入 **同事务**（`db.tx`）——insert 失败整事务回滚，旧 bearer 仍 active，宽限窗内可重试恢复（瞬态故障不卡死账号） |
| `GET /v1/api/system/service-token/current` | 该 name **当前 active** 的 svc bearer（v0.1.136：宽限内的旧 bearer 也 40311 `bearer superseded`——被轮换凭据无权读出新令牌；jti 字节级比对） | 返回该 name 最新 active bearer `{token, jti, expires_at, scopes}`——消费方**跨重启恢复**最新令牌（用共享存储里 rotator 回写的最新 bearer 调），避免重新人工配置；全丢则 admin 重签 |

两端点 **scopes 豁免**（read 档 bot 也必须能自轮换——强制 write 档反而是提权
面；同 `/auth/obo` 先例），但 **jti 门照常**：吊销/宽限移出的旧 bearer 换不动。
可见性语义：新签发/轮换的 jti **即时**可过门（SvcGate miss 穿透重查，v0.1.132——
否则轮换后新 bearer 要等满 30s 缓存 TTL，"无感知续期"不成立）；吊销与宽限
移出仍 ≤30s 全网生效；穿透仍 miss 的伪造/未知 jti 开**全局 2s 负缓存窗**
（所有未知 jti 共享，窗内一律不打库直接 fail-closed，整窗至多 1 次真查——
探测量与 DB 查询解耦；shortcut：窗内新签发 jti 最长拖 2s 才可见——128bit
随机 jti 先探后签的概率可忽略）；查库失败恒 fail-closed 拒。
消费接法（惰性自愈轮换）：启动时 `GET current` 载入内存 → 临近 `expires_at`
或收到 40311 时 `POST rotate` 换新回写。参考实现
`sample/src/system/service-token/`（rotate/current）+ 集成测试
`sample/tests/svc-rotation.test.ts`。范围外：服务端主动续签
（`rotates_at`/`rotation_policy`）与「永不过期」另立 R 项。

**obo 换签**：`POST /v1/api/auth/obo`（Bearer svc token + `{provider,
external_sub}`）→ 员工受托 token（10 分钟，`claims.act.sub` 指回 svc 名——
`act_mask_destructive` 据此遮蔽 delete）。错误码契约（信封 `code`，HTTP 500）：

| code | 场景 |
|---|---|
| 40310 | 绑定缺失（该 external_sub 没有绑定行） |
| 40311 | svc 凭据已吊销（jti 不在册）——**换签面同步点查，revoke 立即 40311**（v0.1.137；不受 admit 30s 吊销缓存影响，该缓存只滞后 /mcp、/rpc 直连面） |
| 40312 | 凭据非 svc（普通员工 token 打到 obo；或 claims.svc 在但 roles 不含 bot——双查纵深） |
| 40313 | 员工已停用（users.disabled） |

标准消费模式：捕获 code → 40311/40312 告警运营（凭据/绑定面问题）→ 40310 提示
"未绑定，联系管理员" → 40313 提示 "账号已停用"；10min 过期（401）→ 重换签**一次**
再试，仍 401 告警。端到端骨架见 `sample/src/bot/wecom/api.ts` +
`scenarios.md` 场景 75；「从零到上线」任务导向路线图（选型 / 开通清单 /
检查单 / 运维手册）见 `mcp-bot-guide.md`。

### 线路 A：`oj mcp` 生成 stdio server

```bash
./bin/oj mcp -c config.yaml -d src          # → mcp/mcp-server.js（缺省输出）
OJ_BASE=http://localhost:9778 OJ_TOKEN=<jwt> node mcp/mcp-server.js
```

产物为**自包含** JS（Node ≥18，零依赖）：内嵌 tool 数组 + dispatch 表 + spec_hash；
NDJSON stdio（stdout 只出协议消息，诊断全走 stderr）。运行时 env：

| env | 必需 | 说明 |
|---|---|---|
| `OJ_BASE` | 是 | 服务 origin（如 `http://localhost:9778`）；非 localhost `http://` 启动时 stderr 警告 Bearer 明文 |
| `OJ_TOKEN` | 否 | Bearer token（与 CLI 同款 JWT） |
| `OJ_TENANT` | config 声明租户头时 | 租户头**值**；头名（非密钥）生成时已自 config 内嵌 |

MCP client 配置示例（Claude Code）：

```json
{ "mcpServers": { "oj": { "command": "node", "args": ["/path/to/mcp/mcp-server.js"],
  "env": { "OJ_BASE": "http://localhost:9778", "OJ_TOKEN": "<jwt>" } } } }
```

对外的 `{base}/mcp` 端点同理：client 支持 streamable HTTP 时直接配 URL +
`Authorization: Bearer <jwt>`，无需线路 A。

> **对 MCP 都是 GET 的 `readOnlyHint`**：GET tool 标 `annotations.readOnlyHint`，
> DELETE 标 `destructiveHint`——agent 侧据此决定是否需人工确认；业务写操作请仍走
> POST/PUT/PATCH/DELETE，不要为「方便 agent」把写 verb 注册成 GET。
