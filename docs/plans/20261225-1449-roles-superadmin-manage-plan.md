# 角色页对 superadmin 开放管理计划

> 日期：2026-12-25 14:49 ｜ 状态：执行中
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

- [ ] T1 先写 `roles/index.test.tsx` BDD 用例（B1–B5，含原有 2 条 i18n 用例保持绿）并跑出正确失败原因（RED）
- [ ] T2 实现权限点勾选组件与角色页管理交互（`index.tsx` 或同目录小组件）+ `zh-CN.json`/`en-US.json` 文案键
- [ ] T3 跑单文件测试与根全量 vitest、相关 i18n 守卫测试（`tests/cli/template-i18n.test.ts`）、lint/typecheck 检查，独立中文 commit
- [ ] T4 回填本计划勾选与总结（关键过程与耗时）

## 5. 分类记录（执行中追加）

（暂无，执行中如实补充）
