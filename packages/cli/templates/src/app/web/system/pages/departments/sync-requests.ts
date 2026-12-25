import { request } from "@oj-module/runtime";

/** 与后端 `auth/wecom/sync/api.ts` 的 VIEW 契约同形（跨模块调用，走全局 request 而非生成本模块 client） */
export interface SyncView {
	connected: boolean
	authMode: number
	profileStatus: "active" | "disabled" | null
	/** 已解析到的应用 id：多应用/共存企业的分辨锚点，start / cancel 要原样回传 */
	agentId: string | null
	/** suite=代开发 / corp=企业内部应用（自建）：自建应用没有「授权模式」这回事 */
	credentialKind: "suite" | "corp" | null
	status: "idle" | "running" | "done" | "failed" | "cancelled"
	phase: "departments" | "members" | "reconcile"
	stats: { departments: number, members: number, skipped: number, reconciled: boolean }
	progress: { done: number, total: number }
	errCode: string | null
	errDetail: { errcode?: number, phase: string, deptId?: string, at: number } | null
	startedAt: number
	finishedAt: number
	updateTime: number
}

/**
 * 同步请求超时：单条 `sync/start` 处理一片（预算 12s + 单次上游软超时 5s，最坏 ~17s），
 * 远长于运行时 `request` 的默认 10s。不单独放宽，前端必然在「片还没推完」时先抛
 * `Request timed out`。30s 与服务器默认路由超时对齐，留足余量。
 */
const SYNC_TIMEOUT_MS = 30_000;

/**
 * 已解析到的应用 id。同一家企业有两行档案（代开发 + 自建，迁移期常见）时后端要求带 agent，
 * 而这个值只有后端知道：首次 status 不带（后端按「本站自建应用优先」解析），拿到后记住，
 * 后续 start / cancel 原样回传。放模块级是为了跨组件实例复用，不参与渲染。
 */
let agentParam: string | null = null;

function withAgent(url: string): string {
	return agentParam ? `${url}?agent=${encodeURIComponent(agentParam)}` : url;
}

function agentBody(): { agent?: string } {
	return agentParam ? { agent: agentParam } : {};
}

function remember(view: SyncView): SyncView {
	agentParam = view.agentId ?? agentParam;
	return view;
}

export async function fetchStatus(t: (k: string) => string): Promise<SyncView> {
	const env = await request.get(withAgent("auth/wecom/sync/status"), { timeout: SYNC_TIMEOUT_MS }).json<{ code: number, data?: SyncView }>();
	if (!env.data)
		throw new Error(t("system:wecom.sync.failStatus"));
	return remember(env.data);
}

export async function pushSlice(t: (k: string) => string): Promise<SyncView> {
	const env = await request.post("auth/wecom/sync/start", { json: agentBody(), timeout: SYNC_TIMEOUT_MS }).json<{ code: number, data?: SyncView }>();
	if (!env.data)
		throw new Error(t("system:wecom.sync.failStart"));
	return remember(env.data);
}

export async function cancelSync(t: (k: string) => string): Promise<SyncView> {
	const env = await request.post("auth/wecom/sync/cancel", { json: agentBody(), timeout: SYNC_TIMEOUT_MS }).json<{ code: number, data?: SyncView }>();
	if (!env.data)
		throw new Error(t("system:wecom.sync.failCancel"));
	return remember(env.data);
}
