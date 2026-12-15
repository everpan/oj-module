import type { SystemConfigData } from "@oj-module/runtime";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
// BDD：reload 收敛轮询 / 409 / restart_pending 持久化 / 外部代际变化草稿弹窗（T13，设计 §4.2/§4.4）。
//
// trigger 成功 → 轮询 GET 至 workers[].generation 全等目标代 → 黄条转绿 message；
// 单 worker 落后 → 保持「worker N 未跟上代」警示；超时（~15s）警示不自动清除。
// trigger 409（reload in progress）→ 头部「换代进行中」、不误报成功（全局 toast 已报勿双报）；
// 轮询期间 reload 按钮禁用。trigger 返回 restart_pending 段 → 头部「N 段待重启」徽标，
// 清除裁定 = 后续 fresh GET 发现 loaded_at 变化（进程重启证据；generation 进程内计数不可用）。
// 外部代际变化（复核/轮询 fresh GET 发现 gen 变化）且本地有草稿 → 弹「保留我的草稿/丢弃并刷新」，
// 只读门无草稿不触发。复核 GET 失败 → 页面轻提示（T12 移交①，silentError 不双报）。
import { App as AntdApp } from "antd";
import i18n from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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

const { fetchSystemConfig, stageSystemConfig, triggerSystemConfig, revertSystemConfig, rollbackSystemConfig, useUserStore } = await import("@oj-module/runtime");
const { default: ConfigView } = await import("../../web/system/pages/config/config-view");

// 与 config-confirm.test.tsx 同源 DOC/BASE（单 worker gen 3）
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
function gen4(extra: Partial<SystemConfigData> = {}): SystemConfigData {
	return {
		...BASE,
		apply_status: "idle",
		generation: 4,
		workers: [{ worker_index: 0, pid: 101, generation: 4 }],
		...extra,
	};
}
function laggingGen4(extra: Partial<SystemConfigData> = {}): SystemConfigData {
	return {
		...BASE,
		apply_status: "idle",
		generation: 4,
		workers: [{ worker_index: 0, pid: 101, generation: 3 }],
		...extra,
	};
}

let roles: string[] = ["superadmin"];

// 两个测试基建补丁（反常规：fake 计时器 × 测试库集成，非产品码问题）：
// 1. fake setTimeout 冻结 query-core 通知调度（scheduleFn 默认走 setTimeout，UI 永不更新）
//    → 同步调度，fake 计时器只服务于轮询 sleep；
// 2. RTL waitFor 检测 vitest fake timers（setTimeout.clock）后走 jest.advanceTimersByTime
//    分支，vitest 无 jest 全局 → promise 永不落定挂死 → 垫最小 jest 桥（vitest 官方配方）。
beforeAll(() => {
	notifyManager.setScheduler(cb => cb());
	(globalThis as Record<string, unknown>).jest = {
		advanceTimersByTime: vi.advanceTimersByTime.bind(vi),
		advanceTimersToNextTimer: vi.advanceTimersToNextTimer.bind(vi),
	};
});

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
	// 仅 fake setTimeout/clearTimeout：轮询 sleep 由 advance 驱动；waitFor/interval 走真实
	// 时间不挂起；Date.now 不 fake（收敛上限按轮数计，不依赖时钟）
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	roles = ["superadmin"];
	document.body.innerHTML = "";
	vi.mocked(fetchSystemConfig).mockResolvedValue({ ...BASE });
	vi.mocked(stageSystemConfig).mockResolvedValue({ staged: true, rolloutId: "ro-1" });
	vi.mocked(triggerSystemConfig).mockResolvedValue({ generation: 4, applied: ["vars"], restart_pending: [], kept_listener: [] });
	vi.mocked(revertSystemConfig).mockResolvedValue(undefined);
	vi.mocked(rollbackSystemConfig).mockResolvedValue({ rolled_back: true, generation: 4 });
	(useUserStore as unknown as import("vitest").Mock).mockImplementation((sel: (s: { roles: string[] }) => unknown) => sel({ roles }));
});

afterEach(() => {
	vi.useRealTimers();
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

// antd Button 双 CJK 字符间自动插空格（「确 定」）；happy-dom 弹窗残留可见 DOM（T12 坑③），
// 重开弹窗 portal 靠后 → 按角色可见性取最后一个匹配（getByRole 排除隐藏）
function lastBtn(re: RegExp) {
	const btns = screen.getAllByRole("button", { name: re });
	return btns[btns.length - 1];
}
const okBtn = () => lastBtn(/确\s*定/);
const modalTitle = (text: string) => screen.getAllByText(text).length > 0;
// antd Button loading 态的可访问名含 loading 图标标签（icon 在文字前）→ 按子串正则匹配
function reloadBtn(): HTMLButtonElement {
	return screen.getByRole("button", { name: /reload 生效/ }) as HTMLButtonElement;
}
// 轮询 sleep 推进：act 包裹保证状态提交
async function advance(ms: number): Promise<void> {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}
function interpolated(key: keyof typeof zhCN.config, params: Record<string, string>): string {
	return Object.entries(params).reduce((s, [k, v]) => s.replace(`{{${k}}}`, v), zhCN.config[key]);
}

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

// 脏路径 reload：编辑 RELEASE → 点 reload → 确认框 OK（stage-then-trigger 已发起）
async function reloadWithDirtyEdit() {
	await openVars();
	await editTo("RELEASE", "r1", "r2");
	fireEvent.click(screen.getByRole("button", { name: zhCN.config.reload }));
	await waitFor(() => expect(modalTitle(zhCN.config.reloadTitle)).toBeTruthy());
	fireEvent.click(okBtn());
}

describe("收敛轮询（§4.4：workers 全等目标代才转绿）", () => {
	it("r1 worker 落后 Then 换代进行中 + worker 警示 + reload 禁用；r2 全等 Then 黄条转绿 + message", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValueOnce(laggingGen4())
			.mockResolvedValue(gen4());
		await reloadWithDirtyEdit();
		// r1（落后）：换代进行中 tag + worker 警示 banner + 轮询期间 reload 禁用
		await waitFor(() => expect(screen.getByText(zhCN.config.reloadInProgressTag)).toBeTruthy());
		await waitFor(() => expect(screen.getByText(interpolated("workerLagBanner", { workers: "#0" }))).toBeTruthy());
		expect(reloadBtn().disabled).toBe(true);
		// r2（全等）：黄条转绿 + converged message + tag 消失 + 轮询结束（按钮退出 loading；
		// 收敛后 idle 且不脏按 §4.2 矩阵 reload 恢复禁用，此处只钉轮询态退出）
		await advance(1500);
		await waitFor(() => expect(screen.queryByText(zhCN.config.reloadInProgressTag)).toBeNull());
		expect(screen.queryByText(zhCN.config.stagedBanner)).toBeNull();
		expect(screen.queryByText(interpolated("workerLagBanner", { workers: "#0" }))).toBeNull();
		await waitFor(() => expect(screen.getByText(zhCN.config.reloadConverged)).toBeTruthy());
		expect(reloadBtn().className).not.toContain("ant-btn-loading");
	});

	it("超时（全部轮次落后）Then worker 警示保持不自动清除、换代进行中 tag 消失、黄条保持", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValue(laggingGen4());
		await reloadWithDirtyEdit();
		await waitFor(() => expect(screen.getByText(interpolated("workerLagBanner", { workers: "#0" }))).toBeTruthy());
		await advance(30000);
		await waitFor(() => expect(screen.queryByText(zhCN.config.reloadInProgressTag)).toBeNull());
		expect(screen.getByText(interpolated("workerLagBanner", { workers: "#0" }))).toBeTruthy();
		expect(screen.getByText(zhCN.config.stagedBanner)).toBeTruthy();
		expect(screen.queryByText(zhCN.config.reloadConverged)).toBeNull();
	});
	it("oj 0.2.2 worker 代际独立递增（顶层 4 / worker 5）Then 收敛转绿并记录 reload 审计", async () => {
		const { recordConfigAudit } = await import("@oj-module/runtime");
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValue(gen4({ loaded_at: undefined, workers: [{ worker_index: 0, pid: 50695, generation: 5 }] }));
		await reloadWithDirtyEdit();
		await waitFor(() => expect(screen.getByText(zhCN.config.reloadConverged)).toBeTruthy());
		expect(screen.queryByText(zhCN.config.reloadInProgressTag)).toBeNull();
		expect(screen.queryByText(interpolated("workerLagBanner", { workers: "#0" }))).toBeNull();
		expect(recordConfigAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "reload", generation: 4 }));
	});
});

describe("409 reload in progress（§4.2：头部「换代进行中」，不误报成功）", () => {
	it("trigger 409 Then 换代进行中 tag、无成功 message、reload 未禁用（可重试）、stage 已发出", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValue({ ...BASE });
		vi.mocked(triggerSystemConfig).mockRejectedValueOnce(Object.assign(new Error("reload in progress"), { response: { status: 409 } }));
		await reloadWithDirtyEdit();
		await waitFor(() => expect(screen.getByText(zhCN.config.reloadInProgressTag)).toBeTruthy());
		expect(screen.queryByText(zhCN.config.reloadTriggered)).toBeNull();
		expect(screen.queryByText(zhCN.config.reloadConverged)).toBeNull();
		expect((screen.getByRole("button", { name: zhCN.config.reload }) as HTMLButtonElement).disabled).toBe(false);
		expect(stageSystemConfig).toHaveBeenCalledTimes(1);
	});
});

describe("restart_pending 会话内持久化（§4.4：loaded_at 变化 = 进程重启证据）", () => {
	it("trigger 返回段 Then 头部「N 段待重启」徽标；后续 GET loaded_at 不变 Then 徽标保持", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValue(gen4());
		vi.mocked(triggerSystemConfig).mockResolvedValue({ generation: 4, applied: ["db"], restart_pending: ["db", "server"], kept_listener: [] });
		await reloadWithDirtyEdit();
		await waitFor(() => expect(screen.getByText(interpolated("restartPendingBadge", { n: "2" }))).toBeTruthy());
		// 收敛完成（换代进行中 tag 消失 = 全等）且 loaded_at 未变 → 徽标保持
		await waitFor(() => expect(screen.queryByText(zhCN.config.reloadInProgressTag)).toBeNull());
		expect(screen.getByText(interpolated("restartPendingBadge", { n: "2" }))).toBeTruthy();
	});

	it("后续 fresh GET（保存暂存复核）发现 loaded_at 变化 Then 徽标清除", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValueOnce(gen4())
			.mockResolvedValue(gen4({ loaded_at: 1700604900 }));
		vi.mocked(triggerSystemConfig).mockResolvedValue({ generation: 4, applied: ["db"], restart_pending: ["db"], kept_listener: [] });
		await reloadWithDirtyEdit();
		await waitFor(() => expect(screen.getByText(interpolated("restartPendingBadge", { n: "1" }))).toBeTruthy());
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.saveStage }));
		// 复核 GET（loaded_at 变化）无 mismatch → PUT 放行 + 徽标清除
		await waitFor(() => expect(stageSystemConfig).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(screen.queryByText(interpolated("restartPendingBadge", { n: "1" }))).toBeNull());
	});

	it("loaded_at 缺位（0.2.2 DSN）时以 worker pid 变化为重启证据清除徽标", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE, loaded_at: undefined })
			.mockResolvedValueOnce({ ...BASE, loaded_at: undefined })
			.mockResolvedValueOnce(gen4({ loaded_at: undefined }))
			.mockResolvedValue(gen4({ loaded_at: undefined, workers: [{ worker_index: 0, pid: 50622, generation: 5 }] }));
		vi.mocked(triggerSystemConfig).mockResolvedValue({ generation: 4, applied: [], restart_pending: ["vars"], kept_listener: [] });
		await reloadWithDirtyEdit();
		await waitFor(() => expect(screen.getByText(interpolated("restartPendingBadge", { n: "1" }))).toBeTruthy());
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.saveStage }));
		await waitFor(() => expect(stageSystemConfig).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(screen.queryByText(interpolated("restartPendingBadge", { n: "1" }))).toBeNull());
	});
});

describe("外部代际变化草稿弹窗（§4.4：保留/丢弃，不静默清空；只读门无草稿不触发）", () => {
	it("保存暂存复核 gen 变化 + 本地草稿：mismatch 门后弹草稿窗 → 保留我的草稿 Then PUT 照发（草稿内容进 patch）", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValue({ ...BASE, generation: 4 });
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.saveStage }));
		await waitFor(() => expect(modalTitle(zhCN.config.mismatchTitle)).toBeTruthy());
		fireEvent.click(okBtn());
		await waitFor(() => expect(modalTitle(zhCN.config.externalGenTitle)).toBeTruthy());
		fireEvent.click(lastBtn(new RegExp(zhCN.config.externalGenKeep.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))));
		await waitFor(() => expect(stageSystemConfig).toHaveBeenCalledTimes(1));
		// 保留分支：保存以用户草稿整段下发（未被丢弃清空）
		expect(vi.mocked(stageSystemConfig).mock.calls[0]?.[0]).toEqual({ vars: { RELEASE: "r2", FEATURE_X: "off", meta: { notes: "b" } } });
	});

	it("保存暂存复核 gen 变化 + 本地草稿：丢弃并刷新 Then 零 PUT、草稿清空、页面刷新到 gen 4", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValue({ ...BASE, generation: 4 });
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.saveStage }));
		await waitFor(() => expect(modalTitle(zhCN.config.mismatchTitle)).toBeTruthy());
		fireEvent.click(okBtn());
		await waitFor(() => expect(modalTitle(zhCN.config.externalGenTitle)).toBeTruthy());
		fireEvent.click(lastBtn(new RegExp(zhCN.config.externalGenDiscard.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))));
		await waitFor(() => expect(screen.queryByText("1 项本地修改未暂存")).toBeNull());
		expect(stageSystemConfig).not.toHaveBeenCalled();
		await waitFor(() => expect(screen.getByText("gen 4")).toBeTruthy());
	});

	it("t13 移交钉：丢弃并刷新后重算暂存信念 Then 他人暂存被撤后黄条不残留", async () => {
		// 场景：本页 stage 成功（hint=true）→ 外部管理员在其上又暂存（refetch 回 gen4 staged，
		// hint 恒等保持 true）→ 用户再编辑走复核，外部代际又变（gen5 idle，他人已撤销）→
		// 丢弃并刷新 → stagedHint 须重算为 false（否则黄条常驻）。
		// GET 序全 resolve（mock 拒绝 × fake 计时器有非确定时序，见修复轮记录）：
		// 初次 / stage1 复核（无 mismatch）/ stage1 后重 GET / stage2 复核 / discard 后刷新 / 后续
		// mockReset：beforeEach 仅 clearAllMocks，不清 once 队列——前面用例的 once 链会
		// 残留串味（反常规：vitest mock 语义），本用例重置后按上序精确排链
		vi.mocked(fetchSystemConfig).mockReset().mockResolvedValueOnce({ ...BASE }).mockResolvedValueOnce({ ...BASE }).mockResolvedValueOnce({ ...BASE, generation: 4, apply_status: "staged", workers: [{ worker_index: 0, pid: 202, generation: 4 }] }).mockResolvedValue({ ...BASE, generation: 5 });
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.saveStage }));
		// stage1 成功 → 他人代际 staged：黄条保持（此时 hint=true 且缓存 staged 双真源一致）
		await waitFor(() => expect(screen.getByText(zhCN.config.stagedBanner)).toBeTruthy());
		// 再次编辑 → 走 reload 复核（reload 按钮不受 staging loading 门控）发现外部代际
		// （gen5 idle，他人已撤销）→ 丢弃并刷新 → 暂存信念须重算撤黄条
		await editTo("RELEASE", "r1", "r3");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.reload }));
		await waitFor(() => expect(modalTitle(zhCN.config.mismatchTitle)).toBeTruthy());
		fireEvent.click(okBtn());
		await waitFor(() => expect(modalTitle(zhCN.config.externalGenTitle)).toBeTruthy());
		fireEvent.click(lastBtn(new RegExp(zhCN.config.externalGenDiscard.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))));
		await waitFor(() => expect(screen.queryByText("1 项本地修改未暂存")).toBeNull());
		// 服务端 fresh = idle：若无重算，stagedHint=true 残留会让黄条常驻
		await waitFor(() => expect(screen.queryByText(zhCN.config.stagedBanner)).toBeNull());
		expect(screen.getByText("gen 5")).toBeTruthy();
	});

	it("reload 复核 gen 变化 + 本地草稿：丢弃并刷新 Then reload 中止（零写请求）、草稿清空", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValue({ ...BASE, generation: 4 });
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.reload }));
		await waitFor(() => expect(modalTitle(zhCN.config.mismatchTitle)).toBeTruthy());
		fireEvent.click(okBtn());
		await waitFor(() => expect(modalTitle(zhCN.config.externalGenTitle)).toBeTruthy());
		fireEvent.click(lastBtn(new RegExp(zhCN.config.externalGenDiscard.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))));
		await waitFor(() => expect(screen.queryByText("1 项本地修改未暂存")).toBeNull());
		expect(stageSystemConfig).not.toHaveBeenCalled();
		expect(triggerSystemConfig).not.toHaveBeenCalled();
	});

	it("轮询发现非预期代际（gen 5 ≠ 目标 gen 4）且轮询期间本地有草稿 Then 弹草稿窗；保留 Then 继续收敛", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE, apply_status: "staged" })
			.mockResolvedValueOnce({ ...BASE, apply_status: "staged" })
			.mockResolvedValueOnce({ ...BASE, apply_status: "idle", generation: 5, workers: [{ worker_index: 0, pid: 101, generation: 3 }] })
			.mockResolvedValueOnce({ ...BASE, apply_status: "idle", generation: 5, workers: [{ worker_index: 0, pid: 101, generation: 3 }] })
			.mockResolvedValue(gen4());
		vi.mocked(triggerSystemConfig).mockResolvedValue({ generation: 4, applied: ["vars"], restart_pending: [], kept_listener: [] });
		renderView();
		await waitFor(() => expect(screen.getByText(zhCN.config.stagedBanner)).toBeTruthy());
		// 进入 vars 段（轮询期间在该段编辑草稿）
		fireEvent.click(screen.getByRole("menuitem", { name: /^vars/ }));
		await waitFor(() => expect(screen.getByTestId("config-leaf-RELEASE")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.reload }));
		await waitFor(() => expect(modalTitle(zhCN.config.reloadTitle)).toBeTruthy());
		fireEvent.click(okBtn());
		// r1：gen 5 落后且无草稿 → 仅警示不弹窗
		await waitFor(() => expect(screen.getByText(interpolated("workerLagBanner", { workers: "#0" }))).toBeTruthy());
		// 轮询 sleep 期间用户编辑 → r2 检出非预期代际 + 草稿 → 弹窗
		await editTo("RELEASE", "r1", "r2");
		await advance(1500);
		await waitFor(() => expect(modalTitle(zhCN.config.externalGenTitle)).toBeTruthy());
		fireEvent.click(lastBtn(new RegExp(zhCN.config.externalGenKeep.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))));
		// 保留草稿 → 轮询继续 → r3 收敛（纯 trigger 路径，无 stage）
		await advance(1500);
		await waitFor(() => expect(screen.queryByText(zhCN.config.reloadInProgressTag)).toBeNull());
		expect(stageSystemConfig).not.toHaveBeenCalled();
		expect(screen.getByTestId("config-leaf-RELEASE").textContent).toContain(zhCN.config.modified);
	});
});

describe("终审 F5：收敛兜底（workers 缺位 / 超时无数据）", () => {
	it("workers 空数组且顶层代际达标 Then 判收敛（黄条转绿 + converged message）", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValue({ ...gen4(), workers: [] });
		await reloadWithDirtyEdit();
		await waitFor(() => expect(screen.getByText(zhCN.config.reloadConverged)).toBeTruthy());
		expect(screen.queryByText(zhCN.config.reloadInProgressTag)).toBeNull();
	});

	it("workers 空数组但顶层代际未达标（陈旧缓存防误判）Then 不误报收敛", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValue({ ...BASE, workers: [] }); // gen 3 < 目标 4：陈旧缓存不判收敛
		await reloadWithDirtyEdit();
		await advance(30000);
		await waitFor(() => expect(screen.getByText(zhCN.config.reloadInProgressTag)).toBeTruthy());
		expect(screen.queryByText(zhCN.config.reloadConverged)).toBeNull();
	});

	it("超时且轮询全程无有效 ok 数据 Then convergeTimeout 警示、不置常驻换代进行中 tag", async () => {
		// 轮询 GET 解析出 yaml 态（dsn_mode false）→ st.kind 非 ok：全程拿不到有效收敛数据
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValueOnce({ ...BASE })
			.mockResolvedValue({ ...BASE, dsn_mode: false });
		await reloadWithDirtyEdit();
		await advance(30000);
		await waitFor(() => expect(screen.getByText(zhCN.config.convergeTimeout)).toBeTruthy());
		expect(screen.queryByText(zhCN.config.reloadInProgressTag)).toBeNull();
		expect(screen.queryByText(zhCN.config.reloadConverged)).toBeNull();
	});
});

describe("终审 Minor #1：审计快照 DSN 明文全行覆盖", () => {
	it("reload 审计快照 Then db.default 凭据 DSN 脱敏不落明文", async () => {
		const { recordConfigAudit } = await import("@oj-module/runtime");
		// BASE.doc.db.default = postgres://user:pass@…（upstream GET 不脱敏）→ 快照行落审计前须打码
		vi.mocked(fetchSystemConfig).mockReset().mockResolvedValueOnce({ ...BASE }).mockResolvedValueOnce({ ...BASE }).mockResolvedValue(gen4());
		await reloadWithDirtyEdit();
		await waitFor(() => expect(recordConfigAudit).toHaveBeenCalledTimes(1));
		const reloadEntry = vi.mocked(recordConfigAudit).mock.calls[0]?.[0] as { docSnapshot: Record<string, Record<string, unknown>> };
		expect(reloadEntry.docSnapshot.db.default).toBe("******");
		expect(JSON.stringify(reloadEntry)).not.toContain("user:pass");
	});

	it("revert 审计快照 Then db.default 凭据 DSN 脱敏不落明文", async () => {
		const { recordConfigAudit } = await import("@oj-module/runtime");
		vi.mocked(fetchSystemConfig).mockReset().mockResolvedValue({ ...BASE, apply_status: "staged", pending: { vars: { RELEASE: "r9" } } });
		await openVars();
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.revert }));
		await waitFor(() => expect(modalTitle(zhCN.config.revertTitle)).toBeTruthy());
		fireEvent.click(okBtn());
		await waitFor(() => expect(recordConfigAudit).toHaveBeenCalledTimes(1));
		const revertEntry = vi.mocked(recordConfigAudit).mock.calls[0]?.[0] as { docSnapshot: Record<string, Record<string, unknown>> };
		expect(revertEntry.docSnapshot.db.default).toBe("******");
		expect(JSON.stringify(revertEntry)).not.toContain("user:pass");
	});
});

describe("终审 F4：暂存黄条展开 pending 明细", () => {
	it("given pending 非空 Then 展开入口可见，点开出现 段.键 = 展示值（凭据打码），再点收起消失", async () => {
		vi.mocked(fetchSystemConfig).mockResolvedValue({
			...BASE,
			apply_status: "staged",
			pending: { vars: { DRILL_PROBE: "v1", SECRET_KEY: "******" } },
		});
		renderView();
		await waitFor(() => expect(screen.getByText(zhCN.config.stagedBanner)).toBeTruthy());
		expect(screen.queryByText("vars.DRILL_PROBE = v1")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.stagedDetailToggle }));
		expect(screen.getByText("vars.DRILL_PROBE = v1")).toBeTruthy();
		expect(screen.getByText("vars.SECRET_KEY = ******")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.stagedDetailCollapse }));
		expect(screen.queryByText("vars.DRILL_PROBE = v1")).toBeNull();
	});

	it("given 无 pending 叶子 Then 不显示展开入口", async () => {
		vi.mocked(fetchSystemConfig).mockResolvedValue({ ...BASE, apply_status: "staged" });
		renderView();
		await waitFor(() => expect(screen.getByText(zhCN.config.stagedBanner)).toBeTruthy());
		expect(screen.queryByRole("button", { name: zhCN.config.stagedDetailToggle })).toBeNull();
	});
});

describe("终审 F2：暂存未确认即中止（staged=false 防假成功）", () => {
	it("reload 自动暂存返回 staged=false Then 中止（零 trigger/零审计）、草稿保留、黄条不亮、stageFailed 提示", async () => {
		const { recordConfigAudit } = await import("@oj-module/runtime");
		vi.mocked(stageSystemConfig).mockResolvedValue({ staged: false });
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.reload }));
		await waitFor(() => expect(modalTitle(zhCN.config.reloadTitle)).toBeTruthy());
		fireEvent.click(okBtn());
		await waitFor(() => expect(screen.getByText(zhCN.config.stageFailed)).toBeTruthy());
		expect(triggerSystemConfig).not.toHaveBeenCalled();
		expect(recordConfigAudit).not.toHaveBeenCalled();
		expect(screen.getByTestId("config-leaf-RELEASE").textContent).toContain(zhCN.config.modified);
		expect(screen.queryByText(zhCN.config.stagedBanner)).toBeNull();
	});
});

describe("移交①复核 GET 失败轻提示（T12）", () => {
	it("reload 复核 GET 失败 Then 页面 message.warning 轻提示 + 零写请求", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce({ ...BASE })
			.mockRejectedValue(new Error("network down"));
		await openVars();
		await editTo("RELEASE", "r1", "r2");
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.reload }));
		await waitFor(() => expect(screen.getByText(zhCN.config.reloadPrecheckFailed)).toBeTruthy());
		expect(stageSystemConfig).not.toHaveBeenCalled();
		expect(triggerSystemConfig).not.toHaveBeenCalled();
	});
});
