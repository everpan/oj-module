// 组织架构领域服务（0016：CRUD 基线 + 外部源适配器的落点）。
//
// 定位（方案 §14）：**CRUD 是基线，企微 / LDAP 只是适配器**。所以本文件分成两半：
//   · 上半（createDepartment / updateDepartment / deleteDepartment / moveDepartment / …）
//     是**管理端 CRUD**，带归属权校验；
//   · 下半（upsertDepartment / upsertMember / markSeen / reconcileHidden）
//     是**适配器专用**写路径，不做归属权校验（适配器就是该 origin 的拥有者）。
//
// 归属权（D13）：`origin` 不只是来源标签，它标识「谁拥有这一行」。
//   local = 本站管理员全权；wecom / ldap / sso = 对应适配器管辖。
//   任何同步与回收动作都只作用于自己 origin 的行——这是「适配器可插拔」与「CRUD 保底」
//   能共存的根本机制（否则本地建的部门会在第一轮同步后集体消失）。
//
// 构造器纪律：oj 的 SQL 构造器**没有 upsert**（sql-builder-guide §2 能力矩阵无 ON CONFLICT
// DO UPDATE），故写入统一「先 select → 有则 update / 无则 insert → 撞唯一约束再 update 回查」
// （照 store.ts::saveProfile 的先例）。另一条：三方言 affected-rows 不一致，
// 「删/改了几行」**不可**用来判成败（SKILL.md），只能靠唯一约束与事务保证幂等。
import { fail } from "../../respond";
import { recordOp } from "../infra/audit";
import { allRows } from "../infra/query";

/** 本站自建的来源标识：管理员全权、适配器不碰 */
export const ORIGIN_LOCAL = "local";

/** 企业微信帮助中心（17413）的部门约束口径 */
const MAX_NAME_CHARS = 64;
const MAX_DEPTH = 15;
const MAX_DEPARTMENTS = 30000;
const MAX_NODES_PER_DEPARTMENT = 30000;

export interface OrgDeps {
	now: () => number
}

export interface Department {
	id: number
	origin: string
	originId: string
	parentId: number | null
	name: string | null
	nameEn: string | null
	orderNo: number
	syncVisible: boolean
	deleted: boolean
	updateTime: number
}

export interface DeptNode extends Omit<Department, "syncVisible" | "deleted" | "updateTime"> {
	name: string | null
	memberCount: number
	children: DeptNode[]
}

export interface DeptMember {
	userId: number
	deptId: number
	orderNo: number
	isLeader: boolean
	isMain: boolean
	username: string
	displayName: string | null
}

/** 来源 → 人话（错误提示要能直接给用户看） */
export function originLabel(origin: string): string {
	switch (origin) {
		case "wecom": return "企业微信";
		case "ldap": return "LDAP";
		case "sso": return "SSO";
		case "local": return "本站";
		default: return origin;
	}
}

/** D13：结构字段（名称/层级/删除）只归 origin='local' 的行；其余必须先「转为本地维护」（D14） */
function assertLocal(dept: Department, action: string): void {
	if (dept.origin === ORIGIN_LOCAL)
		return;
	fail(400, `该部门由${originLabel(dept.origin)}同步维护，不能${action}；如需本站自行维护，请先执行「转为本地维护」`);
}

type DeptRow = Record<string, unknown>;

function toDepartment(r: DeptRow): Department {
	return {
		id: Number(r.id),
		origin: String(r.origin),
		originId: String(r.origin_id),
		parentId: r.parent_id == null ? null : Number(r.parent_id),
		name: r.name == null ? null : String(r.name),
		nameEn: r.name_en == null ? null : String(r.name_en),
		orderNo: Number(r.order_no ?? 0),
		syncVisible: Number(r.sync_visible ?? 1) === 1,
		deleted: Number(r.deleted ?? 0) === 1,
		updateTime: Number(r.update_time ?? 0),
	};
}

/**
 * 部门列表（一次取全量，供内存建树用）。
 *
 * 为什么不分页：构造器**没有递归 CTE**，而部门树的典型量级（数百个节点）一次取回在内存里
 * 组装远快于逐层查询；`includeSub` 这类查询也走内存闭包（方案 §3 C10）。
 * 真到了需要虚拟树/分页的量级，再按 parent_id 分层取（届时应先压测，别提前优化）。
 */
export async function listDepartments(opts: { includeDeleted?: boolean, includeHidden?: boolean } = {}): Promise<Department[]> {
	let q = db.table("sys_department").select(["id", "origin", "origin_id", "parent_id", "name", "name_en", "order_no", "sync_visible", "deleted", "update_time"]);
	if (!opts.includeDeleted)
		q = q.where({ field: "deleted", op: "eq", value: 0 });
	if (!opts.includeHidden)
		q = q.where({ field: "sync_visible", op: "eq", value: 1 });
	// order_no「值大靠前」，同值按 id 稳定排序（避免同层顺序在刷新间跳动）
	const rows = await allRows(() => q.orderBy([{ field: "order_no", dir: "desc" }, { field: "id", dir: "asc" }])) as DeptRow[];
	return rows.map(toDepartment);
}

export async function findDepartment(id: number): Promise<Department> {
	const rows = await db.table("sys_department").select(["id", "origin", "origin_id", "parent_id", "name", "name_en", "order_no", "sync_visible", "deleted", "update_time"]).where({ field: "id", op: "eq", value: id }).all() as DeptRow[];
	if (!rows[0])
		fail(404, "department not found");
	return toDepartment(rows[0]!);
}

/**
 * 组装部门树（含成员计数）。
 *
 * 两个必须处理的脏数据（都是可见范围裁剪的必然产物，不是 bug）：
 *   · **孤儿**：parent_id 指向一个不存在/已删的行 → 提升到根；
 *   · **环**：A→B→A（外部源结构调整期间可能短暂出现）→ 断环并提升到根，绝不死循环。
 */
export async function buildTree(): Promise<{ roots: DeptNode[], orphans: number, cycles: number }> {
	const depts = await listDepartments();
	const alive = new Set(depts.map(d => d.id));
	const counts = await memberCounts();
	const nodes = new Map<number, DeptNode>();
	for (const d of depts) {
		nodes.set(d.id, {
			id: d.id,
			origin: d.origin,
			originId: d.originId,
			parentId: d.parentId,
			name: d.name,
			nameEn: d.nameEn,
			orderNo: d.orderNo,
			memberCount: counts.get(d.id) ?? 0,
			children: [],
		});
	}
	let orphans = 0;
	let cycles = 0;
	const roots: DeptNode[] = [];
	for (const d of depts) {
		const node = nodes.get(d.id)!;
		const parentId = d.parentId;
		if (parentId == null || !alive.has(parentId) || parentId === d.id) {
			if (parentId != null && alive.has(parentId))
				cycles++;
			else if (parentId != null)
				orphans++;
			roots.push(node);
			continue;
		}
		// 沿链上溯判环：任一祖先回到自己即断环
		let hop: number | null = parentId;
		let cyclic = false;
		for (let i = 0; i < nodes.size + 1 && hop != null; i++) {
			if (hop === d.id) {
				cyclic = true;
				break;
			}
			const p = nodes.get(hop);
			hop = p ? p.parentId : null;
		}
		if (cyclic) {
			cycles++;
			roots.push(node);
			continue;
		}
		nodes.get(parentId)!.children.push(node);
	}
	return { roots, orphans, cycles };
}

/** 每部门的成员数（一次聚合，避免 N+1 查询） */
export async function memberCounts(): Promise<Map<number, number>> {
	const rows = await allRows(() => db.table("sys_dept_member").select([{ fn: "count", as: "c" }, "dept_id"]).groupBy(["dept_id"])) as Array<{ c: number, dept_id: number }>;
	return new Map(rows.map(r => [Number(r.dept_id), Number(r.c)]));
}

/** 校验管理端部门名：非空 + ≤64 字符（企微帮助中心 17413 §四） */
function assertValidName(raw: unknown): string {
	const name = String(raw ?? "").trim();
	if (!name)
		fail(400, "department name required");
	if ([...name].length > MAX_NAME_CHARS)
		fail(400, `部门名称不能超过 ${MAX_NAME_CHARS} 个字符`);
	return name;
}

/**
 * 同级部门名称唯一（企微帮助中心 17413 §七.1）。
 * 软删壳（deleted=1）不参与判重：那是源侧删除后的残留，不该占住一个名字。
 */
async function assertSiblingNameUnique(name: string, parentId: number | null, exceptId?: number): Promise<void> {
	// 先按 name 收窄再在内存判 parent_id：避开构造器对 null 的 eq 语义差异，
	// 也避免全表扫描（3 万部门全量拉取极慢）；allRows 分页确保不被隐式 LIMIT 100 截断。
	const rows = await allRows(() => db.table("sys_department")
		.select(["id", "parent_id", "deleted"])
		.where({ field: "name", op: "eq", value: name })) as Array<Record<string, unknown>>;
	const clash = rows.some(r => Number(r.deleted ?? 0) === 0 && (r.parent_id == null ? null : Number(r.parent_id)) === parentId && Number(r.id) !== exceptId);
	if (clash)
		fail(400, "同级部门名称不能重复");
}

/** 沿父链逐跳算自身所处深度（根=1），同时检测已有环；最多 15 跳，不扫全表 */
async function depthOf(parentId: number | null): Promise<number> {
	let hop = parentId;
	let depth = 1;
	const seen = new Set<number>();
	while (hop != null) {
		if (seen.has(hop))
			fail(400, "department hierarchy contains a cycle");
		seen.add(hop);
		const rows = await db.table("sys_department").select(["parent_id"]).where({ field: "id", op: "eq", value: hop }).all() as Array<{ parent_id: number | null }>;
		if (!rows[0])
			fail(404, "department not found");
		depth++;
		hop = rows[0].parent_id == null ? null : Number(rows[0].parent_id);
	}
	if (depth > MAX_DEPTH)
		fail(400, `部门最大层级为 ${MAX_DEPTH} 层`);
	return depth;
}

/** 聚合 count（一次查询，不拉行），用于 3 万上限校验 */
async function countDepartments(scope?: Record<string, unknown>): Promise<number> {
	let q = db.table("sys_department").select([{ fn: "count", as: "c" }]);
	if (scope)
		q = q.where(scope);
	return Number((await q.all() as Array<{ c: number }>)[0]?.c ?? 0);
}

/** 子树最大深度（根=1）：移动时用它校验整棵子树不会越界 */
async function subtreeHeight(id: number, all: Department[]): Promise<number> {
	const childrenOf = new Map<number, number[]>();
	for (const d of all) {
		if (d.parentId != null)
			(childrenOf.get(d.parentId) ?? childrenOf.set(d.parentId, []).get(d.parentId)!).push(d.id);
	}
	const walk = (cur: number, seen: Set<number>): number => {
		if (seen.has(cur))
			return 1;
		seen.add(cur);
		let max = 1;
		for (const c of childrenOf.get(cur) ?? [])
			max = Math.max(max, 1 + walk(c, seen));
		return max;
	};
	return walk(id, new Set());
}

/** 建部门（基线 CRUD）。origin 恒为 local——外部源的部门一律走 upsertDepartment。 */
export async function createDepartment(input: { name: string, parentId?: number | null, nameEn?: string | null, orderNo?: number }, deps: OrgDeps): Promise<number> {
	const name = assertValidName(input.name);
	const parentId = input.parentId == null ? null : Number(input.parentId);
	if (parentId != null)
		await findDepartment(parentId); // 父不存在直接 404，别建出孤儿
	if (await countDepartments() >= MAX_DEPARTMENTS)
		fail(400, `部门总数不能超过 ${MAX_DEPARTMENTS} 个`);
	await depthOf(parentId);
	if (parentId != null && await countDepartments({ field: "parent_id", op: "eq", value: parentId }) >= MAX_NODES_PER_DEPARTMENT)
		fail(400, `每个部门下的节点不能超过 ${MAX_NODES_PER_DEPARTMENT} 个`);
	await assertSiblingNameUnique(name, parentId);
	const rows = await db.table("sys_department").insert({
		origin: ORIGIN_LOCAL,
		origin_id: localOriginId(),
		parent_id: parentId,
		name,
		name_en: input.nameEn ?? null,
		order_no: Number(input.orderNo ?? 0),
		sync_visible: 1,
		deleted: 0,
		update_time: deps.now(),
	}).returning(["id"]).run() as Array<{ id: number }>;
	const id = Number(rows[0]!.id);
	await recordOp({ action: "org.department.create", module: "framework", target: name, detail: { id, parentId } });
	return id;
}

/**
 * 本地部门没有外部主键，但唯一约束是 (tenant_id, origin, origin_id)，
 * 所以给它一个生成出来的稳定串（不复用自增 id：那要「先插后改」，且跨库导出会错乱）。
 */
function localOriginId(): string {
	// 用 getRandomValues 而不是 randomHex：前者在 oj 运行时与 Node 两侧都有
	// （global.d.ts 声明 + Node 原生 `crypto`），后端 BDD 夹具没有 oj 的 crypto 增补，
	// 用 randomHex 会让这条路径在测试里直接 TypeError。
	const bytes = crypto.getRandomValues(new Uint8Array(8));
	let hex = "";
	for (const b of bytes)
		hex += b.toString(16).padStart(2, "0");
	return `l${hex}`;
}

/** 改部门（基线 CRUD）。按 D13 只放行 origin='local'。 */
export async function updateDepartment(id: number, patch: { name?: string, nameEn?: string | null, orderNo?: number }, deps: OrgDeps): Promise<void> {
	const dept = await findDepartment(id);
	assertLocal(dept, "修改");
	const cols: Record<string, unknown> = { update_time: deps.now() };
	if (patch.name !== undefined) {
		const name = assertValidName(patch.name);
		await assertSiblingNameUnique(name, dept.parentId, id);
		cols.name = name;
	}
	if (patch.nameEn !== undefined)
		cols.name_en = patch.nameEn;
	if (patch.orderNo !== undefined)
		cols.order_no = Number(patch.orderNo);
	await db.table("sys_department").update(cols).where({ field: "id", op: "eq", value: id }).run();
	await recordOp({ action: "org.department.update", module: "framework", target: String(cols.name ?? dept.name ?? `#${id}`), detail: { id } });
}

/**
 * 删部门（基线 CRUD）。按 D13 只放行 origin='local'。
 *
 * 企微帮助中心 17413 §六：**部门需为空**（既无子部门、也无成员）才允许删除。
 * 因此不再级联清成员关联——让管理员先把人移走或删号，再删部门，避免误删成员关系。
 */
export async function deleteDepartment(id: number): Promise<void> {
	const dept = await findDepartment(id);
	assertLocal(dept, "删除");
	const children = await allRows(() => db.table("sys_department").select(["id"]).where({ field: "parent_id", op: "eq", value: id }).where({ field: "deleted", op: "eq", value: 0 }));
	if (children.length)
		fail(400, "该部门下还有子部门，请先移除或删除子部门");
	const members = await allRows(() => db.table("sys_dept_member").select(["id"]).where({ field: "dept_id", op: "eq", value: id }));
	if (members.length)
		fail(400, "该部门下还有成员，请先移出成员再删除部门");
	await db.tx(async (t) => {
		await t.table("sys_department").where({ field: "id", op: "eq", value: id }).delete().run();
	});
	await recordOp({ action: "org.department.delete", module: "framework", target: String(dept.name ?? `#${id}`), detail: { id } });
}

/** 移动部门（改父级 + 排序）。按 D13 只放行 origin='local'。 */
export async function moveDepartment(id: number, parentId: number | null, deps: OrgDeps): Promise<void> {
	const dept = await findDepartment(id);
	assertLocal(dept, "移动");
	const target = parentId == null ? null : Number(parentId);
	const all = await listDepartments({ includeDeleted: true, includeHidden: true });
	if (target != null) {
		await findDepartment(target); // 目标父行不存在直接 404（与 createDepartment 同款 findDepartment）
		if (target === id)
			fail(400, "cannot move a department into itself");
		// 环检测：**沿 target 向上**走父链，撞到 id 即成环。
		//
		// 方向别搞反：把 id 挂到 target 下形成的环是 `id → target → … → id`，
		// 也就是「id 是 target 的祖先」。所以要从 target 往上找 id，不是从 target
		// 往下找（往下找只会漏判——实测把父部门挂到自己的孙部门下被放行，树直接成环）。
		const parentOf = new Map<number, number>();
		for (const d of all) {
			if (d.parentId != null)
				parentOf.set(d.id, d.parentId);
		}
		let hop: number | null = target;
		for (let i = 0; i <= all.length && hop != null; i++) {
			if (hop === id)
				fail(400, "cannot move a department into its own descendant");
			hop = parentOf.get(hop) ?? null;
		}
		if (await countDepartments({ field: "parent_id", op: "eq", value: target }) >= MAX_NODES_PER_DEPARTMENT)
			fail(400, `每个部门下的节点不能超过 ${MAX_NODES_PER_DEPARTMENT} 个`);
	}
	// 深度按整棵子树校验：把一棵高子树挂到深父下，不能只算父的深度
	// depthOf(target) 自身已校验父链深度 ≤ MAX_DEPTH
	const parentDepth = await depthOf(target);
	if (parentDepth + (await subtreeHeight(id, all)) - 1 > MAX_DEPTH)
		fail(400, `部门最大层级为 ${MAX_DEPTH} 层`);
	await assertSiblingNameUnique(dept.name ?? "", target, id);
	await db.table("sys_department").update({ parent_id: target, update_time: deps.now() }).where({ field: "id", op: "eq", value: id }).run();
	await recordOp({ action: "org.department.move", module: "framework", target: String(dept.name ?? `#${id}`), detail: { id, parentId: target } });
}

/**
 * 同级上移 / 下移（企微帮助中心 17413 §五）。
 *
 * 排序口径与列表一致：`order_no DESC, id ASC`，所以「上移」= 与前一个兄弟交换位置。
 * 若相邻兄弟 order_no 相同，直接交换值不会改变顺序，故先按当前顺序给同级重排连续序号
 * （步长 10，留空档给后续插入），再交换相邻两项，保证界面上一定移动一格。
 */
export async function reorderDepartment(id: number, direction: "up" | "down", deps: OrgDeps): Promise<void> {
	const dept = await findDepartment(id);
	assertLocal(dept, "移动");
	const siblings = (await listDepartments({ includeDeleted: true, includeHidden: true }))
		.filter(d => d.parentId === dept.parentId)
		.sort((a, b) => b.orderNo - a.orderNo || a.id - b.id);
	const idx = siblings.findIndex(d => d.id === id);
	if (idx < 0)
		fail(404, "department not found");
	const swapIdx = direction === "up" ? idx - 1 : idx + 1;
	if (swapIdx < 0 || swapIdx >= siblings.length)
		fail(400, direction === "up" ? "已经是同级第一个部门" : "已经是同级最后一个部门");
	// 按当前顺序重排连续序号（同一批 siblings 内一次性落库）
	const orders = new Map<number, number>();
	siblings.forEach((d, i) => orders.set(d.id, (siblings.length - i) * 10));
	const a = siblings[idx]!;
	const b = siblings[swapIdx]!;
	const orderA = orders.get(a.id)!;
	const orderB = orders.get(b.id)!;
	orders.set(a.id, orderB);
	orders.set(b.id, orderA);
	for (const d of siblings)
		await db.table("sys_department").update({ order_no: orders.get(d.id)!, update_time: deps.now() }).where({ field: "id", op: "eq", value: d.id }).run();
	await recordOp({ action: "org.department.reorder", module: "framework", target: String(dept.name ?? `#${id}`), detail: { id, direction } });
}

/**
 * D14 保底出口：把一行脱离适配器管辖（origin → local），此后 CRUD 全开、同步不再改写它。
 *
 * 反向操作（转回外部源）**不提供**：转回去后下一次同步会立刻按源口径改写，语义不可控。
 */
export async function detachToLocal(id: number, deps: OrgDeps): Promise<void> {
	const dept = await findDepartment(id);
	if (dept.origin === ORIGIN_LOCAL)
		return;
	await db.table("sys_department").update({ origin: ORIGIN_LOCAL, update_time: deps.now() }).where({ field: "id", op: "eq", value: id }).run();
	await recordOp({ action: "org.department.detach", module: "framework", target: String(dept.name ?? `#${id}`), detail: { id, from: dept.origin } });
}

/**
 * 部门成员（含 users 的展示字段）。
 * 分两次查而不是 join：构造器的 `join ... ON` 带值条件有已知缺口，而 in 查询足够快。
 */
export async function listMembers(deptId: number): Promise<DeptMember[]> {
	const links = await allRows(() => db.table("sys_dept_member").select(["user_id", "dept_id", "order_no", "is_leader", "is_main"]).where({ field: "dept_id", op: "eq", value: deptId }).orderBy([{ field: "order_no", dir: "desc" }, { field: "user_id", dir: "asc" }])) as Array<Record<string, unknown>>;
	if (!links.length)
		return [];
	const ids = links.map(r => Number(r.user_id));
	const users = await allRows(() => db.table("users").select(["id", "username", "display_name"]).where({ field: "id", op: "in", value: ids })) as Array<{ id: number, username: string, display_name: string | null }>;
	const byId = new Map(users.map(u => [Number(u.id), u]));
	return links.map((r) => {
		const u = byId.get(Number(r.user_id));
		return {
			userId: Number(r.user_id),
			deptId: Number(r.dept_id),
			orderNo: Number(r.order_no ?? 0),
			isLeader: Number(r.is_leader ?? 0) === 1,
			isMain: Number(r.is_main ?? 0) === 1,
			username: u ? String(u.username) : "",
			displayName: u ? u.display_name : null,
		};
	});
}

/** 加人进部门（基线 CRUD）。部门的 origin 不限制加人——「谁在这个部门」本站始终可调。 */
export async function addMember(deptId: number, userId: number, opts: { isLeader?: boolean, isMain?: boolean, orderNo?: number } = {}, deps: OrgDeps): Promise<void> {
	await findDepartment(deptId);
	const exists = await db.table("sys_dept_member").select(["id"]).where({ and: [
		{ field: "user_id", op: "eq", value: userId },
		{ field: "dept_id", op: "eq", value: deptId },
	] }).all();
	if (exists.length)
		fail(400, "user already in this department");
	try {
		await db.table("sys_dept_member").insert({
			user_id: userId,
			dept_id: deptId,
			order_no: Number(opts.orderNo ?? 0),
			is_leader: opts.isLeader ? 1 : 0,
			is_main: opts.isMain ? 1 : 0,
			update_time: deps.now(),
		}).run();
	}
	catch (e) {
		// 并发插入者先落 → 视为已存在（同 saveProfile / ensureWecomUser 的先例）
		if (!/unique|constraint/i.test(e instanceof Error ? e.message : String(e)))
			throw e;
	}
	if (opts.isMain)
		await setMainDepartment(userId, deptId, deps);
	await recordOp({ action: "org.member.add", module: "framework", target: `#${userId}`, detail: { deptId } });
}

/** 改成员属性（基线 CRUD）：只改已存在的关联行，不存在即 404（与 upsertMember 的「无则建」相反） */
export async function updateMember(deptId: number, userId: number, patch: { isLeader?: boolean, isMain?: boolean, orderNo?: number }, deps: OrgDeps): Promise<void> {
	const scope = { and: [
		{ field: "user_id", op: "eq", value: userId },
		{ field: "dept_id", op: "eq", value: deptId },
	] };
	const rows = await db.table("sys_dept_member").select(["id"]).where(scope).all();
	if (!rows.length)
		fail(404, "user is not in this department");
	const cols: Record<string, unknown> = { update_time: deps.now() };
	if (patch.isLeader !== undefined)
		cols.is_leader = patch.isLeader ? 1 : 0;
	if (patch.orderNo !== undefined)
		cols.order_no = Number(patch.orderNo);
	if (patch.isMain !== undefined)
		cols.is_main = patch.isMain ? 1 : 0;
	await db.table("sys_dept_member").update(cols).where(scope).run();
	if (patch.isMain)
		await setMainDepartment(userId, deptId, deps);
	await recordOp({ action: "org.member.update", module: "framework", target: `#${userId}`, detail: { deptId, ...patch } });
}

/** 移出部门（基线 CRUD） */
export async function removeMember(deptId: number, userId: number, deps: OrgDeps): Promise<void> {
	await db.table("sys_dept_member").where({ and: [
		{ field: "user_id", op: "eq", value: userId },
		{ field: "dept_id", op: "eq", value: deptId },
	] }).delete().run();
	await recordOp({ action: "org.member.remove", module: "framework", target: `#${userId}`, detail: { deptId, updateTime: deps.now() } });
}

/** 设主部门：同一用户在全租户内至多一行 is_main=1（企微 main_department 缺失时由调用方兜底） */
export async function setMainDepartment(userId: number, deptId: number, deps: OrgDeps): Promise<void> {
	await db.tx(async (t) => {
		await t.table("sys_dept_member").update({ is_main: 0, update_time: deps.now() }).where({ field: "user_id", op: "eq", value: userId }).run();
		await t.table("sys_dept_member").update({ is_main: 1, update_time: deps.now() }).where({ and: [
			{ field: "user_id", op: "eq", value: userId },
			{ field: "dept_id", op: "eq", value: deptId },
		] }).run();
	});
}

// ---------------------------------------------------------------------------
// 适配器专用写路径（企微 / LDAP / …）：不做归属权校验——适配器就是该 origin 的拥有者
// ---------------------------------------------------------------------------

/**
 * 按 (origin, origin_id) 幂等写入部门，返回本地 id。
 *
 * 只更新**结构字段**（name / parent / order）。刻意**不改** sync_visible、deleted、origin：
 * 前两者由 reconcile 与删除事件维护，后者只有「转为本地维护」(D14) 能改。
 */
export async function upsertDepartment(input: {
	origin: string
	originId: string
	parentId: number | null
	name: string | null
	orderNo?: number
}, deps: OrgDeps): Promise<number> {
	const scope = { and: [
		{ field: "origin", op: "eq", value: input.origin },
		{ field: "origin_id", op: "eq", value: input.originId },
	] };
	const cols = {
		parent_id: input.parentId,
		name: input.name,
		order_no: Number(input.orderNo ?? 0),
		update_time: deps.now(),
	};
	const rows = await db.table("sys_department").select(["id"]).where(scope).all() as Array<{ id: number }>;
	if (rows.length) {
		await db.table("sys_department").update(cols).where(scope).run();
		return Number(rows[0]!.id);
	}
	try {
		const inserted = await db.table("sys_department").insert({
			origin: input.origin,
			origin_id: input.originId,
			sync_visible: 1,
			deleted: 0,
			...cols,
		}).returning(["id"]).run() as Array<{ id: number }>;
		return Number(inserted[0]!.id);
	}
	catch (e) {
		// 并发插入者先落：转为更新并回查（同 saveProfile 的先例）
		if (!/unique|constraint/i.test(e instanceof Error ? e.message : String(e)))
			throw e;
		await db.table("sys_department").update(cols).where(scope).run();
		const again = await db.table("sys_department").select(["id"]).where(scope).all() as Array<{ id: number }>;
		return Number(again[0]!.id);
	}
}

/** 按 (user_id, dept_id) 幂等写入成员关联 */
export async function upsertMember(input: {
	userId: number
	deptId: number
	orderNo?: number
	isLeader?: boolean
	isMain?: boolean
}, deps: OrgDeps): Promise<void> {
	const scope = { and: [
		{ field: "user_id", op: "eq", value: input.userId },
		{ field: "dept_id", op: "eq", value: input.deptId },
	] };
	const cols = {
		order_no: Number(input.orderNo ?? 0),
		is_leader: input.isLeader ? 1 : 0,
		is_main: input.isMain ? 1 : 0,
		update_time: deps.now(),
	};
	const rows = await db.table("sys_dept_member").select(["id"]).where(scope).all();
	if (rows.length) {
		await db.table("sys_dept_member").update(cols).where(scope).run();
		return;
	}
	try {
		await db.table("sys_dept_member").insert({ user_id: input.userId, dept_id: input.deptId, ...cols }).run();
	}
	catch (e) {
		if (!/unique|constraint/i.test(e instanceof Error ? e.message : String(e)))
			throw e;
		await db.table("sys_dept_member").update(cols).where(scope).run();
	}
}

/**
 * 标记「本轮同步命中」（墓碑回收的正面证据）。
 * 只作用于**指定 origin**——漏了这个条件，本地建的部门会被第一轮同步集体判死（D13）。
 *
 * 顺带把 `sync_visible` 拉回 1：上一轮因可见范围收窄被判隐的部门，这一轮又出现了，
 * 只写 `seen_job_id` 会让它永远隐身（reconcile 只置 0，没有任何地方置回 1）。
 */
export async function markSeen(origin: string, deptIds: number[], jobId: number, deps: OrgDeps): Promise<void> {
	if (!deptIds.length)
		return;
	await db.table("sys_department").update({ seen_job_id: jobId, sync_visible: 1, update_time: deps.now() }).where({ and: [
		{ field: "origin", op: "eq", value: origin },
		{ field: "id", op: "in", value: deptIds },
	] }).run();
}

/**
 * 墓碑回收：把「上一轮见过、这一轮没见」的部门置为不可见。
 *
 * 两条硬纪律：
 *   1. **只作用于指定 origin**（D13）；
 *   2. **只在调用方确认本轮完整（无 skip）后调用**——否则「上游抖了一下」会被误判成
 *      「这些部门被删了」，表现是组织架构大面积消失（D9）。调用方负责判断。
 * 另：`deleted` 只由外部源的删除事件置（D9），这里不动它。
 */
export async function reconcileHidden(origin: string, jobId: number, deps: OrgDeps): Promise<number> {
	return Number(await db.table("sys_department").update({ sync_visible: 0, update_time: deps.now() }).where({ and: [
		{ field: "origin", op: "eq", value: origin },
		{ field: "sync_visible", op: "eq", value: 1 },
		{ field: "seen_job_id", op: "lt", value: jobId },
	] }).run());
}

/**
 * 外部源侧的部门删除事件：置 `deleted=1`（软删，保留壳以防成员关联悬挂），**级联到整棵子树**。
 *
 * 为什么级联：企微的 `delete_party` 只报被删的那一个 id。可见范围之外的子部门未必各自收到通知，
 * 不在这里一并标记，子树就会挂在一个已删的父节点上——列表按 `deleted=0` 过滤后它们变成孤儿，
 * 只能在 `buildTree` 里靠「父不在 → 提根」补救，而那时已经看不出它们本该消失。
 *
 * 这也是 `deleted=1` 的**唯一**写入点：`reconcileHidden` 只动 `sync_visible`（可见范围收窄，
 * 不是删除）——两者混用会把「看不见」和「没了」变成同一件事。
 */
export async function markDeleted(origin: string, originId: string, deps: OrgDeps): Promise<number> {
	const rows = await db.table("sys_department").select(["id", "origin_id", "parent_id"]).where({ field: "origin", op: "eq", value: origin }).all() as Array<Record<string, unknown>>;
	const rootId = rows.find(r => String(r.origin_id) === originId)?.id;
	if (rootId == null)
		return 0;
	const childrenOf = new Map<number, number[]>();
	for (const r of rows) {
		if (r.parent_id == null)
			continue;
		const pid = Number(r.parent_id);
		const list = childrenOf.get(pid);
		if (list)
			list.push(Number(r.id));
		else
			childrenOf.set(pid, [Number(r.id)]);
	}
	// 广度优先收集子树。不加 visited 也不会死循环（真成环时每个节点只会被推一次），
	// 但结构脏到成环时不该再信任 parent_id，故仍按集合去重。
	const ids: number[] = [];
	const seen = new Set<number>();
	const queue = [Number(rootId)];
	while (queue.length) {
		const id = queue.shift()!;
		if (seen.has(id))
			continue;
		seen.add(id);
		ids.push(id);
		for (const child of childrenOf.get(id) ?? [])
			queue.push(child);
	}
	await db.table("sys_department").update({ deleted: 1, sync_visible: 0, update_time: deps.now() }).where({ and: [
		{ field: "origin", op: "eq", value: origin },
		{ field: "id", op: "in", value: ids },
	] }).run();
	// 返回「命中的子树节点数」而不是 affected-rows：三方言 affected-rows 口径不一致，
	// 且已删的行再删一次可能计 0——调用方要的是「标了几个」，不是「改了几行」。
	return ids.length;
}
