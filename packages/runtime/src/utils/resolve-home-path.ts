import type { AppRouteRecordRaw } from "#src/router/types";

import { useMemo } from "react";
import { matchRoutes } from "react-router";
import { exceptionPath, loginPath } from "#src/router/extra-info";
import { useAccessStore } from "#src/store/access";
import { useGlobalStore } from "#src/store/global";
import { useUserStore } from "#src/store/user";

/** 配置首页不可达时的兜底：真实内置首页 `/home` */
export const FALLBACK_HOME_PATH = "/home";

/**
 * 解析对当前用户可达的首页路由（纯函数，判定规则对齐 auth-guard）。
 * 不可达情形一律回落 `fallback`（默认 `/home`）：非法路径、自指根路径/登录页、
 * 异常兜底页、未匹配具体路由（末级命中 `*` 兜底也算未命中）、匹配链上
 * handle.roles 与 userRoles 无交集（ignoreAccess 除外）、末级仅含非 index 子路由。
 */
export function resolveAccessibleHome(
	homePath: string | null | undefined,
	routeList: AppRouteRecordRaw[],
	roles: string[],
	fallback: string = FALLBACK_HOME_PATH,
): string {
	const trimmed = (homePath ?? "").trim();
	if (!trimmed || !trimmed.startsWith("/") || trimmed.startsWith("//") || /[\s\\?#]/.test(trimmed))
		return fallback;
	const target = trimmed.replace(/\/+$/, "") || "/";
	if (target === "/" || target === loginPath || target.startsWith(`${exceptionPath}/`))
		return fallback;
	if (!routeList?.length)
		return target;

	const matches = matchRoutes(routeList, target);
	// routeList 常含 path:"*" 404 兜底：命中 * 或 B16 已裁掉的路由都视为不可达
	if (!matches?.length || matches.some(m => (m.route as AppRouteRecordRaw).path?.includes("*")))
		return fallback;

	const lastRoute = matches[matches.length - 1]?.route as AppRouteRecordRaw | undefined;
	if (lastRoute?.handle?.ignoreAccess !== true) {
		for (const m of matches) {
			const required = (m.route as AppRouteRecordRaw).handle?.roles;
			if (required?.length && !required.some(r => roles.includes(r)))
				return fallback;
		}
		const childRoutes = lastRoute?.children as AppRouteRecordRaw[] | undefined;
		if (childRoutes?.filter(item => !item.index).length)
			return fallback;
	}

	return target;
}

/** 非 React 上下文读取可达首页（事件回调 / 守卫 / 登录回跳） */
export function getHomePath(fallback: string = FALLBACK_HOME_PATH): string {
	return resolveAccessibleHome(
		useGlobalStore.getState().homePath,
		useAccessStore.getState().routeList,
		useUserStore.getState().roles,
		fallback,
	);
}

/** React 组件订阅可达首页：配置、路由表或用户角色变化时自动重算；routes 可指定调用方的实际路由表 */
export function useHomePath(fallback: string = FALLBACK_HOME_PATH, routes?: AppRouteRecordRaw[]): string {
	const homePath = useGlobalStore(s => s.homePath);
	const storeRoutes = useAccessStore(s => s.routeList);
	const roles = useUserStore(s => s.roles);
	const effectiveRoutes = routes ?? storeRoutes;
	return useMemo(() => resolveAccessibleHome(homePath, effectiveRoutes, roles, fallback), [homePath, effectiveRoutes, roles, fallback]);
}
