import { arrayMove } from "@dnd-kit/sortable";

/** 拖拽落定：视觉序 → 步长 10 的显式覆盖序列；from/to 缺失或同行 = 无操作（null） */
export function dragSequence(rows: Array<{ path: string }>, activeId: string, overId: string): { order: string[], drafts: Record<string, number> } | null {
	const from = rows.findIndex(r => r.path === activeId);
	const to = rows.findIndex(r => r.path === overId);
	if (from < 0 || to < 0 || from === to)
		return null;
	const ordered = arrayMove(rows, from, to);
	const drafts: Record<string, number> = {};
	ordered.forEach((r, i) => {
		drafts[r.path] = (i + 1) * 10;
	});
	return { order: ordered.map(r => r.path), drafts };
}
