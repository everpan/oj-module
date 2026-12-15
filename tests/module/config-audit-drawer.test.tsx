import type { ConfigAuditRow, ServerConfigAuditRow, SystemConfigData } from "@oj-module/runtime";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
// BDD：配置审计抽屉 + 快照恢复 + 写动作留痕（T16，设计 §6 / 计划 Task 16）。
//
// 流水渲染（username/动作/毫秒时间/gen/patch_keys/sha 前后 + §6.4 页面侧留痕提示）；
// 「恢复此版本」→ confirmRestore → precheckWrite → rewriteSystemConfigDoc(doc_snapshot)
// → 清草稿 + invalidate + 记录 restore 行 + 抽屉刷新；stage/reload/revert/rollback 成功后
// 各 recordConfigAudit 一次；审计 404 静默吞错不拖垮已成功的写动作。
// 双模式（UP-2）：打开先探测 fetchServerConfigAudit——非 null 服务端流水渲染，null 静默
// 回退页面侧留痕（现状零变化）。
import { App as AntdApp } from "antd";
import i18n from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import enUS from "../../web/system/locales/en-US.json";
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
		rewriteSystemConfigDoc: vi.fn(),
		fetchConfigAuditList: vi.fn(),
		recordConfigAudit: vi.fn(),
		fetchServerConfigAudit: vi.fn(),
	};
});

const {
	fetchSystemConfig,
	stageSystemConfig,
	triggerSystemConfig,
	revertSystemConfig,
	rollbackSystemConfig,
	rewriteSystemConfigDoc,
	fetchConfigAuditList,
	recordConfigAudit,
	fetchServerConfigAudit,
	useUserStore,
} = await import("@oj-module/runtime");
const { default: ConfigView } = await import("../../web/system/pages/config/config-view");

const DOC = {
	server: { port: 9781, host: "0.0.0.0" },
	vars: { RELEASE: "r1", FEATURE_X: "off" },
	auth: { jwt_secret: "******", token_ttl: "2h" },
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
const SNAPSHOT_DOC = { ...DOC, vars: { RELEASE: "r0", FEATURE_X: "off" } };
const ROWS: ConfigAuditRow[] = [
	{
		id: 2,
		username: "alice",
		action: "stage",
		generation: 3,
		sha256_before: "abc123",
		sha256_after: "",
		patch_keys: ["vars.RELEASE"],
		doc_snapshot: { ...DOC, vars: { RELEASE: "r2", FEATURE_X: "off" } },
		created_at: 1700604800000,
	},
	{
		id: 1,
		username: "bob",
		action: "rollback",
		generation: 2,
		sha256_before: "",
		sha256_after: "def456",
		patch_keys: [],
		doc_snapshot: SNAPSHOT_DOC,
		created_at: 1700604700000,
	},
];

beforeAll(() => {
	// RTL waitFor 检测 vitest fake timers 后走 jest.advanceTimersByTime 分支（同 config-reload.test.tsx）
	(globalThis as Record<string, unknown>).jest = {
		advanceTimersByTime: vi.advanceTimersByTime.bind(vi),
		advanceTimersToNextTimer: vi.advanceTimersToNextTimer.bind(vi),
	};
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
	document.body.innerHTML = "";
	useUserStore.setState({ roles: ["superadmin"] } as never);
	vi.mocked(fetchSystemConfig).mockResolvedValue(structuredClone(BASE));
	vi.mocked(stageSystemConfig).mockResolvedValue({ staged: true, rolloutId: "ro-1" });
	vi.mocked(triggerSystemConfig).mockResolvedValue({ generation: 4, applied: ["vars"], restart_pending: [], kept_listener: [] });
	vi.mocked(revertSystemConfig).mockResolvedValue({ reverted: true });
	vi.mocked(rollbackSystemConfig).mockResolvedValue({ rolled_back: true, generation: 4 });
	vi.mocked(rewriteSystemConfigDoc).mockResolvedValue({ unchanged: false, generation: 4 });
	vi.mocked(fetchConfigAuditList).mockResolvedValue({ rows: structuredClone(ROWS), total: ROWS.length });
	vi.mocked(recordConfigAudit).mockResolvedValue({ ok: true });
	// 缺省探测为 null（老站点）：绝大多数既有用例跑页面侧回退模式
	vi.mocked(fetchServerConfigAudit).mockResolvedValue(null);
});

afterEach(() => {
	cleanup();
});

function renderView() {
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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

// happy-dom 弹窗残留可见 DOM（T12 坑③）：后开 portal 靠后 → 取最后一个匹配
function lastBtn(re: RegExp): HTMLElement {
	const btns = screen.getAllByRole("button", { name: re });
	return btns[btns.length - 1];
}
const okBtn = () => lastBtn(/确\s*定/);

async function openDrawer(server = false) {
	fireEvent.click(await screen.findByRole("button", { name: new RegExp(zhCN.config.auditButton) }));
	await waitFor(() => expect(screen.getByText(server ? zhCN.config.serverAuditSource : zhCN.config.auditLimitNotice)).toBeTruthy());
}

// 终审 F3：审计快照脱敏——基线打码键（****** / 凭据 DSN）与密钥名键落快照前替换为 ******，
// 普通键（如 vars.DRILL_PROBE）保留明文；恢复确认框补「恢复不回退已轮换密钥」提示
describe("终审 F3：审计快照脱敏", () => {
	it("maskAuditSnapshot Then 基线打码/凭据 DSN/密钥名 → ******；普通键明文；不突变入参", async () => {
		const { maskAuditSnapshot } = await import("../../web/system/pages/config/audit-snapshot");
		const base = {
			auth: { jwt_secret: "******", token_ttl: "2h" },
			db: { default: "postgres://u:p@h:5432/d" },
			vars: { DRILL_PROBE: "v1" },
		};
		const next = {
			auth: { jwt_secret: "new-plain-secret", token_ttl: "4h" },
			db: { default: "mysql://u2:p2@h2:3306/d2" },
			vars: { DRILL_PROBE: "v2" },
			extra: { api_key: "ak-1", note: "" },
		};
		expect(maskAuditSnapshot(base, next)).toEqual({
			auth: { jwt_secret: "******", token_ttl: "4h" },
			db: { default: "******" },
			vars: { DRILL_PROBE: "v2" },
			extra: { api_key: "******", note: "" },
		});
		// 不突变入参：明文仍在调用方对象里（审计外的 patch 不得被改写）
		expect(next.auth.jwt_secret).toBe("new-plain-secret");
	});

	it("编辑 jwt_secret 暂存 Then 审计快照脱敏（不含明文）；vars 普通键保留明文", async () => {
		renderView();
		await waitFor(() => expect(screen.getByRole("menuitem", { name: /^vars/ })).toBeTruthy());
		fireEvent.click(screen.getByRole("menuitem", { name: /^vars/ }));
		fireEvent.change(await screen.findByDisplayValue("r1"), { target: { value: "r2" } });
		// auth 段：masked 行整值替换（focus 全选打码形态）
		fireEvent.click(screen.getByText("⚠ auth"));
		fireEvent.change(await screen.findByDisplayValue("******"), { target: { value: "new-plain-secret" } });
		await waitFor(() => expect(screen.getByText("2 项本地修改未暂存")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: new RegExp(zhCN.config.saveStage) }));
		// 危险段确认：输入段名 auth 放行
		await waitFor(() => expect(screen.getByPlaceholderText(zhCN.config.dangerStagePlaceholder)).toBeTruthy());
		fireEvent.change(screen.getByPlaceholderText(zhCN.config.dangerStagePlaceholder), { target: { value: "auth" } });
		fireEvent.click(okBtn());
		await waitFor(() => expect(recordConfigAudit).toHaveBeenCalledTimes(1));
		const entry = vi.mocked(recordConfigAudit).mock.calls[0]?.[0] as { docSnapshot: Record<string, Record<string, unknown>> };
		expect(entry.docSnapshot.auth.jwt_secret).toBe("******");
		expect(JSON.stringify(entry.docSnapshot)).not.toContain("new-plain-secret");
		expect(entry.docSnapshot.vars.RELEASE).toBe("r2");
		expect(JSON.stringify(entry.docSnapshot)).toContain("\"r2\"");
	});
});

describe("审计与快照抽屉（T16）", () => {
	it("只读门：非 superadmin 不渲染「审计与快照」入口", async () => {
		useUserStore.setState({ roles: ["admin"] } as never);
		renderView();
		await waitFor(() => expect(screen.getByText(zhCN.config.readonlyNotice)).toBeTruthy());
		expect(screen.queryByRole("button", { name: new RegExp(zhCN.config.auditButton) })).toBeNull();
	});

	it("渲染流水：username/动作/毫秒时间/gen/键集/sha 前后（空为 —）+ §6.4 限制 Alert", async () => {
		renderView();
		await openDrawer();
		expect(await screen.findByText("alice")).toBeTruthy();
		expect(screen.getByText("bob")).toBeTruthy();
		expect(screen.getByText(new Date(1700604800000).toLocaleString())).toBeTruthy();
		expect(screen.getByText("vars.RELEASE")).toBeTruthy();
		expect(screen.getByText("abc123 → —")).toBeTruthy();
		expect(screen.getByText("— → def456")).toBeTruthy();
		expect(fetchConfigAuditList).toHaveBeenCalledWith(1, 20);
	});

	it("快照恢复：确认框（毫秒时间）→ 整份回写 doc_snapshot → 清草稿 + invalidate → 记录 restore → 抽屉新增 restore 行", async () => {
		let auditSeq = [...ROWS];
		vi.mocked(fetchConfigAuditList).mockImplementation(async () => ({ rows: structuredClone(auditSeq), total: auditSeq.length }));
		vi.mocked(recordConfigAudit).mockImplementation(async (entry) => {
			auditSeq = [{ ...ROWS[0], ...entry, id: 3, username: "admin", created_at: Date.now(), sha256_before: entry.sha256Before ?? "", sha256_after: entry.sha256After ?? "", patch_keys: entry.patchKeys ?? [], doc_snapshot: entry.docSnapshot }, ...auditSeq];
			return { ok: true };
		});
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce(structuredClone(BASE)) // 首屏
			.mockResolvedValueOnce(structuredClone(BASE)) // precheckWrite
			.mockResolvedValue({ ...structuredClone(BASE), generation: 4, sha256: "restored-sha", doc: structuredClone(SNAPSHOT_DOC) });

		renderView();
		// 制造本地脏态，验证恢复成功后草稿被清空
		await waitFor(() => expect(screen.getByRole("menuitem", { name: /^vars/ })).toBeTruthy());
		fireEvent.click(screen.getByRole("menuitem", { name: /^vars/ }));
		fireEvent.change(await screen.findByDisplayValue("r1"), { target: { value: "dirty-draft" } });
		await waitFor(() => expect(screen.getByText("1 项本地修改未暂存")).toBeTruthy());

		await openDrawer();
		const restoreBtns = await screen.findAllByRole("button", { name: new RegExp(zhCN.config.restoreSnapshot) });
		fireEvent.click(restoreBtns[1]);
		await waitFor(() => expect(screen.getAllByText(zhCN.config.restoreTitle).length).toBeGreaterThan(0));
		expect(screen.getAllByText(/bob/).some(el => el.textContent?.includes("gen") || el.textContent?.includes("2"))).toBe(true);
		fireEvent.click(okBtn());

		await waitFor(() => expect(rewriteSystemConfigDoc).toHaveBeenCalledWith(SNAPSHOT_DOC));
		await waitFor(() => expect(recordConfigAudit).toHaveBeenCalledTimes(1));
		expect(recordConfigAudit).toHaveBeenCalledWith(expect.objectContaining({
			action: "restore",
			generation: 4,
			sha256Before: "abc123",
			sha256After: "restored-sha",
			patchKeys: [],
		}));
		// 抽屉内刷新出 restore 行 + 本地草稿清空
		await waitFor(() => expect(screen.getByText("restore", { selector: ".ant-tag" })).toBeTruthy());
		expect(screen.queryByText("1 项本地修改未暂存")).toBeNull();
	});

	it("快照恢复并发把关：代际变化时弹复核确认，取消则零 PUT 且抽屉保持打开", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce(structuredClone(BASE))
			.mockResolvedValue({ ...structuredClone(BASE), generation: 9 });
		renderView();
		await openDrawer();
		const restoreBtns = await screen.findAllByRole("button", { name: new RegExp(zhCN.config.restoreSnapshot) });
		fireEvent.click(restoreBtns[0]);
		await waitFor(() => expect(screen.getAllByText(zhCN.config.restoreTitle).length).toBeGreaterThan(0));
		fireEvent.click(okBtn());
		await waitFor(() => expect(screen.getAllByText(zhCN.config.mismatchTitle).length).toBeGreaterThan(0));
		fireEvent.click(lastBtn(/取\s*消/));
		await waitFor(() => expect(screen.getByText("alice")).toBeTruthy());
		expect(rewriteSystemConfigDoc).not.toHaveBeenCalled();
		expect(recordConfigAudit).not.toHaveBeenCalled();
	});

	it("老站点审计 404：抽屉内联错误态，不抛未处理异常", async () => {
		vi.mocked(fetchConfigAuditList).mockRejectedValue(Object.assign(new Error("404"), { response: { status: 404 } }));
		renderView();
		await openDrawer();
		await waitFor(() => expect(screen.getByText(zhCN.config.auditLoadFailed)).toBeTruthy());
	});
});

describe("写动作留痕（各成功动作恰好 record 一次）", () => {
	it("stage：记录 action=stage / shaBefore / patchKeys=[vars.RELEASE] / 目标 doc 快照", async () => {
		renderView();
		await waitFor(() => expect(screen.getByRole("menuitem", { name: /^vars/ })).toBeTruthy());
		fireEvent.click(screen.getByRole("menuitem", { name: /^vars/ }));
		fireEvent.change(await screen.findByDisplayValue("r1"), { target: { value: "r2" } });
		await waitFor(() => expect(screen.getByText("1 项本地修改未暂存")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: new RegExp(zhCN.config.saveStage) }));
		await waitFor(() => expect(recordConfigAudit).toHaveBeenCalledTimes(1));
		expect(recordConfigAudit).toHaveBeenCalledWith({
			action: "stage",
			generation: 3,
			sha256Before: "abc123",
			sha256After: "abc123",
			patchKeys: ["vars.RELEASE"],
			docSnapshot: { ...DOC, vars: { RELEASE: "r2", FEATURE_X: "off" } },
		});
	});

	it("终审 F2：stage 返回 staged=false Then 草稿保留、黄条不亮、零审计、stageFailed 提示", async () => {
		vi.mocked(stageSystemConfig).mockResolvedValue({ staged: false });
		renderView();
		await waitFor(() => expect(screen.getByRole("menuitem", { name: /^vars/ })).toBeTruthy());
		fireEvent.click(screen.getByRole("menuitem", { name: /^vars/ }));
		fireEvent.change(await screen.findByDisplayValue("r1"), { target: { value: "r2" } });
		await waitFor(() => expect(screen.getByText("1 项本地修改未暂存")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: new RegExp(zhCN.config.saveStage) }));
		await waitFor(() => expect(screen.getByText(zhCN.config.stageFailed)).toBeTruthy());
		expect(screen.queryByText("有已暂存未生效的修改")).toBeNull();
		expect(screen.getByText("1 项本地修改未暂存")).toBeTruthy();
		expect(recordConfigAudit).not.toHaveBeenCalled();
	});

	it("stage 时审计 POST 404：吞错不影响暂存成功与清草稿", async () => {
		let staged = false;
		vi.mocked(fetchSystemConfig).mockImplementation(async () => ({ ...structuredClone(BASE), apply_status: staged ? "staged" : "idle" }));
		vi.mocked(stageSystemConfig).mockImplementation(async () => {
			staged = true;
			return { staged: true, rolloutId: "ro-1" };
		});
		vi.mocked(recordConfigAudit).mockRejectedValue(Object.assign(new Error("404"), { response: { status: 404 } }));
		renderView();
		await waitFor(() => expect(screen.getByRole("menuitem", { name: /^vars/ })).toBeTruthy());
		fireEvent.click(screen.getByRole("menuitem", { name: /^vars/ }));
		fireEvent.change(await screen.findByDisplayValue("r1"), { target: { value: "r2" } });
		await waitFor(() => expect(screen.getByText("1 项本地修改未暂存")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: new RegExp(zhCN.config.saveStage) }));
		await waitFor(() => expect(screen.getByText("有已暂存未生效的修改")).toBeTruthy());
		expect(screen.queryByText("1 项本地修改未暂存")).toBeNull();
		expect(recordConfigAudit).toHaveBeenCalledTimes(1);
	});

	it("reload：确认后记录 action=reload（收敛后新代际与 sha）", async () => {
		let triggered = false;
		vi.mocked(fetchSystemConfig).mockImplementation(async () => ({
			...structuredClone(BASE),
			apply_status: triggered ? "idle" : "staged",
			pending: triggered ? {} : { vars: { RELEASE: "r2", FEATURE_X: "off" } },
			generation: triggered ? 4 : 3,
			sha256: triggered ? "after-reload" : "abc123",
			workers: [{ worker_index: 0, pid: 101, generation: triggered ? 4 : 3 }],
		}));
		vi.mocked(triggerSystemConfig).mockImplementation(async () => {
			triggered = true;
			return { generation: 4, applied: ["vars"], restart_pending: [], kept_listener: [] };
		});
		renderView();
		await waitFor(() => expect(screen.getByRole("button", { name: /reload 生效/ })).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: /reload 生效/ }));
		await waitFor(() => expect(screen.getAllByText(zhCN.config.reloadTitle).length).toBeGreaterThan(0));
		fireEvent.click(okBtn());
		await waitFor(() => expect(recordConfigAudit).toHaveBeenCalledTimes(1));
		expect(recordConfigAudit).toHaveBeenCalledWith(expect.objectContaining({
			action: "reload",
			generation: 4,
			sha256Before: "abc123",
			sha256After: "after-reload",
			patchKeys: ["vars.RELEASE"],
		}));
	});

	it("revert / rollback：分别记录 action=revert / rollback，patchKeys=[]", async () => {
		const staged: SystemConfigData = { ...structuredClone(BASE), apply_status: "staged", pending: { vars: { RELEASE: "r2", FEATURE_X: "off" } } };
		vi.mocked(fetchSystemConfig).mockResolvedValue(staged);
		const { unmount } = renderView();
		await waitFor(() => expect(screen.getByRole("button", { name: new RegExp(zhCN.config.revert) })).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: new RegExp(zhCN.config.revert) }));
		await waitFor(() => expect(screen.getAllByText(zhCN.config.revertTitle).length).toBeGreaterThan(0));
		fireEvent.click(okBtn());
		await waitFor(() => expect(recordConfigAudit).toHaveBeenCalledTimes(1));
		expect(recordConfigAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "revert", patchKeys: [] }));

		unmount();
		document.body.innerHTML = "";
		vi.clearAllMocks();
		vi.mocked(fetchSystemConfig).mockResolvedValue(structuredClone(BASE));
		vi.mocked(rollbackSystemConfig).mockResolvedValue({ rolled_back: true, generation: 4 });
		renderView();
		await waitFor(() => expect(screen.getByRole("button", { name: new RegExp(zhCN.config.rollback) })).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: new RegExp(zhCN.config.rollback) }));
		await waitFor(() => expect(screen.getAllByText(zhCN.config.rollbackTitle).length).toBeGreaterThan(0));
		fireEvent.click(okBtn());
		await waitFor(() => expect(recordConfigAudit).toHaveBeenCalledTimes(1));
		expect(recordConfigAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "rollback", patchKeys: [] }));
	});
});

describe("修复轮 1：时序 / 陈旧缓存 / 复核基线 / 分页 / 负向零留痕", () => {
	it("恢复时序：抽屉 refetch 等待延迟 resolve 的审计 POST 落定后才发起", async () => {
		let releaseAudit!: () => void;
		vi.mocked(recordConfigAudit).mockImplementation(() => new Promise((resolve) => {
			releaseAudit = () => resolve({ ok: true });
		}));
		renderView();
		await openDrawer();
		const restoreBtns = await screen.findAllByRole("button", { name: new RegExp(zhCN.config.restoreSnapshot) });
		fireEvent.click(restoreBtns[0]);
		await waitFor(() => expect(screen.getAllByText(zhCN.config.restoreTitle).length).toBeGreaterThan(0));
		fireEvent.click(okBtn());
		await waitFor(() => expect(recordConfigAudit).toHaveBeenCalledTimes(1));
		expect(fetchConfigAuditList).toHaveBeenCalledTimes(1); // 仅首开那次，审计未落定前不 refetch
		releaseAudit();
		await waitFor(() => expect(fetchConfigAuditList).toHaveBeenCalledTimes(2));
	});

	it("写后重 GET 失败回退旧缓存：restore 快照取 row.doc_snapshot，rollback 代际取动词返回值", async () => {
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce(structuredClone(BASE))
			.mockResolvedValueOnce(structuredClone(BASE))
			.mockRejectedValue(new Error("network down"));
		renderView();
		await openDrawer();
		const restoreBtns = await screen.findAllByRole("button", { name: new RegExp(zhCN.config.restoreSnapshot) });
		fireEvent.click(restoreBtns[1]);
		await waitFor(() => expect(screen.getAllByText(zhCN.config.restoreTitle).length).toBeGreaterThan(0));
		fireEvent.click(okBtn());
		await waitFor(() => expect(recordConfigAudit).toHaveBeenCalledTimes(1));
		expect(recordConfigAudit).toHaveBeenLastCalledWith(expect.objectContaining({
			action: "restore",
			generation: 3,
			sha256After: "",
			docSnapshot: SNAPSHOT_DOC,
		}));

		cleanup();
		document.body.innerHTML = "";
		vi.clearAllMocks();
		vi.mocked(fetchSystemConfig)
			.mockResolvedValueOnce(structuredClone(BASE))
			.mockRejectedValue(new Error("network down"));
		vi.mocked(rollbackSystemConfig).mockResolvedValue({ rolled_back: true, generation: 4 });
		renderView();
		await waitFor(() => expect(screen.getByRole("button", { name: new RegExp(zhCN.config.rollback) })).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: new RegExp(zhCN.config.rollback) }));
		await waitFor(() => expect(screen.getAllByText(zhCN.config.rollbackTitle).length).toBeGreaterThan(0));
		fireEvent.click(okBtn());
		await waitFor(() => expect(recordConfigAudit).toHaveBeenCalledTimes(1));
		expect(recordConfigAudit).toHaveBeenLastCalledWith(expect.objectContaining({
			action: "rollback",
			generation: 4,
			sha256After: "",
		}));
	});

	it("reload 确认并发 mismatch 后：sha256Before 取复核 fresh.sha256；收敛超时回退触发前 doc 与目标 gen", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			// 首屏 gen 3 / sha abc123；reload 前复核 fresh gen 4 / sha fresh-sha；后续 GET 网络失败
			vi.mocked(fetchSystemConfig)
				.mockResolvedValueOnce({ ...structuredClone(BASE), apply_status: "staged" })
				.mockResolvedValueOnce({ ...structuredClone(BASE), apply_status: "staged", generation: 4, sha256: "fresh-sha" })
				.mockRejectedValue(new Error("network down"));
			renderView();
			await waitFor(() => expect(screen.getByRole("button", { name: /reload 生效/ })).toBeTruthy());
			fireEvent.click(screen.getByRole("button", { name: /reload 生效/ }));
			await waitFor(() => expect(screen.getAllByText(zhCN.config.mismatchTitle).length).toBeGreaterThan(0));
			fireEvent.click(okBtn());
			await waitFor(() => expect(screen.getAllByText(zhCN.config.reloadTitle).length).toBeGreaterThan(0));
			fireEvent.click(okBtn());
			await act(async () => {
				await vi.advanceTimersByTimeAsync(16000);
			});
			await waitFor(() => expect(recordConfigAudit).toHaveBeenCalledTimes(1));
			expect(recordConfigAudit).toHaveBeenLastCalledWith({
				action: "reload",
				generation: 4,
				sha256Before: "fresh-sha",
				sha256After: "",
				patchKeys: [],
				docSnapshot: BASE.doc,
			});
		}
		finally {
			vi.useRealTimers();
		}
	});

	it("抽屉分页复位：停留第 2 页时恢复成功回到第 1 页展示新 restore 行", async () => {
		const manyRows = Array.from({ length: 21 }, (_, i) => ({ ...ROWS[0], id: 100 - i, username: `u${100 - i}` }));
		let page1Rows = manyRows.slice(0, 20);
		vi.mocked(fetchConfigAuditList).mockImplementation(async (page = 1) => ({
			rows: structuredClone(page === 1 ? page1Rows : manyRows.slice(20)),
			total: 21,
		}));
		vi.mocked(recordConfigAudit).mockImplementation(async (entry) => {
			page1Rows = [{ ...ROWS[0], ...entry, id: 101, username: "admin", created_at: Date.now(), sha256_before: "", sha256_after: "", patch_keys: [], doc_snapshot: entry.docSnapshot }, ...page1Rows.slice(0, 19)];
			return { ok: true };
		});
		renderView();
		await openDrawer();
		fireEvent.click(await screen.findByTitle("2"));
		await waitFor(() => expect(screen.getByText("u80")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: new RegExp(zhCN.config.restoreSnapshot) }));
		await waitFor(() => expect(screen.getAllByText(zhCN.config.restoreTitle).length).toBeGreaterThan(0));
		fireEvent.click(okBtn());
		await waitFor(() => expect(screen.getByText("admin")).toBeTruthy());
		expect(fetchConfigAuditList).toHaveBeenLastCalledWith(1, 20);
	});

	it("负向零留痕：stage / trigger / revert / rollback reject 或确认取消均不记审计", async () => {
		const err = new Error("write failed");
		// stage reject
		vi.mocked(stageSystemConfig).mockRejectedValueOnce(err);
		renderView();
		await waitFor(() => expect(screen.getByRole("menuitem", { name: /^vars/ })).toBeTruthy());
		fireEvent.click(screen.getByRole("menuitem", { name: /^vars/ }));
		fireEvent.change(await screen.findByDisplayValue("r1"), { target: { value: "r2" } });
		await waitFor(() => expect(screen.getByText("1 项本地修改未暂存")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: new RegExp(zhCN.config.saveStage) }));
		await waitFor(() => expect(stageSystemConfig).toHaveBeenCalledTimes(1));
		expect(recordConfigAudit).not.toHaveBeenCalled();
		cleanup();
		document.body.innerHTML = "";

		// reload trigger reject
		vi.mocked(fetchSystemConfig).mockResolvedValue({ ...structuredClone(BASE), apply_status: "staged" });
		vi.mocked(triggerSystemConfig).mockRejectedValueOnce(err);
		renderView();
		await waitFor(() => expect(screen.getByRole("button", { name: /reload 生效/ })).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: /reload 生效/ }));
		await waitFor(() => expect(screen.getAllByText(zhCN.config.reloadTitle).length).toBeGreaterThan(0));
		fireEvent.click(okBtn());
		await waitFor(() => expect(triggerSystemConfig).toHaveBeenCalledTimes(1));
		expect(recordConfigAudit).not.toHaveBeenCalled();
		cleanup();
		document.body.innerHTML = "";

		// revert 取消 + rollback reject
		vi.mocked(fetchSystemConfig).mockResolvedValue({ ...structuredClone(BASE), apply_status: "staged" });
		renderView();
		await waitFor(() => expect(screen.getByRole("button", { name: new RegExp(zhCN.config.revert) })).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: new RegExp(zhCN.config.revert) }));
		await waitFor(() => expect(screen.getAllByText(zhCN.config.revertTitle).length).toBeGreaterThan(0));
		fireEvent.click(lastBtn(/取\s*消/));
		expect(revertSystemConfig).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: new RegExp(zhCN.config.rollback) }));
		await waitFor(() => expect(screen.getAllByText(zhCN.config.rollbackTitle).length).toBeGreaterThan(0));
		vi.mocked(rollbackSystemConfig).mockRejectedValueOnce(err);
		fireEvent.click(okBtn());
		await waitFor(() => expect(rollbackSystemConfig).toHaveBeenCalledTimes(1));
		expect(recordConfigAudit).not.toHaveBeenCalled();
	});
});

// 服务端审计流水双模式（UP-2，设计 §3）：探测非 null → 服务端渲染；null（404 老站 /
// 409 YAML 模式同路径）→ 页面侧回退现状零变化。
describe("服务端审计流水模式（UP-2）", () => {
	const LONG = "x".repeat(300);
	const SERVER_ROWS: ServerConfigAuditRow[] = [
		{ action: "stage", actor: "http_put:1", sections: ["vars"], generation: 4, sha256_before: "0123456789abcdef", sha256_after: "", patch: { vars: { RELEASE: "r2" } }, created_at: 1700604800000 },
		{ action: "revert", actor: "http_post:1", generation: 4, sha256_before: "0123456789abcdef", sha256_after: "fedcba9876543210", patch: null, created_at: 1700604810000 },
		{ action: "rollback", actor: "http_post:1", sections: ["vars", "auth"], generation: 3, sha256_before: "fedcba9876543210", sha256_after: "0123456789abcdef", patch: { big: LONG }, created_at: 1700604820000 },
		{ action: "import", sections: "vars, auth" },
	];

	it("服务端端点可用：来源提示条 + action 徽标/actor/sections/generation；rollback patch 截断 120 加省略号；stage sha256_after 空显「—」；created_at 缺位「—」；页面侧流水不再调用", async () => {
		vi.mocked(fetchServerConfigAudit).mockResolvedValue(structuredClone(SERVER_ROWS));
		renderView();
		await openDrawer(true);
		expect(fetchServerConfigAudit).toHaveBeenCalledWith(200);
		expect(fetchConfigAuditList).not.toHaveBeenCalled();
		expect(screen.getByText("stage", { selector: ".ant-tag" })).toBeTruthy();
		expect(screen.getByText("http_put:1")).toBeTruthy();
		expect(screen.getAllByText("gen 4").length).toBe(2);
		// sections 两种形态：数组 join（rollback 行）与原样字符串（import 行）
		expect(screen.getAllByText("vars, auth").length).toBe(2);
		// rollback 行 patch=上一代整份 doc（大字段）：JSON 序列化截断前 120 字符 + …
		const full = JSON.stringify({ big: LONG });
		expect(full.length).toBeGreaterThan(120);
		expect(screen.getByText(`${full.slice(0, 120)}…`)).toBeTruthy();
		// stage 行 sha256_after 空 → 「—」；revert 行前后 sha 各取前 8
		expect(screen.getByText("01234567 → —")).toBeTruthy();
		expect(screen.getByText("01234567 → fedcba98")).toBeTruthy();
		// revert 行 patch=null → 「—」；import 行 created_at 缺位 → 「—」
		const importRow = screen.getByText("import", { selector: ".ant-tag" }).closest("tr");
		expect(importRow?.textContent).toContain("vars, auth");
		expect(importRow?.textContent).not.toContain(new Date(1700604800000).toLocaleString());
	});

	it("老站点回退（探测 null；0.2.2/409 同路径）：无错误提示，回退页面侧留痕列表，渲染与分页不变", async () => {
		renderView();
		await openDrawer();
		expect(fetchServerConfigAudit).toHaveBeenCalledWith(200);
		expect(await screen.findByText("alice")).toBeTruthy();
		expect(screen.getByText("bob")).toBeTruthy();
		expect(fetchConfigAuditList).toHaveBeenCalledWith(1, 20);
	});

	it("i18n：服务端模式新键 zh-CN / en-US 双语齐全", () => {
		for (const key of ["serverAuditSource", "auditSections", "auditPatch"]) {
			expect((zhCN.config as Record<string, string>)[key]).toBeTruthy();
			expect((enUS.config as Record<string, string>)[key]).toBeTruthy();
		}
	});
});
