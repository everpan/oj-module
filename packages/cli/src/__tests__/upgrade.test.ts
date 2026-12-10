// BDD：`ojm upgrade` 只升部署产物 + 空目录直接部署（计划 20261210-0922）。
// 升级 = 评估（只读）→ 备份 → pnpm add 新 cli/runtime → 新 CLI 跑 ojm vendor 覆盖 bin/ →
// cdn/ 随站 bundle 刷新（best-effort）；S3/S4 失败回滚并报告（阶段 / 原始错误 / 备份路径）。
// 源码同步（init --yes）退出升级链：src/ 全程零接触，收尾提示按需手动 init / build。
// 空目录 = 直接部署：pnpm add 钉版 → 新 CLI init --yes 全量脚手架；失败清空回空目录。
// 外部操作全注入：fetchFn（registry packument）/ runCmd（pnpm）/ spawnOjm（新 cli 子命令）/
// stageNewCli（下载解包目标版本 cli 到临时目录——测试用本地假模板树顶替）。
import type { UpgradeOptions } from "../upgrade";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { upgradeProject } from "../upgrade";

let proj: string;
let logs: string[];

/** 造一个最小 ojm 工程：钉版 package.json + 内置清单 + 保护根 + 自定义模块 + config + 旧二进制 */
function makeProject(cliVersion = "0.2.97") {
	proj = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-upgrade-"));
	fs.mkdirSync(path.join(proj, "src", "app", "api"), { recursive: true });
	fs.mkdirSync(path.join(proj, "src", "oj-market"), { recursive: true });
	fs.mkdirSync(path.join(proj, "src", "my-mod"), { recursive: true });
	fs.mkdirSync(path.join(proj, "bin"), { recursive: true });
	fs.writeFileSync(path.join(proj, "src", ".ojm-builtin.json"), "[]\n");
	fs.writeFileSync(path.join(proj, "src", "app", "api", "x.ts"), "export const x = 1;\n");
	fs.writeFileSync(path.join(proj, "src", "oj-market", "m.ts"), "export const m = 1;\n");
	fs.writeFileSync(path.join(proj, "src", "my-mod", "mine.ts"), "// 自定义模块，升级不许碰\n");
	fs.writeFileSync(path.join(proj, "config.yaml"), "server:\n  port: 9781\n");
	fs.writeFileSync(path.join(proj, "bin", "oj"), "#!/bin/sh\n"); // 本地旧二进制占位
	fs.writeFileSync(path.join(proj, "bin", ".oj-version"), "v0.1.120\n");
	fs.writeFileSync(path.join(proj, "package.json"), `${JSON.stringify({
		name: "demo",
		private: true,
		devDependencies: { "@oj-module/cli": cliVersion, "@oj-module/runtime": cliVersion },
	}, null, 2)}\n`);
	fs.writeFileSync(path.join(proj, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
	return proj;
}

/** 空目录（部署模式用）：只建目录不落任何文件 */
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

/**
 * stageNewCli 桩：临时目录造一份「新版本」模板树（含 config.yaml）；runtimeVersion
 *  缺省 undefined——走 packument 配对裁决（与真实 defaultStage「快照缺省时回退」语义一致）
 */
function stageStub(version: string, runtimeVersion?: string) {
	const staged = { dir: "", runtimeVersion };
	const stageNewCli = async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ojm-stage-${version}-`));
		fs.mkdirSync(path.join(dir, "templates", "src", "app", "api"), { recursive: true });
		fs.mkdirSync(path.join(dir, "templates", "src", "oj-market"), { recursive: true });
		// 新模板：x.ts 内容升级 + 新增 y.ts；config.yaml 多一个顶层键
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

function opts(over: Partial<UpgradeOptions> = {}): UpgradeOptions {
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

/** 在工程内伪造「新 CLI 已装好」的随站 bundle 目录（S5 刷新的读取源） */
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

describe("功能: 升级评估（只读）", () => {
	it("场景: 无 --yes → 打印评估（版本/二进制预告/漂移/受影响面声明），零写入", async () => {
		makeProject();
		const r = await upgradeProject(proj, opts({ yes: false }));

		expect(r.status).toBe("assessed");
		const out = logs.join("\n");
		expect(out).toContain("0.2.97");
		expect(out).toContain("0.2.98");
		expect(out).toContain("v0.1.120"); // bin/ 本地版本预告
		expect(out).toContain("vendor"); // 将由新 CLI ojm vendor 覆盖
		expect(out).toContain("modified"); // 漂移预览：x.ts 本地版 vs 新模板
		expect(out).toContain("src/app/api/x.ts");
		expect(out).toContain("手动 ojm init --yes"); // 漂移不再自动恢复
		expect(out).toContain("不做源码同步"); // 受影响面新口径
		expect(out).toContain("new_key"); // config.yaml 顶层键差集提示
		expect(out).toContain("--yes");
		// 零写入：无备份目录、package.json 未动、保护根未动、bin/ 未动
		expect(fs.existsSync(path.join(proj, ".ojm-upgrade"))).toBe(false);
		expect(readPkg().devDependencies["@oj-module/cli"]).toBe("0.2.97");
		expect(fs.readFileSync(path.join(proj, "src", "app", "api", "x.ts"), "utf8")).toBe("export const x = 1;\n");
		expect(fs.readFileSync(path.join(proj, "bin", ".oj-version"), "utf8")).toBe("v0.1.120\n");
	});

	it("场景: 已是最新版本 → 提示并零写入，附单独升二进制指引", async () => {
		makeProject("0.2.98");
		const r = await upgradeProject(proj, opts({ yes: true }));
		expect(r.status).toBe("up-to-date");
		const out = logs.join("\n");
		expect(out).toContain("已是最新");
		expect(out).toContain("ojm vendor");
		expect(fs.existsSync(path.join(proj, ".ojm-upgrade"))).toBe(false);
	});

	it("场景: --to 指定不存在的版本 → 拒绝（exit 原因），零写入", async () => {
		makeProject();
		await expect(upgradeProject(proj, opts({ to: "9.9.9" }))).rejects.toThrow(/9\.9\.9/);
		expect(fs.existsSync(path.join(proj, ".ojm-upgrade"))).toBe(false);
	});
});

describe("功能: 升级成功路径（只升部署产物）", () => {
	it("场景: --yes 全链路：评估→备份→pnpm add→新 cli vendor→bundle 刷新；src/ 零接触", async () => {
		makeProject();
		const runCmd = vi.fn();
		const spawnOjm = vi.fn();
		const { stageNewCli, staged } = stageStub("0.2.98");
		const r = await upgradeProject(proj, opts({ runCmd, spawnOjm, stageNewCli }));

		expect(r.status).toBe("upgraded");
		expect(r.to).toBe("0.2.98");
		expect(r.backupDir).toBeTruthy();
		// S3：pnpm add 精确钉版 cli + runtime（lockstep 同版本；显式 --registry 转发给 pnpm）
		expect(runCmd).toHaveBeenCalledWith("pnpm", ["add", "-D", "@oj-module/cli@0.2.98", "@oj-module/runtime@0.2.98", "--registry", "https://reg.example"], proj);
		// S4：新 cli 的 bin/ojm.mjs 跑 vendor（覆盖 bin/ 二进制），registry 经环境变量贯穿
		expect(spawnOjm).toHaveBeenCalledTimes(1);
		const [binArg, binArgs, cwdArg, envArg] = spawnOjm.mock.calls[0]! as unknown[];
		expect(String(binArg)).toContain(OJM_BIN);
		expect(binArgs).toEqual(["vendor"]);
		expect(cwdArg).toBe(proj);
		expect(envArg).toEqual({ NPM_CONFIG_REGISTRY: "https://reg.example" });
		expect(staged.dir).not.toBe(""); // 评估阶段确实拉了目标版本模板做漂移对比
		// S2：备份落盘且 sha256 清单可校验；备份面收敛为顶层文件（不含保护根整树）
		const backupDir = path.join(proj, ".ojm-upgrade", fs.readdirSync(path.join(proj, ".ojm-upgrade"))[0]!);
		const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, "manifest.json"), "utf8")) as { files: Array<{ rel: string, sha256: string }> };
		expect(manifest.files.some(f => f.rel === "package.json")).toBe(true);
		expect(manifest.files.some(f => f.rel === "src/app/api/x.ts")).toBe(false); // 保护根退出备份面
		for (const f of manifest.files)
			expect(sha(path.join(backupDir, f.rel))).toBe(f.sha256);
		// 源码零接触（不再 init --yes）：保护根本地修改逐字节不变
		expect(fs.readFileSync(path.join(proj, "src", "app", "api", "x.ts"), "utf8")).toBe("export const x = 1;\n");
		expect(fs.readFileSync(path.join(proj, "src", "my-mod", "mine.ts"), "utf8")).toBe("// 自定义模块，升级不许碰\n");
		expect(fs.readFileSync(path.join(proj, "config.yaml"), "utf8")).toBe("server:\n  port: 9781\n");
		// 无随站 bundle 源 → 跳过行
		expect(logs.join("\n")).toContain("随站 bundle");
	});

	it("场景: 随站 bundle 刷新：新 cli shell-dist/bundles → cdn/ + bundles.json", async () => {
		makeProject();
		fakeNewCliBundles(["oj-market-0.2.110.tgz"]);
		const r = await upgradeProject(proj, opts());

		expect(r.status).toBe("upgraded");
		expect(fs.readFileSync(path.join(proj, "cdn", "oj-market-0.2.110.tgz"), "utf8")).toBe("tgz:oj-market-0.2.110.tgz\n");
		expect(fs.readFileSync(path.join(proj, "cdn", "oj-market-0.2.110.tgz.sig"), "utf8")).toBe("sig:oj-market-0.2.110.tgz\n");
		const bundles = JSON.parse(fs.readFileSync(path.join(proj, "cdn", "bundles.json"), "utf8")) as { solutions: Array<{ name: string, version: string, file: string }> };
		expect(bundles.solutions).toEqual([{ name: "oj-market", version: "0.2.110", file: "oj-market-0.2.110.tgz" }]);
		expect(logs.join("\n")).toContain("已刷新 1 个");
	});

	it("场景: 未显式给 --registry → pnpm add 不转发 registry，vendor 子进程不带 registry 环境变量", async () => {
		makeProject();
		const runCmd = vi.fn();
		const spawnOjm = vi.fn();
		await upgradeProject(proj, opts({ runCmd, spawnOjm, registry: undefined }));
		expect(runCmd).toHaveBeenCalledWith("pnpm", ["add", "-D", "@oj-module/cli@0.2.98", "@oj-module/runtime@0.2.98"], proj);
		const envArg = spawnOjm.mock.calls[0]![3] as unknown;
		expect(envArg).toBeUndefined();
	});

	it("场景: runtime 目标版本不存在 → 回退 runtime latest 并在输出注明", async () => {
		makeProject();
		const fetchFn = registryStub("0.2.98", { runtimeVersions: ["0.2.97"] }).fetchFn;
		const runCmd = vi.fn();
		await upgradeProject(proj, opts({ fetchFn, runCmd }));
		expect(runCmd).toHaveBeenCalledWith("pnpm", ["add", "-D", "@oj-module/cli@0.2.98", "@oj-module/runtime@0.2.97", "--registry", "https://reg.example"], proj);
		expect(logs.join("\n")).toContain("runtime");
	});
});

describe("功能: 失败回滚（备份恢复 + 原因报告）", () => {
	it("场景: pnpm add 失败 → 恢复 package.json/lock 并重装，报告 S3 + 原始错误 + 备份路径", async () => {
		makeProject();
		const runCmd = vi.fn()
			.mockImplementationOnce(() => { throw new Error("ENOSPC"); }) // pnpm add 挂
			.mockImplementation(() => {}); // 回滚后的 pnpm install
		const spawnOjm = vi.fn();
		await expect(upgradeProject(proj, opts({ runCmd, spawnOjm }))).rejects.toThrow(/S3/);
		const out = logs.join("\n");
		expect(out).toContain("ENOSPC");
		expect(out).toContain(".ojm-upgrade");
		expect(out).toContain("回滚");
		// 恢复到位
		expect(readPkg().devDependencies["@oj-module/cli"]).toBe("0.2.97");
		expect(fs.readFileSync(path.join(proj, "pnpm-lock.yaml"), "utf8")).toBe("lockfileVersion: '9.0'\n");
		// 回滚后补一次 pnpm install（旧版本）
		expect(runCmd).toHaveBeenLastCalledWith("pnpm", ["install"], proj);
		// vendor 未执行
		expect(spawnOjm).not.toHaveBeenCalled();
	});

	it("场景: vendor 失败 → 换版回退并报告 S4，声明 bin/ 不在回滚面", async () => {
		makeProject();
		const spawnOjm = vi.fn(() => {
			throw new Error("vendor boom");
		});
		await expect(upgradeProject(proj, opts({ spawnOjm }))).rejects.toThrow(/S4/);
		expect(readPkg().devDependencies["@oj-module/cli"]).toBe("0.2.97");
		const out = logs.join("\n");
		expect(out).toContain("vendor boom");
		expect(out).toContain("不在回滚面");
	});

	it("场景: bundle 刷新失败 → 警告不回滚，升级保持成功", async () => {
		makeProject();
		fakeNewCliBundles(["oj-market-0.2.110.tgz"]);
		fs.rmSync(path.join(proj, "cdn"), { recursive: true, force: true });
		fs.writeFileSync(path.join(proj, "cdn"), "占位文件，让 mkdir cdn/ 抛错\n"); // cdn 被同名文件占位
		// pnpm add 桩模拟真实副作用：把新钉版落进 package.json
		const runCmd = vi.fn((_cmd: string, args: string[]) => {
			if (args[0] === "add") {
				const pkg = JSON.parse(fs.readFileSync(path.join(proj, "package.json"), "utf8")) as { devDependencies: Record<string, string> };
				pkg.devDependencies["@oj-module/cli"] = "0.2.98";
				pkg.devDependencies["@oj-module/runtime"] = "0.2.98";
				fs.writeFileSync(path.join(proj, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
			}
		});
		const r = await upgradeProject(proj, opts({ runCmd }));

		expect(r.status).toBe("upgraded");
		expect(readPkg().devDependencies["@oj-module/cli"]).toBe("0.2.98"); // 换版保持，未被回滚
		const out = logs.join("\n");
		expect(out).toContain("刷新失败"); // 警告点名刷新失败面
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
		await upgradeProject(proj, opts({ stageNewCli }));
		const dirs = fs.readdirSync(base).filter(d => d.startsWith("backup-"));
		expect(dirs.length).toBe(3);
		expect(dirs).not.toContain("backup-20261207000000"); // 最旧轮换掉
	});
});

describe("功能: 空目录直接部署", () => {
	it("场景: 空目录只评估（无 --yes）→ 输出直接部署口径，零写入", async () => {
		makeEmptyDir();
		const r = await upgradeProject(proj, opts({ yes: false }));

		expect(r.status).toBe("assessed");
		const out = logs.join("\n");
		expect(out).toContain("空目录");
		expect(out).toContain("直接部署");
		expect(out).toContain("0.2.98");
		expect(out).toContain("--yes");
		expect(fs.readdirSync(proj)).toEqual([]); // 零写入
	});

	it("场景: 空目录 --yes 部署成功：pnpm add 钉版 + 新 cli init --yes，无备份目录", async () => {
		makeEmptyDir();
		const runCmd = vi.fn();
		const spawnOjm = vi.fn(() => {
			// 模拟 init --yes 的落盘职责（真实现由新 CLI 完成）
			fs.mkdirSync(path.join(proj, "src", "app", "api"), { recursive: true });
			fs.writeFileSync(path.join(proj, "package.json"), "{}\n");
		});
		const r = await upgradeProject(proj, opts({ runCmd, spawnOjm }));

		expect(r.status).toBe("deployed");
		expect(r.to).toBe("0.2.98");
		expect(runCmd).toHaveBeenCalledWith("pnpm", ["add", "-D", "@oj-module/cli@0.2.98", "@oj-module/runtime@0.2.98", "--registry", "https://reg.example"], proj);
		expect(spawnOjm).toHaveBeenCalledTimes(1);
		const [binArg, binArgs, cwdArg, envArg] = spawnOjm.mock.calls[0]! as unknown[];
		expect(String(binArg)).toContain(OJM_BIN);
		expect(binArgs).toEqual(["init", "--yes"]);
		expect(cwdArg).toBe(proj);
		expect(envArg).toEqual({ NPM_CONFIG_REGISTRY: "https://reg.example" });
		expect(fs.existsSync(path.join(proj, ".ojm-upgrade"))).toBe(false); // 空目录无既有物，不备份
		expect(logs.join("\n")).toContain("部署完成");
	});

	it("场景: 空目录部署失败 → 清空回空目录，报告阶段与原因", async () => {
		makeEmptyDir();
		const spawnOjm = vi.fn(() => {
			// init 半途落了些文件然后挂
			fs.writeFileSync(path.join(proj, "package.json"), "{}\n");
			fs.mkdirSync(path.join(proj, "src"), { recursive: true });
			fs.writeFileSync(path.join(proj, "src", "x.ts"), "half");
			throw new Error("init boom");
		});
		await expect(upgradeProject(proj, opts({ spawnOjm }))).rejects.toThrow(/S4/);
		expect(fs.readdirSync(proj)).toEqual([]); // 回到空目录
		const out = logs.join("\n");
		expect(out).toContain("init boom");
		expect(out).toContain("空目录");
	});

	it("场景: 非空且未钉 cli 的目录仍拒绝（不是 ojm 工程）", async () => {
		proj = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-notproj-"));
		fs.writeFileSync(path.join(proj, "readme.md"), "x\n");
		await expect(upgradeProject(proj, opts())).rejects.toThrow(/不是 ojm 工程/);
	});
});
