import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchAsyncRoutes, fetchLogin, fetchLogout, fetchRefreshToken, fetchUserInfo, fetchUserInfosByIDs } from "#src/api/user";
import { loginPath } from "#src/router/extra-info/route-path";
import { DEFAULT_TENANT } from "#src/store/tenant";
import { REFRESH_TOKEN_PATH } from "#src/utils/request/constants";

/**
 * AC-D16：runtime 登录链直消费 oj 原生契约，全站唯一信封 {code,msg,data}。
 *  - 端点：auth/login、auth/logout、auth/refresh（oj 内置，无模块段）；
 *    web/user-info、web/get-async-routes（oj 路由必含模块段）
 *  - fetch* 直返业务 data（不再是 ApiResponse 信封对象）；业务失败由
 *    ky HTTPError + error-response 吐司承载，fetch 层不检查 code
 *  - 字段：仅 auth 载荷保留边界映射 access_token/refresh_token → token/refreshToken；
 *    登出/刷新请求体用 oj 的 snake_case `refresh_token`
 */

const h = vi.hoisted(() => {
	const calls: Array<{ method: string, url: string, json?: unknown, options?: Record<string, unknown> }> = [];
	const next = { current: undefined as unknown };
	return { calls, next };
});

vi.mock("#src/utils/request", () => {
	// UC-1 起两类链并存：fetchLogin 用 .then(res => res.json())，其余 .json() 直取——
	// mock 返回「Response 形状 + thenable」混合对象，两种链都成立
	const respond = () => {
		const res = { ok: true, status: 200, json: async () => h.next.current };
		return { ...res, then: (onF: (r: unknown) => unknown) => Promise.resolve(res).then(onF) };
	};
	return {
		request: {
			get: (url: string) => {
				h.calls.push({ method: "get", url });
				return respond();
			},
			post: (url: string, options?: { json?: unknown, throwHttpErrors?: boolean, silentError?: boolean }) => {
				h.calls.push({ method: "post", url, json: options?.json, options });
				return respond();
			},
		},
	};
});

/** oj 原生成功信封 */
const ojOk = (data: unknown, msg = "ok") => ({ code: 0, msg, data });

beforeEach(() => {
	h.calls.length = 0;
	h.next.current = ojOk(null);
});

describe("ac-d16 端点映射", () => {
	it("fetchLogin → POST auth/login；直返 { token, refreshToken }（access_token→token）；UC-1 自管错误（silent+throwHttpErrors:false）", async () => {
		h.next.current = ojOk({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 });
		const res = await fetchLogin({ username: "admin", password: "x" });
		expect(h.calls[0]).toMatchObject({ method: "post", url: "auth/login" });
		expect(h.calls[0]!.json).toEqual({ username: "admin", password: "x", tenant: DEFAULT_TENANT });
		expect(res).toEqual({ token: "at-1", refreshToken: "rt-1" });
		expect(res).not.toHaveProperty("result");
		const opts = (h.calls[0] as { options?: Record<string, unknown> }).options ?? {};
		expect(opts.throwHttpErrors).toBe(false);
		expect(opts.silentError).toBe(true);
	});

	it("fetchRefreshToken → POST auth/refresh，同上映射，请求体 snake_case refresh_token", async () => {
		h.next.current = ojOk({ access_token: "at-2", refresh_token: "rt-2" });
		const res = await fetchRefreshToken({ refreshToken: "rt-old" });
		expect(h.calls[0]).toMatchObject({ method: "post", url: "auth/refresh" });
		expect(h.calls[0]!.json).toEqual({ refresh_token: "rt-old", tenant: DEFAULT_TENANT });
		expect(res).toEqual({ token: "at-2", refreshToken: "rt-2" });
	});

	it("fetchLogout → POST auth/logout，请求体含 snake_case refresh_token", async () => {
		await fetchLogout({ refreshToken: "rt-9" });
		expect(h.calls[0]).toMatchObject({
			method: "post",
			url: "auth/logout",
			json: { refresh_token: "rt-9" },
		});
	});

	it("fetchUserInfo → GET web/user-info，直返 data 对象", async () => {
		h.next.current = ojOk({ id: "1", username: "admin", roles: ["admin"] });
		const res = await fetchUserInfo();
		expect(h.calls[0]).toMatchObject({ method: "get", url: "web/user-info" });
		expect(res).toEqual({ id: "1", username: "admin", roles: ["admin"] });
		expect(res).not.toHaveProperty("result");
	});

	it("fetchAsyncRoutes → GET web/get-async-routes，直返 data 数组", async () => {
		h.next.current = ojOk([{ path: "/demo", component: "demo/index" }]);
		const res = await fetchAsyncRoutes();
		expect(h.calls[0]).toMatchObject({ method: "get", url: "web/get-async-routes" });
		expect(res).toEqual([{ path: "/demo", component: "demo/index" }]);
	});
});

describe("fetchUserInfosByIDs 批量用户资料（反 N+1）", () => {
	it("归一化 ids 后一次 GET _platform/users/info，逗号分隔，直返数组", async () => {
		const data = [
			{ id: 2, username: "b", displayName: "李四", avatar: "", email: "", phoneNumber: "", description: "", roles: [], mustChange: false },
		];
		h.next.current = ojOk(data);
		const res = await fetchUserInfosByIDs([1, 2]);
		expect(h.calls[0]).toMatchObject({ method: "get", url: "_platform/users/info?ids=1%2C2" });
		expect(res).toEqual(data);
	});

	it("去重 + 非法 id 静默丢弃；全非法不发请求", async () => {
		h.next.current = ojOk([]);
		await fetchUserInfosByIDs([3, 3, 0, -1, "x"]);
		expect(h.calls).toHaveLength(1);
		expect(h.calls[0]!.url).toBe("_platform/users/info?ids=3");
		h.calls.length = 0;
		expect(await fetchUserInfosByIDs([0, "x"])).toEqual([]);
		expect(h.calls).toHaveLength(0);
	});

	it("超过 200 个 id 自动分块，保持块顺序", async () => {
		const ids = Array.from({ length: 401 }, (_, i) => i + 1);
		h.next.current = ojOk([]);
		expect(await fetchUserInfosByIDs(ids)).toEqual([]);
		expect(h.calls.map(c => c.url)).toEqual([
			`_platform/users/info?ids=${encodeURIComponent(ids.slice(0, 200).join(","))}`,
			`_platform/users/info?ids=${encodeURIComponent(ids.slice(200, 400).join(","))}`,
			`_platform/users/info?ids=${encodeURIComponent(ids.slice(400).join(","))}`,
		]);
	});
});

describe("ac-d16 白名单回归", () => {
	it("免 token 白名单：/api/auth/login 仍被 endsWith(loginPath) 命中", () => {
		expect(REFRESH_TOKEN_PATH).toBe("auth/refresh");
		const full = "http://localhost/api/auth/login";
		expect(full.endsWith(loginPath)).toBe(true);
	});

	it("401 刷新防死循环白名单：/api/auth/refresh 命中 /auth/refresh", () => {
		const full = "http://localhost/api/auth/refresh";
		expect(full.endsWith(`/${REFRESH_TOKEN_PATH}`)).toBe(true);
	});
});
