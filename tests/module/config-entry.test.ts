import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import mod from "../../web/system/entry";
import { DANGER_KEY_HINTS } from "../../web/system/pages/config/config-filter";
import { MODULES_DIR } from "../helpers/paths";

/**
 * T8：配置管理路由 + i18n 骨架。
 * roles 取 ["admin", "superadmin"]（P0 探针① GET 200 开放；T19 真机实证 superadmin 仅持 superadmin 角色，需显式放行方可编辑）。
 */
describe("配置管理 entry 路由与 i18n 骨架（T8）", () => {
	it("entry 路由含 /system/config 子路由，title 为 system:menu.config，roles 为 admin 与 superadmin", () => {
		const parent = mod.routes.find(r => r.path === "/system");
		expect(parent).toBeDefined();
		const configRoute = parent?.children?.find(r => r.path === "/system/config");
		expect(configRoute).toBeDefined();
		expect(configRoute?.handle.title).toBe("system:menu.config");
		expect(configRoute?.handle.roles).toEqual(["admin", "superadmin"]);
		expect(parent?.handle.roles).toEqual(["admin", "superadmin"]);
		expect(mod.config?.requiredRoles).toEqual(["admin", "superadmin"]);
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

	// T17：module-i18n-consistency 仅扫字面量 t("...")，此处补动态 c("...") 键与全量双语齐套钉
	it("zh-CN / en-US 全量 key 路径齐套，且 config 源码字面量与动态 c() 键均双语存在", () => {
		function flattenKeys(obj: Record<string, unknown>, prefix = ""): string[] {
			return Object.entries(obj).flatMap(([k, v]) => {
				const key = prefix ? `${prefix}.${k}` : k;
				return v && typeof v === "object" ? flattenKeys(v as Record<string, unknown>, key) : [key];
			});
		}
		function hasKey(obj: Record<string, unknown>, dotted: string): boolean {
			const hit = dotted.split(".").reduce<unknown>((acc, part) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[part] : undefined), obj);
			return hit != null;
		}
		const localesDir = path.join(MODULES_DIR, "system", "locales");
		const zh = JSON.parse(fs.readFileSync(path.join(localesDir, "zh-CN.json"), "utf-8"));
		const en = JSON.parse(fs.readFileSync(path.join(localesDir, "en-US.json"), "utf-8"));
		expect(flattenKeys(zh).sort()).toEqual(flattenKeys(en).sort());

		const configDir = path.join(MODULES_DIR, "system", "pages", "config");
		const used = new Set<string>();
		for (const file of fs.readdirSync(configDir).filter(f => /\.tsx?$/.test(f))) {
			const src = fs.readFileSync(path.join(configDir, file), "utf-8");
			for (const m of src.matchAll(/t\("system:([^"]+)"/g)) used.add(m[1]);
			for (const m of src.matchAll(/\bc\("([^"]+)"/g)) used.add(`config.${m[1]}`);
		}
		for (const hintKey of Object.values(DANGER_KEY_HINTS))
			used.add(`config.${hintKey}`);
		expect(used.size).toBeGreaterThan(0);
		for (const key of used) {
			expect(hasKey(zh, key), `missing zh-CN: ${key}`).toBe(true);
			expect(hasKey(en, key), `missing en-US: ${key}`).toBe(true);
		}
	});
});
