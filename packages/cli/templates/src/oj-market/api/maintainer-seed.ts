// 存量产品维护人清单对账播种（20261225-1630：迁移只建表 + 运行时一次性幂等播种）。
// 扫 market_release 各 product → 取 (key_id, sig_public_key) → 经 market_owner_key
// 三元组反查 user_id → 播种 market_product_maintainer。跨表反查非纯 SQL 可表达，
// 故不写进三方言迁移；幂等键 (product, user_id)，重复调用零写入。
// 播种异常 fail-closed：由调用方捕获并拒绝发布，绝不静默留空清单（Q1 空清单仅 superadmin）。
import { normPublicKey, userIdOfSignedKey } from "./maintainers";

export interface SeedResult {
	seeded: number
	unmapped: string[]
}

/**
 * 幂等对账播种（每请求直查、无跨请求缓存：存量产品数有限，且 oj 每请求重建模块实例；
 * 无缓存即无「离职/换人后清单状态滞后」窗口，也避免测试宿主跨库串状态）。
 */
export async function ensureMaintainersSeeded(): Promise<SeedResult> {
	return await seedMaintainersFromReleases();
}

export async function seedMaintainersFromReleases(): Promise<SeedResult> {
	const rows = await db.table("market_release")
		.select(["product", "key_id", "sig_public_key"])
		.all() as Array<{ product: unknown, key_id: unknown, sig_public_key: unknown }>;
	const seen = new Map<string, { key_id: string, sig_public_key: string }>();
	for (const r of rows) {
		const product = String(r.product ?? "").trim();
		const keyId = typeof r.key_id === "string" ? r.key_id : "";
		const pub = normPublicKey(r.sig_public_key);
		if (product !== "" && keyId !== "" && pub !== "" && !seen.has(product))
			seen.set(product, { key_id: keyId, sig_public_key: pub });
	}
	let seeded = 0;
	const unmapped: string[] = [];
	for (const [product, { key_id, sig_public_key }] of seen) {
		const uid = await userIdOfSignedKey(key_id, sig_public_key);
		if (uid === null) {
			unmapped.push(product);
			continue;
		}
		const exists = await db.table("market_product_maintainer")
			.select(["id"])
			.where({ field: "product", op: "eq", value: product })
			.where({ field: "user_id", op: "eq", value: uid })
			.limit(1)
			.all();
		if (exists.length > 0)
			continue;
		await db.table("market_product_maintainer").insert({ product, user_id: uid, role: "maintainer", added_by: null, created_at: Math.floor(Date.now() / 1000) }).run();
		seeded++;
	}
	return { seeded, unmapped };
}
