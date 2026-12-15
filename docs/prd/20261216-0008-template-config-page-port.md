# 模板侧配置管理页移植（设计稿 v1）

> 缺陷：配置管理特性（docs/prd/20261215-1527）只落了仓库 `web/system`（dogfood 模块
> 布局）与模板侧审计域（T15：表/handler/`__client` 封装），**模板宿主前端
> `packages/cli/templates/src/app/web/system/routes.ts` 无 `/system/config` 路由**——
> ojm init 站点任何角色均不可见该菜单（2026-12-16 用户真机发现，admin/superadmin 双
> 角色复现）。根因是布局不同构（模板 `routes.ts` 集中声明 + `pages/` 扁平目录 vs 仓库
> `entry.ts` 模块自包含），非文件拷贝关系，需适配性移植。

## 1. 适配点清单（仓库 → 模板）

| 仓库源 | 模板目标 | 适配 |
| --- | --- | --- |
| `web/system/pages/config/*.tsx|ts`（8 文件） | `templates/src/app/web/system/pages/config/` 同名拷贝 | import 头改造：`@oj-module/runtime` 具名导入（runtime index `export * from "./api/platform-config"` 已带六函数 + `fetchConfigAuditList`/`recordConfigAudit`，dist 0.2.204 已构建）；antd/react-i18next/tanstack 不变；不引 `#src/*`（runtime 包内部别名） |
| `web/system/entry.ts` config 路由（title `system:menu.config`、roles `["admin","superadmin"]`、icon ControlOutlined） | `routes.ts` system 子路由数组加 config 项 | 用既有 `SYSTEM_ROLES` 常量（值恰为 `["admin","superadmin"]`，Ruling I 同值）；lazy import pages/config |
| `web/system/locales/{zh-CN,en-US}.json` 的 `config.*` 段与 `menu.config` 键 | `templates/src/app/web/system/locales/{zh-CN,en-US}.json` 并入同名段 | 双语对称，逐字采用仓库值 |
| （无） | `templates/tests/config-page.spec.ts` 新增 | BDD 见 §2；防「路由声明漂移」回归钉 |

不改：模板审计域（T15 已同步）、`__client`（audit 封装已在）、宿主版本锚点。

## 2. BDD

```gherkin
功能: 模板宿主可见配置管理页
  场景: 路由声明
    当 解析 templates/src/app/web/system/routes.ts
    那么 存在 path=/system/config 的子路由，handle.title=system:menu.config，
      handle.roles 含 admin 与 superadmin，lazy 指向 pages/config
  场景: 菜单可见性（真机，模板站点 dev）
    当 以 admin 登录模板站点
    那么 侧边栏「系统管理」组下出现「配置管理」菜单项并可进入页面（gen 徽标渲染）
    当 以 superadmin 登录
    那么 同样可见可进入
  场景: i18n
    那么 zh-CN/en-US 的 config.* 段键集合一致且 menu.config 双语齐全
```

## 3. 任务

| # | 任务 | 交付 |
| --- | --- | --- |
| TP-1 | pages/config 八文件移植 + import 适配 + i18n 并段 | templates pages/locales |
| TP-2 | routes.ts config 子路由 + spec 防漂移钉 | routes.ts + tests/config-page.spec.ts |
| TP-3 | 模板测试根全量 + lint/typecheck + 真机双角色验证（模板站点 dev）→ 并入 feat/ojm | 门禁记录 + merge |

分支 `feat/template-config-page`（自 feat/ojm 切出）。验收基线：模板测试根 72 文件 1361 例全绿不回退。

## 4. 变更记录

- 2026-12-16 00:08 初版：真机缺陷回填（模板 routes.ts 无 config 路由）、适配点清单、TP-1..3。
- 2026-12-16 00:26 TP-1/TP-2 完成（`15bf85c6`/`f281cadc`）：八文件零适配移植（源本就从 `@oj-module/runtime` 具名导入）、routes.ts 路由项（SYSTEM_ROLES）、i18n 双语并段、spec 防漂移钉；模板测试根 73 文件 1364 例全绿。
- 2026-12-16 00:30 TP-3 验收 + **shell-dist 过期坑实锤**：真机双角色菜单验证通过（模板站 dev 5175，admin/superadmin 均见「配置管理」且路由可达；页面呈 YAML 空态为 dsn_mode 分流正确行为）。途中实锤流程缺陷——**runtime src 变更（非 bump）后 shell-dist/assets/runtime.<hash>.js 不自动失效**：ojm dev 宿主经 importmap 单例取 shell-dist 静态 runtime（T20 时点 21:06 构建，缺 `fetchServerConfigAudit`）→ app 模块加载失败、登录页所属模块整树崩（菜单缺失的第二层假象）。处置：`pnpm -C packages/cli build:shell` 重建（新 bundle `runtime.3k2a5ztdh0.js` 含新导出）+ 重启 dev。**教训入档：runtime src 每次变更（含非 bump）须重建 shell-dist 并重启 ojm dev；Vite 预打包缓存（node_modules/.vite）同版本号内容替换不失效，需连带清理。**
- 遗留说明：模板 dev 默认 YAML 后端——配置页呈「未启用配置表模式」空态属预期（dsn_mode 分流）；完整功能需 DSN 模式站点（`oj serve -c <DSN>`）。
