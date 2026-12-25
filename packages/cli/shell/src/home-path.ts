/** Shell index 兜底首页：路由表含 /home 时优先 /home，否则取首路由路径，空表回落 /home */
export function resolveShellFallbackHome(routes: Array<{ path?: string }>): string {
	return routes.some(r => r.path === "/home") ? "/home" : (routes[0]?.path ?? "/home");
}
