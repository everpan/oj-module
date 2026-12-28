// BDD：产品维护人清单（20261225-1630 四方评审修正裁决）。
// 授权真源 = market_product_maintainer(product, user_id)；签名身份经
// market_owner_key(key_id, public_key) 三元组还原为 user_id，不再按首发 key 绑定。

import type { MarketEnv } from "../../src/oj-market/api/api";
import { createHash } from "node:crypto";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultTestKey, nodeVerifyEd25519, signedArchiveFor } from "../../../src/lifecycle/__tests__/helpers";
import { generateKeyPair } from "../../../src/lifecycle/keygen";
import { createTrustStore } from "../../src/app/api/_platform/_lifecycle/trust";
import { invalidateAllUsers } from "../../src/app/api/_platform/_shared/service/infra/access";
import { createMarketApi, marketEnv } from "../../src/oj-market/api/api";
import { installDb } from "../fixture";

const g = globalThis as any;

function hexToBytes(hex: string): Uint8Array {
	const out = new Uint8Array(hex.length / 2);
	for (let i = 0; i < out.length; i++)
		out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	return out;
}

const ARCHIVE = new TextEncoder().encode("demo-archive-bytes\n");
const SHA256 = createHash("sha256").update(ARCHIVE).digest("hex");
const TEST_KEY = defaultTestKey();
const KEY_ID = "test.publisher";
const FILE = "demo-solution-0.1.0.tgz";
const MANIFEST = { name: "demo-solution", version: "0.1.0", summary: "演示方案" };

let root: string;
let cdnDir: string;
let trustPath: string;
let dbo: any;
let last: { status: number, msg?: string, data?: unknown } | null = null;

function makeEnv(overrides: Partial<MarketEnv> = {}): MarketEnv {
	return {
		...marketEnv(),
		staging: join(root, "modules", ".staging"),
		trustPath,
		cdnDir,
		exec: {
			run: async (argv: string[]) => {
				if (argv[0] === "tar" && argv[1] === "-tvzf")
					return { code: 0, stdout: "-rw-r--r-- 0/0 200 2026-01-01 00:00 manifest.yaml\n", stderr: "" };
				if (argv[0] === "tar" && argv[1] === "-xzf") {
					await fsp.mkdir(argv[argv.indexOf("-C") + 1]!, { recursive: true });
					await fsp.writeFile(join(argv[argv.indexOf("-C") + 1]!, "manifest.yaml"), JSON.stringify({ ...MANIFEST, version: g.manifestVersion ?? MANIFEST.version }));
				}
				return { code: 0, stdout: "", stderr: "" };
			},
		} as any,
		sha256Hex: d => createHash("sha256").update(d).digest("hex"),
		verifyEd25519: nodeVerifyEd25519,
		...overrides,
	};
}

function seedUser(uid: number, username: string, role = "publisher") {
	dbo.prepare("INSERT OR IGNORE INTO users (id, username, password_hash, avatar_base64, source, must_change, is_forbidden, activated) VALUES (?, ?, 'x', '', 'local', 0, 0, 1)").run(uid, username);
	dbo.prepare("INSERT OR IGNORE INTO sys_user_role (user_id, role_name) VALUES (?, ?)").run(uid, role);
}

function seedBoundKey(uid: number, keyId: string, publicKeyHex: string) {
	dbo.prepare("INSERT INTO market_owner_key (user_id, key_id, public_key, created_at) VALUES (?, ?, ?, 0)").run(uid, keyId, publicKeyHex);
}

async function upload(api: ReturnType<typeof createMarketApi>, userId: number, keyId = KEY_ID, keyPair = TEST_KEY, version = "0.1.0") {
	g.manifestVersion = version;
	const sig = new TextEncoder().encode(JSON.stringify(signedArchiveFor(ARCHIVE, "demo-solution", version, { keyPair, keyId }).sig));
	g.http = { user: { id: userId }, query: { name: `demo-solution-${version}.tgz` }, files: [{}, {}], file: async (i: number) => (i === 0 ? ARCHIVE : sig) };
	await api.upload.post();
	return last!;
}

beforeEach(async () => {
	root = await fsp.mkdtemp(join(tmpdir(), "ojm-maintainers-"));
	cdnDir = join(root, "cdn");
	trustPath = join(root, "modules", ".solutions", "trusted-keys.yaml");
	await fsp.mkdir(cdnDir, { recursive: true });
	g.fs = {
		writeFile: (p: string, d: Uint8Array) => fsp.writeFile(p, d),
		readFile: (p: string) => fsp.readFile(p),
		mkdir: (p: string, o: unknown) => fsp.mkdir(p, o as any),
		remove: (p: string, o: unknown) => fsp.rm(p, o as any),
		rename: (a: string, b: string) => fsp.rename(a, b),
		copyFile: (a: string, b: string) => fsp.copyFile(a, b),
		readdir: (p: string) => fsp.readdir(p),
	};
	dbo = installDb();
	seedUser(1, "admin", "superadmin");
	seedUser(2, "alice", "publisher");
	seedUser(3, "bob", "publisher");
	seedUser(4, "carol", "viewer");
	await createTrustStore(trustPath, { audit: () => {}, fingerprintOf: pk => createHash("sha256").update(hexToBytes(pk)).digest("hex") }).add(KEY_ID, TEST_KEY.publicKeyHex);
	g.yaml = { parse: async (t: string) => JSON.parse(t) };
	g.json = {
		ok: (data: unknown) => { last = { status: 200, data }; },
		fail: (status: number, msg: string) => { last = { status, msg }; },
		header: () => {},
	};
	last = null;
});

afterEach(async () => {
	g.fs = undefined;
	g.http = undefined;
	g.json = undefined;
	g.yaml = undefined;
	g.db = undefined;
	g.manifestVersion = undefined;
	invalidateAllUsers();
	await fsp.rm(root, { recursive: true, force: true });
});

describe("产品维护人清单：端点与判权", () => {
	it("superadmin 可添加/列出/删除维护人，非 superadmin 403", async () => {
		const api = createMarketApi(makeEnv());
		g.http = { user: { id: 2 } };
		await api.maintainers.post();
		expect(last?.status).toBe(403);

		g.http = { user: { id: 1 }, body: { product: "demo-solution", user_id: 2 } };
		await api.maintainers.post();
		expect(last?.status).toBe(200);
		g.http = { user: { id: 1 }, body: { product: "demo-solution", user_id: 3 } };
		await api.maintainers.post();
		expect(last?.status).toBe(200);

		g.http = { user: { id: 1 }, query: { product: "demo-solution" } };
		await api.maintainers.get();
		expect(last?.status).toBe(200);
		expect((last?.data as any).list.map((r: any) => r.user_id)).toContain(2);
		// 选人候选：仅 publisher/superadmin 且未禁用（排除 viewer=4）
		expect((last?.data as any).candidates.map((r: any) => r.id).sort()).toEqual([1, 2, 3]);

		g.http = { user: { id: 1 }, query: { product: "demo-solution", user_id: 2 } };
		await api.maintainers.del();
		expect(last?.status).toBe(200);
	});

	it("加清单前无 publisher 角色 → 400", async () => {
		const api = createMarketApi(makeEnv());
		g.http = { user: { id: 1 }, body: { product: "demo-solution", user_id: 4 } };
		await api.maintainers.post();
		expect(last?.status).toBe(400);
	});

	it("换人接手：非首发维护人用自己 key 上传 200（不再首发 409）", async () => {
		const api = createMarketApi(makeEnv());
		const other = generateKeyPair();
		const otherKeyId = "demo-solution.bob";
		// 首发行由 alice 的 key 签出
		seedBoundKey(2, KEY_ID, TEST_KEY.publicKeyHex);
		dbo.prepare("INSERT INTO market_release (product, version, key_id, sha256, size, published_at, published_at_source, yanked, first_seen_at) VALUES ('demo-solution','0.0.1',?,?,?,0,'upload',0,0)").run(KEY_ID, SHA256, ARCHIVE.byteLength);
		await createTrustStore(trustPath, { audit: () => {}, fingerprintOf: pk => createHash("sha256").update(hexToBytes(pk)).digest("hex") }).add(otherKeyId, other.publicKeyHex);
		seedBoundKey(3, otherKeyId, other.publicKeyHex);
		// bob 加入维护人清单
		g.http = { user: { id: 1 }, body: { product: "demo-solution", user_id: 3 } };
		await api.maintainers.post();
		expect(last?.status).toBe(200);

		const sig = new TextEncoder().encode(JSON.stringify({ ...signedArchiveFor(ARCHIVE, "demo-solution", "0.1.0", { keyPair: other }).sig, key_id: otherKeyId }));
		g.http = { user: { id: 3 }, query: { name: FILE }, files: [{}, {}], file: async (i: number) => (i === 0 ? ARCHIVE : sig) };
		await api.upload.post();
		expect(last?.status).toBe(200);
	});

	it("publisher 不在清单 → 403；网页上传不得借用他人 key", async () => {
		const api = createMarketApi(makeEnv());
		seedBoundKey(2, KEY_ID, TEST_KEY.publicKeyHex);
		g.http = { user: { id: 1 }, body: { product: "demo-solution", user_id: 2 } };
		await api.maintainers.post();

		// bob 是 publisher 但不在清单，用 alice 的 key 签名 → 403
		expect((await upload(api, 3)).status).toBe(403);
		// alice 在清单，但借用未绑定到她的 key 签名 → 403
		const other = generateKeyPair();
		expect((await upload(api, 2, "demo-solution.rogue", other)).status).toBe(403);
	});

	it("jWT sub 为数字字符串时 assertLoginPublisher 放行 superadmin；非法 id 仍被拒", async () => {
		const api = createMarketApi(makeEnv());
		expect((await upload(api, "1" as unknown as number)).status).toBe(200);
		expect((await upload(api, "not-a-number" as unknown as number)).status).toBe(403);
	});

	it("离职删用户后清单与 key 绑定清除，旧 key 再上传 403", async () => {
		const api = createMarketApi(makeEnv());
		seedBoundKey(2, KEY_ID, TEST_KEY.publicKeyHex);
		g.http = { user: { id: 1 }, body: { product: "demo-solution", user_id: 2 } };
		await api.maintainers.post();
		expect((await upload(api, 2)).status).toBe(200);

		// 删除用户（复用 deleteUser 领域服务）
		const { deleteUser } = await import("../../src/app/api/_platform/_shared/service/domain/users");
		await deleteUser(1, 2);
		const m = dbo.prepare("SELECT * FROM market_product_maintainer WHERE product='demo-solution' AND user_id=2").all();
		expect(m).toHaveLength(0);
		const k = dbo.prepare("SELECT * FROM market_owner_key WHERE key_id=?").all(KEY_ID);
		expect(k).toHaveLength(0);
		expect((await upload(api, 2)).status).toBe(403);
		// 历史发布行不动
		expect(dbo.prepare("SELECT * FROM market_release WHERE product='demo-solution'").all()).toHaveLength(1);
	});

	it("至少保留一名维护人：摘除最后一个 → 409", async () => {
		const api = createMarketApi(makeEnv());
		g.http = { user: { id: 1 }, body: { product: "demo-solution", user_id: 2 } };
		await api.maintainers.post();
		g.http = { user: { id: 1 }, query: { product: "demo-solution", user_id: 2 } };
		await api.maintainers.del();
		expect(last?.status).toBe(409);
	});

	it("gET maintainers 返回 product 的发布 key 与绑定用户（未绑定标 null）", async () => {
		const api = createMarketApi(makeEnv());
		dbo.prepare("INSERT INTO market_release (product, version, key_id, sha256, size, published_at, published_at_source, yanked, first_seen_at, sig_public_key) VALUES ('demo-solution','0.0.1',?,?,?,0,'upload',0,0,?)").run(KEY_ID, SHA256, ARCHIVE.byteLength, TEST_KEY.publicKeyHex);
		dbo.prepare("INSERT INTO market_release (product, version, key_id, sha256, size, published_at, published_at_source, yanked, first_seen_at, sig_public_key) VALUES ('demo-solution','0.0.2',?,?,?,0,'upload',0,0,?)").run("demo-solution.bob", SHA256, ARCHIVE.byteLength, TEST_KEY.publicKeyHex);
		seedBoundKey(2, KEY_ID, TEST_KEY.publicKeyHex);
		g.http = { user: { id: 1 }, query: { product: "demo-solution" } };
		await api.maintainers.get();
		expect(last?.status).toBe(200);
		const keys = (last?.data as any).keys as any[];
		expect(keys).toHaveLength(2);
		expect(keys.find(k => k.key_id === KEY_ID)).toMatchObject({ bound_user_id: 2, bound_username: "alice", public_key: TEST_KEY.publicKeyHex });
		expect(keys.find(k => k.key_id === "demo-solution.bob")).toMatchObject({ bound_user_id: null, bound_username: null });
	});

	it("superadmin 代绑/换人改绑发布 key（离职交接），非 superadmin 403、公钥须与发布记录一致", async () => {
		const api = createMarketApi(makeEnv());
		dbo.prepare("INSERT INTO market_release (product, version, key_id, sha256, size, published_at, published_at_source, yanked, first_seen_at, sig_public_key) VALUES ('demo-solution','0.0.1',?,?,?,0,'upload',0,0,?)").run(KEY_ID, SHA256, ARCHIVE.byteLength, TEST_KEY.publicKeyHex);
		seedBoundKey(2, KEY_ID, TEST_KEY.publicKeyHex);
		// 非 superadmin 不可代绑
		g.http = { user: { id: 2 }, body: { key_id: KEY_ID, user_id: 3 } };
		await api.maintainers["bind-key"].post();
		expect(last?.status).toBe(403);
		// superadmin 改绑给 bob（公钥从已发布记录取）
		g.http = { user: { id: 1 }, body: { key_id: KEY_ID, user_id: 3 } };
		await api.maintainers["bind-key"].post();
		expect(last?.status).toBe(200);
		expect(last?.data).toMatchObject({ ok: true, key_id: KEY_ID, user_id: 3, rebound: true });
		expect(dbo.prepare("SELECT user_id, public_key FROM market_owner_key WHERE key_id=?").get(KEY_ID)).toMatchObject({ user_id: 3, public_key: TEST_KEY.publicKeyHex });
		// 调包公钥被拒
		const other = generateKeyPair();
		g.http = { user: { id: 1 }, body: { key_id: KEY_ID, user_id: 3, public_key: other.publicKeyHex } };
		await api.maintainers["bind-key"].post();
		expect(last?.status).toBe(400);
		// superadmin 解绑
		g.http = { user: { id: 1 }, query: { key_id: KEY_ID } };
		await api["owner-key"].del();
		expect(last?.status).toBe(200);
		expect(last?.data).toMatchObject({ unbound: true });
		expect(dbo.prepare("SELECT * FROM market_owner_key WHERE key_id=?").get(KEY_ID)).toBeUndefined();
	});

	it("多人同时开发维护同一产品：存量多 key 一并播种，各自持 key 发布不同版本", async () => {
		const api = createMarketApi(makeEnv());
		const other = generateKeyPair();
		const otherKeyId = "demo-solution.bob";
		// 存量产品已有两名开发者分别签出的发布行，维护人清单尚未播种
		dbo.prepare("INSERT INTO market_release (product, version, key_id, sha256, size, published_at, published_at_source, yanked, first_seen_at, sig_public_key) VALUES ('demo-solution','0.0.1',?,?,?,0,'upload',0,0,?)").run(KEY_ID, SHA256, ARCHIVE.byteLength, TEST_KEY.publicKeyHex);
		dbo.prepare("INSERT INTO market_release (product, version, key_id, sha256, size, published_at, published_at_source, yanked, first_seen_at, sig_public_key) VALUES ('demo-solution','0.0.2',?,?,?,0,'upload',0,0,?)").run(otherKeyId, SHA256, ARCHIVE.byteLength, other.publicKeyHex);
		seedBoundKey(2, KEY_ID, TEST_KEY.publicKeyHex);
		seedBoundKey(3, otherKeyId, other.publicKeyHex);
		await createTrustStore(trustPath, { audit: () => {}, fingerprintOf: pk => createHash("sha256").update(hexToBytes(pk)).digest("hex") }).add(otherKeyId, other.publicKeyHex);
		g.http = { user: { id: 1 }, query: { product: "demo-solution" } };
		await api.maintainers.get();
		expect(last?.status).toBe(200);
		expect((last?.data as any).list.map((r: any) => r.user_id).sort()).toEqual([2, 3]);
		expect((last?.data as any).keys.map((k: any) => k.key_id).sort()).toEqual([KEY_ID, otherKeyId].sort());
		// 两人各自持自己的 key 同时维护/发布同一产品
		expect((await upload(api, 2, KEY_ID, TEST_KEY, "0.1.0")).status).toBe(200);
		expect((await upload(api, 3, otherKeyId, other, "0.1.1")).status).toBe(200);
	});

	it("离职摘除后历史发布行不会把被摘除者重新播种回维护人清单", async () => {
		const api = createMarketApi(makeEnv());
		const other = generateKeyPair();
		const otherKeyId = "demo-solution.bob";
		dbo.prepare("INSERT INTO market_release (product, version, key_id, sha256, size, published_at, published_at_source, yanked, first_seen_at, sig_public_key) VALUES ('demo-solution','0.0.1',?,?,?,0,'upload',0,0,?)").run(KEY_ID, SHA256, ARCHIVE.byteLength, TEST_KEY.publicKeyHex);
		dbo.prepare("INSERT INTO market_release (product, version, key_id, sha256, size, published_at, published_at_source, yanked, first_seen_at, sig_public_key) VALUES ('demo-solution','0.0.2',?,?,?,0,'upload',0,0,?)").run(otherKeyId, SHA256, ARCHIVE.byteLength, other.publicKeyHex);
		seedBoundKey(2, KEY_ID, TEST_KEY.publicKeyHex);
		seedBoundKey(3, otherKeyId, other.publicKeyHex);
		await createTrustStore(trustPath, { audit: () => {}, fingerprintOf: pk => createHash("sha256").update(hexToBytes(pk)).digest("hex") }).add(otherKeyId, other.publicKeyHex);
		// 首次播种出两名维护人
		g.http = { user: { id: 1 }, query: { product: "demo-solution" } };
		await api.maintainers.get();
		expect((last?.data as any).list.map((r: any) => r.user_id).sort()).toEqual([2, 3]);
		// 离职摘除 alice
		g.http = { user: { id: 1 }, query: { product: "demo-solution", user_id: 2 } };
		await api.maintainers.del();
		expect(last?.status).toBe(200);
		// 接手人继续发布触发播种对账：alice 不得复活，bob 放行，alice 旧 key 403
		expect((await upload(api, 3, otherKeyId, other, "0.1.0")).status).toBe(200);
		expect((await upload(api, 2, KEY_ID, TEST_KEY, "0.1.1")).status).toBe(403);
		g.http = { user: { id: 1 }, query: { product: "demo-solution" } };
		await api.maintainers.get();
		expect((last?.data as any).list.map((r: any) => r.user_id)).toEqual([3]);
	});
});
