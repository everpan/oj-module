import { request } from "@oj-module/runtime";

export interface InstallInfo {
	installUrl: string
	callbackUrl: string
	expiresIn: number
}

export interface ConnectResult {
	corpId: string
	agentId: string
	departments: number
	members: number
}

/** GET /auth/wecom/admin/tenant-admin：某企业的租户管理员状态 */
export interface TenantAdminState {
	corpId: string
	username: string
	/** 该租户是否已有一个握着 admin 角色的账号 */
	exists: boolean
	/** 是否须改密（开通后恒 true，直到本人改过一次） */
	mustChange: boolean
}

/**
 * 端点不在本模块的生成 client 里（`__client` 按模块切分），故直接用 runtime 的 ky 出口。
 * 路径不带前导 `/`：与 request 的 baseURL 拼接口径一致（fetchLogin 同款）。
 * 缺返回数据时抛 t(...) 翻译后的文案，保证英文界面不回退中文硬编码。
 */
export async function createInstall(t: (key: string) => string): Promise<InstallInfo> {
	const env = await request.get("auth/wecom/admin/install").json<{ code: number, data?: InstallInfo }>();
	if (!env.data)
		throw new Error(t("system:wecom.errInstallLinkMissing"));
	return env.data;
}

export async function connectCorp(t: (key: string) => string): Promise<ConnectResult> {
	const env = await request.post("auth/wecom/admin/connect", { json: {} }).json<{ code: number, data?: ConnectResult }>();
	if (!env.data)
		throw new Error(t("system:wecom.errConnectResultMissing"));
	return env.data;
}

/**
 * 重设租户管理员口令。口令由 superadmin 自己输入，后端只存 bcrypt。
 */
export async function resetTenantAdminPassword(input: { corpId: string, password: string }, t: (key: string) => string): Promise<TenantAdminState> {
	const env = await request.post("auth/wecom/admin/tenant-admin/password", { json: input }).json<{ code: number, data?: TenantAdminState }>();
	if (!env.data)
		throw new Error(t("system:wecom.errResetResultMissing"));
	return env.data;
}
