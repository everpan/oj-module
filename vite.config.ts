/// <reference types="vitest/config" />

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { cleanupSVG, isEmptyColor, parseColors, runSVGO, SVG } from "@iconify/tools";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import dayjs from "dayjs";
import { FileSystemIconLoader } from "unplugin-icons/loaders";
import Icons from "unplugin-icons/vite";
import { defineConfig } from "vite";
import { checker } from "vite-plugin-checker";
import { vitePluginFakeServer } from "vite-plugin-fake-server";
import svgrPlugin from "vite-plugin-svgr";

import pkg from "./package.json" with { type: "json" };
// App 链生产形态与模块同源共享依赖（方案 A，见 docs/prd/202608312359-app-chain-importmap-plan.md）：
// 共享表内说明符一律 external，经注入的 importmap（scripts/inject-importmap.mts）
// 解析到 shell 已验证的单例资产（react/antd/runtime 单例，D5/D12）。
import { isSharedDep } from "./packages/cli/src/shared-deps.ts";

const { author, dependencies, license, name, version } = pkg;

// 测试态完全不 import 该插件：其模块顶层副作用会读写 localStorage 并调 git（Node 25 下触发告警）
const codeInspectorPlugin = process.env.VITEST
	? null
	: (await import("code-inspector-plugin")).codeInspectorPlugin;

/**
 * shell-dist 里某个共享资产的真实路径。
 *
 * 共享资产已内容寻址（`<name>.<hash>.js`，为了命中 oj serve 的 immutable 缓存判定），
 * 文件名每次内容变化都会变，因此别名必须在配置加载时按前缀解析，不能硬编码。
 * 未构建 shell-dist 时退回逻辑名（`<name>.js`），保留原有报错信息。
 */
function shellAsset(name: string): string {
	const dir = path.resolve("packages/cli/shell-dist/assets");
	try {
		const hit = fs.readdirSync(dir).find(f => f.startsWith(`${name}.`) && f.endsWith(".js"));
		if (hit)
			return path.join(dir, hit);
	}
	catch {}
	return path.join(dir, `${name}.js`);
}

const __APP_INFO__ = {
	// P6.5 执行中发现：devDependencies 全清单被打进产物等于向攻击者公开
	// 工具链构成（供应链侦察地图），故不注入；about 页该卡片自动隐藏
	pkg: { dependencies, name, version, license, author },
	lastBuildTime: dayjs(new Date()).format("YYYY-MM-DD HH:mm:ss"),
};

const isDev = process.env.NODE_ENV === "development";

// https://vitejs.dev/config/
export default defineConfig({

	base: isDev ? "/" : "/react-antd-admin/",
	resolve: {
		alias: [
			{ find: "#src", replacement: path.resolve("packages/runtime/src") },
			// App 链入口（packages/runtime/src/index.tsx）import "#manifest.json"。
			// 该说明符原先由 runtime 包的 `imports` 映射到 ../../manifest.json——但那是
			// **仓库内 App 链**的解析需求，不该写进对外发布的包（会指向包外路径）。
			// 现改由本仓库 vite 配置解析，runtime 包只保留 `#src/*`（评审 R6/边界）。
			{ find: "#manifest.json", replacement: path.resolve("manifest.json") },
			// monorepo 内将包名直指 runtime 源码，模块工程与宿主同源编译（P3.2）
			// 注意 alias 是**前缀匹配**：更具体的 /contract 子路径必须排在前面，
			// 否则会被 runtime 主入口规则错误改写为 ".../src/index.ts/contract"
			{ find: "@oj-module/runtime/contract/errors", replacement: path.resolve("packages/runtime/contract/errors.ts") },
			{ find: "@oj-module/runtime/contract", replacement: path.resolve("packages/runtime/contract/index.ts") },
			{ find: "@oj-module/runtime", replacement: path.resolve("packages/runtime/src/index.ts") },
			// 同 runtime 惯例：monorepo 内 @plane/kit 直指源码（P3.2 同源编译）
			{ find: "@plane/kit", replacement: path.resolve("packages/kit/src/index.ts") },
			{ find: "#web", replacement: path.resolve("web") },
			// 见上方 test.deps：让 pro-components 走「已构建」的干净 ESM 资产
			// 共享资产已内容寻址（`<name>.<hash>.js`），真实文件名每次构建都会变，
			// 故按前缀解析而不是硬编码（未构建 shell-dist 时退回逻辑名，与旧行为一致）
			{ find: /^@ant-design\/pro-.*$/, replacement: shellAsset("pro-components") },
		],
	},
	plugins: [
		// vitest 下排除：该插件持有 FILEHANDLE 不释放，导致 vitest 关停超时
		// （"close timed out after 10000ms"，每次测试白等 10s）；且测试 fetch
		// 不经 vite 中间件，mock 接口在测试下本就不可达，纯死重。
		...(process.env.VITEST || process.env.VITE_REAL_API === "1"
			? []
			: [
				vitePluginFakeServer({
					basename: "/api",
					// P6.5 / B15：mock 代码不得进入生产构建——仅当显式设置
					// VITE_ENABLE_FAKE_PROD=1 时才打进产物（演示/脱敏交付场景）
					enableProd: process.env.VITE_ENABLE_FAKE_PROD === "1",
					timeout: 1000,
				}),
			]),
		// https://github.com/pd4d10/vite-plugin-svgr#options
		svgrPlugin({
			// https://react-svgr.com/docs/options/
			svgrOptions: {
				plugins: ["@svgr/plugin-svgo", "@svgr/plugin-jsx"],
				svgoConfig: {
					floatPrecision: 2,
				},
			},
		}),
		// 类型检查器在 vitest 下交由编辑器/CI 负责，避免拖慢测试且误报
		...(process.env.VITEST
			? []
			: [
				checker({
					typescript: true,
					terminal: false,
					enableBuild: false,
				}),
			]),
		/**
		 * 点击页面 DOM 打开 IDE 并将光标自动定位到源代码位置
		 *
		 * macOS 默认组合键 Option + Shift
		 * Windows 默认组合键 Alt + Shift
		 * 在 Web 页面上按住组合键时，移动鼠标即会在 DOM 上出现遮罩层并显示相关信息，鼠标点击一下，将自动打开 IDE 并将光标定位到元素对应的代码位置
		 * 更多用法看 https://inspector.fe-dev.cn/guide/start.html
		 *
		 * 注：测试环境下跳过——该插件会向 JSX 注入 data-insp-* 属性，
		 * 与 vitest 的 oxc 转换不兼容（属性名被篡改导致 PARSE_ERROR），
		 * 且测试不需要「点击定位源码」能力。
		 */
		...(codeInspectorPlugin
			? [
				codeInspectorPlugin({
					bundler: "vite",
					// hideConsole: true,
				}),
			]
			: []),

		/**
		 * 按需加载图标
		 * https://github.com/antfu/unplugin-icons
		 */
		Icons({
			customCollections: {
				svg: FileSystemIconLoader("./packages/runtime/src/icons/svg"),
			},
			/**
			 * @see https://iconify.design/docs/articles/cleaning-up-icons/#parsing-one-monotone-icon
			 * Cleaning up icons
			 * Set default color to currentColor
			 * Set default width and height to 1em
			 */
			transform: (svg, collection) => {
				if (collection === "svg") {
					const svgObject = new SVG(svg);
					cleanupSVG(svgObject);
					runSVGO(svgObject);
					parseColors(svgObject, {
						defaultColor: "currentColor",
						callback: (attr, colorStr, color) => {
							if (!color) {
								// Color cannot be parsed!
								throw new Error(`Invalid color: "${colorStr}" in attribute ${attr}`);
							}

							if (isEmptyColor(color)) {
								// Color is empty: 'none' or 'transparent'. Return as is
								return color;
							}

							// If color is not empty, return it
							return color;
						},
					});
					return svgObject.toString({ height: "1em", width: "1em" }); ;
				}
				return svg;
			},
			compiler: "jsx",
			jsx: "react",
			scale: 1,
		}),

		tailwindcss(),
		react(),
	],
	test: {
		globals: true,
		environment: "happy-dom",
		// 单元测试只在 tests/（不含 tests/e2e）：避免 vitest 误收
		// tests/e2e/layout/*.spec.ts（Playwright spec 会被 vitest 当测试文件加载而报错）
		// uni-dev 真二进制冒烟放 tests/integration/（*.test.ts，CI 跳过）
		include: [
			"tests/**/*.{test,spec}.?(c|m)[jt]s?(x)",
			// oj-market 前端组件测试（templates src 树下）：vitest 4 起子包 vitest.config
			// include 不再被根收集（此前这批 tsx 测试无任何 runner 执行，守卫缺口）
			"packages/cli/templates/src/**/*.{test,spec}.?(c|m)[jt]s?(x)",
		],
		exclude: [
			"**/node_modules/**",
			"**/dist/**",
			".idea",
			".git",
			".cache",
			"**/.temp/**",
			"**/.turbo/**",
			"**/coverage/**",
			"**/.next/**",
			"**/.nuxt/**",
			"**/.output/**",
			"**/.svelte-kit/**",
			"**/.vercel/**",
			"**/.vitest/**",
			"**/build/**",
			"**/.docusaurus/**",
			"**/.astro/**",
			"tests/e2e/**",
		],
		setupFiles: ["./packages/runtime/src/setupTests.ts"],
		// 混合 gitignore 方案自举：shell-dist 缺失时自动 build:shell（详见
		// tests/global-setup.ts）；存在则跳过，不拖慢常规测试。
		globalSetup: ["./tests/global-setup.ts"],
		// pro-components 是 CJS（"type":"module" 却用 exports.x），vitest 的模块
		// 求值器会按 ESM 直读而报 "exports is not defined"。这里把它指向「已构建」
		// 的 shell 资产 pro-components.js（esbuild 已做 CJS→ESM 互操作，是干净的
		// ESM）——仅测试生效，不影响应用构建；生产构建本就使用此资产。
		// vitest 4：deps.inline 已迁移至 server.deps.inline（旧位置类型报错，
		// layout e2e 审查发现）
		server: {
			deps: {
				inline: [/@ant-design\/pro-components/],
			},
		},
	},
	server: {
		port: 3333,
		// https://vitejs.dev/config/server-options#server-proxy
		// 仅演示模式（VITE_REAL_API=1）：把 /api 与方案 web 资产代理到真实 oj serve 后端；
		// 常态 dev 不加代理，继续使用 fake-server（见上方 plugins 门控）
		proxy: process.env.VITE_REAL_API === "1"
			? {
				"/api": {
					target: process.env.VITE_PROXY_TARGET ?? "http://127.0.0.1:9781",
					changeOrigin: true,
				},
				"/modules": {
					target: process.env.VITE_PROXY_TARGET ?? "http://127.0.0.1:9781",
					changeOrigin: true,
				},
			}
			: {},
	},
	define: {
		__APP_INFO__: JSON.stringify(__APP_INFO__),
	},
	build: {
		// Generate license file after build
		license: true,
		outDir: "build",
		sourcemap: false,
		// Adjust chunk size warning limit (default 500 kB).
		chunkSizeWarningLimit: 2000,
		rolldownOptions: {
			// 共享依赖不进主应用产物，运行时经 importmap 命中 shell 资产——与
			// 模块产物同一份实例（单例）。
			external: (id: string) => isSharedDep(id),
			// runtime 源出口（index.ts，与 lib 构建同一入口）作为第二入口，
			// preserveEntrySignatures 保住完整导出面：模块经 importmap import
			// "@oj-module/runtime" 必须命中宿主正在用的这一份实例
			// （shell 的 runtime.js 无 App bootstrap，不能借用）——importmap 键
			// 由 scripts/inject-importmap.mts 指向该 entry chunk。
			input: {
				index: path.resolve("index.html"),
				runtime: path.resolve("packages/runtime/src/index.ts"),
			},
			preserveEntrySignatures: "exports-only",
			output: {
				codeSplitting: {
					groups: [
						{
							name: "faker",
							// ["@faker-js/faker"]
							test: /node_modules[\\/]@faker-js[\\/]faker/,
						},
					],
				},
			},
		},
	},
});
