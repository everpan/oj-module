// 审计快照脱敏（终审 F3，纯函数与组件分离——react-refresh 门禁）：暂存快照落审计流水前，
// 把「基线为打码值或键名命中的密钥/凭据」的一层叶子（对齐 flattenLeaves 口径）替换为 ******，
// 防用户明文输入进审计库。DSN 判定与 runtime patch.ts 同规则；页面侧独立实现，不为扩一个
// 导出面而动 runtime。
const MASK = "******";

// 凭据型 DSN 判定（同 patch.ts）：scheme:// 前缀且 userinfo 带 @
const DSN_PREFIX_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

const SECRET_KEY_RE = /secret|password|passwd|credential|private_key|api_key|access_key/i;

function isCredentialDsn(raw: string): boolean {
	if (!DSN_PREFIX_RE.test(raw))
		return false;
	const schemeEnd = raw.indexOf("://") + 3;
	return raw.lastIndexOf("@") > schemeEnd;
}

/**
 * 逐段逐键生成审计快照：baseDoc 对应键为打码值（****** 或凭据型 DSN），或键名命中密钥/
 * 凭据模式且值为非空 string 时，快照中该键替换为 ******；其余原样保留。不突变入参。
 */
export function maskAuditSnapshot(baseDoc: Record<string, unknown>, nextDoc: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [section, nextSection] of Object.entries(nextDoc)) {
		const baseSection = baseDoc[section];
		if (nextSection === null || typeof nextSection !== "object" || Array.isArray(nextSection)) {
			out[section] = nextSection;
			continue;
		}
		const baseKeys = (baseSection !== null && typeof baseSection === "object" && !Array.isArray(baseSection))
			? baseSection as Record<string, unknown>
			: {};
		const maskedSection: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(nextSection as Record<string, unknown>)) {
			const baseValue = baseKeys[key];
			const baseMasked = baseValue === MASK || (typeof baseValue === "string" && isCredentialDsn(baseValue));
			const secretNamed = SECRET_KEY_RE.test(key) && typeof value === "string" && value !== "";
			maskedSection[key] = baseMasked || secretNamed ? MASK : value;
		}
		out[section] = maskedSection;
	}
	return out;
}
