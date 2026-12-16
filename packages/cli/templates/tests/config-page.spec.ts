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
	it("routes.ts 声明 /system/framework/config 子路由（title=system:menu.config、roles=SYSTEM_ROLES、lazy 指向 pages/config；第二轮 R2 下沉基础管理）", () => {
		const routes = fs.readFileSync(path.join(SYSTEM_WEB, "routes.ts"), "utf8");
		expect(routes).toContain("path: \"/system/framework/config\"");
		// 旧二级路径必须消失（下沉后不保留别名路由）
		expect(routes).not.toContain("path: \"/system/config\"");
		expect(routes).toContain("title: \"system:menu.config\"");
		expect(routes).toContain("lazy(() => import(\"./pages/config\"))");
		// roles 挂 SYSTEM_ROLES 常量（与 /system 根同门禁），常量值必须含 admin 与 superadmin
		expect(routes).toMatch(/path: "\/system\/framework\/config"[\s\S]{0,200}roles: SYSTEM_ROLES/);
		const rolesConst = routes.match(/const SYSTEM_ROLES = (\[[^\]]*\])/)?.[1] ?? "";
		expect(rolesConst).toContain("\"admin\"");
		expect(rolesConst).toContain("\"superadmin\"");
	});

	it("第二轮 R3-R6：db 添加键泛化 + DSN 只读行 + composite textarea + platform 只读伪段（docs/prd/20261216-1030 §2）", () => {
		const view = fs.readFileSync(path.join(SYSTEM_WEB, "pages", "config", "config-view.tsx"), "utf8");
		// runtime 单源（isDirtyLeaf 深度比对 / platform 类型）
		const patchSrc = fs.readFileSync(
			path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../runtime/src/api/platform-config/patch.ts"),
			"utf8",
		);
		// R3：add-key 不再 vars 专属——vars 与 db 两段都可添加；db 删键仅限新增键
		expect(view).toMatch(/showSection === "vars" \|\| showSection === "db"/);
		expect(view).toContain("config-add-key");
		// R4：db 段只读 DSN 行（GET 摘要无 config_path——真机复核，走匿名 health 端点）
		expect(view).toContain("config-db-dsn");
		expect(view).toContain("fetchSystemConfigPath");
		// R6：platform 只读伪段（LOCAL_ONLY 快照展示，superadmin 有快照才入菜单）
		expect(view).toContain("config-platform");
		expect(view).toContain("platformSectionLabel");
		expect(view).toContain("platformLocalOnlyHint");
		expect(patchSrc).toContain("trusted_paths");
		// R5：composite 叶走 TextArea（多行 JSON），非法 JSON 不落 edits
		expect(view).toContain("case \"composite\"");
		expect(view).toContain("Input.TextArea");
		expect(view).toContain("jsonInvalid");
		// runtime isDirtyLeaf：composite 深度比对（JSON.parse 新对象不得恒判脏）
		expect(patchSrc).toMatch(/composite[\s\S]{0,200}JSON\.stringify/);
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
