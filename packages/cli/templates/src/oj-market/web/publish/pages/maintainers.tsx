import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Popconfirm, Select, Space, Table, Tag, Typography } from "antd";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ojMarketMaintainersBindKeyPost, ojMarketMaintainersDelete, ojMarketMaintainersGet, ojMarketMaintainersPost, ojMarketOwnerKeyDelete } from "../../__client";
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
interface KeyRow {
	key_id: string
	public_key: string
	bound_user_id: number | null
	bound_username: string | null
	bound_display_name: string | null
	bound_public_key: string | null
	bound_at: number | null
}

/**
 * 「产品维护人 / 发布者绑定」Tab（20261225-1630 方案 B + 离职换人管理页）：
 * superadmin 独占，控制「谁能发哪个产品」以及「产品已发布 key 绑定到哪个开发者」。
 * 授权真源在服务端 market_product_maintainer 与 market_owner_key；本页以 GET 探测可见性
 * （403 整 Tab 不渲染），选人组件只列已持 publisher/superadmin 的候选用户，绝不手工输 user_id。
 * 离职换人顺序：加入接手人 → 改绑该产品的发布 key → 摘除离职人 → 解绑离职人持有的其他 key。
 */
export function MaintainerSection() {
	const { t } = useTranslation();
	const { message } = App.useApp();
	const queryClient = useQueryClient();
	const market = useMarketClient();
	const [product, setProduct] = useState("");
	const [userId, setUserId] = useState<number | undefined>(undefined);
	const [bindUserId, setBindUserId] = useState<number | undefined>(undefined);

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
	const bindKey = useMutation({
		mutationFn: (input: { key_id: string, user_id: number }) => ojMarketMaintainersBindKeyPost(input),
		onSuccess: () => {
			message.success(t("publish:maintainers.keyBound"));
			setBindUserId(undefined);
			invalidate();
		},
		onError: e => message.error(errorText(e)),
	});
	const unbindKey = useMutation({
		mutationFn: (keyId: string) => ojMarketOwnerKeyDelete({ key_id: keyId }),
		onSuccess: () => {
			message.success(t("publish:maintainers.keyUnbound"));
			invalidate();
		},
		onError: e => message.error(errorText(e)),
	});

	if (!probe.isSuccess)
		return null;

	const candidates = (probe.data?.candidates ?? []) as unknown as Candidate[];
	const products = Array.from(new Set((releases.data?.list ?? []).map(r => r.product).filter(Boolean)));
	const current = (list.data?.list ?? []) as unknown as MaintainerRow[];
	const keys = (list.data?.keys ?? []) as unknown as KeyRow[];
	const labelOf = (u: { username: string | null, display_name: string | null }) =>
		u.display_name ? `${u.display_name}（${u.username ?? ""}）` : (u.username ?? "");
	const userOptions = candidates.map(u => ({ label: labelOf(u), value: u.id }));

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

	const keyColumns = [
		{ title: t("publish:maintainers.keyColumns.keyId"), dataIndex: "key_id" },
		{
			title: t("publish:maintainers.keyColumns.publisher"),
			dataIndex: "bound_user_id",
			render: (uid: number | null, row: KeyRow) => uid === null
				? <Tag color="warning">{t("publish:maintainers.keyUnboundTag")}</Tag>
				: (row.bound_display_name ? `${row.bound_display_name}（${row.bound_username ?? ""}）` : (row.bound_username ?? String(uid))),
		},
		{
			title: t("publish:maintainers.keyColumns.publicKey"),
			dataIndex: "public_key",
			ellipsis: true,
			render: (pk: string) => <Typography.Text code>{pk ? `${pk.slice(0, 16)}…` : "-"}</Typography.Text>,
		},
		{
			title: t("publish:maintainers.columns.actions"),
			dataIndex: "key_id",
			render: (keyId: string) => (
				<Space size="small">
					<Popconfirm
						title={t("publish:maintainers.keyBindConfirm")}
						okText={t("publish:maintainers.keyBindOk")}
						disabled={bindUserId === undefined}
						onConfirm={() => bindUserId !== undefined && bindKey.mutate({ key_id: keyId, user_id: bindUserId })}
					>
						<Button type="link" size="small" data-testid="publish-maintainers-key-bind" disabled={bindUserId === undefined} loading={bindKey.isPending}>
							{t("publish:maintainers.keyBind")}
						</Button>
					</Popconfirm>
					{keys.find(k => k.key_id === keyId)?.bound_user_id != null && (
						<Popconfirm title={t("publish:maintainers.keyUnbindConfirm")} okText={t("publish:maintainers.removeOk")} onConfirm={() => unbindKey.mutate(keyId)}>
							<Button type="link" danger size="small" data-testid="publish-maintainers-key-unbind" loading={unbindKey.isPending}>{t("publish:maintainers.keyUnbind")}</Button>
						</Popconfirm>
					)}
				</Space>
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
						setBindUserId(undefined);
					}}
				/>
				<Select
					data-testid="publish-maintainers-user"
					showSearch
					style={{ width: 280 }}
					placeholder={t("publish:maintainers.userPlaceholder")}
					value={userId}
					options={userOptions}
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
			{product !== "" && (
				<>
					<Typography.Title level={5} style={{ marginBottom: 0 }}>{t("publish:maintainers.keysTitle")}</Typography.Title>
					<Space wrap>
						<Select
							data-testid="publish-maintainers-bind-user"
							showSearch
							style={{ width: 280 }}
							placeholder={t("publish:maintainers.userPlaceholder")}
							value={bindUserId}
							options={userOptions}
							onChange={setBindUserId}
						/>
						<Typography.Text type="secondary">{t("publish:maintainers.keyHint")}</Typography.Text>
					</Space>
					<Table
						rowKey="key_id"
						loading={list.isLoading}
						dataSource={keys}
						columns={keyColumns}
						pagination={false}
						locale={{ emptyText: t("publish:maintainers.keysEmpty") }}
					/>
				</>
			)}
			<Typography.Text type="secondary">{t("publish:maintainers.hint")}</Typography.Text>
		</Space>
	);
}
