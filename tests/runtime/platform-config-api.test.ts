import { afterEach, describe, expect, it, vi } from "vitest";
import {
	fetchSystemConfig,
	revertSystemConfig,
	rewriteSystemConfigDoc,
	rollbackSystemConfig,
	stageSystemConfig,
	triggerSystemConfig,
} from "#src/api/platform-config";
import { request } from "#src/utils/request";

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

		// 通用 put<T> 解包 env.data → undefined（禁止复用的原因）
		expect((env as { data?: unknown }).data).toBeUndefined();
		// 专用 parseStagedEnvelope 路径 → staged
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
