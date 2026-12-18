// ojm trust（P2-2，C2-38/39，G3 双轨第一轨 / G5）：宿主信任库运维瘦客户端。
// 子命令：
//   ojm trust ls                                  —— 列表（GET  /api/oj-market/trust）
//   ojm trust add <key_id> <pubkey_hex>           —— 新增信任（POST /api/oj-market/trust/key）
//   ojm trust revoke <key_id>                     —— 吊销（DELETE /api/oj-market/trust/key?key_id=）
//   ojm trust confirm --task <task_id>            —— TOFU 确认（P2-3）：先展示指纹再调 POST /market/trust
// 本地零状态，纯转发（uninstall.ts 同款）；operator 由站点侧按登录用户反查，CLI 不传。
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { exportRawPublicKeyHex } from "./lifecycle/sign";
import { callApi, login, resolveSite } from "./site";

export interface TrustOptions {
	siteUrl?: string
	user?: string
	pass?: string
	/** TOFU 确认目标任务 id（confirm 子命令；--task） */
	task?: string
	/** 测试注入；缺省 globalThis.fetch */
	fetchFn?: typeof fetch
}

export interface TrustKeyRow {
	key_id: string
	public_key: string
	added_at: number
}

/** 指纹分组展示（TOFU 人确认的可读形态：每 8 hex 一组，契约 §2.11） */
export function formatFingerprint(fp: string): string {
	return (fp.match(/.{1,8}/g) ?? []).join(" ");
}

/** 指纹 = sha256Hex(publicKey)（契约 §2.11，与 isolate 侧同口径；CLI 在 Node 侧本地计算） */
function fingerprintOf(publicKeyHex: string): string {
	return createHash("sha256").update(Buffer.from(publicKeyHex, "hex")).digest("hex");
}

function printRows(rows: TrustKeyRow[]): void {
	if (rows.length === 0) {
		console.log("[ojm] 信任库为空（未信任任何发布方 key_id）");
		return;
	}
	for (const r of rows)
		console.log(`[ojm] ${r.key_id}  added_at=${new Date(r.added_at).toISOString()}  fp=${formatFingerprint(fingerprintOf(r.public_key))}`);
}

/** 本地密钥目录 ~/.ojm/keys/<key_id>/（keygen 落盘点；可经 OJM_KEYS_DIR 覆盖） */
function localKeyDir(keyId: string): string | null {
	if (keyId.includes("/") || keyId.includes("\\") || keyId.includes(".."))
		return null;
	const root = process.env.OJM_KEYS_DIR ?? path.join(os.homedir(), ".ojm", "keys");
	return path.join(root, keyId);
}

/** 从本地密钥派生公钥 hex（private.pem → raw 32B；public.hex 回落；都无 → null） */
function localPublicKeyHex(keyId: string): string | null {
	const dir = localKeyDir(keyId);
	if (dir === null)
		return null;
	try {
		const pemFile = path.join(dir, "private.pem");
		if (fs.existsSync(pemFile))
			return exportRawPublicKeyHex(fs.readFileSync(pemFile, "utf8"));
	}
	catch {}
	try {
		const hexFile = path.join(dir, "public.hex");
		if (fs.existsSync(hexFile)) {
			const hex = fs.readFileSync(hexFile, "utf8").trim();
			if (/^[0-9a-f]{64}$/i.test(hex))
				return hex.toLowerCase();
		}
	}
	catch {}
	return null;
}

/**
 * 子命令分派：ls / add <key_id> [pubkey_hex] / revoke <key_id>。
 * 站点侧拒（key_id 命名空间/公钥形态 400、撞绑定 409）打印人话 message 并 exitCode 1。
 * add 的 pubkey_hex 可省略：从本地 ~/.ojm/keys/<key_id>/private.pem 派生（私钥不出目录）。
 */
export async function trustCommand(sub: string, args: string[], opts: TrustOptions = {}): Promise<void> {
	// 先校验后登录（uninstall.ts 同纪律：用法错误不发网络）
	switch (sub) {
		case "ls":
			break;
		case "add": {
			const [keyId, givenPublicKey] = args;
			if (!keyId)
				throw new Error("[ojm] 用法：ojm trust add <key_id> [pubkey_hex]——key_id 形如 <publisher>.<id>（全小写），pubkey_hex 为 64 hex Ed25519 公钥；省略时从本地 ~/.ojm/keys/<key_id>/ 派生公钥");
			const publicKey = givenPublicKey ?? localPublicKeyHex(keyId) ?? undefined;
			if (publicKey === undefined)
				throw new Error(`[ojm] 用法：ojm trust add ${keyId} <pubkey_hex>——未给公钥且本地 ~/.ojm/keys/${keyId}/private.pem 不存在；请显式给 64 hex 公钥，或先用 ojm keygen 生成私钥`);
			args = [keyId, publicKey];
			break;
		}
		case "revoke": {
			const [keyId] = args;
			if (!keyId)
				throw new Error("[ojm] 用法：ojm trust revoke <key_id>——吊销该发布方：只阻断新装/升级，不动已装方案");
			break;
		}
		case "confirm": {
			if (!opts.task || opts.task.trim() === "")
				throw new Error("[ojm] 用法：ojm trust confirm --task <task_id>——对 needs_trust 安装任务确认未知发布方指纹后入信任库");
			break;
		}
		default:
			throw new Error(`[ojm] 未知 trust 子命令：${sub || "(空)"}——可用：ls / add <key_id> <pubkey_hex> / revoke <key_id> / confirm --task <task_id>`);
	}
	const fetchFn = opts.fetchFn ?? globalThis.fetch;
	const { base, user, pass } = resolveSite(opts);
	const token = await login(fetchFn, base, user, pass);
	switch (sub) {
		case "ls": {
			const result = await callApi<{ keys: TrustKeyRow[], note: string | null }>(fetchFn, base, token, "GET", "/api/oj-market/trust");
			if (result.note)
				console.log(`[ojm] 注意：${result.note}`);
			printRows(result.keys ?? []);
			break;
		}
		case "add": {
			const [keyId, publicKey] = args;
			const result = await callApi<{ result: "added" | "exists_same" }>(fetchFn, base, token, "POST", "/api/oj-market/trust/key", { key_id: keyId, public_key: publicKey });
			console.log(result.result === "added" ? `[ojm] 已信任发布方：${keyId}` : `[ojm] 该 key_id 已在信任库且公钥一致（无需重复添加）：${keyId}`);
			break;
		}
		case "revoke": {
			const [keyId] = args;
			const result = await callApi<{ revoked: boolean }>(fetchFn, base, token, "DELETE", `/api/oj-market/trust/key?key_id=${encodeURIComponent(keyId)}`);
			console.log(result.revoked ? `[ojm] 已吊销：${keyId}（已装方案继续运行，新装/升级将被拒）` : `[ojm] 信任库中无此 key_id：${keyId}`);
			if (!result.revoked)
				process.exitCode = 1;
			break;
		}
		case "confirm": {
			const taskId = opts.task!.trim();
			// 先取任务记录展示指纹（防「确认 A、落 B」：人看到的与服务端入信任库的同源）
			const rec = await callApi<{ id: string, status: string, name: string, version: string, trust?: { key_id: string, public_key: string, fingerprint: string } }>(fetchFn, base, token, "GET", `/api/oj-market/task?id=${encodeURIComponent(taskId)}`);
			if (rec.trust === undefined || rec.status !== "needs_trust")
				throw new Error(`[ojm] 任务 ${taskId} 不在待信任确认状态（status=${rec.status}）——无需确认`);
			console.log(`[ojm] 待信任发布方：${rec.trust.key_id}`);
			console.log(`[ojm] 指纹（sha256(publicKey)，请与发布方公布值逐字核对）：${formatFingerprint(rec.trust.fingerprint)}`);
			console.log("[ojm] 确认即把该公钥加入宿主信任库（首次绑定不可改；吊销只阻断新装/升级，不动已装方案）");
			const result = await callApi<{ result: "added" | "exists_same", key_id: string }>(fetchFn, base, token, "POST", "/api/oj-market/trust", { task_id: taskId });
			console.log(result.result === "added" ? `[ojm] 已信任发布方：${result.key_id}——重试安装命令即可继续（CDN 源重试自动重下，file 源重传包体与 .sig）` : `[ojm] 该发布方已在信任库：${result.key_id}——直接重试安装即可`);
			break;
		}
	}
}
