import type { TFunction } from "i18next";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { App as AntdApp } from "antd";
import i18n from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import systemEn from "../../packages/cli/templates/src/app/web/system/locales/en-US.json";
import systemZh from "../../packages/cli/templates/src/app/web/system/locales/zh-CN.json";
import { explainError } from "../../packages/cli/templates/src/app/web/system/pages/errors";
import { roleLabel } from "../../packages/cli/templates/src/app/web/system/pages/roles/role-label";

const clientMocks = vi.hoisted(() => ({
	systemSettingsGet: vi.fn(),
	systemLoginMethodsGet: vi.fn(),
	systemSettingsPut: vi.fn(),
}));

vi.mock("@oj-module/runtime", () => ({
	useGlobalStore: { getState: () => ({ setSiteTitle: vi.fn(), setHomePath: vi.fn() }) },
}));

vi.mock("../../packages/cli/templates/src/app/web/system/__client", () => clientMocks);

const { default: SettingsPage } = await import("../../packages/cli/templates/src/app/web/system/pages/settings/index");

const i18nInst = i18n.createInstance();
await i18nInst.use(initReactI18next).init({
	lng: "zh-CN",
	fallbackLng: "zh-CN",
	ns: ["system"],
	defaultNS: "system",
	resources: {
		"zh-CN": { system: { ...systemZh, setting: { ...systemZh.setting, groupSiteCustom: "站点自定义分组" } } },
		"en-US": { system: systemEn },
	},
});

function renderSettings() {
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={qc}>
			<I18nextProvider i18n={i18nInst}>
				<AntdApp>
					<MemoryRouter>
						<SettingsPage />
					</MemoryRouter>
				</AntdApp>
			</I18nextProvider>
		</QueryClientProvider>,
	);
}

describe("系统错误解释与角色名回退（G6-15 / G6-16）", () => {
	const t = ((key: string) => key) as TFunction;

	it.each([
		["msg 匹配 password change required", { code: 403, msg: "password change required" }],
		["data.code 为 must_change", { code: 403, msg: "forbidden", data: { code: "must_change" } }],
	])("given 403 且为强制改密（%s）when explainError then 返回改密提示而非通用无权限", (_label, err) => {
		expect(explainError(err, t)).toBe("system:err.mustChange.title");
	});

	it("given 普通 403 forbidden when explainError then 仍返回通用无权限文案", () => {
		expect(explainError({ code: 403, msg: "forbidden" }, t)).toBe("system:err.forbidden");
	});

	it.each([
		["custom 空串 title", { name: "custom.foo", title: "", title_key: null, builtin: false }],
		["custom 纯空白 title", { name: "custom.foo", title: "   ", title_key: null, builtin: false }],
		["builtin 空串 title 且 locale 未命中", { name: "custom.foo", title: "", title_key: null, builtin: true }],
		["title_key 未命中且 title 空串", { name: "custom.foo", title: "", title_key: "missing:key", builtin: false }],
	])("given %s when roleLabel then 回退 name", (_label, row) => {
		const missT = (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key;
		expect(roleLabel(row, missT)).toBe("custom.foo");
	});

	it("given title 为非空文案或 title=null when roleLabel then 保持既有行为", () => {
		const missT = (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key;
		expect(roleLabel({ name: "custom.foo", title: "自定义", title_key: null, builtin: false }, missT)).toBe("自定义");
		expect(roleLabel({ name: "custom.foo", title: null, title_key: null, builtin: false }, missT)).toBe("custom.foo");
	});
});

describe("站点设置页过滤与组标题（G6-02 前端 / G6-23 前端）", () => {
	beforeEach(() => {
		clientMocks.systemSettingsGet.mockReset();
		clientMocks.systemLoginMethodsGet.mockReset();
		clientMocks.systemSettingsPut.mockReset();
		clientMocks.systemLoginMethodsGet.mockResolvedValue({ methods: ["local"] });
	});

	afterEach(() => {
		cleanup();
	});

	it("given 含 json 内部行与 label_key 的分组数据 when 渲染设置页 then json 行不渲染且组标题优先用 label_key", async () => {
		clientMocks.systemSettingsGet.mockResolvedValue([
			{
				group: "siteCustom",
				label_key: "system:setting.groupSiteCustom",
				items: [
					{ key: "framework.menu_overrides", module: "framework", type: "json", value: "[]", label_key: "", secret: false },
					{ key: "framework.site_title", module: "framework", type: "string", value: "我的站点", label_key: "", secret: false },
				],
			},
			{
				group: "security",
				label_key: "",
				items: [
					{ key: "framework.password_min", module: "framework", type: "string", value: "8", label_key: "", secret: false },
				],
			},
		]);

		renderSettings();

		await waitFor(() => expect(screen.getByDisplayValue("我的站点")).toBeTruthy());
		expect(screen.queryByText("framework.menu_overrides")).toBeNull();
		expect(screen.getByText("站点自定义分组")).toBeTruthy();
		expect(screen.queryByText("siteCustom")).toBeNull();
		// label_key 为空时回落 system:setting.group.<group>
		expect(screen.getByText("安全")).toBeTruthy();
	});
});
