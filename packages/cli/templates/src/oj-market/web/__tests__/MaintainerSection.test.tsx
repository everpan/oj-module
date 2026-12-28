import { fireEvent, screen, waitFor } from "@testing-library/react";
// BDD：发布管理「产品维护人」Tab（20261225-1630 方案 B）。
// superadmin 探测可见（403 整 Tab 不渲染）；选人组件取服务端候选而非手填 user_id；
// 加入/摘除走 /api/oj-market/maintainers 生成客户端。
import { App } from "antd";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MaintainerSection } from "../publish/pages/maintainers";
import { InMemoryMarketClient } from "./marketClient.fake";
import { renderWithProviders } from "./render";

const mocks = vi.hoisted(() => ({
	get: vi.fn(),
	post: vi.fn(),
	del: vi.fn(),
	bindKey: vi.fn(),
	unbindKey: vi.fn(),
}));

// antd v6 Select 在 jsdom 下下拉由 portal + pointer 事件驱动；此测试聚焦业务接线，
// 把 Select 降级为原生 <select>，直接验证「选人组件 → POST user_id」链路。
vi.mock("antd", async (importOriginal) => {
	const actual = await importOriginal<typeof import("antd")>();
	return {
		...actual,
		Select: ({ options = [], value, onChange, ...rest }: any) => (
			<select
				data-testid={rest["data-testid"]}
				value={value ?? ""}
				onChange={e => onChange?.(
					rest["data-testid"] === "publish-maintainers-user" || rest["data-testid"] === "publish-maintainers-bind-user"
						? (e.target.value ? Number(e.target.value) : undefined)
						: (e.target.value || undefined),
				)}
			>
				{options.map((o: { label: string, value: string | number }) => <option key={o.value} value={o.value}>{o.label}</option>)}
			</select>
		),
	};
});

vi.mock(import("../__client"), async importOriginal => ({
	...await importOriginal(),
	ojMarketMaintainersGet: mocks.get,
	ojMarketMaintainersPost: mocks.post,
	ojMarketMaintainersDelete: mocks.del,
	ojMarketMaintainersBindKeyPost: mocks.bindKey,
	ojMarketOwnerKeyDelete: mocks.unbindKey,
}));

const CANDIDATES = [
	{ id: 2, username: "alice", display_name: "Alice" },
	{ id: 3, username: "bob", display_name: null },
];

function clientWithReleases() {
	const client = new InMemoryMarketClient();
	client.releases = async () => ({
		list: [{ id: 1, product: "demo-solution", version: "0.1.0", key_id: "test.publisher", sha256: null, size: null, published_at: 0, published_at_source: "upload", yanked: 0 }],
		total: 1,
		page: 1,
		size: 20,
	});
	return client;
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.get.mockImplementation(async (q: { product?: string }) => ({
		list: q.product === "demo-solution" ? [{ user_id: 2, username: "alice", display_name: "Alice", role: "maintainer", added_by: 1, created_at: 1000 }] : [],
		candidates: CANDIDATES,
		keys: q.product === "demo-solution"
			? [{
				key_id: "test.publisher",
				public_key: "a".repeat(64),
				bound_user_id: 2,
				bound_username: "alice",
				bound_display_name: "Alice",
				bound_public_key: "a".repeat(64),
				bound_at: 1000,
			}]
			: [],
	}));
	mocks.post.mockResolvedValue({ ok: true, product: "demo-solution", user_id: 3, idempotent: false });
	mocks.del.mockResolvedValue({ ok: true, product: "demo-solution", user_id: 2 });
	mocks.bindKey.mockResolvedValue({ ok: true, key_id: "test.publisher", user_id: 3, rebound: true });
	mocks.unbindKey.mockResolvedValue({ ok: true, key_id: "test.publisher", unbound: true });
});

describe("maintainerSection：产品维护人清单", () => {
	it("superadmin 探测成功 → 展示选人组件与维护人表格", async () => {
		renderWithProviders(<App><MaintainerSection /></App>, clientWithReleases());
		await waitFor(() => expect(screen.getByTestId("publish-maintainers")).toBeTruthy());
		expect(screen.getByTestId("publish-maintainers-product")).toBeTruthy();
		expect(screen.getByTestId("publish-maintainers-user")).toBeTruthy();
		expect(mocks.get).toHaveBeenCalledWith({});
	});

	it("非 superadmin（探测 403）→ 整区不渲染", async () => {
		mocks.get.mockRejectedValueOnce(new Error("403 forbidden"));
		renderWithProviders(<App><MaintainerSection /></App>, new InMemoryMarketClient());
		await waitFor(() => expect(mocks.get).toHaveBeenCalled());
		expect(screen.queryByTestId("publish-maintainers")).toBeNull();
	});

	it("加入维护人 POST 使用选中的 user_id（非手填）", async () => {
		renderWithProviders(<App><MaintainerSection /></App>, clientWithReleases());
		await waitFor(() => expect(screen.getByTestId("publish-maintainers-product")).toBeTruthy());
		fireEvent.change(screen.getByTestId("publish-maintainers-product"), { target: { value: "demo-solution" } });
		await waitFor(() => expect(mocks.get).toHaveBeenCalledWith({ product: "demo-solution" }));
		fireEvent.change(screen.getByTestId("publish-maintainers-user"), { target: { value: "3" } });
		fireEvent.click(screen.getByTestId("publish-maintainers-add"));
		await waitFor(() => expect(mocks.post).toHaveBeenCalledWith({ product: "demo-solution", user_id: 3 }));
	});

	it("发布 key 代绑/改绑与解绑走 superadmin 接口（离职换人）", async () => {
		renderWithProviders(<App><MaintainerSection /></App>, clientWithReleases());
		await waitFor(() => expect(screen.getByTestId("publish-maintainers-product")).toBeTruthy());
		fireEvent.change(screen.getByTestId("publish-maintainers-product"), { target: { value: "demo-solution" } });
		await waitFor(() => expect(screen.getByText("test.publisher")).toBeTruthy());
		const bindBtn = screen.getByTestId("publish-maintainers-key-bind") as HTMLButtonElement;
		expect(bindBtn.disabled).toBe(true);
		fireEvent.change(screen.getByTestId("publish-maintainers-bind-user"), { target: { value: "3" } });
		expect(bindBtn.disabled).toBe(false);
		fireEvent.click(bindBtn);
		fireEvent.click(await screen.findByRole("button", { name: "确定绑定" }));
		await waitFor(() => expect(mocks.bindKey).toHaveBeenCalledWith({ key_id: "test.publisher", user_id: 3 }));
		fireEvent.click(screen.getByTestId("publish-maintainers-key-unbind"));
		fireEvent.click((await screen.findAllByRole("button", { name: "摘除" })).at(-1)!);
		await waitFor(() => expect(mocks.unbindKey).toHaveBeenCalledWith({ key_id: "test.publisher" }));
	});
});
