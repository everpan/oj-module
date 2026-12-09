// 模块根菜单覆盖表（UC-2，docs/prd/202612091640）：管理员对已装模块根菜单的
// order/roles 调整，独立存于 sys_setting 单行 JSON——与包声明列（sys_solution_route）
// 分离，升级 register 重写包声明列永不触碰本行（对齐 AC1-15「管理员调整永不覆写」纪律）。
// 语义：{ "<根路径>": { order?, roles? } }；roles 非空数组 = 仅这些角色可见
// （filterRoutesByRoles 菜单与路由同源裁剪），空数组 = 显式全员可见，缺省 = 包声明。
import { recordOp } from "../infra/audit";

export interface MenuOverrideEntry {
	order?: number
	roles?: string[]
}

export type MenuOverrideMap = Record<string, MenuOverrideEntry>;

/** sys_setting 单行键（module=framework, group=general, type=json） */
const KEY = "framework.menu_overrides";
/** 手滑防线：条目数与单条形状都在信任边界校验（UC-2 用例表） */
const MAX_ENTRIES = 200;

/**
 * 纯形状校验（独立可测）：object of path→{order?, roles?}；
 * roles 的存在性校验在 set 入口（带 sys_role 全集）——本函数不碰 db。
 */
export function validateMenuOverridesShape(raw: unknown): MenuOverrideMap {
	if (raw == null || typeof raw !== "object" || Array.isArray(raw))
		throw Object.assign(new Error("menu overrides must be an object"), { status: 400 });
	const entries = Object.entries(raw as Record<string, unknown>);
	if (entries.length > MAX_ENTRIES)
		throw Object.assign(new Error(`too many entries (>${MAX_ENTRIES})`), { status: 400 });
	const out: MenuOverrideMap = {};
	for (const [path, v] of entries) {
		if (!path.startsWith("/"))
			throw Object.assign(new Error(`path must start with '/': ${path}`), { status: 400 });
		if (v == null || typeof v !== "object" || Array.isArray(v))
			throw Object.assign(new Error(`entry must be an object: ${path}`), { status: 400 });
		const e = v as { order?: unknown, roles?: unknown };
		const entry: MenuOverrideEntry = {};
		if (e.order != null) {
			if (typeof e.order !== "number" || !Number.isFinite(e.order))
				throw Object.assign(new Error(`order must be a finite number: ${path}`), { status: 400 });
			entry.order = e.order;
		}
		if (e.roles != null) {
			if (!Array.isArray(e.roles) || !e.roles.every(r => typeof r === "string" && r.length > 0))
				throw Object.assign(new Error(`roles must be a string[]: ${path}`), { status: 400 });
			entry.roles = [...new Set(e.roles)];
		}
		// 空条目 = 无覆盖，直接丢弃（不占存储）
		if (entry.order == null && entry.roles == null)
			continue;
		out[path] = entry;
	}
	return out;
}

export async function getMenuOverrides(): Promise<MenuOverrideMap> {
	const rows = await db.table("sys_setting").select(["value"]).where({ field: "key", op: "eq", value: KEY }).all() as Array<{ value: string | null }>;
	if (!rows.length || !rows[0].value)
		return {};
	try {
		return validateMenuOverridesShape(JSON.parse(rows[0].value));
	}
	catch {
		// 行损坏（如设置页被当字符串改坏）：退回包声明行为，不阻断启动
		return {};
	}
}

/**
 * 全量替换语义（不是合并——管理页总是提交整表）。knownRoles 传 sys_role 全集时
 * 逐条校验 roles 存在性：未知角色 400，防手滑把菜单对所有人藏死。
 */
export async function setMenuOverrides(actorId: number, raw: unknown, knownRoles?: string[]): Promise<void> {
	const next = validateMenuOverridesShape(raw);
	if (knownRoles) {
		const known = new Set(knownRoles);
		for (const [path, e] of Object.entries(next)) {
			const unknownRole = e.roles?.find(r => !known.has(r));
			if (unknownRole)
				throw Object.assign(new Error(`unknown role '${unknownRole}' for ${path}`), { status: 400 });
		}
	}
	const rows = await db.table("sys_setting").select(["key"]).where({ field: "key", op: "eq", value: KEY }).all() as unknown[];
	if (rows.length) {
		await db.table("sys_setting").update({ value: JSON.stringify(next), update_time: Date.now() }).where({ field: "key", op: "eq", value: KEY }).run();
	}
	else {
		await db.table("sys_setting").insert({
			key: KEY,
			module: "framework",
			group: "general",
			type: "json",
			value: JSON.stringify(next),
			default_value: null,
			label_key: null,
			group_label_key: null,
			options: null,
			secret: 0,
			update_time: Date.now(),
			deprecated: 0,
		}).run();
	}
	await recordOp({ action: "menu.overrides.update", module: "framework", target: `${KEY} by uid=${actorId}` });
}
