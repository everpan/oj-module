import fs from "node:fs";

import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveShellFallbackHome } from "../../packages/cli/shell/src/home-path";

import { PROJECT_ROOT } from "../helpers/paths";

const src = fs.readFileSync(path.join(PROJECT_ROOT, "packages/cli/shell/src/host.tsx"), "utf-8");

describe("宿主壳链首页路由配置注入与 / 重定向", () => {
	it("boot 从匿名 login-methods 解析 home_path 并注入 globalStore", () => {
		expect(src).toContain("home_path");
		expect(src).toContain("setHomePath(");
	});

	it("index 路由用 ShellHomeRedirect 动态重定向，不在 children 构建里写死首路由", () => {
		const start = src.indexOf("function buildShellChildren()");
		expect(start).toBeGreaterThan(-1);
		const body = src.slice(start, start + 800);
		expect(body).toContain("ShellHomeRedirect");
		expect(body).not.toContain("hostRoutes[0]?.path");
	});

	it("重定向组件 ShellHomeRedirect 使用共享兜底函数、getHostRoutes 匹配并等待角色/路由同步完成后跳转", () => {
		const start = src.indexOf("function ShellHomeRedirect()");
		expect(start).toBeGreaterThan(-1);
		const body = src.slice(start, src.indexOf("function buildShellChildren()", start));
		expect(body).toContain("getHostRoutes()");
		expect(body).toContain("resolveShellFallbackHome(");
		expect(body).not.toContain("hostRoutes[0]?.path");
		expect(body).toContain("lastRoleSyncPromise");
		expect(body).toContain("useHomePath(");
	});

	it("given 首路由非 /home 但路由表含 /home when 计算兜底首页 then 回落 /home", () => {
		expect(resolveShellFallbackHome([{ path: "/wiki" }, { path: "/home" }])).toBe("/home");
	});

	it("given 外部工程路由表无 /home when 计算兜底首页 then 回落首路由路径", () => {
		expect(resolveShellFallbackHome([{ path: "/docs" }, { path: "/wiki" }])).toBe("/docs");
	});

	it("given 路由表为空或无 path when 计算兜底首页 then 回落 /home", () => {
		expect(resolveShellFallbackHome([])).toBe("/home");
		expect(resolveShellFallbackHome([{}])).toBe("/home");
	});
});
