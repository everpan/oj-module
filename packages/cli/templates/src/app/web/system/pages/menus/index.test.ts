import { describe, expect, it } from "vitest";

import { dragSequence } from "./drag-sequence";

/**
 * 菜单管理拖拽排序（UC-2 补充）：拖拽落定 = 视觉序 → 步长 10 的显式覆盖序列。
 * 纯函数断言（渲染/传感器交互不在此测）。
 */
describe("dragSequence（拖拽落定顺序赋值）", () => {
	const rows = [{ path: "/a" }, { path: "/b" }, { path: "/c" }];

	it("把末行拖到首位：全部行按视觉序赋 10/20/30", () => {
		expect(dragSequence(rows, "/c", "/a")).toEqual({
			order: ["/c", "/a", "/b"],
			drafts: { "/a": 20, "/b": 30, "/c": 10 },
		});
	});

	it("相邻互换：只影响受影响区间，但全表重排为显式序列（全量 PUT 语义）", () => {
		const seq = dragSequence(rows, "/a", "/b")!;
		expect(seq.order).toEqual(["/b", "/a", "/c"]);
		expect(seq.drafts["/c"]).toBe(30);
	});

	it.each([
		["同行为空操作", "/b", "/b"],
		["未知 active", "/x", "/a"],
		["未知 over", "/a", "/x"],
	])("%s → null", (_name, a, o) => {
		expect(dragSequence(rows, a, o)).toBeNull();
	});
});
