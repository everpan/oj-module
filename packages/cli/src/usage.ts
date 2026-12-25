/**
 * `ojm` 帮助文本与命令注册表（双语 zh-CN / en-US）。
 *
 * 单注册表两处消费（DRY）：
 *  - cli.ts 遍历注册表做 cac command/option 注册（描述按调用语言选取）；
 *  - 本模块渲染顶层分组帮助（usageText）与 per-command 详解段（cli.ts help 回调注入）。
 */
import process from "node:process";
import cac from "cac";

export type Lang = "zh-CN" | "en-US";

/**
 * CLI 帮助语言决议：OJM_LANG 显式指定 > LANG/LC_ALL/LC_MESSAGES 前缀探测 > 缺省 zh-CN。
 * （与 ojm install --locale 无关——那是站点侧终态文案语言。）
 */
export function resolveLang(env: NodeJS.ProcessEnv = process.env): Lang {
	const explicit = env.OJM_LANG?.toLowerCase();
	if (explicit === "en" || explicit === "en-us")
		return "en-US";
	if (explicit === "zh" || explicit === "zh-cn")
		return "zh-CN";
	const sys = (env.LC_ALL ?? env.LC_MESSAGES ?? env.LANG ?? "").toLowerCase();
	return sys.startsWith("en") ? "en-US" : "zh-CN";
}

function pick(b: { zh: string, en: string }, lang: Lang): string {
	return lang === "zh-CN" ? b.zh : b.en;
}

export interface HelpOption { raw: string, zh: string, en: string }

/** 子命令条目：详解（--help 注入）+ short（分组索引一行，可选） */
export interface SubHelp { zh: string, en: string, short?: { zh: string, en: string } }

export interface HelpEntry {
	/** action 分发键（cli.ts 的 switch 用） */
	key: string
	/** cac 注册名（含参数签名，如 "init [dir]" / "market [sub] [...rest]"） */
	name: string
	zh: string
	en: string
	options?: HelpOption[]
	/** --help 末尾追加的详解段 */
	detail?: { zh: string, en: string }
	/** 子命令详解（market / trust：--help 按匹配后 args[0] 注入对应条目） */
	subs?: Record<string, SubHelp>
	/** 带 subs 时父命令本身也是主操作（deploy）：顶层索引额外显示这一行的用法名 */
	subsParent?: string
	/** 放行未知选项（oj 透传五命令 / market 子命令自带解析器，raw 转发） */
	allowUnknownOptions?: boolean
}

export interface HelpGroup {
	key: string
	commands: HelpEntry[]
	zh: string
	en: string
}

/** 站点寻址三件套（生命周期命令共用） */
const SITE_OPTIONS: HelpOption[] = [
	{ raw: "--site-url <url>", zh: "站点地址（缺省 http://127.0.0.1:9778）", en: "Site URL (default http://127.0.0.1:9778)" },
	{ raw: "--user <user>", zh: "登录账号（或环境变量 OJM_USER）", en: "Login username (or env OJM_USER)" },
	{ raw: "--pass <pass>", zh: "登录密码（或环境变量 OJM_PASS；只走内存不落盘）", en: "Login password (or env OJM_PASS; memory-only, never persisted)" },
];

const OJ_PASSTHROUGH = ["test", "exec", "openapi", "migrate", "schema"];

export const HELP_GROUPS: HelpGroup[] = [
	{
		key: "scaffold",
		zh: "工程脚手架",
		en: "Project scaffolding",
		commands: [
			{
				key: "init",
				name: "init [dir]",
				zh: "前后端一体化工程脚手架（幂等补缺）",
				en: "Full-stack project scaffolding (idempotent, fills gaps only)",
				options: [
					{ raw: "--yes", zh: "非交互：跳过非空确认，并把框架自带模块（src/app、src/oj-market）恢复为当前版本（丢弃其中的本地修改）", en: "Non-interactive: skip the non-empty check and restore built-in modules (src/app, src/oj-market) to upstream (local edits there are discarded)" },
				],
				detail: {
					zh: "ojm init [dir] [--yes]\n  前后端一体化工程脚手架：空目录直接初始化（模板内已存在文件补缺跳过，框架声明文件 global.d.ts/env.d.ts 陈旧时备份 .bak 后刷新）。\n  非空目录须加 --yes：--yes 恢复模式会覆盖保护根 src/app、src/oj-market 内文件并删除其中模板没有的多余文件（会丢弃本地修改，先备份/提交；下游自定义模块与 config.yaml 不动），工程已有 package.json 时不带 --yes 会拒绝（用法错误 exit 2）。\n  上次 init 中途失败留下的目录（无 package.json 但已有 src/ 或 config.yaml）不带 --yes 可直接重跑原命令补缺，或加 --yes 覆盖重来。CLI 升级后构建前需先跑一次。",
					en: "ojm init [dir] [--yes]\n  Full-stack project scaffolding: an empty dir is initialized directly (existing template files are skipped; stale framework declaration files global.d.ts/env.d.ts are refreshed with a .bak backup).\n  Non-empty dirs require --yes: --yes restore mode overwrites files in protected roots src/app and src/oj-market and removes extra files there (local edits there are discarded — back up / commit first; custom modules and config.yaml are untouched). A non-empty project that already has package.json without --yes is rejected (usage error, exit 2).\n  Leftovers from a failed init (no package.json, but src/ or config.yaml already present) can be re-run without --yes to fill gaps, or with --yes to overwrite and start over. Run once after a CLI upgrade before building.",
				},
			},
			{
				key: "update",
				name: "update [dir]",
				zh: "更新脚手架为最新版本（源码同步 + dist 重编译）",
				en: "Update the scaffold to the latest version (source sync + dist rebuild)",
				options: [
					{ raw: "--yes", zh: "非交互：评估后直接执行（无则仅评估后报错退出，退出码 2，零写入）", en: "Non-interactive: execute after assessment (without it, assessment only then error with exit code 2, zero writes)" },
					{ raw: "--to <version>", zh: "钉目标版本（缺省 registry dist-tags.latest）", en: "Pin target version (default: registry dist-tags.latest)" },
					{ raw: "--registry <url>", zh: "registry 地址（缺省 https://registry.npmjs.org；贯穿 pnpm add 与 ojm 子进程）", en: "Registry URL (default https://registry.npmjs.org; forwarded to pnpm add and ojm subprocesses)" },
				],
				detail: {
					zh: "ojm update [dir] [--yes] [--to <version>] [--registry <url>]\n  把已有脚手架工程更新到最新版本：评估（只读）→ 备份顶层文件 + src/ 整树 + dist/ 整树到\n  .ojm-upgrade/backup-<ts>/（sha256 清单，保留最近 3 份）→ pnpm add 换 cli/runtime →\n  新 CLI ojm vendor 覆盖 bin/ → ojm init --yes 同步内置模块源码（src/app、src/oj-market）\n  → ojm build 重编译 dist/ → cdn/ 随站 bundle 刷新（best-effort）。config.yaml、自定义模块、\n  站点 DB 不碰；S3/S4/S5/build 失败回滚备份（含 src/、dist/ 恢复）并补 pnpm install，\n  S7（bundle）失败仅警告；bin/ 前进-only 不回滚。\n  与产物面命令的分工：ojm deploy / ojm deploy update 只发布/升级编译产物与二进制，不碰\n  框架源码；ojm init 只搭建脚手架。空目录请用 ojm deploy 首装。",
					en: "ojm update [dir] [--yes] [--to <version>] [--registry <url>]\n  Update an existing scaffold project to the latest version: assess (read-only) → back up\n  top-level files + the whole src/ tree + the whole dist/ tree to .ojm-upgrade/backup-<ts>/\n  (sha256 manifest, keeps last 3) → pnpm add the new cli/runtime → the new CLI runs ojm vendor\n  to overwrite bin/ → ojm init --yes syncs builtin module source (src/app, src/oj-market) →\n  ojm build rebuilds dist/ → cdn/ bundles refresh (best-effort). config.yaml, custom modules\n  and the site DB are untouched; S3/S4/S5/build failures roll back the backup (restoring src/\n  and dist/) and re-run pnpm install, S7 (bundle) failure only warns; bin/ is forward-only.\n  Split from the artifact commands: ojm deploy / ojm deploy update only publish/upgrade compiled\n  artifacts and binaries, never framework source; ojm init only scaffolds. Use ojm deploy for\n  an empty dir.",
				},
			},
			{
				key: "deploy",
				name: "deploy [sub] [dir]",
				subsParent: "deploy [dir]",
				zh: "站点部署：空目录首装发布（二进制/编译产物/干净站点）/ update 升级站点并同步最新",
				en: "Site deploy: fresh deploy into an empty dir (binaries/artifacts/clean site) / update an existing site to the latest",
				options: [
					{ raw: "--yes", zh: "非交互：评估后直接执行（无则仅评估后报错退出，退出码 2，零写入）", en: "Non-interactive: execute after assessment (without it, assessment only then error with exit code 2, zero writes)" },
					{ raw: "--to <version>", zh: "钉目标版本（缺省 registry dist-tags.latest）", en: "Pin target version (default: registry dist-tags.latest)" },
					{ raw: "--registry <url>", zh: "registry 地址（缺省 https://registry.npmjs.org；贯穿 pnpm add 与 ojm 子进程）", en: "Registry URL (default https://registry.npmjs.org; forwarded to pnpm add and ojm subprocesses)" },
					{ raw: "--no-build", zh: "跳过 ojm build，不产出/重建 dist/（缺省构建）", en: "Skip ojm build; do not produce/rebuild dist/ (builds by default)" },
				],
				subs: {
					update: {
						short: { zh: "升级既有站点并同步最新版本（cli/runtime + bin/ + dist/ + cdn/）", en: "Upgrade an existing site and sync latest (cli/runtime + bin/ + dist/ + cdn/)" },
						zh: "ojm deploy update [dir] [--yes] [--to <version>] [--registry <url>] [--no-build]\n  升级已有 ojm 工程并同步到目标版本：评估（只读）→ 备份顶层文件 + dist/ 整树到\n  .ojm-upgrade/backup-<ts>/（sha256 清单，保留最近 3 份）→ pnpm add 换 cli/runtime →\n  新 CLI ojm vendor 覆盖 bin/ → ojm build 重建 dist/ → cdn/ 随站 bundle 刷新（best-effort）。\n  不做源码同步：src/（保护根与自定义模块）、config.yaml、站点 DB 不碰；如需同步内置\n  模块源码到最新版本，请用 ojm update。\n  --no-build 跳过 dist/ 重建；S3/S4/build 失败回滚备份并补 pnpm install，S6（bundle）\n  失败仅警告；bin/ 前进-only 不回滚。空目录请用 ojm deploy 首装。",
						en: "ojm deploy update [dir] [--yes] [--to <version>] [--registry <url>] [--no-build]\n  Upgrade an existing ojm project and sync to the target version: assess (read-only) →\n  back up top-level files + the whole dist/ tree to .ojm-upgrade/backup-<ts>/ (sha256\n  manifest, keeps last 3) → pnpm add the new cli/runtime → the new CLI runs ojm vendor\n  to overwrite bin/ → ojm build rebuilds dist/ → cdn/ bundles refresh (best-effort).\n  No source sync: src/ (protected roots and custom modules), config.yaml and the site DB\n  are untouched; use ojm update afterwards if builtin source sync to the latest version is needed.\n  --no-build skips dist/ rebuild; S3/S4/build failures roll back the backup and re-run\n  pnpm install, S6 (bundle) failure only warns; bin/ is forward-only. Use ojm deploy for\n  an empty dir.",
					},
				},
				detail: {
					zh: "ojm deploy [dir] [--yes] [--to <version>] [--registry <url>] [--no-build]\n  空目录（不存在或严格为空）直接部署：发布二进制 + 编译产物 + 干净站点。\n  位置参数仅允许两种合法形态：ojm deploy [dir]（首装，[dir] 缺省当前目录）与 ojm deploy update [dir]（升级）；\n  deploy 后给两个非 update 位置参数（如 deploy updtae ./site）或 update 后给两个及以上目录参数，一律抛 UsageError（用法错误，exit 2），不会静默丢弃。\n  流程：评估（只读）→ pnpm add 钉版 → 新 CLI init --yes 全量脚手架（src/、config.yaml、\n  证书、bin/ 二进制与 devkit、cdn/ 随站 bundle）→ pnpm install 补齐 devDeps → ojm build\n  产出 dist/。--no-build 跳过最后一步。\n  目标非空会拒绝（升级已有站点请用 ojm deploy update）。\n  无既有物不备份；任一阶段失败清空目标目录回空目录，并报告阶段 + 原始错误。\n  升级站点并同步最新版本见子命令 ojm deploy update。",
					en: "ojm deploy [dir] [--yes] [--to <version>] [--registry <url>] [--no-build]\n  Fresh deploy into an empty (missing or strictly empty) dir: publish binaries + compiled\n  artifacts + a clean site.\n  Only two positional forms are valid: ojm deploy [dir] (fresh deploy, [dir] defaults to cwd) and ojm deploy update [dir] (upgrade).\n  Two non-update positionals after deploy (e.g. deploy updtae ./site) or two or more dirs after update throw UsageError (usage error, exit 2) instead of being silently dropped.\n  Flow: assess (read-only) → pnpm add pins the version → the new CLI runs init --yes for\n  the full scaffold (src/, config.yaml, certs, bin/ binary + devkit, cdn/ bundles) →\n  pnpm install for merged devDeps → ojm build produces dist/. --no-build skips the last step.\n  A non-empty target is rejected (use ojm deploy update to upgrade an existing site).\n  No backup for an empty target; any stage failure clears the dir back to empty and\n  reports the stage + original error. See ojm deploy update to upgrade and sync a site.",
				},
			},
			{
				key: "new",
				name: "new [name] [...extra]",
				zh: "脚手架内生成用户方案骨架（src/<name>/{api,web} + solution.yaml）",
				en: "Generate a solution skeleton inside the project (src/<name>/{api,web} + solution.yaml)",
				options: [
					{ raw: "--layout <layout>", zh: "页面布局 container|none", en: "Page layout container|none" },
					{ raw: "--api", zh: "同时生成 api 骨架（oj manifest + ping 示例）", en: "Also generate the api skeleton (oj manifest + ping sample)" },
				],
				detail: {
					zh: "ojm new <name> [--layout container|none] [--api]\n  守卫：非 ojm 工程 / 历史布局 / 非法名 / 保留名 / 框架自带名 / 重名一律拒绝（零写入）\n  module-root 布局以 src/<name>/web/entry.ts 扫描收录，无需登记 web.config.ts",
					en: "ojm new <name> [--layout container|none] [--api]\n  Guards: rejects non-ojm projects / legacy layouts / illegal names / reserved names / builtin names / duplicates (zero writes)\n  module-root layouts are collected by scanning src/<name>/web/entry.ts — no web.config.ts registration needed",
				},
			},
		],
	},
	{
		key: "dev",
		zh: "开发与构建",
		en: "Development & build",
		commands: [
			{
				key: "dev",
				name: "dev [port]",
				zh: "启动开发服务器（/api 反代 oj + 模块重建 + SSE 刷新）",
				en: "Start dev server (/api proxy to oj + module rebuild + SSE refresh)",
				options: [
					{ raw: "--config-table [dsn]", zh: "以配置表（DSN）模式启动后端；无值用 <工程>/.ojm-dev-config.sqlite", en: "Start the backend in config-table (DSN) mode; bare flag uses <project>/.ojm-dev-config.sqlite" },
					{ raw: "--from <yaml>", zh: "配置导入来源（需与 --config-table 同用；缺省 dev 合并产物 .ojm-tmp-config.yaml）", en: "Config import source (must be paired with --config-table; defaults to the dev merged .ojm-tmp-config.yaml)" },
				],
				detail: {
					zh: "ojm dev [port]\n  开发模式快捷键（仅 TTY 终端，类 Vite）：\n    r  强制重建并热更新    h  显示帮助    c  清屏    o  浏览器打开\n    q  退出（后端 oj 一并终止）\n  port 缺省 5174（oj 后端端口以 config.yaml 的 server.port 为准）\n  首次 clone 无本机密钥时自动供给 dev 密钥 + 随机 jwt_secret（方案 A'），并合并 config.local.yaml 后启动\n  --config-table [dsn] 以配置表（DSN）模式启动后端：每次启动先跑 oj config init --from 合并配置\n  （幂等，失败仅告警），oj serve 改收该 DSN；配置管理页全功能（编辑/暂存/reload/回滚/审计）\n  需本开关，缺省库 <工程>/.ojm-dev-config.sqlite 跨重启持久；不带开关保持 YAML 模式不变\n  --from <yaml> 指定 config init 的导入来源（路径相对工程根；需与 --config-table 同用，单用报错退出；\n  文件不存在 fail-fast；缺省 = dev 合并产物 .ojm-tmp-config.yaml；ENC 段原样交 oj 处理）",
					en: "ojm dev [port]\n  Dev-mode shortcuts (TTY only, Vite-like):\n    r  force rebuild + hot reload    h  show help    c  clear screen    o  open browser\n    q  quit (terminates the oj backend as well)\n  port defaults to 5174 (the oj backend port comes from config.yaml server.port)\n  On first clone without local keys, dev auto-provisions a dev keypair + random jwt_secret (plan A') and starts after merging config.local.yaml\n  --config-table [dsn] starts the backend in config-table (DSN) mode: every start first runs\n  oj config init --from with the merged config (idempotent, warn-only on failure), then oj serve\n  gets the DSN. Full config-management features (edit/stage/reload/rollback/audit) require this\n  flag; the default db <project>/.ojm-dev-config.sqlite persists across restarts. Without the\n  flag, YAML mode is unchanged.\n  --from <yaml> overrides the config init import source (resolved against the project root; must be\n  paired with --config-table — standalone use exits with a usage error; a missing file fails fast;\n  defaults to the dev merged .ojm-tmp-config.yaml; ENC segments are passed through for oj to handle).",
				},
			},
			{
				key: "rekey",
				name: "rekey",
				zh: "重生开发态本机密钥并重封 dev jwt_secret（不动 tracked config）",
				en: "Regenerate the dev-local keypair and re-seal the dev jwt_secret (tracked config untouched)",
				detail: {
					zh: "ojm rekey\n  删除 config/secrets-*.pem → 重新 keygen → 重封 dev jwt_secret 写入 config.local.yaml\n  仅影响 gitignored 的本地文件，tracked config.yaml 零改动（方案 A' 第 8 点）\n  用于本机 dev 密钥对误删/损坏、或想轮换 dev jwt_secret；之后 ojm dev 自动用新密钥重合并重起",
					en: "ojm rekey\n  Deletes config/secrets-*.pem → keygen again → re-seal the dev jwt_secret into config.local.yaml\n  Only affects gitignored local files; the tracked config.yaml is untouched (plan A' point 8)\n  Use when the local dev keypair was deleted/corrupted, or to rotate the dev jwt_secret; ojm dev then re-merges and restarts with the new key",
				},
			},
			{
				key: "build",
				name: "build",
				zh: "构建后端（oj build）与模块产物；--bundle 打确定性方案包",
				en: "Build backend (oj build) and module artifacts; --bundle builds a deterministic solution bundle",
				options: [
					{ raw: "--bundle [name]", zh: "方案包构建：契约校验（fail-fast）→ 确定性 tgz + sha256；带值只打该方案，无值 = 全部用户方案", en: "Solution bundle: contract check (fail-fast) → deterministic tgz + sha256; with a value builds only that solution, bare flag builds all user solutions" },
					{ raw: "--out <dir>", zh: "--bundle 输出目录（缺省 dist/）", en: "Output directory for --bundle (default dist/)" },
				],
				detail: {
					zh: "ojm build [--bundle [name]] [--out <dir>]\n  构建后端（oj build）与模块产物（含全站合并）\n  --bundle 产出 dist/<name>-<version>.tgz + sha256（市场安装器的上游产物）\n  构建前校验框架自带模块（src/app、src/oj-market）未被本地修改——\n  与上游模板不一致即拒绝构建（内置模块自治契约，见 src/README.md）",
					en: "ojm build [--bundle [name]] [--out <dir>]\n  Builds the backend (oj build) and module artifacts (including the site-wide merge)\n  --bundle produces dist/<name>-<version>.tgz + sha256 (upstream artifact for the marketplace installer)\n  Before building, verifies the built-in modules (src/app, src/oj-market) are unmodified —\n  any drift from the upstream templates rejects the build (built-in module autonomy, see src/README.md)",
				},
			},
			{
				key: "preview",
				name: "preview [port]",
				zh: "生产形态预览（migrate → oj serve 单服务，深链回落）",
				en: "Production-shape preview (migrate → oj serve single service, deep-link fallback)",
				detail: {
					zh: "ojm preview [port]\n  静态由 oj web 挂载直出；ojm 不起第二个服务、不做反代\n  port 缺省取 config 的 server.port",
					en: "ojm preview [port]\n  Static files are served directly by the oj web mount; ojm starts no second service and does no proxying\n  port defaults to the config server.port",
				},
			},
			{
				key: "api",
				name: "api [dir]",
				zh: "契约代码生成（client / routes / openapi / stub）；--check 四重对账",
				en: "Contract code generation (client / routes / openapi / stub); --check runs the four-way reconciliation",
				options: [
					{ raw: "--check", zh: "四重对账（生成物同步 / route 双向 / routes.js / WS 路由鉴权）", en: "Four-way reconciliation (generated sync / bidirectional routes / routes.js / WS route auth)" },
					{ raw: "--exempt <path>", zh: "豁免清单，覆盖默认 .ojm-api-exempt.json（工程根）", en: "Exemption list, overrides the default .ojm-api-exempt.json (project root)" },
					{ raw: "--docs", zh: "出自包含文档站（单文件离线可看）", en: "Generate a self-contained docs site (single file, works offline)" },
				],
				detail: {
					zh: "ojm api [dir] [--check] [--docs] [--exempt <path>]\n  dir 缺省当前目录；显式目录须先存在",
					en: "ojm api [dir] [--check] [--docs] [--exempt <path>]\n  dir defaults to cwd; an explicit directory must exist",
				},
			},
		],
	},
	{
		key: "diagnostics",
		zh: "清单与诊断",
		en: "Manifest & diagnostics",
		commands: [
			{
				key: "info",
				name: "info",
				zh: "版本矩阵与模块清单（报障用）",
				en: "Version matrix and module list (for bug reports)",
				options: [
					{ raw: "--all", zh: "展开框架自带模块（默认折叠为一行计数）", en: "Expand builtin modules (collapsed to a one-line count by default)" },
				],
				detail: {
					zh: "ojm info [--all]\n  输出版本矩阵与模块清单（报障用，US-7）",
					en: "ojm info [--all]\n  Prints the version matrix and module list (for bug reports, US-7)",
				},
			},
			{
				key: "merge",
				name: "merge [out] [...inputs]",
				zh: "合并多团队清单（清单先后 = 接管优先级）",
				en: "Merge team manifests (earlier manifest wins takeover priority)",
				detail: {
					zh: "ojm merge <out.json> <in1.json> [in2.json ...]\n  合并多团队清单（R12；同名模块显式拒绝）",
					en: "ojm merge <out.json> <in1.json> [in2.json ...]\n  Merge team manifests (R12; duplicate module names are rejected explicitly)",
				},
			},
			{
				key: "vendor",
				name: "vendor [tag]",
				zh: "下载/重装 oj vendor（经 npm 包 @oj-bin/oj）",
				en: "Download/reinstall the oj vendor (via the npm package @oj-bin/oj)",
				options: [
					{ raw: "--force", zh: "即使已存在也重新下载", en: "Re-download even if already present" },
				],
				detail: {
					zh: "ojm vendor [tag] [--force]\n  tag 缺省取最新，形如 v0.1.13",
					en: "ojm vendor [tag] [--force]\n  tag defaults to latest, e.g. v0.1.13",
				},
			},
			{
				key: "config",
				name: "config [sub]",
				zh: "查看生效配置（仓库源 / 凭据来源 / 站点定位；不回显密钥）",
				en: "Show effective config (registry source / credential origin / site addressing; never echoes secrets)",
				options: [
					{ raw: "--show-origin", zh: "每行附「该值从哪来」（flag / .ojmrc / 用户配置 / 环境变量）", en: "Append where each value came from (flag / .ojmrc / user config / env)" },
					{ raw: "--json", zh: "stdout 只放一份 JSON 信封（人话改走 stderr）", en: "Emit a single JSON envelope on stdout (human lines move to stderr)" },
				],
				subs: {
					ls: {
						short: { zh: "列出生效配置（`ls` 可省略）", en: "List effective config (`ls` may be omitted)" },
						zh: "ojm config ls [--show-origin] [--json]\n  列出仓库源 / 凭据来源 / 站点定位。未配置不是错误（退出码 0）：诊断命令的职责就是把「这里空着」显示出来",
						en: "ojm config ls [--show-origin] [--json]\n  List the registry source / credential origin / site addressing. Unset is not an error (exit 0): a diagnostics command exists precisely to show that something is empty",
					},
				},
				detail: {
					zh: "ojm config ls [--show-origin] [--json]\n  源解析顺序：--registry > 工程根 .ojmrc > ~/.ojm/config.json；本 CLI 不内置缺省源\n  凭据：OJM_REGISTRY_TOKEN（CI 首选）> ~/.ojm/config.json 的 registries[<origin>].token\n  只报「从哪来」，token 与密码一个字都不打印",
					en: "ojm config ls [--show-origin] [--json]\n  Source order: --registry > project .ojmrc > ~/.ojm/config.json; there is no built-in default\n  Credential: OJM_REGISTRY_TOKEN (preferred in CI) > registries[<origin>].token in ~/.ojm/config.json\n  Only the origin is reported — tokens and passwords are never printed",
				},
			},
		],
	},
	{
		key: "market-lifecycle",
		zh: "方案市场（站点侧生命周期）",
		en: "Marketplace (site-side lifecycle)",
		commands: [
			{
				key: "install",
				name: "install [target]",
				zh: "安装方案包到目标站点（file 上传 / CDN 市场源）",
				en: "Install a solution bundle to the target site (file upload / CDN marketplace source)",
				options: [
					...SITE_OPTIONS,
					{ raw: "--name <name>", zh: "覆盖文件名推导的方案名", en: "Override the solution name derived from the file name" },
					{ raw: "--version <version>", zh: "覆盖文件名推导的版本", en: "Override the version derived from the file name" },
					{ raw: "--registry <url>", zh: "从指定 registry 源安装（白名单在服务端；旧站点 API < 0.2.0 不支持）", en: "Install from the specified registry source (allowlist is server-side; sites with API < 0.2.0 are unsupported)" },
					{ raw: "--force", zh: "强制重装配（oj 0.1.123+ reloadConfig(force)）：旁路 unchanged 幂等短路，强制宿主重做一次装配", en: "Force re-assembly (oj 0.1.123+ reloadConfig(force)): bypass the unchanged idempotent short-circuit and force a re-assembly" },
					{ raw: "--locale <locale>", zh: "终态文案语言 zh-CN|en-US", en: "Language of the final status message zh-CN|en-US" },
					{ raw: "--force", zh: "强制重装配（绕过「unchanged=已是最新装配」幂等短路，要求宿主重跑一次 reload；oj ≥ v0.1.123）", en: "Force a reload even if unchanged (bypass the idempotent short-circuit; requires oj ≥ v0.1.123)" },
				],
				detail: {
					zh: "ojm install <file.tgz | name[@version] | @<scope>/<name>[@version]> [--site-url <u>] [--user <u>] [--pass <p>] [--name <n>] [--version <v>] [--registry <r>] [--force] [--locale <zh-CN|en-US>]\n  本地 tgz 走 file 上传（<name>-<version>.tgz 文件名推导身份，可 --name/--version 覆盖）；name[@version] 走 CDN 市场源；@<scope>/<name>[@version] --registry <url> 走外部 registry 源（目录键由 CLI 归一为物理名 slug，白名单在服务端）\n  登录 → 提交 → 轮询任务至终态并打印结果（失败附原因 + 指引）\n  --force：强制重装配（oj 0.1.123+），旁路「已是最新装配」幂等短路\n  站点寻址：--site-url/--user/--pass，或环境变量 OJM_SITE_URL / OJM_USER / OJM_PASS",
					en: "ojm install <file.tgz | name[@version] | @<scope>/<name>[@version]> [--site-url <u>] [--user <u>] [--pass <p>] [--name <n>] [--version <v>] [--registry <r>] [--force] [--locale <zh-CN|en-US>]\n  Local tgz goes through file upload (identity derived from the <name>-<version>.tgz file name, overridable via --name/--version); name[@version] goes through the CDN marketplace; @<scope>/<name>[@version] --registry <url> goes through an external registry source (the directory key is normalized to the physical slug by the CLI; allowlist is server-side)\n  Login → submit → poll the task to a terminal state and print the result (failures include the reason + guidance)\n  --force: force re-assembly (oj 0.1.123+), bypassing the \"already latest assembly\" idempotent short-circuit\n  Site addressing: --site-url/--user/--pass, or env vars OJM_SITE_URL / OJM_USER / OJM_PASS",
				},
			},
			{
				key: "list",
				name: "list",
				zh: "列出站点已装方案（版本 / 启用态 / 可升级 / 签名可信）",
				en: "List solutions installed on the site (version / enabled / upgradable / trust)",
				options: [
					...SITE_OPTIONS,
					{ raw: "--all", zh: "连未安装的索引行一起列（缺省只列已装）", en: "Include index rows that are not installed (default: installed only)" },
					{ raw: "--json", zh: "stdout 只放一份 JSON 信封（人话改走 stderr）", en: "Emit a single JSON envelope on stdout (human lines move to stderr)" },
				],
				detail: {
					zh: "ojm list [--site-url <u>] [--user <u>] [--pass <p>] [--all] [--json]\n  读 GET /api/oj-market/index（superadmin）：只挑已装的行，打「名字 / 已装版本 / 启用态 / 最新版 / 可升级 / 签名可信」\n  --all 连未安装的索引行一起列（installed 显示 -）；升级前看谁落后、禁用后确认状态、卸载前确认名字都靠它\n  退出码：0 成功（清单为空也是 0）/ 1 站点报错 / 2 用法错误（缺凭据）",
					en: "ojm list [--site-url <u>] [--user <u>] [--pass <p>] [--all] [--json]\n  Reads GET /api/oj-market/index (superadmin) and keeps installed rows only: name / installed / enabled / latest / upgradable / trust\n  --all also lists index rows that are not installed (installed shows -); use it before upgrading, after disabling, or before uninstalling\n  Exit codes: 0 success (an empty list is still 0) / 1 site error / 2 usage error (missing credentials)",
				},
			},
			{
				key: "enable",
				name: "enable [name]",
				zh: "启用已装方案（四处同写）",
				en: "Enable an installed solution (writes to four places)",
				options: SITE_OPTIONS,
				detail: {
					zh: "ojm enable|disable <name> [--site-url <u>] [--user <u>] [--pass <p>]\n  启用/禁用已装方案（四处同写：锁 / sidecar / 路由清单 / 模块清单）\n  站点寻址同上",
					en: "ojm enable|disable <name> [--site-url <u>] [--user <u>] [--pass <p>]\n  Enable/disable an installed solution (four synchronized writes: lock / sidecar / route manifest / module manifest)\n  Site addressing: same as above",
				},
			},
			{
				key: "disable",
				name: "disable [name]",
				zh: "禁用已装方案（四处同写）",
				en: "Disable an installed solution (writes to four places)",
				options: SITE_OPTIONS,
			},
			{
				key: "uninstall",
				name: "uninstall [name]",
				zh: "卸载已装方案（四处同删 + 权限级联清理）",
				en: "Uninstall a solution (four synchronized removals + permission cascade cleanup)",
				options: [
					...SITE_OPTIONS,
					// Q7：注册出来只为拒绝——给了即 exit 2，并说明「卸载不涉及仓库」
					{ raw: "--registry <url>", zh: "（不支持）卸载不涉及仓库：本命令只认站点寻址，给了即报错退出 2", en: "(unsupported) Uninstall does not involve a registry: this command only takes site addressing; passing it exits 2" },
				],
				detail: {
					zh: "ojm uninstall <name> [--site-url <u>] [--user <u>] [--pass <p>]\n  四处同删 + 权限级联清理 + 版本目录移除；站点至少保留一个已锁模块\n  站点寻址同上；**卸载不涉及仓库**——包已经在站点上，来源不影响删除范围，故不接 --registry",
					en: "ojm uninstall <name> [--site-url <u>] [--user <u>] [--pass <p>]\n  Four synchronized removals + permission cascade cleanup + version directory removal; a site keeps at least one locked module\n  Site addressing: same as above; **uninstall does not involve a registry** — the package is already on the site, so its origin has no effect on the removal scope, hence no --registry",
				},
			},
			{
				key: "view",
				name: "view [target]",
				zh: "查看包映射（目录键 ↔ 物理名）",
				en: "Show a package mapping (directory key ↔ physical name)",
				options: [
					...SITE_OPTIONS,
					{ raw: "--json", zh: "stdout 只放一份 JSON 信封（人话改走 stderr）", en: "Emit a single JSON envelope on stdout (human lines move to stderr)" },
				],
				detail: {
					zh: "ojm view @<scope>/<name> [--site-url <u>] [--user <u>] [--pass <p>] [--json]\n  同时显示目录键（@acme/demo）与物理名（acme-demo）：前者是仓库门牌，后者才是磁盘/路由/文件名\n  只收目录键——物理名是单向换算（acme-x-demo 可能来自 @acme-x/demo 或 @acme/x-demo），裸 slug 无法反推\n  站点寻址同上；缺凭据退出 2",
					en: "ojm view @<scope>/<name> [--site-url <u>] [--user <u>] [--pass <p>] [--json]\n  Print both the directory key (@acme/demo) and the physical name (acme-demo): the former is the registry door plate, the latter is the on-disk/route/file name\n  Directory keys only — the mapping is one-way (acme-x-demo may come from @acme-x/demo or @acme/x-demo), so a bare slug cannot be reversed\n  Site addressing: same as above; missing credentials exit 2",
				},
			},
			{
				key: "trust",
				name: "trust [sub] [keyId] [pub]",
				zh: "发布方信任库管理（TOFU 确认）",
				en: "Publisher trust store management (TOFU confirmation)",
				options: [
					...SITE_OPTIONS,
					{ raw: "--task <id>", zh: "TOFU 确认：needs_trust 终态任务 id", en: "TOFU confirm: task id of a needs_trust terminal state" },
				],
				detail: {
					zh: "ojm trust ls|add|revoke|confirm [--site-url <u>] [--user <u>] [--pass <p>]\n  发布方信任库管理（站点 .solutions/trusted-keys.yaml）",
					en: "ojm trust ls|add|revoke|confirm [--site-url <u>] [--user <u>] [--pass <p>]\n  Publisher trust store management (site-side .solutions/trusted-keys.yaml)",
				},
				subs: {
					ls: {
						short: { zh: "列出已信任 key（含 sha256 指纹分组展示）", en: "List trusted keys (grouped sha256 fingerprints)" },
						zh: "ojm trust ls [key_id 前缀?]\n  列出已信任 key（含 sha256 指纹分组展示）",
						en: "ojm trust ls [key_id prefix?]\n  List trusted keys (grouped display with sha256 fingerprints)",
					},
					add: {
						short: { zh: "新增信任（64 hex 公钥可省：从本地 ~/.ojm/keys/<key_id>/ 派生；首次绑定不可改）", en: "Add trust (64-hex public key optional: derived from local ~/.ojm/keys/<key_id>/; first binding immutable)" },
						zh: "ojm trust add <key_id> [pub]\n  新增信任（首次绑定不可改）；省略 pub 时从本地 ~/.ojm/keys/<key_id>/private.pem 派生公钥（私钥不出目录）",
						en: "ojm trust add <key_id> [pub]\n  Add trust (the first binding is immutable); pub is a 64-hex public key — omit it to derive the key from local ~/.ojm/keys/<key_id>/private.pem (the private key never leaves its directory)",
					},
					revoke: {
						short: { zh: "吊销（阻断新装/升级，不动已装方案）", en: "Revoke (blocks new installs/upgrades, installed untouched)" },
						zh: "ojm trust revoke <key_id>\n  吊销（阻断新装/升级，不动已装方案）",
						en: "ojm trust revoke <key_id>\n  Revoke (blocks new installs/upgrades, leaves installed solutions untouched)",
					},
					confirm: {
						short: { zh: "TOFU 确认：待确认 key 入库", en: "TOFU confirm: import the pending key" },
						zh: "ojm trust confirm --task <id>\n  TOFU 确认：把 needs_trust 终态待确认 key 入库",
						en: "ojm trust confirm --task <id>\n  TOFU confirm: import the key pending from a needs_trust terminal state",
					},
				},
			},
		],
	},
	{
		key: "signing",
		zh: "发布与签名（作者侧）",
		en: "Publishing & signing (author side)",
		commands: [
			{
				key: "keygen",
				name: "keygen",
				zh: "生成 Ed25519 签名密钥对",
				en: "Generate an Ed25519 signing key pair",
				options: [
					{ raw: "--id <id>", zh: "发布方 key id（形如 publisher.key）", en: "Publisher key id (e.g. publisher.key)" },
					{ raw: "--credential <token>", zh: "在线兑换发布凭证（也读 OJM_PUBLISH_CREDENTIAL；与 --id 互斥）", en: "Redeem a publishing credential online (also reads OJM_PUBLISH_CREDENTIAL; mutually exclusive with --id)" },
					{ raw: "--site-url <url>", zh: "兑换站点（缺省 OJM_SITE_URL / http://127.0.0.1:9778）", en: "Site for redemption (defaults to OJM_SITE_URL / http://127.0.0.1:9778)" },
					{ raw: "--out <dir>", zh: "输出目录（缺省 ~/.ojm/keys/<id>/；指到工程树内须 --yes）", en: "Output directory (default ~/.ojm/keys/<id>/; pointing inside the project tree requires --yes)" },
					{ raw: "--yes", zh: "确认私钥落盘到工程树内（私钥入仓即泄露）", en: "Acknowledge writing the private key inside the project tree (a private key in the repo is leaked)" },
				],
				detail: {
					zh: "ojm keygen --id <publisher.id> [--out <dir>] [--yes]\n  私钥默认 ~/.ojm/keys/<id>/ 永不出目录；打印公钥 hex 供 ojm trust add / 模板回填\n\nojm keygen --credential <token> [--site-url <url>] [--out <dir>] [--yes]\n  凭证兑换：key_id 由站点按「产品名.用户名」算好下发，CLI 不推导；凭证一次性，兑换即作废\n  失败（过期/已用/已撤销/网络）不落任何密钥文件；兑换成功再走与离线版完全相同的落盘流程",
					en: "ojm keygen --id <publisher.id> [--out <dir>] [--yes]\n  The private key stays under ~/.ojm/keys/<id>/ by default; prints the public key hex for ojm trust add / template backfill\n\nojm keygen --credential <token> [--site-url <url>] [--out <dir>] [--yes]\n  Credential redemption: key_id is derived server-side as <product>.<username>, the CLI never re-derives it; the credential is single-use\n  Any failure (expired/used/revoked/network) writes no key files; on success the same keygen flow as the offline path runs",
				},
			},
			{
				key: "sign",
				name: "sign [file]",
				zh: "detached 侧车签名（产出 <tgz>.sig）",
				en: "Detached sidecar signing (produces <tgz>.sig)",
				options: [
					{ raw: "--id <id>", zh: "发布方 key id", en: "Publisher key id" },
					{ raw: "--key <pem>", zh: "指定私钥 pem（须同时 --id）", en: "Explicit private key pem (requires --id as well)" },
					{ raw: "--registry-id <id>", zh: "签发方 registry 身份（必填；REG-CS3 v2 规范串首段，防跨仓库重放）", en: "Issuing registry id (required; first segment of the REG-CS3 v2 canonical string, blocks cross-registry replay)" },
					{ raw: "--check", zh: "离线自检签名", en: "Offline signature self-check" },
				],
				detail: {
					zh: "ojm sign <file.tgz> --registry-id <registry.id> [--id <publisher.id>] [--key <pem>] [--check]\n  detached 侧车签名：产出 <tgz>.sig（ojm install 自动探测随包上传）；私钥缺省取 ~/.ojm/keys/<id>/private.pem\n  规范串 = <registry_id>:<slug>@<version>:<sha256>——registry_id 防 A 签的包被 B 的 CDN 装；往 registry 发布时必须等于该站的 canonical_origin，否则服务端报 registry_id_mismatch",
					en: "ojm sign <file.tgz> --registry-id <registry.id> [--id <publisher.id>] [--key <pem>] [--check]\n  Detached sidecar signature: produces <tgz>.sig (ojm install auto-detects and uploads it with the bundle); the private key defaults to ~/.ojm/keys/<id>/private.pem\n  Canonical string = <registry_id>:<slug>@<version>:<sha256> — the registry_id stops a bundle signed by A from being installed from B's CDN; when publishing to a registry it must equal that site's canonical_origin, otherwise the server rejects with registry_id_mismatch",
				},
			},
			{
				key: "publish",
				name: "publish [dir]",
				zh: "索引发布（重算 catalog/shards + 侧车签名）",
				en: "Index publishing (recompute catalog/shards + sidecar signatures)",
				options: [
					{ raw: "--id <id>", zh: "发布方 key id", en: "Publisher key id" },
					{ raw: "--key <pem>", zh: "指定私钥 pem", en: "Explicit private key pem" },
					{ raw: "--check", zh: "离线自检索引签名（catalog + 各分片）", en: "Offline self-check of index signatures (catalog + each shard)" },
					{ raw: "--registry <url>", zh: "仓库源（覆盖 .ojmrc / 用户配置；本 CLI 无内置缺省源）", en: "Registry URL (overrides .ojmrc / user config; no built-in default)" },
					{ raw: "--dry-run", zh: "只算不写：打印本次会写哪些文件，盘上零改动", en: "Compute only: print which files would be written, change nothing on disk" },
					{ raw: "--json", zh: "stdout 只放一份 JSON 信封（人话改走 stderr）", en: "Emit a single JSON envelope on stdout (human lines move to stderr)" },
				],
				detail: {
					zh: "ojm publish <dir> [--id <key>] [--key <pem>] [--check] [--registry <url>] [--dry-run] [--json]\n  重算 <dir>/catalog.yaml + shards/<n>.yaml（确定性 stringify，消弭格式漂移）→ 各产出 detached 侧车签名 → 写回 <dir>\n  未配仓库源时只写本地目录（不上传），并明说这一点；--dry-run 全程零写入\n  退出码：0 成功 / 1 业务失败（签名不符、私钥缺失、--check 没过）/ 2 用法错误",
					en: "ojm publish <dir> [--id <key>] [--key <pem>] [--check] [--registry <url>] [--dry-run] [--json]\n  Recompute <dir>/catalog.yaml + shards/<n>.yaml (deterministic stringify to eliminate format drift) → produce a detached sidecar signature for each → write back to <dir>\n  With no registry source it only writes the local directory (no upload) and says so; --dry-run writes nothing at all\n  Exit codes: 0 success / 1 business failure (signature mismatch, missing key, --check failed) / 2 usage error",
				},
			},
		],
	},
	{
		key: "registry",
		zh: "registry 索引外置签名（CI 侧）",
		en: "Registry index signing (CI side)",
		commands: [
			{
				key: "registry",
				name: "registry [sub] [file]",
				zh: "索引外置签名：把 registry 导出的未签索引签成回传请求体",
				en: "Index signing: turn an unsigned export from a registry into an upload body",
				options: [
					{ raw: "--id <id>", zh: "索引签名 key_id（导出里只有一把 active key 时可省）", en: "Index signing key_id (optional when the export has exactly one active key)" },
					{ raw: "--key <pem>", zh: "私钥 pem（缺省 ~/.ojm/keys/<id>/private.pem）", en: "Private key pem (default ~/.ojm/keys/<id>/private.pem)" },
					{ raw: "--site-url <url>", zh: "export：registry 站点地址（该站 canonical_origin，形如 https://site.example.com）", en: "export: registry site URL (that site's canonical_origin, e.g. https://site.example.com)" },
					{ raw: "--out <target>", zh: "sign：回传请求体落盘位置；import：本地索引目录（private 站点无 /cdn 挂载时用）；export：产物根目录（落 <out>/registry/ 与 source.json）", en: "sign: upload body path; import: local index directory (use for private sites without a /cdn mount); export: output root (<out>/registry/ and source.json)" },
					{ raw: "--site <dir>", zh: "import：站点数据根，读 config.yaml 的 /cdn 挂载自动落到 <cdn>/registry/（public 载体）", en: "import: site data root; reads the /cdn mount from config.yaml and writes into <cdn>/registry/ (public carrier)" },
					{ raw: "--keys <file>", zh: "import：active 索引 key 集合 JSON（数组 [{key_id,public_key,status}]）；缺省读本地信任库", en: "import: active index-key set JSON (array of [{key_id,public_key,status}]); defaults to the local trust store" },
					{ raw: "--registry <origin>", zh: "import：本地 seq 账本源标识（多源各记各的）；缺省取 <dir>/source.json 的 origin", en: "import: local seq-ledger origin (one ledger per source); defaults to <dir>/source.json origin" },
					{ raw: "--revocations", zh: "sign：输入改按吊销清单正文原文解释（签 revocations:<seq>:<sha256> 规范串），产出 POST /revocations/signature 的请求体", en: "sign: treat the input as the revocation list body (sign the revocations:<seq>:<sha256> canonical string) and produce the POST /revocations/signature request body" },
					{ raw: "--dry-run", zh: "import：只校验 + 列出本应写入的文件，零落盘；export：只验索引 + 列出待下载文件，不下载包体、零落盘", en: "import: verify only and list files that would be written, write nothing; export: verify the index and list files, download no bundles, write nothing" },
					{ raw: "--json", zh: "stdout 只放一份 JSON 信封（人话改走 stderr）", en: "Emit a single JSON envelope on stdout (human lines move to stderr)" },
				],
				subs: {
					sign: {
						short: { zh: "签名导出的未签索引 / 吊销清单，产出回传请求体", en: "Sign an exported unsigned index or the revocation list, producing the upload body" },
						zh: "ojm registry sign <export.json> --id <key> [--key <pem>] [--out <file>] [--json]\n  输入 = POST /index/unsigned 的响应体（gen + pending + keys）；输出 = POST /index/signature 的请求体（gen + signatures）\n  私钥缺省 ~/.ojm/keys/<id>/private.pem；`-` 表示从 stdin 读导出体\n  三条 fail-closed：公钥未登记或指纹不符（index_key_mismatch）/ 正文与声明的 sha256 不符（index_export_tampered）/ 签完自检不过（index_sig_mismatch）\n  这一代没有待签文件时是幂等的：不碰私钥，直接产出空 signatures\n  --revocations：输入改按**吊销清单正文原文**解释（GET /api/oj-registry/cdn/revocations 的响应体，或 ojm registry export 产出的 registry/revocations.yaml）\n    签的是 revocations:<seq>:<sha256(正文)>，产出 POST /revocations/signature 的六字段请求体（seq/alg/key_id/public_key/value/canon）\n    必须 --id（这一处没有导出体可推断 key）；正文必须逐字节原文——中间任何重渲染都会让 sha 变、服务端按 revocation_sig_format 拒收\n  退出码：0 成功 / 1 业务失败 / 2 用法错误",
						en: "ojm registry sign <export.json> --id <key> [--key <pem>] [--out <file>] [--json]\n  Input = the POST /index/unsigned response body (gen + pending + keys); output = the POST /index/signature request body (gen + signatures)\n  The private key defaults to ~/.ojm/keys/<id>/private.pem; `-` reads the export from stdin\n  Three fail-closed checks: unregistered key or fingerprint mismatch (index_key_mismatch) / body does not match the declared sha256 (index_export_tampered) / self-verification failed (index_sig_mismatch)\n  Idempotent when the generation has nothing pending: no key is touched, empty signatures are produced\n  --revocations: treat the input as the **revocation list body verbatim** (the GET /api/oj-registry/cdn/revocations response, or registry/revocations.yaml from ojm registry export)\n    Signs revocations:<seq>:<sha256(body)> and produces the six-field POST /revocations/signature request body (seq/alg/key_id/public_key/value/canon)\n    --id is mandatory here (there is no export body to infer it from); the body must be byte-exact — any re-rendering changes the sha and the server rejects with revocation_sig_format\n  Exit codes: 0 success / 1 business failure / 2 usage error",
					},
					import: {
						short: { zh: "把离线包目录恢复到站点本地（全程不触网，源挂了也能救）", en: "Restore an offline package directory to a site locally (fully offline, works even when the source is down)" },
						zh: "ojm registry import <dir> [--site <站点数据根>] [--out <目标目录>] [--keys <active索引key.json>] [--registry <origin>] [--dry-run] [--json]\n  离线包结构（见 REG-R11 草案）：<dir>/registry/{catalog.yaml(+.sig), shards/<n>.yaml(+.sig), revocations.yaml(+.sig), <slug>-<version>.tgz[+.sig]}\n  三步（与线上 REG-CS1 / REG-R10 同语义、同判别码）：\n    ① 验签：catalog / 各分片 / revocations 的正文复用站点已登记的 active 索引 key 验签（Ed25519）\n    ② 吊销 seq 护栏：本地账本 ~/.ojm/registry/<origin>/revocation-seq.json 比代次，回退/缩水/同代清空都拒（revocations_not_monotonic）\n    ③ 落盘：public 站点用 --site 自动落到 <cdn>/registry/，private 站点用 --out 直接指定本地索引目录；原样拷贝不重渲染\n  信任源：--keys 指定 > ~/.ojm/registry/<origin>/index-keys.json 本地信任库；取不到活跃 key 即 fail-closed（index_key_mismatch）；registry 不新增 mounts\n  退出码：0 成功 / 1 业务失败（验签不过、seq 回退、格式错）/ 2 用法错误",
						en: "ojm registry import <dir> [--site <site-root>] [--out <target-dir>] [--keys <active-index-key.json>] [--registry <origin>] [--dry-run] [--json]\n  Offline package layout (see REG-R11 draft): <dir>/registry/{catalog.yaml(+.sig), shards/<n>.yaml(+.sig), revocations.yaml(+.sig), <slug>-<version>.tgz[+.sig]}\n  Three steps (same semantics and codes as online REG-CS1 / REG-R10):\n    ① verify: catalog / each shard / revocations verified against the site's registered active index keys (Ed25519)\n    ② revocation seq guard: local ledger ~/.ojm/registry/<origin>/revocation-seq.json compares generations; rollback / shrink / same-gen wipe are all rejected (revocations_not_monotonic)\n    ③ write: public sites use --site to land in <cdn>/registry/; private sites use --out for the local index dir; copied verbatim, never re-rendered\n  Trust: --keys > ~/.ojm/registry/<origin>/index-keys.json local trust store; no active key → fail-closed (index_key_mismatch); registry adds no mounts\n  Exit codes: 0 success / 1 business failure (bad signature, seq rollback, bad format) / 2 usage error",
					},
					export: {
						short: { zh: "从 registry 读面拉一个 import 能直接吃的离线包（private 站点也能产）", en: "Pull an import-ready offline package from the registry read surface (works for private sites too)" },
						zh: "ojm registry export --site-url <registry 站点地址> [--out <目录>] [--dry-run] [--json]\n  产物（与 registry import 逐字对齐）：<out>/source.json + <out>/registry/{catalog.yaml(+.sig), shards/<n>.yaml(+.sig), revocations.yaml(+.sig), <slug>-<version>.tgz(+.sig)}\n  走读面 /api/oj-registry/cdn/…（两种载体行为一致），正文与 .sig 侧车分开取\n  三条当面判掉：正文与侧车对不上（index_sig_mismatch）/ 分片代数≠总目录钉值（index_generation_mismatch，源正在重建）/ 包体 sha256 或长度≠索引声明（package_sha_mismatch）\n  只验自洽不验归属：公钥是否属于本站 active 索引 key 由 import 用本地信任库判——导出侧拿源给的钥匙验源给的签名等于没验\n  先全下到隐藏暂存目录、最后整体换位：中途失败不会在 <out>/registry/ 留下半份包；--dry-run 只验索引不下载包体\n  退出码：0 成功 / 1 业务失败（验签不过、摘要不符、站点取不到）/ 2 用法错误",
						en: "ojm registry export --site-url <registry-site-url> [--out <dir>] [--dry-run] [--json]\n  Output (byte-for-byte aligned with registry import): <out>/source.json + <out>/registry/{catalog.yaml(+.sig), shards/<n>.yaml(+.sig), revocations.yaml(+.sig), <slug>-<version>.tgz(+.sig)}\n  Uses the read surface /api/oj-registry/cdn/… (identical on both carriers), fetching bodies and .sig sidecars separately\n  Three checks up front: body does not match its sidecar (index_sig_mismatch) / shard generation ≠ catalog pin (index_generation_mismatch — the source is rebuilding) / bundle sha256 or size ≠ what the index declares (package_sha_mismatch)\n  Integrity only, not trust: whether the key is one of the site's active index keys is decided by import against the local trust store — verifying a source-signed body with a source-supplied key proves nothing\n  Downloads into a hidden staging dir and swaps at the end: a mid-way failure never leaves half a package in <out>/registry/; --dry-run verifies the index and downloads no bundles\n  Exit codes: 0 success / 1 business failure (bad signature, digest mismatch, source unreachable) / 2 usage error",
					},
				},
			},
		],
	},
	{
		key: "market-cdn",
		zh: "本地市场模拟 CDN",
		en: "Local marketplace mock CDN",
		commands: [
			{
				key: "market",
				name: "market [sub] [...rest]",
				zh: "市场链路（setup / publish 远端签名推送 / yank / verify / trial / walkthrough）",
				en: "Marketplace pipeline (setup / remote signed publish / yank / verify / trial / walkthrough)",
				allowUnknownOptions: true,
				options: [
					{ raw: "--site-url <url>", zh: "站点地址", en: "Site URL" },
					{ raw: "--user <user>", zh: "登录账号", en: "Login username" },
					{ raw: "--pass <pass>", zh: "登录密码", en: "Login password" },
					{ raw: "--new-pass <pass>", zh: "首次改密期的新密码（setup）", en: "New password during the forced-reset period (setup)" },
					{ raw: "--fixture <name@version>", zh: "合成 fixture 方案包（publish / trial）", en: "Synthesize a fixture bundle (publish / trial)" },
					{ raw: "--real <project>", zh: "走真实方案工程发包（publish）", en: "Publish from a real solution project (publish)" },
					{ raw: "--name <name>", zh: "多方案工程时选定要发布的方案名（publish --real）", en: "Solution name to publish in a multi-solution project (publish --real)" },
					{ raw: "--id <key>", zh: "签名 key id（publish / yank 的发布身份）", en: "Signing key id (publisher identity for publish / yank)" },
					{ raw: "--key <pem>", zh: "签名私钥 pem", en: "Signing private key pem" },
					{ raw: "--registry-id <registry>", zh: "签发方 registry 身份（包级签名 canonical 首段）", en: "Signer registry identity (first segment of the package signature canonical)" },
					{ raw: "--reason <原因>", zh: "下线原因（yank 审计留痕）", en: "Yank reason (audit trail)" },
					{ raw: "--restore", zh: "恢复在架（yank 的反向操作）", en: "Restore to listing (reverse of yank)" },
					{ raw: "--check", zh: "离线自检签名", en: "Offline signature self-check" },
				],
				subs: {
					"setup": {
						short: { zh: "framework.market_cdn_url 指向外部真 CDN（脚手架缺省 /cdn 免 setup）", en: "Point framework.market_cdn_url at an external CDN (scaffold defaults to /cdn, no setup needed)" },
						zh: "ojm market setup [--site-url <站点地址>] [--user <u> --pass <p>] [--new-pass <p>]\n  把系统设置 framework.market_cdn_url 改写为绝对地址（外部真 CDN 场景；脚手架 seed 缺省 /cdn = 本站点自供，免 setup）。首跑若账号处于首次改密期（seed admin must_change=1），会自动改密换全权 token 后再写入",
						en: "ojm market setup [--site-url <site>] [--user <u> --pass <p>] [--new-pass <p>]\n  Rewrite the framework.market_cdn_url system setting to an absolute URL (external CDN scenario; the scaffold seed defaults to /cdn = site-served, no setup needed). On first run, if the account is in the forced password-reset period (seed admin must_change=1), it resets the password to obtain a full-privilege token before writing",
					},
					"publish": {
						short: { zh: "远端签名推送发布到目标站点市场（不经账号口令）", en: "Publish to a target site's market via signed push (no account credentials)" },
						zh: "ojm market publish --site-url <url> [--fixture <name@version> | --real <方案工程>] --id <key> [--key <pem>] --registry-id <registry> [--check]\n  构建 + 包级签名后经签名推送发进目标站点市场：catalog 探测站点身份（registry_id）→ 先推 .sig 旁车再推 .tgz（pair 约束）→ 服务端重算 sha256 验签落库（market_release 目录行 + cdn/ 字节）。半成功（sig 已推 tgz 被拒）重跑本命令幂等补齐。签名身份 = ojm keygen --credential 兑换的发布 key（须经站点信任库）",
						en: "ojm market publish --site-url <url> [--fixture <name@version> | --real <project>] --id <key> [--key <pem>] --registry-id <registry> [--check]\n  Build + package-sign, then signed-push into the target site's market: discover the site identity via catalog (registry_id) → push the .sig sidecar before the .tgz (pair constraint) → the server recomputes sha256, verifies the signature and lands the row (market_release catalog row + cdn/ bytes). Half-success (sig pushed, tgz rejected): re-run this command to idempotently complete. Signing identity = publish key exchanged via ojm keygen --credential (must be in the site trust store)",
					},
					"yank": {
						short: { zh: "签名下线/恢复某版本（仅发布者本人）", en: "Signed yank/restore of a version (publisher only)" },
						zh: "ojm market yank <name>@<version> --site-url <url> --id <key> [--key <pem>] [--reason <原因>] [--by <操作人>] [--restore]\n  签名下线（或 --restore 恢复）目标站点市场目录里的某版本：清单即摘除、详情保留 yanked 标记、阻断新装/升级；不动已装方案。仅该行发布者本人可操作（服务端按行 key_id 仲裁）；重复下线幂等",
						en: "ojm market yank <name>@<version> --site-url <url> --id <key> [--key <pem>] [--reason <reason>] [--by <operator>] [--restore]\n  Signed-yank (or --restore) a version in the target site's market catalog: removed from listing, kept in detail with yanked flag, new installs/upgrades blocked; already-installed solutions untouched. Only the row's publisher may operate (server arbitrates by row key_id); repeated yank is idempotent",
					},
					"bind-key": {
						short: { zh: "把发布 key 绑定到登录账号（方案归属者免 superadmin 装/卸）", en: "Bind a publish key to your account (owner installs/uninstalls without superadmin)" },
						zh: "ojm market bind-key --site-url <url> --user <u> --pass <p> --id <publisher.key> [--key <pem>]\n  持钥自证绑定（Ed25519 canonical 签名，不经过信任库）：绑定后该 key 发布的方案，你的账号可免 superadmin 安装/卸载/轮询任务（install/uninstall/task 端点按归属放行）。一把 key 全站一个属主：已属他人 409，重复自绑幂等",
						en: "ojm market bind-key --site-url <url> --user <u> --pass <p> --id <publisher.key> [--key <pem>]\n  Possession-proof binding (Ed25519 canonical signature, no trust store needed): afterwards, solutions published with that key can be installed/uninstalled/task-polled by your account without superadmin (install/uninstall/task endpoints authorize by ownership). One owner per key site-wide: 409 if taken, idempotent on self re-bind",
					},
					"verify": {
						short: { zh: "离线验包（包级验签 + manifest 结构）", en: "Offline bundle verification (package signature + manifest structure)" },
						zh: "ojm market verify [--file <tgz>]\n  离线验包（不起站点、不装、不要凭据）：包级 Ed25519 detached 验签（信任锚）+ manifest 结构（必填字段 / 原生清单 desc / 0001 迁移跨版本一致）。注意：校验通过只说明来源与完整性，不构成内容安全性背书",
						en: "ojm market verify [--file <tgz>]\n  Offline bundle verification (no site, no install, no credentials): package-level Ed25519 detached signature (trust anchor) + manifest structure (required fields / native manifest desc / 0001 migration consistency across versions). Note: passing only proves origin and integrity — it is not an endorsement of content safety",
					},
					"trial": {
						short: { zh: "一次性隔离站点试装，跑完即毁", en: "Full install trial in a throwaway isolated site" },
						zh: "ojm market trial [--fixture <name@version>] [--keep]\n  在一次性隔离站点（随机端口 + 一次性 DB/密钥/凭据/信任库/CDN）里跑完整安装，跑完即毁；--keep 保留现场供排查",
						en: "ojm market trial [--fixture <name@version>] [--keep]\n  Run a full install in a throwaway isolated site (random port + throwaway DB/keys/credentials/trust store/CDN), destroyed right after; --keep preserves the scene for debugging",
					},
					"walkthrough": {
						short: { zh: "隔离站点跑全套市场操作并出 AC 表", en: "Run the full marketplace operation set in an isolated site, print an AC table" },
						zh: "ojm market walkthrough [--only <op>] [--strict] [--keep]\n  隔离站点跑全套市场操作并出 AC 表",
						en: "ojm market walkthrough [--only <op>] [--strict] [--keep]\n  Run the full marketplace operation set in an isolated site and print an AC table",
					},
				},
			},
		],
	},
	{
		key: "oj-passthrough",
		zh: "oj 子命令透传",
		en: "oj subcommand passthrough",
		commands: OJ_PASSTHROUGH.map(sub => ({
			key: "oj",
			name: sub,
			zh: `透传给 oj ${sub}（自动补 -c <project>/config.yaml）`,
			en: `Passthrough to oj ${sub} (auto-appends -c <project>/config.yaml)`,
			allowUnknownOptions: true,
			detail: {
				zh: `ojm ${sub} [args...]\n  透传给 oj 同名子命令（自动补 -c <project>/config.yaml；其余参数原样转发）`,
				en: `ojm ${sub} [args...]\n  Passthrough to the oj subcommand of the same name (auto-appends -c <project>/config.yaml; all other arguments are forwarded as-is)`,
			},
		})),
	},
];

export const COMMANDS: HelpEntry[] = HELP_GROUPS.flatMap(g => g.commands);

export function findCommand(rawName: string): HelpEntry | undefined {
	return COMMANDS.find(c => c.name === rawName);
}

/** 首位置参数是否是已知命令（cac 只按首段匹配，子命令如 verify 不算独立命令）。 */
export function isKnownCommand(name: string): boolean {
	return COMMANDS.some(c => c.name.split(" ")[0] === name);
}

interface HelpSection { title?: string, body: string }

/**
 * 借 cac 的 Commands 分节排版（命令名对齐 + 描述列）渲染一组命令行。
 * cac.outputHelp 只走 console.log：临时静默，section 经 help 回调捕获后自行拼接。
 */
function renderGroupBody(lang: Lang, entries: HelpEntry[]): string {
	const cli = cac("ojm");
	for (const e of entries) {
		// 带子命令的命令（market）：索引按子命令展开一行一条，父命令本身不上索引；
		// 父命令本身也是主操作（deploy）时用 subsParent 额外显示一行
		if (e.subs) {
			const prefix = e.name.split(" ")[0];
			if (e.subsParent)
				cli.command(`ojm ${e.subsParent}`, pick(e, lang));
			for (const [sub, s] of Object.entries(e.subs)) {
				const desc = s.short ? pick(s.short, lang) : pick(s, lang).split("\n")[0];
				cli.command(`ojm ${prefix} ${sub}`, desc);
			}
			continue;
		}
		// 索引不展示守卫用 variadic（如 new 的 [...extra]），只显示主签名
		cli.command(`ojm ${e.name.replace(/\s*\[\.\.\.\w+\]$/, "")}`, pick(e, lang));
	}
	let sections: HelpSection[] = [];
	cli.help((s) => {
		sections = s;
		return s;
	});
	const log = console.log;
	console.log = () => {};
	try {
		cli.outputHelp();
	}
	finally {
		console.log = log;
	}
	return sections.find(s => s.title === "Commands")?.body ?? "";
}

function sectionsToString(sections: HelpSection[]): string {
	return sections.map(s => (s.title ? `${s.title}:\n${s.body}` : s.body)).join("\n\n");
}

/** 顶层帮助 sections（usageText 与 cli.ts 的全局 help 回调同源）。 */
export function topHelpSections(lang: Lang): HelpSection[] {
	return [
		{ title: lang === "zh-CN" ? "用法" : "Usage", body: "ojm <command> [options]" },
		...HELP_GROUPS.map(g => ({ title: pick(g, lang), body: renderGroupBody(lang, g.commands) })),
		{
			body: [
				`ojm --version | -V        ${lang === "zh-CN" ? "显示 cli 包版本" : "Show the cli package version"}`,
				`ojm <cmd> --help          ${lang === "zh-CN" ? "单命令详解（如 ojm market setup --help）" : "Per-command details (e.g. ojm market setup --help)"}`,
				`--json                    ${lang === "zh-CN" ? "机器通道：stdout 只放一份 JSON 信封，人话改走 stderr" : "Machine channel: one JSON envelope on stdout, human lines move to stderr"}`,
				lang === "zh-CN"
					? "退出码                    0 成功 / 1 业务失败 / 2 用法错误（改脚本即可）"
					: "Exit codes                0 success / 1 business failure / 2 usage error (fix the command line)",
			].join("\n"),
		},
	];
}

export function usageText(lang: Lang = resolveLang()): string {
	return sectionsToString(topHelpSections(lang));
}

/** 单个分组的帮助文本（bare `ojm market` 等场景）。 */
export function groupHelpText(groupKey: string, lang: Lang): string | undefined {
	const g = HELP_GROUPS.find(x => x.key === groupKey);
	if (!g)
		return undefined;
	return `${pick(g, lang)}:\n${renderGroupBody(lang, g.commands)}`;
}
