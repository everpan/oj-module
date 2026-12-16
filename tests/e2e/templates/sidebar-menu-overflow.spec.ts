import type { Locator } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { enterTemplateApp } from "../fixtures/enter-template-app";

/**
 * 主菜单与底部固定菜单同时展开时，底部不能把主菜单压成零高度。
 * 空间不足由两块各自滚动承担，outer aside 不整体滚动、不互相覆盖。
 */
test.describe("侧边栏双菜单滚动", () => {
	test("小视口同时展开后主菜单仍有滚动视口，底部菜单独立滚动", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 300 });
		// superadmin：主区有「方案市场」子菜单（2026-12-09 publisher 角色门禁后 admin 不可见），
		// 底部固定区有「系统管理」子菜单（2026-11-08 三级菜单收敛后子页扁平挂在它下面）。
		await enterTemplateApp(page, { username: "superadmin" });

		// 菜单结构两次演进（6d909188 三级菜单 / 3e6a2194 publisher 门禁）后不再有三个主区子菜单，
		// 硬编码名称必过期——点开当前用户可见的全部子菜单（含嵌套），语义不变：全展开后主/底区互不挤压。
		// 两个结构性事实（2026-12-10 探针脚本实锤）：
		// 1. 主菜单是 accordion（layout-menu openChange 收一开会，preferences.accordion 默认开）——
		//    「全部同时展开」不可达，主区恒只留最后点开的一个；底部固定区是独立 Menu，与主区互斥共存；
		// 2. 子菜单标题是切换开关，嵌套标题要父级展开后才入 DOM，且 motion 期间连点会被吞——
		//    每点一次等 300ms 再枚举剩余闭合标题（无等待连点的三次实测：open 数 1/2/1 漂移）。
		const titles = page.locator("aside .ant-menu-submenu-title");
		const titleCount = await titles.count();
		expect(titleCount).toBeGreaterThanOrEqual(2); // 主区 + 底部固定区各至少一个
		const closedTitle = page.locator("aside .ant-menu-submenu:not(.ant-menu-submenu-open) > .ant-menu-submenu-title");
		// accordion 会把先点开的同级再合上——若每轮都点 DOM 序第一个闭合标题，会在
		// 主区两个标题间乒乓、永远轮不到底部（2026-12-10 探针实锤：iter 序列 个人中心→
		// 方案市场→个人中心→…）。按「每个标题最多点一次」推进，底部与嵌套标题才轮得到。
		const clicked = new Set<string>();
		for (let guard = 0; guard < titleCount * 3; guard++) {
			const closedCount = await closedTitle.count();
			if (closedCount === 0)
				break;
			let target: Locator | null = null;
			for (let i = 0; i < closedCount; i++) {
				const candidate = closedTitle.nth(i);
				const text = ((await candidate.textContent()) ?? "").trim();
				if (!clicked.has(text)) {
					clicked.add(text);
					target = candidate;
					break;
				}
			}
			if (target === null)
				break; // 剩余闭合标题全都点过（accordion 合上）——均已尝试，终止
			// HTMLElement.click() 直发事件，绕过 actionability 对 300px 视口内遮挡区域的等待
			await target.evaluate(el => (el as HTMLElement).click());
			await page.waitForTimeout(300);
		}

		const openSubmenus = page.locator("aside .ant-menu-submenu-open");
		// accordion 下主区只保留 1 个展开，底部可挂多个——断言下界而非恒等 titleCount：
		// 菜单再演进（增删子菜单）时，下面的几何/滚动断言才是本用例主角。
		expect(await openSubmenus.count()).toBeGreaterThanOrEqual(2);
		await expect(openSubmenus.last().locator(":scope > ul")).toBeVisible();
		await expect.poll(() => page.locator("aside").evaluate(aside =>
			aside.getAnimations({ subtree: true }).length,
		)).toBe(0);

		const main = page.locator("aside > div.flex-1");
		const mainScroller = main.locator(".simplebar-content-wrapper");
		const geometry = await main.evaluate((mainEl) => {
			const bottomEl = mainEl.nextElementSibling;
			const scroller = mainEl.querySelector(".simplebar-content-wrapper");
			if (!(bottomEl instanceof HTMLElement) || !(scroller instanceof HTMLElement))
				throw new Error("侧栏主/底菜单结构不完整");
			const mainRect = mainEl.getBoundingClientRect();
			const bottomRect = bottomEl.getBoundingClientRect();
			const bottomStyle = getComputedStyle(bottomEl);
			return {
				mainHeight: mainRect.height,
				mainClientHeight: scroller.clientHeight,
				mainScrollHeight: scroller.scrollHeight,
				bottomClientHeight: bottomEl.clientHeight,
				bottomScrollHeight: bottomEl.scrollHeight,
				bottomOverflowY: bottomStyle.overflowY,
				overlap: Math.max(0, Math.min(mainRect.bottom, bottomRect.bottom) - Math.max(mainRect.top, bottomRect.top)),
				asideClientHeight: mainEl.parentElement?.clientHeight,
				asideScrollHeight: mainEl.parentElement?.scrollHeight,
			};
		});

		expect(geometry.mainHeight).toBeGreaterThanOrEqual(40);
		expect(geometry.mainClientHeight).toBeGreaterThanOrEqual(40);
		expect(geometry.mainScrollHeight).toBeGreaterThan(geometry.mainClientHeight);
		expect(geometry.bottomScrollHeight).toBeGreaterThan(geometry.bottomClientHeight);
		expect(["auto", "scroll"]).toContain(geometry.bottomOverflowY);
		expect(geometry.overlap).toBe(0);
		expect(geometry.asideScrollHeight).toBe(geometry.asideClientHeight);

		await mainScroller.evaluate((el) => {
			el.scrollTop = el.scrollHeight;
		});
		await expect.poll(() => mainScroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
	});

	/**
	 * 2026-12-16 真机回归：非手风琴模式下把底部「系统管理」全部展开（框架管理 11 个子页），
	 * 底槽曾无高度上限，flex 会把主菜单压到 min-h-10（40px）——SimpleBar 滚动条在 40px
	 * 视口里不可用，上方主菜单看不到也选不到。底槽封顶 50% 后主菜单恒留约半屏可视区。
	 */
	test("底槽全展开时主菜单仍保留可滚动的可视区（非手风琴）", async ({ page }) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await enterTemplateApp(page, { username: "superadmin" });

		// 关手风琴：preferences 的 zustand key 带宿主版本前缀，动态发现避免版本漂移写死
		await page.evaluate(() => {
			const key = Object.keys(localStorage).find(k => k.endsWith("-preferences"));
			if (!key)
				return;
			const data = JSON.parse(localStorage.getItem(key)!);
			data.state.accordion = false;
			localStorage.setItem(key, JSON.stringify(data));
		});
		await page.reload();
		await expect(page.locator("aside .ant-menu-submenu-title").first()).toBeVisible({ timeout: 20_000 });
		await page.waitForTimeout(300);

		// 迭代点开所有（含新出现的嵌套）子菜单标题，直到没有闭合项——底部区因此撑到最高
		const closedTitle = page.locator("aside .ant-menu-submenu:not(.ant-menu-submenu-open) > .ant-menu-submenu-title");
		for (let guard = 0; guard < 40; guard++) {
			if (await closedTitle.count() === 0)
				break;
			await closedTitle.first().evaluate(el => (el as HTMLElement).click());
			await page.waitForTimeout(300);
		}

		// 压到 400px 视口：底槽封顶 50%（200px），主菜单仍留 >100px 可滚动视口
		await page.setViewportSize({ width: 1280, height: 400 });
		await page.waitForTimeout(400);

		const geometry = await page.locator("aside").evaluate((aside) => {
			const main = aside.querySelector("div.flex-1");
			const bottom = main?.nextElementSibling;
			const scroller = main?.querySelector(".simplebar-content-wrapper");
			if (!(main instanceof HTMLElement) || !(bottom instanceof HTMLElement) || !(scroller instanceof HTMLElement))
				throw new Error("侧栏主/底菜单结构不完整");
			return {
				mainHeight: main.getBoundingClientRect().height,
				mainClientHeight: scroller.clientHeight,
				mainScrollHeight: scroller.scrollHeight,
				bottomHeight: bottom.getBoundingClientRect().height,
				bottomMaxHeight: getComputedStyle(bottom).maxHeight,
				bottomOverflowY: getComputedStyle(bottom).overflowY,
			};
		});

		// 核心：主菜单不再被压成 40px 条带，保留可滚动、可选中的可视区
		expect(geometry.mainHeight).toBeGreaterThanOrEqual(100);
		expect(geometry.mainScrollHeight).toBeGreaterThan(geometry.mainClientHeight);
		// 底槽封顶且自身滚动，剩余空间让给主菜单
		expect(geometry.bottomHeight).toBeLessThanOrEqual(210);
		expect(geometry.bottomOverflowY).toBe("auto");

		const mainScroller = page.locator("aside > div.flex-1 .simplebar-content-wrapper");
		await mainScroller.evaluate((el) => {
			el.scrollTop = el.scrollHeight;
		});
		await expect.poll(() => mainScroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
	});
});
