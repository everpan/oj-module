import type { MenuProps } from "antd";
import {
	CloseOutlined,
	RedoOutlined,
	SwapOutlined,
	VerticalAlignBottomOutlined,
	VerticalAlignMiddleOutlined,
	VerticalAlignTopOutlined,
} from "@ant-design/icons";
import { useKeepAliveContext } from "keepalive-for-react";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router";

import { removeTrailingSlash } from "#src/router/utils/remove-trailing-slash";
import { useTabsStore } from "#src/store/tabs";

/**
 * 标签页操作的键值对象
 * @readonly
 * @enum {string}
 * @property {string} REFRESH - 重新加载当前标签页
 * @property {string} CLOSE - 关闭当前标签页
 * @property {string} CLOSE_RIGHT - 关闭右侧标签页
 * @property {string} CLOSE_LEFT - 关闭左侧标签页
 * @property {string} CLOSE_OTHERS - 关闭其他标签页
 * @property {string} CLOSE_ALL - 关闭所有标签页
 */
export const TabActionKeys = {
	REFRESH: "refresh",
	CLOSE: "close",
	CLOSE_RIGHT: "closeRight",
	CLOSE_LEFT: "closeLeft",
	CLOSE_OTHERS: "closeOthers",
	CLOSE_ALL: "closeAll",
} as const;

export type TabActionKey = typeof TabActionKeys[keyof typeof TabActionKeys];

/**
 * 自定义钩子，用于处理标签页的下拉菜单
 * @returns {[Function, Function]} 返回一个元组，包含菜单项生成函数和菜单点击处理函数
 */
export function useDropdownMenu(homePath: string) {
	const { t } = useTranslation();
	const {
		openTabs,
		activeKey,
		removeTab,
		closeLeftTabs,
		closeRightTabs,
		closeOtherTabs,
		closeAllTabs,
		runBeforeClose,
		setIsRefresh,
	} = useTabsStore();
	const { refresh } = useKeepAliveContext();
	/**
	 * 生成菜单项
	 * @param {string} tabKey - 当前标签页的键
	 * @returns {MenuProps["items"]} 菜单项配置
	 */
	const items = useCallback((tabKey: string): MenuProps["items"] => {
		const isOnlyTab = openTabs.size === 2 && openTabs.has(homePath);
		const isLastTab = Array.from(openTabs.keys()).pop() === tabKey;
		return [
			{
				key: TabActionKeys.REFRESH,
				icon: <RedoOutlined rotate={270} />,
				label: t("preferences.tabbar.contextMenu.refresh"),
				disabled: activeKey !== tabKey,
			},
			{
				key: TabActionKeys.CLOSE,
				icon: <CloseOutlined />,
				label: t("preferences.tabbar.contextMenu.close"),
				disabled: tabKey === homePath,
			},
			{ type: "divider" },
			{
				key: TabActionKeys.CLOSE_LEFT,
				icon: <VerticalAlignBottomOutlined rotate={90} />,
				label: t("preferences.tabbar.contextMenu.closeLeft"),
				disabled: tabKey === homePath || isOnlyTab,
			},
			{
				key: TabActionKeys.CLOSE_RIGHT,
				icon: <VerticalAlignTopOutlined rotate={90} />,
				label: t("preferences.tabbar.contextMenu.closeRight"),
				disabled: tabKey === homePath || isOnlyTab || isLastTab,
			},
			{ type: "divider" },
			{
				key: TabActionKeys.CLOSE_OTHERS,
				icon: <VerticalAlignMiddleOutlined rotate={90} />,
				label: t("preferences.tabbar.contextMenu.closeOthers"),
				disabled: tabKey === homePath || isOnlyTab,
			},
			{
				key: TabActionKeys.CLOSE_ALL,
				icon: <SwapOutlined />,
				label: t("preferences.tabbar.contextMenu.closeAll"),
				disabled: tabKey === homePath,
			},
		];
	}, [t, activeKey, openTabs, homePath]);

	/**
	 * 定义菜单操作与对应的处理函数
	 */
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const actions = useMemo(() => ({
		[TabActionKeys.REFRESH]: async (currentPath: string) => {
			// §4.4 离开守卫：刷新丢弃 KeepAlive 缓存节点（页面 unmount 丢页面态），
			// 与关闭同受页签 beforeClose 把关（复用 tabs store 的同一守卫）
			if (!(await runBeforeClose(currentPath)))
				return;
			// 刷新 KeepAlive 缓存的页面
			refresh(currentPath);
			// 重新渲染页面
			setIsRefresh(true);
		},
		// 关闭的页签可能正是当前路由而 activeKey 在别家（预览类页签 addTab 不激活）：
		// 移除后路由仍停在已关闭页面上（内容/菜单高亮卡死）——此时导航到活动页签。
		//
		// 判定「被关 tab 是否当前显示页」不能用 useLocation().pathname：预览页签在
		// KeepAlive 缓存树里，tabbar 虽在缓存树外，但 302/程序化导航与 React 渲染存在时序差，
		// useLocation 的值可能滞后于真实地址——用户点「不保存」关闭预览页时，pathname 仍是
		// 来源页（网盘），于是 pathname===nodeKey 不成立、不导航，路由停在已关闭的预览页，
		// 页面标题退化为活动 tab（网盘）。改用 window.location.pathname（浏览器真实地址，
		// 不受 React 渲染时序/KeepAlive 影响）判定，确保关掉当前页必导航到活动页签。
		[TabActionKeys.CLOSE]: async (nodeKey: string) => {
			await removeTab(nodeKey, homePath);
			// window.location.pathname 是 URL 编码的（中文路径如「商机」→ %E5%95%86%E6%9C%BA），
			// 而 tab key（useLocation/react-router 口径）是解码后的——比较前必须 decodeURIComponent 归一，
			// 否则中文路径的预览页签关闭时判断失败、不导航（用户「CSV 预览」场景正是中文名）。
			const realPathname = typeof window !== "undefined" ? window.location.pathname : pathname;
			const normalize = (p: string) => {
				try {
					return removeTrailingSlash(decodeURIComponent(p));
				}
				catch {
					return removeTrailingSlash(p);
				}
			};
			if (normalize(realPathname) === normalize(nodeKey)) {
				const { activeKey, openTabs } = useTabsStore.getState();
				const target = openTabs.has(activeKey)
					? activeKey + (openTabs.get(activeKey)?.historyState?.search ?? "")
					: homePath;
				navigate(target);
			}
		},
		[TabActionKeys.CLOSE_RIGHT]: closeRightTabs,
		[TabActionKeys.CLOSE_LEFT]: (nodeKey: string) => closeLeftTabs(nodeKey, homePath),
		[TabActionKeys.CLOSE_OTHERS]: (nodeKey: string) => closeOtherTabs(nodeKey, homePath),
		[TabActionKeys.CLOSE_ALL]: () => closeAllTabs(homePath),
	}), [refresh, setIsRefresh, runBeforeClose, removeTab, closeRightTabs, closeLeftTabs, closeOtherTabs, closeAllTabs, pathname, navigate, homePath]);

	/**
	 * 处理菜单点击事件
	 * @param {string} menuKey - 被点击的菜单项键
	 * @param {string} nodeKey - 当前标签页的键
	 */
	const onClickMenu = useCallback((menuKey: string, nodeKey: string) => {
		const action = actions[menuKey as keyof typeof actions];
		if (action) {
			action(nodeKey);
		}
	}, [actions]);

	return [items, onClickMenu] as const;
}
