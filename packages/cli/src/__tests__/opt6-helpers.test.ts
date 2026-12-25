import { describe, expect, it } from "vitest";
import { lexEsm } from "../esm-lexer";
import { isObj } from "../manifest-contract";

describe("esm-lexer lexEsm（OPT-6）", () => {
	it("返回 es-module-lexer [imports, exports] 元组，压缩一行多语句也能识别", () => {
		const [imports, exports] = lexEsm("import{a as b}from\"react\";export{create}from\"zustand\";export const x=1;");
		expect(imports.map(i => i.n)).toEqual(["react", "zustand"]);
		expect(exports.map(e => e.n)).toEqual(expect.arrayContaining(["create", "x"]));
		// 重复调用复用已初始化的 wasm（幂等）
		expect(lexEsm("export default 1;")[1].map(e => e.n)).toEqual(["default"]);
	});
});

describe("manifest-contract isObj 共享导出（OPT-6）", () => {
	it("非 null 非数组对象判定与基线一致", () => {
		expect(isObj({})).toBe(true);
		expect(isObj(null)).toBe(false);
		expect(isObj([])).toBe(false);
		expect(isObj(0)).toBe(false);
	});
});
