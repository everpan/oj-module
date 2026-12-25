// 系统设置（PRD §4.3）+ 登录方式发现（C5/D2）。
// secret 项读取掩码（***）；market.* 安全项写操作须 superadmin 操作者（D11 边界在 service 按 actor 角色查）。
import { recordOp } from "../infra/audit";
import { allRows } from "../infra/query";

export interface SettingItem {
	key: string
	module: string
	group: string
	type: string
	/** secret 项恒为 "***"（读取面掩码） */
	value: string | null
	default_value: string | null
	label_key: string | null
	/** 组标题 key（C2-22 组级 label_key 落库值，P2-15③；同组各行一致，组面取首个非空） */
	group_label_key: string | null
	options: string | null
	secret: boolean
	update_time: number
}

export interface SettingGroup {
	group: string
	/** 组标题 key（组面收敛：同组任一行非空即用——P2-15③ DB 组标题回填消费面） */
	label_key: string | null
	items: SettingItem[]
}

/** 安全敏感组：写操作须 superadmin（D11：不建模为权限点，物理判断）。 */
const SUPER_ONLY_GROUPS = new Set(["security"]);

export async function listSettings(): Promise<SettingGroup[]> {
	const rows = await allRows(() => db.table("sys_setting").select(["key", "module", "group", "type", "value", "default_value", "label_key", "group_label_key", "options", "secret", "update_time"]).orderBy([{ field: "group" }, { field: "key" }])) as Array<Record<string, unknown>>;
	const groups = new Map<string, SettingItem[]>();
	for (const r of rows) {
		// 内部状态行（如 framework.menu_overrides 菜单覆盖 JSON）归受控接口管理，不进通用设置项面
		if (String(r.type) === "json")
			continue;
		const item: SettingItem = {
			key: String(r.key),
			module: String(r.module),
			group: String(r.group),
			type: String(r.type),
			value: Number(r.secret) === 1 ? "***" : (r.value == null ? null : String(r.value)),
			default_value: r.default_value == null ? null : String(r.default_value),
			label_key: r.label_key == null ? null : String(r.label_key),
			group_label_key: r.group_label_key == null ? null : String(r.group_label_key),
			options: r.options == null ? null : String(r.options),
			secret: Number(r.secret) === 1,
			update_time: Number(r.update_time),
		};
		(groups.get(item.group) ?? groups.set(item.group, []).get(item.group))!.push(item);
	}
	return [...groups.entries()].map(([group, items]) => ({
		group,
		label_key: items.find(x => x.group_label_key !== null && x.group_label_key.trim() !== "")?.group_label_key ?? null,
		items,
	}));
}

export async function updateSetting(actorId: number, key: string, value: string): Promise<void> {
	const rows = await db.table("sys_setting").select(["key", "module", "group", "type", "value", "default_value", "label_key", "group_label_key", "options", "secret", "update_time"]).where({ field: "key", op: "eq", value: key }).all() as Array<Record<string, unknown>>;
	if (!rows.length)
		throw Object.assign(new Error(`setting not found: ${key}`), { status: 404 });
	const row = rows[0];
	if (String(row.type) === "json")
		throw Object.assign(new Error(`json setting is managed by its dedicated API: ${key}`), { status: 400 });
	if (SUPER_ONLY_GROUPS.has(String(row.group))) {
		const actorRoles = await db.table("sys_user_role").select(["role_name"]).where({ field: "user_id", op: "eq", value: actorId }).all() as Array<{ role_name: string }>;
		if (!actorRoles.some(r => r.role_name === "superadmin"))
			throw Object.assign(new Error("security settings require superadmin"), { status: 403 });
	}
	if (key === "framework.home_path") {
		const v = String(value ?? "").trim();
		// 空串 = 恢复默认首页；非空仅放行站内静态路由路径（拒绝 // 协议相对、空白、反斜杠、query/hash）
		if (v !== "" && (!v.startsWith("/") || v.startsWith("//") || /[\s\\?#]/.test(v)))
			throw Object.assign(new Error("invalid home_path: expected an internal route path starting with /"), { status: 400 });
		value = v;
	}
	if (key === "framework.site_title")
		value = String(value ?? "").trim();
	await db.table("sys_setting").update({ value: String(value ?? ""), update_time: Date.now() }).where({ field: "key", op: "eq", value: key }).run();
	await recordOp({ action: "setting.update", module: String(row.module), target: key });
}

/**
 * C5/D2：登录方式发现的数据源——local 恒在，ldap/sso/wecom 由设置项开关。
 * 同时回传站点标题（framework.site_title）与首页路由（framework.home_path），
 * 均非 secret：前者供登录页设标签，后者供宿主启动注入 homePath。
 */
export async function listLoginMethods(): Promise<{ methods: string[], site_title: string, home_path: string }> {
	const rows = await db.table("sys_setting").select(["key", "value"]).where({ field: "key", op: "in", value: ["ldap.enabled", "sso.enabled", "wecom.enabled", "framework.site_title", "framework.home_path"] }).all() as Array<{ key: string, value: string | null }>;
	const enabled = (k: string) => rows.find(r => r.key === k)?.value === "1";
	const siteTitle = rows.find(r => r.key === "framework.site_title")?.value ?? "";
	const homePath = rows.find(r => r.key === "framework.home_path")?.value ?? "/home";
	// wecom 的凭据在部署常量（config vars），这里只报开关：开关开了但凭据没配，
	// 点进企微登录会拿到 400「企业微信未配置」——比登录页凭空少一个 tab 更容易排查。
	return { methods: ["local", ...(enabled("ldap.enabled") ? ["ldap" as const] : []), ...(enabled("sso.enabled") ? ["sso" as const] : []), ...(enabled("wecom.enabled") ? ["wecom" as const] : [])], site_title: siteTitle, home_path: homePath };
}
