// BDD：配置审计域——sys_config_audit 迁移 / recordConfigAudit / listConfigAudit / handler superadmin 守卫。
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { listConfigAudit, recordConfigAudit } from "../src/app/api/_platform/_shared/service/domain/config-audit";
import configAuditApi from "../src/app/api/system/config-audit/api";
import { installDb } from "./fixture";

let dbo: ReturnType<typeof installDb>;
const g = globalThis as any;

const ENTRY = {
	username: "admin",
	action: "stage" as const,
	generation: 1,
	sha256Before: "a".repeat(64),
	sha256After: "b".repeat(64),
	patchKeys: ["vars", "workers"],
	docSnapshot: { vars: { port: "8080" }, workers: { count: 2 }, nested: { list: [1, "x"] } },
};

beforeAll(() => {
	dbo = installDb();
});

afterEach(() => {
	g.http = {};
	g.json = undefined;
	dbo.exec("DELETE FROM sys_config_audit");
	dbo.exec("DELETE FROM sys_user_role WHERE user_id > 1");
	dbo.exec("DELETE FROM users WHERE id > 1");
});

/** 不同用例用不同 uid：assertSuperAdmin 的进程内快照按 `${tenant}|${uid}` 缓存 10s */
function setupHandler(userId: number, role?: string) {
	dbo.prepare("INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (?, ?, 'x')").run(userId, `user${userId}`);
	if (role)
		dbo.prepare("INSERT INTO sys_user_role (user_id, role_name) VALUES (?, ?)").run(userId, role);
	g.http = { user: { id: userId }, tenantId: "default", query: {}, body: {} };
	g.json = {
		ok: vi.fn(),
		fail: vi.fn((status: number, msg: string, extra?: Record<string, unknown>) => {
			throw Object.assign(new Error(msg), { status, ...extra });
		}),
	};
	return g.json;
}

describe("recordConfigAudit：sys_config_audit 落表契约", () => {
	it("写入一行：patch_keys 序列化为 JSON 数组，doc_snapshot 全量保留，created_at 为 epoch 毫秒", async () => {
		await recordConfigAudit(ENTRY);
		const rows = dbo.prepare("SELECT * FROM sys_config_audit").all() as Array<Record<string, unknown>>;
		expect(rows).toHaveLength(1);
		const r = rows[0]!;
		expect(r.username).toBe("admin");
		expect(r.action).toBe("stage");
		expect(Number(r.generation)).toBe(1);
		expect(r.sha256_before).toBe(ENTRY.sha256Before);
		expect(r.sha256_after).toBe(ENTRY.sha256After);
		expect(JSON.parse(String(r.patch_keys))).toEqual(["vars", "workers"]);
		expect(JSON.parse(String(r.doc_snapshot))).toEqual(ENTRY.docSnapshot);
		expect(Number(r.created_at)).toBeGreaterThan(1_700_000_000_000);
	});

	it("未知 action → 400 拒绝且不落表", async () => {
		await expect(recordConfigAudit({ ...ENTRY, action: "delete" as never })).rejects.toMatchObject({ status: 400 });
		expect(dbo.prepare("SELECT COUNT(*) AS n FROM sys_config_audit").get()).toMatchObject({ n: 0 });
	});
});

describe("listConfigAudit：JSON 还原与分页", () => {
	it("id 倒序返回，patch_keys / doc_snapshot 还原为数组与对象；total 不受 100 行隐式上限截断", async () => {
		for (let i = 1; i <= 105; i++)
			await recordConfigAudit({ ...ENTRY, action: "reload", generation: i, patchKeys: [`k${i}`], docSnapshot: { gen: i } });

		const p1 = await listConfigAudit({ page: 1, size: 20 });
		expect(p1.total).toBe(105);
		expect(p1.rows).toHaveLength(20);
		expect(p1.rows[0]).toMatchObject({
			username: "admin",
			action: "reload",
			generation: 105,
			patch_keys: ["k105"],
			doc_snapshot: { gen: 105 },
		});

		const last = await listConfigAudit({ page: 6, size: 20 });
		expect(last.total).toBe(105);
		expect(last.rows).toHaveLength(5);
		expect(last.rows.at(-1)?.generation).toBe(1);
	});

	it("分页归一：page < 1 回落第 1 页，size 钳到上限 200", async () => {
		for (let i = 1; i <= 205; i++)
			await recordConfigAudit({ ...ENTRY, generation: i });
		const r = await listConfigAudit({ page: 0, size: 9999 });
		expect(r.total).toBe(205);
		expect(r.rows).toHaveLength(200);
	});
});

describe("/api/system/config-audit handler：superadmin 守卫", () => {
	it("superadmin POST 写入审计（username 取服务端账号），GET 返回流水", async () => {
		const json = setupHandler(1, "superadmin");
		g.http.body = { ...ENTRY, username: "spoofed" }; // 自报 username 须被忽略，防伪造归属
		await configAuditApi.post();
		expect(json.fail).not.toHaveBeenCalled();
		expect(json.ok).toHaveBeenCalledTimes(1);
		expect(dbo.prepare("SELECT username FROM sys_config_audit").get()).toMatchObject({ username: "admin" });

		g.http.query = { page: "1", size: "10" };
		await configAuditApi.get();
		expect(json.fail).not.toHaveBeenCalled();
		const payload = json.ok.mock.calls.at(-1)?.[0] as { rows: unknown[], total: number };
		expect(payload.total).toBe(1);
		expect(payload.rows).toHaveLength(1);
	});

	it("非 superadmin（含 admin 角色）POST/GET 一律 403，且不写表", async () => {
		const json = setupHandler(2, "admin");
		g.http.body = ENTRY;
		await expect(configAuditApi.post()).rejects.toMatchObject({ status: 403 });
		await expect(configAuditApi.get()).rejects.toMatchObject({ status: 403 });
		expect(json.ok).not.toHaveBeenCalled();
		expect(dbo.prepare("SELECT COUNT(*) AS n FROM sys_config_audit").get()).toMatchObject({ n: 0 });
	});

	it("匿名 POST 403；superadmin POST 非法 action 400", async () => {
		const anon = setupHandler(3);
		g.http.user = null;
		await expect(configAuditApi.post()).rejects.toMatchObject({ status: 403 });
		expect(anon.ok).not.toHaveBeenCalled();

		const json = setupHandler(4, "superadmin");
		for (const bad of [
			{ ...ENTRY, action: "bogus" },
			{ ...ENTRY, generation: -1 },
			{ ...ENTRY, generation: 1.5 },
			{ action: "stage", generation: 1 },
		]) {
			g.http.body = bad;
			await expect(configAuditApi.post()).rejects.toMatchObject({ status: 400 });
		}
		expect(json.fail).toHaveBeenCalledWith(400, expect.any(String));
	});
});
