# 侧边栏底部「系统管理」点击抖动与延时自动收起修复计划（2026-12-18 15:46）

## 背景

用户反馈（2026-12-18）：

1. 全新加载页面进入首页后，点击菜单底部的「系统管理」会出现异常抖动，表现为无法展开菜单。
2. 手动展开「系统管理」后，经过一定时间，整个「系统管理」会从展开状态自动变为收起。

**根因**（`packages/runtime/src/layout/layout-menu/index.tsx`）：

- 框架默认开启手风琴模式（`accordion: true`）。`LayoutMenu` 用一个 `useEffect` 在依赖
  `[matches, sidebarCollapsed, getSelectedKeys, accordion]` 变化时执行
  `setOpenKeys(getSelectedKeys)`，把展开项强制重置为当前路由的父链。
- 其中 `getSelectedKeys = useMemo(..., [matches, menuParentKeys])`，而
  `menuParentKeys = useMemo(..., [wholeMenus, bottomMenus])`。因此只要路由匹配或菜单树
  **引用**变化，就会触发重置——无论当前路由是否真正改变、用户是否手动展开了其它分支。
- 首屏恰有多处异步任务在完成时重建菜单树或路由匹配：
  - `solution-routes.ts`：`watchTokenReady()` 在刷新页面（token 已持久化恢复）时异步拉取
    `GET _platform/solutions/routes`，返回后调用 `setSolutionRoutes` → `setAccessStore`
    重建 `wholeMenus` / `bottomMenus` 新引用。
  - `auth-guard.tsx`：`fetchUserInfoAndRoutes()` 完成后调用 `setAccessStore(uniqueRoutes)`，
    并 `navigate(pathname + search, { replace: true })` 产生新的 `matches` 数组。
- 用户在首页点击底部「系统管理」时：若点击发生在上述异步返回之前，菜单刚展开就被 effect
  重置回首页父链（表现为抖动、展不开）；若点击发生在异步返回之后，则在下一次菜单归并或
  路由状态刷新时（一定时间之后）被强制收起。

**反常规记录**：`useEffect` 把「当前路由选中值变化」与「菜单数据/路由匹配对象引用变化」
混为同一触发源。异步刷新菜单数据是只读派生更新，不应覆盖用户对非激活分支的手动展开状态。

**测试环境反常识记录**：happy-dom 下 antd `rc-menu` 收起动画的 DOM 节点不会随
`openKeys` 清空而同步卸载，仅用 `getByText` 断言子菜单文本「存在」会在缺陷复现时误判通过；
必须断言 SubMenu 标题的 `aria-expanded` 属性才能真实反映展开/收起状态。

## 目标（SMART）

- 在首页（或其它未命中底部菜单的路由）手动展开「系统管理」后，首屏异步任务完成
  （菜单树重建 / 同路径 `replace` 导航）不再收起该分支，无抖动。
- 路由真正切换时，手风琴模式仍自动展开新激活菜单的父链；收起侧边栏再展开仍恢复当前路由展开态。
- 不改动 `access.ts` / `solution-routes.ts` 的数据流与归并语义，最小修复收敛在 `LayoutMenu`。

## 非目标

- 不调整非手风琴模式下「仅首次展开激活链」的既有策略。
- 不优化 `setAccessStore` 的引用稳定性（菜单结构本身可能变化，调用方仍需重建数组）。
- 版本按用户要求 lockstep 推进 0.2.206 → 0.2.207，不执行远端发布。

## BDD 用例（TDD 锚）

```gherkin
功能: 底部菜单手动展开不受异步菜单重建/同路径导航干扰

  场景: 全新加载首页后展开底部「系统管理」，异步菜单归并完成不自动收起
    给定 当前路由为 /home，手风琴模式开启，侧边栏展开
          且 底部菜单含 /system（子项 /system/user）
    当  用户点击底部菜单「系统管理」
    那么 /system/user 可见（已展开）
    当  异步方案路由/覆盖表返回，setSolutionRoutes 触发菜单树重建（路由仍为 /home）
    那么 /system/user 仍可见，系统管理保持展开

  场景: 全新加载首页后同路径 replace 导航完成不重置手动展开
    给定 当前路由为 /home，已手动展开底部「系统管理」
    当  守卫完成动态路由注入并 replace 到当前同一路径 /home
    那么 /system/user 仍可见

  场景: 手风琴模式路由真正切换仍自动展开激活链
    给定 当前路由为 /home，底部「系统管理」未展开
    当  导航到 /system/user
    那么 /system/user 可见（自动展开 /system）
```

## 任务（INVEST）

- [x] T1 本计划文档（本文档）
- [x] T2 红测：`tests/runtime/layout-menu-open-keys.test.tsx`（菜单重建与同路径 replace 两例 `aria-expanded` 变 `false` 复现缺陷；路由切换自动展开 1 例通过）
- [x] T3 修复 `LayoutMenu`：以选中态内容签名区分「路由激活项变化」与「菜单树引用重建」
- [x] T4 绿测 + 全量根仓单测（1289 passed / 5 skipped）+ `pnpm typecheck` + eslint 零告警
- [x] T5 版本推进 0.2.206 → 0.2.207（cli + runtime lockstep），重建 `shell-dist` 并同步 `host-versions.json`
- [ ] T6 合回 feat/ojm（待评审/提交后合并）

## 风险与备注

- 仅改 effect 触发判据，不改 `selectedKeys` 计算与 `onOpenChange` 手风琴逻辑。
- `shell-dist` 已随 0.2.207 重建，本地 `ojm dev` 可直接消费新 runtime。

## 总结（2026-12-18 回填）

- **关键过程**：从用户两条现象（首屏点击抖动展不开 + 展开后延时自动收起）切入，定位到
  默认手风琴模式下 `LayoutMenu` 的 `useEffect` 依赖 `[matches, getSelectedKeys]` 引用；
  首屏 `watchTokenReady` 补拉方案路由触发 `setSolutionRoutes → setAccessStore` 重建菜单树，
  以及 `AuthGuard` 动态路由注入后的同路径 `replace` 导航，都会在路由未变时把 `openKeys`
  重置回当前路由父链。TDD 阶段发现 happy-dom 下 antd 收起动画节点不立即卸载导致文本断言
  假绿，改用 `aria-expanded` 断言后稳定复现 2 红；修复以 `getSelectedKeys.join("\0")`
  内容签名替代引用依赖，3 例全绿。随后按用户要求 bump 0.2.207 并重建 shell-dist。
- **耗时**：根因定位 ≈12min；计划 + 红测调试（含动画节点假绿排查）≈6min；修复 + 全量验证
  + bump/重建 shell-dist ≈8min；合计 ≈26min。
