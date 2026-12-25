# 角色页对 superadmin 开放管理计划

> 日期：2026-12-25 14:49 ｜ 状态：已完成（14:55 收尾）
> 用户指令：`fix: - superadmin 下，/system/framework/roles 为只读视图，不太符合逻辑，期望 superadmin 可以管理`
> 分支：`verify/oj-0.2.10-playbook`（本地小步中文 conventional commit；不 push、不合主干、不发 npm）

## 1. 现状与根因

- 页面：`packages/cli/templates/src/app/web/system/pages/roles/index.tsx`。文件头注释写明「角色/权限（C2，只读视图）：页面不暴露建/删角色与绑定编辑（后端有 POST/DELETE，规格决定不开放 UI）」——**只读是早期 C2 范围的 UI 裁剪决定，并非后端限制**。
- 后端与契约客户端早已就绪，且本次无需改后端：
  - `GET /api/system/roles`、`GET /api/system/permissions`：handler 守卫 `assertSystemAdmin()`（`admin` 与 `superadmin` 均可读）。
  - `POST /api/system/roles`（`createRole`）：内部 `assertSuperAdmin()`；角色名强制 `^custom\.[a-z0-9][a-z0-9-]*$` 且非保留名；`permissions` 须为已知权限码；事务落库并写审计 `role.create`。
  - `PUT /api/system/roles/bindings?name=`（`updateBindings`）：非内置角色（builtin 硬拒 403）+ `assertSuperAdmin()`；整集替换权限绑定、失效全部持有者判权缓存、写审计 `role.bindings.update`。
  - `DELETE /api/system/roles?name=`（`deleteRole`）：非内置角色 + `assertSuperAdmin()`；持有者 >0 时 409 禁删（AC1-20）；写后清理并失效缓存。
  - 后端规则已有 `packages/cli/templates/tests/rbac-roles.spec.ts` 等测试钉住，生成的 `__client` 已导出 `systemRolesPost`、`systemRolesBindingsPut`、`systemRolesDelete`。
- 既有设计保留：`visible-roles.ts` 隐去 `superadmin`（平台跨租户角色、非站点可分配目录；且它本身是 builtin 不可改绑定）继续保留；`admin` 进入页面仍为只读（后端写端点也只放 `superadmin`）。

## 2. BDD 验收场景（先写测试看 RED，再实现看 GREEN）

| 编号 | Given / When / Then | 判据 |
|---|---|---|
| B1 | **Given** 当前用户 `roles: ["superadmin"]`；**When** 打开 `/system/framework/roles`；**Then** 不再显示只读提示，显示 `新建角色` 按钮与 `manageHint`；自定义非内置行有 `配置权限`/`删除`，内置行无这两个操作按钮 | 组件测试断言按钮与提示文案存在性 |
| B2 | **Given** 当前用户 `roles: ["admin"]`（非 superadmin）；**When** 打开页面；**Then** 保持只读：显示只读提示，无 `新建角色`、无行内编辑/删除按钮（避免点了吃后端 403） | 组件测试断言无管理按钮 |
| B3 | **Given** superadmin 在角色 tab；**When** 点 `新建角色`，填写合法 `custom.ops` + 标题并勾选一个权限点后确认；**Then** 调 `systemRolesPost({ name, title, permissions })`，成功后关闭弹窗并失效 `["system","roles"]` 查询；`name` 不符合 `custom.<slug>` 时不发请求 | `vi.mock("../../__client")` 断言调用参数；校验拦截断言未调用 |
| B4 | **Given** superadmin 点击某自定义角色 `配置权限`；**When** 修改勾选后保存；**Then** 调 `systemRolesBindingsPut({ query: { name }, body: { permissions } })`（整集语义），初始勾选值回显该角色当前权限 | 断言回显 checked 与提交参数 |
| B5 | **Given** 自定义角色 A 持有者 0、B 持有者 2；**When** 渲染操作列并对 A 确认删除；**Then** A 的删除按钮可用并调 `systemRolesDelete({ name })`，B 的删除按钮 `disabled` | 断言 disabled 与 `systemRolesDelete` 参数 |

## 3. 非目标

- 不改后端 handler / domain service / 权限守卫（不放宽 builtin 不可改绑定、持有占用禁删、custom 命名空间规则）。
- 不开放给非 superadmin 的 `admin` 写权限；不改 `visibleRoles` 隐去 `superadmin` 的口径；不处理权限点 tab（权限点本身仍只读，来自模块契约声明）。

## 4. 任务分解

- [x] T1 先写 `roles/index.test.tsx` BDD 用例（B1–B5，含原有 2 条 i18n 用例保持绿）并跑出正确失败原因（RED）
- [x] T2 实现权限点勾选组件与角色页管理交互（`index.tsx` 或同目录小组件）+ `zh-CN.json`/`en-US.json` 文案键
- [x] T3 跑单文件测试与根全量 vitest、相关 i18n 守卫测试（`tests/cli/template-i18n.test.ts`）、lint/typecheck 检查，独立中文 commit
- [x] T4 回填本计划勾选与总结（关键过程与耗时）

## 5. 分类记录（执行中追加）

- **反常识 1（源码静态扫描守卫的误伤）**：`tests/cli/template-i18n.test.ts` 用正则匹配源码里的 `t("ns:key")` 字符串字面量，测试用例写 `it("B1: ...")` 时其中的子串 `t("B1:` 被误识别为 i18n 调用、冒号前 `B1` 被当成 namespace，导致 i18n 守卫误报。规避：测试标题中的 B 编号放句尾括号 `（B1）`，不让 `t("X:` 形态出现在 `it(`/`describe(` 字面量中。
- **反常识 2（测试环境动画与全局选择器）**：① 根 vitest 的 happy-dom 不触发 CSS transition 结束回调，antd `Modal destroyOnHidden` 节点卸载悬挂，断言弹窗关闭应断言业务结果（如 `onSuccess` 的 toast 文案）而非 DOM 立即移除；② 测试内 `<ConfigProvider>` 未传 antd `zhCN` locale 包时 Modal/Popconfirm 按钮文案是英文 `OK`；③ 页面工具栏按钮在查询 resolve 前即渲染，`getByText` 行文本须用异步 `findByText`。
- **顺带发现的存量问题（非本需求代码引起）**：D3 提交（`e4dc62e4`）在 `packages/cli/src/bundle.ts:590` 给 `deriveManifestRoutes` 传了 `routes?: unknown` 的对象，`vitest` 不做类型检查所以单测全绿漏网，`pnpm typecheck` 报 TS2345——已加最小类型收窄一并修复使全仓 `tsc --noEmit` 归零。

## 6. 总结

- **起止与耗时**：2026-12-25 **14:49:12** 起（方案与计划落盘），至 **14:54:46** 完成，总耗时约 **5 分 34 秒**（不含此前对后端角色接口与页面代码的阅读排查）。
- **关键过程**：核查确认后端 `createRole`/`updateBindings`/`deleteRole` 早已实现且均有 `assertSuperAdmin()` 门禁、`builtin` 硬拒、`holders>0` 禁删 409、写后失效持有者判权缓存与审计，`__client` 已导出三个写方法（只读纯系页面 C2 裁剪）→ 按计划文档先提交（`57b4b44a`）→ TDD 写 B1–B5 用例看 RED（4 个管理用例因按钮不存在失败，B2 非超管只读保持绿）→ 新增 `permission-picker.tsx`（按模块分组勾选、兼容 `Form.Item` 受控注入，已废弃权限点仅禁新勾允许摘除）并改 `index.tsx`（superadmin 显示 `新建角色` 主按钮、自定义非内置行 `配置权限`/`删除` 及持有者禁用 Tooltip，非 superadmin 维持只读提示）→ 全部用例转绿，角色/用户/i18n 守卫合计 14 例全绿、全仓 `pnpm typecheck` 0 error、ESLint 0 error；根全量 vitest 0 failed（其中 `uni-dev-smoke` 4 例跳过是因为本机 9778 上有 14:40 从交互式 Terminal 手工启动的 `pnpm dev`（templates），按纪律**未停用户进程**，也未跑会改 `templates/db.sqlite` 的 Playwright e2e）。
- **边界与未做**：后端接口与 `visibleRoles`（隐去 `superadmin`）保持不变；权限点 tab 仍只读。
