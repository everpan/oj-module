import type { FlatLeaf, SystemConfigData } from "#src/api/platform-config/patch";
import { describe, expect, it } from "vitest";

import {
	buildSectionPatch,
	displayValue,
	flattenLeaves,
	isDirtyLeaf,
	parseStagedEnvelope,
} from "#src/api/platform-config/patch";

/**
 * BDD（设计 §8 数据表，v3 终稿）——platform-config 纯函数层：
 * - flattenLeaves：脱敏/类型标注；object/array 整体记 composite 叶，不递归
 * - buildSectionPatch（裁定 A 段级替换）：整段值 = GET 段值 + edits 深合并，
 *   未触碰键（含 ******）原样回传；edits 值 null = 删键（合并结果不含该键）；
 *   edits 空 = 返回 null（免提交，不发 PUT）
 * - isDirtyLeaf：类型感知脏判定（false !== "false"；masked 触碰 = 非 ******）
 * - parseStagedEnvelope：202 payload 在 msg 的 JSON 字符串里（data 缺位），
 *   通用 env.data 解包必吞成 undefined（负向钉死）
 */

const leaf = (value: unknown, kind: FlatLeaf["kind"]): FlatLeaf => ({ path: "k", value, kind });

describe("flattenLeaves", () => {
	it("顶层标量/脱敏/object/array 各记一叶，object/array 不递归（composite）", () => {
		expect(flattenLeaves({ a: { b: "x" }, c: false, d: 1, e: [1, 2], f: "******" })).toEqual([
			{ path: "a", value: { b: "x" }, kind: "composite" },
			{ path: "c", value: false, kind: "boolean" },
			{ path: "d", value: 1, kind: "number" },
			{ path: "e", value: [1, 2], kind: "composite" },
			{ path: "f", value: "******", kind: "masked" },
		]);
	});

	it("prefix 以点分拼接；非对象输入返回空数组", () => {
		expect(flattenLeaves({ k: "v" }, "vars")).toEqual([{ path: "vars.k", value: "v", kind: "string" }]);
		expect(flattenLeaves(null)).toEqual([]);
		expect(flattenLeaves("str")).toEqual([]);
	});
});

describe("buildSectionPatch", () => {
	it("单键 edit 返回整段：未触碰键原样保留（段级替换，裁定 A）", () => {
		expect(buildSectionPatch({ R: "r1", F: "on" }, { R: "r2" })).toEqual({ R: "r2", F: "on" });
	});

	it("masked 未触碰以 ****** 原样回传（oj 端自动还原真值）", () => {
		expect(buildSectionPatch({ JWT: "******", NAME: "n" }, { NAME: "n2" })).toEqual({
			JWT: "******",
			NAME: "n2",
		});
	});

	it("edits 值 null = 删键哨兵：合并结果不含该键（不是 null 值）", () => {
		expect(buildSectionPatch({ A: 1, DEL: "x" }, { DEL: null })).toEqual({ A: 1 });
	});

	it("新增键并入整段；嵌套段深合并保留兄弟键", () => {
		expect(buildSectionPatch({ X: "1" }, { NEW: "v" })).toEqual({ X: "1", NEW: "v" });
		expect(buildSectionPatch({ vars: { X: "1", Y: "2" } }, { vars: { X: "9" } })).toEqual({
			vars: { X: "9", Y: "2" },
		});
	});

	it("布尔写侧归一：base 键为 boolean 时 \"true\"/\"false\" 串转布尔落值（修复轮1）", () => {
		expect(buildSectionPatch({ f: true }, { f: "false" })).toEqual({ f: false });
		expect(buildSectionPatch({ f: false }, { f: "true" })).toEqual({ f: true });
	});

	it("数组整值替换：edit 为数组时整体替换，不按 index 合并", () => {
		expect(buildSectionPatch({ tags: ["a", "b"] }, { tags: ["c"] })).toEqual({ tags: ["c"] });
	});

	it("嵌套段删键：null 语义 = 删除（vars 含 Y 不含 X）", () => {
		expect(buildSectionPatch({ vars: { X: 1, Y: 2 } }, { vars: { X: null } })).toEqual({ vars: { Y: 2 } });
	});

	it("edits 为空返回 null（免提交不发 PUT）；入参段对象不被改写", () => {
		const baseline = { R: "r1" };
		expect(buildSectionPatch(baseline, {})).toBeNull();
		buildSectionPatch(baseline, { R: "r2" });
		expect(baseline).toEqual({ R: "r1" });
	});
});

describe("isDirtyLeaf", () => {
	it("类型感知：false 与 \"false\" 不判脏（JSON 类型保真）", () => {
		expect(isDirtyLeaf(leaf(false, "boolean"), "false")).toBe(false);
		expect(isDirtyLeaf(leaf(false, "boolean"), false)).toBe(false);
		expect(isDirtyLeaf(leaf(false, "boolean"), true)).toBe(true);
	});

	it("布尔读侧双向：true 叶遇 \"false\" 串判脏（归一后值确变）；遇 \"true\" 不判脏", () => {
		expect(isDirtyLeaf(leaf(true, "boolean"), "false")).toBe(true);
		expect(isDirtyLeaf(leaf(true, "boolean"), "true")).toBe(false);
	});

	it("number 严格比较：\"8080\" vs 8080 判脏（不静默合型）", () => {
		expect(isDirtyLeaf(leaf(8080, "number"), "8080")).toBe(true);
	});

	it("masked：edited 为 ****** 判未改，其他值判触碰", () => {
		expect(isDirtyLeaf(leaf("******", "masked"), "******")).toBe(false);
		expect(isDirtyLeaf(leaf("******", "masked"), "new")).toBe(true);
	});

	it("string/number 常规相等判定", () => {
		expect(isDirtyLeaf(leaf("r1", "string"), "r1")).toBe(false);
		expect(isDirtyLeaf(leaf("r1", "string"), "r2")).toBe(true);
		expect(isDirtyLeaf(leaf(8080, "number"), 8080)).toBe(false);
	});
});

describe("credential DSN 叶（T11：kind 升级 + displayValue 收敛 runtime 单一来源）", () => {
	it("flattenLeaves：带 userinfo 的 DSN 记 credential；无 userinfo 记 string", () => {
		expect(flattenLeaves({
			dsn: "postgres://user:pass@dbhost:5432/app",
			plain: "sqlite://db.sqlite",
			upper: "Postgres://user:pass@dbhost/legacy",
		})).toEqual([
			{ path: "dsn", value: "postgres://user:pass@dbhost:5432/app", kind: "credential" },
			{ path: "plain", value: "sqlite://db.sqlite", kind: "string" },
			{ path: "upper", value: "Postgres://user:pass@dbhost/legacy", kind: "credential" },
		]);
	});

	it("displayValue：credential 打码 userinfo（真值不回显）；多 @ 密码以最后一个 @ 为界；composite JSON；其余原样", () => {
		expect(displayValue({ path: "d", value: "postgres://user:pass@dbhost:5432/app", kind: "credential" })).toBe("postgres://***@dbhost:5432/app");
		expect(displayValue({ path: "d", value: "Postgres://user:pass@dbhost/legacy", kind: "credential" })).toBe("Postgres://***@dbhost/legacy");
		expect(displayValue({ path: "d", value: "postgres://admin:p@ss@dbhost:5432/x", kind: "credential" })).toBe("postgres://***@dbhost:5432/x");
		expect(displayValue({ path: "d", value: "sqlite://db.sqlite", kind: "string" })).toBe("sqlite://db.sqlite");
		expect(displayValue({ path: "m", value: { notes: "b" }, kind: "composite" })).toBe(JSON.stringify({ notes: "b" }));
	});

	it("credential 整值替换语义（无打码回填，§4.1）：同值不脏、异值脏", () => {
		expect(isDirtyLeaf(leaf("postgres://user:pass@h/db", "credential"), "postgres://user:pass@h/db")).toBe(false);
		expect(isDirtyLeaf(leaf("postgres://user:pass@h/db", "credential"), "postgres://u2:p2@h2/db2")).toBe(true);
	});
});

describe("parseStagedEnvelope", () => {
	it("code 202：解析 msg 内 JSON 得 staged/rolloutId", () => {
		expect(parseStagedEnvelope({ code: 202, msg: JSON.stringify({ staged: true, rollout_id: "ro-1" }) })).toEqual({
			staged: true,
			rolloutId: "ro-1",
		});
	});

	it("code 202 但 msg 为 garbage / 缺失：staged false 且不抛", () => {
		expect(parseStagedEnvelope({ code: 202, msg: "garbage" })).toEqual({ staged: false });
		expect(parseStagedEnvelope({ code: 202 })).toEqual({ staged: false });
	});

	it("非 202 信封（code 0 带 data）：staged false", () => {
		expect(parseStagedEnvelope({ code: 0, data: { ok: true } })).toEqual({ staged: false });
	});

	it("负向钉死：202 信封 data 缺位——通用 env.data 解包必得 undefined（设计 §5 黄条）", () => {
		const env: { code: number, msg?: string, data?: unknown } = {
			code: 202,
			msg: JSON.stringify({ staged: true, rollout_id: "ro-1" }),
		};
		const data = (env as { data?: { staged?: unknown } }).data;
		expect(data?.staged).toBeUndefined();
	});
});

describe("systemConfigData", () => {
	it("loaded_at 以 number 参与 epoch 比较（禁按字符串解析，设计 §4.4）", () => {
		const data: SystemConfigData = {
			doc: { vars: { RELEASE: "r1" } },
			pending: {},
			generation: 3,
			sha256: "abc",
			apply_status: "idle",
			workers: [{ worker_index: 0, pid: 123, generation: 3 }],
			leader_status: { role: "leader" },
			dsn_mode: false,
			loaded_at: 1710000000,
		};
		expect(data.loaded_at > 0).toBe(true);
		expect(data.loaded_at + 60).toBe(1710000060);
		expect(data.workers[0]?.pid).toBe(123);
		expect(data.leader_status).toEqual({ role: "leader" });
	});
});
