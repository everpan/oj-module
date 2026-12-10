// BDD：脚手架 package.json scripts 与模板的双写守卫（T3，发布工程师评审建议）。
// 生成器（init.ts generatePackageJson）与模板（templates/package.json）各写一份 scripts，
// 人肉同步必漂移（实证：typecheck:api 曾漏发生成器）——钉成测试：生成 scripts 的每个键
// 都必须存在于模板 scripts（值一致），新增 script 先改模板再改生成器。
import fs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generatePackageJson } from "../init";

const cliRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

describe("脚手架 package.json scripts 双写守卫（T3）", () => {
	it("生成 scripts 的每个键都存在于模板且值一致", () => {
		const template = JSON.parse(fs.readFileSync(join(cliRoot, "templates/package.json"), "utf-8"));
		const generated = generatePackageJson(cliRoot, "guard-check");
		for (const [key, value] of Object.entries(generated.scripts)) {
			expect(template.scripts[key], `生成器有而模板无的 script：${key}（先改 templates/package.json）`)
				.toBe(value);
		}
	});

	it("多方案 scripts 齐备：new / bundle / typecheck:api", () => {
		const generated = generatePackageJson(cliRoot, "guard-check");
		expect(generated.scripts.new).toBe("ojm new");
		expect(generated.scripts.bundle).toBe("ojm build --bundle");
		expect(generated.scripts["typecheck:api"]).toBe("tsc --noEmit -p src/tsconfig.json");
	});
});

// BDD：docs/plans/20261210-1036-init-dnd-kit-devdeps.md（2026-12-10 全量线真机首发实锤）——
// 模板 web/system/pages/menus/ import @dnd-kit/{core,sortable,utilities}，生成器 devDependencies
// 漏配 → 全新 init 工程 `pnpm typecheck`（根 gate）TS2307 ×5。scripts 已有双写守卫，
// devDependencies 没有——补守卫防再漂移。
describe("脚手架 package.json devDependencies 双写守卫（@dnd-kit）", () => {
	const hostVersions = JSON.parse(fs.readFileSync(join(cliRoot, "vendor/host-versions.json"), "utf-8")).matrix as Record<string, string>;

	/** 模板 web/system 源文件里直接 import 的 @dnd-kit 系包名（去重） */
	function scanTemplateDndKitImports(): string[] {
		const dirs = [join(cliRoot, "templates/src/app/web/system")];
		const pkgs = new Set<string>();
		const walk = (dir: string) => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const full = join(dir, entry.name);
				if (entry.isDirectory()) {
					walk(full);
				}
				else if (/\.(?:tsx?|mts|cts)$/.test(entry.name)) {
					const src = fs.readFileSync(full, "utf-8");
					for (const m of src.matchAll(/from\s+["']@dnd-kit\/[^"']+["']/g))
						pkgs.add(m[0].slice(m[0].indexOf("@"), -1));
				}
			}
		};
		for (const dir of dirs)
			walk(dir);
		return [...pkgs];
	}

	it("生成 devDependencies 含 @dnd-kit 三件套且值为具体版本（非 *）", () => {
		const generated = generatePackageJson(cliRoot, "guard-check");
		for (const name of ["@dnd-kit/core", "@dnd-kit/sortable", "@dnd-kit/utilities"]) {
			const version = generated.devDependencies?.[name];
			expect(version, `devDependencies 缺 ${name}（模板 menus 页直接 import）`).toBeDefined();
			expect(version).not.toBe("*");
			expect(version).toBe(hostVersions[name]);
		}
	});

	it("双写守卫：模板 web/system 直接 import 的 @dnd-kit 包都在生成 devDependencies", () => {
		const imported = scanTemplateDndKitImports();
		expect(imported.length).toBeGreaterThan(0); // 夹具自检：扫描确实抓到了 import
		const generated = generatePackageJson(cliRoot, "guard-check");
		for (const name of imported) {
			const version = generated.devDependencies?.[name];
			expect(version, `模板 import ${name} 但生成器 devDependencies 未配（双写漂移）`).toBeDefined();
			expect(version).not.toBe("*");
		}
	});
});
