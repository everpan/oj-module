import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import mod from "../../web/system/entry";
import { MODULES_DIR } from "../helpers/paths";

/**
 * T8：配置管理路由 + i18n 骨架。
 * roles 取 ["admin"]（P0 探针①实证 GET /system/config 200 开放，与兄弟页一致）。
 */
describe("配置管理 entry 路由与 i18n 骨架（T8）", () => {
	it("entry 路由含 /system/config 子路由，title 为 system:menu.config，roles 为 admin", () => {
		const parent = mod.routes.find(r => r.path === "/system");
		expect(parent).toBeDefined();
		const configRoute = parent?.children?.find(r => r.path === "/system/config");
		expect(configRoute).toBeDefined();
		expect(configRoute?.handle.title).toBe("system:menu.config");
		expect(configRoute?.handle.roles).toEqual(["admin"]);
	});

	it("config 页面文件存在且为默认导出组件，挂载浏览视图（T9 起 title 归 config-view）", () => {
		const pagePath = path.join(MODULES_DIR, "system", "pages", "config", "index.tsx");
		expect(fs.existsSync(pagePath)).toBe(true);
		const content = fs.readFileSync(pagePath, "utf-8");
		expect(content).toContain("export default function");
		expect(content).toContain("BasicContent");
		expect(content).toContain("config-view");
		expect(fs.existsSync(path.join(MODULES_DIR, "system", "pages", "config", "config-view.tsx"))).toBe(true);
	});

	it("两份 locale JSON 均含 menu.config 与 config.title", () => {
		for (const locale of ["zh-CN", "en-US"]) {
			const json = JSON.parse(fs.readFileSync(path.join(MODULES_DIR, "system", "locales", `${locale}.json`), "utf-8"));
			expect(json.menu.config, `${locale}: missing menu.config`).toBeTruthy();
			expect(json.config?.title, `${locale}: missing config.title`).toBeTruthy();
		}
	});
});
