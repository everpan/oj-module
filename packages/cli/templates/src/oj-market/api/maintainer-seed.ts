// 存量产品维护人清单对账播种（20261225-1630 四方评审修正裁决；20261228 多人维护修正）。
// 扫 market_release 各 product 的全部 (key_id, sig_public_key) 三元组 → 经 market_owner_key
// 三元组反查 user_id → 只对「维护人清单尚为空」的存量产品播种 market_product_maintainer。
// · 三元组全量：同一产品允许多名开发者各持自己的 key 发布，全部映射用户一并入清单；
// · 空清单才播种：superadmin 增删/离职摘除后，历史发布行不会把已摘除者重新播种回来；
// · 幂等键 (product, user_id)，重复调用零写入；allRows 分批取全，避开隐式 LIMIT 100。
// 跨表反查非纯 SQL 可表达，故不写进三方言迁移；异常由调用方捕获拒绝发布，绝不静默留空清单。
import { allRows } from "#/_platform/_shared/service/infra/query";
import { normPublicKey, userIdOfSignedKey } from "./maintainers";

export interface SeedResult {
	seeded: number
	unmapped: string[]
}

/**
 * 一次性幂等对账播种（每请求直查、无跨请求缓存：存量产品数有限，且 oj 每请求重建模块实例；
 * 无缓存即无「离职/换人后清单状态滞后」窗口，也避免测试宿主跨库串状态）。
 */
export async function ensureMaintainersSeeded(): Promise<SeedResult> {
	return await seedMaintainersFromReleases();
}

export async function seedMaintainersFromReleases(): Promise<SeedResult> {
	const rows = await allRows(() => db.table("market_release")
		.select(["product", "key_id", "sig_public_key"])) as Array<{ product: unknown, key_id: unknown, sig_public_key: unknown }>;
	const triples = new Map<string, Map<string, { key_id: string, sig_public_key: string }>>();
	for (const r of rows) {
		const product = String(r.product ?? "").trim();
		const keyId = typeof r.key_id === "string" ? r.key_id : "";
		const pub = normPublicKey(r.sig_public_key);
		if (product === "" || keyId === "" || pub === "")
			continue;
		let keys = triples.get(product);
		if (!keys)
			triples.set(product, keys = new Map());
		if (!keys.has(keyId))
			keys.set(keyId, { key_id: keyId, sig_public_key: pub });
	}
	const existing = await allRows(() => db.table("market_product_maintainer")
		.select(["product", "user_id"])) as Array<{ product: unknown, user_id: unknown }>;
	const hasMaintainer = new Set<string>();
	const pairSet = new Set<string>();
	for (const r of existing) {
		const product = String(r.product ?? "").trim();
		const uid = Number(r.user_id);
		hasMaintainer.add(product);
		pairSet.add(`${product}\0${uid}`);
	}
	let seeded = 0;
	const unmapped: string[] = [];
	for (const [product, keys] of triples) {
		// 已有维护人（含 superadmin 手工增删过）→ 完全交由清单管理，不再按历史发布行补人
		if (hasMaintainer.has(product))
			continue;
		for (const { key_id, sig_public_key } of keys.values()) {
			const uid = await userIdOfSignedKey(key_id, sig_public_key);
			if (uid === null) {
				unmapped.push(product);
				continue;
			}
			const pair = `${product}\0${uid}`;
			if (pairSet.has(pair))
				continue;
			await db.table("market_product_maintainer").insert({ product, user_id: uid, role: "maintainer", added_by: null, created_at: Math.floor(Date.now() / 1000) }).run();
			pairSet.add(pair);
			seeded++;
		}
	}
	return { seeded, unmapped };
}
