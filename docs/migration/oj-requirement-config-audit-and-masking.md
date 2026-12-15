# 上游需求：`_system/config` 审计持久化、DSN 凭据脱敏与读门禁

> 状态：**起草**（2026-12-15，配置管理特性分支终审遗留项）。
> 背景：oj 0.2.2 DSN 模式 `_system/config` 线格式下，配置管理页（web/system）已按
> 「页面侧缓解」交付，但以下三项缺口只能在 oj upstream 闭环。

## 1. 三项缺口与当前缓解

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
  场景: DSN 脱敏
    当 登录用户 GET _system/config
    那么 响应中凭据型 DSN 的 userinfo 为打码形态，无可直接使用的口令
  场景: 元数据读门禁
    当 非 superadmin 会话 GET _system/config
    那么 workers/leader 等进程元数据不可见（403 或字段省略）
```
