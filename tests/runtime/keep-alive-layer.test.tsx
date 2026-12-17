/**
 * KeepAliveLayer 带 query 页签缓存归属回归。
 *
 * 缺陷：cacheKey = pathname + search，而 openTabs 以 pathname 为键。旧实现用
 * `openTabs.has(node.cacheKey)` 清理已关闭页签，导致 `/office/docs?docId=…` 这类
 * 带 query 的页签在任何一次 setTableTitle / addTab 更新 openTabs 时都被当作「已关闭」
 * 销毁，页面白屏且控制台无报错。
 */

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import KeepAliveLayer from "#src/layout/keep-alive-layer";
import { usePreferencesStore } from "#src/store/preferences";
import { useTabsStore } from "#src/store/tabs";

const ENTRY = "/office/docs?docId=d1&name=a.docx";

function renderLayer() {
	const router = createMemoryRouter(
		[{ path: "/office/docs", element: <KeepAliveLayer />, children: [{ index: true, element: <div>doc-editor</div> }] }],
		{ initialEntries: [ENTRY] },
	);
	return render(<RouterProvider router={router} />);
}

describe("keepAliveLayer 带 query 页签", () => {
	beforeEach(() => {
		sessionStorage.clear();
		usePreferencesStore.setState({ tabbarEnable: true });
		useTabsStore.getState().resetTabs();
		useTabsStore.getState().addTab("/office/docs", {
			key: "/office/docs",
			label: "Word 文档",
			historyState: { search: "?docId=d1&name=a.docx", hash: "" },
		} as never);
	});

	afterEach(() => {
		cleanup();
		useTabsStore.getState().resetTabs();
	});

	it("setTableTitle 更新 openTabs 时不销毁带 query 的当前缓存；关闭页签时才销毁", async () => {
		renderLayer();
		// transition 模式下 keepalive-for-react 延迟 duration - 40ms 才挂载缓存节点
		expect(await screen.findByText("doc-editor", {}, { timeout: 2000 })).toBeTruthy();

		useTabsStore.getState().setTableTitle("/office/docs", "a.docx");
		await waitFor(() => expect(useTabsStore.getState().openTabs.get("/office/docs")?.newTabTitle).toBe("a.docx"));
		// 等待超过 keepalive transition 的 300ms 清理窗口，确认缓存节点未被误删
		await new Promise(resolve => setTimeout(resolve, 350));
		expect(screen.getByText("doc-editor")).toBeTruthy();
		expect(document.querySelector("[data-cache-key]")).not.toBeNull();

		await useTabsStore.getState().removeTab("/office/docs");
		await waitFor(() => expect(screen.queryByText("doc-editor")).toBeNull(), { timeout: 2000 });
	}, 5000);
});
