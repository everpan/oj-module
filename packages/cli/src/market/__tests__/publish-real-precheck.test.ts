// market publish --real 方案选择预检：必须在 buildBundle 打包之前完成，
// 多方案未指定 --name、--name 未命中不得白打全量包，--name 命中不得被其它方案的坏契约拖死。
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { buildSignedPackage } from "../publish";

const roots: string[] = [];

function writeAlpha(root: string): void {
	mkdirSync(join(root, "src", "alpha", "web"), { recursive: true });
	writeFileSync(join(root, "src", "alpha", "web", "entry.ts"), "export default { name: \"alpha\" };\n", "utf-8");
	writeFileSync(join(root, "src", "alpha", "solution.yaml"), [
		"name: alpha",
		"version: 0.1.0",
		"summary: 预检测试用方案 alpha",
		"changelog: 初版",
		"web:",
		"  entry: modules/alpha/0.1.0/entry.js",
		"",
	].join("\n"), "utf-8");
	mkdirSync(join(root, "dist", "web", "modules", "alpha", "0.1.0"), { recursive: true });
	writeFileSync(join(root, "dist", "web", "modules", "alpha", "0.1.0", "entry.js"), "export default {};\n", "utf-8");
}

// beta 契约 name 与目录名不符：一旦进入 planBundle 必炸（用于证明预检先于打包）
function writeBrokenBeta(root: string): void {
	mkdirSync(join(root, "src", "beta", "web"), { recursive: true });
	writeFileSync(join(root, "src", "beta", "web", "entry.ts"), "export default { name: \"broken-beta\" };\n", "utf-8");
	writeFileSync(join(root, "src", "beta", "solution.yaml"), [
		"name: broken-beta",
		"version: 0.1.0",
		"summary: 坏契约方案 beta",
		"changelog: 初版",
		"",
	].join("\n"), "utf-8");
}

function makeProject(opts: { alpha: boolean, brokenBeta: boolean }): string {
	const root = mkdtempSync(join(tmpdir(), "ojm-pub-pre-"));
	roots.push(root);
	if (opts.alpha)
		writeAlpha(root);
	if (opts.brokenBeta)
		writeBrokenBeta(root);
	return root;
}

function optsFor(root: string, name?: string) {
	const kp = generateKeyPairSync("ed25519");
	return {
		real: root,
		name,
		id: "demo.publisher",
		privateKeyPem: kp.privateKey.export({ type: "pkcs8" as const, format: "pem" }).toString(),
		registryId: "test.registry",
	};
}

afterEach(() => {
	for (const r of roots.splice(0))
		rmSync(r, { recursive: true, force: true });
});

describe("market publish --real 方案预检先于打包", () => {
	it("多方案未传 --name：在打包前直接拒绝并列方案名（不抛其它方案的打包错误）", async () => {
		const root = makeProject({ alpha: true, brokenBeta: true });
		await expect(buildSignedPackage(optsFor(root)))
			.rejects
			.toThrow(/market publish --real 一次只发布一份方案.*alpha.*beta/s);
	});

	it("传有效 --name alpha：只打 alpha，不被未选中的坏契约 beta 阻断", async () => {
		const root = makeProject({ alpha: true, brokenBeta: true });
		const built = await buildSignedPackage(optsFor(root, "alpha"));
		expect(built.name).toBe("alpha");
		expect(built.version).toBe("0.1.0");
		expect(built.sha256).toMatch(/^[0-9a-f]{64}$/);
	});

	it("传不存在 --name gamma：在打包前抛 market 未找到文案（不抛其它方案打包错误）", async () => {
		const root = makeProject({ alpha: true, brokenBeta: true });
		await expect(buildSignedPackage(optsFor(root, "gamma")))
			.rejects
			.toThrow(/market publish --real 未找到方案「gamma」/);
	});
});
