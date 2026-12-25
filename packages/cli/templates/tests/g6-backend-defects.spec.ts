// 批 B 后端 G6 行为缺陷回归测试（settings/roles/org/bot/audit/XFF/CSV/schema 契约）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clientIpFromHeaders } from "../src/app/api/_platform/_shared/client-ip";
import { parseCsv, stringifyCsv } from "../src/app/api/_platform/_shared/csv";
import { importBindings, searchOboAudit } from "../src/app/api/_platform/_shared/service/domain/bot";
import { getMenuOverrides } from "../src/app/api/_platform/_shared/service/domain/menu-overrides";
import { addMember, createDepartment, deleteDepartment, listMembers, moveDepartment, updateMember } from "../src/app/api/_platform/_shared/service/domain/org";
import { createRole, deleteRole, listPermissions, updateBindings } from "../src/app/api/_platform/_shared/service/domain/roles";
import { listLoginMethods, listSettings, updateSetting } from "../src/app/api/_platform/_shared/service/domain/settings";
import { invalidateAllUsers } from "../src/app/api/_platform/_shared/service/infra/access";
import { auditDeny } from "../src/app/api/_platform/_shared/service/infra/audit";
import { clientIp as authClientIp } from "../src/app/api/auth/_shared/login-throttle";
import * as publishModule from "../src/app/api/publish/api";
import botExportApi from "../src/app/api/system/bot-binding/export/api";
import departmentsApi from "../src/app/api/system/departments/api";
import oboExportApi from "../src/app/api/system/obo-audit/export/api";
import settingsApi from "../src/app/api/system/settings/api";
import usersApi from "../src/app/api/system/users/api";
import { installDb } from "./fixture";

let dbo: ReturnType<typeof installDb>;

function seedUserRole(username: string, roleName: string): number {
	dbo.prepare("INSERT INTO users (username, password_hash) VALUES (?, 'x')").run(username);
	const uid = Number((dbo.prepare("SELECT id FROM users WHERE username = ?").get(username) as { id: number }).id);
	dbo.prepare("INSERT INTO sys_user_role (user_id, role_name) VALUES (?, ?)").run(uid, roleName);
	invalidateAllUsers();
	return uid;
}

function insertSetting(key: string, group: string, type: string, value: string, labelKey?: string | null) {
	dbo.prepare("INSERT INTO sys_setting (key, module, \"group\", type, value, secret, update_time, group_label_key) VALUES (?, 'framework', ?, ?, ?, 0, 0, ?)")
		.run(key, group, type, value, labelKey ?? null);
}

beforeEach(() => {
	dbo = installDb();
	invalidateAllUsers();
	vi.stubGlobal("http", { user: { id: 1 } });
	vi.stubGlobal("json", { ok: vi.fn(), fail: vi.fn() });
});

afterEach(() => {
	vi.unstubAllGlobals();
	invalidateAllUsers();
});

describe("设置项隔离：内部 JSON 行不外泄、不可直接改写", () => {
	it("菜单覆盖 json 行不出现在列表中且 updateSetting 拒绝 400 原值不变", async () => {
		const original = "{\"/wiki\":{\"order\":3}}";
		insertSetting("framework.menu_overrides", "general", "json", original);
		insertSetting("framework.site_title", "general", "string", "原站名");
		const groups = await listSettings();
		const allItems = groups.flatMap(g => g.items);
		expect(allItems.map(i => i.key)).not.toContain("framework.menu_overrides");
		expect(allItems.map(i => i.key)).toContain("framework.site_title");

		await expect(updateSetting(1, "framework.menu_overrides", "{\"x\":{}}")).rejects.toMatchObject({ status: 400 });
		const row = dbo.prepare("SELECT value FROM sys_setting WHERE key = 'framework.menu_overrides'").get() as { value: string };
		expect(row.value).toBe(original);
		expect(await getMenuOverrides()).toEqual({ "/wiki": { order: 3 } });
	});
});

describe("站点标题归一：入库前 trim 与登录发现一致", () => {
	it.each([
		["  我的站  ", "我的站"],
		["   ", ""],
		["", ""],
	])("写入 %j 后库值与 listLoginMethods 均为 %j", async (input, expected) => {
		insertSetting("framework.site_title", "general", "string", "旧站名");
		await updateSetting(1, "framework.site_title", input);
		expect((await listLoginMethods()).site_title).toBe(expected);
		expect(String((dbo.prepare("SELECT value FROM sys_setting WHERE key = 'framework.site_title'").get() as any).value)).toBe(expected);
	});
});

describe("设置组契约：首个非空组标题键与响应 schema 字段齐全", () => {
	it("组内首行 group_label_key 为空串或纯空白时取后续非空值", async () => {
		insertSetting("a.k", "g1", "string", "1", "");
		insertSetting("b.k", "g1", "string", "2", "   ");
		insertSetting("c.k", "g1", "string", "3", "mod:group.title");
		insertSetting("d.k", "g1", "string", "4", "mod:other.title");
		const g1 = (await listSettings()).find(g => g.group === "g1");
		expect(g1?.label_key).toBe("mod:group.title");
	});

	it("settings 响应 schema 的组 label_key 与条目 group_label_key 声明完整", () => {
		const groupSchema = (settingsApi.get.response as any).items;
		expect(groupSchema.required).toContain("label_key");
		expect(groupSchema.properties.label_key).toEqual({ type: ["string", "null"] });
		const itemSchema = groupSchema.properties.items.items;
		expect(itemSchema.required).toContain("group_label_key");
		expect(itemSchema.properties.group_label_key).toEqual({ type: ["string", "null"] });
	});

	it("排序号与用户名 schema 描述与实现对齐（值越大越靠前、租户内唯一）", () => {
		const orderDesc = (departmentsApi.post.schema as any).body.properties.orderNo.description;
		expect(orderDesc).toContain("越大越靠前");
		expect(orderDesc).not.toContain("越小越靠前");
		const userDesc = (usersApi.post.schema as any).body.properties.username.description;
		expect(userDesc).toContain("租户内唯一");
		expect(userDesc).not.toContain("全局唯一");
	});
});

describe("角色写门禁：自定义角色仅超管可写、内置角色原契约不变", () => {
	beforeEach(() => {
		dbo.prepare("INSERT INTO sys_role (name, module, builtin) VALUES ('custom.t1', 'custom', 0)").run();
		dbo.prepare("INSERT INTO sys_role (name, module, builtin) VALUES ('editor', 'framework', 1)").run();
		dbo.prepare("INSERT INTO sys_permission (code, module, deprecated) VALUES ('wiki.doc.create', 'wiki', 0)").run();
	});

	it("仅 admin 角色的用户建/改绑定/删自定义角色均 403 且库不变", async () => {
		const adminUid = seedUserRole("u_admin_tenant", "admin");
		vi.stubGlobal("http", { user: { id: adminUid } });
		await expect(createRole({ name: "custom.nope", title: "x" })).rejects.toMatchObject({ status: 403 });
		await expect(updateBindings("custom.t1", ["wiki.doc.create"])).rejects.toMatchObject({ status: 403 });
		await expect(deleteRole("custom.t1")).rejects.toMatchObject({ status: 403 });
		expect(dbo.prepare("SELECT COUNT(*) c FROM sys_role WHERE name LIKE 'custom.%'").get()).toMatchObject({ c: 1 });
		expect(dbo.prepare("SELECT COUNT(*) c FROM sys_role_permission").get()).toMatchObject({ c: 0 });
	});

	it("superadmin 建/改绑定/删自定义角色全链路放行", async () => {
		const suUid = seedUserRole("u_su_role", "superadmin");
		vi.stubGlobal("http", { user: { id: suUid } });
		await createRole({ name: "custom.ok", title: "ok", permissions: ["wiki.doc.create"] });
		await updateBindings("custom.ok", []);
		await deleteRole("custom.ok");
		expect(dbo.prepare("SELECT * FROM sys_role WHERE name = 'custom.ok'").get()).toBeUndefined();
	});

	it("admin 操作内置角色仍按 AC1-19 内置硬拒契约（builtin 文案）而非超管门禁文案", async () => {
		const adminUid = seedUserRole("u_admin_builtin", "admin");
		vi.stubGlobal("http", { user: { id: adminUid } });
		await expect(updateBindings("editor", ["wiki.doc.create"])).rejects.toMatchObject({ status: 403, message: "builtin role is managed by framework" });
		await expect(deleteRole("editor")).rejects.toMatchObject({ status: 403, message: "builtin role is managed by framework" });
	});

	it("超管一次性绑定 105 个权限点与 listPermissions 均不被默认 100 截断", async () => {
		const codes = Array.from({ length: 105 }, (_, i) => `p.mod${String(i).padStart(3, "0")}`);
		for (const code of codes)
			dbo.prepare("INSERT INTO sys_permission (code, module, deprecated) VALUES (?, 'p', 0)").run(code);
		const listed = (await listPermissions()).map(p => p.code);
		expect(codes.every(c => listed.includes(c))).toBe(true);
		const suUid = seedUserRole("u_su_perm", "superadmin");
		vi.stubGlobal("http", { user: { id: suUid } });
		await createRole({ name: "custom.permall", title: "全量", permissions: codes });
		expect(Number((dbo.prepare("SELECT COUNT(*) c FROM sys_role_permission WHERE role_name = 'custom.permall'").get() as any).c)).toBe(105);
	});
});

describe("成员属性更新：isMain false 真实落库并与审计一致", () => {
	const deps = { now: () => 1_700_000_000 };

	it("成员先设 isMain true 再传 false 时主标记归 0、列表回读 false 且审计记 false", async () => {
		const d1 = await createDepartment({ name: "一部" }, deps);
		const uid = seedUserRole("u_ismain", "viewer");
		await addMember(d1, uid, { isMain: true }, deps);
		await updateMember(d1, uid, { isMain: false, isLeader: false, orderNo: 0 }, deps);
		const raw = dbo.prepare("SELECT is_main FROM sys_dept_member WHERE dept_id = ? AND user_id = ?").get(d1, uid) as { is_main: number };
		expect(Number(raw.is_main)).toBe(0);
		expect((await listMembers(d1))[0]?.isMain).toBe(false);
		const log = dbo.prepare("SELECT detail FROM sys_oplog WHERE action = 'org.member.update' ORDER BY id DESC LIMIT 1").get() as { detail: string };
		expect(JSON.parse(log.detail)).toMatchObject({ deptId: d1, isMain: false, isLeader: false, orderNo: 0 });
	});
});

describe("部门移动：目标父部门不存在或已软删返回 404 且不写库不记审计", () => {
	const deps = { now: () => 1_700_000_000 };

	it("移动到不存在父 id 返回 404，父指针不变且无移动审计", async () => {
		const a = await createDepartment({ name: "甲" }, deps);
		await expect(moveDepartment(a, 999999, deps)).rejects.toMatchObject({ status: 404 });
		expect(Number((dbo.prepare("SELECT parent_id FROM sys_department WHERE id = ?").get(a) as any).parent_id ?? -1)).toBe(-1);
		expect(dbo.prepare("SELECT COUNT(*) c FROM sys_oplog WHERE action = 'org.department.move'").get()).toMatchObject({ c: 0 });
	});

	it("移动到已删除（硬删行不存在）父部门返回 404，父指针不变且无移动审计", async () => {
		const p = await createDepartment({ name: "待删父" }, deps);
		await deleteDepartment(p);
		const a = await createDepartment({ name: "子", parentId: null }, deps);
		await expect(moveDepartment(a, p, deps)).rejects.toMatchObject({ status: 404 });
		expect((dbo.prepare("SELECT parent_id FROM sys_department WHERE id = ?").get(a) as any).parent_id).toBeNull();
		expect(dbo.prepare("SELECT COUNT(*) c FROM sys_oplog WHERE action = 'org.department.move'").get()).toMatchObject({ c: 0 });
	});
});

describe("登录与发布限速 IP：统一取最右段且轮换伪造左段共享同一限速桶", () => {
	function publishClientIp(): string {
		return (publishModule as unknown as { clientIp: () => string }).clientIp();
	}

	it("auth 与 publish 提取口径一致：最右非空段、X-Real-Ip 大小写、unknown 兜底", async () => {
		for (const headers of [
			{ "X-Forwarded-For": "1.2.3.4, 10.0.0.1" },
			{ "x-forwarded-for": "5.5.5.5, 10.0.0.1, " },
			{ "X-Real-Ip": "198.51.100.7" },
			{},
		]) {
			vi.stubGlobal("http", { user: { id: 1 }, headers });
			const a = await authClientIp();
			const p = publishClientIp();
			expect(a).toBe(p);
			expect(a).toBe(clientIpFromHeaders(headers));
		}
	});

	it("同一最右代理段轮换左段连续失败 30 次后命中同一 IP 限速 429", async () => {
		const { guardLoginThrottle } = await import("../src/app/api/auth/_shared/login-throttle");
		for (let i = 0; i < 30; i++) {
			vi.stubGlobal("http", { user: { id: 1 }, headers: { "x-forwarded-for": `203.0.113.${i}, 10.0.0.1` } });
			const ip = await authClientIp();
			expect(ip).toBe("10.0.0.1");
			await guardLoginThrottle(ip, `user${i}`);
		}
		vi.stubGlobal("http", { user: { id: 1 }, headers: { "x-forwarded-for": "99.99.99.99, 10.0.0.1" } });
		const lastIp = await authClientIp();
		await expect(guardLoginThrottle(lastIp, "user31")).rejects.toMatchObject({ status: 429 });
	});
});

describe("绑定导入导出：特殊字符回导与原始物理行号", () => {
	it("含逗号/引号/换行字段经导出格式生成后由 importBindings 原值回导成功", async () => {
		const csv = stringifyCsv([["provider", "external_sub", "user_id"], ["wecom", "a,b\"c\nd", "42"]]);
		const r = await importBindings(csv, "admin");
		expect(r).toEqual({ imported: 1, skipped: [], total: 1 });
		const row = dbo.prepare("SELECT external_sub, user_id FROM oj_bot_binding WHERE provider = 'wecom'").get() as any;
		expect(String(row.external_sub)).toBe("a,b\"c\nd");
		expect(String(row.user_id)).toBe("42");
	});

	it("空行后坏行报原始物理行号 line 3、后续有效行入库且带 BOM 表头通过", async () => {
		const csv = "\uFEFFprovider,external_sub,user_id\r\n\r\nonly-one\r\nwecom,sub-ok,u-9\r\n";
		const r = await importBindings(csv, "admin");
		expect(r.imported).toBe(1);
		expect(r.skipped).toEqual(["line 3"]);
		expect(r.total).toBe(2);
		expect(dbo.prepare("SELECT external_sub FROM oj_bot_binding").all()).toEqual([{ external_sub: "sub-ok" }]);
	});

	it("字段内含换行导致后续坏行起始物理行号顺延准确", async () => {
		const csv = "provider,external_sub,user_id\nwecom,\"multi\nline\",u1\nbad\nwecom,ok,u2\n";
		const r = await importBindings(csv, "admin");
		expect(r).toEqual({ imported: 2, skipped: ["line 4"], total: 3 });
	});

	it("绑定与审计两个导出端点输出 RFC4180 CRLF 且可被 parseCsv 原样解析", async () => {
		const suUid = seedUserRole("u_su_export", "superadmin");
		vi.stubGlobal("http", { user: { id: suUid } });
		const sub = "ext, \"q\"\nnext";
		dbo.prepare("INSERT INTO oj_bot_binding (provider, external_sub, user_id, last_used_at, created_by, created_at, tenant_id) VALUES ('wecom', ?, '77', 0, 'su', 1, 'default')").run(sub);
		dbo.prepare("INSERT INTO oj_obo_audit (id, svc, provider, external_sub, user_id, ok, reason, ts, tenant_id) VALUES (7, 'svc-a', 'wecom', ?, '77', 0, ?, 123, 'default')").run(sub, "拒因, \"引号\"\n第二行");

		const chunks: string[] = [];
		vi.stubGlobal("json", {
			stream: () => ({ write: (s: string) => chunks.push(s), end: () => {} }),
			fail: (status: number, msg: string) => { throw new Error(`fail ${status}: ${msg}`); },
		});
		await botExportApi.get();
		const bText = chunks.join("");
		expect(bText).toContain("\r\n");
		expect(parseCsv(bText).map(r => r.fields)).toEqual([
			["provider", "external_sub", "user_id"],
			["wecom", sub, "77"],
		]);

		chunks.length = 0;
		await oboExportApi.get();
		const aRecords = parseCsv(chunks.join(""));
		expect(aRecords[0]!.fields).toEqual(["id", "svc", "provider", "external_sub", "user_id", "ok", "reason", "ts"]);
		expect(aRecords[1]!.fields).toEqual(["7", "svc-a", "wecom", sub, "77", "0", "拒因, \"引号\"\n第二行", "123"]);
	});
});

describe("换签审计筛选：svc 过滤按包含语义转义通配符", () => {
	it.each([
		["foo_bar", "foo_bar", "fooXbar"],
		["100%", "100%", "1000"],
	])("svc 输入 %j 只命中含字面该串的记录而不把通配符当模糊符", async (input, hit, miss) => {
		for (const svc of [hit, miss]) {
			dbo.prepare("INSERT INTO oj_obo_audit (svc, provider, external_sub, user_id, ok, reason, ts, tenant_id) VALUES (?, 'wecom', 's', '1', 1, '', 1, 'default')").run(svc);
		}
		const r = await searchOboAudit({ svc: input, ok: "", pageSize: 50, current: 1 });
		expect(r.total).toBe(1);
		expect(r.list.map(x => x.svc)).toEqual([hit]);
	});
});

describe("拒绝审计聚合：脏 detail 兜底覆盖规范化不丢更新", () => {
	function seedDenyRow(detail: string, code = "wiki.page.delete") {
		dbo.prepare("INSERT INTO sys_oplog (create_time, user_id, username, action, module, target, detail, level) VALUES (?, 1, 'admin', 'auth.deny', 'wiki', ?, ?, 4)")
			.run(Date.now(), code, detail);
	}

	function storedDenyDetails(code = "wiki.page.delete"): Array<Record<string, unknown>> {
		const rows = dbo.prepare("SELECT detail FROM sys_oplog WHERE action = 'auth.deny' AND target = ? ORDER BY id").all(code) as Array<{ detail: string }>;
		return rows.map(r => JSON.parse(r.detail));
	}

	it.each([
		["{broken-json"],
		["{}"],
		["{\"count\":null}"],
		["{\"count\":\"abc\"}"],
		["null"],
		["[]"],
	])("锚点行 detail 为 %s 时下一次 auditDeny 仍覆盖为有限正数计数且不新增行", async (dirty) => {
		seedDenyRow(dirty);
		auditDeny("wiki.page.delete");
		await vi.waitFor(() => {
			const details = storedDenyDetails();
			if (details.length !== 1 || details[0]!.count !== 1)
				throw new Error(`still dirty: ${JSON.stringify(details)}`);
		}, { timeout: 1500 });
		expect(storedDenyDetails()).toEqual([{ code: "wiki.page.delete", count: 1 }]);
	});

	it("合法数值 count=4 正常累加为 5", async () => {
		seedDenyRow("{\"code\":\"wiki.page.delete\",\"count\":4}");
		auditDeny("wiki.page.delete");
		await vi.waitFor(() => {
			if (storedDenyDetails()[0]?.count !== 5)
				throw new Error("not yet");
		}, { timeout: 1500 });
		expect(storedDenyDetails()).toEqual([{ code: "wiki.page.delete", count: 5 }]);
	});
});
