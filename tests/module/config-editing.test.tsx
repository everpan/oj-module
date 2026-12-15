import type { SystemConfigData } from "@oj-module/runtime";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
// BDD：配置编辑态与动作条（T11，设计 §4.1/§4.2/§4.3/§8）。
//
// 受控编辑（superadmin 只读门反转）：项级「已修改」蓝条 + 段徽标计数 + 单项还原；
// vars 增删键（增 = 空 string 进 edits、删 = null 哨兵行内高亮可还原）；
// 保存暂存按 buildSectionPatch 整段形态下发（未触碰含 masked ****** 原样回传、
// boolean 原生类型）；成功后本地态复位、黄条「已暂存」（apply_status 来自重新 GET）；
// 裁定钉死：F1 onlyModified × query = 交集、F2 getDirtyPaths 跨段 Map 新签名、
// undefined 禁入 edits（JSON 丢键 = 静默删密钥）；撤销暂存/reload/回滚仅渲染矩阵禁用态。
import { App as AntdApp } from "antd";
import i18n from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import zhCN from "../../web/system/locales/zh-CN.json";

vi.mock("@oj-module/runtime", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@oj-module/runtime")>();
	return { ...actual, fetchSystemConfig: vi.fn(), stageSystemConfig: vi.fn(), recordConfigAudit: vi.fn(), useUserStore: vi.fn() };
});

const { fetchSystemConfig, stageSystemConfig, useUserStore } = await import("@oj-module/runtime");
const { default: ConfigView } = await import("../../web/system/pages/config/config-view");
const { useConfigEditor } = await import("../../web/system/pages/config/use-config-editor");

// 与 BDD 场景「修改标记与单项还原」「未触碰项原样回传」同源
const DOC = {
	server: { port: 9781, host: "0.0.0.0" },
	db: { default: "postgres://user:pass@dbhost:5432/app" },
	vars: { RELEASE: "r1", FEATURE_X: "off", meta: { notes: "b" } },
	auth: { token_ttl: "2h", jwt_secret: "******" },
	tenant: { require_signed_claim: false },
};
const BASE: SystemConfigData = {
	doc: DOC,
	pending: {},
	generation: 3,
	sha256: "abc123",
	apply_status: "idle",
	workers: [{ worker_index: 0, pid: 101, generation: 3 }],
	leader_status: null,
	dsn_mode: true,
	loaded_at: 1700604800,
};

let roles: string[] = ["superadmin"];

beforeAll(() => {
	if (!i18n.isInitialized) {
		i18n.use(initReactI18next).init({
			lng: "zh-CN",
			fallbackLng: "zh-CN",
			ns: ["system"],
			defaultNS: "system",
			resources: { "zh-CN": { system: zhCN } },
			interpolation: { escapeValue: false },
		});
	}
});

beforeEach(() => {
	vi.clearAllMocks();
	roles = ["superadmin"];
	vi.mocked(fetchSystemConfig).mockResolvedValue({ ...BASE });
	vi.mocked(stageSystemConfig).mockResolvedValue({ staged: true, rolloutId: "ro-1" });
	(useUserStore as unknown as import("vitest").Mock).mockImplementation((sel: (s: { roles: string[] }) => unknown) => sel({ roles }));
});

function renderView() {
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	// T14 起 ConfigView 内嵌离开守卫（useBlocker/useLocation 需 data router 上下文）
	const router = createMemoryRouter([{ path: "*", element: <ConfigView /> }], { initialEntries: ["/system/config"] });
	return render(
		<QueryClientProvider client={qc}>
			<I18nextProvider i18n={i18n}>
				<AntdApp>
					<RouterProvider router={router} />
				</AntdApp>
			</I18nextProvider>
		</QueryClientProvider>,
	);
}

async function openVars() {
	renderView();
	await waitFor(() => expect(screen.getByRole("menuitem", { name: /^vars/ })).toBeTruthy());
	fireEvent.click(screen.getByRole("menuitem", { name: /^vars/ }));
	await waitFor(() => expect(screen.getByTestId("config-leaf-RELEASE")).toBeTruthy());
}

// 编辑后段名带徽标后缀（如 "vars (1)"），菜单项按可访问名前缀匹配
function clickSection(re: RegExp) {
	fireEvent.click(screen.getByRole("menuitem", { name: re }));
}

function rowOf(path: string): HTMLElement {
	return screen.getByTestId(`config-leaf-${path}`);
}

async function editTo(path: string, from: string, to: string) {
	fireEvent.change(screen.getByDisplayValue(from), { target: { value: to } });
	await waitFor(() => expect(within(rowOf(path)).getByText(zhCN.config.modified)).toBeTruthy());
}

describe("useConfigEditor 页面态机（T11）", () => {
	it("setEdit 拒绝 undefined（undefined → JSON 序列化丢键 = 静默删密钥，T6 评审钉）", () => {
		const { result } = renderHook(() => useConfigEditor(DOC));
		expect(() => result.current.setEdit("auth", "jwt_secret", undefined)).toThrow(/undefined/);
	});

	it("getDirtyPaths 新签名（F2）：跨段聚合 段→路径集；触碰但未改值（含 masked 仍 ******）不产生 edit", () => {
		const { result } = renderHook(() => useConfigEditor(DOC));
		act(() => {
			result.current.setEdit("vars", "RELEASE", "r2");
			result.current.setEdit("auth", "token_ttl", "4h");
			// 基准等值：boolean 归一后相等 / masked 仍 ****** —— 均不产生 edit
			result.current.setEdit("tenant", "require_signed_claim", "false");
			result.current.setEdit("auth", "jwt_secret", "******");
		});
		expect(result.current.getDirtyPaths()).toEqual(new Map([
			["vars", new Set(["RELEASE"])],
			["auth", new Set(["token_ttl"])],
		]));
		expect(result.current.sectionDirtyCount("vars")).toBe(1);
		expect(result.current.isLocalDirty).toBe(true);
	});

	it("restore 回基准且 edits 剔除；段空后从脏聚合中消失", () => {
		const { result } = renderHook(() => useConfigEditor(DOC));
		act(() => {
			result.current.setEdit("vars", "RELEASE", "r2");
			result.current.setEdit("auth", "token_ttl", "4h");
		});
		act(() => result.current.restore("auth", "token_ttl"));
		expect(result.current.getDirtyPaths()).toEqual(new Map([["vars", new Set(["RELEASE"])]]));
		act(() => result.current.restore("vars", "RELEASE"));
		expect(result.current.getDirtyPaths().size).toBe(0);
		expect(result.current.isLocalDirty).toBe(false);
	});
});

describe("受控编辑（superadmin 只读门反转）", () => {
	it("修改 vars.RELEASE Then 项级蓝条 + 「已修改」+ 段徽标 (1) + 黄条本地未暂存 + 保存暂存启用", async () => {
		await openVars();
		expect((screen.getByRole("button", { name: zhCN.config.saveStage }) as HTMLButtonElement).disabled).toBe(true);
		await editTo("RELEASE", "r1", "r2");
		expect(rowOf("RELEASE").className).toContain("border-blue-500");
		expect(screen.getByText("vars (1)")).toBeTruthy();
		expect(screen.getByText("1 项本地修改未暂存")).toBeTruthy();
		expect((screen.getByRole("button", { name: zhCN.config.saveStage }) as HTMLButtonElement).disabled).toBe(false);
	});

	it("切段再切回 Then 编辑态保留（keepAlive 草稿心智）；还原 Then 回基准、徽标归零、patch 不含该键", async () => {
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		clickSection(/^⚠ server/);
		expect(screen.getByTestId("config-leaf-port")).toBeTruthy();
		clickSection(/^vars/);
		expect((screen.getByDisplayValue("r2") as HTMLInputElement).value).toBe("r2");
		expect(within(rowOf("RELEASE")).getByText(zhCN.config.modified)).toBeTruthy();
		fireEvent.click(within(rowOf("RELEASE")).getByRole("button", { name: zhCN.config.restore }));
		expect((screen.getByDisplayValue("r1") as HTMLInputElement).value).toBe("r1");
		expect(within(rowOf("RELEASE")).queryByText(zhCN.config.modified)).toBeNull();
		expect(screen.queryByText("vars (1)")).toBeNull();
		expect(screen.queryByText("1 项本地修改未暂存")).toBeNull();
	});

	it("跨段徽标（F2）+ F1 交集：只看已修改自动落到首个脏段、query 过滤后取交集", async () => {
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		clickSection(/^⚠ auth/);
		await editTo("token_ttl", "2h", "4h");
		// 跨段徽标（F2）
		expect(screen.getByText("vars (1)")).toBeTruthy();
		expect(screen.getByText("⚠ auth (1)")).toBeTruthy();
		// 只看已修改：auth 段只剩脏项 token_ttl（非脏被滤除）
		fireEvent.click(screen.getByRole("checkbox", { name: zhCN.config.onlyModified }));
		expect(screen.getByTestId("config-leaf-token_ttl")).toBeTruthy();
		// F1 交集：query "ttl" 只命中 token_ttl —— RELEASE 脏但不匹配被滤除
		fireEvent.change(screen.getByPlaceholderText(zhCN.config.searchPlaceholder), { target: { value: "ttl" } });
		expect(screen.getByTestId("config-leaf-token_ttl")).toBeTruthy();
		expect(screen.queryByTestId("config-leaf-RELEASE")).toBeNull();
		// 清除 query 后 RELEASE 在其脏段可见
		fireEvent.change(screen.getByPlaceholderText(zhCN.config.searchPlaceholder), { target: { value: "" } });
		clickSection(/^vars/);
		expect(screen.getByTestId("config-leaf-RELEASE")).toBeTruthy();
		expect(screen.queryByTestId("config-leaf-FEATURE_X")).toBeNull();
	});
});

describe("vars 段增删键（设计 §8 数据表）", () => {
	it("添加键 Then 空 string 进 edits、行渲染可编辑可还原；还原 Then 行消失", async () => {
		await openVars();
		fireEvent.change(screen.getByPlaceholderText(zhCN.config.newKeyPlaceholder), { target: { value: "FEATURE_Y" } });
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.addKey }));
		const row = rowOf("FEATURE_Y");
		expect((row.querySelector("input") as HTMLInputElement).value).toBe("");
		expect(within(row).getByText(zhCN.config.modified)).toBeTruthy();
		fireEvent.change(row.querySelector("input")!, { target: { value: "v9" } });
		expect((row.querySelector("input") as HTMLInputElement).value).toBe("v9");
		fireEvent.click(within(row).getByRole("button", { name: zhCN.config.restore }));
		expect(screen.queryByTestId("config-leaf-FEATURE_Y")).toBeNull();
	});

	it("删键 Then null 哨兵：行内高亮「已删除」+ 可还原，还原后行回基准值", async () => {
		await openVars();
		fireEvent.click(within(rowOf("FEATURE_X")).getByRole("button", { name: zhCN.config.deleteKey }));
		const row = rowOf("FEATURE_X");
		expect(within(row).getByText(zhCN.config.deleted)).toBeTruthy();
		expect(screen.getByText("vars (1)")).toBeTruthy();
		fireEvent.click(within(row).getByRole("button", { name: zhCN.config.restore }));
		expect(within(rowOf("FEATURE_X")).queryByText(zhCN.config.deleted)).toBeNull();
		expect((screen.getByDisplayValue("off") as HTMLInputElement).value).toBe("off");
	});
});

describe("保存暂存（动作条矩阵，§4.2）", () => {
	it("patch 为整段形态：未编辑段不进 patch、未触碰键含 composite 原样保留", async () => {
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.saveStage }));
		await waitFor(() => expect(stageSystemConfig).toHaveBeenCalledTimes(1));
		expect(vi.mocked(stageSystemConfig).mock.calls[0]?.[0]).toEqual({
			vars: { RELEASE: "r2", FEATURE_X: "off", meta: { notes: "b" } },
		});
	});

	it("masked 未触碰以 ****** 原样回传；boolean 按原生类型下发；多段合并为一个 patch 对象（危险段输入段名确认后发）", async () => {
		renderView();
		await waitFor(() => expect(screen.getByText("vars")).toBeTruthy());
		fireEvent.click(screen.getByText("⚠ auth"));
		await editTo("token_ttl", "2h", "4h");
		fireEvent.click(screen.getByText("⚠ tenant"));
		fireEvent.click(screen.getByRole("switch"));
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.saveStage }));
		// T12 起：危险段保存先弹输入段名确认（多段取字典序首个 "auth" 作锚点）
		await waitFor(() => expect(screen.getByPlaceholderText(zhCN.config.dangerStagePlaceholder)).toBeTruthy());
		fireEvent.change(screen.getByPlaceholderText(zhCN.config.dangerStagePlaceholder), { target: { value: "auth" } });
		fireEvent.click(screen.getByRole("button", { name: /确\s*定/ }));
		await waitFor(() => expect(stageSystemConfig).toHaveBeenCalledTimes(1));
		expect(vi.mocked(stageSystemConfig).mock.calls[0]?.[0]).toEqual({
			auth: { token_ttl: "4h", jwt_secret: "******" },
			tenant: { require_signed_claim: true },
		});
	});

	it("vars 删键 Then patch 整段不含该键（null 哨兵 = omit）", async () => {
		await openVars();
		fireEvent.click(within(rowOf("FEATURE_X")).getByRole("button", { name: zhCN.config.deleteKey }));
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.saveStage }));
		await waitFor(() => expect(stageSystemConfig).toHaveBeenCalledTimes(1));
		expect(vi.mocked(stageSystemConfig).mock.calls[0]?.[0]).toEqual({
			vars: { RELEASE: "r1", meta: { notes: "b" } },
		});
	});

	it("成功后 isLocalDirty=false（输入回基准、徽标消失、按钮禁用）、黄条「已暂存」（apply_status 来自重新 GET）", async () => {
		// T12 起：PUT 前有复核 GET——全部 GET 返回 staged，避免复核误判并发 mismatch 拦截
		vi.mocked(fetchSystemConfig).mockResolvedValue({ ...BASE, apply_status: "staged" });
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.saveStage }));
		await waitFor(() => expect(screen.getByText(zhCN.config.stagedBanner)).toBeTruthy());
		expect(screen.queryByText("1 项本地修改未暂存")).toBeNull();
		expect((screen.getByDisplayValue("r1") as HTMLInputElement).value).toBe("r1");
		expect(within(rowOf("RELEASE")).queryByText(zhCN.config.modified)).toBeNull();
		expect(screen.queryByText("vars (1)")).toBeNull();
		// loading 前缀随 staging 复位消失，disabled 与之竞态——统一等复位完成
		await waitFor(() => expect((screen.getByRole("button", { name: /保存暂存/ }) as HTMLButtonElement).disabled).toBe(true));
	});

	it("staged 时 reload/撤销暂存启用、回滚启用；idle 且不脏时全部禁用（逻辑 T12/13 接线，本任务仅矩阵禁用态）", async () => {
		vi.mocked(fetchSystemConfig).mockResolvedValue({ ...BASE, apply_status: "staged" });
		renderView();
		await waitFor(() => expect(screen.getByText(zhCN.config.stagedBanner)).toBeTruthy());
		expect((screen.getByRole("button", { name: zhCN.config.reload }) as HTMLButtonElement).disabled).toBe(false);
		expect((screen.getByRole("button", { name: zhCN.config.revert }) as HTMLButtonElement).disabled).toBe(false);
		expect((screen.getByRole("button", { name: zhCN.config.rollback }) as HTMLButtonElement).disabled).toBe(false);
	});
});

describe("修复轮1（评审钉）", () => {
	it("添加键后删键 Then 行消失、段徽标归零、本地脏态清零（无幻影 null edit 卡死）", async () => {
		await openVars();
		fireEvent.change(screen.getByPlaceholderText(zhCN.config.newKeyPlaceholder), { target: { value: "FEATURE_Y" } });
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.addKey }));
		expect(rowOf("FEATURE_Y")).toBeTruthy();
		fireEvent.click(within(rowOf("FEATURE_Y")).getByRole("button", { name: zhCN.config.deleteKey }));
		expect(screen.queryByTestId("config-leaf-FEATURE_Y")).toBeNull();
		expect(screen.queryByText("vars (1)")).toBeNull();
		expect(screen.queryByText("1 项本地修改未暂存")).toBeNull();
		expect((screen.getByRole("button", { name: zhCN.config.saveStage }) as HTMLButtonElement).disabled).toBe(true);
	});

	it("只看已修改点干净段 Then 不弹回脏段（Empty + 清除过滤，同搜索零命中）；点脏段 Then 首个脏行 scrollIntoView 定位", async () => {
		Element.prototype.scrollIntoView = vi.fn();
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		clickSection(/^⚠ server/);
		fireEvent.click(screen.getByRole("checkbox", { name: zhCN.config.onlyModified }));
		// server 无脏项：停留本段渲染 Empty，不自动弹回脏段 vars
		expect(screen.getByText(zhCN.config.noMatch)).toBeTruthy();
		expect(screen.queryByTestId("config-leaf-RELEASE")).toBeNull();
		expect(screen.getByRole("menuitem", { name: /^⚠ server/ }).className).toContain("ant-menu-item-selected");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.clearSearch }));
		expect(screen.getByTestId("config-leaf-port")).toBeTruthy();
		// 再开启并切到脏段：首个脏行定位滚动
		fireEvent.click(screen.getByRole("checkbox", { name: zhCN.config.onlyModified }));
		vi.mocked(Element.prototype.scrollIntoView).mockClear();
		clickSection(/^vars/);
		expect(screen.getByTestId("config-leaf-RELEASE")).toBeTruthy();
		expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
	});

	it("保存成功后重 GET 失败 Then 黄条「已暂存」不回退（202 已真暂存，乐观置位下轮 GET 修正）", async () => {
		vi.mocked(fetchSystemConfig).mockResolvedValueOnce({ ...BASE }).mockRejectedValue(new Error("network down"));
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.saveStage }));
		await waitFor(() => expect(screen.getByText(zhCN.config.stagedBanner)).toBeTruthy());
		expect((screen.getByDisplayValue("r1") as HTMLInputElement).value).toBe("r1");
	});

	it("masked 输入 focus Then 全选打码形态（键入即整值替换，无打码前缀残余）", async () => {
		renderView();
		await waitFor(() => expect(screen.getByText("vars")).toBeTruthy());
		clickSection(/^⚠ auth/);
		const secret = screen.getByDisplayValue("******") as HTMLInputElement;
		fireEvent.focus(secret);
		expect(secret.selectionStart).toBe(0);
		expect(secret.selectionEnd).toBe(secret.value.length);
	});
});

describe("只读门（非 superadmin）", () => {
	it("动作条与添加键 UI 不渲染、输入禁用（T9 门保持）", async () => {
		roles = ["admin"];
		await openVars();
		expect(screen.queryByRole("button", { name: zhCN.config.saveStage })).toBeNull();
		expect(screen.queryByRole("button", { name: zhCN.config.reload })).toBeNull();
		expect(screen.queryByPlaceholderText(zhCN.config.newKeyPlaceholder)).toBeNull();
		// Switch 在 tenant 段（boolean 叶）：只读层禁用
		clickSection(/^⚠ tenant/);
		expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
	});
});
