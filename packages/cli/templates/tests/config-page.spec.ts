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
		// R6（转段模型裁定 2026-12-16）：platform 为常规表管理段——危险段门控（stage 输段名
		// 确认）、编辑/暂存/reload 走既有全套；非 superadmin doc 内该段省略（oj 侧门禁）
		expect(view).toMatch(/DANGER_SECTIONS = new Set\(\[[^\]]*"platform"[^\]]*\]\)/);
		expect(patchSrc).toContain("trusted_paths");
		// R5：composite 叶走 TextArea（多行 JSON），非法 JSON 不落 edits；行内重复提示
		// 降噪——compositeHint 脚注退场，逐 key 文档吸收 JSON 编辑语义（R7）
		expect(view).toContain("case \"composite\"");
		expect(view).toContain("Input.TextArea");
		expect(view).toContain("jsonInvalid");
		expect(view).not.toContain("t(\"system:config.compositeHint\")");
		// R9：masked 叶 superadmin 用 Input.Password（自带小眼睛核对明文输入），只读层
		// 纯密文 Input 无切换（GET 恒脱敏，明文不出网）
		expect(view).toContain("Input.Password");
		expect(view).toContain("visibilityToggle");
		// runtime isDirtyLeaf：composite 深度比对（JSON.parse 新对象不得恒判脏）
		expect(patchSrc).toMatch(/composite[\s\S]{0,200}JSON\.stringify/);
	});

	it("r8 添加段：部署形态段骨架字典 + 添加入口 + 骨架随 patch 落库（docs/prd/20261216-1030 §R8）", () => {
		const docsSrc = fs.readFileSync(path.join(SYSTEM_WEB, "pages", "config", "config-docs.ts"), "utf8");
		expect(docsSrc).toContain("ADDABLE_SECTIONS");
		// 用户点名面：redis/es/smtp/oidc 同类部署段须有最小合法骨架（oidc 形状未证不入表）
		for (const sec of ["redis", "es", "blob", "smtp", "kafkas", "rabbits"]) {
			expect(docsSrc).toMatch(new RegExp(`^\\t${sec}: `, "m"));
		}
		const view = fs.readFileSync(path.join(SYSTEM_WEB, "pages", "config", "config-view.tsx"), "utf8");
		expect(view).toContain("config-add-section");
		// 骨架随 patch 落库（未触键也要能整段暂存）
		expect(view).toContain("pendingNewSections");
		expect(view).toMatch(/localHasPendingNew/);
	});

	it("r7 逐 key 文档：config-docs 字典齐备 + LeafRow 行上说明行 + 双语文档键对称", () => {
		const docsSrc = fs.readFileSync(path.join(SYSTEM_WEB, "pages", "config", "config-docs.ts"), "utf8");
		expect(docsSrc).toContain("CONFIG_KEY_DOCS");
		// 框架键覆盖面：auth/db/platform/server/tenant 五段均有条目
		for (const sec of ["auth", "db", "platform", "server", "tenant"]) {
			expect(docsSrc).toMatch(new RegExp(`"${sec}\\.`));
		}
		const view = fs.readFileSync(path.join(SYSTEM_WEB, "pages", "config", "config-view.tsx"), "utf8");
		expect(view).toContain("CONFIG_KEY_DOCS");
		// 行上说明行渲染（键名 → i18n doc 键）
		expect(view).toMatch(/CONFIG_KEY_DOCS\[`?\$\{section\}/);
		const zh = JSON.parse(fs.readFileSync(path.join(SYSTEM_WEB, "locales", "zh-CN.json"), "utf8")) as Record<string, any>;
		const en = JSON.parse(fs.readFileSync(path.join(SYSTEM_WEB, "locales", "en-US.json"), "utf8")) as Record<string, any>;
		const docs = CONFIG_KEY_DOCS_SHAPE(docsSrc);
		expect(Object.keys(docs).length).toBeGreaterThanOrEqual(25);
		for (const i18nKey of Object.values(docs)) {
			expect(zh.config?.[i18nKey], `zh 缺 ${i18nKey}`).toBeTruthy();
			expect(en.config?.[i18nKey], `en 缺 ${i18nKey}`).toBeTruthy();
		}
	});

	// 从字典源码提取映射键（测试辅助：仅识别 `\"a.b\": \"docX\"` 形态的行）
	function CONFIG_KEY_DOCS_SHAPE(src: string): Record<string, string> {
		const out: Record<string, string> = {};
		for (const m of src.matchAll(/"([a-z]+\.\w+)":\s*"(doc[A-Za-z0-9]+)"/g))
			out[m[1]] = m[2];
		return out;
	}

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
