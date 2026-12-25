import { getHomePath } from "#src/utils/resolve-home-path";

/**
 * 只解析显式 `?redirect=` 参数：仅放行站内路径（`/` 开头且非 `//`），不合法或缺失返回 null。
 */
export function getExplicitRedirectPath(search: string | URLSearchParams): string | null {
	const redirect = new URLSearchParams(search).get("redirect");
	if (redirect?.startsWith("/") && !redirect.startsWith("//")) {
		return redirect;
	}
	return null;
}

/**
 * redirect 参数解析出口（P3，login 模块化）：非法/缺失回落当前可达首页。
 */
export function getRedirectPath(search: string | URLSearchParams): string {
	return getExplicitRedirectPath(search) ?? getHomePath();
}
