# 模板侧配置管理页移植 — 实施报告

> 设计稿：docs/prd/20261216-0008-template-config-page-port.md
> 分支：`feat/template-config-page`（基线 `872453ee`）
> 执行：2026-12-16 00:08–00:15，TDD（红 → 移植 → 绿）。

## 1. 改动清单（TP-1 + TP-2）

| 文件 | 改动 |
| --- | --- |
| `packages/cli/templates/src/app/web/system/pages/config/`（8 文件：index.tsx、config-view.tsx、audit-drawer.tsx、audit-snapshot.ts、config-filter.ts、confirm-flows.tsx、leave-guard.ts、use-config-editor.ts） | 自 `web/system/pages/config/` **逐字拷贝**（`diff -rq` 全等），零逻辑改动 |
| `packages/cli/templates/src/app/web/system/routes.ts` | `const Config = lazy(() => import("./pages/config"))` + `/system` 根下（framework 组之后）新增 `path: "/system/config"` 子路由，`handle: { title: "system:menu.config", roles: SYSTEM_ROLES }`；模板既有子路由均无 icon 字段，按文件内风格省略 icon |
| `packages/cli/templates/src/app/web/system/locales/{zh-CN,en-US}.json` | 并入仓库源 `config` 段整段（93 键，逐字采用仓库值）+ `menu.config` 键；纯新增（唯一删行是 `menu.menus` 行尾加逗号），既有键不动 |
| `packages/cli/templates/tests/config-page.spec.ts` | 新增 3 例防漂移钉（BDD §2 场景 1/3；场景 2 真机可见性归 TP-3 人工验证） |

### import 适配结果（设计稿 §1 适配规则 1–3）

**零适配**：源八文件的 import 头本来就全部是 `@oj-module/runtime` 具名导入 + 相对导入 +
裸包名（antd / react / react-i18next / @tanstack/react-query / @ant-design/icons /
react-router），不含任何 `#src/*` 内部别名。无法从 runtime 公共出口解析的符号清单：
**空**。逐符号核对过 `packages/runtime/src/index.ts` 出口链——

- `BasicContent`（index.ts:37）、`useUserStore`（:134）、`useTabKey`（:54）、`useTabsStore`（:121）
- `fetchSystemConfig` / `stageSystemConfig` / `triggerSystemConfig` / `rollbackSystemConfig` / `revertSystemConfig` / `rewriteSystemConfigDoc` / `fetchConfigAuditList` / `recordConfigAudit` / `fetchServerConfigAudit`（`export * from "./api/platform-config"`，index.ts:22）
- 纯函数与类型 `flattenLeaves` / `displayValue` / `buildSectionPatch` / `isDirtyLeaf` / `recheckMismatch` / `FlatLeaf` / `SystemConfigData` / `ConfigAuditInput` / `ConfigAuditRow` / `ServerConfigAuditRow`（platform-config/patch.ts 经 `export *` 链）
- 不从 runtime 导入的页面侧符号（`useConfigEditor` / `maskAuditSnapshot` / `filterLeaves` / `mergedLeaves` / `getDirtyPaths` / `useConfigConfirms` / `useConfigLeaveGuard` 等）均保持源内相对导入

spec 另设断言：页面 import 的 `@oj-module/*` 域只许公共入口 `@oj-module/runtime`，禁深路径与 `#src/*` 泄漏。

## 2. 红绿证据

- **红**（移植前）：`pnpm -C packages/cli/templates exec vitest run tests/config-page.spec.ts` → `Test Files 1 failed (1) / Tests 3 failed (3)`（routes 无 config 项、pages/config 目录不存在、locales 无 config 段）。
- **绿**（移植后）：同命令 → `Test Files 1 passed (1) / Tests 3 passed (3)`。
- **全量**：`pnpm -C packages/cli/templates exec vitest run` → `73 files / 1364 tests` 全绿（基线 72 文件 1361 例 + 新增 3 例，无回退）。
- **lint**：`pnpm lint` → 0 error（7 warning 均为存量，非本次文件）。
- **typecheck**：根 `pnpm typecheck` 0 error；`pnpm -C packages/cli/templates run typecheck` 0 error（模板 tsconfig `include: ["src", ...]` 覆盖 web 目录）。

## 3. 环境侧记录（非仓库改动）

- 模板 node_modules 解析的 `@oj-module/runtime` dist（0.2.204）初建于 12-15 21:06，早于服务端审计出口并入 src（23:46），首跑模板 typecheck 报 `ServerConfigAuditRow` / `fetchServerConfigAudit` 缺失；`pnpm -C packages/runtime build` 重建 dist（gitignore 产物，环境同步非仓库变更）后通过。与既有记忆「bump 后必重建 shell-dist / lockstep 门禁读构建产物」同类：**模板侧验收前置 = runtime dist 需新鲜**。

## 4. Commit

| SHA | 内容 |
| --- | --- |
| `15bf85c6` | feat(templates): 宿主系统模块移植配置管理页与路由声明（TP-1 + TP-2 代码） |
| `f281cadc` | test(templates): 配置页移植防漂移钉（路由声明与 i18n 双语对称）（spec） |

## 5. 残余（TP-3，未在本任务范围）

- 模板站点 dev 真机双角色（admin/superadmin）菜单可见性验证 → 并入 `feat/ojm`，见设计稿 §3 TP-3。

## 变更记录

- 2026-12-16 00:15 初版：TP-1/TP-2 落地，全门禁绿，commit 双拆。
