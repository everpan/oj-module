import { describe, expect, it } from "vitest";

import { dragSequence } from "./drag-sequence";

/**
 * 菜单管理拖拽排序（UC-2 补充）：双段序轴（20261020 契约）——正负分区，
 * 跨区拖拽无效；段内重排保持符号。主区赋 10/20/30…（升序），底部固定区
 * 赋 -10N…-10（段内升序，-2 在 -1 上面）。纯函数断言（渲染/传感器不在此测）。
 */
describe("dragSequence（拖拽落定顺序赋值）", () => {
	const rows = [
		{ path: "/a", order: 10 },
		{ path: "/b", order: 20 },
		{ path: "/c", order: 30 },
	];
	const withBottom = [
		{ path: "/a", order: 10 },
		{ path: "/sys", order: -100 },
		{ path: "/sys2", order: -50 },
	];

	it("主区内末行拖到首位：段内全部按视觉序赋 10/20/30（符号不变）", () => {
		expect(dragSequence(rows, "/c", "/a")).toEqual({
			order: ["/c", "/a", "/b"],
			drafts: { "/a": 20, "/b": 30, "/c": 10 },
		});
	});

	it("底部固定区拖拽：赋负值且段内升序（-2 在 -1 上面），主区行不受扰", () => {
		const seq = dragSequence(withBottom, "/sys2", "/sys")!;
		expect(seq.order).toEqual(["/a", "/sys2", "/sys"]);
		expect(seq.drafts).toEqual({ "/sys": -10, "/sys2": -20 });
	});

	it("跨区拖拽（正 → 负）无效：调序不改变原顺序的符号", () => {
		expect(dragSequence(withBottom, "/a", "/sys")).toBeNull();
	});

	it("跨区拖拽（负 → 正）同样无效", () => {
		expect(dragSequence(withBottom, "/sys", "/a")).toBeNull();
	});

	it.each([
		["同行为空操作", "/b", "/b"],
		["未知 active", "/x", "/a"],
		["未知 over", "/a", "/x"],
	])("%s → null", (_name, a, o) => {
		expect(dragSequence(rows, a, o)).toBeNull();
	});
});
