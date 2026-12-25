import { describe, expect, it } from "vitest";
import { jsonSchemaToSample } from "../json-schema-sample";

describe("jsonSchemaToSample 数值上下界", () => {
	it.each([
		[{ type: "number", maximum: 0 }, (v: number) => v <= 0],
		[{ type: "integer", maximum: 0 }, (v: number) => v <= 0 && Number.isInteger(v)],
		[{ type: "integer", maximum: 0.5 }, (v: number) => v <= 0.5 && Number.isInteger(v)],
		[{ type: "number", maximum: -5.5 }, (v: number) => v <= -5.5],
		[{ type: "integer", minimum: -10, maximum: -5 }, (v: number) => v >= -10 && v <= -5 && Number.isInteger(v)],
		[{ type: "number", minimum: -10, maximum: -5 }, (v: number) => v >= -10 && v <= -5],
	])("契约 schema %j 生成的示例值满足上下界", (schema, check) => {
		expect(check(jsonSchemaToSample(schema) as number)).toBe(true);
	});

	it("缺省 maximum 时保持原缺省 1 行为，给定 minimum 时取不小于 minimum 的整数", () => {
		expect(jsonSchemaToSample({ type: "number" })).toBe(1);
		expect(jsonSchemaToSample({ type: "integer", minimum: 3.2 })).toBe(4);
		expect(jsonSchemaToSample({ type: "number", minimum: -3.5 })).toBe(-3);
	});
});
