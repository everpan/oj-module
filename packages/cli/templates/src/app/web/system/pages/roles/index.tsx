import type { TreeDataNode } from "antd";
import type { SystemPermissionsGetData, SystemRolesGetData, SystemUsersGetData } from "../../__client";

import { DeleteOutlined, EditOutlined, EllipsisOutlined, PlusOutlined, SearchOutlined, TagOutlined, UserOutlined } from "@ant-design/icons";
import { useUserStore } from "@oj-module/runtime";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Dropdown, Empty, Form, Input, Modal, Popconfirm, Select, Space, Table, Tabs, Tag, Tooltip, Tree, Typography } from "antd";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { systemDepartmentsGet, systemPermissionsGet, systemRolesBindingsPut, systemRolesDelete, systemRolesGet, systemRolesPost, systemUsersGet, systemUsersRolesPut } from "../../__client";
import { buildTreeData } from "../departments/tree";
import { explainError, isForbidden } from "../errors";
import { ForbiddenPanel } from "../forbidden";
import PermissionPicker from "./permission-picker";
import { roleLabel } from "./role-label";
import { visibleRoles } from "./visible-roles";
import "./roles-styles.css";

type RoleRow = SystemRolesGetData[number];
type PermRow = SystemPermissionsGetData[number];
type UserRow = SystemUsersGetData[number];

/**
 * 角色/权限（布局参考企微帮助中心 17417「标签管理」，界面文案统一用「角色」）：
 * 读面对 admin/superadmin 开放；角色定义写操作（新建 custom.<slug>、整集改绑、删无占用角色）
 * 仅 superadmin 展示并提交——后端 createRole/updateBindings/deleteRole 内部均 assertSuperAdmin()，
 * 且服务端仍保留 builtin 硬拒、持有者占用禁删 409 与审计。权限点 tab 本身来自契约声明，保持只读。
 * 角色 ↔ 成员绑定（添加/移除）由租户管理员 admin 与 superadmin 维护，走既有
 * PUT /system/users/roles?uid= 整集替换单用户角色，不改变后端契约或判权链。
 * 「可使用人 / 可使用人权限」按口径仅做 UI 呈现，不新增后端字段。
 */
export default function RolesPage() {
	const { t } = useTranslation();
	const { message } = App.useApp();
	const queryClient = useQueryClient();
	const myRoles = useUserStore(s => s.roles);
	const isSuper = myRoles.includes("superadmin");
	// 租户管理员与平台超级管理员均可维护「角色 ↔ 成员」绑定（与后端 assertSystemAdmin / assertMembershipAllowed 一致）
	const canManageMembership = isSuper || myRoles.includes("admin");

	const rolesQuery = useQuery({ queryKey: ["system", "roles"], queryFn: systemRolesGet });
	const permsQuery = useQuery({ queryKey: ["system", "permissions"], queryFn: systemPermissionsGet });
	// 持有者成员名单：与用户管理页共用缓存，按 roles 反查角色成员
	const usersQuery = useQuery({ queryKey: ["system", "users"], queryFn: systemUsersGet });
	// 组织架构树：与部门页/用户页共用缓存
	const deptQuery = useQuery({ queryKey: ["system", "departments"], queryFn: systemDepartmentsGet });
	const rows = useMemo(() => visibleRoles(rolesQuery.data ?? []), [rolesQuery.data]);

	const [keyword, setKeyword] = useState("");
	const [selectedName, setSelectedName] = useState<string | null>(null);
	const [createOpen, setCreateOpen] = useState(false);
	const [createForm] = Form.useForm<{ name: string, title: string, permissions?: string[] }>();
	const [editTarget, setEditTarget] = useState<RoleRow | null>(null);
	const [editPerms, setEditPerms] = useState<string[]>([]);
	const [addOpen, setAddOpen] = useState(false);
	const [addUids, setAddUids] = useState<number[]>([]);
	const [memberKeyword, setMemberKeyword] = useState("");

	const invalidateRoles = () => queryClient.invalidateQueries({ queryKey: ["system", "roles"] });
	const invalidateUsers = () => queryClient.invalidateQueries({ queryKey: ["system", "users"] });

	const createMut = useMutation({
		mutationFn: (body: { name: string, title: string, permissions?: string[] }) => systemRolesPost(body),
		onSuccess: (res) => {
			message.success(t("system:rolesPage.createOk"));
			setCreateOpen(false);
			createForm.resetFields();
			if (res?.name)
				setSelectedName(res.name);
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
			if (selectedName !== null && rows.find(r => r.name === selectedName)?.name === selectedName)
				setSelectedName(null);
			invalidateRoles();
		},
		onError: e => message.error(explainError(e, t)),
	});
	const removeMemberMut = useMutation({
		// 整集替换单用户角色：从该用户原有角色里剔除当前角色，其余角色原样保留
		mutationFn: (input: { uid: number, roles: string[] }) => systemUsersRolesPut({ query: { uid: input.uid }, body: { roles: input.roles } }),
		onSuccess: () => {
			message.success(t("system:rolesPage.roleMemberRemoveOk"));
			invalidateUsers();
			invalidateRoles();
		},
		onError: e => message.error(explainError(e, t)),
	});
	const addMembersMut = useMutation({
		mutationFn: async (input: { role: string, users: UserRow[] }) => {
			for (const u of input.users)
				await systemUsersRolesPut({ query: { uid: u.id }, body: { roles: [...new Set([...u.roles, input.role])] } });
		},
		onSuccess: () => {
			message.success(t("system:rolesPage.roleMemberAddOk"));
			setAddOpen(false);
			setAddUids([]);
			invalidateUsers();
			invalidateRoles();
		},
		onError: e => message.error(explainError(e, t)),
	});

	const filteredRows = useMemo(() => {
		const q = keyword.trim().toLowerCase();
		if (!q)
			return rows;
		return rows.filter(r => roleLabel(r, t).toLowerCase().includes(q) || r.name.toLowerCase().includes(q));
	}, [rows, keyword, t]);

	const selected: RoleRow | null = useMemo(() => {
		const exact = rows.find(r => r.name === selectedName);
		if (exact)
			return exact;
		return filteredRows[0] ?? rows[0] ?? null;
	}, [rows, selectedName, filteredRows]);

	const members: UserRow[] = useMemo(
		() => (selected ? (usersQuery.data ?? []).filter(u => u.roles.includes(selected.name)) : []),
		[usersQuery.data, selected],
	);
	// 可添加成员：尚未持有该角色，且非 superadmin 操作员不可修改/授予 superadmin（与后端守卫一致）
	const availableUsers: UserRow[] = useMemo(() => {
		if (!selected || !canManageMembership)
			return [];
		if (selected.name === "superadmin" && !isSuper)
			return [];
		return (usersQuery.data ?? []).filter(u => !u.roles.includes(selected.name) && (isSuper || !u.roles.includes("superadmin")));
	}, [usersQuery.data, selected, canManageMembership, isSuper]);

	// 组织架构树状勾选：部门节点仅作分组不可勾选，成员叶节点按主部门挂载（无部门归「未分配部门」）。
	// 搜索时改为「搜索结果」单组，避免在大组织里逐层展开找人；Tree 设 height + virtual 支撑大名单。
	const memberTreeData = useMemo(() => {
		const userNode = (u: UserRow) => ({
			key: `u:${u.id}`,
			title: `${u.display_name || u.username} (${u.username})`,
			isLeaf: true,
		});
		const q = memberKeyword.trim().toLowerCase();
		if (q) {
			const hits = availableUsers.filter(u => `${u.display_name ?? ""} ${u.username}`.toLowerCase().includes(q));
			return hits.length
				? [{ key: "__search__", title: t("system:rolesPage.roleMemberSearchResult"), checkable: false, selectable: false, children: hits.map(userNode) }]
				: [];
		}
		const deptRows = deptQuery.data ?? [];
		const deptIds = new Set(deptRows.map(d => d.id));
		const byDept = new Map<number, UserRow[]>();
		const unassigned: UserRow[] = [];
		for (const u of availableUsers) {
			const main = u.departments.find(d => d.isMain)?.id ?? u.departments[0]?.id;
			if (main != null && deptIds.has(main))
				(byDept.get(main) ?? byDept.set(main, []).get(main)!).push(u);
			else
				unassigned.push(u);
		}
		const attach = (node: TreeDataNode): TreeDataNode => {
			const id = Number(node.key);
			const children = [
				...(node.children ?? []).map(attach),
				...(byDept.get(id) ?? []).map(userNode),
			];
			return { ...node, checkable: false, selectable: false, children };
		};
		// 裁剪掉没有任何可添加成员的部门分支，避免空部门把树撑长；成员叶节点直接保留
		const prune = (node: TreeDataNode): TreeDataNode | null => {
			if (node.isLeaf || String(node.key).startsWith("u:"))
				return node;
			const children = (node.children ?? []).map(prune).filter((n): n is TreeDataNode => n !== null);
			return children.length ? { ...node, children } : null;
		};
		const roots = buildTreeData(deptRows, d => d.name ?? `#${d.id}`)
			.map(attach)
			.map(prune)
			.filter((n): n is TreeDataNode => n !== null);
		if (unassigned.length)
			roots.push({ key: "__unassigned__", title: t("system:rolesPage.roleMemberUnassigned"), checkable: false, selectable: false, children: unassigned.map(userNode) });
		return roots;
	}, [availableUsers, deptQuery.data, memberKeyword, t]);

	if ((rolesQuery.error && isForbidden(rolesQuery.error)) || (permsQuery.error && isForbidden(permsQuery.error)) || (usersQuery.error && isForbidden(usersQuery.error)) || (deptQuery.error && isForbidden(deptQuery.error)))
		return <ForbiddenPanel t={t} error={rolesQuery.error ?? permsQuery.error ?? usersQuery.error ?? deptQuery.error} />;

	const openEditBindings = (row: RoleRow) => {
		setEditPerms([...row.permissions]);
		setEditTarget(row);
	};

	const openAddMembers = () => {
		setAddUids([]);
		setMemberKeyword("");
		setAddOpen(true);
	};

	const closeAddMembers = () => {
		setAddOpen(false);
		setMemberKeyword("");
	};

	const rowMenu = (row: RoleRow) => {
		if (!isSuper || row.builtin)
			return null;
		return (
			<Dropdown
				trigger={["click"]}
				menu={{
					items: [
						{ key: "edit", icon: <EditOutlined />, label: t("system:rolesPage.editBindings"), onClick: () => openEditBindings(row) },
						{ type: "divider" },
						{ key: "delete", icon: <DeleteOutlined />, danger: true, disabled: row.holders > 0, label: t("system:common.delete"), onClick: () => delMut.mutate(row.name) },
						{ type: "divider" },
						{ key: "id", disabled: true, label: `${t("system:rolesPage.tagId")}: ${row.name}` },
					],
				}}
			>
				<Button className="tag-list-row-more" type="text" size="small" icon={<EllipsisOutlined />} onClick={e => e.stopPropagation()} />
			</Dropdown>
		);
	};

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
							<Space direction="vertical" style={{ width: "100%" }}>
								<Alert type="info" showIcon message={t("system:rolesPage.tagLimitHint")} />
								<div className="tag-manage-body">
									{/* 左栏：搜索角色 + 加号 + 我的角色（对齐企微图1/4） */}
									<div className="tag-list-panel">
										<div className="tag-list-toolbar">
											<Input
												allowClear
												prefix={<SearchOutlined />}
												placeholder={t("system:rolesPage.tagSearchPlaceholder")}
												value={keyword}
												onChange={e => setKeyword(e.target.value)}
											/>
											{isSuper
												? (
													<Button icon={<PlusOutlined />} onClick={() => setCreateOpen(true)} aria-label={t("system:rolesPage.tagAdd")} />
												)
												: null}
										</div>
										<div className="tag-list-caption">{t("system:rolesPage.tagMyTags")}</div>
										<div className="tag-list-scroll">
											{filteredRows.length === 0
												? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("system:rolesPage.noSearchResult")} />
												: filteredRows.map(r => (
													<div
														key={r.name}
														className={`tag-list-row${selected?.name === r.name ? " tag-list-row-selected" : ""}`}
														onClick={() => setSelectedName(r.name)}
													>
														<TagOutlined />
														<span className="tag-list-row-name">{roleLabel(r, t)}</span>
														{r.builtin ? <Tag>{t("system:rolesPage.builtin")}</Tag> : null}
														{r.deprecated ? <Tag color="default">{t("system:rolesPage.deprecated")}</Tag> : null}
														{rowMenu(r)}
													</div>
												))}
										</div>
									</div>

									{/* 右栏：角色详情（对齐企微图2/3） */}
									<div className="tag-detail-panel">
										<div className="tag-detail-header">
											<div className="tag-detail-title">
												<span className="tag-detail-badge"><TagOutlined /></span>
												<Typography.Text strong>{selected ? roleLabel(selected, t) : "-"}</Typography.Text>
											</div>
											<Space className="tag-detail-actions">
												{isSuper && selected && !selected.builtin
													? (
														<>
															<Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEditBindings(selected)}>
																{t("system:rolesPage.editBindings")}
															</Button>
															<Popconfirm title={t("system:rolesPage.deleteConfirm")} disabled={selected.holders > 0} onConfirm={() => delMut.mutate(selected.name)}>
																<Tooltip title={selected.holders > 0 ? t("system:rolesPage.holdersBlockDelete", { count: selected.holders }) : undefined}>
																	<span>
																		<Button type="link" size="small" danger icon={<DeleteOutlined />} disabled={selected.holders > 0}>
																			{t("system:common.delete")}
																		</Button>
																	</span>
																</Tooltip>
															</Popconfirm>
														</>
													)
													: null}
												<Button type="link" size="small" onClick={() => setSelectedName(null)}>
													«
													{" "}
													{t("system:rolesPage.tagBack")}
												</Button>
											</Space>
										</div>

										<div className="tag-detail-content">
											{selected
												? (
													<>
														<div className="tag-meta-grid">
															<div>
																<span className="tag-meta-label">{t("system:rolesPage.tagIncludeMembers")}</span>
																{members.length}
																{t("system:rolesPage.tagMembersUnit")}
															</div>
															<div>
																<span className="tag-meta-label">{t("system:rolesPage.tagIncludeDepartments")}</span>
																0
																{t("system:rolesPage.tagDepartmentsUnit")}
															</div>
															<div>
																<span className="tag-meta-label">{t("system:rolesPage.tagId")}</span>
																{selected.name}
															</div>
														</div>

														<Space className="tag-scope-box" wrap>
															<span className="tag-meta-label">{t("system:rolesPage.tagScope")}</span>
															<Select
																style={{ width: 180 }}
																value="all"
																disabled
																options={[{ label: t("system:rolesPage.tagScopeAll"), value: "all" }]}
															/>
															<span className="tag-meta-label">{t("system:rolesPage.tagScopePerm")}</span>
															<Select
																style={{ width: 180 }}
																value={isSuper ? "edit" : "use"}
																disabled
																options={[
																	{ label: t("system:rolesPage.tagPermUse"), value: "use", title: t("system:rolesPage.tagPermUseHint") },
																	{ label: t("system:rolesPage.tagPermEdit"), value: "edit", title: t("system:rolesPage.tagPermEditHint") },
																]}
															/>
														</Space>

														<div style={{ marginTop: 16 }}>
															{canManageMembership && selected
																? (
																	<Space style={{ marginBottom: 8 }}>
																		<Button type="primary" size="small" onClick={openAddMembers}>
																			{t("system:rolesPage.tagAddMembers")}
																		</Button>
																	</Space>
																)
																: null}
															{members.length === 0
																? (
																	<div className="tag-empty">
																		<UserOutlined className="tag-empty-icon" />
																		<span>{t("system:rolesPage.tagEmpty")}</span>
																	</div>
																)
																: (
																	<Table<UserRow>
																		rowKey="id"
																		size="small"
																		dataSource={members}
																		pagination={{ hideOnSinglePage: true, pageSize: 20 }}
																		columns={[
																			{ title: t("system:users.columns.displayName"), dataIndex: "display_name" },
																			{ title: t("system:users.columns.username"), dataIndex: "username" },
																			...(canManageMembership
																				? [{
																					title: t("system:rolesPage.actions"),
																					key: "actions",
																					render: (_: unknown, row: UserRow) => (
																						<Popconfirm
																							title={t("system:rolesPage.roleMemberRemoveConfirm")}
																							onConfirm={() => removeMemberMut.mutate({ uid: row.id, roles: row.roles.filter(r => r !== selected?.name) })}
																						>
																							<Button type="link" size="small" danger disabled={isSuper ? false : row.roles.includes("superadmin")}>
																								{t("system:rolesPage.tagRemove")}
																							</Button>
																						</Popconfirm>
																					),
																				}]
																				: []),
																		]}
																	/>
																)}
														</div>
													</>
												)
												: (
													<div className="tag-empty">
														<TagOutlined className="tag-empty-icon" />
														<span>{t("system:rolesPage.tagEmpty")}</span>
													</div>
												)}
										</div>
									</div>
								</div>
							</Space>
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
				title={t("system:rolesPage.tagCreateTitle")}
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
					<Form.Item name="title" label={t("system:rolesPage.columns.title")} rules={[{ required: true, whitespace: true }, { max: 64 }]}>
						<Input placeholder={t("system:rolesPage.roleTitlePlaceholder")} maxLength={64} />
					</Form.Item>
					<Form.Item name="permissions" label={t("system:rolesPage.permissions")}>
						<PermissionPicker perms={permsQuery.data ?? []} />
					</Form.Item>
					<Space direction="vertical" style={{ width: "100%" }}>
						<span className="tag-meta-label">
							{t("system:rolesPage.tagScope")}
							：
							{t("system:rolesPage.tagScopeAll")}
						</span>
						<span className="tag-meta-label">
							{t("system:rolesPage.tagScopePerm")}
							：
							{t("system:rolesPage.tagPermUse")}
							（
							{t("system:rolesPage.tagPermUseHint")}
							）
						</span>
					</Space>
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

			<Modal
				title={`${t("system:rolesPage.roleMemberAddTitle")}: ${selected ? roleLabel(selected, t) : ""}`}
				open={addOpen}
				destroyOnHidden
				width={520}
				onCancel={closeAddMembers}
				confirmLoading={addMembersMut.isPending}
				okText={t("system:rolesPage.roleMemberAddSubmit")}
				okButtonProps={{ disabled: addUids.length === 0 }}
				onOk={() => selected && addMembersMut.mutate({ role: selected.name, users: availableUsers.filter(u => addUids.includes(u.id)) })}
			>
				<Space direction="vertical" style={{ width: "100%" }}>
					<Input
						allowClear
						prefix={<SearchOutlined />}
						placeholder={t("system:rolesPage.roleMemberSearchPlaceholder")}
						value={memberKeyword}
						onChange={e => setMemberKeyword(e.target.value)}
					/>
					<Typography.Text type="secondary">{t("system:rolesPage.roleMemberAddHint")}</Typography.Text>
					{availableUsers.length === 0
						? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("system:rolesPage.roleMemberNoneAvailable")} />
						: memberTreeData.length === 0
							? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("system:rolesPage.noSearchResult")} />
							: (
								<div className="role-member-tree-wrap">
									<Tree
										key={memberKeyword ? "member-search" : "member-org"}
										checkable
										checkStrictly
										selectable={false}
										blockNode
										height={320}
										virtual
										defaultExpandAll={memberKeyword.length > 0 || (deptQuery.data?.length ?? 0) <= 20}
										treeData={memberTreeData}
										checkedKeys={addUids.map(id => `u:${id}`)}
										onCheck={(checked) => {
											const keys = Array.isArray(checked) ? checked : checked.checked;
											setAddUids(keys.map(String).filter(k => k.startsWith("u:")).map(k => Number(k.slice(2))));
										}}
									/>
								</div>
							)}
					<Typography.Text type="secondary">{t("system:rolesPage.roleMemberSelected", { count: addUids.length })}</Typography.Text>
				</Space>
			</Modal>
		</>
	);
}
