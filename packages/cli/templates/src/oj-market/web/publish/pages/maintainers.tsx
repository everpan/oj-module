import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Popconfirm, Select, Space, Table, Tag, Typography } from "antd";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ojMarketMaintainersDelete, ojMarketMaintainersGet, ojMarketMaintainersPost } from "../../__client";
import { useMarketClient } from "../../api/context";
import { errorText } from "./model";

interface MaintainerRow {
	user_id: number
	username: string | null
	display_name: string | null
	role: string
}
interface Candidate {
	id: number
	username: string
	display_name: string | null
}

/**
 * 「产品维护人」Tab（20261225-1630 方案 B）：superadmin 独占，控制「谁能发哪个产品」。
 * 授权真源在服务端 market_product_maintainer；本页以 GET 探测可见性（403 整 Tab 不渲染），
 * 选人组件只列已持 publisher/superadmin 的候选用户，绝不手工输入 user_id。
 */
export function MaintainerSection() {
	const { t } = useTranslation();
	const { message } = App.useApp();
	const queryClient = useQueryClient();
	const market = useMarketClient();
	const [product, setProduct] = useState("");
	const [userId, setUserId] = useState<number | undefined>(undefined);

	const probe = useQuery({
		queryKey: ["publish", "maintainers", "probe"],
		queryFn: () => ojMarketMaintainersGet({}),
		retry: false,
	});
	const releases = useQuery({ queryKey: ["publish", "maintainers", "releases"], queryFn: () => market.releases(), retry: false });
	const list = useQuery({
		queryKey: ["publish", "maintainers", product],
		queryFn: () => ojMarketMaintainersGet({ product }),
		enabled: probe.isSuccess && product !== "",
	});

	const invalidate = () => {
		void queryClient.invalidateQueries({ queryKey: ["publish", "maintainers"] });
	};
	const add = useMutation({
		mutationFn: (input: { product: string, user_id: number }) => ojMarketMaintainersPost(input),
		onSuccess: () => {
			message.success(t("publish:maintainers.added"));
			setUserId(undefined);
			invalidate();
		},
		onError: e => message.error(errorText(e)),
	});
	const remove = useMutation({
		mutationFn: (input: { product: string, user_id: number }) => ojMarketMaintainersDelete(input),
		onSuccess: () => {
			message.success(t("publish:maintainers.removed"));
			invalidate();
		},
		onError: e => message.error(errorText(e)),
	});

	if (!probe.isSuccess)
		return null;

	const candidates = (probe.data?.candidates ?? []) as unknown as Candidate[];
	const products = Array.from(new Set((releases.data?.list ?? []).map(r => r.product).filter(Boolean)));
	const current = (list.data?.list ?? []) as unknown as MaintainerRow[];
	const labelOf = (u: { username: string | null, display_name: string | null }) =>
		u.display_name ? `${u.display_name}（${u.username ?? ""}）` : (u.username ?? "");

	const columns = [
		{ title: t("publish:maintainers.columns.user"), dataIndex: "username", render: (_: string | null, row: MaintainerRow) => labelOf(row) },
		{ title: t("publish:maintainers.columns.role"), dataIndex: "role", render: (role: string) => <Tag>{role}</Tag> },
		{
			title: t("publish:maintainers.columns.actions"),
			dataIndex: "user_id",
			render: (uid: number) => (
				<Popconfirm title={t("publish:maintainers.removeConfirm")} okText={t("publish:maintainers.removeOk")} onConfirm={() => remove.mutate({ product, user_id: uid })}>
					<Button type="link" danger size="small" loading={remove.isPending}>{t("publish:maintainers.remove")}</Button>
				</Popconfirm>
			),
		},
	];

	return (
		<Space direction="vertical" style={{ width: "100%" }} data-testid="publish-maintainers">
			<Alert type="info" showIcon message={t("publish:maintainers.subtitle")} />
			<Space wrap>
				<Select
					data-testid="publish-maintainers-product"
					showSearch
					allowClear
					style={{ width: 260 }}
					placeholder={t("publish:maintainers.productPlaceholder")}
					value={product || undefined}
					options={products.map(p => ({ label: p, value: p }))}
					onChange={(v) => {
						setProduct(v ?? "");
						setUserId(undefined);
					}}
				/>
				<Select
					data-testid="publish-maintainers-user"
					showSearch
					style={{ width: 280 }}
					placeholder={t("publish:maintainers.userPlaceholder")}
					value={userId}
					options={candidates.map(u => ({ label: labelOf(u), value: u.id }))}
					onChange={setUserId}
				/>
				<Button
					type="primary"
					data-testid="publish-maintainers-add"
					disabled={product === "" || userId === undefined}
					loading={add.isPending}
					onClick={() => userId !== undefined && add.mutate({ product, user_id: userId })}
				>
					{t("publish:maintainers.add")}
				</Button>
			</Space>
			{product !== "" && (
				<Table
					rowKey="user_id"
					loading={list.isLoading}
					dataSource={current}
					columns={columns}
					pagination={false}
					locale={{ emptyText: t("publish:maintainers.empty") }}
				/>
			)}
			<Typography.Text type="secondary">{t("publish:maintainers.hint")}</Typography.Text>
		</Space>
	);
}
