import { describe, expect, it } from "vitest";
import departmentsApi from "../src/app/api/_platform/org/departments/api";
import membersApi from "../src/app/api/_platform/org/members/api";
import pickerApi from "../src/app/api/_platform/org/picker/api";
import treeApi from "../src/app/api/_platform/org/tree/api";

const DEPT_ITEM = {
	type: "object",
	required: ["id", "parentId", "name", "orderNo", "memberCount"],
	properties: {
		id: { type: "number" },
		parentId: { type: ["number", "null"] },
		name: { type: ["string", "null"] },
		nameEn: { type: ["string", "null"] },
		orderNo: { type: "number" },
		memberCount: { type: "number" },
	},
};

const MEMBER_ITEM = {
	type: "object",
	required: ["userId", "username", "deptId", "deptPath", "isMain"],
	properties: {
		userId: { type: "number" },
		username: { type: "string" },
		displayName: { type: ["string", "null"] },
		deptId: { type: "number" },
		deptPath: { type: "array", items: { type: "string" } },
		isMain: { type: "boolean" },
	},
};

function PAGE_PROPS(items: unknown) {
	return {
		type: "object",
		required: ["list", "total", "page", "size", "truncated"],
		properties: {
			list: { type: "array", items },
			total: { type: "number" },
			page: { type: "number" },
			size: { type: "number" },
			truncated: { type: "boolean" },
		},
	};
}

describe("组织共享读面 .response 契约快照（OPT-2 表征基线）", () => {
	it("tree / departments / picker / members 序列化 JSON 与基线逐字一致", () => {
		expect(JSON.parse(JSON.stringify(treeApi.get.response))).toEqual({ type: "array", items: DEPT_ITEM });
		expect(JSON.parse(JSON.stringify(departmentsApi.get.response))).toEqual(PAGE_PROPS(DEPT_ITEM));
		expect(JSON.parse(JSON.stringify(membersApi.get.response))).toEqual(PAGE_PROPS(MEMBER_ITEM));
		expect(JSON.parse(JSON.stringify(pickerApi.get.response))).toEqual({
			type: "object",
			required: ["departments", "users"],
			properties: {
				departments: { type: "array", items: DEPT_ITEM },
				users: { type: "array", items: MEMBER_ITEM },
			},
		});
	});
});
