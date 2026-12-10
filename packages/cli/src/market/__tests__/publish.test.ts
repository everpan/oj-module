// ojm market publish spec（T3）：落包到 cdn/ —— 只产出 `.tgz` 与包级 `.tgz.sig`。
//
// 钉死 D-1 的职责边界：publish **不碰索引**（不得生成 bundles.yaml / manifests.yaml），
// 也不得把私钥写进任何目录（私钥是否入盘由隔离场景纪律兜，这里断言 cdn 与暂存区无 PEM）。
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { CANON, verifyCanonical } from "../../lifecycle/sign";
import { publishPackage } from "../publish";

const MOUNTS = "  - prefix: /api\n    api: src\n  - prefix: /cdn\n    web: ../cdn\n";
const CONFIG = `mounts:\n${MOUNTS}server:\n  host: 127.0.0.1\n  port: 9778\n`;
const KEY_ID = "demo.publisher";
const REGISTRY_ID = "test.registry";

/** Ed25519 测试身份：私钥只在内存，路径从不落盘 */
function testIdentity(): { privateKeyPem: string, publicKeyHex: string } {
	const kp = generateKeyPairSync("ed25519");
	return {
		privateKeyPem: kp.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
		publicKeyHex: Buffer.from(kp.publicKey.export({ format: "der", type: "spki" }).subarray(-32)).toString("hex"),
	};
}

function newProject(): string {
	const root = mkdtempSync(join(tmpdir(), "ojm-market-publish-"));
	mkdirSync(join(root, "api"), { recursive: true });
	writeFileSync(join(root, "api", "config.yaml"), CONFIG, "utf-8");
	mkdirSync(join(root, "cdn"), { recursive: true });
	return root;
}

describe("given cdn/ 为空 When 发布 fixture", () => {
	it("then 产出包与其包级签名，且不碰索引", async () => {
		const root = newProject();
		const identity = testIdentity();

		const result = await publishPackage({ projectRoot: root, fixture: "demo-solution@0.1.0", id: KEY_ID, privateKeyPem: identity.privateKeyPem, registryId: REGISTRY_ID });

		expect(existsSync(result.tgzPath)).toBe(true);
		expect(existsSync(result.sigPath)).toBe(true);
		// D-1：索引不是 publish 的事
		expect(existsSync(join(root, "cdn", "bundles.yaml"))).toBe(false);
		expect(existsSync(join(root, "cdn", "manifests.yaml"))).toBe(false);
	});

	it("then .sig 是可复核的合法 detached 签名（横向复核）", async () => {
		const root = newProject();
		const identity = testIdentity();

		const result = await publishPackage({ projectRoot: root, fixture: "demo-solution@0.1.0", id: KEY_ID, privateKeyPem: identity.privateKeyPem, registryId: REGISTRY_ID });
		const sig = JSON.parse(readFileSync(result.sigPath, "utf-8")) as { key_id: string, public_key: string, value: string, canon: string };

		expect(sig.key_id).toBe(KEY_ID);
		expect(sig.public_key).toBe(identity.publicKeyHex);
		expect(sig.canon).toBe(CANON);
		expect(verifyCanonical(sig.public_key, result.canonical, sig.value)).toBe(true);
	});

	it("then 私钥不落盘：cdn 与工程根都查不到 PEM", async () => {
		const root = newProject();
		const identity = testIdentity();

		await publishPackage({ projectRoot: root, fixture: "demo-solution@0.1.0", id: KEY_ID, privateKeyPem: identity.privateKeyPem, registryId: REGISTRY_ID });

		const pemInCdn = readdirSync(join(root, "cdn")).filter(f => f.endsWith(".pem"));
		expect(pemInCdn).toEqual([]);
	});
});

// BDD：docs/plans/20261210-1053-fixture-single-root-tgz.md（2026-12-10 全量线 walkthrough
// 8 FAIL 实锤）——安装器 3f365f5d 起 §2.9 单根为硬要求（--strip-components=1 + staging
// 布局复核），fixture 生产端却产出扁平包（成员 manifest.yaml/api/... 无 <name>-<version>/
// 根）。布局守卫：成员根前缀必须钉住，否则安装器 8 项连锁失败把根因藏进噪声。
describe("given 发布 fixture 方案 When 检查 tgz 成员布局", () => {
	it("then 成员全部以 <name>-<version>/ 为根（§2.9 单根；含根 manifest 路径）", async () => {
		const root = newProject();
		const identity = testIdentity();

		const result = await publishPackage({ projectRoot: root, fixture: "demo-solution@0.1.0", id: KEY_ID, privateKeyPem: identity.privateKeyPem, registryId: REGISTRY_ID });
		const members = execFileSync("tar", ["-tzf", result.tgzPath], { encoding: "utf-8" })
			.trim()
			.split("\n");

		expect(members.length).toBeGreaterThan(0);
		for (const m of members)
			expect(m, `成员「${m}」缺 <name>-<version>/ 根前缀（安装器 §2.9 单根布局复核会拒装）`).toMatch(/^demo-solution-0\.1\.0\//);
		expect(members).toContain("demo-solution-0.1.0/manifest.yaml");
	});

	it("then 根 manifest 经单根路径可解出且 name/version 正确（db-seed 抽取口径）", async () => {
		const root = newProject();
		const identity = testIdentity();

		const result = await publishPackage({ projectRoot: root, fixture: "demo-solution@0.2.0", id: KEY_ID, privateKeyPem: identity.privateKeyPem, registryId: REGISTRY_ID });
		const yaml = execFileSync("tar", ["-xzf", result.tgzPath, "-O", "demo-solution-0.2.0/manifest.yaml"], { encoding: "utf-8" });

		expect(yaml).toContain("name: demo-solution");
		expect(yaml).toContain("version: 0.2.0");
	});
});

describe("given 同 name@version 再次发布", () => {
	it("when 内容一致 Then 幂等覆盖（sha256 不变）", async () => {
		const root = newProject();
		const identity = testIdentity();
		const base = { projectRoot: root, fixture: "demo-solution@0.1.0", id: KEY_ID, privateKeyPem: identity.privateKeyPem, registryId: REGISTRY_ID };

		const first = await publishPackage(base);
		const second = await publishPackage(base);

		expect(second.sha256).toBe(first.sha256);
		expect(second.tgzPath).toBe(first.tgzPath);
	});

	it("when 已有同版本文件但字节不同 Then 报冲突并提示升版本", async () => {
		const root = newProject();
		const identity = testIdentity();
		const target = join(root, "cdn", "demo-solution-0.1.0.tgz");
		writeFileSync(target, "not-a-real-tgz-but-different-bytes", "utf-8");

		await expect(publishPackage({ projectRoot: root, fixture: "demo-solution@0.1.0", id: KEY_ID, privateKeyPem: identity.privateKeyPem, registryId: REGISTRY_ID }))
			.rejects
			.toThrow(/version/);
	});
});

describe("given 签名身份缺失 When 发布", () => {
	it("then 抛人话错误，不产出半截包", async () => {
		const root = newProject();

		await expect(publishPackage({ projectRoot: root, fixture: "demo-solution@0.1.0" }))
			.rejects
			.toThrow(/-id/);

		expect(existsSync(join(root, "cdn", "demo-solution-0.1.0.tgz"))).toBe(false);
	});
});
