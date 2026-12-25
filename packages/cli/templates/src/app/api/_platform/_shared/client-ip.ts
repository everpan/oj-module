// 统一客户端 IP 提取（auth 登录限速与 publish 兑换限速共用）：纯函数、无 IO。
// shortcut: 按最外层反代 append 模式取 XFF 最右非空段（由最外层代理写入），未建模 trusted proxy 跳数配置。

function headerOf(headers: Record<string, unknown>, name: string): string {
	const lower = name.toLowerCase();
	for (const [k, v] of Object.entries(headers)) {
		if (k.toLowerCase() === lower && v != null)
			return String(v);
	}
	return "";
}

/** 大小写不敏感读 XFF 取最右非空段并 trim；无有效 XFF 取 X-Real-IP；仍无取 "unknown"。 */
export function clientIpFromHeaders(headers?: Record<string, unknown> | null): string {
	const h = headers ?? {};
	const parts = headerOf(h, "x-forwarded-for").split(",").map(s => s.trim()).filter(Boolean);
	if (parts.length)
		return parts[parts.length - 1]!;
	return headerOf(h, "x-real-ip").trim() || "unknown";
}
