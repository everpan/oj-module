import type { Locator } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { enterTemplateApp } from "../fixtures/enter-template-app";

/**
 * SimpleBar 滚动条颜色须跟随明亮/暗黑模式，采用框架现有滚动条配色约定
 * （同 basic-table/styles.ts）：明亮 #eaeaea / 暗黑 #909399，不再在 global.css 硬编码。
 * 颜色由 JSSThemeProvider 的 isDark 驱动，因此必须走主题按钮切换应用主题，
 * 而不是手动改 html.dark 类。
 */
test.describe("滚动条主题适配", () => {
	test("明亮模式用 #eaeaea，暗黑模式用 #909399", async ({ page }) => {
		// 300px 视口确保主菜单溢出、SimpleBar 滚动条拇指挂载到 DOM
		await page.setViewportSize({ width: 1280, height: 300 });
		await enterTemplateApp(page);

		// header 动作顺序固定：Preferences、ThemeButton、LanguageButton…
		// ThemeButton 是 moon/sun 图标按钮，夹在设置按钮与翻译按钮之间。
		const themeButton = page.locator("header button").nth(1);

		const thumb = page.locator(".simplebar-scrollbar").first();
		await expect(thumb).toBeAttached({ timeout: 10_000 });
		const thumbColor = () => thumb.evaluate(el =>
			getComputedStyle(el, "::before").backgroundColor,
		);

		// 确保从明亮模式起步（主题为 auto 时按系统偏好，CI 默认 light）
		async function ensureLight() {
			for (let i = 0; i < 2; i++) {
				if (await page.evaluate(() => document.documentElement.classList.contains("dark"))) {
					await themeButton.click();
					await page.waitForTimeout(200);
				}
				else {
					break;
				}
			}
		}
		await ensureLight();
		await expect.poll(thumbColor).toBe("rgb(234, 234, 234)"); // #eaeaea，明亮

		await themeButton.click();
		await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
		await expect.poll(thumbColor).toBe("rgb(144, 147, 153)"); // #909399，暗黑
	});

	test("底槽原生滚动条同样跟随主题：明亮 #eaeaea，暗黑 #909399", async ({ page }) => {
		// 底部「系统管理」是原生 overflow-y-auto，浏览器原生滚动条在暗黑模式下默认白色；
		// layout-sidebar/style.ts 用 JSS 的 isDark 显式指定 scrollbar-color。
		await page.setViewportSize({ width: 1280, height: 500 });
		await enterTemplateApp(page, { username: "superadmin" });
		await page.goto("/home");
		await page.waitForTimeout(700);

		const themeButton = page.locator("header button").nth(1);
		const bottomScrollbarColor = () => page.evaluate(() => {
			const bottom = document.querySelector("aside > div.min-h-0") as HTMLElement;
			return getComputedStyle(bottom).scrollbarColor;
		});
		async function ensureLight() {
			for (let i = 0; i < 2; i++) {
				if (await page.evaluate(() => document.documentElement.classList.contains("dark"))) {
					await themeButton.click();
					await page.waitForTimeout(200);
				}
				else {
					break;
				}
			}
		}
		await ensureLight();
		// #eaeaea transparent → "rgb(234, 234, 234) rgba(0, 0, 0, 0)"
		await expect.poll(bottomScrollbarColor).toContain("rgb(234, 234, 234)");

		await themeButton.click();
		await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(true);
		// #909399 transparent → "rgb(144, 147, 153) rgba(0, 0, 0, 0)"
		await expect.poll(bottomScrollbarColor).toContain("rgb(144, 147, 153)");
	});

	test("上方菜单先展开、底部菜单后展开挤压后，上方菜单滚动条常显可滚", async ({ page }) => {
		// 复现用户场景（2026-12-16）：上方菜单先展开，底部「系统管理」后展开，
		// 底槽挤压上方菜单导致其溢出；此时上方菜单必须显示滚动条（autoHide=false），
		// 否则被遮挡的子菜单项无法发现/滚动到。
		await page.setViewportSize({ width: 1280, height: 500 });
		await enterTemplateApp(page, { username: "superadmin" });

		// 关掉手风琴，允许上下菜单同时展开
		await page.evaluate(() => {
			for (const key of Object.keys(localStorage)) {
				if (!key.includes("preferences"))
					continue;
				try {
					const value = JSON.parse(localStorage.getItem(key)!);
					if (value?.state && "accordion" in value.state) {
						value.state.accordion = false;
						localStorage.setItem(key, JSON.stringify(value));
					}
				}
				catch {}
			}
		});
		await page.reload();
		await page.waitForTimeout(800);

		// 1) 先展开上方菜单「个人中心」
		const upperTitle = page.locator("aside > div.flex-1 .ant-menu-submenu-title")
			.filter({ hasText: "个人中心" })
			.first();
		if (await upperTitle.count()) {
			await upperTitle.evaluate(el => (el as HTMLElement).click());
			await page.waitForTimeout(350);
		}

		// 2) 再逐层展开底部「系统管理」全部子菜单
		const closedBottom = page.locator("aside > div.min-h-0 .ant-menu-submenu:not(.ant-menu-submenu-open) > .ant-menu-submenu-title");
		const clicked = new Set<string>();
		for (let guard = 0; guard < 30; guard++) {
			const n = await closedBottom.count();
			if (n === 0)
				break;
			let target: Locator | null = null;
			for (let i = 0; i < n; i++) {
				const candidate = closedBottom.nth(i);
				const text = ((await candidate.textContent()) ?? "").trim();
				if (!clicked.has(text)) {
					clicked.add(text);
					target = candidate;
					break;
				}
			}
			if (!target)
				break;
			await target.evaluate(el => (el as HTMLElement).click());
			await page.waitForTimeout(300);
		}

		const upper = () => page.evaluate(() => {
			const wrap = document.querySelector("aside > div.flex-1") as HTMLElement;
			const scroller = wrap?.querySelector(".simplebar-content-wrapper") as HTMLElement;
			const visibleThumb = wrap?.querySelector(".simplebar-scrollbar.simplebar-visible") as HTMLElement;
			return {
				overflow: (scroller?.scrollHeight ?? 0) > (scroller?.clientHeight ?? 0),
				visibleThumb: !!visibleThumb,
			};
		});
		await expect.poll(upper).toEqual({ overflow: true, visibleThumb: true });
	});

	test("先展开基础管理、后展开方案市场时，上方菜单滚动条仍出现", async ({ page }) => {
		// 复现用户场景（2026-12-16）：底槽「基础管理」先展开挤压主菜单，
		// 之后主菜单「方案市场」再展开。antd 子菜单靠 inline style 动画增高，
		// SimpleBar 自带 observer 漏更新，track 一直 hidden、看不到滚动条。
		// Scrollbar 组件额外监听子树 style/class 变更并 force recalculate 兜底。
		await page.setViewportSize({ width: 1280, height: 500 });
		await enterTemplateApp(page, { username: "superadmin" });
		await page.goto("/home");
		await page.waitForTimeout(700);
		await page.evaluate(() => {
			for (const key of Object.keys(localStorage)) {
				if (!key.includes("preferences"))
					continue;
				try {
					const value = JSON.parse(localStorage.getItem(key)!);
					if (value?.state && "accordion" in value.state) {
						value.state.accordion = false;
						localStorage.setItem(key, JSON.stringify(value));
					}
				}
				catch {}
			}
		});
		await page.reload();
		await page.waitForTimeout(800);

		const bottom = page.locator("aside > div.min-h-0");
		const systemTitle = bottom.locator(".ant-menu-submenu-title").filter({ hasText: "系统管理" }).first();
		if (await systemTitle.count()) {
			await systemTitle.evaluate(el => (el as HTMLElement).click());
			await page.waitForTimeout(400);
		}
		const basicTitle = bottom.locator(".ant-menu-submenu-title").filter({ hasText: "基础管理" }).first();
		if (await basicTitle.count()) {
			await basicTitle.evaluate(el => (el as HTMLElement).click());
			await page.waitForTimeout(400);
		}

		const marketTitle = page.locator("aside > div.flex-1 .ant-menu-submenu-title")
			.filter({ hasText: "方案市场" })
			.first();
		if (await marketTitle.count()) {
			await marketTitle.evaluate(el => (el as HTMLElement).click());
			await page.waitForTimeout(700);
		}

		const upper = () => page.evaluate(() => {
			const wrap = document.querySelector("aside > div.flex-1") as HTMLElement;
			const scroller = wrap?.querySelector(".simplebar-content-wrapper") as HTMLElement;
			const track = wrap?.querySelector(".simplebar-track.simplebar-vertical") as HTMLElement;
			const thumb = track?.querySelector(".simplebar-scrollbar") as HTMLElement;
			return {
				overflow: (scroller?.scrollHeight ?? 0) > (scroller?.clientHeight ?? 0),
				trackVisible: track ? getComputedStyle(track).visibility === "visible" : false,
				thumbHeight: Math.round(thumb?.getBoundingClientRect().height ?? 0),
			};
		});
		await expect.poll(async () => (await upper()).overflow).toBe(true);
		await expect.poll(async () => (await upper()).trackVisible).toBe(true);
		await expect.poll(async () => (await upper()).thumbHeight).toBeGreaterThan(0);
	});
});
