import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UsageError } from "../exit-codes";
import { asRecord, indexCanonical, revocationCanonical, sha256Hex } from "../publish";
import { readPkgVersionOrUnknown } from "../vendor";

const tempDirs: string[] = [];
function tmpFile(name: string, content?: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-opt5-"));
	tempDirs.push(dir);
	const file = path.join(dir, name);
	if (content !== undefined)
		fs.writeFileSync(file, content);
	return file;
}
afterEach(() => {
	while (tempDirs.length > 0)
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("publish.ts 共享 sha256Hex / asRecord（OPT-5）", () => {
	it("sha256Hex 与 node crypto utf8 sha256 一致，且 indexCanonical/revocationCanonical 输出不变", () => {
		for (const s of ["", "abc", "目录正文\n第二行"])
			expect(sha256Hex(s)).toBe(createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex"));
		const digest = sha256Hex("abc");
		expect(indexCanonical("catalog", 3, "abc")).toBe(`index:catalog:3:${digest}`);
		expect(revocationCanonical(2, "abc")).toBe(`revocations:2:${digest}`);
	});

	it("asRecord 非数组对象原引用返回，其它一律抛 UsageError 带指定说明", () => {
		const obj = { a: 1 };
		expect(asRecord(obj, "x")).toBe(obj);
		for (const bad of [null, undefined, [], "x", 1]) {
			expect(() => asRecord(bad, "分片")).toThrow(UsageError);
			expect(() => asRecord(bad, "分片")).toThrow("[ojm] 分片 必须是对象");
		}
	});
});

describe("vendor.ts readPkgVersionOrUnknown（OPT-5）", () => {
	it("正常 version、缺 version 键、坏 JSON、文件不存在均按原语义返回", () => {
		expect(readPkgVersionOrUnknown(tmpFile("package.json", JSON.stringify({ version: "1.2.3" })))).toBe("1.2.3");
		expect(readPkgVersionOrUnknown(tmpFile("package.json", JSON.stringify({ name: "x" })))).toBe("unknown");
		expect(readPkgVersionOrUnknown(tmpFile("package.json", "{bad"))).toBe("unknown");
		expect(readPkgVersionOrUnknown(tmpFile("absent.json"))).toBe("unknown");
	});
});
