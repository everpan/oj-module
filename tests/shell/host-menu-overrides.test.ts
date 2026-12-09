import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { PROJECT_ROOT } from "../helpers/paths";

/**
 * UC-2 菜单覆盖表在宿主链的加载时序（2026-12-09 回归）。
 *
 * 宿主链（shell host.tsx）没有 AuthGuard：auth-guard 里「await loadMenuOverrides()
 * 后才消费 getRoutes()」的时序覆盖不到宿主。若 Boot（loadAll 尾部 setAccessStore）
 * 与 token 变化重登记两处都不先拉覆盖表，module-loader 的 menuOverrides 恒为空表，
 * applyMenuOverride 无覆盖可套——菜单管理页保存的顺序/可见性要硬刷新才生效
 * （且页面提示「刷新后生效」，用户刷新后依旧不生效，无法自救）。
 *
 * 静态断言兜住两处调用点：谁删了哪一处，测试即红。
 */
const HOST = path.join(PROJECT_ROOT, "packages/cli/shell/src/host.tsx");

describe("宿主链菜单覆盖表加载时序（UC-2）", () => {
	const src = fs.readFileSync(HOST, "utf-8");

	it("boot 阶段在 loadAll 之前拉取覆盖表", () => {
		// Boot 段锚点用 lastIndexOf：token 订阅段在文件更早处，也有 hydrate 字样
		const hydrate = src.lastIndexOf("await hydrateUser();");
		const overrides = src.lastIndexOf("await fetchMenuOverrides();");
		const loadAll = src.indexOf("await loadAll(manifest);");
		expect(hydrate, "hydrateUser 调用点消失").toBeGreaterThan(-1);
		expect(overrides, "Boot 缺 fetchMenuOverrides").toBeGreaterThan(-1);
		expect(loadAll, "loadAll 调用点消失").toBeGreaterThan(-1);
		expect(overrides).toBeGreaterThan(hydrate);
		expect(overrides).toBeLessThan(loadAll);
	});

	it("token 变化重登记在 setAccessStore 之前拉取覆盖表", () => {
		const sub = src.indexOf("useAuthStore.subscribe");
		expect(sub).toBeGreaterThan(-1);
		const body = src.slice(sub);
		const overrides = body.indexOf("await fetchMenuOverrides();");
		const setAccess = body.indexOf("setAccessStore(getRoutes())");
		expect(overrides, "token 变化链缺 fetchMenuOverrides").toBeGreaterThan(-1);
		expect(setAccess).toBeGreaterThan(-1);
		expect(overrides).toBeLessThan(setAccess);
	});
});
