// 方案包构建（P1-11，`ojm build --bundle`）：bundle 级契约校验（fail-fast 先于打包）
// → 组装 tgz 内布局（契约 §2.9）→ 确定性打包（C2-32）+ sha256。
// bundle 级契约文件名：解决方案优先 `solution.yaml`；旧方案回退 `manifest.yaml`。
// 之所以用 solution.yaml 而非根目录 manifest.yaml：oj 按 `manifest.yaml` 枚举发现 api 后端模块
// （模块级 `src/<name>/api/manifest.yaml`），根目录再放一份 bundle 契约会污染后端的「搜索枚举」，
// 让 oj 误把 bundle 契约当 api 模块——故用独立文件名隔开两条枚举（避免后端搜索枚举与 bundle 冲突）。
//
// 多方案（2026-10-22，docs/plans/2026-10-22-1640-multi-solution-bundle-design.md）：
// 一个脚手架可有多份用户方案，各自一份模块级契约。契约解析优先级矩阵：
//   --bundle <name> → src/<name>/solution.yaml（无则 manifest.yaml 回退）；
//                     未命中再比对工程根契约的 name === <name>；都不中 → 报错。
//                     内置名拒绝（第一方请在框架仓模板工程打包——那里无 builtin 清单）。
//   无参 + 工程根契约 → 只打根契约，src 契约被跳过打 hint。根 solution.yaml 场景与旧行为
//                     逐字节一致；根 manifest.yaml 与 src 模块契约并存时旧版取 src 契约
//                     （旧优先级 ②>③）、现取根契约——多方案矩阵定版「根压 src」（B11）。
//   无参 + 无根契约   → 收集全部非内置模块级契约逐个打包；
//                     零份用户契约 → 友好报错指向 `ojm new`
//   模块级契约强校验 name === 目录名（B8；跨契约查重因 B8 不可达已不实现，见计划文档 B7 决策）。
//   两段式：全部校验（纯读零写盘）先于全部组装——校验失败 dist/ 零增量，
//   发布者不会把半截批次直接推上市场（remote-push 整包推送，服务端 pair 校验落库）。
//
// 组装映射（对齐 P1-9 staging copy 源一层定版，unpack 布局即安装器 extract 段消费面）：
//   <project>/solution.yaml | manifest.yaml          → 工程根契约（旧单方案写法）
//   <project>/src/<模块>/solution.yaml | manifest.yaml → 模块级契约（绝不进 <模块>/api/，§1.2 红线）
//   任一处均 → <name>-<version>/manifest.yaml（Form A；tgz 内名固定为 manifest.yaml）
//   <project>/dist/api/<name>-<version>/        → <name>-<version>/api/<name>-<version>/（oj build 产物原样，C2-31 分层核对）
//   <project>/dist/web/modules/<name>/          → <name>-<version>/web/modules/<name>/（只入包方案自己的模块；
//                                                 web.entry/css 存在性复核）
// 红线：modules.json 禁入包（C2-31——该清单由安装器在目标站点 upsert，防覆盖宿主清单）；
// 文件面契约（tables↔schema.yaml、locales 双语齐备）构建期 fail-fast（契约 §4.1 构建列）。
import type { ProjectLayout } from "./layout";
import fs from "node:fs";
import path from "node:path";

import { parse, stringify } from "yaml";
import { readModuleDefinition } from "./build";
import { readBuiltinModules } from "./builtin";
import { createDeterministicTgz } from "./deterministic-tar";
import { apiSrcOf, resolveLayout, webSrcOf } from "./layout";
import { assertValidSolutionName, checkLocalesComplete, checkTablesAgainstSchema, isReferenceApiForm, NAME_RE, parseManifest, referencedI18nKeys, validateContract } from "./manifest-contract";
import { deriveManifestRoutes, reconcileManifestRoutes } from "./manifest-routes-derive";
import { checkSolutionReadiness, isReadinessStrict, reportReadinessFindings } from "./solution-readiness-guard";

export interface BundleBuildResult {
	tgz: string
	sha256: string
	name: string
	version: string
}

/**
 * 方案名正则（`--bundle <name>` / `ojm new <name>` 入口校验共用，DRY）：
 * 与契约 C2-01 同一条（小写字母开头 kebab-case，≤64）——入口先校验，
 * 契约校验再做正式判罚；挡住 ../ 路径穿越与引号/换行注入。
 * 校验函数本体在 manifest-contract.ts（new 入口不拖入打包模块图），此处 re-export 兼容既有引用。
 */
export const SOLUTION_NAME_RE = NAME_RE;
export { assertValidSolutionName } from "./manifest-contract";

/** 打包目标：一份契约 = 一个方案包 */
interface BundleTarget {
	/** 契约文件路径（solution.yaml 或 manifest.yaml） */
	contractPath: string
	/** 模块级契约所在 src/<name> 目录名（工程根契约为 undefined） */
	moduleDir?: string
}

// 方案包目录拷贝：排除点文件——dist 产物目录里的运行期旁车（.ojm-module.json，installed-merge
// 写入）若被 swept 进包，装过的工程重发包字节即漂移（.sig canon 绑 sha256，服务端按换签 409 拒），
// 「同字节重传幂等」承诺破裂（2026-11-07 drill3 实锤）。
function copyPackageDir(src: string, dest: string): void {
	// 点文件是运行期旁车（.ojm-module.json 等）不入包；但私钥/凭证是入包红线，
	// 必须先硬拒再过滤——否则 .env 系被过滤器静默吞掉，红线形同虚设（P2-4）。
	assertNoForbiddenMembers(src);
	fs.cpSync(src, dest, {
		recursive: true,
		filter: s => !path.basename(s).startsWith("."),
	});
}

/**
 * 收集模块级契约（`src/<name>/` 根下，solution.yaml 优先于 manifest.yaml 回退；
 * 绝不进 `<模块>/api/`——与 oj 的 api 枚举撞车红线，§1.2）。按目录名排序保证确定性。
 */
function collectModuleContracts(projectRoot: string): BundleTarget[] {
	const srcDir = path.join(projectRoot, "src");
	if (!fs.existsSync(srcDir))
		return [];
	const out: BundleTarget[] = [];
	for (const e of fs.readdirSync(srcDir, { withFileTypes: true })) {
		if (!e.isDirectory() || e.name.startsWith("."))
			continue;
		const dir = path.join(srcDir, e.name);
		const sol = path.join(dir, "solution.yaml");
		const man = path.join(dir, "manifest.yaml");
		if (fs.existsSync(sol))
			out.push({ contractPath: sol, moduleDir: e.name });
		else if (fs.existsSync(man))
			out.push({ contractPath: man, moduleDir: e.name });
	}
	out.sort((a, b) => (a.moduleDir! < b.moduleDir! ? -1 : a.moduleDir! > b.moduleDir! ? 1 : 0));
	return out;
}

/** 读契约 name 用于优先级矩阵的快速比对（坏契约不在此处报错——planBundle 会给正式错误） */
export function peekContractName(contractPath: string): string | undefined {
	try {
		const parsed = parseManifest(fs.readFileSync(contractPath, "utf8"));
		return parsed.ok ? (parsed.manifest.name as string) : undefined;
	}
	catch {
		return undefined;
	}
}

/**
 * 契约文件枚举（静默，零日志）：工程根契约（solution.yaml 优先于 manifest.yaml）
 * + 全部模块级契约 + 内置名单。消费方各自决定空集与提示的呈现——bundle 侧报错/hint，
 * 普通 build 门禁静默跳过。
 */
function collectContractTargets(projectRoot: string): { root?: string, module: BundleTarget[], builtin: Set<string> } {
	const builtin = readBuiltinModules(projectRoot);
	const module = collectModuleContracts(projectRoot);
	const rootSolution = path.join(projectRoot, "solution.yaml");
	const rootManifest = path.join(projectRoot, "manifest.yaml");
	const root = fs.existsSync(rootSolution) ? rootSolution : fs.existsSync(rootManifest) ? rootManifest : undefined;
	return { root, module, builtin };
}

/**
 * 契约解析复数化（优先级矩阵见文件头注释）。
 * 内置排除只是便利机制不是安全边界：伪造/删除名单的最坏后果在打包侧，
 * 安装侧信任链（签名 + 信任库，fail-closed）与它无关。
 */
export function resolveContractTargets(projectRoot: string, name?: string): BundleTarget[] {
	const { root: rootContract, module: moduleContracts, builtin } = collectContractTargets(projectRoot);

	// --bundle <name>：先按目录名选模块级契约，再比对根契约 name
	if (name !== undefined) {
		assertValidSolutionName(name, "--bundle <name>");
		const hit = moduleContracts.find(c => c.moduleDir === name);
		if (hit) {
			if (builtin.has(name)) {
				throw new Error(
					`[ojm] 「${name}」是框架自带方案，不参与用户打包。`
					+ "第一方发布请在框架仓模板工程打包（模板工程无内置名单，走全量打包路径）。",
				);
			}
			return [hit];
		}
		if (rootContract) {
			const rootName = peekContractName(rootContract);
			if (rootName === undefined) {
				throw new Error(
					`[ojm] 方案包构建失败：工程根契约 ${path.basename(rootContract)} 存在但无法解析`
					+ "（name 缺失或文件损坏）——请先修复它，或显式给出 src/<name>/solution.yaml。",
				);
			}
			if (rootName === name) {
				if (builtin.has(name)) {
					console.warn(
						`[ojm] ⚠️ 工程根契约 name「${name}」与框架自带方案同名——`
						+ "确认你要分发的是自有方案而非自带模块的构建产物。",
					);
				}
				return [{ contractPath: rootContract }];
			}
		}
		throw new Error(
			`[ojm] 方案包构建失败：未找到「${name}」的契约`
			+ `（期望 src/${name}/solution.yaml，或工程根契约 name === "${name}"）。`,
		);
	}

	// 无参 + 工程根契约：旧单方案行为零变化（根优先于一切模块级契约）
	if (rootContract) {
		if (moduleContracts.length > 0) {
			console.log(
				`[ojm] 工程根契约优先：跳过 src/ 下 ${moduleContracts.length} 份模块级契约`
				+ "（用 ojm build --bundle <name> 单独打包其中一份）",
			);
		}
		const rootName = peekContractName(rootContract);
		if (rootName !== undefined && builtin.has(rootName)) {
			console.warn(
				`[ojm] ⚠️ 工程根契约 name「${rootName}」与框架自带方案同名——`
				+ "确认你要分发的是自有方案而非自带模块的构建产物。",
			);
		}
		return [{ contractPath: rootContract }];
	}

	// 无参 + 无根契约：全部非内置模块级契约
	for (const c of moduleContracts.filter(c => builtin.has(c.moduleDir!)))
		console.log(`[ojm] 跳过框架自带方案：${c.moduleDir}（不参与用户打包）`);
	const userContracts = moduleContracts.filter(c => !builtin.has(c.moduleDir!));
	if (userContracts.length === 0) {
		throw new Error(
			"[ojm] 方案包构建失败：没有可打包的用户方案（脚手架自带方案不参与打包）。"
			+ "用 ojm new <name> 创建方案后再打包。",
		);
	}
	return userContracts;
}

/** 校验段产物：一份通过全部构建期校验、待组装的方案 */
interface BundlePlan {
	manifest: Record<string, unknown>
	contractPath: string
	moduleDir?: string
	name: string
	version: string
}

/**
 * 校验段（纯读、零写盘）：契约解析 → routes 派生 → 契约校验 → 文件面校验。
 * 模块级契约强校验 name === 目录名（--bundle <name> 按目录名选契约，
 * 产物定位/入口派生全用契约 name，两者不一致会打出名字与目录对不上的包）。
 */
async function planBundle(projectRoot: string, layout: ProjectLayout, target: BundleTarget): Promise<BundlePlan> {
	const parsed = parseManifest(fs.readFileSync(target.contractPath, "utf8"));
	if (!parsed.ok)
		throw new Error(`[ojm] 方案包构建失败：${parsed.error}`);
	const m = parsed.manifest;
	const name = m.name as string;

	if (target.moduleDir !== undefined && name !== target.moduleDir) {
		throw new Error(
			`[ojm] 方案包构建失败：${target.contractPath} 的 name「${name}」与目录名「${target.moduleDir}」不一致`
			+ "（module-root 下契约与模块同位同名）。",
		);
	}

	// R5：manifest.routes 由 entry.ts 路由 handle 自动派生（单一真源），覆盖手工书写。
	// 仅当 entry.ts 声明了 category 路由才覆盖；否则保留 manifest 既有 routes（未迁移方案兼容）。
	// entry 读不出来（如第三依赖未装）时软降级：沿用既有 routes，不阻断打包。
	const entryFile = path.join(webSrcOf(layout, name), "entry.ts");
	let entryDef: { routes?: unknown } | undefined;
	if (fs.existsSync(entryFile)) {
		try {
			const def = await readModuleDefinition(entryFile, projectRoot);
			entryDef = def;
			const derived = deriveManifestRoutes(def);
			const { routes, warnings } = reconcileManifestRoutes(
				Array.isArray(m.routes) ? m.routes : [],
				derived,
			);
			for (const w of warnings)
				console.warn(w);
			m.routes = routes;
		}
		catch (e) {
			console.warn(`[ojm] ⚠️ 无法从 entry.ts 派生 routes（${e instanceof Error ? e.message : String(e)}），沿用 manifest.yaml 既有 routes`);
		}
	}

	// 可运行性预警（office 2026-12-18 事故前移）：routes 空/无 category/权限码未声明/smoke 误探风险。
	// 用派生后的 m.routes（最终入包态）判定；warn-only，OJM_READINESS_STRICT=1 时 fail-fast。
	const readiness = await checkSolutionReadiness(m, layout, name, entryDef);
	if (readiness.length > 0) {
		const strict = isReadinessStrict();
		reportReadinessFindings(readiness, strict);
		if (strict)
			throw new Error(`[ojm] 方案包构建失败：可运行性门禁未通过（${readiness.length} 项，设 OJM_READINESS_STRICT=1）：\n${readiness.map(x => `- [${x.kind}] ${x.message}`).join("\n")}`);
	}

	const violations = validateContract(m);
	if (violations.length > 0) {
		throw new Error(`[ojm] 方案包构建失败：manifest.yaml 契约校验未通过（${violations.length} 项违规，全量列出）：\n${violations.map(x => `- ${x}`).join("\n")}`);
	}
	// R2.2：引用式 solution 提示——api.tables/api.deps 缺省 = 引用包内 manifest.yaml（非漏配）
	if (isReferenceApiForm(m.api)) {
		console.log(
			`[ojm] 引用式方案：api.tables/api.deps 缺省，引用包内 api/${String(m.name)}-${String(m.version)}/manifest.yaml`
			+ "（安装期 C2-31 复核其存在，依赖装配据其回读，非漏配）",
		);
	}
	const version = m.version as string;

	// 文件面契约（§4.1 构建列专属执行点；manifest 内在规则已在 validateContract 全量通过）
	const fileViolations = [
		...checkTables(m, layout, name),
		...checkLocales(m, layout, name),
	];
	if (fileViolations.length > 0) {
		throw new Error(`[ojm] 方案包构建失败：文件面契约未通过（${fileViolations.length} 项，全量列出）：\n${fileViolations.map(x => `- ${x}`).join("\n")}`);
	}

	// order <200 仅构建期 lint 警告不阻断（C2-17：框架项保留 <200 间隔带）
	const routes = Array.isArray(m.routes) ? m.routes as Record<string, unknown>[] : [];
	for (const r of routes) {
		const order = r.order;
		if (typeof order === "number" && order < 200) {
			console.warn(`[ojm] ⚠️ route「${String(r.path)}」order=${order} <200（框架项保留间隔带，建议 ≥200；仅警告不阻断）`);
		}
	}

	return { manifest: m, contractPath: target.contractPath, moduleDir: target.moduleDir, name, version };
}

/**
 * 组装段（写盘）：staging 单根 <name>-<version>/ → 红线自检 → 确定性 tgz + sha256。
 * 入包内容与 §11.1 一致：只组装本方案的模块产物（layout.apiDist/<name>-<version>/ 与
 * layout.distDir/modules/<name>/），模板/宿主模块不随包。
 */
async function assembleBundle(projectRoot: string, layout: ProjectLayout, plan: BundlePlan, outDir: string): Promise<BundleBuildResult> {
	const m = plan.manifest;
	const name = plan.name;
	const version = plan.version;

	// 3) 组装 staging：<name>-<version>/ 单根
	const staging = fs.mkdtempSync(path.join(projectRoot, ".ojm-bundle-"));
	try {
		const root = path.join(staging, `${name}-${version}`);
		fs.mkdirSync(root);
		// 落盘必须写「校验过的 plan.manifest」：R5 派生的 routes 只在内存 m 上，原样拷源契约会把派生结果丢掉（D6：安装 preflight C2-33 误拒 health）
		fs.writeFileSync(path.join(root, "manifest.yaml"), stringify(m));

		// api：oj build 产物原样入包（编译编排不在此重跑——作者先 oj build，本命令只校验与组装）
		if (m.api !== undefined) {
			const built = path.join(layout.apiDist, `${name}-${version}`);
			if (!fs.existsSync(built)) {
				throw new Error(`[ojm] 方案包构建失败：缺少 oj build 产物 ${path.relative(projectRoot, built)}（manifest 声明了 api 段；先对 api/ 运行 oj build，产物原样入包）`);
			}
			const layoutViolations = checkModuleManifest(built, name, version, m.summary as string);
			if (layoutViolations.length > 0) {
				throw new Error(`[ojm] 方案包构建失败：分层核对未通过（C2-31）：\n${layoutViolations.map(x => `- ${x}`).join("\n")}`);
			}
			copyPackageDir(built, path.join(root, "api", `${name}-${version}`));
		}

		// web：只入包方案自己的模块产物（web 段缺省 = 纯后端方案，整段跳过）。
		// 为何不是整树：dist/web/modules 里除本方案模块外还有脚手架模板模块（home/login/
		// personal-center/notification/system/oj-market…），而安装器 deployWeb 会把包内
		// web/modules 整树覆盖进目标站 <dist>/modules——整树入包等于用开发机上的模板产物
		// 覆盖目标站同名前端。方案包只该带自己那一份，模板模块属宿主面，不由方案分发。
		if (m.web !== undefined) {
			const webModules = path.join(layout.distDir, "modules");
			if (!fs.existsSync(webModules)) {
				throw new Error(`[ojm] 方案包构建失败：缺少站点构建产物 ${path.relative(projectRoot, webModules)}（manifest 声明了 web 段；先运行 ojm build 生成模块产物）`);
			}
			const ownWeb = path.join(webModules, name);
			if (!fs.existsSync(ownWeb)) {
				throw new Error(`[ojm] 方案包构建失败：缺少本方案的站点产物 ${path.relative(projectRoot, ownWeb)}/（方案包只入包方案自己的模块；请确认 web.config.ts 已登记 ${name} 且本次 ojm build 已产出）`);
			}
			fs.mkdirSync(path.join(root, "web", "modules"), { recursive: true });
			copyPackageDir(ownWeb, path.join(root, "web", "modules", name));
			// R1 数据源随包（计划 docs/plans/20261103-0948）：安装期角色 title 解析读
			// <包>/web/modules/<name>/locales/<lang>.json——构建产物不含 locales（源码 JSON
			// 被 vite 内联进 JS chunk），故从源码树复制双语；目录不存在（纯后端段缺 locales）静默跳过。
			for (const lang of ["zh-CN", "en-US"]) {
				const src = path.join(webSrcOf(layout, name), "locales", `${lang}.json`);
				if (fs.existsSync(src)) {
					fs.mkdirSync(path.join(root, "web", "modules", name, "locales"), { recursive: true });
					fs.copyFileSync(src, path.join(root, "web", "modules", name, "locales", `${lang}.json`));
				}
			}
			const web = m.web as Record<string, unknown>;
			// C2-27（REQ-14 修订 0.2.82）：仅复核 entry——vite 产物 css 名作者无从预知，手填
			// web.css 与产物必然脱节（oj-dbx 实测阻断出包）；css 真源统一为安装器 deployWeb
			// 对包内树顶层扫描登记，声明值忽略、仅废弃告警。
			if (typeof web.entry === "string" && !fs.existsSync(path.join(root, "web", web.entry))) {
				throw new Error(`[ojm] 方案包构建失败：web 声明的产物不存在：${web.entry}（C2-27 成品存在性复核；请核对该文件是否已在本次构建产出）`);
			}
			if (Array.isArray(web.css)) {
				console.log(`[ojm] ⚠️ ${name}：solution.yaml 的 web.css 手填已废弃（0.2.82）：产物 css 由安装器扫描包内树自动登记，请从契约删除该字段（本次忽略其值）`);
			}
		}

		// 红线自检：modules.json 禁入包任何位置（C2-31）+ 私钥/凭证禁入（P2-4 入包红线；
		// 完整性自查发生在确定性打包前的 staging 上）
		assertNoForbiddenMembers(root);

		// 4) 确定性打包（C2-32；symlink 等成员守卫在打包原语内，C2-30）
		const tgzPath = path.join(outDir, `${name}-${version}.tgz`);
		const sha256 = await createDeterministicTgz(staging, tgzPath);
		const size = fs.statSync(tgzPath).size;
		console.log(`[ojm] 方案包已生成 → ${tgzPath}`);
		console.log(`[ojm] sha256：${sha256}（${size} 字节；确定性打包：同输入两次打包哈希一致，C2-32）`);
		return { tgz: tgzPath, sha256, name, version };
	}
	finally {
		fs.rmSync(staging, { recursive: true, force: true });
	}
}

/**
 * 从方案工程产出可安装 tgz + sha256（多方案：返回 N 份结果，与目标契约一一对应）。
 * 两段式：planBundle 全部先跑完（纯读、零写盘），任一失败 dist/ 零增量；
 * 组装段失败保留已完成产物并在报错中指名失败方案。
 */
export async function buildBundle(projectRoot: string, opts: { out?: string, name?: string } = {}): Promise<BundleBuildResult[]> {
	const targets = resolveContractTargets(projectRoot, opts.name);
	const layout = resolveLayout(projectRoot);
	// 两段式：全部校验先跑完（纯读、零写盘），任一失败 dist/ 零增量——
	// 发布者不会把半截批次扫进 CDN 索引（build-index 全量收目录）。
	// name+version 撞车防护由 planBundle 的 name===目录名 强校验承担：
	// 目录名在单一 src/ 层唯一 ⇒ 契约 name 唯一（评审 B7 与 B8 组合后撞车向量不可达）。
	const plans = await Promise.all(targets.map(t => planBundle(projectRoot, layout, t)));

	const outDir = path.resolve(projectRoot, opts.out ?? "dist");
	const results: BundleBuildResult[] = [];
	for (const plan of plans) {
		try {
			results.push(await assembleBundle(projectRoot, layout, plan, outDir));
		}
		catch (error) {
			const done = results.map(r => `${r.name}-${r.version}`).join(", ");
			throw new Error(
				`[ojm] 方案「${plan.name}」打包失败${done ? `（已完成：${done}）` : ""}：${
					error instanceof Error ? error.message : String(error)}`,
				{ cause: error },
			);
		}
	}
	return results;
}

/**
 * `ojm build` 末尾的用户方案摘要（2026-11-03，计划 docs/plans/20261103-0925）：
 * 明确回答「我的方案构建进了吗、能不能打包」。判定口径与 resolveContractTargets 同源
 * （模块级契约 ∪ 根契约，减内置名单）——摘要里列出的就是 --bundle 将要打包的那批。
 * 只报告不裁决：不调 resolveLayout（构建末尾不因摘要崩溃），log 可注入供测试断言。
 */
export function summarizeBuiltSolutions(projectRoot: string, built: readonly { name: string, version: string }[], log: (line: string) => void = console.log): void {
	const builtin = readBuiltinModules(projectRoot);
	const rootSolution = path.join(projectRoot, "solution.yaml");
	const rootManifest = path.join(projectRoot, "manifest.yaml");
	const rootContract = fs.existsSync(rootSolution) ? rootSolution : fs.existsSync(rootManifest) ? rootManifest : undefined;
	const rootName = rootContract ? peekContractName(rootContract) : undefined;

	// 用户方案候选：模块级契约（非内置）∪ 根契约 name（按名去重——「根压 src」只是打包取哪份契约，摘要里是同一个方案）
	const names = new Set<string>();
	for (const c of collectModuleContracts(projectRoot)) {
		if (!builtin.has(c.moduleDir!))
			names.add(c.moduleDir!);
	}
	if (rootName !== undefined && !builtin.has(rootName))
		names.add(rootName);

	const builtByName = new Map(built.map(b => [b.name, b]));
	if (names.size === 0) {
		log("[ojm] 用户方案 0 份（ojm new <name> 创建后即可 ojm build --bundle 打包）");
	}
	else {
		const all = [...names].sort();
		const ok = all.filter(n => builtByName.has(n));
		const missing = all.filter(n => !builtByName.has(n));
		const builtList = ok.map(n => `${n}@${builtByName.get(n)!.version}`).join("、") || "无";
		if (missing.length === 0)
			log(`[ojm] 用户方案 ${all.length} 份已构建：${builtList}（ojm build --bundle 打包）`);
		else
			log(`[ojm] 用户方案 ${all.length} 份中 ${ok.length} 份已构建：${builtList}；未构建：${missing.join("、")}（查 web.config.ts 登记/enabled）`);
	}

	const builtinBuilt = built.filter(b => builtin.has(b.name));
	if (builtinBuilt.length > 0)
		log(`[ojm] 框架自带模块 ${builtinBuilt.length} 份已构建（不参与用户打包）`);

	// module-root 口径（src/ 树在即适用；flat/new 工程模块不在 src/）：非内置且无契约的模块不会被打包——提前点名，别等 --bundle 才发现
	if (fs.existsSync(path.join(projectRoot, "src"))) {
		for (const b of built) {
			if (builtin.has(b.name) || names.has(b.name))
				continue;
			log(`[ojm] ⚠️ 模块 ${b.name}@${b.version} 缺方案契约（src/${b.name}/solution.yaml），不会被打包`);
		}
	}
}

/**
 * C2-31 分层核对：模块级 manifest 仅 oj 原生键，且 name/version 与 bundle 级逐一相等
 * （oj 启动强校验同源）。
 *
 * 变更（2026-10-21）：`desc === summary` 的等值要求已移除（与安装侧 extract.ts 同步）——
 * 那是构建期映射的产物而不是安全边界，保留它会让 desc 与 summary 一字之差的包直接装不上。
 */
function checkModuleManifest(built: string, name: string, version: string, _summary: string): string[] {
	const p = path.join(built, "manifest.yaml");
	let doc: unknown;
	try {
		doc = parse(fs.readFileSync(p, "utf8"));
	}
	catch (e) {
		return [`api/<name>-<version>/manifest.yaml 读取失败（${e instanceof Error ? e.message : String(e)}）——oj 安装后要真实解析此文件`];
	}
	if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
		return ["api/<name>-<version>/manifest.yaml 必须是键值映射（oj 模块级，仅 oj 原生七键）"];
	}
	const mm = doc as Record<string, unknown>;
	const out: string[] = [];
	if (mm.name !== name) {
		out.push(`模块级 name「${String(mm.name)}」必须 === bundle name「${name}」（oj 启动强校验 name == 目录名）`);
	}
	if (mm.version !== version) {
		out.push(`模块级 version「${String(mm.version)}」必须 === bundle version「${version}」`);
	}
	return out;
}

/**
 * api.tables ↔ schema.yaml 表集对照（C2-12a）+ 表前缀（C2-12c）。
 * 引用式方案（tables 缺省）只要 schema.yaml 存在也做前缀检查——表名冲突与打包形态无关。
 */
function checkTables(m: Record<string, unknown>, layout: ProjectLayout, name: string): string[] {
	const api = m.api as Record<string, unknown> | undefined;
	if (api === undefined)
		return [];
	const schemaPath = path.join(apiSrcOf(layout, name), "schema.yaml");
	if (!fs.existsSync(schemaPath)) {
		return api.tables === undefined
			? []
			: [`【C2-12a】api.tables 已声明但缺少 ${path.relative(layout.projectRoot, schemaPath)}，无法对照表集（oj 冗余校验同源）`];
	}
	return checkTablesAgainstSchema(m, fs.readFileSync(schemaPath, "utf8"));
}

/** locales 双语齐备（C2-25 构建列缺 key fail-fast；安装期信任构建产物不重复校验） */
function checkLocales(m: Record<string, unknown>, layout: ProjectLayout, name: string): string[] {
	if (referencedI18nKeys(m).length === 0)
		return [];
	const dir = path.join(webSrcOf(layout, name), "locales");
	const texts: Partial<Record<"zh-CN" | "en-US", string>> = {};
	const out: string[] = [];
	for (const lang of ["zh-CN", "en-US"] as const) {
		const p = path.join(dir, `${lang}.json`);
		if (!fs.existsSync(p)) {
			out.push(`【C2-25】manifest 引用了 i18n key 但缺少 ${path.relative(layout.projectRoot, p)}（双语齐备，D4）`);
			continue;
		}
		texts[lang] = fs.readFileSync(p, "utf8");
	}
	return [...out, ...checkLocalesComplete(m, texts["zh-CN"] ?? "", texts["en-US"] ?? "")];
}

/**
 * 普通 `ojm build` 的文件面契约门禁（C2-04 summary / C2-12a 表集 / C2-12c 表前缀 / C2-25 locales）。
 *
 * 背景：契约 §4.1 构建列此前只锚在 `ojm build --bundle` 校验段（P1-11），普通 build
 * 全链路零检查点——前缀违规要到打包第二步才暴露，第一步零报错即「门禁失效」观感。
 * 此处对全部用户方案契约（工程根契约优先，与 bundle 同一优先级矩阵）执行与 bundle
 * 校验段同源的 checkTables/checkLocales（同一块代码两处执行），违规聚合抛错（exit 1，
 * 任何产物写入之前 fail-fast）。
 *
 * C2-04 summary 必填（安装期 preflight/extract 两处都会拦，缺了整包装不上）也在此前移：
 * 复用 validateContract 的结果只取 C2-04 项，与 --bundle 校验段同源，不在本门禁重复实现
 * 其余 manifest 内在规则（仍归 --bundle 段）。
 */
export async function assertSolutionFileContract(projectRoot: string): Promise<void> {
	const { root, module, builtin } = collectContractTargets(projectRoot);
	const targets = root ? [{ contractPath: root }] : module.filter(c => !builtin.has(c.moduleDir!));
	if (targets.length === 0)
		return; // 零用户契约（脚手架/纯前端工程）静默放行——普通 build 不因无方案而失败
	const layout = resolveLayout(projectRoot);
	const violations: string[] = [];
	for (const t of targets) {
		const parsed = parseManifest(fs.readFileSync(t.contractPath, "utf8"));
		if (!parsed.ok) {
			violations.push(`【${path.relative(projectRoot, t.contractPath)}】${parsed.error}`);
			continue;
		}
		const name = parsed.manifest.name;
		if (typeof name !== "string" || name === "")
			continue; // name 缺失/非法归 validateContract 域（--bundle 校验段正式判罚）
		// C2-04 summary 必填：安装期 preflight/extract 两处都拦，普通 build 提前报同样的错。
		// 复用 validateContract 只取 C2-04，与 --bundle 段同源，不重复实现其余内在规则。
		const c204 = validateContract(parsed.manifest).filter(x => x.startsWith("【C2-04】"));
		for (const x of [...c204, ...checkTables(parsed.manifest, layout, name), ...checkLocales(parsed.manifest, layout, name)])
			violations.push(`【${name}】${x}`);
	}
	if (violations.length > 0) {
		throw new Error(`[ojm] 方案构建失败：文件面契约未通过（${violations.length} 项，全量列出）：\n${violations.map(x => `- ${x}`).join("\n")}`);
	}

	// 可运行性预警（同上）：普通 build 也扫一遍四类结构性征兆，warn-only；
	// 严格模式（OJM_READINESS_STRICT=1）并入 fail-fast。文件面违规已先 fail-fast，此处才是预警。
	const { checkSolutionReadiness, isReadinessStrict, reportReadinessFindings, tryReadEntryDefinition } = await import("./solution-readiness-guard");
	const strict = isReadinessStrict();
	for (const t of targets) {
		const parsed = parseManifest(fs.readFileSync(t.contractPath, "utf8"));
		if (!parsed.ok)
			continue;
		const name = parsed.manifest.name;
		if (typeof name !== "string" || name === "")
			continue;
		// 与 --bundle 对齐：已读 entry 时同步走 R5 派生+对账，避免带 category 的方案被误报 routes-empty。
		const entryDef = await tryReadEntryDefinition(layout, name, projectRoot);
		let manifest = parsed.manifest;
		if (entryDef) {
			const existing = Array.isArray(manifest.routes) ? manifest.routes as unknown[] : [];
			manifest = { ...manifest, routes: reconcileManifestRoutes(existing, deriveManifestRoutes({ ...entryDef, name } as Parameters<typeof deriveManifestRoutes>[0])).routes };
		}
		const readiness = await checkSolutionReadiness(manifest, layout, name, entryDef);
		if (readiness.length > 0) {
			reportReadinessFindings(readiness, strict);
			if (strict)
				violations.push(...readiness.map(x => `【${name}】[${x.kind}] ${x.message}`));
		}
	}
	if (strict && violations.length > 0) {
		throw new Error(`[ojm] 方案构建失败：可运行性门禁未通过（严格模式）：\n${violations.map(x => `- ${x}`).join("\n")}`);
	}
}

/** 私钥/凭证文件名红线（P2-4 入包自检）：*.pem/*.key/*.p12/*.pfx、.env 系（.env/.env.*）、id_ed25519|id_rsa */
const FORBIDDEN_MEMBER = /\.(?:pem|key|p12|pfx)$|^\.env(?:\.|$)|^id_(?:ed25519|rsa)$/;

/**
 * 宿主派生清单禁入（C2-31 红线，双名过渡一个版本周期——新名 overlay-cache.json 与
 * 旧名 modules.json 都拒，过渡期后单名化收编）。这些文件是目标站点物化产物/序号缓存，
 * 由安装器在目标站点 upsert，入包即覆盖宿主清单。
 */
const DERIVED_MANIFEST = /^(?:modules\.json|overlay-cache\.json)$/;

/** staging 全树扫描：派生清单禁入（C2-31 红线）+ 私钥/凭证禁入（P2-4 红线） */
function assertNoForbiddenMembers(root: string): void {
	const visit = (dir: string) => {
		for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
			const p = path.join(dir, e.name);
			if (e.isDirectory()) {
				visit(p);
				continue;
			}
			if (e.isFile() && DERIVED_MANIFEST.test(e.name)) {
				throw new Error(`[ojm] 打包自检失败（C2-31）：宿主派生清单「${e.name}」禁入方案包（overlay-cache.json/modules.json 由安装器在目标站点物化落盘，防覆盖宿主清单——双名过渡期内两名同拒）——位置：${p}`);
			}
			if (e.isFile() && FORBIDDEN_MEMBER.test(e.name)) {
				throw new Error(`[ojm] 打包自检失败（P2-4 入包红线）：私钥/凭证文件「${e.name}」禁入方案包（*.pem / *.key / *.p12 / *.pfx / .env 系 / id_ed25519 / id_rsa）——签名私钥永不入包，签名经 detached .sig 侧车随包分发（包内只含产物与公钥）。位置：${p}`);
			}
		}
	};
	visit(root);
}
