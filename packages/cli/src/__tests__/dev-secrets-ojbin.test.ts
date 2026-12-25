import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { provisionDevSecrets } from "../dev-secrets";

let root = "";

afterEach(() => {
	if (root)
		fs.rmSync(root, { recursive: true, force: true });
	root = "";
});

describe("provisionDevSecrets 自检与试解使用注入的 ojBin", () => {
	it("已有密钥对与 ENC jwt_secret 时，往返自检与试解均调注入的假 ojBin 而非默认解析路径", () => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-dev-secrets-bin-"));
		const configDir = path.join(root, "config");
		fs.mkdirSync(configDir, { recursive: true });
		const configPath = path.join(root, "config.yaml");
		fs.writeFileSync(configPath, "server:\n  port: 9778\n");
		// 预置已存在的密钥对与已密封的 jwt_secret：自检通过则无需重生成
		fs.writeFileSync(path.join(configDir, "secrets-private.pem"), "PRIV\n");
		fs.writeFileSync(path.join(configDir, "secrets-public.pem"), "PUB\n");
		fs.writeFileSync(path.join(root, "config.local.yaml"), "auth:\n  jwt_secret: \"ENC[EXISTING]\"\n");

		const callLog = path.join(root, "fake-oj-calls.log");
		const fakeOj = path.join(root, "fake-oj");
		fs.writeFileSync(fakeOj, [
			"#!/bin/sh",
			`echo "$@" >> "${callLog}"`,
			"if [ \"$1\" = \"secret\" ] && [ \"$2\" = \"seal\" ]; then echo \"ENC[PROBE]\"; exit 0; fi",
			"if [ \"$1\" = \"secret\" ] && [ \"$2\" = \"open\" ]; then echo \"plain\"; exit 0; fi",
			"exit 0",
			"",
		].join("\n"));
		fs.chmodSync(fakeOj, 0o755);

		// 故意不预置默认路径的 bin/oj：若内部重新 resolveOjBin 会自检失败并重生成密钥/重封 jwt
		const logs: string[] = [];
		const result = provisionDevSecrets(root, configPath, { ojBin: fakeOj, log: m => logs.push(m) });

		expect((result.auth as Record<string, unknown>).jwt_secret).toBe("ENC[EXISTING]");
		const calls = fs.existsSync(callLog) ? fs.readFileSync(callLog, "utf-8") : "";
		expect(calls).not.toContain("keygen");
		expect(logs.join("\n")).not.toContain("已生成本机开发密钥");
	});
});
