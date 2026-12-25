import { respond } from "#/_platform/_shared/respond";
import { listSettings, updateSetting } from "#/_platform/_shared/service/domain/settings";
// /api/system/settings —— 系统设置（PRD §4.3）：GET 按组列出（secret 掩码），PUT 写值（写审计）。
import { assertSuperAdmin } from "#/_platform/_shared/service/infra/access";

const settingItemSchema = {
	type: "object",
	required: ["key", "module", "group", "type", "value", "default_value", "label_key", "group_label_key", "options", "secret", "update_time"],
	properties: {
		key: { type: "string" },
		module: { type: "string" },
		group: { type: "string" },
		type: { type: "string" },
		// secret 项读取面恒为 "***"
		value: { type: ["string", "null"] },
		default_value: { type: ["string", "null"] },
		label_key: { type: ["string", "null"] },
		group_label_key: { type: ["string", "null"] },
		options: { type: ["string", "null"] },
		secret: { type: "boolean" },
		update_time: { type: "number" },
	},
} as const;

async function get() {
	await respond(async () => {
		await assertSuperAdmin();
		return listSettings();
	});
}
get.schema = {
	description: "按组列出系统设置项。secret 类设置的值恒为 ***（明文永不回显）。仅超级管理员。",
};

get.response = {
	type: "array",
	items: {
		type: "object",
		required: ["group", "label_key", "items"],
		properties: {
			group: { type: "string" },
			label_key: { type: ["string", "null"] },
			items: { type: "array", items: settingItemSchema },
		},
	},
};

async function put() {
	await respond(async () => {
		await assertSuperAdmin();
		const body = http.body || {};
		return updateSetting(Number(http.user?.id), String(body.key ?? ""), String(body.value ?? ""));
	});
}
put.schema = {
	description: "写入一项系统设置的值（写审计）。secret 类设置写入后读取面恒为 ***。仅超级管理员。",
	body: {
		type: "object",
		required: ["key", "value"],
		properties: {
			key: { type: "string", minLength: 1, description: "设置键（sys_setting.key）。" },
			value: { type: "string", description: "新值（一律按字符串写入）。" },
		},
	},
};

// 出参无业务载荷（service 返回 void → data 为 null）
put.response = { type: "null" };

export default { get, put };
