# 配置管理页跟进：接 oj 0.2.3 服务端审计流水（设计稿 v1）

> 背景：oj 0.2.3 闭环三项 upstream 缺口（见 `docs/migration/oj-requirement-config-audit-and-masking.md`
> §0/§4）。页面侧跟进官方建议 1：`system/config-audit` 降级为老站点兼容层，服务端端点
> 可用时优先。建议 2（SiteInfo 维持 superadmin 角色判断）与建议 3（勿按 config_path
> 定位文件）均为零改动确认项，本设计只落实建议 1。

## 1. 探针事实（0.2.3 真机，DSN 模式，详见 migration §4）

- 端点：`GET {base}/_system/config/audit?limit=N`，superadmin 门禁；YAML 模式/老站点
  返回 409/404。信封 `code,msg,data`，data 为**数组**（新→旧）。
- 行字段：`action`（stage/revert/rollback/import…）、`actor`（`<动词>:<uid>`）、
  `sections`、`generation`、`sha256_before`、`sha256_after`（stage/revert 行**空**）、
  `patch`（stage=本次 patch；revert=null；rollback=上一代**整份脱敏 doc**，大字段）、
  `created_at`（epoch ms）。
- 已知 upstream 缺口：**reload 行缺失**（两次触发均未落行）——页面侧留痕继续补位；
  `limit` 无边界校验（0/1001 均 200）——页面固定传 `limit=200`。

## 2. 页面契约

### 2.1 runtime API（`#src/api/platform-config`）

```ts
export interface ServerConfigAuditRow {
	action: string;
	actor?: string;
	sections?: string[] | string;
	generation?: number;
	sha256_before?: string;
	sha256_after?: string;
	patch?: Record<string, unknown> | null;
	created_at?: number;
}

/** 服务端审计流水；端点不可用（404 老站 / 409 YAML 模式 / 网络错）返回 null，静默。 */
export function fetchServerConfigAudit(limit?: number): Promise<ServerConfigAuditRow[] | null>;
```

- GET `_system/config/audit?limit=N`（缺省 200），`silentError: true`；
- 200 且 data 为数组 → 数组；其余（含 throw）→ `null`。

### 2.2 审计抽屉（`audit-drawer.tsx`）双模式

- 打开时**先探测**服务端端点：非 null → **服务端模式**；null → 静默回退**页面侧模式**（现状渲染不变）。
- 服务端模式行渲染：`action`（徽标）/`actor`/`sections`/`generation`/`sha256_before`（前 8）/
  `sha256_after`（空显「—」）/`patch` JSON 序列化截断 120 字符（超长加 `…`）/`created_at`
  （epoch ms → toLocaleString，缺位「—」）。
- 模式提示条：服务端模式显示「来源：oj 服务端审计流水（含 CLI/导入全部动作）」；
  页面侧模式维持既有 `auditLimitNotice`。
- 探测与切换不得产生错误 toast（silentError）；老站点行为零变化。

### 2.3 零改动确认项（官方建议 2/3）

- SiteInfo 隐藏逻辑维持 superadmin **角色**判断——0.2.3 字段省略形态下依然正确，勿改字段存在性判断。
- 页面不消费 `config_path` 定位文件（GET config 0.2.3 实测无此键，`SystemConfigData.config_path?` 保持可选）。

## 3. BDD 用例

```gherkin
功能: 审计抽屉服务端流水模式（oj >= 0.2.3）
  场景: 服务端端点可用
    假定 fetchServerConfigAudit 返回 stage/revert/rollback 混合行
    当 打开审计抽屉
    那么 显示服务端来源提示条；行渲染 action 徽标 / actor / generation；
      rollback 行 patch 截断为前 120 字符加省略号；sha256_after 空显示「—」

  场景: 老站点回退（0.2.2）
    假定 fetchServerConfigAudit 返回 null（404）
    当 打开审计抽屉
    那么 无错误提示，回退页面侧留痕列表（现状渲染与分页不变）

  场景: YAML 模式老站回退
    假定 fetchServerConfigAudit 返回 null（409 audit requires DSN mode）
    当 打开审计抽屉
    那么 同老站点回退

  场景: runtime 解析
    当 GET 200 且 data 为数组
    那么 原样返回数组（新→旧不重排）
    当 404 / 409 / 网络异常 / data 非数组
    那么 返回 null 且不抛出

  场景: i18n
    那么 新增键 zh-CN / en-US 双语齐全（serverAuditSource 等）
```

## 4. 任务分解

| # | 任务 | 交付 |
| --- | --- | --- |
| UP-1 | runtime `fetchServerConfigAudit` + 单测（TDD 红绿）✅ `97b691c` | `platform-config/index.ts` + `tests/runtime/platform-config-api.test.ts` |
| UP-2 | 抽屉双模式接线 + 服务端行渲染 + i18n + 组件测试 ✅ `c759db88` | `audit-drawer.tsx` / locales / `tests/module/config-audit-drawer.test.tsx` |
| UP-3 | 门禁（lint/typecheck/全量测试）→ 并入 feat/ojm ✅ `e8e1f5f6`（防漂移守卫同步 stub）+ merge | 根仓 175 文件 1284 例 +5 skipped / 模板 72 文件 1361 例 / lint 0 error / typecheck 0 error；复审 CLEAN（5/5 BDD ADDRESSED） |

分支：`feat/config-server-audit`（自 feat/ojm 切出）；commitlint conventional、CJK 开头、禁 Co-Authored-By。

## 5. 变更记录

- 2026-12-15 22:48 初版：探针事实回填（migration §4 同源）、双模式设计、UP-1..3 分解。
- 2026-12-15 23:50 UP-1/UP-2 实现完成（`97b691c` / `c759db88`），验收三闸门全绿，详见实现报告 `20261215-2248-config-server-audit-report.md`。
- 2026-12-15 23:55 复审 CLEAN（5/5 BDD ADDRESSED、真机契约逐字一致；2 Minor park：串行探测 RTT 为设计固有代价、renderPatch 对 JSON 解码源构造性安全）；UP-3 防漂移守卫同步 `fetchServerConfigAudit` 进 cli RUNTIME_STUB（`e8e1f5f6`），全量门禁绿后并入 feat/ojm。遗留：0.2.3 真机 UI 端到端未复验（探针 API 级已全覆盖）；upstream reload 审计行缺失待上游复核。
- 2026-12-16 00:05 残余风险闭合——0.2.3 真机 UI 端到端复验通过（oj 0.2.3 DSN 站 `-b /api` + 仓库 Vite `VITE_REAL_API=1` 代理 + Playwright）：服务端模式全链（探测 200→提示条+6 行真实流水含 stage/rollback/revert 徽标+actor）、刷新链路（revert→stage→新行可见）、404 拦截回退（页面侧列表拉取 200）均实锤；截图留档 `up-01..03-*.png`（job tmp）。UI 登录链路一处环境坑入档：ojm 站 `server.base` 缺省 `/v1/api` 与仓库 Vite proxy `/api` 前缀不衔接，真机复验须 `oj serve -b /api` 对齐（T19 站 base 恰为 `/api` 故未暴露）。
