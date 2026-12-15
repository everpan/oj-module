// 配置搜索纯函数（T10，设计 §4）：与 config-view 同域拆出（react-refresh 要求非组件导出独立文件）。
import type { FlatLeaf } from "@oj-module/runtime";

// Ruling D（T9 修复轮1）：凭据型 DSN 叶打码——scheme 保留、userinfo 段替换 ***、host/db 保留；
// 无 userinfo（如 sqlite://db.sqlite）原样显示。该类叶编辑语义 = 整值替换（T11 落）。
// RFC 3986 scheme 大小写不敏感（修复轮2：加 i flag）
const DSN_PREFIX_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

export function displayValue(leaf: FlatLeaf): string {
	const raw = String(leaf.value);
	if (leaf.kind === "composite")
		return JSON.stringify(leaf.value);
	if (leaf.kind === "string" && DSN_PREFIX_RE.test(raw) && raw.includes("@")) {
		const schemeEnd = raw.indexOf("://") + 3;
		// 修复轮2：userinfo 以最后一个 @ 为界——密码含未编码 @ 时残余不回显（单 @ 结果不变）
		const at = raw.lastIndexOf("@");
		// "@" 在 scheme 之前（异常形态）不打码，原样透出
		if (at > schemeEnd)
			return `${raw.slice(0, schemeEnd)}***${raw.slice(at)}`;
	}
	return raw;
}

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

// T11 预留：本地脏项来源接口；编辑态落地前恒空集，「只看已修改」恒空结果，逻辑 T11 接线
export function getDirtyPaths(): Set<string> {
	return new Set();
}
