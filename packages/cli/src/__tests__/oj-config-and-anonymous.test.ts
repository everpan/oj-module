import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forceUnionBuiltinAnonymous } from "../config-anonymous";
import { parseOjYamlWithHint, readOjApiPrefix, readOjServerField } from "../oj-config";

const tempDirs: string[] = [];
function tmpDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-ojcfg-"));
	tempDirs.push(dir);
	return dir;
}
afterEach(() => {
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("parseOjYamlWithHint 与 oj-config 报错现状（OPT-4）", () => {
	it("合法 YAML 原样返回解析结果", () => {
		expect(parseOjYamlWithHint(() => "server:\n  port: 9778\n", "config.yaml")).toEqual({ server: { port: 9778 } });
	});

	it("非法 YAML 与文件读取异常（含 ENOENT）都包装成带 ojm init 提示的解析失败", () => {
		expect(() => parseOjYamlWithHint(() => ": bad: [", "a.yaml")).toThrow(/\[ojm\] a\.yaml 解析失败（不是合法 YAML）：[\s\S]*\n该文件由 ojm init 生成/);
		expect(() => parseOjYamlWithHint(() => {
			throw Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });
		}, "missing.yaml")).toThrow(/\[ojm\] missing\.yaml 解析失败（不是合法 YAML）：ENOENT/);
	});

	it("现状锁定：readOjServerField / readOjApiPrefix 在文件不存在时也报 YAML 解析失败而非 ENOENT", () => {
		const missing = path.join(tmpDir(), "no-such.yaml");
		expect(() => readOjServerField(missing, "port")).toThrow("解析失败（不是合法 YAML）");
		expect(() => readOjApiPrefix(missing)).toThrow("解析失败（不是合法 YAML）");
	});
});

describe("forceUnionBuiltinAnonymous（OPT-4）", () => {
	it("幂等补齐 auth/tenant 匿名路径，保持原顺序且不触碰非对象段", () => {
		const target: Record<string, unknown> = {
			auth: { anonymous_paths: ["/custom", "/a"] },
			tenant: { enabled: true },
			other: 1,
		};
		const provider = vi.fn(() => ({ auth: ["/a", "/b"], tenant: ["/t"] }));
		forceUnionBuiltinAnonymous(target, provider);
		expect(provider).toHaveBeenCalledTimes(1);
		expect((target.auth as Record<string, unknown>).anonymous_paths).toEqual(["/custom", "/a", "/b"]);
		expect((target.tenant as Record<string, unknown>).anonymous_paths).toEqual(["/t"]);
		expect(target.other).toBe(1);

		forceUnionBuiltinAnonymous(target, provider);
		expect((target.auth as Record<string, unknown>).anonymous_paths).toEqual(["/custom", "/a", "/b"]);
	});

	it("缺省 provider 时惰性读取真实模板 config.yaml（空 target 的非对象段不改写）", () => {
		const target: Record<string, unknown> = {};
		forceUnionBuiltinAnonymous(target);
		expect(target).toEqual({});
	});
});
