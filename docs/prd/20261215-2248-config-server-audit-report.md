# 配置管理页跟进：接 oj 0.2.3 服务端审计流水——实现报告

> 设计稿 `20261215-2248-config-server-audit-design.md` 的 UP-1/UP-2 实现记录。
> 分支 `feat/config-server-audit`（自 `5a696185` 切出），TDD 红→绿，每任务一 commit。

## 1. 改动清单

| commit | 任务 | 文件 |
| --- | --- | --- |
| `97b691c` | UP-1 | `packages/runtime/src/api/platform-config/index.ts`：新增 `ServerConfigAuditRow` 接口（设计 §2.1 逐字）+ `fetchServerConfigAudit(limit = 200)`——GET `_system/config/audit?limit=N` 带 `silentError: true`；200 且 `data` 为数组原样返回（新→旧不重排），404/409/网络错/data 非数组一律 `resolve null` 不抛。<br>`tests/runtime/platform-config-api.test.ts`：新增 4 用例（URL/limit 缺省/三种异常 null/非数组 null） |
| `c759db88` | UP-2 | `web/system/pages/config/audit-drawer.tsx`：双模式接线——打开先探测（`useQuery` enabled=open），探测中 Spin；`data` 为数组→服务端模式，null→页面侧现状渲染不变（页面侧查询 `enabled: open && probe === null`，探测先行）。服务端行渲染：action 徽标/actor/sections（数组 join、字符串原样、缺位「—」）/generation/sha256 前 8（空「—」）/patch JSON 截断 120 加「…」（null「—」）/created_at epoch ms→toLocaleString（缺位「—」）；提示条 `serverAuditSource`，页面侧维持 `auditLimitNotice`。<br>`web/system/locales/{zh-CN,en-US}.json`：`config` 段新增 `serverAuditSource` / `auditSections` / `auditPatch`（插在 `auditSha` 后）。<br>`tests/module/config-audit-drawer.test.tsx`：mock 增挂 `fetchServerConfigAudit`（缺省 null 保持既有 17 用例零改动），新增 3 用例（服务端渲染全字段/回退现状/i18n 双语齐全） |

零改动确认项（设计 §2.3，建议 2/3）未触碰：SiteInfo 维持 superadmin 角色判断；`SystemConfigData.config_path?` 保持可选。

## 2. 红绿证据

- UP-1 红：`fetchServerConfigAudit` 未实现时新 4 用例全挂（`4 failed | 17 passed`）；实现后 `21 passed`。
- UP-2 红：抽屉/i18n 未接线时新 3 用例全挂（`3 failed | 17 passed`，既有用例不受 openDrawer 探测参数影响）；接线后 `20 passed`。
- 终态验收：两文件合计 `Test Files 2 passed (2) / Tests 41 passed (41)`；`pnpm lint` 0 error（7 warning 全部为 `packages/cli/templates` 既有遗留）；`pnpm typecheck` exit 0。
- 测试标题修一处：`GET _system/config/audit…` 触发 `test/prefer-lowercase-title`，改为 CJK 开头。

## 3. 场景覆盖对照（设计 §3 BDD）

| BDD 场景 | 覆盖 |
| --- | --- |
| 服务端端点可用 | 组件用例 1：混合 stage/revert/rollback/import 行，来源提示条/徽标/actor/gen 4/sections 双形态/rollback patch 截断 120+…/stage sha256_after「—」/import created_at 缺位「—」，且 `fetchConfigAuditList` 未被调用 |
| 老站点回退（404） | 组件用例 2：探测 null→`auditLimitNotice` + 页面侧列表（alice/bob）+ `fetchConfigAuditList(1, 20)`；既有 17 用例均跑回退模式，分页/恢复/错误态行为零变化 |
| YAML 模式回退（409） | 与 404 同一组件 null 路径；runtime 用例单独钉 409→null |
| runtime 解析 | runtime 用例：200 数组原样返回；404/409/网络异常/data 非数组（对象/null/缺位）→null 不抛 |
| i18n | 组件用例 3：三新键 zh-CN/en-US 双语齐全 |

## 4. 遗留风险

1. **服务端模式分页未定制**：设计稿未约定，沿用 antd Table 默认（10/页）；200 行客户端分页无性能问题，后续可按需调 pageSize。
2. **服务端行 rowKey 用索引**：线上行无稳定 id 字段；服务端模式无 refetch/行变更操作，不构成正确性风险。
3. **每次开抽屉重新探测**：`staleTime` 默认 0，老站点每次打开多一次 404 GET（silentError 静默，无 toast）；换 0.2.3 站点即命中数据。可接受，不值得加缓存复杂度。
4. **UP-3 未做**（门禁全量测试→计划勾选→并入 feat/ojm）：超出本任务范围，待主流程执行。
5. upstream 既有缺口未变：reload 行缺失仍由页面侧留痕补位；`limit` 无边界校验由页面固定 200 规避（migration §4）。

## 5. 总结

本阶段（2026-12-15 23:34–23:50，约 16 分钟）按 TDD 完成 UP-1/UP-2 两任务两 commit：runtime 探测式查询函数与抽屉双模式接线全部落地，§3 BDD 场景全覆盖，验收三闸门（目标测试/lint/typecheck）全绿。过程插曲：commit message 反引号被 zsh 命令替换吞字（amend 修复）、抽屉嵌套 JSX 缩进重建、lint 标题大小写规则一处——均已闭环。
