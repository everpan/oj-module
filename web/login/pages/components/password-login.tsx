import type { LoginInfo } from "@oj-module/runtime";

import { BasicButton, fetchLogin, fetchUserInfo, getRedirectPath, loginErrorText, useAuthStore } from "@oj-module/runtime";

import {
	Button,
	Form,
	Input,
	message,
	Space,
} from "antd";
import { use, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router";

import { PASSWORD_RULES, USERNAME_RULES } from "../../constants/rules";

import { FormModeContext } from "../form-mode-context";

const FORM_INITIAL_VALUES: LoginInfo = {
	username: "admin",
	password: "123456789admin",
};

/** D3：ldap=true 时表单改走 /auth/ldap-login（AC1-12），隐藏本地专属入口（验证码/注册/找回）。 */
export function PasswordLogin({ ldap = false }: { ldap?: boolean }) {
	const [loading, setLoading] = useState(false);
	const [passwordLoginForm] = Form.useForm();
	const { t } = useTranslation();
	const [messageLoadingApi, contextLoadingHolder] = message.useMessage();
	const [searchParams] = useSearchParams();
	const navigate = useNavigate();
	const login = useAuthStore(state => state.login);
	const { setFormMode } = use(FormModeContext);

	const handleFinish = async (values: LoginInfo) => {
		setLoading(true);
		messageLoadingApi?.loading(t("authority.loginInProgress"), 0);

		const attempt = ldap
			? fetchLogin({ ...values, method: "ldap" })
			: login(values);
		attempt.then(async () => {
			messageLoadingApi?.destroy();
			// AC1-27：首登须改密——拿到用户信息后 mustChange=true 则切强制改密表单，不放行导航
			const info = await fetchUserInfo().catch(() => null);
			if (info?.mustChange) {
				setFormMode("mustChange");
				return;
			}
			window.$message?.success(t("authority.loginSuccess"));
			navigate(getRedirectPath(searchParams));
		}).catch((e) => {
			// UC-1：fetchLogin 已自管错误（silentError，无全局 toast）——这里映射人话文案
			window.$message?.error(loginErrorText(e));
		}).finally(() => {
			messageLoadingApi?.destroy();
			// Prevent multiple requests from being made by clicking the login button
			setTimeout(() => {
				window.$message?.destroy();
				setLoading(false);
			}, 1000);
		});
	};

	return (
		<>
			{contextLoadingHolder}
			<Space orientation="vertical">
				<h2 className="text-colorText mb-3 text-3xl font-bold leading-9 tracking-tight lg:text-4xl">
					{t("authority.welcomeBack")}
					&nbsp;
					👏
				</h2>
				<p className="lg:text-base text-sm text-colorTextSecondary">
					{t("authority.loginDescription")}
				</p>
			</Space>

			<Form
				name={ldap ? "ldapLoginForm" : "passwordLoginForm"}
				form={passwordLoginForm}
				layout="vertical"
				initialValues={ldap ? undefined : FORM_INITIAL_VALUES}
				onFinish={handleFinish}
			>
				<Form.Item
					label={t("authority.username")}
					name="username"
					rules={USERNAME_RULES(t)}
				>
					<Input placeholder={t("form.username.required")} />
				</Form.Item>

				<Form.Item
					label={t("authority.password")}
					name="password"
					rules={PASSWORD_RULES(t)}
				>
					<Input.Password placeholder={t("form.password.required")} />
				</Form.Item>

				<Form.Item>
					{!ldap && (
						<div className="flex justify-between mb-5 -mt-1 text-sm">
							<BasicButton
								type="link"
								className="p-0"
								onPointerDown={() => {
									setFormMode("codeLogin");
								}}
							>
								{t("authority.codeLogin")}
							</BasicButton>
							<BasicButton
								type="link"
								className="p-0"
								onPointerDown={() => {
									setFormMode("forgotPassword");
								}}
							>
								{t("authority.forgotPassword")}
							</BasicButton>
						</div>
					)}
					<Button block type="primary" htmlType="submit" loading={loading}>
						{t("authority.login")}
					</Button>
				</Form.Item>

				{!ldap && (
					<div className="text-sm text-center">
						{t("authority.noAccountYet")}
						<BasicButton
							type="link"
							className="px-1"
							onPointerDown={() => {
								setFormMode("register");
							}}
						>
							{t("authority.goToRegister")}
						</BasicButton>
					</div>
				)}
			</Form>
		</>
	);
}
