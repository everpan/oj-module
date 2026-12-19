// BDD：下载/校验/解压三步（P1-6，S1-2 裁决范式）。
// download = fetch → fs.writeFile（落 .staging/<archive.file>，S1-2.3）；verify = sha256 fail-closed
// 比对（C2-29；P1 无签名阶段 CDN 与安装器同信任域，仅防传输损坏不防投毒——设计 §9 补充①）；
// extract = list→validate→extract 三步（R1 zip-slip 防护）：-tvzf listing（消费方铁律①）trim 尾部
// 空行（铁律②）后过 validateTarListing，任一恶意成员全拒则零解压零落盘。
// 命令构造为纯函数，argv 逐字断言（与平台 exec 白名单逐字对齐，S1-2 基座）；
// exec/fetch/sha256 面经 ctx 注入 stub，不真跑网络；合法夹具集成用例的 exec stub 落到真实系统 tar
// （与生产同路径：isolate 不内嵌解压，exec.run 系统 tar）。
import type { FsFace } from "../../src/app/api/_platform/_lifecycle/atomic";
import type { StateStore } from "../../src/app/api/_platform/_lifecycle/state";
import type { DownloadContext } from "../../src/app/api/_platform/_lifecycle/steps/download";
import type { ExecFace, ExtractContext } from "../../src/app/api/_platform/_lifecycle/steps/extract";
import type { VerifyContext } from "../../src/app/api/_platform/_lifecycle/steps/verify";
import { execFile as execFileCb } from "node:child_process";
import { createHash } from "node:crypto";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultTestKey, nodeVerifyEd25519, signedArchiveFor } from "../../../src/lifecycle/__tests__/helpers";
import { MAX_UNPACKED_BYTES } from "../../src/app/api/_platform/_lifecycle/limits";
import { archiveFileOf, download } from "../../src/app/api/_platform/_lifecycle/steps/download";
import { buildExtractCmd, buildListCmd, checkModuleManifest, extract } from "../../src/app/api/_platform/_lifecycle/steps/extract";
import { verify } from "../../src/app/api/_platform/_lifecycle/steps/verify";
import { createTrustStore } from "../../src/app/api/_platform/_lifecycle/trust";

const execFileP = promisify(execFileCb);
const g = globalThis as any;

const FILE = "demo-solution-0.1.0.tgz";
const BYTES = new TextEncoder().encode("demo-archive-bytes\n");
const shaOf = (d: Uint8Array) => createHash("sha256").update(d).digest("hex");

/** 共享测试 key（进程内稳定；信任库播种 + 夹具签名同一把——无私钥入仓，P2-0 口径） */
const TEST_KEY = defaultTestKey();
/** 未知发布方 key（TOFU 场景；不同 key_id） */
const STRANGER = signedArchiveFor(BYTES, "demo-solution", "0.1.0", { keyPair: TEST_KEY, keyId: "stranger.pub" });
const STRANGER_KEY = { key_id: "stranger.pub", public_key: STRANGER.publicKeyHex };

function nodeFsFace(): FsFace {
	return {
		writeFile: (path, data) => fsp.writeFile(path, data),
		readFile: path => fsp.readFile(path),
		mkdir: (path, opts) => fsp.mkdir(path, opts),
		remove: (path, opts) => fsp.rm(path, opts),
		rename: (oldPath, newPath) => fsp.rename(oldPath, newPath),
		copyFile: (src, dest) => fsp.copyFile(src, dest),
		readdir: path => fsp.readdir(path),
	};
}

function stateStore(): StateStore {
	return { read: () => ({ solutions: {} }), write: async () => {} };
}

function manifest(archive: Record<string, unknown> = { file: FILE, sha256: shaOf(BYTES), size: BYTES.byteLength, signature: signedArchiveFor(BYTES, "demo-solution", "0.1.0").sig }): any {
	return { name: "demo-solution", version: "0.1.0", archive };
}

let root: string;
let staging: string;
let trustPath: string;

beforeEach(async () => {
	root = await fsp.mkdtemp(join(tmpdir(), "ojm-steps-fs-"));
	staging = join(root, "modules", ".staging");
	trustPath = join(root, "modules", ".solutions", "trusted-keys.yaml");
	g.fs = nodeFsFace();
	// 播种信任库（走真实 store：序列化格式零重复）。key_id 与 signedArchiveFor 缺省 keyId 一致
	await createTrustStore(trustPath, { audit: () => {}, fingerprintOf: pk => shaOf(hexToBytes(pk)) }).add("test.publisher", TEST_KEY.publicKeyHex);
});

/** hex → bytes（指纹面注入用） */
function hexToBytes(hex: string): Uint8Array {
	const out = new Uint8Array(hex.length / 2);
	for (let i = 0; i < out.length; i++)
		out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	return out;
}

afterEach(async () => {
	g.fs = undefined;
	await fsp.rm(root, { recursive: true, force: true });
});

/** 记录 argv 的 exec stub（默认恒成功；handler 可模拟失败） */
function recordingExec(handler?: (argv: string[]) => Promise<{ code: number, stdout: string, stderr: string }>): ExecFace & { calls: string[][] } {
	const calls: string[][] = [];
	return {
		calls,
		run: async (argv) => {
			calls.push([...argv]);
			return handler
				? handler(argv)
				: { code: 0, stdout: "", stderr: "" };
		},
	};
}

/** 落到真实系统 tar 的 exec stub（生产同路径） */
function realTarExec(): ExecFace & { calls: string[][] } {
	return recordingExec(async (argv) => {
		try {
			const { stdout, stderr } = await execFileP(argv[0]!, argv.slice(1));
			return { code: 0, stdout, stderr };
		}
		catch (e: any) {
			return { code: typeof e.code === "number" ? e.code : 1, stdout: e.stdout ?? "", stderr: e.stderr ?? String(e) };
		}
	});
}

function dlCtx(overrides: Partial<DownloadContext> = {}): DownloadContext {
	return {
		manifest: manifest(),
		name: "demo-solution",
		version: "0.1.0",
		state: stateStore(),
		archiveUrl: `https://cdn.example.com/${FILE}`,
		staging,
		fetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => BYTES.slice().buffer as ArrayBuffer }),
		...overrides,
	};
}

function vfCtx(overrides: Partial<VerifyContext> = {}): VerifyContext {
	return {
		manifest: manifest(),
		name: "demo-solution",
		version: "0.1.0",
		state: stateStore(),
		staging,
		sha256Hex: shaOf,
		trustPath,
		verifyEd25519: nodeVerifyEd25519,
		...overrides,
	};
}

function exCtx(overrides: Partial<ExtractContext> = {}): ExtractContext {
	return {
		manifest: manifest(),
		name: "demo-solution",
		version: "0.1.0",
		state: stateStore(),
		staging,
		exec: recordingExec(),
		...overrides,
	};
}

describe("命令构造纯函数（无 exec；argv 逐字断言，exec 白名单对齐 S1-2）", () => {
	it("buildListCmd 逐字：[tar, -tvzf, file]", () => {
		expect(buildListCmd("/m/.staging/demo-solution-0.1.0.tgz")).toEqual([
			"tar",
			"-tvzf",
			"/m/.staging/demo-solution-0.1.0.tgz",
		]);
	});

	it("列表命令必须 verbose 形态（铁律①：非 verbose 裸名撞 l/h 误拒，禁退化 -tzf）", () => {
		const argv = buildListCmd("x.tgz");
		expect(argv).toContain("-tvzf");
		expect(argv).not.toContain("-tzf");
	});

	it("buildExtractCmd 逐字：[tar, -xzf, file, --strip-components=1, -C, staging]（§2.9 单根直接剥离，-C 限定目标目录）", () => {
		expect(buildExtractCmd("/m/.staging/x.tgz", "/m/.staging")).toEqual([
			"tar",
			"-xzf",
			"/m/.staging/x.tgz",
			"--strip-components=1",
			"-C",
			"/m/.staging",
		]);
	});

	it("archiveFileOf：合法 Form B 提取 file（archive 段随行返回供 verify 取 sha256）", () => {
		const r = archiveFileOf(manifest());
		expect(r.ok).toBe(true);
		expect(r.ok && r.file).toBe(FILE);
	});

	it("archiveFileOf：archive 段缺失拒（C2-29）", () => {
		const r = archiveFileOf({ name: "demo-solution" });
		expect(r.ok).toBe(false);
		expect(!r.ok && r.message).toContain("C2-29");
	});

	it("archiveFileOf：路径穿越/分隔符形态拒（C2-29 安全形态，信任边界）", () => {
		for (const file of ["../evil.tgz", "a/b.tgz", ".hidden.tgz", "", ".."]) {
			const r = archiveFileOf(manifest({ file }));
			expect(r.ok).toBe(false);
			expect(!r.ok && r.message).toContain("C2-29");
		}
	});
});

describe("download（stage=downloading，S1-2.3 fetch→fs.writeFile）", () => {
	it("成功：落盘 .staging/<archive.file>，staging 不存在自动创建，字节完整", async () => {
		const r = await download(dlCtx());
		expect(r.stage).toBe("downloading");
		expect(r.ok).toBe(true);
		expect(new Uint8Array(await fsp.readFile(join(staging, FILE)))).toEqual(BYTES);
	});

	it("hTTP 非 2xx：ok=false retryable=true，message 带状态码与附录 A 引用，零落盘", async () => {
		const r = await download(dlCtx({ fetch: async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }) }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(true);
		expect(r.message).toContain("下载失败");
		expect(r.message).toContain("404");
		expect(r.message).toContain("附录 A");
		await expect(fsp.readdir(staging)).rejects.toThrow();
	});

	it("fetch 抛错（网络异常）：ok=false retryable=true", async () => {
		const r = await download(dlCtx({ fetch: async () => {
			throw new Error("ECONNREFUSED");
		} }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(true);
		expect(r.message).toContain("下载失败");
	});

	it("p2-11 索引投毒加固：archive.size 与实收字节不符 → 拒（retryable=false，size 立即快筛）", async () => {
		const r = await download(dlCtx({ manifest: manifest({ file: FILE, sha256: shaOf(BYTES), size: BYTES.byteLength + 1 }) }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(false);
		expect(r.message).toContain("archive.size");
		expect(r.message).toContain(String(BYTES.byteLength));
	});

	it("p2-11：archive.size 缺省（Form A 未填口径）跳过 size 快筛，sha256 兜底仍在 verify 段", async () => {
		const r = await download(dlCtx({ manifest: manifest({ file: FILE, sha256: shaOf(BYTES) }) }));
		expect(r.ok).toBe(true);
	});

	it("p2-11：archive.file 非逐字 <name>-<version>.tgz（异版本/异名/伪扩展）→ 拒（穿越形态由 archiveFileOf 通用形拒）", async () => {
		for (const file of ["demo-solution-9.9.9.tgz", "other-0.1.0.tgz", "demo-solution-0.1.0.tgz.bak"]) {
			let calls = 0;
			const r = await download(dlCtx({
				manifest: manifest({ file, sha256: shaOf(BYTES), size: BYTES.byteLength }),
				fetch: async () => {
					calls++;
					return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
				},
			}));
			expect(r.ok, file).toBe(false);
			expect(r.retryable, file).toBe(false);
			expect(r.message, file).toContain("逐字");
			expect(calls, file).toBe(0);
		}
	});

	it("archive.file 缺失（Form A 占位无身份）：ok=false retryable=false 引 C2-29，fetch 零调用", async () => {
		let calls = 0;
		const r = await download(dlCtx({
			manifest: manifest({}),
			fetch: async () => {
				calls++;
				return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
			},
		}));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(false);
		expect(r.message).toContain("C2-29");
		expect(calls).toBe(0);
	});

	// ── REG-CS8 下载闸（红队 F1）：先比对索引声明的 archive.size，超限直接拒——不发请求、不读入内存 ──
	it("rEG-CS8 package_too_large：声明体积超限，fetch 零调用（源头堵死「先中毒后验毒」）", async () => {
		const over = 50 * 1024 * 1024 + 1;
		let calls = 0;
		const r = await download(dlCtx({
			manifest: manifest({ file: FILE, sha256: shaOf(BYTES), size: over }),
			fetch: async () => {
				calls++;
				return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
			},
		}));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(false);
		expect(r.code).toBe("package_too_large");
		expect(r.message).toContain("REG-CS8");
		expect(calls).toBe(0); // 关键：超限时 fetch 未被调用
	});

	it("rEG-CS8 边界：声明体积恰等于上限（50MB）放行，照常下载（fetch 收到等长字节，P2-11 通过）", async () => {
		const atLimit = 50 * 1024 * 1024;
		const big = new Uint8Array(atLimit);
		const r = await download(dlCtx({
			manifest: manifest({ file: FILE, sha256: shaOf(BYTES), size: atLimit }),
			fetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => big.slice().buffer as ArrayBuffer }),
		}));
		expect(r.ok).toBe(true);
	});

	it("rEG-CS8 边界：声明体积超 1 字节即拒（package_too_large 严格不等）", async () => {
		const over = 50 * 1024 * 1024 + 1;
		const r = await download(dlCtx({ manifest: manifest({ file: FILE, sha256: shaOf(BYTES), size: over }) }));
		expect(r.ok).toBe(false);
		expect(r.code).toBe("package_too_large");
	});
});

describe("verify（stage=verifying，C2-29 sha256 fail-closed + P2-3 六码验签）", () => {
	async function seed(): Promise<void> {
		await fsp.mkdir(staging, { recursive: true });
		await fsp.writeFile(join(staging, FILE), BYTES);
	}

	it("成功：sha256 与索引一致 + 已信任 key 验签通过 → ok=true", async () => {
		await seed();
		const r = await verify(vfCtx());
		expect(r.stage).toBe("verifying");
		expect(r.ok).toBe(true);
		expect(r.message).toContain("验签通过");
	});

	it("摘要不符：ok=false retryable=true，message 引 C2-29 且含实得摘要", async () => {
		await seed();
		const r = await verify(vfCtx({ manifest: manifest({ file: FILE, sha256: "0".repeat(64), size: 1, signature: signedArchiveFor(BYTES, "demo-solution", "0.1.0").sig }) }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(true);
		expect(r.message).toContain("C2-29");
		expect(r.message).toContain(shaOf(BYTES));
	});

	it("archive.sha256 缺失：fail-closed 拒（retryable=false，Form A 占位不可用于安装校验）", async () => {
		await seed();
		const r = await verify(vfCtx({ manifest: manifest({ file: FILE }) }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(false);
		expect(r.message).toContain("C2-29");
		expect(r.message).toContain("fail-closed");
	});

	it("盘上文件缺失：ok=false retryable=true（附录 A verifying：请重试下载）", async () => {
		const r = await verify(vfCtx());
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(true);
		expect(r.message).toContain("附录 A");
	});

	it("摘要能力不可用（ctx 未注入且运行时全局无 sha256Hex）：fail-closed 不静默跳过", async () => {
		await seed();
		expect((g.crypto ?? {}).sha256Hex).toBeUndefined();
		const { sha256Hex: _drop, ...without } = vfCtx();
		const r = await verify(without as VerifyContext);
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(false);
		expect(r.message).toContain("fail-closed");
	});

	// ── P2-3 六码（契约附录 A.2；retryable 恒 false、零解压零落盘）────────────────────

	it("六码数据表：sig_missing/sig_alg/sig_key/tampered/sig_format 逐码一例", async () => {
		await seed();
		const good = signedArchiveFor(BYTES, "demo-solution", "0.1.0").sig;

		// sig_missing：无 signature
		const noSig = await verify(vfCtx({ manifest: manifest({ file: FILE, sha256: shaOf(BYTES), size: BYTES.byteLength }) }));
		expect(noSig).toMatchObject({ ok: false, code: "sig_missing", retryable: false });

		// sig_alg：小写 ed25519 / 未知枚举
		const badAlg = await verify(vfCtx({ manifest: manifest({ ...manifest().archive, signature: { ...good, alg: "ed25519" } }) }));
		expect(badAlg).toMatchObject({ ok: false, code: "sig_alg", retryable: false });

		// sig_key：key_id 命名空间违规（裸通用名）
		const badNs = await verify(vfCtx({ manifest: manifest({ ...manifest().archive, signature: { ...good, key_id: "default" } }) }));
		expect(badNs).toMatchObject({ ok: false, code: "sig_key", retryable: false });

		// sig_format：public_key 非 64hex / value 含 -（base64url 特征字符）
		const badKey = await verify(vfCtx({ manifest: manifest({ ...manifest().archive, signature: { ...good, public_key: "abc" } }) }));
		expect(badKey).toMatchObject({ ok: false, code: "sig_format" });
		const b64url = await verify(vfCtx({ manifest: manifest({ ...manifest().archive, signature: { ...good, value: `${good.value.slice(0, 10)}-${good.value.slice(11)}` } }) }));
		expect(b64url).toMatchObject({ ok: false, code: "sig_format" });
		// canon_stale：v1 旧规范串（REG-CS3 不兼容旧 ojm 签的 .sig，一律逼重签）
		const staleCanon = await verify(vfCtx({ manifest: manifest({ ...manifest().archive, signature: { ...good, canon: "v1" } }) }));
		expect(staleCanon).toMatchObject({ ok: false, code: "canon_stale" });

		// signature_mismatch：value 首字符翻转（仍是合法标准 base64）
		const tamperedValue = (good.value[0] === "A" ? "B" : "A") + good.value.slice(1);
		const tampered = await verify(vfCtx({ manifest: manifest({ ...manifest().archive, signature: { ...good, value: tamperedValue } }) }));
		expect(tampered).toMatchObject({ ok: false, code: "signature_mismatch", retryable: false });
	});

	it("rEG-CS3 canon_mismatch：包归属 registry 与本站不符（跨仓重放拒装）", async () => {
		await seed();
		const good = signedArchiveFor(BYTES, "demo-solution", "0.1.0").sig;
		// 本站身份 oj-registry，但包是 test.registry 签发的 → 跨仓重放
		const r = await verify(vfCtx({
			registryId: "oj-registry",
			manifest: manifest({ ...manifest().archive, signature: good }),
		}));
		expect(r).toMatchObject({ ok: false, code: "canon_mismatch" });
		expect(r.message).toContain("oj-registry");
		// 同身份则放行（回归：归属一致不误伤）
		const okSame = await verify(vfCtx({
			registryId: "test.registry",
			manifest: manifest({ ...manifest().archive, signature: good }),
		}));
		expect(okSame).toMatchObject({ ok: true });
		// 未配置 registryId = 跳过跨仓比对（仅验签完整性，向后兼容）
		const okUnset = await verify(vfCtx({ manifest: manifest({ ...manifest().archive, signature: good }) }));
		expect(okUnset).toMatchObject({ ok: true });
	});

	it("sig_key：已信任 key_id 但包内公钥与库绑定不一致（首次绑定不可改族）", async () => {
		await seed();
		// 另一把私钥冒用已信任 key_id（trusted key_id + 异公钥 = 绑定不一致）
		const { signedArchiveFor: signFor } = await import("../../../src/lifecycle/__tests__/helpers");
		const { generateKeyPair } = await import("../../../src/lifecycle/keygen");
		const impostor = signFor(BYTES, "demo-solution", "0.1.0", { keyPair: generateKeyPair(), keyId: "test.publisher" });
		const r = await verify(vfCtx({ manifest: manifest({ ...manifest().archive, signature: impostor.sig }) }));
		expect(r).toMatchObject({ ok: false, code: "sig_key" });
		expect(r.message).toContain("首次绑定不可改");
	});

	it("unknown_key → needsTrust：staging 不清场语义由编排层保证，此处返回待确认 key 信息", async () => {
		await seed();
		const r = await verify(vfCtx({ manifest: manifest({ ...manifest().archive, signature: STRANGER.sig }) }));
		expect(r).toMatchObject({ ok: false, code: "unknown_key", needsTrust: true, retryable: false });
		expect(r.trust).toMatchObject({ key_id: "stranger.pub", public_key: STRANGER.publicKeyHex });
		expect(r.trust?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
		// 零解压：staging 仍只有原始 tgz（本步不触 extract）
		expect(await fsp.readdir(staging)).toEqual([FILE]);
	});

	it("双层语义分码：验签面抛错 → sig_format（上游 verifyEd25519: 前缀）；返回 false → signature_mismatch", async () => {
		await seed();
		const throwing = await verify(vfCtx({
			verifyEd25519: () => { throw new Error("verifyEd25519: signature not base64"); },
		}));
		expect(throwing).toMatchObject({ ok: false, code: "sig_format" });
		expect(throwing.message).toContain("verifyEd25519: ");
		const falseFace = await verify(vfCtx({ verifyEd25519: () => false }));
		expect(falseFace).toMatchObject({ ok: false, code: "signature_mismatch" });
	});

	it("原语/信任库不可得：验签面缺失或 trustPath 缺失 → fail-closed 拒装（无静默跳过）", async () => {
		await seed();
		const { verifyEd25519: _drop, ...withoutFace } = vfCtx();
		expect((g.crypto ?? {}).verifyEd25519).toBeUndefined();
		const r1 = await verify(withoutFace as VerifyContext);
		expect(r1).toMatchObject({ ok: false, code: "sig_format" });
		expect(r1.message).toContain("fail-closed");
		const { trustPath: _drop2, ...withoutTrust } = vfCtx();
		const r2 = await verify(withoutTrust as VerifyContext);
		expect(r2).toMatchObject({ ok: false, code: "sig_missing" });
		expect(r2.message).toContain("信任库");
	});

	it("tOFU 全链（store 层）：未知 key 确认入信任库后同包重试即过", async () => {
		await seed();
		const manifestUnknown = manifest({ ...manifest().archive, signature: STRANGER.sig });
		expect((await verify(vfCtx({ manifest: manifestUnknown }))).needsTrust).toBe(true);
		// 确认（端点同路径：store.add）
		await createTrustStore(trustPath, { audit: () => {} }).add(STRANGER_KEY.key_id, STRANGER_KEY.public_key);
		const r2 = await verify(vfCtx({ manifest: manifestUnknown }));
		expect(r2.ok).toBe(true);
		expect(r2.message).toContain("stranger.pub");
	});
});

describe("extract（stage=extracting，R1 list→validate→extract 三步）", () => {
	it("合法夹具集成（真实系统 tar）：§2.9 单根包经 --strip-components=1 解压即扁平 staging（不经 rename 归平），两次 exec argv 逐字对齐命令构造", async () => {
		const pkg = join(root, "pkg", "demo-solution-0.1.0");
		await fsp.mkdir(join(pkg, "src"), { recursive: true });
		await fsp.writeFile(join(pkg, "manifest.yaml"), "name: demo-solution\n");
		await fsp.writeFile(join(pkg, "src", "entry.js"), "export default {};\n");
		await fsp.mkdir(staging, { recursive: true });
		const tgz = join(staging, FILE);
		await execFileP("tar", ["-czf", tgz, "-C", join(root, "pkg"), "demo-solution-0.1.0"]);

		const exec = realTarExec();
		const r = await extract(exCtx({ exec }));
		expect(r.stage).toBe("extracting");
		expect(r.ok).toBe(true);
		// 单根直接剥离（--strip-components=1）：包根内容上提一层，安装器全链消费扁平 staging
		expect(await fsp.readFile(join(staging, "manifest.yaml"), "utf8")).toBe("name: demo-solution\n");
		expect(await fsp.readFile(join(staging, "src", "entry.js"), "utf8")).toBe("export default {};\n");
		// AC-2：staging 顶层不存在包络目录 demo-solution-0.1.0/
		expect(await fsp.readdir(staging)).toEqual(["demo-solution-0.1.0.tgz", "manifest.yaml", "src"].sort());
		expect(exec.calls[0]).toEqual(buildListCmd(tgz));
		expect(exec.calls[1]).toEqual(buildExtractCmd(tgz, staging));
	});

	it("flat 布局包（manifest.yaml 在包根）：非 §2.9 单根布局，strip 后 staging 顶层缺 bundle manifest → 明确失败（§5 不猜包根，不再以扁平包兼容为绕过方案）", async () => {
		const flat = join(root, "flat-pkg");
		await fsp.mkdir(flat, { recursive: true });
		await fsp.writeFile(join(flat, "manifest.yaml"), "name: demo-solution\n");
		await fsp.mkdir(staging, { recursive: true });
		const tgz = join(staging, FILE);
		await execFileP("tar", ["-czf", tgz, "-C", flat, "manifest.yaml"]);

		const exec = realTarExec();
		const r = await extract(exCtx({ exec }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(false);
		expect(r.message).toContain("单根");
		// --strip-components=1 剥掉唯一顶层组件：扁平包内容整体消失（tar 语义），不残留半成品
		expect(await fsp.readdir(staging)).toEqual([FILE]);
	});

	it("恶意 listing（symlink + `..` 成员）：validate 段全拒，零解压零落盘（exec 仅 1 次列表调用）", async () => {
		const exec = recordingExec(async () => ({
			code: 0,
			stdout: [
				"-rw-r--r--  0 ever staff    7 10 17 12:00 demo-solution-0.1.0/manifest.yaml",
				"lrwxr-xr-x  0 ever staff    0 10 17 12:00 demo-solution-0.1.0/link -> /etc/passwd",
				"-rw-r--r--  0 ever staff    7 10 17 12:00 ../evil",
			].join("\n"),
			stderr: "",
		}));
		await fsp.mkdir(staging, { recursive: true });
		const r = await extract(exCtx({ exec }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(true);
		expect(r.message).toContain("R1");
		expect(r.message).toContain("零解压");
		expect(r.message).toContain("demo-solution-0.1.0/link");
		expect(exec.calls.length).toBe(1);
		expect(exec.calls[0]).toEqual(buildListCmd(join(staging, FILE)));
		expect(await fsp.readdir(staging)).toEqual([]);
	});

	it("列表命令失败（exit≠0）：ok=false retryable=true，stderr 入 message", async () => {
		const exec = recordingExec(async () => ({ code: 2, stdout: "", stderr: "tar: unrecognized format" }));
		const r = await extract(exCtx({ exec }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(true);
		expect(r.message).toContain("tar: unrecognized format");
		expect(exec.calls.length).toBe(1);
	});

	it("解压命令失败（合法 listing 后 exit≠0）：ok=false retryable=true", async () => {
		const clean = "-rw-r--r--  0 ever staff    7 10 17 12:00 demo-solution-0.1.0/manifest.yaml";
		const exec = recordingExec(async argv => argv[1] === "-xzf"
			? { code: 1, stdout: "", stderr: "tar: cannot extract" }
			: { code: 0, stdout: clean, stderr: "" });
		const r = await extract(exCtx({ exec }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(true);
		expect(r.message).toContain("解压失败");
		expect(exec.calls.length).toBe(2);
	});

	it("铁律②：尾部多空行的 listing 先 trim 再校验，合法成员照常放行", async () => {
		const exec = recordingExec(async () => ({
			code: 0,
			stdout: "-rw-r--r--  0 ever staff    7 10 17 12:00 demo-solution-0.1.0/manifest.yaml\n\n\n",
			stderr: "",
		}));
		// stub exec 不真落盘，预置 §2.9 布局复核消费面（bundle manifest 直达 staging 顶层）
		await fsp.mkdir(staging, { recursive: true });
		await fsp.writeFile(join(staging, "manifest.yaml"), "name: demo-solution\n");
		const r = await extract(exCtx({ exec }));
		expect(r.ok).toBe(true);
		expect(exec.calls.length).toBe(2);
	});

	it("空 listing：退化行=空成员名，fail-closed 拒绝", async () => {
		const exec = recordingExec(async () => ({ code: 0, stdout: "", stderr: "" }));
		const r = await extract(exCtx({ exec }));
		expect(r.ok).toBe(false);
		expect(r.message).toContain("R1");
		expect(exec.calls.length).toBe(1);
	});
});

// ── REG-CS8 体积闸（红队 F1）：解压前复用同一份清单累加，零额外 tar、零解压前即拒；解压后复核兜底 ──
describe("extract REG-CS8 体积闸（清单口径，复用 list 输出，零额外 IO）", () => {
	it("entry_too_large：单条目未压缩 > 50MB → 拒，code=entry_too_large，零解压（exec 仅 1 次列表）", async () => {
		const big = 50 * 1024 * 1024 + 1;
		const exec = recordingExec(async () => ({
			code: 0,
			stdout: [
				"drwxr-xr-x  0 ever staff    0 10 17 12:00 demo-solution-0.1.0/",
				`-rw-r--r--  0 ever staff   ${big} 10 17 12:00 demo-solution-0.1.0/bomb`,
			].join("\n"),
			stderr: "",
		}));
		await fsp.mkdir(staging, { recursive: true });
		const r = await extract(exCtx({ exec }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(false);
		expect(r.code).toBe("entry_too_large");
		expect(r.message).toContain("REG-CS8");
		expect(exec.calls.length).toBe(1); // 复用清单，未触发第二次 tar（extract）
		expect(await fsp.readdir(staging)).toEqual([]); // 零落盘
	});

	it("unpacked_too_large：未压缩总体积 > MAX_UNPACKED_BYTES（单条目安全）→ 拒，code=unpacked_too_large，零解压", async () => {
		const safe = 40 * 1024 * 1024;
		const n = Math.ceil((MAX_UNPACKED_BYTES + 1) / safe);
		const lines: string[] = [];
		for (let i = 0; i < n; i++)
			lines.push(`-rw-r--r--  0 ever staff   ${safe} 10 17 12:00 demo-solution-0.1.0/f${i}`);
		const exec = recordingExec(async () => ({ code: 0, stdout: lines.join("\n"), stderr: "" }));
		await fsp.mkdir(staging, { recursive: true });
		const r = await extract(exCtx({ exec }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(false);
		expect(r.code).toBe("unpacked_too_large");
		expect(exec.calls.length).toBe(1);
	});

	it("too_many_entries：条目数 > 5000 → 拒，code=too_many_entries，零解压", async () => {
		const n = 5000 + 1;
		const lines: string[] = [];
		for (let i = 0; i < n; i++)
			lines.push(`-rw-r--r--  0 ever staff    1 10 17 12:00 demo-solution-0.1.0/f${i}`);
		const exec = recordingExec(async () => ({ code: 0, stdout: lines.join("\n"), stderr: "" }));
		await fsp.mkdir(staging, { recursive: true });
		const r = await extract(exCtx({ exec }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(false);
		expect(r.code).toBe("too_many_entries");
		expect(exec.calls.length).toBe(1);
	});

	it("合法清单（成员数/总体积/单条目均安全）→ 越过体积闸，继续到 extract 步（exec.calls===2）", async () => {
		// 真实系统 tar 解压此合法清单（list 成功→volume 通过→extract 真解压）
		const realExec = realTarExec();
		await fsp.mkdir(staging, { recursive: true });
		const pkg = join(root, "pkg", "demo-solution-0.1.0");
		await fsp.mkdir(join(pkg, "src"), { recursive: true });
		await fsp.writeFile(join(pkg, "manifest.yaml"), "name: demo-solution\n");
		await fsp.writeFile(join(pkg, "src", "entry.js"), "export default {};\n");
		const tgz = join(staging, FILE);
		await execFileP("tar", ["-czf", tgz, "-C", join(root, "pkg"), "demo-solution-0.1.0"]);
		// 用真实 tar 回放同一 tgz 的 list/extract：list 输出即上面构造的合法形态
		const r = await extract(exCtx({ exec: realExec }));
		expect(r.ok).toBe(true);
		expect(realExec.calls.length).toBe(2); // list + extract 各一次，体积闸未重复跑 tar
	});
});

describe("extract REG-CS8 解压后复核（清单瞒报兜底：实际磁盘占用超过上限 → 拒）", () => {
	it("清单口径小（通过 volume 闸）但 stat 面报告实际占用超大 → 解压后复核拒，code=unpacked_too_large", async () => {
		// 注入 stat 面：一切文件都报 1GB（模拟解压炸弹绕过清单口径）；list 给一份小清单骗过 volume 闸
		const hugeStat: FsFace = {
			...nodeFsFace(),
			stat: async () => ({ size: 1024 * 1024 * 1024 }),
		};
		g.fs = hugeStat;
		await fsp.mkdir(staging, { recursive: true });
		await fsp.writeFile(join(staging, "manifest.yaml"), "name: demo-solution\n"); // 复核须读到的真实小文件
		const exec = recordingExec(async argv => argv[1] === "-xzf"
			? { code: 0, stdout: "", stderr: "" } // 解压步：no-op（不真解压，靠 stat 面模拟实际占用）
			: { code: 0, stdout: "-rw-r--r--  0 ever staff    1 10 17 12:00 demo-solution-0.1.0/manifest.yaml", stderr: "" });
		const r = await extract(exCtx({ exec }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(false);
		expect(r.code).toBe("unpacked_too_large");
		expect(r.message).toContain("REG-CS8");
		expect(r.message).toContain("瞒报");
	});

	it("stat 面缺失 → 复核降级跳过（清单口径已先拦，不误杀正常包）", async () => {
		// nodeFsFace 无 stat：recheck 应 ok 跳过；用真实小包验证不误杀
		await fsp.mkdir(staging, { recursive: true });
		const pkg = join(root, "pkg2", "demo-solution-0.1.0");
		await fsp.mkdir(pkg, { recursive: true });
		await fsp.writeFile(join(pkg, "manifest.yaml"), "name: demo-solution\n");
		const tgz = join(staging, FILE);
		await execFileP("tar", ["-czf", tgz, "-C", join(root, "pkg2"), "demo-solution-0.1.0"]);
		const r = await extract(exCtx({ exec: realTarExec() }));
		expect(r.ok).toBe(true); // 无 stat 面正常包照常通过（复核跳过而非失败）
	});
});

// B-11/C2-31 安装期复核：包内 api/<name>-<version>/manifest.yaml 是 oj 原生清单（desc 必填，
// serve 装配 parse_one 消费面），与 C2 Form A 的 summary 字段由构建期映射（ojm build --bundle
// 写入并核对）；安装期只验不写——写等于掩盖上游不一致（映射被篡改的包必须拒装）。
// 纯函数与 packages/cli 侧 bundle.ts checkModuleManifest 双端 DRY 于夹具（preflight 同纪律）。
describe("checkModuleManifest（C2-31 安装期复核纯函数：C2 manifest ↔ 包内 oj 原生清单）", () => {
	const c2 = { name: "demo-solution", version: "0.1.0", summary: "演示方案 Demo — émoji 🎉" };
	const native = { name: "demo-solution", desc: "演示方案 Demo — émoji 🎉", version: "0.1.0" };

	it("合法：name/version 三方一致、desc 非空、七键之内 → ok", () => {
		expect(checkModuleManifest(c2, native, "demo-solution", "0.1.0")).toEqual({ ok: true });
	});

	it("summary 缺省（C2 侧无映射真源）→ 拒", () => {
		const r = checkModuleManifest({ name: "demo-solution", version: "0.1.0" }, native, "demo-solution", "0.1.0");
		expect(r.ok).toBe(false);
		expect(!r.ok && r.message).toContain("summary");
	});

	it("desc 缺失 → 拒（oj Manifest 必填字段，serve 装配即炸）", () => {
		const r = checkModuleManifest(c2, { name: "demo-solution", version: "0.1.0" }, "demo-solution", "0.1.0");
		expect(r.ok).toBe(false);
		expect(!r.ok && r.message).toContain("desc");
	});

	it("desc 为空白串 → 拒（oj 原生 desc 语义：非空描述）", () => {
		const r = checkModuleManifest(c2, { ...native, desc: "   " }, "demo-solution", "0.1.0");
		expect(r.ok).toBe(false);
	});

	it("desc !== summary → 放行（等值要求已于 2026-10-21 移除：desc 只是模块描述，非安全边界）", () => {
		const r = checkModuleManifest(c2, { ...native, desc: "另一个描述" }, "demo-solution", "0.1.0");
		expect(r.ok).toBe(true);
	});

	it("name 或 version 与包身份不一致 → 拒", () => {
		expect(checkModuleManifest(c2, { ...native, name: "other" }, "demo-solution", "0.1.0").ok).toBe(false);
		expect(checkModuleManifest(c2, { ...native, version: "0.2.0" }, "demo-solution", "0.1.0").ok).toBe(false);
	});

	it("白名单外键（七键 name/desc/version/config/db/tables/deps 之外）→ 拒（OJ-X 红线）", () => {
		const r = checkModuleManifest(c2, { ...native, evil: "x" }, "demo-solution", "0.1.0");
		expect(r.ok).toBe(false);
		expect(!r.ok && r.message).toContain("evil");
	});

	it("七键之内可选键（config/db/tables/deps）放行", () => {
		const rich = { ...native, tables: ["note"], deps: { _platform: ">=0.1.0" } };
		expect(checkModuleManifest(c2, rich, "demo-solution", "0.1.0")).toEqual({ ok: true });
	});

	it("native 非键值对象 → 拒（fail-closed 不猜）", () => {
		for (const bad of [null, "text", 42, ["demo-solution"]]) {
			expect(checkModuleManifest(c2, bad, "demo-solution", "0.1.0").ok).toBe(false);
		}
	});
});

describe("extract C2-31 安装期复核（B-11：api 段声明与包内原生清单互相钉住）", () => {
	beforeEach(() => {
		g.yaml = { parse: async (t: string) => JSON.parse(t) };
	});

	afterEach(() => {
		g.yaml = undefined;
	});

	/** 组装 §2.9 单根包并 tar 真打包（含 api 模块目录：原生清单 + routes.js + 迁移 SQL） */
	async function seedBundle(opts: { withApi?: boolean, nativeManifest?: unknown } = {}): Promise<string> {
		const pkg = join(root, "pkg", "demo-solution-0.1.0");
		if (opts.withApi !== false) {
			const apiDir = join(pkg, "api", "demo-solution-0.1.0", "migrations");
			await fsp.mkdir(apiDir, { recursive: true });
			const nm = opts.nativeManifest ?? { name: "demo-solution", desc: "演示方案 Demo", version: "0.1.0" };
			await fsp.writeFile(join(pkg, "api", "demo-solution-0.1.0", "manifest.yaml"), JSON.stringify(nm));
			await fsp.writeFile(join(pkg, "api", "demo-solution-0.1.0", "routes.js"), "export {};\n");
			await fsp.writeFile(join(pkg, "api", "demo-solution-0.1.0", "migrations", "0001__init.sql"), "CREATE TABLE note (id INTEGER PRIMARY KEY);\n");
		}
		await fsp.mkdir(join(pkg, "web", "modules", "demo-solution", "0.1.0"), { recursive: true });
		await fsp.writeFile(join(pkg, "manifest.yaml"), JSON.stringify({ name: "demo-solution", version: "0.1.0", summary: "演示方案 Demo", api: { prefix: "/api/demo-solution" } }));
		await fsp.writeFile(join(pkg, "web", "modules", "demo-solution", "0.1.0", "entry.js"), "export {};\n");
		await fsp.mkdir(staging, { recursive: true });
		const tgz = join(staging, FILE);
		await execFileP("tar", ["-czf", tgz, "-C", join(root, "pkg"), "demo-solution-0.1.0"]);
		return tgz;
	}

	function c2Manifest(): any {
		return { name: "demo-solution", version: "0.1.0", summary: "演示方案 Demo", archive: { file: FILE, sha256: shaOf(BYTES), size: BYTES.byteLength }, api: { prefix: "/api/demo-solution" } };
	}

	it("api 段声明 + 包内原生清单合法（desc === summary）→ extract ok", async () => {
		await seedBundle();
		const r = await extract(exCtx({ manifest: c2Manifest(), exec: realTarExec() }));
		expect(r.ok).toBe(true);
		// FR-3 四路径断言：解压后 staging 直接为 §2.9 扁平布局（strip 剥离，非 rename 归平）
		await fsp.access(join(staging, "manifest.yaml")); // bundle 级 manifest
		await fsp.access(join(staging, "api", "demo-solution-0.1.0", "manifest.yaml")); // api 段原生清单
		await fsp.access(join(staging, "api", "demo-solution-0.1.0", "routes.js")); // migrate svc 物化与 lockCommit rename 的消费面
		await fsp.access(join(staging, "web", "modules", "demo-solution", "0.1.0", "entry.js")); // web entry
		// staging 顶层不存在包络目录 demo-solution-0.1.0/
		expect(await fsp.readdir(staging)).not.toContain("demo-solution-0.1.0");
	});

	it("manifest 声明 api 段而包内 api/<name>-<version>/ 缺失 → C2-31 拒（retryable=false）", async () => {
		await seedBundle({ withApi: false });
		const r = await extract(exCtx({ manifest: c2Manifest(), exec: realTarExec() }));
		expect(r.ok).toBe(false);
		expect(r.retryable).toBe(false);
		expect(r.message).toContain("C2-31");
	});

	it("包内原生清单 desc !== summary → 放行（等值校验已移除）", async () => {
		await seedBundle({ nativeManifest: { name: "demo-solution", desc: "另一个描述", version: "0.1.0" } });
		const r = await extract(exCtx({ manifest: c2Manifest(), exec: realTarExec() }));
		expect(r.ok).toBe(true);
	});
});
