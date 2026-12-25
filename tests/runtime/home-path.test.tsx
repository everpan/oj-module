import type { AppRouteRecordRaw } from "#src/router/types";

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { useAccessStore } from "#src/store/access";
import { useGlobalStore } from "#src/store/global";
import { useUserStore } from "#src/store/user";
import { getRedirectPath } from "#src/utils/get-redirect-path";
import { getHomePath, resolveAccessibleHome, useHomePath } from "#src/utils/resolve-home-path";

const routes: AppRouteRecordRaw[] = [
	{ path: "/home", handle: { title: "home" }, Component: () => null },
	{ path: "/wiki", handle: { title: "wiki" }, Component: () => null },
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
];

describe("globalStore.homePath（站点首页路由 store）", () => {
	beforeEach(() => {
		useGlobalStore.setState({ homePath: "/home" });
	});

	it("r1：默认首页为 /home", () => {
		expect(useGlobalStore.getState().homePath).toBe("/home");
	});

	it("r2：合法值 trim 并去尾斜杠；空串恢复默认；非法值忽略", () => {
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
		["配置路由不在表中", "/missing", ["user"], "/home"],
		["叶级角色不符", "/admin-only", ["user"], "/home"],
		["叶级角色匹配", "/admin-only", ["superadmin"], "/admin-only"],
		["父级链角色不符（叶无 roles）", "/sys/users", ["user"], "/home"],
		["父级链角色匹配", "/sys/users", ["admin"], "/sys/users"],
		["ignoreAccess 优先于 roles", "/public-admin", ["user"], "/public-admin"],
		["纯分组父路径（仅非 index 子路由）", "/group", ["user"], "/home"],
		["协议相对地址拒绝", "//evil.com", ["user"], "/home"],
		["空配置回落", "", ["user"], "/home"],
	])("%s：home=%s roles=%j → %s", (_label, home, roles, expected) => {
		expect(resolveAccessibleHome(home, routes, roles)).toBe(expected);
	});

	it("r4：getHomePath / useHomePath / getRedirectPath 联动 store，非法 redirect 仍优先回退到可达首页", () => {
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

		useGlobalStore.getState().setHomePath("/wiki");
		expect(getHomePath()).toBe("/wiki");
		expect(getRedirectPath("")).toBe("/wiki");
	});
});
