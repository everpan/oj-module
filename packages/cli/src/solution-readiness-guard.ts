// 方案「可运行性」构建预警（office 2026-12-18 安装/菜单事故的编译期前移）。
//
// 背景（docs/plans/20261218-office-install-smoke-compensate-pr.md）：office 0.1.0 的
// solution.yaml 没有 routes、entry.ts 根路由 handle 没写 category → 产出包 routes[] 为空
// → 安装期 registering 0 条路由 → sys_solution_route 无 /office → 前端菜单永不出；
// 且该方案带 api 段但页面路由被 smoke 当 API 探针（/api/office 404）→ 安装进补偿回滚。
// 这些缺陷在 build / market verify 阶段全绿，只有装到站点、打开页面才暴露。
//
// 本模块把「菜单不可见 / 探活误判」的结构性征兆前移到编译期：
//   ① web 方案 routes[] 为空（或所有路由 category=hidden）→ 菜单不会有入口；
//   ② entry.ts 根路由缺 category（R5 派生会跳过，manifest 又不写 routes 时双空）；
//   ③ 方案声明 requiredPermissions 但 permissions[] 未声明该码（菜单被前置过滤裁掉）；
//   ④ 带 api 段 + 页面路由 + 无 health 且 routes 含非 anonymous 页面路由 → smoke 误探风险。
//
// 设计：只读 + warn-only（与 module-state-guard 同哲学）——默认不阻断构建，
// OJM_READINESS_STRICT=1 时由调用方升级为 fail-fast。api 段/依赖存在性由
// validateContract/C2-31 管辖，此处不重复；只补「能构建但一定跑不出菜单/会被误杀」的面。
import type { ProjectLayout } from "./layout";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { readModuleDefinition } from "./build";
import { webSrcOf } from "./layout";

export interface ReadinessFinding {
	kind: "routes-empty" | "route-no-category" | "permission-undeclared" | "smoke-probe-risk"
	module: string
	message: string
}

/** entry.ts module definition 的最小形状（readModuleDefinition 结果子集） */
interface EntryDefinitionLike {
	routes?: unknown
}

const CATEGORIES = new Set(["main", "admin", "hidden"]);

function isObj(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 严格模式：OJM_READINESS_STRICT=1 时调用方据此 fail-fast */
export function isReadinessStrict(): boolean {
	return process.env.OJM_READINESS_STRICT === "1";
}

/**
 * 检查一份已解析方案 manifest（可为 --bundle 派生 routes 后的最终态）的可运行性征兆。
 *
 * @param m        方案契约（已含 build 派生的 routes，若有）
 * @param layout   工程布局（用于定位 entry.ts）
 * @param name     方案名（entry 路径/诊断用）
 * @param entryParsed 可选的 entry.ts module definition（readModuleDefinition 结果）；传入则能检查「根路由缺 category」，不传则只查 manifest 层。
 */
export async function checkSolutionReadiness(
	m: Record<string, unknown>,
	layout: ProjectLayout,
	name: string,
	entryParsed?: EntryDefinitionLike,
): Promise<ReadinessFinding[]> {
	const out: ReadinessFinding[] = [];
	const routes = Array.isArray(m.routes) ? m.routes as Record<string, unknown>[] : [];
	const hasWeb = m.web !== undefined;

	// ① web 方案的可见菜单路由为空（无 routes 或全 hidden）→ 菜单不会有入口
	if (hasWeb && routes.length === 0) {
		out.push({
			kind: "routes-empty",
			module: name,
			message: `方案「${name}」声明了 web 段但 routes[] 为空——菜单将不会有入口（office 0.1.0 事故：装完 registering 0 条路由，菜单永不出）。在 entry.ts 根路由 handle 写 category: main|admin（R5 单一真源），或在 manifest.routes 显式声明。`,
		});
	}
	else if (hasWeb && routes.length > 0 && routes.every(r => r.category === "hidden")) {
		out.push({
			kind: "routes-empty",
			module: name,
			message: `方案「${name}」的 routes[] 全部 category=hidden——没有可见菜单入口，确认这是有意设计。`,
		});
	}

	// ② entry.ts 根路由缺 category 且 manifest 也无 routes → 双空（菜单必不出）。
	// 若 manifest 已声明 routes（R5 派生跳过时保留既有），菜单仍正常，不报——避免对
	// oj-market 这类「manifest 有 routes、entry 用 roles 控可见」的合法方案误报。
	const manifestHasRoutes = routes.length > 0;
	if (!manifestHasRoutes && entryParsed !== undefined && Array.isArray(entryParsed.routes) && entryParsed.routes.length > 0) {
		const firstLevel = entryParsed.routes.filter(r => isObj(r));
		const withCategory = firstLevel.filter(r => CATEGORIES.has((r as Record<string, unknown>).handle && isObj((r as Record<string, unknown>).handle)
			? ((r as Record<string, unknown>).handle as Record<string, unknown>).category as string
			: ""));
		if (withCategory.length === 0) {
			out.push({
				kind: "route-no-category",
				module: name,
				message: `方案「${name}」的 entry.ts 根路由没有合法 handle.category（main|admin|hidden），且 manifest.routes 也为空——R5 派生与保留皆空，菜单必不出。在根路由 handle 加 category: "main" 并同步 title/order。`,
			});
		}
	}

	// ③ requiredPermissions 引用了未声明的 permission code（getRoutes 前置过滤会裁掉菜单）
	const declared = new Set<string>();
	for (const p of Array.isArray(m.permissions) ? m.permissions : []) {
		if (isObj(p) && typeof p.code === "string")
			declared.add(p.code);
	}
	for (const r of routes) {
		const rp = r.requiredPermissions;
		if (!Array.isArray(rp))
			continue;
		for (const code of rp) {
			if (typeof code === "string" && !declared.has(code)) {
				out.push({
					kind: "permission-undeclared",
					module: name,
					message: `方案「${name}」route「${String(r.path)}」requiredPermissions 引用了未声明的权限码「${code}」——运行时 getRoutes 前置过滤会裁掉该路由，菜单/页面不可达（权限码须在 permissions[] 声明）。`,
				});
			}
		}
	}

	// ④ smoke 误探风险：声明 api 段（非引用式也非 health）+ 页面路由 + 无 health
	// smoke.ts firstNonAnonymousRoute 从 routes[] 取页面 path 当 API 探；若首个非匿名路由是
	// 页面路由（path 不以 /api 起头且非 health），会拼成 /api/<path> → 404 → 安装判失败进补偿。
	const hasApi = m.api !== undefined;
	const health = typeof m.health === "string" && m.health !== "" ? m.health : undefined;
	if (hasApi && health === undefined && routes.length > 0) {
		const pageLike = routes.find(r => typeof r.path === "string" && !String(r.path).startsWith("/api"));
		if (pageLike !== undefined) {
			out.push({
				kind: "smoke-probe-risk",
				module: name,
				message: `方案「${name}」同时声明 api 段与页面路由「${String(pageLike.path)}」、且未声明 health——安装期 smoke 会把页面路由当 API 探针（/api/<path> 404）判失败并进补偿回滚（office 0.1.1 事故）。在 manifest 声明 health 指向真实 API 路由，或确认 smoke 已区分页面/API 路由。`,
			});
		}
	}

	return out;
}

/**
 * 便捷读取 entry.ts definition（供 planBundle 复用已解析结果，避免重复 esbuild）。
 * 读不出来返回 undefined——调用方软降级到 manifest 层检查（与 planBundle 同口径）。
 */
export async function tryReadEntryDefinition(
	layout: ProjectLayout,
	name: string,
	projectRoot: string,
): Promise<{ routes?: unknown } | undefined> {
	const entryFile = path.join(webSrcOf(layout, name), "entry.ts");
	if (!fs.existsSync(entryFile))
		return undefined;
	try {
		return await readModuleDefinition(entryFile, projectRoot);
	}
	catch {
		return undefined;
	}
}

/** 统一呈现：warn 模式逐条 console.warn；strict 模式由调用方聚合抛错 */
export function reportReadinessFindings(findings: readonly ReadinessFinding[], strict: boolean): void {
	for (const f of findings) {
		const line = `[ojm] ⚠️ [${f.kind}] ${f.message}`;
		if (strict)
			console.error(line.replace("⚠️", "✗"));
		else
			console.warn(line);
	}
}
