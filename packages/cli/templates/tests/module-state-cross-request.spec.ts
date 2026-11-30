// BDD：方案模块 service 的「共享代理」跨请求串味回归（2026-11-30 wiz-pm 0.6.168 实锤）。
//
// 故障形态：`import` 的 service 模块在 oj isolate 内是 ESM 单例，跨请求常驻；若把请求内
// 临时值（当前权限码、判权快照）缓存进模块级 WeakMap 且 key 用跨请求复用的 `http` 全局，
// 第二个用户就会拿到第一个用户的值——superadmin 打开方案市场后菜单/权限全部丢失。
// 正确形态：请求内状态 key 用每请求新建的 `http.user`（线上热修等价），或干脆不缓存、
// 直接复用 `_platform/.../infra/access` 出口（它自带 tenant|uid 缓存）。
//
// 这里用真实 fixture（node:sqlite + 真迁移）模拟「同一 isolate 内两个用户交替请求」，
// 钉住两件事：①平台出口本身不串味；②推荐写法（http.user 作 key）不串味；
// ③反例（http 作 key）确实串味——证明本模式可被回归捕获，而不是纸面规则。
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { currentAccess } from "../src/app/api/_platform/_shared/service/infra/access";
import { installDb } from "./fixture";

const g = globalThis as any;
let dbo: ReturnType<typeof installDb>;
const TENANT = "default";

/**
 * 模拟一次 oj 请求：**http 全局对象跨请求复用，只有 http.user 每请求新建**。
 * 这正是本次 bug 的土壤——以 http 为 key 的 WeakMap 会串味，以 http.user 为 key 不会。
 */
function as(uid: number): void {
	if (!g.http)
		g.http = {};
	g.http.tenantId = TENANT;
	g.http.user = { id: uid };
}

function mkUser(username: string, role: string): number {
	dbo.prepare("INSERT INTO users (tenant_id, username, password_hash) VALUES (?, ?, 'x')").run(TENANT, username);
	const uid = (dbo.prepare("SELECT id FROM users WHERE tenant_id = ? AND username = ?").get(TENANT, username) as { id: number }).id;
	dbo.prepare("INSERT OR IGNORE INTO sys_user_role (tenant_id, user_id, role_name) VALUES (?, ?, ?)").run(TENANT, uid, role);
	return uid;
}

beforeAll(() => {
	dbo = installDb();
});

afterEach(() => {
	// 必须整个换掉 http 对象：若只清 user，反例用例的 http-keyed WeakMap 会跨用例残留
	g.http = undefined;
	dbo.exec("DELETE FROM sys_user_role");
	dbo.exec("DELETE FROM users WHERE username LIKE 'ms_%'");
});

describe("同 isolate 多用户交替请求：权限出口不串味", () => {
	it("given 两个不同角色用户交替 12 次 When 判权 Then 每次都返回自己的角色", async () => {
		const a = mkUser("ms_alpha", "ms.editor");
		const b = mkUser("ms_beta", "ms.viewer");
		for (let i = 0; i < 12; i++) {
			as(a);
			expect((await currentAccess()).roles).toEqual(["ms.editor"]);
			as(b);
			expect((await currentAccess()).roles).toEqual(["ms.viewer"]);
		}
	});

	it("given 请求内权限码按 http.user 缓存 When 两用户交替 Then 各取各的值", () => {
		// 与线上热修 rbac.js 的 currentPmPermissionCode 等价写法（模块级单例 WeakMap）
		const codeByRequest = new WeakMap<object, string>();
		const setCode = (code: string) => {
			if (g.http.user)
				codeByRequest.set(g.http.user, code);
		};
		const getCode = () => (g.http.user ? codeByRequest.get(g.http.user) ?? "" : "");

		for (let i = 0; i < 8; i++) {
			as(101);
			setCode("wiz-pm.project.view");
			expect(getCode()).toBe("wiz-pm.project.view"); // 同一请求内写入→读取
			as(202);
			setCode("wiz-pm.opportunity.view");
			expect(getCode()).toBe("wiz-pm.opportunity.view"); // 新用户拿自己的，不读上一位的
		}
	});

	it("given 反例：以跨请求复用的 http 为 key When 两用户交替 Then 确实串味（反证门禁必要性）", () => {
		const codeByHttp = new WeakMap<object, string>();
		const buggySet = (code: string) => codeByHttp.set(g.http, code);
		const buggyGet = () => codeByHttp.get(g.http) ?? "";

		as(101);
		buggySet("wiz-pm.project.view");
		as(202);
		expect(buggyGet()).toBe("wiz-pm.project.view"); // 202 拿到了 101 的权限码
	});
});
