import { Buffer } from "node:buffer";
/**
 * `ojm deploy`（空目录首装 / 发布）与 `ojm deploy update`（升级站点并同步最新版本）。
 *
 * 命令面 2026-12-14 拍板（`docs/plans/20261214-1524-ojm-deploy-command.md`）：
 *  - `ojm deploy [dir]` —— 空目录直接部署，发布「二进制 + 编译产物 + 干净站点」：
 *    pnpm add 钉版 → 新 CLI init --yes 全量脚手架（bin/ 与 cdn/ 由 init 落位）→
 *    pnpm install 补齐 init 合并进来的 devDeps → ojm build 产出 dist/。
 *  - `ojm deploy update [dir]` —— 既有站点升级并同步最新：评估 → 备份（顶层文件 + dist/
 *    整树）→ pnpm add 换版 → 新 CLI vendor 覆盖 bin/ → ojm build 重建 dist/ →
 *    cdn/ 随站 bundle 刷新（best-effort）。
 *
 * 纪律：
 *  - 先评估后执行：评估阶段零工程写入（registry packument + 目标版本 tgz 解到临时目录
 *    只做漂移预览）；无 --yes 打印评估报告后抛 UsageError（退出码 2，明确「加 --yes 执行」），
 *    绝不静默 0 退出——否则 CI/用户会把「只评估、什么都没做」误当成部署成功。
 *  - 改动面收敛：package.json 两个 devDep + node_modules（pnpm）+ bin/（vendor）+
 *    cdn/ 随站 bundle + dist/ 编译产物 + .ojm-upgrade/ 备份目录；config.yaml、src/
 *    （保护根与自定义模块）、站点 DB 一律不碰。
 *  - 备份 + 回退：执行前 sha256 清单备份顶层文件 + dist/ 整树（mergeShellSite 会先
 *    rmSync dist/，必须能恢复）；S3/S4/build 任一失败回滚备份、补 pnpm install，报告
 *    失败阶段 + 原始错误 + 备份路径；bundle 刷新（S6）是派生数据，失败降级为警告。
 *    bin/ 不在回滚面：前进-only。
 *  - 首装失败清空目标目录回空（部署期内容全是本命令所建）；无既有物不备份。
 *  - --no-build 跳过 ojm build：只要脚手架/只要二进制升级的场景。
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { parse as parseYaml } from "yaml";
import { BUILTIN_LIST_FILE } from "./builtin";
import { UsageError } from "./exit-codes";
import { placeBundledSolutions } from "./init";
import { collectDefaultModuleDrift } from "./scaffold-guard";
import { readLocalVersion } from "./vendor";

export const SCOPE_CLI = "@oj-module/cli";
export const SCOPE_RT = "@oj-module/runtime";
/** 备份保留份数（轮换最旧） */
export const BACKUP_KEEP = 3;
/** 顶层备份文件（缺失则跳过；升级不写 src/，保护根不在备份面） */
const TOP_FILES = [
	"package.json",
	"pnpm-lock.yaml",
	"pnpm-workspace.yaml",
	"config.yaml",
	"web.config.ts",
	"tsconfig.json",
	"global.d.ts",
	"tsconfig.paths.json",
	"src/tsconfig.json",
	`src/${BUILTIN_LIST_FILE}`,
] as const;

/** stage 结果：defaultStage 自带 cleanup（清理其临时目录）；注入桩可省略（测试自管生命周期） */
export interface StageResult {
	dir: string
	runtimeVersion?: string
	cleanup?: () => void
}

export interface DeployDeps {
	/** 注入 fetch（测试）；缺省全局 fetch */
	fetchFn?: typeof fetch
	/** 注入下载解包（测试用假模板树顶替）；缺省 packument → tarball → tar -xzf 到临时目录 */
	stageNewCli?: (target: string) => Promise<StageResult>
	/** 注入命令执行器（测试）；缺省 execFileSync stdio:inherit。pnpm add / pnpm install 走这里 */
	runCmd?: (cmd: string, args: string[], cwd: string) => void
	/** 注入新 CLI 子命令执行（测试）；缺省 node <proj>/node_modules/@oj-module/cli/bin/ojm.mjs <args> */
	spawnOjm?: (ojmBin: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) => void
}

export interface DeployOptions extends DeployDeps {
	/** 非交互确认：无则打印评估后抛 UsageError（退出码 2，零写入） */
	yes?: boolean
	/** 钉目标版本（缺省 registry dist-tags.latest） */
	to?: string
	/** registry 地址（缺省 https://registry.npmjs.org） */
	registry?: string
	/** 是否跑 ojm build 产出/重建 dist/（缺省 true；--no-build 关闭） */
	build?: boolean
}

export interface DeployResult {
	status: "up-to-date" | "deployed" | "updated"
	/** 目标版本（up-to-date 时 = 解析出的 latest） */
	to: string
	/** 备份目录（updated 时存在；回滚失败时也指向该备份） */
	backupDir?: string
}

interface Packument {
	"dist-tags": { latest?: string }
	"versions": Record<string, { version: string, dist?: { tarball?: string } }>
}

function defaultRegistryOf(opts: DeployOptions): string {
	return (opts.registry ?? "https://registry.npmjs.org").replace(/\/+$/, "");
}

export async function fetchPackument(registry: string, name: string, fetchFn: typeof fetch): Promise<Packument> {
	const res = await fetchFn(`${registry}/${name.replace("/", "%2f")}`);
	if (!res.ok)
		throw new Error(`registry 不可达：GET ${name} → HTTP ${res.status}`);
	return await res.json() as Packument;
}

/** 默认 stage：下载目标版本 tgz → tar 解到临时目录（漂移对比用模板树 + runtime 配对版本） */
export async function defaultStage(registry: string, target: string, fetchFn: typeof fetch): Promise<StageResult> {
	const doc = await fetchPackument(registry, SCOPE_CLI, fetchFn);
	const tarball = doc.versions[target]?.dist?.tarball;
	if (!tarball)
		throw new Error(`registry 上 ${SCOPE_CLI}@${target} 没有 dist.tarball`);
	const res = await fetchFn(tarball);
	if (!res.ok)
		throw new Error(`tarball 下载失败：HTTP ${res.status}`);
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `ojm-deploy-${target}-`));
	const tgz = path.join(tmp, "cli.tgz");
	fs.writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
	execFileSync("tar", ["-xzf", tgz, "-C", tmp]);
	const dir = path.join(tmp, "package");
	// runtime 配对版本取新 cli 自带的宿主版本快照（lockstep 真源）；缺省 undefined → 外面回退
	let runtimeVersion: string | undefined;
	try {
		const snap = JSON.parse(fs.readFileSync(path.join(dir, "vendor", "host-versions.json"), "utf8")) as { matrix?: Record<string, string> };
		runtimeVersion = snap.matrix?.[SCOPE_RT];
	}
	catch { /* 快照缺失：回退 packument 裁决 */ }
	// 临时目录（tgz + 解包出的 package/）由调用方在命令结束后清理；force 保证重复调用安全
	return { dir, runtimeVersion, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

export function currentCliVersion(projectRoot: string): string {
	const pkgPath = path.join(projectRoot, "package.json");
	if (!fs.existsSync(pkgPath))
		throw new Error(`[ojm] ${projectRoot} 没有 package.json，不是 ojm 工程（空目录请用 ojm deploy 首装）`);
	const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { devDependencies?: Record<string, string> };
	const v = pkg.devDependencies?.[SCOPE_CLI];
	if (!v)
		throw new Error(`[ojm] package.json 未钉 ${SCOPE_CLI}——请先 ojm init 或 ojm deploy 建工程`);
	return v.replace(/^\D*/, ""); // 剥 ^/~ 等前缀（init 产物是精确版本，防御一手）
}

export function topLevelKeys(yamlText: string): Set<string> {
	try {
		const doc = parseYaml(yamlText) as unknown;
		return new Set(doc !== null && typeof doc === "object" ? Object.keys(doc as Record<string, unknown>) : []);
	}
	catch {
		return new Set(); // 解析不了就当无键（评估是建议面，不阻断）
	}
}

export interface BackupManifest {
	created: string
	files: Array<{ rel: string, sha256: string, size: number }>
	/** dist/ 整树是否纳入备份（mergeShellSite 会 rmSync dist/，build 失败须能恢复） */
	distBackedUp: boolean
	/** src/ 整树是否纳入备份（源码同步类命令 init --yes 会覆盖内置模块，失败须能恢复） */
	srcBackedUp?: boolean
}

/**
 * 备份：顶层清单文件（存在才收）+ dist/ 整树；源码同步类命令（ojm update）另含 src/ 整树。
 * sha256 清单落备份目录。
 */
export function takeBackup(projectRoot: string, backupRoot: string, opts: { includeSrc?: boolean } = {}): string {
	const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
	const dir = path.join(backupRoot, `backup-${stamp}`);
	fs.mkdirSync(dir, { recursive: true });
	const files: BackupManifest["files"] = [];
	for (const rel of TOP_FILES) {
		const abs = path.join(projectRoot, rel);
		if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
			const buf = fs.readFileSync(abs);
			files.push({ rel, sha256: crypto.createHash("sha256").update(buf).digest("hex"), size: buf.length });
			const dest = path.join(dir, rel);
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			fs.writeFileSync(dest, buf);
		}
	}
	// dist/ 整树（build 的 mergeShellSite 会先清空它，失败必须能恢复）
	let distBackedUp = false;
	const distDir = path.join(projectRoot, "dist");
	if (fs.existsSync(distDir) && fs.statSync(distDir).isDirectory()) {
		fs.cpSync(distDir, path.join(dir, "dist"), { recursive: true });
		distBackedUp = true;
	}
	// src/ 整树（仅源码同步类命令：init --yes 会覆盖内置模块源码）
	let srcBackedUp = false;
	if (opts.includeSrc) {
		const srcDir = path.join(projectRoot, "src");
		if (fs.existsSync(srcDir) && fs.statSync(srcDir).isDirectory()) {
			fs.cpSync(srcDir, path.join(dir, "src"), { recursive: true });
			srcBackedUp = true;
		}
	}
	files.sort((a, b) => a.rel.localeCompare(b.rel));
	fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify({ created: new Date().toISOString(), files, distBackedUp, ...(srcBackedUp ? { srcBackedUp } : {}) }, null, 2)}\n`);
	// 轮换：保留最近 BACKUP_KEEP 份（olds 已含本次新备份）
	const olds = fs.readdirSync(backupRoot).filter(d => d.startsWith("backup-")).sort();
	for (const old of olds.slice(0, Math.max(0, olds.length - BACKUP_KEEP)))
		fs.rmSync(path.join(backupRoot, old), { recursive: true, force: true });
	return dir;
}

/** 回滚：备份文件逐份写回；src/、dist/ 整树恢复（含被 init 覆盖 / build 清空后失败的场景） */
export function restoreBackup(projectRoot: string, dir: string): void {
	const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as BackupManifest;
	for (const f of manifest.files) {
		const dest = path.join(projectRoot, f.rel);
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		fs.writeFileSync(dest, fs.readFileSync(path.join(dir, f.rel)));
	}
	if (manifest.srcBackedUp) {
		fs.rmSync(path.join(projectRoot, "src"), { recursive: true, force: true });
		fs.cpSync(path.join(dir, "src"), path.join(projectRoot, "src"), { recursive: true });
	}
	// 升级前无 dist（distBackedUp=false）时也要清掉本次留下的半成品 dist，不留「已完整恢复」假象
	fs.rmSync(path.join(projectRoot, "dist"), { recursive: true, force: true });
	if (manifest.distBackedUp)
		fs.cpSync(path.join(dir, "dist"), path.join(projectRoot, "dist"), { recursive: true });
}

export function fmtDrift(drift: { modified: string[], missing: string[], extra: string[] }): string {
	return [
		`modified=${drift.modified.length}${drift.modified.length ? `（${drift.modified.slice(0, 5).join(", ")}${drift.modified.length > 5 ? "…" : ""}）` : ""}`,
		`missing=${drift.missing.length}${drift.missing.length ? `（${drift.missing.slice(0, 5).join(", ")}${drift.missing.length > 5 ? "…" : ""}）` : ""}`,
		`extra=${drift.extra.length}${drift.extra.length ? `（${drift.extra.slice(0, 5).join(", ")}${drift.extra.length > 5 ? "…" : ""}）` : ""}`,
	].join("，");
}

/** 共用上下文：注入点解析 + 版本裁决（packument + stage），评估阶段零写入 */
export async function resolveContext(projectRoot: string, opts: DeployOptions) {
	const registry = defaultRegistryOf(opts);
	const fetchFn = opts.fetchFn ?? fetch;
	const runCmd = opts.runCmd ?? ((cmd: string, args: string[], cwd: string): void => {
		execFileSync(cmd, args, { cwd, stdio: "inherit" });
	});
	const stageNewCli = opts.stageNewCli ?? (async (target: string) => await defaultStage(registry, target, fetchFn));
	const spawnOjm = opts.spawnOjm ?? ((ojmBin: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): void => {
		execFileSync(process.execPath, [ojmBin, ...args], { cwd, stdio: "inherit", env: env ? { ...process.env, ...env } : process.env });
	});
	const log = (s: string): void => console.log(`[ojm] ${s}`);
	const ojmBin = path.join(projectRoot, "node_modules", "@oj-module", "cli", "bin", "ojm.mjs");
	// 显式 --registry 贯穿子进程：pnpm add 走 CLI 参数，ojm 子命令（vendor/init/build 内部的
	// npm view/install）走 NPM_CONFIG_REGISTRY——用户 registry 意图必须全链路生效
	const childEnv = opts.registry !== undefined ? { NPM_CONFIG_REGISTRY: registry } : undefined;

	const cliDoc = await fetchPackument(registry, SCOPE_CLI, fetchFn);
	const rtDoc = await fetchPackument(registry, SCOPE_RT, fetchFn);
	const target = opts.to ?? cliDoc["dist-tags"].latest;
	if (target === undefined || cliDoc.versions[target] === undefined) {
		const avail = Object.keys(cliDoc.versions).slice(-5).join(", ");
		throw new Error(`[ojm] 目标版本 ${target ?? "(无 latest)"} 不在 ${SCOPE_CLI} 已发布版本中（最近可用：${avail}）`);
	}
	const stage = await stageNewCli(target);
	const runtimeVersion = stage.runtimeVersion ?? (rtDoc.versions[target] !== undefined ? target : rtDoc["dist-tags"].latest);
	if (runtimeVersion === undefined) {
		stage.cleanup?.();
		throw new Error(`[ojm] ${SCOPE_RT} 无可用版本（packument 缺 latest）`);
	}

	const addArgs = ["add", "-D", `${SCOPE_CLI}@${target}`, `${SCOPE_RT}@${runtimeVersion}`];
	if (opts.registry !== undefined)
		addArgs.push("--registry", registry);

	return { registry, fetchFn, runCmd, stageNewCli, spawnOjm, log, ojmBin, childEnv, target, runtimeVersion, stage, addArgs, doBuild: opts.build ?? true };
}

export type Ctx = Awaited<ReturnType<typeof resolveContext>>;

/** 升级回滚闭包（deploy update 与 update 共用：恢复备份 + pnpm install 后抛升级阶段错误） */
export function makeUpgradeRollback(projectRoot: string, backupDir: string, log: Ctx["log"], runCmd: Ctx["runCmd"]): (stageNo: string, error: unknown) => never {
	return (stageNo: string, error: unknown): never => {
		const msg = error instanceof Error ? error.message : String(error);
		log(`升级失败（阶段 ${stageNo}）：${msg}——正在回滚备份…`);
		try {
			restoreBackup(projectRoot, backupDir);
			runCmd("pnpm", ["install"], projectRoot);
		}
		catch (rb) {
			throw new Error(`[ojm] 升级失败（阶段 ${stageNo}）：${msg}\n⚠️ 自动回滚也失败：${(rb as Error).message}——请从备份手动恢复：${backupDir}`);
		}
		throw new Error(`[ojm] 升级失败（阶段 ${stageNo}）：${msg}\n已回滚至升级前状态（备份保留在 ${backupDir}）`);
	};
}

type VendorStageCtx = Pick<Ctx, "log" | "runCmd" | "spawnOjm" | "ojmBin" | "childEnv" | "addArgs" | "target" | "runtimeVersion">;

/** S3 pnpm add + S4 vendor（两段 try/catch 与回滚阶段号共用） */
export function installAndVendorStage(projectRoot: string, ctx: VendorStageCtx, rollback: (stageNo: string, error: unknown) => never): void {
	const { log, runCmd, spawnOjm, ojmBin, childEnv, addArgs, target, runtimeVersion } = ctx;
	try {
		log(`安装 ${SCOPE_CLI}@${target} + ${SCOPE_RT}@${runtimeVersion}…`);
		runCmd("pnpm", addArgs, projectRoot);
	}
	catch (e) {
		rollback("S3 pnpm add", e);
	}

	try {
		log("以新版本 CLI 跑 ojm vendor（覆盖升级 bin/ 二进制）…");
		spawnOjm(ojmBin, ["vendor"], projectRoot, childEnv);
	}
	catch (e) {
		log("bin/ 不在回滚面：vendor 已装的新二进制与旧框架可共存（能力闸门保证兼容）");
		rollback("S4 vendor", e);
	}
}

/** 升级后 cdn/ 随站 bundle 刷新（best-effort，失败只告警不阻断升级） */
export function refreshBundledCdn(projectRoot: string, log: Ctx["log"]): void {
	try {
		const placed = placeBundledSolutions(projectRoot, path.join(projectRoot, "node_modules", "@oj-module", "cli", "shell-dist", "bundles"));
		log(placed ? `cdn/ 随站 bundle 已刷新 ${placed.files.length} 个（bundles.json 意图标记已重写）` : "新 CLI 未内置随站 bundle，跳过 cdn/ 刷新");
	}
	catch (e) {
		log(`⚠️ cdn/ 随站 bundle 刷新失败（不影响升级结果）：${(e as Error).message}——可重跑 ojm init --yes 或手动放置 bundle 补齐`);
	}
}

/** 把 resolveContext 产生的临时 stage 目录包在 finally 里：成功 / 失败 / 早退都清理 */
export async function withStageCleanup<T>(ctx: Ctx, run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	}
	finally {
		ctx.stage.cleanup?.();
	}
}

/** 首装失败：清空目标目录回空（部署期内容全是本命令所建） */
function rollbackDeploy(ctx: Ctx, projectRoot: string, stageNo: string, error: unknown): never {
	const msg = error instanceof Error ? error.message : String(error);
	ctx.log(`部署失败（阶段 ${stageNo}）：${msg}——正在清空部署期内容…`);
	try {
		for (const ent of fs.readdirSync(projectRoot))
			fs.rmSync(path.join(projectRoot, ent), { recursive: true, force: true });
	}
	catch (rb) {
		throw new Error(`[ojm] 部署失败（阶段 ${stageNo}）：${msg}\n⚠️ 自动回滚也失败：${(rb as Error).message}——请手动清空 ${projectRoot} 后重试`);
	}
	throw new Error(`[ojm] 部署失败（阶段 ${stageNo}）：${msg}\n已回滚至空目录（${projectRoot}）`);
}

/**
 * `ojm deploy [dir]` —— 空目录直接部署（目标不存在或严格为空）。
 * 非空且未钉 cli 的目录拒绝：改用 `ojm deploy update`。
 */
export async function deployProject(projectRoot: string, opts: DeployOptions = {}): Promise<DeployResult> {
	const ctx = await resolveContext(projectRoot, opts);
	return await withStageCleanup(ctx, async () => await runDeployProject(ctx, projectRoot, opts));
}

async function runDeployProject(ctx: Ctx, projectRoot: string, opts: DeployOptions): Promise<DeployResult> {
	const { log, runCmd, spawnOjm, ojmBin, childEnv, target, runtimeVersion, addArgs, doBuild } = ctx;

	const dirExists = fs.existsSync(projectRoot);
	const dirEmpty = dirExists && fs.readdirSync(projectRoot).length === 0;
	if (dirExists && !dirEmpty)
		throw new Error(`[ojm] ${projectRoot} 非空，ojm deploy 只部署空目录；升级已有站点请用 ojm deploy update`);

	// 评估阶段就把目标目录状态说清楚：不存在时明确告知「加 --yes 才创建」，
	// 避免「空目录：直接部署」让人误以为目录已经建好（评估本身零写入，不创建目录）。
	const shown = path.relative(process.cwd(), projectRoot) || projectRoot;
	log(dirExists
		? `目标目录 ${shown} 已存在且为空，将直接部署`
		: `目标目录 ${shown} 不存在，加 --yes 执行时会自动创建`);
	log(`空目录：直接部署 ${SCOPE_CLI} ${target}（registry 最新），${SCOPE_RT} 配对 ${runtimeVersion}`);
	log(`部署面：pnpm add 钉版 → 新 CLI init --yes 全量脚手架（src/、config.yaml、证书、bin/、cdn/ 随站 bundle）→ pnpm install${doBuild ? " → ojm build 产出 dist/" : "（--no-build：不产出 dist/）"}`);
	if (!opts.yes) {
		log("以上为评估结果（零写入），未执行部署");
		throw new UsageError(`[ojm] 仅评估、未执行部署。确认后加 --yes 执行：ojm deploy ${shown} --yes`);
	}

	// 空目录无既有物：不备份；失败清空回空目录（部署期内容全是本命令所建）
	fs.mkdirSync(projectRoot, { recursive: true });
	try {
		log(`安装 ${SCOPE_CLI}@${target} + ${SCOPE_RT}@${runtimeVersion}…`);
		runCmd("pnpm", addArgs, projectRoot);
	}
	catch (e) {
		rollbackDeploy(ctx, projectRoot, "S3 pnpm add", e);
	}
	try {
		log("以新版本 CLI 跑 init --yes（全量部署脚手架 + bin/ + 随站 bundle）…");
		spawnOjm(ojmBin, ["init", "--yes"], projectRoot, childEnv);
	}
	catch (e) {
		rollbackDeploy(ctx, projectRoot, "S4 init --yes", e);
	}
	try {
		log("pnpm install（补齐 init 合并进来的 devDependencies）…");
		runCmd("pnpm", ["install"], projectRoot);
	}
	catch (e) {
		rollbackDeploy(ctx, projectRoot, "S5 pnpm install", e);
	}
	if (doBuild) {
		try {
			log("ojm build（产出 dist/ 编译产物）…");
			spawnOjm(ojmBin, ["build"], projectRoot, childEnv);
		}
		catch (e) {
			rollbackDeploy(ctx, projectRoot, "S6 ojm build", e);
		}
	}
	log(`部署完成：${SCOPE_CLI} ${target}（空目录直接部署）。下一步：pnpm dev 起开发，或 ojm preview 预览`);
	return { status: "deployed", to: target };
}

/**
 * `ojm deploy update [dir]` —— 既有站点升级并同步到最新版本。
 * 不做源码同步：src/（保护根与自定义模块）、config.yaml、dist/ 以外的站点 DB 不碰；
 * dist/ 由 ojm build 重建（备份保护），cdn/ bundle best-effort 刷新。
 */
export async function updateDeployment(projectRoot: string, opts: DeployOptions = {}): Promise<DeployResult> {
	const ctx = await resolveContext(projectRoot, opts);
	return await withStageCleanup(ctx, async () => await runUpdateDeployment(ctx, projectRoot, opts));
}

async function runUpdateDeployment(ctx: Ctx, projectRoot: string, opts: DeployOptions): Promise<DeployResult> {
	const { log, runCmd, spawnOjm, ojmBin, childEnv, target, runtimeVersion, stage, addArgs, doBuild } = ctx;

	if (!fs.existsSync(projectRoot) || fs.readdirSync(projectRoot).length === 0)
		throw new Error(`[ojm] ${projectRoot} 为空目录，请用 ojm deploy 首装；ojm deploy update 用于升级已有站点`);

	const current = currentCliVersion(projectRoot);
	log(`升级评估：${SCOPE_CLI} ${current} → ${target}（registry 最新），${SCOPE_RT} 配对 ${runtimeVersion}`);
	const localOj = readLocalVersion(path.join(projectRoot, "bin"));
	log(`bin/（oj 二进制）：本地 ${localOj ?? "未安装"} → 将由新 CLI ojm vendor 覆盖升级（@oj-bin/oj latest）`);
	const drift = collectDefaultModuleDrift(projectRoot, path.join(stage.dir, "templates"));
	if (drift)
		log(`保护根相对新版本模板漂移预览：${fmtDrift(drift)}（有漂移时 ojm build 会被门禁拦下；下一步直接跑：ojm update --to ${target} --yes —— 会备份并覆盖内置模块的本地修改，同步后无需再跑 deploy update）`);
	const tplConfig = path.join(stage.dir, "templates", "config.yaml");
	const projConfig = path.join(projectRoot, "config.yaml");
	if (fs.existsSync(tplConfig) && fs.existsSync(projConfig)) {
		const tplKeys = topLevelKeys(fs.readFileSync(tplConfig, "utf8"));
		const projKeys = topLevelKeys(fs.readFileSync(projConfig, "utf8"));
		const added = [...tplKeys].filter(k => !projKeys.has(k));
		if (added.length > 0)
			log(`config.yaml 新顶层键（评估提示，升级与 init 均不覆盖 config.yaml，请按需手动合并）：${added.join(", ")}`);
	}
	log(`升级面：package.json 两个 devDep + node_modules + bin/（vendor 覆盖）+ dist/（ojm build 重建${doBuild ? "" : "，本次 --no-build 跳过"}）+ cdn/ 随站 bundle；不受影响：config.yaml、src/（含保护根与自定义模块——不做源码同步）、站点 DB`);
	if (current === target) {
		log(`已是最新版本（${target}），无需升级；如需单独升级二进制：ojm vendor`);
		return { status: "up-to-date", to: target };
	}
	if (!opts.yes) {
		log("以上为评估结果（零写入），未执行升级");
		throw new UsageError("[ojm] 仅评估、未执行升级。确认后加 --yes 执行：ojm deploy update <dir> --yes");
	}

	// S2 备份（备份失败 = 中止，此时零改动）；备份面 = 顶层文件 + dist/ 整树
	const backupRoot = path.join(projectRoot, ".ojm-upgrade");
	let backupDir = "";
	try {
		fs.mkdirSync(backupRoot, { recursive: true });
		backupDir = takeBackup(projectRoot, backupRoot);
		log(`已备份至 ${path.relative(projectRoot, backupDir) || backupDir}（含 sha256 清单与 dist/ 整树，保留最近 ${BACKUP_KEEP} 份）`);
	}
	catch (e) {
		throw new Error(`[ojm] 备份失败（升级已中止，工程未改动）：${(e as Error).message}`);
	}

	const rollback = makeUpgradeRollback(projectRoot, backupDir, log, runCmd);

	installAndVendorStage(projectRoot, { log, runCmd, spawnOjm, ojmBin, childEnv, addArgs, target, runtimeVersion }, rollback);

	if (doBuild) {
		try {
			log("ojm build（重建 dist/ 编译产物，同步到新版本）…");
			spawnOjm(ojmBin, ["build"], projectRoot, childEnv);
		}
		catch (e) {
			rollback("S5 ojm build", e);
		}
	}

	refreshBundledCdn(projectRoot, log);

	log(`升级完成：${SCOPE_CLI} ${current} → ${target}。如需回退框架版本，可用备份：${backupDir}`);
	return { status: "updated", to: target, backupDir };
}
