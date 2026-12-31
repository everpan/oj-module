# oj-module DevKit——模块开发手册 + agent skill

> **你在哪读这份文件？** 两种视图，内容同一份：
> - **业务工程里**（`.claude/skills/ojm-module-dev/`）：文件是随 `@oj-module/cli` 分发的**副本**，
>   直接读 `newcomer.md`（上路线）/ `SKILL.md` / `manual.md` / `runtime-api-reference.md`（导出 API 速查）
>   / 两本企微手册 / `publish-walkthrough.md` 即可闭环；
>   下文出现的 `docs/devkit/`、`packages/cli/` 是**框架仓库路径**，只用来解释文件怎么来的，
>   你本地没有也不影响使用。
> - **框架仓库里**（`docs/devkit/`）：这里才是源文件，改文档只改这一处。

面向用 `ojm` 开发前后端一体工程的开发者与 AI agent。本目录是**源文件**，
发布时由 cli 的 `prepack`（`packages/cli/scripts/sync-devkit.mjs`）把其中
**ojm 侧的 16 个文件**同步进 `packages/cli/devkit/`，随 `@oj-module/cli`
发布，再由 `ojm init` 分发到工程内。

整棵树覆盖前后端两侧，但仍是**两套独立分发的 skill**（同名不同物，别混）：

| 侧 | 本仓位置 | 用户工程里的落点 | 分发链 |
|---|---|---|---|
| ojm 模块开发（前端模块、契约、前后端对接） | 本目录顶层 16 个文件 | `.claude/skills/ojm-module-dev/` | `@oj-module/cli` 包（随包 16 个）→ `ojm init` 第 4b 步（分发其中 10 个，见下） |
| oj API 开发（后端 handler、全局对象、配置、测试） | `oj-api-dev/` 子目录（快照） | `.claude/skills/oj-api-dev/` | **oj 二进制自带**（`bin/devkit/`）→ `ojm init` 第 4 步 / `ojm vendor` 装·升后同步（0.2.57 起共用 `syncOjDevkit`，全量 `.md` **覆盖**——文档始终与已装 oj 版本一致） |

> **`oj-api-dev/` 子目录是快照，不是本仓维护的文档**：它与本机 oj 的
> `~/.local/share/oj/devkit/`（oj release 下载）逐字节一致，改它没有意义——
> 下次刷新即被覆盖。权威源在 oj 侧；它进本仓只为给框架贡献者一个
> 可 grep 的后端手册副本（后端细节以 oj 发布版为准）。
> 该子目录**不随 cli 包发货**（用户工程从 oj 二进制拿），`sync-devkit.mjs`
> 只同步顶层文件。

## ojm 侧文件（随 cli 包发货）

| 文件 | 用途 |
|---|---|
| `newcomer.md` | **新人上路线**（onboarding 主路径）：搭建脚手架 → 创建模块 → 模块自包含 → 编译 → 发布 → 升级；细节按章号指向 manual.md / publish-walkthrough.md |
| `SKILL.md` | Claude Code 等 agent 的 skill 入口：工作流、红线、新模块 checklist、陷阱速查，按章节号引用手册 |
| `manual.md` | 模块开发手册（14 章）：工程结构（module-root 单树 + 两处产物根；含 §1.7 handler 五红线——oj 运行时实测钉出，后端必读；§1.8 `#` 别名与 TS 投影）、写模块、契约与代码生成（含 §3.10 旧 contract.ts 工程迁移指南）、provider 接管（覆盖框架内置功能）、布局、i18n、构建发布、排查、CLI 子命令参考（含 §10.1 `ojm init` / `ojm update`（源码面：搭建 / 更新脚手架 + 源码同步 + dist 重编译）与 `ojm deploy` / `ojm deploy update`（产物面：空目录首装 + 升级编译产物，不碰源码）实战 + 私有 registry + overlay 迁移；ojm 原生命令 vs oj 透传命令）、方案包打包与分发（含 §11.1.1 引用式方案）、签名与信任、§13.1.1 web.route_prefix 自定义根路径、**§14 组织架构与通讯录**（内置部门/成员底座 + 共享读面 7 端点 + `scope` 两级门禁 + 归属权四条规则 + 源适配器接点，选人与按部门算人都读它） |
| `publish-walkthrough.md` | 方案包发布全流程（**新手照做版**）：构建打包 → **拿发布身份（「发布管理」申请凭证 → `ojm keygen --credential`；无站点才用离线 `--id`）** → 签名 → `market publish` 远端签名推送 → verify/trial 验证 → install + TOFU，含多人并发推送纪律、yank 下线与失败速查（手册 §11/§12 的过程版） |
| `framework-dev.md` | 框架贡献者路线（**仅框架仓库**）：改 `packages/runtime`、`packages/cli` 时的入口与红线 |
| `module-dev-and-cdn-playground.md` | 教学文档：开发态 ≠ 分发态、「怎么安装自己的模块 / 会不会重复」、本地 CDN 市场链路跑通（setup → publish → verify → 安装） |
| `sql-builder-missing-capabilities-pr.md` | 构造器能力缺口 PR 参考（**仅框架仓库**）：7 项诉求的闭环记录 |
| `runtime-api-reference.md` | **`@oj-module/runtime` 导出 API 专题**：按用途列全主入口导出的符号（模块契约/认证/用户信息/`fetchUserInfosByIDs` 批量反 N+1/RBAC/组件/hooks/store/租户/URL 与请求/树工具/图标/类型），每个给「做什么 / 谁用 / 红线」，附常见误用速查表 |
| `menu-rules.md` | 方案菜单归组规则专题：单根模块约定、自定义根路径 `web.route_prefix`、`category` 三值语义、admin 重写与视觉归组（手册 §13 的展开版） |
| `wecom-daikaifa.md` | 企业微信代开发集成：**凭据清单**（8 项 `vars`，按 Tier A/B/C 分层的来源与必填时序 + 可信域名/可信 IP 备案）、首次开通顺序（含 `suite_ticket` 依赖与引导期死锁的破法）、**用户 / 开发 / 部署三角色手册**、错误文案速查、与自建应用共存的语义变化 |
| `wecom-internal-app.md` | 企业微信**企业内部应用（自建应用）**集成：5 项 `wecom_corp_*` 凭据 + 2 项复用、回调只填「通讯录同步」一处、「验证并接入」四步自检、可见范围与可信 IP/域名、单企业私有化的边界（自建应用收不到成员变更事件）、共存配置、故障速查 |
| `wecom-multi-corp-links.md` | **平台运维 / 服务商运营**：一套部署服务 N 家企业的**专属登录链接运维清单**（方案一，运维零代码改动）——前置检查、逐企业接入 6 步、链接格式与参数、员工四入口、逐企业验收打勾、故障速查、日常运维；含企微工作台内早跳透传 `corp`/`agent` 的修复说明 |
| `wecom-customer-reauth-guide.md` | **客户企业微信管理员（可直接转发）**：站点重新部署后的**重新授权与数据恢复操作单**——服务商填写信息区、重新授权（管理员授权 / 可见范围全公司）、首次登录改密、组织架构同步、员工重新登录、角色权限重配、验收打勾、故障速查 |
| `solution-selfcheck.md` | **方案作者自查与修复手册**：跨请求状态串味（管理员打开方案市场后菜单/权限全丢）的症状速判、构建预警与 grep 自查、连打端点判定、三种修复方案（删自带判权缓存 / `http.user` 作 key / 跨请求状态落库）、发布包处置与升级验证 |
| `config-table.md` | **配置表（DSN）模式开发手册**：YAML 模式 vs 配置表模式、`ojm dev --config-table` 开启与 `--from` 约束、启动链路、出厂对账 token 持久化、配置管理页 dev 验证路径、边界与排障 |

> 上表 15 项 + 本文件 `README.md` = 顶层 16 个文件，全部随 cli 包发货。
> `ojm init` 第 4b 步**只分发其中 10 个**给业务工程：`SKILL.md` / `manual.md` / `README.md` /
> `runtime-api-reference.md` / `newcomer.md` / `wecom-daikaifa.md` /
> `wecom-internal-app.md` / `publish-walkthrough.md` / `solution-selfcheck.md` / `config-table.md`。
> 其余 6 个（`framework-dev.md`、`menu-rules.md`、`module-dev-and-cdn-playground.md`、
> `sql-builder-missing-capabilities-pr.md`、`wecom-multi-corp-links.md`、
> `wecom-customer-reauth-guide.md`）是框架贡献者或专题材料，只在 cli 包内可取。

后端 handler 本身的写法（`json` 信封、`db` 查询、`manifest.yaml`、`oj test`）、
站点挂载（`mounts`）、密钥信封（`secrets`）、vars、cors、schema 校验、broker/tasks/oidc/ws 等
属于 **`oj-api-dev` skill** 的范围——`ojm init` 已把它装到工程的
`.claude/skills/oj-api-dev/`（权威源随 oj 二进制分发，随 oj 版本更新，
本仓副本见上表）。

> **oj v0.1.58 起站点挂载迁移**：`server.api_prefix` / `app_path` / `app_prefix` /
> `static_sites` / `app_spa_fallback` 这五个站点键已被删除，改由顶层 **`mounts:`** 扁平表
> 承载（一行=一个 URL 前缀+一个目录，`api`/`web` 恰好其一）。旧键出现即被 `oj serve` fail-fast 拒绝。
> `ojm init` 模板已是 `mounts:`；oj 侧挂载、密钥信封、vars、cors、schema 校验等完整用法见
> `oj-api-dev` skill 手册。

## oj-api-dev 侧文件（快照，仅本仓参考）

| 文件 | 用途 |
|---|---|
| `SKILL.md` | oj 侧 agent skill 入口（工作流、红线、checklist、陷阱速查） |
| `api-manual.md` | 后端开发手册（13 章）：模块约定、全局对象 API、鉴权租户、测试、配置、构建发布 |
| `scenarios.md` | 场景速查（照抄就能跑） |
| `sql-builder-guide.md` | SQL 构造器专题指引（v0.1.82） |
| `blob-guide.md` | 对象存储单册（v0.1.147 收敛）：配置、静态 JS 面、动态注册、枚举/批量/分片直传与错误码 |
| `plugins/` | 第一方插件文档索引（v0.1.159 迁入）：12 个第一方 crate 的部署、配置与能力边界 |
| `mcp-bot-guide.md` | MCP 机器人对接指导手册（v0.1.130）：选型、开通清单、凭据模型、轮换与上线检查单 |
| `db-guide.md` | db 新人手册：配库 → 建表 → 增删改查 → 事务的上手路径与安全边界（逐 API 穷举仍以 api-manual 为准） |
| `deploy-tunnel-recipe.md` | 部署级隧道 recipe：跳板机后的库在部署层打通的配方（平台不做进程内 SSH 隧道） |
| `oj-test-guide.md` | `oj test` L1 测试专题指引 |
| `global.d.ts` / `oj-modules.d.ts` | handler 全局对象 TS 类型 + `#` 导入别名 ambient 兜底 |
| `oidc-implementation.md` / `oidc-integration.md` | OIDC 演示走读与集成说明 |
| `README.md` | oj 侧发布索引 + **v0.1.66→v0.1.82 逐版落地记录**（查「某个能力哪版有的」看这里） |

> 注意 `oj-api-dev/README.md` 里「由仓库 `docs/devkit/` 经 `cargo xtask build`
> 归置到 `bin/devkit/`」说的是**上游 oj 仓**的结构，不是本仓——本仓的
> `docs/devkit/` 是 ojm 侧 devkit（你正在读的这个目录）。

## 安装（业务工程）

**方式一（推荐）：`ojm init` 自动分发。** `ojm init` 把两侧 skill 都装进工程的
`.claude/skills/`（ojm 侧来自 cli 包；oj 侧来自 oj 二进制的 `bin/devkit/`，
已存在则幂等跳过）。无需手动拷贝。

**方式二：手动拷贝**（旧工程或不走 init 时）：

```sh
# 本 devkit（ojm 模块开发）：拷入工程的 Claude Code skill 目录（与 ojm init 第 4b 步同名单）
mkdir -p .claude/skills/ojm-module-dev
cp SKILL.md manual.md README.md runtime-api-reference.md newcomer.md \
   wecom-daikaifa.md wecom-internal-app.md publish-walkthrough.md \
   solution-selfcheck.md config-table.md .claude/skills/ojm-module-dev/

# 后端 API 开发另装 oj 自带的 devkit（独立 skill）：
# 权威源随 oj 二进制分发——本机安装在 ~/.local/share/oj/devkit/，
# 工程内在 bin/devkit/（ojm vendor / init 安装 oj 时一并落盘）
mkdir -p .claude/skills/oj-api-dev
cp ~/.local/share/oj/devkit/SKILL.md ~/.local/share/oj/devkit/api-manual.md .claude/skills/oj-api-dev/
```

安装后 Claude Code 里 `/ojm-module-dev` 或 `/oj-api-dev` 触发，
或直接说「用 ojm-module-dev 加个 xxx 模块」。

## 与 `ojm init` 的关系

两条分发链都接在 `packages/cli/src/init.ts`：

- **第 4 步**：`syncOjDevkit` 把用户 `bin/devkit/`（oj release 下载）下**全部 `.md` 覆盖**
  进 `.claude/skills/oj-api-dev/`（文档始终与已装 oj 同版本）；`syncOjGlobalTypes` 另以
  `bin/devkit/global.d.ts` 为单一真源刷新工程根 `global.d.ts`（陈旧则备份 `.bak`）。
- **第 4b 步**：从 cli 包内置 `devkit/`（prepack 由本目录顶层同步）拷
  `SKILL.md` / `manual.md` / `README.md` / `runtime-api-reference.md` /
  `wecom-daikaifa.md` / `wecom-internal-app.md` / `newcomer.md` /
  `publish-walkthrough.md` / `solution-selfcheck.md` / `config-table.md`
  → `.claude/skills/ojm-module-dev/`（已存在则幂等跳过）。

```mermaid
flowchart LR
  SRC["docs/devkit/ 顶层（ojm 侧源文件，只在此处维护）"] -->|"cli prepack：sync-devkit.mjs（只同步顶层，不含 oj-api-dev/）"| PKG["packages/cli/devkit/（发布副本，随 @oj-module/cli）"]
  PKG -->|"ojm init 第 4b 步（幂等跳过已存在）"| PROJ[".claude/skills/ojm-module-dev/"]
  OJBIN["bin/devkit/（oj 二进制自带）"] -->|"ojm init 第 4 步"| API[".claude/skills/oj-api-dev/"]
  OJBIN -.->|"本仓快照刷新：整目录覆盖（保持逐字节一致）"| SNAP["docs/devkit/oj-api-dev/（仅本仓参考，不发货）"]
```

## 更新

- **ojm 侧**：手册与 skill 随 `@oj-module/cli` 版本一起发布；升级 cli 后重跑
  `ojm init` 即可刷新（幂等跳过已存在的文件——若想强制覆盖旧拷贝，先删
  `.claude/skills/ojm-module-dev/` 再 init）。源文件只在仓库 `docs/devkit/` 顶层一处维护。
- **oj 侧**：手册与 skill 随 oj 版本发布；升级 oj 后用新 `bin/devkit/` 覆盖旧拷贝。
  框架贡献者要把本仓快照同步到新版：从 `~/.local/share/oj/devkit/` 整目录覆盖
  `docs/devkit/oj-api-dev/`（oj v0.2.1 起 14 个顶层文件 + `plugins/` 子目录，保持逐字节一致以便对账）。

> 本目录顶层 16 个文件是**自包含**的：业务工程拿到即可读懂，不需要工程仓库里的
> 其它文档。`oj-api-dev/` 子目录是 oj 侧快照，同样自包含（其自身 README 即索引），
> 但不随 cli 包发货、仅本仓参考。维护者视角的内容来源整理在 `framework-dev.md`（仅本仓）。
