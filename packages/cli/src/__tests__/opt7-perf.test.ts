import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectBareImportedNames, readModuleDefinition } from "../build/module-def";
import { implementedRouteKeys, scanHandlerFile } from "../contract/handler-scan";

const tempDirs: string[] = [];
function tmpDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-opt7-"));
	tempDirs.push(dir);
	return dir;
}
afterEach(() => {
	while (tempDirs.length > 0)
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("模块元数据扫描记忆化（OPT-7）", () => {
	it("collectBareImportedNames 导出可复用扫描结果", () => {
		const root = tmpDir();
		fs.mkdirSync(path.join(root, "m1"), { recursive: true });
		fs.writeFileSync(path.join(root, "m1/a.ts"), "import { alpha, beta as b } from \"pkg-x\";\nexport default alpha;\n");
		const names = collectBareImportedNames(root);
		expect(new Set(names.get("pkg-x"))).toEqual(new Set(["alpha", "beta", "default"]));
	});

	it("readModuleDefinition 传入预计算 bareNames 与不传结果一致（modulesSrc 内入口）", async () => {
		const projectRoot = tmpDir();
		fs.writeFileSync(path.join(projectRoot, "package.json"), JSON.stringify({ type: "module" }));
		const modulesSrc = path.join(projectRoot, "src");
		const dir = path.join(modulesSrc, "demo", "web");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "entry.ts"), "export default { name: \"demo\", version: \"1.0.0\", description: \"fixture\", routes: [] };\n");
		const bareNames = collectBareImportedNames(modulesSrc);
		const plain = await readModuleDefinition(path.join(dir, "entry.ts"), projectRoot);
		const cached = await readModuleDefinition(path.join(dir, "entry.ts"), projectRoot, bareNames);
		expect(cached).toEqual(plain);
		expect(cached.name).toBe("demo");
	}, 20_000);
});

describe("scanHandlerFile 传入已读文本（OPT-7）", () => {
	it("传入 text 时不二次读盘，路由键与 implementedRouteKeys 一致", () => {
		const dir = tmpDir();
		const file = path.join(dir, "users.ts");
		const source = "export default { get: Object.assign(async () => {}, { schema: { path: \"/users\" } }) };\n";
		fs.writeFileSync(file, source);
		// 文件已删除但传了 text 也应能扫描成功（证明未二次 readFileSync）
		const rows = scanHandlerFile(path.join(dir, "ghost.ts"), dir, "m", "export const x = 1;\n");
		expect(rows).toEqual([]);
		expect(scanHandlerFile(file, dir, "m", source)).toEqual(scanHandlerFile(file, dir, "m"));
		expect(implementedRouteKeys([{ name: "m", dir }])).toEqual(new Set());
	});
});
