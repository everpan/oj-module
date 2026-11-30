// 模块级可变状态门禁：import 的 service 在 isolate 内跨请求常驻（「共享代理」），
// 模块级缓存会把 A 用户的身份/权限带给 B 用户（wiz-pm 0.6.168 实测）。
// 本套用例钉住扫描边界：只扫方案 service 层、常量集不误报、豁免注释生效、strict 可硬拦。
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { MODULE_STATE_EXEMPT, reportModuleStateFindings, scanSolutionModuleState } from "../module-state-guard";

function writeFile(root: string, rel: string, content = ""): void {
	const abs = join(root, rel);
	mkdirSync(join(abs, ".."), { recursive: true });
	writeFileSync(abs, content, "utf-8");
}

/** 最小 module-root 工程：src/wiki 方案 + src/app 内置（后者必须被门禁排除） */
function newProject(): string {
	const root = mkdtempSync(join(tmpdir(), "ojm-state-guard-"));
	writeFile(root, "src/wiki/api/manifest.yaml", "name: wiki\nversion: 0.1.0\n");
	writeFile(root, "src/wiki/web/entry.ts", "export default {};\n");
	writeFile(root, "src/app/api/manifest.yaml", "name: app\nversion: 0.1.0\n");
	writeFile(root, "config.yaml", "server:\n  port: 9779\n");
	return root;
}

describe("scanSolutionModuleState 模块级可变状态预警", () => {
	it("given service 层模块级 Map/WeakMap/let/可变 Set When 扫描 Then 四类都报出", () => {
		const root = newProject();
		writeFile(root, "src/wiki/api/_shared/service/infra/rbac.ts", `\
const cache = new Map<string, string>();
const codes = new WeakMap<object, string>();
let lastCode = "";
const mutable = new Set<string>();
mutable.add("x");
`);
		const findings = scanSolutionModuleState(root);
		expect(findings.map(f => f.kind).sort()).toEqual([
			"mutable-container",
			"mutable-container",
			"mutable-set",
			"mutable-variable",
		]);
		expect(findings.every(f => f.module === "wiki")).toBe(true);
		expect(findings.every(f => f.file.includes("_shared/service/infra/rbac.ts"))).toBe(true);
	});

	it("given 只读常量 Set When 扫描 Then 不误报（查找表合法）", () => {
		const root = newProject();
		writeFile(root, "src/wiki/api/_shared/service/roles.ts", `\
const RESERVED = new Set(["admin", "superadmin"]);
const CODES = new Set<string>(["a", "b"]);
export function isReserved(n: string) { return RESERVED.has(n); }
`);
		expect(scanSolutionModuleState(root)).toHaveLength(0);
	});

	it("given handler 文件模块级状态 When 扫描 Then 不报（oj 每请求重建 handler）", () => {
		const root = newProject();
		writeFile(root, "src/wiki/api/ping/api.ts", `\
const cache = new Map<string, string>();
let counter = 0;
export default { get() { return counter++; } };
`);
		expect(scanSolutionModuleState(root)).toHaveLength(0);
	});

	it("given 豁免注释 When 扫描 Then 跳过该声明（须带原因）", () => {
		const root = newProject();
		writeFile(root, "src/wiki/api/_shared/service/cache.ts", `\
// ${MODULE_STATE_EXEMPT}: D10 判权短 TTL 缓存，写路径同步失效
const cache = new Map<string, number>();
`);
		expect(scanSolutionModuleState(root)).toHaveLength(0);
	});

	it("given 内置模块 app 的 service 缓存 When 扫描 Then 排除（自治保护根）", () => {
		const root = newProject();
		writeFile(root, "src/app/api/_platform/_shared/service/infra/access.ts", `\
const cache = new Map<string, number>();
`);
		expect(scanSolutionModuleState(root)).toHaveLength(0);
	});

	it("given 函数内缩进声明 When 扫描 Then 不报（单请求作用域安全）", () => {
		const root = newProject();
		writeFile(root, "src/wiki/api/_shared/service/x.ts", `\
export function f() {
  const local = new Map<string, string>();
  let n = 0;
  return local;
}
`);
		expect(scanSolutionModuleState(root)).toHaveLength(0);
	});
});

describe("reportModuleStateFindings 输出与 strict 模式", () => {
	it("given 有 finding 且非 strict When 报告 Then 只打 warn 不抛", () => {
		const logs: string[] = [];
		const count = reportModuleStateFindings([
			{ module: "wiki", file: "src/wiki/api/_shared/service/x.ts", line: 1, name: "cache", kind: "mutable-container", message: "模块级可变容器" },
		], { strict: false, log: m => logs.push(m) });
		expect(count).toBe(1);
		expect(logs[0]).toContain("warn-only");
		expect(logs.join("\n")).toContain("src/wiki/api/_shared/service/x.ts:1");
	});

	it("given strict=true When 报告 Then fail-fast 抛错", () => {
		expect(() => reportModuleStateFindings([
			{ module: "wiki", file: "x.ts", line: 1, name: "cache", kind: "mutable-container", message: "模块级可变容器" },
		], { strict: true, log: () => {} })).toThrow(/门禁未通过/);
	});

	it("given 零 finding When 报告 Then 无输出且返回 0", () => {
		const logs: string[] = [];
		expect(reportModuleStateFindings([], { log: m => logs.push(m) })).toBe(0);
		expect(logs).toHaveLength(0);
	});
});
