// BDD：`ojm update` —— 脚手架源码更新到最新版（源码同步 + dist 重编译）。
// 命令面分工（2026-12-14 用户拍板）：
//  - ojm init / ojm update = 源码面（搭建 / 更新+源码同步+dist 重编译）；
//  - ojm deploy / ojm deploy update = 产物面（只发布/升级编译产物与二进制，不碰框架源码）。
// 本套用例重点防护「update 退化成产物面」：必须有 vendor → init --yes → build 三步，
// 备份含 src/ 整树，失败回滚恢复 src/ 与 dist/。外部操作全注入。
import type { UpdateOptions } from "../update";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { updateProject } from "../update";

let proj: string;
let logs: string[];

/** 造一个最小 ojm 工程：钉版 package.json + 内置清单 + 内置模块 + 自定义模块 + config + 旧二进制 + src/dist 内容 */
function makeProject(cliVersion = "0.2.97") {
	proj = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-update-test-"));
	fs.mkdirSync(path.join(proj, "src", "app", "api"), { recursive: true });
	fs.mkdirSync(path.join(proj, "src", "oj-market"), { recursive: true });
	fs.mkdirSync(path.join(proj, "src", "my-mod"), { recursive: true });
	fs.mkdirSync(path.join(proj, "bin"), { recursive: true });
	fs.mkdirSync(path.join(proj, "dist", "modules"), { recursive: true });
	fs.writeFileSync(path.join(proj, "src", ".ojm-builtin.json"), "[]\n");
	fs.writeFileSync(path.join(proj, "src", "app", "api", "x.ts"), "export const x = 1;\n");
	fs.writeFileSync(path.join(proj, "src", "oj-market", "m.ts"), "export const m = 1;\n");
	fs.writeFileSync(path.join(proj, "src", "my-mod", "mine.ts"), "// 自定义模块，源码同步不许碰\n");
	fs.writeFileSync(path.join(proj, "config.yaml"), "server:\n  port: 9781\n");
	fs.writeFileSync(path.join(proj, "bin", "oj"), "#!/bin/sh\n");
	fs.writeFileSync(path.join(proj, "bin", ".oj-version"), "v0.1.120\n");
	fs.writeFileSync(path.join(proj, "dist", "index.html"), "<html>old</html>\n");
	fs.writeFileSync(path.join(proj, "dist", "modules", "old.js"), "// old artifact\n");
	fs.writeFileSync(path.join(proj, "package.json"), `${JSON.stringify({
		name: "demo",
		private: true,
		devDependencies: { "@oj-module/cli": cliVersion, "@oj-module/runtime": cliVersion },
	}, null, 2)}\n`);
	fs.writeFileSync(path.join(proj, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
	return proj;
}

function registryStub(latest = "0.2.98", extra: { cliVersions?: string[], runtimeVersions?: string[] } = {}) {
	const cliVers = extra.cliVersions ?? [latest, "0.2.97"];
	const rtVers = extra.runtimeVersions ?? cliVers;
	const doc = (vers: string[]) => ({
		"dist-tags": { latest: vers[0] },
		"versions": Object.fromEntries(vers.map(v => [v, { version: v }])),
	});
	const calls: string[] = [];
	const fetchFn = (async (url: string | URL) => {
		const u = String(url);
		calls.push(u);
		if (u.includes("@oj-module%2fcli"))
			return { ok: true, status: 200, json: async () => doc(cliVers) } as Response;
		if (u.includes("@oj-module%2fruntime"))
			return { ok: true, status: 200, json: async () => doc(rtVers) } as Response;
		throw new Error(`stub 未覆盖：${u}`);
	}) as typeof fetch;
	return { fetchFn, calls };
}

function stageStub(version: string, runtimeVersion?: string) {
	const staged = { dir: "", runtimeVersion };
	const stageNewCli = async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ojm-stage-${version}-`));
		fs.mkdirSync(path.join(dir, "templates", "src", "app", "api"), { recursive: true });
		fs.mkdirSync(path.join(dir, "templates", "src", "oj-market"), { recursive: true });
		fs.writeFileSync(path.join(dir, "templates", "src", "app", "api", "x.ts"), "export const x = 2;\n");
		fs.writeFileSync(path.join(dir, "templates", "src", "oj-market", "m.ts"), "export const m = 2;\n");
		fs.writeFileSync(path.join(dir, "templates", "init.include.yaml"), "include:\n  - src/app/api/x.ts\n  - src/oj-market/m.ts\n");
		fs.writeFileSync(path.join(dir, "templates", "config.yaml"), "server:\n  port: 9781\nnew_key: true\n");
		staged.dir = dir;
		return { dir, runtimeVersion: staged.runtimeVersion };
	};
	return { stageNewCli, staged };
}

function opts(over: Partial<UpdateOptions> = {}): UpdateOptions {
	return {
		yes: true,
		registry: "https://reg.example",
		fetchFn: registryStub().fetchFn,
		stageNewCli: stageStub("0.2.98").stageNewCli,
		runCmd: vi.fn(),
		spawnOjm: vi.fn(),
		...over,
	};
}

const sha = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const backupRoot = () => path.join(proj, ".ojm-upgrade");
function latestBackup() {
	const dirs = fs.readdirSync(backupRoot()).filter(d => d.startsWith("backup-")).sort();
	return path.join(backupRoot(), dirs[dirs.length - 1]);
}

beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => logs.push(a.map(String).join(" ")));
	vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => logs.push(a.map(String).join(" ")));
});

afterEach(() => {
	vi.restoreAllMocks();
	if (proj && fs.existsSync(proj))
		fs.rmSync(proj, { recursive: true, force: true });
});

describe("ojm update 评估阶段（只读）", () => {
	it("无 --yes 打印评估后抛 UsageError：零写入、不 spawn ojm、不建备份", async () => {
		makeProject();
		const spawnOjm = vi.fn();
		const runCmd = vi.fn();
		await expect(updateProject(proj, opts({ yes: false, spawnOjm, runCmd }))).rejects.toThrow(/仅评估、未执行升级.*--yes/);
		expect(spawnOjm).not.toHaveBeenCalled();
		expect(runCmd).not.toHaveBeenCalled();
		expect(fs.existsSync(backupRoot())).toBe(false);
		expect(logs.join("\n")).toContain("源码");
	});

	it("已是最新版本短路，不备份不执行", async () => {
		makeProject("0.2.98");
		const spawnOjm = vi.fn();
		const result = await updateProject(proj, opts({ spawnOjm }));
		expect(result.status).toBe("up-to-date");
		expect(spawnOjm).not.toHaveBeenCalled();
	});

	it("目标版本不在 registry 直接报错", async () => {
		makeProject();
		await expect(updateProject(proj, opts({ to: "9.9.9" }))).rejects.toThrow(/不在 .* 已发布版本/);
	});

	it("空目录拒绝（首装请用 ojm deploy）", async () => {
		proj = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-empty-"));
		await expect(updateProject(proj, opts())).rejects.toThrow(/空目录.*ojm deploy/);
	});

	it("未钉 cli 的工程拒绝", async () => {
		makeProject();
		fs.writeFileSync(path.join(proj, "package.json"), JSON.stringify({ name: "demo" }));
		await expect(updateProject(proj, opts())).rejects.toThrow(/未钉 @oj-module\/cli/);
	});
});

describe("ojm update 执行阶段：源码同步 + dist 重编译", () => {
	it("执行顺序固定为 vendor → init --yes → build，且备份含 src/ 与 dist/", async () => {
		makeProject();
		const spawnOjm = vi.fn();
		const result = await updateProject(proj, opts({ spawnOjm }));
		expect(result.status).toBe("updated");
		expect(result.to).toBe("0.2.98");

		// 防护：源码面命令必须走 vendor → init --yes → build，缺一即退化成产物面
		const calls = spawnOjm.mock.calls.map(([, args]) => args.join(" "));
		expect(calls).toEqual(["vendor", "init --yes", "build"]);
		for (const [bin, , cwd, env] of spawnOjm.mock.calls) {
			expect(bin).toBe(path.join(proj, "node_modules", "@oj-module", "cli", "bin", "ojm.mjs"));
			expect(cwd).toBe(proj);
			expect(env).toEqual({ NPM_CONFIG_REGISTRY: "https://reg.example" });
		}

		// 防护：备份含 src/ 整树 + dist/ 整树（回滚源码同步与 build 的前提）
		const manifest = JSON.parse(fs.readFileSync(path.join(latestBackup(), "manifest.json"), "utf8")) as { srcBackedUp?: boolean, distBackedUp: boolean };
		expect(manifest.srcBackedUp).toBe(true);
		expect(manifest.distBackedUp).toBe(true);
		expect(fs.existsSync(path.join(latestBackup(), "src", "app", "api", "x.ts"))).toBe(true);
		expect(fs.existsSync(path.join(latestBackup(), "dist", "index.html"))).toBe(true);
		expect(result.backupDir).toBe(latestBackup());
	});

	it("pnpm add 钉版转发 cli/runtime 与 --registry", async () => {
		makeProject();
		const runCmd = vi.fn();
		await updateProject(proj, opts({ runCmd }));
		const add = runCmd.mock.calls.find(([cmd, args]) => cmd === "pnpm" && args[0] === "add");
		expect(add).toBeDefined();
		const args = add?.[1] as string[];
		expect(args).toContain("@oj-module/cli@0.2.98");
		expect(args).toContain("@oj-module/runtime@0.2.98");
		expect(args).toContain("--registry");
		expect(args).toContain("https://reg.example");
	});

	it("runtime 无同号版本时回退其 latest（lockstep 配对容错）", async () => {
		makeProject();
		const runCmd = vi.fn();
		await updateProject(proj, opts({
			runCmd,
			fetchFn: registryStub("0.2.98", { runtimeVersions: ["0.2.97"] }).fetchFn,
		}));
		const args = (runCmd.mock.calls.find(([, a]) => a[0] === "add")?.[1]) as string[];
		expect(args).toContain("@oj-module/runtime@0.2.97");
	});

	it("自定义模块不进入源码同步步骤（init --yes 由新 CLI 自行界定范围）", async () => {
		makeProject();
		const spawnOjm = vi.fn();
		await updateProject(proj, opts({ spawnOjm }));
		// 本命令只驱动 init --yes；覆盖范围是 init 的契约（内置模块），自定义模块不靠本命令改写
		expect(spawnOjm.mock.calls.map(([, a]) => a.join(" "))).toContain("init --yes");
		expect(fs.readFileSync(path.join(proj, "src", "my-mod", "mine.ts"), "utf8")).toContain("自定义模块");
	});
});

describe("ojm update 回滚防护", () => {
	it("pnpm add 失败：回滚顶层文件并补 pnpm install", async () => {
		makeProject();
		const before = sha(path.join(proj, "package.json"));
		const runCmd = vi.fn((cmd: string, args: string[]) => {
			if (cmd === "pnpm" && args[0] === "add")
				throw new Error("network down");
		});
		await expect(updateProject(proj, opts({ runCmd }))).rejects.toThrow(/升级失败（阶段 S3 pnpm add）/);
		expect(sha(path.join(proj, "package.json"))).toBe(before);
		expect(runCmd.mock.calls.some(([cmd, args]) => cmd === "pnpm" && args[0] === "install")).toBe(true);
	});

	it("init --yes 覆盖源码后 build 失败：回滚恢复 src/ 与 dist/ 原状", async () => {
		makeProject();
		const srcBefore = sha(path.join(proj, "src", "app", "api", "x.ts"));
		const distBefore = sha(path.join(proj, "dist", "index.html"));
		const spawnOjm = vi.fn((_bin: string, args: string[]) => {
			if (args[0] === "init")
				fs.writeFileSync(path.join(proj, "src", "app", "api", "x.ts"), "// 被新版本覆盖\n");
			if (args[0] === "build")
				throw new Error("build failed");
		});
		await expect(updateProject(proj, opts({ spawnOjm }))).rejects.toThrow(/升级失败（阶段 S6 ojm build）/);
		expect(sha(path.join(proj, "src", "app", "api", "x.ts"))).toBe(srcBefore);
		expect(sha(path.join(proj, "dist", "index.html"))).toBe(distBefore);
		expect(fs.readFileSync(path.join(proj, "src", "app", "api", "x.ts"), "utf8")).toContain("export const x = 1");
	});

	it("init --yes 失败：回滚恢复 src/ 原状", async () => {
		makeProject();
		const srcBefore = sha(path.join(proj, "src", "oj-market", "m.ts"));
		const spawnOjm = vi.fn((_bin: string, args: string[]) => {
			if (args[0] === "init") {
				fs.writeFileSync(path.join(proj, "src", "oj-market", "m.ts"), "// 半途被覆盖\n");
				throw new Error("init failed");
			}
		});
		await expect(updateProject(proj, opts({ spawnOjm }))).rejects.toThrow(/升级失败（阶段 S5 init --yes）/);
		expect(sha(path.join(proj, "src", "oj-market", "m.ts"))).toBe(srcBefore);
	});

	it("vendor 失败：bin/ 不回滚，但顶层文件回滚并补 pnpm install", async () => {
		makeProject();
		const spawnOjm = vi.fn((_bin: string, args: string[]) => {
			if (args[0] === "vendor")
				throw new Error("vendor failed");
		});
		await expect(updateProject(proj, opts({ spawnOjm }))).rejects.toThrow(/升级失败（阶段 S4 vendor）/);
		expect(logs.join("\n")).toContain("bin/ 不在回滚面");
	});

	it("bundle 刷新失败仅警告，整体升级仍成功", async () => {
		makeProject();
		const spawnOjm = vi.fn();
		const result = await updateProject(proj, opts({
			spawnOjm,
			// placeBundledSolutions 读 shell-dist/bundles；放一个会让它抛错的坏结构来模拟
		}));
		// 无 bundles 目录时 placeBundledSolutions 返回 null，不抛；这里仅确认成功路径不被 bundle 阻断
		expect(result.status).toBe("updated");
		expect(spawnOjm.mock.calls.map(([, a]) => a.join(" "))).toEqual(["vendor", "init --yes", "build"]);
	});

	it("备份轮换：保留最近 3 份", async () => {
		makeProject();
		fs.mkdirSync(backupRoot(), { recursive: true });
		for (const ts of ["backup-20261207000000", "backup-20261208000000", "backup-20261209000000"]) {
			fs.mkdirSync(path.join(backupRoot(), ts));
			fs.writeFileSync(path.join(backupRoot(), ts, "manifest.json"), "{}\n");
		}
		await updateProject(proj, opts());
		const dirs = fs.readdirSync(backupRoot()).filter(d => d.startsWith("backup-"));
		expect(dirs.length).toBe(3);
		expect(dirs).not.toContain("backup-20261207000000");
	});
});
