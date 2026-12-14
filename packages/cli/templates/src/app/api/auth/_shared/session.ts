// 会话与签发领域服务（设计 §3.1 + D14 + AC1-12/13/27）。
// deps 注入：crypto/jwt/bcrypt 是 oj 运行时全局，Node 测试侧 crypto 只读不可 stub（设计 §9.1），
// 随机/哈希/签名/口令原语全部经构造注入，默认实现回落运行时全局（runtimeDeps）。
// B4：access JWT 载 sub 与 tenant（tenant 经 claims.tenant 平铺进 JWT 顶层，强绑定下
// 服务端只认 claim 里的 tenant）；roles 随 payload 顶层面（oj v0.2.x `_system/config`
// 写门禁按 payload roles 判 superadmin，2026-12-14 配置表演练实锤的跨仓契约）——业务判权
// 仍走 DB 每请求查询（access.ts），故撤销时效上限 = access TTL（模板默认 2h）。
// B3：refresh = 不透明随机串 + DB 存 SHA-256 哈希（sys_refresh_token，迁移 0008）；
//     轮换作旧 + 滑动窗口（绝对 TTL 封顶 min(旧 exp, now+30d)）；reuse 检测全族吊销 + 审计。
import { invalidateUser } from "#/_platform/_shared/service/infra/access";
import { recordOp } from "#/_platform/_shared/service/infra/audit";

/** 无租户上下文时的回落租户（与运行时 store/tenant 的 DEFAULT_TENANT 同值）。 */
const DEFAULT_TENANT = "default";

export interface SessionDeps {
	randomHex: (bytes: number) => string
	sha256Hex: (s: string) => string
	signAccess: (sub: string, tenant: string, roles?: string[]) => string | Promise<string>
	accessTtlSecs: number
	refreshTtlSecs: number
	bcryptHash: (pw: string) => Promise<string>
	bcryptVerify: (pw: string, hash: string) => Promise<boolean>
	now?: () => number
}

/** 默认实现：回落 oj 运行时全局；access JWT 经 claims.tenant 承载租户（强绑定下服务端只认 claim 的 tenant），roles 随 payload 顶层。 */
export function runtimeDeps(): SessionDeps {
	const g = globalThis as any;
	return {
		randomHex: (n: number) => g.crypto.randomHex(n),
		sha256Hex: (s: string) => g.crypto.sha256Hex(s),
		signAccess: (sub: string, tenant: string, roles: string[] = []) => g.jwt.sign({ sub, roles, claims: { tenant } }),
		accessTtlSecs: g.jwt.accessDuration,
		refreshTtlSecs: g.jwt.refreshDuration,
		bcryptHash: (pw: string) => g.bcrypt.hash(pw),
		bcryptVerify: (pw: string, h: string) => g.bcrypt.verify(pw, h),
	};
}

export interface SessionUser {
	id: number
	username: string
	display_name: string | null
	avatar_base64: string | null
	must_change: boolean
	roles: string[]
}

export interface TokenBundle {
	access_token: string
	refresh_token: string
	expires_in: number
	/** AC1-27：must_change 悬挂期签发的限权标记（改密成功才换发正式 token） */
	restricted: boolean
	user: SessionUser
}

function fail(status: number, message: string): never {
	throw Object.assign(new Error(message), { status });
}

export function createSession(deps: SessionDeps = runtimeDeps()) {
	const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
	const hashOf = (token: string) => deps.sha256Hex(token);

	async function profileOf(uid: number): Promise<SessionUser> {
		const rows = await db.table("users").select(["id", "username", "display_name", "avatar_base64", "must_change"]).where({ field: "id", op: "eq", value: uid }).all() as Array<Record<string, unknown>>;
		if (!rows[0])
			fail(404, "user not found");
		const roleRows = await db.table("sys_user_role").select(["role_name"]).where({ field: "user_id", op: "eq", value: uid }).all() as Array<{ role_name: string }>;
		return {
			id: uid,
			username: String(rows[0].username),
			display_name: rows[0].display_name == null ? null : String(rows[0].display_name),
			avatar_base64: rows[0].avatar_base64 == null ? null : String(rows[0].avatar_base64),
			must_change: Number(rows[0].must_change) === 1,
			roles: roleRows.map(r => r.role_name),
		};
	}

	async function issueFor(uid: number, tenant: string): Promise<TokenBundle> {
		const user = await profileOf(uid);
		const refreshToken = deps.randomHex(32);
		await db.table("sys_refresh_token").insert({
			token_hash: hashOf(refreshToken),
			user_id: uid,
			expires_at: now() + deps.refreshTtlSecs,
			revoked: 0,
			created_at: now(),
		}).run();
		return {
			access_token: await deps.signAccess(String(uid), tenant, user.roles),
			refresh_token: refreshToken,
			expires_in: deps.accessTtlSecs,
			restricted: user.must_change,
			user,
		};
	}

	/** 吊销联动（§3.1）：禁用/重置口令/改密 → 删该用户全部 refresh 记录。 */
	async function revokeAll(uid: number): Promise<void> {
		await db.table("sys_refresh_token").where({ field: "user_id", op: "eq", value: uid }).delete().run();
	}

	return {
		/** B1+D14：本地登录——先验口令后查禁用；号不存在/口令错/禁用统一 401（不泄露账号状态）。 */
		async localLogin(username: string, password: string, tenant: string = DEFAULT_TENANT): Promise<TokenBundle> {
			const rows = await db.table("users").select(["id", "password_hash", "is_forbidden", "activated"]).where({ field: "username", op: "eq", value: String(username ?? "") }).all() as Array<Record<string, unknown>>;
			const row = rows[0];
			if (!row || !(await deps.bcryptVerify(String(password ?? ""), String(row.password_hash))))
				fail(401, "invalid credentials");
			if (Number(row.is_forbidden) === 1)
				fail(401, "invalid credentials");
			// 首次成功登录 = 这个号确实有真人在用 → 放行到通讯录目录（同步建的全员档初始 activated=0）。
			// 只在 0→1 时写一次，老用户登录不产生额外 UPDATE。
			if (Number(row.activated) === 0)
				await db.table("users").update({ activated: 1 }).where({ field: "id", op: "eq", value: Number(row.id) }).run();
			return issueFor(Number(row.id), tenant);
		},

		/** B3：刷新——轮换作旧；reuse 检测（已吊销串二次出现）全族吊销 + 审计。 */
		async refresh(token: string): Promise<TokenBundle> {
			// 构造器（v0.1.81）：select(["*"]) 显式拉全列，无已知列清单也能用，方言无关。
			const rows = await db.table("sys_refresh_token").select(["*"]).where({ field: "token_hash", op: "eq", value: hashOf(String(token ?? "")) }).all() as Array<Record<string, unknown>>;
			const row = rows[0];
			if (!row)
				fail(401, "invalid or expired refresh token");
			const uid = Number(row.user_id);
			if (Number(row.revoked) === 1) {
				await revokeAll(uid);
				await recordOp({ action: "auth.refresh.reuse", module: "framework", target: `user:${uid}`, level: 4 });
				fail(401, "invalid or expired refresh token");
			}
			if (Number(row.expires_at) <= now())
				fail(401, "invalid or expired refresh token");
			await db.table("sys_refresh_token").update({ revoked: 1 }).where({ field: "token_hash", op: "eq", value: row.token_hash }).run();
			// 滑动窗口 + 绝对 30d 封顶（§3.1「绝对 TTL + 滑动」）
			const newExp = Math.min(Number(row.expires_at), now() + deps.refreshTtlSecs);
			const refreshToken = deps.randomHex(32);
			await db.table("sys_refresh_token").insert({
				token_hash: hashOf(refreshToken),
				user_id: uid,
				expires_at: newExp,
				revoked: 0,
				created_at: now(),
			}).run();
			const user = await profileOf(uid);
			return {
				access_token: await deps.signAccess(String(uid), String(row.tenant_id), user.roles),
				refresh_token: refreshToken,
				expires_in: deps.accessTtlSecs,
				restricted: user.must_change,
				user,
			};
		},

		/** AC1-27：自助改密——本人 + 旧口令校验；改密清 must_change、级联删 refresh、换发正式 token。 */
		async changePassword(uid: number, oldPassword: string, newPassword: string, tenant: string = DEFAULT_TENANT): Promise<TokenBundle> {
			const rows = await db.table("users").select(["password_hash"]).where({ field: "id", op: "eq", value: uid }).all() as Array<{ password_hash: string }>;
			if (!rows[0])
				fail(404, "user not found");
			if (!(await deps.bcryptVerify(String(oldPassword ?? ""), String(rows[0].password_hash))))
				fail(401, "invalid credentials");
			if (!newPassword || String(newPassword).length < 6)
				fail(400, "password too short (min 6)");
			const hash = await deps.bcryptHash(String(newPassword));
			await db.tx(async (t) => {
				await t.table("users").update({ password_hash: hash, must_change: 0 }).where({ field: "id", op: "eq", value: uid }).run();
				await t.table("sys_refresh_token").where({ field: "user_id", op: "eq", value: uid }).delete().run();
			});
			invalidateUser(uid);
			return issueFor(uid, tenant);
		},

		revokeAll,

		/** D1：外部登录（LDAP/未来 SSO）签发出口——JIT/禁号由登录链先行处理（D14：LDAP 先查号）。 */
		async issueExternal(uid: number, tenant: string): Promise<TokenBundle> {
			return issueFor(uid, tenant);
		},
	};
}

export type Session = ReturnType<typeof createSession>;
