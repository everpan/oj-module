import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");

function runNodeModule(script: string, extraEnv: Record<string, string | undefined> = {}) {
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) {
		if (v !== undefined)
			env[k] = v;
	}
	for (const [k, v] of Object.entries(extraEnv)) {
		if (v === undefined)
			delete env[k];
		else
			env[k] = v;
	}
	const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
		cwd: ROOT,
		env,
		encoding: "utf-8",
		timeout: 60_000,
	});
	return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error };
}

function parseResult(stdout: string) {
	const line = stdout.split("\n").find(l => l.startsWith("RESULT:"));
	if (!line)
		throw new Error(`子进程未输出 RESULT：${stdout}\n`);
	return JSON.parse(line.slice("RESULT:".length));
}

describe("vite 配置原生加载与测试态无副作用", () => {
	it("原生 ESM 可直接导入两处 vite 配置且测试态零插件副作用与告警", () => {
		const r = runNodeModule([
			"const rt = await import(\"./packages/runtime/vite.config.ts\");",
			"const rootMod = await import(\"./vite.config.ts\");",
			"const cfg = typeof rootMod.default === \"function\" ? await rootMod.default({ command: \"serve\", mode: \"test\" }) : await rootMod.default;",
			"const plugins = (cfg.plugins ?? []).flat(Infinity).filter(Boolean);",
			"const hasInspector = plugins.some(p => p && p.name === \"@code-inspector/vite\");",
			"console.log(\"RESULT:\" + JSON.stringify({ rtOk: Boolean(rt.default), hasInspector }));",
		].join("\n"), { VITEST: "true" });

		expect(r.error).toBeUndefined();
		expect(r.status, `stderr:\n${r.stderr}`).toBe(0);
		const out = parseResult(r.stdout);
		expect(out.rtOk).toBe(true);
		expect(out.hasInspector).toBe(false);
		expect(r.stderr).not.toContain("--localstorage-file");
		expect(r.stderr).not.toContain("configLoader");
	});

	it("非测试环境经 Vite 配置加载器仍挂载代码定位插件", () => {
		const r = runNodeModule([
			"import path from \"node:path\";",
			"const { loadConfigFromFile } = await import(\"vite\");",
			"const loaded = await loadConfigFromFile({ command: \"serve\", mode: \"development\" }, path.resolve(\"vite.config.ts\"));",
			"const plugins = (loaded.config.plugins ?? []).flat(Infinity).filter(Boolean);",
			"const hasInspector = plugins.some(p => p && p.name === \"@code-inspector/vite\");",
			"console.log(\"RESULT:\" + JSON.stringify({ hasInspector }));",
		].join("\n"), { VITEST: undefined });

		expect(r.error).toBeUndefined();
		expect(r.status, `stderr:\n${r.stderr}`).toBe(0);
		expect(parseResult(r.stdout).hasInspector).toBe(true);
	});
});
