import type { SystemPermissionsGetData, SystemRolesGetData } from "../../__client";

import { useUserStore } from "@oj-module/runtime";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Form, Input, Modal, Popconfirm, Space, Table, Tabs, Tag, Tooltip } from "antd";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { systemPermissionsGet, systemRolesBindingsPut, systemRolesDelete, systemRolesGet, systemRolesPost } from "../../__client";
import { explainError, isForbidden } from "../errors";
import { ForbiddenPanel } from "../forbidden";
import PermissionPicker from "./permission-picker";
import { roleLabel } from "./role-label";
import { visibleRoles } from "./visible-roles";

type RoleRow = SystemRolesGetData[number];
type PermRow = SystemPermissionsGetData[number];

/**
 * 角色/权限：读面对 admin/superadmin 开放；写操作（新建 custom.<slug> 角色、整集改绑、删无占用角色）
 * 仅 superadmin 展示并提交——后端 createRole/updateBindings/deleteRole 内部均 assertSuperAdmin()，
 * 且服务端仍保留 builtin 硬拒、持有者占用禁删 409 与审计。权限点 tab 本身来自契约声明，保持只读。
 */
export default function RolesPage() {
	const { t } = useTranslation();
	const { message } = App.useApp();
	const queryClient = useQueryClient();
	const myRoles = useUserStore(s => s.roles);
	const isSuper = myRoles.includes("superadmin");

	const rolesQuery = useQuery({ queryKey: ["system", "roles"], queryFn: systemRolesGet });
	const permsQuery = useQuery({ queryKey: ["system", "permissions"], queryFn: systemPermissionsGet });
	const rows = visibleRoles(rolesQuery.data ?? []);

	const [createOpen, setCreateOpen] = useState(false);
	const [createForm] = Form.useForm<{ name: string, title: string, permissions?: string[] }>();
	const [editTarget, setEditTarget] = useState<RoleRow | null>(null);
	const [editPerms, setEditPerms] = useState<string[]>([]);

	const invalidateRoles = () => queryClient.invalidateQueries({ queryKey: ["system", "roles"] });

	const createMut = useMutation({
		mutationFn: (body: { name: string, title: string, permissions?: string[] }) => systemRolesPost(body),
		onSuccess: () => {
			message.success(t("system:rolesPage.createOk"));
			setCreateOpen(false);
			createForm.resetFields();
			invalidateRoles();
		},
		onError: e => message.error(explainError(e, t)),
	});
	const bindMut = useMutation({
		mutationFn: (input: { name: string, permissions: string[] }) => systemRolesBindingsPut({ query: { name: input.name }, body: { permissions: input.permissions } }),
		onSuccess: () => {
			message.success(t("system:common.saved"));
			setEditTarget(null);
			invalidateRoles();
		},
		onError: e => message.error(explainError(e, t)),
	});
	const delMut = useMutation({
		mutationFn: (name: string) => systemRolesDelete({ name }),
		onSuccess: () => {
			message.success(t("system:rolesPage.deleteOk"));
			invalidateRoles();
		},
		onError: e => message.error(explainError(e, t)),
	});

	// 权限点展示名解析：按 code 建索引，渲染时按 title_key 做多语言转换；
	// 与下方「权限点」页 title_key 列同口径（title_key 命中 locale → 译文，否则回退原键值 code）
	// 必须放在提前 return 之前，遵守 Hooks 调用顺序不变的约束
	const permRowMap = useMemo(() => {
		const m = new Map<string, PermRow>();
		for (const p of permsQuery.data ?? [])
			m.set(p.code, p);
		return m;
	}, [permsQuery.data]);

	if ((rolesQuery.error && isForbidden(rolesQuery.error)) || (permsQuery.error && isForbidden(permsQuery.error)))
		return <ForbiddenPanel t={t} error={rolesQuery.error ?? permsQuery.error} />;

	const roleColumns = [
		{
			title: t("system:rolesPage.tabRoles"),
			dataIndex: "name",
			render: (name: string, row: RoleRow) => (
				<Space>
					<span>{name}</span>
					{row.builtin ? <Tag>{t("system:rolesPage.builtin")}</Tag> : null}
					{row.deprecated ? <Tag color="default">{t("system:rolesPage.deprecated")}</Tag> : null}
				</Space>
			),
		},
		{ title: t("system:rolesPage.columns.module"), dataIndex: "module" },
		{
			// R2：solution 角色带 title_key → 按当前语言实时翻译，title（安装期解析文本）兜底；
			// 内置角色（builtin）的 title 是种子里的站点默认语言文本，按角色名再兜一层 locale；
			// custom 角色无 key 原样显示 title（对齐下方权限点 title_key 的渲染先例）。
			// 渲染口径与成员资格页共用 roleLabel（pages/roles/role-label.ts），改一处两处生效。
			title: t("system:rolesPage.columns.title"),
			dataIndex: "title",
			render: (_: string, row: RoleRow) => roleLabel(row, t),
		},
		{ title: t("system:rolesPage.holders"), dataIndex: "holders" },
		{
			title: t("system:rolesPage.permissions"),
			dataIndex: "permissions",
			render: (perms: string[]) => perms.map((p) => {
				// 权限点按 title_key 做多语言展示名解析；未配置 title_key（或当前语言无译文）
				// 时回退原键值 code，与下方「权限点」页 title_key 列同口径
				const perm = permRowMap.get(p);
				return <Tag key={p}>{perm?.title_key ? t(perm.title_key, { defaultValue: p }) : p}</Tag>;
			}),
		},
		...(isSuper
			? [{
				title: t("system:rolesPage.actions"),
				key: "actions",
				render: (_: unknown, row: RoleRow) => row.builtin
					? null
					: (
						<Space>
							<Button
								size="small"
								type="link"
								onClick={() => {
									setEditPerms([...row.permissions]);
									setEditTarget(row);
								}}
							>
								{t("system:rolesPage.editBindings")}
							</Button>
							<Popconfirm title={t("system:rolesPage.deleteConfirm")} onConfirm={() => delMut.mutate(row.name)} disabled={row.holders > 0}>
								<Tooltip title={row.holders > 0 ? t("system:rolesPage.holdersBlockDelete", { count: row.holders }) : undefined}>
									<span>
										<Button size="small" type="link" danger disabled={row.holders > 0}>{t("system:common.delete")}</Button>
									</span>
								</Tooltip>
							</Popconfirm>
						</Space>
					),
			}]
			: []),
	];

	const permColumns = [
		{
			title: t("system:rolesPage.columns.code"),
			dataIndex: "code",
			render: (code: string, row: PermRow) => (row.deprecated ? <Tag color="default">{code}</Tag> : <span>{code}</span>),
		},
		{ title: t("system:rolesPage.columns.module"), dataIndex: "module" },
		{
			// title_key 是跨模块 namespace（如 wiki:perm.*），本模块 locale 不命中回退 code（R6）
			title: t("system:rolesPage.titleKey"),
			dataIndex: "title_key",
			render: (key: string | null, row: PermRow) => (key ? t(key, { defaultValue: row.code }) : row.code),
		},
		{
			title: t("system:rolesPage.deprecated"),
			dataIndex: "deprecated",
			render: (dep: boolean) => (dep ? <Tag color="default">{t("system:rolesPage.deprecated")}</Tag> : null),
		},
	];

	return (
		<>
			<Tabs
				style={{ paddingTop: 16 }}
				items={[
					{
						key: "roles",
						label: t("system:rolesPage.tabRoles"),
						children: (
							<>
								<Alert style={{ marginBottom: 12 }} type="info" showIcon message={isSuper ? t("system:rolesPage.manageHint") : t("system:rolesPage.readonlyHint")} />
								{isSuper
									? (
										<div style={{ marginBottom: 12 }}>
											<Button type="primary" onClick={() => setCreateOpen(true)}>{t("system:rolesPage.createRole")}</Button>
										</div>
									)
									: null}
								<Table rowKey="name" loading={rolesQuery.isLoading} dataSource={rows} columns={roleColumns} pagination={{ hideOnSinglePage: true }} />
							</>
						),
					},
					{
						key: "perms",
						label: t("system:rolesPage.tabPerms"),
						children: (
							<Table rowKey="code" loading={permsQuery.isLoading} dataSource={permsQuery.data ?? []} columns={permColumns} pagination={{ hideOnSinglePage: true }} />
						),
					},
				]}
			/>

			<Modal
				title={t("system:rolesPage.createRole")}
				open={createOpen}
				destroyOnHidden
				onCancel={() => setCreateOpen(false)}
				confirmLoading={createMut.isPending}
				onOk={() => createForm.submit()}
			>
				<Form form={createForm} layout="vertical" initialValues={{ permissions: [] }} onFinish={values => createMut.mutate(values)}>
					<Form.Item
						name="name"
						label={t("system:rolesPage.roleNameLabel")}
						extra={t("system:rolesPage.nameHint")}
						rules={[
							{ required: true },
							{ pattern: /^custom\.[a-z0-9][a-z0-9-]*$/, message: t("system:rolesPage.nameInvalid") },
						]}
					>
						<Input placeholder="custom.example" maxLength={64} />
					</Form.Item>
					<Form.Item name="title" label={t("system:rolesPage.columns.title")} rules={[{ required: true, whitespace: true }]}>
						<Input placeholder={t("system:rolesPage.roleTitlePlaceholder")} maxLength={100} />
					</Form.Item>
					<Form.Item name="permissions" label={t("system:rolesPage.permissions")}>
						<PermissionPicker perms={permsQuery.data ?? []} />
					</Form.Item>
				</Form>
			</Modal>

			<Modal
				title={`${t("system:rolesPage.editBindings")}: ${editTarget ? roleLabel(editTarget, t) : ""}`}
				open={editTarget !== null}
				destroyOnHidden
				onCancel={() => setEditTarget(null)}
				confirmLoading={bindMut.isPending}
				onOk={() => editTarget && bindMut.mutate({ name: editTarget.name, permissions: editPerms })}
			>
				<PermissionPicker perms={permsQuery.data ?? []} value={editPerms} onChange={setEditPerms} />
			</Modal>
		</>
	);
}
