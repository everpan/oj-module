// 配置管理浏览视图（T9，设计 §4/§4.1/§4.4/§4.5）：左段目录 + 右单段只读表单。
// GET 走 silentError（API 层）：404 / dsn_mode 缺失或 false → YAML 人话空态，
// 403 → 错误态透传服务端 msg；本组件不再触发全局 toast（防双报）。
// 全输入禁用（只读浏览）；编辑态与动作条是 P4（T11+），底部预留动作条插槽。
import type { FlatLeaf, SystemConfigData } from "@oj-module/runtime";
import type { ReactNode } from "react";

import { fetchSystemConfig, flattenLeaves, useUserStore } from "@oj-module/runtime";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Checkbox, Collapse, Descriptions, Empty, Input, InputNumber, Menu, Spin, Switch, Tag, Tooltip } from "antd";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { displayValue, filterLeaves, getDirtyPaths } from "./config-filter";

// 设计 §4：危险段目录带 ⚠ 标识
const DANGER_SECTIONS = new Set(["db", "auth", "server", "tenant"]);

// §4 命中子串高亮：命中片段以 <mark> 标出、保留原大小写
function highlight(text: string, query: string): ReactNode {
	const q = query.trim();
	if (!q)
		return text;
	const lower = text.toLowerCase();
	const lowerQ = q.toLowerCase();
	const parts: ReactNode[] = [];
	let from = 0;
	for (let idx = lower.indexOf(lowerQ); idx >= 0; idx = lower.indexOf(lowerQ, from)) {
		parts.push(text.slice(from, idx));
		parts.push(<mark key={`${idx}`}>{text.slice(idx, idx + q.length)}</mark>);
		from = idx + q.length;
	}
	parts.push(text.slice(from));
	return parts;
}

// 单行 union：eslint 续行规则（operator-linebreak × no-mixed-spaces-and-tabs）在此振荡，拆行即炸
type LoadState = { kind: "ok", data: SystemConfigData } | { kind: "yaml" } | { kind: "error", msg: string };

async function serverMsg(err: unknown): Promise<string> {
	try {
		const res = (err as { response?: { json?: () => Promise<{ msg?: string }> } }).response;
		return (await res?.json?.())?.msg ?? String((err as Error)?.message ?? err);
	}
	catch {
		return String((err as Error)?.message ?? err);
	}
}

function statusColor(status: string): string {
	// §4.2：idle 绿 ● / staged 黄 ● / 未知值灰 ● + 原文兜底
	if (status === "idle")
		return "green";
	if (status === "staged")
		return "gold";
	return "default";
}

// GET 探测式加载：错误归一为状态对象（404/形态异常归空态消费，页面不抛 toast）
function useConfigLoad(): { state: LoadState | null, loading: boolean } {
	const { data, isLoading } = useQuery({
		queryKey: ["system-config"],
		staleTime: Infinity,
		retry: false,
		queryFn: async (): Promise<LoadState> => {
			try {
				const cfg = await fetchSystemConfig();
				// §4.5：dsn_mode false/缺失（辅助：apply_status/workers 缺失）= 非 DSN 模式
				return cfg?.dsn_mode ? { kind: "ok", data: cfg } : { kind: "yaml" };
			}
			catch (err) {
				const status = (err as { response?: { status?: number } })?.response?.status;
				if (status === 404)
					return { kind: "yaml" };
				return { kind: "error", msg: status === 403 ? await serverMsg(err) : String((err as Error)?.message ?? err) };
			}
		},
	});
	return { state: data ?? null, loading: isLoading };
}

function LeafRow({ leaf, query = "" }: { leaf: FlatLeaf, query?: string }) {
	const { t } = useTranslation();
	let control: ReactNode;
	switch (leaf.kind) {
		// §4.1 类型映射（防类型漂移）；本任务全部禁用（只读浏览）
		case "boolean":
			control = <Switch disabled checked={leaf.value === true} aria-label={leaf.path} />;
			break;
		case "number":
			control = <InputNumber disabled value={leaf.value as number} className="w-56" aria-label={leaf.path} />;
			break;
		case "masked":
			control = <Input type="password" disabled value={String(leaf.value)} className="w-56" aria-label={leaf.path} />;
			break;
		default:
			// string（含凭据 DSN 打码）/ composite（JSON 只读）统一走 displayValue
			control = <Input disabled value={displayValue(leaf)} className="w-56" aria-label={leaf.path} />;
	}
	return (
		<div className="flex items-center gap-3 py-1" data-testid={`config-leaf-${leaf.path}`}>
			<Tooltip title={leaf.path}>
				<span className="w-64 truncate font-mono text-xs">{highlight(leaf.path, query)}</span>
			</Tooltip>
			{control}
			{leaf.kind === "composite" && <span className="text-xs text-gray-500">{t("system:config.compositeHint")}</span>}
		</div>
	);
}

// §4.4 站点信息折叠区（仅 superadmin 可见）
function SiteInfo({ data }: { data: SystemConfigData }) {
	const { t } = useTranslation();
	const items = [
		{ key: "generation", label: t("system:config.generation"), children: data.generation },
		// 首代 sha256 为空串 → 占位「—」
		{ key: "sha256", label: t("system:config.sha256"), children: data.sha256 || "—" },
		// loaded_at 数值 epoch 秒，禁按字符串解析；缺位兜底 epoch 0（防 NaN 渲染）
		{ key: "loadedAt", label: t("system:config.loadedAt"), children: new Date((data.loaded_at ?? 0) * 1000).toLocaleString() },
		{ key: "dsnMode", label: t("system:config.dsnMode"), children: data.dsn_mode ? "true" : "false" },
		{ key: "leaderStatus", label: t("system:config.leaderStatus"), children: typeof data.leader_status === "string" ? data.leader_status : JSON.stringify(data.leader_status) },
		// config_path 仅 yaml 模式存在（裸相对文件名），DSN 模式缺位不显示
		...(data.config_path ? [{ key: "configPath", label: t("system:config.configPath"), children: data.config_path }] : []),
		{
			key: "workers",
			label: t("system:config.workers"),
			// workers 缺位兜底空数组（§4.5 辅助信号形态）
			children: (data.workers ?? []).map(w => <div key={w.pid}>{`#${w.worker_index} pid ${w.pid} · gen ${w.generation}`}</div>),
		},
	];
	return (
		<Collapse
			ghost
			size="small"
			items={[{ key: "site", label: t("system:config.siteInfo"), children: <Descriptions size="small" column={1} items={items} /> }]}
		/>
	);
}

export default function ConfigView() {
	const { t } = useTranslation();
	const roles = useUserStore(s => s.roles);
	const isSuper = roles.includes("superadmin");
	const { state, loading } = useConfigLoad();
	const [current, setCurrent] = useState<string>();
	const [query, setQuery] = useState("");
	const [onlyModified, setOnlyModified] = useState(false);

	if (loading)
		return <div className="flex h-full items-center justify-center"><Spin /></div>;
	if (!state || state.kind === "yaml")
		return <Empty className="mt-16" description={t("system:config.yamlModeHint")} />;
	if (state.kind === "error")
		return <Alert className="mt-8" type="error" showIcon message={t("system:config.loadFailed")} description={state.msg} />;

	const data = state.data;
	const sections = Object.keys(data.doc);
	// 单段切换（§4 定稿）：current 失效（doc 变化/未选）时回落第一段
	const active = current && sections.includes(current) ? current : sections[0];
	// §4 搜索态：左目录每段命中数徽标；选中段零命中且他段有命中时自动落到首个命中段
	const counts = query.trim()
		? Object.fromEntries(sections.map(s => [s, filterLeaves(flattenLeaves(data.doc[s]), query).length]))
		: undefined;
	const showSection = counts && counts[active] === 0 && Object.values(counts).some(n => n > 0)
		? sections.find(s => (counts[s] ?? 0) > 0)!
		: active;
	const sectionLeaves = flattenLeaves(data.doc[showSection]);
	const dirty = onlyModified ? getDirtyPaths() : undefined;
	const leaves = dirty ? sectionLeaves.filter(l => dirty.has(l.path)) : filterLeaves(sectionLeaves, query);
	const filtered = Boolean(query.trim()) || onlyModified;
	function clearFilters(): void {
		setQuery("");
		setOnlyModified(false);
	}

	return (
		<div className="flex h-full flex-col">
			{!isSuper && <Alert className="mb-2" type="info" showIcon message={t("system:config.readonlyNotice")} />}
			<div className="mb-2 flex items-center gap-2">
				<span className="text-base font-medium">{t("system:config.title")}</span>
				<Tag>{`gen ${data.generation}`}</Tag>
				<Tag color={statusColor(data.apply_status)}>{data.apply_status}</Tag>
				<span className="flex-1" />
				<Input
					allowClear
					className="w-56"
					placeholder={t("system:config.searchPlaceholder")}
					value={query}
					onChange={e => setQuery(e.target.value)}
				/>
				<Checkbox checked={onlyModified} onChange={e => setOnlyModified(e.target.checked)}>{t("system:config.onlyModified")}</Checkbox>
				{isSuper && <SiteInfo data={data} />}
			</div>
			<div className="flex min-h-0 flex-1 gap-4">
				<Menu
					mode="inline"
					className="w-44 shrink-0"
					selectedKeys={[showSection]}
					items={sections.map((s) => {
						const label = DANGER_SECTIONS.has(s) ? `⚠ ${s}` : s;
						return { key: s, label: counts ? `${label} (${counts[s]})` : label };
					})}
					onClick={({ key }) => setCurrent(key)}
				/>
				<div className="min-w-0 flex-1 overflow-auto">
					{leaves.length === 0 && filtered
						? (
							<Empty className="mt-16" description={t("system:config.noMatch")}>
								<Button onClick={clearFilters}>{t("system:config.clearSearch")}</Button>
							</Empty>
						)
						: leaves.map(leaf => <LeafRow key={leaf.path} leaf={leaf} query={query} />)}
				</div>
			</div>
			{/* P4（T11+）动作条插槽：保存暂存 / reload / 撤销 / 回滚 / 审计入口渲染于此 */}
			<div id="config-actionbar-slot" />
		</div>
	);
}
