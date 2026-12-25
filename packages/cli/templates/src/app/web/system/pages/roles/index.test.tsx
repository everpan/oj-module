// BDD：角色页多语言展示 + superadmin 角色管理（新建/配置权限/删除），非 superadmin 保持只读。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App as AntApp, ConfigProvider } from "antd";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import enUS from "../../locales/en-US.json";
import zhCN from "../../locales/zh-CN.json";
import RolesPage from "./index";

const { systemRolesGet, systemPermissionsGet, systemRolesPost, systemRolesDelete, systemRolesBindingsPut, mockUser } = vi.hoisted(() => ({
	systemRolesGet: vi.fn(),
	systemPermissionsGet: vi.fn(),
	systemRolesPost: vi.fn(),
	systemRolesDelete: vi.fn(),
	systemRolesBindingsPut: vi.fn(),
	mockUser: { roles: ["superadmin"] },
}));

vi.mock("@oj-module/runtime", () => ({
	useUserStore: vi.fn((selector: (s: { id: string, roles: string[] }) => unknown) => selector({ id: "1", roles: mockUser.roles })),
}));

vi.mock("../../__client", () => ({
	systemRolesGet: (...a: unknown[]) => systemRolesGet(...a),
	systemPermissionsGet: (...a: unknown[]) => systemPermissionsGet(...a),
	systemRolesPost: (...a: unknown[]) => systemRolesPost(...a),
	systemRolesDelete: (...a: unknown[]) => systemRolesDelete(...a),
	systemRolesBindingsPut: (...a: unknown[]) => systemRolesBindingsPut(...a),
}));

const CUSTOM_ROLE = {
	name: "custom.crm",
	module: "custom",
	title: "CRM 专员",
	title_key: null,
	description: null,
	builtin: false,
	deprecated: false,
	holders: 0,
	// 一个已配 title_key（应翻译），一个未配置（应回退原键值）
	permissions: ["platform_org_read_all", "custom.perm.unknown"],
};

const BUILTIN_ROLE = {
	name: "admin",
	module: "framework",
	title: "系统管理员",
	title_key: null,
	description: null,
	builtin: true,
	deprecated: false,
	holders: 1,
	permissions: ["platform_org_read_all"],
};

const BUSY_ROLE = {
	name: "custom.busy",
	module: "custom",
	title: "占用角色",
	title_key: null,
	description: null,
	builtin: false,
	deprecated: false,
	holders: 2,
	permissions: [],
};

const PERMS = [
	{ code: "platform_org_read_all", module: "framework", title_key: "system:perm.platform_org_read_all", deprecated: false },
	{ code: "custom.perm.unknown", module: "crm", title_key: null, deprecated: false },
];

function renderPage(lng: "zh-CN" | "en-US" = "zh-CN") {
	const locale = lng === "zh-CN" ? zhCN : enUS;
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
						<RolesPage />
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
	systemRolesGet.mockResolvedValue([CUSTOM_ROLE, BUILTIN_ROLE, BUSY_ROLE]);
	systemPermissionsGet.mockResolvedValue(PERMS);
	systemRolesPost.mockResolvedValue({ name: "custom.ops", module: "custom" });
	systemRolesDelete.mockResolvedValue(null);
	systemRolesBindingsPut.mockResolvedValue(null);
});

describe("角色权限页：已绑定权限点按 key 做多语言展示名解析", () => {
	it("已配 title_key 的权限点 → 译文（而非裸机器名）", async () => {
		renderPage();
		expect((await screen.findAllByText("组织架构全量读权限")).length).toBeGreaterThan(0);
		// 角色默认激活「角色」页（首 tab），权限点译文渲染于此；裸 code 不应出现
		expect(screen.queryByText("platform_org_read_all")).toBeNull();
	});

	it("未配置 title_key 的权限点 → 回退显示原键值", async () => {
		renderPage();
		expect(await screen.findByText("custom.perm.unknown")).toBeTruthy();
	});
});

describe("角色页管理权限门禁", () => {
	it("角色页（B1）superadmin 看到新建按钮与管理提示；自定义行有操作按钮，内置行无", async () => {
		renderPage();
		expect(await screen.findByRole("button", { name: "新建角色" })).toBeTruthy();
		expect(screen.queryByText(zhCN.rolesPage.readonlyHint)).toBeNull();

		const customRow = (await screen.findByText("CRM 专员")).closest("tr")!;
		expect(within(customRow).getByRole("button", { name: "配置权限" })).toBeTruthy();
		expect(within(customRow).getByRole("button", { name: "删除" })).toBeTruthy();

		const builtinRow = screen.getByText("系统管理员").closest("tr")!;
		expect(within(builtinRow).queryByRole("button", { name: "配置权限" })).toBeNull();
		expect(within(builtinRow).queryByRole("button", { name: "删除" })).toBeNull();
	});

	it("角色页（B2）非 superadmin（admin）保持只读，不渲染任何管理按钮", async () => {
		mockUser.roles = ["admin"];
		renderPage();
		expect(await screen.findByText(zhCN.rolesPage.readonlyHint)).toBeTruthy();
		expect(screen.queryByRole("button", { name: "新建角色" })).toBeNull();
		expect(screen.queryByRole("button", { name: "配置权限" })).toBeNull();
		expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
	});
});

describe("superadmin 角色写操作", () => {
	it("角色页（B3）新建角色提交合法参数到 systemRolesPost，非法角色名本地拦截不发请求", async () => {
		renderPage();
		fireEvent.click(await screen.findByRole("button", { name: "新建角色" }));

		const nameInput = await screen.findByPlaceholderText("custom.example");
		const titleInput = screen.getByPlaceholderText("如：运维专员");
		fireEvent.change(nameInput, { target: { value: "ops" } });
		fireEvent.change(titleInput, { target: { value: "运维专员" } });
		fireEvent.click(screen.getByRole("button", { name: /^(确定|OK)$/ }));

		// 不符合 custom.<slug>：拦截，不调用后端
		await screen.findByText(zhCN.rolesPage.nameInvalid);
		expect(systemRolesPost).not.toHaveBeenCalled();

		fireEvent.change(nameInput, { target: { value: "custom.ops" } });
		fireEvent.click(screen.getByLabelText("组织架构全量读权限"));
		fireEvent.click(screen.getByRole("button", { name: /^(确定|OK)$/ }));

		await waitFor(() => expect(systemRolesPost).toHaveBeenCalledTimes(1));
		expect(systemRolesPost).toHaveBeenCalledWith({
			name: "custom.ops",
			title: "运维专员",
			permissions: ["platform_org_read_all"],
		});
		expect(await screen.findByText(zhCN.rolesPage.createOk)).toBeTruthy();
	});

	it("角色页（B4）配置权限回显当前绑定并整集提交 systemRolesBindingsPut", async () => {
		renderPage();
		const customRow = (await screen.findByText("CRM 专员")).closest("tr")!;
		fireEvent.click(within(customRow).getByRole("button", { name: "配置权限" }));

		const boundBox = (await screen.findByLabelText("组织架构全量读权限")) as HTMLInputElement;
		expect(boundBox.checked).toBe(true);
		// 取消已有绑定，只留 custom.perm.unknown（后端权限列表里补上它已存在，故再取消再勾选验证整集替换）
		fireEvent.click(boundBox);
		expect((screen.getByLabelText("组织架构全量读权限") as HTMLInputElement).checked).toBe(false);
		fireEvent.click(screen.getByRole("button", { name: /^(确定|OK)$/ }));

		await waitFor(() => expect(systemRolesBindingsPut).toHaveBeenCalledTimes(1));
		expect(systemRolesBindingsPut).toHaveBeenCalledWith({
			query: { name: "custom.crm" },
			body: { permissions: ["custom.perm.unknown"] },
		});
	});

	it("角色页（B5）持有者为 0 可删除并调 systemRolesDelete；持有者大于 0 禁用删除", async () => {
		renderPage();
		const busyRow = (await screen.findByText("占用角色")).closest("tr")!;
		expect((within(busyRow).getByRole("button", { name: "删除" }) as HTMLButtonElement).disabled).toBe(true);

		const customRow = screen.getByText("CRM 专员").closest("tr")!;
		const delBtn = within(customRow).getByRole("button", { name: "删除" }) as HTMLButtonElement;
		expect(delBtn.disabled).toBe(false);
		fireEvent.click(delBtn);
		// Popconfirm 确认
		fireEvent.click(await screen.findByRole("button", { name: /^(确定|OK)$/ }));

		await waitFor(() => expect(systemRolesDelete).toHaveBeenCalledWith({ name: "custom.crm" }));
	});
});
