import { expect, test } from "@playwright/test";

import { enterTemplateApp } from "../fixtures/enter-template-app";

/**
 * 顶部导航下拉：首次点击父菜单即可展开，不再有 antd 默认 hover 触发 + 300ms 动画
 * 造成的「第一次点不弹、再点才弹」（2026-12-16 真机反馈）。
 */
test.describe("顶部导航下拉", () => {
	test("首次点击父菜单即刻展开下拉（无 hover、无动画延迟）", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 700 });
		await enterTemplateApp(page, { username: "superadmin" });

		// 切到顶部导航：preferences 的 zustand key 带宿主版本前缀，动态发现避免版本漂移写死
		await page.evaluate(() => {
			const key = Object.keys(localStorage).find(k => k.endsWith("-preferences"));
			if (!key)
				return;
			const data = JSON.parse(localStorage.getItem(key)!);
			data.state.navigationStyle = "top-navigation";
			localStorage.setItem(key, JSON.stringify(data));
		});
		await page.reload();
		await expect(page.locator("header .ant-menu-submenu-title").first()).toBeVisible({ timeout: 20_000 });
		await page.waitForTimeout(400);

		// 鼠标先移开，避免 Playwright click 自带的 hover 干扰；纯点击触发
		await page.mouse.move(0, 0);
		const parent = page.locator("header .ant-menu-submenu-title", { hasText: "个人中心" }).first();
		const box = await parent.boundingBox();
		expect(box).not.toBeNull();
		await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);

		// 首次点击后立刻可见：open 类即刻加上，弹出层随即出现。
		// 超时取 1000ms 给 CI 留调度余量（旧 hover+动画行为首点根本不弹，再点才弹，不靠这 1000ms 蒙混）。
		await expect(page.locator("header .ant-menu-submenu-open")).toHaveCount(1, { timeout: 1000 });
		await expect(page.locator(".ant-menu-submenu-popup").first()).toBeVisible({ timeout: 1000 });
	});
});
