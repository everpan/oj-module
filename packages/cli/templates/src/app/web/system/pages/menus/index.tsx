import type { DragEndEvent } from "@dnd-kit/core";

import type { ColumnsType } from "antd/es/table";
import type { CSSProperties, HTMLAttributes } from "react";
import { DndContext, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { fetchMenuOverrides, getModules } from "@oj-module/runtime";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, InputNumber, Select, Space, Table, Tag } from "antd";
import { useMemo, useState } from "react";

import { useTranslation } from "react-i18next";

import { systemMenusGet, systemMenusPut, systemRolesGet } from "../../__client";
import { dragSequence } from "./drag-sequence";

/**
 * 菜单管理（UC-2，docs/prd/202612091640）：已装模块根菜单的排序 overload 与
 * 角色可见性。数据源 = 运行时已装模块根（getModules，hideInMenu 的框架内部路由
 * 如登录/改密/通知中心不进管理面）+ 覆盖表（systemMenusGet）。
 * 排序 = 拖拽行（落定后按视觉序赋步长 10 的显式覆盖序列）或 InputNumber 微调；
 * 保存 = 全量 PUT 覆盖表（未安装模块的陈旧覆盖会被顺带清理）。菜单/路由重建走
 * filterRoutesByRoles（菜单同源），保存成功后提示刷新页面。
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

/** 可拖拽行：transform/transition 由 dnd-kit 提供，拖拽中置顶（antd 表格行透传 data-row-key） */
function SortableRow(props: HTMLAttributes<HTMLTableRowElement> & { "data-row-key"?: string }) {
	const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: props["data-row-key"] ?? "" });
	const style: CSSProperties = {
		...props.style,
		transform: CSS.Translate.toString(transform),
		transition,
		cursor: "move",
		...(isDragging ? { position: "relative", zIndex: 999 } : {}),
	};
	return <tr {...props} ref={setNodeRef} style={style} {...attributes} {...listeners} />;
}

export default function MenusPage() {
	const { t, i18n } = useTranslation();
	const qc = useQueryClient();
	const [drafts, setDrafts] = useState<Record<string, OverrideDraft>>({});
	const [dragOrder, setDragOrder] = useState<string[] | null>(null);
	const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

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
			// hideInMenu 的框架内部路由（登录/改密/通知中心等）不进管理面——它们本就不占侧边导航
			.filter(r => r.handle?.hideInMenu !== true)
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

	// 行的排列顺序即菜单的排序：双段序轴（20261020 契约）——order ≥ 0 主区升序在前，
	// order < 0 底部固定区升序在后（系统管理 pin 底部）；未声明 = 主区（下标兜底 ≥0）。
	// 拖拽过的会话以拖出的视觉序为准（落定已把视觉序写成显式覆盖草稿）。
	const effectiveOrder = (r: MenuRow) =>
		("order" in (drafts[r.path] ?? {}) ? drafts[r.path]?.order : r.ovOrder) ?? r.declaredOrder ?? 0;
	const displayRows = useMemo(() => {
		const byPath = new Map(rows.map(r => [r.path, r]));
		const base = dragOrder
			? dragOrder.map(p => byPath.get(p)).filter((r): r is MenuRow => Boolean(r))
			: rows;
		return [...base].sort((a, b) => {
			const ea = effectiveOrder(a);
			const eb = effectiveOrder(b);
			if ((ea < 0) !== (eb < 0))
				return ea < 0 ? 1 : -1; // 负数段整体垫底
			return ea - eb;
		});
	}, [rows, dragOrder, drafts]);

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
			setDragOrder(null);
		},
	});

	const onDragEnd = (e: DragEndEvent) => {
		const { active, over } = e;
		if (!over)
			return;
		// 生效顺序（草稿 ?? 覆盖 ?? 声明；未声明 = 主区 0）——符号决定正负分组归属
		const seq = dragSequence(displayRows.map(r => ({ path: r.path, order: effectiveOrder(r) })), String(active.id), String(over.id));
		if (!seq)
			return;
		setDragOrder(seq.order);
		// 拖出的视觉序直接写成显式覆盖草稿（roles 草稿保留）
		setDrafts((prev) => {
			const next = { ...prev };
			for (const [p, order] of Object.entries(seq.drafts))
				next[p] = { ...(next[p] ?? {}), order };
			return next;
		});
	};

	const setDraft = (path: string, patch: OverrideDraft) =>
		setDrafts(prev => ({ ...prev, [path]: { ...(prev[path] ?? {}), ...patch } }));

	const columns: ColumnsType<MenuRow> = [
		{
			title: t("system:menusPage.columns.menu"),
			dataIndex: "title",
			render: (_, r) => (
				<Space direction="vertical" size={0}>
					<span>
						{r.title}
						{effectiveOrder(r) < 0 ? <Tag style={{ marginLeft: 8 }}>{t("system:menusPage.bottomPinned")}</Tag> : null}
					</span>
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
			<DndContext sensors={sensors} onDragEnd={onDragEnd}>
				<SortableContext items={displayRows.map(r => r.path)} strategy={verticalListSortingStrategy}>
					<Table
						rowKey="path"
						loading={overridesQuery.isLoading}
						columns={columns}
						dataSource={displayRows}
						pagination={false}
						components={{ body: { row: SortableRow } }}
					/>
				</SortableContext>
			</DndContext>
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
