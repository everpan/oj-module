// 配置管理页（T9 浏览 + T11 编辑态与状态矩阵，设计 §4/§4.1/§4.2/§4.4/§4.5）：
// 左段目录 + 右单段表单。GET 走 silentError（API 层）：404 / dsn_mode 缺失或 false
// → YAML 人话空态，403 → 错误态透传服务端 msg；本组件不再触发全局 toast（防双报）。
// superadmin 受控编辑（§4.1 类型映射 / 单项还原 / vars 增删键）；动作条按 §4.2 矩阵
// 渲染（保存暂存本任务接线，reload/撤销/回滚仅矩阵禁用态——T12/13 接逻辑）。
import type { FlatLeaf, SystemConfigData } from "@oj-module/runtime";
import type { ReactNode } from "react";

import { buildSectionPatch, displayValue, fetchSystemConfig, flattenLeaves, stageSystemConfig, useUserStore } from "@oj-module/runtime";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Checkbox, Collapse, Descriptions, Empty, Input, InputNumber, Menu, Spin, Switch, Tag, Tooltip } from "antd";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import { filterLeaves, mergedLeaves } from "./config-filter";
import { useConfigEditor } from "./use-config-editor";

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

// GET 探测式加载：错误归一为状态对象（404/形态异常归空态消费，页面不抛 toast）；
// 重 GET 失败保留上一份好数据（黄条失败窗口，修复轮1）——首轮失败仍进错误态
function useConfigLoad(): { state: LoadState | null, loading: boolean } {
	const queryClient = useQueryClient();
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
				const prev = queryClient.getQueryData<LoadState>(["system-config"]);
				if (prev?.kind === "ok")
					return prev;
				return { kind: "error", msg: status === 403 ? await serverMsg(err) : String((err as Error)?.message ?? err) };
			}
		},
	});
	return { state: data ?? null, loading: isLoading };
}

interface LeafRowProps {
	leaf: FlatLeaf
	query?: string
	editable: boolean
	edit?: unknown
	onEdit: (value: unknown) => void
	onRestore: () => void
	onDelete?: () => void
}

function LeafRow({ leaf, query = "", editable, edit, onEdit, onRestore, onDelete }: LeafRowProps) {
	const { t } = useTranslation();
	// null edit = 删键哨兵（vars）：行内保留高亮为可还原项（§4.3/§8 数据表）
	const deleted = edit === null;
	const dirty = edit !== undefined;
	let control: ReactNode;
	switch (leaf.kind) {
		// §4.1 类型映射（防类型漂移）；只读层禁用，superadmin 受控可编辑
		case "boolean":
			control = (
				<Switch
					disabled={!editable || deleted}
					checked={(edit ?? leaf.value) === true}
					aria-label={leaf.path}
					onChange={checked => onEdit(checked)}
				/>
			);
			break;
		case "number":
			control = (
				<InputNumber
					disabled={!editable || deleted}
					value={(edit ?? leaf.value) as number}
					className="w-56"
					aria-label={leaf.path}
					// InputNumber 清空回调 null ≠ 删键哨兵（null 专属 vars 删键语义），忽略
					onChange={(v) => {
						if (v !== null)
							onEdit(v);
					}}
				/>
			);
			break;
		case "masked":
			control = (
				<Input
					type="password"
					disabled={!editable || deleted}
					value={String(edit ?? leaf.value)}
					className="w-56"
					aria-label={leaf.path}
					// focus 全选打码形态：键入即整值替换，无打码前缀残余（T11 修复轮1）
					onFocus={e => (e.target as HTMLInputElement).select()}
					onChange={e => onEdit(e.target.value)}
				/>
			);
			break;
		default:
			// string / credential（DSN 打码展示、整值替换无打码回填）统一走 displayValue
			control = (
				<Input
					disabled={!editable || deleted}
					value={edit === undefined ? displayValue(leaf) : String(edit)}
					className="w-56"
					aria-label={leaf.path}
					onFocus={leaf.kind === "credential" ? e => (e.target as HTMLInputElement).select() : undefined}
					onChange={e => onEdit(e.target.value)}
				/>
			);
	}
	return (
		<div className={`flex items-center gap-3 py-1${dirty && !deleted ? " border-l-2 border-blue-500 pl-2" : ""}`} data-testid={`config-leaf-${leaf.path}`}>
			<Tooltip title={leaf.path}>
				<span className={`w-64 truncate font-mono text-xs${deleted ? " line-through opacity-60" : ""}`}>{highlight(leaf.path, query)}</span>
			</Tooltip>
			{control}
			{leaf.kind === "composite" && <span className="text-xs text-gray-500">{t("system:config.compositeHint")}</span>}
			{dirty && !deleted && <Tag color="blue">{t("system:config.modified")}</Tag>}
			{deleted && <Tag color="red">{t("system:config.deleted")}</Tag>}
			{dirty && <Button size="small" type="text" onClick={onRestore}>{t("system:config.restore")}</Button>}
			{editable && !deleted && leaf.kind !== "composite" && onDelete && <Button size="small" type="text" onClick={onDelete}>{t("system:config.deleteKey")}</Button>}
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

// §4.2 动作条：两个独立脏态（本地未保存 / 服务端已暂存）分条呈现；
// reload / 撤销暂存 / 回滚上一版本任务仅渲染矩阵禁用态（逻辑 T12/13 接线）
function ActionBar({ data, staged, isLocalDirty, localCount, staging, onStage }: { data: SystemConfigData, staged: boolean, isLocalDirty: boolean, localCount: number, staging: boolean, onStage: () => void }) {
	const { t } = useTranslation();
	return (
		<div className="flex flex-col gap-1 pt-2">
			{isLocalDirty && <Alert type="warning" showIcon message={t("system:config.localDirtyBanner", { n: localCount })} />}
			{staged && <Alert type="warning" showIcon message={t("system:config.stagedBanner")} />}
			<div className="flex flex-wrap gap-2">
				<Button type="primary" loading={staging} disabled={!isLocalDirty || staging} onClick={onStage}>{t("system:config.saveStage")}</Button>
				{/* T12：reload 确认框（列 pending 全量 + 本地脏自动先暂存，§4.2/§4.3） */}
				<Button disabled={!(isLocalDirty || staged)}>{t("system:config.reload")}</Button>
				{/* T12：revert 确认框（清除服务端暂存与本地草稿，§4.3） */}
				<Button disabled={!staged}>{t("system:config.revert")}</Button>
				{/* T13：rollback 确认框（盲操作明示，§4.3）；矩阵条件 apply_status idle/staged */}
				<Button disabled={!(staged || data.apply_status === "idle")}>{t("system:config.rollback")}</Button>
			</div>
		</div>
	);
}

export default function ConfigView() {
	const { t } = useTranslation();
	const roles = useUserStore(s => s.roles);
	const isSuper = roles.includes("superadmin");
	const { state, loading } = useConfigLoad();
	const queryClient = useQueryClient();
	const [current, setCurrent] = useState<string>();
	const [query, setQuery] = useState("");
	const [onlyModified, setOnlyModified] = useState(false);
	const [newKey, setNewKey] = useState("");
	const [staging, setStaging] = useState(false);
	// 保存暂存成功后的乐观置位：202 即真暂存，重 GET 失败不回退黄条（修复轮1），下轮 GET 修正
	const [stagedHint, setStagedHint] = useState(false);
	// §4 点击定位到段+项：切段后滚动到段内首个脏行（ref 挂载即滚；stable 回调防每渲染重触发）
	const scrollFirstDirty = useCallback((el: HTMLDivElement | null) => el?.scrollIntoView?.({ block: "center" }), []);
	const data = state?.kind === "ok" ? state.data : undefined;
	const editor = useConfigEditor(data?.doc ?? {});
	const { edits, setEdit, restore, sectionDirtyCount, isLocalDirty, localDirtyCount, getDirtyPaths, clearEdits } = editor;

	if (loading)
		return <div className="flex h-full items-center justify-center"><Spin /></div>;
	if (!state || state.kind === "yaml")
		return <Empty className="mt-16" description={t("system:config.yamlModeHint")} />;
	if (state.kind === "error")
		return <Alert className="mt-8" type="error" showIcon message={t("system:config.loadFailed")} description={state.msg} />;

	const doc = state.data.doc;
	const sections = Object.keys(doc);
	// 单段切换（§4 定稿）：current 失效（doc 变化/未选）时回落第一段
	const active = current && sections.includes(current) ? current : sections[0];
	const dirtyMap = getDirtyPaths();
	// §4 搜索态：左目录每段命中数徽标（编辑视图口径 = mergedLeaves，新增键可搜）
	const counts = query.trim()
		? Object.fromEntries(sections.map(s => [s, filterLeaves(mergedLeaves(flattenLeaves(doc[s]), edits[s] ?? {}), query).length]))
		: undefined;
	// 选中段零命中且他段有命中 → 自动落首个命中段（仅搜索态；「只看已修改」不弹回脏段，
	// 干净段渲染 Empty + 清除过滤，与搜索零命中一致——修复轮1 定位语义）
	let showSection = active;
	if (counts && counts[active] === 0 && Object.values(counts).some(n => n > 0))
		showSection = sections.find(s => (counts[s] ?? 0) > 0)!;
	const sectionEdits = edits[showSection] ?? {};
	// F1（T10 移交钉）：onlyModified × query = 交集——filterLeaves 后再取脏项
	let leaves = mergedLeaves(flattenLeaves(doc[showSection]), sectionEdits);
	if (query.trim())
		leaves = filterLeaves(leaves, query);
	if (onlyModified)
		leaves = leaves.filter(l => (dirtyMap.get(showSection)?.has(l.path)) ?? false);
	const filtered = Boolean(query.trim()) || onlyModified;
	// §4 点击定位到段+项：切段后滚动到段内首个脏行（ref 挂载即滚，stable 回调防每渲染重触发）
	const firstDirtyIdx = onlyModified ? leaves.findIndex(l => (dirtyMap.get(showSection)?.has(l.path)) ?? false) : -1;
	function clearFilters(): void {
		setQuery("");
		setOnlyModified(false);
	}
	// vars 添加键：空 string 进 edits（默认 string 输入，§8 数据表）
	function addVarKey(): void {
		setEdit("vars", newKey.trim(), "");
		setNewKey("");
	}
	// 裁定 A：逐段 buildSectionPatch（GET 段值 + edits 深合并，未触碰含 masked 原样回传），
	// 多段 edits 合并为一个 patch 对象；edits 空段返回 null 不进 patch
	async function handleStage(): Promise<void> {
		// TODO(T12): 含危险段（db/auth/server/tenant）edits 时弹输入段名确认（设计 §4.3）——hook 位
		setStaging(true);
		try {
			const patch: Record<string, unknown> = {};
			for (const [section, pathEdits] of Object.entries(edits)) {
				const merged = buildSectionPatch(doc[section], pathEdits);
				if (merged)
					patch[section] = merged;
			}
			await stageSystemConfig(patch);
			// 成功后本地态并入「服务端已暂存」：清草稿 + 重新 GET（apply_status 以服务端为真源）；
			// 乐观置位防「重 GET 失败停在 idle」的黄条失败窗口（202 已真暂存），下轮 GET 修正
			clearEdits();
			setStagedHint(true);
			const before = queryClient.getQueryData<LoadState>(["system-config"]);
			await queryClient.invalidateQueries({ queryKey: ["system-config"] });
			const after = queryClient.getQueryData<LoadState>(["system-config"]);
			// 仅信真·新 GET（fallback 保留旧对象时恒等）——fresh 且 idle 才撤黄条
			if (after && after !== before && after.kind === "ok")
				setStagedHint(after.data.apply_status === "staged");
		}
		catch {
			// 写动词非 silentError：400/409 已由全局 toast 报告（§4.5），页面保留草稿不重复弹
		}
		finally {
			setStaging(false);
		}
	}

	return (
		<div className="flex h-full flex-col">
			{!isSuper && <Alert className="mb-2" type="info" showIcon message={t("system:config.readonlyNotice")} />}
			<div className="mb-2 flex items-center gap-2">
				<span className="text-base font-medium">{t("system:config.title")}</span>
				<Tag>{`gen ${state.data.generation}`}</Tag>
				<Tag color={statusColor(state.data.apply_status)}>{state.data.apply_status}</Tag>
				<span className="flex-1" />
				<Input
					allowClear
					className="w-56"
					placeholder={t("system:config.searchPlaceholder")}
					value={query}
					onChange={e => setQuery(e.target.value)}
				/>
				<Checkbox checked={onlyModified} onChange={e => setOnlyModified(e.target.checked)}>{t("system:config.onlyModified")}</Checkbox>
				{isSuper && <SiteInfo data={state.data} />}
			</div>
			<div className="flex min-h-0 flex-1 gap-4">
				<Menu
					mode="inline"
					className="w-44 shrink-0"
					selectedKeys={[showSection]}
					items={sections.map((s) => {
						const label = DANGER_SECTIONS.has(s) ? `⚠ ${s}` : s;
						const dirtyN = sectionDirtyCount(s);
						return { key: s, label: `${label}${counts ? ` (${counts[s]})` : ""}${dirtyN > 0 ? ` (${dirtyN})` : ""}` };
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
						: leaves.map((leaf, i) => (
							<div key={leaf.path} ref={i === firstDirtyIdx ? scrollFirstDirty : undefined}>
								<LeafRow
									leaf={leaf}
									query={query}
									editable={isSuper}
									edit={sectionEdits[leaf.path]}
									onEdit={v => setEdit(showSection, leaf.path, v)}
									onRestore={() => restore(showSection, leaf.path)}
									onDelete={showSection === "vars" ? () => setEdit(showSection, leaf.path, null) : undefined}
								/>
							</div>
						))}
					{showSection === "vars" && isSuper && (
						<div className="mt-2 flex items-center gap-2" data-testid="config-add-key">
							<Input
								allowClear
								className="w-64"
								placeholder={t("system:config.newKeyPlaceholder")}
								value={newKey}
								onChange={e => setNewKey(e.target.value)}
							/>
							<Button disabled={!newKey.trim()} onClick={addVarKey}>{t("system:config.addKey")}</Button>
						</div>
					)}
				</div>
			</div>
			{/* 动作条插槽：只读层不渲染（§3 只读门）；保存暂存 T11 接线，其余 T12/13 */}
			<div id="config-actionbar-slot">
				{isSuper && <ActionBar data={state.data} staged={state.data.apply_status === "staged" || stagedHint} isLocalDirty={isLocalDirty} localCount={localDirtyCount} staging={staging} onStage={() => handleStage()} />}
			</div>
		</div>
	);
}
