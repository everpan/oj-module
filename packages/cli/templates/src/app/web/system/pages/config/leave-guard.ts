import { useTabKey, useTabsStore } from "@oj-module/runtime";
// 配置页脏态离开守卫（T14，设计 §4.4）：本地有未 PUT 草稿时三路把关——
// ① 路由离开（React Router useBlocker；本 app 经 createBrowserRouter/createHashRouter
//    创建，均为 data router，支持 blocker）
// ② tabbar 关 tab / tabbar「刷新」（tabs store 的 beforeClose 注册契约：刷新会丢
//    KeepAlive 缓存节点 = 页面 unmount 丢草稿，与关闭同受 beforeClose 把关；
//    keepAlive 保活下草稿跨页存活，页面隐藏时守卫仍须生效——守卫读活值 ref）
// ③ 浏览器刷新/关闭（beforeunload）
// 确认离开 = 清草稿放行（并同步落 dirtyRef：proceed 重评 / 关闭后回退导航会再过守卫，
// 不同步会二次弹窗）；取消 = 停留。hook 独立于组件文件（react-refresh 门禁）。
import { App } from "antd";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { useBlocker } from "react-router";

// 纯函数：仅本地有草稿且路径真正变化才拦（同路径 search/hash 变化放行）
export function shouldBlock(isLocalDirty: boolean, currentPath: string, nextPath: string): boolean {
	return Boolean(isLocalDirty) && currentPath !== nextPath;
}

export function useConfigLeaveGuard(isLocalDirty: boolean, clearEdits: () => void): void {
	const { modal } = App.useApp();
	const { t } = useTranslation();
	const tabKey = useTabKey();
	// 守卫回调在路由器/闭包长生命周期中执行，state 直读会过期（同 config-view dirtyRef 姿势）
	const dirtyRef = useRef(isLocalDirty);
	const clearRef = useRef(clearEdits);
	useEffect(() => {
		dirtyRef.current = isLocalDirty;
		clearRef.current = clearEdits;
	}, [isLocalDirty, clearEdits]);

	const confirmProps = useMemo(() => ({
		title: t("system:config.leaveGuardTitle"),
		content: t("system:config.leaveGuardContent"),
		okText: t("system:config.leaveGuardLeave"),
		cancelText: t("system:config.confirmCancel"),
	}), [t]);

	// ② 关 tab / 刷新守卫：确认离开的裁决（Promise 化供 tabs store beforeClose 契约 await）
	const confirmLeave = useCallback((): Promise<boolean> => new Promise((resolve) => {
		modal.confirm({
			...confirmProps,
			onOk: () => {
				dirtyRef.current = false;
				clearRef.current();
				resolve(true);
			},
			onCancel: () => resolve(false),
		});
	}), [modal, confirmProps]);

	// ① 路由离开守卫；confirmLeave 的 onOk 已同步落 dirtyRef=false，
	// proceed 重评 shouldBlock 时已 clean，不会二次弹窗
	const blocker = useBlocker(({ currentLocation, nextLocation }) =>
		shouldBlock(dirtyRef.current, currentLocation.pathname, nextLocation.pathname));
	useEffect(() => {
		if (blocker.state !== "blocked")
			return;
		const instance = modal.confirm({
			...confirmProps,
			onOk: () => {
				dirtyRef.current = false;
				clearRef.current();
				blocker.proceed();
			},
			onCancel: () => blocker.reset(),
		});
		return () => instance.destroy();
	}, [blocker, modal, confirmProps]);

	// ② beforeClose 注册（addTab 注册语义：concat + 按引用去重；keep-alive 重挂载不叠加）
	useEffect(() => {
		const store = useTabsStore.getState();
		store.addTab(tabKey, {
			beforeClose: () => {
				if (!dirtyRef.current)
					return true;
				return confirmLeave();
			},
		});
		// shortcut: 卸载清理仅在页签仍存在时置 null——addTab 对不存在的 key 是创建语义，
		// 无条件清理会把刚关闭（已确认）的页签以空壳复活（幽灵 tab）；null 清全部守卫，
		// 本页签的守卫仅本页注册，无误伤
		return () => {
			if (useTabsStore.getState().openTabs.has(tabKey))
				store.addTab(tabKey, { beforeClose: null });
		};
	}, [tabKey, confirmLeave]);

	// ③ 浏览器刷新/关闭：keepalive 冻结下 effect 不重挂不重复注册，
	// 缓存页（隐藏）的草稿在任意页面刷新时同样受保护
	useEffect(() => {
		if (!isLocalDirty)
			return;
		const handler = (e: BeforeUnloadEvent) => {
			e.preventDefault();
		};
		window.addEventListener("beforeunload", handler);
		return () => window.removeEventListener("beforeunload", handler);
	}, [isLocalDirty]);
}
