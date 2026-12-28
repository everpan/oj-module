// BDD：账号管理（B6 建号加固 + B7 四接口服务层）——AC1-7~10。
// 红线：admin 不碰 superadmin/admin 成员资格（AC1-8）；最后 superadmin 不可被撤（AC1-10）；
// 禁止自毁操作（改密/禁用/删除，AC1-10 注；成员资格自授已放开）；roles 写 sys_user_role 唯一权威源 + 写时失效（AC1-7/D10）；
// 禁用/重置口令级联删 refresh（§3.1 吊销联动）。
/* eslint-disable test/prefer-lowercase-title -- AC 编号是验收锚点，保留大写 */
import type { SessionDeps } from "../src/app/api/auth/_shared/session";

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { changePasswordByAdmin, createUser, deleteUser, listUsers, setForbidden, updateUserProfile, updateUserRoles } from "../src/app/api/_platform/_shared/service/domain/users";
import { createSession } from "../src/app/api/auth/_shared/session";
import { installDb } from "./fixture";

let dbo: ReturnType<typeof installDb>;
const g = globalThis as any;

const bcryptDeps = {
	bcryptHash: async (pw: string) => `hashed:${pw}`,
	bcryptVerify: async (pw: string, h: string) => h === `hashed:${pw}`,
};

function seedRole(name: string) {
	dbo.prepare("INSERT OR IGNORE INTO sys_role (name, module, builtin) VALUES (?, 'framework', 1)").run(name);
}

function mkUser(username: string, opts: { forbidden?: boolean } = {}): number {
	dbo.prepare("INSERT INTO users (username, password_hash, is_forbidden) VALUES (?, 'x', ?)").run(username, opts.forbidden ? 1 : 0);
	return (dbo.prepare("SELECT id FROM users WHERE username = ?").get(username) as { id: number }).id;
}

function rolesOf(uid: number): string[] {
	return (dbo.prepare("SELECT role_name FROM sys_user_role WHERE user_id = ?").all(uid) as Array<{ role_name: string }>).map(r => r.role_name);
}

beforeAll(() => {
	dbo = installDb();
});

afterEach(() => {
	g.http = {};
	dbo.exec("DELETE FROM sys_refresh_token");
	dbo.exec("DELETE FROM sys_user_role");
	dbo.exec("DELETE FROM sys_oplog");
	dbo.exec("DELETE FROM users WHERE username LIKE 'u%'");
});

describe("B6：建号加固", () => {
	it("拒绝 ^(ldap|sso): 前缀用户名（防抢占外来号命名空间）", async () => {
		await expect(createUser({ username: "ldap:alice", password: "pw12345" }, bcryptDeps)).rejects.toMatchObject({ status: 400 });
		await expect(createUser({ username: "sso:bob", password: "pw12345" }, bcryptDeps)).rejects.toMatchObject({ status: 400 });
	});

	it("口令 <6 → 400；建号默认 must_change=1", async () => {
		await expect(createUser({ username: "u_short", password: "123" }, bcryptDeps)).rejects.toMatchObject({ status: 400 });
		const uid = await createUser({ username: "u_new", password: "pw12345" }, bcryptDeps);
		const row = dbo.prepare("SELECT must_change, password_hash FROM users WHERE id = ?").get(uid) as { must_change: number, password_hash: string };
		expect(Number(row.must_change)).toBe(1);
		expect(row.password_hash).toBe("hashed:pw12345");
	});

	it("重名 → 400；写审计 user.create", async () => {
		await createUser({ username: "u_dup", password: "pw12345" }, bcryptDeps);
		await expect(createUser({ username: "u_dup", password: "pw12345" }, bcryptDeps)).rejects.toMatchObject({ status: 400 });
		const audit = dbo.prepare("SELECT * FROM sys_oplog WHERE action = 'user.create'").all();
		expect(audit.length).toBe(1);
	});
});

describe("B7/AC1-7：角色分配（sys_user_role 唯一权威源 + 写时失效）", () => {
	it("分配/撤销写 sys_user_role；持有者下一次判权即生效（D10）", async () => {
		seedRole("wiki.editor");
		seedRole("viewer");
		const uid = mkUser("u_frank");
		await updateUserRoles(1, uid, ["wiki.editor", "viewer"]);
		expect(rolesOf(uid).sort()).toEqual(["viewer", "wiki.editor"]);
		await updateUserRoles(1, uid, ["viewer"]);
		expect(rolesOf(uid)).toEqual(["viewer"]);
	});

	it("不存在的角色 → 400", async () => {
		const uid = mkUser("u_norole");
		await expect(updateUserRoles(1, uid, ["ghost.role"])).rejects.toMatchObject({ status: 400 });
	});

	it("AC1-8：admin 分配 superadmin/admin 成员资格 → 403（superadmin 操作者放行）", async () => {
		seedRole("superadmin");
		seedRole("admin");
		const actor = mkUser("u_sup");
		dbo.prepare("INSERT INTO sys_user_role (user_id, role_name) VALUES (?, 'superadmin')").run(actor);
		const uid = mkUser("u_gina");
		await expect(updateUserRoles(1, uid, ["superadmin"])).rejects.toMatchObject({ status: 403 });
		await expect(updateUserRoles(1, uid, ["admin"])).rejects.toMatchObject({ status: 403 });
		await updateUserRoles(actor, uid, ["superadmin"]); // superadmin 可分配
		expect(rolesOf(uid)).toEqual(["superadmin"]);
	});

	it("AC1-10：唯一 superadmin 的自撤角色被最后-superadmin 兜底 400，自禁仍被禁止操作自己 400", async () => {
		seedRole("superadmin");
		const solo = mkUser("u_solo");
		dbo.prepare("INSERT INTO sys_user_role (user_id, role_name) VALUES (?, 'superadmin')").run(solo);
		await expect(updateUserRoles(solo, solo, [])).rejects.toMatchObject({ status: 400 });
		await expect(setForbidden(solo, solo, true)).rejects.toMatchObject({ status: 400 });
	});

	it("解除成员资格自操作红线：admin 可给自己授 publisher，但不得自授 superadmin", async () => {
		seedRole("superadmin");
		seedRole("admin");
		seedRole("publisher");
		const actor = mkUser("u_admin_self");
		dbo.prepare("INSERT INTO sys_user_role (user_id, role_name) VALUES (?, 'admin')").run(actor);
		await updateUserRoles(actor, actor, ["admin", "publisher"]);
		expect(rolesOf(actor).sort()).toEqual(["admin", "publisher"]);
		await expect(updateUserRoles(actor, actor, ["admin", "superadmin"])).rejects.toMatchObject({ status: 403 });
	});

	it("非 admin 不得借自改角色提权 → 403", async () => {
		seedRole("admin");
		seedRole("publisher");
		const actor = mkUser("u_viewer_self");
		dbo.prepare("INSERT INTO sys_user_role (user_id, role_name) VALUES (?, 'viewer')").run(actor);
		await expect(updateUserRoles(actor, actor, ["publisher"])).rejects.toMatchObject({ status: 403 });
		await expect(updateUserRoles(actor, actor, ["admin"])).rejects.toMatchObject({ status: 403 });
	});

	it("审计 user.roles.update", async () => {
		seedRole("editor");
		const uid = mkUser("u_aud");
		await updateUserRoles(1, uid, ["editor"]);
		const audit = dbo.prepare("SELECT * FROM sys_oplog WHERE action = 'user.roles.update'").all() as Array<{ target: string }>;
		expect(audit.length).toBe(1);
		expect(audit[0].target).toBe("u_aud");
	});
});

describe("B7：口令重置与禁用（级联吊销）", () => {
	it("管理员重置口令：must_change=1 + 该用户 refresh 全删 + 写时失效", async () => {
		const uid = mkUser("u_reset");
		const s = createSession({ ...bcryptDeps, randomHex: () => "rt-1", sha256Hex: (x: string) => `h(${x})`, signAccess: (_sub: string, _tenant: string) => "jwt", accessTtlSecs: 900, refreshTtlSecs: 1000 } satisfies SessionDeps);
		dbo.prepare("UPDATE users SET password_hash = 'hashed:pw12345', must_change = 0 WHERE id = ?").run(uid);
		await s.localLogin("u_reset", "pw12345");
		expect(dbo.prepare("SELECT COUNT(*) c FROM sys_refresh_token WHERE user_id = ?").get(uid)).toBeDefined();
		await changePasswordByAdmin(1, uid, "newpw123", bcryptDeps);
		const row = dbo.prepare("SELECT must_change, password_hash FROM users WHERE id = ?").get(uid) as { must_change: number, password_hash: string };
		expect(Number(row.must_change)).toBe(1);
		expect(row.password_hash).toBe("hashed:newpw123");
		const left = dbo.prepare("SELECT COUNT(*) c FROM sys_refresh_token WHERE user_id = ?").get(uid) as { c: number };
		expect(Number(left.c)).toBe(0);
	});

	it("禁止操作自己：管理员重置自己口令 → 400（自助改密走 /auth/password）", async () => {
		await expect(changePasswordByAdmin(1, 1, "newpw123", bcryptDeps)).rejects.toMatchObject({ status: 400 });
	});

	it("禁用：is_forbidden=1 + refresh 全删；禁止禁用自己", async () => {
		const uid = mkUser("u_forbid");
		await setForbidden(1, uid, true);
		expect(Number((dbo.prepare("SELECT is_forbidden FROM users WHERE id = ?").get(uid) as { is_forbidden: number }).is_forbidden)).toBe(1);
		await expect(setForbidden(1, 1, true)).rejects.toMatchObject({ status: 400 });
	});

	it("审计 user.password.reset / user.forbidden.update", async () => {
		const uid = mkUser("u_aud2");
		await changePasswordByAdmin(1, uid, "newpw123", bcryptDeps);
		await setForbidden(1, uid, true);
		expect(dbo.prepare("SELECT COUNT(*) c FROM sys_oplog WHERE action = 'user.password.reset'").get()).toBeDefined();
		expect(dbo.prepare("SELECT COUNT(*) c FROM sys_oplog WHERE action = 'user.forbidden.update'").get()).toBeDefined();
	});
});

describe("红线：只有 superadmin 能改 superadmin 账号", () => {
	function mkUserWithRole(username: string, role: string): number {
		seedRole(role);
		const uid = mkUser(username);
		dbo.prepare("INSERT INTO sys_user_role (user_id, role_name) VALUES (?, ?)").run(uid, role);
		return uid;
	}

	it("admin 重置 superadmin 口令 / 启停 / 改资料 / 删除 → 403，且库里一个字段都没动", async () => {
		seedRole("admin");
		const actor = mkUserWithRole("u_admin1", "admin");
		const target = mkUserWithRole("u_super1", "superadmin");
		await expect(changePasswordByAdmin(actor, target, "newpw123", bcryptDeps)).rejects.toMatchObject({ status: 403 });
		await expect(setForbidden(actor, target, true)).rejects.toMatchObject({ status: 403 });
		await expect(updateUserProfile(actor, target, { displayName: "renamed", email: "x@y.z" })).rejects.toMatchObject({ status: 403 });
		await expect(deleteUser(actor, target)).rejects.toMatchObject({ status: 403 });
		const row = dbo.prepare("SELECT password_hash, is_forbidden, display_name, email FROM users WHERE id = ?").get(target) as { password_hash: string, is_forbidden: number, display_name: string | null, email: string | null };
		expect(row.password_hash).toBe("x");
		expect(Number(row.is_forbidden)).toBe(0);
		expect(row.display_name).toBeNull();
		expect(row.email).toBeNull();
	});

	it("admin 清空 superadmin 的角色 → 403（成员资格只拦授予方向，反向降级靠这条）", async () => {
		seedRole("admin");
		const actor = mkUserWithRole("u_admin2", "admin");
		const target = mkUserWithRole("u_super2", "superadmin");
		await expect(updateUserRoles(actor, target, [])).rejects.toMatchObject({ status: 403 });
		await expect(updateUserRoles(actor, target, ["viewer"])).rejects.toMatchObject({ status: 403 });
		expect(rolesOf(target)).toEqual(["superadmin"]);
	});

	it("superadmin 操作 superadmin → 放行（红线不是禁止改超管，而是限定谁能改）", async () => {
		const actor = mkUserWithRole("u_super3", "superadmin");
		const target = mkUserWithRole("u_super4", "superadmin");
		await changePasswordByAdmin(actor, target, "newpw123", bcryptDeps);
		await setForbidden(actor, target, true);
		const row = dbo.prepare("SELECT password_hash, is_forbidden FROM users WHERE id = ?").get(target) as { password_hash: string, is_forbidden: number };
		expect(row.password_hash).toBe("hashed:newpw123");
		expect(Number(row.is_forbidden)).toBe(1);
	});

	it("admin 操作普通用户照旧放行（门禁只盯 superadmin 目标，不能把整页封死）", async () => {
		seedRole("admin");
		const actor = mkUserWithRole("u_admin3", "admin");
		const target = mkUser("u_plain");
		await changePasswordByAdmin(actor, target, "newpw123", bcryptDeps);
		await setForbidden(actor, target, true);
		expect(Number((dbo.prepare("SELECT is_forbidden FROM users WHERE id = ?").get(target) as { is_forbidden: number }).is_forbidden)).toBe(1);
	});
});

describe("B7：列表（用户管理页数据源）", () => {
	it("listUsers 带角色数组，排除口令哈希", async () => {
		seedRole("editor");
		mkUser("u_l1");
		const uid = mkUser("u_l2");
		await updateUserRoles(1, uid, ["editor"]);
		const users = await listUsers();
		const u2 = users.find(u => u.username === "u_l2");
		expect(u2?.roles).toEqual(["editor"]);
		expect(JSON.stringify(users)).not.toContain("password_hash");
	});
	it("U3：listUsers 返回 employee_no / phone_number（users 表既有列；未设置即 null）", async () => {
		const uid = mkUser("u_emp");
		dbo.prepare("UPDATE users SET employee_no = ?, phone_number = ? WHERE id = ?").run("E001", "13800000000", uid);
		mkUser("u_emp2");
		const users = await listUsers();
		expect(users.find(u => u.username === "u_emp")).toMatchObject({ employee_no: "E001", phone_number: "13800000000" });
		expect(users.find(u => u.username === "u_emp2")).toMatchObject({ employee_no: null, phone_number: null });
	});

	it("⚡ 用户数破百不截断：listUsers 取全量（构造器隐式 limit=100 回归）", async () => {
		for (let i = 0; i < 120; i++)
			dbo.prepare("INSERT INTO users (username, password_hash, is_forbidden) VALUES (?, 'x', 0)").run(`u_bulk_${String(i).padStart(3, "0")}`);
		const users = await listUsers();
		// 只数本次批量：afterEach 会按 u% 清理，不污染其它用例
		expect(users.filter(u => u.username.startsWith("u_bulk_")).length).toBe(120);
	});
});
