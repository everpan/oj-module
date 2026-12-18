import type { AppRouteRecordRaw } from "#src/router/types";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { JSSThemeProvider } from "#src/components/jss-theme-provider";
import LayoutMenu from "#src/layout/layout-menu";
import { useMenu } from "#src/layout/layout-menu/use-menu";
import LayoutSidebar from "#src/layout/layout-sidebar";
import { useAccessStore } from "#src/store/access";
import { usePreferencesStore } from "#src/store/preferences";

/**
 * 底部固定菜单（如「系统管理」）手动展开后，首屏异步任务完成不应将其强制收起。
 *
 * 根因：手风琴模式下 LayoutMenu 的 useEffect 依赖 getSelectedKeys（随菜单树引用
 * 或同路径 replace 的 matches 引用变化而重建），把 openKeys 重置回当前路由父链。
 * 本测试在真实双段侧栏（主菜单 + 底部菜单）上复现并锁定回归。
 */

const MODULE_ROUTES: AppRouteRecordRaw[] = [
	{
		path: "/home",
		handle: { title: "首页", layout: "container", order: 1 },
		children: [{ index: true, handle: { title: "首页" }, Component: () => null }],
	},
	{
		path: "/system",
		handle: { title: "系统管理", layout: "container", order: -100 },
		children: [{ path: "/system/user", handle: { title: "用户管理" }, Component: () => null }],
	},
];

function SidebarHarness() {
	const { sideNavItems, handleMenuSelect } = useMenu();
	return (
		<JSSThemeProvider>
			<LayoutSidebar computedSidebarWidth={220}>
				<LayoutMenu
					autoExpandCurrentMenu
					menus={sideNavItems}
					handleMenuSelect={handleMenuSelect}
				/>
			</LayoutSidebar>
		</JSSThemeProvider>
	);
}

function renderSidebar(initialPath = "/home") {
	const router = createMemoryRouter(
		[
			{
				id: "/home",
				path: "/home",
				handle: { title: "首页" },
				children: [{ id: "/home/", index: true, handle: { title: "首页" }, element: <SidebarHarness /> }],
			},
			{
				id: "/system",
				path: "/system",
				handle: { title: "系统管理" },
				children: [{ id: "/system/user", path: "/system/user", handle: { title: "用户管理" }, element: <SidebarHarness /> }],
			},
		],
		{ initialEntries: [initialPath] },
	);
	render(<RouterProvider router={router} />);
	return router;
}

beforeAll(() => {
	if (!i18n.isInitialized) {
		i18n.use(initReactI18next).init({
			lng: "zh-CN",
			resources: { "zh-CN": { translation: {} } },
		});
	}
	if (!("ResizeObserver" in globalThis)) {
		globalThis.ResizeObserver = class {
			observe() {}
			unobserve() {}
			disconnect() {}
		} as unknown as typeof ResizeObserver;
	}
	if (!window.matchMedia) {
		window.matchMedia = ((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addEventListener() {},
			removeEventListener() {},
			addListener() {},
			removeListener() {},
			dispatchEvent() {
				return false;
			},
		})) as unknown as typeof window.matchMedia;
	}
	window.scrollTo = (() => {}) as typeof window.scrollTo;
});

beforeEach(() => {
	usePreferencesStore.setState({ sidebarCollapsed: false, accordion: true });
	useAccessStore.getState().setAccessStore(MODULE_ROUTES);
});

afterEach(() => {
	cleanup();
	useAccessStore.getState().reset();
});

describe("侧边栏底部菜单手动展开状态保持", () => {
	it("展开「系统管理」后，异步菜单归并重建（setSolutionRoutes/setAccessStore）不收起它", async () => {
		renderSidebar("/home");

		fireEvent.click(screen.getByText("系统管理"));
		const systemTitle = screen.getByText("系统管理").closest(".ant-menu-submenu-title");
		expect(systemTitle?.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByText("用户管理")).toBeTruthy();

		// 模拟首屏异步方案路由返回后按快照重归并（重建 wholeMenus/bottomMenus 引用）
		act(() => {
			useAccessStore.getState().setSolutionRoutes([]);
			useAccessStore.getState().setAccessStore(MODULE_ROUTES);
		});

		await waitFor(() => {
			expect(systemTitle?.getAttribute("aria-expanded")).toBe("true");
		});
	});

	it("展开「系统管理」后，守卫同路径 replace 导航（matches 引用更新）不收起它", async () => {
		const router = renderSidebar("/home");

		fireEvent.click(screen.getByText("系统管理"));
		const systemTitle = screen.getByText("系统管理").closest(".ant-menu-submenu-title");
		expect(systemTitle?.getAttribute("aria-expanded")).toBe("true");

		await act(() => router.navigate("/home", { replace: true }));

		await waitFor(() => {
			expect(systemTitle?.getAttribute("aria-expanded")).toBe("true");
		});
	});

	it("路由真正切换到 /system/user 时，手风琴模式自动展开「系统管理」", async () => {
		const router = renderSidebar("/home");
		expect(screen.queryByText("用户管理")).toBeNull();

		await act(() => router.navigate("/system/user"));

		expect(await screen.findByText("用户管理")).toBeTruthy();
	});
});
