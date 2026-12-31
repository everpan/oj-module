import type { OrgDeps } from "#/_platform/_shared/service/domain/org";
import { respond } from "#/_platform/_shared/respond";
// PUT /api/system/departments/reorder?id=&direction= —— 同级上移 / 下移（企微帮助中心 17413 §五）。
// 领域层按 order_no DESC, id ASC 与相邻兄弟交换序号；归属权红线仍在 org.ts（D13）。
import { reorderDepartment } from "#/_platform/_shared/service/domain/org";
import { assertSystemAdmin } from "#/_platform/_shared/service/infra/access";

const orgDeps: OrgDeps = { now: () => Math.floor(Date.now() / 1000) };

async function put() {
	await respond(async () => {
		await assertSystemAdmin();
		const q = http.query as Record<string, unknown>;
		const direction = q.direction === "up" ? "up" : "down";
		await reorderDepartment(Number(q.id), direction, orgDeps);
		return { ok: true };
	});
}
put.schema = {
	description: "同级部门上移 / 下移，调整组织架构显示顺序。首尾越界返回 400；外部同步来源部门拒绝（需先转为本地维护）。仅系统管理员。",
	query: {
		type: "object",
		required: ["id", "direction"],
		properties: {
			id: { type: "number" },
			direction: { type: "string", description: "\"up\" 上移 / \"down\" 下移。" },
		},
	},
};
put.response = {
	type: "object",
	required: ["ok"],
	properties: { ok: { type: "boolean" } },
};

export default { put };
