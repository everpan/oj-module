import type { ProjectLayout } from "../../packages/cli/src/layout";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { aliasPathEntries, renderAliasPaths } from "../../packages/cli/src/alias-paths";
import { deepMerge } from "../../packages/cli/src/dev-secrets";
import { isReferenceApiForm } from "../../packages/cli/src/manifest-contract";
import { toCsv } from "../../packages/cli/templates/src/app/web/system/pages/bot/csv";
import { buildTreeData, subtreeIds } from "../../packages/cli/templates/src/app/web/system/pages/departments/tree";

const tempDirs: string[] = [];
function tmpDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-cli-char-"));
	tempDirs.push(dir);
	return dir;
}
afterEach(() => {
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("部门树底座 buildTreeData / subtreeIds（uc #1/#2 现状契约锁定）", () => {
	const titleOf = (d: { id: number }) => d.id;

	it("常规多级与孤儿提根", () => {
		const tree = buildTreeData([{ id: 1, parentId: null }, { id: 2, parentId: 1 }, { id: 3, parentId: 2 }], titleOf);
		expect(tree).toEqual([{ key: 1, title: 1, children: [{ key: 2, title: 2, children: [{ key: 3, title: 3, children: [] }] }] }]);

		const orphan = buildTreeData([{ id: 1, parentId: null }, { id: 5, parentId: 99 }], titleOf);
		expect(orphan.map(n => n.key)).toEqual([1, 5]);
	});

	it("自环与互指环不丢节点、不重复挂（emitted 去重）", () => {
		const selfLoop = buildTreeData([{ id: 1, parentId: null }, { id: 2, parentId: 2 }], titleOf);
		expect(selfLoop.map(n => n.key)).toEqual([1, 2]);
		expect(selfLoop[1].children).toEqual([]);

		const mutual = buildTreeData([{ id: 1, parentId: 2 }, { id: 2, parentId: 1 }], titleOf);
		expect(mutual).toEqual([{ key: 1, title: 1, children: [{ key: 2, title: 2, children: [] }] }]);
	});

	it("超深链 depth>32 时第二兜底循环补挂为分段根（现状锁定，防误改丢节点）", () => {
		const rows = Array.from({ length: 35 }, (_, i) => ({ id: i + 1, parentId: i === 0 ? null : i }));
		const tree = buildTreeData(rows, titleOf);
		expect(tree.map(n => n.key)).toEqual([1, 34]);
		let count = 0;
		const walk = (nodes: typeof tree): void => {
			for (const n of nodes) {
				count += 1;
				walk(n.children as typeof tree);
			}
		};
		walk(tree);
		expect(count).toBe(35);
	});

	it("subtreeIds 多根并集、成环终止与种子保留现状", () => {
		const rows = [{ id: 1, parentId: null }, { id: 2, parentId: 1 }, { id: 3, parentId: 2 }, { id: 4, parentId: null }];
		expect([...subtreeIds(rows, [1, 4])]).toEqual([1, 4, 2, 3]);

		const cyclic = [{ id: 1, parentId: 2 }, { id: 2, parentId: 1 }, { id: 3, parentId: 2 }];
		expect([...subtreeIds(cyclic, [1])].sort()).toEqual([1, 2, 3]);

		// 现状：Set 以 roots 初始化，不在 rows 里的种子 id 99 也保留（插入序为 Set 迭代序）
		expect(subtreeIds([{ id: 1, parentId: null }, { id: 2, parentId: 1 }], [1, 99]).has(99)).toBe(true);
	});
});

describe("bot CSV 导出 toCsv（uc #3 字节级契约）", () => {
	it("逗号/引号/换行转义、CRLF 行尾与末尾 CRLF", () => {
		expect(toCsv(["a", "b"], [["x,y", "q\"z"], [0, ""]])).toBe("a,b\r\n\"x,y\",\"q\"\"z\"\r\n0,\r\n");
		expect(toCsv(["v"], [["line1\nline2"]])).toBe("v\r\n\"line1\nline2\"\r\n");
		expect(toCsv(["provider", "external_sub"], [])).toBe("provider,external_sub\r\n");
	});
});

describe("tsconfig alias paths（uc #8 manifest 名与目录名分叉）", () => {
	function layoutOf(root: string, kind: ProjectLayout["kind"] = "module-root"): ProjectLayout {
		return {
			kind,
			projectRoot: root,
			modulesSrc: path.join(root, "src"),
			distDir: path.join(root, "dist/web"),
			apiDist: path.join(root, "dist/api"),
			watchTarget: path.join(root, "src"),
		};
	}

	it("键取 manifest name、值路径取目录相对路径；坏 manifest 回退目录名并按目录名排序", () => {
		const root = tmpDir();
		fs.mkdirSync(path.join(root, "src/crm-dir/api"), { recursive: true });
		fs.writeFileSync(path.join(root, "src/crm-dir/api/manifest.yaml"), "name: crm\n");
		fs.mkdirSync(path.join(root, "src/b-dir/api"), { recursive: true });
		fs.writeFileSync(path.join(root, "src/b-dir/api/manifest.yaml"), "\": bad: [\n");
		// 现状：scanModuleRoot 以 api/manifest.yaml 存在与否识别模块；无 manifest 目录不进 paths
		fs.mkdirSync(path.join(root, "src/a-dir/api"), { recursive: true });
		// 空白 name 回退目录名
		fs.mkdirSync(path.join(root, "src/c-dir/api"), { recursive: true });
		fs.writeFileSync(path.join(root, "src/c-dir/api/manifest.yaml"), "name: \"  \"\n");

		const entries = aliasPathEntries(layoutOf(root));
		expect(entries).toEqual({
			"#/b-dir/*": ["./src/b-dir/api/*"],
			"#/c-dir/*": ["./src/c-dir/api/*"],
			"#/crm/*": ["./src/crm-dir/api/*"],
		});
		const rendered = renderAliasPaths(layoutOf(root));
		expect(rendered.indexOf("\"#/b-dir/*\"")).toBeLessThan(rendered.indexOf("\"#/crm/*\""));
		expect(rendered.endsWith("\n")).toBe(true);
	});

	it("非 module-root 布局输出空 paths", () => {
		const root = tmpDir();
		const layout = layoutOf(root, "flat");
		expect(aliasPathEntries(layout)).toEqual({});
		expect(renderAliasPaths(layout)).toContain("\"paths\": {}");
	});
});

describe("deepMerge 与 isReferenceApiForm（uc #9/#10 纯函数现状锁定）", () => {
	it("数组整体替换、递归合并且不突变入参", () => {
		const tracked = { a: [1, 2, 3], c: { x: 1 }, keep: true };
		const local = { a: [9], c: { y: 2 } };
		const out = deepMerge(tracked, local);
		expect(out).toEqual({ a: [9], c: { x: 1, y: 2 }, keep: true });
		expect(tracked.c).toEqual({ x: 1 });
		expect(out.c).not.toBe(tracked.c);
	});

	it("显式 undefined 键覆盖现状、primitive 与 object 冲突不递归", () => {
		const out = deepMerge({ a: 1, b: 2 }, { a: undefined });
		expect(Object.keys(out)).toContain("a");
		expect(out.a).toBeUndefined();
		expect(deepMerge({ a: 1 }, { a: { x: 1 } })).toEqual({ a: { x: 1 } });
	});

	it("isReferenceApiForm 边界表", () => {
		for (const bad of [null, undefined, "x", []])
			expect(isReferenceApiForm(bad)).toBe(false);
		expect(isReferenceApiForm({})).toBe(true);
		expect(isReferenceApiForm({ foo: 1 })).toBe(true);
		expect(isReferenceApiForm({ tables: {} })).toBe(false);
		expect(isReferenceApiForm({ deps: {} })).toBe(false);
		expect(isReferenceApiForm({ tables: undefined, deps: undefined })).toBe(true);
	});
});
