// 配置审计域（计划 20261215-1540 §6）：页面侧写动作留痕 + 脱敏 doc 全量快照。
// 共享表 sys_config_audit（仅 superadmin 经 handler 读写）；JSON 列在 service 边界序列化/还原。
import { allRows, pageArgs } from "../infra/query";

export const CONFIG_AUDIT_ACTIONS = ["stage", "reload", "rollback", "revert", "restore"] as const;
export type ConfigAuditAction = (typeof CONFIG_AUDIT_ACTIONS)[number];

export interface ConfigAuditEntry {
	username: string
	action: ConfigAuditAction
	generation: number
	sha256Before: string
	sha256After: string
	patchKeys: string[]
	docSnapshot: unknown
}

export interface AuditRow {
	id: number
	username: string
	action: string
	generation: number
	sha256_before: string
	sha256_after: string
	patch_keys: string[]
	doc_snapshot: unknown
	created_at: number
}

function fail(status: number, message: string): never {
	throw Object.assign(new Error(message), { status });
}

export async function recordConfigAudit(entry: ConfigAuditEntry): Promise<void> {
	if (!(CONFIG_AUDIT_ACTIONS as readonly string[]).includes(entry.action))
		fail(400, `invalid config audit action: ${String(entry.action)}`);
	const username = String(entry.username ?? "").trim();
	if (!username)
		fail(400, "username is required");
	const generation = Number(entry.generation);
	if (!Number.isInteger(generation) || generation < 0)
		fail(400, "generation must be a non-negative integer");
	if (!Array.isArray(entry.patchKeys))
		fail(400, "patchKeys must be an array");
	if (entry.docSnapshot === undefined)
		fail(400, "docSnapshot is required");

	await db.table("sys_config_audit").insert({
		username,
		action: entry.action,
		generation,
		sha256_before: String(entry.sha256Before ?? ""),
		sha256_after: String(entry.sha256After ?? ""),
		patch_keys: JSON.stringify(entry.patchKeys.map(String)),
		doc_snapshot: JSON.stringify(entry.docSnapshot),
		created_at: Date.now(),
	}).run();
}

export async function listConfigAudit(input: { page?: unknown, size?: unknown } = {}): Promise<{ rows: AuditRow[], total: number }> {
	const { offset, size } = pageArgs(input);
	// 顶层 select 受 db_query.default_limit（默认 100）截断，须 allRows 取全再内存切片，否则 total 恒 ≤100
	const all = await allRows<Record<string, unknown>>(() => db.table("sys_config_audit")
		.select(["id", "username", "action", "generation", "sha256_before", "sha256_after", "patch_keys", "doc_snapshot", "created_at"])
		.orderBy([{ field: "id", dir: "desc" }]));
	const rows = all.slice(offset, offset + size).map((r) => {
		let patchKeys: string[] = [];
		let snapshot: unknown = null;
		try {
			const parsed: unknown = JSON.parse(String(r.patch_keys ?? "[]"));
			if (Array.isArray(parsed))
				patchKeys = parsed.map(String);
		}
		catch { /* 单行脏 JSON 兜底为空键集，不拖垮整页流水 */ }
		try {
			snapshot = r.doc_snapshot == null ? null : JSON.parse(String(r.doc_snapshot));
		}
		catch { /* 同上 */ }
		return {
			id: Number(r.id),
			username: String(r.username ?? ""),
			action: String(r.action ?? ""),
			generation: Number(r.generation ?? 0),
			sha256_before: String(r.sha256_before ?? ""),
			sha256_after: String(r.sha256_after ?? ""),
			patch_keys: patchKeys,
			doc_snapshot: snapshot,
			created_at: Number(r.created_at ?? 0),
		};
	});
	return { rows, total: all.length };
}
