import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { App as AntdApp } from "antd";
import i18n from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";

import systemEn from "../../packages/cli/templates/src/app/web/system/locales/en-US.json";
import systemZh from "../../packages/cli/templates/src/app/web/system/locales/zh-CN.json";
import { cancelSync, fetchStatus, pushSlice } from "../../packages/cli/templates/src/app/web/system/pages/departments/sync-requests";
import { buildAccessConfig } from "../../packages/cli/templates/src/app/web/system/pages/mcp/access-config";
import { connectCorp, createInstall, resetTenantAdminPassword } from "../../packages/cli/templates/src/app/web/system/pages/wecom/wecom-actions";

const requestMocks = vi.hoisted(() => ({
	get: vi.fn(),
	post: vi.fn(),
}));

vi.mock("@oj-module/runtime", () => ({
	request: requestMocks,
	useUserStore: (selector: (s: { roles: string[] }) => unknown) => selector({ roles: ["superadmin"] }),
}));

vi.mock("../../packages/cli/templates/src/app/web/system/__client", () => ({
	systemServiceTokenGet: vi.fn(async () => []),
}));

const pluginPanel = await import("../../packages/cli/templates/src/app/web/system/pages/bot/WeComPluginConfig");

const i18nEn = i18n.createInstance();
await i18nEn.use(initReactI18next).init({
	lng: "en-US",
	fallbackLng: "en-US",
	ns: ["system"],
	defaultNS: "system",
	resources: { "en-US": { system: systemEn } },
});

const i18nZh = i18n.createInstance();
await i18nZh.init({ lng: "zh-CN", resources: { "zh-CN": { system: systemZh } } });

function jsonEnvelope(data?: unknown) {
	return { json: async () => ({ code: 0, data }) };
}

function hasCjk(text: string): boolean {
	return /\p{Script=Han}/u.test(text);
}

describe("系统前端硬编码中文 i18n（G6-27）", () => {
	beforeEach(() => {
		requestMocks.get.mockReset();
		requestMocks.post.mockReset();
	});

	it("given 英文界面下企微接口缺数据 when createInstall/connectCorp/reset 返回空 then 抛出英文错误文案", async () => {
		requestMocks.get.mockReturnValue(jsonEnvelope(undefined));
		requestMocks.post.mockReturnValue(jsonEnvelope(undefined));
		const t = i18nEn.t.bind(i18nEn);

		await expect(createInstall(t)).rejects.toThrowError(/WeCom/);
		await expect(connectCorp(t)).rejects.toThrowError(/WeCom/);
		await expect(resetTenantAdminPassword({ corpId: "c1", password: "123456" }, t)).rejects.toThrowError(/WeCom/);
	});

	it("given 英文界面下同步状态/启动/取消无返回 when 调用 then 抛出英文错误文案", async () => {
		requestMocks.get.mockReturnValue(jsonEnvelope(undefined));
		requestMocks.post.mockReturnValue(jsonEnvelope(undefined));
		const t = i18nEn.t.bind(i18nEn);

		await expect(fetchStatus(t)).rejects.toThrowError(/WeCom/);
		await expect(pushSlice(t)).rejects.toThrowError(/WeCom/);
		await expect(cancelSync(t)).rejects.toThrowError(/cancel/i);
	});

	it("given 中文界面下接口缺数据 when 调用失败 then 抛出规范中文文案", async () => {
		requestMocks.get.mockReturnValue(jsonEnvelope(undefined));
		const t = i18nZh.t.bind(i18nZh);

		await expect(createInstall(t)).rejects.toThrowError("企业微信未返回开通链接");
		await expect(fetchStatus(t)).rejects.toThrowError("企业微信同步状态读取失败");
	});

	it("given 英文界面 when 生成 MCP 接入配置 then Bearer 占位说明为英文", () => {
		const access = buildAccessConfig("https://demo.example", undefined, i18nEn.t.bind(i18nEn));
		expect(access).not.toContain("在浏览器");
		expect(access).toContain(i18nEn.t("system:mcp.bearerPlaceholder"));
	});

	it("given 英文界面 when 渲染企微插件配置面板 then 预览配置文本不含中文", () => {
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const { container } = render(
			<QueryClientProvider client={qc}>
				<I18nextProvider i18n={i18nEn}>
					<AntdApp>
						<pluginPanel.WeComPluginConfigPanel />
					</AntdApp>
				</I18nextProvider>
			</QueryClientProvider>,
		);
		const pre = container.querySelector("pre");
		expect(pre).toBeTruthy();
		expect(hasCjk(pre!.textContent ?? "")).toBe(false);
	});

	it("校验 G6-27 新增键在 zh-CN 与 en-US 均存在且英文译文不含中文", () => {
		const keys = [
			"wecom.errInstallLinkMissing",
			"wecom.errConnectResultMissing",
			"wecom.errResetResultMissing",
			"wecom.sync.failStatus",
			"wecom.sync.failStart",
			"wecom.sync.failCancel",
			"mcp.bearerPlaceholder",
			"bot.plugin.authBearerSelected",
			"bot.plugin.authBearerPending",
			"bot.plugin.cfgType",
			"bot.plugin.cfgTransport",
			"bot.plugin.cfgUrl",
			"bot.plugin.cfgAuth",
		];
		for (const key of keys) {
			const en = i18nEn.t(`system:${key}`);
			const zh = i18nZh.t(`system:${key}`);
			expect(en, key).toBeTruthy();
			expect(zh, key).toBeTruthy();
			expect(en).not.toBe(key);
			expect(zh).not.toBe(key);
			expect(hasCjk(en), `en ${key}: ${en}`).toBe(false);
		}
	});
});
