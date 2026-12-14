/**
 * `ojm update` —— 把既有脚手架的**源码**更新到最新版本（与产物面命令相对）。
 *
 * 命令面分工（2026-12-14 用户拍板）：
 *  - `ojm init` / `ojm update` —— 脚手架源码：搭建 / 更新到最新 + 源码同步 + dist 重编译；
 *  - `ojm deploy` / `ojm deploy update` —— 仅编译产物 / 二进制 / 干净站点的发布与升级，
 *    不碰框架源码（见 deploy.ts）。
 *
 * `ojm update [dir]` 执行链：
 *  评估（只读）→ 备份（顶层文件 + src/ 整树 + dist/ 整树）→ pnpm add 换 cli/runtime 钉版
 *  → 新 CLI ojm vendor 覆盖 bin/（二进制先行：init 的能力闸门会拒低于门禁的旧二进制）
 *  → 新 CLI ojm init --yes 同步内置模块源码（src/app、src/oj-market）→ ojm build 重编译 dist/
 *  → cdn/ 随站 bundle 刷新（best-effort）。
 *
 * 纪律：
 *  - 先评估后执行：评估阶段零工程写入；无 --yes 打印评估报告后抛 UsageError（退出码 2，
 *    明确「加 --yes 执行」），绝不静默 0 退出。
 *  - 改动面：package.json 两个 devDep + node_modules + bin/（vendor）+ src/ 内置模块（init --yes）
 *    + dist/（build）+ cdn/ 随站 bundle + .ojm-upgrade/ 备份目录；config.yaml、自定义模块、
 *    站点 DB 不碰。
 *  - 备份 + 回退：src/ 整树纳入备份（init --yes 会覆盖内置模块），dist/ 整树纳入备份
 *    （mergeShellSite 会 rmSync dist/）；S3/S4/S5/build 任一失败回滚备份、补 pnpm install，
 *    报告失败阶段 + 原始错误 + 备份路径；bundle 刷新（S7）失败降级为警告。bin/ 前进-only 不回滚。
 *  - 仅有既有工程可升级（空目录请用 ojm deploy 首装）。
 */
import type { Ctx } from "./deploy";
import fs from "node:fs";
import path from "node:path";
import {
	BACKUP_KEEP,
	currentCliVersion,
	fmtDrift,
	resolveContext,
	restoreBackup,
	SCOPE_CLI,
	SCOPE_RT,
	takeBackup,
	topLevelKeys,
	withStageCleanup,
} from "./deploy";
import { UsageError } from "./exit-codes";
import { placeBundledSolutions } from "./init";
import { collectDefaultModuleDrift } from "./scaffold-guard";
import { readLocalVersion } from "./vendor";

/** 复用 deploy 的执行依赖注入与选项（fetchFn / runCmd / spawnOjm / stageNewCli / yes / to / registry / build） */
export type UpdateOptions = import("./deploy").DeployOptions;

export interface UpdateResult {
	status: "up-to-date" | "updated"
	/** 目标版本（up-to-date 时 = 解析出的 latest） */
	to: string
	/** 备份目录（updated 时存在；回滚失败时也指向该备份） */
	backupDir?: string
}

/**
 * `ojm update [dir]` —— 升级脚手架源码到最新版本：源码同步 + dist 重编译。
 * 不做产物面命令以外的语义扩张：config.yaml、自定义模块、站点 DB 不碰。
 */
export async function updateProject(projectRoot: string, opts: UpdateOptions = {}): Promise<UpdateResult> {
	const ctx = await resolveContext(projectRoot, opts);
	return await withStageCleanup(ctx, async () => await runUpdateProject(ctx, projectRoot, opts));
}

async function runUpdateProject(ctx: Ctx, projectRoot: string, opts: UpdateOptions): Promise<UpdateResult> {
	const { log, runCmd, spawnOjm, ojmBin, childEnv, target, runtimeVersion, stage, addArgs } = ctx;

	if (!fs.existsSync(projectRoot) || fs.readdirSync(projectRoot).length === 0)
		throw new Error(`[ojm] ${projectRoot} 为空目录，请用 ojm deploy 首装；ojm update 用于升级已有脚手架源码`);

	const current = currentCliVersion(projectRoot);
	log(`脚手架升级评估：${SCOPE_CLI} ${current} → ${target}（registry 最新），${SCOPE_RT} 配对 ${runtimeVersion}`);
	const localOj = readLocalVersion(path.join(projectRoot, "bin"));
	log(`bin/（oj 二进制）：本地 ${localOj ?? "未安装"} → 将由新 CLI ojm vendor 覆盖升级（@oj-bin/oj latest）`);
	const drift = collectDefaultModuleDrift(projectRoot, path.join(stage.dir, "templates"));
	if (drift)
		log(`内置模块源码漂移预览：${fmtDrift(drift)}（ojm update 会以新 CLI init --yes 覆盖 src/app、src/oj-market）`);
	const tplConfig = path.join(stage.dir, "templates", "config.yaml");
	const projConfig = path.join(projectRoot, "config.yaml");
	if (fs.existsSync(tplConfig) && fs.existsSync(projConfig)) {
		const tplKeys = topLevelKeys(fs.readFileSync(tplConfig, "utf8"));
		const projKeys = topLevelKeys(fs.readFileSync(projConfig, "utf8"));
		const added = [...tplKeys].filter(k => !projKeys.has(k));
		if (added.length > 0)
			log(`config.yaml 新顶层键（评估提示，init 不覆盖 config.yaml，请按需手动合并）：${added.join(", ")}`);
	}
	log("升级面：package.json 两个 devDep + node_modules + src/ 内置模块（init --yes 源码同步）+ bin/（vendor 覆盖）+ dist/（ojm build 重编译）+ cdn/ 随站 bundle；不受影响：config.yaml、自定义模块、站点 DB");
	if (current === target) {
		log(`已是最新版本（${target}），无需升级`);
		return { status: "up-to-date", to: target };
	}
	if (!opts.yes) {
		log("以上为评估结果（零写入），未执行升级");
		throw new UsageError("[ojm] 仅评估、未执行升级。确认后加 --yes 执行：ojm update <dir> --yes");
	}

	// S2 备份（备份失败 = 中止，此时零改动）；备份面 = 顶层文件 + src/ 整树 + dist/ 整树
	const backupRoot = path.join(projectRoot, ".ojm-upgrade");
	let backupDir = "";
	try {
		fs.mkdirSync(backupRoot, { recursive: true });
		backupDir = takeBackup(projectRoot, backupRoot, { includeSrc: true });
		log(`已备份至 ${path.relative(projectRoot, backupDir) || backupDir}（含 sha256 清单与 src/、dist/ 整树，保留最近 ${BACKUP_KEEP} 份）`);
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
		rollback("S3 pnpm add", e);
	}

	// S4 二进制覆盖：vendor 先行，否则 init 的能力闸门会拒低于门禁的旧 bin/oj
	try {
		log("以新版本 CLI 跑 ojm vendor（覆盖升级 bin/ 二进制）…");
		spawnOjm(ojmBin, ["vendor"], projectRoot, childEnv);
	}
	catch (e) {
		log("bin/ 不在回滚面：vendor 已装的新二进制与旧框架可共存（能力闸门保证兼容）");
		rollback("S4 vendor", e);
	}

	// S5 源码同步：新 CLI init --yes 覆盖 src/app、src/oj-market 为上游版本
	try {
		log("以新版本 CLI 跑 ojm init --yes（同步内置模块源码到最新版本）…");
		spawnOjm(ojmBin, ["init", "--yes"], projectRoot, childEnv);
	}
	catch (e) {
		rollback("S5 init --yes", e);
	}

	// S6 dist 重编译：ojm build 同步到新版本源码
	try {
		log("ojm build（重编译 dist/ 编译产物，同步到新版本源码）…");
		spawnOjm(ojmBin, ["build"], projectRoot, childEnv);
	}
	catch (e) {
		rollback("S6 ojm build", e);
	}

	// S7 随站 bundle 刷新（派生数据，best-effort）
	try {
		const placed = placeBundledSolutions(projectRoot, path.join(projectRoot, "node_modules", "@oj-module", "cli", "shell-dist", "bundles"));
		log(placed ? `cdn/ 随站 bundle 已刷新 ${placed.files.length} 个（bundles.json 意图标记已重写）` : "新 CLI 未内置随站 bundle，跳过 cdn/ 刷新");
	}
	catch (e) {
		log(`⚠️ cdn/ 随站 bundle 刷新失败（不影响升级结果）：${(e as Error).message}——可重跑 ojm init --yes 或手动放置 bundle 补齐`);
	}

	log(`脚手架升级完成：${SCOPE_CLI} ${current} → ${target}（源码已同步，dist/ 已重编译）。如需回退，可用备份：${backupDir}`);
	return { status: "updated", to: target, backupDir };
}
