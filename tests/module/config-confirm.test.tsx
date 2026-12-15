import type { SystemConfigData } from "@oj-module/runtime";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
// BDD：配置确认矩阵与并发二元组复核（T12，设计 §4.2/§4.3/§4.4）。
//
// 五确认流（reload/危险段保存/回滚/撤销暂存/快照恢复占位）经 App.useApp().modal；
// 复核 = PUT 前 与 reload 前各重拉 GET 对比 (generation, apply_status)（T11 评审钉：双侧），
// mismatch → 弹「检测到并发修改」确认，取消不发请求；reload 为 stage-then-trigger 序
// （本地脏自动先暂存），trigger 成功仅 invalidate + success（收敛轮询/409 归 T13）；
// 危险段保存 = 输入段名确认，不符拒闭弹窗且零 PUT。
import { App as AntdApp } from "antd";
import i18n from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import zhCN from "../../web/system/locales/zh-CN.json";

vi.mock("@oj-module/runtime", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@oj-module/runtime")>();
	return {
		...actual,
		fetchSystemConfig: vi.fn(),
		stageSystemConfig: vi.fn(),
		triggerSystemConfig: vi.fn(),
		revertSystemConfig: vi.fn(),
		rollbackSystemConfig: vi.fn(),
		recordConfigAudit: vi.fn().mockResolvedValue({ ok: true }),
		useUserStore: vi.fn(),
	};
});

const { fetchSystemConfig, stageSystemConfig, triggerSystemConfig, revertSystemConfig, rollbackSystemConfig, useUserStore, recheckMismatch } = await import("@oj-module/runtime");
const { default: ConfigView } = await import("../../web/system/pages/config/config-view");
const { useConfigConfirms } = await import("../../web/system/pages/config/confirm-flows");

// 与 config-editing.test.tsx 同源 DOC/BASE（场景「修改标记」「危险段」等）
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
	document.body.innerHTML = "";
	vi.mocked(fetchSystemConfig).mockResolvedValue({ ...BASE });
	vi.mocked(stageSystemConfig).mockResolvedValue({ staged: true, rolloutId: "ro-1" });
	vi.mocked(triggerSystemConfig).mockResolvedValue({ generation: 4, applied: ["vars"], restart_pending: [], kept_listener: [] });
	vi.mocked(revertSystemConfig).mockResolvedValue(undefined);
	vi.mocked(rollbackSystemConfig).mockResolvedValue({ rolled_back: true, generation: 4 });
	(useUserStore as unknown as import("vitest").Mock).mockImplementation((sel: (s: { roles: string[] }) => unknown) => sel({ roles }));
});

function renderView() {
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	// T14 起 ConfigView 内嵌离开守卫（useBlocker 需 data router 上下文）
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

// confirm-flows 直测用包装（快照恢复占位流尚无 UI 入口，T16 接数据）
function HookWrapper({ children }: { children: ReactNode }) {
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return (
		<QueryClientProvider client={qc}>
			<I18nextProvider i18n={i18n}>
				<AntdApp>{children}</AntdApp>
			</I18nextProvider>
		</QueryClientProvider>
	);
}

// antd Button 双 CJK 字符间自动插空格（「确 定」），按正则匹配；关闭的弹窗残留可见
// （happy-dom 动画不收敛）且后开的弹窗 portal 靠后 → 取最后一个匹配
function lastBtn(re: RegExp) {
	const btns = screen.getAllByRole("button", { name: re });
	return btns[btns.length - 1];
}
const okBtn = () => lastBtn(/确\s*定/);
const cancelBtn = () => lastBtn(/取\s*消/);
// antd 确认框标题渲染两份（.ant-modal-title 可访问头 + .ant-modal-confirm-title 内容），用 getAllByText；
// 关闭的确认框残留隐藏 DOM（destroyOnHidden 默认 false）→「已关」按可见角色按钮（getByRole 排除隐藏）断言
const modalTitle = (text: string) => screen.getAllByText(text).length > 0;

async function openVars() {
	renderView();
	await waitFor(() => expect(screen.getByRole("menuitem", { name: /^vars/ })).toBeTruthy());
	fireEvent.click(screen.getByRole("menuitem", { name: /^vars/ }));
	await waitFor(() => expect(screen.getByTestId("config-leaf-RELEASE")).toBeTruthy());
}

async function editTo(path: string, from: string, to: string) {
	fireEvent.change(screen.getByDisplayValue(from), { target: { value: to } });
	await waitFor(() => expect(screen.getByTestId(`config-leaf-${path}`).textContent).toContain(zhCN.config.modified));
}

describe("recheckMismatch 并发二元组复核（纯函数，§4.4）", () => {
	it("gen 变 / status 变 / 双变 Then true；同值 Then false", () => {
		expect(recheckMismatch({ generation: 1, apply_status: "idle" }, { generation: 2, apply_status: "idle" })).toBe(true);
		expect(recheckMismatch({ generation: 1, apply_status: "idle" }, { generation: 1, apply_status: "staged" })).toBe(true);
		expect(recheckMismatch({ generation: 1, apply_status: "idle" }, { generation: 2, apply_status: "staged" })).toBe(true);
		expect(recheckMismatch({ generation: 3, apply_status: "staged" }, { generation: 3, apply_status: "staged" })).toBe(false);
	});
});

describe("reload 确认流（§4.3 清单 + §4.2 stage-then-trigger）", () => {
	it("本地脏 Then 确认框清单含未暂存键与服务端 pending 内容；取消 Then 零写请求", async () => {
		vi.mocked(fetchSystemConfig).mockResolvedValue({ ...BASE, pending: { auth: { token_ttl: "4h", jwt_secret: "******" } } });
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.reload }));
		await waitFor(() => expect(modalTitle(zhCN.config.reloadTitle)).toBeTruthy());
		expect(screen.getByText(/vars\.RELEASE/)).toBeTruthy();
		expect(screen.getByText(/auth\.token_ttl/)).toBeTruthy();
		expect(screen.getByText(zhCN.config.reloadEffective)).toBeTruthy();
		expect(screen.getByText(zhCN.config.reloadRestartWarn)).toBeTruthy();
		fireEvent.click(cancelBtn());
		expect(stageSystemConfig).not.toHaveBeenCalled();
		expect(triggerSystemConfig).not.toHaveBeenCalled();
	});

	it("确认 Then 先 stage 再 trigger（调用序断言）；本地脏清零", async () => {
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.reload }));
		await waitFor(() => expect(modalTitle(zhCN.config.reloadTitle)).toBeTruthy());
		fireEvent.click(okBtn());
		await waitFor(() => expect(triggerSystemConfig).toHaveBeenCalledTimes(1));
		const stageOrder = vi.mocked(stageSystemConfig).mock.invocationCallOrder[0];
		const triggerOrder = vi.mocked(triggerSystemConfig).mock.invocationCallOrder[0];
		expect(stageOrder).toBeLessThan(triggerOrder);
		expect(vi.mocked(stageSystemConfig).mock.calls[0]?.[0]).toEqual({ vars: { RELEASE: "r2", FEATURE_X: "off", meta: { notes: "b" } } });
		await waitFor(() => expect(screen.queryByText("1 项本地修改未暂存")).toBeNull());
	});
});

describe("危险段保存确认（§4.3 输入段名）", () => {
	it("输入段名不符 Then 确定钮禁用零 PUT、弹窗未关；输入正确 Then 解禁发 PUT", async () => {
		renderView();
		await waitFor(() => expect(screen.getByText("⚠ auth")).toBeTruthy());
		fireEvent.click(screen.getByText("⚠ auth"));
		await editTo("token_ttl", "2h", "4h");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.saveStage }));
		await waitFor(() => expect(modalTitle(zhCN.config.dangerStageTitle)).toBeTruthy());
		const dangerDesc = zhCN.config.dangerStageDesc.replace(/\{\{sections\}\}/g, "auth").replace(/\{\{section\}\}/g, "auth");
		expect(screen.getByText(dangerDesc).textContent).toContain("oj config export");
		fireEvent.change(screen.getByPlaceholderText(zhCN.config.dangerStagePlaceholder), { target: { value: "authx" } });
		expect((okBtn() as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(okBtn());
		expect(stageSystemConfig).not.toHaveBeenCalled();
		expect(modalTitle(zhCN.config.dangerStageTitle)).toBe(true);
		fireEvent.change(screen.getByPlaceholderText(zhCN.config.dangerStagePlaceholder), { target: { value: "auth" } });
		await waitFor(() => expect((okBtn() as HTMLButtonElement).disabled).toBe(false));
		fireEvent.click(okBtn());
		await waitFor(() => expect(stageSystemConfig).toHaveBeenCalledTimes(1));
		expect(vi.mocked(stageSystemConfig).mock.calls[0]?.[0]).toEqual({ auth: { token_ttl: "4h", jwt_secret: "******" } });
	});
});

describe("并发复核接线（§4.4 双侧：PUT 前 / reload 前）", () => {
	it("pUT 前重拉 GET mismatch Then 弹并发确认；取消 Then 不发 PUT", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValue({ ...BASE, generation: 4 });
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.saveStage }));
		await waitFor(() => expect(modalTitle(zhCN.config.mismatchTitle)).toBeTruthy());
		fireEvent.click(cancelBtn());
		expect(stageSystemConfig).not.toHaveBeenCalled();
	});

	it("reload 前重拉 GET mismatch Then 复核确认（OK）→ reload 确认含复核异常醒目提示；取消 Then 零写请求", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE, apply_status: "staged" })
			.mockResolvedValue({ ...BASE, apply_status: "staged", generation: 4 });
		renderView();
		await waitFor(() => expect(screen.getByText(zhCN.config.stagedBanner)).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.reload }));
		await waitFor(() => expect(modalTitle(zhCN.config.mismatchTitle)).toBeTruthy());
		fireEvent.click(okBtn());
		await waitFor(() => expect(modalTitle(zhCN.config.reloadTitle)).toBeTruthy());
		expect(screen.getByText(zhCN.config.mismatchBadge)).toBeTruthy();
		fireEvent.click(cancelBtn());
		expect(stageSystemConfig).not.toHaveBeenCalled();
		expect(triggerSystemConfig).not.toHaveBeenCalled();
	});
});

// i18next 插值后的实际文案（getByText 按渲染文本匹配，不能查 {{from}} 模板串）
function rollbackDescText(): string {
	return zhCN.config.rollbackDesc.replace(/\{\{from\}\}/g, "3").replace(/\{\{to\}\}/g, "4");
}

describe("rollback / revert 确认流（§4.3 文案要素）", () => {
	it("rollback Then 文案含 supervisor 与不可预览；取消不发；确认则调用", async () => {
		vi.mocked(fetchSystemConfig).mockResolvedValue({ ...BASE, apply_status: "staged" });
		renderView();
		await waitFor(() => expect(screen.getByText(zhCN.config.stagedBanner)).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.rollback }));
		await waitFor(() => expect(screen.getByText(rollbackDescText())).toBeTruthy());
		const desc = screen.getByText(rollbackDescText()).textContent ?? "";
		expect(desc).toContain("supervisor");
		expect(desc).toContain("gen 3");
		fireEvent.click(cancelBtn());
		expect(rollbackSystemConfig).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.rollback }));
		await waitFor(() => expect(screen.getAllByText(rollbackDescText()).length > 0).toBe(true));
		fireEvent.click(okBtn());
		await waitFor(() => expect(rollbackSystemConfig).toHaveBeenCalledTimes(1));
	});

	it("终审 F1：rollback 成功 Then 清本地草稿与暂存信念（草稿/黄条均消失）", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE, apply_status: "staged", pending: { vars: { RELEASE: "r9" } } })
			.mockResolvedValue({ ...BASE });
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.rollback }));
		await waitFor(() => expect(screen.getAllByText(rollbackDescText()).length > 0).toBe(true));
		fireEvent.click(okBtn());
		await waitFor(() => expect(rollbackSystemConfig).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(screen.queryByText("1 项本地修改未暂存")).toBeNull());
		await waitFor(() => expect(screen.queryByText(zhCN.config.stagedBanner)).toBeNull());
	});

	it("终审 F5：确认通过即 busy Then 三键禁用防重入；写返回后解禁", async () => {
		let releaseRevert!: () => void;
		vi.mocked(revertSystemConfig).mockImplementation(() => new Promise((resolve) => {
			releaseRevert = () => resolve(undefined);
		}));
		vi.mocked(fetchSystemConfig).mockResolvedValue({ ...BASE, apply_status: "staged", pending: { vars: { RELEASE: "r9" } } });
		await openVars();
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.revert }));
		await waitFor(() => expect(screen.getByText(zhCN.config.revertDesc)).toBeTruthy());
		fireEvent.click(okBtn());
		await waitFor(() => expect(revertSystemConfig).toHaveBeenCalledTimes(1));
		// revert 挂起期间：reload / revert / rollback 三键全部禁用（确认后到写返回前防连点重入）
		expect((screen.getByRole("button", { name: zhCN.config.reload }) as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole("button", { name: zhCN.config.revert }) as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole("button", { name: zhCN.config.rollback }) as HTMLButtonElement).disabled).toBe(true);
		act(() => releaseRevert());
		await waitFor(() => expect((screen.getByRole("button", { name: zhCN.config.revert }) as HTMLButtonElement).disabled).toBe(false));
		expect((screen.getByRole("button", { name: zhCN.config.reload }) as HTMLButtonElement).disabled).toBe(false);
		expect((screen.getByRole("button", { name: zhCN.config.rollback }) as HTMLButtonElement).disabled).toBe(false);
	});

	it("revert Then 文案含「本地编辑」；确认则调用并清空本地草稿", async () => {
		vi.mocked(fetchSystemConfig).mockResolvedValue({ ...BASE, apply_status: "staged" });
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.revert }));
		await waitFor(() => expect(screen.getByText(zhCN.config.revertDesc)).toBeTruthy());
		expect(screen.getByText(zhCN.config.revertDesc).textContent).toContain("本地编辑");
		fireEvent.click(okBtn());
		await waitFor(() => expect(revertSystemConfig).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(screen.queryByText("1 项本地修改未暂存")).toBeNull());
	});
});

describe("confirmRestore 快照恢复占位（T16 接数据）", () => {
	it("确认框含「整份回写」文案与快照元信息（动作者/时间/generation）", async () => {
		const { result } = renderHook(() => useConfigConfirms(), { wrapper: HookWrapper });
		let confirmed: boolean | undefined;
		act(() => {
			void result.current.confirmRestore({ operator: "alice", time: 1700604800000, generation: 7 }).then((v) => {
				confirmed = v;
			});
		});
		await waitFor(() => expect(modalTitle(zhCN.config.restoreTitle)).toBeTruthy());
		expect(screen.getByText(zhCN.config.restoreDesc)).toBeTruthy();
		// created_at 为 epoch 毫秒（T15/T16 契约）：格式化须为 2023 年而非 1970
		expect(screen.getByText(/alice/).textContent).toContain("7");
		expect(screen.getByText(/alice/).textContent).toContain(new Date(1700604800000).toLocaleString());
		fireEvent.click(cancelBtn());
		await waitFor(() => expect(confirmed).toBe(false));
	});

	it("终审 F3：确认框补脱敏提示行 Then 快照脱敏语义明示（恢复不回退已轮换密钥）", async () => {
		const { result } = renderHook(() => useConfigConfirms(), { wrapper: HookWrapper });
		act(() => {
			void result.current.confirmRestore({ operator: "alice", time: 1700604800000, generation: 7 });
		});
		await waitFor(() => expect(modalTitle(zhCN.config.restoreTitle)).toBeTruthy());
		expect(screen.getByText(zhCN.config.restoreMaskHint)).toBeTruthy();
	});
});
