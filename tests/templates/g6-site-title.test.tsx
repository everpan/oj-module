import { cleanup, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useGlobalStore } from "../../packages/runtime/src/store/global";

const runtimeMocks = vi.hoisted(() => ({
	fetchLoginMethods: vi.fn(),
}));

vi.mock("@oj-module/runtime", () => ({
	DEFAULT_TENANT: "default",
	fetchLoginMethods: runtimeMocks.fetchLoginMethods,
	getExplicitRedirectPath: () => null,
	loginErrorText: (e: unknown) => String(e),
	resolveApiBase: () => "/api",
	useAuthStore: (selector: (s: { login: () => Promise<void> }) => unknown) => selector({ login: vi.fn() }),
	useGlobalStore: { getState: () => ({ setHomePath: vi.fn(), setSiteTitle: vi.fn() }) },
	useTenantStore: Object.assign(
		(selector: (s: { tenant: string }) => unknown) => selector({ tenant: "default" }),
		{ getState: () => ({ tenant: "default", setTenant: vi.fn(), clear: vi.fn() }) },
	),
}));

vi.mock("../../packages/cli/templates/src/app/web/login/routes", () => ({
	getWecomBootError: () => undefined,
}));

const { default: LoginPage } = await import("../../packages/cli/templates/src/app/web/login/pages/login");

const defaultTitle = import.meta.env.VITE_GLOB_APP_TITLE || "Omni Solutions";

describe("站点标题空白与重置一致（G6-19）", () => {
	beforeEach(() => {
		runtimeMocks.fetchLoginMethods.mockReset();
		document.title = defaultTitle;
	});

	afterEach(() => {
		cleanup();
		useGlobalStore.getState().setSiteTitle(defaultTitle);
	});

	it("given setSiteTitle 传带空白有效标题 when 调用 then 存 trim 后标题", () => {
		useGlobalStore.getState().setSiteTitle("  我的站点  ");
		expect(useGlobalStore.getState().siteTitle).toBe("我的站点");
	});

	it.each([["纯空白"], ["空串"]])("given setSiteTitle 传%s when 调用 then 重置为默认标题而非保留旧值", () => {
		useGlobalStore.getState().setSiteTitle("旧站点标题");
		useGlobalStore.getState().setSiteTitle("   ");
		expect(useGlobalStore.getState().siteTitle).toBe(defaultTitle);

		useGlobalStore.getState().setSiteTitle("旧站点标题");
		useGlobalStore.getState().setSiteTitle("");
		expect(useGlobalStore.getState().siteTitle).toBe(defaultTitle);
	});

	it.each([
		["带空白有效标题", "  新站名  ", "新站名"],
		["纯空白标题", "   ", defaultTitle],
		["空串标题", "", defaultTitle],
		["非字符串标题", null, defaultTitle],
	])("given 登录接口返回%s when 登录页加载 then document.title 为 %s", async (_label, siteTitle, expected) => {
		runtimeMocks.fetchLoginMethods.mockResolvedValue({ methods: ["local"], site_title: siteTitle });
		document.title = "stale-title";

		render(
			<MemoryRouter>
				<LoginPage />
			</MemoryRouter>,
		);

		await waitFor(() => expect(document.title).toBe(expected));
	});
});
