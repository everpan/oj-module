import type { AppRouteRecordRaw } from "#src/router/types";
import type { AuthProvider } from "#src/store/auth-provider";
import type { HeaderProvider } from "#src/store/header-provider";
import type {
	Manifest,
	ManifestModuleEntry,
	ModuleContext,
	ModuleDefinition,
	ModuleInstance,
} from "./types";

import i18next from "i18next";

import { registerLayout, unregisterLayouts } from "#src/layout/layout-registry";
import { addRouteIdByPath } from "#src/router/utils/add-route-id-by-path";
import { resolveRouteLayouts } from "#src/router/utils/resolve-layout";
import { rewriteAdminPaths } from "#src/router/utils/rewrite-admin-paths";
import { useAccessStore } from "#src/store/access";
import {
	registerNotificationsApiProvider,
	registerRoutesApiProvider,
	registerSystemApiProvider,
	registerUploadApiProvider,
	unregisterApiProviders,
} from "#src/store/api-provider";
import { registerAuthProvider, unregisterAuthProvider } from "#src/store/auth-provider";
import { registerHeaderProvider, unregisterHeaderProvider } from "#src/store/header-provider";
import { useUserStore } from "#src/store/user";
import { createScopedRequest } from "#src/utils/request/scoped";
import { getAllRoutePaths, getKeepAliveExcludes } from "./keep-alive";
import { getPortalContainer } from "./portal-container";
import { satisfiesSemver } from "./semver";
import { registerSlot, removeModuleSlots } from "./slots";

const modules = new Map<string, ModuleInstance>();
const registeredStores = new Map<string, unknown>();
// 一模块可登记多个前缀（多个生成 client 各自登记一次，如 /auth + /users），
// 因此按模块存集合而非单值；登记顺序即数组顺序（getRegisteredApiPrefix 取首个）
const registeredApiPrefixes = new Map<string, string[]>();

export function createModuleContext(definition: ModuleDefinition, routePrefix: string): ModuleContext {
	return {
		module: {
			name: definition.name,
			version: definition.version,
			routePrefix,
		},
		utils: {
			// P6.3 / D11：模块拿到的是按其登记 apiPrefix 收敛的 scoped client，
			// 而非全局 request——越界请求在客户端即被拒绝
			request: createScopedRequest(
				definition.name,
				() => registeredApiPrefixes.get(definition.name),
			),
		},
		register: {
			store: (name: string, store: unknown) => {
				registeredStores.set(name, store);
			},
			// 追加而非覆盖：一模块可有多个生成 client（各登记一个前缀，如
			// /auth + /users），覆盖会让先登记的 client 请求被守卫拒绝。
			// 同一前缀重复登记（重入/HMR）去重，不产生重复项。
			apiPrefix: (prefix: string) => {
				const prefixes = registeredApiPrefixes.get(definition.name) ?? [];
				if (!prefixes.includes(prefix))
					prefixes.push(prefix);
				registeredApiPrefixes.set(definition.name, prefixes);
			},
			// P5：接管登录链路；闭包 definition.name，模块拿不到别人的名字，
			// 模块卸载时由 unloadModule 经 unregisterAuthProvider 自动注销
			authProvider: (provider: AuthProvider) => {
				registerAuthProvider(definition.name, provider);
			},
			// D-M9：注入惰性请求头；闭包 definition.name，模块卸载时由
			// unloadModule 经 unregisterHeaderProvider 自动注销（命名隔离）
			headerProvider: (provider: HeaderProvider) => {
				registerHeaderProvider(definition.name, provider);
			},
			// D9：接管系统/通知/上传 API；闭包 definition.name，模块卸载时
			// 由 unloadModule 经 unregisterApiProviders 自动注销（命名隔离）
			systemApi: (provider) => {
				registerSystemApiProvider(definition.name, provider);
			},
			notificationsApi: (provider) => {
				registerNotificationsApiProvider(definition.name, provider);
			},
			uploadApi: (provider) => {
				registerUploadApiProvider(definition.name, provider);
			},
			// G2：接管后端动态路由拉取；闭包 definition.name，模块卸载时
			// 由 unloadModule 经 unregisterApiProviders 自动注销（命名隔离）
			routesApi: (provider) => {
				registerRoutesApiProvider(definition.name, provider);
			},
			// G1：注册布局名（含覆盖内建名）；闭包 definition.name，模块卸载时
			// 由 unloadModule 经 unregisterLayouts 自动注销（命名隔离）
			layout: (name: string, component: React.ComponentType) => {
				registerLayout(definition.name, name, component);
			},
			// P4b：壳持有的稳定挂载点；模块把弹层 portal 到此节点而非 document.body。
			// 纯读取、无模块副作用，不需要在 unloadModule 中清理——portal 节点随
			// 模块组件卸载由 React 自动摘除，壳挂载点本身长期驻留。
			portalContainer: () => getPortalContainer(),
		},
		registerSlot: (slotName: string, node: React.ReactNode) => {
			registerSlot(definition.name, slotName, node);
		},
	};
}

/**
 * 条目 URL 归一（2026-11-07 hotfix）：浏览器裸 import(entry.entry) 只认根绝对
 * 路径或外部 URL。安装器链历史产出无前导斜杠形态（preflight C2-27 包内相对
 * 路径透传），加载前在此归一——旧产物免迁移即刻愈合。
 */
export function resolveModuleEntryUrl(entry: string): string {
	if (/^[a-z][a-z\d+.-]*:/i.test(entry) || entry.startsWith("//"))
		return entry;
	return entry.startsWith("/") ? entry : `/${entry}`;
}

async function loadModuleEntry(entry: ManifestModuleEntry): Promise<ModuleDefinition | null> {
	try {
		const modImport = await import(/* @vite-ignore */ resolveModuleEntryUrl(entry.entry));
		const mod: ModuleDefinition = modImport.default;

		if (mod.name !== entry.name) {
			console.error(
				`[module-loader] Name mismatch: manifest=${entry.name}, actual=${mod.name}`,
			);
			return null;
		}

		return mod;
	}
	catch (error) {
		console.error(`[module-loader] Failed to load module "${entry.name}":`, error);
		return null;
	}
}

function topologicalSort(entries: ManifestModuleEntry[], definitions: Map<string, ModuleDefinition>): ManifestModuleEntry[] {
	const sorted: ManifestModuleEntry[] = [];
	const visited = new Set<string>();
	const visiting = new Set<string>();

	function visit(entry: ManifestModuleEntry) {
		const name = entry.name;
		if (visited.has(name))
			return;
		if (visiting.has(name)) {
			console.warn(`[module-loader] Circular dependency detected for "${name}"`);
			return;
		}
		visiting.add(name);

		const definition = definitions.get(name);
		const deps = definition?.config?.dependencies ?? [];
		for (const dep of deps) {
			const depEntry = entries.find(e => e.name === dep);
			if (depEntry) {
				visit(depEntry);
			}
			else {
				console.warn(`[module-loader] Dependency "${dep}" not found for "${name}"`);
			}
		}

		visiting.delete(name);
		visited.add(name);
		sorted.push(entry);
	}

	for (const entry of entries) {
		visit(entry);
	}

	return sorted;
}

async function mergeI18nResources(definition: ModuleDefinition) {
	// 模块自身命名空间（= name）
	if (definition.i18n) {
		for (const [locale, loader] of Object.entries(definition.i18n)) {
			const resources = await loader();
			i18next.addResourceBundle(locale, definition.name, resources.default || resources);
		}
	}
	// 附加命名空间（多根聚合模块：一个 entry 承载多个业务域，各域沿用原命名空间）
	for (const [namespace, bundle] of Object.entries(definition.i18nNamespaces ?? {})) {
		for (const [locale, loader] of Object.entries(bundle)) {
			const resources = await loader();
			i18next.addResourceBundle(locale, namespace, resources.default || resources);
		}
	}
}

export async function loadAll(manifest: Manifest): Promise<ModuleInstance[]> {
	const enabledEntries = manifest.modules.filter(m => m.enabled !== false);

	if (import.meta.env.DEV) {
		console.warn(`[module-loader] Loading ${enabledEntries.length} modules from manifest...`);
	}

	// Phase 1: 并行加载所有 entry chunk
	const loadResults = await Promise.all(
		enabledEntries.map(async (entry) => {
			const definition = await loadModuleEntry(entry);
			return { entry, definition };
		}),
	);

	// 收集成功加载的定义
	const definitions = new Map<string, ModuleDefinition>();
	const validEntries: ManifestModuleEntry[] = [];

	for (const { entry, definition } of loadResults) {
		if (definition) {
			// P7.6 / US-5 / D12：peerRuntime 与宿主 runtime 版本不兼容 →
			// 显式失败（含模块名/期望/实际），禁止静默成功
			const peerRuntime = definition.peerRuntime ?? entry.peerRuntime;
			if (manifest.runtimeVersion && peerRuntime && !satisfiesSemver(manifest.runtimeVersion, peerRuntime)) {
				console.error(
					`[module-loader] 模块 "${entry.name}" 与宿主 runtime 版本不兼容：`
					+ `期望 ${peerRuntime}，实际 ${manifest.runtimeVersion}。已跳过加载。`
					+ "修复建议：升级宿主 runtime 或按兼容范围重新构建该模块（US-5）。",
				);
				modules.set(entry.name, buildInstance(entry, definition, "error", new Error(
					`模块 "${entry.name}" peerRuntime 不兼容：期望 ${peerRuntime}，实际 ${manifest.runtimeVersion}`,
				)));
				continue;
			}
			definitions.set(entry.name, definition);
			validEntries.push(entry);
			modules.set(entry.name, buildInstance(entry, definition, "loaded"));
		}
		else {
			modules.set(entry.name, buildInstance(entry, { name: entry.name, description: "", version: "0.0.0", routes: [] }, "error", new Error("Failed to load module entry")));
		}
	}

	// P7.8 / US-9：依赖缺失（未声明在清单或加载失败）→ 标 missing-deps 并跳过
	// 生命周期与路由注册，不得半加载；提示包含缺失的依赖名
	for (let i = validEntries.length - 1; i >= 0; i--) {
		const entry = validEntries[i]!;
		const definition = definitions.get(entry.name)!;
		// 依赖门禁只认前端 entry 声明的 config.dependencies（真正需要前端 chunk 的依赖）。
		// 不再回退到旁车 entry.dependencies：那是跨前后端的冗余观测声明（types.ts 注释），
		// 含纯后端公共方案（如 files，无 web entry、不进 modules.json）——拿它判缺失会
		// 把依赖 files 的 web 方案误标 missing-deps，路由不注册、菜单不出现（office 事故）。
		// 拓扑排序（visit）同样只用 config.dependencies，两处口径对齐。
		const deps = definition.config?.dependencies ?? [];
		const missing = deps.filter(dep => !definitions.has(dep));
		if (missing.length > 0) {
			console.error(
				`[module-loader] 模块 "${entry.name}" 依赖缺失：${missing.join(", ")} 未加载。`
				+ "已跳过该模块（不执行生命周期、不注册路由）。修复建议：先部署依赖模块，或在清单中移除该依赖（US-9）。",
			);
			modules.set(entry.name, buildInstance(entry, definition, "missing-deps", new Error(`模块 "${entry.name}" 依赖缺失：${missing.join(", ")}`)));
			validEntries.splice(i, 1);
			definitions.delete(entry.name);
		}
	}

	// Phase 2: 拓扑排序
	const sortedEntries = topologicalSort(validEntries, definitions);

	// Phase 3: 按序执行生命周期
	for (const entry of sortedEntries) {
		const definition = definitions.get(entry.name)!;
		const instance = modules.get(entry.name)!;
		const ctx = createModuleContext(definition, instance.routePrefix);

		try {
			if (definition.lifecycle?.beforeInit) {
				await definition.lifecycle.beforeInit(ctx);
			}

			if (definition.lifecycle?.onInit) {
				await definition.lifecycle.onInit(ctx);
			}

			await mergeI18nResources(definition);

			if (import.meta.env.DEV) {
				console.warn(`[module-loader] ✓ ${definition.name}@${definition.version} loaded`);
			}
		}
		catch (error) {
			console.error(`[module-loader] Lifecycle error for "${entry.name}":`, error);
			modules.set(entry.name, buildInstance(entry, definition, "error", error instanceof Error ? error : new Error(String(error))));
		}
	}

	/**
	 * 模块路由与宿主用户体系解耦（模块独立运行方案）：模块经清单信任校验后
	 * 即注册进 access store，使菜单/路由表在「无后端鉴权」场景（playground /
	 * ojm dev）下立即可用，无需等待后端 userInfo。模块是受信 bundle（P5.5/O5），
	 * 默认可访问。对完整应用：模块路由由「加载完成」前置到注册，不再依赖登录
	 * 后才注入；生产自身路由仍由 AuthGuard 走原鉴权流程，不受影响。
	 */
	const moduleRoutes = getRoutes();
	if (moduleRoutes.length > 0) {
		useAccessStore.getState().setAccessStore(moduleRoutes);
	}

	return Array.from(modules.values());
}

export function getModules(): ModuleInstance[] {
	return Array.from(modules.values());
}

export function getModule(name: string): ModuleInstance | undefined {
	return modules.get(name);
}

/**
 * 模块生效 web 路由前缀段取值口（R1.3）。
 *
 * 模块内深链/跳转应经此单点消费，勿硬编码根段：
 * `createWikiPaths(getModuleRoutePrefix("wiki") ?? "wiki")`。
 *
 * 注意时序：须在 `loadAll` 之后调用——模块静态求值期 `modules` 未就绪。
 * 模块内导航应懒取（组件渲染 / 事件处理器内），不要缓存于模块顶层常量。
 * 未加载模块回落 `name`（与缺省语义一致）。
 */
export function getModuleRoutePrefix(name: string): string {
	return modules.get(name)?.routePrefix ?? name;
}

/**
 * 给模块路由打 module 标（R1，0.2.16）：递归 children，非突变返回新对象。
 * module 来自 `definition.name`，作者无需手写——归组据此甄别方案路由、
 * 生成 `solgroup:<category>:<module>` 父键，不再依赖宿主 DB 行。
 */
function tagModuleRoutes(routes: AppRouteRecordRaw[], name: string): AppRouteRecordRaw[] {
	return routes.map((route) => {
		const tagged: AppRouteRecordRaw = {
			...route,
			handle: { ...route.handle, module: name },
		};
		if (Array.isArray(route.children) && route.children.length > 0)
			tagged.children = tagModuleRoutes(route.children, name);
		return tagged;
	});
}

/**
 * 按生效前缀改写模块路由根（R1.2，单根约定下仅改首段/根段）。
 * 顶层路由 path 的首段替换为 prefix；children 为相对路径不变。
 * 保持原 path 的「前导斜杠」风格：相对 `wiki` → `kb`、绝对 `/wiki` → `/kb`，
 * 因此缺省 prefix = name 时路径字段逐字节不变（零漂移），仅段值一致。
 * 注意：多根模块（需求一）不走此改写——「首段替换」会把多个根一起覆盖成同一个 prefix
 * 而坍缩碰撞；多根由 getHostRoutes 另按「相对根命名空间化、绝对根原样」处理。
 */
export function applyRoutePrefix(routes: AppRouteRecordRaw[], prefix: string): AppRouteRecordRaw[] {
	return routes.map((route) => {
		const p = typeof route.path === "string" ? route.path : "";
		const hadLeadingSlash = p.startsWith("/");
		const firstSeg = p.replace(/^\/?/, "").split("/")[0] ?? "";
		const afterFirst = hadLeadingSlash ? p.slice(1 + firstSeg.length) : p.slice(firstSeg.length);
		const newPath = hadLeadingSlash ? `/${prefix}${afterFirst}` : `${prefix}${afterFirst}`;
		return { ...route, path: newPath };
	});
}

/**
 * 取模块路由根段（首段，去前导斜杠）；无路由返回 undefined。
 * 用于 `routePrefix` 缺省：单根约定下根段即模块身份，故缺省前缀 = 根段
 * （约定等于 name；fixture/异常态下 name 与根段不一致时回落根段而非 name，避免改写真实根）。
 */
function rootSegmentOf(routes: AppRouteRecordRaw[]): string | undefined {
	const p = routes[0]?.path;
	if (typeof p !== "string" || p.length === 0)
		return undefined;
	return p.replace(/^\/?/, "").split("/")[0] || undefined;
}

/**
 * 多根模块（需求一）的相对根改写：把相对声明的根挂到 `routePrefix` 命名空间下，
 * 绝对路径原样保留（「顶层绝对即权威」口径，与 addRouteIdByPath 一致）。
 *
 * 为什么多根不能直接吃 `applyRoutePrefix`：那条改写是「首段替换」，多根下会把
 * `/crm` 与 `/wiki` 两个根一起改成同一个首段而坍缩碰撞——故多根必须另走这条路。
 *
 * 为什么相对根必须改写：一个多根模块声明 `[crm, wiki]`（相对）时，若不挂命名空间，
 * 两个根会直接落到站点根 `/crm`、`/wiki`——既可能撞宿主自有路由，也会与另一个同样
 * 相对声明的多根模块抢同一条路径（后者静默覆盖前者，菜单与路由表都看不出异常）。
 */
function namespaceRelativeRoots(routes: AppRouteRecordRaw[], prefix: string): AppRouteRecordRaw[] {
	const ns = prefix.replace(/^\/+|\/+$/g, "");
	if (!ns)
		return routes;
	return routes.map((route) => {
		const p = typeof route.path === "string" ? route.path : "";
		if (!p || p.startsWith("/"))
			return route;
		return { ...route, path: `${ns}/${p}` };
	});
}

/**
 * 是否多根模块：顶层路由的「首段」去重后 > 1 即多根。
 * 空数组 / 单根（含单根+多子页）/ 多条同首段 → false。
 * 多根模块下各根按 entry.ts 原始路径独立注册为一级菜单，routePrefix 仅作命名空间。
 */
function isMultiRoot(routes: AppRouteRecordRaw[]): boolean {
	const segments = new Set<string>();
	for (const r of routes) {
		const p = typeof r.path === "string" ? r.path : "";
		const seg = p.replace(/^\/?/, "").split("/")[0];
		if (seg)
			segments.add(seg);
	}
	return segments.size > 1;
}

/**
 * 构造模块实例（统一 routePrefix / multiRoot 计算，消除 loadAll 内散落的重复口径）。
 * 多根：routePrefix 回落 entry.name（命名空间，不用于路径改写）；
 * 单根：保持 rootSegmentOf 回落（零漂移不变）。
 */
function buildInstance(
	entry: ManifestModuleEntry,
	definition: ModuleDefinition,
	status: ModuleInstance["status"],
	error?: Error,
): ModuleInstance {
	const routes = definition.routes ?? [];
	const multiRoot = isMultiRoot(routes);
	const routePrefix = entry.routePrefix ?? (multiRoot ? entry.name : rootSegmentOf(routes) ?? entry.name);
	return { definition, routePrefix, multiRoot, status, error };
}

/**
 * 按 `handle.roles` 递归过滤路由（菜单与路由表同源）。
 *
 * 模块级 `config.requiredRoles` 只能整包放行/拦截；一个模块里既有全员可见页、
 * 又有仅超管可见页（/system/settings、/system/wecom）时，需要路由级粒度。
 * 语义与前端静态路由（generateRoutesByFrontend）一致：未声明 = 不限制；
 * 声明了则命中任一角色才保留，否则连同子树一起剔除。
 */
function filterRoutesByRoles(routes: AppRouteRecordRaw[], roles: string[]): AppRouteRecordRaw[] {
	const out: AppRouteRecordRaw[] = [];
	for (const route of routes) {
		const required = route.handle?.roles;
		if (required?.length && !required.some(role => roles.includes(role)))
			continue;
		const children = "children" in route && Array.isArray(route.children)
			? filterRoutesByRoles(route.children as AppRouteRecordRaw[], roles)
			: undefined;
		out.push(children ? { ...route, children } as AppRouteRecordRaw : route);
	}
	return out;
}

/**
 * 模块根菜单覆盖表（UC-2，docs/prd/202612091640）：管理员在菜单管理页维护的
 * { 根路径 → { order?, roles? } }，宿主启动/登录后经 fetchMenuOverrides 拉取注入。
 * 与包声明分离存储（平台侧 sys_setting 单行 JSON），模块升级永不覆写管理员调整。
 * roles 空数组 = 显式全员可见（移除声明限制）；未知路径在应用时静默忽略。
 */
let menuOverrides: Record<string, { order?: number, roles?: string[] }> = {};

export function setMenuOverrides(overrides: Record<string, { order?: number, roles?: string[] }>): void {
	menuOverrides = overrides ?? {};
}

/**
 * 覆盖表加载器注入槽（DIP）：module-loader 不 import request（会与
 * guard→module-loader 既有边成环），拉取实现由组合根（index.tsx）经
 * registerMenuOverridesLoader 注入；守卫在 userInfo 同批调 loadMenuOverrides()。
 */
let overridesLoader: (() => Promise<void>) | undefined;

export function registerMenuOverridesLoader(loader: () => Promise<void>): void {
	overridesLoader = loader;
}

export async function loadMenuOverrides(): Promise<void> {
	await overridesLoader?.();
}

/** 非突变合并：order/roles 覆盖 handle，roles 空数组移除限制，未覆盖键保持包声明 */
function applyMenuOverride(route: AppRouteRecordRaw): AppRouteRecordRaw {
	const path = route.path;
	if (path == null)
		return route;
	const ov = menuOverrides[path];
	if (!ov)
		return route;
	const handle: AppRouteRecordRaw["handle"] = { ...route.handle };
	if (ov.order != null)
		handle.order = ov.order;
	if (ov.roles)
		handle.roles = ov.roles.length ? [...ov.roles] : undefined;
	return { ...route, handle };
}

export function getRoutes(): AppRouteRecordRaw[] {
	// P5.9 / B16：模块级 requiredRoles 在路由注入前过滤——
	// 无角色的用户拿不到路由本身（菜单同源），而非渲染后 403
	// P7.12：requiredPermissions 同样前置过滤（须全部满足），两者可叠加
	const { roles, permissions = [] } = useUserStore.getState();
	const routes: AppRouteRecordRaw[] = [];
	for (const instance of modules.values()) {
		// error / missing-deps（P7.8）等一切非就绪状态都不产出路由
		if (instance.status !== "loaded" && instance.status !== "active")
			continue;
		const requiredRoles = instance.definition.config?.requiredRoles;
		if (requiredRoles?.length && !requiredRoles.some(role => roles.includes(role)))
			continue;
		const requiredPermissions = instance.definition.config?.requiredPermissions;
		if (requiredPermissions?.length && !requiredPermissions.every(perm => permissions.includes(perm)))
			continue;
		if (instance.definition.routes.length > 0) {
			// P2.7：布局不再由模块自行 import，按 handle.layout 在出口统一包裹
			// 0.2.16 R1：注册时按 definition.name 给每条路由打 module 标（递归 children），
			// 使归组无需依赖宿主 DB 行；tagModuleRoutes 非突变。
			// 注意：此处保留原始路由根（不按 routePrefix 改写）——改写是宿主建表取口
			// getHostRoutes() 的职责（与 rewriteAdminPaths 同源），getRoutes() 只供
			// access store 登记 / keep-alive 聚合等「无需重写」的场景。
			// UC-2：先合并管理员菜单覆盖（order/roles），再进角色裁剪——裁剪消费覆盖后的 roles
			routes.push(...filterRoutesByRoles(resolveRouteLayouts(tagModuleRoutes(instance.definition.routes.map(applyMenuOverride), instance.definition.name)), roles));
		}
	}
	// 菜单选中态依赖 useMatches 的 match.id（=path）。在出口统一补 id，
	// host.tsx 等不经 auth-guard 的链路也能拿到（此前仅 auth-guard 补，
	// 导致 ojm dev 下菜单无高亮）；auth-guard 重复调用是幂等的。
	return addRouteIdByPath(routes);
}

/**
 * 宿主链建路由表的唯一取口：与菜单管线同源套 rewriteAdminPaths。
 *
 * 0.2.17 起方案 admin 路由被真重写为 /system/<模块根>/*（菜单项 key 已随之改写），
 * 宿主若直接用 getRoutes() 建表（cli/shell host.tsx 回归，2026-10），渲染路由表
 * 停留在 /wiki/admin/* 而菜单指向 /system/wiki/admin/* → 方案管理页菜单点击必 404。
 * getRoutes() 只该给 access store 登记、keep-alive 聚合等「无需重写」的场景用。
 */
export function getHostRoutes(): AppRouteRecordRaw[] {
	// 宿主链建路由表的唯一取口：先按生效 routePrefix 改写路由根（缺省 = 模块根段，零漂移），
	// 再 rewriteAdminPaths（admin 真重写 /system/<根>/*）。二者均派生自绝对路径，
	// 菜单/tab/keepalive 自动跟随。getRoutes() 保留原始路径供 access store 等无需重写场景。
	const prefixed = getRoutes().map((route) => {
		const mod = (route.handle as { module?: string } | undefined)?.module;
		if (!mod)
			return route;
		const instance = modules.get(mod);
		// 多根模块（需求一）：没有唯一根段可替换，故不走 applyRoutePrefix 的「首段替换」
		// （会把多个根一起改成同一 prefix 而坍缩碰撞），改按各自的声明形态处理：
		// 绝对根原文保留、相对根挂到 routePrefix 命名空间下。
		// admin 根仍由 rewriteAdminPaths 按各自根独立改写。
		if (instance?.multiRoot) {
			// 相对声明的根仍需命名空间（否则多根会散落到站点根并互相覆盖）；
			// 绝对路径本身即权威，保持原样（见 namespaceRelativeRoots 注释）
			return namespaceRelativeRoots([route], instance.routePrefix)[0] ?? route;
		}
		const prefix = instance?.routePrefix ?? mod;
		return applyRoutePrefix([route], prefix)[0] ?? route;
	});
	return rewriteAdminPaths(prefixed);
}

export function getRegisteredStore<T = unknown>(name: string): T | undefined {
	return registeredStores.get(name) as T | undefined;
}

/** 首个登记的前缀（一模块可登记多个）；未登记返回 undefined */
export function getRegisteredApiPrefix(moduleName: string): string | undefined {
	return registeredApiPrefixes.get(moduleName)?.[0];
}

/**
 * 卸载模块：执行 onDestroy 生命周期 → 清理其布局插槽（US-8）→ 移除实例。
 * 供运维下线单个模块使用，其余模块不受影响。
 */
export async function unloadModule(name: string): Promise<void> {
	const instance = modules.get(name);
	if (instance) {
		const ctx = createModuleContext(instance.definition, instance.routePrefix);
		if (instance.definition.lifecycle?.onDestroy) {
			await instance.definition.lifecycle.onDestroy(ctx);
		}
	}
	removeModuleSlots(name);
	unregisterAuthProvider(name);
	unregisterHeaderProvider(name);
	unregisterApiProviders(name);
	unregisterLayouts(name);
	modules.delete(name);
}

/**
 * 当前已就绪（loaded/active）模块的全部定义，供 keep-alive 聚合使用。
 */
function loadedDefinitions(): ModuleDefinition[] {
	return Array.from(modules.values())
		.filter(instance => instance.status === "loaded" || instance.status === "active")
		.map(instance => instance.definition);
}

/**
 * KeepAlive exclude key：各模块路由中 `handle.keepAlive === false` 的路径集合。
 * 由 module-loader 汇总，不再依赖 access store 的 flatRouteList（B13）。
 */
export function getKeepAliveExcludeKeys(): string[] {
	return getKeepAliveExcludes(loadedDefinitions());
}

/** 全部路由 key：关闭多 tab 时整体排除，仅保留切换动画 */
export function getAllRoutePathKeys(): string[] {
	return getAllRoutePaths(loadedDefinitions());
}
