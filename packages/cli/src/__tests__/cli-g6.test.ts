import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as cliMod from "../cli";
import { UsageError } from "../exit-codes";
import { findCommand } from "../usage";

const deployProjectMock = vi.hoisted(() => vi.fn(async (_target: string, _opts?: unknown) => ({})));
const updateDeploymentMock = vi.hoisted(() => vi.fn(async (_target: string, _opts?: unknown) => ({})));
const devServerMock = vi.hoisted(() => vi.fn(async (_root: string, _opts?: { port?: number }) => ({})));

vi.mock("../deploy", () => ({ deployProject: deployProjectMock, updateDeployment: updateDeploymentMock }));
vi.mock("../dev", () => ({ devServer: devServerMock }));

let cwd: string;
let exitSpy: ReturnType<typeof vi.fn>;
let outLines: string[];
let errLines: string[];

beforeEach(() => {
	cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ojm-cli-g6-"));
	exitSpy = vi.fn();
	outLines = [];
	errLines = [];
	vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
		outLines.push(args.map(String).join(" "));
	});
	vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
		errLines.push(args.map(String).join(" "));
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.clearAllMocks();
	fs.rmSync(cwd, { recursive: true, force: true });
});

async function run(argv: string[], until?: () => boolean): Promise<void> {
	const cli = cliMod.buildCli(cwd, "zh-CN", { exit: exitSpy as unknown as (code: number) => never, argv });
	cli.parse(["node", "ojm", ...argv], { run: true });
	try {
		await vi.waitUntil(() => exitSpy.mock.calls.length > 0 || !!until?.(), { timeout: 2500, interval: 10 });
	}
	catch {
		// 超时交给后续断言报真实原因
	}
	await new Promise(r => setTimeout(r, 30));
}

describe("deploy 位置参数合法性校验", () => {
	it("给定 deploy 拼错的子命令 updtae 与目录两位置参数时抛 UsageError 且不执行部署或升级", async () => {
		await run(["deploy", "updtae", "./mysite"]);
		expect(exitSpy).toHaveBeenCalledWith(2);
		expect(deployProjectMock).not.toHaveBeenCalled();
		expect(updateDeploymentMock).not.toHaveBeenCalled();
		const err = errLines.join("\n");
		expect(err).toContain("deploy [dir]");
		expect(err).toContain("deploy update [dir]");
		expect(err).toContain("deploy update");
	});

	it("给定 deploy 后两个非 update 位置参数时拒绝执行", async () => {
		await run(["deploy", "./site", "extra-dir"]);
		expect(exitSpy).toHaveBeenCalledWith(2);
		expect(deployProjectMock).not.toHaveBeenCalled();
		expect(updateDeploymentMock).not.toHaveBeenCalled();
	});

	it("给定 deploy update 后多余两个位置参数时也拒绝执行升级", async () => {
		await run(["deploy", "update", "dir1", "dir2"]);
		expect(exitSpy).toHaveBeenCalledWith(2);
		expect(updateDeploymentMock).not.toHaveBeenCalled();
		expect(deployProjectMock).not.toHaveBeenCalled();
	});

	it("给定合法三种 deploy 形态时分别正确分发到首装或升级", async () => {
		await run(["deploy", "update", "mysite"], () => updateDeploymentMock.mock.calls.length > 0);
		expect(updateDeploymentMock).toHaveBeenCalledTimes(1);
		expect(updateDeploymentMock.mock.calls[0]![0]).toBe(path.resolve("mysite"));
		expect(deployProjectMock).not.toHaveBeenCalled();
	});

	it("给定无参 deploy 与单参数 deploy dir 时走当前目录与指定目录首装", async () => {
		await run(["deploy"], () => deployProjectMock.mock.calls.length === 1);
		expect(deployProjectMock).toHaveBeenLastCalledWith(cwd, expect.any(Object));

		await run(["deploy", "./site"], () => deployProjectMock.mock.calls.length === 2);
		expect(deployProjectMock).toHaveBeenLastCalledWith(path.resolve("./site"), expect.any(Object));
		expect(exitSpy).not.toHaveBeenCalled();
	});

	it("纯校验函数对非法位置参数抛 UsageError、对合法形态放行", () => {
		const validate = cliMod.validateDeployArgs as (pos: string[]) => void;
		expect(() => validate([])).not.toThrow();
		expect(() => validate(["./site"])).not.toThrow();
		expect(() => validate(["update"])).not.toThrow();
		expect(() => validate(["update", "mysite"])).not.toThrow();
		expect(() => validate(["updtae", "./mysite"])).toThrow(UsageError);
		expect(() => validate(["./site", "extra"])).toThrow(UsageError);
		expect(() => validate(["update", "a", "b"])).toThrow(UsageError);
	});

	it("deploy 帮助详解写清两种位置参数形态与多余参数按用法错误拒绝", () => {
		const def = findCommand("deploy [sub] [dir]");
		expect(def?.detail?.zh).toContain("deploy [dir]");
		expect(def?.detail?.zh).toContain("deploy update [dir]");
		expect(def?.detail?.zh).toContain("用法错误");
		expect(def?.detail?.en).toContain("deploy update [dir]");
	});
});

describe("dev 端口整数判断", () => {
	it.each([
		["5174.5", 5174],
		["3000", 3000],
		["0", 5174],
		["abc", 5174],
	])("给定 dev 端口 %s 时传给 devServer 的端口为 %d", async (input, expected) => {
		await run(["dev", input], () => devServerMock.mock.calls.length > 0);
		expect(devServerMock).toHaveBeenCalledTimes(1);
		expect(devServerMock.mock.calls[0]![1]).toMatchObject({ port: expected });
	});
});

describe("--json 失败信封命令归因与支持范围", () => {
	it.each([
		[["config", "ls", "--json"], "config ls", true],
		[["view", "--user", "bob", "--pass", "s", "@acme/demo", "--json"], "view", true],
		[["build", "--json"], "build", false],
		[["registry", "sign", "a.json", "--json"], "registry sign", true],
		[["registry", "import", "pkg", "--out", "o", "--json"], "registry import", true],
		[["view", "--target", "@acme/demo", "--json"], "view", true],
		[["trust", "ls", "--json"], "trust ls", false],
		[["--json", "list"], "list", true],
	])("解析 argv %j 得到命令名 %s 与支持标记 %s", (argv, command, supportsJson) => {
		const resolve = cliMod.resolveJsonCommand as (argv: string[]) => { command: string, supportsJson: boolean };
		expect(resolve(argv)).toEqual({ command, supportsJson });
	});

	it("view 带值选项失败时信封 command 为 view 而非选项值 bob", () => {
		const exit = vi.fn() as unknown as (code: number) => never;
		const argv = ["view", "--user", "bob", "--pass", "s", "@acme/demo", "--json"];
		cliMod.reportCliError(new UsageError("[ojm] 模拟失败"), exit, argv);
		expect(exit).toHaveBeenCalledWith(2);
		expect(outLines).toHaveLength(1);
		const env = JSON.parse(outLines[0]!) as { ok: boolean, command: string, code: string };
		expect(env).toMatchObject({ ok: false, command: "view", code: "usage_error" });
	});

	it("registry sign 业务失败时信封 command 为 registry sign", () => {
		const exit = vi.fn() as unknown as (code: number) => never;
		cliMod.reportCliError(new Error("签不过"), exit, ["registry", "sign", "a.json", "--json"]);
		expect(exit).toHaveBeenCalledWith(1);
		const env = JSON.parse(outLines[0]!) as { ok: boolean, command: string, code: string };
		expect(env).toMatchObject({ ok: false, command: "registry sign", code: "failed" });
	});

	it("build 不支持 --json 时 reportCliError 只写 stderr 不污染 stdout", () => {
		const exit = vi.fn() as unknown as (code: number) => never;
		cliMod.reportCliError(new UsageError("[ojm] 未知选项：--json"), exit, ["build", "--json"]);
		expect(exit).toHaveBeenCalledWith(2);
		expect(outLines).toHaveLength(0);
		expect(errLines.join("\n")).toContain("未知选项");
	});
});
