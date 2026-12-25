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
					await fsp.writeFile(join(argv[argv.indexOf("-C") + 1]!, "manifest.yaml"), JSON.stringify(MANIFEST));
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

async function upload(api: ReturnType<typeof createMarketApi>, userId: number, _keyId = KEY_ID, keyPair = TEST_KEY) {
	const sig = new TextEncoder().encode(JSON.stringify(signedArchiveFor(ARCHIVE, "demo-solution", "0.1.0", { keyPair }).sig));
	g.http = { user: { id: userId }, query: { name: FILE }, files: [{}, {}], file: async (i: number) => (i === 0 ? ARCHIVE : sig) };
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
});
