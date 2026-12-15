// 配置搜索与编辑纯函数（T10/T11，设计 §4/§8）：与 config-view 同域拆出（react-refresh 要求非组件导出独立文件）。
import type { FlatLeaf } from "@oj-module/runtime";

import { displayValue, flattenLeaves } from "@oj-module/runtime";

/** 编辑态形状：段 → (段内叶路径 → 编辑值)；null = 删键哨兵（裁定 A：整段替换下 omit 即删） */
export type ConfigEdits = Record<string, Record<string, unknown>>;

// 设计 §4.3：危险键行内 ⓘ 风险说明映射（`${section}.${leaf.path}` → system:config.* i18n key）
export const DANGER_KEY_HINTS: Record<string, string> = {
	"tenant.require_signed_claim": "dangerHintTenantRequireSignedClaim",
	"tenant.enable": "dangerHintTenantEnable",
	"auth.token_ttl": "dangerHintAuthTokenTtl",
	"server.port": "dangerHintServerPort",
	"server.host": "dangerHintServerHost",
};

// displayValue 实现已收敛至 runtime 单一来源（T9 parked 项，T11 落地），本文件仅复用

// Ruling D（T9 修复轮1）已被 kind: "credential" + runtime displayValue 取代（T11）。

// §4 搜索源：masked 值不作源（防 ****** 误命中且不泄露）；DSN 叶按打码后形态匹配
// （明文凭据段不可搜）；composite 以 JSON 串为源（页面本就明文展示）
function searchSource(leaf: FlatLeaf): string {
	if (leaf.kind === "masked")
		return "";
	return leaf.kind === "composite" ? JSON.stringify(leaf.value) : displayValue(leaf);
}

// §4 搜索：纯前端过滤，匹配 key 路径 + 非脱敏值，大小写不敏感
export function filterLeaves(leaves: FlatLeaf[], query: string): FlatLeaf[] {
	const q = query.trim().toLowerCase();
	if (!q)
		return leaves;
	return leaves.filter(leaf => leaf.path.toLowerCase().includes(q) || searchSource(leaf).toLowerCase().includes(q));
}

// F2（T10 移交钉，裁定新签名）：本地脏项跨段聚合——段 → 段内脏路径集，
// 「只看已修改」据此跨段聚合、目录徽标计数与段定位
export function getDirtyPaths(edits: ConfigEdits): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	for (const [section, paths] of Object.entries(edits)) {
		const keys = Object.keys(paths);
		if (keys.length > 0)
			out.set(section, new Set(keys));
	}
	return out;
}

// §8 数据表（编辑后的段视图）：删键（edit=null）行内保留高亮为可还原项（§4.3）；
// 新增键（无基准叶、值非 null）并入行集按其值类型渲染
export function mergedLeaves(base: FlatLeaf[], edits: Record<string, unknown>): FlatLeaf[] {
	const rows = [...base];
	for (const [path, value] of Object.entries(edits)) {
		if (value !== null && !base.some(l => l.path === path))
			rows.push(...flattenLeaves({ [path]: value }));
	}
	return rows;
}
