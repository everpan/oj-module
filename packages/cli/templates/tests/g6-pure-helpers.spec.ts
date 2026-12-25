// G6 纯函数契约：RFC4180 CSV 编解码与统一 XFF 客户端 IP 提取。
import { describe, expect, it } from "vitest";

import { clientIpFromHeaders } from "../src/app/api/_platform/_shared/client-ip";
import { parseCsv, stringifyCsv } from "../src/app/api/_platform/_shared/csv";

describe("表格纯函数：CSV 编解码往返与物理行号", () => {
	it("普通三列含逗号/双引号/换行/回车时编解码字节级往返", () => {
		const rows = [
			["provider", "external_sub", "user_id"],
			["wecom", "a,b", "1"],
			["wecom", "say \"hi\"", "2"],
			["wecom", "line1\r\nline2\nline3", "3"],
			["plain", "no-quote", "4"],
		];
		const text = stringifyCsv(rows);
		expect(text).toBe(
			"provider,external_sub,user_id\r\nwecom,\"a,b\",1\r\nwecom,\"say \"\"hi\"\"\",2\r\nwecom,\"line1\r\nline2\nline3\",3\r\nplain,no-quote,4\r\n",
		);
		expect(parseCsv(text).map(r => r.fields)).toEqual(rows);
	});

	it("空数组序列化为空串，空文本解析为空记录数组", () => {
		expect(stringifyCsv([])).toBe("");
		expect(parseCsv("")).toEqual([]);
		expect(parseCsv("\r\n\n   \r\n")).toEqual([]);
	});

	it("换行兼容 CRLF 与 LF 均可解析，字段内换行保留且起始物理行号含表头占行", () => {
		const text = "provider,external_sub,user_id\r\np,\"l1\nl2\",1\n\n\"bad\",x\r\np2,s2,2\r\n";
		const records = parseCsv(text);
		expect(records.map(r => ({ line: r.line, fields: r.fields }))).toEqual([
			{ line: 1, fields: ["provider", "external_sub", "user_id"] },
			{ line: 2, fields: ["p", "l1\nl2", "1"] },
			{ line: 5, fields: ["bad", "x"] },
			{ line: 6, fields: ["p2", "s2", "2"] },
		]);
	});

	it("未加引号字段不剥离内部空格，带引号字段内引号原样还原", () => {
		const records = parseCsv("a, b ,c\n\"x,y\",\"\"\"z\"\"\",w\n");
		expect(records.map(r => r.fields)).toEqual([
			["a", " b ", "c"],
			["x,y", "\"z\"", "w"],
		]);
	});
});

describe("客户端地址提取：最右非空代理段与大小写不敏感", () => {
	it.each([
		[{ "x-forwarded-for": "1.2.3.4, 10.0.0.1" }, "10.0.0.1"],
		[{ "X-Forwarded-For": "5.5.5.5, 10.0.0.1" }, "10.0.0.1"],
		[{ "x-forwarded-for": "1.2.3.4, 10.0.0.1, " }, "10.0.0.1"],
		[{ "x-forwarded-for": " 203.0.113.9 " }, "203.0.113.9"],
		[{ "X-Real-Ip": "198.51.100.7" }, "198.51.100.7"],
		[{ "x-forwarded-for": "", "x-real-ip": "198.51.100.7" }, "198.51.100.7"],
		[{ "x-forwarded-for": " , ", "x-real-ip": "198.51.100.7" }, "198.51.100.7"],
		[{}, "unknown"],
	])("给定请求头 %j，提取结果稳定为 %s", (headers, expected) => {
		expect(clientIpFromHeaders(headers)).toBe(expected);
	});

	it("同一最右代理段轮换左侧伪造段时提取结果相同", () => {
		const a = clientIpFromHeaders({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" });
		const b = clientIpFromHeaders({ "x-forwarded-for": "5.5.5.5, 10.0.0.1" });
		expect(a).toBe("10.0.0.1");
		expect(b).toBe(a);
	});
});
