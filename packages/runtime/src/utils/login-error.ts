import { i18n } from "#src/locales";

/**
 * UC-1（docs/prd/202612091640）：登录失败 → 人话文案。
 * 按 fetchLogin 抛错携带的 status 类别映射；无 status（网络层失败）兜底网络文案。
 * 后端 D14 三合一 401（号不存在/口令错/停用）不泄露账号状态，文案统一按凭证错误口径。
 * i18n 未初始化时 i18next 回退返回键名本身（不抛错）。
 */
export function loginErrorText(e: unknown): string {
	// i18next 未初始化时 .t() 返回 undefined——回退键名，保证调用方永不拿到空串
	const t = (key: string) => i18n.t(key) || key;
	const status = (e as { status?: number } | null)?.status;
	if (status === 401)
		return t("authority.loginErrorCredentials");
	if (status === 429)
		return t("authority.loginErrorThrottle");
	if (typeof status === "number")
		return t("authority.loginErrorGeneric");
	return t("authority.loginErrorNetwork");
}
