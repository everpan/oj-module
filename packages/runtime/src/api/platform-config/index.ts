// 配置管理域 api（设计 §5）：端点对应 oj 框架 `_system/config`（P0 探针实锤线格式）。
// 读取带 silentError（YAML 站点 404 归页面空态，不叠全局 toast，§4.5）；
// 写动词不带 silentError（400/409 由全局 toast 接管，页面不双报）。
import type { SystemConfigData } from "./patch";

import { request } from "#src/utils/request";

import { parseStagedEnvelope } from "./patch";

export * from "./patch";

/** oj 信封（线格式）；202 暂存响应 data 缺位，payload 在 msg 的 JSON 串里 */
interface OjEnvelope<T> {
	code: number
	msg?: string
	data?: T
}

export interface TriggerResult {
	generation: number
	applied: string[]
	restart_pending: string[]
	kept_listener: string[]
}

export interface RollbackResult {
	rolled_back: boolean
	generation: number
}

// ---- 读取（探测式：404/形态异常由页面空态消费） ----
export function fetchSystemConfig() {
	return request.get("_system/config", { silentError: true }).json<OjEnvelope<SystemConfigData>>().then(env => env.data as SystemConfigData);
}

// ---- 暂存（202 形变：专用 parseStagedEnvelope，禁用通用 data 解包——会把 staged 吞成 undefined） ----
export function stageSystemConfig(patch: Record<string, unknown>) {
	return request.put("_system/config?wait=0", { json: { patch } }).json<OjEnvelope<unknown>>().then(parseStagedEnvelope);
}

// ---- 写动词（全局 toast 接管错误） ----
export function triggerSystemConfig() {
	return request.post("_system/config").json<OjEnvelope<TriggerResult>>().then(env => env.data as TriggerResult);
}

export function rollbackSystemConfig() {
	return request.post("_system/config?rollback=1").json<OjEnvelope<RollbackResult>>().then(env => env.data as RollbackResult);
}

export function revertSystemConfig() {
	return request.post("_system/config?revert=1").json<OjEnvelope<unknown>>().then(env => env.data);
}

// 快照恢复：整份脱敏 doc 直传（非 {patch} 包裹，`******` 由 oj 自动还原真值）
export function rewriteSystemConfigDoc(doc: unknown) {
	return request.put("_system/config", { json: doc }).json<OjEnvelope<unknown>>().then(env => env.data);
}

// ---- 配置审计（T15 handler / T16 页面）：老站点无此端点（404），读写均 silentError ----
export type ConfigAuditAction = "stage" | "reload" | "rollback" | "revert" | "restore";

/** POST body（camelCase；username 由服务端登录态自取，不信任客户端自报） */
export interface ConfigAuditInput {
	action: ConfigAuditAction
	generation: number
	sha256Before?: string
	sha256After?: string
	patchKeys?: string[]
	docSnapshot: unknown
}

/** GET 流水行（snake_case；created_at 为 epoch 毫秒，与 loaded_at 的秒不同） */
export interface ConfigAuditRow {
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

export function fetchConfigAuditList(page = 1, size = 20) {
	return request.get("system/config-audit", { searchParams: { page, size }, silentError: true })
		.json<OjEnvelope<{ rows: ConfigAuditRow[], total: number }>>()
		.then(env => env.data as { rows: ConfigAuditRow[], total: number });
}

// 调用方须 .catch(() => {}) 吞错：审计 404/网络失败绝不拖垮已成功的配置写动作（§6.4）
export function recordConfigAudit(entry: ConfigAuditInput) {
	return request.post("system/config-audit", { json: entry, silentError: true }).json<OjEnvelope<{ ok: true }>>().then(env => env.data as { ok: true });
}
