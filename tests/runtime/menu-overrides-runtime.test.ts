import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getRoutes, loadAll, setMenuOverrides, unloadModule } from "#src/module-loader";
import { useUserStore } from "#src/store/user";

import { PROJECT_ROOT } from "../helpers/paths";

/**
 * UC-2（docs/prd/202612091640）菜单覆盖表运行时应用：getRoutes() 对模块根路由
 * 按 { order?, roles? } 合并（override 优先于包声明），合并后交由既有
 * filterRoutesByRoles 前置裁剪——菜单与路由同源。数据表逐行断言。
 */
describe("菜单覆盖表运行时应用（UC-2 数据表）", () => {
	beforeAll(async () => {
		await unloadModule("multi-root-fixture");
		await loadAll({ modules: [{ name: "multi-root-fixture", entry: pathToFileURL(`${PROJECT_ROOT}/tests/fixtures/multi-root-entry.tsx`).href }] });
	});

	afterAll(async () => {
		setMenuOverrides({});
		useUserStore.setState({ roles: [] });
		await unloadModule("multi-root-fixture");
	});

	it("无覆盖：保持包声明（crm order=200、无 roles）", () => {
		setMenuOverrides({});
		const crm = getRoutes().find(r => r.path === "crm")!;
		expect(crm.handle?.order).toBe(200);
		expect(crm.handle?.roles).toBeUndefined();
	});

	it("{ order: 300 } → order 覆盖、roles 保持声明", () => {
		setMenuOverrides({ crm: { order: 300 } });
		const crm = getRoutes().find(r => r.path === "crm")!;
		expect(crm.handle?.order).toBe(300);
		expect(crm.handle?.roles).toBeUndefined();
	});

	it("{ roles: [publisher] } + 无角色用户 → 路由整条不出现（菜单同源）", () => {
		useUserStore.setState({ roles: [] });
		setMenuOverrides({ "/ops": { roles: ["publisher"] } });
		expect(getRoutes().map(r => r.path)).not.toContain("/ops");
	});

	it("{ roles: [publisher] } + publisher 用户 → 出现且 handle.roles 已覆盖", () => {
		useUserStore.setState({ roles: ["publisher"] });
		setMenuOverrides({ "/ops": { roles: ["publisher"] } });
		const ops = getRoutes().find(r => r.path === "/ops");
		expect(ops?.handle?.roles).toEqual(["publisher"]);
	});

	it("{ roles: [] } + 无角色用户 → 显式全员可见（roles 键移除）", () => {
		useUserStore.setState({ roles: [] });
		setMenuOverrides({ "/ops": { roles: [] } });
		const ops = getRoutes().find(r => r.path === "/ops");
		expect(ops).toBeTruthy();
		expect(ops?.handle?.roles).toBeUndefined();
	});

	it("覆盖表含未安装路径 → 静默忽略", () => {
		setMenuOverrides({ "/not-installed": { order: 1 }, "crm": { order: 210 } });
		expect(getRoutes().find(r => r.path === "crm")?.handle?.order).toBe(210);
		expect(getRoutes().find(r => r.path === "/not-installed")).toBeUndefined();
	});
});
