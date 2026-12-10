import { Buffer } from "node:buffer";
/**
 * `ojm upgrade` —— 只升部署产物（初版计划 20261122-1055；语义收敛计划 20261210-0922）。
 *
 * 升级对象是**部署实例的产物面**，不是源码：
 *  - pnpm add 换钉 @oj-module/cli + runtime（lockstep 同版本，runtime 缺该版本回退其 latest）
 *  - 新 CLI 自己跑 `ojm vendor` **覆盖 bin/**（oj 二进制 + plugins + devkit）——旧链路
 *    「init 幂等跳过已有 bin/oj」+「新 CLI 能力闸门探测旧二进制低于门禁即抛」会让部署
 *    实例卡死在旧二进制上（升级失败回滚，或升完跑的还是旧 oj），vendor 先行是唯一解
 *  - cdn/ 随站 bundle 刷新（新 CLI shell-dist/bundles → cdn/ + bundles.json，best-effort）
 *  - **不做源码同步**：init --yes 退出升级链，src/（保护根与自定义模块）零接触；内置
 *    模块源码同步（ojm init --yes）与部署产物重建（ojm build）是收尾提示的显式后续步骤
 *  - 空目录（不存在或严格为空）= 直接部署：pnpm add 钉版 → 新 CLI init --yes 全量脚手架
 *    （bin/ 与随站 bundle 由 init 落位）；无既有物不备份，失败清空回空目录
 *
 * 纪律：
 *  - 先评估后执行：评估阶段零工程写入（registry packument + 目标版本 tgz 解到临时目录
 *    只做漂移预览）；无 --yes 打印评估即退。
 *  - 改动面收敛：package.json 两个 devDep + node_modules（pnpm）+ bin/（vendor）+
 *    cdn/ 随站 bundle + .ojm-upgrade/ 备份目录；config.yaml、src/、dist/、overlay DB
 *    （enabled 方案）一律不碰。
 *  - 备份 + 回退：执行前 sha256 清单备份（顶层文件；升级不写 src/，保护根整树退出
 *    备份面），S3-S4 任一失败回滚备份、补 pnpm install，报告失败阶段 + 原始错误 +
 *    备份路径；S5（bundle 刷新）是派生数据，失败降级为警告不回滚。bin/ 不在回滚面：
 *    前进-only，vendor 装上的新二进制与旧框架可共存（能力闸门保证兼容）。
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { parse as parseYaml } from "yaml";
import { BUILTIN_LIST_FILE } from "./builtin";
import { placeBundledSolutions } from "./init";
import { collectDefaultModuleDrift } from "./scaffold-guard";
import { readLocalVersion } from "./vendor";

const SCOPE_CLI = "@oj-module/cli";
const SCOPE_RT = "@oj-module/runtime";
/** 备份保留份数（轮换最旧） */
const BACKUP_KEEP = 3;
/** 顶层备份文件（缺失则跳过；升级不写 src/，保护根不在备份面） */
const TOP_FILES = [
	"package.json",
	"pnpm-lock.yaml",
	"pnpm-workspace.yaml",
	"config.yaml",
	"web.config.ts",
	"tsconfig.json",
	"src/tsconfig.json",
	`src/${BUILTIN_LIST_FILE}`,
] as const;

export interface UpgradeDeps {
	/** 注入 fetch（测试）；缺省全局 fetch */
	fetchFn?: typeof fetch
	/** 注入下载解包（测试用假模板树顶替）；缺省 packument → tarball → tar -xzf 到临时目录 */
	stageNewCli?: (target: string) => Promise<{ dir: string, runtimeVersion?: string }>
	/** 注入命令执行器（测试）；缺省 execFileSync stdio:inherit。pnpm add / pnpm install 走这里 */
	runCmd?: (cmd: string, args: string[], cwd: string) => void
	/** 注入新 CLI 子命令执行（测试）；缺省 node <proj>/node_modules/@oj-module/cli/bin/ojm.mjs <args> */
	spawnOjm?: (ojmBin: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) => void
}

export interface UpgradeOptions extends UpgradeDeps {
	/** 非交互确认：无则打印评估后退出（零写入） */
	yes?: boolean
	/** 钉目标版本（缺省 registry dist-tags.latest） */
	to?: string
	/** registry 地址（缺省 https://registry.npmjs.org） */
	registry?: string
}

export interface UpgradeResult {
	status: "assessed" | "up-to-date" | "upgraded" | "deployed"
	/** 目标版本（up-to-date/assessed 时 = 解析出的 latest） */
	to: string
	/** 备份目录（upgraded 时存在；回滚失败时也指向该备份） */
	backupDir?: string
}

interface Packument {
	"dist-tags": { latest?: string }
	"versions": Record<string, { version: string, dist?: { tarball?: string } }>
}

function defaultRegistryOf(opts: UpgradeOptions): string {
	return (opts.registry ?? "https://registry.npmjs.org").replace(/\/+$/, "");
}

async function fetchPackument(registry: string, name: string, fetchFn: typeof fetch): Promise<Packument> {
	const res = await fetchFn(`${registry}/${name.replace("/", "%2f")}`);
	if (!res.ok)
		throw new Error(`registry 不可达：GET ${name} → HTTP ${res.status}`);
	return await res.json() as Packument;
}

/** 默认 stage：下载目标版本 tgz → tar 解到临时目录（漂移对比用模板树 + runtime 配对版本） */
async function defaultStage(registry: string, target: string, fetchFn: typeof fetch) {
	const doc = await fetchPackument(registry, SCOPE_CLI, fetchFn);
	const tarball = doc.versions[target]?.dist?.tarball;
	if (!tarball)
		throw new Error(`registry 上 ${SCOPE_CLI}@${target} 没有 dist.tarball`);
	const res = await fetchFn(tarball);
	if (!res.ok)
		throw new Error(`tarball 下载失败：HTTP ${res.status}`);
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `ojm-upgrade-${target}-`));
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
	return { dir, runtimeVersion };
}

function currentCliVersion(projectRoot: string): string {
	const pkgPath = path.join(projectRoot, "package.json");
	if (!fs.existsSync(pkgPath))
		throw new Error(`[ojm] ${projectRoot} 没有 package.json，不是 ojm 工程（空目录除外——空目录跑 upgrade 是直接部署）`);
	const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { devDependencies?: Record<string, string> };
	const v = pkg.devDependencies?.[SCOPE_CLI];
	if (!v)
		throw new Error(`[ojm] package.json 未钉 ${SCOPE_CLI}——请先在工程内安装 oj-module 框架`);
	return v.replace(/^\D*/, ""); // 剥 ^/~ 等前缀（init 产物是精确版本，防御一手）
}

function topLevelKeys(yamlText: string): Set<string> {
	try {
		const doc = parseYaml(yamlText) as unknown;
		return new Set(doc !== null && typeof doc === "object" ? Object.keys(doc as Record<string, unknown>) : []);
	}
	catch {
		return new Set(); // 解析不了就当无键（评估是建议面，不阻断）
	}
}

interface BackupManifest {
	created: string
	files: Array<{ rel: string, sha256: string, size: number }>
}

/** 备份：顶层清单文件（存在才收）；sha256 清单落备份目录 */
function takeBackup(projectRoot: string, backupRoot: string): string {
	const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
	const dir = path.join(backupRoot, `backup-${stamp}`);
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
	fs.mkdirSync(dir, { recursive: true });
	files.sort((a, b) => a.rel.localeCompare(b.rel));
	fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify({ created: new Date().toISOString(), files }, null, 2)}\n`);
	// 轮换：保留最近 BACKUP_KEEP 份（olds 已含本次新备份）
	const olds = fs.readdirSync(backupRoot).filter(d => d.startsWith("backup-")).sort();
	for (const old of olds.slice(0, Math.max(0, olds.length - BACKUP_KEEP)))
		fs.rmSync(path.join(backupRoot, old), { recursive: true, force: true });
	return dir;
}

/** 回滚：备份文件逐份写回（顶层文件直接写回；pnpm install 由调用方补） */
function restoreBackup(projectRoot: string, dir: string): void {
	const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as BackupManifest;
	for (const f of manifest.files) {
		const dest = path.join(projectRoot, f.rel);
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		fs.writeFileSync(dest, fs.readFileSync(path.join(dir, f.rel)));
	}
}

function fmtDrift(drift: { modified: string[], missing: string[], extra: string[] }): string {
	return [
		`modified=${drift.modified.length}${drift.modified.length ? `（${drift.modified.slice(0, 5).join(", ")}${drift.modified.length > 5 ? "…" : ""}）` : ""}`,
		`missing=${drift.missing.length}${drift.missing.length ? `（${drift.missing.slice(0, 5).join(", ")}${drift.missing.length > 5 ? "…" : ""}）` : ""}`,
		`extra=${drift.extra.length}${drift.extra.length ? `（${drift.extra.slice(0, 5).join(", ")}${drift.extra.length > 5 ? "…" : ""}）` : ""}`,
	].join("，");
}

export async function upgradeProject(projectRoot: string, opts: UpgradeOptions = {}): Promise<UpgradeResult> {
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
	// 显式 --registry 贯穿子进程：pnpm add 走 CLI 参数，ojm 子命令（vendor/init 内部的
	// npm view/install）走 NPM_CONFIG_REGISTRY——用户 registry 意图必须全链路生效，
	// 否则升级看得见版本却装不上（2026-11-22 真机实锤）
	const childEnv = opts.registry !== undefined ? { NPM_CONFIG_REGISTRY: registry } : undefined;

	// 空目录 = 部署模式（严格空：不存在或零项；非空未钉 cli 的目录仍由 currentCliVersion 拒绝）
	const deploy = !fs.existsSync(projectRoot) || fs.readdirSync(projectRoot).length === 0;

	// S1 评估（只读）：packument 裁决目标版本 + 拉目标 cli（runtime 配对真源；升级模式另做漂移预览）
	const cliDoc = await fetchPackument(registry, SCOPE_CLI, fetchFn);
	const rtDoc = await fetchPackument(registry, SCOPE_RT, fetchFn);
	const target = opts.to ?? cliDoc["dist-tags"].latest;
	if (target === undefined || cliDoc.versions[target] === undefined) {
		const avail = Object.keys(cliDoc.versions).slice(-5).join(", ");
		throw new Error(`[ojm] 目标版本 ${target ?? "(无 latest)"} 不在 ${SCOPE_CLI} 已发布版本中（最近可用：${avail}）`);
	}
	const stage = await stageNewCli(target);
	const runtimeVersion = stage.runtimeVersion ?? (rtDoc.versions[target] !== undefined ? target : rtDoc["dist-tags"].latest);
	if (runtimeVersion === undefined)
		throw new Error(`[ojm] ${SCOPE_RT} 无可用版本（packument 缺 latest）`);

	let current = "";
	if (deploy) {
		log(`空目录：直接部署 ${SCOPE_CLI} ${target}（registry 最新），${SCOPE_RT} 配对 ${runtimeVersion}`);
		log("部署面：pnpm add 钉版（package.json 由 pnpm 生成）+ node_modules + 新 CLI init --yes 全量脚手架（src/、config.yaml、证书、bin/、cdn/ 随站 bundle）");
	}
	else {
		current = currentCliVersion(projectRoot);
		log(`升级评估：${SCOPE_CLI} ${current} → ${target}（registry 最新），${SCOPE_RT} 配对 ${runtimeVersion}`);
		const localOj = readLocalVersion(path.join(projectRoot, "bin"));
		log(`bin/（oj 二进制）：本地 ${localOj ?? "未安装"} → 将由新 CLI ojm vendor 覆盖升级（@oj-bin/oj latest）`);
		const drift = collectDefaultModuleDrift(projectRoot, path.join(stage.dir, "templates"));
		if (drift)
			log(`保护根相对新版本模板漂移预览：${fmtDrift(drift)}（升级不自动恢复源码；如需同步内置模块，升级后手动 ojm init --yes）`);
		const tplConfig = path.join(stage.dir, "templates", "config.yaml");
		const projConfig = path.join(projectRoot, "config.yaml");
		if (fs.existsSync(tplConfig) && fs.existsSync(projConfig)) {
			const tplKeys = topLevelKeys(fs.readFileSync(tplConfig, "utf8"));
			const projKeys = topLevelKeys(fs.readFileSync(projConfig, "utf8"));
			const added = [...tplKeys].filter(k => !projKeys.has(k));
			if (added.length > 0)
				log(`config.yaml 新顶层键（评估提示，升级与 init 均不覆盖 config.yaml，请按需手动合并）：${added.join(", ")}`);
		}
		log("升级面：package.json 两个 devDep + node_modules + bin/（vendor 覆盖）+ cdn/ 随站 bundle；不受影响：config.yaml、src/（含保护根与自定义模块——不做源码同步）、dist/（不自动重建）、站点 DB（已装方案及其 enabled 状态）");
		if (current === target) {
			log(`已是最新版本（${target}），无需升级；如需单独升级二进制：ojm vendor`);
			return { status: "up-to-date", to: target };
		}
	}
	if (!opts.yes) {
		log(`以上为评估结果（零写入）。确认无误后加 --yes 执行${deploy ? "部署" : "升级"}`);
		return { status: "assessed", to: target };
	}

	const addArgs = ["add", "-D", `${SCOPE_CLI}@${target}`, `${SCOPE_RT}@${runtimeVersion}`];
	if (opts.registry !== undefined)
		addArgs.push("--registry", registry);

	if (deploy) {
		// 空目录无既有物：不备份；失败清空回空目录（部署期内容全是本命令所建）
		fs.mkdirSync(projectRoot, { recursive: true });
		const rollbackDeploy = (stageNo: string, error: unknown): never => {
			const msg = error instanceof Error ? error.message : String(error);
			log(`部署失败（阶段 ${stageNo}）：${msg}——正在清空部署期内容…`);
			try {
				for (const ent of fs.readdirSync(projectRoot))
					fs.rmSync(path.join(projectRoot, ent), { recursive: true, force: true });
			}
			catch (rb) {
				throw new Error(`[ojm] 部署失败（阶段 ${stageNo}）：${msg}\n⚠️ 自动回滚也失败：${(rb as Error).message}——请手动清空 ${projectRoot} 后重试`);
			}
			throw new Error(`[ojm] 部署失败（阶段 ${stageNo}）：${msg}\n已回滚至空目录（${projectRoot}）`);
		};
		// S3 钉版：pnpm add 在空目录自动生成 package.json
		try {
			log(`安装 ${SCOPE_CLI}@${target} + ${SCOPE_RT}@${runtimeVersion}…`);
			runCmd("pnpm", addArgs, projectRoot);
		}
		catch (e) {
			rollbackDeploy("S3", e);
		}
		// S4 全量部署：新 CLI init --yes（脚手架 + 证书 + bin/ 由 init 内置 vendor 下载 + 随站 bundle）
		try {
			log("以新版本 CLI 跑 init --yes（全量部署脚手架 + bin/ + 随站 bundle）…");
			spawnOjm(ojmBin, ["init", "--yes"], projectRoot, childEnv);
		}
		catch (e) {
			rollbackDeploy("S4", e);
		}
		log(`部署完成：${SCOPE_CLI} ${target}（空目录直接部署）。下一步：pnpm dev 起开发，或 ojm build 出部署产物 dist/`);
		return { status: "deployed", to: target };
	}

	// S2 备份（备份失败 = 中止，此时零改动）；升级不写 src/，备份面收敛为顶层文件
	const backupRoot = path.join(projectRoot, ".ojm-upgrade");
	let backupDir = "";
	try {
		fs.mkdirSync(backupRoot, { recursive: true });
		backupDir = takeBackup(projectRoot, backupRoot);
		log(`已备份至 ${path.relative(projectRoot, backupDir) || backupDir}（含 sha256 清单，保留最近 ${BACKUP_KEEP} 份）`);
	}
	catch (e) {
		throw new Error(`[ojm] 备份失败（升级已中止，工程未改动）：${(e as Error).message}`);
	}

	const rollback = (stageNo: string, error: unknown): never => {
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

	// S3 换版（显式 --registry 时转发给 pnpm add：用户的 registry 意图必须贯穿全链路）
	try {
		log(`安装 ${SCOPE_CLI}@${target} + ${SCOPE_RT}@${runtimeVersion}…`);
		runCmd("pnpm", addArgs, projectRoot);
	}
	catch (e) {
		rollback("S3", e);
	}

	// S4 二进制覆盖：新 CLI 自己跑 ojm vendor。旧链路「init 幂等跳过已有 bin/oj」+
	// 「新 CLI 能力闸门拒旧二进制」= 部署实例升级死锁的根因（2026-12-10 核查实锤），
	// vendor 先行覆盖后，后续任何能力探测面对的都是新二进制
	try {
		log("以新版本 CLI 跑 ojm vendor（覆盖升级 bin/ 二进制）…");
		spawnOjm(ojmBin, ["vendor"], projectRoot, childEnv);
	}
	catch (e) {
		log("bin/ 不在回滚面：vendor 已装的新二进制与旧框架可共存（能力闸门保证兼容）");
		rollback("S4", e);
	}

	// S5 随站 bundle 刷新（派生数据，best-effort）：源 = 新 CLI 的 shell-dist/bundles
	try {
		const placed = placeBundledSolutions(projectRoot, path.join(projectRoot, "node_modules", "@oj-module", "cli", "shell-dist", "bundles"));
		log(placed ? `cdn/ 随站 bundle 已刷新 ${placed.files.length} 个（bundles.json 意图标记已重写）` : "新 CLI 未内置随站 bundle，跳过 cdn/ 刷新");
	}
	catch (e) {
		log(`⚠️ cdn/ 随站 bundle 刷新失败（不影响升级结果）：${(e as Error).message}——可重跑 ojm init --yes 或手动放置 bundle 补齐`);
	}

	log(`升级完成：${SCOPE_CLI} ${current} → ${target}。后续按需：内置模块源码同步（ojm init --yes）、部署产物重建（ojm build）。如需回退框架版本，可用备份：${backupDir}`);
	return { status: "upgraded", to: target, backupDir };
}
