import { describe, expect, it } from "vitest";
import { findCommand, resolveLang, usageText } from "../usage";

describe("resolveLang", () => {
	it("显式 OJM_LANG 优先于系统 locale", () => {
		expect(resolveLang({ OJM_LANG: "en-US", LANG: "zh_CN.UTF-8" } as NodeJS.ProcessEnv)).toBe("en-US");
		expect(resolveLang({ OJM_LANG: "zh-CN", LANG: "en_US.UTF-8" } as NodeJS.ProcessEnv)).toBe("zh-CN");
	});

	it("无显式设置时按 LANG/LC_ALL 前缀探测英文", () => {
		expect(resolveLang({ LANG: "en_US.UTF-8" } as NodeJS.ProcessEnv)).toBe("en-US");
		expect(resolveLang({ LC_ALL: "en_GB.UTF-8" } as NodeJS.ProcessEnv)).toBe("en-US");
		expect(resolveLang({ LANG: "C" } as NodeJS.ProcessEnv)).toBe("zh-CN");
	});

	it("非法值回退 zh-CN", () => {
		expect(resolveLang({ OJM_LANG: "fr" } as NodeJS.ProcessEnv)).toBe("zh-CN");
	});

	it("全缺省为 zh-CN", () => {
		expect(resolveLang({} as NodeJS.ProcessEnv)).toBe("zh-CN");
	});
});

describe("usageText 分组（cac 渲染）", () => {
	const ZH_TITLES = ["工程脚手架", "开发与构建", "清单与诊断", "方案市场（站点侧生命周期）", "发布与签名（作者侧）", "本地市场模拟 CDN", "oj 子命令透传"];
	const EN_TITLES = ["Project scaffolding", "Development & build", "Manifest & diagnostics", "Marketplace (site-side lifecycle)", "Publishing & signing (author side)", "Local marketplace mock CDN", "oj subcommand passthrough"];

	it("中文分组头齐全且顺序固定", () => {
		const text = usageText("zh-CN");
		let last = -1;
		for (const title of ZH_TITLES) {
			const i = text.indexOf(`${title}:`);
			expect(i, title).toBeGreaterThan(last);
			last = i;
		}
	});

	it("英文分组头齐全且顺序固定", () => {
		const text = usageText("en-US");
		let last = -1;
		for (const title of EN_TITLES) {
			const i = text.indexOf(`${title}:`);
			expect(i, title).toBeGreaterThan(last);
			last = i;
		}
	});

	it("两种语言均含全部命令语法行", () => {
		for (const lang of ["zh-CN", "en-US"] as const) {
			const text = usageText(lang);
			for (const cmd of ["ojm init [dir]", "ojm update [dir]", "ojm deploy [dir]", "ojm deploy update", "ojm dev [port]", "ojm build", "ojm preview [port]", "ojm api [dir]", "ojm info", "ojm merge", "ojm vendor", "ojm install", "ojm trust", "ojm keygen", "ojm sign", "ojm publish", "ojm market verify", "ojm test", "ojm migrate"])
				expect(text, `${lang} ${cmd}`).toContain(cmd);
		}
	});

	it("ojm upgrade 已移除，源码面 init/update 与产物面 deploy/deploy update 四条均可见", () => {
		for (const lang of ["zh-CN", "en-US"] as const) {
			const text = usageText(lang);
			expect(text).not.toContain("ojm upgrade");
			expect(text).toContain("ojm init [dir]");
			expect(text).toContain("ojm update [dir]");
			expect(text).toContain("ojm deploy [dir]");
			expect(text).toContain("ojm deploy update");
		}
	});

	it("ojm update 帮助详解强调源码同步与 dist 重编译，且与 deploy update 分工互斥", () => {
		const def = findCommand("update [dir]");
		expect(def, "update 命令须注册在帮助表").toBeDefined();
		for (const lang of ["zh-CN", "en-US"] as const) {
			// 索引行含源码面关键词（防止 update 在 help 里退化成产物面命令）
			const idx = usageText(lang);
			for (const kw of lang === "zh-CN" ? ["源码同步", "dist 重编译"] : ["source sync", "dist rebuild"])
				expect(idx, `${lang} 索引缺 ${kw}`).toContain(kw);
			// --help 详解含 init --yes 源码同步步骤
			const detail = def!.detail ? (lang === "zh-CN" ? def!.detail.zh : def!.detail.en) : "";
			for (const kw of ["init --yes", "vendor", "build"])
				expect(detail, `${lang} 详解缺 ${kw}`).toContain(kw);
		}
	});

	it("trust 子命令索引行是 short 一句话，不复读语法行（回归）", () => {
		const zh = usageText("zh-CN");
		expect(zh).toMatch(/ojm trust ls\s+列出已信任 key/);
		expect(zh).not.toContain("ojm trust ls          ojm trust ls");
	});

	it("版本项保留（双语）", () => {
		expect(usageText("zh-CN")).toContain("ojm --version | -V");
		expect(usageText("en-US")).toContain("ojm --version | -V");
	});
});
