import { describe, expect, it, vi } from "vitest";

import { collectAllPages } from "../../packages/cli/templates/src/app/web/system/pages/bot/collect-pages";

describe("审计导出分页拉齐（G6-09 OBO）", () => {
	it("given total=1200 单页上限 500 when collectAllPages then 调 3 次并合并 1200 条不丢尾页", async () => {
		const all = Array.from({ length: 1200 }, (_, i) => ({ id: i + 1 }));
		const fetchPage = vi.fn(async ({ current, pageSize }: { current: number, pageSize: number }) => ({
			list: all.slice((current - 1) * pageSize, current * pageSize),
			total: all.length,
		}));

		const rows = await collectAllPages(fetchPage, 500);

		expect(fetchPage).toHaveBeenCalledTimes(3);
		expect(fetchPage.mock.calls.map(c => c[0])).toEqual([
			{ current: 1, pageSize: 500 },
			{ current: 2, pageSize: 500 },
			{ current: 3, pageSize: 500 },
		]);
		expect(rows).toHaveLength(1200);
		expect(rows[0]).toEqual({ id: 1 });
		expect(rows[1199]).toEqual({ id: 1200 });
	});

	it("given 后端把 pageSize 截断为 100 when collectAllPages then 仍拉齐全部且不重复", async () => {
		const all = Array.from({ length: 1200 }, (_, i) => i + 1);
		const fetchPage = vi.fn(async ({ current }: { current: number, pageSize: number }) => ({
			list: all.slice((current - 1) * 100, current * 100),
			total: all.length,
		}));

		const rows = await collectAllPages(fetchPage, 500);
		expect(rows).toEqual(all);
	});

	it("given 空结果 when collectAllPages then 空页安全终止不死循环", async () => {
		const fetchPage = vi.fn(async () => ({ list: [] as number[], total: 0 }));
		const rows = await collectAllPages(fetchPage, 500);
		expect(rows).toEqual([]);
		expect(fetchPage).toHaveBeenCalledTimes(1);
	});
});
