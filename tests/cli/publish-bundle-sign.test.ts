// 发版随站包自动重签+验签步骤：每次确定性重建后必须先以当前 ojm 重签再独立验签，
// 不再拿旧 .sig 验新包体而逼人工反复补签（计划 20261225-1505 B4）。
import { describe, expect, it, vi } from "vitest";
import { signAndVerifyBundle } from "../../scripts/lib/sign-bundle.mjs";

describe("发版随站包自动重签与验签", () => {
	it("先以 platform.release / oj-registry 重签（--check），再 market verify 同一 tgz（B4）", () => {
		const calls: Array<[string, string[], Record<string, unknown>]> = [];
		const runCmd = (cmd: string, args: string[], opts: Record<string, unknown>) => {
			calls.push([cmd, args, opts]);
		};
		signAndVerifyBundle({
			runCmd,
			ojmBin: "/repo/packages/cli/bin/ojm.mjs",
			tgz: "/repo/packages/cli/templates/dist/oj-market-0.2.10.tgz",
			cwd: "/repo/packages/cli/templates",
		});

		expect(calls).toHaveLength(2);
		expect(calls[0]?.[0]).toBe("node");
		expect(calls[0]?.[1]).toEqual([
			"/repo/packages/cli/bin/ojm.mjs",
			"sign",
			"/repo/packages/cli/templates/dist/oj-market-0.2.10.tgz",
			"--id",
			"platform.release",
			"--registry-id",
			"oj-registry",
			"--check",
		]);
		expect(calls[1]?.[1]).toEqual([
			"/repo/packages/cli/bin/ojm.mjs",
			"market",
			"verify",
			"--fixture",
			"/repo/packages/cli/templates/dist/oj-market-0.2.10.tgz",
		]);
	});

	it("重签失败时立即抛出且绝不继续验签（B4）", () => {
		const runCmd = vi.fn(() => {
			throw new Error("sign boom");
		});
		expect(() => signAndVerifyBundle({ runCmd, ojmBin: "ojm", tgz: "a.tgz", cwd: "." })).toThrow("sign boom");
		expect(runCmd).toHaveBeenCalledTimes(1);
	});

	it("验签失败时抛出以阻断收编（B4）", () => {
		const runCmd = vi.fn()
			.mockImplementationOnce(() => undefined)
			.mockImplementationOnce(() => {
				throw new Error("verify boom");
			});
		expect(() => signAndVerifyBundle({ runCmd, ojmBin: "ojm", tgz: "a.tgz", cwd: "." })).toThrow("verify boom");
		expect(runCmd).toHaveBeenCalledTimes(2);
	});
});
