/**
 * 关闭「非激活预览页签」后须导航到活动页签（oj-office 网盘 CSV 预览，exp.wiz.top 2026-12-19）。
 *
 * 场景：在网盘 tab 点预览「商机.csv」→ 打开预览页签但 activeKey 仍在网盘（addTab 不激活）；
 * 改单元格 → 弹「不保存」守卫 → 点「不保存」关闭预览页签。期望导航回活动页签（网盘），
 * 而不是停在已关闭的预览页、标题退化成网盘。
 *
 * acd28a34 用 useLocation().pathname 判断「被关 tab 是否当前页」；KeepAlive 预览页签下
 * 该值可能滞后于真实地址（仍是来源页网盘），判断失败 → 不导航。修复改用
 * window.location.pathname（浏览器真实地址）。本测试 mock 两者不一致：useLocation=网盘
 * （滞后）、window.location=预览页（真实），断言关闭后 navigate 被调用且目标是网盘。
 */
import { cleanup, fireEvent, render } from "@testing-library/react";

import { ConfigProvider } from "antd";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { JSSThemeProvider } from "#src/components/jss-theme-provider";
import LayoutTabbar from "#src/layout/layout-tabbar";
import { useAccessStore } from "#src/store/access";
import { useTabsStore } from "#src/store/tabs";

// 捕获 useNavigate 返回的 navigate 调用
const navigateSpy = vi.fn();
vi.mock("react-router", async (importOriginal) => {
	const actual = await importOriginal<typeof import("react-router")>();
	return {
		...actual,
		useNavigate: () => navigateSpy,
	};
});

const HOME = "/home";
const DRIVE = "/office/s3/drive";
const PREVIEW = "/office/sheets/d1f46d0/商机";
const PATHS = [HOME, DRIVE, PREVIEW];

function seedTabs(keys: string[], active: string) {
	const store = useTabsStore.getState();
	store.resetTabs();
	for (const k of keys) {
		store.addTab(k, { key: k, label: k, closable: k !== HOME, draggable: k !== HOME });
	}
	store.setActiveKey(active);
}

function renderTabbarAt(path: string) {
	const router = createMemoryRouter(
		PATHS.map(p => ({ path: p, element: <LayoutTabbar />, handle: { title: `Title${p}` } })),
		{ initialEntries: [path] },
	);
	return render(
		<ConfigProvider>
			<JSSThemeProvider>
				<RouterProvider router={router} />
			</JSSThemeProvider>
		</ConfigProvider>,
	);
}

function removeButtons(container: HTMLElement): HTMLElement[] {
	return Array.from(container.querySelectorAll<HTMLElement>(".ant-tabs-tab-remove"));
}

/** mock window.location.pathname（浏览器真实地址）为预览页 */
function stubRealPath(path: string): () => void {
	const descriptor = Object.getOwnPropertyDescriptor(window, "location");
	Object.defineProperty(window, "location", {
		configurable: true,
		value: new URL(`https://exp.wiz.top${path}`),
	});
	return () => {
		if (descriptor)
			Object.defineProperty(window, "location", descriptor);
	};
}

describe("关闭非激活预览页签后导航到活动页签（office CSV 预览回归）", () => {
	beforeEach(() => {
		sessionStorage.clear();
		navigateSpy.mockClear();
		useAccessStore.setState({
			flatRouteList: Object.fromEntries(PATHS.map(p => [p, { path: p, handle: { title: `Title${p}` } }])),
		} as any);
	});

	afterEach(() => {
		cleanup();
		useTabsStore.getState().resetTabs();
	});

	it("useLocation 滞后（网盘）但真实地址是预览页时，关闭预览页签仍 navigate 到活动页签（网盘）", async () => {
		// activeKey=网盘；MemoryRouter 的 useLocation=网盘（滞后值）；window.location=预览页（真实）。
		seedTabs([HOME, DRIVE, PREVIEW], DRIVE);
		const restore = stubRealPath(PREVIEW);
		const { container } = renderTabbarAt(DRIVE);

		const buttons = removeButtons(container);
		expect(buttons).toHaveLength(2); // home 不可关
		fireEvent.click(buttons[1]); // 关闭 PREVIEW（最后一个）

		// 等待 removeTab 的异步守卫完成
		await new Promise(r => setTimeout(r, 50));

		expect(useTabsStore.getState().openTabs.has(PREVIEW)).toBe(false);
		expect(useTabsStore.getState().openTabs.has(DRIVE)).toBe(true); // 网盘 tab 不被误关
		// 关键断言：CLOSE 兜底导航被触发，目标是活动页签（网盘）
		expect(navigateSpy).toHaveBeenCalledWith(DRIVE);
		restore();
	});
});
