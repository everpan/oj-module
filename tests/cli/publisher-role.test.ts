import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * UC-3（docs/prd/202612091640）：publisher 角色三件套——
 * seed 三方言落 builtin 行 / RESERVED 保留名 / oj-market 根路由角色门禁。
 * 源级断言（对齐 template-i18n 先例）：这些文件的联动缺一即静默破功能，
 * 单测拉不起平台 db，源级是本仓既有做法。
 */

const TPL = "packages/cli/templates/src";

describe("publisher 角色（UC-3）", () => {
	it.each([
		"seed.sql",
		"seed.mysql.sql",
		"seed.pg.sql",
	])("%s 落地 publisher builtin 角色行", (file) => {
		const sql = readFileSync(`${TPL}/app/api/_platform/${file}`, "utf8");
		expect(sql, `${file} 缺 sys_role publisher 行`).toMatch(/sys_role \(name, module, title, builtin\) VALUES \('publisher', 'framework', '发布者', 1\)/);
	});

	it("roles.ts RESERVED 含 publisher（custom 建名被拒）", () => {
		const src = readFileSync(`${TPL}/app/api/_platform/_shared/service/domain/roles.ts`, "utf8");
		expect(src).toMatch(/RESERVED = new Set\(\["superadmin", "admin", "editor", "viewer", "publisher"\]\)/);
	});

	it("oj-market 根路由 handle.roles = publisher + superadmin（superadmin 恒可见）", () => {
		const src = readFileSync(`${TPL}/oj-market/web/entry.ts`, "utf8");
		expect(src).toMatch(/roles: \["publisher", "superadmin"\]/);
	});
});
