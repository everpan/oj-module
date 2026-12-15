// 配置审计与快照抽屉（T16，设计 §6.3/§6.4）：分页流水 + §6.4 页面侧留痕限制提示 +
// 每行「恢复此版本」（确认与并发复核由 ConfigView 的 onRestore 承接，成功后刷新流水）。
// 老站点无审计端点（404）时渲染内联错误态，不弹全局 toast（API 层 silentError）。
// 双模式（UP-2）：打开先探测服务端流水（oj >= 0.2.3 _system/config/audit，含 CLI/导入
// 全部动作）——非 null 服务端渲染；null（404 老站 / 409 YAML 模式）静默回退页面侧留痕。
import type { ConfigAuditRow, ServerConfigAuditRow } from "@oj-module/runtime";

import { fetchConfigAuditList, fetchServerConfigAudit } from "@oj-module/runtime";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Drawer, Empty, Spin, Table, Tag } from "antd";
import { useState } from "react";
import { useTranslation } from "react-i18next";

const ACTION_COLORS: Record<string, string> = {
	stage: "blue",
	reload: "green",
	rollback: "orange",
	revert: "gold",
	restore: "purple",
};

// 上游 limit 无边界校验（0/1001 均 200），页面固定传合理值（migration §4 实测）
const SERVER_AUDIT_LIMIT = 200;

// rollback 行 patch=上一代整份脱敏 doc（大字段），截断展示；null（revert）/缺位 → 「—」
function renderPatch(patch: ServerConfigAuditRow["patch"]): string {
	if (patch == null)
		return "—";
	const s = JSON.stringify(patch);
	return s.length > 120 ? `${s.slice(0, 120)}…` : s;
}

export default function ConfigAuditDrawer({ open, onClose, onRestore }: {
	open: boolean
	onClose: () => void
	/** true = 恢复成功（抽屉刷新流水并保持打开）；false = 取消或写失败（保持现状） */
	onRestore: (row: ConfigAuditRow) => Promise<boolean>
}) {
	const { t } = useTranslation();
	const [page, setPage] = useState(1);
	const [restoringId, setRestoringId] = useState<number>();
	// 打开先探测：undefined=探测中，null=端点不可用（回退页面侧），数组=服务端模式
	const { data: serverRows } = useQuery({
		queryKey: ["system-config-server-audit"],
		queryFn: () => fetchServerConfigAudit(SERVER_AUDIT_LIMIT),
		enabled: open,
		retry: false,
	});
	const serverMode = Array.isArray(serverRows);
	const { data, isLoading, isError, refetch } = useQuery({
		queryKey: ["system-config-audit", page],
		queryFn: () => fetchConfigAuditList(page, 20),
		enabled: open && serverRows === null,
		retry: false,
	});

	function handleClose(): void {
		setPage(1);
		onClose();
	}

	async function handleRestore(row: ConfigAuditRow): Promise<void> {
		setRestoringId(row.id);
		try {
			if (await onRestore(row)) {
				// 回到第 1 页展示最新 restore 行；已在第 1 页则原地 refetch
				if (page === 1)
					await refetch();
				else
					setPage(1);
			}
		}
		finally {
			setRestoringId(undefined);
		}
	}

	return (
		<Drawer title={t("system:config.auditTitle")} open={open} onClose={handleClose} size={760}>
			{serverRows === undefined && <div className="flex justify-center py-12"><Spin /></div>}
			{serverRows !== undefined && (
				<Alert className="mb-3" type="info" showIcon message={serverMode ? t("system:config.serverAuditSource") : t("system:config.auditLimitNotice")} />
			)}
			{serverMode && (
				<Table<ServerConfigAuditRow>
					rowKey={(_, index) => String(index)}
					size="small"
					dataSource={serverRows}
					locale={{ emptyText: t("system:config.auditEmpty") }}
					columns={[
						{ title: t("system:config.auditAction"), dataIndex: "action", width: 88, render: (action: string) => <Tag color={ACTION_COLORS[action]}>{action}</Tag> },
						{ title: t("system:config.auditOperator"), dataIndex: "actor", width: 110, render: (actor?: string) => actor || "—" },
						{
							title: t("system:config.auditSections"),
							dataIndex: "sections",
							render: (sections?: string[] | string) => <span className="break-all font-mono text-xs">{Array.isArray(sections) ? sections.join(", ") : sections || "—"}</span>,
						},
						{ title: t("system:config.generation"), dataIndex: "generation", width: 64, render: (g?: number) => g == null ? "—" : `gen ${g}` },
						{
							title: t("system:config.auditSha"),
							width: 150,
							render: (_, row) => <span className="break-all font-mono text-xs">{`${row.sha256_before ? row.sha256_before.slice(0, 8) : "—"} → ${row.sha256_after ? row.sha256_after.slice(0, 8) : "—"}`}</span>,
						},
						{
							title: t("system:config.auditPatch"),
							dataIndex: "patch",
							render: patch => <span className="break-all font-mono text-xs">{renderPatch(patch)}</span>,
						},
						{ title: t("system:config.auditTime"), dataIndex: "created_at", width: 160, render: (ts?: number) => ts == null ? "—" : new Date(ts).toLocaleString() },
					]}
				/>
			)}
			{serverRows === null && (
				<>
					{isLoading && <div className="flex justify-center py-12"><Spin /></div>}
					{!isLoading && isError && (
						<Empty description={t("system:config.auditLoadFailed")}>
							<Button onClick={() => refetch()}>{t("system:config.auditRetry")}</Button>
						</Empty>
					)}
					{!isLoading && !isError && data && (
						<Table<ConfigAuditRow>
							rowKey="id"
							size="small"
							dataSource={data.rows}
							locale={{ emptyText: t("system:config.auditEmpty") }}
							pagination={{
								current: page,
								pageSize: 20,
								total: data.total,
								onChange: setPage,
								showSizeChanger: false,
								hideOnSinglePage: true,
							}}
							columns={[
								{ title: t("system:config.auditOperator"), dataIndex: "username", width: 96 },
								{
									title: t("system:config.auditAction"),
									dataIndex: "action",
									width: 88,
									render: (action: string) => <Tag color={ACTION_COLORS[action]}>{action}</Tag>,
								},
								// created_at 为 epoch 毫秒（T15 契约），直接 new Date(ms)
								{ title: t("system:config.auditTime"), dataIndex: "created_at", width: 160, render: (ts: number) => new Date(ts).toLocaleString() },
								{ title: t("system:config.generation"), dataIndex: "generation", width: 64, render: (g: number) => `gen ${g}` },
								{
									title: t("system:config.auditPatchKeys"),
									dataIndex: "patch_keys",
									render: (keys: string[]) => keys.length > 0 ? <span className="break-all font-mono text-xs">{keys.join(", ")}</span> : "—",
								},
								{
									title: t("system:config.auditSha"),
									width: 150,
									render: (_, row) => <span className="break-all font-mono text-xs">{`${row.sha256_before || "—"} → ${row.sha256_after || "—"}`}</span>,
								},
								{
									title: "",
									width: 108,
									render: (_, row) => (
										<Button size="small" loading={restoringId === row.id} onClick={() => handleRestore(row)}>
											{t("system:config.restoreSnapshot")}
										</Button>
									),
								},
							]}
						/>
					)}
				</>
			)}
		</Drawer>
	);
}
