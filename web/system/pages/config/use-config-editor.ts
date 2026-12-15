// 配置编辑态机（T11，设计 §4.2/§8）：edits 为「段 → (叶路径 → 值)」覆盖层，基准 = GET doc（只读层）。
// 整段 patch 由 buildSectionPatch 在提交时构建（裁定 A）；hook 独立于组件文件（react-refresh 门禁）。
import type { FlatLeaf } from "@oj-module/runtime";
import type { ConfigEdits } from "./config-filter";

import { flattenLeaves, isDirtyLeaf } from "@oj-module/runtime";
import { useCallback, useMemo, useState } from "react";

import { getDirtyPaths } from "./config-filter";

export interface ConfigEditor {
	edits: ConfigEdits
	setEdit: (section: string, path: string, value: unknown) => void
	restore: (section: string, path: string) => void
	sectionDirtyCount: (section: string) => number
	isLocalDirty: boolean
	localDirtyCount: number
	getDirtyPaths: () => Map<string, Set<string>>
	clearEdits: () => void
}

export function useConfigEditor(doc: Record<string, unknown>): ConfigEditor {
	const [edits, setEdits] = useState<ConfigEdits>({});
	// 基准叶索引：触碰但未改值不产生 edit（§8 数据表），相等判定需基准值 + 类型
	const base = useMemo(() => {
		const m = new Map<string, Map<string, FlatLeaf>>();
		for (const [section, value] of Object.entries(doc))
			m.set(section, new Map(flattenLeaves(value).map(l => [l.path, l] as [string, FlatLeaf])));
		return m;
	}, [doc]);

	const restore = useCallback((section: string, path: string) => {
		setEdits((prev) => {
			const paths = { ...prev[section] };
			if (!(path in paths))
				return prev;
			delete paths[path];
			const next = { ...prev };
			if (Object.keys(paths).length === 0)
				delete next[section];
			else
				next[section] = paths;
			return next;
		});
	}, []);

	const setEdit = useCallback((section: string, path: string, value: unknown) => {
		// undefined 禁入 edits：JSON 序列化丢键 = 静默删键/删密钥（T6 评审钉）
		if (value === undefined)
			throw new TypeError(`config edit ${section}.${path}: undefined 值会被 JSON 序列化丢弃（静默删键），拒绝写入 edits`);
		// null = 删键哨兵，仅对基准存在的键登记；无基准叶（新增键）的 null 等价还原——
		// 否则留下无 UI 出口的幻影 null edit（脏态卡死 + no-op patch，T11 修复轮1）
		if (value === null && !base.get(section)?.has(path)) {
			restore(section, path);
			return;
		}
		setEdits((prev) => {
			const leaf = base.get(section)?.get(path);
			const paths = { ...prev[section] };
			// 触碰但未改值（含 masked 仍为 ******）不产生 edit
			if (leaf && !isDirtyLeaf(leaf, value))
				delete paths[path];
			else
				paths[path] = value;
			const next = { ...prev };
			if (Object.keys(paths).length === 0)
				delete next[section];
			else
				next[section] = paths;
			return next;
		});
	}, [base, restore]);

	const clearEdits = useCallback(() => setEdits({}), []);

	const dirtyMap = useMemo(() => getDirtyPaths(edits), [edits]);
	return {
		edits,
		setEdit,
		restore,
		sectionDirtyCount: (section: string) => Object.keys(edits[section] ?? {}).length,
		isLocalDirty: dirtyMap.size > 0,
		localDirtyCount: [...dirtyMap.values()].reduce((n, s) => n + s.size, 0),
		getDirtyPaths: () => dirtyMap,
		clearEdits,
	};
}
