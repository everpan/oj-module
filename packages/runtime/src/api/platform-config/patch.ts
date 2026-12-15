// 纯函数层（设计 §5/§8）：段级替换语义为 P0 探针②定稿——整段值 = GET 段值 + edits 深合并。
export type LeafKind = "string" | "boolean" | "number" | "masked" | "composite";

export interface FlatLeaf {
	path: string
	value: unknown
	kind: LeafKind
}

export interface StagedResult {
	staged: boolean
	rolloutId?: string
}

export interface SystemConfigData {
	doc: Record<string, unknown>
	pending: Record<string, unknown>
	generation: number
	sha256: string
	apply_status: string
	workers: Array<{ worker_index: number, pid: number, generation: number }>
	leader_status: unknown
	dsn_mode: boolean
	loaded_at: number
	// yaml 模式才有（裸相对文件名）；DSN 模式实测无此字段——消费方按缺位处理
	config_path?: string
}

const MASK = "******";

function leafKind(value: unknown): LeafKind {
	if (value === MASK)
		return "masked";
	if (typeof value === "boolean")
		return "boolean";
	if (typeof value === "number")
		return "number";
	if (typeof value === "string")
		return "string";
	return "composite";
}

export function flattenLeaves(sectionDoc: unknown, prefix?: string): FlatLeaf[] {
	if (sectionDoc === null || typeof sectionDoc !== "object")
		return [];
	return Object.entries(sectionDoc).map(([key, value]) => ({
		path: prefix ? `${prefix}.${key}` : key,
		value,
		kind: leafKind(value),
	}));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeSection(base: Record<string, unknown>, edits: Record<string, unknown>): Record<string, unknown> {
	const merged: Record<string, unknown> = { ...base };
	for (const [key, value] of Object.entries(edits)) {
		// null 为删键哨兵：段级替换下省键即删除（裁定 A）
		if (value === null)
			delete merged[key];
		else if (isPlainObject(value) && isPlainObject(merged[key]))
			merged[key] = mergeSection(merged[key], value);
		else
			// 写侧归一：base 键为 boolean 时 "true"/"false" 串转布尔落值，防类型漂移
			merged[key] = typeof merged[key] === "boolean" && (value === "true" || value === "false") ? value === "true" : value;
	}
	return merged;
}

export function buildSectionPatch(sectionDoc: unknown, edits: Record<string, unknown>): Record<string, unknown> | null {
	if (Object.keys(edits).length === 0)
		return null;
	const base = isPlainObject(sectionDoc) ? structuredClone(sectionDoc) : {};
	return mergeSection(base, edits);
}

export function isDirtyLeaf(leaf: FlatLeaf, edited: unknown): boolean {
	// masked 触碰 = 整值替换为非 ****** 值
	if (leaf.kind === "masked")
		return edited !== MASK;
	// 类型感知：布尔段值经控件回读可能是字符串形态（"true"/"false"），归一后再比
	if (leaf.kind === "boolean" && (edited === "true" || edited === "false"))
		return leaf.value !== (edited === "true");
	return leaf.value !== edited;
}

export function parseStagedEnvelope(env: { code: number, msg?: string, data?: unknown }): StagedResult {
	if (env.code !== 202)
		return { staged: false };
	// 202 的 payload 在 msg 的 JSON 字符串里，通用 data 解包会吞成 undefined
	try {
		const payload = JSON.parse(env.msg ?? "") as { staged?: boolean, rollout_id?: string };
		return payload.staged === true ? { staged: true, rolloutId: payload.rollout_id } : { staged: false };
	}
	catch {
		return { staged: false };
	}
}
