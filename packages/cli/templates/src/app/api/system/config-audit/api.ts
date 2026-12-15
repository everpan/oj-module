import { respond } from "#/_platform/_shared/respond";
import { listConfigAudit, recordConfigAudit } from "#/_platform/_shared/service/domain/config-audit";
// GET /api/system/config-audit?page=&size= —— 配置审计分页查询（id 倒序，superadmin）。
// POST /api/system/config-audit —— 页面侧写动作成功后留痕 + 脱敏 doc 快照（superadmin）。
import { assertSuperAdmin } from "#/_platform/_shared/service/infra/access";

const auditItemSchema = {
	type: "object",
	required: ["id", "username", "action", "generation", "sha256_before", "sha256_after", "patch_keys", "doc_snapshot", "created_at"],
	properties: {
		id: { type: "number" },
		username: { type: "string" },
		action: { type: "string", enum: ["stage", "reload", "rollback", "revert", "restore"] },
		generation: { type: "number" },
		sha256_before: { type: "string" },
		sha256_after: { type: "string" },
		patch_keys: { type: "array", items: { type: "string" } },
		doc_snapshot: { description: "脱敏后的配置 doc 全量快照（任意 JSON）。" },
		created_at: { type: "number", description: "记录时间（epoch 毫秒）。" },
	},
} as const;

async function get() {
	await respond(async () => {
		await assertSuperAdmin();
		const q = http.query as Record<string, unknown>;
		return listConfigAudit({ page: q.page, size: q.size ?? q.limit ?? q.pageSize });
	});
}
get.schema = {
	description: "分页查询配置写动作审计流水（按 id 倒序，最新在前），每行含脱敏后的 doc 全量快照。仅超级管理员可读。",
	query: {
		type: "object",
		properties: {
			page: { type: "number", minimum: 1, description: "页码，从 1 起；非法值回落 1。" },
			size: { type: "number", minimum: 1, description: "每页条数，默认 20，上限 200（超限静默钳制）。" },
		},
	},
};
get.response = {
	type: "object",
	required: ["rows", "total"],
	properties: {
		rows: { type: "array", items: auditItemSchema },
		total: { type: "number", description: "审计总行数。" },
	},
};

async function post() {
	await respond(async () => {
		await assertSuperAdmin();
		const body = (http.body || {}) as Record<string, unknown>;
		// username 以服务端登录账号为准，不信任客户端自报
		const rows = await db.table("users").select(["username"]).where({ field: "id", op: "eq", value: Number(http.user?.id) }).all();
		await recordConfigAudit({
			username: rows[0] ? String(rows[0].username) : "",
			action: String(body.action ?? "") as never,
			generation: Number(body.generation),
			sha256Before: String(body.sha256Before ?? ""),
			sha256After: String(body.sha256After ?? ""),
			patchKeys: Array.isArray(body.patchKeys) ? body.patchKeys.map(String) : [],
			docSnapshot: body.docSnapshot,
		});
		return { ok: true as const };
	});
}
post.schema = {
	description: "写入一条配置写动作审计（页面在 stage/reload/rollback/revert/restore 成功后调用，携带 before/after 摘要与脱敏 doc 快照）。仅超级管理员。",
	body: {
		type: "object",
		required: ["action", "generation", "docSnapshot"],
		properties: {
			action: { type: "string", enum: ["stage", "reload", "rollback", "revert", "restore"], description: "写动作类型。" },
			generation: { type: "number", minimum: 0, description: "动作发生时的配置代际。" },
			sha256Before: { type: "string", description: "动作前配置摘要（首代可为空串）。" },
			sha256After: { type: "string", description: "动作后配置摘要。" },
			patchKeys: { type: "array", items: { type: "string" }, description: "本次改动的配置段/键清单。" },
			docSnapshot: { description: "脱敏后的配置 doc 全量快照（任意 JSON，供审计抽屉恢复）。" },
		},
	},
};
post.response = {
	type: "object",
	required: ["ok"],
	properties: { ok: { type: "boolean" } },
};

export default { get, post };
