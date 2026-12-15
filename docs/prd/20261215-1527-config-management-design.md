# 系统管理·配置管理（oj 框架配置）设计（2026-12-15 15:27）

> 状态：**v3 终稿**（P0 三探针完成，六条裁定 A-F 回填；待用户终审后进实现）
> 上游事实来源：`docs/devkit/oj-api-dev/api-manual.md`「v0.2.0：DSN 表配置 + CRUD」、
> `docs/prd/framework-verification-playbook.md` §7.9（2026-12-14 真机实证的响应形状与坑位）。
> 评审记录见 §11。

## 1. 背景与动机

oj v0.2.0 起 `-c` 指向 DB DSN 时配置存 `_oj_config` 表，`{base}/_system/config`
升级为完整 CRUD：GET 脱敏 doc + 代际元数据、PUT patch 暂存（`?wait=0` → 202）、
POST 触发换代生效、`rollback` / `revert`、superadmin 写门禁（v0.2.2 收紧）。
该链路已于 §7.9 真机全线验证。

现有 `web/system` 的「系统设置」页管理的是 **`sys_setting` 业务设置**（站点标题、
登录方式等，走模板平台 API）。本设计新增**「配置管理」页**，管理 **oj 框架层配置**
（`_oj_config` 表），两层互不重叠。参考 VS Code 设置页的分层方案：
当前生效配置为只读基准层，管理员的修改为覆盖层，改动显式标记，reload 后生效；
并提供**版本快照（保留副本）与审计日志**，支持跨代回滚与操作追溯。

**真机事实修正（评审实锤 + P0 三探针定稿，与初稿相悖处已改正）**：

- `platform`/`fs`/`secrets`/`mounts` **不进配置表**（反自授权冻结）——对它们
  PUT 恒 400（探针②实锤文案 `section 'x' is not writable via table config`）。
  页面不存在「冻结段编辑面」，无此内容。
- **GET data 无 `sections` 字段**（探针①实测）——段列表 = `Object.keys(doc)`；
  DSN 模式亦无 `config_path`（yaml 模式有，值为裸文件名不含 DSN）。实测字段全集：
  `doc` / `pending` / `sha256` / `apply_status` / `generation` / `workers` /
  `leader_status` / `dsn_mode`。
- `restart_pending` **不是冻结段专属信号**：任何段（含 vars）随换代写入新一代后，
  其中需要进程级重建才能生效的项都会列入 `restart_pending`（§7.9 + 探针②实锤
  `restart_pending:["vars"]`）。页面以服务端清单为唯一事实源。触发响应三桶：
  `applied` / `restart_pending` / `kept_listener`。
- **P0 探针①（GET 门禁 + 脱敏）**：GET 对任意已登录用户 **200 开放**（admin 与
  superadmin 返回无差别，含全量 doc + pending + 元数据）；写面 PUT/POST 仅
  superadmin（403 带 roles 自诊 msg）。脱敏仅三字段 `******`（auth.jwt_secret、
  secrets.*_key_path）；**db.default 等 DSN 原文可见**（本站 sqlite 无凭据属侥幸，
  生产 postgres 凭据会泄露给任意登录用户——页面按「凭据型叶子」打码，§4.1；
  oj 侧缺口记 §9 upstream 诉求）。
- **P0 探针②（段级语义）**：**段级替换**——patch 顶层键=段名，段值整段替换
  （单键 patch 静默抹掉同段兄弟键实锤）；`mode:"merge"` 被静默忽略；点路径 400；
  非字符串 patch（boolean）202 接受且按 JSON 类型原样落库与返回。
- **P0 探针③（暂存跨重启）**：**持久可触发**——pending_json + rollout_id 落
  `_oj_config`，kill serve 重启后 `apply_status:"staged"`、pending 原样、不自动
  生效、POST 触发后正常生效；`generation` 为进程内计数，重启归零（§4.4 重启探测
  因此改用 loaded_at / workers pid 集）。
- **环境实锤（验收路径）**：探针站 vendored oj 实为 0.1.87（`-c` 不收 DSN），
  借 oj 0.2.2 二进制完成探针；0.2.2 登录签发 JWT `roles:[]` → superadmin 写门禁
  恒 403（缺陷未修）——真机验收须 **fresh init 站点（ojm 0.2.204 模板，登录
  payload 已带 roles）+ oj 0.2.2 二进制**，UI 登录链路直通写门禁（§9/§10）。

## 2. 目标 / 非目标 / 反目标

**目标**

- superadmin 可在页面上安全地修改 oj 框架配置（分段浏览、搜索、编辑叶子值、暂存、reload 换代生效）
- 改动可视化：修改项标记、「只看已修改」筛选、暂存状态、generation 与 workers 代际可观测
- **版本快照**：每次写动作留存脱敏 doc 副本，可跨代恢复（不止 oj 的单代 rollback）
- **审计日志**：页面发起的每个写动作（stage/reload/rollback/revert/restore）落审计表（谁/何时/动作/键集/sha 前后/快照）
- 非 superadmin 只读；脱敏项（`******`）不回显真值；提交 = 整段合并回写（未触碰项
  原样回传，oj 自动还原 masked 真值）
- dev 环境可开发调试（fake），DSN 站点真机可用

**非目标**

- 不迁移/改动 `sys_setting` 业务设置及其「系统设置」页
- 不做 per-user 个人配置层（「用户配置」= 管理员暂存覆盖层，全站生效，非个人偏好）
- 不做配置导出/导入 UI（CLI `oj config export` 已覆盖）
- **不做段级 DELETE**（`DELETE ?section=` 是立即换代不走暂存的破坏性动词，绕过全页
  安全模型；CLI/SQL 已覆盖。四位评审专家共识剔除）
- 不做 YAML 文件模式站点的写支持（oj 侧 PUT 恒 409；页面人话空态指路 CLI）
- 页面外写入不进审计：CLI（`oj config`）、SQL 直改、curl 直调 `_system/config`
  均不经过本页审计链路（限制声明见 §6.4）

**反目标（失败判定）**

- 整段提交漏带未改键，静默抹掉同段兄弟键（段级替换语义下的最大风险）——整段值必须
  由纯函数 `buildSectionPatch`（GET 段值 + edits 深合并）构建，单测钉死，禁止手拼 patch
- 非 superadmin 触发任何写操作（oj 门禁 403，UI 应事前禁用）
- 把 `restart_pending` 清单内的段提示为「已全部生效」——需进程重启的项必须明示
  （masked `******` 回写不再是风险：oj 自动还原真值，未触碰项原样回传即可，§7.9 ④ 已证）

## 3. 用户与权限（用户拍板：admin 可见·只读）

| 角色 | 能力 |
|---|---|
| superadmin | 读 + 写：编辑、暂存、reload、撤销暂存、回滚、快照恢复 |
| 其他 admin（登录用户） | 只读（动作条不渲染、输入禁用、顶部 Alert 说明只读原因） |
| 匿名 | 无页面（登录后路由，`/system` 父路由已 `roles: ["admin"]`） |

**P0 探针①结论（权限表定稿）**：GET 对任意已登录用户 **200 开放**（admin 与
superadmin 返回内容无差别），上表成立，entry.ts 路由 `roles: ["admin"]`。但 GET
返回含基建元数据（workers pid、DSN 原文等）且 admin 同样可见——**只读层不渲染
基建元数据**：「站点信息」折叠区仅 superadmin 可见；DSN 凭据由「凭据型叶子」打码
（§4.1）。

## 4. 信息架构与交互（VS Code 设置页风格；右侧为单段切换表单）

```
┌──────────────────────────────────────────────────────────────────┐
│ 配置管理  gen:3 ●idle [N段待重启]   [搜索框] [□只看已修改]         │
├────────────┬─────────────────────────────────────────────────────┤
│ ▣ server   │  # vars 段                          （站点信息 ⌄）   │
│ ▢ db       │  ┌──────────────────────────────────────────────┐   │
│ ▣ vars (2) │  │ ┃ RELEASE     [Input r42          ] 已修改 ↺  │   │
│ ▢ auth ⚠   │  │ ┃ FEATURE_X   [Switch on           ]          │   │
│ ▢ tenant ⚠ │  │ ┃ JWT_SECRET   [Input ******       ]          │   │
│            │  │ ┃ require_signed_claim [Switch] （风险说明ⓘ）  │   │
│            │  │ ┃ nested.key（对象） 只读 → CLI 指引           │   │
│            │  │ └──────────────────────────────────────────────┘   │
│            │  ＋ 添加键（仅 vars 段）                             │
├──────────────────────────────────────────────────────────────────┤
│ ⚠ 有已暂存未生效的修改    [保存暂存] [reload 生效]                 │
│                          [撤销暂存] [回滚上一代] [审计与快照]      │
└──────────────────────────────────────────────────────────────────┘
```

- **右侧形态（定稿）**：单段切换表单——左目录是段切换器，右侧只渲染选中段；
  搜索时左目录每段显示命中数徽标、右表单只渲染选中段的命中项
- **左目录**：antd Menu + 修改计数徽标；危险段（db/auth/server/tenant）带 ⚠ 标识
- **搜索**：纯前端过滤（doc 已全量在前端，无防抖）；匹配 key 路径 + 非脱敏值，
  大小写不敏感、命中子串高亮；无命中显示「无匹配配置项」+ 清除按钮；快捷键延后
- **「只看已修改」**：开关聚合列出全部本地脏项（跨段），点击定位到段与项

### 4.1 类型映射（防类型漂移；patch 按基准值类型序列化）

| 叶子类型 | 渲染 | patch 序列化 |
|---|---|---|
| string | Input（脱敏项 `******`） | string 保值 |
| boolean | Switch | boolean 原生类型 |
| number | InputNumber | number 原生类型 |
| object / array | 只读展示 + 「请用 CLI（oj config）修改」指引 | 不进 patch |
| 凭据型 DSN 叶子（db.default 等，值形如 `scheme://user:pass@host/db`） | 打码展示 `scheme://user:***@host/db`（凭据不回显） | 触碰 = 整值替换进整段；未触碰 = 原值（含凭据）随整段回传（oj 侧本就明文可见） |
| vars 新增键 | 默认 string 输入 | string |

- 相等判定用**基准值类型**比较（`false` ≠ `"false"`，避免误判脏）
- P0 探针②实锤：oj **接受非字符串 patch**（boolean 202 暂存、apply 后按 JSON 类型
  原样落库与返回）——Switch/InputNumber 直接按原生类型下发，无需降级字符串语义

### 4.2 动作条状态矩阵（两个独立脏态：本地未保存 / 服务端已暂存）

| 动作 | 启用条件 | 行为 |
|---|---|---|
| 保存暂存 | 本地脏（有未 PUT 编辑） | PUT `?wait=0`，patch = 各编辑段的整段值（GET 段值 + edits 深合并，§5/§7）；成功后本地态并入「服务端已暂存」 |
| reload 生效 | 本地脏 **或** apply_status=staged | 本地脏时**自动先暂存**（用户拍板）再 POST 触发；确认框列全清单（见 4.3） |
| 撤销暂存 | apply_status=staged | POST `?revert=1`；**同时清空本地草稿**（确认框明示） |
| 回滚上一代 | apply_status=idle/staged | POST `?rollback=1`；盲操作（API 无上一代内容）——确认框明示 |
| 审计与快照 | 任意（只读层只读） | 打开审计抽屉：流水列表 + 快照「恢复此版本」 |

- 黄条文案区分来源：「N 项本地修改未暂存」/「有已暂存修改（可展开查看暂存内容——
  GET 返回 pending 全量，他人暂存可视化）」
- `apply_status` → 头部徽标映射：`idle` → 绿 ●；`staged` → 黄 ●；未知值 → 灰 ●
  + 原文兜底；reload 进行中（409 `reload in progress` 命中后）→ 黄「换代进行中」

### 4.3 确认矩阵（Modal.confirm，经 App.useApp）

| 操作 | 确认内容 |
|---|---|
| reload（含自动暂存） | 将生效键清单（段+key+新值）+ **服务端 pending 实际内容**（GET pending 全量列出，含其他会话暂存项）、目标 generation、restart_pending 预警、复核结果异常时醒目提示 |
| 危险段（db/auth/server/tenant）编辑后的保存暂存 | **输入段名确认**（对齐 oj `reset-<名>` 交互）；文案注明：改错可致 worker fail-fast 当场死站、锁站自救窗口 = access token TTL（过期走 §7.9 手术脚本带外恢复）、`oj config export` 备份指路 |
| 回滚上一代 | 当前/目标 generation、「不可预览上一代内容、将生成新一代、oj 原生回滚仅限 supervisor 本生命周期（跨代恢复用快照）」 |
| 撤销暂存 | 「将清除服务端暂存与本页未保存的本地编辑」 |
| 快照恢复 | 目标快照的动作者/时间/generation、「将以整份配置回写为该版本」 |
| 删 vars 键 | 不弹窗；立即高亮为可还原单项 |
| 危险键（tenant.require_signed_claim、auth 匿名路径等） | 行内 ⓘ 风险说明（内置 i18n） |

### 4.4 可观测与守卫

- **头部「站点信息」折叠区**（superadmin 可见）：generation、sha256（首代为空串，
  显示占位「—」）、loaded_at（**数值 epoch 秒**，禁按字符串解析）、dsn_mode、
  leader_status、config_path（仅 yaml 模式存在，裸文件名）、workers[]
  （pid/generation——pid 变化即「worker 滚过一轮」的证据）
- **reload 成功判定**：POST 返回后轮询 GET，展示 workers 逐 worker generation；
  全部收敛才撤黄条转绿；混代（某 worker 落后）保持黄色警告「worker N 未跟上代」
- **restart_pending 会话内持久化**：「N 段待重启」徽标在头部常驻，直至探测到
  进程重启（**`loaded_at` 变化或 workers pid 集变化**——`generation` 为进程内
  计数、重启归零，不可作重启证据，P0 探针③实锤）才清除
- **并发复核**：PUT 前 **与** reload 前各重拉 GET，对比 `(generation, apply_status)`
  二元组（generation 单值不够——PUT 暂存不改 generation）；与页面 last-known
  不一致 → 弹确认框「检测到其他管理员的操作，继续将覆盖/生效其暂存内容」，不一致不发请求。
  注：进程重启后 generation 归零，mismatch 必然成立 → 走 confirm（安全侧误报，可接受）
- **外部代际变化**（复核/轮询发现 gen 变化且本地有草稿）：**弹窗确认保留/丢弃**，
  不静默清空
- **离开守卫**：本地有未 PUT 草稿时，路由离开 / 关 tab / tabbar「刷新」弹确认
  （keepAlive 保活下草稿跨页存活；刷新动作会 unmount，必须守卫）
- **只读态**：顶部 Alert「只读：配置修改需要 superadmin 权限」+ 输入禁用
- **长 key 排版**：label 等宽字体、超长省略 + Tooltip 全路径、值列固定宽

### 4.5 非 DSN 模式空态（YAML 站点）

- **特性探测谓词**：`dsn_mode` 为 **false 或缺失**（辅助信号：`apply_status`/`workers`
  缺失），或 GET 404 → 判定非配置表模式，渲染人话空态（「当前站点未启用配置表模式：
  YAML 模式请用 `oj config` / 编辑 config.yaml + reload；启用表配置见
  playbook §7.9」），不裸报错
- GET 探测请求带 `silentError: true`（404 归页面空态消费，不触发全局 toast 双报；
  写动作 400/409 依赖全局 toast，页面只改状态机不重复弹；403 在 catch 内分流透传
  服务端 msg）

## 5. API 契约（§7.9 真机形状；P0 探针补全合并语义）

前端新增 runtime API 域 `packages/runtime/src/api/platform-config/`
（复刻 `api/rbac` 的全局 request + 信封解包先例；**202 走专用 `putStage()`**——
通用 `env.data as T` 会把 202 的 data 缺位吞成 undefined，单测钉死此负向）。

| 动作 | 调用 | 成功响应（envelope） |
|---|---|---|
| 读取 | `GET _system/config` | `{code:0, data:{doc, pending, sha256, apply_status, generation, workers, leader_status, dsn_mode, loaded_at, config_path?（仅 yaml 模式）}}`——**无 `sections` 字段**，段列表 = `Object.keys(doc)`（P0 探针①实测） |
| 暂存 | `PUT _system/config?wait=0` body `{"patch":{段:值\|null}}` | **`{code:202, msg:"{\"staged\":true,\"rollout_id\":\"ro-…\"}"}`**（data 缺位、payload 在 msg 的 JSON 字符串里） |
| 触发（reload） | `POST _system/config`（空 body） | `{code:0, data:{generation, applied, restart_pending, kept_listener, unchanged?}}` |
| 回滚 | `POST _system/config?rollback=1` | `{code:0, data:{rolled_back:true, generation}}` |
| 撤销暂存 | `POST _system/config?revert=1` | `{code:0, data:{…}}` |
| 整份回写（快照恢复用） | `PUT _system/config` body 完整脱敏 doc | `{code:0, data:{unchanged?…}}`（`******` 自动还原真值，§7.9 ④ 真机证过） |

**错误契约**：匿名 401 / 非 superadmin 写 403（msg 带 roles 自诊，页面透传）/
非 doc-patch body 400 / YAML 模式 PUT 恒 409 / 无上一代 rollback 409 /
**并发触发 409 `reload in progress`**（串行锁，进 BDD）。

**P0 探针②结论（定稿）**：**段级替换**——patch 顶层键=段名，段值**整段替换**
（单键 patch 静默抹掉同段兄弟键实锤；`mode:"merge"` 被静默忽略；点路径 400）。
据此 §7 数据表与 fake 均按「整段回写」实现：整段值 = GET doc 段值 + edits 深合并，
未触碰项（含 masked `******`）**原样回传**——oj 对 masked 自动还原真值（§7.9 ④
已证），整段合并由纯函数 `buildSectionPatch` 保证，杜绝漏带键。

## 6. 审计与快照（用户拍板：保留副本便于回滚 + 审计日志表记录）

### 6.1 存储（模板平台新增域）

- 新表 `sys_config_audit`：`id, username, action(stage|reload|rollback|revert|restore),
  generation, sha256_before, sha256_after, patch_keys(json), doc_snapshot(json,
  脱敏 doc 全量副本), created_at`
- 复用模板既有迁移与审计模式（`sys_oplog` 同族；`rbac-audit` 先例）

### 6.2 平台 API（模板 `_platform` 域新增）

| 动作 | 端点（形状在计划期钉死） | 权限 |
|---|---|---|
| 记录 | `POST /api/system/config-audit`（页面在每个写动作成功后调用，携带 before 快照与动作元数据） | superadmin |
| 流水 | `GET /api/system/config-audit?page=` | superadmin |
| 快照恢复 | 无独立端点——取快照内 `doc_snapshot` 经 §5「整份回写」PUT 回 oj（masked 还原） | superadmin（oj 写门禁） |

### 6.3 页面呈现

- 「审计与快照」抽屉：动作流水（谁/何时/动作/键集/generation/sha 前后）+
  每行快照「恢复此版本」→ §4.3 确认矩阵 → 整份回写
- 快照恢复使跨代回滚成为可能（oj 原生 rollback 仅上一代且限 supervisor 生命周期）

### 6.4 限制声明（页面显著提示）

- 本审计为**页面侧留痕**：CLI（`oj config`）、SQL、curl 直调均不经此链路；
  客户端调用理论上可绕过。作为 oj 上游诉求（审计端点/历史代际持久化）记录到
  `docs/migration/`，上游落地后页面切换为服务端真源

## 7. 技术落点（我的决定，可推翻）

| 项 | 决定 |
|---|---|
| API 封装 | runtime 新域 `api/platform-config`（全局 request；202 专用 `putStage()`） |
| 页面 | `web/system/pages/config/`，entry.ts 挂 `/system/config`，标题 `system:menu.config` |
| keepAlive | **沿用默认保活**（草稿跨页存活符合 VS Code 心智）+ §4.4 离开守卫 + 进入页面轻量 GET 复核（与并发复核共用同一函数） |
| dev mock | `fake/platform-config.fake.ts`：内存态 doc + 暂存/generation/回滚状态机 + 审计列表；**段集严禁编造 platform/fs**；patch 语义按整段替换实现（整段值=GET 段值+edits 深合并，未触碰项原样保留） |
| 真机联调 | `VITE_REAL_API=1` 代理 §7.9 DSN 起站做真机验收 |
| i18n | `system:config.*`，zh-CN / en-US 双份（含危险键 ⓘ 说明） |
| 测试 | BDD 用例（§8）先行；runtime API 域单测（信封/202 解析/patch 构建含类型保真）+ 页面逻辑测试（脏标/搜索过滤/状态机），落点沿用仓库 vitest 现状 |
| 分支 | feature 分支（`feat/config-management`），完成后并入 `feat/ojm` |
| 页面状态 | TanStack Query（不轮询；动作成功后手动 invalidate）+ 本地编辑态 |

## 8. BDD 用例（验收锚）

```gherkin
功能: 配置管理页管理 oj 框架配置
  背景: superadmin 已登录，站点为 DSN 配置表模式

  场景: 分段浏览与只读基准
    给定 GET 返回 doc（auth.token_ttl="2h"、vars.RELEASE="r1"、
      tenant.require_signed_claim=false、auth.jwt_secret=******）
    当 打开配置管理页
    那么 左目录列出 server/db/vars/auth/tenant（无 platform/fs）
      且右侧按 4.1 类型映射渲染（Switch/InputNumber/Input）
      且 jwt_secret 显示 ****** 不出现真值
      且 require_signed_claim 渲染为 Switch 且值是 boolean false

  场景: 修改标记与单项还原
    当 修改 vars.RELEASE 为 r2 并切到 db 段再切回
    那么 vars 段徽标显示 1、RELEASE 项带「已修改」标记与还原按钮
    当 点击 RELEASE 的还原按钮
    那么 徽标归零、值回到 r1、patch 不含该键
    当 开启「只看已修改」
    那么 聚合列出全部本地脏项（跨段）并可点击定位

  场景: 未触碰项原样回传（整段提交）
    给定 用户仅修改 vars.RELEASE=r2，未触碰 vars 段其他键与 auth 段
    当 保存暂存
    那么 PUT body 的 patch 只含 vars 段（未编辑段不进 patch）
      且 patch.vars = GET doc.vars 整段深合并该 edit（含全部未触碰键，无遗漏）
      且未触碰的 masked 项以 ****** 原样出现在整段值里（oj 自动还原真值）

  场景: 暂存与 reload 生效（含确认步骤）
    当 修改 vars.RELEASE=r2 → 保存暂存
    那么 PUT ?wait=0 返回 202（putStage 解析 msg 内 JSON），黄条出现
    当 点击 reload 生效
    那么 弹确认框：列「vars.RELEASE: r1 → r2」、目标 generation、
      服务端 pending 实际内容（GET 全量，含其他会话暂存项）
    当 确认
    那么 自动暂存本地改动并 POST 触发，generation 递增
      且轮询 GET 展示 workers 逐 worker generation，全部收敛后黄条转绿
      且 restart_pending 含 vars 时提示「vars 已写入新一代，部分项需重启进程」

  场景: 本地脏直接 reload（用户拍板语义）
    当 修改 vars.RELEASE=r2 未保存暂存，直接点 reload
    那么 确认框清单包含该未暂存改动；确认后自动 PUT 暂存再 POST

  场景: 危险段强确认
    当 编辑 auth 段任意键并保存暂存
    那么 弹输入段名确认框，文案含死站风险、自救窗口 = token TTL、
      oj config export 备份指路
    当 输入的段名与段不符
    那么 不发出 PUT

  场景: 回滚与撤销（含确认与本地态处置）
    当 点回滚上一代
    那么 确认框明示「不可预览上一代内容、原生回滚仅限 supervisor 本生命周期」
    当 确认
    那么 generation 继续递增、doc 回上一代、本地编辑态清空
    当 apply_status=staged 且本地有草稿时点撤销暂存
    那么 确认框明示「将清除服务端暂存与本地编辑」；确认后黄条消失、草稿清空

  场景: 审计与快照恢复
    当 执行 stage/reload/rollback 任一动作成功
    那么 sys_config_audit 新增一行（username/action/键集/sha 前后/doc 快照）
    当 打开审计抽屉并点击某快照「恢复此版本」
    那么 确认后整份脱敏 doc 回写，doc 回到快照版本，审计新增 restore 行

  场景: 非 superadmin 只读
    给定 登录用户角色不含 superadmin
    当 打开配置管理页
    那么 顶部 Alert 说明只读原因、表单禁用、动作条不渲染
      且站点信息折叠区（config_path/workers）不渲染

  场景: 暂存内容可视化（GET 含 pending）
    给定 其他会话已暂存 vars.PROBE_X="y"（apply_status=staged）
    当 打开配置管理页
    那么 黄条出现且可展开，展开后显示 pending 内容（段+键+暂存值）
    当 页面重新 GET 复核
    那么 pending 展示与服务端一致，reload 确认框列出 pending 实际内容

  场景: 非 DSN 模式人话空态
    给定 GET 返回 404，或 data.dsn_mode 为 false/缺失（辅助：缺 apply_status/workers）
    当 打开页面
    那么 渲染人话空态（指路 YAML CLI 与 §7.9 启用路径），无全局 toast 双报

  场景: 并发与复核
    当 PUT 前 GET 复核发现 (generation, apply_status) 与 last-known 不一致
    那么 弹确认框「继续将覆盖/生效其他会话暂存」；取消则不发请求
    当 POST 返回 409 reload in progress
    那么 头部转「换代进行中」，不误报成功

  场景: 搜索过滤
    当 搜索框输入 token（大小写混合）
    那么 左目录各段显示命中数，右表单只渲染选中段命中项且子串高亮
    当 无任何命中
    那么 显示「无匹配配置项」与清除按钮

  场景: 离开守卫
    当 本地有未 PUT 草稿时切换路由 / 关 tab / tabbar 刷新
    那么 弹确认框，取消则草稿保留
```

数据表（**整段提交**视角——P0 探针②实锤段级替换：patch 段值 = GET doc 段值 +
edits 深合并后整段下发；「未触碰」项随整段**原样回传**，oj 自动还原 masked 真值；
仅编辑过的段进 patch，edits 空的段不发）：

| 项类型 | 展示 | 未触碰（随整段回传时） | 触碰但未改值 | 输入新值 | 还原 |
|---|---|---|---|---|---|
| string | 原值 | 原样回传 | 不产生 edit | 新值进整段 | 回基准、edit 剔除 |
| boolean/number | Switch/InputNumber | 原样回传 | 不产生 edit | 按 4.1 原生类型进整段 | 回基准、edit 剔除 |
| 脱敏值 | `******` | **以 `******` 原样回传**（oj 还原真值，§7.9 ④ 已证） | 不产生 edit（仍 `******` 视为未改） | 新值进整段（新值直写） | 回 `******`、edit 剔除 |
| 凭据型 DSN 叶子 | 打码 `scheme://user:***@host/db` | **原值（含凭据）原样回传** | 不产生 edit | 整值替换进整段 | 回基准、edit 剔除 |
| object/array | 只读 + CLI 指引 | 原样回传 | — | 不可编辑 | — |
| vars 新增键 | 空输入 | — | — | 并入整段（新键） | 整键从整段移除 |
| vars 删键 | — | 原样回传 | 不产生 edit | 整段中**移除该键**（整段替换下 omit 即删） | 恢复显示 |

## 9. 边界与风险

- **P0 三探针已完成（闸门解除，结论回填本稿）**：①GET 门禁 = 任意登录用户 200
  开放；②段级替换（整段提交）；③暂存跨重启持久可触发。
- **202 信封形变**：`{code:202, msg:"<json>"}` 与常规信封不同，误用通用解包会吞掉
  暂存成功态——专用 `putStage()` + 单测负向钉死。
- **暂存与本地态漂移**：GET 返回 pending 全量（探针①实锤），他人（含 CLI）暂存
  内容可在页面黄条展开可视化；reload 确认框列出 pending 实际内容
  （初稿「API 无暂存读取端点」的表述作废）。
- **并发写**：oj 单暂存槽 last-writer-wins；(generation, apply_status) 二元组复核是
  现有契约下的上限，不承诺完整互斥。
- **暂存跨进程重启（探针③实锤）**：暂存**持久可触发**——重启后 `apply_status:"staged"`、
  pending 原样、不自动生效、POST 触发后正常生效；黄条文案按此定稿（暂存可安全等待）。
- **fake 与真机漂移点**（P6 真机验收清单）：首代 `sha256=""` 渲染占位；
  `loaded_at` 数值 epoch 解析；`apply_status` 全集采样（idle/staged/rollout 期）；
  rollout 期间 GET 形状。（非字符串 patch 容忍度已由探针②定性：接受并保类型）
- **DSN 凭据脱敏缺口（upstream 诉求）**：oj 现状 GET 对 `db.default` 等 DSN 原文
  不脱敏，任意登录用户可见（探针①实锤；本站 sqlite 无凭据属侥幸）。页面以
  「凭据型叶子」打码展示缓解 UI 面泄露；oj 侧服务端脱敏 / GET 收紧记入
  `docs/migration/` upstream 诉求清单。
- **真机验收环境（探针环境偏差实锤）**：vendored oj 0.1.87 的 `-c` 不收 DSN；
  **验收必须 fresh init 站点（ojm 0.2.204 模板，登录 payload 已带 roles）+ oj 0.2.2
  二进制**，以 UI 登录链路直通写门禁（0.2.2 登录签发 JWT `roles:[]` 恒 403 的缺陷
  在 fresh init 模板下不触发；自签 token 仅为探针兜底）；种子 doc 的 `db.default`
  指向演练库——DSN 模式默认 db 池按 `doc.db.default` 解析，指向原库会把运行时行
  写到原库（探针④副作用披露）。
- **YAML 模式站点**（模板默认、`ojm dev` 常态）：入口保留，点击进人话空态
  （启用路径指路 §7.9）；fake 使 dev 常态可开发；真机验收必须在 DSN 起站形态进行。

## 10. 任务分解预告

设计终审通过后进 `superpowers:writing-plans`。阶段划分：
**P0 真机三探针（✅ 已完成，结论回填本稿）** → **P1 文档终稿回填（✅ 本稿）** →
P2 runtime API 域 + 平台审计域 + fake（TDD）→ P3 页面骨架与浏览（TDD）→
P4 编辑/暂存/reload/回滚/确认矩阵（TDD）→ P5 审计抽屉与快照恢复 + i18n polish →
P6 lint/typecheck/test 全绿 + DSN 真机验收（fresh init + oj 0.2.2 二进制，
§9 漂移点清单）→ P7 收尾并入 feat/ojm。

## 11. 评审记录（2026-12-15）

四位专家并行评审初稿，共 38 条发现（去重后按上文吸收）：

| 专家 | 发现 | 已采纳的关键修正 |
|---|---|---|
| 产品 | 1B/4M/5m | GET 读门禁探针 + config_path 只对 superadmin 渲染（B）；危险段分级+带外恢复指路（M）；reload 确认框一等设计（M）；DELETE 拍板剔除（M）；worker-skew 呈现（M）；restart_pending 会话持久化、审计、离开守卫、YAML 空态引导（m） |
| 架构 | 1B/4M/3m | 冻结段场景重写、restart_pending 以服务端清单为真源、fake 严禁编 platform/fs（B）；(generation, apply_status) 二元组复核、PUT 前也复核、草稿不静默清空（M）；类型映射+保真序列化（M）；silentError 双报（M）；keepAlive 决定（M）；putStage 专用 helper（m）；DELETE 剔除（m）；revert 草稿处置（m） |
| 设计 | 2B/3M/5m | 右侧单段形态定稿、搜索改命中数语义（B）；动作条状态矩阵（B）；段级粒度合并语义钉死（M）；「只看已修改」+他人暂存文案（M）；确认矩阵+离开守卫（M）；搜索/类型/只读态/长 key 规格补全（m） |
| 运维 | 2B/5M/3m | 段级 merge 语义探针（B）；危险段守门+锁站自救窗口（B）；workers 收敛判定+409 reload in progress（M）；审计（M→用户拍板升级为快照+审计表）；盲回滚确认+生命周期提示（M）；暂存跨重启必答（M）；fake 漂移清单（M）；YAML 探测谓词、PUT 前复核、站点信息区（m） |

用户拍板（2026-12-15）：入口 admin 可见·只读；危险段可编辑+强确认；
审计 = 保留副本便于回滚 + 审计日志表记录（§6 据此新增）；reload 自动先暂存再触发。

## 变更记录

- 2026-12-15 15:27 初版（评审稿）。
- 2026-12-15 v2：四专家评审修订——新增 P0 双探针闸门、危险段强确认、动作条状态矩阵、
  确认矩阵、类型映射、并发二元组复核、审计与快照域（§6）、409 reload in progress、
  keepAlive 与离开守卫、YAML 探测谓词与 silentError、冻结段事实修正（platform/fs
  不进表、restart_pending 非冻结段专属）；段级 DELETE 移入非目标；BDD 全面修订。
- 2026-12-15 v3（P0 探针回填）：三探针完成（报告 `.superpowers/sdd/20261215-1540-config-management-plan/task-123-report.md`），六条裁定落稿——
  **A 段级替换**：patch = 整段回写（GET 段值 + edits 深合并），未触碰项（含 masked
  `******`）原样回传；反目标第一条改写为「漏带未改键」，§7 数据表改整段提交视角，
  vars 删键 = 整段中移除该键；**B GET 含 pending**：暂存内容黄条可视化、reload
  确认框列 pending 实际内容，「API 无暂存读取端点」表述作废；**C 无 sections /
  dsn_mode**：GET 实测字段 = doc/pending/sha256/apply_status/generation/workers/
  leader_status/dsn_mode（无 sections/config_path），段列表 = Object.keys(doc)，
  YAML 探测谓词改 `dsn_mode` false/缺失；**D 凭据型 DSN 叶子**：打码展示 +
  整值替换进整段，oj 侧 DSN 脱敏缺口记 §9 upstream 诉求；**E 验收环境**：fresh
  init（ojm 0.2.204 模板，roles-in-payload 已修）+ oj 0.2.2 二进制，UI 登录直通
  写门禁，种子 doc db.default 指向演练库；**F generation 进程内**：重启探测改
  loaded_at / workers pid 集，并发 recheck 保持 (generation, apply_status) 二元组
  （重启后 generation 归零 → 按 mismatch→confirm，安全侧误报）。
- 2026-12-15 v3.1（T19 oj 0.2.2 真机验收校准）：
  - **路由与宿主**：`resolveLoginRoute` 改用 `_internalSetRoutes` 一次性装入「过滤后
    base + 全部模块路由」（RR 7.18 落入 HMR 树后 `patchRoutes` 不再重算 branches，
    否则动态路由深链/刷新恒 404）；`RouterProvider` 改自 `react-router/dom` 导入以
    恢复 `flushSync`；`/system` 与 `/system/config` 路由及 `requiredRoles` 显式纳入
    `"superadmin"`（模板种子 superadmin 仅持 `superadmin` 角色）。
  - **0.2.2 契约漂移**：DSN GET 可缺位 `loaded_at`（站点信息显示「—」；重启签名回退
    worker pid 集）；worker 代际随进程重启独立递增（可为顶层 gen+1），收敛判据改
    `worker.generation < target` 才算落后；首代 `sha256` 已为 64 位非空哈希；
    `rollback` 清空 `pending`；暂存跨 supervisor 重启持久且不自动生效（复核通过）。
