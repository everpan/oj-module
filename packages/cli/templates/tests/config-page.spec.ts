// BDD：模板宿主配置管理页移植钉（docs/prd/20261216-0008 §2）。
// 真机缺陷回填：模板 routes.ts 此前无 /system/config 路由 → ojm init 站点任何角色
// 都看不到配置管理菜单（admin/superadmin 双角色复现）。本 spec 锁两道防漂移面：
// ① 路由声明（path/title/roles/lazy 指向）；② i18n config 段双语键集合对称 + menu.config。
// 场景「菜单可见性（真机）」由 TP-3 模板站点 dev 双角色登录人工验证，不在本 spec 覆盖面。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SYSTEM_WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/app/web/system");

// 与仓库 web/system/pages/config 同构的八文件（设计稿 §1 适配点清单）
const PAGE_FILES = [
	"index.tsx",
	"config-view.tsx",
	"audit-drawer.tsx",
	"audit-snapshot.ts",
	"config-filter.ts",
	"confirm-flows.tsx",
	"leave-guard.ts",
	"use-config-editor.ts",
];

// 递归收集叶子键全路径（双语键集合一致性比对的口径：深层结构也要对齐）
function leafKeys(obj: Record<string, unknown>, prefix = ""): string[] {
	return Object.entries(obj).flatMap(([k, v]) => {
		const p = prefix ? `${prefix}.${k}` : k;
		return (v !== null && typeof v === "object") ? leafKeys(v as Record<string, unknown>, p) : [p];
	});
}

describe("模板宿主配置管理页", () => {
	it("routes.ts 声明 /system/config 子路由（title=system:menu.config、roles=SYSTEM_ROLES、lazy 指向 pages/config）", () => {
		const routes = fs.readFileSync(path.join(SYSTEM_WEB, "routes.ts"), "utf8");
		expect(routes).toContain("path: \"/system/config\"");
		expect(routes).toContain("title: \"system:menu.config\"");
		expect(routes).toContain("lazy(() => import(\"./pages/config\"))");
		// roles 挂 SYSTEM_ROLES 常量（与 /system 根同门禁），常量值必须含 admin 与 superadmin
		expect(routes).toMatch(/path: "\/system\/config"[\s\S]{0,200}roles: SYSTEM_ROLES/);
		const rolesConst = routes.match(/const SYSTEM_ROLES = (\[[^\]]*\])/)?.[1] ?? "";
		expect(rolesConst).toContain("\"admin\"");
		expect(rolesConst).toContain("\"superadmin\"");
	});

	it("pages/config 八文件齐备且 import 全部来自 @oj-module/runtime（无 #src 内部别名泄漏）", () => {
		for (const f of PAGE_FILES) {
			const p = path.join(SYSTEM_WEB, "pages", "config", f);
			expect(fs.existsSync(p), f).toBe(true);
			const src = fs.readFileSync(p, "utf8");
			expect(src.includes("#src/"), `${f} 不得引用 runtime 内部别名 #src/*`).toBe(false);
			for (const m of src.matchAll(/from "([^"]+)"/g)) {
				const spec = m[1];
				// 相对导入（页面侧文件同目录）或裸包名（antd / react / tanstack 等）均合法；
				// @oj-module 域只许公共入口 @oj-module/runtime（禁深路径/内部别名）
				if (spec.startsWith("@oj-module/"))
					expect(spec, f).toBe("@oj-module/runtime");
			}
		}
	});

	it("i18n：zh-CN/en-US config 段键集合一致且 menu.config 双语齐全", () => {
		const zh = JSON.parse(fs.readFileSync(path.join(SYSTEM_WEB, "locales", "zh-CN.json"), "utf8")) as Record<string, any>;
		const en = JSON.parse(fs.readFileSync(path.join(SYSTEM_WEB, "locales", "en-US.json"), "utf8")) as Record<string, any>;
		expect(zh.menu?.config).toBeTruthy();
		expect(en.menu?.config).toBeTruthy();
		const zhKeys = leafKeys(zh.config).sort();
		const enKeys = leafKeys(en.config).sort();
		expect(zhKeys.length).toBeGreaterThan(0);
		expect(zhKeys).toEqual(enKeys);
	});
});
