import type { NpmRun } from "../../packages/cli/src/vendor";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isSupportedOjVersion, MIN_OJ_VERSION, NPM_PKG, probeOjRuntime, readLocalVersion, vendorCommand, warnIfOjOutdated } from "../../packages/cli/src/vendor";

/**
 * ojm vendor 子命令（docs/prd/202609111926-vendor-npm-install-design.md）：
 * 下载源为 npm 包 @oj-bin/oj（tag 缺省追 latest，可显式指定），
 * 临时目录 `npm i` 后拷贝 bin/ 进工程，写 .oj-version 标记。
 * （202609040905 旧 GitHub releases 方案已被本文档取代。）
 */

describe("readLocalVersion（N6 标记文件）", () => {
	it("bin/oj 缺失 → null；有 oj 无标记 → null；两者俱在 → 版本串", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-vendor-"));
		const bin = path.join(dir, "bin");
		expect(readLocalVersion(bin)).toBeNull();
		fs.mkdirSync(bin, { recursive: true });
		fs.writeFileSync(path.join(bin, "oj"), "");
		expect(readLocalVersion(bin)).toBeNull();
		fs.writeFileSync(path.join(bin, ".oj-version"), "v0.1.0\n");
		expect(readLocalVersion(bin)).toBe("v0.1.0");
		fs.rmSync(dir, { recursive: true, force: true });
	});
});

describe("probeOjRuntime（发布二进制可用性冒烟）", () => {
	// 假二进制用 sh 脚本，win 不适用
	const posixOnly = process.platform === "win32" ? it.skip : it;

	posixOnly("正常二进制 → ok；JsRuntime ENOENT → 失败并带原始输出", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-oj-probe-"));
		const bin = path.join(dir, "bin");
		fs.mkdirSync(bin, { recursive: true });
		const fake = path.join(bin, "oj");
		fs.writeFileSync(fake, "#!/bin/sh\nexit 0\n");
		fs.chmodSync(fake, 0o755);
		expect(probeOjRuntime(bin)).toEqual({ ok: true, detail: "" });

		fs.writeFileSync(fake, "#!/bin/sh\necho 'Failed to initialize a JsRuntime: No such file or directory (os error 2)' >&2\nexit 1\n");
		fs.chmodSync(fake, 0o755);
		const bad = probeOjRuntime(bin);
		expect(bad.ok).toBe(false);
		expect(bad.detail).toContain("JsRuntime");
		fs.rmSync(dir, { recursive: true, force: true });
	});
});

describe("vendorCommand（US-1..US-6 编排）", () => {
	const ojBin = process.platform === "win32" ? "oj.exe" : "oj";

	/** 假 npm：view 回版本；install 模拟 postinstall 在 <cwd>/bin/ 落盘 */
	function setup(latest = MIN_OJ_VERSION) {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-vendor-cmd-"));
		const calls: string[][] = [];
		const run: NpmRun = (args, cwd) => {
			calls.push(args);
			if (args[0] === "view")
				return `${latest}\n`;
			// install：模拟上游 postinstall 行为（INIT_CWD=cwd → <cwd>/bin/）
			const binDir = path.join(cwd, "bin");
			fs.mkdirSync(path.join(binDir, "plugins"), { recursive: true });
			fs.writeFileSync(path.join(binDir, ojBin), "#!/bin/sh\necho oj\n");
			fs.writeFileSync(path.join(binDir, "plugins", "db.so"), "fake");
			return "";
		};
		return { dir, bin: path.join(dir, "bin"), run, calls };
	}

	it("全新安装 → 幂等跳过 → --force 重装（US-1/2/4）", async () => {
		const { dir, bin, run, calls } = setup();
		const logs: string[] = [];
		const log = (m: string) => logs.push(m);

		await vendorCommand(dir, { force: false }, { run, log, probe: () => ({ ok: true, detail: "" }) });
		expect(fs.readFileSync(path.join(bin, ojBin), "utf-8")).toContain("echo oj");
		// plugins 一并拷贝（上游包内含 plugins/devkit）
		expect(fs.existsSync(path.join(bin, "plugins", "db.so"))).toBe(true);
		expect(fs.readFileSync(path.join(bin, ".oj-version"), "utf-8").trim()).toBe(`v${MIN_OJ_VERSION}`);
		if (process.platform !== "win32")
			expect(fs.statSync(path.join(bin, ojBin)).mode & 0o111).not.toBe(0);
		// 分步人话日志：查询 → 安装（含包@版本）→ 拷贝 → 完成
		const joined = logs.join("\n");
		expect(joined).toMatch(/查询最新版本/);
		expect(joined).toContain(`安装 ${NPM_PKG}@${MIN_OJ_VERSION}`);
		expect(joined).toMatch(/拷贝/);
		expect(joined).toMatch(/安装完成/);
		// npm 调用形态：无 save/lock 副作用
		const install = calls.find(c => c[0] === "install")!;
		expect(install).toContain("--no-save");
		expect(install).toContain("--no-package-lock");
		expect(install.includes(`${NPM_PKG}@${MIN_OJ_VERSION}`)).toBe(true);
		const after1 = calls.length;

		await vendorCommand(dir, { force: false }, { run, log, probe: () => ({ ok: true, detail: "" }) }); // US-2
		expect(calls.filter(c => c[0] === "install")).toHaveLength(1);
		expect(logs.at(-1)).toBe(`[ojm] oj 已是 v${MIN_OJ_VERSION}，跳过。`);

		await vendorCommand(dir, { force: true }, { run, log, probe: () => ({ ok: true, detail: "" }) }); // US-4
		expect(calls.filter(c => c[0] === "install")).toHaveLength(2);
		expect(calls.length).toBeGreaterThan(after1);
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("uPG-02a vendor 升级后同步刷新工程根 global.d.ts（旧版备份 .bak）", async () => {
		const { dir, run: baseRun } = setup(MIN_OJ_VERSION);
		const run: NpmRun = (args, cwd) => {
			const out = baseRun(args, cwd);
			if (args[0] === "install") {
				fs.mkdirSync(path.join(cwd, "bin", "devkit"), { recursive: true });
				fs.writeFileSync(path.join(cwd, "bin", "devkit", "global.d.ts"), "declare const vector: unknown;\n");
			}
			return out;
		};
		fs.writeFileSync(path.join(dir, "global.d.ts"), "// stale\n");
		await vendorCommand(dir, { force: false }, { run, log: () => {}, probe: () => ({ ok: true, detail: "" }) });
		expect(fs.readFileSync(path.join(dir, "global.d.ts"), "utf-8")).toBe("declare const vector: unknown;\n");
		expect(fs.readFileSync(path.join(dir, "global.d.ts.bak"), "utf-8")).toBe("// stale\n");
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("本地旧版 → 更新到最新（US-3）", async () => {
		const { dir, bin, run } = setup(MIN_OJ_VERSION);
		fs.mkdirSync(bin, { recursive: true });
		fs.writeFileSync(path.join(bin, ojBin), "old");
		fs.writeFileSync(path.join(bin, ".oj-version"), "v0.1.0\n");
		await vendorCommand(dir, { force: false }, { run, log: () => {}, probe: () => ({ ok: true, detail: "" }) });
		expect(fs.readFileSync(path.join(bin, ".oj-version"), "utf-8").trim()).toBe(`v${MIN_OJ_VERSION}`);
		expect(fs.readFileSync(path.join(bin, ojBin), "utf-8")).toContain("echo oj");
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("显式 tag：去 v 前缀装指定版本，不再 view（US-5）", async () => {
		const { dir, run, calls } = setup();
		await vendorCommand(dir, { force: false, tag: "v9.9.9" }, { run, log: () => {}, probe: () => ({ ok: true, detail: "" }) });
		expect(calls.some(c => c[0] === "view")).toBe(false);
		const install = calls.find(c => c[0] === "install")!;
		expect(install.includes(`${NPM_PKG}@9.9.9`)).toBe(true);
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("npm i 本身失败 → 人话报错带 stderr 首行（US-6a）", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-vendor-fail-"));
		const run: NpmRun = (args) => {
			if (args[0] === "view")
				return `${MIN_OJ_VERSION}\n`;
			throw Object.assign(new Error("Command failed"), { stderr: Buffer.from("npm ERR! code ETARGET\nnpm ERR! No matching version") });
		};
		await expect(vendorCommand(dir, { force: false }, { run, log: () => {} }))
			.rejects
			.toThrowError(/ETARGET/);
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("安装后 bin/oj 缺失 → 裸跑 postinstall 兜底成功（US-6b）", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-vendor-fallback-"));
		const run: NpmRun = (args, cwd) => {
			if (args[0] === "view")
				return `${MIN_OJ_VERSION}\n`;
			// 模拟 --ignore-scripts：包解开了但 postinstall 没跑
			const pkgDir = path.join(cwd, "node_modules", "@oj-bin", "oj");
			fs.mkdirSync(pkgDir, { recursive: true });
			fs.writeFileSync(
				path.join(pkgDir, "postinstall.js"),
				`const fs=require("fs"),path=require("path");
const bin=path.join(process.env.INIT_CWD,"bin");
fs.mkdirSync(bin,{recursive:true});
fs.writeFileSync(path.join(bin,${JSON.stringify(ojBin)}),"#!/bin/sh\\necho oj\\n");
`,
			);
			return "";
		};
		await vendorCommand(dir, { force: false }, { run, log: () => {}, probe: () => ({ ok: true, detail: "" }) });
		expect(fs.readFileSync(path.join(dir, "bin", ojBin), "utf-8")).toContain("echo oj");
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("兜底后仍无 bin/oj → 人话报错（US-6c，平台不受支持）", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-vendor-noplat-"));
		const run: NpmRun = (args) => {
			if (args[0] === "view")
				return `${MIN_OJ_VERSION}\n`;
			return ""; // 什么都没落盘，也无 postinstall 可兜底
		};
		await expect(vendorCommand(dir, { force: false }, { run, log: () => {} }))
			.rejects
			.toThrowError(/未找到 bin|平台/);
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("安装后探针判定二进制不可用 → 打人话报错但安装仍算完成（不抛错）", async () => {
		const { dir, run } = setup("0.3.0");
		const logs: string[] = [];
		await vendorCommand(dir, { force: false }, {
			run,
			log: m => logs.push(m),
			probe: () => ({ ok: false, detail: "Failed to initialize a JsRuntime: No such file or directory (os error 2)" }),
		});
		expect(fs.existsSync(path.join(dir, "bin", ojBin))).toBe(true);
		const joined = logs.join("\n");
		expect(joined).toMatch(/自检失败/);
		expect(joined).toMatch(/JsRuntime/);
		expect(joined).toMatch(/cargo build --release/);
		expect(joined).toMatch(/oj-release-binary-defect-report/);
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("uPG-02b warnIfOjOutdated：本地 oj 低于门禁 → 输出 cli/runtime/oj 三元组与 vendor 指引；达标或缺标记静默", () => {
		const { dir, bin } = setup(MIN_OJ_VERSION);
		for (const pkg of ["cli", "runtime"]) {
			fs.mkdirSync(path.join(dir, "node_modules", "@oj-module", pkg), { recursive: true });
			fs.writeFileSync(path.join(dir, "node_modules", "@oj-module", pkg, "package.json"), `{"version":"0.2.201-${pkg}"}`);
		}
		const logs: string[] = [];
		warnIfOjOutdated(dir, m => logs.push(m));
		expect(logs).toEqual([]);

		fs.mkdirSync(bin, { recursive: true });
		fs.writeFileSync(path.join(bin, ojBin), "");
		fs.writeFileSync(path.join(bin, ".oj-version"), "v0.1.158\n");
		warnIfOjOutdated(dir, m => logs.push(m));
		expect(logs[0]).toContain("0.2.201-cli");
		expect(logs[0]).toContain("0.2.201-runtime");
		expect(logs[0]).toContain("v0.1.158");
		expect(logs[0]).toContain("ojm vendor");
		fs.rmSync(dir, { recursive: true, force: true });
	});

	/**
	 * 最低 oj 版本门禁：钉在当前最新发布版（ojm 以最新 oj 为准、不做兼容分支）。
	 *
	 * 历史：oj 把启动子命令从 `server` 改成了 `serve`（实测 0.1.28 及以前是
	 * `server`，0.1.32 起是 `serve`）。改名刚发生时 npm 通道只到 0.1.32，门禁
	 * 曾暂定 0.1.32；后抬到 0.1.69（嵌套 handler 组）；**0.1.20 抬到 0.1.73**：
	 * `ojm api` openapi 流水线以平级 `.response`（oj v0.1.72+）与 `del`→`delete`
	 * 操作键归一（v0.1.73+）为前提。低版本 oj 装进来会让 ojm dev/preview 全栈形态
	 * 或 `ojm api` 契约生成失败，所以在 vendor 落地时就拦住。
	 */
	describe("最低 oj 版本门禁（MIN_OJ_VERSION）", () => {
		it(`isSupportedOjVersion：${MIN_OJ_VERSION} 及以上通过，以下拒绝（数值比较非字符串）`, () => {
			expect(isSupportedOjVersion(MIN_OJ_VERSION)).toBe(true);
			expect(isSupportedOjVersion("v0.2.10")).toBe(true);
			// 0.2.9 在 --module-root dev 冷启动丢 ModuleIndex 漏灌 seed（新库 users 空、登录 401），一律拒绝
			expect(isSupportedOjVersion("0.2.9")).toBe(false);
			expect(isSupportedOjVersion("v0.2.8")).toBe(false);
			expect(isSupportedOjVersion("0.2.2")).toBe(false);
			expect(isSupportedOjVersion("v0.2.1")).toBe(false);
			expect(isSupportedOjVersion("0.2.0")).toBe(false);
			expect(isSupportedOjVersion("0.1.158")).toBe(false);
			expect(isSupportedOjVersion("1.0.0")).toBe(true);
			expect(isSupportedOjVersion("0.1.80")).toBe(false);
			// 上一档门禁（0.1.120）：seed 方言件选择在 0.1.121 才落地
			expect(isSupportedOjVersion("0.1.120")).toBe(false);
			expect(isSupportedOjVersion("0.1.85")).toBe(false);
			expect(isSupportedOjVersion("0.1.72")).toBe(false);
			expect(isSupportedOjVersion("0.1.69")).toBe(false);
			expect(isSupportedOjVersion("0.1.50")).toBe(false);
			// 改名前的版本：0.1.32 虽已是 serve，但低于当前门禁
			expect(isSupportedOjVersion("0.1.32")).toBe(false);
			expect(isSupportedOjVersion("0.1.28")).toBe(false);
			expect(isSupportedOjVersion("0.1.11")).toBe(false);
			// 字符串比较会把 0.1.9 判成 > 0.1.81，必须按段数值比
			expect(isSupportedOjVersion("0.1.9")).toBe(false);
		});

		it("追到的 latest 低于门禁 → 拒绝安装并给修复指引（不落盘、不调 install）", async () => {
			const { dir, run, calls } = setup("0.1.32");
			const logs: string[] = [];
			await expect(vendorCommand(dir, { force: false }, { run, log: m => logs.push(m), probe: () => ({ ok: true, detail: "" }) }))
				.rejects
				.toThrowError(new RegExp(MIN_OJ_VERSION.replace(/\./g, "\\.")));
			expect(calls.some(c => c[0] === "install")).toBe(false);
			expect(fs.existsSync(path.join(dir, "bin", "oj"))).toBe(false);
			fs.rmSync(dir, { recursive: true, force: true });
		});

		it("显式 --tag 低于门禁 → 同样拒绝（不做兼容分支）", async () => {
			const { dir, run, calls } = setup(MIN_OJ_VERSION);
			await expect(vendorCommand(dir, { force: false, tag: "v0.1.11" }, { run, log: () => {}, probe: () => ({ ok: true, detail: "" }) }))
				.rejects
				.toThrowError(new RegExp(`${MIN_OJ_VERSION.replace(/\./g, "\\.")}|过低`));
			expect(calls.some(c => c[0] === "install")).toBe(false);
			fs.rmSync(dir, { recursive: true, force: true });
		});

		it("模板后端用了 forTenant → 门禁必须拒绝 0.1.128（该版本 QueryBuilder 无此方法）", () => {
			// 跨包守卫：模板把跨租户读写收敛到 `forTenant()`（oj v0.1.129 起才有），
			// 若有人把 MIN_OJ_VERSION 降到 0.1.129 以下，下游 ojm vendor 装到的 oj 会让
			// 「停用企业 / 开通租户管理员 / 改密」全线 TypeError。这里直接读模板源码，
			// 不依赖 gitignored 的本地 .oj-version 标记（CI 干净克隆里不存在）。
			const wecom = ["store.ts", "tenant-admin.ts"].map(name =>
				fs.readFileSync(path.join(process.cwd(), "packages/cli/templates/src/app/api/auth/_shared/wecom", name), "utf8"));
			const usesForTenant = wecom.some(src => src.split("\n")
				.some(line => /\.forTenant\s*\(/.test(line) && !/^\s*(?:\/\/|\*)/.test(line)));
			expect(usesForTenant, "模板已移除 forTenant 时请同步复核本门禁").toBe(true);
			expect(isSupportedOjVersion("0.1.128")).toBe(false);
		});

		it("机器人接入管理端依赖 oj v0.1.130 凭据三件套 → 门禁拒绝 0.1.129", () => {
			// 模板 admin/service-token、auth/obo 依赖 oj v0.1.130 的 svc jti 在册核销、
			// obo 换签四码与 act_mask_destructive 遮蔽；0.1.129 只有 forTenant，
			// 装到它上面凭据签发/换签面会静默失效。
			expect(isSupportedOjVersion("0.1.129")).toBe(false);
		});

		it("0.1.134 是死版本（MCP 保留前缀致 oj-market 整站拒启）→ 门禁必须拒绝；当前发布底线 0.2.10", () => {
			// oj v0.1.134 把「MCP tool 净化名以 oj_ 开头」判为撞元工具并启动 fail-fast，
			// 模板内建 oj-market 的 24 个 oj_market_* 工具全部撞线；该版本无逃生口
			// （server.mcp.modules 白名单与 expose 三态均不豁免，只能关 mcp.enabled）。
			// 0.1.135 按 migration/oj-requirement-mcp-reserved-prefix.md §5 落地 A+B 解除，
			// 但当前 MIN_OJ_VERSION 已随 0.2.10 抬到修复版，0.1.x 一律低于底线。
			// 若有人把门禁降回 0.1.134，下游 ojm init 会装出一个起不来的工程。
			expect(isSupportedOjVersion("0.1.134")).toBe(false);
			expect(isSupportedOjVersion("0.1.135")).toBe(false);
			expect(isSupportedOjVersion("0.1.136")).toBe(false);
			expect(isSupportedOjVersion("0.1.137")).toBe(false);
		});
	});
});
