# 上游需求：`_system/config` 审计持久化、DSN 凭据脱敏与读门禁

> 状态：**已闭环**（oj 0.2.3，2026-12-15）。
> 背景：oj 0.2.2 DSN 模式 `_system/config` 线格式下，配置管理页（web/system）已按
> 「页面侧缓解」交付，但以下三项缺口只能在 oj upstream 闭环。

## 0. 闭环结论（oj 0.2.3）

| # | 需求 | 上游实情与落地 |
| --- | --- | --- |
| 一 | 服务端审计流水 | **0.2.3 新增**：全部写动词（PUT/DELETE/暂存/revert/rollback/POST 触发）落 `_oj_config_audit`（actor=JWT sub、action、generation、sha256 前后、脱敏 patch）；查询端点 `GET {base}/_system/config/audit?limit=N`（superadmin）；`oj config init` 导入落 `import` 行；**SQL 直写 `_oj_config` 不产生流水**（已知限制，部署纪律兜底）。页面侧 `system/config-audit` 自此为老站点兼容层 |
| 二 | DSN 读侧脱敏 | **0.2.0 已闭环**（本文档起草时误判为缺口）：GET doc/pending 三层脱敏、sha 按脱敏后 doc 计算、e2e 已断言。0.2.3 深挖补掉真实残留：`config_path` 回显（`/_system/health` 匿名端点 + GET 摘要）曾回显原始 `-c` DSN（含明文口令），现构造期打码 `scheme://user:******@host/…` |
| 三 | 元数据读门禁 | **0.2.3 新增**：`workers[]`（pid）/`leader_status` 仅 superadmin；普通认证用户字段省略（非 403）——页面非 superadmin 只读视图取 `doc`/`generation` 不受影响；`sha256`/`generation` 维持可见（与页面现状一致） |

## 1. 原始三项缺口与页面侧缓解（存档）

| # | 缺口 | 风险 | 当前缓解（本仓页面侧） |
| --- | --- | --- | --- |
| 一 | 服务端无配置审计/历史代际持久化：`_system/config` 写动词不产生审计流水，页面侧 `system/config-audit`（`sys_config_audit` 表）只覆盖本页动作 | CLI（`oj config`）、SQL、curl 直调均绕过留痕，回滚取证链断裂 | 页面 stage/reload/revert/rollback/restore 全量 POST `system/config-audit` 留痕（`web/system/pages/config/config-view.tsx`）；抽屉 `auditLimitNotice` 明示限制；快照 doc 落库前统一经 `maskAuditSnapshot` 脱敏（覆盖全部审计行） |
| 二 | GET `_system/config` 对 `db.default` 等凭据型 DSN 返回明文 userinfo（`postgres://user:pass@host/...`） | 任意能过登录的会话拉全量配置即得 DB 口令 | 页面 `displayValue` 打码展示；全部审计行（stage/reload/revert/rollback/restore）快照落库前统一经 `maskAuditSnapshot` 按「基线打码键 + 密钥名键」替换 `******`；PUT 整份回写 `******` 由 oj 还原真值（页面永不回传明文） |
| 三 | GET `_system/config` 对任意登录用户开放读：除 doc 外还含 workers pid、leader_status、loaded_at、sha256 | 拓扑/进程信息泄露面；pid 可辅助定位带外攻击目标 | 页面非 superadmin 只读且隐藏站点信息区（SiteInfo 仅 superadmin 渲染）；写门禁 0.2.2 已收紧 superadmin（见 `oj-requirement-supervisor-idle-exit.md`），读门禁未动 |

## 2. 诉求（建议上游采纳形态）

1. **需求一**：oj 侧为 `_system/config` 写动词（PUT/POST/rollback/revert）落服务端审计流水
   （操作者、动作、generation、sha256 前后、doc 快照或 patch），并提供查询端点；页面侧
   `system/config-audit` 保留为老站点兼容层，服务端端点可用时优先。
2. **需求二**：GET 响应对凭据型 DSN userinfo 按 202 暂存同款打码语义返回（`******` 或
   scheme://***@host 形态）；写侧已有「`******` 自动还原真值」语义，读侧补齐即闭环。
3. **需求三**：GET 增加读门禁（至少 workers/leader/loaded_at 等元数据收紧 superadmin，
   doc 明文按站点策略可配）。

## 3. 验收（BDD）

```gherkin
功能: _system/config 审计与脱敏闭环
  场景: 服务端审计
    当 经 CLI / curl 以 superadmin 凭据写配置
    那么 服务端审计流水可查到该动作与代际（不再依赖页面侧留痕）
    —— oj 0.2.3 已验收：config_api_e2e 审计用例（actor/generation/脱敏 patch/sha 对账）
  场景: DSN 脱敏
    当 登录用户 GET _system/config
    那么 响应中凭据型 DSN 的 userinfo 为打码形态，无可直接使用的口令
    —— oj 0.2.0 已验收（GET doc 脱敏 e2e）；0.2.3 补 health/摘要 config_path 打码
  场景: 元数据读门禁
    当 非 superadmin 会话 GET _system/config
    那么 workers/leader 等进程元数据不可见（403 或字段省略）
    —— oj 0.2.3 已验收：字段省略形态（e2e 断言 workers/leader_status 键不存在）
```

## 4. 页面侧真机复核（oj 0.2.3 探针实测，2026-12-15）

fresh init（ojm 0.2.204 模板）+ `oj 0.2.3` 二进制 + `-c sqlite://…` DSN 模式，API 直调探针（token 不落日志）：

| # | 实测项 | 结论 |
| --- | --- | --- |
| 1 | 审计查询端点 | `GET /_system/config/audit?limit=N` 仅 DSN 模式开放（YAML 模式 409 `audit requires DSN mode`）；信封 `code,msg,data`，data=**数组**（新→旧）；行字段 `action/actor/sections/generation/sha256_before/sha256_after/patch/created_at`（epoch ms） |
| 2 | 行形态 | stage 行 `patch`=本次 patch、`sha256_after` **空**；revert 行 `patch:null`；rollback 行 `patch`=**上一代整份 doc**（脱敏后，大字段——消费端需截断展示）；actor=`<动词>:<uid>`（如 `http_put:1`）；`revert/rollback` 动词为 **POST** `?revert=1`/`?rollback=1`（与页面现实现一致；PUT 形态 400） |
| 3 | **reload 行缺失** | POST 触发（两次，均 200 且正常换代）后流水**无 `reload` 行**——与官方回复「POST 触发落 reload 行」不符，待 upstream 复核；页面侧 reload 留痕继续补位 |
| 4 | limit 边界 | `limit=0`/`1001` 均 200 接受（未按文档 1..=1000 校验）；页面传固定合理值不受影响 |
| 5 | 元数据门禁 | 非 superadmin GET：`workers`/`leader_status` 键省略、`jwt_secret:"******"`；`doc/pending/apply_status/generation/sha256/dsn_mode` 保留；`loaded_at` 仍缺位（0.2.2 延续，页面 bootSignature 已兜）；admin/super 的 sha 一致（脱敏后计算） |
| 6 | YAML 模式形态 | GET config 为摘要裸对象（`config_path/sha256/loaded_at/generation/modules`，**无 doc/pending**）；写动词 409 `direct config writes require DSN mode`——配置管理功能在 0.2.3 明确 DSN-only |
| 7 | health `config_path` | sqlite 形态原样（无凭据段）；`user:pass` DSN 打码形态未真机复验（upstream `config_policy` 单测覆盖三形态，采信） |
