// ojm dev 配置表模式 spec（设计稿 20261216-0038 §3 表 5 用例）：
// 纯函数（resolveConfigTableDsn / maskDsnForLog）直接测；devServer 接线经
// ojStarter / configInitRunner 注入桩钉住——init 先于 serve、DSN 替代 yaml 实参、
// 无开关时 runner 不跑且 starter 仍收 tmp yaml 路径（现状回归钉，BDD 场景③）。

import type http from "node:http";
import type { OjProcess } from "../oj";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { devServer, maskDsnForLog, resolveConfigFrom, resolveConfigTableDsn } from "../dev";
import { UsageError } from "../exit-codes";

let root = "";

afterEach(() => {
	if (root)
		fs.rmSync(root, { recursive: true, force: true });
	root = "";
});

// 供给 dev secrets 用的 oj 桩：keygen 落哑 key 对；seal/open 做 ENC[...] 恒等往返
// （provisionDevSecrets 的幂等/红线检查全走 `oj secret *` 子命令，恒等往返即可放行）
const FAKE_OJ = [
	"#!/usr/bin/env node",
	"const fs = require(\"node:fs\");",
	"const a = process.argv.slice(2);",
	"if (a[0] === \"secret\" && a[1] === \"keygen\") {",
	"\tconst dir = a[a.indexOf(\"--out-dir\") + 1];",
	"\tfs.writeFileSync(dir + \"/secrets-private.pem\", \"fake-private\\n\");",
	"\tfs.writeFileSync(dir + \"/secrets-public.pem\", \"fake-public\\n\");",
	"\tprocess.exit(0);",
	"}",
	"if (a[0] === \"secret\" && a[1] === \"seal\") {",
	"\tlet input = \"\";",
	"\tprocess.stdin.setEncoding(\"utf-8\");",
	"\tprocess.stdin.on(\"data\", (d) => { input += d; });",
	"\tprocess.stdin.on(\"end\", () => process.stdout.write(\"ENC[\" + input.trim() + \"]\"));",
	"\treturn;",
	"}",
	"if (a[0] === \"secret\" && a[1] === \"open\") {",
	"\tprocess.stdout.write(a[a.length - 1].replace(/^ENC\\[/, \"\").replace(/\\]$/, \"\"));",
	"\tprocess.exit(0);",
	"}",
	"process.exit(0);",
	"",
].join("\n");

function newProject(): string {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-devct-"));
	// flat 布局（web/<name>/entry.ts）：不触发 module-root 能力门禁
	fs.mkdirSync(path.join(root, "web", "demo"), { recursive: true });
	fs.writeFileSync(path.join(root, "web", "demo", "entry.ts"), "export default {};\n");
	fs.mkdirSync(path.join(root, "bin"), { recursive: true });
	fs.writeFileSync(path.join(root, "bin", "oj"), FAKE_OJ, { mode: 0o755 });
	fs.writeFileSync(path.join(root, "bin", ".oj-version"), "v0.2.99");
	// 无 certificate_path → ensureDevCert no-op；端口取高位避占用
	fs.writeFileSync(
		path.join(root, "config.yaml"),
		"server:\n  host: 127.0.0.1\n  port: 39791\nmounts:\n  - prefix: /api\n    api: api\n",
	);
	fs.mkdirSync(path.join(root, ".stub-shell"), { recursive: true });
	return root;
}

const stubOj: OjProcess = { port: 19001, ready: Promise.resolve(), stop: async () => {} };

async function closeServer(server: http.Server): Promise<void> {
	await new Promise<void>((resolve) => {
		server.close(() => resolve());
	});
}

describe("resolveConfigTableDsn（纯函数）", () => {
	it("①given 无值开关 When 解析 Then 缺省 sqlite 路径（含 cac 裸旗标空串形态）", () => {
		const projectRoot = newProject();
		expect(resolveConfigTableDsn(projectRoot, true)).toBe(`sqlite://${projectRoot}/.ojm-dev-config.sqlite`);
		expect(resolveConfigTableDsn(projectRoot, "")).toBe(`sqlite://${projectRoot}/.ojm-dev-config.sqlite`);
	});

	it("②given 自定 DSN When 解析 Then 原样透传", () => {
		const projectRoot = newProject();
		const dsn = "mysql://user:pass@db.example.com:3306/ojm";
		expect(resolveConfigTableDsn(projectRoot, dsn)).toBe(dsn);
	});

	it("③given 无开关 When 解析 Then undefined（现状零变化）", () => {
		const projectRoot = newProject();
		expect(resolveConfigTableDsn(projectRoot, undefined)).toBeUndefined();
		expect(resolveConfigTableDsn(projectRoot, false)).toBeUndefined();
	});
});

describe("maskDsnForLog（纯函数）", () => {
	it("④given 带 userinfo 的 DSN When 打日志 Then 口令打码；sqlite 无 userinfo 原样", () => {
		expect(maskDsnForLog("mysql://user:pass@db.example.com:3306/ojm")).toBe("mysql://user:******@db.example.com:3306/ojm");
		expect(maskDsnForLog("postgres://alice:s3cret@10.0.0.8:5432/oj")).toBe("postgres://alice:******@10.0.0.8:5432/oj");
		expect(maskDsnForLog("sqlite:///x/.ojm-dev-config.sqlite")).toBe("sqlite:///x/.ojm-dev-config.sqlite");
	});
});

describe("devServer 接线（runner 注入侧钉）", () => {
	/** 全链路桩装配：返回 init/serve 调用序与 starter 实参，devServer 返回后须 closeServer */
	async function startWithStubs(
		projectRoot: string,
		extra: Partial<Parameters<typeof devServer>[1]> = {},
		port = 36174,
	) {
		const order: string[] = [];
		let servedConfig = "";
		const server = await devServer(projectRoot, {
			buildModulesFn: async () => {},
			configInitRunner: (got, from) => {
				order.push(`init:${got}|${from}`);
			},
			ojStarter: (configPath) => {
				order.push(`serve:${configPath}`);
				servedConfig = configPath;
				return stubOj;
			},
			convergeTrigger: () => {},
			port,
			...extra,
		});
		return { order, servedConfig, server };
	}

	it("⑤a given 自定 DSN 开关 When devServer Then init 先于 serve、starter 收 DSN、口令不进日志", async () => {
		const projectRoot = newProject();
		const dsn = "mysql://ojm:sup3rsecret@db.example.com:3306/ojm";
		const logs: string[] = [];
		const origLog = console.log;
		console.log = (msg?: unknown) => {
			logs.push(String(msg));
		};
		let server: http.Server;
		let order: string[];
		let servedConfig: string;
		try {
			({ order, servedConfig, server } = await startWithStubs(projectRoot, { configTable: dsn }));
		}
		finally {
			console.log = origLog;
		}
		await closeServer(server);
		expect(order).toHaveLength(2);
		expect(order[0]).toBe(`init:${dsn}|${path.join(projectRoot, ".ojm-tmp-config.yaml")}`);
		expect(servedConfig).toBe(dsn);
		// 终端打印脱敏（BDD 场景②）：明文口令不出现，掩码形态出现
		const printed = logs.join("\n");
		expect(printed).not.toContain("sup3rsecret");
		expect(printed).toContain("mysql://ojm:******@db.example.com:3306/ojm");
	});

	it("⑤b given 无开关 When devServer Then runner 不跑、starter 仍收 tmp yaml 路径（现状）", async () => {
		const projectRoot = newProject();
		const { order, servedConfig, server } = await startWithStubs(projectRoot, {}, 36175);
		await closeServer(server);
		expect(order).toHaveLength(1);
		expect(servedConfig).toBe(path.join(projectRoot, ".ojm-tmp-config.yaml"));
	});

	it("⑤c given --config-table + --from 显式来源 When devServer Then init 收解析后的指定文件而非 tmp yaml", async () => {
		const projectRoot = newProject();
		fs.writeFileSync(path.join(projectRoot, "my-config.yaml"), "server:\n  port: 39791\n");
		const { order, server } = await startWithStubs(projectRoot, { configTable: true, configFrom: "my-config.yaml" }, 36176);
		await closeServer(server);
		expect(order).toHaveLength(2);
		expect(order[0]).toBe(`init:sqlite://${projectRoot}/.ojm-dev-config.sqlite|${path.join(projectRoot, "my-config.yaml")}`);
	});
});

describe("--from <yaml>（v1.1）", () => {
	it("⑥given 相对来源 When resolveConfigFrom Then 相对 projectRoot 解析；不存在抛人话错误", () => {
		const projectRoot = newProject();
		fs.mkdirSync(path.join(projectRoot, "configs"), { recursive: true });
		fs.writeFileSync(path.join(projectRoot, "configs", "seed.yaml"), "server: {}\n");
		expect(resolveConfigFrom(projectRoot, "configs/seed.yaml")).toBe(path.join(projectRoot, "configs", "seed.yaml"));
		expect(() => resolveConfigFrom(projectRoot, "nope.yaml")).toThrow(/nope\.yaml/);
	});

	it("⑦given --from 单用 When devServer Then 抛 UsageError（exit 2），零启动", async () => {
		const projectRoot = newProject();
		await expect(devServer(projectRoot, { configFrom: "my-config.yaml" })).rejects.toThrow(UsageError);
	});

	it("⑧given --config-table + 不存在的 --from When devServer Then fail-fast 人话报错、零启动", async () => {
		const projectRoot = newProject();
		await expect(devServer(projectRoot, { configTable: true, configFrom: "nope.yaml" })).rejects.toThrow(/nope\.yaml/);
	});
});
