// BDD：sys_module_overlay 表语义（实施计划 Phase 2 / P2-T1~T3）。
// 单模块单启用版本（部分唯一索引硬约束）/ 原子换版 / 三路 backfill。
// db 用 globalThis 内存桩（同 installer.spec 范式），桩内模拟 ux_overlay_one_enabled
// 部分唯一索引：enabled=1 的行同 name 至多一行，违反即抛（与 sqlite/pg DDL 同语义）。
import type { OverlayRow } from "../../src/app/api/_platform/_lifecycle/overlay";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backfillOverlay, readOverlayRows, setOverlayEnabled, softDeleteOverlayRows, swapEnabledVersion, upsertOverlayRow } from "../../src/app/api/_platform/_lifecycle/overlay";

const g = globalThis as any;

/** 内存 db 桩：rows 为唯一真相，模拟 update/insert/select 链式面 + 部分唯一索引 */
function memDb(initial: OverlayRow[] = []) {
	const rows: OverlayRow[] = initial.map((r, i) => ({ ...r, id: r.id ?? i + 1 }));
	const match = (w: { field: string, op: string, value: unknown }) => (r: any) => r[w.field] === w.value;
	g.db = {
		table: () => ({
			insert: (obj: Record<string, unknown>) => ({
				run: async () => {
					// 模拟 ux_overlay_name_version + ux_overlay_one_enabled
					if (rows.some(r => r.name === obj.name && r.version === obj.version))
						throw new Error("UNIQUE constraint failed: ux_overlay_name_version");
					if (obj.enabled === 1 && rows.some(r => r.name === obj.name && Number(r.enabled) === 1))
						throw new Error("UNIQUE constraint failed: ux_overlay_one_enabled");
					rows.push({ ...obj, id: rows.length + 1 } as OverlayRow);
				},
			}),
			update: (obj: Record<string, unknown>) => ({
				where: (w: { field: string, op: string, value: unknown }) => ({
					run: async () => {
						const hit = rows.find(match(w));
						if (!hit)
							return;
						const next = { ...hit, ...obj };
						if (Number(next.enabled) === 1 && rows.some(r => r.id !== hit.id && r.name === hit.name && Number(r.enabled) === 1))
							throw new Error("UNIQUE constraint failed: ux_overlay_one_enabled");
						Object.assign(hit, obj);
					},
				}),
			}),
			select: (fields: string[]) => {
				const q: any = {
					orderBy: (_o: unknown) => q,
					limit: (n: number) => {
						q.__limit = n;
						return q;
					},
					offset: (n: number) => {
						q.__offset = n;
						return q;
					},
					all: async () => {
						// 引擎语义：无显式 limit 时顶层隐式 LIMIT 默认 100（uninstall.ts 同口径）
						const lim = q.__limit ?? 100;
						const off = q.__offset ?? 0;
						return rows.slice(off, off + lim).map(r => Object.fromEntries(fields.map(f => [f, (r as any)[f]])));
					},
					where: (w: { field: string, op: string, value: unknown }) => ({
						all: async () => rows.filter(match(w)).map(r => Object.fromEntries(fields.map(f => [f, (r as any)[f]]))),
					}),
				};
				return q;
			},
		}),
		__rows: rows,
	};
}

beforeEach(() => {
	memDb();
});

afterEach(() => {
	g.db = undefined;
});

function row(name: string, version: string, enabled: number, extra: Partial<OverlayRow> = {}): Omit<OverlayRow, "id" | "seq" | "changed_at"> {
	return { name, version, enabled, source: "solution", face_ref: null, actor: "tester", old_state: null, ...extra };
}

describe("单模块单启用版本（部分唯一索引硬约束）", () => {
	it("启用第二版本必被拒（DB 层，不靠应用层自觉）", async () => {
		await upsertOverlayRow(row("wiki", "0.1.3", 1));
		await expect(upsertOverlayRow(row("wiki", "0.2.0", 1))).rejects.toThrow("ux_overlay_one_enabled");
	});

	it("同版本同态幂等（upsert 覆盖，不产生第二行）", async () => {
		await upsertOverlayRow(row("wiki", "0.1.3", 1));
		await upsertOverlayRow(row("wiki", "0.1.3", 1, { actor: "tester-2" }));
		const rows = await readOverlayRows();
		expect(rows.filter(r => r.name === "wiki")).toHaveLength(1);
		expect(rows[0].actor).toBe("tester-2");
	});
});

describe("原子换版", () => {
	it("升级 = 同一批次内置新停旧，seq 同为新值，审计落库", async () => {
		await upsertOverlayRow(row("wiki", "0.1.3", 1));
		await upsertOverlayRow(row("wiki", "0.2.0", 0));
		const seqBefore = Math.max(...(await readOverlayRows()).map(r => r.seq));

		const r = await swapEnabledVersion({ name: "wiki", version: "0.2.0", actor: "ops" });
		expect(r.ok).toBe(true);

		const rows = await readOverlayRows();
		const oldRow = rows.find(x => x.version === "0.1.3")!;
		const newRow = rows.find(x => x.version === "0.2.0")!;
		expect(Number(oldRow.enabled)).toBe(0);
		expect(Number(newRow.enabled)).toBe(1);
		// 同一批次：seq 同值且恰好比旧值 +1
		expect(oldRow.seq).toBe(newRow.seq);
		expect(newRow.seq).toBe(seqBefore + 1);
		// 审计：actor/changed_at/old_state
		expect(newRow.actor).toBe("ops");
		expect(newRow.old_state).toBe(JSON.stringify({ enabled: 0 }));
	});

	it("目标版本无记录 → 人话拒绝", async () => {
		await upsertOverlayRow(row("wiki", "0.1.3", 1));
		const r = await swapEnabledVersion({ name: "wiki", version: "9.9.9", actor: "ops" });
		expect(r.ok).toBe(false);
		expect(r.message).toContain("无 overlay 记录");
	});

	it("已唯一启用目标版本 → 幂等放行", async () => {
		await upsertOverlayRow(row("wiki", "0.2.0", 1));
		const r = await swapEnabledVersion({ name: "wiki", version: "0.2.0", actor: "ops" });
		expect(r.ok).toBe(true);
		expect(r.message).toContain("幂等");
	});
});

describe("软删除（卸载不删行，只置 enabled=0 作软删标识）", () => {
	it("卸载保留全部行，只置 enabled=0：同批 seq、审计落库、行数不减", async () => {
		await upsertOverlayRow(row("wiki", "0.1.3", 1));
		await upsertOverlayRow(row("wiki", "0.2.0", 0));
		const seqBefore = Math.max(...(await readOverlayRows()).map(r => r.seq));

		const n = await softDeleteOverlayRows("wiki", "uninstall");
		expect(n).toBe(2);

		const rows = await readOverlayRows();
		expect(rows).toHaveLength(2); // 行保留 = 软删
		expect(rows.every(r => Number(r.enabled) === 0)).toBe(true);
		expect(Math.max(...rows.map(r => r.seq))).toBe(seqBefore + 1); // 同批一个 seq
		expect(rows.find(r => r.version === "0.1.3")!.old_state).toBe(JSON.stringify({ enabled: 1 }));
		expect(rows.find(r => r.version === "0.1.3")!.actor).toBe("uninstall");
	});

	it("幂等：对已全停用的模块重复软删不再 bump seq", async () => {
		await upsertOverlayRow(row("wiki", "0.1.3", 1));
		await softDeleteOverlayRows("wiki", "uninstall");
		const seqAfterFirst = Math.max(...(await readOverlayRows()).map(r => r.seq));
		await softDeleteOverlayRows("wiki", "uninstall");
		expect(Math.max(...(await readOverlayRows()).map(r => r.seq))).toBe(seqAfterFirst);
	});

	it("软删后可重装：upsert 走更新分支 + 原子换版重启（唯一索引无残留冲突）", async () => {
		await upsertOverlayRow(row("wiki", "0.2.0", 1));
		await softDeleteOverlayRows("wiki", "uninstall");

		// 重装同版本：登记（更新既有行）→ 换版（行仍在，swap 找得到目标）
		await upsertOverlayRow(row("wiki", "0.2.0", 0));
		const swap = await swapEnabledVersion({ name: "wiki", version: "0.2.0", actor: "deployWeb" });
		expect(swap.ok).toBe(true);
		const rows = await readOverlayRows();
		expect(rows).toHaveLength(1); // 无残留新行
		expect(Number(rows[0].enabled)).toBe(1);
	});

	it("无该行 → 零动作返 0", async () => {
		expect(await softDeleteOverlayRows("ghost", "uninstall")).toBe(0);
	});
});

describe("启停当前启用版本", () => {
	it("停用后再启用往返，seq 单调递增", async () => {
		await upsertOverlayRow(row("wiki", "0.2.0", 1));
		const seq0 = (await readOverlayRows())[0].seq;
		await setOverlayEnabled({ name: "wiki", enabled: false, actor: "ops" });
		await setOverlayEnabled({ name: "wiki", enabled: true, actor: "ops" });
		const rows = await readOverlayRows();
		expect(Number(rows[0].enabled)).toBe(1);
		expect(rows[0].seq).toBeGreaterThan(seq0);
	});
});

describe("三路 backfill（漏第三路 = 停用 builtin 升级当晚复活）", () => {
	it("锁/sidecar/老清单三路各有归属（数据表）", async () => {
		const result = await backfillOverlay({
			lock: { wiki: "0.2.0" },
			solutions: {
				wiki: { version: "0.2.0", enabled: true },
				crm: { version: "0.1.0", enabled: false },
			},
			manifest: [
				{ name: "home", version: "1.0.0", enabled: false },
				{ name: "crm", version: "0.1.0", enabled: false },
				{ name: "oj-market", version: "0.2.7", enabled: true },
			],
			actor: "backfill",
		});

		const rows = await readOverlayRows();
		const byKey = new Map(rows.map(r => [`${r.name}@${r.version}`, r]));
		// ① 锁 → solution 登记（未在清单中被标停用的 wiki 保持启用）
		expect(byKey.get("wiki@0.2.0")).toMatchObject({ enabled: 1, source: "solution" });
		// ② sidecar 停用 + ③ 老清单同标停用：仍以停用收敛（单状态源，两条来源一致）
		expect(byKey.get("crm@0.1.0")).toMatchObject({ enabled: 0, source: "solution" });
		// ③ 老清单停用：builtin（home 无锁无 sidecar）也要活——漏这路 = 升级当晚复活
		expect(byKey.get("home@1.0.0")).toMatchObject({ enabled: 0, source: "builtin" });
		// 默认启用且不冲突的 oj-market 不落库（基线承载默认态）
		expect(byKey.has("oj-market@0.2.7")).toBe(false);
		expect(result.inserted + result.updated + result.skipped).toBeGreaterThan(0);
	});

	it("重复 backfill 幂等（已一致行计入 skipped）", async () => {
		const input = {
			lock: { wiki: "0.2.0" },
			solutions: {},
			manifest: [],
			actor: "backfill",
		};
		const first = await backfillOverlay(input);
		expect(first.inserted).toBe(1);
		const second = await backfillOverlay(input);
		expect(second.inserted).toBe(0);
		expect(second.skipped).toBe(1);
	});
});

describe("overlay 全量读取（>100 行截断防线，20261209 上游事故）", () => {
	// 引擎顶层隐式 LIMIT 默认 100：历史行超过 100 后，新版本登记行（id 最大）不在首批，
	// readOverlayRows 截断 → 换版/启停误判「无 overlay 记录」→ 所有方案升级被卡。
	it("101 行历史后登记的新版本仍可换版（分页读全量）", async () => {
		await upsertOverlayRow(row("wiki", "0.1.0", 1));
		// 灌满隐式 LIMIT 窗口：pad 行 id 全部小于后续登记的新版本行
		for (let i = 0; i < 101; i++)
			await upsertOverlayRow(row(`pad-${i}`, "0.1.0", 1));
		await upsertOverlayRow(row("wiki", "0.2.0", 0));
		expect((await readOverlayRows()).length).toBe(103);
		const res = await swapEnabledVersion({ name: "wiki", version: "0.2.0", actor: "tester" });
		expect(res.ok, res.message).toBe(true);
	});

	it("seq 在 >100 行时仍单调（nextSeq 不从截断集取 max）", async () => {
		await upsertOverlayRow(row("wiki", "0.1.0", 1));
		for (let i = 0; i < 120; i++)
			await upsertOverlayRow(row(`pad-${i}`, "0.1.0", 1));
		await upsertOverlayRow(row("wiki", "0.2.0", 0));
		const rows = await readOverlayRows();
		const seqs = rows.map(r => Number(r.seq));
		const last = rows.find(r => r.name === "wiki" && r.version === "0.2.0")!;
		expect(Number(last.seq)).toBe(Math.max(...seqs));
	});
});
