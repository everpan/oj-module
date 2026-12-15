import type { FlatLeaf, SystemConfigData } from "@oj-module/runtime";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
// BDD：配置搜索与「只看已修改」（T10，设计 §4）。
//
// 单元：filterLeaves——key 路径 + 非脱敏值、大小写不敏感；masked 叶值不作搜索源
// （防 ****** 误命中且不泄露）；DSN 叶按打码后形态匹配（明文凭据段不可搜）。
// 组件：命中子串高亮（mark 保原大小写）、段命中数徽标、选中段零命中自动落到
// 首个命中段、无命中空态 + 清除按钮、「只看已修改」开关（脏项来源 T11 前恒空集）。
import { App as AntdApp } from "antd";
import i18n from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import zhCN from "../../web/system/locales/zh-CN.json";

vi.mock("@oj-module/runtime", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@oj-module/runtime")>();
	return { ...actual, fetchSystemConfig: vi.fn(), useUserStore: vi.fn() };
});

const { fetchSystemConfig, useUserStore } = await import("@oj-module/runtime");
const { default: ConfigView } = await import("../../web/system/pages/config/config-view");
const { filterLeaves, getDirtyPaths } = await import("../../web/system/pages/config/config-filter");

// 与 BDD 场景「搜索过滤」同源的精简 doc
const DOC = {
	server: { port: 9781, host: "0.0.0.0" },
	db: { default: "postgres://user:pass@dbhost:5432/app" },
	vars: { RELEASE: "r1" },
	auth: { token_ttl: "2h", jwt_secret: "******" },
};
const BASE: SystemConfigData = {
	doc: DOC,
	pending: {},
	generation: 3,
	sha256: "abc123",
	apply_status: "idle",
	workers: [],
	leader_status: null,
	dsn_mode: true,
	loaded_at: 1700604800,
};

let roles: string[] = ["superadmin"];

beforeAll(() => {
	if (!i18n.isInitialized) {
		i18n.use(initReactI18next).init({
			lng: "zh-CN",
			fallbackLng: "zh-CN",
			ns: ["system"],
			defaultNS: "system",
			resources: { "zh-CN": { system: zhCN } },
			interpolation: { escapeValue: false },
		});
	}
});

beforeEach(() => {
	vi.clearAllMocks();
	roles = ["superadmin"];
	vi.mocked(fetchSystemConfig).mockResolvedValue({ ...BASE });
	(useUserStore as unknown as import("vitest").Mock).mockImplementation((sel: (s: { roles: string[] }) => unknown) => sel({ roles }));
});

function renderView() {
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	// T14 起 ConfigView 内嵌离开守卫（useBlocker/useLocation 需 data router 上下文）
	const router = createMemoryRouter([{ path: "*", element: <ConfigView /> }], { initialEntries: ["/system/config"] });
	return render(
		<QueryClientProvider client={qc}>
			<I18nextProvider i18n={i18n}>
				<AntdApp>
					<RouterProvider router={router} />
				</AntdApp>
			</I18nextProvider>
		</QueryClientProvider>,
	);
}

describe("filterLeaves 单元（纯前端过滤）", () => {
	const leaves: FlatLeaf[] = [
		{ path: "RELEASE", value: "r1", kind: "string" },
		{ path: "jwt_secret", value: "******", kind: "masked" },
		{ path: "default", value: "postgres://user:pass@dbhost/app", kind: "string" },
		{ path: "port", value: 9781, kind: "number" },
		{ path: "meta", value: { notes: "hello" }, kind: "composite" },
	];

	it("query 为空（或纯空白）Then 原样返回全部", () => {
		expect(filterLeaves(leaves, "")).toBe(leaves);
		expect(filterLeaves(leaves, "   ")).toBe(leaves);
	});

	it("key 路径大小写不敏感子串 Then 命中", () => {
		expect(filterLeaves(leaves, "release").map(l => l.path)).toEqual(["RELEASE"]);
		expect(filterLeaves(leaves, "SECRET").map(l => l.path)).toEqual(["jwt_secret"]);
	});

	it("非脱敏值命中（大小写不敏感）Then 命中", () => {
		// "R1" 不在路径里，只命中 string 值 "r1"
		expect(filterLeaves(leaves, "R1").map(l => l.path)).toEqual(["RELEASE"]);
		expect(filterLeaves(leaves, "978").map(l => l.path)).toEqual(["port"]);
		// composite 以 JSON 串为源（页面本就明文展示）
		expect(filterLeaves(leaves, "hello").map(l => l.path)).toEqual(["meta"]);
	});

	it("masked 叶值不作搜索源 Then ****** 不命中、key 仍可搜", () => {
		expect(filterLeaves(leaves, "******")).toEqual([]);
		expect(filterLeaves(leaves, "jwt_secret").map(l => l.path)).toEqual(["jwt_secret"]);
	});

	it("dSN 叶按打码后形态匹配：明文凭据段不可搜、host 可搜", () => {
		expect(filterLeaves(leaves, "user:pass")).toEqual([]);
		expect(filterLeaves(leaves, "dbhost").map(l => l.path)).toEqual(["default"]);
	});
});

describe("搜索与只看已修改（T10）", () => {
	it("输入 release（小写）Then vars 徽标 (1)、命中行子串高亮（保原大小写）、选中段零命中自动落到命中段", async () => {
		renderView();
		await waitFor(() => expect(screen.getByText("⚠ server")).toBeTruthy());
		fireEvent.change(screen.getByPlaceholderText(zhCN.config.searchPlaceholder), { target: { value: "release" } });
		// 左目录命中数徽标；默认段 server 零命中自动切到 vars（右侧只渲染命中项）
		expect(screen.getByText("vars (1)")).toBeTruthy();
		expect(screen.queryByText("⚠ server (1)")).toBeNull();
		expect(screen.getByText("⚠ server (0)")).toBeTruthy();
		const row = screen.getByTestId("config-leaf-RELEASE");
		expect(row.querySelector("mark")?.textContent).toBe("RELEASE");
		expect(screen.queryByTestId("config-leaf-port")).toBeNull();
	});

	it("值命中：输入 978 Then server.port 行保留（非脱敏值作源）", async () => {
		renderView();
		await waitFor(() => expect(screen.getByText("⚠ server")).toBeTruthy());
		fireEvent.change(screen.getByPlaceholderText(zhCN.config.searchPlaceholder), { target: { value: "978" } });
		expect(screen.getByTestId("config-leaf-port")).toBeTruthy();
		expect(screen.queryByTestId("config-leaf-RELEASE")).toBeNull();
	});

	it("无任何命中 Then noMatch 空态 + 清除按钮恢复全量", async () => {
		renderView();
		await waitFor(() => expect(screen.getByText("⚠ server")).toBeTruthy());
		fireEvent.change(screen.getByPlaceholderText(zhCN.config.searchPlaceholder), { target: { value: "zzz" } });
		expect(screen.getByText(zhCN.config.noMatch)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: zhCN.config.clearSearch }));
		expect((screen.getByPlaceholderText(zhCN.config.searchPlaceholder) as HTMLInputElement).value).toBe("");
		expect(screen.getByTestId("config-leaf-port")).toBeTruthy();
		expect(screen.queryByText(zhCN.config.noMatch)).toBeNull();
	});

	it("「只看已修改」开关 Then 渲染可切换；无编辑态时恒空，开启即空态、关闭恢复", async () => {
		// F2（T10 移交钉）：getDirtyPaths 新签名——edits 跨段聚合为 段→路径集 Map
		expect(getDirtyPaths({ vars: { RELEASE: "r2" }, auth: { token_ttl: "4h" }, empty: {} })).toEqual(new Map([
			["vars", new Set(["RELEASE"])],
			["auth", new Set(["token_ttl"])],
		]));
		expect(getDirtyPaths({}).size).toBe(0);
		renderView();
		await waitFor(() => expect(screen.getByText("⚠ server")).toBeTruthy());
		const box = screen.getByRole("checkbox", { name: zhCN.config.onlyModified });
		fireEvent.click(box);
		expect(screen.getByText(zhCN.config.noMatch)).toBeTruthy();
		fireEvent.click(box);
		expect(screen.getByTestId("config-leaf-port")).toBeTruthy();
		expect(screen.queryByText(zhCN.config.noMatch)).toBeNull();
	});
});
