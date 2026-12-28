// 产品维护人清单判权（20261225-1630 四方评审修正裁决）。
// 授权真源 = market_product_maintainer(product, user_id)；签名身份经
// market_owner_key(key_id, public_key) 三元组还原为 user_id，绝不按 key_id 标签或
// publish_credential.uid 判权（该表无 public_key 列且 key_id 非唯一）。
// 本文件为非入口件，供 api.ts / upload.ts / cdn/api.ts 共享同一判权口径。
import { fail } from "#/_platform/_shared/respond";
import { currentAccess } from "#/_platform/_shared/service/infra/access";
import { ensureMaintainersSeeded } from "./maintainer-seed";

export const PRODUCT_RE = /^[a-z][a-z0-9-]{0,63}$/;

/** 公钥归一（hex 大小写/空白不敏感；只用于比对，不改写落库值） */
export function normPublicKey(value: unknown): string {
	return String(value ?? "").trim().toLowerCase();
}

/**
 * 权威的 (key_id, public_key) → user_id 反查。
 * 必须同时比对公钥：key_id 是 `<product>.<person>` 自报格式，仅比标签可被自造密钥对抢注
 * （与 api.ts 既有 ownedKeysOf 判权同论证）。
 */
export async function userIdOfSignedKey(keyId: string, publicKey: string): Promise<number | null> {
	const pk = normPublicKey(publicKey);
	if (keyId === "" || pk === "")
		return null;
	const rows = await db.table("market_owner_key")
		.select(["user_id", "public_key"])
		.where({ field: "key_id", op: "eq", value: keyId })
		.all() as Array<{ user_id: unknown, public_key: unknown }>;
	const hit = rows.find(r => normPublicKey(r.public_key) === pk);
	return hit ? Number(hit.user_id) : null;
}

/** 该用户是否在当前用户清单里（每请求直查 DB，无缓存失效窗口） */
export async function isMaintainer(userId: number, product: string): Promise<boolean> {
	const rows = await db.table("market_product_maintainer")
		.select(["user_id"])
		.where({ field: "product", op: "eq", value: product })
		.where({ field: "user_id", op: "eq", value: userId })
		.limit(1)
		.all();
	return rows.length > 0;
}

/**
 * 远端签名推送判权（匿名面）：签名公钥须在站点权威映射里关联到某用户，
 * 且该用户持 publisher 角色、未被禁用、并在产品维护人清单内。
 * superadmin 用其绑定 key 恒过。
 */
export async function assertSignedPublisher(keyId: string, publicKey: string, product: string): Promise<number> {
	await ensureMaintainersSeeded();
	const uid = await userIdOfSignedKey(keyId, publicKey);
	if (uid === null)
		fail(403, `发布 key「${keyId}」未绑定站点用户（请 ojm market bind-key 持钥自证绑定后再发布）`);
	const snap = await currentAccessForUser(uid);
	if (snap === null || snap.forbidden)
		fail(403, `发布 key「${keyId}」关联的站点用户已不存在或已禁用`);
	if (snap.roles.includes("superadmin"))
		return uid;
	if (!snap.roles.includes("publisher"))
		fail(403, `发布 key「${keyId}」关联的用户无 publisher 角色`);
	if (!await isMaintainer(uid, product))
		fail(403, `用户「${snap.username}」不在产品「${product}」的维护人清单中，请联系 superadmin 加入`);
	return uid;
}

/** 登录态发布判权：publisher 角色 AND 用户 ∈ 产品维护人清单；superadmin 恒过。 */
export async function assertLoginPublisher(product: string, keyId: string, publicKey: string): Promise<number> {
	await ensureMaintainersSeeded();
	const { roles } = await currentAccess();
	const raw = (http as { user?: { id?: unknown } }).user?.id;
	const uid = raw === undefined || raw === null || raw === "" ? NaN : Number(raw);
	if (!Number.isInteger(uid) || uid <= 0)
		fail(401, "forbidden");
	if (roles.includes("superadmin"))
		return uid;
	if (!roles.includes("publisher"))
		fail(403, "forbidden");
	const keyUid = await userIdOfSignedKey(keyId, publicKey);
	if (keyUid !== uid)
		fail(403, `旁车发布 key「${keyId}」未绑定到当前登录用户，不得借用他人或未绑定 key 发布`);
	if (!await isMaintainer(uid, product))
		fail(403, `当前用户不在产品「${product}」的维护人清单中，请联系 superadmin 加入`);
	return uid;
}

/** 匿名面按 uid 取角色与用户名（无需登录态；users 行与 sys_user_role 均为站点事实） */
async function currentAccessForUser(uid: number): Promise<{ roles: string[], username: string, forbidden: boolean } | null> {
	const rows = await db.table("users").select(["username", "is_forbidden"]).where({ field: "id", op: "eq", value: uid }).all() as Array<{ username: unknown, is_forbidden: unknown }>;
	if (rows.length === 0)
		return null;
	const roleRows = await db.table("sys_user_role").select(["role_name"]).where({ field: "user_id", op: "eq", value: uid }).all() as Array<{ role_name: unknown }>;
	return {
		roles: roleRows.map(r => String(r.role_name)),
		username: String(rows[0]!.username),
		forbidden: Number(rows[0]!.is_forbidden) === 1,
	};
}
