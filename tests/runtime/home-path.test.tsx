import type { AppRouteRecordRaw } from "#src/router/types";

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useAccessStore } from "#src/store/access";
import { normalizeHomePathInput, useGlobalStore } from "#src/store/global";
import { useTabsStore } from "#src/store/tabs";
import { useUserStore } from "#src/store/user";
import { getExplicitRedirectPath, getRedirectPath } from "#src/utils/get-redirect-path";
import { getHomePath, resolveAccessibleHome, useHomePath } from "#src/utils/resolve-home-path";

// 贴近真实 routeList：含 login/exception 内置路由，且带 B16 未裁掉的 admin-only（用于链上 roles 校验）与末尾 `path:"*"` 兜底
const routes: AppRouteRecordRaw[] = [
	{ path: "/home", handle: { title: "home" }, Component: () => null },
	{ path: "/wiki", handle: { title: "wiki" }, Component: () => null },
	{ path: "/board", handle: { title: "board" }, Component: () => null },
	{ path: "/login", handle: { title: "login" }, Component: () => null },
	{ path: "/exception/404", handle: { title: "404" }, Component: () => null },
	{
		path: "/sys",
		handle: { title: "sys", roles: ["admin", "superadmin"] },
		children: [
			{ path: "/sys/users", handle: { title: "users" }, Component: () => null },
		],
	},
	{
		path: "/admin-only",
		handle: { title: "admin-only", roles: ["superadmin"] },
		Component: () => null,
	},
	{
		path: "/public-admin",
		handle: { title: "public-admin", ignoreAccess: true, roles: ["superadmin"] },
		Component: () => null,
	},
	{
		path: "/group",
		handle: { title: "group" },
		children: [
			{ path: "/group/leaf", handle: { title: "leaf" }, Component: () => null },
		],
	},
	{ path: "*", handle: { title: "404" } },
];

describe("globalStore.homePath（站点首页路由 store）", () => {
	beforeEach(() => {
		useGlobalStore.setState({ homePath: "/home" });
	});

	it("默认首页为 /home", () => {
		expect(useGlobalStore.getState().homePath).toBe("/home");
	});

	it("合法值 trim 并去尾斜杠；空串恢复默认；非法值忽略", () => {
		const s = useGlobalStore.getState();
		s.setHomePath(" /wiki/ ");
		expect(useGlobalStore.getState().homePath).toBe("/wiki");

		s.setHomePath("//evil.com");
		s.setHomePath("no-slash");
		expect(useGlobalStore.getState().homePath).toBe("/wiki");

		s.setHomePath("");
		expect(useGlobalStore.getState().homePath).toBe("/home");
	});
});

describe("resolveAccessibleHome / getHomePath（可达性回落真实 /home）", () => {
	it.each([
		["默认可达", "/home", ["user"], "/home"],
		["自定义可达", "/wiki", ["user"], "/wiki"],
		["带尾斜杠归一", "/wiki/", ["user"], "/wiki"],
		["配置路由不在表中（不吞 `*` 兜底路由）", "/missing", ["user"], "/home"],
		["叶级角色不符", "/admin-only", ["user"], "/home"],
		["叶级角色匹配", "/admin-only", ["superadmin"], "/admin-only"],
		["父级链角色不符（叶无 roles）", "/sys/users", ["user"], "/home"],
		["父级链角色匹配", "/sys/users", ["admin"], "/sys/users"],
		["ignoreAccess 优先于 roles", "/public-admin", ["user"], "/public-admin"],
		["纯分组父路径（仅非 index 子路由）", "/group", ["user"], "/home"],
		["协议相对地址拒绝", "//evil.com", ["user"], "/home"],
		["空配置回落", "", ["user"], "/home"],
		["登录页不可作首页（防自指白屏）", "/login", ["user"], "/home"],
		["登录页带尾斜杠不可作首页", "/login/", ["user"], "/home"],
		["根路径不可作首页（防 / 自指）", "/", ["user"], "/home"],
		["异常页不可作首页（防返回首页原地踏步）", "/exception/404", ["user"], "/home"],
	])("%s：home=%s roles=%j → %s", (_label, home, roles, expected) => {
		expect(resolveAccessibleHome(home, routes, roles)).toBe(expected);
	});

	it("b16 已按角色裁掉的路由不在 routeList 中：admin 配超管 settings 页回落 /home，superadmin 在表则可达", () => {
		const settingsRoute: AppRouteRecordRaw = {
			path: "/system",
			handle: { title: "system", roles: ["admin", "superadmin"] },
			children: [
				{ path: "/system/settings", handle: { title: "settings", roles: ["superadmin"] }, Component: () => null },
			],
		};
		const base = [...routes.filter(r => r.path !== "*"), settingsRoute, { path: "*", handle: { title: "404" } } as AppRouteRecordRaw];
		// B16 裁剪后 settings 子节点不在树内
		const pruned = [{ ...settingsRoute, children: [] }, ...base.filter(r => r.path !== "/system")];
		expect(resolveAccessibleHome("/system/settings", pruned, ["admin"])).toBe("/home");
		expect(resolveAccessibleHome("/admin-only", base.filter(r => r.path !== "/admin-only"), ["admin"])).toBe("/home");
		expect(resolveAccessibleHome("/admin-only", routes, ["superadmin"])).toBe("/admin-only");
	});

	it("支持自定义 fallback 与路由表覆盖（shell 无 /home 模块工程）", () => {
		const boardRoutes = routes.filter(r => r.path !== "/home" && r.path !== "*");
		expect(resolveAccessibleHome("/missing", boardRoutes, ["user"], "/board")).toBe("/board");
		expect(resolveAccessibleHome("/wiki", boardRoutes, ["user"], "/board")).toBe("/wiki");

		useGlobalStore.getState().setHomePath("/missing");
		const { result } = renderHook(() => useHomePath("/board", boardRoutes));
		expect(result.current).toBe("/board");
		useGlobalStore.getState().setHomePath("/home");
	});

	it("getHomePath / useHomePath / getRedirectPath 联动 store，非法 redirect 仍优先回退到可达首页", () => {
		useGlobalStore.getState().setHomePath("/admin-only");
		useAccessStore.setState({ routeList: routes });
		useUserStore.setState({ roles: ["user"] });

		// 普通用户配了超管页 → 回落真实 /home
		expect(getHomePath()).toBe("/home");
		expect(getRedirectPath("")).toBe("/home");
		expect(getRedirectPath("?redirect=//evil")).toBe("/home");
		expect(getRedirectPath("?redirect=/wiki")).toBe("/wiki");

		const { result } = renderHook(() => useHomePath());
		expect(result.current).toBe("/home");

		act(() => useGlobalStore.getState().setHomePath("/wiki"));
		expect(getHomePath()).toBe("/wiki");
		expect(getRedirectPath("")).toBe("/wiki");
		expect(result.current).toBe("/wiki");
	});
});

afterEach(() => {
	useGlobalStore.setState({ homePath: "/home" });
	useAccessStore.setState({ routeList: [] });
	useUserStore.setState({ roles: [] });
});

describe("normalizeHomePathInput（前端首页路径校验与归一单一口径）", () => {
	it.each([
		["去空白与尾斜杠", " /wiki/ ", "/wiki"],
		["根路径归一", "/", "/"],
		["全斜杠仍属 // 开头按协议相对拒绝", "///", null],
		["空串或纯空白返回空标记", "   ", ""],
		["协议相对拒绝", "//evil.com", null],
		["非 / 开头拒绝", "wiki", null],
		["含 query/hash/空白/反斜杠拒绝", "/a?b", null],
	])("%s", (_label, input, expected) => {
		expect(normalizeHomePathInput(input)).toBe(expected);
	});
});

describe("getExplicitRedirectPath（登录跳转复用显式 redirect 解析）", () => {
	it("显式合法 redirect 原样返回；缺失或外部/协议相对地址返回 null", () => {
		expect(getExplicitRedirectPath("")).toBeNull();
		expect(getExplicitRedirectPath("?redirect=/a/b?x=1")).toBe("/a/b?x=1");
		expect(getExplicitRedirectPath(new URLSearchParams("redirect=/wiki"))).toBe("/wiki");
		expect(getExplicitRedirectPath("?redirect=//evil.com")).toBeNull();
		expect(getExplicitRedirectPath("?redirect=evil")).toBeNull();
	});
});

describe("tabs store 按传入的可达 homePath 保护默认页签（R8）", () => {
	const seedTabs = () => {
		sessionStorage.clear();
		useTabsStore.setState({
			openTabs: new Map([
				["/home", { key: "/home", label: "home", closable: false }],
				["/a", { key: "/a", label: "a", closable: true }],
				["/b", { key: "/b", label: "b", closable: true }],
			]),
			activeKey: "/a",
		});
	};

	beforeEach(() => {
		seedTabs();
		useGlobalStore.setState({ homePath: "/admin-only" });
	});

	it("closeAllTabs(可达home)：raw 配置不可达时仍保留 /home 且 activeKey 落 /home", async () => {
		await useTabsStore.getState().closeAllTabs("/home");
		expect(useTabsStore.getState().openTabs.has("/home")).toBe(true);
		expect(useTabsStore.getState().openTabs.size).toBe(1);
		expect(useTabsStore.getState().activeKey).toBe("/home");
	});

	it("closeOtherTabs(锚点, 可达home) 与 removeTab(首页, 可达home) 不删可达默认页", async () => {
		await useTabsStore.getState().closeOtherTabs("/a", "/home");
		expect([...useTabsStore.getState().openTabs.keys()].sort()).toEqual(["/a", "/home"]);
		expect(useTabsStore.getState().activeKey).toBe("/a");

		await useTabsStore.getState().removeTab("/home", "/home");
		expect(useTabsStore.getState().openTabs.has("/home")).toBe(true);
	});

	it("不传可选 homePath 的旧调用保持按 globalStore.homePath 处理", async () => {
		useGlobalStore.setState({ homePath: "/home" });
		await useTabsStore.getState().closeAllTabs();
		expect([...useTabsStore.getState().openTabs.keys()]).toEqual(["/home"]);
		expect(useTabsStore.getState().activeKey).toBe("/home");
	});
});
