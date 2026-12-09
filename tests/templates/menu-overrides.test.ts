import { pathToFileURL } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * UC-2（docs/prd/202612091640）菜单覆盖表：域函数行为测试。
 *
 * 模板 api 源码不在根 tsconfig include 内（ambient db/http），
 * 用非字面量动态 import（tsc 不追随，vitest 照跑）——对齐 vitest dynamic import 纪律。
 * db/http 以 stubGlobal 注入最小假件（链式 table().select().where().all() 口径）。
 */

const DOMAIN_URL = pathToFileURL(new URL("../../packages/cli/templates/src/app/api/_platform/_shared/service/domain/menu-overrides.ts", import.meta.url).pathname).href;

function makeDb() {
	const tables = new Map<string, Array<Record<string, unknown>>>();
	const d = {
		table: (name: string) => {
			if (!tables.has(name))
				tables.set(name, []);
			const rows = tables.get(name)!;
			return {
				select: () => ({
					where: (cond: { field: string, value: unknown }) => ({
						all: async () => rows.filter(r => r[cond.field] === cond.value),
					}),
					all: async () => rows,
				}),
				update: (patch: Record<string, unknown>) => ({
					where: (cond: { field: string, value: unknown }) => ({
						run: async () => {
							for (const r of rows) {
								if (r[cond.field] === cond.value)
									Object.assign(r, patch);
							}
						},
					}),
				}),
				insert: (row: Record<string, unknown>) => ({ run: async () => void rows.push({ ...row }) }),
			};
		},
	};
	return { d, tables };
}

let mod: {
	validateMenuOverridesShape: (raw: unknown) => Record<string, unknown>
	getMenuOverrides: () => Promise<Record<string, unknown>>
	setMenuOverrides: (actorId: number, raw: unknown, knownRoles?: string[]) => Promise<void>
};
let cur: ReturnType<typeof makeDb>;

beforeAll(async () => {
	mod = await import(DOMAIN_URL) as typeof mod;
});

beforeEach(() => {
	cur = makeDb();
	vi.stubGlobal("db", cur.d);
	vi.stubGlobal("http", { user: { id: 1 } });
});

describe("validateMenuOverridesShape（UC-2 覆盖表形状）", () => {
	it("合法条目收敛：空条目丢弃、roles 去重", () => {
		const out = mod.validateMenuOverridesShape({
			"/oj-market": { order: 300, roles: ["publisher", "publisher", "superadmin"] },
			"/home": {},
		});
		expect(out).toEqual({ "/oj-market": { order: 300, roles: ["publisher", "superadmin"] } });
	});

	it.each([
		["非对象整体", "nope"],
		["数组整体", [1]],
		["路径不以 / 开头", { "oj-market": { order: 1 } }],
		["order 非有限数", { "/a": { order: "x" } }],
		["roles 非字符串数组", { "/a": { roles: [1] } }],
	])("非法：%s → 抛 status=400", (_name, raw) => {
		try {
			mod.validateMenuOverridesShape(raw);
			expect.unreachable("should throw");
		}
		catch (e) {
			expect((e as { status?: number }).status).toBe(400);
		}
	});
});

describe("get/set 往返（sys_setting 单行 JSON）", () => {
	it("空表 → {}；set 后 get 原样返回；损坏 JSON → {} 不阻断", async () => {
		expect(await mod.getMenuOverrides()).toEqual({});

		await mod.setMenuOverrides(1, { "/oj-market": { order: 300, roles: ["publisher"] } }, ["publisher", "superadmin"]);
		expect(await mod.getMenuOverrides()).toEqual({ "/oj-market": { order: 300, roles: ["publisher"] } });

		// 损坏行：退回 {}（启动不被卡死，行为退化为包声明）
		cur.tables.get("sys_setting")![0]!.value = "{broken";
		expect(await mod.getMenuOverrides()).toEqual({});
	});

	it("未知角色 → 400（防手滑把菜单藏死）", async () => {
		await expect(mod.setMenuOverrides(1, { "/oj-market": { roles: ["publishr"] } }, ["publisher", "superadmin"]))
			.rejects
			.toMatchObject({ status: 400 });
	});

	it("再 set 是全量替换语义（不是合并）", async () => {
		await mod.setMenuOverrides(1, { "/oj-market": { order: 300 } }, ["publisher"]);
		await mod.setMenuOverrides(1, { "/oj-market": { roles: ["publisher"] } }, ["publisher"]);
		expect(await mod.getMenuOverrides()).toEqual({ "/oj-market": { roles: ["publisher"] } });
	});
});
