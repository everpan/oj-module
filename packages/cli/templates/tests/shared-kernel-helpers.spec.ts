import { Buffer } from "node:buffer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bytesToBase64 } from "../src/app/api/_platform/_lifecycle/sha384";
import { PUBLIC_KEY_HEX, publicKeyBytes32 } from "../src/app/api/_platform/_lifecycle/trust";
import { fail, respond } from "../src/app/api/_platform/_shared/respond";
import { deptItemSchema, memberItemSchema } from "../src/app/api/_platform/_shared/service/domain/org-read";
import { bytesToB64 } from "../src/app/api/auth/_shared/wecom/crypt";

describe("统一 fail 抛出助手（收敛自各 domain/service 私有副本）", () => {
	it("两参调用仅产生可枚举 status 键，三参按 extra 键序追加", () => {
		let twoArg: unknown;
		try {
			fail(400, "bad");
		}
		catch (e) {
			twoArg = e;
		}
		expect(twoArg).toBeInstanceOf(Error);
		expect((twoArg as Error).message).toBe("bad");
		expect(Object.keys(twoArg as object)).toEqual(["status"]);
		expect((twoArg as { status: number }).status).toBe(400);

		let threeArg: unknown;
		try {
			fail(409, "in use", { holders: 2 });
		}
		catch (e) {
			threeArg = e;
		}
		expect(threeArg).toBeInstanceOf(Error);
		expect(Object.keys(threeArg as object)).toEqual(["status", "holders"]);
		expect((threeArg as { holders: number }).holders).toBe(2);
	});

	it("显式传 undefined extra 与缺省一致（Object.assign 忽略 undefined 源）", () => {
		let caught: unknown;
		try {
			fail(404, "missing", undefined);
		}
		catch (e) {
			caught = e;
		}
		expect(Object.keys(caught as object)).toEqual(["status"]);
	});

	it("经 respond 收口后产出与原私有 fail 相同的 json.fail 信封参数", async () => {
		const prev = (globalThis as Record<string, unknown>).json;
		const failMock = vi.fn();
		const okMock = vi.fn();
		(globalThis as Record<string, unknown>).json = { fail: failMock, ok: okMock };
		try {
			await respond(async () => {
				fail(400, "plain");
			});
			expect(failMock).toHaveBeenLastCalledWith(400, "plain");

			await respond(async () => {
				fail(429, "limited", { retryAfterMs: 1000 });
			});
			expect(failMock).toHaveBeenLastCalledWith(429, "limited", { retryAfterMs: 1000 });
			expect(okMock).not.toHaveBeenCalled();
		}
		finally {
			(globalThis as Record<string, unknown>).json = prev;
		}
	});
});

describe("ed25519 公钥 hex 解码与格式常量（收敛自 trust/verify/cdn 三处循环）", () => {
	it("64 hex 解为 32 字节", () => {
		const hex = "ab".repeat(32);
		const raw = publicKeyBytes32(hex);
		expect(raw).toBeInstanceOf(Uint8Array);
		expect(raw.length).toBe(32);
		expect(raw[0]).toBe(0xAB);
		expect(raw[31]).toBe(0xAB);
	});

	it("保留旧循环非 hex 段 NaN→0 的解析语义（不在函数内做预检）", () => {
		const raw = publicKeyBytes32(`zz${"01".repeat(30)}ff`);
		expect(raw.length).toBe(32);
		expect(raw[0]).toBe(0);
		expect(raw[31]).toBe(0xFF);
	});

	it("pUBLIC_KEY_HEX 只匹配小写 64 hex（无 /g 状态）", () => {
		expect(PUBLIC_KEY_HEX.test("a".repeat(64))).toBe(true);
		expect(PUBLIC_KEY_HEX.test("A".repeat(64))).toBe(false);
		expect(PUBLIC_KEY_HEX.test("a".repeat(63))).toBe(false);
		expect(PUBLIC_KEY_HEX.test("a".repeat(64))).toBe(true);
	});
});

describe("base64 编码双实现委托既有查表真源后字节等价", () => {
	it("边界长度与全字节域输出与 Node Buffer 标准 base64 逐字一致", () => {
		for (const len of [0, 1, 2, 3, 4, 5, 54, 55, 56, 57, 255]) {
			const bytes = new Uint8Array(len);
			for (let i = 0; i < len; i++)
				bytes[i] = (i * 37 + 11) & 0xFF;
			const expected = Buffer.from(bytes).toString("base64");
			expect(bytesToBase64(bytes)).toBe(expected);
			expect(bytesToB64(bytes)).toBe(expected);
		}
		const all = Uint8Array.from({ length: 256 }, (_, i) => i);
		expect(bytesToBase64(all)).toBe(Buffer.from(all).toString("base64"));
		expect(bytesToB64(all)).toBe(Buffer.from(all).toString("base64"));
	});
});

describe("部门/成员 response schema 工厂（防共享引用被原地修改）", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("每次调用返回独立新对象，字段结构稳定", () => {
		const a = deptItemSchema();
		const b = deptItemSchema();
		expect(a).toEqual(b);
		expect(a).not.toBe(b);
		expect(a.required).toEqual(["id", "parentId", "name", "orderNo", "memberCount"]);
		expect(a.properties.parentId.type).toEqual(["number", "null"]);

		const m1 = memberItemSchema();
		const m2 = memberItemSchema();
		expect(m1).toEqual(m2);
		expect(m1).not.toBe(m2);
		expect(m1.required).toEqual(["userId", "username", "deptId", "deptPath", "isMain"]);
		expect(Object.keys(m1.properties)).toEqual(["userId", "username", "displayName", "deptId", "deptPath", "isMain"]);
	});
});
