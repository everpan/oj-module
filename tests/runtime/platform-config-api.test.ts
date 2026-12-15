import type { SystemConfigData } from "#src/api/platform-config";

import { afterEach, describe, expect, it, vi } from "vitest";
import {
	fetchConfigAuditList,
	fetchServerConfigAudit,
	fetchSystemConfig,
	recordConfigAudit,
	revertSystemConfig,
	rewriteSystemConfigDoc,
	rollbackSystemConfig,
	stageSystemConfig,
	triggerSystemConfig,
} from "#src/api/platform-config";
import { request } from "#src/utils/request";

import fakeRoutes from "../../fake/platform-config.fake";

// 配置管理域 api（Task 6，BDD）：request 打桩，断言 URL/方法/silentError/202 解析/调用序。
// 202 形变钉（设计 §5）：暂存响应 payload 在 msg 的 JSON 串里、data 缺位——
// 误用通用 put<T>（解包 env.data）staged 必为 undefined，专用解析不可替换。
vi.mock("#src/utils/request", () => ({
	request: {
		get: vi.fn(),
		put: vi.fn(),
		post: vi.fn(),
	},
}));

const getMock = vi.mocked(request.get);
const putMock = vi.mocked(request.put);
const postMock = vi.mocked(request.post);

// ky 的 get/put/post 返回 ResponsePromise；桩只消费 .json()，类型断言收敛在 helpers 内
function jsonOf(body: unknown) {
	return { json: () => Promise.resolve(body) } as unknown as ReturnType<typeof request.get>;
}

const ok = <T>(data: T) => jsonOf({ code: 0, data });

// ky 失败形态保真：底层 fetch 失败时 ResponsePromise 整链 reject（.json 仍可链上，
// 原始 HTTPError 原样透传，不被 TypeError 伪装）。仅模拟 ky 默认 throwHttpErrors=true。
function rejectsOf(err: unknown) {
	const rejected = Promise.reject(err);
	return { json: () => rejected } as unknown as ReturnType<typeof request.get>;
}

afterEach(() => {
	getMock.mockReset();
	putMock.mockReset();
	postMock.mockReset();
});

describe("fetchSystemConfig（GET _system/config）", () => {
	it("走 GET _system/config 并带 silentError: true（404 归页面空态，不触发全局 toast）", async () => {
		const data = { doc: { vars: { A: "1" } }, generation: 3, sha256: "s", apply_status: "idle" };
		getMock.mockReturnValueOnce(ok(data));

		const r = await fetchSystemConfig();

		expect(getMock).toHaveBeenCalledTimes(1);
		expect(getMock).toHaveBeenCalledWith("_system/config", { silentError: true });
		expect(r).toEqual(data);
	});

	it("silentError 钉：options 必含 silentError=true（防静默丢失回退全局 toast 双报）", async () => {
		getMock.mockReturnValueOnce(ok({}));
		await fetchSystemConfig();
		const options = getMock.mock.calls[0][1] as { silentError?: boolean };
		expect(options?.silentError).toBe(true);
	});

	it("silentError ≠ 吞错：404 仍向调用方 reject（页面 catch 后自管空态；silentError 只免全局 toast）", async () => {
		// ky 实链：afterResponse 对 silentError 归还响应，throwHttpErrors 默认 true 仍抛 HTTPError
		getMock.mockReturnValueOnce(rejectsOf(Object.assign(new Error("Request failed with status code 404"), { response: { status: 404 } })));
		await expect(fetchSystemConfig()).rejects.toMatchObject({ response: { status: 404 } });
	});

	it("yaml 站点形态：SystemConfigData 可携带 config_path（DSN 模式实测无此字段、yaml 模式有，T9/T11 站点信息面板消费）", async () => {
		const data: SystemConfigData = {
			doc: { server: { port: 9783 } },
			pending: {},
			generation: 1,
			sha256: "abc",
			apply_status: "idle",
			workers: [],
			leader_status: null,
			dsn_mode: false,
			loaded_at: 0,
			config_path: "config.yaml",
		};
		getMock.mockReturnValueOnce(ok(data));
		const r = await fetchSystemConfig();
		expect(r.config_path).toBe("config.yaml");
	});
});

describe("stageSystemConfig（PUT _system/config?wait=0，202 专用解析）", () => {
	it("body 为 {patch}，URL 带 wait=0；202 经 parseStagedEnvelope 返回 staged/rolloutId", async () => {
		const patch = { vars: { A: "2" } };
		putMock.mockReturnValueOnce(jsonOf({
			code: 202,
			msg: JSON.stringify({ staged: true, rollout_id: "ro-9" }),
		}));

		const r = await stageSystemConfig(patch);

		expect(putMock).toHaveBeenCalledWith("_system/config?wait=0", { json: { patch } });
		expect(r).toEqual({ staged: true, rolloutId: "ro-9" });
	});

	it("负向钉：202 信封 data 缺位——通用解包路径必得 undefined，专用路径得 staged=true（对照）", async () => {
		const env = { code: 202, msg: JSON.stringify({ staged: true, rollout_id: "ro-1" }) };
		putMock.mockReturnValueOnce(jsonOf(env));

		// 对照演示：本用例若误走通用 put<T>（解包 env.data），返回必是 undefined 而非 staged——
		// 行为守卫是下一行 toEqual 与「非 202 → staged=false」用例，局部字面量断言恒真故不写
		const r = await stageSystemConfig({ log: { level: "debug" } });
		expect(r).toEqual({ staged: true, rolloutId: "ro-1" });
	});

	it("非 202（code 0 同步应用）→ staged=false", async () => {
		putMock.mockReturnValueOnce(ok({ changed: true }));
		const r = await stageSystemConfig({ server: { port: 8080 } });
		expect(r).toEqual({ staged: false });
	});
});

describe("写动词（不带 silentError：400/409 由全局 toast 接管，页面不双报）", () => {
	it("triggerSystemConfig：POST _system/config（空 body），返回 applied 清单", async () => {
		postMock.mockReturnValueOnce(ok({
			generation: 4,
			applied: ["vars"],
			restart_pending: ["db"],
			kept_listener: ["auth"],
		}));

		const r = await triggerSystemConfig();

		expect(postMock).toHaveBeenCalledWith("_system/config");
		expect(r).toEqual({ generation: 4, applied: ["vars"], restart_pending: ["db"], kept_listener: ["auth"] });
		const options = postMock.mock.calls[0][1] as { silentError?: boolean } | undefined;
		expect(options?.silentError).toBeUndefined();
	});

	it("rollbackSystemConfig：POST _system/config?rollback=1", async () => {
		postMock.mockReturnValueOnce(ok({ rolled_back: true, generation: 3 }));
		const r = await rollbackSystemConfig();
		expect(postMock).toHaveBeenCalledWith("_system/config?rollback=1");
		expect(r).toEqual({ rolled_back: true, generation: 3 });
	});

	it("revertSystemConfig：POST _system/config?revert=1", async () => {
		postMock.mockReturnValueOnce(ok({ reverted: true }));
		const r = await revertSystemConfig();
		expect(postMock).toHaveBeenCalledWith("_system/config?revert=1");
		expect(r).toEqual({ reverted: true });
	});

	it("rewriteSystemConfigDoc：PUT _system/config（无 wait=0，整份 doc 直传，不走 {patch} 包裹）", async () => {
		const doc = { server: { port: 8080 }, auth: { jwt_secret: "******" } };
		putMock.mockReturnValueOnce(ok({ unchanged: false }));

		const r = await rewriteSystemConfigDoc(doc);

		expect(putMock).toHaveBeenCalledWith("_system/config", { json: doc });
		expect(r).toEqual({ unchanged: false });
	});

	it("所有写动词均不传 silentError", async () => {
		postMock.mockReturnValue(ok({}));
		putMock.mockReturnValue(ok({}));
		await rollbackSystemConfig();
		await revertSystemConfig();
		await triggerSystemConfig();
		await rewriteSystemConfigDoc({});
		for (const call of [...postMock.mock.calls, ...putMock.mock.calls]) {
			expect((call[1] as { silentError?: boolean } | undefined)?.silentError).toBeUndefined();
		}
	});
});

describe("调用序（暂存 → 触发换代）", () => {
	it("stageSystemConfig 先于 triggerSystemConfig 发出 PUT/POST", async () => {
		putMock.mockReturnValueOnce(jsonOf({ code: 202, msg: JSON.stringify({ staged: true, rollout_id: "ro-2" }) }));
		postMock.mockReturnValueOnce(ok({ generation: 5, applied: [], restart_pending: [], kept_listener: [] }));

		await stageSystemConfig({ vars: { B: "x" } });
		await triggerSystemConfig();

		expect(putMock.mock.invocationCallOrder[0]).toBeLessThan(postMock.mock.invocationCallOrder[0]);
	});
});

// 终审 F1：fake 状态机对齐 oj 0.2.2 实测——rollback 清空 pending（apply_status 由 pending 推导回 idle）
describe("fake 状态机（rollback 清 pending）", () => {
	interface FakeCtx { query: Record<string, string>, body?: unknown }
	function route(method: "get" | "put" | "post") {
		const routes = fakeRoutes as Array<{ url: string, method: string, response: (ctx: FakeCtx) => unknown }>;
		return routes.find(r => r.url === "/_system/config" && r.method === method)!.response;
	}

	it("stage → trigger → 再 stage → rollback Then pending 清空、apply_status 回 idle", () => {
		const get = route("get");
		const put = route("put");
		const post = route("post");
		put({ query: { wait: "0" }, body: { patch: { vars: { RELEASE: "rX" } } } });
		post({ query: {} });
		put({ query: { wait: "0" }, body: { patch: { vars: { RELEASE: "rY" } } } });
		const rollbackRes = post({ query: { rollback: "1" } }) as { data: { rolled_back: boolean, generation: number } };
		expect(rollbackRes.data.rolled_back).toBe(true);
		const snap = (get({ query: {} }) as { data: { pending: Record<string, unknown>, apply_status: string } }).data;
		expect(snap.pending).toEqual({});
		expect(snap.apply_status).toBe("idle");
	});
});

describe("配置审计 API（T16，T15 线格式 + 老站点 404 静默容错）", () => {
	it("fetchConfigAuditList：GET system/config-audit，searchParams 透传 page/size，带 silentError: true", async () => {
		const payload = { rows: [{ id: 1, username: "alice", action: "stage", created_at: 1700604800000 }], total: 1 };
		getMock.mockReturnValueOnce(ok(payload));
		const r = await fetchConfigAuditList(2, 10);
		expect(getMock).toHaveBeenCalledWith("system/config-audit", { searchParams: { page: 2, size: 10 }, silentError: true });
		expect(r).toEqual(payload);
	});

	it("fetchConfigAuditList 默认分页 page=1/size=20；404 仍 reject 给抽屉内联空态（不弹全局 toast）", async () => {
		getMock.mockReturnValueOnce(rejectsOf(Object.assign(new Error("404"), { response: { status: 404 } })));
		await expect(fetchConfigAuditList()).rejects.toMatchObject({ response: { status: 404 } });
		expect(getMock).toHaveBeenCalledWith("system/config-audit", { searchParams: { page: 1, size: 20 }, silentError: true });
	});

	it("recordConfigAudit：POST system/config-audit camelCase body 原样透传，带 silentError: true，错误仍 reject 给调用方吞掉", async () => {
		postMock.mockReturnValueOnce(rejectsOf(Object.assign(new Error("404"), { response: { status: 404 } })));
		const entry = { action: "stage" as const, generation: 3, sha256Before: "a", sha256After: "", patchKeys: ["vars.RELEASE"], docSnapshot: { vars: { RELEASE: "r2" } } };
		await expect(recordConfigAudit(entry)).rejects.toMatchObject({ response: { status: 404 } });
		expect(postMock).toHaveBeenCalledWith("system/config-audit", { json: entry, silentError: true });
	});
});

// 服务端审计流水（UP-1，设计 §2.1）：oj >= 0.2.3 新端点，探测式——任何不可用（404 老站 /
// 409 YAML 模式 / 网络错）与非数组 data 一律 resolve null，绝不 reject（抽屉静默回退页面侧留痕）。
describe("fetchServerConfigAudit（GET _system/config/audit，oj >= 0.2.3）", () => {
	it("服务端流水：GET _system/config/audit?limit=N 带 silentError: true；200 且 data 数组 → 原样返回（新→旧不重排）", async () => {
		const rows = [{ action: "stage", actor: "http_put:1", generation: 4 }, { action: "rollback", generation: 3 }];
		getMock.mockReturnValueOnce(ok(rows));

		const r = await fetchServerConfigAudit(200);

		expect(getMock).toHaveBeenCalledWith("_system/config/audit", { searchParams: { limit: 200 }, silentError: true });
		expect(r).toEqual(rows);
		expect(r?.[0].action).toBe("stage");
	});

	it("缺省 limit=200", async () => {
		getMock.mockReturnValueOnce(ok([]));
		await fetchServerConfigAudit();
		expect(getMock).toHaveBeenCalledWith("_system/config/audit", { searchParams: { limit: 200 }, silentError: true });
	});

	it("404（老站）/ 409（YAML 模式）/ 网络异常 → null 且不抛出", async () => {
		getMock.mockReturnValueOnce(rejectsOf(Object.assign(new Error("404"), { response: { status: 404 } })));
		await expect(fetchServerConfigAudit()).resolves.toBeNull();
		getMock.mockReturnValueOnce(rejectsOf(Object.assign(new Error("409"), { response: { status: 409 } })));
		await expect(fetchServerConfigAudit()).resolves.toBeNull();
		getMock.mockReturnValueOnce(rejectsOf(new TypeError("network error")));
		await expect(fetchServerConfigAudit()).resolves.toBeNull();
	});

	it("data 非数组（对象 / null / 缺位）→ null", async () => {
		getMock.mockReturnValueOnce(ok({ rows: [] }));
		await expect(fetchServerConfigAudit()).resolves.toBeNull();
		getMock.mockReturnValueOnce(jsonOf({ code: 0, data: null }));
		await expect(fetchServerConfigAudit()).resolves.toBeNull();
		getMock.mockReturnValueOnce(jsonOf({ code: 0 }));
		await expect(fetchServerConfigAudit()).resolves.toBeNull();
	});
});
