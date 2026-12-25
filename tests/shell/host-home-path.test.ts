import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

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

	it("shellHomeRedirect 以宿主 getHostRoutes() 匹配、首路由兜底，并等待角色/路由同步完成后跳转", () => {
		const start = src.indexOf("function ShellHomeRedirect()");
		expect(start).toBeGreaterThan(-1);
		const body = src.slice(start, src.indexOf("function buildShellChildren()", start));
		expect(body).toContain("getHostRoutes()");
		expect(body).toContain("hostRoutes[0]?.path");
		expect(body).toContain("lastRoleSyncPromise");
		expect(body).toContain("useHomePath(");
	});
});
