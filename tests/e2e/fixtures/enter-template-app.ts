import type { Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect } from "@playwright/test";

/**
 * 模板工程 dev 服务的 db（本文件位于 tests/e2e/fixtures，上溯三级到仓库根）。
 * 新布局（src/<name>/{api,web}）下 db 与 config.yaml 同在工程根；
 * api/db.sqlite 是旧布局残留，oj 已不读写它，指回去会让归一静默打空。
 */
const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const DB_PATH = path.join(REPO_ROOT, "packages/cli/templates/db.sqlite");
const SEED_PATH = path.join(REPO_ROOT, "packages/cli/templates/src/app/api/_platform/seed.sql");

/**
 * 直连 dev 库改数据：给「页面已就绪但业务前置要造数据」的用例用（如企微一次性票据）。
 * 走 sqlite3 CLI 与 `resetAdminFixture` 同一口径，不经 API——断言的是前端消费而非写入。
 */
export function execSql(sql: string): string {
	return execFileSync("sqlite3", [DB_PATH, sql], { encoding: "utf-8" });
}

/**
 * 归一 admin 账号夹具（幂等）：口令重置为种子值（aA123456）+ 清 must_change +
 * 清登录限流窗口。全新 db 的 admin 是 must_change=1，会弹强制改密阻塞 e2e；
 * 上一轮 e2e 若改过口令，本轮 aA123456 登不上——都靠这里归一。
 */
export function resetAdminFixture(): void {
	const grep = execFileSync("grep", ["-oE", String.raw`\$2y\$10\$[A-Za-z0-9./]+`, SEED_PATH], { encoding: "utf-8" });
	const hash = grep.split("\n")[0]!.trim();
	// 归一全部种子账号（admin/superadmin/editor/viewer 口令均 aA123456），
	// 任何用例改过口令后下一轮都能登回；清 must_change + 登录限流窗口。
	execFileSync("sqlite3", [DB_PATH, `UPDATE users SET password_hash='${hash}', must_change=0 WHERE username IN ('admin','superadmin','editor','viewer');`]);
	execFileSync("sqlite3", [DB_PATH, "DELETE FROM sys_login_throttle; DELETE FROM sys_rate_window;"]);
}

/**
 * 进入模板主界面：goto → 登录 → 等布局 chrome 就绪。
 * 前置：resetAdminFixture() 已跑（globalSetup）。
 *
 * `account` 缺省 admin/aA123456；超管专属页面（代开发后台等）传 `{ username: "superadmin" }`。
 */
export async function enterTemplateApp(
	page: Page,
	account: { username?: string, password?: string } = {},
): Promise<void> {
	const username = account.username ?? "admin";
	const password = account.password ?? "aA123456";
	// 全量套件同 IP 密集登录会撞 login:ip:<ip> 30 次/60s 窗口（login-throttle.ts）致 429 偶发失败；无 e2e 断言登录 429，窄清该前缀
	execFileSync("sqlite3", [DB_PATH, "DELETE FROM sys_rate_window WHERE rate_key LIKE 'login:ip:%';"]);
	await page.goto("/");
	const submit = page.locator("form button[type=\"submit\"]").first();
	await expect(submit).toBeVisible({ timeout: 15_000 });
	await page.locator("form input").first().fill(username);
	await page.locator("form input[type=\"password\"]").fill(password);
	await submit.click();
	await expect(page.locator("header")).toBeVisible({ timeout: 20_000 });
	await expect(page.locator(".ant-menu li").first()).toBeVisible({ timeout: 20_000 });
}

/**
 * 页外 API 调用的通用头：Bearer + 租户。
 *
 * `X-TENANT-ID` 必带：tenant.enable 后除 anonymous_paths 白名单外缺头即
 * 400 `missing tenant header`。这里写死部署默认租户（前端 `DEFAULT_TENANT` 同值）——
 * 模板 e2e 跑的是单租户 dev 站点，多租户场景另行带参。
 */
export function apiHeaders(token: string): Record<string, string> {
	return { "Authorization": `Bearer ${token}`, "X-TENANT-ID": "default" };
}

/** 用页外 request 直登 API，返回 Bearer token（给 push 端点造确定性数据用） */
export async function apiLogin(page: Page): Promise<string> {
	const res = await page.request.post("/api/auth/login", {
		// 登录无 token：强绑定（tenant.require_signed_claim）下裸租户头没有 claim 可复核，
		// 会被 403 `tenant requires a signed claim`；租户改由请求体自报（与 runtime 前端、
		// site.ts::login 同口径）。带 Bearer 的请求仍走 apiHeaders() 的 X-TENANT-ID。
		data: { username: "admin", password: "aA123456", tenant: "default" },
	});
	const body = await res.json();
	if (body.code !== 0)
		throw new Error(`API login failed: ${JSON.stringify(body)}`);
	return body.data.access_token as string;
}
