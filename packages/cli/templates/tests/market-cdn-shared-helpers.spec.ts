import { afterEach, describe, expect, it, vi } from "vitest";
import {
	execOf,
	healIfMissing,
	isObj,
	nowOf,
	readFileOrNull,
	sha256Of,
	uploadFileBytesAt,
	verifyEd25519Of,
} from "../src/oj-market/api/cdn/shared";

function setGlobal(key: string, value: unknown): void {
	vi.stubGlobal(key, value);
}
afterEach(() => {
	vi.unstubAllGlobals();
});

describe("oj-market cdn/shared 收敛后的环境注入面与文件助手（OPT-3）", () => {
	it("isObj 只接受非 null 非数组对象", () => {
		expect(isObj({})).toBe(true);
		expect(isObj(null)).toBe(false);
		expect(isObj([])).toBe(false);
		expect(isObj("x")).toBe(false);
	});

	it("execOf / sha256Of / verifyEd25519Of：注入优先，缺省惰性回落 globalThis（不在取面时提前捕获）", () => {
		const injectedExec = { run: vi.fn() };
		expect(execOf({ exec: injectedExec })).toBe(injectedExec);
		const fallbackExec = { run: vi.fn() };
		setGlobal("exec", fallbackExec);
		const lazyExec = execOf({});
		expect(lazyExec).not.toBe(fallbackExec);
		lazyExec.run(["ls"]);
		expect(fallbackExec.run).toHaveBeenCalledWith(["ls"], undefined);

		const sha = vi.fn(() => "hash");
		setGlobal("crypto", { sha256Hex: sha, verifyEd25519: (pk: string, _m: string, s: string) => pk === "k" && s === "ok" });
		const lazySha = sha256Of({});
		const bytes = new Uint8Array([1, 2]);
		expect(lazySha(bytes)).toBe("hash");
		expect(sha).toHaveBeenCalledWith(bytes);

		const lazyVerify = verifyEd25519Of({});
		expect(lazyVerify("k", "m", "ok")).toBe(true);
		expect(lazyVerify("k", "m", "no")).toBe(false);
	});

	it("nowOf 注入优先，缺省 epoch 秒", () => {
		expect(nowOf({ now: () => 123 })).toBe(123);
		const nowSec = nowOf({});
		expect(nowSec).toBeGreaterThan(1_700_000_000);
		expect(nowSec).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
	});

	it("readFileOrNull / healIfMissing：缺失返 null，仅在缺失时原子补写，存在时绝不覆盖", async () => {
		const disk = new Map<string, Uint8Array>();
		setGlobal("fs", {
			writeFile: async (p: string, d: Uint8Array) => { disk.set(p, d); },
			readFile: async (p: string) => {
				if (!disk.has(p))
					throw new Error("not found");
				return disk.get(p)!;
			},
			mkdir: async () => {},
			remove: async (p: string) => { disk.delete(p); },
			rename: async (from: string, to: string) => {
				disk.set(to, disk.get(from)!);
				disk.delete(from);
			},
			copyFile: async (a: string, b: string) => { disk.set(b, disk.get(a)!); },
			readdir: async () => [],
		});

		expect(await readFileOrNull("/cdn/a.tgz")).toBeNull();
		await healIfMissing("/cdn/a.tgz", new Uint8Array([1]));
		expect([...disk.get("/cdn/a.tgz")!]).toEqual([1]);
		await healIfMissing("/cdn/a.tgz", new Uint8Array([2]));
		expect([...disk.get("/cdn/a.tgz")!]).toEqual([1]);
		expect([...(await readFileOrNull("/cdn/a.tgz"))!]).toEqual([1]);
	});

	it("uploadFileBytesAt：越界/无 files 返 null，meta.key 走 blob.get，否则走 file(index)", async () => {
		setGlobal("http", { files: [{ key: "blob-0" }, {}], file: async (i: number) => new Uint8Array([i + 10]) });
		const blobGet = vi.fn(async (key: string) => (key === "blob-0" ? new Uint8Array([1]) : new Uint8Array([2])));
		setGlobal("blob", { get: blobGet });

		expect([...(await uploadFileBytesAt(0))!]).toEqual([1]);
		expect([...(await uploadFileBytesAt(1))!]).toEqual([11]);
		expect(await uploadFileBytesAt(2)).toBeNull();

		setGlobal("http", { query: {} });
		expect(await uploadFileBytesAt(0)).toBeNull();
	});
});
