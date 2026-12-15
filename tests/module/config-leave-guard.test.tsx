import type { SystemConfigData } from "@oj-module/runtime";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
// BDD：配置页脏态离开守卫（T14，设计 §4.4）。
//
// 本地有未 PUT 草稿时三路把关：路由离开（useBlocker 确认两分支：确认离开 = 清草稿放行、
// 取消 = 停留）、tabbar 关 tab / 刷新（tabs store beforeClose 注册契约：干净直放行，
// 脏则弹确认）、浏览器刷新/关闭（beforeunload preventDefault，挂载/卸载干净——
// keepalive 冻结下不重复挂，缓存页草稿同受保护）。
import { App as AntdApp } from "antd";
import i18n from "i18next";
import { useState } from "react";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import zhCN from "../../web/system/locales/zh-CN.json";

vi.mock("@oj-module/runtime", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@oj-module/runtime")>();
	return { ...actual, fetchSystemConfig: vi.fn() };
});

const { fetchSystemConfig, useTabsStore, useUserStore } = await import("@oj-module/runtime");
const { shouldBlock, useConfigLeaveGuard } = await import("../../web/system/pages/config/leave-guard");
const { default: ConfigView } = await import("../../web/system/pages/config/config-view");

const BASE: SystemConfigData = {
	doc: { vars: { RELEASE: "r1", FEATURE_X: "off" } },
	pending: {},
	generation: 3,
	sha256: "abc123",
	apply_status: "idle",
	workers: [{ worker_index: 0, pid: 101, generation: 3 }],
	leader_status: null,
	dsn_mode: true,
	loaded_at: 1700604800,
};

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
	sessionStorage.clear();
	useTabsStore.getState().resetTabs();
	useUserStore.setState({ roles: ["superadmin"] } as never);
	vi.mocked(fetchSystemConfig).mockResolvedValue({ ...BASE });
});

afterEach(() => {
	cleanup();
});

// happy-dom 弹窗残留可见 DOM（T12 坑③）：重开弹窗 portal 靠后 → 取最后一个匹配
function lastBtn(re: RegExp): HTMLElement {
	const btns = screen.getAllByRole("button", { name: re });
	return btns[btns.length - 1];
}

// 守卫探针页：可控脏态 + 清草稿 spy（leave-guard hook 的最小宿主）
function LeaveGuardProbe({ dirty, onLeave }: { dirty: boolean, onLeave: () => void }) {
	const [innerDirty, setInnerDirty] = useState(dirty);
	useConfigLeaveGuard(innerDirty, () => {
		onLeave();
		setInnerDirty(false);
	});
	return <div>{innerDirty ? "probe:dirty" : "probe:clean"}</div>;
}

describe("shouldBlock 纯函数（§4.4：本地有未 PUT 草稿才拦）", () => {
	it("脏 + 路径变化 → 拦", () => {
		expect(shouldBlock(true, "/system/config", "/home")).toBe(true);
	});

	it("干净 + 路径变化 → 不拦", () => {
		expect(shouldBlock(false, "/system/config", "/home")).toBe(false);
	});

	it("脏 + 同路径（search/hash 变化）→ 不拦", () => {
		expect(shouldBlock(true, "/system/config", "/system/config")).toBe(false);
	});
});

describe("路由离开守卫 useBlocker（确认两分支）", () => {
	it("脏时导航被拦，确认离开 Then 清草稿放行（恰好一次，无二次弹窗）", async () => {
		const clearSpy = vi.fn();
		const router = createMemoryRouter(
			[
				{ path: "/config", element: <LeaveGuardProbe dirty onLeave={clearSpy} /> },
				{ path: "/other", element: <div>other-page</div> },
			],
			{ initialEntries: ["/config"] },
		);
		render(
			<AntdApp>
				<I18nextProvider i18n={i18n}>
					<RouterProvider router={router} />
				</I18nextProvider>
			</AntdApp>,
		);
		expect(screen.getByText("probe:dirty")).toBeTruthy();
		act(() => {
			router.navigate("/other");
		});
		await waitFor(() => expect(screen.getAllByText(zhCN.config.leaveGuardTitle).length).toBeGreaterThan(0));
		fireEvent.click(lastBtn(new RegExp(zhCN.config.leaveGuardLeave)));
		await waitFor(() => expect(router.state.location.pathname).toBe("/other"));
		// 确认离开 = 清草稿（恰一次）；放行判据 = 真实到达 /other（proceed 重评守卫时已
		// clean，若未同步落 dirty 会二次拦截、永远到不了 /other；happy-dom 弹窗残留 DOM
		// 不可作弹窗消失判据，T12 坑③）
		expect(clearSpy).toHaveBeenCalledTimes(1);
	});

	it("取消 Then 停留原地、草稿保留", async () => {
		const clearSpy = vi.fn();
		const router = createMemoryRouter(
			[
				{ path: "/config", element: <LeaveGuardProbe dirty onLeave={clearSpy} /> },
				{ path: "/other", element: <div>other-page</div> },
			],
			{ initialEntries: ["/config"] },
		);
		render(
			<AntdApp>
				<I18nextProvider i18n={i18n}>
					<RouterProvider router={router} />
				</I18nextProvider>
			</AntdApp>,
		);
		act(() => {
			router.navigate("/other");
		});
		await waitFor(() => expect(screen.getAllByText(zhCN.config.leaveGuardTitle).length).toBeGreaterThan(0));
		// antd Button 两 CJK 字符自动插空格（「取 消」）
		fireEvent.click(lastBtn(/取\s*消/));
		// 取消后停留原地（弹窗消失断言不可靠：标题双渲染 + happy-dom 残留 DOM，T12 坑③）
		await waitFor(() => expect(screen.getByText("probe:dirty")).toBeTruthy());
		expect(router.state.location.pathname).toBe("/config");
		expect(clearSpy).not.toHaveBeenCalled();
		expect(screen.getByText("probe:dirty")).toBeTruthy();
	});

	it("干净时导航不拦（无确认弹窗直达）", async () => {
		const clearSpy = vi.fn();
		const router = createMemoryRouter(
			[
				{ path: "/config", element: <LeaveGuardProbe dirty={false} onLeave={clearSpy} /> },
				{ path: "/other", element: <div>other-page</div> },
			],
			{ initialEntries: ["/config"] },
		);
		render(
			<AntdApp>
				<I18nextProvider i18n={i18n}>
					<RouterProvider router={router} />
				</I18nextProvider>
			</AntdApp>,
		);
		act(() => {
			router.navigate("/other");
		});
		await waitFor(() => expect(router.state.location.pathname).toBe("/other"));
		expect(screen.queryAllByText(zhCN.config.leaveGuardTitle)).toHaveLength(0);
		expect(clearSpy).not.toHaveBeenCalled();
	});
});

describe("tabbar 关 tab 守卫（beforeClose 注册契约）", () => {
	it("为本页页签注册 beforeClose；干净直放行", async () => {
		render(
			<AntdApp>
				<I18nextProvider i18n={i18n}>
					<RouterProvider router={createMemoryRouter(
						[{ path: "/config", element: <LeaveGuardProbe dirty={false} onLeave={vi.fn()} /> }],
						{ initialEntries: ["/config"] },
					)}
					/>
				</I18nextProvider>
			</AntdApp>,
		);
		const guard = useTabsStore.getState().openTabs.get("/config")?.beforeClose as () => boolean | Promise<boolean>;
		expect(guard).toBeTypeOf("function");
		await expect(Promise.resolve(guard())).resolves.toBe(true);
	});

	it("脏时关 tab 弹确认：确认离开 Then 放行并清草稿", async () => {
		const clearSpy = vi.fn();
		render(
			<AntdApp>
				<I18nextProvider i18n={i18n}>
					<RouterProvider router={createMemoryRouter(
						[{ path: "/config", element: <LeaveGuardProbe dirty onLeave={clearSpy} /> }],
						{ initialEntries: ["/config"] },
					)}
					/>
				</I18nextProvider>
			</AntdApp>,
		);
		const guard = useTabsStore.getState().openTabs.get("/config")?.beforeClose as () => Promise<boolean>;
		let verdict: boolean | undefined;
		act(() => {
			guard().then(v => (verdict = v));
		});
		await waitFor(() => expect(screen.getAllByText(zhCN.config.leaveGuardTitle).length).toBeGreaterThan(0));
		fireEvent.click(lastBtn(new RegExp(zhCN.config.leaveGuardLeave)));
		await waitFor(() => expect(verdict).toBe(true));
		expect(clearSpy).toHaveBeenCalledTimes(1);
	});

	it("脏时关 tab 弹确认：取消 Then 否决（页签保留语义由 tabs store 事务保证）", async () => {
		const clearSpy = vi.fn();
		render(
			<AntdApp>
				<I18nextProvider i18n={i18n}>
					<RouterProvider router={createMemoryRouter(
						[{ path: "/config", element: <LeaveGuardProbe dirty onLeave={clearSpy} /> }],
						{ initialEntries: ["/config"] },
					)}
					/>
				</I18nextProvider>
			</AntdApp>,
		);
		const guard = useTabsStore.getState().openTabs.get("/config")?.beforeClose as () => Promise<boolean>;
		let verdict: boolean | undefined;
		act(() => {
			guard().then(v => (verdict = v));
		});
		await waitFor(() => expect(screen.getAllByText(zhCN.config.leaveGuardTitle).length).toBeGreaterThan(0));
		fireEvent.click(lastBtn(/取\s*消/));
		await waitFor(() => expect(verdict).toBe(false));
		expect(clearSpy).not.toHaveBeenCalled();
	});

	it("卸载清理不复活页签（addTab 对不存在 key 是创建语义，须条件清理）", async () => {
		const { unmount } = render(
			<AntdApp>
				<I18nextProvider i18n={i18n}>
					<RouterProvider router={createMemoryRouter(
						[{ path: "/config", element: <LeaveGuardProbe dirty onLeave={vi.fn()} /> }],
						{ initialEntries: ["/config"] },
					)}
					/>
				</I18nextProvider>
			</AntdApp>,
		);
		expect(useTabsStore.getState().openTabs.has("/config")).toBe(true);
		// 模拟页签已关闭后组件才卸载：脏探针 → removeTab 先弹守卫确认 → 批准 → 页签删除
		// → KeepAlive 销毁 → unmount 条件清理不得把页签以空壳复活
		useTabsStore.getState().removeTab("/config");
		await waitFor(() => expect(screen.getAllByText(zhCN.config.leaveGuardTitle).length).toBeGreaterThan(0));
		fireEvent.click(lastBtn(new RegExp(zhCN.config.leaveGuardLeave)));
		await waitFor(() => expect(useTabsStore.getState().openTabs.has("/config")).toBe(false));
		unmount();
		expect(useTabsStore.getState().openTabs.has("/config"), "卸载清理不得以空壳复活已关闭页签").toBe(false);
	});
});

describe("浏览器刷新/关闭守卫（beforeunload）", () => {
	it("脏时 preventDefault；转干净/卸载后不再拦（挂载/卸载干净）", async () => {
		const clearSpy = vi.fn();
		// 撤防语义以 rerender 驱动（确认离开的清草稿已被 blocker 分支覆盖）：
		// keepalive 冻结下 effect 不重挂，同一挂载点脏→干净必须撤掉 listener
		const router = createMemoryRouter(
			[{ path: "/config", element: <LeaveGuardProbe dirty onLeave={clearSpy} /> }],
			{ initialEntries: ["/config"] },
		);
		const view = render(
			<AntdApp>
				<I18nextProvider i18n={i18n}>
					<RouterProvider router={router} />
				</I18nextProvider>
			</AntdApp>,
		);
		const fireUnload = (): boolean => {
			const e = new Event("beforeunload", { cancelable: true });
			window.dispatchEvent(e);
			return e.defaultPrevented;
		};
		expect(fireUnload(), "脏时浏览器刷新须拦截").toBe(true);
		view.unmount();
		expect(fireUnload(), "卸载后 listener 须移除").toBe(false);
	});

	it("确认离开清草稿后同挂载点撤防（tab 刷新路径的真实时序）", async () => {
		const onLeave = vi.fn();
		const router = createMemoryRouter(
			[{ path: "/config", element: <LeaveGuardProbe dirty onLeave={onLeave} /> }],
			{ initialEntries: ["/config"] },
		);
		render(
			<AntdApp>
				<I18nextProvider i18n={i18n}>
					<RouterProvider router={router} />
				</I18nextProvider>
			</AntdApp>,
		);
		const fireUnload = (): boolean => {
			const e = new Event("beforeunload", { cancelable: true });
			window.dispatchEvent(e);
			return e.defaultPrevented;
		};
		expect(fireUnload(), "脏时须拦").toBe(true);
		// 走 beforeClose 确认离开（= tabbar 刷新的放行路径）：清草稿 → 同挂载点重渲染 → 撤防
		const guard = useTabsStore.getState().openTabs.get("/config")?.beforeClose as () => Promise<boolean>;
		let verdict: boolean | undefined;
		act(() => {
			guard().then(v => (verdict = v));
		});
		await waitFor(() => expect(screen.getAllByText(zhCN.config.leaveGuardTitle).length).toBeGreaterThan(0));
		fireEvent.click(lastBtn(new RegExp(zhCN.config.leaveGuardLeave)));
		await waitFor(() => expect(verdict).toBe(true));
		await waitFor(() => expect(screen.getByText("probe:clean")).toBeTruthy());
		expect(fireUnload(), "草稿清空后须撤防").toBe(false);
	});
});

describe("configView 集成（真实页面接线 + i18n 文案）", () => {
	it("编辑产生脏态后路由离开 → 弹守卫确认 → 丢弃并离开放行", async () => {
		const router = createMemoryRouter(
			[
				{ path: "/system/config", element: <ConfigView /> },
				{ path: "/other", element: <div>other-page</div> },
			],
			{ initialEntries: ["/system/config"] },
		);
		render(
			<AntdApp>
				<I18nextProvider i18n={i18n}>
					<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
						<RouterProvider router={router} />
					</QueryClientProvider>
				</I18nextProvider>
			</AntdApp>,
		);
		await waitFor(() => expect(screen.getByRole("menuitem", { name: /^vars/ })).toBeTruthy());
		fireEvent.click(screen.getByRole("menuitem", { name: /^vars/ }));
		await waitFor(() => expect(screen.getByTestId("config-leaf-RELEASE")).toBeTruthy());
		fireEvent.change(screen.getByDisplayValue("r1"), { target: { value: "r2" } });
		await waitFor(() => expect(screen.getByText("1 项本地修改未暂存")).toBeTruthy());

		act(() => {
			router.navigate("/other");
		});
		await waitFor(() => expect(screen.getAllByText(zhCN.config.leaveGuardTitle).length).toBeGreaterThan(0));
		fireEvent.click(lastBtn(new RegExp(zhCN.config.leaveGuardLeave)));
		// 放行判据 = 真实到达 /other（happy-dom 弹窗残留 DOM 不可作消失判据，T12 坑③）
		await waitFor(() => expect(router.state.location.pathname).toBe("/other"));
	});
});
