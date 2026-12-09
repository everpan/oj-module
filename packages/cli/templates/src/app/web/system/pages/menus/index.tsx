import type { ColumnsType } from "antd/es/table";

import { fetchMenuOverrides, getModules } from "@oj-module/runtime";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, InputNumber, Select, Space, Table, Tag } from "antd";
import { useMemo, useState } from "react";

import { useTranslation } from "react-i18next";

import { systemMenusGet, systemMenusPut, systemRolesGet } from "../../__client";
import { isForbidden } from "../errors";
import { ForbiddenPanel } from "../forbidden";

/**
 * 菜单管理（UC-2，docs/prd/202612091640）：已装模块根菜单的排序 overload 与
 * 角色可见性。数据源 = 运行时已装模块根（getModules）+ 覆盖表（systemMenusGet）；
 * 保存 = 全量 PUT 覆盖表（未安装模块的陈旧覆盖会被顺带清理）。菜单/路由的重建
 * 走 filterRoutesByRoles（菜单同源），保存成功后提示刷新页面。
 */

interface OverrideDraft {
	order?: number | null
	roles?: string[] | null
}

interface MenuRow {
	path: string
	title: string
	titleKey?: string
	declaredOrder?: number
	declaredRoles?: string[]
	ovOrder: number | null
	ovRoles: string[] | null
}

export default function MenusPage() {
	const { t, i18n } = useTranslation();
	const qc = useQueryClient();
	const [drafts, setDrafts] = useState<Record<string, OverrideDraft>>({});

	const overridesQuery = useQuery({ queryKey: ["system", "menus"], queryFn: systemMenusGet });
	const rolesQuery = useQuery({ queryKey: ["system", "roles"], queryFn: () => systemRolesGet() });

	const roleOptions = (rolesQuery.data ?? [])
		.filter(r => !r.deprecated)
		.map(r => ({ label: r.title || r.name, value: r.name }));

	const rows: MenuRow[] = useMemo(() => {
		const overrides = new Map((overridesQuery.data ?? []).map(r => [r.path, r]));
		return getModules()
			.filter(m => m.status === "loaded" || m.status === "active")
			.flatMap(m => m.definition.routes)
			.filter((r): r is typeof r & { path: string } => typeof r.path === "string")
			.map((r) => {
				const ov = overrides.get(r.path);
				const titleKey = typeof r.handle?.title === "string" ? r.handle.title : undefined;
				return {
					path: r.path,
					titleKey,
					title: titleKey ? i18n.t(titleKey) : r.path,
					declaredOrder: r.handle?.order,
					declaredRoles: r.handle?.roles,
					ovOrder: ov?.order ?? null,
					ovRoles: ov?.roles ?? null,
				};
			});
	}, [overridesQuery.data, i18n]);

	const save = useMutation({
		mutationFn: async () => {
			const map: Record<string, OverrideDraft> = {};
			for (const row of rows) {
				const d = drafts[row.path] ?? {};
				const order = "order" in d ? d.order : row.ovOrder;
				const roles = "roles" in d ? d.roles : row.ovRoles;
				// 空条目不入表（= 恢复包声明）；未安装模块的陈旧覆盖顺带清理
				if (order != null || roles != null)
					map[row.path] = { order: order ?? null, roles: roles ?? null };
			}
			await systemMenusPut(map);
		},
		onSuccess: async () => {
			// 运行时重拉覆盖（本会话后续 getRoutes 消费）；菜单重建需刷新页面
			await fetchMenuOverrides();
			qc.invalidateQueries({ queryKey: ["system", "menus"] });
			setDrafts({});
		},
	});

	if (overridesQuery.error && isForbidden(overridesQuery.error))
		return <ForbiddenPanel t={t} error={overridesQuery.error} />;

	const setDraft = (path: string, patch: OverrideDraft) =>
		setDrafts(prev => ({ ...prev, [path]: { ...(prev[path] ?? {}), ...patch } }));

	const columns: ColumnsType<MenuRow> = [
		{
			title: t("system:menusPage.columns.menu"),
			dataIndex: "title",
			render: (_, r) => (
				<Space direction="vertical" size={0}>
					<span>{r.title}</span>
					<span style={{ color: "var(--ant-color-text-tertiary, #999)", fontSize: 12 }}>{r.path}</span>
				</Space>
			),
		},
		{ title: t("system:menusPage.columns.declaredOrder"), dataIndex: "declaredOrder", width: 110 },
		{
			title: t("system:menusPage.columns.overrideOrder"),
			width: 140,
			render: (_, r) => (
				<InputNumber
					value={"order" in (drafts[r.path] ?? {}) ? drafts[r.path]?.order : r.ovOrder}
					onChange={v => setDraft(r.path, { order: v })}
					min={-1000}
					max={1000}
					placeholder={t("system:menusPage.useDeclared")}
				/>
			),
		},
		{
			title: t("system:menusPage.columns.declaredRoles"),
			dataIndex: "declaredRoles",
			width: 180,
			render: (roles?: string[]) => roles?.length ? roles.map((role: string) => <Tag key={role}>{role}</Tag>) : t("system:menusPage.everyone"),
		},
		{
			title: t("system:menusPage.columns.overrideRoles"),
			width: 260,
			render: (_, r) => (
				<Select
					mode="multiple"
					allowClear
					style={{ width: "100%" }}
					loading={rolesQuery.isLoading}
					options={roleOptions}
					value={"roles" in (drafts[r.path] ?? {}) ? drafts[r.path]?.roles : r.ovRoles ?? undefined}
					onChange={v => setDraft(r.path, { roles: v })}
					placeholder={t("system:menusPage.rolesPlaceholder")}
				/>
			),
		},
	];

	return (
		<Space direction="vertical" style={{ width: "100%" }} size={16}>
			<Alert
				type="info"
				showIcon
				message={t("system:menusPage.hint")}
			/>
			<Table
				rowKey="path"
				loading={overridesQuery.isLoading}
				columns={columns}
				dataSource={rows}
				pagination={false}
			/>
			<Button
				type="primary"
				loading={save.isPending}
				onClick={() => save.mutate()}
			>
				{t("system:menusPage.save")}
			</Button>
		</Space>
	);
}
