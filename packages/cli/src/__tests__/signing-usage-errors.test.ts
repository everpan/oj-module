import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UsageError } from "../exit-codes";
import { generateKeyPair } from "../lifecycle/keygen";
import { resolveSigningIdentity } from "../market/publish";
import { publishCommand } from "../publish";
import { signCommand } from "../sign";

let tmp: string;
let tgz: string;
let keyPath: string;

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-sign-usage-"));
	tgz = path.join(tmp, "demo-1.0.0.tgz");
	fs.writeFileSync(tgz, "fake tgz bytes\n");
	keyPath = path.join(tmp, "my-keys", "private.pem");
	fs.mkdirSync(path.dirname(keyPath), { recursive: true });
	// 真实 Ed25519 私钥落盘，确保「文件不存在」与「命名空间非法」用例不被解析失败混淆
	const { privateKeyPem } = generateKeyPair();
	fs.writeFileSync(keyPath, privateKeyPem);
});

afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

describe("三处签名身份解析的用法错误统一抛 UsageError（exit 2）", () => {
	it.each([
		["signCommand 内存 PEM 缺 id", () => signCommand(tgz, { privateKeyPem: "PEM", registryId: "r" }), /使用内存私钥时须同时给 --id/],
		["signCommand 自定义 --key 缺 --id", () => signCommand(tgz, { key: keyPath, registryId: "r" }), /--key 指向自定义位置时须同时给 --id/],
		["signCommand 缺签名身份", () => signCommand(tgz, { registryId: "r" }), /缺少签名身份/],
		["signCommand key_id 命名空间非法", () => signCommand(tgz, { id: "local", key: keyPath, registryId: "r" }), /key_id 命名空间非法/],
		["signCommand 缺 registry-id", () => signCommand(tgz, { id: "acme.market", privateKeyPem: "PEM" }), /缺少签发方身份/],
		["market resolveSigningIdentity 内存 PEM 缺 id", () => resolveSigningIdentity({ privateKeyPem: "PEM" }), /使用内存私钥时须同时给 --id/],
		["market resolveSigningIdentity 自定义 --key 缺 --id", () => resolveSigningIdentity({ key: keyPath }), /--key 指向自定义位置时须同时给 --id/],
		["market resolveSigningIdentity 缺签名身份", () => resolveSigningIdentity({}), /缺少签名身份/],
		["market resolveSigningIdentity key_id 命名空间非法", () => resolveSigningIdentity({ id: "local", key: keyPath }), /key_id 命名空间非法/],
		["publishCommand 自定义 --key 缺 --id", () => publishCommand(tmp, { key: keyPath }), /--key 指向自定义位置时须同时给 --id/],
		["publishCommand 缺签名身份", () => publishCommand(tmp, {}), /缺少签名身份/],
		["publishCommand key_id 命名空间非法", () => publishCommand(tmp, { id: "local", key: keyPath }), /key_id 命名空间非法/],
	])("身份参数校验：%s", (_label, fn, pattern) => {
		let caught: unknown;
		try {
			fn();
		}
		catch (e) {
			caught = e;
		}
		expect(caught).toBeInstanceOf(UsageError);
		expect((caught as Error).message).toMatch(pattern as RegExp);
	});
});

describe("私钥文件不存在三处统一抛业务 Error（exit 1）", () => {
	const missingPem = "/nonexistent-dir-ojm-test/private.pem";
	it.each([
		["signCommand", () => signCommand(tgz, { id: "acme.market", key: missingPem, registryId: "r" })],
		["market resolveSigningIdentity", () => resolveSigningIdentity({ id: "acme.market", key: missingPem })],
		["publishCommand", () => publishCommand(tmp, { id: "acme.market", key: missingPem })],
	])("私钥不存在时 %s 抛普通 Error 而非 UsageError", (_label, fn) => {
		let caught: unknown;
		try {
			fn();
		}
		catch (e) {
			caught = e;
		}
		expect(caught).toBeInstanceOf(Error);
		expect(caught).not.toBeInstanceOf(UsageError);
		expect((caught as Error).message).toContain("私钥文件不存在");
	});
});
