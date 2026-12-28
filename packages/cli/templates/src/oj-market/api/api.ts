import type { BundledEntry } from "#/_platform/_lifecycle/bundle-converge";
// 编排端点 + 市场目录（P1-12，R9/ISP；v4 §四：市场域 api 自 _platform 迁入本模块）：/api/oj-market/*
// 端点族同文件嵌套 handler 组（oj v0.1.64 组形态，notification/api.ts 同款；组名 = 路径段）。
// 门（R9 + 20261218-1627）：写面编排（install/task/enable/uninstall/trust/upload）superadmin / publisher 放行，
// backfill / trust.key / history.del / mcp.catalog 仍 assertSuperAdmin 独占；
// install/task/uninstall/uninstall-impact 另放行 market_owner_key 归属者。
// 读面（index/history/releases/catalog）登录即可：产品口径「admin 能看到入口与卡片，安装/
// 回滚/卸载等敏感操作需 superadmin」（PRODUCT.md §4.1）；meta 登录即可（peerPlatform 预检先于判权）。
// 职责边界（ISP）：端点只做 门禁 + 目录解析（安装器不拼 URL，installer.ts 同纪律）+
// InstallRequest 组装；任务生命周期/失败三分/终态审计全归 runInstall 状态机（P1-10），端点不重复编排。
// 目录真源 = market_release 表（DB 目录化 v4；签名索引机制整建制退役）——install 解析/index
// 卡片/releases 历史全部直读 DB 合成 Form B 形状，包字节仍从 CDN 基址静态拉。
// CDN 基址：sys_setting `framework.market_cdn_url`（PRD §5.3，缺省空 = 市场不可用，可读错误不崩）。
// 站点路径缺省（marketEnv）：oj serve release 布局生产口径（P1-16 接线 B3/B4）——共享根 = serve
// 挂载根 dist（锁 dist/manifests.yaml、版本目录 dist/<name>-<ver>/、versions.json 同根），
// 暂存/任务/sidecar 留 dist 外（R13 不与装配树冲突）；全字段可注入覆盖（测试 stub 同款）。
// file 源上传形态：照 personal-center/upload/api.ts 先例（http.files 双路径，大文件走 blob）；
// 上传包先过 R1 三步范式（list→validate→extract）取出 manifest.yaml 供 preflight——
// 未校验不解包，zip-slip 在信任边界外被拒。
import type { FetchFace } from "#/_platform/_lifecycle/steps/download";
import type { ExecFace } from "#/_platform/_lifecycle/steps/extract";
import type { ReloadFace } from "#/_platform/_lifecycle/steps/reload";
import type { FetchInitFace } from "#/_platform/_shared/site-facade";
import { atomicWriteText, fsFace } from "#/_platform/_lifecycle/atomic";
import { convergeBundledSolutions, pruneBundledMarker } from "#/_platform/_lifecycle/bundle-converge";
import { purgeFailedInstall, recordHistory } from "#/_platform/_lifecycle/history";
import { latestAppliedSeqOf, reconcile, runInstall, setEnabled } from "#/_platform/_lifecycle/installer";
import { localArchiveManifestOf } from "#/_platform/_lifecycle/local-archive";
import { compareVersions } from "#/_platform/_lifecycle/semver";
import { sha384B64 } from "#/_platform/_lifecycle/sha384";
import { catchUpSiteModules } from "#/_platform/_lifecycle/site-materialize";
import { createStateStore } from "#/_platform/_lifecycle/state";
import { getTask, readTasks } from "#/_platform/_lifecycle/tasks";
import { createTrustStore, isValidKeyId } from "#/_platform/_lifecycle/trust";
import { computeUninstallImpact, runUninstall } from "#/_platform/_lifecycle/uninstall";
import { fail, respond } from "#/_platform/_shared/respond";
import { assertSuperAdmin, currentAccess } from "#/_platform/_shared/service/infra/access";
import { auditOp } from "#/_platform/_shared/service/infra/audit";
import { allRows, pageArgs } from "#/_platform/_shared/service/infra/query";
import { journalHeadOf, readCanonicalOrigin, readDeploymentVar, resolveDeploymentConfigPath, siteOrigin, withSiteOrigin } from "#/_platform/_shared/site-facade";
import { backfillReleases } from "./backfill";
import { BOOTSTRAP_KEY, seedBootstrapKey } from "./bootstrap";
import { execOf, fingerprintOf, isObj, sha256Of, uploadFileBytesAt } from "./cdn/shared";
import { authenticateSignedKey, resolveRegistryId, verifyCanonicalSig } from "./cdn/signed-auth";
import { ensureMaintainersSeeded } from "./maintainer-seed";
import { isMaintainer, PRODUCT_RE, userIdOfSignedKey } from "./maintainers";
import { fetchMcpCatalog } from "./mcp-catalog";
import { uploadPackageBody } from "./upload";

// 站点编排面共享真源落 _shared/site-facade（P2-16 真机构建钉出：api.ts 是路由入口不可被模块内
// import）；此处 re-export 保持既有引用面（market-api.spec / 历史 import 路径）不变。
export { journalHeadOf, siteOrigin, withSiteOrigin };
export type { FetchInitFace };

/** 平台编排面版本（镜像 _platform/manifest.yaml version；peerPlatform 预检口径，manifest 升版须同步） */
const API_VERSION = "0.1.0";

/** 目录协议版本（v4 §三：api_version 给契约演进留逃生门；跨站消费侧据此判可解析性） */
const CATALOG_API_VERSION = "v1";

export interface MarketEnv {
	/** 共享根（manifests.yaml 所在目录 = 版本目录父级，D3 单 mount 形态） */
	sharedRoot: string
	/** 暂存目录（.staging） */
	staging: string
	/** 任务状态目录（.install-tasks） */
	taskDir: string
	/** sidecar 状态文件（.solutions/state.yaml） */
	statePath: string
	/** 宿主信任库（.solutions/trusted-keys.yaml；P2-2；U6/P3-1 起移出 modules/ 安装子树，落 deploy 根，仅 _platform 特权经 platform.trusted_paths 可写） */
	trustPath: string
	/** sqlite 库文件路径（R14 备份源；模板 config.yaml `sqlite://db.sqlite` → 站点根 db.sqlite） */
	dbPath: string
	/** 站点 web 模块目录（站点产物根下的 modules/） */
	siteModulesDir: string
	/** 站点 modules.json 路径（与 siteModulesDir 同属站点产物根） */
	modulesJsonPath: string
	/** API 前缀（smoke 探针 URL 前缀） */
	apiPrefix: string
	/** 站点 config.yaml 路径（reloading 段 anonymous_paths 接线落盘处；缺省 config.yaml） */
	configPath?: string
	/** canonical origin（REG-CS6：相对 URL 补全用，取自 config.yaml vars.canonical_origin，绝不读请求头 Host） */
	canonicalOrigin?: string
	/** CDN 基址（缺省读 sys_setting `framework.market_cdn_url`；测试注入） */
	cdnBase?: () => Promise<string | null>
	/** cdn/ 字节仓库目录（上传端点与回填命令共用；缺省 "cdn"） */
	cdnDir?: string
	/** 注入面（DIP）：缺省回落 isolate 全局 fetch / exec.run / server.reloadConfig / 本地 sha384（过渡实现） */
	fetch?: FetchFace
	exec?: ExecFace
	reload?: ReloadFace
	sha384B64?: (data: Uint8Array) => string
	/** sha256 摘要面（verifying 段；缺省回落运行时全局，同 verify.ts） */
	sha256Hex?: (data: Uint8Array) => string
	/** Ed25519 验签面（P2-3；缺省回落运行时全局 crypto.verifyEd25519，同 verify.ts；测试注入） */
	verifyEd25519?: (publicKey: string, msg: string, sigBase64: string) => boolean
	/** 第一方 bootstrap key 覆盖（P2-12 测试注入；缺省回落 bootstrap.ts 内置常量，发布时回填） */
	bootstrapKey?: { key_id: string, public_key: string } | null
	/** 迁移账本 head（缺省 null = 跳过禁降版判定，同 installer） */
	ledgerHead?: number | bigint | null
	/** 迁移账本 head 真源（P1-16 接线①：缺省读 oj journal 表 `_oj_migrations` max(version)，查询失败 → null 不猜） */
	ledgerHeadOf?: (name: string) => Promise<number | bigint | null>
	/** 当前时刻（epoch 秒；REG-CS2 索引时效判定基准，测试注入；缺省 Date.now） */
	now?: () => number
	/**
	 * 宿主 versions.json（C2-09 peerRuntime 比对真源，键 = 包名）。缺省读 `<sharedRoot>/versions.json`
	 * （ojm 宿主构建产物：与 manifests.yaml 同层，即 release 根，B-11 接线）；不可得 → undefined，
	 * manifest 声明 peerRuntime 即预检 fail-closed 拒装（C2-09 语义保持）。
	 */
	hostVersions?: Record<string, string>
	/** 本站点（registry）身份（REG-CS3 v2 防跨仓库重放）：安装验签时与 .sig.registry_id 比对 */
	registryId?: string
}

/**
 * 宿主 versions.json 布局推导（B-11）：与 manifests.yaml 同层（release 根 = `sharedRoot`），
 * 不是站点产物根——两处根在 `src/<name>/{api,web}` 布局下已分流（`dist/api` vs `dist/web`）。
 */
export function versionsJsonPathOf(releaseRoot: string): string {
	const trimmed = releaseRoot.replace(/\/+$/, "");
	return trimmed === "" ? "versions.json" : `${trimmed}/versions.json`;
}

/** 宿主 versions.json 解析（纯函数）：{packageName: version} 全字符串表；任何违约 → undefined（fail-closed 不猜） */
export function parseVersionsJson(text: string): Record<string, string> | undefined {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	}
	catch {
		return undefined;
	}
	if (!isObj(raw)) {
		return undefined;
	}
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(raw)) {
		if (typeof v !== "string") {
			return undefined;
		}
		out[k] = v;
	}
	return out;
}

/** hostVersions 注入缺省：显式注入优先，否则读 `<sharedRoot>/versions.json`；不可得 → undefined（C2-09 fail-closed） */
async function hostVersionsOf(env: MarketEnv): Promise<Record<string, string> | undefined> {
	if (env.hostVersions !== undefined) {
		return env.hostVersions;
	}
	try {
		return parseVersionsJson(new TextDecoder().decode(await fsFace().readFile(versionsJsonPathOf(env.sharedRoot))));
	}
	catch {
		return undefined;
	}
}

/**
 * oj serve release 布局生产缺省（P1-16 B3/B4；全字段可覆盖）。
 *
 * 两处根在 `src/<name>/{api,web}` 布局下分流（2026-10-22 起收进工程根 dist/），
 * 且都相对 fs jail 根（= config 文件所在目录）：
 *   release 根 `dist/api` —— 版本目录 / manifests.yaml / versions.json / migrations（后端产物）
 *   站点根   `dist/web`   —— modules/ + modules.json（前端产物，安装器 upsert 的落点）
 * 暂存 / 任务 / 状态 / 信任库 / db 仍在 jail 根下：它们是安装器私有面，不属任何产物根。
 *
 * configPath 仅用于「安装器回写 config」（anonymous_paths 接线）这一写操作。读部署常量
 * （registry_id / canonical_origin）已改为走 framework 注入的 `vars` 全局（config 文件名无关，
 * `oj serve -c config-release.yaml` 任意命名都能读到），不再依赖此处硬编码路径——这是修
 * marketEnv 硬编码 configPath 的本质：读面与文件名解耦，写面仍受限于 framework 未向模块
 * 暴露「真实加载的 config 路径」（oj 只读，本仓不能改；见下方 fallback 注释）。
 */
export function marketEnv(): MarketEnv {
	return {
		sharedRoot: "dist/api",
		staging: "modules/.staging",
		taskDir: "modules/.install-tasks",
		statePath: "modules/.solutions/state.yaml",
		trustPath: ".solutions/trusted-keys.yaml",
		cdnDir: "cdn",
		dbPath: "db.sqlite",
		siteModulesDir: "dist/web/modules",
		modulesJsonPath: "dist/web/modules.json",
		apiPrefix: "/api",
		// fallback：installer 回写 config 用。framework 未向模块暴露真实加载的 config 路径，
		// 故这里仍钉死默认名；站点用 `oj serve -c <任意名>` 时写面会落到错误文件（已知限制，
		// 读面已用 vars 全局规避）。要彻底修写面需 framework 在模块运行时注入 config_path。
		configPath: "config.yaml",
		ledgerHeadOf: journalHeadOf,
	};
}

/**
 * canonical origin 惰性解析（REG-CS6）：env.canonicalOrigin 若已由测试/部署注入则直接用，
 * 否则读 `vars.canonical_origin`（优先 config 文件名无关的 vars 全局，回落旧 readCanonicalOrigin
 * 依赖 configPath）。解析失败/缺省 → undefined（withSiteOrigin = 不补全、相对 URL 原样透传，
 * fail-closed 不回落请求头）。
 */
async function resolveCanonicalOrigin(env: MarketEnv): Promise<string | undefined> {
	if (env.canonicalOrigin !== undefined) {
		return env.canonicalOrigin;
	}
	// 优先 config 文件名无关的 vars 全局（oj 按真实加载的配置文件注入 vars: 段，
	// `oj serve -c config-release.yaml` 之类任意命名也能读到）；回落旧 readCanonicalOrigin。
	const fromVars = (globalThis as { vars?: { get?: (k: string) => string | null } }).vars?.get?.("canonical_origin") ?? null;
	if (fromVars !== null) {
		return fromVars;
	}
	if (!env.configPath) {
		return undefined;
	}
	return (await readCanonicalOrigin(env.configPath)) ?? undefined;
}

async function fetchOf(env: MarketEnv): Promise<FetchInitFace> {
	// 相对基址（feature：/cdn = 本站点自供）按配置的 canonical origin 补全同源绝对 URL；绝对 http(s) 直通。
	// REG-CS6：绝不读请求头 Host/x-forwarded-proto——伪造 Host 不能牵引出站。无 canonical origin 则不补全
	// （相对 URL 原样透传，由下层 fetch 判不可用），fail-closed 而非回落请求头。
	const co = await resolveCanonicalOrigin(env);
	return withSiteOrigin(env.fetch ?? (globalThis as { fetch?: FetchInitFace }).fetch as FetchInitFace, co);
}

/**
 * REG-CS6：安装需 canonical origin——① 相对市场基址（`market_cdn_url=/cdn` 本站点自供）要补全为
 * 同源绝对 URL；② 冒烟探针 URL 恒为站点相对路径（`/api/<模块>/<路由>`，isolate fetch 无同源 base，
 * 相对恒 TypeError）。缺失/非法即明确报错并指向具体设置项（config.yaml `vars.canonical_origin`），
 * 绝不回落请求头 Host（伪造 Host 会牵引出站）。
 */
async function requireCanonicalOrigin(env: MarketEnv): Promise<string> {
	const co = await resolveCanonicalOrigin(env);
	if (co === undefined || siteOrigin(co) === null) {
		fail(503, "安装需要站点 canonical origin（相对市场基址「/cdn」自供需补全为同源绝对 URL，且冒烟探针 URL 恒为站点相对路径）：请在 config.yaml 配置 vars.canonical_origin（站点真实对外地址，如 https://your-site.example.com）。REG-CS6 不读请求头 Host（防伪造 Host 牵引出站），缺失即拒而非回落请求头");
	}
	return co;
}

function reloadOf(env: MarketEnv): ReloadFace {
	const g = globalThis as { server?: { reloadConfig: ReloadFace["reloadConfig"] } };
	// env 显式注入优先；其次平台 server.reloadConfig（生产 oj 提供，oj 0.1.123+ 支持 force 透传）；
	// 均缺失（dev/test 无 server）回落 no-op——等价于「不 reload」，保持卸载旧语义（reload 实际掉
	// 挂载依赖 US-1 上游 manifests 摘要驱动，未到位前回落 no-op 不阻断卸载主流程）；force 透传给宿主。
	if (env.reload !== undefined)
		return env.reload;
	if (g.server?.reloadConfig !== undefined)
		return { reloadConfig: (force?: boolean) => g.server!.reloadConfig(force) };
	return { reloadConfig: async () => ({ unchanged: true, applied: [], restart_pending: [] }) };
}

function sha384Of(env: MarketEnv): (data: Uint8Array) => string {
	// oj isolate 无 sha384 原语（0.1.78 实测）→ 纯 JS 过渡实现兜底；isolate 原语落地后可换回
	return env.sha384B64 ?? sha384B64;
}

/**
 * 宿主能力集（P0 §3.9 / §2.3）：从 ojInfo().build.capabilities 读取（v0.1.122 增量能力位闭集：
 * reload.assemble_modules / reload.anon_per_reload / reload.cron_survives）。注入安装上下文后，
 * preflight 据 manifest.requiresCapabilities 做写锁前门禁——宿主缺能力即 fail-closed（零痕迹）。
 * ojInfo 不可用时回落空数组（等同未上报 → 若模板声明了 requiresCapabilities 则拒装）。
 */
function capabilitiesOf(): string[] {
	try {
		const info = (globalThis as { ojInfo?: () => any }).ojInfo?.();
		const caps = info?.build?.capabilities;
		return Array.isArray(caps) ? caps : [];
	}
	catch {
		return [];
	}
}

/** CDN 基址：注入面优先，缺省读设置表（值/缺省值俱空 = 未配置；表异常视同未配置，消费端给可读错误） */
async function cdnBaseOf(env: MarketEnv): Promise<string | null> {
	if (env.cdnBase) {
		const injected = String(await env.cdnBase() ?? "").trim();
		return injected === "" ? null : injected.replace(/\/+$/, "");
	}
	try {
		const rows = await db.table("sys_setting").select(["value", "default_value"]).where({ field: "key", op: "eq", value: "framework.market_cdn_url" }).all() as Array<Record<string, unknown>>;
		const v = String(rows[0]?.value ?? rows[0]?.default_value ?? "").trim().replace(/\/+$/, "");
		return v === "" ? null : v;
	}
	catch {
		return null;
	}
}

/** 索引签名算法标识（与 ojm publish 同源：Ed25519；C2-35） */
async function operatorOf(): Promise<string | null> {
	const uid = (http as { user?: { id?: unknown } }).user?.id;
	if (uid == null) {
		return null;
	}
	try {
		const u = await db.table("users").select(["username"]).where({ field: "id", op: "eq", value: uid }).all() as Array<{ username: string }>;
		return u[0]?.username ?? null;
	}
	catch {
		return null;
	}
}

/** 当前登录用户 id（JWT sub 为数字字符串；无登录态/非法 id → null） */
function currentUserId(): number | null {
	const uid = (http as { user?: { id?: unknown } }).user?.id;
	if (uid === undefined || uid === null || uid === "")
		return null;
	const n = Number(uid);
	return Number.isInteger(n) && n > 0 ? n : null;
}

/** 公钥归一（hex 大小写/空白不敏感；只用于比对，不改写落库值） */
function normPublicKey(value: unknown): string {
	return String(value ?? "").trim().toLowerCase();
}

/**
 * 我绑定的 key（key_id → public_key）。
 *
 * 判权必须比公钥，不能只比 key_id 标签：key_id 是 `<publisher>.<id>` 的自报命名空间，
 * canonical 验签只证明「持有一把私钥」，不证明「持有该 key_id 的发布私钥」。只比标签
 * 会让任何登录用户自造密钥对、签同一串 canonical 后抢注他人 key_id（见 owner-key POST）。
 * 站点权威的「key_id ↔ 公钥」来源是 market_release.sig_public_key。
 */
async function ownedKeysOf(userId: number): Promise<Map<string, string>> {
	try {
		const rows = await db.table("market_owner_key").select(["key_id", "public_key"]).where({ field: "user_id", op: "eq", value: userId }).all() as Array<{ key_id: unknown, public_key: unknown }>;
		return new Map(rows.map(r => [String(r.key_id), normPublicKey(r.public_key)]));
	}
	catch {
		return new Map();
	}
}

/** 该 key_id 已发布版本的权威公钥集合（market_release.sig_public_key；表不可达 → 空 = 未发布，允许预绑定） */
async function publishedPublicKeysOf(keyId: string): Promise<string[]> {
	try {
		const rows = await db.table("market_release").select(["sig_public_key"]).where({ field: "key_id", op: "eq", value: keyId }).all() as Array<{ sig_public_key: unknown }>;
		return [...new Set(rows.map(r => normPublicKey(r.sig_public_key)).filter(pk => pk !== ""))];
	}
	catch {
		return [];
	}
}

/**
 * 方案归属判定（计划 20261122-1155）：该 product 发布行的 key_id ∈ 我的绑定，
 * **且**绑定公钥与该行 sig_public_key 一致——防止只凭自报 key_id 标签抢归属。
 * 预绑定（尚无发布行）自然判 false，待发布后按公钥比对即生效，无需改绑定。
 */
async function ownsSolution(userId: number, name: string): Promise<boolean> {
	const owned = await ownedKeysOf(userId);
	if (owned.size === 0)
		return false;
	const rows = await db.table("market_release").select(["key_id", "sig_public_key"]).where({ field: "product", op: "eq", value: name }).all() as Array<{ key_id: unknown, sig_public_key: unknown }>;
	return rows.some((r) => {
		const publisher = normPublicKey(r.sig_public_key);
		return r.key_id != null && publisher !== "" && owned.get(String(r.key_id)) === publisher;
	});
}

/**
 * 装/卸判权：superadmin / publisher 恒过；否则该方案归属者过（目录任一行
 * 发布 key 绑定属于当前用户）。file 源安装无目录行 → 无归属 → 普通用户 403（有意设计）。
 */
async function assertSolutionOperator(name: string): Promise<void> {
	const { roles } = await currentAccess();
	if (roles.includes("superadmin") || roles.includes("publisher"))
		return;
	// 无 name 无从判归属：非授权角色一律 403（不泄露参数形状——拒权先于取参，R9 旧口径保持）
	if (name === "")
		fail(403, "forbidden");
	const uid = currentUserId();
	if (uid !== null && await ownsSolution(uid, name))
		return;
	fail(403, `「${name}」的安装/卸载仅限方案归属者或 superadmin / publisher（归属 key 绑定：ojm market bind-key）`);
}

/** 市场发布/信任审核/启停判权：superadmin 或 publisher（不含仅绑定 key 的归属者） */
async function assertPublisherOrAdmin(): Promise<void> {
	const { roles } = await currentAccess();
	if (!roles.includes("superadmin") && !roles.includes("publisher"))
		fail(403, "forbidden");
}

/**
 * 对账批查（2026-11-10）：2 条批查取代 reconcile 的 2N 条逐模块查询（N=锁内模块数；
 * 市场页每次刷新都跑对账，原形态每刷新 2N 次往返随 N 线性涨）。批查失败 → null →
 * 回调恒 null，与原逐条 catch 的「不猜」降级同口径。分组结果经 allRows 分批取全（避免 default_limit 截断）。
 */
async function journalHeads(): Promise<Map<string, number> | null> {
	try {
		const rows = await allRows(() => db.table("_oj_migrations").select([{ fn: "max", field: "version", as: "head" }, "module"]).groupBy(["module"]).orderBy([{ field: "module" }])) as Array<{ module: string, head: unknown }>;
		return new Map(rows.map(r => [r.module, Number(r.head)]));
	}
	catch {
		return null;
	}
}

async function routeEnabledMap(): Promise<Map<string, unknown> | null> {
	try {
		const rows = await allRows(() => db.table("sys_solution_route").select(["module", "enabled"]).where({ field: "deprecated", op: "eq", value: 0 })) as Array<{ module: string, enabled: unknown }>;
		const m = new Map<string, unknown>();
		for (const r of rows) {
			if (!m.has(r.module))
				m.set(r.module, r.enabled); // 同模块多行取首行，与原 LIMIT 1 无 ORDER BY 同语义
		}
		return m;
	}
	catch {
		return null;
	}
}

/**
 * 对账入口（P1-10 接线③，市场页刷新即对账时点）：锁 ↔ 账本 head 自愈 + enabled 不一致自动修复。
 * 账本 head 缺省 = journal 批查真源（journalHeads，env.ledgerHeadOf 注入时保持注入语义不批查），
 * floor = 安装任务记录 appliedSeq（latestAppliedSeqOf）。
 * 自愈失败静默降级不阻断市场页（禁 console——release isolate console 抛 BadResource 会把
 * 市场页打 500，Finding A；index 可用性优先，下次刷新重试）。
 */
async function reconcileOf(env: MarketEnv): Promise<void> {
	try {
		// 崩溃窗自愈（Phase 3 catch-up）：DB 已提交但物化未跑的滞后文件，在市场页对账时点重算收敛。
		// 先于 reconcile——repair 的 stale 检测读同一 cache，先收敛则 reconcile 报「已对齐」。
		// 独立 try/catch：catch-up 是增强面，失败绝不阻断下方对账主流程（best-effort 口径）。
		try {
			await catchUpSiteModules({
				modulesJsonPath: env.modulesJsonPath,
				sharedRoot: env.sharedRoot,
				state: await createStateStore(env.statePath),
				actor: "catch-up",
			});
		}
		catch {
			// 静默：下次刷新重试
		}
		// marketEnv() 缺省注入 journalHeadOf 本体，故「缺省」形态须按身份判，否则生产恒走逐条
		const heads = env.ledgerHeadOf === undefined || env.ledgerHeadOf === journalHeadOf ? await journalHeads() : null;
		const routes = await routeEnabledMap();
		await reconcile({
			lockPath: `${env.sharedRoot}/manifests.yaml`,
			sharedRoot: env.sharedRoot,
			taskDir: env.taskDir,
			modulesJsonPath: env.modulesJsonPath,
			state: await createStateStore(env.statePath),
			ledgerHeadOf: env.ledgerHeadOf !== undefined && env.ledgerHeadOf !== journalHeadOf
				? env.ledgerHeadOf
				: heads === null
					? async () => null
					: async name => heads.has(name) ? heads.get(name)! : null,
			headFloorOf: (name, version) => latestAppliedSeqOf(env.taskDir, name, version),
			routeEnabledOf: routes === null
				? async () => null
				: async name => routes.has(name) ? Number(routes.get(name)) === 1 : null,
			trustPath: env.trustPath,
		});
	}
	catch {
		// 降级静默：对账自愈可重入（下次刷新重试），失败不外溢
	}
}

interface ResolvedBundle {
	version: string
	archiveUrl: string
	manifest: unknown
}

/**
 * DB 目录解析（v4 §四：安装解析改走 market_release 表——签名索引机制退役，目录行即 Form B
 * 条目真源；安装器不拼 URL，市场侧职责同纪律）。latest = 未 yanked 的 semver max（API 计算，
 * 非存储列）；精确版本被 yank → 409 人话（REG-CS4 语义保留）；archive 由服务端组表正名
 * （formBEntryOf 逐字 <name>-<version>.tgz，P2-11 投毒加固语义随服务端构造自然成立）。
 * 分发包 URL = CDN 基址 + file（包字节仍静态拉，不变）。
 */
async function resolveFromDb(base: string, name: string, reqVersion: string | null): Promise<ResolvedBundle> {
	const rows = await allRows(() => db.table("market_release")
		.select(["product", "version", "key_id", "sha256", "size", "yanked", "sig_alg", "sig_value", "sig_public_key", "sig_registry_id", "manifest"])
		.where({ field: "product", op: "eq", value: name })) as Array<Record<string, unknown>>;
	if (rows.length === 0)
		fail(404, `市场目录中无方案「${name}」——若为存量分发包，请站点 superadmin 先执行目录回填（扫描 cdn/ 存量补录 market_release）后再安装`);
	const live = rows.filter(r => Number(r.yanked) !== 1).map(r => String(r.version)).sort(compareVersions);
	const version = reqVersion ?? (live.length === 0 ? null : live[live.length - 1]!);
	if (version === null)
		fail(409, `方案「${name}」的全部版本均已被发布方下线，无法安装；已安装实例不受影响。如需继续请联系发布方`);
	const row = rows.find(r => String(r.version) === version);
	if (row === undefined)
		fail(404, `市场目录中无方案「${name}」版本「${version}」——可用版本：${live.join("、") || "（无）"}`);
	if (reqVersion !== null && Number(row.yanked) === 1)
		fail(409, `方案「${name}」版本「${version}」已被发布方下线（yank），无法安装；已安装实例不受影响。如需继续请联系发布方或改用其他版本`);
	const entry = formBEntryOf(name, row);
	const archive = isObj(entry.archive) ? entry.archive : {};
	const file = typeof archive.file === "string" ? archive.file : `${name}-${version}.tgz`;
	return { version, archiveUrl: `${base}/${file}`, manifest: entry };
}

/** 上传载荷字节（upload/api.ts 先例双路径：小文件字节在手，大文件已流式落 blob 须走 blob.get） */
async function uploadBytes(): Promise<Uint8Array | null> {
	return uploadFileBytesAt(0);
}

/**
 * detached 侧车 `.sig` 上传字节（P2-3，契约 §2.11；file 源签名载体——Form A 禁带 signature 的
 * 自引用悖论 B-2 由侧车消解，与 Form B 同源同语义）。files[1] 缺省 = 未随包上传签名 →
 * verify 段 sig_missing（G4 硬 fail-closed，无逃生门）。JSON 形态校验留 verify 段六码分流，
 * 此处只保「是 JSON 对象」——非 JSON 即上传错误（人话 400，不进安装器）。
 */
async function uploadSig(): Promise<Record<string, unknown> | null> {
	if (!Array.isArray((http as { files?: unknown[] }).files) || (http as { files: unknown[] }).files.length < 2)
		return null;
	const bytes = (await uploadFileBytesAt(1))!;
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(bytes));
	}
	catch (e) {
		return fail(400, `签名侧车文件不是合法 JSON（${String(e)}）——.sig 应为 {alg,key_id,public_key,value,canon} 对象`);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
		fail(400, "签名侧车文件必须是 JSON 对象（{alg,key_id,public_key,value,canon}）");
	return parsed as Record<string, unknown>;
}

/**
 * 取消安装文件握手（P3-12 端点接线，U5/P3-8 备案①落地）：oj isolate 按请求隔离，内存信号
 * 不共享——改走任务目录下标记文件 `${taskDir}/.cancel-<name>`（跨 isolate 唯一共享面 = FS）。
 * install/cancel 端点写标记（superadmin，R17 同名互斥保证按名寻址无歧义）；runInstall 的
 * cancel 闭包每次探测时若旗标未置位即发起一次异步读标记（fire-and-forget，读到位翻转旗标，
 * 下一次探测生效）——无定时器、无后台循环、无每块同步 IO。installBody 终态后清标记。
 */
function cancelMarkerPath(taskDir: string, name: string): string {
	return `${taskDir}/.cancel-${name}`;
}

/** POST install 主体：门禁后组装 InstallRequest 交 runInstall（端点不重复编排），返回任务 id 供轮询 */
async function installBody(env: MarketEnv): Promise<{ task_id: string }> {
	const body = isObj(http.body) ? http.body : {};
	const source = body.source;
	if (source !== "cdn" && source !== "file")
		fail(400, `source 必须是 "cdn" | "file"，实为「${String(source)}」`);
	const name = String(body.name ?? "").trim();
	if (name === "")
		fail(400, "name is required");
	const reqVersion = body.version == null || body.version === "" ? null : String(body.version);
	// force 透传（oj 0.1.123+ reloadConfig(force)）：body.force 或 query.force=1 任一为真即强制重装配
	const force = body.force === true || String((http as { query?: Record<string, unknown> }).query?.force ?? "") === "1";

	let manifest: unknown;
	let version: string;
	let archiveUrl: string;
	let fetch: FetchInitFace;
	if (source === "file") {
		const bytes = await uploadBytes();
		if (bytes === null)
			fail(400, "source=file 须随 multipart 上传分发包（http.files）");
		// Form A 补摘要 + 正名 + 侧车注入：local-archive.ts 共享管线（bundle 收敛同用；
		// C2-29/P2-11/P2-3 口径注释全在该处，此处不重复）
		const sig = await uploadSig();
		const local = await localArchiveManifestOf({ stagingDir: env.staging, exec: execOf(env), sha256Hex: sha256Of(env) }, { name, reqVersion, bytes, sig });
		manifest = local.manifest;
		version = local.version;
		archiveUrl = `${env.staging}/upload.tgz`;
		fetch = async () => ({ ok: true, status: 200, arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer });
	}
	else {
		const base = await cdnBaseOf(env);
		if (base === null)
			fail(503, "未配置市场地址（framework.market_cdn_url）——市场安装不可用，请先在系统设置配置 CDN 基址");
		// REG-CS6：安装全程（相对基址补全 + 冒烟探针）都需 canonical origin；缺失/非法即明确报错
		await requireCanonicalOrigin(env);
		const r = await resolveFromDb(base, name, reqVersion);
		manifest = r.manifest;
		version = r.version;
		archiveUrl = r.archiveUrl;
		fetch = await fetchOf(env);
	}
	// 第一方 bootstrap key 播种（P2-12，G3 双轨第一轨）：runInstall 之前——market 首装免 TOFU。
	// key 未回填（null）或信任库已初始化 → no-op（不与运维吊销对抗）
	await seedBootstrapKey(env.trustPath, env.bootstrapKey !== undefined ? env.bootstrapKey : BOOTSTRAP_KEY);
	// U5 取消安装文件握手（P3-12）：清残留标记 → cancel 闭包「未置位则发一次异步读标记，
	// 读到位翻转旗标」（isolate 无定时器/无共享内存，FS 是唯一跨请求通道）
	const markerPath = cancelMarkerPath(env.taskDir, name);
	try {
		await fsFace().remove(markerPath, { force: true });
	}
	catch {}
	let cancelled = false;
	try {
		const task = await runInstall({
			manifest,
			name,
			version,
			operator: (await operatorOf()) ?? undefined,
			state: await createStateStore(env.statePath),
			archiveUrl,
			sharedRoot: env.sharedRoot,
			staging: env.staging,
			taskDir: env.taskDir,
			dbPath: env.dbPath,
			siteModulesDir: env.siteModulesDir,
			modulesJsonPath: env.modulesJsonPath,
			apiPrefix: env.apiPrefix,
			// 复用运行服务同一份 config（如 config-release.yaml / MySQL）：经 _system/health 解析真实加载路径，
			// 回落 env.configPath（默认 config.yaml）；规避 oj migrate 自动发现回退 config.yaml 造成库不一致。
			configPath: (await resolveDeploymentConfigPath(env.apiPrefix)) ?? env.configPath,
			fetch,
			exec: execOf(env),
			reload: reloadOf(env),
			sha384B64: sha384Of(env),
			sha256Hex: env.sha256Hex,
			verifyEd25519: env.verifyEd25519,
			ledgerHead: env.ledgerHeadOf ? await env.ledgerHeadOf(name) : (env.ledgerHead ?? null),
			hostVersions: await hostVersionsOf(env),
			// 宿主平台编排面 API 版本（C2-11 peerPlatform 比对真源；与 meta 端点 apiVersion、_platform/manifest.yaml 版本同源，手工同步）
			hostApiVersion: API_VERSION,
			// 宿主能力集（P0 §3.9）：ojInfo().build.capabilities，preflight 的 requiresCapabilities 门禁据此生效
			capabilities: capabilitiesOf(),
			trustPath: env.trustPath,
			force,
			registryId: env.registryId,
			cancel: () => {
				if (!cancelled) {
					void fsFace().readFile(markerPath).then(() => {
						cancelled = true;
					}).catch(() => {});
				}
				return cancelled;
			},
		});
		return { task_id: task.id };
	}
	finally {
		cancelled = true;
		try {
			await fsFace().remove(markerPath, { force: true });
		}
		catch {}
	}
}

/**
 * 随站 bundle 收敛执行（Phase B T3b）：读 cdn/bundles.json 意图标记，按上拉不下拉
 * 规则对齐第一方包（纯编排在 _platform bundle-converge.ts）。本地归档安装与
 * installBody 同纪律（Form A 补摘要共享管线 + runInstall 组装）；失败一律吞咽——
 * 收敛是增强面，永不阻断消费端（方案 §5「失败降级不阻断」）。
 */
async function runBundleConverge(env: MarketEnv): Promise<void> {
	try {
		const cdnDir = env.cdnDir ?? "cdn";
		const r = await convergeBundledSolutions({
			markerPath: `${cdnDir}/bundles.json`,
			cdnDir,
			statePath: env.statePath,
			installLocal: (entry, archive) => installBundledArchive(env, entry, archive),
			// 失败冷却（终审 Important-2）：持久失败（如 BOOTSTRAP_KEY 未回填期的 needs_trust、
			// 包被篡改）不在每次 index 请求全量重装——10 分钟窗内跳过，窗外自愈重试
			cooldownPath: `${env.taskDir}/.bundle-converge-cooldown.json`,
		});
		// 失败观测（终审 Important-2）：冷却窗内每请求重试一次记一条审计，超窗后安静——
		// 连续失败有痕可查，不刷爆 market_history
		for (const failed of r.failed) {
			const m = failed.match(/^([a-z][a-z0-9-]{0,63})@([^（]+)（/);
			if (m)
				await recordHistory({ solution: m[1]!, version: m[2]!, action: "install", status: "failed", operator: "bundle-converge", message: `随站 bundle 收敛失败（10 分钟后自愈重试）：${failed}` });
		}
	}
	catch {
		// marker 损坏/状态不可读等静默——下次对账再试
	}
}

/** 本地归档安装：manifest 补全 → bootstrap 播种 → runInstall（operator=机器身份留痕） */
async function installBundledArchive(env: MarketEnv, entry: BundledEntry, archive: { bytes: Uint8Array, sig: unknown | null }): Promise<void> {
	const { manifest, version } = await localArchiveManifestOf(
		{ stagingDir: env.staging, exec: execOf(env), sha256Hex: sha256Of(env) },
		{ name: entry.name, reqVersion: entry.version, bytes: archive.bytes, sig: archive.sig },
	);
	await seedBootstrapKey(env.trustPath, env.bootstrapKey !== undefined ? env.bootstrapKey : BOOTSTRAP_KEY);
	const bytes = archive.bytes;
	await runInstall({
		manifest,
		name: entry.name,
		version,
		operator: "bundle-converge",
		state: await createStateStore(env.statePath),
		archiveUrl: `${env.staging}/bundle-${entry.name}.tgz`,
		sharedRoot: env.sharedRoot,
		staging: env.staging,
		taskDir: env.taskDir,
		dbPath: env.dbPath,
		siteModulesDir: env.siteModulesDir,
		modulesJsonPath: env.modulesJsonPath,
		apiPrefix: env.apiPrefix,
		// 复用运行服务同一份 config（见 POST install 同逻辑）
		configPath: (await resolveDeploymentConfigPath(env.apiPrefix)) ?? env.configPath,
		fetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer }),
		exec: execOf(env),
		reload: reloadOf(env),
		sha384B64: sha384Of(env),
		sha256Hex: env.sha256Hex,
		verifyEd25519: env.verifyEd25519,
		ledgerHead: env.ledgerHeadOf ? await env.ledgerHeadOf(entry.name) : (env.ledgerHead ?? null),
		hostVersions: await hostVersionsOf(env),
		hostApiVersion: API_VERSION,
		capabilities: capabilitiesOf(),
		trustPath: env.trustPath,
		force: false,
		registryId: env.registryId,
	});
}

interface IndexRow {
	name: string
	latest: string | null
	installed: string | null
	enabled: boolean | null
	upgradable: boolean
	/** CDN 版本全集（P2-11）：回滚候选不止本站已装旧版；索引缺段/畸形 → [] 降级不炸 */
	available: string[]
	/** 最新版 changelog（C2-08，R27 卡片版本对比；分片条目缺 changelog → null） */
	changelog: unknown
	/** 最新版发布方（manifest author，C2-07；分片条目缺 author → null，自报字段） */
	publisher: string | null
	/** 最新版包级签名 key_id（Form B archive.signature.key_id，经 Ed25519 验签的发布身份；缺签名 → null） */
	publisher_key: string | null
	/** 归属标记（20261122-1155）：最新行发布 key 已绑定属于当前登录用户 → true（前端按行放开装/卸） */
	mine: boolean
	/** 最新版许可（manifest license，C2-07 SPDX 简化式；分片条目缺/非字符串 → null） */
	license: string | null
	/** 方案简介（manifest summary，C2-04 单行 1..200；分片条目缺/非字符串 → null） */
	summary: string | null
	/** 方案详细描述（manifest description，C2-05 ≤2000；分片条目缺/非字符串 → null） */
	description: string | null
	/** 本地安装的发布方 key 状态（P2-6 sidecar；未装 → null） */
	trust_state: "trusted" | "untrusted" | "absent" | null
	/** 本地安装记录的签名 key id（sidecar archive.key_id；未装/P1 时代条目 → null） */
	key_id: string | null
	/** 最近一次安装操作人（P2-11 裁决：operator 是历史动作语义，回落 market_history 行，不在卡片现算） */
	operator: string | null
}

/**
 * 一页产品的最近一次安装操作人（批量版，minor M6：一次 op:"in" 查询替代逐产品串行——
 * 倒序下每产品首行即最新；表不存在/查询失败 → 空 Map，观测面不阻断索引，全员 null）。
 */
async function lastInstallOperatorsOf(names: string[]): Promise<Map<string, string | null>> {
	const map = new Map<string, string | null>();
	if (names.length === 0)
		return map;
	try {
		const rows = await allRows(() => db.table("market_history")
			.select(["solution", "operator"])
			.where({ field: "action", op: "eq", value: "install" })
			.where({ field: "solution", op: "in", value: names })
			.orderBy([{ field: "created_at", dir: "desc" }, { field: "rowid", dir: "desc" }])) as Array<{ solution: unknown, operator: unknown }>;
		for (const r of rows) {
			const name = String(r.solution);
			if (!map.has(name))
				map.set(name, typeof r.operator === "string" ? r.operator : null);
		}
	}
	catch {
		// 观测面失败不阻断索引（与单查版同口径）
	}
	return map;
}

/**
 * GET index 主体（v4 §四：DB 目录分页数据源）——market_release 行按 product 聚合 ⊕ 本地
 * sidecar state join（installed/enabled/trust_state/key_id 是站点本地语义，目录 API 不带）。
 * 行字段口径不变（展示字段不变，卡片 UI 加翻页）：latest = 未 yanked semver max（API 计算，
 * 非存储列）；changelog/publisher/summary/description/license 取 latest 版 manifest 列
 * （manifestSummaryOf JSON 解析，缺字段 → null）；publisher_key = latest 行 key_id（发布者
 * 身份单一真相）；available = 未 yanked 版本升序全集（回滚候选）。规模小 → 全量行 JS 聚合 +
 * 内存分页（catalog 同口径）；本地独有方案（DB 无行）殿后。对账即服务（P1-10 接线③）不变。
 */
async function indexBody(env: MarketEnv, q: Record<string, unknown>): Promise<{ list: IndexRow[], total: number, page: number, size: number }> {
	// 随站 bundle 收敛（Phase B T3b，「对账即服务」同源）：首装/升级 riding 首个 index 请求——
	// oj 启动段 ext_boot 有 2s 看门狗（oj-bin runtime.rs BOOT_TIMEOUT），安装全程不可在 boot
	// 内跑；此处幂等（已对齐即全 skip），失败吞咽不阻断索引（方案 §5 失败降级）
	await runBundleConverge(env);
	// 对账即服务（P1-10 接线③）：市场页刷新即对账时点——锁 ↔ 账本 head 自愈 + enabled 不一致
	// 自动修复先行（失败只记日志，不阻断索引），失败站点的市场页每次打开都在尝试自愈
	await reconcileOf(env);
	const { page, size, offset } = pageArgs({ page: q.page, size: q.size });
	const rows = await allRows(() => db.table("market_release")
		.select(["product", "version", "key_id", "yanked", "manifest", "sig_public_key"])) as Array<Record<string, unknown>>;
	const byProduct = new Map<string, Array<Record<string, unknown>>>();
	for (const r of rows) {
		const product = String(r.product);
		const list = byProduct.get(product) ?? [];
		list.push(r);
		byProduct.set(product, list);
	}
	const local = (await createStateStore(env.statePath)).read().solutions;
	// 归属标记（计划 20261122-1155）：我绑定的 key 一次批取（key_id → 公钥）；行级 mine
	// 除 key_id 相同外还须公钥与该行 sig_public_key 一致——与 ownsSolution 同口径，否则
	// 前端会为抢注了 key_id 标签的人放开装/卸按钮（无登录态 → 全 false）。
	const uid = currentUserId();
	const ownedKeys = uid === null ? new Map<string, string>() : await ownedKeysOf(uid);
	// 本地独有（DB 无行）也列出：目录表空 ≠ 本地没装（回填前旧世界）
	for (const name of Object.keys(local)) {
		if (!byProduct.has(name))
			byProduct.set(name, []);
	}
	const names = [...byProduct.keys()].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
	const total = names.length;
	// operator 批量预取（一次 in 查询；缺产品 → null，与逐行单查口径一致）
	const operators = await lastInstallOperatorsOf(names.slice(offset, offset + size));
	const list: IndexRow[] = [];
	for (const name of names.slice(offset, offset + size)) {
		const vers = byProduct.get(name)!;
		const side = local[name];
		const live = vers.filter(r => Number(r.yanked) !== 1).map(r => String(r.version)).sort(compareVersions);
		const latest = live.length === 0 ? null : live[live.length - 1]!;
		const latestRow = latest === null ? undefined : vers.find(r => String(r.version) === latest);
		const installedRow = side === undefined ? undefined : vers.find(r => String(r.version) === side.version);
		const m = manifestSummaryOf(latestRow) ?? manifestSummaryOf(installedRow);
		list.push({
			name,
			latest,
			installed: side?.version ?? null,
			enabled: side?.enabled ?? null,
			upgradable: latest !== null && side !== undefined && compareVersions(side.version, latest) < 0,
			available: live,
			changelog: m?.changelog ?? null,
			publisher: typeof m?.author === "string" ? m.author : null,
			publisher_key: latestRow?.key_id != null ? String(latestRow.key_id) : null,
			mine: (() => {
				if (latestRow?.key_id == null)
					return false;
				const publisher = normPublicKey(latestRow.sig_public_key);
				return publisher !== "" && ownedKeys.get(String(latestRow.key_id)) === publisher;
			})(),
			license: typeof m?.license === "string" ? m.license : null,
			summary: typeof m?.summary === "string" ? m.summary : null,
			description: typeof m?.description === "string" ? m.description : null,
			trust_state: side?.trust_state ?? null,
			key_id: side?.archive?.key_id ?? null,
			operator: operators.get(name) ?? null,
		});
	}
	return { list, total, page, size };
}

/** 发布历史行（market_release 上传写入行；v4 §四：数据源换 DB 直读，索引 syncReleases 退役） */
interface ReleaseRow {
	id: number
	product: string
	version: string
	key_id: string | null
	sha256: string | null
	size: number | null
	published_at: number
	/** 时间来源：file = 回填扫描读 tgz mtime；upload = 上传端点接收时刻（DB 目录化后唯一真源口径） */
	published_at_source: "file" | "upload"
	yanked: number
}

// ── v4 §三：目录 JSON API（匿名可读，DB 直读合成单协议 shape）────────────────────────────
// 市场目录真源 = market_release 表（上传端点直写）；catalog 清单聚合 + detail 单包详情
// 喂同一 Form B 条目 shape（与历史 shards 条目同构），远端市场走 HTTP、本站直读 DB——
// 「单协议」指 shape 统一，非传输统一。Cache-Control: no-store（防中间代理缓存陈旧目录）。
// 错误文案卫生：匿名读端点的 message 不得含路径/SQL/内部拓扑。

/**
 * 组表 Form B 版本条目：manifest 列（上传端点抽取物）为底，archive 由服务端组表——
 *  存量 manifest 内嵌 archive.file 不可信（防旧行/直写行夹带路径穿越），逐字正名
 *  <name>-<version>.tgz（P2-11 索引投毒加固同源）；签名 key_id 以行 key_id 为准
 *  （发布者身份单一真相；加密学校验在 install verify 段用 public_key + canonical）。
 */
function formBEntryOf(product: string, row: Record<string, unknown>): Record<string, unknown> {
	const file = `${product}-${String(row.version)}.tgz`;
	let stored: Record<string, unknown> | null = null;
	if (typeof row.manifest === "string" && row.manifest !== "") {
		try {
			const parsed: unknown = JSON.parse(row.manifest);
			if (isObj(parsed))
				stored = parsed;
		}
		catch {
			stored = null; // 坏行不猜：回退最小形态（观测面降级，不整页 500）
		}
	}
	const base: Record<string, unknown> = stored ?? { name: product, version: String(row.version) };
	// archive 服务端组表（base 底展开后整体覆盖）：存量 manifest 内嵌 archive.file 是包作者
	// 自报字段不可信（可能 stale/穿越形态）——file 逐字正名 <name>-<version>.tgz（构造即校验，
	// P2-11 索引投毒加固的组表处承继）；sha256/size/签名取行列（上传端点服务端重算值）。
	const archive: Record<string, unknown> = { file };
	if (typeof row.sha256 === "string")
		archive.sha256 = row.sha256;
	if (typeof row.size === "number")
		archive.size = row.size;
	if (typeof row.sig_alg === "string" && row.sig_alg !== "")
		archive.signature = { alg: row.sig_alg, key_id: row.key_id, public_key: row.sig_public_key, value: row.sig_value, canon: "v2", registry_id: typeof row.sig_registry_id === "string" ? row.sig_registry_id : "" };
	return { ...base, name: product, version: String(row.version), yanked: Number(row.yanked) === 1, archive };
}

/** market_release 行 → manifest 摘要对象（catalog 展示字段源；NULL/坏行 → null 降级） */
function manifestSummaryOf(row: Record<string, unknown> | undefined): Record<string, unknown> | null {
	if (row === undefined)
		return null;
	if (typeof row.manifest !== "string" || row.manifest === "")
		return null;
	try {
		const parsed: unknown = JSON.parse(row.manifest);
		return isObj(parsed) ? parsed : null;
	}
	catch {
		return null;
	}
}

/**
 * GET /market/catalog 主体：全量行内存聚合（规模小，真分页留待规模信号）+ 内存分页。
 * 清单不含 yanked 行（全 yanked 的 product 整项消失）；latest = 未 yanked 的 semver max
 * （API 计算，非存储列——index_latest_regressed 守卫随索引退役自然消失）；排序键钉死
 * published_at desc, product asc（产品级 published_at 取其版本最大值 = 最近发布时刻；
 * 键唯一确定性 ⇒ 翻页不重复不丢条目）；page/size 复用 pageArgs（非法收敛、size 钳 200、
 * 默认 20）。响应 PageResult 惯例的 page/size 回显 + truncated 截断标记，items 为协议字段名。
 */
async function catalogBody(env: Pick<MarketEnv, "registryId" | "configPath">, q: Record<string, unknown>): Promise<Record<string, unknown>> {
	const { page, size, offset } = pageArgs({ page: q.page, size: q.size });
	const rows = await allRows(() => db.table("market_release")
		.select(["product", "version", "key_id", "published_at", "yanked", "manifest"])) as Array<Record<string, unknown>>;
	// 聚合：product → 未 yanked 行组（清单不含 yanked 行）
	const byProduct = new Map<string, Array<Record<string, unknown>>>();
	for (const r of rows) {
		if (Number(r.yanked) === 1)
			continue;
		const list = byProduct.get(String(r.product)) ?? [];
		list.push(r);
		byProduct.set(String(r.product), list);
	}
	const items = [...byProduct.entries()].map(([product, list]) => {
		const bySemver = [...list].sort((a, b) => compareVersions(String(a.version), String(b.version)));
		const latestRow = bySemver[bySemver.length - 1]!;
		const summary = manifestSummaryOf(latestRow);
		return {
			product,
			latest: String(latestRow.version),
			publisher: typeof latestRow.key_id === "string" ? latestRow.key_id : null,
			versions_count: list.length,
			...(typeof summary?.summary === "string" ? { summary: summary.summary } : {}),
			_at: Math.max(...list.map(r => Number(r.published_at))),
		};
	});
	items.sort((a, b) => (b._at - a._at) || (a.product < b.product ? -1 : a.product > b.product ? 1 : 0));
	const total = items.length;
	const slice = items.slice(offset, offset + size).map(({ _at: _ignoredAt, ...item }) => {
		void _ignoredAt;
		return item;
	});
	(json as { header: (k: string, v: string) => void }).header("Cache-Control", "no-store");
	// registry_id（签名推送 canonical 首段 = 站点身份）随目录暴露——CLI 推送前发现面；
	// 解析口径与上传/yank 端点验面同源（注入优先，回落 config vars.registry_id）。
	// 优先 config 文件名无关的 vars 全局（oj 按真实加载配置文件注入），回落旧 readSiteVar。
	const registryId = env.registryId ?? await readDeploymentVar(env.configPath ?? "config.yaml", "registry_id");
	return { api_version: CATALOG_API_VERSION, registry_id: registryId, page, size, total, truncated: offset + slice.length < total, items: slice };
}

/**
 * GET /market/catalog/detail 主体：按 name 取全版本（详情**保留 yanked 条目**——安装侧
 * 「精确版本拒装 409 人话」依赖条目可见 + yanked 标记；清单摘除/详情保留分离保全两侧
 * 语义）。versions semver 降序；latest = 未 yanked semver max（全 yanked → null）；
 * ?version= 精确过滤（无匹配 → 空数组，200；404 只对未知 name）。
 */
async function detailBody(q: Record<string, unknown>): Promise<Record<string, unknown>> {
	const name = String(q.name ?? "").trim();
	if (name === "")
		fail(400, "name is required");
	const rows = await allRows(() => db.table("market_release")
		.select(["product", "version", "key_id", "sha256", "size", "yanked", "sig_alg", "sig_value", "sig_public_key", "sig_registry_id", "manifest"])
		.where({ field: "product", op: "eq", value: name })) as Array<Record<string, unknown>>;
	if (rows.length === 0)
		fail(404, `市场目录中无方案「${name}」`);
	const versionFilter = q.version == null || q.version === "" ? null : String(q.version);
	const versions = rows
		.filter(r => versionFilter === null || String(r.version) === versionFilter)
		.map(r => formBEntryOf(name, r))
		.sort((a, b) => compareVersions(String(b.version), String(a.version)));
	const live = versions.filter(v => v.yanked !== true).map(v => String(v.version)).sort(compareVersions);
	(json as { header: (k: string, v: string) => void }).header("Cache-Control", "no-store");
	return { product: name, latest: live.length === 0 ? null : live[live.length - 1]!, versions };
}

// ── v4 §三：yank 端点（签名下线/恢复，目录行级）───────────────────────────────────────────
// POST /market/yank：body { product, version, reason?, by?, restore? } + X-OJM 头签名。
// canonical `market-yank:<registry_id>:<product>:<version>`（无内容哈希——重放退化为幂等，
// 同上传端点推理）；授权 = key_id 须匹配行 key_id（发布者本人；不符 403，遗留 NULL 行
// 走 superadmin 管理通道）；版本不存在 404；重复 yank/unyank 幂等 200。yank 不动已装方案
// （G5 口径）——仅目录摘除 + 阻断新装/升级（安装解析的 yanked 精确版本拒装 409 人话，
// §四）。审计 by/reason 落 market_history（operator = key_id）。
const YANK_PRODUCT_RE = /^[a-z][a-z0-9-]{0,63}$/; // 与 cdn 上传白名单同源口径（C2-01）
const YANK_VERSION_RE = /^\d[0-9A-Z.+-]{0,63}$/i;

async function yankBody(env: MarketEnv): Promise<Record<string, unknown>> {
	const body = isObj(http.body) ? http.body : {};
	const product = String(body.product ?? "").trim();
	const version = String(body.version ?? "").trim();
	if (!YANK_PRODUCT_RE.test(product) || !YANK_VERSION_RE.test(version))
		fail(400, `product/version 非法：「${product}@${version}」——product ^[a-z][a-z0-9-]{0,63}$、版本数字开头`);
	const restore = body.restore === true;
	const reason = typeof body.reason === "string" ? body.reason.slice(0, 200) : "";
	const by = typeof body.by === "string" ? body.by.slice(0, 64) : "";
	// 鉴权（与上传端点共享验面：头 → 信任库 → 限速 → registry_id）+ canonical 验签
	const { keyId, publicKey, registryId, signature } = await authenticateSignedKey({ trustPath: env.trustPath, registryId: env.registryId, configPath: env.configPath, verifyEd25519: env.verifyEd25519 }, "market-yank");
	const canonical = `market-yank:${registryId}:${product}:${version}`;
	if (!verifyCanonicalSig({ verifyEd25519: env.verifyEd25519 }, publicKey, canonical, signature))
		fail(401, "yank 签名验签失败：canonical 不符（字节级重放防护由内容寻址承载，yank 重放退化为幂等）——已拒");
	const rows = await db.table("market_release")
		.select(["id", "key_id", "yanked"])
		.where({ field: "product", op: "eq", value: product })
		.where({ field: "version", op: "eq", value: version })
		.limit(1)
		.all() as Array<{ id: unknown, key_id: unknown, yanked: unknown }>;
	if (rows.length === 0)
		fail(404, `市场目录中无「${product}@${version}」——无法下线/恢复不存在的版本`);
	const row = rows[0]!;
	const auditMsg = `by=${by === "" ? keyId : by}${reason === "" ? "" : ` reason=${reason}`}`;
	// 20261225-1630：yank 与上传同口径——按 (key_id, public_key) 映射还原 user_id 后查产品维护人清单；
	// 不再按行 key_id 单一绑定（换人/多人维护后旧版本仍可由接手人下线）。
	const yankUid = await userIdOfSignedKey(keyId, publicKey);
	if (yankUid === null || !await isMaintainer(yankUid, product)) {
		await recordHistory({ solution: product, version, action: restore ? "unyank" : "yank", status: "failed", operator: keyId, message: `403 非产品维护人（行 key_id=${String(row.key_id)}）：${auditMsg}` });
		fail(403, `key「${keyId}」关联用户不在产品「${product}」的维护人清单中——仅维护人可下线/恢复，请联系 superadmin 加入`);
	}
	const target = restore ? 0 : 1;
	if (Number(row.yanked) === target)
		return { ok: true, product, version, yanked: target === 1, idempotent: true };
	await db.table("market_release").update({ yanked: target }).where({ field: "id", op: "eq", value: row.id }).run();
	await recordHistory({ solution: product, version, action: restore ? "unyank" : "yank", status: "success", operator: keyId, message: auditMsg });
	return { ok: true, product, version, yanked: target === 1 };
}

/** 四端点组（oj v0.1.64 嵌套组：组名 = 路径段）；全业务体经 respond 收口（status 语义不落 500） */
export function createMarketApi(env: MarketEnv) {
	return {
	// POST /api/oj-market/install —— 安装编排（superadmin 或方案归属者，R9 + 20261122-1155）。
	// 归属判定需要 name 先行：端点薄解析（400 守卫）→ 判权 → installBody 完整校验（重复解析无害）。
		"install": {
			async post() {
				await respond(async () => {
					const rawName = String((isObj(http.body) ? http.body : {}).name ?? "").trim();
					// 判权先于取参（无 name 时非 superadmin 一律 403，R9 旧口径）；superadmin 缺 name 给 400
					await assertSolutionOperator(rawName);
					if (rawName === "")
						fail(400, "name is required");
					return await installBody(env);
				});
			},
			// POST /api/oj-market/install/cancel —— 取消进行中的安装（superadmin，U5/P3-12）。
			// 按方案名寻址（R17 任务互斥：同名同时至多一个 running install）；写取消标记文件
			// （isolate 按请求隔离，FS 是唯一跨请求通道），runInstall 的 cancel 闭包在段间/migrate
			// spawn 逐块探测命中 → h.kill + 回退装前态（P3-8 语义）；终态 failed/partial + cancelled
			// 标记随任务文件可查。无 running 任务 → 404。
			cancel: {
				async post() {
					await respond(async () => {
						const body = isObj(http.body) ? http.body : {};
						const name = String(body.name ?? "").trim();
						if (name === "")
							fail(400, "name is required");
						if (!/^[a-z][a-z0-9-]{0,63}$/.test(name))
							fail(400, `name 非法（须 ^[a-z][a-z0-9-]{0,63}$）：${name}`);
						await assertSolutionOperator(name);
						const running = (await readTasks(env.taskDir)).some(t => t.name === name && t.status === "running");
						if (!running)
							fail(404, `「${name}」当前没有进行中的安装任务（取消只对 running 态有效）`);
						await atomicWriteText(cancelMarkerPath(env.taskDir, name), new Date().toISOString());
						return { ok: true, name, requested: true };
					});
				},
			},
		},
		// GET /api/oj-market/task?id= —— 任务轮询消费面（superadmin 或该方案归属者；§10.2 800ms 轮询）。
		// 判权按任务名（rec.name）归属判定：先取任务（不存在 404）再判权——owner 装完必须能轮到自己
		// 任务的终态，判权先行会把合法轮询挡在任务创建之前（取不到 rec.name 无从判）。
		"task": {
			async get() {
				await respond(async () => {
					const id = String((http as { query?: Record<string, unknown> }).query?.id ?? "").trim();
					if (id === "")
						// 判权先于取参：无 id 无从按名判归属（非 superadmin 一律 403，同 install 口径）
						await assertSolutionOperator("");
					if (id === "")
						fail(400, "id is required");
					const rec = await getTask(env.taskDir, id);
					if (rec === null)
						fail(404, `任务不存在或已过期（任务文件保留最近 10 条）：${id}`);
					await assertSolutionOperator(rec.name);
					return rec;
				});
			},
		},
		// POST /api/oj-market/enable —— 生命周期开关（superadmin / publisher；P1-13 瘦客户端触发面）。
		// 端点只做门禁 + 取参 + SetEnabledInput 组装，四处同写全归 setEnabled（D12，installer.ts 同纪律）；
		// 领域拒绝（未装/空锁/版本目录缺失）返回 {ok:false, message} 200——操作已执行、被域逻辑拒绝，
		// 人话在 message，CLI/市场页照 ok 位渲染。
		"enable": {
			async post() {
				await respond(async () => {
					await assertPublisherOrAdmin();
					const body = isObj(http.body) ? http.body : {};
					const name = String(body.name ?? "").trim();
					if (name === "")
						fail(400, "name is required");
					if (typeof body.enabled !== "boolean")
						fail(400, `enabled 必须是布尔，实为「${String(body.enabled)}」`);
					return await setEnabled({
						name,
						enabled: body.enabled,
						sharedRoot: env.sharedRoot,
						lockPath: `${env.sharedRoot}/manifests.yaml`,
						state: await createStateStore(env.statePath),
						modulesJsonPath: env.modulesJsonPath,
						trustPath: env.trustPath,
						operator: (await operatorOf()) ?? undefined,
					});
				});
			},
		},
		// GET /api/oj-market/meta —— 登录即可（{apiVersion}，peerPlatform 预检；非 superadmin）
		"meta": {
			async get() {
				await respond(async () => {
					const uid = (http as { user?: { id?: unknown } }).user?.id;
					if (uid == null)
						fail(401, "unauthorized");
					return { apiVersion: API_VERSION };
				});
			},
		},
		// POST /api/oj-market/converge —— 出厂收敛触发（ojm dev/preview 专用，2026-11-10 替代
		// 账密登录：原 login（superadmin/aA123456）在密码被改后 401 被吞咽，「零首装仪式」
		// 静默降级且无人察觉）。认证 = vars.ojm_converge_token（仅 dev/preview 派生 config 每次
		// 启动随机注入；生产站点无此 var → 404 端点即死）+ 请求头 x-ojm-converge-token 的
		// sha256 比对（无 timingSafeEqual 的 isolate 里的常量时间折中）。同
		// /publish/credential/exchange 先例（凭证即持有型证明），已列 auth.anonymous_paths。
		// 幂等：riding 随站 bundle 收敛 + reconcileOf（与 index 端点同一对账逻辑），已对齐即全 skip。
		// 2026-11-22 修：本端点原先只调 reconcileOf，漏了 runBundleConverge——CLI 启动发的
		// POST converge 只做对账不装包，而装包只挂在 GET index，形成「菜单要等装包、装包要等
		// 打开菜单」死锁，出厂即装（零首装仪式）静默失效。补齐后启动即对账+装包一步到位。
		"converge": {
			async post() {
				await respond(async () => {
					const expectTok = await readDeploymentVar(env.configPath, "ojm_converge_token");
					const headers = (http as { headers?: Record<string, string> }).headers ?? {};
					const gotTok = Object.entries(headers).find(([k]) => k.toLowerCase() === "x-ojm-converge-token")?.[1] ?? "";
					const sha256Hex = (globalThis as { crypto?: { sha256Hex?: (d: Uint8Array) => string } }).crypto?.sha256Hex;
					// fail-closed：sha256Hex 缺失（非 oj 运行时）→ 404，绝不回落可绕过的比较
					if (expectTok === null || gotTok === "" || !sha256Hex)
						fail(404, "not found");
					const sha = (s: string) => sha256Hex(new TextEncoder().encode(s));
					if (sha(gotTok) !== sha(expectTok))
						fail(404, "not found");
					// 与 indexBody 同序：先随站 bundle 收敛（未装→装），再锁/账本对账 + 物化。
					// 两者均幂等且失败吞咽，失败留给下次请求/启动重试，不阻断 converge 200。
					await runBundleConverge(env);
					await reconcileOf(env);
					return { ok: true };
				});
			},
		},
		// 归属 key 绑定面（计划 20261122-1155；market_owner_key 表，0011 迁移）：
		// POST   /market/owner-key          绑定 {key_id, public_key, signature}——登录即可（任意有效
		//                                   账号绑自己的 key，支持发布前预绑定）。持钥自证两层：
		//                                   ① Ed25519 canonical 验签（防重放/防签名与公钥不匹配）；
		//                                   ② 该 key_id 已有发布记录时，公钥须与 market_release.sig_public_key
		//                                      一致（防自造密钥对抢注他人 key_id 标签——canonical 验签
		//                                      只证明持有某把私钥，不证明是该 key_id 的发布私钥）。
		//                                   判权（ownsSolution/index.mine）同样按绑定公钥比对，故预绑定
		//                                   一个他人 key_id 标签在对方发布后也不会获得归属。
		//                                   key_id 全站唯一：已属他人 409（真发布钥持有者可夺回），
		//                                   重复自绑幂等 200。绑定后 install/uninstall/task 按归属放行。
		// DELETE /market/owner-key?key_id=  解绑——绑定者本人或 superadmin。
		"owner-key": {
			async post() {
				await respond(async () => {
					const uid = currentUserId();
					if (uid === null)
						fail(401, "unauthorized");
					const body = isObj(http.body) ? http.body : {};
					const keyId = String(body.key_id ?? "").trim();
					const publicKey = String(body.public_key ?? "").trim();
					const signature = String(body.signature ?? "").trim();
					if (keyId === "" || publicKey === "" || signature === "")
						fail(400, "key_id / public_key / signature 均必填");
					if (!isValidKeyId(keyId))
						fail(400, `key_id 非法：「${keyId}」——须 <publisher>.<id> 全小写（C2-37 同口径）`);
					const registryId = await resolveRegistryId({ registryId: env.registryId, configPath: env.configPath });
					const canonical = `market-owner-key:${registryId ?? ""}:${keyId}`;
					if (!verifyCanonicalSig({ verifyEd25519: env.verifyEd25519 }, publicKey, canonical, signature))
						fail(401, "归属绑定验签失败：canonical 不符——须以该 key 的私钥签 market-owner-key:<registryId>:<keyId>（ojm market bind-key）");
					// ② 权威 key_id ↔ 公钥绑定：已发布版本以 market_release.sig_public_key 为准。
					// 无发布记录 = 预绑定（本特性明确支持），放行但按下文公钥口径判权。
					const pubNorm = normPublicKey(publicKey);
					const publishedKeys = await publishedPublicKeysOf(keyId);
					if (publishedKeys.length > 0 && !publishedKeys.includes(pubNorm))
						fail(401, `公钥与 key「${keyId}」的发布记录不符——key_id 只是自报标签，须用该发布 key 的公钥绑定（ojm market bind-key）`);
					const existing = await db.table("market_owner_key").select(["id", "user_id", "public_key"]).where({ field: "key_id", op: "eq", value: keyId }).limit(1).all() as Array<{ id: unknown, user_id: unknown, public_key: unknown }>;
					const isPublisherKey = publishedKeys.length > 0 && publishedKeys.includes(pubNorm);
					if (existing.length > 0) {
						const holder = Number(existing[0]!.user_id);
						if (holder === uid) {
							// 重复自绑：凡是库内公钥与本次提交（已验签 + 已对发布记录）不一致就刷新——
							// 覆盖「预绑定时填错公钥、发布后重绑正解」以及「发布记录换钥后重新绑定」两种
							// 情形；若已一致则零写入，保持幂等。
							if (normPublicKey(existing[0]!.public_key) !== pubNorm) {
								await db.table("market_owner_key").where({ field: "id", op: "eq", value: existing[0]!.id }).update({ public_key: publicKey, created_at: Math.floor(Date.now() / 1000) }).run();
							}
							return { ok: true, key_id: keyId, idempotent: true };
						}
						// 他人持有：只有真发布钥持有者（公钥与发布记录一致）可夺回——
						// 否则预绑定抢注者会让真属主永远拿不回自己的 key_id（DoS）
						if (isPublisherKey) {
							await db.table("market_owner_key").where({ field: "id", op: "eq", value: existing[0]!.id }).update({ user_id: uid, public_key: publicKey, created_at: Math.floor(Date.now() / 1000) }).run();
							return { ok: true, key_id: keyId };
						}
						fail(409, `key「${keyId}」已绑定到其他用户——一把发布 key 全站一个属主（换主 = 解绑后重绑）`);
					}
					await db.table("market_owner_key").insert({ user_id: uid, key_id: keyId, public_key: publicKey, created_at: Math.floor(Date.now() / 1000) }).run();
					return { ok: true, key_id: keyId };
				});
			},
			async del() {
				await respond(async () => {
					const uid = currentUserId();
					if (uid === null)
						fail(401, "unauthorized");
					const keyId = String((http as { query?: Record<string, unknown> }).query?.key_id ?? "").trim();
					if (keyId === "")
						fail(400, "key_id is required");
					const existing = await db.table("market_owner_key").select(["id", "user_id"]).where({ field: "key_id", op: "eq", value: keyId }).limit(1).all() as Array<{ id: unknown, user_id: unknown }>;
					if (existing.length === 0)
						fail(404, `key「${keyId}」无绑定记录`);
					const { roles } = await currentAccess();
					if (Number(existing[0]!.user_id) !== uid && !roles.includes("superadmin"))
						fail(403, "仅绑定者本人或 superadmin 可解绑归属 key");
					await db.table("market_owner_key").where({ field: "id", op: "eq", value: existing[0]!.id }).delete().run();
					return { ok: true, key_id: keyId, unbound: true };
				});
			},
		},
		// 信任库运维面（P2-2，C2-38/39，G3 双轨第一轨 / G5；全 superadmin，R9）：
		// GET    /market/trust          列表（含 .bak 回落 note——损坏时运维可见）
		// POST   /market/trust          TOFU 确认 {task_id}（P2-3）：自任务记录重取公钥复算指纹
		//                              逐字比对后入信任库——防「人确认 A、库里落 B」混淆代理
		// POST   /market/trust/key      新增信任（首次绑定不可改：撞绑定 409，C2-38）
		// DELETE /market/trust/key?key_id=  吊销（G5：只阻断新装/升级，不动已装方案）
		// 端点只做门禁 + 取参 + operator 反查；读写/原子写/首次绑定/吊销语义全归 trust.ts（ISP，同 enable/uninstall 纪律）。
		// del 动词（oj 运行期命名，devkit §http：DELETE 的方法名是 del 不是 delete）+ query 取参（system/roles del 同款先例）。
		// POST /api/oj-market/backfill —— 站点侧目录回填（v4 §六，三用：回填=恢复=对账）。
		// superadmin 一次性触发（升级后/灾备后）；扫 cdn/ 存量包 upsert market_release，
		// 幂等可重入；无 CLI 依赖（远端纯站点经本端点自愈目录）。语义详见 backfill.ts。
		"backfill": {
			async post() {
				await respond(async () => {
					await assertSuperAdmin();
					return await backfillReleases({
						cdnDir: env.cdnDir ?? "cdn",
						staging: env.staging,
						exec: env.exec,
						sha256Hex: env.sha256Hex,
						verifyEd25519: env.verifyEd25519,
						now: env.now,
					});
				});
			},
		},
		// POST /api/oj-market/upload?name=<n>-<v>.tgz —— 离线包上传（superadmin，2026-11-10 round 3）。
		// 内网手动升级入库面：运维携带已签分发包（tgz + .sig 旁车）经发布管理页上传——门禁人 +
		// 旁车绑定双锚；未审指纹放行（trusted 如实返回，目录 ≠ 信任，安装才是信任闸）。
		// 行写语义与 cdn/upload 同源（幂等/409 不碰盘/所有权/manifestOfUpload），主体在 upload.ts
		// （backfill.ts 同纪律：非路由入口件）；multipart 双文件顺序 [tgz, sig] 即协议。
		"upload": {
			async post() {
				await respond(async () => {
					await assertPublisherOrAdmin();
					return await uploadPackageBody({
						cdnDir: env.cdnDir ?? "cdn",
						// 与安装器 staging 分离（cdn 面 .staging-upload 同款纪律）：manifestOfUpload 常量名
						// upload.tgz，共用会与 file 源安装并发互踩
						staging: `${env.staging}-upload`,
						trustPath: env.trustPath,
						operator: (await operatorOf()) ?? undefined,
						exec: env.exec,
						sha256Hex: env.sha256Hex,
						verifyEd25519: env.verifyEd25519,
						now: env.now,
					});
				});
			},
		},
		"trust": {
			async get() {
				await respond(async () => {
					await assertPublisherOrAdmin();
					const store = createTrustStore(env.trustPath);
					return { keys: await store.list(), note: store.corruptNote?.() ?? null };
				});
			},
			async post() {
				await respond(async () => {
					await assertPublisherOrAdmin();
					const body = isObj(http.body) ? http.body : {};
					const taskId = String(body.task_id ?? "").trim();
					if (taskId === "")
						fail(400, "task_id is required");
					const rec = await getTask(env.taskDir, taskId);
					if (rec === null)
						fail(404, `任务不存在或已过期（任务文件保留最近 10 条）：${taskId}`);
					if (rec.status !== "needs_trust" || rec.trust === undefined)
						fail(409, `任务 ${taskId} 不在待信任确认状态（status=${rec.status}）——无需确认`);
					// 混淆代理防线：公钥自任务记录重取，指纹复算逐字比对（记录疑被篡改即拒，信任库零变化；
					// 复算走 shared.ts 单源 fingerprintOf——与离线上传响应同一实现）
					const fp = fingerprintOf(sha256Of(env))(rec.trust.public_key);
					if (fp !== rec.trust.fingerprint)
						fail(409, "任务记录内指纹与公钥不一致——记录疑被篡改，拒绝确认（信任库零变化）");
					const result = await createTrustStore(env.trustPath).add(rec.trust.key_id, rec.trust.public_key, { operator: await operatorOf() });
					return { result, key_id: rec.trust.key_id, fingerprint: rec.trust.fingerprint };
				});
			},
			key: {
				async post() {
					await respond(async () => {
						await assertSuperAdmin();
						const body = isObj(http.body) ? http.body : {};
						const keyId = String(body.key_id ?? "").trim();
						const publicKey = String(body.public_key ?? "").trim();
						if (keyId === "" || publicKey === "")
							fail(400, "key_id and public_key are required");
						return { result: await createTrustStore(env.trustPath).add(keyId, publicKey, { operator: await operatorOf() }) };
					});
				},
				async del() {
					await respond(async () => {
						await assertSuperAdmin();
						const keyId = String((http as { query?: Record<string, unknown> }).query?.key_id ?? "").trim();
						if (keyId === "")
							fail(400, "key_id is required");
						return { revoked: await createTrustStore(env.trustPath).remove(keyId, { operator: await operatorOf() }) };
					});
				},
			},
			// GET /api/oj-market/trust/review —— 待信任审核列表（superadmin；发布管理页「信任审核」区数据源）。
			// 安装尝试本身即隐式提交（needs_trust 任务记录已携带 trust 三元组），本端点把待审项摆到
			// 超管面前：不必为审批再去触发一次安装。审批动作复用 POST /market/trust {task_id}。
			review: {
				async get() {
					await respond(async () => {
						await assertPublisherOrAdmin();
						const tasks = await readTasks(env.taskDir);
						// 已入库 key 不再回列表：审批/凭证表新增后列表即净——否则确认成功后同一行仍带着
						// 「确认信任」按钮常驻（TASK_KEEP 轮转才消失），超管无从分辨已审/待审
						const inStore = new Set((await createTrustStore(env.trustPath).list()).map(k => k.key_id));
						return tasks
							.filter(t => t.status === "needs_trust" && t.trust !== undefined && !inStore.has(t.trust.key_id))
							.map(t => ({
								task_id: t.id,
								name: t.name,
								version: t.version,
								key_id: t.trust!.key_id,
								fingerprint: t.trust!.fingerprint,
								started_at: t.startedAt ?? 0,
							}))
							.sort((a, b) => b.started_at - a.started_at);
					});
				},
			},
		},
		// GET /api/oj-market/index —— 市场索引聚合（登录即可读；写面仍 superadmin，R9）。
		// 用 currentAccess 而非裸放行：保留租户自洽（exists）、禁用（forbidden）、改密悬挂
		// （must_change）三道检查，只去掉 superadmin 角色要求——产品口径「其余用户仅可浏览」。
		// 注意 indexBody riding 随站 bundle 收敛与对账（幂等、fail-closed、以服务端系统身份
		// 执行，不依赖请求者角色），任何登录用户打开市场页都会触发一次，属预期（2026-11-07 读面降级）。
		"index": {
			async get() {
				await respond(async () => {
					await currentAccess();
					return await indexBody(env, (http.query ?? {}) as Record<string, unknown>);
				});
			},
		},
		// GET /api/oj-market/catalog —— 市场目录清单（v4 §三：**匿名可读**，分页 JSON；
		// DB 直读合成单协议 shape，远端市场消费同一 shape）。no-store 防中间代理缓存陈旧目录。
		"catalog": {
			async get() {
				await respond(async () => {
					return await catalogBody(env, (http.query ?? {}) as Record<string, unknown>);
				});
			},
			// GET /api/oj-market/catalog/detail?name=[&version=] —— 单包详情（匿名可读；
			// 保留 yanked 条目 + 服务端组表 archive 正名，安装解析数据源，§四）
			detail: {
				async get() {
					await respond(async () => {
						return await detailBody((http.query ?? {}) as Record<string, unknown>);
					});
				},
			},
		},
		// POST /api/oj-market/yank —— 签名下线/恢复（v4 §三，发布者本人；清单摘除/详情保留）。
		// yank 不动已装方案（G5），仅目录摘除 + 阻断新装/升级；重复操作幂等 200；legacy 行 403 指向 superadmin。
		"yank": {
			async post() {
				await respond(async () => {
					return await yankBody(env);
				});
			},
		},
		// GET /api/oj-market/uninstall-impact?name= —— 卸载影响面预检（superadmin / publisher / 方案归属者，R9）。
		// 返回前端二次确认所需的影响计数（角色数 + 受影响用户数），不改动任何状态。
		"uninstall-impact": {
			async get() {
				await respond(async () => {
					const name = String((http as { query?: Record<string, unknown> }).query?.name ?? "").trim();
					if (name === "") {
						// 拒权先于取参（非授权角色缺 name 仍 403，同 task.get 口径）
						await assertSolutionOperator("");
						fail(400, "name is required");
					}
					await assertSolutionOperator(name);
					return await computeUninstallImpact({
						name,
						sharedRoot: env.sharedRoot,
						lockPath: `${env.sharedRoot}/manifests.yaml`,
						state: await createStateStore(env.statePath),
						modulesJsonPath: env.modulesJsonPath,
					});
				});
			},
		},
		// POST /api/oj-market/uninstall —— 卸载编排（superadmin 或方案归属者，R9 + 20261122-1155）。
		// 端点只做门禁 + 取参 + operator 反查（历史留痕），四处同删全归 runUninstall（uninstall.ts 同纪律）；
		// 领域拒绝（未装/空锁拒启）返回 {ok:false, message} 200——人话在 message，CLI/市场页照 ok 位渲染。
		"uninstall": {
			async post() {
				await respond(async () => {
					const body = isObj(http.body) ? http.body : {};
					const name = String(body.name ?? "").trim();
					if (name === "")
						fail(400, "name is required");
					await assertSolutionOperator(name);
					const r = await runUninstall({
						name,
						sharedRoot: env.sharedRoot,
						lockPath: `${env.sharedRoot}/manifests.yaml`,
						state: await createStateStore(env.statePath),
						modulesJsonPath: env.modulesJsonPath,
						// configPath 供 MCP 白名单摘除写面（20261110-1027 T3；同 install 端点解析口径：
						// 部署真实 config 优先，回落 env.configPath；两者俱缺 = 跳过 MCP 摘除）
						configPath: (await resolveDeploymentConfigPath(env.apiPrefix)) ?? env.configPath,
						operator: (await operatorOf()) ?? undefined,
						reload: reloadOf(env),
					});
					// P3-11 宿主打磨：方案已不存在 = 资源缺失语义 → 404（非 200 {ok:false}）；
					// 其余领域拒绝（空锁拒启/级联失败等）维持 200 {ok:false} 人话在 message。
					if (!r.ok && r.reason === "not-installed")
						fail(404, r.message);
					// 卸载墓碑（终审 Important-1）：随站 bundle 的意图标记摘除本方案——否则
					// 下次 index 收敛会把这次故意卸载当漂移自动重装，「卸载后仅可经 system 域
					// 入口重装」落空。重装路径：system 页引导 backfill 重建目录行后手动安装。
					if (r.ok)
						await pruneBundledMarker(`${(env.cdnDir ?? "cdn")}/bundles.json`, name);
					return r;
				});
			},
		},

		// GET /api/oj-market/mcp/catalog —— MCP 工具目录代理（superadmin，20261110-1027 §4.1/US-4）。
		// 门禁 + 取 JWT + origin 解析在此；tools/list 代理、tags[0] 分组归一、代际探测全归
		// mcp-catalog.ts（SRP 同 upload/trust 纪律）。/mcp 不走租户管线（F10），浏览器 JWT 原样
		// 透传；Accept 显式 application/json（F6 406 陷阱在服务端规避）。v1 无 audit 联查（§10 #11）。
		"mcp": {
			catalog: {
				async get() {
					await respond(async () => {
						await assertSuperAdmin();
						const headers = (http.headers ?? {}) as Record<string, string>;
						const auth = Object.entries(headers).find(([k]) => k.toLowerCase() === "authorization")?.[1] ?? "";
						const token = auth.replace(/^Bearer\s+/i, "").trim();
						if (token === "")
							fail(401, "需要浏览器登录态 Bearer JWT——上游 {base}/mcp 与 _system/config 以同一凭据鉴权");
						// F10 修正（真机演练钉出）：/api/mcp 在外层 tenant 中间件之后，缺 X-TENANT-ID
						// 即 400「missing tenant header」——请求租户头原样透传出站，并随结果透出（页面
						// 接入配置给外部 MCP client 写全请求头）。
						const tenant = Object.entries(headers).find(([k]) => k.toLowerCase() === "x-tenant-id")?.[1] ?? "";
						const co = await resolveCanonicalOrigin(env);
						const origin = co === undefined ? null : siteOrigin(co);
						return fetchMcpCatalog({
							fetch: await fetchOf(env),
							origin: origin === null ? "" : `${origin.proto}://${origin.host}`,
							base: env.apiPrefix,
							token,
							tenant: tenant === "" ? undefined : tenant,
							// unmounted 两态判定（§4.3 修订）：磁盘 config 的 server.mcp.enabled 直读
							// （真机钉出 _system/config 的 sha256 = doc_sha 规范指纹 ≠ 文件字节 sha，
							// sha 对比案作废）。config 路径取「运行服务实际加载的那份」：
							// resolveDeploymentConfigPath（_system/health 真源，匿名可达）?? configPath。
							diskMcpEnabled: async () => {
								const cp = (await resolveDeploymentConfigPath(env.apiPrefix)) ?? env.configPath;
								if (!cp) {
									return undefined;
								}
								try {
									const text = new TextDecoder().decode(await fsFace().readFile(cp));
									const doc = await (globalThis as { yaml?: { parse: (t: string) => Promise<unknown> } }).yaml?.parse(text) as { server?: { mcp?: { enabled?: unknown } } } | undefined;
									const enabled = doc?.server?.mcp?.enabled;
									return typeof enabled === "boolean" ? enabled : undefined;
								}
								catch {
									return undefined;
								}
							},
						});
					});
				},
			},
		},

		// GET /api/oj-market/history —— 市场操作历史（只读消费面，供前端 HistoryDrawer）。
		// 平台级审计面（P4 上收 _platform）：install/enable/disable/uninstall/upgrade/rollback 留痕
		// 由 _lifecycle/history.ts recordHistory 写入；本端点仅登录用户可读（非匿名名单，Bearer 守卫保护）。
		// 表不存在/查询失败一律返回空数组（历史是观测面，不阻断主流程，与终态审计附录 B-5 同语义）。
		"history": {
			async get() {
				await respond(async () => {
					// id 必须返回：前端 Table rowKey="id"（缺 id 会让所有行共用 undefined key）；
					// created_at 是秒级，同秒内多次尝试（快速重试）需 id 兜底排序才能保证「首行即最新」
					const rows = (await allRows(() => db.table("market_history")
						.select(["id", "solution", "version", "action", "status", "operator", "message", "created_at"])
						.orderBy([{ field: "created_at", dir: "desc" }, { field: "id", dir: "desc" }]))) as Array<Record<string, unknown>>;
					return rows ?? [];
				});
			},
			// DELETE /api/oj-market/history?name=&version= —— 删除「未安装成功」的版本（superadmin）。
			// 记录清洗 + 残留版本目录清理归 purgeFailedInstall（_lifecycle/history.ts 同纪律，端点不
			// 重复编排）；领域拒绝（曾成功/当前生效/平台内置）走 200 {ok:false} 人话，与 uninstall 同款。
			async del() {
				await respond(async () => {
					await assertSuperAdmin();
					const q = (http.query ?? {}) as Record<string, unknown>;
					const name = String(q.name ?? "").trim();
					const version = String(q.version ?? "").trim();
					if (name === "" || version === "")
						fail(400, "name and version are required");
					const r = await purgeFailedInstall({
						name,
						version,
						sharedRoot: env.sharedRoot,
						lockPath: `${env.sharedRoot}/manifests.yaml`,
						state: await createStateStore(env.statePath),
					});
					if (r.ok)
						auditOp({ action: "solution.install.purge", module: name, target: `${name}@${version}`, detail: { deleted: r.deleted, removedDir: r.removedDir, message: r.message }, level: 4 });
					return r;
				});
			},
		},

		// GET /api/oj-market/releases —— 发布历史（登录即可读；与市场卡片同口径的「浏览开放」）。
		//
		// 数据源 = market_release 上传写入行（v4 §四 DB 目录化：索引对账 syncReleases 已退役，
		// 发布历史即目录表按 published_at 倒序分页直读，零索引依赖）。
		"releases": {
			async get() {
				await respond(async () => {
					const uid = (http as { user?: { id?: unknown } }).user?.id;
					if (uid == null)
						fail(401, "unauthorized");
					const q = (http.query ?? {}) as Record<string, unknown>;
					const { page, size, offset } = pageArgs({ page: q.page, size: q.limit });
					const total = Number(
						(await db.table("market_release").select([{ fn: "count", as: "c" }]).all() as Array<Record<string, unknown>>)[0]?.c ?? 0,
					);
					const list = total === 0
						? []
						: await db.table("market_release")
							.select(["id", "product", "version", "key_id", "sha256", "size", "published_at", "published_at_source", "yanked"])
							.orderBy([{ field: "published_at", dir: "desc" }, { field: "id", dir: "desc" }])
							.limit(size)
							.offset(offset)
							.all() as unknown as ReleaseRow[];
					return { list, total, page, size };
				});
			},
		},
		// 产品维护人清单（20261225-1630）：superadmin 独占，控制「谁能发哪个产品」。
		"maintainers": {
			async get() {
				await respond(async () => {
					await assertSuperAdmin();
					await ensureMaintainersSeeded();
					const q = (isObj(http.query) ? http.query : {}) as Record<string, unknown>;
					const product = String(q.product ?? "").trim();
					// product 可空：供前端 superadmin 探测 + 选人候选加载（list 空，不泄露任何产品清单）
					if (product !== "" && !PRODUCT_RE.test(product))
						fail(400, `产品名非法：「${product}」——须 ^[a-z][a-z0-9-]{0,63}$`);
					const rows = product === ""
						? []
						: await db.table("market_product_maintainer")
							.select(["user_id", "role", "added_by", "created_at"])
							.where({ field: "product", op: "eq", value: product })
							.all() as Array<{ user_id: unknown, role: unknown, added_by: unknown, created_at: unknown }>;
					const ids = rows.map(r => Number(r.user_id));
					const users = ids.length
						? await db.table("users").select(["id", "username", "display_name"]).where({ field: "id", op: "in", value: ids }).all() as Array<{ id: unknown, username: unknown, display_name: unknown }>
						: [];
					const byId = new Map(users.map(u => [Number(u.id), u]));
					// 可选候选人：已持 publisher（或 superadmin）且未禁用的站点用户，供前端选人组件使用（非手填 user_id）
					const allUsers = await db.table("users").select(["id", "username", "display_name", "is_forbidden"]).all() as Array<{ id: unknown, username: unknown, display_name: unknown, is_forbidden: unknown }>;
					const allRoles = await db.table("sys_user_role").select(["user_id", "role_name"]).all() as Array<{ user_id: unknown, role_name: unknown }>;
					const eligible = new Set(allRoles.filter(r => r.role_name === "publisher" || r.role_name === "superadmin").map(r => Number(r.user_id)));
					const candidates = allUsers
						.filter(u => eligible.has(Number(u.id)) && Number(u.is_forbidden) !== 1)
						.map(u => ({
							id: Number(u.id),
							username: String(u.username),
							display_name: u.display_name == null ? null : String(u.display_name),
						}));
					// 该产品的已发布发布 key 及其绑定用户（离职/换人在本页直接改绑，不必持私钥自证）
					const releases = product === ""
						? []
						: await allRows(() => db.table("market_release")
							.select(["key_id", "sig_public_key"])
							.where({ field: "product", op: "eq", value: product })) as Array<{ key_id: unknown, sig_public_key: unknown }>;
					const publishedKey = new Map<string, string>();
					for (const r of releases) {
						const kid = String(r.key_id ?? "").trim();
						if (kid === "" || publishedKey.has(kid))
							continue;
						publishedKey.set(kid, normPublicKey(r.sig_public_key));
					}
					const ownerRows = await allRows(() => db.table("market_owner_key")
						.select(["user_id", "key_id", "public_key", "created_at"])) as Array<{ user_id: unknown, key_id: unknown, public_key: unknown, created_at: unknown }>;
					const ownerByKey = new Map(ownerRows.map(r => [String(r.key_id), r]));
					const allById = new Map(allUsers.map(u => [Number(u.id), u]));
					const keys = [...publishedKey.entries()].map(([keyId, pubKey]) => {
						const owner = ownerByKey.get(keyId);
						const uid = owner ? Number(owner.user_id) : null;
						const u = uid === null ? undefined : allById.get(uid);
						return {
							key_id: keyId,
							public_key: pubKey,
							bound_user_id: uid,
							bound_username: u == null ? null : String(u.username),
							bound_display_name: u?.display_name == null ? null : String(u.display_name),
							bound_public_key: owner == null ? null : String(owner.public_key),
							bound_at: owner?.created_at == null ? null : Number(owner.created_at),
						};
					});
					return {
						list: rows.map(r => ({
							user_id: Number(r.user_id),
							username: byId.get(Number(r.user_id))?.username == null ? null : String(byId.get(Number(r.user_id))!.username),
							display_name: byId.get(Number(r.user_id))?.display_name == null ? null : String(byId.get(Number(r.user_id))!.display_name),
							role: String(r.role),
							added_by: r.added_by == null ? null : Number(r.added_by),
							created_at: Number(r.created_at),
						})),
						candidates,
						keys,
					};
				});
			},
			async post() {
				await respond(async () => {
					await assertSuperAdmin();
					await ensureMaintainersSeeded();
					const body = (isObj(http.body) ? http.body : {}) as Record<string, unknown>;
					const product = String(body.product ?? "").trim();
					const uid = Number(body.user_id);
					if (!PRODUCT_RE.test(product))
						fail(400, `产品名非法：「${product}」——须 ^[a-z][a-z0-9-]{0,63}$`);
					if (!Number.isInteger(uid) || uid <= 0)
						fail(400, "user_id 必须是正整数");
					const users = await db.table("users").select(["id", "is_forbidden"]).where({ field: "id", op: "eq", value: uid }).all() as Array<{ is_forbidden: unknown }>;
					if (users.length === 0 || Number(users[0]!.is_forbidden) === 1)
						fail(400, `用户 ${uid} 不存在或已禁用`);
					const roles = await db.table("sys_user_role").select(["role_name"]).where({ field: "user_id", op: "eq", value: uid }).all() as Array<{ role_name: unknown }>;
					if (!roles.some(r => r.role_name === "publisher" || r.role_name === "superadmin"))
						fail(400, `用户 ${uid} 尚无 publisher 角色，请先由 superadmin 授予角色再加入维护人清单`);
					const exists = await db.table("market_product_maintainer")
						.select(["id"])
						.where({ field: "product", op: "eq", value: product })
						.where({ field: "user_id", op: "eq", value: uid })
						.limit(1)
						.all();
					if (exists.length > 0)
						return { ok: true, product, user_id: uid, idempotent: true };
					await db.table("market_product_maintainer").insert({ product, user_id: uid, role: "maintainer", added_by: currentUserId(), created_at: Math.floor(Date.now() / 1000) }).run();
					await recordHistory({ solution: product, version: "*", action: "publish", status: "success", operator: String(currentUserId() ?? "unknown"), message: `维护人清单加入 user_id=${uid}` });
					return { ok: true, product, user_id: uid, idempotent: false };
				});
			},
			async del() {
				await respond(async () => {
					await assertSuperAdmin();
					await ensureMaintainersSeeded();
					const q = (isObj(http.query) ? http.query : {}) as Record<string, unknown>;
					const product = String(q.product ?? "").trim();
					const uid = Number(q.user_id);
					if (!PRODUCT_RE.test(product))
						fail(400, `产品名非法：「${product}」`);
					if (!Number.isInteger(uid) || uid <= 0)
						fail(400, "user_id 必须是正整数");
					const rows = await db.table("market_product_maintainer")
						.select(["id", "user_id"])
						.where({ field: "product", op: "eq", value: product })
						.all() as Array<{ id: unknown, user_id: unknown }>;
					if (!rows.some(r => Number(r.user_id) === uid))
						return { ok: true, product, user_id: uid, absent: true };
					if (rows.length <= 1)
						fail(409, `产品「${product}」至少保留一名维护人——请先加入接手人再摘除`);
					await db.table("market_product_maintainer")
						.where({ and: [
							{ field: "product", op: "eq", value: product },
							{ field: "user_id", op: "eq", value: uid },
						] })
						.delete()
						.run();
					await recordHistory({ solution: product, version: "*", action: "publish", status: "success", operator: String(currentUserId() ?? "unknown"), message: `维护人清单摘除 user_id=${uid}` });
					return { ok: true, product, user_id: uid };
				});
			},
			"bind-key": {
				async post() {
					await respond(async () => {
						await assertSuperAdmin();
						const body = (isObj(http.body) ? http.body : {}) as Record<string, unknown>;
						const keyId = String(body.key_id ?? "").trim();
						const uid = Number(body.user_id);
						if (!isValidKeyId(keyId))
							fail(400, `key_id 非法：「${keyId}」——须 <publisher>.<id> 全小写（C2-37 同口径）`);
						if (!Number.isInteger(uid) || uid <= 0)
							fail(400, "user_id 必须是正整数");
						const users = await db.table("users").select(["id", "is_forbidden"]).where({ field: "id", op: "eq", value: uid }).all() as Array<{ is_forbidden: unknown }>;
						if (users.length === 0 || Number(users[0]!.is_forbidden) === 1)
							fail(400, `用户 ${uid} 不存在或已禁用`);
						const roles = await db.table("sys_user_role").select(["role_name"]).where({ field: "user_id", op: "eq", value: uid }).all() as Array<{ role_name: unknown }>;
						if (!roles.some(r => r.role_name === "publisher" || r.role_name === "superadmin"))
							fail(400, `用户 ${uid} 尚无 publisher 角色，请先由 superadmin 授予角色再绑定发布 key`);
						// 公钥真源 = 该 key 的已发布记录（market_release.sig_public_key）；
						// 无发布记录的预绑定允许显式传 64 hex，防 superadmin 代绑时调包公钥。
						const published = await allRows(() => db.table("market_release")
							.select(["sig_public_key"])
							.where({ field: "key_id", op: "eq", value: keyId })) as Array<{ sig_public_key: unknown }>;
						const publishedKeys = new Set(published.map(r => normPublicKey(r.sig_public_key)).filter(Boolean));
						const pubKey = normPublicKey(body.public_key);
						if (publishedKeys.size > 0) {
							if (pubKey !== "" && !publishedKeys.has(pubKey))
								fail(400, `公钥与 key「${keyId}」的发布记录不符，禁止改绑为其他公钥`);
						}
						const resolved = pubKey !== "" ? pubKey : ([...publishedKeys][0] ?? "");
						if (!/^[0-9a-f]{64}$/.test(resolved))
							fail(400, `无法从 key「${keyId}」的发布记录取得 64 hex 公钥，请显式传 public_key`);
						const existing = await db.table("market_owner_key")
							.select(["id", "user_id", "public_key"])
							.where({ field: "key_id", op: "eq", value: keyId })
							.limit(1)
							.all() as Array<{ id: unknown, user_id: unknown, public_key: unknown }>;
						const now = Math.floor(Date.now() / 1000);
						const rebound = existing.length > 0 && Number(existing[0]!.user_id) !== uid;
						if (existing.length > 0) {
							await db.table("market_owner_key")
								.where({ field: "id", op: "eq", value: existing[0]!.id })
								.update({ user_id: uid, public_key: resolved, created_at: now })
								.run();
						}
						else {
							await db.table("market_owner_key").insert({ user_id: uid, key_id: keyId, public_key: resolved, created_at: now }).run();
						}
						await recordHistory({ solution: keyId.split(".")[0] ?? "*", version: "*", action: "publish", status: "success", operator: String(currentUserId() ?? "unknown"), message: `superadmin 代绑发布 key ${keyId} → user_id=${uid}${rebound ? "（换人改绑）" : ""}` });
						return { ok: true, key_id: keyId, user_id: uid, rebound };
					});
				},
			},
		},
	};
}

const marketApi = createMarketApi(marketEnv());

// —— 契约 I/O（schema-first，oj v0.1.72+）：`.schema` 定义入参（body/query）、`.response`
// 定义出参，供 oj 在 handler 运行前校验 + 生成式 __client 推导有类型函数（与 notification/api.ts
// 同口径）。出参一律 additionalProperties:true 宽松，不约束运行期返回形状；入参对齐 handler 实际
// 收口（source 枚举 / 必填项），oj 先校验、handler 仍自校验（双保险，不放松运行期语义）。
marketApi.install.post.schema = {
	description: "安装或升级一个解决方案（superadmin / publisher，或方案归属者——归属 key 经 POST /oj-market/owner-key 持钥自证绑定，CLI：ojm market bind-key）。异步编排：立即返回 task_id，用 GET /oj-market/task?id= 轮询进度。包来源 source=cdn（市场目录）或 file（本机暂存，无目录行即无归属，非 superadmin 403）；发布方密钥未受信任时任务落 needs_trust，需先 POST /oj-market/trust 确认。force=true 可覆盖已装版本。",
	body: {
		type: "object",
		required: ["source", "name"],
		properties: { source: { type: "string", enum: ["cdn", "file"] }, name: { type: "string" }, version: { type: ["string", "null"] }, force: { type: "boolean" } },
	},
};
marketApi.install.post.response = { type: "object", properties: { task_id: { type: "string" } }, additionalProperties: true };
marketApi.install.cancel.post.schema = { description: "请求取消进行中的安装任务（superadmin / publisher 或方案归属者）。已完成的步骤不回滚；需要时重新安装即可（安装幂等）。", body: { type: "object", required: ["name"], properties: { name: { type: "string" } } } };
marketApi.install.cancel.post.response = { type: "object", properties: { ok: { type: "boolean" }, name: { type: "string" }, requested: { type: "boolean" } }, additionalProperties: true };
marketApi.upload.post.schema = { description: "上传离线安装包（.tgz，superadmin 或 publisher 且当前用户在产品维护人清单中，旁车发布 key 须绑定当前登录用户）。query 的 name 传完整文件名 <名称>-<版本>.tgz；包体走 multipart。未受信任的发布方密钥会让任务落 needs_trust。", query: { type: "object", required: ["name"], properties: { name: { type: "string" } } } };
marketApi.upload.post.response = { type: "object", additionalProperties: true };
marketApi.task.get.schema = { description: "轮询安装任务进度与终态（superadmin / publisher 或该方案归属者，按任务名归属判定）。任务记录只保留最近 10 条，过期查询返回 404。", query: { type: "object", required: ["id"], properties: { id: { type: "string" } } } };
marketApi.task.get.response = { type: "object", additionalProperties: true };
marketApi.enable.post.schema = { description: "启用或停用已安装的解决方案（superadmin / publisher）。停用只摘路由与入口，不删业务数据。", body: { type: "object", required: ["name", "enabled"], properties: { name: { type: "string" }, enabled: { type: "boolean" } } } };
marketApi.enable.post.response = { type: "object", additionalProperties: true };
marketApi.converge.post.schema = { body: { type: "object", nullable: true, properties: {}, additionalProperties: false }, description: "出厂收敛触发（仅 ojm dev/preview 派生的配置可用：靠请求头 x-ojm-converge-token 与部署变量比对，持有型证明）。生产站点无该变量时端点直接 404。幂等：与市场索引对账同一逻辑，已对齐即全 skip。" };
marketApi.backfill.post.schema = { body: { type: "object", nullable: true, properties: {}, additionalProperties: false }, description: "站点侧市场目录回填（superadmin）：扫描 cdn/ 下的存量包 upsert 到 market_release。回填 = 恢复 = 对账三用同一逻辑，幂等可重入，不依赖 CLI。" };
marketApi.meta.get.schema = { description: "市场元信息：仅返回 {apiVersion}，供 peerPlatform 做版本预检。登录即可读。" };
marketApi.meta.get.response = { type: "object", properties: { apiVersion: { type: "string" } }, additionalProperties: true };
marketApi.trust.get.schema = { description: "列出信任库中的发布方公钥（superadmin / publisher），并回传信任库损坏提示（note，无损坏为 null）。" };
marketApi["owner-key"].post.schema = { description: "绑定发布 key 到当前登录用户（任意有效账号绑自己的 key；方案归属者凭此免 superadmin 安装/卸载归属方案）。持钥自证：body.signature 须为 Ed25519 对 canonical `market-owner-key:<registryId>:<keyId>` 的签名（CLI：ojm market bind-key）。key_id 全站唯一：已属他人 409，重复自绑幂等 200。", body: { type: "object", required: ["key_id", "public_key", "signature"], properties: { key_id: { type: "string" }, public_key: { type: "string" }, signature: { type: "string" } } } };
marketApi["owner-key"].post.response = { type: "object", properties: { ok: { type: "boolean" }, key_id: { type: "string" }, idempotent: { type: "boolean" } }, additionalProperties: true };
marketApi["owner-key"].del.schema = { description: "解绑发布 key（绑定者本人或 superadmin）；无绑定记录 404。", query: { type: "object", required: ["key_id"], properties: { key_id: { type: "string" } } } };
marketApi["owner-key"].del.response = { type: "object", properties: { ok: { type: "boolean" }, key_id: { type: "string" }, unbound: { type: "boolean" } }, additionalProperties: true };
marketApi.maintainers.get.schema = { description: "列出产品的维护人清单及可选候选人（仅 superadmin）；product 可空用于权限探测与候选加载。", query: { type: "object", properties: { product: { type: "string" } } } };
marketApi.maintainers.get.response = { type: "object", properties: { list: { type: "array", items: { type: "object", additionalProperties: true } }, candidates: { type: "array", items: { type: "object", additionalProperties: true } }, keys: { type: "array", items: { type: "object", additionalProperties: true } } }, additionalProperties: true };
marketApi.maintainers.post.schema = { description: "把用户加入产品维护人清单（仅 superadmin；用户须已持 publisher 角色，否则 400）。支持多人维护、换人与离职交接。", body: { type: "object", required: ["product", "user_id"], properties: { product: { type: "string" }, user_id: { type: "number" } } } };
marketApi.maintainers.post.response = { type: "object", properties: { ok: { type: "boolean" }, product: { type: "string" }, user_id: { type: "number" }, idempotent: { type: "boolean" } }, additionalProperties: true };
marketApi.maintainers.del.schema = { description: "从产品维护人清单摘除用户（仅 superadmin）；至少保留一名维护人，摘除最后一个返回 409。", query: { type: "object", required: ["product", "user_id"], properties: { product: { type: "string" }, user_id: { type: "number" } } } };
marketApi.maintainers.del.response = { type: "object", properties: { ok: { type: "boolean" }, product: { type: "string" }, user_id: { type: "number" } }, additionalProperties: true };
marketApi.maintainers["bind-key"].post.schema = { description: "superadmin 代绑/改绑发布 key 到站点用户（开发者离职/换人维护，无需持私钥自证）；公钥默认取该 key 的已发布记录，显式传入时须与发布记录一致。", body: { type: "object", required: ["key_id", "user_id"], properties: { key_id: { type: "string" }, user_id: { type: "number" }, public_key: { type: "string" } } } };
marketApi.maintainers["bind-key"].post.response = { type: "object", properties: { ok: { type: "boolean" }, key_id: { type: "string" }, user_id: { type: "number" }, rebound: { type: "boolean" } }, additionalProperties: true };
marketApi.trust.get.response = { type: "object", additionalProperties: true };
marketApi.trust.post.schema = { description: "确认信任某个待审任务携带的发布方公钥（superadmin / publisher）。公钥与指纹从任务记录重取并复算比对；记录疑被篡改则 409，信任库零变化。任务不在 needs_trust 状态返回 409。", body: { type: "object", required: ["task_id"], properties: { task_id: { type: "string" } } } };
marketApi.trust.post.response = { type: "object", additionalProperties: true };
marketApi.trust.key.post.schema = { description: "手工向信任库添加发布方公钥（superadmin）：key_id + public_key。适用于离线登记发布者。", body: { type: "object", required: ["key_id", "public_key"], properties: { key_id: { type: "string" }, public_key: { type: "string" } } } };
marketApi.trust.key.post.response = { type: "object", additionalProperties: true };
marketApi.trust.key.del.schema = { description: "从信任库吊销一个发布方公钥（superadmin）。吊销后其已装方案仍可运行，但深检会报 untrusted。", query: { type: "object", required: ["key_id"], properties: { key_id: { type: "string" } } } };
marketApi.trust.key.del.response = { type: "object", additionalProperties: true };
marketApi.trust.review.get.schema = { description: "待信任审核列表（superadmin / publisher）：只列处于 needs_trust 且 key 尚未入库的任务，供发布管理页一次审批；审批动作复用 POST /oj-market/trust。" };
marketApi.trust.review.get.response = {
	type: "array",
	items: {
		type: "object",
		required: ["task_id", "name", "version", "key_id", "fingerprint", "started_at"],
		properties: {
			task_id: { type: "string" },
			name: { type: "string" },
			version: { type: "string" },
			key_id: { type: "string" },
			fingerprint: { type: "string" },
			started_at: { type: "number" },
		},
	},
};
marketApi.index.get.schema = {
	description: "市场索引聚合（登录即可读）：把目录、已装、可升级、信任态合成一个视图；写面仍限 superadmin。",
	query: {
		type: "object",
		properties: { page: { type: "number", minimum: 1 }, size: { type: "number", minimum: 1, maximum: 200 } },
	},
};
marketApi.index.get.response = {
	type: "object",
	required: ["list", "total", "page", "size"],
	properties: {
		list: { type: "array", items: { type: "object", additionalProperties: true } },
		total: { type: "number" },
		page: { type: "number" },
		size: { type: "number" },
	},
};
marketApi.catalog.get.schema = {
	description: "市场目录清单（匿名可读，分页 JSON）：可按关键词检索可安装的解决方案。",
	query: {
		type: "object",
		properties: { page: { type: "number", minimum: 1 }, size: { type: "number", minimum: 1, maximum: 200 } },
	},
};
marketApi.catalog.get.response = { type: "object", additionalProperties: true };
marketApi.catalog.detail.get.schema = {
	description: "单个包的目录详情（匿名可读）；不传 version 即取最新版。",
	query: {
		type: "object",
		required: ["name"],
		properties: { name: { type: "string" }, version: { type: "string" } },
	},
};
marketApi.catalog.detail.get.response = { type: "object", additionalProperties: true };
marketApi.yank.post.schema = {
	description: "签名下线或恢复某个版本（发布者本人）。下线只从目录清单摘除并阻断新装/升级，不动已装方案；重复操作幂等。",
	body: {
		type: "object",
		required: ["product", "version"],
		properties: {
			product: { type: "string" },
			version: { type: "string" },
			reason: { type: "string" },
			by: { type: "string" },
			restore: { type: "boolean" },
		},
	},
};
marketApi.yank.post.response = { type: "object", additionalProperties: true };
marketApi["uninstall-impact"].get.schema = { description: "卸载影响面预检（superadmin / publisher / 方案归属者）：返回受影响角色数与用户数，供前端二次确认；不改变任何状态。", query: { type: "object", required: ["name"], properties: { name: { type: "string" } } } };
marketApi["uninstall-impact"].get.response = { type: "object", additionalProperties: true };
marketApi.uninstall.post.schema = { description: "卸载解决方案（superadmin / publisher 或方案归属者）：只删代码/路由/权限/锁/sidecar，绝不删业务数据——受影响的业务表只回传名单供运维手工清理。", body: { type: "object", required: ["name"], properties: { name: { type: "string" } } } };
marketApi.uninstall.post.response = { type: "object", additionalProperties: true };
marketApi.history.get.schema = { description: "市场操作历史（登录即可读）：install / enable / disable / uninstall / upgrade / rollback 留痕，按时间与 id 倒序。历史表不可用时返回空数组，不阻断主流程。" };
marketApi.history.get.response = { type: "array", items: { type: "object", additionalProperties: true } };
marketApi.history.del.schema = { description: "删除未安装成功的版本记录与残留目录（superadmin）。曾成功、当前生效或平台内置的版本会被拒绝，返回 {ok:false} 与原因。", query: { type: "object", required: ["name", "version"], properties: { name: { type: "string" }, version: { type: "string" } } } };
marketApi.history.del.response = { type: "object", additionalProperties: true };
marketApi.releases.get.schema = {
	description: "发布历史（登录即可读，分页，按发布时间倒序）。数据源为 market_release 目录表。",
	query: {
		type: "object",
		properties: {
			page: { type: "number", minimum: 1, description: "页码，从 1 起。" },
			limit: { type: "number", minimum: 1, maximum: 200, description: "每页条数，1~200。" },
		},
	},
};
marketApi.releases.get.response = {
	type: "object",
	required: ["list", "total", "page", "size"],
	properties: {
		list: { type: "array", items: { type: "object", additionalProperties: true } },
		total: { type: "number" },
		page: { type: "number" },
		size: { type: "number" },
	},
};
// MCP 工具目录（20261110-1027 §4.1）：status 四态 + 分组工具视图（message/generation 可选）。
// 工具条目出参宽松（additionalProperties:true）——上游 openapi 字段演进不破坏 client。
marketApi.mcp.catalog.get.schema = { description: "MCP 工具目录代理（superadmin）：用浏览器登录态 JWT 透传调用上游 /mcp 的 tools/list，按 tags[0] 分组归一，并回带 status（mounted/unmounted/auth/unreachable）与列表面模式 expose（flat/grouped/routed，oj 0.1.134+）：routed 下上游只回 oj_search_tools/oj_list_groups 两个元工具，本端点经元工具检索枚举成全量分组（单组上限 50，超出标 truncated）。页面「MCP 接入」据此生成配置。" };
marketApi.mcp.catalog.get.response = {
	type: "object",
	required: ["status", "groups"],
	properties: {
		status: { type: "string", enum: ["mounted", "unmounted", "auth", "unreachable"] },
		message: { type: "string" },
		generation: { type: "number" },
		expose: { type: "string", enum: ["flat", "grouped", "routed"] },
		groups: {
			type: "array",
			items: {
				type: "object",
				required: ["module", "tools"],
				properties: {
					module: { type: "string" },
					truncated: { type: "boolean" },
					tools: {
						type: "array",
						items: {
							type: "object",
							required: ["name", "module", "readOnly", "destructive", "params"],
							properties: {
								name: { type: "string" },
								description: { type: "string" },
								module: { type: "string" },
								readOnly: { type: "boolean" },
								destructive: { type: "boolean" },
								params: { type: "array", items: { type: "string" } },
							},
							additionalProperties: true,
						},
					},
				},
				additionalProperties: true,
			},
		},
	},
	additionalProperties: true,
};

export default marketApi;
