/** API 挂载前缀（与运行时 request 同源）：{base}/mcp 的 {base} = 挂载前缀，非站点根 */
export const API_BASE = import.meta.env.VITE_API_BASE_URL || "/api";

/** 接入配置文本（剪贴板负载）：URL+请求头说明+主流 client 实配+线路 A 模板；不含任何凭据值 */
export function buildAccessConfig(origin: string, tenant: string | undefined, t: (k: string, o?: Record<string, unknown>) => string): string {
	const url = `${origin}${API_BASE}/mcp`;
	// F10 修正：外层 tenant 中间件缺 X-TENANT-ID 即 400——外部 MCP client 请求头必须写全
	const headers: Record<string, string> = { Authorization: t("system:mcp.bearerPlaceholder") };
	if (tenant !== undefined && tenant !== "") {
		headers["X-TENANT-ID"] = tenant;
	}
	const json = JSON.stringify({ mcpServers: { oj: { url, headers } } }, null, 2);
	return [
		`${t("system:mcp.accessTitle")}（${t("system:mcp.copyNote")}）`,
		"",
		`${t("system:mcp.accessUrl")}: ${url}`,
		t("system:mcp.tokenExp"),
		t("system:mcp.paramsShape"),
		t("system:mcp.reconnect"),
		"",
		"Claude Code / Cursor:",
		json,
		"",
		t("system:mcp.lineA"),
	].join("\n");
}
