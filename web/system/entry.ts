import type { AppRouteRecordRaw, ModuleDefinition } from "@oj-module/runtime";

import { ApartmentOutlined, ControlOutlined, FileSearchOutlined, MenuOutlined, SettingOutlined, TeamOutlined, UserOutlined } from "@ant-design/icons";
import { createElement, lazy } from "react";

const User = lazy(() => import("./pages/user"));
const Dept = lazy(() => import("./pages/dept"));
const Role = lazy(() => import("./pages/role"));
const Menu = lazy(() => import("./pages/menu"));
const Oplog = lazy(() => import("./pages/oplog"));
const Settings = lazy(() => import("./pages/settings"));
const Config = lazy(() => import("./pages/config"));

const routes: AppRouteRecordRaw[] = [
	{
		path: "/system",
		handle: {
			icon: createElement(SettingOutlined),
			title: "system:menu.system",
			// 负 order = 底部固定区：系统管理 pin 在侧边栏底部（2026-10-20 序轴约定）
			order: -100,
			roles: ["admin", "superadmin"],
			layout: "container",
		},
		children: [
			{
				path: "/system/user",
				Component: User,
				handle: {
					icon: createElement(UserOutlined),
					title: "system:menu.user",
					roles: ["admin"],
					permissions: [
						"permission:button:add",
						"permission:button:update",
						"permission:button:delete",
					],
				},
			},
			{
				path: "/system/role",
				Component: Role,
				handle: {
					icon: createElement(TeamOutlined),
					title: "system:menu.role",
					roles: ["admin"],
					permissions: [
						"permission:button:add",
						"permission:button:update",
						"permission:button:delete",
					],
				},
			},
			{
				path: "/system/menu",
				Component: Menu,
				handle: {
					icon: createElement(MenuOutlined),
					title: "system:menu.menu",
					roles: ["admin"],
					permissions: [
						"permission:button:add",
						"permission:button:update",
						"permission:button:delete",
					],
				},
			},
			{
				path: "/system/dept",
				Component: Dept,
				handle: {
					keepAlive: false,
					icon: createElement(ApartmentOutlined),
					title: "system:menu.dept",
					roles: ["admin"],
					permissions: [
						"permission:button:add",
						"permission:button:update",
						"permission:button:delete",
					],
				},
			},
			{
				path: "/system/oplog",
				Component: Oplog,
				handle: {
					icon: createElement(FileSearchOutlined),
					title: "system:menu.oplog",
					roles: ["admin"],
				},
			},
			{
				path: "/system/settings",
				Component: Settings,
				handle: {
					icon: createElement(SettingOutlined),
					title: "system:menu.settings",
					roles: ["admin"],
				},
			},
			{
				path: "/system/config",
				Component: Config,
				handle: {
					icon: createElement(ControlOutlined),
					title: "system:menu.config",
					// P0 探针①：GET /system/config 200 开放，与兄弟页同用 admin（非 superadmin-only）
					roles: ["admin", "superadmin"],
				},
			},
		],
	},
];

const mod: ModuleDefinition = {
	name: "system",
	description: "系统管理模块",
	version: "1.0.0",
	routes,
	i18n: {
		"zh-CN": () => import("./locales/zh-CN.json"),
		"en-US": () => import("./locales/en-US.json"),
	},
	config: {
		requiredRoles: ["admin", "superadmin"],
	},
};

export default mod;
