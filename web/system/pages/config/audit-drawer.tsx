// 配置审计与快照抽屉（T16，设计 §6.3/§6.4）：分页流水 + §6.4 页面侧留痕限制提示 +
// 每行「恢复此版本」（确认与并发复核由 ConfigView 的 onRestore 承接，成功后刷新流水）。
// 老站点无审计端点（404）时渲染内联错误态，不弹全局 toast（API 层 silentError）。
import type { ConfigAuditRow } from "@oj-module/runtime";

import { fetchConfigAuditList } from "@oj-module/runtime";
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

export default function ConfigAuditDrawer({ open, onClose, onRestore }: {
	open: boolean
	onClose: () => void
	/** true = 恢复成功（抽屉刷新流水并保持打开）；false = 取消或写失败（保持现状） */
	onRestore: (row: ConfigAuditRow) => Promise<boolean>
}) {
	const { t } = useTranslation();
	const [page, setPage] = useState(1);
	const [restoringId, setRestoringId] = useState<number>();
	const { data, isLoading, isError, refetch } = useQuery({
		queryKey: ["system-config-audit", page],
		queryFn: () => fetchConfigAuditList(page, 20),
		enabled: open,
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
			<Alert className="mb-3" type="info" showIcon message={t("system:config.auditLimitNotice")} />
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
		</Drawer>
	);
}
