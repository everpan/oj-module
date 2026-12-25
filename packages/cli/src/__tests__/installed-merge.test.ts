// installed-merge spec：重建合并已装方案登记（支柱二 / U5 根治）。
//
// 2026-11-07 实锤：ojm dev / ojm build 重建 modules.json 只收源码树模块，已装方案
// 的登记被冲掉（市场菜单消失），愈合只能 backfill + 逐方案重装。本模块把「已装且
// face 在盘」的方案并回重建清单——face 在盘是 release 整树擦除后从版本目录重物化
// （restoreInstalledFaces）再合并的两段式。
//
// 行为钉：
//   - sidecar state（modules/.solutions/state.yaml）为已装真源；face 版本目录的
//     `.ojm-module.json`（deploy-web 落的条目旁车）为条目形状真源（含 extras）；
//   - enabled 以 sidecar state 为准（旁车只记安装时形态）；
//   - 源码树模块同名 → fail-fast（双轨同名红线，不静默覆盖）；
//   - face 缺失而版本目录（<apiDist>/<name>-<ver>/web/modules/…）在盘 → 重物化后并入；
//   - 无 state.yaml / 损坏 / 无已装方案 → 原样返回（纯源码工程零动作）。

import type { BuiltModule } from "../build/module-build";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { mergeInstalledModules, restoreInstalledFaces } from "../build/installed-merge";

const roots: string[] = [];
function tempRoot(): { root: string, dist: string, apiDist: string } {
	const root = fs.mkdtempSync(join(tmpdir(), "ojm-instmerge-"));
	roots.push(root);
	return { root, dist: join(root, "dist", "web"), apiDist: join(root, "dist", "api") };
}

afterEach(() => {
	for (const root of roots.splice(0))
		fs.rmSync(root, { recursive: true, force: true });
});

function writeState(root: string, solutions: Record<string, { version: string, enabled: boolean }>): void {
	const dir = join(root, "modules", ".solutions");
	fs.mkdirSync(dir, { recursive: true });
	const lines = ["solutions:"];
	for (const [name, e] of Object.entries(solutions))
		lines.push(`  ${name}:`, `    version: "${e.version}"`, `    enabled: ${e.enabled}`, "    installedAt: 1730000000000");
	fs.writeFileSync(join(dir, "state.yaml"), `${lines.join("\n")}\n`);
}

function writeFace(dist: string, name: string, version: string, entry: Record<string, unknown>): void {
	const dir = join(dist, "modules", name, version);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(join(dir, "entry.js"), "console.log(1);\n");
	fs.writeFileSync(join(dir, ".ojm-module.json"), `${JSON.stringify({ name, entry: `modules/${name}/${version}/entry.js`, enabled: true, version, chunks: [], ...entry })}\n`);
}

const BUILT: BuiltModule[] = [{
	name: "system",
	version: "0.1.0",
	enabled: true,
	dependencies: [],
	entry: "modules/system/0.1.0/entry.js",
	integrity: "sha384-x",
	css: [],
	chunks: [],
	routePrefix: "system",
}];

describe("mergeInstalledModules", () => {
	it("已装方案（face + 旁车在盘）并回重建清单，enabled 以 sidecar 为真源", () => {
		const { root, dist } = tempRoot();
		writeState(root, { "oj-market": { version: "0.2.0", enabled: true } });
		writeFace(dist, "oj-market", "0.2.0", { peerRuntime: ">=0.0.0" });

		const merged = mergeInstalledModules(root, dist, BUILT);

		expect(merged).toHaveLength(2);
		const inst = merged[1] as unknown as Record<string, unknown>;
		expect(inst.name).toBe("oj-market");
		expect(inst.entry).toBe("/modules/oj-market/0.2.0/entry.js"); // 根绝对路径：浏览器裸 import 契约（legacy 无斜杠旁车并入时归一）
		expect(inst.enabled).toBe(true);
		expect(inst.peerRuntime).toBe(">=0.0.0"); // 旁车 extras 原样保留
	});

	it("sidecar enabled=false → 条目 enabled=false（四处同写之 modules.json 面随动）", () => {
		const { root, dist } = tempRoot();
		writeState(root, { "oj-market": { version: "0.2.0", enabled: false } });
		writeFace(dist, "oj-market", "0.2.0", {});

		const merged = mergeInstalledModules(root, dist, BUILT);

		expect((merged[1] as unknown as Record<string, unknown>).enabled).toBe(false);
	});

	it("源码树模块同名 → fail-fast（双轨同名红线）", () => {
		const { root, dist } = tempRoot();
		writeState(root, { system: { version: "9.9.9", enabled: true } });
		writeFace(dist, "system", "9.9.9", {});

		expect(() => mergeInstalledModules(root, dist, BUILT)).toThrow(/双轨同名/);
	});

	it("face 目录不存在（干净克隆 dist 未物化，台账入库而 dist 不入库）→ 跳过 + 提示级说明，不告警", () => {
		const { root, dist } = tempRoot();
		writeState(root, { "oj-market": { version: "0.2.0", enabled: true } });

		const warn = console.warn;
		const log = console.log;
		const warnings: string[] = [];
		const logs: string[] = [];
		console.warn = (...args: unknown[]) => warnings.push(String(args[0]));
		console.log = (...args: unknown[]) => logs.push(String(args[0]));
		try {
			const merged = mergeInstalledModules(root, dist, BUILT);
			expect(merged).toHaveLength(1);
			expect(warnings).toHaveLength(0); // 必然形态不告警（2026-12-04 下游反馈降噪）
			expect(logs.join("\n")).toContain("oj-market");
			expect(logs.join("\n")).toContain("未在本工作副本物化");
		}
		finally {
			console.warn = warn;
			console.log = log;
		}
	});

	it("face 目录在盘但旁车与 entry.js 均缺（面目录受损）→ 跳过并保留告警", () => {
		const { root, dist } = tempRoot();
		writeState(root, { "oj-market": { version: "0.2.0", enabled: true } });
		fs.mkdirSync(join(dist, "modules", "oj-market", "0.2.0"), { recursive: true }); // 空面目录

		const warn = console.warn;
		const warnings: string[] = [];
		console.warn = (...args: unknown[]) => warnings.push(String(args[0]));
		try {
			const merged = mergeInstalledModules(root, dist, BUILT);
			expect(merged).toHaveLength(1);
			expect(warnings.join("\n")).toContain("oj-market");
		}
		finally {
			console.warn = warn;
		}
	});

	it("face 有 entry.js 但旁车缺失（版本目录重物化形态/旁车引入前旧装）→ 重建最小条目并入（css 扫描）", () => {
		const { root, dist } = tempRoot();
		writeState(root, { "oj-market": { version: "0.2.0", enabled: true } });
		const faceDir = join(dist, "modules", "oj-market", "0.2.0");
		fs.mkdirSync(faceDir, { recursive: true });
		fs.writeFileSync(join(faceDir, "entry.js"), "console.log(1);\n");
		fs.writeFileSync(join(faceDir, "main.css"), ".a{}\n");
		fs.writeFileSync(join(faceDir, "theme.css"), ".b{}\n");

		const warn = console.warn;
		const warnings: string[] = [];
		console.warn = (...args: unknown[]) => warnings.push(String(args[0]));
		let merged: ReturnType<typeof mergeInstalledModules>;
		try {
			merged = mergeInstalledModules(root, dist, BUILT);
		}
		finally {
			console.warn = warn;
		}

		expect(merged).toHaveLength(2);
		const inst = merged[1] as unknown as Record<string, unknown>;
		expect(inst.entry).toBe("/modules/oj-market/0.2.0/entry.js"); // 根绝对路径：浏览器裸 import 契约（legacy 无斜杠旁车并入时归一）
		expect(inst.css).toEqual(["/modules/oj-market/0.2.0/main.css", "/modules/oj-market/0.2.0/theme.css"]);
		expect(warnings.join("\n")).toContain("最小条目"); // 降级有痕
		// 重建结果落回旁车：下次重建静默（告警只出现一次）
		expect(fs.existsSync(join(dist, "modules", "oj-market", "0.2.0", ".ojm-module.json"))).toBe(true);
	});

	it("release build 整树擦除重物化缺旁车时，按 entry.js 重算 integrity 并持久化到根旁车（跨两次擦除不丢）", () => {
		const { root, dist, apiDist } = tempRoot();
		writeState(root, { "oj-market": { version: "0.2.10", enabled: true } });
		const versionWebDir = join(apiDist, "oj-market-0.2.10", "web", "modules", "oj-market", "0.2.10");
		fs.mkdirSync(versionWebDir, { recursive: true });
		fs.writeFileSync(join(versionWebDir, "entry.js"), "console.log(1);\n");
		const expectedIntegrity = `sha384-${createHash("sha384").update("console.log(1);\n").digest("base64")}`;

		for (let cycle = 1; cycle <= 2; cycle++) {
			// 模拟 release ojm build 擦除整个 dist/web 后重物化（dist/api 保留）
			fs.rmSync(dist, { recursive: true, force: true });
			expect(restoreInstalledFaces(root, dist, apiDist)).toContain("oj-market");
			const merged = mergeInstalledModules(root, dist, BUILT);
			const inst = merged.find(x => x.name === "oj-market") as unknown as Record<string, unknown>;
			expect(inst.integrity, `cycle ${cycle}`).toBe(expectedIntegrity);
			const rootSidecar = JSON.parse(fs.readFileSync(join(apiDist, "oj-market-0.2.10", ".ojm-module.json"), "utf8"));
			expect(rootSidecar.integrity).toBe(expectedIntegrity);
		}
		// 存量已被旧版写入的无 integrity 最小旁车也应自愈补算
		fs.writeFileSync(
			join(apiDist, "oj-market-0.2.10", ".ojm-module.json"),
			JSON.stringify({ name: "oj-market", entry: "/modules/oj-market/0.2.10/entry.js", enabled: true, version: "0.2.10", chunks: [] }),
		);
		fs.rmSync(dist, { recursive: true, force: true });
		restoreInstalledFaces(root, dist, apiDist);
		const healed = mergeInstalledModules(root, dist, BUILT).find(x => x.name === "oj-market") as unknown as Record<string, unknown>;
		expect(healed.integrity).toBe(expectedIntegrity);
	});

	it("无 state.yaml：原样返回（纯源码工程零动作）", () => {
		const { root, dist } = tempRoot();
		expect(mergeInstalledModules(root, dist, BUILT)).toEqual(BUILT);
	});

	describe("离线 fail-stale（断网不用过期货，P3-T6 BDD）", () => {
		function writeStateWithSeq(root: string, solutions: Record<string, { version: string, enabled: boolean, overlaySeq?: number }>): void {
			const dir = join(root, "modules", ".solutions");
			fs.mkdirSync(dir, { recursive: true });
			const lines = ["solutions:"];
			for (const [name, e] of Object.entries(solutions)) {
				lines.push(`  ${name}:`, `    version: "${e.version}"`, `    enabled: ${e.enabled}`, "    installedAt: 1730000000000");
				if (e.overlaySeq !== undefined)
					lines.push(`    overlay_seq: ${e.overlaySeq}`);
			}
			fs.writeFileSync(join(dir, "state.yaml"), `${lines.join("\n")}\n`);
		}
		function writeCache(root: string, dbSeq: number): void {
			const dir = join(root, "modules", ".solutions");
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(join(dir, "overlay-cache.json"), `${JSON.stringify({ db_seq: dbSeq, at: 1, actor: "spec" })}\n`);
		}

		it("例子: sidecar seq=7 < 已知 DB seq=8 → 拒绝覆盖 + 报警（fail-stale）", () => {
			const { root, dist } = tempRoot();
			writeStateWithSeq(root, { "oj-market": { version: "0.2.0", enabled: true, overlaySeq: 7 } });
			writeFace(dist, "oj-market", "0.2.0", {});
			writeCache(root, 8);

			const errors: string[] = [];
			const error = console.error;
			console.error = (...args: unknown[]) => errors.push(String(args[0]));
			try {
				expect(() => mergeInstalledModules(root, dist, BUILT)).toThrow(/fail-stale/);
			}
			finally {
				console.error = error;
			}
			expect(errors.join("\n")).toContain("oj-market");
		});

		it("例子: sidecar seq=8 = 已知 DB seq=8 → 正常计算（信息完备）", () => {
			const { root, dist } = tempRoot();
			writeStateWithSeq(root, { "oj-market": { version: "0.2.0", enabled: false, overlaySeq: 8 } });
			writeFace(dist, "oj-market", "0.2.0", {});
			writeCache(root, 8);

			const merged = mergeInstalledModules(root, dist, BUILT);
			expect(merged).toHaveLength(2);
			expect((merged[1] as unknown as Record<string, unknown>).enabled).toBe(false);
		});

		it("多方案 sidecar：每条 overlay_seq 都=全局 dbSeq（site-materialize 口径）→ 不误判 stale", () => {
			const { root, dist } = tempRoot();
			// 多 overlay 行的行 seq 参差（3/7），但 site-materialize 统一把全局 dbSeq=7
			// 写进每条 sidecar 的 overlay_seq——离线构建直接比 overlaySeq 与 dbSeq 成立。
			writeStateWithSeq(root, {
				"oj-market": { version: "0.2.0", enabled: true, overlaySeq: 7 },
				"notes": { version: "1.1.0", enabled: false, overlaySeq: 7 },
			});
			writeFace(dist, "oj-market", "0.2.0", {});
			writeFace(dist, "notes", "1.1.0", {});
			writeCache(root, 7);

			expect(mergeInstalledModules(root, dist, BUILT)).toHaveLength(3);
		});

		it("无 overlay-cache.json（从未在线物化）→ 无从判 stale，legacy 照跑", () => {
			const { root, dist } = tempRoot();
			writeStateWithSeq(root, { "oj-market": { version: "0.2.0", enabled: true } });
			writeFace(dist, "oj-market", "0.2.0", {});

			expect(mergeInstalledModules(root, dist, BUILT)).toHaveLength(2);
		});

		it("断网拒写 → 恢复联网（catch-up 补齐 sidecar 序号）→ 以 DB 为准重算放行（seq 仲裁端到端）", () => {
			const { root, dist } = tempRoot();
			// 断网期间管理员在别处停用（DB seq 推进到 8），本机 sidecar 停在 7 → 拒写
			writeStateWithSeq(root, { "oj-market": { version: "0.2.0", enabled: true, overlaySeq: 7 } });
			writeFace(dist, "oj-market", "0.2.0", {});
			writeCache(root, 8);
			expect(() => mergeInstalledModules(root, dist, BUILT)).toThrow(/fail-stale/);

			// 恢复联网：下一生命周期操作 catch-up 以 DB 为准补齐 sidecar（enabled=false/seq=8）
			writeStateWithSeq(root, { "oj-market": { version: "0.2.0", enabled: false, overlaySeq: 8 } });
			const merged = mergeInstalledModules(root, dist, BUILT);
			expect(merged).toHaveLength(2);
			expect((merged[1] as unknown as Record<string, unknown>).enabled).toBe(false); // DB 真源生效，非本机断网期旧态
		});
	});
});

describe("restoreInstalledFaces", () => {
	it("face 缺失而版本目录含 web/modules 树 → 重物化到 dist/web 并返回恢复名单", () => {
		const { root, dist, apiDist } = tempRoot();
		writeState(root, { "oj-market": { version: "0.2.0", enabled: true } });
		const versionDir = join(apiDist, "oj-market-0.2.0", "web", "modules", "oj-market", "0.2.0");
		fs.mkdirSync(versionDir, { recursive: true });
		fs.writeFileSync(join(versionDir, "entry.js"), "console.log(1);\n");
		// 版本目录根旁车带 extras 标记：验证重物化走的是「根旁车随行」而非最小条目重建
		const fullSidecar = { name: "oj-market", entry: "modules/oj-market/0.2.0/entry.js", enabled: true, version: "0.2.0", chunks: [], integrity: "sha384-existing", peerRuntime: ">=0.0.0" };
		fs.writeFileSync(join(apiDist, "oj-market-0.2.0", ".ojm-module.json"), `${JSON.stringify(fullSidecar)}\n`);

		const restored = restoreInstalledFaces(root, dist, apiDist);

		expect(restored).toEqual(["oj-market"]);
		expect(fs.existsSync(join(dist, "modules", "oj-market", "0.2.0", "entry.js"))).toBe(true);
		expect(JSON.parse(fs.readFileSync(join(dist, "modules", "oj-market", "0.2.0", ".ojm-module.json"), "utf8"))).toEqual(fullSidecar);
		// 二次重物化（再擦除）带走旁车：extras 不丢、不走最小条目重建
		fs.rmSync(join(dist, "modules", "oj-market"), { recursive: true, force: true });
		restoreInstalledFaces(root, dist, apiDist);
		expect(JSON.parse(fs.readFileSync(join(dist, "modules", "oj-market", "0.2.0", ".ojm-module.json"), "utf8"))).toEqual(fullSidecar);
	});

	it("face 在盘 → 不重复恢复（幂等）", () => {
		const { root, dist, apiDist } = tempRoot();
		writeState(root, { "oj-market": { version: "0.2.0", enabled: true } });
		writeFace(dist, "oj-market", "0.2.0", {});

		expect(restoreInstalledFaces(root, dist, apiDist)).toEqual([]);
	});

	it("版本无关静态资源 prebuilt/ 随版本目录重物化（office 渲染器 403 回归）", () => {
		const { root, dist, apiDist } = tempRoot();
		writeState(root, { office: { version: "0.1.9", enabled: true } });
		// face 在盘（entry.js），但 prebuilt 被 dist/web 擦除重建抹掉
		writeFace(dist, "office", "0.1.9", {});
		// 版本目录含 prebuilt（随包落 <name>/prebuilt/，与版本号平级）
		const prebuiltSrc = join(apiDist, "office-0.1.9", "web", "modules", "office", "prebuilt");
		fs.mkdirSync(join(prebuiltSrc, "html", "assets"), { recursive: true });
		fs.writeFileSync(join(prebuiltSrc, "html", "manifest.json"), "{\"entry\":\"assets/index.js\"}");
		fs.writeFileSync(join(prebuiltSrc, "html", "assets", "index.js"), "console.log(1);");

		const restored = restoreInstalledFaces(root, dist, apiDist);

		expect(restored).toEqual(["office"]);
		expect(fs.existsSync(join(dist, "modules", "office", "prebuilt", "html", "manifest.json"))).toBe(true);
		expect(fs.existsSync(join(dist, "modules", "office", "prebuilt", "html", "assets", "index.js"))).toBe(true);
		// 幂等：再跑一次不重复
		expect(restoreInstalledFaces(root, dist, apiDist)).toEqual([]);
	});

	it("无 state.yaml：零动作", () => {
		const { root, dist, apiDist } = tempRoot();
		expect(restoreInstalledFaces(root, dist, apiDist)).toEqual([]);
	});
});
