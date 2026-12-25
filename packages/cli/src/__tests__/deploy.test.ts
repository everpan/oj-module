// BDD：`ojm deploy`（空目录首装）与 `ojm deploy update`（升级站点并同步最新）。
// 命令面 2026-12-14 拍板（`docs/plans/20261214-1524-ojm-deploy-command.md`）：
// 首装 = pnpm add 钉版 → 新 CLI init --yes → pnpm install → ojm build 出 dist/；失败清空回空。
// 升级 = 评估 → 备份（顶层文件 + dist/ 整树）→ pnpm add → 新 CLI vendor → ojm build 重建 dist/
//   → cdn bundle 刷新；S3/S4/build 失败回滚并报告阶段 + 原始错误 + 备份路径。
// 外部操作全注入：fetchFn / runCmd（pnpm）/ spawnOjm（新 cli 子命令）/ stageNewCli。
import type { DeployOptions } from "../deploy";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deployProject, updateDeployment } from "../deploy";

let proj: string;
let logs: string[];

/** 造一个最小 ojm 工程：钉版 package.json + 内置清单 + 保护根 + 自定义模块 + config + 旧二进制 + dist/ */
function makeProject(cliVersion = "0.2.97") {
	proj = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-update-"));
	fs.mkdirSync(path.join(proj, "src", "app", "api"), { recursive: true });
	fs.mkdirSync(path.join(proj, "src", "oj-market"), { recursive: true });
	fs.mkdirSync(path.join(proj, "src", "my-mod"), { recursive: true });
	fs.mkdirSync(path.join(proj, "bin"), { recursive: true });
	fs.mkdirSync(path.join(proj, "dist", "modules"), { recursive: true });
	fs.writeFileSync(path.join(proj, "src", ".ojm-builtin.json"), "[]\n");
	fs.writeFileSync(path.join(proj, "src", "app", "api", "x.ts"), "export const x = 1;\n");
	fs.writeFileSync(path.join(proj, "src", "oj-market", "m.ts"), "export const m = 1;\n");
	fs.writeFileSync(path.join(proj, "src", "my-mod", "mine.ts"), "// 自定义模块，升级不许碰\n");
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

/** 空目录（首装模式用）：只建目录不落任何文件 */
function makeEmptyDir(): string {
	proj = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-deploy-"));
	return proj;
}

/** registry packument 桩：cli/runtime 各给 dist-tags 与版本表 */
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

/** stageNewCli 桩：临时目录造一份「新版本」模板树（含 config.yaml + 新顶层键） */
function stageStub(version: string, runtimeVersion?: string) {
	const staged = { dir: "", runtimeVersion };
	const stageNewCli = async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ojm-stage-${version}-`));
		fs.mkdirSync(path.join(dir, "templates", "src", "app", "api"), { recursive: true });
		fs.mkdirSync(path.join(dir, "templates", "src", "oj-market"), { recursive: true });
		fs.writeFileSync(path.join(dir, "templates", "src", "app", "api", "x.ts"), "export const x = 2;\n");
		fs.writeFileSync(path.join(dir, "templates", "src", "app", "api", "y.ts"), "export const y = 1;\n");
		fs.writeFileSync(path.join(dir, "templates", "src", "oj-market", "m.ts"), "export const m = 1;\n");
		fs.writeFileSync(path.join(dir, "templates", "init.include.yaml"), "include:\n  - src/app/api/x.ts\n  - src/app/api/y.ts\n  - src/oj-market/m.ts\n");
		fs.writeFileSync(path.join(dir, "templates", "config.yaml"), "server:\n  port: 9781\nnew_key: true\n");
		staged.dir = dir;
		return { dir, runtimeVersion: staged.runtimeVersion };
	};
	return { stageNewCli, staged };
}

/** 给 stage 桩挂 cleanup spy，验证命令结束后临时目录被清理（注入桩自管生命周期，不会被默认清理） */
function stageStubWithCleanup(version: string, cleanup: () => void) {
	const inner = stageStub(version).stageNewCli;
	return async () => ({ ...await inner(), cleanup });
}

function opts(over: Partial<DeployOptions> = {}): DeployOptions {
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

/** 在工程内伪造「新 CLI 已装好」的随站 bundle 目录（S6 刷新的读取源） */
function fakeNewCliBundles(names: string[]): string {
	const bundles = path.join(proj, "node_modules", "@oj-module", "cli", "shell-dist", "bundles");
	fs.mkdirSync(bundles, { recursive: true });
	for (const name of names) {
		fs.writeFileSync(path.join(bundles, name), `tgz:${name}\n`);
		fs.writeFileSync(path.join(bundles, `${name}.sig`), `sig:${name}\n`);
	}
	return bundles;
}

const sha = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const readPkg = () => JSON.parse(fs.readFileSync(path.join(proj, "package.json"), "utf8")) as { devDependencies: Record<string, string> };
const OJM_BIN = path.join("node_modules", "@oj-module", "cli", "bin", "ojm.mjs");

beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => logs.push(a.map(String).join(" ")));
	vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => logs.push(a.map(String).join(" ")));
});

afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(proj, { recursive: true, force: true });
});

describe("功能: deploy update 升级评估（只读）", () => {
	it("场景: 无 --yes → 打印评估（版本/二进制预告/漂移/受影响面声明）后抛 UsageError，零写入", async () => {
		makeProject();
		await expect(updateDeployment(proj, opts({ yes: false }))).rejects.toThrow(/仅评估、未执行升级.*--yes/);

		const out = logs.join("\n");
		expect(out).toContain("0.2.97");
		expect(out).toContain("0.2.98");
		expect(out).toContain("v0.1.120");
		expect(out).toContain("vendor");
		expect(out).toContain("modified");
		expect(out).toContain("src/app/api/x.ts");
		expect(out).toContain("ojm update --to 0.2.98 --yes");
		expect(out).toContain("不做源码同步");
		expect(out).toContain("new_key");
		expect(out).toContain("--yes");
		expect(fs.existsSync(path.join(proj, ".ojm-upgrade"))).toBe(false);
		expect(readPkg().devDependencies["@oj-module/cli"]).toBe("0.2.97");
		expect(fs.readFileSync(path.join(proj, "src", "app", "api", "x.ts"), "utf8")).toBe("export const x = 1;\n");
		expect(fs.readFileSync(path.join(proj, "bin", ".oj-version"), "utf8")).toBe("v0.1.120\n");
	});

	it("场景: 已是最新版本 → 提示并零写入，附单独升二进制指引", async () => {
		makeProject("0.2.98");
		const r = await updateDeployment(proj, opts({ yes: true }));
		expect(r.status).toBe("up-to-date");
		expect(logs.join("\n")).toContain("已是最新");
		expect(logs.join("\n")).toContain("ojm vendor");
		expect(fs.existsSync(path.join(proj, ".ojm-upgrade"))).toBe(false);
	});

	it("场景: --to 指定不存在的版本 → 拒绝，零写入", async () => {
		makeProject();
		await expect(updateDeployment(proj, opts({ to: "9.9.9" }))).rejects.toThrow(/9\.9\.9/);
		expect(fs.existsSync(path.join(proj, ".ojm-upgrade"))).toBe(false);
	});

	it("场景: 空目录被拒（请用 ojm deploy 首装）", async () => {
		makeEmptyDir();
		await expect(updateDeployment(proj, opts())).rejects.toThrow(/ojm deploy 首装/);
	});
});

describe("功能: deploy update 升级成功路径", () => {
	it("场景: --yes 全链路：pnpm add → vendor → build → bundle；src/ 与 dist/ 备份到位", async () => {
		makeProject();
		const runCmd = vi.fn();
		const spawnOjm = vi.fn();
		const { stageNewCli, staged } = stageStub("0.2.98");
		const r = await updateDeployment(proj, opts({ runCmd, spawnOjm, stageNewCli }));

		expect(r.status).toBe("updated");
		expect(r.to).toBe("0.2.98");
		expect(r.backupDir).toBeTruthy();
		expect(runCmd).toHaveBeenCalledWith("pnpm", ["add", "-D", "@oj-module/cli@0.2.98", "@oj-module/runtime@0.2.98", "--registry", "https://reg.example"], proj);
		expect(spawnOjm).toHaveBeenCalledTimes(2);
		expect(String(spawnOjm.mock.calls[0]![0])).toContain(OJM_BIN);
		expect(spawnOjm.mock.calls[0]![1]).toEqual(["vendor"]);
		expect(spawnOjm.mock.calls[1]![1]).toEqual(["build"]);
		expect(spawnOjm.mock.calls[1]![2]).toBe(proj);
		expect(spawnOjm.mock.calls[1]![3]).toEqual({ NPM_CONFIG_REGISTRY: "https://reg.example" });
		expect(staged.dir).not.toBe("");

		// S2 备份：顶层文件 + dist/ 整树，sha256 清单可校验
		const backupDir = path.join(proj, ".ojm-upgrade", fs.readdirSync(path.join(proj, ".ojm-upgrade"))[0]!);
		const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, "manifest.json"), "utf8")) as { files: Array<{ rel: string, sha256: string }>, distBackedUp: boolean };
		expect(manifest.files.some(f => f.rel === "package.json")).toBe(true);
		expect(manifest.files.some(f => f.rel === "src/app/api/x.ts")).toBe(false);
		expect(manifest.distBackedUp).toBe(true);
		expect(fs.readFileSync(path.join(backupDir, "dist", "index.html"), "utf8")).toBe("<html>old</html>\n");
		for (const f of manifest.files)
			expect(sha(path.join(backupDir, f.rel))).toBe(f.sha256);

		// 源码零接触
		expect(fs.readFileSync(path.join(proj, "src", "app", "api", "x.ts"), "utf8")).toBe("export const x = 1;\n");
		expect(fs.readFileSync(path.join(proj, "src", "my-mod", "mine.ts"), "utf8")).toBe("// 自定义模块，升级不许碰\n");
		expect(fs.readFileSync(path.join(proj, "config.yaml"), "utf8")).toBe("server:\n  port: 9781\n");
		expect(logs.join("\n")).toContain("随站 bundle");
	});

	it("场景: --no-build → 跳过 ojm build，仅 vendor 一次", async () => {
		makeProject();
		const spawnOjm = vi.fn();
		await updateDeployment(proj, opts({ spawnOjm, build: false }));
		expect(spawnOjm).toHaveBeenCalledTimes(1);
		expect(spawnOjm.mock.calls[0]![1]).toEqual(["vendor"]);
		expect(logs.join("\n")).toContain("--no-build 跳过");
	});

	it("场景: 随站 bundle 刷新：新 cli shell-dist/bundles → cdn/ + bundles.json", async () => {
		makeProject();
		fakeNewCliBundles(["oj-market-0.2.110.tgz"]);
		const r = await updateDeployment(proj, opts());
		expect(r.status).toBe("updated");
		expect(fs.readFileSync(path.join(proj, "cdn", "oj-market-0.2.110.tgz"), "utf8")).toBe("tgz:oj-market-0.2.110.tgz\n");
		expect(fs.readFileSync(path.join(proj, "cdn", "oj-market-0.2.110.tgz.sig"), "utf8")).toBe("sig:oj-market-0.2.110.tgz\n");
		const bundles = JSON.parse(fs.readFileSync(path.join(proj, "cdn", "bundles.json"), "utf8")) as { solutions: Array<{ name: string, version: string, file: string }> };
		expect(bundles.solutions).toEqual([{ name: "oj-market", version: "0.2.110", file: "oj-market-0.2.110.tgz" }]);
		expect(logs.join("\n")).toContain("已刷新 1 个");
	});

	it("场景: 未显式给 --registry → pnpm add 不转发，子进程不带 registry 环境变量", async () => {
		makeProject();
		const runCmd = vi.fn();
		const spawnOjm = vi.fn();
		await updateDeployment(proj, opts({ runCmd, spawnOjm, registry: undefined }));
		expect(runCmd).toHaveBeenCalledWith("pnpm", ["add", "-D", "@oj-module/cli@0.2.98", "@oj-module/runtime@0.2.98"], proj);
		for (const call of spawnOjm.mock.calls)
			expect(call[3]).toBeUndefined();
	});

	it("场景: runtime 目标版本不存在 → 回退 runtime latest", async () => {
		makeProject();
		const fetchFn = registryStub("0.2.98", { runtimeVersions: ["0.2.97"] }).fetchFn;
		const runCmd = vi.fn();
		await updateDeployment(proj, opts({ fetchFn, runCmd }));
		expect(runCmd).toHaveBeenCalledWith("pnpm", ["add", "-D", "@oj-module/cli@0.2.98", "@oj-module/runtime@0.2.97", "--registry", "https://reg.example"], proj);
		expect(logs.join("\n")).toContain("runtime");
	});
});

describe("功能: deploy update 失败回滚", () => {
	it("场景: pnpm add 失败 → 恢复顶层文件并重装，报告 S3 + 原始错误 + 备份路径", async () => {
		makeProject();
		const runCmd = vi.fn()
			.mockImplementationOnce(() => { throw new Error("ENOSPC"); })
			.mockImplementation(() => {});
		const spawnOjm = vi.fn();
		await expect(updateDeployment(proj, opts({ runCmd, spawnOjm }))).rejects.toThrow(/S3/);
		const out = logs.join("\n");
		expect(out).toContain("ENOSPC");
		expect(out).toContain(".ojm-upgrade");
		expect(out).toContain("回滚");
		expect(readPkg().devDependencies["@oj-module/cli"]).toBe("0.2.97");
		expect(fs.readFileSync(path.join(proj, "pnpm-lock.yaml"), "utf8")).toBe("lockfileVersion: '9.0'\n");
		expect(runCmd).toHaveBeenLastCalledWith("pnpm", ["install"], proj);
		expect(spawnOjm).not.toHaveBeenCalled();
	});

	it("场景: vendor 失败 → 换版回退并报告 S4，声明 bin/ 不在回滚面", async () => {
		makeProject();
		const spawnOjm = vi.fn(() => {
			throw new Error("vendor boom");
		});
		await expect(updateDeployment(proj, opts({ spawnOjm }))).rejects.toThrow(/S4/);
		expect(readPkg().devDependencies["@oj-module/cli"]).toBe("0.2.97");
		const out = logs.join("\n");
		expect(out).toContain("vendor boom");
		expect(out).toContain("不在回滚面");
	});

	it("场景: ojm build 失败 → 报告 S5 并从备份恢复 dist/ 整树", async () => {
		makeProject();
		const spawnOjm = vi.fn()
			.mockImplementationOnce(() => {}) // vendor 成功
			.mockImplementationOnce(() => {
				// build 的 mergeShellSite 会先 rmSync dist/，然后挂
				fs.rmSync(path.join(proj, "dist"), { recursive: true, force: true });
				throw new Error("build boom");
			});
		await expect(updateDeployment(proj, opts({ spawnOjm }))).rejects.toThrow(/S5/);
		const out = logs.join("\n");
		expect(out).toContain("build boom");
		expect(out).toContain("回滚");
		// dist/ 从备份恢复（逐字节）
		expect(fs.readFileSync(path.join(proj, "dist", "index.html"), "utf8")).toBe("<html>old</html>\n");
		expect(fs.readFileSync(path.join(proj, "dist", "modules", "old.js"), "utf8")).toBe("// old artifact\n");
		expect(readPkg().devDependencies["@oj-module/cli"]).toBe("0.2.97");
	});

	it("场景: bundle 刷新失败 → 警告不回滚，升级保持成功", async () => {
		makeProject();
		fakeNewCliBundles(["oj-market-0.2.110.tgz"]);
		fs.rmSync(path.join(proj, "cdn"), { recursive: true, force: true });
		fs.writeFileSync(path.join(proj, "cdn"), "占位文件，让 mkdir cdn/ 抛错\n");
		const runCmd = vi.fn((_cmd: string, args: string[]) => {
			if (args[0] === "add") {
				const pkg = JSON.parse(fs.readFileSync(path.join(proj, "package.json"), "utf8")) as { devDependencies: Record<string, string> };
				pkg.devDependencies["@oj-module/cli"] = "0.2.98";
				pkg.devDependencies["@oj-module/runtime"] = "0.2.98";
				fs.writeFileSync(path.join(proj, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
			}
		});
		const r = await updateDeployment(proj, opts({ runCmd }));
		expect(r.status).toBe("updated");
		expect(readPkg().devDependencies["@oj-module/cli"]).toBe("0.2.98");
		const out = logs.join("\n");
		expect(out).toContain("刷新失败");
		expect(out).not.toContain("回滚");
	});
});

describe("功能: 备份轮换", () => {
	it("场景: 备份超过 3 份 → 最旧被清理", async () => {
		makeProject();
		const base = path.join(proj, ".ojm-upgrade");
		fs.mkdirSync(base, { recursive: true });
		for (const ts of ["backup-20261207000000", "backup-20261208000000", "backup-20261209000000"]) {
			fs.mkdirSync(path.join(base, ts));
			fs.writeFileSync(path.join(base, ts, "manifest.json"), "{}\n");
		}
		const { stageNewCli } = stageStub("0.2.98");
		await updateDeployment(proj, opts({ stageNewCli }));
		const dirs = fs.readdirSync(base).filter(d => d.startsWith("backup-"));
		expect(dirs.length).toBe(3);
		expect(dirs).not.toContain("backup-20261207000000");
	});
});

describe("功能: ojm deploy 空目录首装", () => {
	it("场景: 空目录只评估（无 --yes）→ 输出部署口径后抛 UsageError，零写入", async () => {
		makeEmptyDir();
		await expect(deployProject(proj, opts({ yes: false }))).rejects.toThrow(/仅评估、未执行部署.*--yes/);
		const out = logs.join("\n");
		expect(out).toContain("空目录");
		expect(out).toContain("直接部署");
		expect(out).toContain("0.2.98");
		expect(out).toContain("--yes");
		expect(out).toContain("已存在且为空");
		expect(fs.readdirSync(proj)).toEqual([]);
	});

	it("场景: 目标目录不存在 → 评估阶段友好提示「加 --yes 才创建」后抛 UsageError，且零写入不创建目录", async () => {
		makeEmptyDir();
		const target = path.join(proj, "oj"); // 故意不创建
		await expect(deployProject(target, opts({ yes: false }))).rejects.toThrow(/仅评估、未执行部署.*--yes/);
		const out = logs.join("\n");
		expect(out).toContain("不存在");
		expect(out).toContain("自动创建");
		expect(out).toContain("--yes");
		expect(fs.existsSync(target)).toBe(false); // 评估零写入：目录仍不存在
	});

	it("场景: 非空目录被拒（升级请用 deploy update）", async () => {
		makeEmptyDir();
		fs.writeFileSync(path.join(proj, "readme.md"), "x\n");
		await expect(deployProject(proj, opts())).rejects.toThrow(/ojm deploy update/);
	});

	it("场景: --yes 部署成功：pnpm add → init --yes → pnpm install → build，无备份", async () => {
		makeEmptyDir();
		const runCmd = vi.fn();
		const spawnOjm = vi.fn();
		const r = await deployProject(proj, opts({ runCmd, spawnOjm }));

		expect(r.status).toBe("deployed");
		expect(r.to).toBe("0.2.98");
		expect(runCmd).toHaveBeenNthCalledWith(1, "pnpm", ["add", "-D", "@oj-module/cli@0.2.98", "@oj-module/runtime@0.2.98", "--registry", "https://reg.example"], proj);
		expect(runCmd).toHaveBeenNthCalledWith(2, "pnpm", ["install"], proj);
		expect(spawnOjm).toHaveBeenCalledTimes(2);
		expect(String(spawnOjm.mock.calls[0]![0])).toContain(OJM_BIN);
		expect(spawnOjm.mock.calls[0]![1]).toEqual(["init", "--yes"]);
		expect(spawnOjm.mock.calls[0]![2]).toBe(proj);
		expect(spawnOjm.mock.calls[1]![1]).toEqual(["build"]);
		expect(spawnOjm.mock.calls[1]![3]).toEqual({ NPM_CONFIG_REGISTRY: "https://reg.example" });
		expect(fs.existsSync(path.join(proj, ".ojm-upgrade"))).toBe(false);
		expect(logs.join("\n")).toContain("部署完成");
	});

	it("场景: --no-build → 不跑 ojm build，只有 init --yes", async () => {
		makeEmptyDir();
		const spawnOjm = vi.fn();
		const r = await deployProject(proj, opts({ spawnOjm, build: false }));
		expect(r.status).toBe("deployed");
		expect(spawnOjm).toHaveBeenCalledTimes(1);
		expect(spawnOjm.mock.calls[0]![1]).toEqual(["init", "--yes"]);
		expect(logs.join("\n")).toContain("--no-build");
	});

	it("场景: init --yes 失败 → 清空回空目录，报告 S4 与原因", async () => {
		makeEmptyDir();
		const spawnOjm = vi.fn(() => {
			fs.writeFileSync(path.join(proj, "package.json"), "{}\n");
			fs.mkdirSync(path.join(proj, "src"), { recursive: true });
			throw new Error("init boom");
		});
		await expect(deployProject(proj, opts({ spawnOjm }))).rejects.toThrow(/S4/);
		expect(fs.readdirSync(proj)).toEqual([]);
		const out = logs.join("\n");
		expect(out).toContain("init boom");
		expect(out).toContain("空目录");
	});

	it("场景: ojm build 失败（S6）→ 清空回空目录，报告 build 阶段", async () => {
		makeEmptyDir();
		const spawnOjm = vi.fn()
			.mockImplementationOnce(() => {}) // init
			.mockImplementationOnce(() => { throw new Error("build boom"); }); // build
		await expect(deployProject(proj, opts({ spawnOjm }))).rejects.toThrow(/S6/);
		expect(fs.readdirSync(proj)).toEqual([]);
		expect(logs.join("\n")).toContain("build boom");
	});

	it("场景: pnpm add 失败（S3）→ 清空回空目录", async () => {
		makeEmptyDir();
		const runCmd = vi.fn(() => {
			throw new Error("network down");
		});
		await expect(deployProject(proj, opts({ runCmd }))).rejects.toThrow(/S3/);
		expect(fs.readdirSync(proj)).toEqual([]);
		expect(logs.join("\n")).toContain("network down");
	});
});

describe("功能: 临时 stage 目录清理（成功 / 失败 / 早退都触发）", () => {
	it("deploy 成功 → stage.cleanup 调一次", async () => {
		makeEmptyDir();
		const cleanup = vi.fn();
		await deployProject(proj, opts({ stageNewCli: stageStubWithCleanup("0.2.98", cleanup) }));
		expect(cleanup).toHaveBeenCalledTimes(1);
	});

	it("deploy update 成功 → stage.cleanup 调一次", async () => {
		makeProject();
		const cleanup = vi.fn();
		await updateDeployment(proj, opts({ stageNewCli: stageStubWithCleanup("0.2.98", cleanup) }));
		expect(cleanup).toHaveBeenCalledTimes(1);
	});

	it("deploy update 回滚失败路径 → stage.cleanup 仍调一次", async () => {
		makeProject();
		const cleanup = vi.fn();
		const runCmd = vi.fn()
			.mockImplementationOnce(() => { throw new Error("ENOSPC"); })
			.mockImplementation(() => {});
		await expect(updateDeployment(proj, opts({ stageNewCli: stageStubWithCleanup("0.2.98", cleanup), runCmd }))).rejects.toThrow(/S3/);
		expect(cleanup).toHaveBeenCalledTimes(1);
	});

	it("resolveContext 在 stage 之后抛错（runtime 无版本）→ 也清理 stage", async () => {
		makeProject();
		const cleanup = vi.fn();
		const fetchFn = registryStub("0.2.98", { runtimeVersions: [] }).fetchFn;
		await expect(updateDeployment(proj, opts({ stageNewCli: stageStubWithCleanup("0.2.98", cleanup), fetchFn }))).rejects.toThrow(/无可用版本/);
		expect(cleanup).toHaveBeenCalledTimes(1);
	});

	it("无 --yes 早退 → stage.cleanup 仍调一次", async () => {
		makeProject();
		const cleanup = vi.fn();
		await expect(updateDeployment(proj, opts({ yes: false, stageNewCli: stageStubWithCleanup("0.2.98", cleanup) }))).rejects.toThrow(/仅评估/);
		expect(cleanup).toHaveBeenCalledTimes(1);
	});
});

describe("功能: 零漂移评估（不打印误导性的全 0 预览）", () => {
	it("内置模块无漂移 → 评估不打印「保护根相对新版本模板漂移预览」", async () => {
		makeProject();
		// 模板树与工程 src/ 完全一致 → collectDefaultModuleDrift 应返回 null
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-stage-nodrift-"));
		fs.mkdirSync(path.join(dir, "templates", "src", "app", "api"), { recursive: true });
		fs.mkdirSync(path.join(dir, "templates", "src", "oj-market"), { recursive: true });
		fs.writeFileSync(path.join(dir, "templates", "src", "app", "api", "x.ts"), "export const x = 1;\n");
		fs.writeFileSync(path.join(dir, "templates", "src", "oj-market", "m.ts"), "export const m = 1;\n");
		fs.writeFileSync(path.join(dir, "templates", "init.include.yaml"), "include:\n  - src/app/api/x.ts\n  - src/oj-market/m.ts\n");
		const stageNewCli = async () => ({ dir });
		await expect(updateDeployment(proj, opts({ yes: false, stageNewCli }))).rejects.toThrow(/仅评估/);
		const out = logs.join("\n");
		expect(out).not.toContain("漂移预览");
		expect(out).not.toContain("modified=0");
	});
});

describe("deploy 回滚覆盖框架声明文件与无 dist 残留清理", () => {
	it("升级前无 dist 时升级中途写出半成品 dist 并抛错：回滚恢复两声明文件且删除残留 dist", async () => {
		makeProject();
		fs.rmSync(path.join(proj, "dist"), { recursive: true, force: true });
		const gPath = path.join(proj, "global.d.ts");
		const pathsPath = path.join(proj, "tsconfig.paths.json");
		fs.writeFileSync(gPath, "// old global types\n");
		fs.writeFileSync(pathsPath, "{\"paths\":{}}\n");

		const spawnOjm = vi.fn((_bin: string, args: string[]) => {
			if (args[0] === "vendor") {
				fs.writeFileSync(gPath, "// rewritten during update\n");
				fs.writeFileSync(pathsPath, "{\"paths\":{\"x\":[\"y\"]}}\n");
			}
			if (args[0] === "build") {
				fs.mkdirSync(path.join(proj, "dist"), { recursive: true });
				fs.writeFileSync(path.join(proj, "dist", "partial.js"), "// partial artifact\n");
				throw new Error("build exploded");
			}
		});

		await expect(updateDeployment(proj, opts({ spawnOjm }))).rejects.toThrow(/升级失败（阶段 S5 ojm build）/);
		expect(fs.readFileSync(gPath, "utf8")).toBe("// old global types\n");
		expect(fs.readFileSync(pathsPath, "utf8")).toBe("{\"paths\":{}}\n");
		expect(fs.existsSync(path.join(proj, "dist"))).toBe(false);
	});

	it("升级前已有 dist 时回滚恢复原 dist 内容不残留半成品", async () => {
		makeProject();
		const spawnOjm = vi.fn((_bin: string, args: string[]) => {
			if (args[0] === "build") {
				fs.rmSync(path.join(proj, "dist"), { recursive: true, force: true });
				fs.mkdirSync(path.join(proj, "dist"), { recursive: true });
				fs.writeFileSync(path.join(proj, "dist", "partial.js"), "// partial\n");
				throw new Error("build failed");
			}
		});

		await expect(updateDeployment(proj, opts({ spawnOjm }))).rejects.toThrow(/升级失败（阶段 S5 ojm build）/);
		expect(fs.readFileSync(path.join(proj, "dist", "index.html"), "utf8")).toBe("<html>old</html>\n");
		expect(fs.existsSync(path.join(proj, "dist", "partial.js"))).toBe(false);
	});
});
