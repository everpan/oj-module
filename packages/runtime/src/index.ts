/**
 * `@oj-module/runtime` 主入口。
 *
 * 这是模块工程**唯一**应该 import 的框架入口（设计文档 D3 / §4.3）。
 * 出口已于 P3.1 依据 P1 的实际用量冻结（tests/runtime-exports.test.ts
 * 即冻结契约）：components/basic-*、api、hooks、store、icons、
 * utils/tree、constants/options、路由与模块类型。
 *
 * 注意：antd、react、react-router、@tanstack/react-query 等共享依赖
 * 由宿主的 importmap 提供，模块应直接 import 它们，不要从 runtime 转出。
 */

// api
// 产物自携带样式（偏差 3，layout e2e 暴露）：框架 chrome（布局/菜单/页签）
// 的 tailwind 工具类与 base/animation/keep-alive 样式随公共出口分发。
// 此前只被 app 引导入口 index.tsx 引用，预构建产物零样式，宿主链路视觉崩坏。
// 构建后由 scripts/inline-css.mjs 内联回 runtime.js（importmap 链路无 CSS 模块概念）。
import "./styles/index.css";

// 跨模块通知发射原语（前端 facade，委托给已注册 notificationsApi provider 的发射方法）
export { notify } from "./api/notify";
export * from "./api/platform-config";
export * from "./api/rbac";
export * from "./api/rbac/helpers";
export * from "./api/system/menu";
export * from "./api/system/role";
export * from "./api/user";
export { AccessControl } from "./components/access-control";
// AntdApp：antd App 包裹 + --oo-* 主题变量同步 + StaticAntd（$message 等）。
// 宿主链（shell host.tsx）必须用它而非 antd 原生 App，否则暗黑模式
// tailwind 语义色（bg-colorBgContainer 等）变量缺失，footer 露白
// （设计 202609112121-shell-dark-css-vars-design）
export { AntdApp } from "./components/antd-app";
export { BasicButton } from "./components/basic-button";

// 组件
export { BasicContent } from "./components/basic-content";
// 表单项（FormAvatarItem / FormTreeItem / TreeDataNodeWithId）
export * from "./components/basic-form";
export { BasicTable } from "./components/basic-table";
export type { BasicTableProps } from "./components/basic-table";

export { Iframe } from "./components/iframe";
export { PageError } from "./components/page-error";

export * from "./constants/options";
// hooks 与权限常量（use-access 内部已 re-export constants）
export * from "./hooks/use-access";

export { usePreferences } from "./hooks/use-preferences";
// 模块自设页签标题（P3.5）：模块无法改路由表标题时，用 setTableTitle(页签 key, 标题) 覆盖页签文案。
// key 一律经 useTabKey() 取（keepAlive 缓存页里 useLocation 是激活页位置，直接用它
// 会把标题写到别家页签上）；路由 handle.title 静态标题不受影响。
export { useTabKey } from "./hooks/use-tab-key";
// 图标（unplugin-icons 构建期内联；包装导出保证声明零泄漏）
export * from "./icons";
// 全局副作用（标题/暗色类/NProgress，不含守卫）——宿主链路与 LayoutRoot 共用（偏差 4）
export { LayoutEffects } from "./layout/layout-effects";

// i18n 初始化（宿主链路必需：shell 曾以空 resources 自行 init，导致框架
// translation 命名空间（preferences/common 等）丢失——e2e 基线偏差 2）。
// ANT_DESIGN_LOCALE 由宿主 ConfigProvider 直接消费：语言键 → antd locale 的映射只留一处。
export { ANT_DESIGN_LOCALE, setupI18n } from "./locales";

// 模块加载（宿主消费外部模块时使用；模块工程一般不直接调用）
export {
	getHostRoutes,
	getModule,
	getModuleRoutePrefix,
	getModules,
	getRegisteredApiPrefix,
	getRegisteredStore,
	getRoutes,
	loadAll,
	unloadModule,
} from "./module-loader";

// 模块契约
export { defineModule } from "./module-loader/define-module";
export { useSlotNodes } from "./module-loader/slots";
export type {
	ModuleConfig,
	ModuleContext,
	ModuleDefinition,
	ModuleI18n,
	ModuleLifecycle,
} from "./module-loader/types";

export type {
	Manifest,
	ManifestModuleEntry,
	ModuleInstance,
} from "./module-loader/types";

// 路由类型（模块声明 routes 时要用）
export type { AppRouteRecordRaw, RouteMeta } from "./router/types";
export { resolveRoutePath } from "./router/utils/rewrite-admin-paths";
// 宿主链角色重登记用：shell hydrateUser 定角色后按新角色重跑 setAccessStore(getRoutes())
export { useAccessStore } from "./store/access";
// 系统/通知/上传 API provider 注入契约（D9）：模块经 ctx.register.{systemApi,
// notificationsApi, uploadApi} 实现，覆盖内置 root 级端点
export type {
	NotificationsApiProvider,
	SystemApiProvider,
	UploadApiProvider,
} from "./store/api-provider";
// store
export { useAuthStore } from "./store/auth";
// 认证 provider 注入契约（P5）：模块经 ctx.register.authProvider 实现
export type { AuthProvider } from "./store/auth-provider";
// 站点标题 store：宿主启动 / 站点设置页注入 DB 的 framework.site_title，
// Logo / 双列侧栏 / 全屏布局三处消费（DB 为权威，VITE_GLOB_APP_TITLE 仅兜底）
export { useGlobalStore } from "./store/global";
// 请求头 provider 注入契约（D-M9）：模块经 ctx.register.headerProvider 实现
export type { HeaderProvider } from "./store/header-provider";

// 方案路由归并 store（P1-14/R21）：token 就绪自动重拉 + 失败降级空表；
// 导入即武装 token 监视（宿主链无 AuthGuard 也生效），菜单归并经 access store 消费
export { useSolutionRoutes } from "./store/solution-routes";
export { useTabsStore } from "./store/tabs";

// 租户上下文（L2）：请求层已内置注入 `X-TENANT-ID`，模块只按需读写该 store
// （登录模块用它做 `?tenant=` 引导与登出清理；业务模块一般无需感知）
export {
	bootstrapTenant,
	currentTenant,
	DEFAULT_TENANT,
	TENANT_HEADER,
	TENANT_QUERY_PARAM,
	useTenantStore,
} from "./store/tenant";

export { useUserStore } from "./store/user";

export type { AppInfo } from "./types/app-info";

/**
 * API 端点 base（ky `prefix` 的同一取值口，恒不以 `/` 结尾）。
 *
 * 与 `withSiteBase()` 正交：站点可挂 `/oj` 而 API 恒在根 `/api`。模块侧要拼
 * **整页跳转**到某个后端端点（授权入口、文件上传 action 这类浏览器直接访问的
 * URL，走不了 ky）时必须用它——用站点 base 会被 SPA 兜底页吃掉。
 */
export { resolveApiBase } from "./utils/api-base";

export { getAllExpandedKeys } from "./utils/get-all-expanded-keys";

// 应用元信息（构建期注入；模块经此函数获取，不依赖全局 __APP_INFO__ 注入）
export { getAppInfo } from "./utils/get-app-info";

// redirect 解析出口（P3，login 模块化：模块登录页成功后调它跳转）
export { getExplicitRedirectPath, getRedirectPath } from "./utils/get-redirect-path";

// 登录失败人话文案（UC-1：按 fetchLogin 抛错的 status 类别映射，宿主/登录页共用）
export { loginErrorText } from "./utils/login-error";

// 菜单覆盖表拉取（UC-2：宿主可在保存覆盖后重拉；auth-guard 在 userInfo 同批自动调用）
export { fetchMenuOverrides } from "./utils/menu-overrides";

// ky 实例出口（R29 第一方专用）：方案市场等第一方模块消费 /api/_platform/* 编排面时
// 直接复用宿主 request（自带鉴权头/信封解包/刷新链）。第三方方案模块不得仿照——
// 第三方一律走 defineModule ctx 的 scoped request（D11 前缀收敛）。
export { request } from "./utils/request";

export { getHomePath, useHomePath } from "./utils/resolve-home-path";

/**
 * 站点部署 base（子路径部署，2026-10-21）。
 *
 * 宿主把站点挂在非根前缀（oj `mounts: [{ prefix: /oj }]`）时，站内绝对 URL 必须
 * 带该前缀。runtime 产物里的 `import.meta.env.BASE_URL` 是**包构建期**内联的 `/`，
 * 只有部署期注入的 `window.__OJ_BASE__` 才是真值，故一律经 `resolveSiteBase()` 取值。
 *
 * - 模块侧拼「非路由」的站内绝对 URL（下载直链、`window.open`）用 `withSiteBase()`；
 * - **路由跳转不要用它们**：`navigate` / `<Link>` 走路由空间，basename 已由
 *   react-router 剥离，再拼一次会得到 `/oj/oj/wiki`。
 */
export { resolveSiteBase, withSiteBase } from "./utils/site-base";

// 工具与常量
export * from "./utils/tree";

export type {
	NoticeCategory,
	NoticeItem,
	PushBroadcastInput,
	PushInput,
} from "@oj-module/runtime/notify";

// 页面级错误边界（增量⑥）：宿主壳链此前只有 `<LayoutEffects /> + <Outlet />`，
// 容器布局（layout:"container"）**不经过** LayoutRoot，模块页面抛错即整页白屏
// （React Router 默认 ErrorBoundary → 空 DOM）。这里把 LayoutRoot 内部同一对
// 组合（ErrorBoundary + PageError）作为公共出口暴露，供宿主壳与模块自绘子树
// 显式包裹。react-error-boundary 是共享依赖（SHARED_DEPS），经 importmap 解析，
// 宿主与 runtime 命中同一实例。
export { ErrorBoundary } from "react-error-boundary";

// zod re-export（AC-D15）：契约 schema 书写入口——模块 `import { z } from "@oj-module/runtime"`，
// zod 打进 runtime dist（构建期 external 白名单放行），不进宿主 importmap；与 @oj-module/runtime/contract 同源钉版
export { z } from "zod";
