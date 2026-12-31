// BDD：角色页（布局参考企微「标签管理」17417，文案统一「角色」），保留 RBAC 管理门禁与写语义。
// 覆盖：左栏搜索+加号+行末「⋮」菜单、右栏角色详情（包含成员/部门/角色ID/可使用人/权限/空态）、
// 上限提示、权限点多语言回退、superadmin 门禁、新建/整集改绑/删除，
// 以及租户管理员通过 systemUsersRolesPut 添加/移除角色成员绑定。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App as AntApp, ConfigProvider } from "antd";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import enUS from "../../locales/en-US.json";
import zhCN from "../../locales/zh-CN.json";
import RolesPage from "./index";

const { systemRolesGet, systemPermissionsGet, systemRolesPost, systemRolesDelete, systemRolesBindingsPut, systemUsersGet, systemUsersRolesPut, systemDepartmentsGet, mockUser } = vi.hoisted(() => ({
	systemRolesGet: vi.fn(),
	systemPermissionsGet: vi.fn(),
	systemRolesPost: vi.fn(),
	systemRolesDelete: vi.fn(),
	systemRolesBindingsPut: vi.fn(),
	systemUsersGet: vi.fn(),
	systemUsersRolesPut: vi.fn(),
	systemDepartmentsGet: vi.fn(),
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
	systemUsersGet: (...a: unknown[]) => systemUsersGet(...a),
	systemUsersRolesPut: (...a: unknown[]) => systemUsersRolesPut(...a),
	systemDepartmentsGet: (...a: unknown[]) => systemDepartmentsGet(...a),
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

const DEPTS = [
	{ id: 10, origin: "local", originId: "d10", parentId: null, name: "总公司", nameEn: null, orderNo: 0, syncVisible: true, deleted: false, memberCount: 2 },
	{ id: 11, origin: "local", originId: "d11", parentId: 10, name: "研发部", nameEn: null, orderNo: 0, syncVisible: true, deleted: false, memberCount: 2 },
];

const USERS = [
	{ id: 1, username: "alice", display_name: "Alice", position: null, departments: [{ id: 11, name: "研发部", isMain: true }], roles: ["custom.crm", "custom.ops"], is_forbidden: false, must_change: false },
	{ id: 2, username: "bob", display_name: "Bob", position: null, departments: [{ id: 11, name: "研发部", isMain: true }], roles: [], is_forbidden: false, must_change: false },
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
	systemUsersGet.mockResolvedValue(USERS);
	systemUsersRolesPut.mockResolvedValue(null);
	systemDepartmentsGet.mockResolvedValue(DEPTS);
});

describe("角色页：布局参考企微标签管理，文案统一「角色」", () => {
	it("左栏有搜索角色与加号，右栏默认展示角色详情、包含成员/部门/角色ID/可使用人与上限提示，且不出现「标签」字样", async () => {
		renderPage();
		expect((await screen.findAllByText("CRM 专员")).length).toBeGreaterThan(0);
		expect(screen.getByPlaceholderText(zhCN.rolesPage.tagSearchPlaceholder)).toBeTruthy();
		expect(screen.getByText(zhCN.rolesPage.tagMyTags)).toBeTruthy();
		expect(screen.getByRole("button", { name: zhCN.rolesPage.tagAdd })).toBeTruthy();
		expect(screen.getByText(zhCN.rolesPage.tagLimitHint)).toBeTruthy();
		const meta = document.querySelector(".tag-meta-grid")! as HTMLElement;
		expect(meta.textContent).toContain(`${zhCN.rolesPage.tagIncludeMembers}1${zhCN.rolesPage.tagMembersUnit}`);
		expect(meta.textContent).toContain(`${zhCN.rolesPage.tagIncludeDepartments}0${zhCN.rolesPage.tagDepartmentsUnit}`);
		expect(meta.textContent).toContain(`${zhCN.rolesPage.tagId}custom.crm`);
		expect(screen.getAllByText(zhCN.rolesPage.tagScopeAll).length).toBeGreaterThan(0);
		expect(screen.getByText("Alice")).toBeTruthy();
		expect(document.body.textContent).not.toContain("标签");
	});

	it("空角色显示「当前角色无任何部门或成员」与添加成员按钮", async () => {
		renderPage();
		await screen.findAllByText("CRM 专员");
		fireEvent.click(within(document.querySelector(".tag-list-panel")! as HTMLElement).getByText("占用角色"));
		expect(screen.getByText(zhCN.rolesPage.tagEmpty)).toBeTruthy();
		expect(screen.getByRole("button", { name: zhCN.rolesPage.tagAddMembers })).toBeTruthy();
	});

	it("非空角色详情展示持有者成员与「移除」入口", async () => {
		renderPage();
		await screen.findAllByText("CRM 专员");
		expect(screen.getByText("Alice")).toBeTruthy();
		const removeBtn = within(document.querySelector(".tag-detail-panel")! as HTMLElement).getByRole("button", { name: zhCN.rolesPage.tagRemove });
		expect(removeBtn).toBeTruthy();
		expect(screen.queryByText(zhCN.rolesPage.tagEmpty)).toBeNull();
	});

	it("行末「⋮」菜单含编辑权限 / 删除 / 角色 ID，内置行与持有者>0 时不给管理入口", async () => {
		renderPage();
		await screen.findAllByText("CRM 专员");
		const moreButtons = document.querySelectorAll(".tag-list-row-more");
		expect(moreButtons.length).toBe(2); // 自定义行两个，内置行无
		fireEvent.click(moreButtons[0]!);
		expect(await screen.findByText(`${zhCN.rolesPage.tagId}: custom.crm`)).toBeTruthy();
		expect(screen.getAllByText(zhCN.rolesPage.editBindings).length).toBeGreaterThan(0);
		expect(screen.getAllByText(zhCN.common.delete).length).toBeGreaterThan(0);
	});

	it("搜索按角色名过滤左栏", async () => {
		renderPage();
		await screen.findAllByText("CRM 专员");
		const input = screen.getByPlaceholderText(zhCN.rolesPage.tagSearchPlaceholder);
		fireEvent.change(input, { target: { value: "占用" } });
		await waitFor(() => expect(within(document.querySelector(".tag-list-panel")! as HTMLElement).queryByText("CRM 专员")).toBeNull());
		expect(within(document.querySelector(".tag-list-panel")! as HTMLElement).getByText("占用角色")).toBeTruthy();
	});
});

describe("角色权限页：已绑定权限点按 key 做多语言展示名解析", () => {
	it("已配 title_key 的权限点 → 译文（而非裸机器名）", async () => {
		renderPage();
		fireEvent.click(await screen.findByRole("tab", { name: zhCN.rolesPage.tabPerms }));
		const panel = document.querySelector("#rc-tabs-test-panel-perms")! as HTMLElement;
		expect((await within(panel).findAllByText(zhCN.rolesPage.titleKey)).length).toBeGreaterThan(0);
		expect((await within(panel).findAllByText("组织架构全量读权限")).length).toBeGreaterThan(0);
	});

	it("未配置 title_key 的权限点 → 回退显示原键值", async () => {
		renderPage();
		fireEvent.click(await screen.findByRole("tab", { name: zhCN.rolesPage.tabPerms }));
		const panel = document.querySelector("#rc-tabs-test-panel-perms")! as HTMLElement;
		// 编码列与标题键列各出现一次原键值，说明未配 title_key 时按 code 回退
		expect((await within(panel).findAllByText("custom.perm.unknown")).length).toBeGreaterThanOrEqual(2);
	});
});

describe("角色页管理权限门禁", () => {
	it("角色页（B1）superadmin 看到新建标签按钮与可编辑入口，内置行无管理入口", async () => {
		renderPage();
		await screen.findAllByText("CRM 专员");
		expect(screen.getByRole("button", { name: zhCN.rolesPage.tagAdd })).toBeTruthy();
		expect(screen.queryByText(zhCN.rolesPage.readonlyHint)).toBeNull();
		expect(within(document.querySelector(".tag-detail-actions")! as HTMLElement).getByRole("button", { name: new RegExp(zhCN.rolesPage.editBindings) })).toBeTruthy();
	});

	it("角色页（B2）非 superadmin（admin）保持只读，不渲染任何管理按钮", async () => {
		mockUser.roles = ["admin"];
		renderPage();
		expect(await screen.findByText(zhCN.rolesPage.tagScopeAll)).toBeTruthy();
		expect(screen.queryByRole("button", { name: zhCN.rolesPage.tagAdd })).toBeNull();
		expect(screen.queryByRole("button", { name: zhCN.rolesPage.editBindings })).toBeNull();
		expect(screen.queryByRole("button", { name: zhCN.common.delete })).toBeNull();
		expect(document.querySelectorAll(".tag-list-row-more").length).toBe(0);
	});
});

describe("superadmin 角色写操作", () => {
	it("角色页（B3）新建标签提交合法参数到 systemRolesPost，非法角色名本地拦截不发请求", async () => {
		renderPage();
		fireEvent.click(await screen.findByRole("button", { name: zhCN.rolesPage.tagAdd }));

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
		await screen.findAllByText("CRM 专员");
		fireEvent.click(within(document.querySelector(".tag-detail-actions")! as HTMLElement).getByRole("button", { name: new RegExp(zhCN.rolesPage.editBindings) }));

		const boundBox = (await screen.findByLabelText("组织架构全量读权限")) as HTMLInputElement;
		expect(boundBox.checked).toBe(true);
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
		await screen.findAllByText("CRM 专员");
		const panel = document.querySelector(".tag-list-panel")! as HTMLElement;
		const detailActions = () => within(document.querySelector(".tag-detail-actions")! as HTMLElement);

		fireEvent.click(within(panel).getByText("占用角色"));
		const delDisabled = detailActions().getByRole("button", { name: new RegExp(zhCN.common.delete) }) as HTMLButtonElement;
		expect(delDisabled.disabled).toBe(true);

		fireEvent.click(within(panel).getByText("CRM 专员"));
		const delBtn = detailActions().getByRole("button", { name: new RegExp(zhCN.common.delete) }) as HTMLButtonElement;
		expect(delBtn.disabled).toBe(false);
		fireEvent.click(delBtn);
		fireEvent.click(await screen.findByRole("button", { name: /^(确定|OK)$/ }));

		await waitFor(() => expect(systemRolesDelete).toHaveBeenCalledWith({ name: "custom.crm" }));
	});
});

describe("角色成员绑定：租户管理员添加/移除角色人员", () => {
	it("移除成员：确认后以整集替换剔除该角色，保留其余角色", async () => {
		renderPage();
		await screen.findAllByText("CRM 专员");
		const panel = within(document.querySelector(".tag-detail-panel")! as HTMLElement);
		fireEvent.click(panel.getByRole("button", { name: zhCN.rolesPage.tagRemove }));
		fireEvent.click(await screen.findByRole("button", { name: /^(确定|OK)$/ }));
		await waitFor(() => expect(systemUsersRolesPut).toHaveBeenCalledWith({ query: { uid: 1 }, body: { roles: ["custom.ops"] } }));
	});

	it("添加成员：按组织架构树勾选未持有该角色的成员后提交，保留其原有角色并追加当前角色", async () => {
		renderPage();
		await screen.findAllByText("CRM 专员");
		const panel = within(document.querySelector(".tag-detail-panel")! as HTMLElement);
		fireEvent.click(panel.getByRole("button", { name: zhCN.rolesPage.tagAddMembers }));
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByText(zhCN.rolesPage.roleMemberAddHint)).toBeTruthy();
		// 部门节点仅作分组，不可勾选；成员叶节点可勾选
		const tree = await waitFor(() => {
			const el = dialog.querySelector(".ant-tree");
			if (!el)
				throw new Error("tree not ready");
			return el;
		});
		expect(tree.textContent).toContain("总公司");
		expect(tree.textContent).toContain("研发部");
		const bobNode = [...tree.querySelectorAll(".ant-tree-treenode")].find(n => n.textContent?.includes("Bob (bob)"))!;
		expect(bobNode).toBeTruthy();
		fireEvent.click(bobNode.querySelector(".ant-tree-checkbox")!);
		expect(within(dialog).getByText(zhCN.rolesPage.roleMemberSelected.replace("{{count}}", "1"))).toBeTruthy();
		fireEvent.click(within(dialog).getByRole("button", { name: zhCN.rolesPage.roleMemberAddSubmit }));
		await waitFor(() => expect(systemUsersRolesPut).toHaveBeenCalledWith({ query: { uid: 2 }, body: { roles: ["custom.crm"] } }));
	});

	it("添加成员搜索：按姓名/用户名过滤为搜索结果组，不展示了无关成员", async () => {
		renderPage();
		await screen.findAllByText("CRM 专员");
		fireEvent.click(within(document.querySelector(".tag-detail-panel")! as HTMLElement).getByRole("button", { name: zhCN.rolesPage.tagAddMembers }));
		const dialog = await screen.findByRole("dialog");
		fireEvent.change(within(dialog).getByPlaceholderText(zhCN.rolesPage.roleMemberSearchPlaceholder), { target: { value: "bob" } });
		await waitFor(() => expect(dialog.querySelector(".ant-tree")?.textContent).toContain(zhCN.rolesPage.roleMemberSearchResult));
		expect(dialog.querySelector(".ant-tree")?.textContent).toContain("Bob (bob)");
		expect(dialog.querySelector(".ant-tree")?.textContent).not.toContain("Alice");
	});

	it("非管理员（viewer）无添加/移除入口", async () => {
		mockUser.roles = ["viewer"];
		renderPage();
		await screen.findAllByText("CRM 专员");
		expect(screen.queryByRole("button", { name: zhCN.rolesPage.tagAddMembers })).toBeNull();
		expect(screen.queryByRole("button", { name: zhCN.rolesPage.tagRemove })).toBeNull();
	});

	it("租户管理员（admin）可添加/移除普通角色成员，但不提供角色定义写操作", async () => {
		mockUser.roles = ["admin"];
		renderPage();
		await screen.findAllByText("CRM 专员");
		expect(screen.getByRole("button", { name: zhCN.rolesPage.tagAddMembers })).toBeTruthy();
		expect(screen.getByRole("button", { name: zhCN.rolesPage.tagRemove })).toBeTruthy();
		expect(screen.queryByRole("button", { name: zhCN.rolesPage.tagAdd })).toBeNull();
		expect(document.querySelectorAll(".tag-list-row-more").length).toBe(0);
	});
});
