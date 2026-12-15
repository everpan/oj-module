// 配置管理 fake 状态机（设计 §5/§8；T7）：模拟 oj `_system/config` 线格式——
// 202 暂存形变（data 缺位、payload 在 msg）、整份回写 masked 还原、触发/回滚/撤销、审计流水。
import { defineFakeRoute } from "vite-plugin-fake-server/client";

import { ojOk } from "./utils";

// ---- fixture：段集恒 5 段且顺序固定（严禁编造 platform/fs，评审红线） ----
const SECTION_KEYS = ["server", "db", "vars", "auth", "tenant"];
const initialDoc: Record<string, unknown> = {
	server: { host: "0.0.0.0", port: 3300 },
	db: { default: "sqlite://./data/oj.db", pool: { max: 10, idle_timeout: 30 } },
	vars: { RELEASE: "r1", PROBE_BOOL: false },
	auth: { jwt_secret: "******", token_ttl: "2h" },
	tenant: { require_signed_claim: false },
};
// 文件内 fixture 自检：编造段 / 丢段 / 乱序即炸（fake 加载期失败，dev 一眼可见）
if (JSON.stringify(Object.keys(initialDoc)) !== JSON.stringify(SECTION_KEYS))
	throw new Error("platform-config fake fixture 段集漂移：必须恒为 server/db/vars/auth/tenant 5 段");

const MASK = "******";
const LOADED_AT = Math.floor(Date.now() / 1000); // 数值 epoch 秒，进程重启才变化
const PID = 4321; // 单 worker 假 pid（真机语义仅用于 pid 集变化探测）

interface ConfigAuditRow {
	id: number
	username: string
	action: string
	generation: number
	sha256_before: string
	sha256_after: string
	patch_keys: string[]
	doc_snapshot: unknown
	created_at: number
}

// ---- 内存态 ----
let doc = structuredClone(initialDoc);
let pending: Record<string, unknown> = {};
let generation = 1;
const prevDocs: Array<Record<string, unknown>> = []; // 上一代 doc 栈（rollback 逐代回退）
let rolloutSeq = 0;
const auditRows: ConfigAuditRow[] = [];

// fake sha256：简单内容 hash（真机为文件内容摘要，页面只做展示/审计对比，语义无关紧要）
function hashDoc(value: unknown): string {
	const s = JSON.stringify(value) ?? "";
	let h = 0;
	for (let i = 0; i < s.length; i++)
		h = (h * 31 + s.charCodeAt(i)) | 0;
	return (h >>> 0).toString(16).padStart(8, "0");
}

function snapshot() {
	return {
		doc: structuredClone(doc),
		pending: structuredClone(pending),
		sha256: hashDoc(doc),
		// staged 当且仅当 pending 非空——由 pending 推导，结构性杜绝两者漂移
		apply_status: Object.keys(pending).length > 0 ? "staged" : "idle",
		generation,
		workers: [{ worker_index: 0, pid: PID, generation }],
		leader_status: "leader",
		dsn_mode: true,
		loaded_at: LOADED_AT,
		// DSN 模式无 config_path（yaml 模式才有）——刻意缺位，消费方按缺位处理
	};
}

// 整份脱敏 doc 直传的还原合并：`******` 键跳过不覆盖（oj 自动还原真值的 fake 等价物）
function restoreMerge(incoming: Record<string, unknown>, base: Record<string, unknown>): Record<string, unknown> {
	const merged = { ...base };
	for (const [key, value] of Object.entries(incoming)) {
		if (value === MASK)
			continue;
		const isObject = value !== null && typeof value === "object" && !Array.isArray(value);
		if (isObject)
			merged[key] = restoreMerge(value as Record<string, unknown>, (merged[key] ?? {}) as Record<string, unknown>);
		else
			merged[key] = structuredClone(value);
	}
	return merged;
}

export default defineFakeRoute([
	// ---- 读取 ----
	{
		url: "/_system/config",
		method: "get",
		response: () => ojOk(snapshot()),
	},

	// ---- 暂存（?wait=0，202 形变：data 缺位，payload 在 msg 的 JSON 串里——勿改成 data） ----
	// ---- 快照恢复（无 wait=0：整份脱敏 doc 直传，masked 还原语义） ----
	{
		url: "/_system/config",
		method: "put",
		response: ({ query, body }) => {
			if (query.wait === "0") {
				const patch = (body?.patch ?? {}) as Record<string, unknown>;
				for (const [seg, value] of Object.entries(patch))
					pending[seg] = structuredClone(value); // 同段覆盖、他段 pending 保留
				return { code: 202, msg: JSON.stringify({ staged: true, rollout_id: `ro-${Date.now()}-${++rolloutSeq}` }) };
			}
			const merged = restoreMerge((body ?? {}) as Record<string, unknown>, doc);
			if (JSON.stringify(merged) === JSON.stringify(doc))
				return ojOk({ unchanged: true, generation });
			prevDocs.push(structuredClone(doc));
			doc = merged;
			generation += 1;
			return ojOk({ unchanged: false, generation });
		},
	},

	// ---- 触发 / 回滚 / 撤销暂存 ----
	{
		url: "/_system/config",
		method: "post",
		response: ({ query }) => {
			if (query.rollback === "1") {
				const prev = prevDocs.pop();
				if (!prev)
					return ojOk({ rolled_back: false, generation });
				doc = prev;
				pending = {}; // oj 0.2.2 实测：rollback 同时清空 pending（终审 F1 对齐真机语义）
				generation += 1; // 回滚也换代：generation 继续递增
				return ojOk({ rolled_back: true, generation });
			}
			if (query.revert === "1") {
				pending = {};
				return ojOk({ reverted: true });
			}
			// 触发生效：pending 各段整段并入 doc，generation+1，槽清空
			const applied = Object.keys(pending);
			if (applied.length === 0)
				return ojOk({ unchanged: true, generation, applied: [], restart_pending: [], kept_listener: [] });
			prevDocs.push(structuredClone(doc)); // 克隆入栈：触发原位改 doc 不得污染上一代快照
			for (const seg of applied)
				doc[seg] = structuredClone(pending[seg]);
			generation += 1;
			pending = {};
			return ojOk({
				generation,
				applied,
				restart_pending: applied.includes("vars") ? ["vars"] : [],
				kept_listener: [],
			});
		},
	},

	// ---- 删段：页面不含删段能力（契约钉死 405，不实现） ----
	{
		url: "/_system/config",
		method: "delete",
		statusCode: 405,
		response: () => ({ code: 405, msg: "页面不含删段能力" }),
	},

	// ---- 审计流水（P5 dev 侧占位：对齐 T15 模板 handler——camelCase POST / snake_case 行 / epoch 毫秒） ----
	{
		url: "/system/config-audit",
		method: "get",
		response: ({ query }) => {
			const page = Number(query.page ?? 1);
			const size = Number(query.size ?? 20);
			const start = (page - 1) * size;
			return ojOk({
				rows: auditRows.slice().reverse().slice(start, start + size), // 新流水在前
				total: auditRows.length,
			});
		},
	},
	{
		url: "/system/config-audit",
		method: "post",
		response: ({ body }) => {
			const b = (body ?? {}) as Record<string, unknown>;
			auditRows.push({
				id: auditRows.length + 1,
				username: "superadmin",
				action: String(b.action ?? "stage"),
				generation: Number(b.generation ?? generation),
				sha256_before: String(b.sha256Before ?? ""),
				sha256_after: String(b.sha256After ?? ""),
				patch_keys: Array.isArray(b.patchKeys) ? b.patchKeys.map(String) : [],
				doc_snapshot: b.docSnapshot ?? {},
				created_at: Date.now(), // epoch 毫秒（对齐 T15 service Date.now()）
			});
			return ojOk({ ok: true });
		},
	},
]);
