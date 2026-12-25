import { useGlobalStore } from "@oj-module/runtime";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App as AntdApp, ConfigProvider } from "antd";
import { createInstance } from "i18next";

import { I18nextProvider, initReactI18next } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schemas } from "../../__client/api.schemas";
import enUS from "../../locales/en-US.json";
import zhCN from "../../locales/zh-CN.json";
import SettingsPage from "./index";

const { systemSettingsGet, systemSettingsPut, systemLoginMethodsGet } = vi.hoisted(() => ({
	systemSettingsGet: vi.fn(),
	systemSettingsPut: vi.fn(),
	systemLoginMethodsGet: vi.fn(),
}));

vi.mock("../../__client", () => ({
	systemSettingsGet: (...a: unknown[]) => systemSettingsGet(...a),
	systemSettingsPut: (...a: unknown[]) => systemSettingsPut(...a),
	systemLoginMethodsGet: (...a: unknown[]) => systemLoginMethodsGet(...a),
}));

const HOME_ITEM = {
	key: "framework.home_path",
	module: "framework",
	group: "general",
	type: "string",
	value: "/home",
	default_value: "/home",
	label_key: "system:setting.home_path",
	options: null,
	secret: false,
	update_time: 0,
};

function renderPage() {
	const i18n = createInstance();
	void i18n.use(initReactI18next).init({
		lng: "zh-CN",
		fallbackLng: "zh-CN",
		resources: { "zh-CN": { system: zhCN } },
	});
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<I18nextProvider i18n={i18n}>
			<ConfigProvider button={{ autoInsertSpace: false }}>
				<AntdApp>
					<QueryClientProvider client={queryClient}>
						<SettingsPage />
					</QueryClientProvider>
				</AntdApp>
			</ConfigProvider>
		</I18nextProvider>,
	);
}

describe("站点管理页：首页路由配置（framework.home_path）", () => {
	beforeEach(() => {
		useGlobalStore.getState().setHomePath("/home");
		systemSettingsGet.mockResolvedValue([{ group: "general", items: [HOME_ITEM] }]);
		systemLoginMethodsGet.mockResolvedValue({ methods: ["local"], site_title: "", home_path: "/home" });
		systemSettingsPut.mockResolvedValue(null);
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("s1/S3：词典就绪且常规组渲染「首页路由」标签与输入框", async () => {
		expect(zhCN.menu.settings).toBe("站点管理");
		expect(enUS.menu.settings).toBe("Site Management");
		expect(zhCN.setting.home_path).toBe("首页路由");
		expect(enUS.setting.home_path).toBe("Home Route");

		renderPage();
		expect(await screen.findByText("首页路由")).toBeTruthy();
		expect((screen.getByDisplayValue("/home") as HTMLInputElement).value).toBe("/home");
	});

	it("契约生成物同步：systemLoginMethodsGet schema 保留 home_path 字段", () => {
		const parsed = schemas.systemLoginMethodsGet.data.safeParse({ methods: ["local"], site_title: "t", home_path: "/wiki" });
		expect(parsed.success).toBe(true);
		expect(parsed.success && "home_path" in parsed.data && parsed.data.home_path).toBe("/wiki");
	});

	it("s2：保存首页路由后调用 setHomePath 即时生效", async () => {
		renderPage();
		const input = await screen.findByDisplayValue("/home");
		fireEvent.change(input, { target: { value: "/wiki" } });
		fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));

		await waitFor(() => expect(systemSettingsPut).toHaveBeenCalledWith({ key: "framework.home_path", value: "/wiki" }));
		await waitFor(() => expect(useGlobalStore.getState().homePath).toBe("/wiki"));
	});
});
