/**
 * 模块级可变状态门禁（2026-11-30，跨请求串味的静态预警）
 *
 * 背景：框架文档（ARCHITECTURE §13 / RBAC §9.3）长期表述「oj 每请求重建模块实例，
 * 模块级 let/Map/Set 不跨请求存活」。真机复核（wiz-pm 0.6.168 权限串味）证明这条
 * 只对 **handler 文件本身**成立：被 import 的 `_shared/service/**` 模块在 isolate 内
 * 是 ESM 单例，跨请求常驻——它是多个请求的「共享代理」，模块级缓存会把 A 用户的
 * 身份/权限带给 B 用户。典型症状：superadmin 打开方案市场后菜单/权限全部丢失。
 *
 * 本门禁扫描**方案模块**（排除内置保护根 src/app、src/oj-market）api 源码的
 * service 层（路径含 _shared/、service/、domain/、infra/）：
 *   - 模块级 `new Map` / `new WeakMap` / `new WeakSet`：可变缓存，预警；
 *   - 模块级 `let` 声明：可变变量，预警（仅当后续确有赋值时更精准，宁可多报）；
 *   - 模块级 `new Set` 且该变量后续有 `.add/.delete/.clear`：可变集合，预警；
 *     `const X = new Set([...])` 全程只读是常量查找表，合法不报。
 * 豁免：声明前一行注释含 `ojm-allow-module-state`（须带原因），视为作者已确认。
 *
 * 默认 **warn-only**：不阻断构建（存量方案作者有整改期）。设环境变量
 * `OJM_MODULE_STATE_STRICT=1` 才升级为 fail-fast，适合 CI 收紧。
 * 跨平台：路径一律用 path.join / 正斜杠归一比较，不假设特定分隔符。
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { apiModuleRoots, tryResolveLayout } from "./layout";

/** 与 scaffold-guard.PROTECTED_ROOTS 同源语义：内置模块自治，不参与本门禁 */
const PROTECTED_ROOTS = ["src/app", "src/oj-market"] as const;

/** 内置根判定：_platform/system 等是 src/app/api 下的子模块，按路径排除而非模块名 */
function isProtectedApiRoot(rel: string, name: string): boolean {
	if (name === "app" || name === "oj-market")
		return true;
	const p = rel.split(path.sep).join("/");
	return PROTECTED_ROOTS.some(root => p === root || p.startsWith(`${root}/`));
}

/** service 层路径片段（命中任一才算共享代理风险面） */
const SERVICE_PATH_MARKERS = ["_shared/", "service/", "domain/", "infra/"];

/** 豁免注释锚点 */
export const MODULE_STATE_EXEMPT = "ojm-allow-module-state";

export type ModuleStateKind = "mutable-container" | "mutable-variable" | "mutable-set";

export interface ModuleStateFinding {
	/** 模块名（manifest name） */
	module: string
	/** 相对工程根的正斜杠路径 */
	file: string
	line: number
	name: string
	kind: ModuleStateKind
	message: string
}

// 只认顶格声明；初始化体不必精确解析，整行再做容器探测即可（避免回溯爆炸）
const DECL_RE = /^(?:export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\b/;
// TS 源码常带泛型实参（`new Map<string, number>()`），括号前需允许 `<...>`
const CONTAINER_RE = /new\s+(?:Map|WeakMap|WeakSet)(?:<[^>]+>)?\s*\(/;
const SET_RE = /new\s+Set(?:<[^>]+>)?\s*\(/;
const MUTATE_RE = (name: string) => new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\.(add|delete|clear)\\s*\\(`);

function walkTs(dir: string, out: string[] = []): string[] {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	}
	catch {
		return out;
	}
	for (const e of entries) {
		const abs = path.join(dir, e.name);
		if (e.isDirectory()) {
			if (e.name === "node_modules" || e.name === "__tests__" || e.name === "tests" || e.name === "dist")
				continue;
			walkTs(abs, out);
		}
		else if (e.isFile() && e.name.endsWith(".ts") && !e.name.endsWith(".d.ts")) {
			out.push(abs);
		}
	}
	return out;
}

/** 相对工程根的正斜杠路径（Windows 下 path.sep 归一，便于输出与比较） */
function relOf(projectRoot: string, abs: string): string {
	return path.relative(projectRoot, abs).split(path.sep).join("/");
}

/** 是否 service 层共享模块（handler 级模块态按 oj 单请求模型安全，不扫） */
function isServicePath(rel: string): boolean {
	const p = rel.split("/").slice(1).join("/"); // 剥掉 <module>/ 前缀
	return SERVICE_PATH_MARKERS.some(m => p.includes(m));
}

/**
 * 扫描方案模块的模块级可变状态。布局无法识别时返回空（不阻断构建——门禁是增强面，
 * 框架工程/奇数布局的兜底语义与 scaffold-guard 一致）。
 */
export function scanSolutionModuleState(projectRoot: string): ModuleStateFinding[] {
	const layout = tryResolveLayout(projectRoot);
	if (!layout)
		return [];
	const findings: ModuleStateFinding[] = [];
	for (const root of apiModuleRoots(layout)) {
		if (isProtectedApiRoot(relOf(projectRoot, root.dir), root.name))
			continue;
		for (const abs of walkTs(root.dir)) {
			const rel = relOf(projectRoot, abs);
			if (!isServicePath(rel))
				continue;
			const text = fs.readFileSync(abs, "utf8");
			const lines = text.split(/\r?\n/);
			for (let i = 0; i < lines.length; i++) {
				const line = lines[i]!;
				// 模块级声明必须顶格（无缩进）；缩进的是函数内部，按单请求作用域处理
				if (/^\s/.test(line))
					continue;
				const m = DECL_RE.exec(line);
				if (!m)
					continue;
				const keyword = m[1]!;
				const name = m[2]!;
				const exempt = [i - 1, i - 2].some(j => j >= 0 && lines[j]!.includes(MODULE_STATE_EXEMPT));
				if (exempt)
					continue;
				const push = (kind: ModuleStateKind, message: string) => findings.push({
					module: root.name,
					file: rel,
					line: i + 1,
					name,
					kind,
					message,
				});
				if (keyword === "let") {
					push("mutable-variable", `模块级可变变量 \`${name}\`（import 的 service 在 isolate 内跨请求常驻，请改为函数内状态或落库）`);
					continue;
				}
				if (CONTAINER_RE.test(line)) {
					push("mutable-container", `模块级可变容器 \`${name}\`（跨请求共享，勿用 http 等全局对象做 key；改用 requestLocal 或落库）`);
				}
				else if (SET_RE.test(line) && MUTATE_RE(name).test(text)) {
					push("mutable-set", `模块级可变集合 \`${name}\`（存在 .add/.delete/.clear，跨请求串味风险）`);
				}
			}
		}
	}
	return findings;
}

/**
 * 输出门禁结果。strict=false（默认）只打 warn；strict=true 抛错 fail-fast。
 * 返回 finding 数量便于测试/CI 断言。
 */
export function reportModuleStateFindings(
	findings: ModuleStateFinding[],
	opts: { strict?: boolean, log?: (msg: string) => void } = {},
): number {
	const log = opts.log ?? console.log;
	const strict = opts.strict ?? process.env.OJM_MODULE_STATE_STRICT === "1";
	if (findings.length === 0)
		return 0;
	const head = strict
		? `[ojm] 模块级可变状态门禁失败（${findings.length} 处）：`
		: `[ojm] 模块级可变状态预警（${findings.length} 处，当前 warn-only；设 OJM_MODULE_STATE_STRICT=1 收紧）：`;
	log(head);
	for (const f of findings)
		log(`  ${f.file}:${f.line} [${f.module}] ${f.message}`);
	if (strict)
		throw new Error(`[ojm] 模块级可变状态门禁未通过：${findings.length} 处`);
	return findings.length;
}
