// BDD：成员资格页按企微标签布局口径呈现「设置角色」，保留整集替换语义与 superadmin 授权限 Gate。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App as AntApp, ConfigProvider } from "antd";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import enUS from "../../locales/en-US.json";
import zhCN from "../../locales/zh-CN.json";
import UserRolesPage from "./roles";

const { systemUsersGet, systemRolesGet, systemUsersRolesPut, mockUser } = vi.hoisted(() => ({
	systemUsersGet: vi.fn(),
	systemRolesGet: vi.fn(),
	systemUsersRolesPut: vi.fn(),
	mockUser: { roles: ["superadmin"] },
}));

vi.mock("@oj-module/runtime", () => ({
	useUserStore: vi.fn((selector: (s: { id: string, roles: string[] }) => unknown) => selector({ id: "1", roles: mockUser.roles })),
}));

vi.mock("../../__client", () => ({
	systemUsersGet: (...a: unknown[]) => systemUsersGet(...a),
	systemRolesGet: (...a: unknown[]) => systemRolesGet(...a),
	systemUsersRolesPut: (...a: unknown[]) => systemUsersRolesPut(...a),
}));

const USERS = [
	{ id: 2, username: "alice", display_name: "Alice", position: null, departments: [], roles: ["custom.crm"], is_forbidden: false, must_change: false },
];

const ROLES = [
	{ name: "superadmin", module: "framework", title: null, title_key: null, description: null, builtin: true, deprecated: false, holders: 1, permissions: [] },
	{ name: "custom.crm", module: "custom", title: "CRM 专员", title_key: null, description: null, builtin: false, deprecated: false, holders: 1, permissions: [] },
	{ name: "custom.ops", module: "custom", title: "运维专员", title_key: null, description: null, builtin: false, deprecated: false, holders: 0, permissions: [] },
];

function renderPage(lng: "zh-CN" | "en-US" = "zh-CN") {
	const locale = lng === "zh-CN" ? zhCN : enUS;
	const i18n = createInstance();
	void i18n.use(initReactI18next).init({ lng, fallbackLng: lng, resources: { [lng]: { system: locale } } });
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<I18nextProvider i18n={i18n}>
			<ConfigProvider button={{ autoInsertSpace: false }}>
				<AntApp>
					<QueryClientProvider client={queryClient}>
						<MemoryRouter initialEntries={["/system/framework/users/2/roles"]}>
							<Routes>
								<Route path="/system/framework/users/:uid/roles" element={<UserRolesPage />} />
								<Route path="/system/framework/users" element={<div>users-list</div>} />
							</Routes>
						</MemoryRouter>
					</QueryClientProvider>
				</AntApp>
			</ConfigProvider>
		</I18nextProvider>,
	);
}

beforeEach(() => {
	cleanup();
	vi.clearAllMocks();
	mockUser.roles = ["superadmin"];
	systemUsersGet.mockResolvedValue(USERS);
	systemRolesGet.mockResolvedValue(ROLES);
	systemUsersRolesPut.mockResolvedValue(null);
});

describe("成员资格页：设置角色（布局参考企微标签管理）", () => {
	it("标题显示「设置角色: 用户名」、多角色提示与按模块分组的角色勾选", async () => {
		renderPage();
		expect(await screen.findByText(/设置角色: alice/)).toBeTruthy();
		expect(screen.getByText(zhCN.userRoles.hint)).toBeTruthy();
		expect(screen.getByText("framework")).toBeTruthy();
		expect(screen.getByText("custom")).toBeTruthy();
		expect((screen.getByLabelText("CRM 专员") as HTMLInputElement).checked).toBe(true);
		expect((screen.getByLabelText("运维专员") as HTMLInputElement).checked).toBe(false);
	});

	it("未改动时保存禁用；增选角色后整集提交 systemUsersRolesPut 并返回人员页", async () => {
		renderPage();
		await screen.findByText(/设置角色: alice/);
		const save = screen.getByRole("button", { name: zhCN.common.save }) as HTMLButtonElement;
		expect(save.disabled).toBe(true);

		fireEvent.click(screen.getByLabelText("运维专员"));
		expect(save.disabled).toBe(false);
		fireEvent.click(save);

		await waitFor(() => expect(systemUsersRolesPut).toHaveBeenCalledWith({ query: { uid: 2 }, body: { roles: ["custom.crm", "custom.ops"] } }));
		expect(await screen.findByText("users-list")).toBeTruthy();
	});

	it("取消按钮不提交，直接返回人员页", async () => {
		renderPage();
		await screen.findByText(/设置角色: alice/);
		fireEvent.click(screen.getByRole("button", { name: zhCN.rolesPage.tagMembershipCancel }));
		expect(await screen.findByText("users-list")).toBeTruthy();
		expect(systemUsersRolesPut).not.toHaveBeenCalled();
	});

	it("非 superadmin 打开时 superadmin 角色置灰，其余角色仍可勾选", async () => {
		mockUser.roles = ["admin"];
		renderPage();
		await screen.findByText(/设置角色: alice/);
		expect((screen.getByLabelText("超级管理员") as HTMLInputElement).disabled).toBe(true);
		expect((screen.getByLabelText("运维专员") as HTMLInputElement).disabled).toBe(false);
	});

	it("无角色成员展示「（无角色）」空态", async () => {
		systemUsersGet.mockResolvedValue([{ ...USERS[0], roles: [] }]);
		renderPage();
		await screen.findByText(/设置角色: alice/);
		expect(screen.getByText(zhCN.userRoles.none)).toBeTruthy();
	});
});
