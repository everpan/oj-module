import { arrayMove } from "@dnd-kit/sortable";

/**
 * 拖拽落定（双段序轴，20261020 契约）：正负分区——order ≥ 0 主菜单区在前，
 * order < 0 底部固定区在后（系统管理 pin 侧边栏底部）。跨区拖拽无效；
 * 段内重排**保持符号**：主区赋 10/20/30…（升序），底部固定区赋 -10N…-10
 * （段内升序，-2 在 -1 上面）。调序永不改变原顺序的正负。
 */
export function dragSequence(rows: Array<{ path: string, order: number }>, activeId: string, overId: string): { order: string[], drafts: Record<string, number> } | null {
	const from = rows.findIndex(r => r.path === activeId);
	const to = rows.findIndex(r => r.path === overId);
	if (from < 0 || to < 0 || from === to)
		return null;
	const isNeg = (v: number) => v < 0;
	// 跨区拖拽：正负分组不互串（主区菜单拖不到底部固定区，反之亦然）
	if (isNeg(rows[from].order) !== isNeg(rows[to].order))
		return null;
	const ordered = arrayMove(rows, from, to);
	const drafts: Record<string, number> = {};
	const zone = ordered.filter(r => isNeg(r.order) === isNeg(rows[from].order));
	if (isNeg(rows[from].order)) {
		zone.forEach((r, i) => {
			drafts[r.path] = -10 * (zone.length - i);
		});
	}
	else {
		zone.forEach((r, i) => {
			drafts[r.path] = (i + 1) * 10;
		});
	}
	return { order: ordered.map(r => r.path), drafts };
}
