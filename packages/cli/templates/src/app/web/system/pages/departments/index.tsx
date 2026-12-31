import type { SystemDepartmentsGetData, SystemDepartmentsMembersGetData } from "../../__client";

import { FolderOutlined, MoreOutlined, PlusOutlined, SearchOutlined, UserOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	App,
	Button,
	Dropdown,
	Empty,
	Form,
	Input,
	Modal,
	Popconfirm,
	Select,
	Space,
	Table,
	Tag,
	Tree,
	TreeSelect,
	Typography,
} from "antd";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
	systemDepartmentsDelete,
	systemDepartmentsDetachPost,
	systemDepartmentsGet,
	systemDepartmentsMembersDelete,
	systemDepartmentsMembersGet,
	systemDepartmentsMembersPost,
	systemDepartmentsMembersPut,
	systemDepartmentsMovePut,
	systemDepartmentsPost,
	systemDepartmentsPut,
	systemDepartmentsReorderPut,
	systemUsersGet,
} from "../../__client";
import { explainError, isForbidden } from "../errors";
import { ForbiddenPanel } from "../forbidden";
import { WecomSyncBar } from "./sync-bar";
import { buildTreeData, subtreeIds } from "./tree";
import "./departments-styles.css";

type DeptRow = SystemDepartmentsGetData[number];
type MemberRow = SystemDepartmentsMembersGetData[number];

const TREE_WIDTH = 280;

/** 归属权 → 人话标签（local = 本站可改；其余 = 适配器管辖，改前须「转为本地维护」） */
function originTag(origin: string, t: (k: string, opts?: { defaultValue?: string }) => string): React.ReactNode {
	if (origin === "local")
		return <Tag>{t("system:departments.origin.local")}</Tag>;
	return <Tag color="blue">{t(`system:departments.origin.${origin}`, { defaultValue: origin })}</Tag>;
}

/** 部门管理页：对齐企微「通讯录 → 组织架构」的树 + 详情两栏布局（帮助中心 17413）。 */
export default function DepartmentsPage() {
	const { t } = useTranslation();
	const { message } = App.useApp();
	const queryClient = useQueryClient();

	const [selectedId, setSelectedId] = useState<number | null>(null);
	const [keyword, setKeyword] = useState("");
	const [editOpen, setEditOpen] = useState(false);
	const [editing, setEditing] = useState<DeptRow | null>(null);
	const [form] = Form.useForm<{ name: string, nameEn?: string, parentId?: number | null, orderNo?: number }>();
	const [leaderOpen, setLeaderOpen] = useState(false);
	const [leaderUid, setLeaderUid] = useState<number | null>(null);
	const [addUid, setAddUid] = useState<number | null>(null);

	const deptsQuery = useQuery({ queryKey: ["system", "departments"], queryFn: systemDepartmentsGet });
	const usersQuery = useQuery({ queryKey: ["system", "users"], queryFn: systemUsersGet });
	const rows = useMemo(() => deptsQuery.data ?? [], [deptsQuery.data]);
	const users = useMemo(() => usersQuery.data ?? [], [usersQuery.data]);
	const userById = useMemo(() => new Map(users.map(u => [u.id, u])), [users]);
	const selected = useMemo(() => rows.find(d => d.id === selectedId) ?? rows[0] ?? null, [rows, selectedId]);

	const membersQuery = useQuery({
		queryKey: ["system", "departments", "members", selected?.id],
		queryFn: () => systemDepartmentsMembersGet({ id: selected!.id }),
		enabled: selected !== null,
	});
	const members = useMemo(() => membersQuery.data ?? [], [membersQuery.data]);
	const visibleMembers = useMemo(() => {
		const k = keyword.trim().toLowerCase();
		if (!k)
			return members;
		return members.filter(m => `${m.displayName ?? ""} ${m.username}`.toLowerCase().includes(k));
	}, [members, keyword]);

	const invalidateAll = () => {
		queryClient.invalidateQueries({ queryKey: ["system", "departments"] });
		queryClient.invalidateQueries({ queryKey: ["system", "departments", "members"] });
	};
	const onError = (e: unknown) => message.error(explainError(e, t));

	const createMut = useMutation({
		mutationFn: (input: { name: string, nameEn?: string | null, parentId?: number | null, orderNo?: number }) => systemDepartmentsPost(input),
		onSuccess: (res) => {
			message.success(t("system:common.saved"));
			setEditOpen(false);
			form.resetFields();
			setSelectedId(res.id);
			invalidateAll();
		},
		onError,
	});

	const updateMut = useMutation({
		mutationFn: (input: { id: number, body: { name?: string, nameEn?: string | null, orderNo?: number } }) => systemDepartmentsPut({ query: { id: input.id }, body: input.body }),
		onSuccess: () => {
			message.success(t("system:common.saved"));
			setEditOpen(false);
			invalidateAll();
		},
		onError,
	});

	const moveMut = useMutation({
		mutationFn: (input: { id: number, parentId: number | null }) => systemDepartmentsMovePut({ query: { id: input.id }, body: { parentId: input.parentId } }),
		onSuccess: invalidateAll,
		onError,
	});

	const reorderMut = useMutation({
		mutationFn: (input: { id: number, direction: "up" | "down" }) => systemDepartmentsReorderPut({ query: { id: input.id }, body: { direction: input.direction } }),
		onSuccess: invalidateAll,
		onError,
	});

	const deleteMut = useMutation({
		mutationFn: (id: number) => systemDepartmentsDelete({ id }),
		onSuccess: () => {
			setSelectedId(null);
			invalidateAll();
		},
		onError,
	});

	const detachMut = useMutation({
		mutationFn: (id: number) => systemDepartmentsDetachPost({ id }),
		onSuccess: () => {
			message.success(t("system:common.saved"));
			invalidateAll();
		},
		onError,
	});

	const addMemberMut = useMutation({
		mutationFn: (input: { id: number, userId: number }) => systemDepartmentsMembersPost({ query: { id: input.id }, body: { userId: input.userId } }),
		onSuccess: () => {
			setAddUid(null);
			invalidateAll();
		},
		onError,
	});

	const updateMemberMut = useMutation({
		mutationFn: (input: { id: number, userId: number, body: { isLeader?: boolean, isMain?: boolean } }) => systemDepartmentsMembersPut({ query: { id: input.id, userId: input.userId }, body: input.body }),
		onSuccess: invalidateAll,
		onError,
	});

	const removeMemberMut = useMutation({
		mutationFn: (input: { id: number, userId: number }) => systemDepartmentsMembersDelete({ id: input.id, userId: input.userId }),
		onSuccess: invalidateAll,
		onError,
	});

	const openCreate = (parentId: number | null) => {
		setEditing(null);
		form.resetFields();
		form.setFieldsValue({ parentId });
		setEditOpen(true);
	};

	const openEdit = (d: DeptRow) => {
		setEditing(d);
		form.setFieldsValue({ name: d.name ?? "", nameEn: d.nameEn ?? undefined, parentId: d.parentId, orderNo: d.orderNo });
		setEditOpen(true);
	};

	const siblingIds = useMemo(() => {
		if (!selected)
			return [];
		return rows.filter(d => d.parentId === selected.parentId)
			.sort((a, b) => b.orderNo - a.orderNo || a.id - b.id)
			.map(d => d.id);
	}, [rows, selected]);
	const canUp = selected !== null && siblingIds.indexOf(selected.id) > 0;
	const canDown = selected !== null && siblingIds.includes(selected.id) && siblingIds.indexOf(selected.id) < siblingIds.length - 1;

	const openLeader = () => {
		setLeaderOpen(true);
		setLeaderUid(members.find(m => m.isLeader)?.userId ?? null);
	};

	/** 节点行末「⋮」菜单：与企微图2/4/5 一致的操作集合 */
	const nodeMenu = (d: DeptRow) => {
		const editable = d.origin === "local";
		const siblings = rows.filter(r => r.parentId === d.parentId).sort((a, b) => b.orderNo - a.orderNo || a.id - b.id);
		const idx = siblings.findIndex(r => r.id === d.id);
		const items = [
			{ key: "addChild", label: t("system:departments.addChild"), disabled: !editable, onClick: () => openCreate(d.id) },
			{ key: "rename", label: t("system:departments.rename"), disabled: !editable, onClick: () => openEdit(d) },
			{ key: "setLeader", label: t("system:departments.setLeader"), onClick: () => openLeader() },
			...(editable
				? [
					{ type: "divider" as const },
					{ key: "delete", label: t("system:common.delete"), danger: true, onClick: () => deleteMut.mutate(d.id) },
					{ key: "up", label: t("system:departments.moveUp"), disabled: idx <= 0, onClick: () => reorderMut.mutate({ id: d.id, direction: "up" as const }) },
					{ key: "down", label: t("system:departments.moveDown"), disabled: idx < 0 || idx >= siblings.length - 1, onClick: () => reorderMut.mutate({ id: d.id, direction: "down" as const }) },
				]
				: [
					{ type: "divider" as const },
					{ key: "detach", label: t("system:departments.detach"), onClick: () => detachMut.mutate(d.id) },
				]),
			{ type: "divider" as const },
			{ key: "deptId", label: `${t("system:departments.deptId")}: ${d.id}`, disabled: true },
		];
		return (
			<Dropdown menu={{ items, onClick: ({ domEvent }) => domEvent.stopPropagation() }} trigger={["click"]}>
				<Button
					type="text"
					size="small"
					icon={<MoreOutlined />}
					className="dept-node-more"
					onClick={e => e.stopPropagation()}
				/>
			</Dropdown>
		);
	};

	// 父级选择器：排除自己及其子孙（选了会被后端判环 400，不如不给）
	const parentOptions = useMemo(() => {
		if (!editing)
			return rows.map(d => ({ title: d.name ?? `#${d.id}`, value: d.id }));
		const banned = subtreeIds(rows, [editing.id]);
		return rows.filter(d => !banned.has(d.id)).map(d => ({ title: d.name ?? `#${d.id}`, value: d.id }));
	}, [rows, editing]);

	/** 搜索过滤：命中节点 + 其祖先路径都保留，保证树形层级不丢 */
	const treeData = useMemo(() => {
		const k = keyword.trim().toLowerCase();
		let visible: DeptRow[] = rows;
		if (k) {
			const byId = new Map(rows.map(d => [d.id, d]));
			const keep = new Set<number>();
			for (const d of rows) {
				if (!`${d.name ?? ""} ${d.nameEn ?? ""}`.toLowerCase().includes(k))
					continue;
				let hop: number | null = d.id;
				for (let i = 0; i <= rows.length && hop != null; i++) {
					if (keep.has(hop))
						break;
					keep.add(hop);
					hop = byId.get(hop)?.parentId ?? null;
				}
			}
			visible = rows.filter(d => keep.has(d.id));
		}
		return buildTreeData(visible, d => (
			<div className={`dept-node${selected?.id === d.id ? " dept-node-selected" : ""}`} onClick={() => setSelectedId(d.id)}>
				<FolderOutlined style={{ color: "#5b8ff9", marginRight: 6 }} />
				<Typography.Text strong={selected?.id === d.id}>{d.name ?? t("system:departments.unnamed")}</Typography.Text>
				{originTag(d.origin, t)}
				<Typography.Text type="secondary" style={{ marginLeft: 6 }}>{`${t("system:departments.memberCount")} ${d.memberCount}`}</Typography.Text>
				{!d.syncVisible ? <Tag color="orange">{t("system:departments.hidden")}</Tag> : null}
				{d.deleted ? <Tag color="red">{t("system:departments.removed")}</Tag> : null}
				<span className="dept-node-more-wrap">{nodeMenu(d)}</span>
			</div>
		));
	}, [rows, selected?.id, keyword, t, reorderMut, detachMut, deleteMut]);

	if (deptsQuery.error && isForbidden(deptsQuery.error))
		return <ForbiddenPanel t={t} error={deptsQuery.error} />;

	const memberColumns = [
		{
			title: t("system:departments.memberColumns.user"),
			dataIndex: "username",
			render: (_: unknown, row: MemberRow) => (row.displayName ? `${row.displayName}（${row.username}）` : row.username),
		},
		{
			title: t("system:departments.memberColumns.dept"),
			render: () => selected?.name ?? t("system:departments.unnamed"),
		},
		{
			title: t("system:departments.memberColumns.position"),
			render: (_: unknown, row: MemberRow) => userById.get(row.userId)?.position ?? "-",
		},
		{
			title: t("system:departments.memberColumns.leader"),
			dataIndex: "isLeader",
			render: (isLeader: boolean, row: MemberRow) => (
				<Popconfirm
					title={t("system:departments.memberColumns.leader")}
					onConfirm={() => updateMemberMut.mutate({ id: row.deptId, userId: row.userId, body: { isLeader: !isLeader } })}
				>
					<Tag color={isLeader ? "blue" : undefined} style={{ cursor: "pointer" }}>{isLeader ? t("system:departments.yes") : t("system:departments.no")}</Tag>
				</Popconfirm>
			),
		},
		{
			title: t("system:departments.memberColumns.main"),
			dataIndex: "isMain",
			render: (isMain: boolean, row: MemberRow) => (
				<Popconfirm
					title={t("system:departments.memberColumns.main")}
					onConfirm={() => updateMemberMut.mutate({ id: row.deptId, userId: row.userId, body: { isMain: !isMain } })}
				>
					<Tag color={isMain ? "green" : undefined} style={{ cursor: "pointer" }}>{isMain ? t("system:departments.yes") : t("system:departments.no")}</Tag>
				</Popconfirm>
			),
		},
		{
			title: t("system:departments.memberColumns.actions"),
			key: "actions",
			render: (_: unknown, row: MemberRow) => (
				<Popconfirm
					title={t("system:departments.confirmRemoveMember")}
					onConfirm={() => removeMemberMut.mutate({ id: row.deptId, userId: row.userId })}
				>
					<Button size="small" type="link" danger>{t("system:departments.removeMember")}</Button>
				</Popconfirm>
			),
		},
	];

	/** 设置负责人：单选本部门已有成员（与企微「设置负责人」入口语义一致） */
	const currentLeader = members.find(m => m.isLeader)?.userId ?? null;

	return (
		<div className="dept-manage">
			<WecomSyncBar onFinished={() => queryClient.invalidateQueries({ queryKey: ["system"] })} />
			<div className="dept-manage-body">
				{/* 左栏：搜索 + 加号 + 部门树（对齐企微图1/2/4） */}
				<div className="dept-tree-panel" style={{ width: TREE_WIDTH }}>
					<div className="dept-tree-toolbar">
						<Input
							allowClear
							prefix={<SearchOutlined />}
							placeholder={t("system:departments.searchPlaceholder")}
							value={keyword}
							onChange={e => setKeyword(e.target.value)}
						/>
						<Dropdown
							trigger={["click"]}
							menu={{
								items: [
									{ key: "root", label: t("system:departments.addDropdown"), onClick: () => openCreate(null) },
									{ key: "child", label: t("system:departments.addChild"), disabled: !selected, onClick: () => openCreate(selected!.id) },
								],
							}}
						>
							<Button icon={<PlusOutlined />} />
						</Dropdown>
					</div>
					<div className="dept-tree-scroll">
						{treeData.length
							? (
								<Tree
									blockNode
									defaultExpandAll
									selectedKeys={selected ? [selected.id] : []}
									treeData={treeData}
									onSelect={(keys) => {
										if (keys.length)
											setSelectedId(Number(keys[0]));
									}}
								/>
							)
							: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("system:departments.noSearchResult")} />}
					</div>
				</div>

				{/* 右栏：部门详情 + 成员表（对齐企微图1/2/5） */}
				<div className="dept-detail-panel">
					{selected
						? (
							<>
								<div className="dept-detail-header">
									<Space size={8}>
										<Typography.Title level={4} style={{ margin: 0 }}>{selected.name ?? t("system:departments.unnamed")}</Typography.Title>
										{originTag(selected.origin, t)}
										<Typography.Text type="secondary">{`${selected.memberCount} ${t("system:departments.memberCount")}`}</Typography.Text>
									</Space>
									<Space size={4} wrap className="dept-detail-actions">
										{selected.origin === "local"
											? (
												<>
													<Button type="link" size="small" onClick={() => openEdit(selected)}>{t("system:departments.rename")}</Button>
													<Button type="link" size="small" onClick={() => openCreate(selected.id)}>{t("system:departments.addChild")}</Button>
													<Button type="link" size="small" disabled={!canUp} onClick={() => reorderMut.mutate({ id: selected.id, direction: "up" })}>{t("system:departments.moveUp")}</Button>
													<Button type="link" size="small" disabled={!canDown} onClick={() => reorderMut.mutate({ id: selected.id, direction: "down" })}>{t("system:departments.moveDown")}</Button>
													<Popconfirm title={t("system:departments.confirmDeleteEmpty")} onConfirm={() => deleteMut.mutate(selected.id)}>
														<Button type="link" size="small" danger>{t("system:common.delete")}</Button>
													</Popconfirm>
												</>
											)
											: (
												<Popconfirm title={t("system:departments.detach")} description={t("system:departments.detachHint")} onConfirm={() => detachMut.mutate(selected.id)}>
													<Button type="link" size="small">{t("system:departments.detach")}</Button>
												</Popconfirm>
											)}
										<Button type="link" size="small" onClick={() => openLeader()}>{t("system:departments.setLeader")}</Button>
									</Space>
								</div>

								<div className="dept-detail-content">
									<Space style={{ marginBottom: 12 }} wrap>
										<Select
											style={{ minWidth: 240 }}
											placeholder={t("system:departments.selectUser")}
											value={addUid ?? undefined}
											onChange={setAddUid}
											options={users.map(u => ({ label: u.display_name ? `${u.display_name}（${u.username}）` : u.username, value: u.id }))}
										/>
										<Button
											type="primary"
											disabled={addUid === null}
											loading={addMemberMut.isPending}
											onClick={() => addUid !== null && addMemberMut.mutate({ id: selected.id, userId: addUid })}
										>
											{t("system:departments.addMember")}
										</Button>
									</Space>
									{members.length === 0
										? (
											<div className="dept-empty-members">
												<Empty
													image={<UserOutlined style={{ fontSize: 56, color: "#d9d9d9" }} />}
													description={(
														<Space direction="vertical" size={4}>
															<Typography.Text type="secondary">{t("system:departments.emptyMembers")}</Typography.Text>
															<Typography.Text type="secondary" style={{ fontSize: 12 }}>{t("system:departments.emptyMembersHint")}</Typography.Text>
														</Space>
													)}
												/>
											</div>
										)
										: (
											<Table
												rowKey="userId"
												size="small"
												loading={membersQuery.isLoading}
												dataSource={visibleMembers}
												columns={memberColumns}
												pagination={{ hideOnSinglePage: true }}
											/>
										)}
								</div>
							</>
						)
						: <Empty description={t("system:departments.createHint")} />}
				</div>
			</div>

			<Modal
				title={editing ? t("system:departments.rename") : (form.getFieldValue("parentId") ? t("system:departments.addChild") : t("system:departments.create"))}
				open={editOpen}
				onCancel={() => setEditOpen(false)}
				confirmLoading={createMut.isPending || updateMut.isPending}
				onOk={() => form.submit()}
			>
				<Form
					form={form}
					layout="vertical"
					onFinish={(values) => {
						const parentId = values.parentId ?? null;
						if (!editing) {
							createMut.mutate({ name: values.name, nameEn: values.nameEn ?? null, parentId, orderNo: values.orderNo });
							return;
						}
						if (editing.origin === "local")
							updateMut.mutate({ id: editing.id, body: { name: values.name, nameEn: values.nameEn ?? null, orderNo: values.orderNo } });
						if (parentId !== editing.parentId)
							moveMut.mutate({ id: editing.id, parentId });
					}}
				>
					<Form.Item name="name" label={t("system:departments.columns.name")} rules={[{ required: true }, { max: 64 }]}>
						<Input disabled={editing !== null && editing.origin !== "local"} />
					</Form.Item>
					<Form.Item name="nameEn" label={t("system:departments.columns.nameEn")}>
						<Input disabled={editing !== null && editing.origin !== "local"} />
					</Form.Item>
					<Form.Item name="parentId" label={t("system:departments.columns.parent")}>
						<TreeSelect allowClear treeData={parentOptions} placeholder={t("system:departments.root")} />
					</Form.Item>
				</Form>
				{editing && editing.origin !== "local"
					? (
						<Space>
							<Typography.Text type="secondary">{t("system:departments.readonlyHint")}</Typography.Text>
							<Popconfirm
								title={t("system:departments.confirmDetach")}
								okText={t("system:departments.detach")}
								cancelText={t("system:common.cancel")}
								onConfirm={() => detachMut.mutate(editing.id)}
							>
								<Button size="small" type="link" danger>{t("system:departments.detach")}</Button>
							</Popconfirm>
						</Space>
					)
					: null}
			</Modal>

			<Modal
				title={t("system:departments.setLeader")}
				open={leaderOpen}
				onCancel={() => setLeaderOpen(false)}
				confirmLoading={updateMemberMut.isPending}
				onOk={() => {
					if (!selected)
						return;
					const tasks: Array<Promise<unknown>> = [];
					if (currentLeader != null && currentLeader !== leaderUid)
						tasks.push(systemDepartmentsMembersPut({ query: { id: selected.id, userId: currentLeader }, body: { isLeader: false } }));
					if (leaderUid != null && leaderUid !== currentLeader)
						tasks.push(systemDepartmentsMembersPut({ query: { id: selected.id, userId: leaderUid }, body: { isLeader: true } }));
					Promise.all(tasks).then(() => {
						setLeaderOpen(false);
						invalidateAll();
					}).catch(onError);
				}}
			>
				<Typography.Text type="secondary">{t("system:departments.leaderHint")}</Typography.Text>
				<Select
					style={{ width: "100%", marginTop: 12 }}
					allowClear
					placeholder={t("system:departments.none")}
					value={leaderUid ?? undefined}
					onChange={setLeaderUid}
					options={members.map(m => ({
						label: userById.get(m.userId)?.display_name
							? `${userById.get(m.userId)?.display_name}（${m.username}）`
							: m.username,
						value: m.userId,
					}))}
				/>
			</Modal>
		</div>
	);
}
