import { beforeEach, describe, expect, it, vi } from "vitest";

import { fetchLogin } from "#src/api/user";
import { loginErrorText } from "#src/utils/login-error";

/**
 * UC-1（docs/prd/202612091640-login-ux-menu-mgmt-publisher.md）：
 * 登录失败按类别映射人话文案，不再透传 ky HTTPError 原文；
 * fetchLogin 自管错误（throwHttpErrors:false + silentError），抛错带 status。
 */

// 本仓 happy-dom 的 localStorage 不可用（auth-login-failure.test.ts 同款垫法）
const mem = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = {
	getItem: (k: string) => mem.get(k) ?? null,
	setItem: (k: string, v: string) => void mem.set(k, String(v)),
	removeItem: (k: string) => void mem.delete(k),
	clear: () => mem.clear(),
	key: () => null,
	get length() { return mem.size; },
};

const post = vi.fn();
vi.mock("#src/utils/request", () => ({ request: { post: (...args: unknown[]) => post(...args) } }));

/** UC-1 数据表：失败类别 → 文案键 */
const CASES: Array<{ name: string, error: () => unknown, key: string }> = [
	{ name: "401 凭证错误", error: () => Object.assign(new Error("invalid credentials"), { status: 401 }), key: "authority.loginErrorCredentials" },
	{ name: "429 限流", error: () => Object.assign(new Error("too many attempts"), { status: 429 }), key: "authority.loginErrorThrottle" },
	{ name: "其他 HTTP 状态", error: () => Object.assign(new Error("HTTP 502"), { status: 502 }), key: "authority.loginErrorGeneric" },
	{ name: "网络失败（无 status）", error: () => new TypeError("fetch failed"), key: "authority.loginErrorNetwork" },
];

describe("loginErrorText（UC-1 数据表）", () => {
	for (const c of CASES) {
		it(`${c.name} → ${c.key}`, () => {
			// i18n 未初始化时 t() 回退返回 key 本身——这里断言键选择正确
			expect(loginErrorText(c.error())).toBe(c.key);
		});
	}

	it("zh-CN/en-US 文案键齐备（防手滑漏译）", async () => {
		const zh = await import("#src/locales/zh-CN/authority.json");
		const en = await import("#src/locales/en-US/authority.json");
		for (const c of CASES) {
			const leaf = c.key.split(".")[1]!;
			expect((zh.default as unknown as Record<string, string>)[leaf], `zh-CN 缺 ${leaf}`).toBeTruthy();
			expect((en.default as unknown as Record<string, string>)[leaf], `en-US 缺 ${leaf}`).toBeTruthy();
		}
	});
});

describe("fetchLogin 自管错误（不再抛 ky HTTPError 原文）", () => {
	beforeEach(() => {
		post.mockReset();
	});

	it("401 信封 → 拒绝且带 status=401，silentError+throwHttpErrors:false", async () => {
		post.mockResolvedValue({
			ok: false,
			status: 401,
			json: async () => ({ code: 401, msg: "invalid credentials", data: null }),
		});

		const err = await fetchLogin({ username: "admin", password: "wrong" }).catch((e: unknown) => e);
		expect((err as Error & { status?: number }).status).toBe(401);
		expect((err as Error).message).not.toMatch(/Request failed with status code/);

		const [path, options] = post.mock.calls[0] as unknown as [string, Record<string, unknown>];
		expect(path).toBe("auth/login");
		expect(options.throwHttpErrors).toBe(false);
		expect(options.silentError).toBe(true);
	});

	it("200 信封 → 正常映射 { token, refreshToken }", async () => {
		post.mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ code: 0, data: { access_token: "t1", refresh_token: "r1" } }),
		});

		await expect(fetchLogin({ username: "admin", password: "aA123456" }))
			.resolves
			.toEqual({ token: "t1", refreshToken: "r1" });
	});

	it("非 JSON 错误体（网关 502 HTML）→ 仍拒绝且带 status", async () => {
		post.mockResolvedValue({
			ok: false,
			status: 502,
			json: async () => { throw new Error("not json"); },
		});

		const err = await fetchLogin({ username: "admin", password: "x" }).catch((e: unknown) => e);
		expect((err as Error & { status?: number }).status).toBe(502);
	});
});
