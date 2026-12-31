// BDD：部门管理页对齐企业微信「通讯录 → 组织架构」布局与操作（帮助中心 17413）。
// 钉三件事：
//   1. 左树 + 右详情两栏形态：搜索框、加号、部门名、成员表格表头、顶部操作按钮；
//   2. 行末「⋮」菜单含 添加子部门 / 修改名称 / 设置负责人 / 删除 / 上移 / 下移 / 部门ID；
//   3. 空部门提示「当前部门无任何成员」，且删除走空部门确认文案。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import zhCN from "../../locales/zh-CN.json";
import DepartmentsPage from "./index";

const { systemDepartmentsGet, systemDepartmentsMembersGet, systemUsersGet, systemDepartmentsReorderPut, systemDepartmentsMembersPut, systemDepartmentsDelete } = vi.hoisted(() => ({
	systemDepartmentsGet: vi.fn(),
	systemDepartmentsMembersGet: vi.fn(),
	systemUsersGet: vi.fn(),
	systemDepartmentsReorderPut: vi.fn(),
	systemDepartmentsMembersPut: vi.fn(),
	systemDepartmentsDelete: vi.fn(),
}));

vi.mock("../../__client", () => ({
	systemDepartmentsGet: (...a: unknown[]) => systemDepartmentsGet(...a),
	systemDepartmentsMembersGet: (...a: unknown[]) => systemDepartmentsMembersGet(...a),
	systemUsersGet: (...a: unknown[]) => systemUsersGet(...a),
	systemDepartmentsReorderPut: (...a: unknown[]) => systemDepartmentsReorderPut(...a),
	systemDepartmentsMembersPut: (...a: unknown[]) => systemDepartmentsMembersPut(...a),
	systemDepartmentsDelete: (...a: unknown[]) => systemDepartmentsDelete(...a),
	systemDepartmentsDetachPost: vi.fn(),
	systemDepartmentsMembersDelete: vi.fn(),
	systemDepartmentsMembersPost: vi.fn(),
	systemDepartmentsMovePut: vi.fn(),
	systemDepartmentsPost: vi.fn(),
	systemDepartmentsPut: vi.fn(),
}));

vi.mock("./sync-bar", () => ({ WecomSyncBar: () => null }));

const DEPTS = [
	{ id: 10, origin: "local", originId: "l1", parentId: null, name: "总公司", nameEn: null, orderNo: 20, syncVisible: true, deleted: false, memberCount: 0 },
	{ id: 12, origin: "local", originId: "l3", parentId: null, name: "分公司", nameEn: null, orderNo: 10, syncVisible: true, deleted: false, memberCount: 0 },
	{ id: 11, origin: "local", originId: "l2", parentId: 10, name: "研发部", nameEn: null, orderNo: 10, syncVisible: true, deleted: false, memberCount: 1 },
];

function renderPage() {
	const i18n = createInstance();
	void i18n.use(initReactI18next).init({
		lng: "zh-CN",
		fallbackLng: "zh-CN",
		resources: { "zh-CN": { system: zhCN } },
	});
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={qc}>
			<ConfigProvider locale={undefined}>
				<AntApp>
					<I18nextProvider i18n={i18n}>
						<DepartmentsPage />
					</I18nextProvider>
				</AntApp>
			</ConfigProvider>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	systemDepartmentsGet.mockResolvedValue(DEPTS);
	systemDepartmentsMembersGet.mockResolvedValue([]);
	systemUsersGet.mockResolvedValue([]);
	systemDepartmentsReorderPut.mockResolvedValue({ ok: true });
	systemDepartmentsMembersPut.mockResolvedValue({ ok: true });
	systemDepartmentsDelete.mockResolvedValue({ ok: true });
});

describe("部门管理页布局（对齐企微帮助中心 17413）", () => {
	it("左树有搜索与加号，右栏默认选中根部门并展示空态与操作按钮", async () => {
		renderPage();
		expect(await screen.findByPlaceholderText(zhCN.departments.searchPlaceholder)).toBeTruthy();
		expect((await screen.findAllByText("总公司")).length).toBeGreaterThan(0);
		expect(screen.getByText("研发部")).toBeTruthy();
		expect(screen.getByText(zhCN.departments.emptyMembers)).toBeTruthy();
		expect(screen.getAllByText(zhCN.departments.rename).length).toBeGreaterThan(0);
		expect(screen.getAllByText(zhCN.departments.addChild).length).toBeGreaterThan(0);
		expect(screen.getAllByText(zhCN.departments.setLeader).length).toBeGreaterThan(0);
	});

	it("行末「⋮」菜单含添加子部门 / 修改名称 / 设置负责人 / 删除 / 上移 / 下移 / 部门ID", async () => {
		renderPage();
		await screen.findAllByText("总公司");
		const moreButtons = document.querySelectorAll(".dept-node-more");
		expect(moreButtons.length).toBe(3);
		fireEvent.click(moreButtons[0]!);
		expect(await screen.findByText(`${zhCN.departments.deptId}: 10`)).toBeTruthy();
		expect(screen.getAllByText(zhCN.departments.moveUp).length).toBeGreaterThan(0);
		expect(screen.getAllByText(zhCN.departments.moveDown).length).toBeGreaterThan(0);
		expect(screen.getAllByText(zhCN.common.delete).length).toBeGreaterThan(0);
	});

	it("搜索按部门名过滤树并保留祖先", async () => {
		renderPage();
		const input = await screen.findByPlaceholderText(zhCN.departments.searchPlaceholder);
		fireEvent.change(input, { target: { value: "研发" } });
		await waitFor(() => expect(screen.queryByText("研发部")).toBeTruthy());
		expect(screen.getAllByText("总公司").length).toBeGreaterThan(0);
	});

	it("顶部「下移」调用 reorder 接口并带 direction=down", async () => {
		renderPage();
		await screen.findAllByText("总公司");
		const down = screen.getByRole("button", { name: zhCN.departments.moveDown });
		expect(down.hasAttribute("disabled")).toBe(false);
		fireEvent.click(down);
		await waitFor(() => expect(systemDepartmentsReorderPut).toHaveBeenCalledWith({ query: { id: 10 }, body: { direction: "down" } }));
	});

	it("根节点「上移」禁用（首节点不可越界）", async () => {
		renderPage();
		await screen.findAllByText("总公司");
		expect(screen.getByRole("button", { name: zhCN.departments.moveUp }).hasAttribute("disabled")).toBe(true);
	});

	it("设置负责人：单选成员后提交 isLeader=true", async () => {
		const user = userEvent.setup();
		systemDepartmentsMembersGet.mockResolvedValue([
			{ userId: 2, deptId: 10, orderNo: 0, isLeader: false, isMain: false, username: "alice", displayName: "Alice" },
		]);
		systemUsersGet.mockResolvedValue([
			{ id: 2, username: "alice", display_name: "Alice", position: null, departments: [], is_forbidden: false, must_change: false, roles: [] },
		]);
		renderPage();
		await screen.findByText("Alice（alice）");
		await user.click(screen.getByRole("button", { name: zhCN.departments.setLeader }));
		expect(await screen.findByText(zhCN.departments.leaderHint)).toBeTruthy();
		const combos = screen.getAllByRole("combobox");
		const combo = combos.at(-1)!;
		await user.click(combo);
		await screen.findByRole("option", { name: "Alice（alice）" });
		await waitFor(() => expect(combos.at(-1)?.closest(".ant-select")?.className).toContain("ant-select-open"));
		// antd v6 虚拟列表在 jsdom 下无法通过 fireEvent 派发选项点击，
		// 直接触发 rc-select 选项的 React onClick 并提交状态。
		const optionEl = document.querySelector(".ant-select-item-option")!;
		const reactPropsKey = Object.keys(optionEl).find(k => k.startsWith("__reactProps"))!;
		const optionProps = (optionEl as unknown as Record<string, { onClick?: () => void }>)[reactPropsKey]!;
		act(() => optionProps.onClick?.());
		await act(async () => {
			await new Promise(resolve => setTimeout(resolve, 20));
		});
		expect(combos.at(-1)?.closest(".ant-select")?.querySelector(".ant-select-content")?.className).toContain("ant-select-content-has-value");
		await user.click(screen.getByRole("button", { name: "OK" }));
		await waitFor(() => expect(systemDepartmentsMembersPut).toHaveBeenCalledWith({ query: { id: 10, userId: 2 }, body: { isLeader: true } }));
	});

	it("本地部门删除提示空部门才能删，确认后调用 delete 接口", async () => {
		renderPage();
		await screen.findAllByText("总公司");
		fireEvent.click(screen.getByRole("button", { name: zhCN.common.delete }));
		expect(await screen.findByText(zhCN.departments.confirmDeleteEmpty)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "OK" }));
		await waitFor(() => expect(systemDepartmentsDelete).toHaveBeenCalledWith({ id: 10 }));
	});

	it("外部同步部门只读：显示「转为本地维护」，不提供删除 / 上移 / 下移", async () => {
		systemDepartmentsGet.mockResolvedValue([
			{ id: 30, origin: "wecom", originId: "w-30", parentId: null, name: "企微同步部", nameEn: null, orderNo: 10, syncVisible: true, deleted: false, memberCount: 0 },
		]);
		renderPage();
		await screen.findAllByText("企微同步部");
		expect(screen.getAllByText(zhCN.departments.detach).length).toBeGreaterThan(0);
		expect(screen.queryByRole("button", { name: zhCN.common.delete })).toBeNull();
		expect(screen.queryByRole("button", { name: zhCN.departments.rename })).toBeNull();
		expect(screen.queryByRole("button", { name: zhCN.departments.moveUp })).toBeNull();
		expect(screen.queryByRole("button", { name: zhCN.departments.moveDown })).toBeNull();
	});
});
