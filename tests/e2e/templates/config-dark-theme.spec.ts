import { expect, test } from "@playwright/test";

import { enterTemplateApp } from "../fixtures/enter-template-app";

/**
 * 配置管理页「段列表」暗黑模式背景防护（2026-12-16 真机缺陷回填）。
 *
 * 缺陷：antd v6 的 <Menu> 明/暗由 theme prop 显式决定（默认 light），不随
 * darkAlgorithm 自动切换；模块页段列表未传 theme，暗黑模式下停留在
 * ant-menu-light（白底 rgb(255,255,255)），形成白条。修复：config-view.tsx
 * 用框架 usePreferences().isDark 给段列表 Menu 传 theme="dark"（与框架
 * layout-menu/index.tsx:171 同口径），不硬编码颜色。
 *
 * 断言口径：段列表 Menu 以 `min-h-0 flex-1 overflow-auto` 类簇区别于侧边栏菜单，
 * 暗黑下必须带 ant-menu-dark 类且背景为深色（非白）。
 *
 * 前置说明：段列表仅 DSN 模式（cfg.dsn_mode 为真）渲染；templates e2e webServer 起的是
 * YAML 模式站点（按设计渲染 yamlModeHint Empty），故本用例拦截 `_system/config` 注入
 * dsn_mode: true 使段列表按真实 doc 渲染，仅测 Menu 主题切换、不改生产分支逻辑。
 */
test.describe("配置管理段列表主题适配", () => {
	test("暗黑模式下段列表 Menu 使用深色背景（不再白底）", async ({ page }) => {
		await enterTemplateApp(page, { username: "superadmin" });
		await page.route("**/_system/config", async (route) => {
			if (route.request().method() !== "GET")
				return route.continue();
			const resp = await route.fetch();
			const body = await resp.json().catch(() => null) as { data?: Record<string, unknown> } | null;
			if (body?.data && typeof body.data.doc === "object" && body.data.doc !== null) {
				body.data.dsn_mode = true;
				return route.fulfill({ response: resp, body: JSON.stringify(body) });
			}
			return route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					code: 0,
					message: "ok",
					data: { dsn_mode: true, generation: 1, apply_status: "idle", doc: { server: { host: "127.0.0.1" }, database: { pool_size: 10 } } },
				}),
			});
		});
		await page.goto("/system/framework/config");
		const sectionMenu = page.locator(".ant-menu-root.min-h-0.flex-1.overflow-auto").first();
		await expect(sectionMenu).toBeVisible({ timeout: 15_000 });

		const themeButton = page.locator("header button").nth(1);
		// 从明亮起步（auto 主题随系统偏好）
		for (let i = 0; i < 2; i++) {
			if (await page.evaluate(() => document.documentElement.classList.contains("dark"))) {
				await themeButton.click();
				await page.waitForTimeout(200);
			}
			else {
				break;
			}
		}
		await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(false);
		// 明亮基线：ant-menu-light + 白底（确认选中正确的 Menu 实例）
		await expect(sectionMenu).toHaveClass(/ant-menu-light/);
		const lightBg = await sectionMenu.evaluate(el => getComputedStyle(el).backgroundColor);
		expect(lightBg).toBe("rgb(255, 255, 255)");

		// 切到暗黑：主题按钮切换（段列表 Menu 的 theme 由 usePreferences().isDark 驱动，
		// antd v6 不会随 darkAlgorithm 自动切 Menu 明暗类）
		await themeButton.click();
		await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
		// Menu 必须切到 ant-menu-dark，背景为深色 token（非白）
		await expect.poll(() => sectionMenu.getAttribute("class")).toContain("ant-menu-dark");
		await expect.poll(() => sectionMenu.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe("rgb(255, 255, 255)");
	});
});
