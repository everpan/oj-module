import type { SystemConfigData } from "@oj-module/runtime";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
// BDD：配置管理浏览视图（T9，设计 §4/§4.1/§4.4/§4.5）。
//
// IO 边界只有 fetchSystemConfig / useUserStore（vi.mock 半替 @oj-module/runtime），
// 断言全落「用户看见什么」：分段目录、§4.1 类型映射（全部禁用）、只读门、
// 站点信息折叠区、YAML 空态 / 404 / 403 分流；GET 失败不得叠全局 toast
// （silentError 在 API 层已吞，UI 侧只渲染状态）。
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

// 与 BDD 场景「分段浏览与只读基准」同源：auth.token_ttl / vars.RELEASE / tenant.require_signed_claim=false / jwt_secret=******
const DOC = {
	server: { port: 9781, host: "0.0.0.0" },
	db: {
		default: "postgres://user:pass@dbhost:5432/app",
		archive: "sqlite://db.sqlite",
		// 修复轮2 钉：大写 scheme（RFC 3986 不敏感）+ 密码含未编码 @（双 @）
		legacy: "Postgres://user:pass@dbhost/legacy",
		pound: "postgres://admin:p@ss@dbhost:5432/x",
	},
	vars: { RELEASE: "r1", meta: { notes: "b" } },
	auth: { token_ttl: "2h", jwt_secret: "******" },
	tenant: { require_signed_claim: false },
};
const BASE: SystemConfigData = {
	doc: DOC,
	pending: {},
	generation: 3,
	sha256: "abc123",
	apply_status: "idle",
	workers: [{ worker_index: 0, pid: 101, generation: 3 }],
	leader_status: null,
	dsn_mode: true,
	loaded_at: 1700604800,
};

let roles: string[] = ["superadmin"];

function mockConfig(over: Partial<SystemConfigData> = {}): void {
	vi.mocked(fetchSystemConfig).mockResolvedValue({ ...BASE, ...over });
}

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
	// useUserStore(s => s.roles) 半替：选择器直灌受控角色集
	(useUserStore as unknown as import("vitest").Mock).mockImplementation((sel: (s: { roles: string[] }) => unknown) => sel({ roles }));
	mockConfig();
});

function renderView() {
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	// T14 起 ConfigView 内嵌离开守卫（useBlocker 需 data router 上下文）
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

async function expandSiteInfo() {
	fireEvent.click(screen.getByText(zhCN.config.siteInfo));
	// 用 loaded_at（各 fixture 恒有）等展开完成，不绑 sha256 值
	await waitFor(() => expect(screen.getByText(new Date(1700604800000).toLocaleString())).toBeTruthy());
}

describe("配置管理浏览视图（T9）", () => {
	it("given superadmin + DSN doc When 打开页面 Then 左目录列五段（危险段带 ⚠）、默认渲染第一段、头部 gen/idle 徽标", async () => {
		renderView();
		await waitFor(() => expect(screen.getByText("vars")).toBeTruthy());
		// 段列表 = Object.keys(doc)：无 sections 字段，也不得编造 platform/fs
		expect(screen.getAllByRole("menuitem")).toHaveLength(5);
		for (const s of ["db", "auth", "server", "tenant"])
			expect(screen.getByText(`⚠ ${s}`)).toBeTruthy();
		// 默认选中第一段 server：string→Input、number→InputNumber
		expect(screen.getByDisplayValue("0.0.0.0")).toBeTruthy();
		expect(screen.getByDisplayValue("9781")).toBeTruthy();
		expect(screen.getByText("gen 3")).toBeTruthy();
		expect(screen.getByText("idle")).toBeTruthy();
	});

	it("given 各段 When 切换 Then 按 §4.1 类型映射渲染（superadmin 受控可编辑，T11 反转只读门）", async () => {
		renderView();
		await waitFor(() => expect(screen.getByText("vars")).toBeTruthy());

		fireEvent.click(screen.getByText("vars"));
		expect(screen.getByDisplayValue("r1")).toBeTruthy();
		// composite（object）→ 只读行 + CLI 指引文案
		expect(screen.getByText(zhCN.config.compositeHint)).toBeTruthy();
		expect(screen.getByDisplayValue(JSON.stringify(DOC.vars.meta))).toBeTruthy();

		fireEvent.click(screen.getByText("⚠ auth"));
		expect(screen.getByDisplayValue("2h")).toBeTruthy();
		// masked 叶：type=password 展示原文 ******，不出现真值
		const secret = screen.getByDisplayValue("******") as HTMLInputElement;
		expect(secret.type).toBe("password");

		fireEvent.click(screen.getByText("⚠ tenant"));
		expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
		// superadmin 只读门反转（T11）：输入受控可编辑
		expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(false);

		fireEvent.click(screen.getByText("⚠ db"));
		// 凭据型 DSN 打码（修复轮1，Ruling D）：userinfo → ***，页面不出现明文凭据
		expect(screen.getByDisplayValue("postgres://***@dbhost:5432/app")).toBeTruthy();
		expect(document.body.textContent?.includes("user:pass")).toBe(false);
		// 无 userinfo 的 DSN 原样显示
		expect(screen.getByDisplayValue("sqlite://db.sqlite")).toBeTruthy();
		expect((screen.getByDisplayValue("postgres://***@dbhost:5432/app") as HTMLInputElement).disabled).toBe(false);

		// 修复轮2：scheme 大小写不敏感（RFC 3986）
		expect(screen.getByDisplayValue("Postgres://***@dbhost/legacy")).toBeTruthy();
		// 双 @ 密码：以最后一个 @ 为 userinfo 边界，密码残余不回显
		expect(screen.getByDisplayValue("postgres://***@dbhost:5432/x")).toBeTruthy();
		expect(document.body.textContent?.includes("p@ss")).toBe(false);
	});

	it("given workers/loaded_at 缺位 When superadmin 展开站点信息 Then 不崩溃（缺位兜底）", async () => {
		mockConfig({ workers: undefined, loaded_at: undefined } as Partial<SystemConfigData>);
		renderView();
		await waitFor(() => expect(screen.getByText(zhCN.config.siteInfo)).toBeTruthy());
		fireEvent.click(screen.getByText(zhCN.config.siteInfo));
		await waitFor(() => expect(screen.getByText(zhCN.config.generation)).toBeTruthy());
		expect(screen.queryByText(/1970/)).toBeNull();
	});

	it("given 非 superadmin When 打开 Then 顶部只读 Alert + 输入禁用 + 站点信息折叠区与动作条不渲染", async () => {
		roles = ["admin"];
		renderView();
		await waitFor(() => expect(screen.getByDisplayValue("0.0.0.0")).toBeTruthy());
		expect(screen.getByText(zhCN.config.readonlyNotice)).toBeTruthy();
		expect((screen.getByDisplayValue("0.0.0.0") as HTMLInputElement).disabled).toBe(true);
		expect(screen.queryByText(zhCN.config.siteInfo)).toBeNull();
		expect(screen.queryByRole("button", { name: zhCN.config.saveStage })).toBeNull();
		expect(screen.queryByRole("button", { name: zhCN.config.reload })).toBeNull();
	});

	it("given superadmin When 展开站点信息 Then 显示 generation/sha256/loaded_at(本地时间)/workers/config_path", async () => {
		mockConfig({ config_path: "config.yaml" });
		renderView();
		await waitFor(() => expect(screen.getByText(zhCN.config.siteInfo)).toBeTruthy());
		// 折叠区默认收起
		expect(screen.queryByText("abc123")).toBeNull();
		await expandSiteInfo();
		expect(screen.getByText("gen 3")).toBeTruthy();
		// loaded_at 数值 epoch 秒 → 本地时间字符串（禁 new Date(string)）
		expect(screen.getByText(new Date(1700604800000).toLocaleString())).toBeTruthy();
		expect(screen.getByText("#0 pid 101 · gen 3")).toBeTruthy();
		expect(screen.getByText("config.yaml")).toBeTruthy();
	});

	it("given 首代 sha256 空串 Then 显示占位「—」；无 config_path 则不显示该行", async () => {
		mockConfig({ sha256: "" });
		renderView();
		await waitFor(() => expect(screen.getByText(zhCN.config.siteInfo)).toBeTruthy());
		await expandSiteInfo();
		expect(screen.getByText("—")).toBeTruthy();
		expect(screen.queryByText("config.yaml")).toBeNull();
	});

	it("given dsn_mode=false When 打开 Then 渲染 YAML 人话空态且不触发全局 toast", async () => {
		mockConfig({ dsn_mode: false });
		renderView();
		await waitFor(() => expect(screen.getByText(zhCN.config.yamlModeHint)).toBeTruthy());
		expect(screen.queryByRole("menuitem")).toBeNull();
		expect(document.querySelector(".ant-message-notice")).toBeNull();
	});

	it("given GET 404 When 打开 Then 同 YAML 空态且不触发全局 toast", async () => {
		vi.mocked(fetchSystemConfig).mockRejectedValue({ response: { status: 404 } });
		renderView();
		await waitFor(() => expect(screen.getByText(zhCN.config.yamlModeHint)).toBeTruthy());
		expect(document.querySelector(".ant-message-notice")).toBeNull();
	});

	it("given GET 403 When 打开 Then 错误态透传服务端 msg 且不触发全局 toast", async () => {
		vi.mocked(fetchSystemConfig).mockRejectedValue({ response: { status: 403, json: async () => ({ msg: "需要 superadmin 角色" }) } });
		renderView();
		await waitFor(() => expect(screen.getByText("需要 superadmin 角色")).toBeTruthy());
		expect(document.querySelector(".ant-message-notice")).toBeNull();
	});

	it("§4.3 危险键行内渲染 ⓘ 风险说明（双语 i18n），普通键不渲染", async () => {
		renderView();
		await waitFor(() => expect(screen.getByText("port")).toBeTruthy());
		// 默认 server 段：port / host 均带 ⓘ
		expect(screen.getAllByLabelText(zhCN.config.dangerHintLabel)).toHaveLength(2);

		fireEvent.click(screen.getByText("⚠ auth"));
		await waitFor(() => expect(screen.getByText("token_ttl")).toBeTruthy());
		const authHints = screen.getAllByLabelText(zhCN.config.dangerHintLabel);
		expect(authHints).toHaveLength(1); // jwt_secret 无 ⓘ
		fireEvent.mouseEnter(authHints[0]);
		await waitFor(() => expect(screen.getByText(zhCN.config.dangerHintAuthTokenTtl)).toBeTruthy());

		fireEvent.click(screen.getByText("⚠ tenant"));
		await waitFor(() => expect(screen.getByText("require_signed_claim")).toBeTruthy());
		expect(screen.getAllByLabelText(zhCN.config.dangerHintLabel)).toHaveLength(1);

		fireEvent.click(screen.getByText("vars"));
		await waitFor(() => expect(screen.getByText("RELEASE")).toBeTruthy());
		expect(screen.queryByLabelText(zhCN.config.dangerHintLabel)).toBeNull();
	});

	it("superadmin 动作条渲染于插槽（T11）：idle 且不脏时保存暂存/reload/撤销暂存禁用、回滚启用（矩阵 §4.2）", async () => {
		renderView();
		await waitFor(() => expect(screen.getByText("vars")).toBeTruthy());
		expect(document.getElementById("config-actionbar-slot")).toBeTruthy();
		expect((screen.getByRole("button", { name: zhCN.config.saveStage }) as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole("button", { name: zhCN.config.reload }) as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole("button", { name: zhCN.config.revert }) as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole("button", { name: zhCN.config.rollback }) as HTMLButtonElement).disabled).toBe(false);
	});
});
