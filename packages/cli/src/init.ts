/**
 * `ojm init` —— 前后端一体化工程脚手架（设计 §3，D1/D3/D6/D10）。
 *
 * 产物（布局 `src/<name>/{api,web}`）：src/（模块源码单树）、config.yaml + config/（现场签发证书）、
 * seed.*.sql / tests / vitest.config.ts（后端工程面，与 config.yaml 同级）、
 * bin/（从 everpan/only-js 最新 release 联网下载：oj + plugins + devkit）、工程配置文件。
 *
 * 幂等补缺：对既有工程重跑只补缺失文件（bin/oj 已在则跳过下载，但先过 §7 能力闸门），
 * config.yaml 与用户文件永不覆盖——「重新 init 覆盖脚手架」是审阅记录二明令禁止的行为。
 * 例外一：`--yes` 是默认方案的显式恢复入口，仅覆盖/清理上游自治的保护根
 * （src/app、src/oj-market，见 scaffold-guard.ts），自定义模块与工程配置仍不动。
 * 例外二：框架自治文件（FRAMEWORK_OWNED_FILES，如 global.d.ts）陈旧时覆盖刷新、
 * 旧版备份 .bak——声明陈旧会让 typecheck:api 整片报错（2026-12-04 下游实锤）。
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { ALIAS_PATHS_FILE, syncAliasPaths } from "./alias-paths";
import { BUILTIN_LIST_FILE, writeBuiltinList } from "./builtin";
import { UsageError } from "./exit-codes";
import { resolveCertDir, resolveConfigPath } from "./layout";
import { probeOjCaps } from "./oj-caps";
import { mintDevCert } from "./oj-cert";
import {
	assertInitIncludeComplete,
	isProtectedRel,
	isUpstreamTestFile,
	readInitInclude,
	removeExtraProtectedFiles,
	cliRoot as resolveCliRoot,
	templatesRoot,
} from "./scaffold-guard";
import { isSupportedOjVersion, MIN_OJ_VERSION, readDevkitGlobalDts, resolveOjBin, syncOjDevkit, syncOjGlobalTypes, vendorCommand } from "./vendor";
import { readHostVersions } from "./versions";

export interface InitOptions {
	/** 跳过非空目录确认（自动化/测试用）；对既有工程同时恢复上游自治的保护根 */
	yes?: boolean
	/** 注入桩 oj 安装器（测试）；默认 vendorCommand 经 npm 包 @oj-bin/oj 联网安装 */
	ojInstaller?: (binDir: string) => Promise<void>
	/** 注入桩密封（测试）；缺省真跑 bin/oj secret keygen/seal */
	seal?: Sealer
	/** 随站第一方 bundle 源目录（测试注入）；缺省 <cliRoot>/shell-dist/bundles（prepack 同步面） */
	bundlesDir?: string
}

interface InitReport {
	created: string[]
	skipped: string[]
	warnings: string[]
}

/**
 * 凭据密封执行器：把 config.yaml 里的明文 `auth.jwt_secret` 换成 `ENC[...]`。
 * 返回 null = 未密封（oj 缺失/不支持），调用方据此保留明文并告警。
 */
export type Sealer = (destDir: string, plainSecret: string) => Promise<string | null>;

/**
 * 既有 `bin/oj` 的能力预检（设计 §7「双探」；评审 BLOCKING #8）。
 *
 * 只查**已存在**的二进制：刚由 `vendorCommand` 装下的那份已被 `MIN_OJ_VERSION` 挡过一遍，
 * 而「从别处拷来的旧二进制」正是这条闸门要拦的形态。
 *
 * 三档处置：
 *   - `-V` 读不出版本（桩/损坏二进制）→ 告警放行，不阻断幂等补缺；
 *   - 版本 < MIN_OJ_VERSION → 抛错（`ojm vendor --force` 可覆盖标记）；
 *   - 版本够但 `--module-root` 缺失 → 抛错，这是「声明新、能力旧」的真实形态。
 */
function assertExistingOjUsable(destDir: string, report: InitReport): void {
	const ojBin = resolveOjBin(destDir);
	if (!fs.existsSync(ojBin))
		return;

	let printed: string;
	try {
		printed = execFileSync(ojBin, ["-V"], { encoding: "utf-8", timeout: 10_000 }).trim();
	}
	catch (error) {
		report.warnings.push(`无法执行 ${ojBin} -V（${(error as Error).message}），跳过版本校验`);
		return;
	}

	const version = /(\d+\.\d+\.\d+)/.exec(printed)?.[1];
	if (!version) {
		report.warnings.push(`无法解析 ${ojBin} -V 的输出（${printed || "空"}），跳过版本校验`);
		return;
	}
	if (!isSupportedOjVersion(version)) {
		throw new Error(
			`[ojm] ${ojBin} 是 v${version}，低于 ojm 要求的最低版本 v${MIN_OJ_VERSION}。\n`
			+ "原因：init 不再对已存在的 bin/oj 静默跳过——旧二进制生成的新布局工程会在 `ojm build` 时才失败。\n"
			+ `处置：\`ojm vendor --force v${MIN_OJ_VERSION}\` 重装，或删除 ${ojBin} 后重跑 init。`,
		);
	}

	try {
		if (probeOjCaps(ojBin).moduleRoot)
			return;
	}
	catch (error) {
		report.warnings.push(`能力探针失败（${(error as Error).message}），跳过 --module-root 校验`);
		return;
	}
	throw new Error(
		`[ojm] ${ojBin}（v${version}）不接受 --module-root，无法支撑 src/<name>/{api,web} 布局。\n`
		+ "原因：版本号是声明，能跑通才是事实——`oj build --help` 里没有该旗标。\n"
		+ `处置：\`ojm vendor --force v${MIN_OJ_VERSION}\` 重装。`,
	);
}

export async function initProject(destDir: string, opts: InitOptions = {}): Promise<void> {
	fs.mkdirSync(destDir, { recursive: true });
	const existing = fs.readdirSync(destDir);
	const hasPackageJson = fs.existsSync(path.join(destDir, "package.json"));
	const hasInitResidue = fs.existsSync(path.join(destDir, "src")) || fs.existsSync(path.join(destDir, "config.yaml"));
	// 已有 package.json 的非空工程仍须 --yes；无 package.json 但已有 src/config.yaml 视为上次未完成残留，允许补缺重入；
	// 只有零散文件的陌生非空目录不豁免，避免误往用户目录里铺模板。
	if (existing.length > 0 && !opts.yes && (hasPackageJson || !hasInitResidue)) {
		throw new UsageError(`[ojm] 目标目录非空（${destDir}）。\n非空目录执行 init 须加 --yes：--yes 会覆盖保护根（src/app、src/oj-market）内文件并清理其中多余文件（请先备份或提交本地修改）。\n若是上次 init 失败留下的残留（无 package.json 且已有 src/ 或 config.yaml），不带 --yes 重跑即可补缺；否则请换空目录。`);
	}

	try {
		await runInitProject(destDir, opts);
	}
	catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		throw new Error(`[ojm] init 未完成：${msg}\n[ojm] 目录已部分初始化，可直接重跑原命令补缺，或加 --yes 覆盖重来。`, { cause: error });
	}
}

async function runInitProject(destDir: string, opts: InitOptions = {}): Promise<void> {
	const report: InitReport = { created: [], skipped: [], warnings: [] };
	const cliRoot = resolveCliRoot();

	// 0) 已有 bin/oj 先过能力闸门（评审 BLOCKING #8）：早前「bin/oj 存在即跳过」
	//    会让从旧工程带来的 0.1.84 静默过关，等 `ojm build` 才死在 --module-root 不认。
	assertExistingOjUsable(destDir, report);

	// 1) 模板（占位符替换 + 幂等跳过；--yes 时保护根内改为覆盖恢复）
	const templatesDir = templatesRoot();
	const jwtSecret = crypto.randomBytes(32).toString("hex");
	const projectName = path.basename(destDir);
	const include = readInitInclude(templatesDir);
	// 白名单完整性闸门（2026-11-12 演练实锤）：模板新增模块目录却没在
	// init.include.yaml 登记 → 当场拒，**先于任何写盘**。漏收不会报错——模块只是
	// 不进新工程，api 模块的端点还会被下面的 prune 剪掉（等于从来没有该功能）。
	assertInitIncludeComplete(templatesDir, include);
	const placeholders = {
		__JWT_SECRET__: jwtSecret,
		__PROJECT_NAME__: projectName,
	};
	copyTemplates(templatesDir, destDir, placeholders, report, include, templatesDir, false, !!opts.yes);
	pruneUnincludedApiPaths(destDir, include, report);

	// 1d) 框架自治文件陈旧刷新（覆盖+备份）：补缺拷入的新代码依赖后加的全局声明，
	//     旧 global.d.ts 不刷新会让 typecheck:api 整片报错（2026-12-04 下游实锤）。
	refreshFrameworkOwnedFiles(destDir, templatesDir, placeholders, report);

	// 1a') --yes 恢复的清理面：删除保护根内模板没有的文件（留着会让 build 门禁
	//      永久失败——extra 漂移不因 init 补缺而消失，必须显式清掉）
	if (opts.yes) {
		for (const rel of removeExtraProtectedFiles(destDir))
			report.created.push(`恢复：删除多出文件 ${rel}`);
	}

	// 1a) src/.ojm-builtin.json：脚手架自带模块身份（名单派生自上面的白名单，单一真源）。
	//     copyIfAbsent：旧工程重跑 init 时缺失才补写，已存在不覆盖用户手改；
	//     --yes 恢复语义下重写为上游名单。
	const builtinStatus = writeBuiltinList(destDir, include, { overwrite: !!opts.yes });
	if (builtinStatus === "created")
		report.created.push(`src/${BUILTIN_LIST_FILE}`);
	else if (builtinStatus === "skipped")
		report.skipped.push(`${BUILTIN_LIST_FILE}（已存在，不覆盖用户手改）`);

	// 1c) 随站第一方 bundle 落位（Phase B T3b）：tgz+sig 拷入 cdn/ 并写 bundles.json
	//     意图标记，站点经 oj-market converge 端点对账收敛（上拉不下拉，方案 §5）。
	//     交互式与 --yes 都落位（市场 UI 不进脚手架源码，缺 bundle 则永远出厂未装）；
	//     bundle 由发布流水线 built+signed 后收进 shell-dist/bundles（scripts/sync-bundles.mjs）。
	placeBundledSolutionsForInit(destDir, opts, report, cliRoot);

	// 1b) tsconfig.paths.json：把 oj 别名 `#/<模块名>/…` 投影成 TS 的 paths。
	//     必须**现场生成**而不是随模板拷贝——模板兼作 demo 工程（多出 demo/home 两个
	//     模块），而用户工程只有白名单里的那些；照拷会让 paths 指向不存在的目录。
	if (syncAliasPaths(destDir) === "created")
		report.created.push(ALIAS_PATHS_FILE);

	// 2) 证书三件套（现场签发，D6）——落点即 resolveCertDir()（config.yaml 同级的 config/；
	//    新布局 config.yaml 在工程根，故为 <工程根>/config/）
	const certDir = resolveCertDir(destDir);
	if (fs.existsSync(path.join(certDir, "cert.jws"))) {
		report.skipped.push("config/cert.jws");
	}
	else {
		await mintDevCert(certDir);
		report.created.push("config/{private.pem,public.pem,cert.jws}");
	}

	// 3) oj 二进制：从最新 release 联网下载（sha256 校验 → tar 解包 → chmod），
	//    无内置兜底；bin/oj 已在则幂等跳过，缺 .oj-version 标记视为未装
	const binDir = path.join(destDir, "bin");
	// Windows 上二进制名是 oj.exe，不能硬编码 `oj`（预置 bin/oj.exe 会被误判为未装而触发联网下载）。
	const ojBin = resolveOjBin(destDir);
	if (fs.existsSync(ojBin)) {
		report.skipped.push(`bin/${path.basename(ojBin)}`);
	}
	else {
		const installer = opts.ojInstaller ?? ((dir: string) => vendorCommand(path.dirname(dir), { force: false }));
		await installer(binDir);
		report.created.push("bin/{oj,plugins/,devkit/}（release 下载）");
	}

	// 3.5) 凭据密封（oj v0.1.33）：把模板里的明文 jwt_secret 换成 ENC[...]。
	//      oj 不可用/不支持 secret → 保留明文并告警（init 不因加密失败而失败）
	await sealJwtSecret(destDir, report, opts.seal);

	// 4) devkit 分发：agent skill（与 vendor 同一同步出口 syncOjDevkit：bin/devkit 全量
	//    .md **覆盖**进 .claude/skills/oj-api-dev——文档随 oj 版本同步，见计划 20261103-1020）
	//    + 全局类型（UPG-02a：bin/devkit/global.d.ts 为单一真源，覆盖+备份 .bak；
	//    首装刚由模板拷入的 global.d.ts 直接替换，不产无意义 .bak；bin/devkit 缺失时保留模板副本）
	const devkitStatus = syncOjDevkit(destDir, binDir);
	if (devkitStatus.ok)
		report.created.push(`.claude/skills/oj-api-dev（oj devkit 文档已同步 ${devkitStatus.files.length} 个文件）`);
	else
		report.skipped.push(".claude/skills/oj-api-dev（bin/devkit 缺失，跳过）");
	syncOjGlobalTypes(destDir, binDir, undefined, { backup: !report.created.includes("global.d.ts") });

	// 4b) ojm 模块开发 skill 分发：从 cli 包内置 devkit（prepack 同步的
	//     docs/devkit）拷到 .claude/skills/ojm-module-dev/；已存在则幂等跳过。
	const cliDevkit = path.join(cliRoot, "devkit");
	if (fs.existsSync(path.join(cliDevkit, "SKILL.md"))) {
		const ojmSkillDir = path.join(destDir, ".claude/skills/ojm-module-dev");
		fs.mkdirSync(ojmSkillDir, { recursive: true });
		// 企微两本手册随之分发——它们讲的是「怎么把一个已经写好的连接器接上真实企业」，
		// 业务工程拿到模板后自助完成对接要用，不能只留本仓：
		//   · `wecom-daikaifa.md`  企业微信代开发（服务商模板）：凭据清单 + 用户/开发/部署三视角；
		//   · `wecom-internal-app.md` 企业内部应用（自建）：五项 corp 凭据 + 验证并接入 + 共存。
		//   · `publish-walkthrough.md` 方案包发布全流程（新手照做版）：打包/签名/CDN/安装一条链。
		//   · `newcomer.md` 新人上路线：脚手架 → 建模块 → 自包含 → 编译 → 发布 → 升级主路径，
		//     第一天到第一个方案包的顺序书，细节按章号指向 manual.md / publish-walkthrough.md。
		//   · `runtime-api-reference.md` `@oj-module/runtime` 导出 API 专题：按用途列全导出符号
		//     （认证/用户/RBAC/组件/hooks/store/工具），模块作者速查用什么、避什么红线。
		//   · `solution-selfcheck.md` 方案自查与修复手册：跨请求状态串味的症状、自查清单、
		//     三种修复方案与发布包处置——方案作者/接手人拿到模板后自助排障要用。
		for (const name of ["SKILL.md", "manual.md", "README.md", "runtime-api-reference.md", "wecom-daikaifa.md", "wecom-internal-app.md", "publish-walkthrough.md", "newcomer.md", "solution-selfcheck.md", "config-table.md"])
			copyIfAbsent(path.join(cliDevkit, name), path.join(ojmSkillDir, name), report);
	}
	else {
		report.skipped.push(".claude/skills/ojm-module-dev（cli 内置 devkit 缺失，跳过）");
	}

	// 5) package.json：不存在则生成；已存在则合并补缺（scripts/devDeps/pnpm
	// 只补缺失键，既有内容永不覆盖——0.1.0 发布实测：用户常先建最小
	// package.json 装 cli，整体跳过会让 pnpm dev 无脚本可用）
	const pkgPath = path.join(destDir, "package.json");
	if (fs.existsSync(pkgPath)) {
		const before = fs.readFileSync(pkgPath, "utf-8");
		const merged = mergePackageJson(JSON.parse(before), generatePackageJson(cliRoot, projectName));
		const after = `${JSON.stringify(merged, null, "\t")}\n`;
		if (after !== before) {
			fs.writeFileSync(pkgPath, after);
			report.created.push("package.json（合并补缺）");
		}
		else {
			report.skipped.push("package.json");
		}
	}
	else {
		fs.writeFileSync(
			pkgPath,
			`${JSON.stringify(generatePackageJson(cliRoot, projectName), null, "\t")}\n`,
		);
		report.created.push("package.json");
	}

	// 5b) pnpm-workspace.yaml：模板对全新工程已落盘；pnpm v11 会在首次
	// install 时自动生成该文件（含 esbuild 审批占位行），copyTemplates
	// 的「已存在即跳过」会把审批挡在门外（0.1.0 发布实测）——必须合并
	ensureAllowBuilds(destDir, report);

	// 5c) .gitignore：模板自带一份（模板兼作可运行 demo 用），但 npm/pnpm pack
	//     会剥离 `.gitignore` 点文件（npm-packlist always-exclude，`files` 字段
	//     绕不过），收录进 init.include.yaml 只会让安装包缺文件、readInitInclude
	//     fail-fast 把整个 init 打挂（0.2.5 发布实测：目标目录只剩空壳）——
	//     与 pnpm-workspace.yaml 同型，改由 init 现场生成
	ensureGitignore(destDir, report);

	// 5d) 旧布局冲突提示：0.2.54 起因/app 同时承载前端聚合模块与后端模块。
	//     init 只补缺不删除——老工程重跑 init 会同时留下旧目录：
	//       · src/<name>/web 与 src/app/web 同名路由注册两遍（菜单重复）；
	//       · src/<name>/api 与 src/app/api/<name> 模块名重复（ojm 扫描直接报错）。
	const mergedWeb = path.join(destDir, "src", "app", "web", "entry.ts");
	const mergedApi = path.join(destDir, "src", "app", "api");
	if (fs.existsSync(mergedWeb) || fs.existsSync(mergedApi)) {
		const appModules = ["home", "login", "personal-center", "notification", "system", "_platform", "auth", "web"];
		const oldWeb = appModules.filter(name => fs.existsSync(path.join(destDir, "src", name, "web", "entry.ts")));
		if (oldWeb.length > 0)
			report.warnings.push(`检测到旧布局的前端模块目录（${oldWeb.map(n => `src/${n}/web`).join("、")}）与新聚合模块 src/app/web 并存——路由会重复注册。请手工删除这些旧 web 目录。`);
		const oldApi = appModules.filter(name =>
			fs.existsSync(path.join(destDir, "src", name, "api", "manifest.yaml"))
			&& fs.existsSync(path.join(mergedApi, name, "manifest.yaml")));
		if (oldApi.length > 0)
			report.warnings.push(`检测到旧布局的后端模块目录（${oldApi.map(n => `src/${n}/api`).join("、")}）与新位置 src/app/api/<name> 同名——模块名重复会让 ojm 扫描报错。请手工删除这些旧 api 目录。`);
	}

	console.log(`[ojm] init 完成：${destDir}`);
	console.log(`[ojm]   新增 ${report.created.length} 项，跳过（已存在）${report.skipped.length} 项`);
	for (const item of report.skipped)
		console.log(`[ojm]   · 跳过 ${item}`);
	for (const item of report.warnings)
		console.warn(`[ojm]   ! ${item}`);
	console.log("[ojm] 下一步：pnpm install && pnpm dev（登录 superadmin / aA123456，角色账号见 devkit 手册 §1.1）");
}

/** 随站 bundle 落位结果：拷入 cdn/ 的 tgz 文件名清单 */
export interface PlacedBundles {
	files: string[]
}

/**
 * 随站第一方 bundle 落位核心（init 与 `ojm upgrade` S5 共用，计划 20261210-0922）：
 * 把 bundlesDir 的 <name>-<version>.tgz(+sig) 拷入 <destDir>/cdn/，并重写 bundles.json
 * 意图标记（站点启动后经 oj-market converge 端点对账收敛——上拉不下拉）。
 *
 * 返回 null = bundle 源缺失或为空：「发布未内置 bundle」的合法态（如源码仓直跑），
 * 调用方决定呈现（init 记 warning；upgrade 记跳过行）。
 */
export function placeBundledSolutions(destDir: string, bundlesDir: string): PlacedBundles | null {
	if (!fs.existsSync(bundlesDir))
		return null;
	const files = fs.readdirSync(bundlesDir).filter(f => f.endsWith(".tgz")).sort();
	if (files.length === 0)
		return null;
	const cdnDir = path.join(destDir, "cdn");
	fs.mkdirSync(cdnDir, { recursive: true });
	const entries: { name: string, version: string, file: string }[] = [];
	for (const file of files) {
		fs.copyFileSync(path.join(bundlesDir, file), path.join(cdnDir, file));
		const sig = `${file}.sig`;
		if (fs.existsSync(path.join(bundlesDir, sig)))
			fs.copyFileSync(path.join(bundlesDir, sig), path.join(cdnDir, sig));
		// name/version 自文件名解析（bundle 命名纪律 <name>-<version>.tgz，同 download 段正名口径）；
		// version 以数字开头取最后一个连字符切分（name 本身可含连字符，如 oj-market）
		const m = file.match(/^(.+)-(\d[0-9A-Za-z.+-]*)\.tgz$/);
		entries.push({ name: m?.[1] ?? file.replace(/\.tgz$/, ""), version: m?.[2] ?? "", file });
	}
	fs.writeFileSync(path.join(cdnDir, "bundles.json"), `${JSON.stringify({ solutions: entries }, null, "\t")}\n`);
	return { files };
}

/**
 * init 侧包装（Phase B T3b）：市场 UI 是随站第一方方案包，不进脚手架源码，缺 bundle 则
 * converge 无包可装、市场永远「出厂未装」（默认 init 漏装 oj-market 的根因）——
 * 交互式与 --yes 都落位，保证脚手架出厂即装。
 */
function placeBundledSolutionsForInit(destDir: string, opts: InitOptions, report: InitReport, cliRoot: string): void {
	const bundlesDir = opts.bundlesDir ?? path.join(cliRoot, "shell-dist", "bundles");
	const placed = placeBundledSolutions(destDir, bundlesDir);
	if (placed) {
		report.created.push(`cdn/ 随站方案包 ${placed.files.length} 个 + 意图标记 bundles.json`);
		return;
	}
	if (!fs.existsSync(bundlesDir))
		report.warnings.push("随站方案包缺失（shell-dist/bundles 不在——发布流水线未内置 bundle）：市场保持出厂未装，可经市场页或 `ojm install` 手动安装");
	else
		report.warnings.push("随站方案包目录为空（shell-dist/bundles 无 tgz）：市场保持出厂未装");
}

/** 默认密封器：bin/oj secret keygen + seal（失败返回 null，不抛） */
const defaultSealer: Sealer = async (destDir, plainSecret) => {
	const ojBin = resolveOjBin(destDir);
	if (!fs.existsSync(ojBin))
		return null;
	const keysDir = resolveCertDir(destDir);
	const publicKey = path.join(keysDir, "secrets-public.pem");
	try {
		fs.mkdirSync(keysDir, { recursive: true });
		execFileSync(ojBin, ["secret", "keygen", "--out-dir", keysDir], { stdio: "pipe" });
		// 明文经 stdin 传入：命令行参数会进 shell history 与 ps（手册 §10 明确要求）
		const out = execFileSync(ojBin, ["secret", "seal", "-k", publicKey], {
			input: plainSecret,
			encoding: "utf-8",
			stdio: ["pipe", "pipe", "pipe"],
		});
		const sealed = out.trim();
		return sealed.startsWith("ENC[") ? sealed : null;
	}
	catch {
		return null;
	}
};

/**
 * 把 config.yaml 的明文 `auth.jwt_secret` 换成 `ENC[...]`（oj v0.1.33 凭据密封），
 * 并补 `secrets:` 段指向私钥。失败一律降级为明文 + 告警——init 不因加密失败而失败。
 */
async function sealJwtSecret(destDir: string, report: InitReport, seal: Sealer = defaultSealer): Promise<void> {
	const configPath = resolveConfigPath(destDir);
	if (!fs.existsSync(configPath))
		return;
	const text = fs.readFileSync(configPath, "utf-8");
	const match = /^(?<indent>\s*)jwt_secret:\s*(?<value>"?[0-9a-f]{16,}"?)/m.exec(text);
	if (!match?.groups)
		return; // 已密封（ENC[…]）或被人工改过 → 不动
	const plain = match.groups.value.replaceAll("\"", "");
	const sealed = await seal(destDir, plain);
	if (!sealed) {
		console.warn("[ojm] ⚠️ 未能密封 jwt_secret（oj 缺失或不支持 secret）——config.yaml 里仍是明文，生产部署前请手动密封：oj secret keygen/seal（手册 §10）。");
		return;
	}
	const next = text.replace(match[0], `${match.groups.indent}jwt_secret: "${sealed}"`);
	// secrets 段：私钥只放部署机，路径相对 config 目录（config.yaml 同级）
	const withSecrets = `${next.trimEnd()}\nsecrets:\n  private_key_path: ./config/secrets-private.pem\n  public_key_path: ./config/secrets-public.pem\n`;
	fs.writeFileSync(configPath, withSecrets);
	report.created.push("config/{secrets-private.pem,secrets-public.pem} + auth.jwt_secret 已密封（ENC[...]）");
}

/**
 * 递归拷贝模板；文本文件做占位符替换；已存在的目标文件一律跳过。
 *
 * 白名单语义（init.include.yaml）：清单内路径整棵拷贝；清单外一律不拷、不计入
 * created/skipped（demo 模块/模板自运行产物/元数据的大头在清单外）。清单外的
 * 目录仅在「有收录子孙」时才穿行（如 `src/`、`src/app/web/`——只收录了后者底下的
 * entry/locales/pages 等子项），穿行时未收录的子项继续被挡下。
 *
 * `restore`（--yes）：上游自治保护根（scaffold-guard.PROTECTED_ROOTS）内的
 * 已存在文件改为覆盖写入——这是默认方案的显式恢复入口，其余文件仍不覆盖。
 */
function copyTemplates(
	srcDir: string,
	destDir: string,
	placeholders: Record<string, string>,
	report: InitReport,
	include: Set<string>,
	rootDir: string,
	underIncluded = false,
	restore = false,
): void {
	for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
		const src = path.join(srcDir, entry.name);
		const dest = path.join(destDir, entry.name);
		// 跨平台：path.relative 在 Windows 返回反斜杠，而 include 集合与
		// hasIncludedDescendant 的前缀对比都用正斜杠，必须归一后再比，
		// 否则嵌套目录（src/app/api/<mod> 等）被误判为「未收录」整棵 skip。
		const srcRel = path.relative(rootDir, src).split(path.sep).join("/");
		const listed = include.has(srcRel);
		if (!underIncluded && !listed && !hasIncludedDescendant(include, srcRel))
			continue;
		if (entry.isDirectory()) {
			// 空目录不进工程：git 不跟踪空目录，模板里残留的空目录（如误建的
			// api/src/_shared）会被 oj build 当作缺 manifest.yaml 的模块 fail-fast
			if (!dirHasFiles(src))
				continue;
			fs.mkdirSync(dest, { recursive: true });
			copyTemplates(src, dest, placeholders, report, include, rootDir, underIncluded || listed, restore);
			continue;
		}
		// 恢复判定用 srcRel（模板相对 == 工程相对，已归一正斜杠）；destRel 是相对
		// 当前递归层 destDir 的短路径，只配做报告标签，做不了保护根判定
		const destRel = path.relative(destDir, dest);
		// 整目录收录时**夹带**的上游用例不随脚手架下发：它们 import vitest /
		// @testing-library 与上游 __tests__ 夹具，用户工程不装这些依赖，
		// pnpm typecheck 会整片报「找不到模块」（2026-11-12 演练实测：
		// src/app/web/system/pages/mcp/index.test.tsx 一处 7 错）。显式列进
		// 白名单的用例（tests/*.spec.ts）不受影响——那是随脚手架的回归资产。
		if (!listed && isUpstreamTestFile(entry.name)) {
			report.skipped.push(`${destRel}（上游用例）`);
			continue;
		}
		if (fs.existsSync(dest)) {
			if (restore && isProtectedRel(srcRel)) {
				writeTemplateFile(src, dest, placeholders);
				report.created.push(`恢复（--yes 覆盖）${srcRel}`);
				continue;
			}
			report.skipped.push(destRel);
			continue;
		}
		writeTemplateFile(src, dest, placeholders);
		report.created.push(destRel);
	}
}

/** 读模板 → 占位符替换 → 剥 demo-only 区间（创建/恢复/陈旧比对共用一条变换链） */
function renderTemplate(src: string, placeholders: Record<string, string>): string {
	let content = fs.readFileSync(src, "utf-8");
	for (const [token, value] of Object.entries(placeholders))
		content = content.replaceAll(token, value);
	return stripRegion(content, "demo-only");
}

/** 读模板 → 占位符替换 → 剥 demo-only 区间 → 落盘（创建与 --yes 恢复共用一条变换链） */
function writeTemplateFile(src: string, dest: string, placeholders: Record<string, string>): void {
	const content = renderTemplate(src, placeholders);
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.writeFileSync(dest, content);
}

/**
 * 上游自治的框架级文件：内容陈旧会让 `pnpm typecheck:api` 整片报错。
 * 2026-12-04 下游实锤：0.2.90 前首装的工程重跑 init 补缺，wecom-bot 新代码拷入
 * 而 global.d.ts 被「已存在永不覆盖」挡下，`bridge` 等后加的全局声明缺失报 4 条
 * tsc 错。这些文件与 tsconfig.paths.json 同属框架面，但存在用户手改的既成事实
 * → 覆盖前备份 .bak；用户扩展请在 types/ 下自建 .d.ts（枚举只数模板侧文件，
 * 用户新建文件天然不动，init 永不触碰）。
 */
const FRAMEWORK_OWNED_FILES = ["global.d.ts", "env.d.ts"];

/** 框架自治文件全名单：根两件常量 + 模板 types/ 递归枚举（模板新增声明自动纳入，名单不漂移） */
function frameworkOwnedFiles(templatesDir: string): string[] {
	const files = [...FRAMEWORK_OWNED_FILES];
	const walk = (dir: string, rel: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
			if (entry.isDirectory())
				walk(path.join(dir, entry.name), childRel);
			else if (entry.isFile())
				files.push(`types/${childRel}`);
		}
	};
	const typesDir = path.join(templatesDir, "types");
	if (fs.existsSync(typesDir))
		walk(typesDir, "");
	return files;
}

/** 框架自治文件陈旧刷新：与当前模板渲染结果不一致 → 备份 .bak 后覆盖；一致/缺失 → 零动作 */
function refreshFrameworkOwnedFiles(destDir: string, templatesDir: string, placeholders: Record<string, string>, report: InitReport): void {
	for (const rel of frameworkOwnedFiles(templatesDir)) {
		const src = path.join(templatesDir, rel);
		const dest = path.join(destDir, rel);
		// 缺失由模板拷贝面补缺（白名单内），这里只管陈旧
		if (!fs.existsSync(src) || !fs.existsSync(dest))
			continue;
		const devkitDts = rel === "global.d.ts" ? readDevkitGlobalDts(path.join(destDir, "bin")) : null;
		const rendered = devkitDts ?? renderTemplate(src, placeholders);
		if (fs.readFileSync(dest, "utf-8") === rendered)
			continue;
		fs.copyFileSync(dest, `${dest}.bak`);
		fs.writeFileSync(dest, rendered);
		report.created.push(`${rel}（框架声明已刷新，旧版备份 ${rel}.bak）`);
		report.warnings.push(`${rel} 属框架自治文件，本次已覆盖刷新；用户扩展请移到 types/ 目录（init 永不触碰），旧版见 ${rel}.bak`);
	}
}

/** srcRel 是否为白名单里某条收录路径的祖先目录——决定清单外目录要不要穿行 */
function hasIncludedDescendant(include: Set<string>, srcRel: string): boolean {
	const prefix = `${srcRel}/`;
	for (const p of include) {
		if (p.startsWith(prefix))
			return true;
	}
	return false;
}

/** 目录（递归）是否含至少一个文件——空目录判定供 copyTemplates 跳过用 */
function dirHasFiles(dir: string): boolean {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.isFile())
			return true;
		if (entry.isDirectory() && dirHasFiles(path.join(dir, entry.name)))
			return true;
	}
	return false;
}

/**
 * 从脚手架产出的 openapi.json 里删掉未进白名单的 api 模块端点。
 *
 * 模板的 openapi.json 是「全量演示工程」的产物，含 demo-only 模块（demo/home）
 * 的端点；这些模块的文件不拷进新工程，契约里留着它们会让 `ojm api --check`
 * 一上手就报「openapi 多」（有契约无 handler）。故只保留白名单内 api 模块
 * 名下的 `/api/<mod>/` 路径，其余裁掉——契约与脚手架实际模块严格一致。
 */
function pruneUnincludedApiPaths(destDir: string, include: Set<string>, report: InitReport): void {
	// 只裁本次新建的 openapi.json：init 是幂等补缺，不改动既有工程文件
	if (!report.created.includes("openapi.json"))
		return;
	// 白名单里的 api 侧条目决定「脚手架有哪些后端模块」：
	// 平铺 `src/<name>/api` 与聚合容器 `src/app/api/<name>` 都要认。
	const mods = new Set([...include]
		.map(p => /^src\/([^/]+)\/api$/.exec(p)?.[1] ?? /^src\/[^/]+\/api\/([^/]+)$/.exec(p)?.[1])
		.filter((m): m is string => !!m));
	if (mods.size === 0)
		return;
	const openapiPath = path.join(destDir, "openapi.json");
	const doc = JSON.parse(fs.readFileSync(openapiPath, "utf-8")) as {
		paths?: Record<string, unknown>
		tags?: { name?: string }[]
	};
	const paths = doc.paths ?? {};
	const dropped = Object.keys(paths).filter((p) => {
		const mod = /^\/api\/([^/]+)\//.exec(p)?.[1];
		return !!mod && !mods.has(mod);
	});
	if (dropped.length === 0)
		return;
	for (const p of dropped)
		delete paths[p];
	// 顶层 tags 也要同步：只裁路径会留下指向不存在模块的 tag（契约自相矛盾，
	// oj openapi 重产时又会消失，属 drift 噪声）。
	if (Array.isArray(doc.tags))
		doc.tags = doc.tags.filter(t => typeof t.name !== "string" || mods.has(t.name));
	fs.writeFileSync(openapiPath, `${JSON.stringify(doc, null, "\t")}\n`);
	report.created.push(`openapi.json 裁掉未收录 api 模块端点 ${dropped.length} 条`);
}

/**
 * 删除文本里的 `#region <name>` … `#endregion` 区间（含标记行本身）。
 * 用于把模板内置的 demo-only 模块条目从脚手架产出的配置里剥离，避免留下
 * 指向未拷贝文件的死条目。标记写不成对时原样返回，不做猜测。
 */
function stripRegion(text: string, name: string): string {
	const lines = text.split("\n");
	const start = new RegExp(`^\\s*//\\s*#region\\s+${name}\\b`);
	const end = /^\s*\/\/\s*#endregion\b/;
	const kept: string[] = [];
	let inRegion = false;
	for (const line of lines) {
		if (inRegion) {
			if (end.test(line))
				inRegion = false;
			continue;
		}
		if (start.test(line)) {
			inRegion = true;
			continue;
		}
		kept.push(line);
	}
	return inRegion ? text : kept.join("\n");
}

function copyIfAbsent(src: string, dest: string, report: InitReport): void {
	if (fs.existsSync(dest)) {
		report.skipped.push(path.basename(dest));
		return;
	}
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.copyFileSync(src, dest);
	report.created.push(path.relative(process.cwd(), dest) || path.basename(dest));
}

/**
 * 新工程 .gitignore：不存在则生成；已存在则幂等跳过（用户规则永不覆盖）。
 *
 * 必须与 templates/.gitignore **逐字节一致**（模板兼作可运行 demo，ignore 的是
 * 同一套现场产物）。不随模板拷贝——npm/pnpm pack 剥离 `.gitignore`，详见
 * initProject 5c；改模板 .gitignore 时同步改这里，守卫：
 * tests/cli/init.test.ts「脚手架 .gitignore 与模板逐字节一致」。
 */
const SCAFFOLD_GITIGNORE = `node_modules/
bin/
.ojm-tmp-*
.ojm-dev-config.sqlite
# ojm upgrade 的备份目录（升级前 tracked 文件快照，供回滚；绝不入仓）
.ojm-upgrade/
# ojm preview 的派生 config（临时产物，进程退出即删；见 preview-config.ts）
.ojm-preview.yaml
# e2e 临时把注释态 canonical_origin 解注后留下的备份（globalTeardown 会自动还原，崩溃残留防误签）
config.yaml.e2e-bak
# 本目录同时是可运行工程（pnpm dev/build），产物一律不签入、也不进发布包；
# 未忽略会让 \`pnpm pack\` 把 dist/web 的 sourcemap 打进 tarball（发布清单测试钉面）
# 布局：config.yaml 在工程根（\`src/<name>/{api,web}\`），故 db/日志/证书都相对工程根
db.sqlite
db.sqlite-shm
db.sqlite-wal
logs/
# 现场签发的开发证书（ojm dev 缺证时自动签发，见 oj-cert.ts）；私钥绝不入仓
config/*.pem
config/cert.jws
# 开发态本地覆盖层（方案 A'）：dev 自动供给的本机密钥 + dev jwt_secret；git 不跟踪
config.local.yaml
# ojm build 产物：站点 dist/web + 后端 release dist/api
dist/
# 本地模拟 CDN 的产物一律不签入、不进发布包；cdn/README.md 是唯一例外（随模板发布）
cdn/*.tgz
cdn/*.sig
cdn/bundles.yaml
cdn/manifests.yaml
.ojm-dev-converge-tokens.json
`;

function ensureGitignore(destDir: string, report: InitReport): void {
	const gitignorePath = path.join(destDir, ".gitignore");
	if (fs.existsSync(gitignorePath)) {
		report.skipped.push(".gitignore");
		return;
	}
	fs.writeFileSync(gitignorePath, SCAFFOLD_GITIGNORE);
	report.created.push(".gitignore");
}

/**
 * 确保工程根 pnpm-workspace.yaml 的 allowBuilds 含 `esbuild: true`。
 *  - 文件不存在（本函数即唯一来源，见下）→ 按 SCAFFOLD_WORKSPACE_YAML 生成
 *  - pnpm v11 自动生成的占位行（"set this to true or false"）→ 填 true
 *  - 有 allowBuilds 段无 esbuild 行 → 段内追加
 *  - 无 allowBuilds 段 → 文末追加整段
 *  - 显式 `esbuild: false` → 用户的选择，尊重不动
 *
 * 本文件由 init 生成而非模板拷贝：模板目录本身是根 workspace 的成员，若带一份
 * pnpm-workspace.yaml，pnpm 会就近把它当 workspace 根，`cd templates && pnpm i`
 * 就找不到父级 catalog（ERR_PNPM_CATALOG_ENTRY_NOT_FOUND_FOR_SPEC）。
 */
const SCAFFOLD_WORKSPACE_YAML = `# 由 ojm init 生成。
# pnpm v11 起构建审批只读 pnpm-workspace.yaml（package.json 的 pnpm 字段
# 已废弃）。缺了 allowBuilds，esbuild 的 postinstall 会被默认拦截，之后所有
# pnpm 命令报 ERR_PNPM_IGNORED_BUILDS。
allowBuilds:
  esbuild: true

# @oj-module/cli 经 catalog: 拉 @redocly/cli，而 catalog 只作用于 workspace
# 自有 package.json 的依赖，对 cli（外部包）的 catalog: 传递依赖无效；不钉的话
# 会漂到 latest，撞本机 minimumReleaseAge 供应链策略被拒
# （ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION）。钉到 cli 实测通过的 2.51.0。
overrides:
  '@redocly/cli': 2.51.0
`;

function ensureAllowBuilds(destDir: string, report: InitReport): void {
	const yamlPath = path.join(destDir, "pnpm-workspace.yaml");
	if (!fs.existsSync(yamlPath)) {
		fs.writeFileSync(yamlPath, SCAFFOLD_WORKSPACE_YAML);
		report.created.push("pnpm-workspace.yaml（构建审批 + redocly 钉版）");
		return;
	}
	let content = fs.readFileSync(yamlPath, "utf-8");
	if (/^\s+esbuild:\s*(?:true|false)\s*$/m.test(content)) {
		if (/^\s+esbuild:\s*true\s*$/m.test(content))
			report.skipped.push("pnpm-workspace.yaml（allowBuilds 已含 esbuild）");
		else
			report.skipped.push("pnpm-workspace.yaml（esbuild: false 为用户显式选择，不动）");
		return;
	}
	if (/^\s+esbuild:\s*set this to true or false\s*$/m.test(content)) {
		content = content.replace(/^(\s+)esbuild:\s*set this to true or false\s*$/m, "$1esbuild: true");
	}
	else if (/^allowBuilds:\s*$/m.test(content)) {
		content = content.replace(/^allowBuilds:\s*$/m, "allowBuilds:\n  esbuild: true");
	}
	else {
		content = `${content.replace(/\s*$/, "")}\nallowBuilds:\n  esbuild: true\n`;
	}
	fs.writeFileSync(yamlPath, content);
	report.created.push("pnpm-workspace.yaml（合并 esbuild 构建审批）");
}

/**
 * 依赖版本钉死（审阅记录二 F5）：workspace 协议与 catalog 协议在外部工程
 * 不可解析——cli/runtime 取真实安装/包版本，共享依赖取宿主 versions.json
 * （版本矩阵真源），缺项回退 "*" 并告警。
 *
 * 钉版数据源（P1 起宿主并入 cli）：cli 内置 `shell-dist/versions.json`
 * （构建产物）→ cli 内置 `vendor/host-versions.json`（prepack 同步的快照，
 * shell-dist 尚未构建时兜底）。
 */
export function resolveVersionMatrix(cliRoot: string): { matrix: Record<string, string> } {
	const shellDist = path.join(cliRoot, "shell-dist");
	if (fs.existsSync(path.join(shellDist, "versions.json")))
		return { matrix: readHostVersions(shellDist) };
	const bundled = JSON.parse(fs.readFileSync(path.join(cliRoot, "vendor/host-versions.json"), "utf-8"));
	return { matrix: bundled.matrix };
}

/** 合并补缺：scripts/devDependencies 只补缺失键，既有内容不动 */
function mergePackageJson(existing: Record<string, any>, generated: Record<string, any>): Record<string, any> {
	const merged = { ...existing };
	merged.scripts = { ...generated.scripts, ...existing.scripts };
	merged.devDependencies = { ...generated.devDependencies, ...existing.devDependencies };
	return merged;
}

/** 生成脚手架 package.json（导出供守卫测试：scripts ⊆ 模板 scripts，防双写漂移） */
export function generatePackageJson(cliRoot: string, projectName: string) {
	const { matrix: hostVersions } = resolveVersionMatrix(cliRoot);
	const cliPkg = JSON.parse(fs.readFileSync(path.join(cliRoot, "package.json"), "utf-8"));

	const pin = (name: string): string => {
		const version = hostVersions[name];
		if (version)
			return version;
		console.warn(`[ojm] ⚠️ ${name} 未在宿主 versions.json 中，模板回退 "*"（安装后请手动钉版本）`);
		return "*";
	};

	const devDeps: Record<string, string> = {
		"@oj-module/cli": cliPkg.version,
		// runtime 必须显式声明：生成的 __client 与 web 模块直接 import
		// `@oj-module/runtime`（契约层在 oj handler 的 .schema/.response 上，
		// 经 openapi.json 进 client，不再经过 runtime/contract 的 Node 侧求值）。
		"@oj-module/runtime": pin("@oj-module/runtime"),
		"@ant-design/icons": pin("@ant-design/icons"),
		// system 模块 menus 页拖拽排序用到——仅取**类型**（运行时由宿主提供单体）
		"@dnd-kit/core": pin("@dnd-kit/core"),
		"@dnd-kit/sortable": pin("@dnd-kit/sortable"),
		"@dnd-kit/utilities": pin("@dnd-kit/utilities"),
		// personal-center 的 ProForm 用到——仅取**类型**（运行时由宿主 importmap 提供单例）
		"@ant-design/pro-components": pin("@ant-design/pro-components"),
		// system 模块页面数据层 + i18n 类型（TFunction）用到——仅取**类型**（运行时由宿主提供单例）
		"@tanstack/react-query": pin("@tanstack/react-query"),
		"@types/react": pin("@types/react"),
		"antd": pin("antd"),
		"i18next": pin("i18next"),
		// home 首页图表演示用到——仅取**类型**（运行时由宿主 importmap 提供单例）
		"dayjs": pin("dayjs"),
		"echarts": pin("echarts"),
		"echarts-for-react": pin("echarts-for-react"),
		"react": pin("react"),
		"react-countup": pin("react-countup"),
		"react-dom": pin("react-dom"),
		"react-i18next": pin("react-i18next"),
		"react-router": pin("react-router"),
		"typescript": pin("typescript"),
	};
	// 版本矩阵没有的包回退 "*"：不该默默发生，统一提示一次
	const unpinned = Object.entries(devDeps).filter(([, v]) => v === "*");
	if (unpinned.length > 0) {
		console.warn(
			`[ojm] ⚠️ 以下依赖未在宿主 versions.json 中，请安装后手动钉版本：${unpinned.map(([n]) => n).join(", ")}`,
		);
	}

	return {
		name: projectName,
		type: "module",
		private: true,
		scripts: {
			"dev": "ojm dev",
			"build": "ojm build",
			"preview": "ojm preview",
			"info": "ojm info",
			"typecheck": "tsc --noEmit -p tsconfig.json",
			// typecheck:api 指向 src/tsconfig.json（后端工程面，白名单收录）——
			// 早期生成器漏发这条（与模板双写漂移），补上并钉守卫测试
			"typecheck:api": "tsc --noEmit -p src/tsconfig.json",
			// 多方案（phase 2/3）：打包全部用户方案（自带自动排除）/ 生成新方案骨架
			"bundle": "ojm build --bundle",
			"new": "ojm new",
		},
		devDependencies: devDeps,
	};
}
