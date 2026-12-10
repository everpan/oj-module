// TDD 锚：docs/plans/20261210-1026-module-def-jsx-stub.md
// 缺陷：entry 图含顶层 JSX（routes.tsx 的 element: <Comp />）时，
// readModuleDefinition 抛 `(0, import_jsx_runtime2.jsx) is not a function`——
// esbuild jsx:automatic 注入的 react/jsx-runtime 导入对源码扫描不可见，
// 桩具名导出面 names=[] → __toESM 拷贝零导出 → 顶层 JSX 求值即炸。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readModuleDefinition } from "../build/module-def";

let projectRoot: string;

/** 造最小 module-root 工程：src/demo/web/{entry.ts,pages/routes.tsx,pages/index.tsx} */
function makeProject(routesSource: string): string {
	projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-module-def-"));
	const web = path.join(projectRoot, "src/demo/web");
	fs.mkdirSync(path.join(web, "pages"), { recursive: true });
	fs.writeFileSync(path.join(web, "entry.ts"), `
import { defineModule } from "@oj-module/runtime";
import { routes } from "./pages/routes";
export default defineModule({ name: "demo", version: "0.1.0", routes });
`);
	fs.writeFileSync(path.join(web, "pages/routes.tsx"), routesSource);
	fs.writeFileSync(path.join(web, "pages/index.tsx"), `
export default function DemoPage() {
	return <div>demo</div>;
}
`);
	return path.join(web, "entry.ts");
}

beforeEach(() => {
	projectRoot = "";
});

afterEach(() => {
	if (projectRoot && fs.existsSync(projectRoot))
		fs.rmSync(projectRoot, { recursive: true, force: true });
});

describe("readModuleDefinition：顶层 JSX 的 entry 图（2026-12-10 演练实锤缺陷）", () => {
	it("routes.tsx 顶层 element: <Comp /> 时成功返回 name/version（不抛 jsx not a function）", async () => {
		const entry = makeProject(`
import type { RouteObject } from "react-router";
import DemoPage from "./index";
export const routes: RouteObject[] = [
	{ path: "/demo", element: <DemoPage /> },
];
`);
		await expect(readModuleDefinition(entry, projectRoot)).resolves.toMatchObject({
			name: "demo",
			version: "0.1.0",
		});
	});

	it("教程形态回归：lazy + createElement（无顶层 JSX）行为不变", async () => {
		const entry = makeProject(`
import { createElement } from "react";
import { lazy } from "react";
const Demo = lazy(() => import("./index"));
export const routes = [
	{ path: "/demo", handle: { icon: createElement("i") }, children: [{ index: true, Component: Demo }] },
];
`);
		await expect(readModuleDefinition(entry, projectRoot)).resolves.toMatchObject({
			name: "demo",
			version: "0.1.0",
		});
	});

	it("其它裸导入桩语义不漂移：显式具名导入仍进桩导出面", async () => {
		const entry = makeProject(`
import { createElement } from "react";
import { useQuery } from "@tanstack/react-query";
const Demo = () => createElement("div", null, String(typeof useQuery));
export const routes = [{ path: "/demo", element: <Demo /> }];
`);
		// 覆盖前两条已保证不抛；本条显式 import 的具名成员在源码扫描面内，
		// 成功返回即证明内置导出面逻辑未破坏既有推断路径。
		await expect(readModuleDefinition(entry, projectRoot)).resolves.toMatchObject({
			name: "demo",
		});
	});
});
