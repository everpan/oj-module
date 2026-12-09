import { respond } from "#/_platform/_shared/respond";
import { getMenuOverrides, setMenuOverrides } from "#/_platform/_shared/service/domain/menu-overrides";
import { listRoles } from "#/_platform/_shared/service/domain/roles";
// /api/system/menus —— 模块根菜单覆盖表（UC-2，docs/prd/202612091640）。
// GET 登录可读：运行时启动拉取后经 filterRoutesByRoles 裁剪菜单与路由（菜单≠鉴权，
// 写端点判权不在此面）；PUT 仅系统管理员（对齐 /api/system/* 管理域纪律，H2）。
import { assertSystemAdmin } from "#/_platform/_shared/service/infra/access";

// GET /api/system/menus —— 覆盖表（数组行形态：oj openapi 对 additionalProperties
// 动态键不出参，数组行在 emitZod/文档链路上都是受支持词汇）。
async function get() {
	await respond(async () => {
		const map = await getMenuOverrides();
		return Object.entries(map).map(([path, e]) => ({ path, order: e.order ?? null, roles: e.roles ?? null }));
	});
}
get.schema = {
	description: "模块根菜单覆盖表（数组行）。roles 非空数组=仅这些角色可见，空数组=全员可见，null=用包声明。登录用户可读（运行时启动拉取）。",
};

get.response = {
	type: "array",
	items: {
		type: "object",
		required: ["path"],
		properties: {
			path: { type: "string", description: "模块根路径（如 /oj-market）。" },
			order: { type: ["number", "null"], description: "显示顺序覆盖；null=用包声明。" },
			roles: { type: ["array", "null"], items: { type: "string" }, description: "可见角色名数组；[]=全员可见；null=用包声明。" },
		},
	},
};

// PUT /api/system/menus —— 全量替换覆盖表（管理页总是提交整表）。
async function put() {
	const body = http.body || {};
	await respond(async () => {
		await assertSystemAdmin();
		const roles = await listRoles();
		await setMenuOverrides(Number(http.user?.id ?? 0), body, roles.map(r => r.name));
		return null;
	});
}
put.schema = {
	description: "全量替换菜单覆盖表（body = Record<根路径, { order?, roles? }>）。仅系统管理员。未知角色名 400；条目形状非法 400；空条目自动丢弃。",
	body: {
		type: "object",
		description: "覆盖表整表（Record<根路径, 条目>）。",
		additionalProperties: {
			type: "object",
			properties: {
				order: { type: ["number", "null"], description: "显示顺序覆盖；null=用包声明。" },
				roles: { type: ["array", "null"], items: { type: "string" }, description: "可见角色名数组；[]=全员可见；null=用包声明。" },
			},
		},
	},
};
put.response = { type: "null" };

export default { get, put };
