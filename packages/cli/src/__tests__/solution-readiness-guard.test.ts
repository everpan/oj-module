// 方案可运行性构建预警（office 2026-12-18 事故前移）：编译期发现「能构建但一定跑不出菜单/
// 会被 smoke 误杀」的结构性征兆。本套用例钉住四类判定与合法放行、严格模式聚合。
import type { ProjectLayout } from "../layout";
import fs from "node:fs";

import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { assertSolutionFileContract } from "../bundle";
import { createSolution } from "../new";
import { checkSolutionReadiness, isReadinessStrict, reportReadinessFindings } from "../solution-readiness-guard";

const layout: ProjectLayout = {
	projectRoot: "/tmp/ojm-readiness",
	kind: "module-root",
	modulesSrc: "/tmp/ojm-readiness/src",
} as ProjectLayout;

describe("checkSolutionReadiness 方案可运行性预警", () => {
	it("web 方案 routes[] 为空 → routes-empty（office 0.1.0 菜单永不出）", async () => {
		const f = await checkSolutionReadiness({
			name: "office",
			web: { entry: "modules/office/0.1.2/entry.js" },
		}, layout, "office");
		expect(f.map(x => x.kind)).toContain("routes-empty");
		expect(f[0]!.message).toMatch(/registering 0 条路由/);
	});

	it("routes[] 全 hidden → routes-empty（无可见菜单入口）", async () => {
		const f = await checkSolutionReadiness({
			name: "x",
			web: { entry: "x" },
			routes: [{ path: "/x", category: "hidden" }],
		}, layout, "x");
		expect(f.map(x => x.kind)).toContain("routes-empty");
	});

	it("entry.ts 根路由缺 category 且 manifest 无 routes → route-no-category", async () => {
		const f = await checkSolutionReadiness({
			name: "x",
			web: { entry: "x" },
		}, layout, "x", { routes: [{ path: "/x", handle: { title: "X" } }] });
		expect(f.map(x => x.kind)).toContain("route-no-category");
	});

	it("entry.ts 根路由有合法 category → 不报 route-no-category", async () => {
		const f = await checkSolutionReadiness({
			name: "x",
			web: { entry: "x" },
			routes: [{ path: "/x", category: "main", order: 200, title_key: "x:menu.main" }],
		}, layout, "x", { routes: [{ path: "/x", handle: { category: "main", order: 200, title: "x:menu.main" } }] });
		expect(f.map(x => x.kind)).not.toContain("route-no-category");
	});

	it("requiredPermissions 引用未声明权限码 → permission-undeclared", async () => {
		const f = await checkSolutionReadiness({
			name: "x",
			web: { entry: "x" },
			routes: [{ path: "/x", category: "main", order: 200, requiredPermissions: ["x.read"] }],
			permissions: [{ code: "x.write" }],
		}, layout, "x");
		expect(f.map(x => x.kind)).toContain("permission-undeclared");
		expect(f[0]!.message).toMatch(/x\.read/);
	});

	it("权限码已声明 → 不报 permission-undeclared", async () => {
		const f = await checkSolutionReadiness({
			name: "x",
			web: { entry: "x" },
			routes: [{ path: "/x", category: "main", order: 200, requiredPermissions: ["x.read"] }],
			permissions: [{ code: "x.read" }],
		}, layout, "x");
		expect(f.map(x => x.kind)).not.toContain("permission-undeclared");
	});

	it("api 段 + 页面路由 + 无 health → smoke-probe-risk（office 0.1.1 安装进补偿）", async () => {
		const f = await checkSolutionReadiness({
			name: "office",
			web: { entry: "x" },
			api: { module: "office", prefix: "/api/office" },
			routes: [{ path: "/office", category: "main", order: 210, title_key: "office:menu.main" }],
		}, layout, "office");
		expect(f.map(x => x.kind)).toContain("smoke-probe-risk");
		expect(f[0]!.message).toMatch(/\/api\/<path> 404/);
	});

	it("声明 health 指向 API 路由 → 不报 smoke-probe-risk", async () => {
		const f = await checkSolutionReadiness({
			name: "office",
			web: { entry: "x" },
			api: { module: "office", prefix: "/api/office" },
			health: "/api/office/s3/status",
			routes: [{ path: "/office", category: "main", order: 210, title_key: "office:menu.main" }],
		}, layout, "office");
		expect(f.map(x => x.kind)).not.toContain("smoke-probe-risk");
	});

	it("纯 web 方案（无 api 段）有路由 → 全绿", async () => {
		const f = await checkSolutionReadiness({
			name: "oj-market",
			web: { entry: "x" },
			routes: [{ path: "/oj-market", category: "main", order: 200, title_key: "oj-market:menu.main" }],
		}, layout, "oj-market");
		expect(f).toHaveLength(0);
	});

	it("严格模式默认关闭，OJM_READINESS_STRICT=1 开启", () => {
		const prev = process.env.OJM_READINESS_STRICT;
		try {
			delete process.env.OJM_READINESS_STRICT;
			expect(isReadinessStrict()).toBe(false);
			process.env.OJM_READINESS_STRICT = "1";
			expect(isReadinessStrict()).toBe(true);
		}
		finally {
			if (prev === undefined)
				delete process.env.OJM_READINESS_STRICT;
			else process.env.OJM_READINESS_STRICT = prev;
		}
	});

	it("reportReadinessFindings 在 warn 模式不抛、strict 模式用 console.error", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const err = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const findings = [{ kind: "routes-empty" as const, module: "x", message: "m" }];
			expect(() => reportReadinessFindings(findings, false)).not.toThrow();
			expect(warn).toHaveBeenCalled();
			expect(() => reportReadinessFindings(findings, true)).not.toThrow();
			expect(err).toHaveBeenCalled();
		}
		finally {
			warn.mockRestore();
			err.mockRestore();
		}
	});
});

describe("assertSolutionFileContract 普通 build 预警与 R5 派生一致（2026-12-25 演练）", () => {
	it("骨架根 handle 带 category: main 时普通 build 不报 routes-empty、严格模式不拒", async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-ready-derive-"));
		const prevStrict = process.env.OJM_READINESS_STRICT;
		try {
			fs.mkdirSync(path.join(root, "src"), { recursive: true });
			createSolution(root, "crm", { layout: "container" });
			process.env.OJM_READINESS_STRICT = "1";
			await expect(assertSolutionFileContract(root)).resolves.toBeUndefined();
		}
		finally {
			if (prevStrict === undefined)
				delete process.env.OJM_READINESS_STRICT;
			else process.env.OJM_READINESS_STRICT = prevStrict;
			fs.rmSync(root, { recursive: true, force: true });
		}
	}, 60_000);
});
