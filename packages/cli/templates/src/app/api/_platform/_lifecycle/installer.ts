// 安装状态机编排（P1-10，D11/OCP/SRP）：把既有九个 step 收敛成声明式十阶段状态机——
// STAGES 表逐序遍历，步骤实现从各 step 模块导入适配，依赖（fetch/exec/reload/sha/db）经
// InstallRequest 注入（DIP，测试全 stub）。lockCommit 是显式 stage（位于 migrate 后，D11/R2：
// 迁移成功后才允许落锁；锁指向的目录先于锁落盘，S1-4 同 oj build 时序）。
// 失败语义三分（D11/契约附录 A）：
//   ① 锁前（preflight..lock_commit）失败 → 清场（staging 删除、status failed、零改锁零改库表
//      含零审计——什么都没发生就什么都不留），可重跑；
//   ② 锁后（registering..smoke）失败 → status:"partial"（部分生效）+ 指引 key lifecycle.stage.*；
//   ③ 切换前 verifyTarget() 复验 staging 产物完整性（sha256/迁移 seq 对齐分别在 verifying/
//      migrating 段复核，不在此重做）。
// 终态审计（AC-P1-14）：audit 恒末位，done/partial 都跑；audit 失败仅日志不阻断任务终态（附录 B-5）。
// reconcile() 入口对账自愈（D11）：锁 ↔ 账本 head——锁指新版但账本落后 → 回指旧版（.bak + 旧版本
// 目录俱在）或摘除记 failed；超时 running 判 failed 同点执行（R13/B9/R31）。
// setEnabled 写面切换（Phase 3，D12/AC-P1-6 语义不变）：锁摘除/恢复 + sidecar + sys_solution_route.enabled +
// sys_module_overlay 行 + 站点物化（modules.json 唯一写者 = site-materialize；overlay 表不可达时 legacy
// 直写回落，P2-T4 混合态）；启用从 sidecar 摘除前记录恢复版本。db 为 isolate 全局（同模板 service 层）。

import type { OpEntry } from "../_shared/service/infra/audit";
import type { TaskLock } from "./lock";
import type { StateStore } from "./state";
import type { FetchFace } from "./steps/download";
import type { ExecFace } from "./steps/extract";
import type { SettingDecl, SolutionDecl, SolutionSnapshot } from "./steps/register";
import type { ReloadFace } from "./steps/reload";
import type { InstallContext, InstallStage, StageResult, TaskRecord, TaskStatus } from "./types";
import { auditOp } from "../_shared/service/infra/audit";
import { atomicWriteText, fsFace, randomId } from "./atomic";
import { compensate } from "./compensate";
import { recordHistory } from "./history";
import { acquireTaskLock, commitLockEntry, readLock, revertLock, writeLock } from "./lock";
import { readOverlayDbSeq, swapEnabledVersion, upsertOverlayRow } from "./overlay";
import { readOverlayCacheOf, siteMaterialize } from "./site-materialize";
import { copyTree, deployWeb } from "./steps/deploy-web";
import { download } from "./steps/download";
import { extract } from "./steps/extract";
import { maxAppliedSeq, migrate, rollbackGuard } from "./steps/migrate";
import { preflight } from "./steps/preflight";
import { registerSolution, resolveDeclTitles, siteLanguage } from "./steps/register";
import { reloadAndAssert } from "./steps/reload";
import { smoke } from "./steps/smoke";
import { verify } from "./steps/verify";
import { getTask, readTasks, sweepTimedOut, writeTask } from "./tasks";
import { appendAnonymousPaths, ensureMcpModule, ensureStripComponentsAllow, hasAnchor, MCP_ANCHOR, previewSiblingOf, readAnonymousPaths } from "./text-edit";
import { createTrustStore } from "./trust";

// db/http 为 oj isolate 注入全局（同模板 service 层惯例，register.ts/audit.ts 同款；测试由夹具装 globalThis.db）
declare const db: { exec: (sql: string, params: unknown[]) => Promise<unknown>, table: (name: string) => any };

export type { InstallContext, InstallStage, StageResult, TaskRecord, TaskStatus };

/**
 * 安装请求：身份 + 全部站点路径 + 注入面（DIP）。路径全部注入不硬编码站点布局（P1-9 同纪律）；
 * `oj migrate -d` 实参由 migrate 段自暂存根推导（迁移服务目录，B-11——不再注入 dataDir），
 * `dbPath`（R14 备份源）仍显式注入。
 */
export interface InstallRequest extends InstallContext {
	/** 分发包完整 URL（download stage；安装器不拼 URL——Form B 索引解析属市场/CLI 侧） */
	archiveUrl: string
	/** 共享根（manifests.yaml 所在目录 = 版本目录父级，D3 单 mount 形态） */
	sharedRoot: string
	/** 暂存目录（.staging；download/verify/extract 接力，migrate svc 物化源，lockCommit rename 源） */
	staging: string
	/** 任务状态目录（.install-tasks） */
	taskDir: string
	/** sqlite 库文件路径（R14 前置备份源；备份落同目录，保留 3 份由 migrate 段管） */
	dbPath: string
	/** 站点 web 模块目录（<dist>/modules） */
	siteModulesDir: string
	/** 站点 modules.json 路径（与 siteModulesDir 同属 <dist>） */
	modulesJsonPath: string
	/** API 前缀（smoke 探针 URL 前缀，C2-13） */
	apiPrefix: string
	/** 站点 config.yaml 路径（reloading 段 anonymous_paths 接线落盘处；缺省 config.yaml） */
	configPath?: string
	/** 注入面（DIP）：下载 / exec（tar+oj）/ 热更 / sha384（R10 integrity 重算） */
	fetch: FetchFace
	exec: ExecFace
	reload: ReloadFace
	sha384B64: (data: Uint8Array) => string
	/** sha256 摘要面（verifying 段；缺省回落运行时全局，同 verify.ts） */
	sha256Hex?: (data: Uint8Array) => string
	/** 宿主信任库路径（P2-3 验签；.solutions/trusted-keys.yaml，端点注入 env.trustPath） */
	trustPath?: string
	/** Ed25519 验签面（P2-3；缺省回落运行时全局 crypto.verifyEd25519，同 verify.ts） */
	verifyEd25519?: (publicKey: string, msg: string, sigBase64: string) => boolean
	/** 本站点（registry）身份（REG-CS3 v2 防跨仓库重放）；安装验签时与 .sig.registry_id 比对 */
	registryId?: string
	/** 迁移账本 head（rollbackGuard 真源；缺省跳过禁降版判定，同 migrate.ts） */
	ledgerHead?: number | bigint | null
	/** 注册快照查询（smoke；缺省回落 queryRegistered 的 db 全局） */
	query?: (name: string) => Promise<SolutionSnapshot | null>
	/** 审计出口（缺省 auditOp；测试注入记录器） */
	audit?: (entry: OpEntry) => void
	/** reload 终态断言期望生效段键（缺省 ["vars"]，同 reload.ts——B-11 安装触发面） */
	expected?: string[]
	/** 安装器内部通道（外部调用方忽略）：终态审计读 status/failedStage/taskId + migrate 捕获 appliedSeq */
	outcome?: { taskId?: string, status?: TaskStatus, failedStage?: InstallStage, appliedSeq?: number | null, cancelled?: boolean }
	/** 安装器内部通道（reloading → smoke）：本次新追加进 auth.anonymous_paths 的路径（restart_pending，探活对其 401 判待重启） */
	deferredAnonymous?: string[]
	/** 安装器内部通道（reloading → 补偿）：本次真把方案名登记进了 server.mcp.modules（20261110-1027 §4.2）——补偿据其精确摘除，升级失败（登记幂等 no-op）不误摘既有登记 */
	mcpRegistered?: boolean
	/**
	 * 取消安装令牌（U5，P3-8）：运行期外部置位（端点 `?cancel=<taskId>` 或任务状态 `cancelling` 驱动的闭包），
	 * 返回 true 即中止——PIPELINE 循环每段前探测 + migrating 段 spawn 流逐块探测；幂等、可重入
	 */
	cancel?: () => boolean
	/** 安装器内部通道（P2-13）：migrating 段内进度回调（runInstall 注入；spawn 流式路径逐块触发） */
	onProgress?: (frac: number) => void
	/** 操作人（历史留痕；端点按 http.user 反查注入，缺省 null） */
	operator?: string
}

/** 单个 stage 的声明式定义（OCP：新增/调整阶段只动本表与适配函数，不动遍历器） */
export interface StageDef {
	name: InstallStage
	run: (req: InstallRequest) => Promise<StageResult>
}

/** 锁前 stage 集合（失败语义①清场重跑；lock_commit 收 D11①锁前语义——落锁即生效点之前最后一步） */
const PRE_LOCK_STAGES = new Set<InstallStage>(["preflight", "downloading", "verifying", "extracting", "migrating", "lock_commit"]);

/** P3-2 版本目录保留数（按 installedAt 倒序保留最近 N 个；对照 TASK_KEEP=10 / KEEP_BACKUPS=3 范式） */
const KEEP_VERSIONS = 3;

function isObj(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 宿主层禁降版近似口径（P3-11）：staging 迁移文件名 `NNNN__` 前缀取最大 seq——applied[]
 * （oj migrate 真源）产生之前的近似真源。无 api 段 / 无 migrations 目录 / 无可解析文件名
 * 返回 null（无近似真源不拦截，仍由 migrate 段 applied[] 事后复核兜底，OJ-9 双保险）。
 */
async function stagingMaxSeq(staging: string, name: string, version: string): Promise<number | null> {
	try {
		const entries = await fsFace().readdir(`${staging}/api/${name}-${version}/migrations`);
		let max: number | null = null;
		for (const e of entries) {
			const m = /^(\d+)__/.exec(e);
			if (m === null)
				continue;
			const v = Number(m[1]);
			if (max === null || v > max)
				max = v;
		}
		return max;
	}
	catch {
		return null;
	}
}

async function migrateStage(req: InstallRequest): Promise<StageResult> {
	// 宿主层禁降版预锁校验（P3-11，OJ-9）：备份/exec 前先拦一道——包内迁移 max seq 已低于
	// 账本 head 即拒绝（retryable=false），零 exec 零备份、库保持原状；不等 oj migrate 跑完
	// 再由 parse 输出复核。近似真源缺失时放行，事后复核仍在（migrate.ts rollbackGuard）。
	if (req.ledgerHead !== undefined && req.ledgerHead !== null) {
		const seq = await stagingMaxSeq(req.staging, req.name, req.version);
		if (seq !== null && !rollbackGuard(seq, req.ledgerHead)) {
			return {
				stage: "migrating",
				ok: false,
				retryable: false,
				message: `迁移失败：包内迁移最大 seq ${seq} 低于账本 head ${req.ledgerHead}——禁降版部署（OJ-9 红线，宿主层预锁拦截，P3-11）；未执行 oj migrate、库保持原状（D11）`,
			};
		}
	}
	return await migrate({
		...req,
		// P2-13：appliedSeq 捕获改走 migrate 解析成功回调（单点真源——run/spawn 双路径都在
		// migrate 内聚合 stdout 后解析，包装器无法再从 ExecResult 读到流式产物）
		onMigrateOutput: (output) => {
			req.outcome = { ...req.outcome, appliedSeq: maxAppliedSeq(output) };
		},
		onProgress: req.onProgress,
		// U5 取消安装（P3-8）：令牌透传进迁移上下文——spawn 流式路径逐块探测，命中点 h.kill() 提前终止
		cancel: req.cancel,
	});
}

/** P2-6 复验真源：从安装清单提取包摘要 + 签名记录（随 done/partial 落 sidecar，供切换前复验） */
function archiveRecordOf(manifest: unknown): { sha256: string, key_id: string, signature: Record<string, unknown> } | undefined {
	const m = isObj(manifest) ? manifest : {};
	const arch = isObj(m.archive) ? m.archive : undefined;
	const sha256 = typeof arch?.sha256 === "string" ? arch.sha256 : "";
	const sig = isObj(arch?.signature) ? arch.signature : undefined;
	const keyId = typeof sig?.key_id === "string" ? sig.key_id : "";
	if (sha256 === "" || sig === undefined || keyId === "")
		return undefined; // 无签名真源（理论不可达：P2-3 验签已过即必带 signature）
	return { sha256, key_id: keyId, signature: sig };
}

/** 切换前复验（失败语义③）：staging 产物完整性——manifest.yaml 在、web 声明的 entry 在包内（R10 错配防线） */
async function verifyTarget(req: InstallRequest): Promise<{ ok: boolean, message: string }> {
	const f = fsFace();
	try {
		await f.readFile(`${req.staging}/manifest.yaml`);
	}
	catch {
		return { ok: false, message: "生效切换复验失败：staging 缺 manifest.yaml（解压产物不完整？）——附录 A lock_commit" };
	}
	const m = isObj(req.manifest) ? req.manifest : {};
	const web = isObj(m.web) ? m.web : undefined;
	const entry = web !== undefined && typeof web.entry === "string" ? web.entry : undefined;
	if (entry !== undefined) {
		try {
			await f.readFile(`${req.staging}/web/${entry}`);
		}
		catch {
			return { ok: false, message: `生效切换复验失败：web.entry「${entry}」在包内缺失——manifest 与产物错配（R10），拒绝切换` };
		}
	}
	return { ok: true, message: "复验通过" };
}

async function lockCommitStage(req: InstallRequest): Promise<StageResult> {
	const vt = await verifyTarget(req);
	if (!vt.ok) {
		return { stage: "lock_commit", ok: false, retryable: false, message: vt.message };
	}
	const f = fsFace();
	const versionDir = `${req.sharedRoot}/${req.name}-${req.version}`;
	try {
		await f.mkdir(req.sharedRoot, { recursive: true });
	}
	catch (e) {
		return { stage: "lock_commit", ok: false, retryable: true, message: `生效切换失败：共享根不可建（${String(e)}）——附录 A lock_commit：请稍后重试` };
	}
	// B-11：发布面 = 包内 api 模块目录（oj 原生清单 + routes.js + migrations/，serve 装配
	// parse_one 消费面——staging 整体发布会让版本目录缺模块清单/多 web 树）；web/ 与 C2 manifest
	// 留在 staging（deploying_web 段消费）。无 api 段（web-only 包，extracting C2-31 已放行）
	// 回退整体 rename——版本目录 = 包内容（无 serve 装配面的残留形态）。
	let src = req.staging;
	let hasApiModule = true;
	try {
		await f.readdir(`${req.staging}/api/${req.name}-${req.version}`);
		src = `${req.staging}/api/${req.name}-${req.version}`;
	}
	catch {
		hasApiModule = false; // 无 api 段：整体 rename
	}
	// 双轨同名同版本（2026-11-08 实锤）：web-only 方案与内建 api 模块同名且同版本时，内建
	// api 产物（api.js / routes.js / 原生清单）就住在 `<sharedRoot>/<name>-<version>`——上面
	// 「先 remove 再整体 rename」会把它整目录端掉，oj 随后按锁装配即报
	// `stat .../api.js: No such file or directory`。此时保留内建目录，只把包内 web/ 合并进去
	// （版本目录仍是 web 回滚素材/审计形态），api 锁零变更。
	if (!hasApiModule) {
		let builtinApi = false;
		try {
			await f.readFile(`${versionDir}/api.js`);
			builtinApi = true;
		}
		catch {
			// 无同名内建 api 模块 = 常规 web-only 首装/重装
		}
		if (builtinApi) {
			try {
				await copyTree(`${req.staging}/web`, `${versionDir}/web`, f);
			}
			catch (e) {
				return { stage: "lock_commit", ok: false, retryable: true, message: `生效切换失败：web 面合并到 ${versionDir}/web 失败（${String(e)}）——同名内建 api 产物保持原样，请重试` };
			}
			return { stage: "lock_commit", ok: true, message: `生效切换完成：web-only 包与同名内建 api 模块共存，仅合并 web 面（${versionDir}/web；api 产物/清单/锁保持不变）` };
		}
	}
	// 同版本重装：目标已存在先移除（重装 = 目录内容 fresh copy，幂等）；不同版本目录共存
	// （AC-P1-3：旧版本目录永不 prune——回滚保留，GC 属 P3）。fsp.rm 对缺失路径会抛，缺省即首装。
	try {
		await f.remove(versionDir, { recursive: true });
	}
	catch {
		// 目标不存在 = 首装，正常路径
	}
	try {
		await f.rename(src, versionDir);
	}
	catch (e) {
		return { stage: "lock_commit", ok: false, retryable: true, message: `生效切换失败：${src} rename 失败（${String(e)}）——附录 A lock_commit：请稍后重试` };
	}
	if (!hasApiModule) {
		// web-only 包 api 锁零变更（2026-11-07 市场线演练实锤）：锁是 oj 装配真源（按原生七键
		// 清单 parse_one），写锁会让 oj 拿 C2 方案清单当模块清单装配（reload 400），且双轨同名
		// （第一方 oj-market 方案 vs 平台内建 oj-market 编排模块）锁条目会遮蔽内建模块。
		// 生效面 = modules.json upsert + 路由/角色注册 + sidecar；版本目录归位作回滚素材/审计形态
		// （web-only 降级不走市场回滚——OJ-9：降级唯一入口 = 站点回滚，双轨裁决）。
		return { stage: "lock_commit", ok: true, message: `生效切换完成：${src} → ${versionDir} 就位（web-only 包：api 锁零变更，不遮蔽同名内建模块）` };
	}
	const c = await commitLockEntry(`${req.sharedRoot}/manifests.yaml`, req.name, req.version);
	if (!c.ok) {
		// 锁写失败回退 rename（锁未变则多余版本目录撤回，由锁前清场统一删；回退失败由 reconcile 兜底，D11）
		try {
			await f.rename(versionDir, src);
		}
		catch {
			// 残留版本目录不在锁内，release 装配忽略；对账自愈兜底
		}
		return { stage: "lock_commit", ok: false, retryable: true, message: c.message };
	}
	return { stage: "lock_commit", ok: true, message: `生效切换完成：${src} → ${versionDir} 就位 + ${c.message}（.bak 已备份原锁，D12；web 树留 staging 由部署段消费）` };
}

/**
 * manifest.yaml（C2 形状）→ SolutionDecl（D10 出口入参）：roles[].title/title_key 透传
 * （title 此刻仍是原始 key，registering 段落库前经 resolveDeclTitles 按站点语言解析，R1/R4）、
 * settings.groups[].items[] 摊平、enum options 序列化为 JSON 字符串（sys_setting.options 形态）。
 */
export function declOf(req: InstallRequest): SolutionDecl {
	const m = isObj(req.manifest) ? req.manifest : {};
	const settings: SettingDecl[] = [];
	const groups = isObj(m.settings) && Array.isArray(m.settings.groups) ? m.settings.groups : [];
	for (const grp of groups) {
		if (!isObj(grp) || !Array.isArray(grp.items)) {
			continue;
		}
		// 组级 label_key（P2-15③ G7 承载：declOf 此前丢弃——组标题随注册面落库 sys_setting.group_label_key）
		const groupLabelKey = typeof grp.label_key === "string" ? grp.label_key : null;
		for (const it of grp.items) {
			if (!isObj(it) || typeof it.key !== "string") {
				continue;
			}
			settings.push({
				key: it.key,
				group: typeof grp.group === "string" ? grp.group : "",
				type: typeof it.type === "string" ? it.type : "string",
				value: typeof it.value === "string" ? it.value : undefined,
				default_value: it.default_value == null ? null : String(it.default_value),
				label_key: typeof it.label_key === "string" ? it.label_key : null,
				group_label_key: groupLabelKey,
				options: Array.isArray(it.options) ? JSON.stringify(it.options) : it.options == null ? null : String(it.options),
				secret: it.secret === true,
			});
		}
	}
	return {
		module: req.name,
		version: req.version,
		roles: (Array.isArray(m.roles) ? m.roles : []).filter(isObj).map(r => ({
			name: typeof r.name === "string" ? r.name : "",
			title: typeof r.title_key === "string" ? r.title_key : "",
			title_key: typeof r.title_key === "string" ? r.title_key : undefined,
			permissions: Array.isArray(r.permissions) ? r.permissions.map(String) : [],
		})),
		// 顶层 permissions[] 透传 code + title_key（R2 展示锚随落库走，别在校验后丢弃）：
		// 无角色权限点（系统预置点）唯一能落库的来源
		permissions: (Array.isArray(m.permissions) ? m.permissions : [])
			.filter(isObj)
			.map(p => ({
				code: typeof p.code === "string" ? p.code : "",
				title_key: typeof p.title_key === "string" ? p.title_key : undefined,
			}))
			.filter(p => p.code !== ""),
		settings,
		routes: (Array.isArray(m.routes) ? m.routes : []).filter(isObj).map(r => ({
			path: typeof r.path === "string" ? r.path : "",
			category: r.category === "admin" || r.category === "hidden" ? r.category : "main",
			order: typeof r.order === "number" ? r.order : 0,
			title_key: typeof r.title_key === "string" ? r.title_key : undefined,
			required_permission: typeof r.required_permission === "string" ? r.required_permission : undefined,
		})),
	};
}

async function registerStage(req: InstallRequest): Promise<StageResult> {
	// R1/R4：落库前按站点默认语言解析角色 title（数据源 = 包内 locales，staging 此刻仍在；
	// 解析失败回退原文绝不失败安装）。fsFace 注入读文件面（测试 stub 同 DIP 纪律）。
	const decl = await resolveDeclTitles(declOf(req), req.staging, await siteLanguage(), p => fsFace().readFile(p));
	return registerSolution(decl);
}

async function deployWebStage(req: InstallRequest): Promise<StageResult> {
	// R10 包内容口径：对验签后落位的 entry 产物重算 sha384 传入（防 manifest 与产物错配；
	// 缺 web 段时 deployWeb 自行 no-op）。B-11 后 web 树不再随 lockCommit 进版本目录（发布面 =
	// api 模块目录），故 stagingDir/integrity 源都在 staging。
	const m = isObj(req.manifest) ? req.manifest : {};
	const web = isObj(m.web) ? m.web : undefined;
	const entry = web !== undefined && typeof web.entry === "string" ? web.entry : undefined;
	let integrity: string | undefined;
	// web-only 包（无 api 段）：lock_commit 回退「staging 整体 rename → 版本目录」（版本目录 = 包内容
	// 形态，B-11 注释面），web 树随之归位版本目录、staging 已不存在——部署段须从版本目录消费
	// （2026-11-07 市场线演练实锤：整体 rename 后 staging/web 读空致 deploying_web 必败）。
	let stagingDir = req.staging;
	if (entry !== undefined) {
		try {
			integrity = `sha384-${req.sha384B64(await fsFace().readFile(`${stagingDir}/web/${entry}`))}`;
		}
		catch {
			const versionDir = `${req.sharedRoot}/${req.name}-${req.version}`;
			try {
				integrity = `sha384-${req.sha384B64(await fsFace().readFile(`${versionDir}/web/${entry}`))}`;
				stagingDir = versionDir;
			}
			catch (e) {
				return { stage: "deploying_web", ok: false, retryable: false, message: `部署失败：web.entry「${entry}」在 staging 与版本目录均不可读（${String(e)}）——manifest 与产物错配（R10）` };
			}
		}
	}
	// 写面切换（Phase 3）：overlay 表可达 → 清单不直写（writeManifest=false），部署后由
	// overlay 行 + 站点物化收敛；表不可达（老平台/DB 离线）→ deployWeb 内部 legacy upsert 回落。
	const dbSeq = await readOverlayDbSeq();
	const r = await deployWeb({ ...req, stagingDir, integrity, writeManifest: dbSeq === null });
	if (!r.ok || dbSeq === null) {
		return r;
	}
	// 在线：登记 overlay 行（先置停用，再由 swap 原子换版——直接插启用行会撞
	// ux_overlay_one_enabled 部分唯一索引：旧版本行还启用着）+ 物化。swap 同批「置旧停新」，
	// 唯一索引兜底绝不双启用。失败即 stage 失败（锁后语义②），补偿回滚按名删行 + 重跑物化收敛。
	try {
		await upsertOverlayRow({
			name: req.name,
			version: req.version,
			enabled: 0,
			source: "solution",
			face_ref: entry !== undefined ? `modules/${req.name}/${req.version}` : null, // api-only：无 face，掩码/孤儿语义
			actor: req.operator ?? "deployWeb",
			old_state: null,
		});
		const swap = await swapEnabledVersion({ name: req.name, version: req.version, actor: req.operator ?? "deployWeb" });
		if (!swap.ok) {
			return { stage: "deploying_web", ok: false, retryable: true, message: `部署失败：${swap.message}——产物与旁车已落位，重试即收敛` };
		}
	}
	catch (e) {
		return { stage: "deploying_web", ok: false, retryable: true, message: `部署失败：sys_module_overlay 登记被拒（${String(e)}）——产物与旁车已落位，重试即收敛` };
	}
	try {
		const m = await siteMaterialize({ modulesJsonPath: req.modulesJsonPath, sharedRoot: req.sharedRoot, state: req.state, actor: req.operator ?? "deployWeb" });
		return { ...r, message: `${r.message}；${m.message}` };
	}
	catch (e) {
		return { stage: "deploying_web", ok: false, retryable: true, message: `部署失败：站点物化失败（${String(e)}）——产物/旁车/overlay 已落位，catch-up 或重试即收敛` };
	}
}

/** `ojm preview` 派生的 config 文件名（与 CLI 侧 preview-config.ts 的 PREVIEW_CONFIG_NAME 逐字一致） */
/**
 * 把「匿名端点接线」写到一份 config 文本上；`optional` 用于派生文件不存在即跳过。
 * 仅当匿名端点确有新增（added 非空）才落盘——无谓重写会改动 config 文档 sha，反而引发假阳性
 * （reload unchanged 判定基于文档 sha + 锁 diff；盘上本就一致时什么都不写才是正确的幂等态）。
 */
async function patchConfigAt(configPath: string, anonymous: string[], optional = false): Promise<string[]> {
	let content: string;
	try {
		content = new TextDecoder().decode(await fsFace().readFile(configPath));
	}
	catch (e) {
		if (optional)
			return [];
		throw e;
	}
	if (anonymous.length === 0)
		return [];
	const patched = appendAnonymousPaths(content, anonymous);
	if (patched.added.length === 0)
		return [];
	await atomicWriteText(configPath, patched.content);
	return patched.added;
}

/**
 * 把「MCP 白名单登记」写到一份 config 文本上（20261110-1027 §4.2）；`optional` 用于 preview
 * 派生文件不存在即跳过。同 patchConfigAt 口径：仅真登记（changed）才落盘；skipped（flow 风格）
 * 透传给调用方注记。
 */
async function patchMcpAt(configPath: string, name: string, optional = false): Promise<{ changed: boolean, skipped?: "flow" }> {
	let content: string;
	try {
		content = new TextDecoder().decode(await fsFace().readFile(configPath));
	}
	catch (e) {
		if (optional)
			return { changed: false };
		throw e;
	}
	const patched = ensureMcpModule(content, name);
	if (!patched.changed) {
		return { changed: false, skipped: patched.skipped };
	}
	await atomicWriteText(configPath, patched.content);
	return { changed: true };
}

/**
 * 热更段适配（B-11 reload 触发面，R18 修订）：先落盘 anonymous_paths 接线再 reloadAndAssert。
 * oj 0.1.122+ 的 `unchanged` 由 **manifests 锁 diff 自然触发**（安装/升级/降级即锁变化），
 * 不再依赖 config 文档 sha（旧的 vars.ojm_install_seq 哨兵已删）；本段只做 anonymous_paths
 * 接线（且幂等、仅 added 非空才落盘），其余变更（模块装配）由锁 diff 驱动，无需此处制造。
 * 触发变更判定 = 文档 sha 或锁 diff 任一变化（oj-bin reload_bridge 真源）；盘上本就一致则
 * `unchanged=true` = 已是最新装配 = 幂等成功（R18 修订：不再视为失败）。
 *
 * **preview 形态（`ojm preview`）**：服务端读的是同目录派生出来的 `.ojm-preview.yaml`（spa 挂载 +
 * platform.root 改写到 dist），安装器改的 `config.yaml` 它根本不看——于是 reload 按文档 sha 判
 * unchanged，安装恒定卡在 reloading。所以派生文件存在时同步写一份：源 config 仍是真相（preview
 * 重启后按它重建派生文件），派生文件是当前活视图，两份一起变，reload 才看得到差异。
 * 派生文件不存在（dev / 生产部署形态）就只写源 config，不无中生有。
 */
async function reloadStage(req: InstallRequest): Promise<StageResult> {
	const path = req.configPath ?? "config.yaml";
	let mcpNote = "";
	try {
		const m = isObj(req.manifest) ? req.manifest : {};
		const api = isObj(m.api) ? m.api : {};
		const anonymous = Array.isArray(api.anonymous) ? api.anonymous.filter((x): x is string => typeof x === "string") : [];
		// C2-26 anonymous 运行时接线（P2-15③，观察项 6 收口）：方案匿名端点补进
		// auth.anonymous_paths（幂等；热改属 restart_pending——reload 消息已明示重启生效）
		const added = await patchConfigAt(path, anonymous);
		await patchConfigAt(previewSiblingOf(path), anonymous, true);
		// 交接给 smoke：本次真正新增的匿名路径在重启前恒 401（restart_pending）
		req.deferredAnonymous = added;
		// MCP 白名单登记（20261110-1027 §4.2，best-effort）：带 api 段的方案把名字登记进
		// server.mcp.modules（锚点段内；源 config + preview 派生双写）。语义刻意不同于 anonymous
		// 接线的 fail-fast：MCP 暴露是增强面，锚点缺失/flow 风格只注记不阻塞安装（装配可用性不依赖
		// 它）；req.mcpRegistered 交接给补偿——失败回滚时精确摘除本次登记。
		if (isObj(m.api) && req.configPath !== undefined) {
			try {
				const src = new TextDecoder().decode(await fsFace().readFile(path));
				if (!hasAnchor(src, MCP_ANCHOR)) {
					mcpNote = "MCP 白名单未登记：config.yaml 缺锚点「# ojm:mcp-modules」（存量站点可手工把方案名登记进 server.mcp.modules，或升级站点骨架补锚点）";
				}
				else {
					const r = await patchMcpAt(path, req.name);
					if (r.changed) {
						req.mcpRegistered = true;
						await patchMcpAt(previewSiblingOf(path), req.name, true);
					}
					else if (r.skipped === "flow") {
						mcpNote = "MCP 白名单未登记：server.mcp.modules 为 flow 风格（用户手写），安装器不做块级改写，请手工登记";
					}
				}
			}
			catch (e) {
				mcpNote = `MCP 白名单登记失败：${String(e)}`;
			}
		}
	}
	catch (e) {
		return { stage: "reloading", ok: false, retryable: true, message: `热更失败：config.yaml 匿名端点接线失败（${String(e)}）——reload 由锁 diff / 文档 sha 变化触发，接线本身失败则热更无变更可落` };
	}
	const rr = await reloadAndAssert(req);
	// 捕获待重启段（P0 §3.6 / 验收 15）：非空 = 部分生效，installer 终态据其标 partial + restartRequired
	req.restartPending = rr.restartPending;
	// MCP 登记注记（best-effort 降级留痕）随 reloading 段 message 进任务记录
	if (mcpNote !== "") {
		return { ...rr, message: rr.message !== undefined ? `${rr.message}；${mcpNote}` : mcpNote };
	}
	return rr;
}

/** 终态审计（AC-P1-14）：done/partial 都落 oplog；自身失败仅日志（附录 B-5，不阻断任务终态） */
async function auditStage(req: InstallRequest): Promise<StageResult> {
	const status = req.outcome?.status ?? "done";
	const detail = { status, failedStage: req.outcome?.failedStage, taskId: req.outcome?.taskId };
	try {
		(req.audit ?? auditOp)({ action: "solution.install", module: req.name, version: req.version, target: req.name, detail });
		return { stage: "audit", ok: true, message: `终态审计已落 oplog（solution.install，status=${status}；失败也审计，AC-P1-14）` };
	}
	catch (e) {
		// 上下文随 stage message 进任务记录（禁 console——release isolate console 抛 BadResource 会毒死本 catch，Finding A）
		return { stage: "audit", ok: true, message: `终态审计失败仅记日志：${String(e)}` };
	}
}

/**
 * 十阶段声明式状态机表（契约附录 A stage 名逐字；lock_commit 为 D11①扩展组）。
 * audit 恒末位：runInstall 两段调用——前十个 stage 顺序遍历，done/partial 终态确定后跑 audit
 * （终态审计含 partial；预检段失败零痕迹含审计——失败语义①什么都没发生就什么都不留）。
 */
export const STAGES: StageDef[] = [
	{ name: "preflight", run: req => preflight(req) },
	{ name: "downloading", run: req => download(req) },
	{ name: "verifying", run: req => verify(req) },
	{ name: "extracting", run: req => extract(req) },
	{ name: "migrating", run: migrateStage },
	{ name: "lock_commit", run: lockCommitStage },
	{ name: "registering", run: registerStage },
	{ name: "deploying_web", run: deployWebStage },
	{ name: "reloading", run: reloadStage },
	{ name: "smoke", run: req => smoke(req) },
	{ name: "audit", run: auditStage },
];

const PIPELINE = STAGES.filter(s => s.name !== "audit");
const AUDIT_DEF = STAGES[STAGES.length - 1]!;

/**
 * P3-2 版本 GC：成功安装后清理旧版本目录，保留最近 KEEP_VERSIONS 个（按 installedAt 倒序），
 * 当前锁版本强制保留（回滚目标不可被 GC 误删——否则 reconcile 回指旧版的 repoint 会因目录缺失降级为摘除）。
 * 清理为运维性动作：缺锁/读锁失败/删目录失败均静默，不阻断安装主流程。
 */
export async function gcVersions(sharedRoot: string, name: string, state: StateStore): Promise<void> {
	const f = fsFace();
	let lock: Record<string, string>;
	try {
		lock = await readLock(`${sharedRoot}/manifests.yaml`);
	}
	catch {
		return; // 无锁（首装即失败等极端态）不 GC
	}
	const locked = lock[name];
	const entry = state.read().solutions[name];
	if (entry?.history === undefined || entry.history.length <= KEEP_VERSIONS) {
		return; // 版本数未超阈值，无需清理
	}
	// 保留集：最近 N 个 + 锁版本（强制，即使超出 N）
	const keep = new Set<string>();
	for (const h of [...entry.history].sort((a, b) => b.installedAt - a.installedAt).slice(0, KEEP_VERSIONS)) {
		keep.add(h.version);
	}
	if (locked !== undefined) {
		keep.add(locked);
	}
	let trimmed = false;
	const nextHistory = entry.history.filter((h) => {
		if (keep.has(h.version))
			return true;
		trimmed = true;
		// 删除不在保留集的版本目录（best-effort：失败不阻断）
		f.remove(`${sharedRoot}/${name}-${h.version}`, { recursive: true }).catch(() => {});
		return false;
	});
	if (trimmed) {
		await state.write({ solutions: { [name]: { ...entry, history: nextHistory } } });
	}
}

/**
 * U5 取消安装回退（P3-8）：把锁/版本目录/staging 恢复到「本次安装发起前」的状态——
 * ① staging 清空（下载/解压/迁移产物一并清）；② 锁写回到装前快照（首装装前无锁则不落锁文件，
 * 不污染空锁）；③ 撤销本安装新建的版本目录（仅当装前锁未指向该版本——升级场景下旧版本目录保留，
 * 新版本目录移除）。幂等、可重入：重复调用对已是装前态的盘无副作用。
 */
async function cancelCleanup(req: InstallRequest, lockBefore: Record<string, string>, lockExisted: boolean): Promise<void> {
	const f = fsFace();
	try {
		await f.remove(req.staging, { recursive: true });
	}
	catch {
		// staging 已不存在（首装取消 / 重复回退）不掩盖取消终态
	}
	try {
		await revertLock(req.sharedRoot, lockBefore, lockExisted);
	}
	catch {
		// 锁回退失败由 reconcile 对账兜底（D11）
	}
	// 撤销本安装新建的版本目录（装前锁未指向该版本才移除——保留升级前的旧版本目录供回滚）
	if (lockBefore[req.name] !== req.version) {
		try {
			await f.remove(`${req.sharedRoot}/${req.name}-${req.version}`, { recursive: true });
		}
		catch {
			// 版本目录未创建（锁前取消）或已不存在不掩盖取消终态
		}
	}
}

/**
 * 声明式遍历 stage 表执行安装（§10.2 任务模型）：任务文件逐 stage 落盘（800ms 轮询消费面）、
 * .install-tasks/.lock 互斥（R17/R31）、失败语义三分、终态审计含 partial（AC-P1-14）、
 * U5 取消安装（P3-8：cancel token 触发清场+锁/目录回退装前+审计末位）。
 * 返回终态 TaskRecord（done / failed / partial / cancelled-by-failed）。
 */
export async function runInstall(req: InstallRequest): Promise<TaskRecord> {
	const now = Date.now();
	const id = `install-${now}-${randomId().slice(0, 8)}`;
	const task: TaskRecord = {
		id,
		name: req.name,
		version: req.version,
		status: "running",
		stage: null,
		progress: 0,
		message: "任务已创建",
		stages: [],
		startedAt: now,
	};
	req.outcome = { ...req.outcome, taskId: id };
	// 同名已装 = 升级/重装路径（AC-P1-3）：放行位交 preflight（缺省拒装钉面不变）
	req.reinstall = req.state.read().solutions[req.name] !== undefined;
	// 任务互斥（R17/R31）：并发安装 busy 即终（retryable——稍后重试）
	let lock: TaskLock;
	try {
		lock = await acquireTaskLock(req.taskDir, { now });
	}
	catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		task.status = "failed";
		task.message = msg;
		task.error = { reason: msg, retryable: true };
		task.finishedAt = Date.now();
		try {
			await writeTask(req.taskDir, task);
		}
		catch {
			// 任务面写入失败不掩盖 busy 终态
		}
		return task;
	}
	try {
		// 对账时点纪律（R13/B9/R31）：残留 running 超时判 failed，再开新任务
		await sweepTimedOut(req.taskDir, now);
		await writeTask(req.taskDir, task);
		// U5 取消安装（P3-8）：装前锁快照——取消回退的「装前态」真源（首装时锁文件尚不存在）。
		// 存在性必须单独探：readLock 对「文件缺失」返回 {} 而不抛（lock.ts:34-43），据此置位会把首装
		// 误判成「有锁」——补偿回滚于是走 writeLock({}) 撞「空锁拒启」，首装失败后残锁留在盘上
		// （2026-11-08 实测缺陷：首装 smoke 失败仍占锁，失败版本既非「生效」也无法清理）。
		let lockBefore: Record<string, string> = {};
		let lockExisted = false;
		try {
			await fsFace().readFile(`${req.sharedRoot}/manifests.yaml`);
			lockExisted = true;
		}
		catch {
			lockExisted = false;
		}
		lockBefore = await readLock(`${req.sharedRoot}/manifests.yaml`);
		// P0 §3.2 质辩1 / E8：写锁前读 config 的 auth.anonymous_paths，注入 preflight 做残留检测
		// （preflight 保持只读 ctx 的纯校验段纪律，不自己读盘）。config 缺失/解析失败 → 视为无残留。
		try {
			const cfg = new TextDecoder().decode(await fsFace().readFile(req.configPath ?? "config.yaml"));
			req.existingAnonymousPaths = readAnonymousPaths(cfg);
		}
		catch {
			req.existingAnonymousPaths = [];
		}
		// 存量站点 exec 白名单自愈（0.2.102）：extracting 段解压 argv 改带 --strip-components=1，
		// 白名单逐 token 字面匹配且启动冻结（StableState，ojm upgrade 不碰 config.yaml）——存量站点
		// 缺新模板行时安装恒在 extracting 段模板失配。开工前补行并拒装提示重启（重启后重试即过）；
		// config 不可读/无旧解压行 → no-op，交由 extracting 段 exec 失配的可读失败。
		try {
			const cfgPath = req.configPath ?? "config.yaml";
			const ensured = ensureStripComponentsAllow(new TextDecoder().decode(await fsFace().readFile(cfgPath)));
			if (ensured.changed) {
				await atomicWriteText(cfgPath, ensured.content);
				const msg = "config.yaml exec 白名单已补「tar -xzf … --strip-components=1 …」模板行（0.2.102 单根包解压新 argv，存量站点自愈）；exec 白名单启动冻结，请重启服务后重试安装";
				task.status = "failed";
				task.message = msg;
				task.error = { reason: msg, retryable: true };
				task.finishedAt = Date.now();
				await writeTask(req.taskDir, task);
				return task;
			}
		}
		catch {
			// 自愈失败（config 不可读/写入失败）不阻断安装——extracting 段自有可读失败
		}
		// P2-13 段内进度：migrating 段 spawn 流式路径逐块触发；写链串行（回调 fire-and-forget
		// 防交错），失败静默（进度观测面不阻断安装）
		let progressChain: Promise<void> = Promise.resolve();
		// 终态留痕（2026-11-08）：失败/取消/待信任要把「最后一次错误信息」（失败阶段 + 原始明细，
		// 迁移失败含 stderr 摘要）写进 market_history——市场「操作历史」据此标记该版本未安装成功，
		// 并提供删除入口。status 取**安装结论**而非 task.status（锁后失败以 partial 收尾，但对该
		// 用户而言这个版本没装上，故记 failed）。
		let terminalNote: { status: string, message: string } | null = null;
		for (let i = 0; i < PIPELINE.length; i++) {
			const def = PIPELINE[i]!;
			// U5 取消入口一（区间外取消）：进入任一 stage 前先探测 cancel token——段间取消即时响应，
			// 含非 migrate 段；命中即走「清场 + 锁/目录回退装前 + 审计末位」语义（幂等、可重入）
			if (req.cancel?.()) {
				task.stage = def.name;
				task.message = "安装已被用户取消（U5 取消安装）";
				task.stages.push({ stage: def.name, ok: false, message: "安装已被用户取消（用户中止）" });
				const postLock = !PRE_LOCK_STAGES.has(def.name);
				task.status = postLock ? "partial" : "failed";
				task.cancelled = true;
				terminalNote = { status: "cancelled", message: `安装已取消（U5 取消安装，阶段 ${def.name}）：用户中止，站点已回退到安装前状态` };
				req.outcome = { ...req.outcome, status: task.status, cancelled: true, failedStage: def.name };
				await cancelCleanup(req, lockBefore, lockExisted);
				task.error = { reason: "安装已被用户取消（U5 取消安装）", retryable: true, hintKey: "lifecycle.stage.cancelled" };
				break;
			}
			task.stage = def.name;
			task.message = `执行中：${def.name}`;
			await writeTask(req.taskDir, task);
			if (def.name === "migrating") {
				const stageIndex = i;
				req.onProgress = (frac) => {
					progressChain = progressChain.then(async () => {
						task.progress = Math.round(((stageIndex + Math.min(frac, 0.99)) / STAGES.length) * 100);
						await writeTask(req.taskDir, task);
					}).catch(() => {});
				};
			}
			else {
				req.onProgress = undefined;
			}
			let r: StageResult;
			try {
				r = await def.run(req);
			}
			catch (e) {
				const stack = e instanceof Error && e.stack !== undefined ? ` @ ${e.stack.split("\n")[1]?.trim() ?? ""}` : "";
				r = { stage: def.name, ok: false, retryable: true, message: `${def.name} 阶段异常：${String(e)}${stack}` };
			}
			task.stages.push({ stage: def.name, ok: r.ok, message: r.message });
			if (task.appliedSeq === undefined && req.outcome?.appliedSeq != null) {
				task.appliedSeq = req.outcome.appliedSeq;
			}
			// U5 取消安装（P3-8）：段内取消命中（migrating 段 spawn 流 h.kill 提前终止后返回 cancelled）。
			// 先于通用失败分支处理——走「清场 + 锁/目录回退装前 + 审计末位」语义，终态取 failed（锁前）/
			// partial（锁后），并打 cancelled 标记供 UI 区分「取消」与「失败」（D11 共用失败终态）
			if (r.cancelled === true) {
				task.stage = def.name;
				task.message = r.message;
				const postLock = !PRE_LOCK_STAGES.has(def.name);
				task.status = postLock ? "partial" : "failed";
				task.cancelled = true;
				terminalNote = { status: "cancelled", message: `安装已取消（U5 取消安装，阶段 ${def.name}）：${r.message}` };
				req.outcome = { ...req.outcome, status: task.status, cancelled: true, failedStage: def.name };
				await cancelCleanup(req, lockBefore, lockExisted);
				task.error = { reason: r.message, retryable: true, hintKey: "lifecycle.stage.cancelled" };
				break;
			}
			if (!r.ok) {
				task.stage = def.name;
				task.message = r.message;
				// 失败文案 key（契约附录 A/A.2）：带 code（六码）走 code 级 key，否则 stage 级 .hint。
				// reason 走 key：六码把 code 作为 reason（客户端按 locale 取附录 A.2 双语文案），
				// 非六码失败（其它 stage）保留服务端可读串作 fallback（不丢信息）。task.message 仍留中文明细供服务端日志。
				task.error = { reason: r.code ?? r.message, retryable: r.retryable ?? true, hintKey: r.code !== undefined ? `lifecycle.stage.${def.name}.${r.code}` : `lifecycle.stage.${def.name}.hint` };
				if (r.needsTrust === true && r.trust !== undefined) {
					// 第五终态 needs_trust（P2-3，G3）：未知 key_id 待 TOFU 确认——预锁段停止，
					// **staging 不清场**（file 源须重传、CDN 源重试自动重下，包体与 .sig 仍在场），
					// 锁/库表/清单/sidecar/审计零改动（失败语义①同口径：什么都没装成就什么都不留）；
					// 确认入信任库后原样重试即从 verifying 继续。
					task.status = "needs_trust";
					task.trust = r.trust;
					terminalNote = {
						status: "needs_trust",
						message: `安装未完成（阶段 ${def.name}）：发布方签名 key「${r.trust.key_id}」不在信任库，需在方案市场确认信任后重试；本次未落盘（staging 保留，确认后可原样重试）`,
					};
					req.outcome = { ...req.outcome, status: "needs_trust", failedStage: def.name };
					break;
				}
				if (PRE_LOCK_STAGES.has(def.name)) {
					// 失败语义①：锁前清场重跑——staging 删除；锁/库表/清单/sidecar/审计零改动
					task.status = "failed";
					terminalNote = {
						status: "failed",
						message: `安装失败（阶段 ${def.name}）：${r.message}；本次安装未生效（未落锁、未改库表与配置），可直接重试`,
					};
					try {
						await fsFace().remove(req.staging, { recursive: true });
					}
					catch {
						// 清场失败不掩盖失败终态（staging 不在锁内，release 装配忽略）
					}
				}
				else {
				// 失败语义②：锁后 partial——执行补偿回滚到装前代（旧代继续服务、任务可重试），
				// 不再「不回滚已落位产物」：消除失败放大匿名面/残留注册（final §0 缺陷之三）。
				// 补偿各步独立 try/catch，单步失败仍尽力回滚其余步，结果进 task.stages 供运维定位。
					const comp = await compensate({
						name: req.name,
						version: req.version,
						configPath: req.configPath ?? "config.yaml",
						deferredAnonymous: req.deferredAnonymous ?? [],
						mcpRegistered: req.mcpRegistered,
						sharedRoot: req.sharedRoot,
						modulesJsonPath: req.modulesJsonPath,
						lockBefore,
						lockExisted,
						reload: req.reload,
					});
					for (const s of comp.steps) {
						task.stages.push({ stage: `compensate.${s.step}`, ok: s.ok, message: s.message });
					}
					task.status = "partial";
					const compFailed = comp.steps.filter(s => !s.ok).map(s => s.step);
					terminalNote = {
						status: "failed",
						message: `安装失败（阶段 ${def.name}）：${r.message}；${compFailed.length === 0
							? "已补偿回滚到安装前状态（旧版本继续服务）"
							: `补偿回滚有失败步（${compFailed.join("、")}），站点可能残留部分改动，请按明细排查后重试`}`,
					};
					if (!comp.allOk) {
						task.message = `${r.message}；补偿回滚存在失败步（${compFailed.join("、")}），可重试`;
					}
				}
				req.outcome = { ...req.outcome, status: task.status, failedStage: def.name };
				break;
			}
			task.progress = Math.round(((i + 1) / STAGES.length) * 100);
			task.message = r.message;
			await writeTask(req.taskDir, task);
		}
		if (task.status === "running") {
			task.status = "done";
			req.outcome = { ...req.outcome, status: "done" };
		}
		if (task.status === "done" || task.status === "partial") {
			// 终态审计（audit 恒末位，进 stages 明细；失败仅日志不阻断）。守卫兜底：审计段自身
			// 抛错（release isolate console 通道 BadResource 等）也转 stage 明细，不击穿终态段——
			// 否则端点 500、任务滞留 running 直到 30min sweep（Finding A）
			try {
				const ar = await AUDIT_DEF.run(req);
				task.stages.push({ stage: AUDIT_DEF.name, ok: ar.ok, message: ar.message });
			}
			catch (e) {
				task.stages.push({ stage: AUDIT_DEF.name, ok: true, message: `终态审计失败仅记日志：${String(e)}` });
			}
			// sidecar 同步（D12 元数据）：只有**真正生效**的安装才写（done，或 done 后因待重启翻 partial）。
			// 锁后失败虽也以 partial 收尾（terminalNote 非空），但补偿已把锁/注册回退到装前——此时写
			// sidecar 会把「失败版本」记成已装版本，state 与锁互相矛盾（2026-11-08 修正）。
			// P2-6：archive 复验真源（sha256+签名记录）随装落，供切换前复验/同版本重装摘要比对；
			// P3-2：history 版本时间序记录（供 GC 保留最近 N=3 + 锁版本保护）；写失败元数据滞后，
			// 静默降级不阻断主流程——禁 console，Finding A）
			if (terminalNote === null) {
				try {
					const prev = req.state.read().solutions[req.name];
					const installedAt = Date.now();
					const newHistory: Array<{ version: string, installedAt: number }> = [
						{ version: req.version, installedAt },
						...(prev?.history ?? []).filter(h => h.version !== req.version),
					];
					await req.state.write({ solutions: { [req.name]: { version: req.version, enabled: true, installedAt, ...(archiveRecordOf(req.manifest) !== undefined ? { archive: archiveRecordOf(req.manifest), trust_state: "trusted" as const } : {}), history: newHistory } } });
					// P3-2 GC：保留最近 KEEP_VERSIONS 个版本目录（锁版本强制保留），多余清理（运维性动作，静默）
					try {
						await gcVersions(req.sharedRoot, req.name, req.state);
					}
					catch {
						// GC 失败不阻断主流程
					}
				}
				catch {
					// 写失败静默：元数据滞后不影响安装主流程（下次操作再收敛）
				}
			}
		}
		// U5 取消安装（P3-8）：取消终态也须落终态审计（AC-P1-14 口径——取消/失败都要可观测）——审计末位；
		// **不写 sidecar**（锁/目录已回退装前，sidecar 维持装前态，不记录本次未生效安装）。
		// market_history 统一在终态收尾处写（terminalNote 已带取消文案）。
		if (task.cancelled === true) {
			try {
				const ar = await AUDIT_DEF.run(req);
				task.stages.push({ stage: AUDIT_DEF.name, ok: ar.ok, message: ar.message });
			}
			catch (e) {
				task.stages.push({ stage: AUDIT_DEF.name, ok: true, message: `终态审计失败仅记日志：${String(e)}` });
			}
		}
		if (task.status === "done") {
			// 无守护形态部分生效判定（P0 §3.6 / 验收 15）：热更返回的待重启段非空，且无 supervisor
			// 自动换进程（P4 暂未实施）——安装产物已落位，但宿主须重启才完全生效（匿名接线/路由等
			// restart_pending 段）。此时不判 done（避免「假成功」误导，final §0 缺陷之四），改标 partial
			// + restartRequired，由 UI 展示重启提示。失败语义②的补偿不触发（本次安装成功，无需回滚）。
			const pending = req.restartPending ?? [];
			if (pending.length > 0) {
				task.status = "partial";
				task.restartRequired = true;
				task.stage = "reloading";
				req.outcome = { ...req.outcome, status: "partial", failedStage: "reloading" };
				task.message = `安装已落位但需宿主重启才完全生效：待重启段 [${pending.join("、")}]（无守护形态无自动换进程；请重启 oj serve 后生效）。其余阶段均成功（partial，可重试以复检）`;
			}
			else {
				task.stage = "done";
				task.progress = 100;
			}
		}
		// —— 操作历史终态留痕（唯一出口）——
		// status 是「这个版本装上没有」的结论：failed / needs_trust / cancelled 都算未成功；
		// done 与 partial（restartRequired，产物已生效只差重启）算成功。message 带最后一次错误明细
		// （失败阶段 + 原始输出，迁移失败含 stderr 摘要），市场「操作历史」直接展示并据此判定能否删除。
		if (terminalNote !== null) {
			await recordHistory({
				solution: req.name,
				version: req.version,
				action: "install",
				status: terminalNote.status,
				operator: req.operator ?? null,
				message: terminalNote.message,
			});
		}
		else if (task.status === "done" || task.status === "partial") {
			await recordHistory({
				solution: req.name,
				version: req.version,
				action: "install",
				status: task.status,
				operator: req.operator ?? null,
				message: task.status === "done"
					? `安装完成：${req.name}@${req.version}（若方案菜单/导航未出现，请刷新页面；无守护进程时请重启 oj serve 以完全生效）`
					: `安装已落位但需宿主重启才完全生效（status=partial）：${req.name}@${req.version}（待重启段：${(req.restartPending ?? []).join("、") || "-"}）`,
			});
		}
		task.finishedAt = Date.now();
		await writeTask(req.taskDir, task);
	}
	finally {
		await lock.release();
	}
	return task;
}

/**
 * 单条任务查询（§10.2 轮询消费面）。偏离简报签名：oj 的 fs 面是异步的，同步 `getTask(id)`
 * 不可能——加 taskDir 首参（同 state/lock 各读函数的 AsyncFace 惯例）。
 */
export function taskOf(taskDir: string, id: string): Promise<TaskRecord | null> {
	return getTask(taskDir, id);
}

export interface ReconcileInput {
	/** 锁路径（<sharedRoot>/manifests.yaml） */
	lockPath: string
	sharedRoot: string
	taskDir: string
	/** 站点迁移账本 head（P1-16 接线 = oj journal 查询；测试注入） */
	ledgerHeadOf: (name: string) => Promise<number | bigint | null>
	/** 锁指版本要求的最低 head（生产缺省 = 安装任务记录 appliedSeq，见 latestAppliedSeqOf；P1-16 可换 oj journal 推导） */
	headFloorOf: (name: string, version: string) => Promise<number | bigint | null>
	/** sys_solution_route enabled 查询（缺省不查该项） */
	routeEnabledOf?: (name: string) => Promise<boolean | null>
	/** 站点 modules.json 路径（缺省不查该项） */
	modulesJsonPath?: string
	/** sidecar store（注入后 route/modules enabled=false 不一致项自动重跑 setEnabled 修复；缺省只报不修） */
	state?: StateStore
	/** 信任库路径（P3-9 live 信任核对：注入后 reconcile 自愈末位触发一次实时信任库核对，吊销 key 标 untrusted；缺省跳过） */
	trustPath?: string
	/**
	 * 修复开关（Phase 3 verify 只读/--repair 语义重设计，P3-T4）：true 才执行不一致自愈
	 * （重跑 setEnabled / catch-up 物化）；缺省 false = 只报不修（接线④的 kind 语义化替代
	 * ——不再按文案 detail.includes 匹配，直接按 kind 路由）。
	 */
	repair?: boolean
	now?: number
}

export interface ReconcileReport {
	checked: string[]
	healed: { name: string, action: "repoint" | "remove" | "enable" | "materialize", from: string, to: string | null, reason: string }[]
	inconsistencies: { name: string, kind: "lock_corrupt" | "modules_json" | "modules_json_disabled" | "modules_json_stale" | "route_disabled", detail: string }[]
}

async function dirExists(path: string): Promise<boolean> {
	try {
		await fsFace().readdir(path);
		return true;
	}
	catch {
		return false;
	}
}

/** 对账摘除后的 failed 任务记录（可观测：市场页/CLI 能看到方案为何消失） */
async function writeReconcileFailed(taskDir: string, name: string, version: string, reason: string): Promise<void> {
	const now = Date.now();
	await writeTask(taskDir, {
		id: `reconcile-${now}-${randomId().slice(0, 8)}`,
		name,
		version,
		status: "failed",
		stage: null,
		progress: 0,
		message: reason,
		stages: [],
		startedAt: now,
		finishedAt: now,
		error: { reason, retryable: true },
	});
}

/**
 * 入口对账自愈（D11）：锁条目 ↔ 账本 head 一致性检查 + 自愈。锁指新版但账本 head 低于该版本
 * 要求的 floor（M004 账本落后拒启形态）→ 有 .bak 且旧版本目录俱在则回指旧版；无旧版可指则摘除
 * 条目并记 failed 任务。modules.json / route enabled / 物化滞后检查报告；repair=true 时对
 * enabled=false 不一致项自动重跑 setEnabled(true)、滞后项 catch-up 物化收敛（P3-T4 kind 语义路由；
 * 缺省只报不修）。对账时点顺带执行超时 running 判 failed（R13/B9/R31）。坏锁 fail-closed：只报告不猜。
 */
export async function reconcile(input: ReconcileInput): Promise<ReconcileReport> {
	const report: ReconcileReport = { checked: [], healed: [], inconsistencies: [] };
	const now = input.now ?? Date.now();
	await sweepTimedOut(input.taskDir, now);
	let lock: Record<string, string>;
	try {
		lock = await readLock(input.lockPath);
	}
	catch (e) {
		report.inconsistencies.push({ name: "*", kind: "lock_corrupt", detail: `坏锁（fail-closed 不猜）：${String(e)}` });
		return report;
	}
	for (const [name, version] of Object.entries(lock)) {
		report.checked.push(name);
		const head = await input.ledgerHeadOf(name);
		const floor = await input.headFloorOf(name, version);
		if (head == null || floor == null || Number(head) >= Number(floor)) {
			continue;
		}
		const reason = `账本 head ${head} 低于锁指 ${version} 要求的 seq ${floor}（M004 账本落后形态）——对账自愈`;
		let healed = false;
		try {
			const prev = (await readLock(`${input.lockPath}.bak`))[name];
			if (prev !== undefined && prev !== version && await dirExists(`${input.sharedRoot}/${name}-${prev}`)) {
				const entries = { ...lock, [name]: prev };
				await writeLock(input.lockPath, entries);
				lock = entries;
				report.healed.push({ name, action: "repoint", from: version, to: prev, reason: `${reason}：已回指旧版 ${prev}` });
				healed = true;
			}
		}
		catch {
			// .bak 不可读视同无旧版可指，走摘除
		}
		if (!healed) {
			const entries = { ...lock };
			delete entries[name];
			if (Object.keys(entries).length === 0) {
				report.inconsistencies.push({ name, kind: "lock_corrupt", detail: `${reason}：但摘除后锁为空（空锁拒启，S1-1.2）——需人工处置` });
				continue;
			}
			await writeLock(input.lockPath, entries);
			lock = entries;
			report.healed.push({ name, action: "remove", from: version, to: null, reason: `${reason}：无旧版可指，已摘除` });
			await writeReconcileFailed(input.taskDir, name, version, `${reason}：无旧版可指，已摘除`);
		}
	}
	// modules.json 一致性（enabled=false 不一致可经注入 state 自动修复，见下方接线④）
	if (input.modulesJsonPath !== undefined) {
		try {
			const list: unknown = JSON.parse(new TextDecoder().decode(await fsFace().readFile(input.modulesJsonPath)));
			const entries = Array.isArray(list) ? list.filter(isObj) : null;
			if (entries === null) {
				report.inconsistencies.push({ name: "*", kind: "modules_json", detail: "modules.json 顶层不是数组" });
			}
			else {
				for (const name of Object.keys(lock)) {
					const e = entries.find(x => x.name === name);
					if (e === undefined) {
						report.inconsistencies.push({ name, kind: "modules_json", detail: "锁有条目而 modules.json 缺条目（web 侧未部署或被清）" });
					}
					else if (e.enabled === false) {
						report.inconsistencies.push({ name, kind: "modules_json_disabled", detail: "锁在而 modules.json enabled=false（写面不齐，建议 verify --repair 重跑 setEnabled 修复）" });
					}
				}
			}
		}
		catch {
			report.inconsistencies.push({ name: "*", kind: "modules_json", detail: "modules.json 不可读或损坏" });
		}
	}
	// 物化滞后检测（Phase 3 catch-up 对账面）：overlay-cache.json 的 db_seq 落后当前 DB seq
	// （或标记丢失）→ modules.json 处于 crash 窗口/物化未跑——只报；repair 时 catch-up 物化收敛。
	if (input.modulesJsonPath !== undefined) {
		const dbSeq = await readOverlayDbSeq();
		if (dbSeq !== null) {
			const cache = await readOverlayCacheOf(input.sharedRoot).catch(() => null);
			if (cache === null || cache.db_seq < dbSeq) {
				report.inconsistencies.push({ name: "*", kind: "modules_json_stale", detail: `modules.json 物化滞后（cache seq=${cache?.db_seq ?? "缺失"} < DB seq=${dbSeq}）——crash 窗口或物化未跑，verify --repair 即收敛` });
			}
		}
	}
	// route enabled 一致性（只报不修，同上）
	if (input.routeEnabledOf !== undefined) {
		for (const name of Object.keys(lock)) {
			const en = await input.routeEnabledOf(name).catch(() => null);
			if (en === false) {
				report.inconsistencies.push({ name, kind: "route_disabled", detail: "锁在而 sys_solution_route.enabled=0（建议 verify --repair 重跑 setEnabled(true) 修复）" });
			}
		}
	}
	// 不一致自愈（P1-16 接线④ 重设计，P3-T4）：repair=true 才执行——route/modules enabled=false
	// 重跑 setEnabled(true) 收敛；物化滞后跑 catch-up 物化。kind 语义路由（不再按文案匹配）；
	// 不可自愈项（缺条目 = web 未部署、坏锁、空锁拒启、版本目录缺失）保留报告不猜。
	if (input.repair === true && input.state !== undefined && input.modulesJsonPath !== undefined) {
		const fixable = new Set(report.inconsistencies
			.filter(i => i.name !== "*" && (i.kind === "route_disabled" || i.kind === "modules_json_disabled"))
			.map(i => i.name));
		for (const name of fixable) {
			if (lock[name] === undefined) {
				continue;
			}
			const r = await setEnabled({ name, enabled: true, sharedRoot: input.sharedRoot, lockPath: input.lockPath, state: input.state, modulesJsonPath: input.modulesJsonPath, now });
			if (!r.ok) {
				continue;
			}
			report.inconsistencies = report.inconsistencies.filter(i => !(i.name === name && (i.kind === "modules_json" || i.kind === "modules_json_disabled" || i.kind === "route_disabled")));
			report.healed.push({ name, action: "enable", from: "disabled", to: "enabled", reason: `route/modules enabled 不一致已重跑 setEnabled(true) 收敛：${r.message}` });
		}
		if (report.inconsistencies.some(i => i.kind === "modules_json_stale")) {
			try {
				const m = await siteMaterialize({ modulesJsonPath: input.modulesJsonPath, sharedRoot: input.sharedRoot, state: input.state });
				report.inconsistencies = report.inconsistencies.filter(i => i.kind !== "modules_json_stale");
				report.healed.push({ name: "*", action: "materialize", from: "stale", to: "current", reason: `物化滞后已 catch-up 收敛：${m.message}` });
			}
			catch {
				// 物化失败保留 stale 报告（下次对账重试）
			}
		}
	}
	// P3-9 live 信任核对（P2-6#1，G5 口径）：reconcile 自愈末位触发一次实时信任库核对——
	// 各已锁方案 sidecar.archive.key_id 若在信任库被吊销（get 返回 null / 公钥绑定不符），标
	// trust_state="untrusted"（仍启用，存量可用性承诺 G5；显著告警 + 审计 + 深检标 untrusted），与
	// P2-8 深检 live 查询口径一致。无复验真源（P1 时代无 archive 条目）/ 信任库缺失/查询失败 → 静默跳过。
	if (input.trustPath !== undefined && input.state !== undefined) {
		try {
			await liveTrustReconcile(lock, input.sharedRoot, input.trustPath, input.state);
		}
		catch {
			// live 核对失败不阻断 reconcile 主流程（下次刷新重试）
		}
	}
	return report;
}

/**
 * P3-9 live 信任核对（reconcile 末位调用）：遍历已锁方案，读 sidecar.archive.key_id 实时查信任库——
 * 吊销（库无该 key / 公钥绑定不符）→ 标 untrusted（G5：放行 + 告警 + 审计 + 深检标 untrusted，
 * 不动已装方案）；仍受信且曾被标 untrusted（历史吊销后重加）→ 恢复 trusted。仅更新 sidecar
 * trust_state，不写锁/版本目录/route/modules（与启用期核对职责分离，P2-6）。不可自愈情形静默跳过。
 */
async function liveTrustReconcile(lock: Record<string, string>, sharedRoot: string, trustPath: string, state: StateStore): Promise<void> {
	const store = createTrustStore(trustPath, { audit: () => {} });
	for (const name of Object.keys(lock)) {
		const entry = state.read().solutions[name];
		const arch = entry?.archive;
		if (!isObj(arch) || typeof arch.key_id !== "string") {
			continue; // 无复验真源（P1 时代无 archive 条目）→ 不核对
		}
		let trusted: string | null = null;
		try {
			trusted = await store.get(arch.key_id);
		}
		catch {
			continue; // 信任库查询失败（损坏等）→ 跳过该方案（下次对账重试）
		}
		const bound = isObj(arch.signature) && typeof arch.signature.public_key === "string" ? arch.signature.public_key : null;
		const stillTrusted = trusted !== null && (bound === null || trusted === bound);
		if (stillTrusted) {
			if (entry.trust_state === "untrusted") {
				try {
					await state.write({ solutions: { [name]: { ...entry, trust_state: "trusted" } } });
				}
				catch {
					// 写失败静默（下次对账重试）
				}
			}
			continue;
		}
		// 已吊销：标 untrusted（G5 口径：存量可用性承诺，放行 + 显著告警 + 审计）
		if (entry.trust_state !== "untrusted") {
			try {
				await state.write({ solutions: { [name]: { ...entry, trust_state: "untrusted" } } });
				auditOp({ action: "solution.trust.recheck", module: name, target: name, detail: { key_id: arch.key_id, status: "untrusted", reason: "reconcile live 核对：发布方 key 已不在信任库（已吊销）" }, level: 4 });
			}
			catch {
				// 写失败静默（下次对账重试）
			}
		}
	}
}

export interface SetEnabledInput {
	name: string
	enabled: boolean
	/** 共享根（版本目录父级，启用恢复时校验版本目录仍在） */
	sharedRoot: string
	/** 锁路径（<sharedRoot>/manifests.yaml） */
	lockPath: string
	state: StateStore
	/** 站点 modules.json 路径 */
	modulesJsonPath: string
	/** 宿主信任库路径（P2-6 切换前复验：启用时核对发布方 key 是否仍受信；缺省跳过核对） */
	trustPath?: string
	/** 操作人（历史留痕；端点按 http.user 反查注入，缺省 null） */
	operator?: string
	now?: number
}

/**
 * 禁用/启用四处同写（D12/AC-P1-6）：①锁摘除/恢复（禁用 = 从锁摘条目——目录保留，oj 按锁逐条
 * 装配，摘除即不挂载；启用 = 从 sidecar 摘除前记录恢复版本目录）→ ②sidecar enabled →
 * ③sys_solution_route.enabled → ④modules.json enabled。锁改写走 writeLock（.bak 备份）；
 * 摘除后锁为空拒绝（空锁拒启，S1-1.2）。生命周期开关操作不违 D10（D10 禁的是注册内容直写）。
 * P2-6 切换前复验（D11③/G5 调和）：启用（原版本恢复）不重新取包——无完整验签可做；改为核对
 * sidecar.archive 的发布方 key 是否仍受信：已吊销 → **放行 + 显著告警 + 审计 + sidecar 标
 * untrusted**（存量可用性承诺）；P1 时代条目无 archive → 放行 +「无验签真源」告警。升级/回滚
 * 走完整安装验签（P2-3 verifying 段，吊销即 needs_trust 拒）。
 */
export async function setEnabled(input: SetEnabledInput): Promise<{ ok: boolean, message: string }> {
	const { name, enabled } = input;
	const now = input.now ?? Date.now();
	const f = fsFace();
	const side = input.state.read().solutions[name];
	// P2-6 启用发布方状态核对（切前复验的轻量形态：不取包，只查信任库）
	let trustNote: string | null = null;
	let trustState: "trusted" | "untrusted" | "absent" | undefined;
	const audit = (ok: boolean, detail: string): void => {
		auditOp({ action: enabled ? "solution.enable" : "solution.disable", module: name, target: name, detail: { ok, detail, ...(trustNote !== null ? { trust: trustNote } : {}) }, level: ok ? 6 : 4 });
	};
	// 第一方方案市场模块保护（2026-11-08）：oj-market 的 API 面是平台内置（dist/api/oj-market-0.1.0），
	// 禁用会把它从 API 锁（manifests.yaml）整行删除，导致 /api/oj-market/* 全 404、方案市场整页不可用
	// （且 setEnabled 恢复时用的是方案/web 版本 0.2.x，并非内置 API 版本 0.1.0，会二次损坏）。
	// 故 oj-market 禁止停用——这是「oj-market 不能被停用」的后端硬门禁，前端卡片禁用按钮同步隐藏。
	if (!enabled && name === "oj-market") {
		const msg = "禁用被拒：oj-market 是第一方方案市场模块，承载全站方案安装/启用/卸载能力，其 API 面随平台内置、禁用会导致方案市场不可用，故禁止停用。";
		audit(false, msg);
		return { ok: false, message: msg };
	}
	// ① 锁摘除/恢复
	const lock = await readLock(input.lockPath);
	let version: string;
	if (enabled) {
		if (side === undefined) {
			const msg = `启用失败：sidecar 无「${name}」记录（从未安装成功或元数据丢失），无可恢复版本`;
			audit(false, msg);
			return { ok: false, message: msg };
		}
		if (!await dirExists(`${input.sharedRoot}/${name}-${side.version}`)) {
			const msg = `启用失败：版本目录 ${name}-${side.version} 缺失（已卸载？），无可恢复版本`;
			audit(false, msg);
			return { ok: false, message: msg };
		}
		if (side.archive === undefined) {
			// P1 时代安装（P2 前）：无复验真源——放行但告警（升级走完整验签由安装路径保证）
			trustNote = "无验签真源（P2 之前的旧版安装）——启用放行，但无法核验发布方状态，建议升级重装";
			trustState = "absent";
		}
		else if (input.trustPath !== undefined && input.trustPath !== "") {
			const trusted = await createTrustStore(input.trustPath).get(side.archive.key_id);
			const bound = isObj(side.archive.signature) && typeof side.archive.signature.public_key === "string" ? side.archive.signature.public_key : null;
			if (trusted === null || (bound !== null && trusted !== bound)) {
				trustNote = `发布方「${side.archive.key_id}」已不在信任库（已吊销或换绑）——启用放行（G5：吊销不动已装方案），但该版本发布方状态不可信，建议升级到新签名版本`;
				trustState = "untrusted";
			}
			else {
				trustState = "trusted";
			}
		}
		version = side.version;
		lock[name] = version;
	}
	else {
		const v = lock[name] ?? side?.version;
		if (v === undefined) {
			const msg = `禁用失败：「${name}」未安装`;
			audit(false, msg);
			return { ok: false, message: msg };
		}
		version = v;
		delete lock[name];
		if (Object.keys(lock).length === 0) {
			const msg = "禁用失败：摘除后锁为空（空锁拒启，S1-1.2）——站点至少保留一个已锁模块";
			audit(false, msg);
			return { ok: false, message: msg };
		}
	}
	try {
		await writeLock(input.lockPath, lock);
	}
	catch (e) {
		audit(false, `锁写失败：${String(e)}`);
		return { ok: false, message: `禁用/启用失败：锁写失败（${String(e)}）——四处同写中止，状态未变` };
	}
	// ② sidecar（version 保留摘除前记录，启用从它恢复）
	// P2-6：archive 复验真源随启用保留（install 时落；P1 时代条目无此字段），trust_state 按发布方
	// key 信任状态刷新（吊销后启用 = 放行 + untrusted，存量可用性承诺 G5）。
	// P3-2：history 版本时间序记录随启用保留（GC 依据不因启用/禁用丢失）。
	try {
		await input.state.write({ solutions: { [name]: { version, enabled, installedAt: side?.installedAt ?? now, ...(side?.archive !== undefined ? { archive: side.archive } : {}), ...(trustState !== undefined ? { trust_state: trustState } : {}), ...(side?.history !== undefined ? { history: side.history } : {}) } } });
	}
	catch (e) {
		audit(false, `sidecar 写失败：${String(e)}`);
		return { ok: false, message: `禁用/启用失败：sidecar 写失败（${String(e)}）——锁已更新，元数据滞后` };
	}
	// ③ route 表 enabled（生命周期开关，非注册内容直写，D10 不适用）
	try {
		await db.table("sys_solution_route").update({ enabled: enabled ? 1 : 0 }).where({ field: "module", op: "eq", value: name }).run();
	}
	catch (e) {
		audit(false, `route enabled 写失败：${String(e)}`);
		return { ok: false, message: `禁用/启用失败：sys_solution_route 写失败（${String(e)}）——锁与 sidecar 已更新，路由开关滞后` };
	}
	// ④ 清单生效面（写面切换，Phase 3）：overlay 表可达 → 写 sys_module_overlay 行 +
	// 站点物化（modules.json 唯一写者 = site-materialize，单写者铁律）；表不存在（老平台/
	// DB 离线，P2-T4 混合态）→ legacy 直写回落，行为与旧版逐字一致。
	const dbSeq = await readOverlayDbSeq();
	if (dbSeq !== null) {
		const faceSidecar = `${input.modulesJsonPath.replace(/\/modules\.json$/, "")}/modules/${name}/${version}/.ojm-module.json`;
		let faceRef: string | null = null;
		try {
			await f.readFile(faceSidecar);
			faceRef = `modules/${name}/${version}`;
		}
		catch {
			faceRef = null; // 无 face（api-only 或旁车缺失）→ 掩码语义
		}
		try {
			await upsertOverlayRow({ name, version, enabled: enabled ? 1 : 0, source: "solution", face_ref: faceRef, actor: input.operator ?? "setEnabled", old_state: null });
		}
		catch (e) {
			audit(false, `overlay 写失败：${String(e)}`);
			return { ok: false, message: `禁用/启用失败：sys_module_overlay 写失败（${String(e)}）——锁/sidecar/route 已更新，overlay 未落（重试即收敛）` };
		}
		try {
			await siteMaterialize({ modulesJsonPath: input.modulesJsonPath, sharedRoot: input.sharedRoot, state: input.state, actor: input.operator ?? "setEnabled" });
		}
		catch (e) {
			audit(false, `物化失败：${String(e)}`);
			return { ok: false, message: `禁用/启用失败：modules.json 物化失败（${String(e)}）——锁/sidecar/route/overlay 已更新，catch-up 将自愈` };
		}
	}
	else {
		// legacy 回落（老平台无 overlay 表）：直写 modules.json enabled（条目不存在 = api-only 方案，天然一致）
		try {
			const list = JSON.parse(new TextDecoder().decode(await f.readFile(input.modulesJsonPath))) as unknown[];
			if (!Array.isArray(list)) {
				throw new TypeError("modules.json 顶层不是数组");
			}
			let hit = false;
			const next = list.map(e => (isObj(e) && e.name === name) ? ((hit = true), { ...e, enabled }) : e);
			if (hit) {
				await atomicWriteText(input.modulesJsonPath, `${JSON.stringify(next, null, 2)}\n`);
			}
		}
		catch (e) {
			audit(false, `modules.json 写失败：${String(e)}`);
			return { ok: false, message: `禁用/启用失败：modules.json 写失败（${String(e)}）——锁/sidecar/route 已更新，前端开关滞后` };
		}
	}
	const msg = `${enabled ? "启用" : "禁用"}完成：锁${enabled ? "恢复" : "摘除"} + sidecar + sys_solution_route.enabled + sys_module_overlay${dbSeq !== null ? " + 物化" : " + modules.json enabled（legacy 回落）"}（D12/AC-P1-6 写面切换）${trustNote !== null ? `；⚠ ${trustNote}` : ""}`;
	audit(true, msg);
	// market_history 留痕（P1-15a 缺口 A，history.ts 守卫式：表不存在/写失败静默，不阻断开关结果）
	await recordHistory({ solution: name, version, action: enabled ? "enable" : "disable", status: "success", operator: input.operator ?? null, message: msg });
	return { ok: true, message: msg };
}

/**
 * 启用恢复的 floor 依据：安装任务记录里该 name@version 最近一次成功（done/partial）的 appliedSeq
 * （reconcile headFloorOf 的生产缺省实现；P1-16 可换 oj journal 推导）。
 */
export async function latestAppliedSeqOf(taskDir: string, name: string, version: string): Promise<number | null> {
	const hits = (await readTasks(taskDir))
		.filter(t => t.name === name && t.version === version && t.appliedSeq != null && (t.status === "done" || t.status === "partial"))
		.sort((a, b) => b.startedAt - a.startedAt);
	return hits[0]?.appliedSeq ?? null;
}
