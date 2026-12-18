import type { MenuProps } from "antd";
import type { MenuItemType } from "./types";

import { Menu } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useMatches } from "react-router";

import { useDeviceType } from "#src/hooks/use-device-type";
import { usePreferences } from "#src/hooks/use-preferences";

import { useAccessStore } from "#src/store/access";
import { cn } from "#src/utils/cn";

import { useStyles } from "./style";
import { getParentKeys, resolveSelectedKeys } from "./utils";

interface LayoutMenuProps {
	mode?: MenuProps["mode"]
	/**
	 * 控制是否自动展开当前路由对应的菜单项
	 *
	 * Why?
	 * 注意：当菜单模式为顶部导航模式，菜单 mode 为 horizontal，初次进入页面时，菜单不应自动展开，可以指定 autoExpandCurrentMenu 为 false 关闭自动展开功能
	 * @see https://github.com/user-attachments/assets/705ae01d-db7f-4f42-b4dd-66adba0dd68f
	 */
	autoExpandCurrentMenu?: boolean
	menus?: MenuItemType[]
	handleMenuSelect?: (key: string, mode: MenuProps["mode"]) => void
}

const emptyArray: MenuItemType[] = [];
export default function LayoutMenu({
	mode = "inline",
	autoExpandCurrentMenu,
	handleMenuSelect,
	menus = emptyArray,
}: LayoutMenuProps) {
	const classes = useStyles();
	const matches = useMatches();
	const wholeMenus = useAccessStore(state => state.wholeMenus);
	const bottomMenus = useAccessStore(state => state.bottomMenus);
	const { sidebarCollapsed, sidebarTheme, isDark, accordion } = usePreferences();
	const [openKeys, setOpenKeys] = useState<string[]>([]);
	const { isMobile } = useDeviceType();

	const menuParentKeys = useMemo(() => {
		/* 选中态父链需覆盖双段菜单：底部固定区（如 /system）页面的高亮展开也靠它 */
		return getParentKeys([...wholeMenus, ...bottomMenus]);
	}, [wholeMenus, bottomMenus]);

	const getSelectedKeys = useMemo(
		() => resolveSelectedKeys(matches, menuParentKeys),
		[matches, menuParentKeys],
	);

	const menuInlineCollapsedProp = useMemo(() => {
		/* inlineCollapsed 只在 inline 模式可用 */
		if (mode === "inline") {
			return { inlineCollapsed: isMobile ? false : sidebarCollapsed };
		}
		return {};
	}, [mode, isMobile, sidebarCollapsed]);

	const handleOpenChange: MenuProps["onOpenChange"] = useCallback((keys) => {
		/**
		 * 1. 手风琴模式，点击菜单项，自动关闭其他菜单
		 * 2. 非手风琴模式且菜单是收起的，鼠标悬浮菜单自动关闭其他菜单
		 *
		 * 为什么不使用 antd menu 案例中的代码：
		 * @see https://ant.design/components/menu-cn#menu-demo-sider-current
		 * 原因：非手风琴模式下打开多个菜单，切换到手风琴模式下，点击菜单项，不会自动关闭其他菜单
		 */
		if (accordion || sidebarCollapsed) {
			const currentOpenKey = keys.find(key => !openKeys.includes(key));
			// open
			if (currentOpenKey !== undefined) {
				const parentKeys = menuParentKeys[currentOpenKey] || [];
				setOpenKeys([...parentKeys, currentOpenKey]);
			}
			else {
				const currentCloseKey = openKeys.find(key => !keys.includes(key));
				// close
				if (currentCloseKey) {
					setOpenKeys(menuParentKeys[currentCloseKey]);
				}
			}
		}
		else {
			setOpenKeys(keys);
		}
	}, [accordion, sidebarCollapsed, openKeys, menuParentKeys]);

	const menuOpenProps = useMemo(() => {
		// 如果开启了手风琴模式，则需要自动展开菜单
		if (autoExpandCurrentMenu) {
			return {
				openKeys,
				onOpenChange: handleOpenChange,
			};
		}
		return {};
	}, [autoExpandCurrentMenu, openKeys, handleOpenChange]);

	/**
	 * 顶部横向菜单的下拉（2026-12-16）：antd 默认 hover 触发 + 300ms 弹出动画，
	 * 首次点击父菜单要到 ~400ms 后才真正出现，用户感知为「第一次点不弹、再点才弹」。
	 * 改为点击触发并关掉弹出动画，首次点击即刻展开，行为与后续一致。
	 */
	const horizontalPopupProps = useMemo(() => {
		if (mode !== "horizontal") {
			return {};
		}
		return {
			triggerSubMenuAction: "click" as const,
			motion: { motionName: "" },
		};
	}, [mode]);

	/**
	 * 侧边菜单展开时，自动展开激活的菜单
	 * 侧边菜单收起时，自动关闭所有激活的菜单
	 * 依赖选中态内容签名而非数组/菜单树引用：首屏异步菜单归并或同路径 replace 仅重建引用、
	 * 当前路由未变时，不应把用户手动展开的分支（如底部「系统管理」）强制收起。
	 * @see https://github.com/user-attachments/assets/df2d7b63-acf4-4faa-bea6-7616b7e69621
	 */
	const selectedKeysSignature = getSelectedKeys.join("\0");
	useEffect(() => {
		// 折叠
		if (sidebarCollapsed) {
			// 有意在 effect 中同步：侧边栏折叠时清空展开项，属于外部状态驱动的重置
			// eslint-disable-next-line react/set-state-in-effect
			setOpenKeys([]);
		}
		// 展开
		else {
			// 手风琴模式，只展开当前激活的菜单
			if (accordion) {
				// eslint-disable-next-line react/set-state-in-effect
				setOpenKeys(getSelectedKeys);
			}
			// 非手风琴模式，展开所有激活的菜单
			else {
				// eslint-disable-next-line react/set-state-in-effect
				setOpenKeys((prevOpenKeys) => {
					if (prevOpenKeys.length === 0) {
						return getSelectedKeys;
					}
					return prevOpenKeys;
				});
			}
		}
		// eslint-disable-next-line react/exhaustive-deps -- 以选中 key 内容签名替代 getSelectedKeys 引用：菜单树异步重建但当前路由未变时不重置手动展开项
	}, [selectedKeysSignature, sidebarCollapsed, accordion]);

	return (
		<Menu
			/**
			 * min-w-0 flex-auto 解决在 Flex 布局中，Menu 没有按照预期响应式省略菜单
			 * @see https://ant-design.antgroup.com/components/menu#why-menu-do-not-responsive-collapse-in-flex-layout
			 */
			className={cn(
				"!border-none min-w-0 flex-auto",
				{
					/**
					 * @zh 当侧边菜单折叠时，添加背景色
					 * @en When the side menu is collapsed, add background color
					 */
					[classes.menuBackgroundColor]: sidebarCollapsed,
				},
			)}
			inlineIndent={16}
			{...menuInlineCollapsedProp}
			style={{ height: isMobile ? "100%" : "initial" }}
			mode={mode}
			theme={isDark ? "dark" : sidebarTheme}
			items={menus as MenuProps["items"]}
			{...menuOpenProps}
			{...horizontalPopupProps}
			selectedKeys={getSelectedKeys}
			/**
			 * 使用 onClick 替代 onSelect 事件，原因是当子路由激活父菜单时，点击父菜单依然可以正常导航。
			 * @see https://github.com/user-attachments/assets/cf67a973-f210-45e4-8278-08727ab1b8ce
			 */
			onClick={({ key }) => handleMenuSelect?.(key, mode)}
		/>
	);
}
