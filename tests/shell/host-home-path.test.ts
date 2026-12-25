import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { PROJECT_ROOT } from "../helpers/paths";

const src = fs.readFileSync(path.join(PROJECT_ROOT, "packages/cli/shell/src/host.tsx"), "utf-8");

describe("宿主壳链首页路由配置注入与 / 重定向", () => {
	it("h1：Boot 从匿名 login-methods 解析 home_path 并注入 globalStore", () => {
		expect(src).toContain("home_path");
		expect(src).toContain("setHomePath(");
	});

	it("h2：index 路由消费 useHomePath 动态重定向，不再写死 hostRoutes[0]?.path", () => {
		const start = src.indexOf("function buildShellChildren()");
		expect(start).toBeGreaterThan(-1);
		const body = src.slice(start, start + 800);
		expect(body).not.toContain("hostRoutes[0]?.path");
		expect(src).toContain("useHomePath");
	});
});
