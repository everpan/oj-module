import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	fetchChangePassword: vi.fn(),
	logout: vi.fn(),
}));

vi.mock("@oj-module/runtime", () => ({
	fetchChangePassword: mocks.fetchChangePassword,
	useAuthStore: (selector: (s: { logout: () => Promise<void> }) => unknown) => selector({ logout: mocks.logout }),
}));

const { default: ChangePasswordPage } = await import("../../packages/cli/templates/src/app/web/login/pages/change-password");

function renderPage() {
	return render(
		<MemoryRouter initialEntries={["/change-password"]}>
			<Routes>
				<Route path="/change-password" element={<ChangePasswordPage />} />
				<Route path="/login" element={<div>LOGIN_PAGE_REACHED</div>} />
			</Routes>
		</MemoryRouter>,
	);
}

function submitPasswordForm(container: HTMLElement, oldPwd = "oldPass123", newPwd = "newPass456") {
	const inputs = container.querySelectorAll("input[type=\"password\"]");
	fireEvent.change(inputs[0]!, { target: { value: oldPwd } });
	fireEvent.change(inputs[1]!, { target: { value: newPwd } });
	fireEvent.change(inputs[2]!, { target: { value: newPwd } });
	fireEvent.click(container.querySelector("button[type=\"submit\"]")!);
}

describe("强制改密页会话清理（G6-01）", () => {
	beforeEach(() => {
		mocks.fetchChangePassword.mockReset();
		mocks.logout.mockReset();
	});

	afterEach(() => {
		cleanup();
	});

	it("given 改密接口成功 when 提交 then 调用 logout 清空会话并跳转登录页", async () => {
		mocks.fetchChangePassword.mockResolvedValue(undefined);
		mocks.logout.mockResolvedValue(undefined);
		const { container } = renderPage();

		submitPasswordForm(container);

		await waitFor(() => expect(screen.getByText("LOGIN_PAGE_REACHED")).toBeTruthy());
		expect(mocks.fetchChangePassword).toHaveBeenCalledWith({ old_password: "oldPass123", new_password: "newPass456" });
		expect(mocks.logout).toHaveBeenCalledTimes(1);
	});

	it("given 改密成功但后端登出接口报错 when 提交 then 仍跳登录页且不展示登出报错", async () => {
		mocks.fetchChangePassword.mockResolvedValue(undefined);
		mocks.logout.mockRejectedValue(new Error("logout endpoint 403"));
		const { container } = renderPage();

		submitPasswordForm(container);

		await waitFor(() => expect(screen.getByText("LOGIN_PAGE_REACHED")).toBeTruthy());
		expect(mocks.logout).toHaveBeenCalledTimes(1);
		expect(screen.queryByText("logout endpoint 403")).toBeNull();
	});

	it("given 改密接口失败 when 提交 then 不登出不跳转并展示错误", async () => {
		mocks.fetchChangePassword.mockRejectedValue(new Error("原密码错误"));
		const { container } = renderPage();

		submitPasswordForm(container);

		await waitFor(() => expect(screen.getByText("原密码错误")).toBeTruthy());
		expect(mocks.logout).not.toHaveBeenCalled();
		expect(screen.queryByText("LOGIN_PAGE_REACHED")).toBeNull();
	});
});
