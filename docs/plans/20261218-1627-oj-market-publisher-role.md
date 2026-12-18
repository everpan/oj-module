# 方案市场 publisher 角色发布与生命周期权限开放计划（2026-12-18 16:27）

## 背景

用户需求：

> `@packages/cli/templates/src/oj-market/ 对于方案市场 发布/信任审核/ 以及安装/停用/升级/回滚等，都可以让对应的 publisher 角色进行；同时 bump oj-market 版本`

现状：`oj-market` 0.2.8 中，市场根路由 `/oj-market` 已对 `publisher` 可见，但：

- 后端 `api.ts` 的 `upload`、`trust.get`、`trust.post`、`trust.review.get`、`enable`、
  `uninstall-impact.get` 仍硬编码 `assertSuperAdmin()`；`install` / `install.cancel` / `task` /
  `uninstall` 走 `assertSolutionOperator(name)`（仅 superadmin 或 `market_owner_key` 绑定归属者）。
- 前端 `MarketApp.tsx` 的 `canManage` 仅判 `roles.includes("superadmin")`，
  `publish/routes.ts` 的「信任审核」「离线包上传」`handle.roles` 也仅含 `superadmin`，
  导致 publisher 登录后页面按钮禁用、菜单不可见、后端 403。
- 相关中英文文案仍写「仅超级管理员 / superadmin 专属」。

## 目标（SMART）

- `publisher` 角色与 `superadmin` 一样，可执行方案市场的离线包上传、信任审核、安装/升级/回滚、
  取消安装、任务轮询、启用/停用、卸载（含卸载影响预检）。
- 普通登录用户（无 `publisher` / `superadmin` 角色）仍 403；仅绑定 `market_owner_key`
  而无 `publisher` 角色的归属者保持 0.2.8 既有口径（可装/卸/回滚自己名下方案，不可启停、不可审核信任）。
- `backfill`（站点目录回填）、`trust/key`（手动信任库增删）、`history.del`（失败历史清洗）、
  `mcp.catalog`（管理面 MCP 代理）仍保持 `superadmin` 独占，避免把站点级恢复与信任库直改能力下放。
- `oj-market` 版本 0.2.8 → 0.2.9（`solution.yaml` / `web/entry.ts` / `api/manifest.yaml`），
  重新构建、签名并同步随站 bundle。

## 非目标

- 不改动框架 runtime / cli 版本（保持 0.2.207，不重新发版）。
- 不开放 publisher 手动增删信任库 key 或执行站点目录 backfill。
- 不处理工作区既有的 4 个未提交改动（`remote-push.ts` / `trust.ts` / `usage.ts` 等）。

## 权限矩阵（BDD 规则）

| 能力 / 端点 | superadmin | publisher | 仅绑定 key 的归属者 | 普通登录用户 |
|---|---|---|---|---|
| 离线包上传 `POST /upload` | 200 | **200** | 403 | 403 |
| 信任库列表 `GET /trust`（离线上传探测） | 200 | **200** | 403 | 403 |
| 信任审核列表 `GET /trust/review` | 200 | **200** | 403 | 403 |
| 信任确认 `POST /trust` | 200 | **200** | 403 | 403 |
| 安装/升级/回滚 `POST /install` | 200 | **200**（任意方案） | 仅名下方案 200 | 403 |
| 取消安装 `POST /install/cancel` | 200 | **200** | 仅名下方案 200 | 403 |
| 任务轮询 `GET /task` | 200 | **200** | 仅名下方案 200 | 403 |
| 启用/停用 `POST /enable` | 200 | **200** | 403 | 403 |
| 卸载 `POST /uninstall` | 200 | **200** | 仅名下方案 200 | 403 |
| 卸载影响预检 `GET /uninstall-impact` | 200 | **200** | 仅名下方案 200 | 403 |
| 目录回填 `POST /backfill` | 200 | 403 | 403 | 403 |
| 手动信任库增删 `POST/DELETE /trust/key` | 200 | 403 | 403 | 403 |
| 失败历史清理 `DELETE /history` | 200 | 403 | 403 | 403 |
| MCP 目录 `GET /mcp/catalog` | 200 | 403 | 403 | 403 |

## BDD 用例（TDD 锚）

```gherkin
功能: publisher 角色执行方案发布、信任审核与生命周期管理

  场景: publisher 上传离线包并查看信任审核列表
    给定 登录用户拥有 publisher 角色
    当  调用 GET /trust 与 GET /trust/review
    那么 返回 200
    当  调用 POST /upload 上传成对 tgz + sig
    那么 返回 200 并落目录

  场景: publisher 执行安装、启停、卸载与任务轮询（不限方案归属）
    给定 登录用户拥有 publisher 角色但未绑定 market_owner_key
    当  调用 POST /install 与 GET /task
    那么 通过权限门（不再 403）
    当  调用 POST /enable 停用方案
    那么 返回 200 且四处状态同步为停用
    当  调用 GET /uninstall-impact 与 POST /uninstall
    那么 返回 200（未装时卸载返回领域 404 而非 403）

  场景: 安全边界——publisher 不可改信任库或执行站点回填
    给定 登录用户拥有 publisher 角色
    当  调用 POST /trust/key、DELETE /trust/key、POST /backfill、DELETE /history、GET /mcp/catalog
    那么 均返回 403

  场景: 无 publisher 角色的归属者与普通用户保持原口径
    给定 用户仅绑定 market_owner_key（无 publisher 角色）
    当  调用 POST /enable 或 GET /trust/review
    那么 返回 403
    当  普通登录用户调用 POST /install
    那么 返回 403

  场景: 前端 publisher 可见可点
    给定 当前用户 roles 为 ["publisher"]
    当  进入市场清单页
    那么 安装/升级/启停/回滚/卸载按钮可用
    且  路由 publish/trust-review 与 publish/offline-upload 的 handle.roles 包含 publisher
```

## 任务清单

- [x] T1 编写后端权限矩阵 RED 用例（`market-api.spec.ts` / `upload-package.spec.ts` / `uninstall.spec.ts`）并确认失败原因正确（publisher 访问返回 403）
- [x] T2 编写前端角色可见性 RED 用例（`PublishPageSplit.test.tsx` / `MarketApp.test.tsx`）并确认 RED（按钮 disabled、路由 roles 缺 publisher）
- [x] T3 实现后端 `assertPublisherOrAdmin` + `assertSolutionOperator` 放开 publisher，`uninstall-impact.get` 改用 `assertSolutionOperator`（`api.ts`）
- [x] T4 实现前端 `canManage`、路由 `roles` 与中英文案同步
- [x] T5 bump `oj-market` 0.2.9，重建模板 + 打包签名（canon v2，`platform.release` / `oj-registry`）+ `sync-bundles.mjs`
- [x] T6 全量验证（templates 73 文件 / 1373 用例、根目录 177 文件 / 1294 通过 + 1 跳过、根/templates typecheck、ESLint 0 问题）

## 过程记录与异常分类

1. **【反常规】`currentAccess()` 先校验 `users` 表存在性，而非只看 `sys_user_role`**：
   初版测试只往 `sys_user_role` 插入 `(user_id, 'publisher')`，未建 `users` 行，导致快照
   `exists=false` 直接 403，误判为角色未生效。补齐 `users` 行并调用 `invalidateAllUsers()` 后转绿。
2. **【易混淆】`/api/oj-market/cdn/upload` ≠ `/api/oj-market/upload`**：
   前者是 CLI 签名推送端点（`cdn/api.ts`，走匿名 + Ed25519 头验签，本就无角色门禁）；
   网页「离线包上传」走的是 `api.ts` 的 `/upload`（multipart 双文件，角色门禁在此）。
   测试落点已修正到 `upload-package.spec.ts`。
3. **【保持边界】仅绑定 `market_owner_key` 的普通归属者仍不可启停/审核信任**：
   原有用例 `enable 启停仍 superadmin 独占（归属者 403）` 继续保留并通过，未因开放 publisher 而扩大归属者权限。

## 总结

- **耗时**：2026-12-18 16:27 – 16:34（约 7 分钟，含权限梳理、文档、TDD 红绿、0.2.9 签名与全量验证）。
- **关键过程**：按「先文档 → 前后端 RED → 最小实现 GREEN → bump + 重签 bundle → 全量回归」推进。
  后端在 `api.ts` 收敛为两个判权函数：`assertPublisherOrAdmin`（发布上传 / 信任库只读 / 信任审核确认 / 启停）
  与 `assertSolutionOperator`（装/卸/取消/轮询/卸载影响预检，放行 `superadmin`、`publisher` 或方案归属者）；
  站点恢复与信任库直改（`backfill`、`trust.key.*`、`history.del`、`mcp.catalog`）维持 `superadmin` 独占。
  前端 `canManage` 与子路由 `roles` 对齐，4 份 locale 文案同步；`oj-market` 0.2.9 已用仓库内 `ojm` 完成 canon v2 签名并同步 `shell-dist/bundles`。
- **风险**：纯 web 包升级后，已装旧版 `oj-market` 的站点需经市场升级至 0.2.9 才获得新前端按钮与路由可见性；
  后端 `api.ts` 属平台内置编排面，随 cli 下次发布或本地重建生效。
