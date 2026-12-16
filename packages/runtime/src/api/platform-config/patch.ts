// 纯函数层（设计 §5/§8）：段级替换语义为 P0 探针②定稿——整段值 = GET 段值 + edits 深合并。
export type LeafKind = "string" | "boolean" | "number" | "masked" | "composite" | "credential";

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
	// 0.1.87 必有；0.2.2 DSN 模式实测缺位
	loaded_at?: number
	// yaml 模式 = 裸相对文件名；DSN 模式 GET 摘要实测无此字段（0.2.3 真机复核）——
	// DSN 形态走匿名 GET _system/health 的 config_path（userinfo 型 oj 侧已打码）
	config_path?: string
	// platform 特权面段（下一版起表管理段，可写；此前为 LOCAL_ONLY 只读）：
	// superadmin 经既有段编辑/暂存/reload 全套在线维护，非 superadmin doc 内该段省略，
	// 旧版 oj/未播种站点缺位
	platform?: {
		modules?: string[]
		root?: string
		trusted_paths?: string[]
		exec?: Record<string, { allow?: string[], env?: string[] }>
	} | null
}

const MASK = "******";

// 凭据型 DSN 判定（§4.1，runtime 单一来源）：scheme:// 前缀（RFC 3986 scheme
// 大小写不敏感）且 userinfo 带 @；密码含未编码 @ 时以最后一个 @ 为界（单 @ 结果不变）
const DSN_PREFIX_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

function isCredentialDsn(raw: string): boolean {
	if (!DSN_PREFIX_RE.test(raw))
		return false;
	const schemeEnd = raw.indexOf("://") + 3;
	return raw.lastIndexOf("@") > schemeEnd;
}

function leafKind(value: unknown): LeafKind {
	if (value === MASK)
		return "masked";
	if (typeof value === "boolean")
		return "boolean";
	if (typeof value === "number")
		return "number";
	if (typeof value === "string")
		return isCredentialDsn(value) ? "credential" : "string";
	return "composite";
}

// 展示值单源（T9 parked 项收敛至 runtime）：composite JSON 串；credential 打码
// userinfo（凭据不回显，按判定式而非 kind 标注——手工构造叶亦安全）；其余 String 原样
export function displayValue(leaf: FlatLeaf): string {
	const raw = String(leaf.value);
	if (leaf.kind === "composite")
		return JSON.stringify(leaf.value);
	if (isCredentialDsn(raw))
		return `${raw.slice(0, raw.indexOf("://") + 3)}***${raw.slice(raw.lastIndexOf("@"))}`;
	return raw;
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
	// composite（第二轮 R5）：编辑态是 JSON.parse 产物（新对象引用恒不等）→ 深度比对，
	// 否则 textarea 一挂编辑态就恒判脏、还原永不生效
	if (leaf.kind === "composite")
		return JSON.stringify(leaf.value) !== JSON.stringify(edited);
	return leaf.value !== edited;
}

// §4.4 并发复核：对比 (generation, apply_status) 二元组——generation 单值不够
// （PUT 暂存不改 generation）；不一致即视为其他管理员操作过（进程重启 gen 归零
// 必判 mismatch，安全侧误报可接受）
export function recheckMismatch(
	lastKnown: { generation: number, apply_status: string },
	fresh: { generation: number, apply_status: string },
): boolean {
	return lastKnown.generation !== fresh.generation || lastKnown.apply_status !== fresh.apply_status;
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
