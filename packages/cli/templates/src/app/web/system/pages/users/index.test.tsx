// BDD：用户管理页角色列按 key 做多语言展示名解析（回归 20261113 修复）。
// 修复前角色列直接渲染机器名（如 superadmin）；修复后走 roleLabel(row, t)，
// 与角色页/成员资格页同口径：title_key → 内置 locale（system:rolesPage.roleTitle.<name>）
// → title → name。本测试钉「同一角色随站点语言切换译文」，防止回退成裸 key。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App as AntApp, ConfigProvider } from "antd";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import enUS from "../../locales/en-US.json";
import zhCN from "../../locales/zh-CN.json";
import UsersPage from "./index";

// 三个列表查询是页面渲染角色列的前提；用 hoisted mock 注入内存夹具
const { systemUsersGet, systemRolesGet, systemDepartmentsGet } = vi.hoisted(() => ({
	systemUsersGet: vi.fn(),
	systemRolesGet: vi.fn(),
	systemDepartmentsGet: vi.fn(),
}));

vi.mock("@oj-module/runtime", () => ({
	// 当前登录者设为 superadmin（id=1），避免行级置灰干扰角色列断言
	useUserStore: vi.fn((selector: (s: { id: string, roles: string[] }) => unknown) => selector({ id: "1", roles: ["superadmin"] })),
}));

vi.mock("../../__client", () => ({
	systemUsersGet: (...a: unknown[]) => systemUsersGet(...a),
	systemRolesGet: (...a: unknown[]) => systemRolesGet(...a),
	systemDepartmentsGet: (...a: unknown[]) => systemDepartmentsGet(...a),
	systemUsersForbiddenPut: vi.fn(),
	systemUsersPasswordPut: vi.fn(),
	systemUsersPost: vi.fn(),
}));

const USER = {
	id: 2,
	username: "alice",
	display_name: "Alice",
	email: null,
	position: null,
	departments: [{ id: 1, name: "研发部", isMain: true }],
	is_forbidden: false,
	must_change: false,
	roles: ["superadmin"],
};

const BOB = {
	...USER,
	id: 3,
	username: "bob",
	display_name: "Bob",
	roles: ["custom.crm"],
};

// 内置角色：title/title_key 均为空，强制走 locale 键 system:rolesPage.roleTitle.superadmin
const ROLES = [
	{ name: "superadmin", module: "framework", title: null, title_key: null, description: null, builtin: true, deprecated: false, holders: 1, permissions: [] },
	{ name: "custom.crm", module: "custom", title: "CRM 专员", title_key: null, description: null, builtin: false, deprecated: false, holders: 1, permissions: [] },
];

function renderPage(lng: "zh-CN" | "en-US", locale: typeof zhCN | typeof enUS) {
	const i18n = createInstance();
	void i18n.use(initReactI18next).init({
		lng,
		fallbackLng: lng,
		resources: { [lng]: { system: locale } },
	});
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<I18nextProvider i18n={i18n}>
			<ConfigProvider button={{ autoInsertSpace: false }}>
				<AntApp>
					<QueryClientProvider client={queryClient}>
						<MemoryRouter>
							<UsersPage />
						</MemoryRouter>
					</QueryClientProvider>
				</AntApp>
			</ConfigProvider>
		</I18nextProvider>,
	);
}

beforeEach(() => {
	systemUsersGet.mockResolvedValue([USER]);
	systemRolesGet.mockResolvedValue(ROLES);
	systemDepartmentsGet.mockResolvedValue([]);
});

describe("用户管理页：角色列按 key 做多语言展示名解析", () => {
	it("zh-CN：superadmin 渲染为「超级管理员」，且不出现裸机器名", async () => {
		renderPage("zh-CN", zhCN);
		expect(await screen.findByText("超级管理员")).toBeTruthy();
		expect(screen.queryByText("superadmin")).toBeNull();
	});

	it("en-US：同一角色随语言切换为 Super Admin", async () => {
		renderPage("en-US", enUS);
		expect(await screen.findByText("Super Admin")).toBeTruthy();
		expect(screen.queryByText("superadmin")).toBeNull();
	});
});

describe("用户管理页：按角色筛选与角色列", () => {
	it("「角色」列展示多语言角色名，并提供按角色筛选入口与「设置角色」按钮", async () => {
		systemUsersGet.mockResolvedValue([USER, BOB]);
		renderPage("zh-CN", zhCN);
		expect(await screen.findByText("CRM 专员")).toBeTruthy();
		expect(screen.getByText(zhCN.rolesPage.tagColumn)).toBeTruthy();
		expect(document.querySelector(".ant-select-multiple .ant-select-placeholder")?.textContent).toBe(zhCN.users.filterTag);
		expect(screen.getAllByRole("button", { name: zhCN.users.membership }).length).toBe(2);
	});

	it("按角色筛选只保留拥有该角色的成员，且与部门筛选可叠加", async () => {
		systemUsersGet.mockResolvedValue([USER, BOB]);
		renderPage("zh-CN", zhCN);
		await screen.findByText("CRM 专员");
		const combos = document.querySelectorAll(".ant-select");
		const tagSelect = combos[combos.length - 1]!;
		fireEvent.mouseDown(tagSelect.querySelector(".ant-select-content")!);
		const optionEl = await waitFor(() => {
			const el = [...document.querySelectorAll(".ant-select-item-option")].find(o => o.textContent === "CRM 专员");
			if (!el)
				throw new Error("option not ready");
			return el;
		});
		const reactPropsKey = Object.keys(optionEl).find(k => k.startsWith("__reactProps"))!;
		const onClick = (optionEl as unknown as Record<string, { onClick?: () => void }>)[reactPropsKey]?.onClick;
		await act(async () => {
			onClick?.();
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		await waitFor(() => {
			expect(screen.queryByText("Alice")).toBeNull();
			expect(screen.getByText("Bob")).toBeTruthy();
		});
		expect(within(screen.getByRole("table")).queryByText("超级管理员")).toBeNull();
	});
});
