import { setMenuOverrides } from "#src/module-loader";
import { request } from "#src/utils/request";

/**
 * UC-2（docs/prd/202612091640）：拉取管理员菜单覆盖表（平台端点 system/menus，
 * GET 登录可读，数组行线格式）并注入 module-loader。由组合根经
 * registerMenuOverridesLoader 注入、auth-guard 在 userInfo 同批调用——
 * await 完成后才消费 getRoutes()，时序确定。
 * 行语义：roles 非空=仅这些角色可见；[]=全员可见；null/缺省=用包声明。
 * 非平台部署（404）/未登录（401）/网络失败一律静默：覆盖为空，行为退化为包声明。
 * 菜单管理页保存后可再次调用重拉（菜单重建仍需刷新页面）。
 */
interface MenuOverrideRow {
	path: string
	order?: number | null
	roles?: string[] | null
}

export async function fetchMenuOverrides(): Promise<void> {
	try {
		const env = await request
			.get("system/menus", { silentError: true })
			.json<{ code?: number, msg?: string, data?: MenuOverrideRow[] }>();
		const rows = Array.isArray(env?.data) ? env.data : [];
		setMenuOverrides(Object.fromEntries(rows
			.filter(r => typeof r?.path === "string" && r.path)
			.map(r => [r.path, { order: r.order ?? undefined, roles: r.roles ?? undefined }])));
	}
	catch {
		setMenuOverrides({});
	}
}
