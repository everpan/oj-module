// 配置管理页（T9 浏览 + T11 编辑态与状态矩阵，设计 §4/§4.1/§4.2/§4.4/§4.5）：
// 左段目录 + 右单段表单。GET 走 silentError（API 层）：404 / dsn_mode 缺失或 false
// → YAML 人话空态，403 → 错误态透传服务端 msg；本组件不再触发全局 toast（防双报）。
// superadmin 受控编辑（§4.1 类型映射 / 单项还原 / vars 增删键）；动作条按 §4.2 矩阵
// 渲染；确认矩阵五流与 (generation, apply_status) 双侧并发复核 T12 接线（confirm-flows）；
// reload 收敛轮询 / 409 / restart_pending 持久化 / 外部代际变化草稿弹窗 T13 接线（§4.4）。
import type { ConfigAuditInput, ConfigAuditRow, FlatLeaf, SystemConfigData } from "@oj-module/runtime";
import type { ReactNode } from "react";
import type { RestoreSnapshot } from "./confirm-flows";

import { InfoCircleOutlined } from "@ant-design/icons";
import { buildSectionPatch, displayValue, fetchSystemConfig, fetchSystemConfigPath, flattenLeaves, recheckMismatch, recordConfigAudit, revertSystemConfig, rewriteSystemConfigDoc, rollbackSystemConfig, stageSystemConfig, triggerSystemConfig, usePreferences, useUserStore } from "@oj-module/runtime";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Checkbox, Collapse, Descriptions, Dropdown, Empty, Input, InputNumber, Menu, Spin, Switch, Tag, Tooltip } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import ConfigAuditDrawer from "./audit-drawer";
import { maskAuditSnapshot } from "./audit-snapshot";
import { ADDABLE_SECTIONS, CONFIG_KEY_DOCS } from "./config-docs";
import { DANGER_KEY_HINTS, filterLeaves, mergedLeaves } from "./config-filter";
import { useConfigConfirms } from "./confirm-flows";
import { useConfigLeaveGuard } from "./leave-guard";
import { useConfigEditor } from "./use-config-editor";

// 设计 §4：危险段目录带 ⚠ 标识
const DANGER_SECTIONS = new Set(["db", "auth", "server", "tenant", "platform"]);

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

const POLL_INTERVAL_MS = 1500;
// 收敛轮询上限 ~15s（10 轮 × 1.5s，按轮数计不依赖时钟）；超时保持警示态
const POLL_MAX_ROUNDS = 10;
// 终审 F4：黄条 pending 明细行数上限（对齐确认框清单 LIST_CAP 口径）
const STAGED_DETAIL_CAP = 30;

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

// §6.2/§6.4 页面侧留痕：老站点无 /system/config-audit（404）或网络失败均静默吞掉，
// 绝不让审计失败拖垮已成功的写动作（API 层 silentError 免全局 toast）
function recordAudit(entry: ConfigAuditInput): Promise<{ ok: true } | undefined> {
	return recordConfigAudit(entry).catch(() => undefined);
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

// R5（docs/prd/20261216-1030 §R5）：composite 叶 = 多行 JSON textarea。
// 本地文本态 + 提交式解析：合法 JSON 才落 edits（存解析后对象，buildSectionPatch 深合并
// 语义不变）；非法文本不落编辑、行内提示（暂存用最近合法值）；edit 变化（还原 / 改回
// 基线自动撤 edit / 合法提交）统一重置文本为当前值 pretty 形态。
function CompositeEditor({ leaf, editable, edit, onEdit }: { leaf: FlatLeaf, editable: boolean, edit?: unknown, onEdit: (value: unknown) => void }) {
	const { t } = useTranslation();
	const baseline = edit !== undefined ? edit : leaf.value;
	const [text, setText] = useState(() => JSON.stringify(baseline, null, 2));
	const [invalid, setInvalid] = useState(false);
	const prevBaseRef = useRef(baseline);
	useEffect(() => {
		if (prevBaseRef.current !== baseline) {
			prevBaseRef.current = baseline;
			setText(JSON.stringify(baseline, null, 2));
			setInvalid(false);
		}
	}, [baseline]);
	return (
		<div className="min-w-0 flex-1">
			<Input.TextArea
				disabled={!editable}
				value={text}
				className="font-mono text-xs"
				autoSize={{ minRows: 2, maxRows: 16 }}
				aria-label={leaf.path}
				status={invalid ? "error" : undefined}
				onChange={(e) => {
					const raw = e.target.value;
					setText(raw);
					try {
						const parsed = JSON.parse(raw) as unknown;
						setInvalid(false);
						onEdit(parsed);
					}
					catch {
						setInvalid(true);
					}
				}}
			/>
			{invalid && <div className="mt-1 text-xs text-amber-500">{t("system:config.jsonInvalid")}</div>}
		</div>
	);
}

interface LeafRowProps {
	leaf: FlatLeaf
	section: string
	query?: string
	editable: boolean
	edit?: unknown
	onEdit: (value: unknown) => void
	onRestore: () => void
	onDelete?: () => void
}

function LeafRow({ leaf, section, query = "", editable, edit, onEdit, onRestore, onDelete }: LeafRowProps) {
	const { t } = useTranslation();
	const hintKey = DANGER_KEY_HINTS[`${section}.${leaf.path}`];
	// R7 逐 key 文档：说明行渲染在配置行上方（作用 + 如何配置），缺位则无
	const docKey = CONFIG_KEY_DOCS[`${section}.${leaf.path}`];
	// R9 敏感值小眼睛：superadmin 输入明文后可切换核对（对比设置是否 ok）
	const [revealed, setRevealed] = useState(false);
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
			// R9 敏感值小眼睛：editable=superadmin 用 Input.Password（自带眼睛切换明文，
			// 便于输入后对比核对）；只读层保持纯密文、无切换（GET 恒 ****** 脱敏，明文
			// 不出网——眼睛只揭示当前输入框内容，非服务端存储值）。
			control = editable
				? (
					<Input.Password
						disabled={deleted}
						value={String(edit ?? leaf.value)}
						className="w-56"
						aria-label={leaf.path}
						visibilityToggle={{ visible: revealed, onVisibleChange: setRevealed }}
						// focus 全选打码形态：键入即整值替换，无打码前缀残余（T11 修复轮1）
						onFocus={e => (e.target as HTMLInputElement).select()}
						onChange={e => onEdit(e.target.value)}
					/>
				)
				: (
					<Input
						type="password"
						disabled
						value={String(edit ?? leaf.value)}
						className="w-56"
						aria-label={leaf.path}
					/>
				);
			break;
		case "composite":
			// R5：对象/数组叶 = 多行 JSON textarea（合法 JSON 才落 edits，见 CompositeEditor）
			control = <CompositeEditor leaf={leaf} editable={editable} edit={edit} onEdit={onEdit} />;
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
		<div className="py-1" data-testid={`config-leaf-${leaf.path}`}>
			{docKey && <div className="mb-0.5 text-xs text-gray-500">{t(`system:config.${docKey}`)}</div>}
			<div className={`flex items-center gap-3${dirty && !deleted ? " border-l-2 border-blue-500 pl-2" : ""}`}>
				<Tooltip title={leaf.path}>
					<span className={`w-64 shrink-0 truncate font-mono text-xs${deleted ? " line-through opacity-60" : ""}`}>{highlight(leaf.path, query)}</span>
				</Tooltip>
				{hintKey && (
					<Tooltip title={t(`system:config.${hintKey}`)}>
						<InfoCircleOutlined aria-label={t("system:config.dangerHintLabel")} className="shrink-0 cursor-help text-amber-500" />
					</Tooltip>
				)}
				{control}
				{dirty && !deleted && <Tag color="blue">{t("system:config.modified")}</Tag>}
				{deleted && <Tag color="red">{t("system:config.deleted")}</Tag>}
				{dirty && <Button size="small" type="text" onClick={onRestore}>{t("system:config.restore")}</Button>}
				{editable && !deleted && leaf.kind !== "composite" && onDelete && <Button size="small" type="text" onClick={onDelete}>{t("system:config.deleteKey")}</Button>}
			</div>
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
		// loaded_at 数值 epoch 秒；0.2.2 DSN GET 可缺位，显示占位而非 epoch 0
		{ key: "loadedAt", label: t("system:config.loadedAt"), children: data.loaded_at ? new Date(data.loaded_at * 1000).toLocaleString() : "—" },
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

// §4.2 动作条：两个独立脏态（本地未保存 / 服务端已暂存）分条呈现 + 混代警示；
// reload/revert/rollback 确认流 T12 接线，trigger 后收敛轮询/409 T13 接线
function ActionBar({ data, staged, isLocalDirty, localHasPendingNew, localCount, staging, reloading, mutating, genLagging, onStage, onReload, onRevert, onRollback }: { data: SystemConfigData, staged: boolean, isLocalDirty: boolean, localHasPendingNew: boolean, localCount: number, staging: boolean, reloading: boolean, mutating: boolean, genLagging: string[] | undefined, onStage: () => void, onReload: () => void, onRevert: () => void, onRollback: () => void }) {
	const { t } = useTranslation();
	// 终审 F4：黄条可展开查看 pending 明细（段+键+展示值，复用 displayValue 凭据自动打码）；无叶子不显示入口
	const [showStagedDetail, setShowStagedDetail] = useState(false);
	const pendingLeaves = Object.entries(data.pending ?? {}).flatMap(([section, val]) => flattenLeaves(val).map(leaf => ({ section, leaf })));
	return (
		<div className="flex flex-col gap-1 pt-2">
			{isLocalDirty && <Alert type="warning" showIcon message={t("system:config.localDirtyBanner", { n: localCount })} />}
			{staged && (
				<Alert
					type="warning"
					showIcon
					message={(
						<span className="flex items-center gap-2">
							{t("system:config.stagedBanner")}
							{pendingLeaves.length > 0 && (
								<Button type="link" size="small" className="!px-1" onClick={() => setShowStagedDetail(v => !v)}>
									{t(showStagedDetail ? "system:config.stagedDetailCollapse" : "system:config.stagedDetailToggle")}
								</Button>
							)}
						</span>
					)}
					description={showStagedDetail && pendingLeaves.length > 0 && (
						<div>
							{pendingLeaves.slice(0, STAGED_DETAIL_CAP).map(({ section, leaf }) => (
								<div key={`${section}.${leaf.path}`} className="font-mono text-xs">{`${section}.${leaf.path} = ${displayValue(leaf)}`}</div>
							))}
							{pendingLeaves.length > STAGED_DETAIL_CAP && <div className="text-xs opacity-70">{t("system:config.listMore", { n: pendingLeaves.length - STAGED_DETAIL_CAP })}</div>}
						</div>
					)}
				/>
			)}
			{genLagging && genLagging.length > 0 && <Alert type="warning" showIcon message={t("system:config.workerLagBanner", { workers: genLagging.join(", ") })} />}
			<div className="flex flex-wrap gap-2">
				<Button type="primary" loading={staging} disabled={(!isLocalDirty && !localHasPendingNew) || staging} onClick={onStage}>{t("system:config.saveStage")}</Button>
				{/* 轮询期间 reload 禁用（二次点击防重入，§4.2 换代进行中）；写 busy 态三键同禁（终审 F5） */}
				<Button loading={reloading} disabled={!(isLocalDirty || staged) || reloading || mutating} onClick={onReload}>{t("system:config.reload")}</Button>
				<Button disabled={!staged || mutating} onClick={onRevert}>{t("system:config.revert")}</Button>
				{/* 矩阵条件 apply_status idle/staged；确认框盲操作明示（§4.3） */}
				<Button disabled={!(staged || data.apply_status === "idle") || mutating} onClick={onRollback}>{t("system:config.rollback")}</Button>
			</div>
		</div>
	);
}

export default function ConfigView() {
	const { t } = useTranslation();
	const { message } = App.useApp();
	const confirms = useConfigConfirms();
	const roles = useUserStore(s => s.roles);
	const isSuper = roles.includes("superadmin");
	// 段列表 Menu 的明/暗由 theme prop 显式决定（antd v6 Menu 不随 darkAlgorithm 自动切，
	// 框架 layout-menu/index.tsx:171 同口径）——暗黑模式下必须传 "dark"，否则白条。
	const { isDark } = usePreferences();
	const { state, loading } = useConfigLoad();
	// R4 数据源：DSN 模式 GET 摘要无 config_path（真机复核）——走匿名 health 端点
	const { data: configPath } = useQuery({ queryKey: ["system-config-path"], staleTime: 30_000, retry: false, queryFn: fetchSystemConfigPath });
	const queryClient = useQueryClient();
	const [current, setCurrent] = useState<string>();
	const [query, setQuery] = useState("");
	const [onlyModified, setOnlyModified] = useState(false);
	const [newKey, setNewKey] = useState("");
	const [staging, setStaging] = useState(false);
	// 终审 F5：写动作 busy 态（确认放行即置位，finally 复位）——防确认后到写返回前连点重入
	const [mutating, setMutating] = useState(false);
	const [auditOpen, setAuditOpen] = useState(false);
	// 保存暂存成功后的乐观置位：202 即真暂存，重 GET 失败不回退黄条（修复轮1），下轮 GET 修正
	const [stagedHint, setStagedHint] = useState(false);
	// §4.4 收敛轮询三态：reloading = 轮询进行中（换代进行中 tag + reload 禁用）；
	// genLagging = 混代 worker 警示（落后/超时保持）；gen409 = trigger 409「reload in
	// progress」（tag 常驻至下次收敛，全局 toast 已报勿双报）
	const [reloading, setReloading] = useState(false);
	const [genLagging, setGenLagging] = useState<string[]>();
	const [gen409, setGen409] = useState(false);
	// §4.4 restart_pending「N 段待重启」徽标（会话内持久化——keepAlive 存活，整页刷新丢失为已知限制）
	const [restartPending, setRestartPending] = useState<string[]>();
	// restart_pending 清除基线：触发前页面 loaded_at；fresh GET loaded_at 变化 = 进程重启证据
	// （generation 进程内计数、重启归零不可用作证据，§4.4 裁定）
	const restartBaselineRef = useRef<string | undefined>(undefined);
	// R8 新增段（本地草稿）：表配置模式下 doc 缺席的部署形态段（redis/es/blob/smtp/kafkas/
	// rabbits），以最小合法骨架进入视图与暂存；reload 生效后从草稿剔除（doc 接管）。
	const [addedSections, setAddedSections] = useState<Record<string, unknown>>({});
	// 收敛轮询期间本地脏态的活值（轮询 loop 闭包捕获的 isLocalDirty 会过期）
	const dirtyRef = useRef(false);
	// §4 点击定位到段+项：切段后滚动到段内首个脏行（ref 挂载即滚；stable 回调防每渲染重触发）
	const scrollFirstDirty = useCallback((el: HTMLDivElement | null) => el?.scrollIntoView?.({ block: "center" }), []);
	const data = state?.kind === "ok" ? state.data : undefined;
	const editor = useConfigEditor(data?.doc ?? {});
	const { edits, setEdit, restore, sectionDirtyCount, isLocalDirty, localDirtyCount, getDirtyPaths, clearEdits } = editor;

	useEffect(() => {
		dirtyRef.current = isLocalDirty;
	}, [isLocalDirty]);
	// §4.4 离开守卫（T14）：路由离开 / tabbar 关 tab / tabbar 刷新 / 浏览器刷新 同一草稿
	const discardDraft = useCallback(() => {
		clearEdits();
		setAddedSections({});
	}, [clearEdits]);
	// 离开守卫（R8）：新增段草稿同属未保存草稿（此处早于渲染期 hasPendingNew，按 state 现算）
	const pendingNewForGuard = Object.entries(addedSections).filter(
		([k]) => !(state?.kind === "ok" && k in state.data.doc),
	).length;
	useConfigLeaveGuard(isLocalDirty || pendingNewForGuard > 0, discardDraft);
	// loaded_at 缺位（0.2.2 DSN）时以 worker pid 集合为进程重启签名
	function bootSignature(d: SystemConfigData): string {
		return d.loaded_at != null ? `t:${d.loaded_at}` : `p:${(d.workers ?? []).map(w => w.pid).join(",")}`;
	}
	// 缓存流经的 fresh GET（轮询 invalidate / 重聚焦 refetch）统一在此观测 restart_pending 清除
	useEffect(() => {
		if (!restartPending?.length || state?.kind !== "ok")
			return;
		if (restartBaselineRef.current !== undefined && bootSignature(state.data) !== restartBaselineRef.current)
			setRestartPending(undefined);
	}, [state, restartPending]);

	if (loading)
		return <div className="flex h-full items-center justify-center"><Spin /></div>;
	if (!state || state.kind === "yaml")
		return <Empty className="mt-16" description={t("system:config.yamlModeHint")} />;
	if (state.kind === "error")
		return <Alert className="mt-8" type="error" showIcon message={t("system:config.loadFailed")} description={state.msg} />;

	const doc = state.data.doc;
	const cfg = state.data;
	const sections = Object.keys(doc);
	// R8：新增段草稿并入视图段集（doc 接管后自动剔除）
	const pendingNewSections = Object.fromEntries(
		Object.entries(addedSections).filter(([k]) => !sections.includes(k)),
	);
	const viewSections = [...sections, ...Object.keys(pendingNewSections)];
	const hasPendingNew = Object.keys(pendingNewSections).length > 0;
	// 单段切换（§4 定稿）：current 失效（doc 变化/未选）时回落第一段
	const active = current && viewSections.includes(current) ? current : sections[0];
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
	// R8：新增草稿段以骨架为叶基准（doc 未接管前）
	let leaves = mergedLeaves(flattenLeaves(doc[showSection] ?? pendingNewSections[showSection]), sectionEdits);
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
	// R3 添加键泛化（vars + db，docs/prd/20261216-1030 §R3）。db 段键=数据库名、值须为合法
	// DSN——默认 "" 会让新 worker 启动即崩（open db: unknown scheme）→ rollout 回滚
	// （真机 E2E 实锤），故 db 默认给合法无害的 memory://，用户落库前改真 DSN。
	const canAddKey = showSection === "vars" || showSection === "db" || showSection in pendingNewSections;
	function addKey(): void {
		setEdit(showSection, newKey.trim(), showSection === "db" ? "memory://" : "");
		setNewKey("");
	}
	// R8 添加段：骨架入本地草稿并切至该段（可继续逐键编辑后随暂存/reload 生效）
	function addSection(section: string): void {
		setAddedSections(prev => ({ ...prev, [section]: structuredClone(ADDABLE_SECTIONS[section]) }));
		setCurrent(section);
		setQuery("");
		setOnlyModified(false);
	}
	// 裁定 A：逐段 buildSectionPatch（GET 段值 + edits 深合并，未触碰含 masked 原样回传），
	// 多段 edits 合并为一个 patch 对象；edits 空段返回 null 不进 patch
	function buildPatch(): Record<string, unknown> {
		const patch: Record<string, unknown> = {};
		for (const [section, pathEdits] of Object.entries(edits)) {
			const merged = buildSectionPatch(doc[section] ?? addedSections[section], pathEdits);
			if (merged)
				patch[section] = merged;
		}
		// R8 新增段：未触碰键也须随 patch 落库（「块存在即启用」语义面），骨架即基线
		for (const [section, skeleton] of Object.entries(pendingNewSections)) {
			if (!(section in patch)) {
				const merged = buildSectionPatch(skeleton, edits[section] ?? {});
				if (merged)
					patch[section] = merged;
			}
		}
		return patch;
	}
	// 页面 last-known 二元组（§4.4）：stagedHint 乐观窗口期以页面信念（staged）为 last-known，
	// 防重 GET 已回 staged 时的假性 mismatch
	function lastKnownTuple(): { generation: number, apply_status: string } {
		return { generation: cfg.generation, apply_status: cfg.apply_status === "staged" || stagedHint ? "staged" : cfg.apply_status };
	}
	// §4.4 写前复核（PUT 前双侧之一）：重拉 GET 对比 (generation, apply_status)；
	// mismatch → 确认框把关（取消不发请求）；复核 GET 失败不阻塞写——此时零复核防线，
	// PUT 直接 last-writer-wins（服务端 409 只报 reload-in-progress，不兜暂存冲突）
	async function precheckWrite(): Promise<boolean> {
		let fresh: SystemConfigData | undefined;
		try {
			fresh = await fetchSystemConfig();
		}
		catch {
			return true;
		}
		// restart_pending 清除观测（§4.4：loaded_at 变化 = 进程重启证据；幂等置空）
		if (fresh && restartBaselineRef.current !== undefined && bootSignature(fresh) !== restartBaselineRef.current)
			setRestartPending(undefined);
		if (!fresh || !recheckMismatch(lastKnownTuple(), fresh))
			return true;
		if (!(await confirms.confirmMismatch()))
			return false;
		// 外部代际变化 + 本地草稿（§4.4）：mismatch 门已过 → 保留/丢弃草稿；
		// 丢弃 = 清草稿 + 刷新并中止本次写（后续动作以刷新后的服务端为准）
		if ((isLocalDirty || hasPendingNew) && fresh.generation !== cfg.generation && !(await confirms.confirmExternalGen())) {
			discardDraft();
			// T13 移交钉：discard 后按真·新 GET 重算暂存信念（外部代际可能带来/撤走他人暂存；
			// 复用 handleStage 的 after 恒等比对姿势——fallback 保留旧对象时不动）
			const before = queryClient.getQueryData<LoadState>(["system-config"]);
			await queryClient.invalidateQueries({ queryKey: ["system-config"] });
			const after = queryClient.getQueryData<LoadState>(["system-config"]);
			if (after && after !== before && after.kind === "ok")
				setStagedHint(after.data.apply_status === "staged");
			return false;
		}
		return true;
	}
	// invalidate 后读最新 GET 缓存；isFresh=false 表示重 GET 失败回退了上一份好数据
	async function refetchConfig(): Promise<{ data: SystemConfigData, isFresh: boolean } | undefined> {
		const before = queryClient.getQueryData<LoadState>(["system-config"]);
		await queryClient.invalidateQueries({ queryKey: ["system-config"] });
		const after = queryClient.getQueryData<LoadState>(["system-config"]);
		return after?.kind === "ok" ? { data: after.data, isFresh: after !== before } : undefined;
	}
	// §4.3/§6.3 快照恢复：确认 → 并发复核 → 整份脱敏 doc 直传 PUT（oj 还原 ******）→
	// 清草稿 + 刷缓存 + 记 restore 行；写失败由全局 toast 报告并保留抽屉状态
	async function handleRestoreSnapshot(row: ConfigAuditRow): Promise<boolean> {
		const snapshot: RestoreSnapshot = { operator: row.username, time: row.created_at, generation: row.generation };
		if (!(await confirms.confirmRestore(snapshot)))
			return false;
		if (!(await precheckWrite()))
			return false;
		try {
			const sha256Before = cfg.sha256;
			await rewriteSystemConfigDoc(row.doc_snapshot);
			// 整份回写立即生效（非暂存），清本地草稿与 staged 乐观信念
			clearEdits();
			setStagedHint(false);
			const res = await refetchConfig();
			// await 吞错后的审计 POST：抽屉收到 true 后再 refetch 才能读到刚写入的 restore 行
			await recordAudit({
				action: "restore",
				generation: res?.isFresh ? res.data.generation : cfg.generation,
				sha256Before,
				sha256After: res?.isFresh ? res.data.sha256 : "",
				patchKeys: [],
				// 重 GET 失败时缓存仍是恢复前旧 doc，快照回退为本次恢复的 row.doc_snapshot；
				// 终审 Minor #1：DSN 模式上游 GET 不脱敏——快照行落审计前统一打码
				docSnapshot: maskAuditSnapshot(cfg.doc, (res?.isFresh ? res.data.doc : row.doc_snapshot) as Record<string, unknown>),
			});
			message.success(t("system:config.restoreDone"));
			return true;
		}
		catch {
			return false;
		}
	}
	async function handleStage(): Promise<void> {
		// §4.3 危险段输入段名确认（不符拒闭弹窗不发 PUT；取消亦不发）
		const dangerSections = Object.keys(edits).filter(s => DANGER_SECTIONS.has(s));
		if (dangerSections.length > 0 && !(await confirms.confirmDangerStage(dangerSections)))
			return;
		if (!(await precheckWrite()))
			return;
		setStaging(true);
		try {
			const patch = buildPatch();
			const patchKeys = [...dirtyMap].flatMap(([s, paths]) => [...paths].map(p => `${s}.${p}`));
			const sha256Before = cfg.sha256;
			const stagedRes = await stageSystemConfig(patch);
			// 终审 F2：staged=false = 服务端未确认暂存——中止：保留草稿，不置黄条/不刷缓存/不记审计
			if (!stagedRes.staged) {
				message.error(t("system:config.stageFailed"));
				return;
			}
			// 成功后本地态并入「服务端已暂存」：清草稿 + 重新 GET（apply_status 以服务端为真源）；
			// 乐观置位防「重 GET 失败停在 idle」的黄条失败窗口（202 已真暂存），下轮 GET 修正
			clearEdits();
			setStagedHint(true);
			const res = await refetchConfig();
			// 仅信真·新 GET（fallback 保留旧对象时恒等）——fresh 且 idle 才撤黄条
			if (res?.isFresh)
				setStagedHint(res.data.apply_status === "staged");
			const fresh = res?.data;
			recordAudit({
				action: "stage",
				generation: fresh?.generation ?? cfg.generation,
				sha256Before,
				sha256After: fresh?.sha256 ?? "",
				patchKeys,
				// 快照语义钉：暂存不改 committed doc，快照取「暂存后目标 doc」（before doc + 整段 patch 合并）；
				// 终审 F3：基线打码键/密钥名键落快照前脱敏，防明文输入进审计库
				docSnapshot: maskAuditSnapshot(doc, { ...doc, ...patch }),
			});
		}
		catch {
			// 写动词非 silentError：400/409 已由全局 toast 报告（§4.5），页面保留草稿不重复弹
		}
		finally {
			setStaging(false);
		}
	}
	// §4.4 收敛轮询：trigger 后轮询 GET（1.5s 间隔 / 10 轮上限 ~15s）至 workers 全等
	// 目标代 → 撤黄条转绿 message；单 worker 落后或超时 → 保持「worker N 未跟上代」警示。
	// 轮询 GET 发现非预期代际（≠ 目标代）且本地有草稿 → 外部代际变化弹窗（§4.4）
	async function pollConvergence(target: number): Promise<boolean> {
		setReloading(true);
		let lagging: string[] = [];
		let sawOk = false;
		for (let round = 0; round < POLL_MAX_ROUNDS; round++) {
			await queryClient.invalidateQueries({ queryKey: ["system-config"] });
			const st = queryClient.getQueryData<LoadState>(["system-config"]);
			if (st?.kind === "ok") {
				sawOk = true;
				const fresh = st.data;
				if (fresh.generation !== target && dirtyRef.current && !(await confirms.confirmExternalGen())) {
					clearEdits(); // 丢弃并刷新：草稿清空，服务端以缓存刷新为准，轮询继续
					setStagedHint(fresh.apply_status === "staged"); // T13 移交钉：discard 后重算暂存信念
				}
				// 0.2.2 worker 代际随进程重启独立递增（可为 target+1），仅小于目标代才算落后；
				// 终审 F5：workers 空/缺位（0.2.2 DSN 辅助信号形态）以顶层代际达标判收敛——
				// 陈旧缓存（GET 失败回退旧 ok 数据）workers 可能也空，不得凭空 workers 误判收敛
				const workers = fresh.workers ?? [];
				lagging = workers.filter(w => w.generation < target).map(w => `#${w.worker_index}`);
				if (lagging.length === 0 && (workers.length > 0 || fresh.generation >= target)) {
					setReloading(false);
					setGenLagging(undefined);
					setGen409(false);
					setStagedHint(false); // 黄条转绿
					message.success(t("system:config.reloadConverged"));
					return true;
				}
				if (lagging.length > 0)
					setGenLagging(lagging);
			}
			await sleep(POLL_INTERVAL_MS);
		}
		// 超时：警示保持。全程无有效 ok 数据 → 收敛超时轻提示（终审 F5），不误置常驻 gen409；
		// 拿到过数据但未收敛 → 落后 banner 常驻，无 worker 可列时以「换代进行中」tag 兜底
		setReloading(false);
		if (!sawOk)
			message.warning(t("system:config.convergeTimeout"));
		else if (lagging.length === 0)
			setGen409(true);
		return false;
	}
	// §4.2/§4.3 reload：确认框清单含本地脏项 + pending 实际内容；stage-then-trigger →
	// 收敛轮询（workers 逐 worker generation）；409「reload in progress」→ 头部换代进行中态
	async function handleReload(): Promise<void> {
		// 清单数据源（pending 实际内容）+ reload 前复核（§4.4 双侧之二）合一的 fresh GET
		let fresh: SystemConfigData;
		try {
			fresh = await fetchSystemConfig();
		}
		catch {
			// silentError：全局 toast 不弹（T12 移交①），页面补轻提示
			message.warning(t("system:config.reloadPrecheckFailed"));
			return;
		}
		if (restartBaselineRef.current !== undefined && bootSignature(fresh) !== restartBaselineRef.current)
			setRestartPending(undefined);
		const mismatch = recheckMismatch(lastKnownTuple(), fresh);
		if (mismatch && !(await confirms.confirmMismatch()))
			return;
		// 外部代际变化 + 本地草稿（§4.4）：丢弃 = 清草稿 + 刷新并中止本次 reload
		if ((isLocalDirty || hasPendingNew) && fresh.generation !== cfg.generation && !(await confirms.confirmExternalGen())) {
			discardDraft();
			// T13 移交钉：discard 后按真·新 GET 重算暂存信念（同 precheckWrite 姿势）
			const before = queryClient.getQueryData<LoadState>(["system-config"]);
			await queryClient.invalidateQueries({ queryKey: ["system-config"] });
			const after = queryClient.getQueryData<LoadState>(["system-config"]);
			if (after && after !== before && after.kind === "ok")
				setStagedHint(after.data.apply_status === "staged");
			return;
		}
		if (!(await confirms.confirmReload({ doc, edits, dirtyPaths: dirtyMap, pending: fresh.pending, generation: fresh.generation, mismatch })))
			return;
		// 终审 F5：确认放行即 busy，防确认后到 trigger/轮询返回前连点重入
		setMutating(true);
		try {
			// 并发 mismatch 经用户确认放行时，以本次复核的 fresh 为 reload 前基线（而非旧闭包 cfg）
			const sha256Before = fresh.sha256;
			const baseGen = fresh.generation;
			const baseDoc = fresh.doc;
			// 改动键集：本地草稿叶路径；纯服务端暂存 reload 则取 fresh.pending 中相对 committed doc 真正变化的叶路径
			const patchKeys = isLocalDirty
				? [...dirtyMap].flatMap(([s, paths]) => [...paths].map(p => `${s}.${p}`))
				: Object.entries(fresh.pending).flatMap(([s, v]) => flattenLeaves(v)
					.filter(l => !Object.is((fresh.doc[s] as Record<string, unknown> | undefined)?.[l.path], l.value))
					.map(l => `${s}.${l.path}`));
			// 本地脏自动先暂存（用户已在确认框拍板清单，危险段不再二次输入段名）；
			// 终审 F2：staged=false = 服务端未确认暂存——中止 reload（零 trigger/零审计），草稿保留
			if (isLocalDirty) {
				const stagedRes = await stageSystemConfig(buildPatch());
				if (!stagedRes.staged) {
					message.error(t("system:config.stageFailed"));
					return;
				}
				clearEdits();
				setStagedHint(true);
			}
			const result = await triggerSystemConfig();
			// §4.4 restart_pending：段级待重启徽标（基线 = 触发前页面 loaded_at）
			restartBaselineRef.current = bootSignature(fresh);
			setRestartPending(result?.restart_pending ?? []);
			message.success(t("system:config.reloadTriggered"));
			const targetGen = result?.generation ?? baseGen + 1;
			const converged = await pollConvergence(targetGen);
			// pollConvergence 末轮已 invalidate 刷新缓存，直接读缓存避免多发一次 GET；
			// 未收敛或代际仍非目标代时不把旧/半生效缓存冒充 reload 后快照
			const cached = queryClient.getQueryData<LoadState>(["system-config"]);
			const after = converged && cached?.kind === "ok" && cached.data.generation === targetGen ? cached.data : undefined;
			recordAudit({
				action: "reload",
				generation: after?.generation ?? targetGen,
				sha256Before,
				sha256After: after?.sha256 ?? "",
				patchKeys,
				// 终审 Minor #1：DSN 模式上游 GET 不脱敏——快照行（收敛后 doc 或触发前基线）落审计前统一打码
				docSnapshot: maskAuditSnapshot(baseDoc, after?.doc ?? baseDoc),
			});
		}
		catch (err) {
			// 409「reload in progress」：全局 toast 已报（勿双报），页面置换代进行中态不误报成功；
			// 其余写动词错误由全局 toast 报告，页面不双报
			if ((err as { response?: { status?: number } })?.response?.status === 409)
				setGen409(true);
		}
		finally {
			setMutating(false);
		}
	}
	async function handleRevert(): Promise<void> {
		if (!(await confirms.confirmRevert()))
			return;
		setMutating(true); // 终审 F5：确认放行即 busy，写返回 finally 复位
		try {
			const sha256Before = cfg.sha256;
			await revertSystemConfig();
			// §4.3 明示语义：撤销暂存同时清空本地草稿
			clearEdits();
			setStagedHint(false);
			const fresh = (await refetchConfig())?.data;
			recordAudit({
				action: "revert",
				generation: fresh?.generation ?? cfg.generation,
				sha256Before,
				sha256After: fresh?.sha256 ?? "",
				patchKeys: [],
				// 终审 Minor #1：DSN 模式上游 GET 不脱敏——快照行落审计前统一打码
				docSnapshot: maskAuditSnapshot(cfg.doc, fresh?.doc ?? cfg.doc),
			});
			message.success(t("system:config.revertDone"));
		}
		catch {
			// 409（reload in progress）等由全局 toast 透传，页面不双报
		}
		finally {
			setMutating(false);
		}
	}
	async function handleRollback(): Promise<void> {
		const from = cfg.generation;
		if (!(await confirms.confirmRollback(from, from + 1)))
			return;
		setMutating(true); // 终审 F5：确认放行即 busy，写返回 finally 复位
		try {
			const sha256Before = cfg.sha256;
			const res = await rollbackSystemConfig();
			// 终审 F1：oj 0.2.2 实测 rollback 同时清空服务端 pending——本地草稿与暂存信念同步清（对齐 handleRevert）
			clearEdits();
			setStagedHint(false);
			const post = await refetchConfig();
			recordAudit({
				action: "rollback",
				generation: post?.isFresh ? post.data.generation : (res?.generation ?? cfg.generation),
				sha256Before,
				sha256After: post?.isFresh ? post.data.sha256 : "",
				patchKeys: [],
				// 终审 Minor #1：DSN 模式上游 GET 不脱敏——快照行落审计前统一打码（回滚行与 reload/revert/restore 同形）
				docSnapshot: maskAuditSnapshot(cfg.doc, post?.isFresh ? post.data.doc : cfg.doc),
			});
			message.success(t("system:config.rollbackDone"));
		}
		catch {
			// 409（reload in progress）等由全局 toast 透传，页面不双报
		}
		finally {
			setMutating(false);
		}
	}

	return (
		<div className="flex h-full flex-col">
			{!isSuper && <Alert className="mb-2" type="info" showIcon message={t("system:config.readonlyNotice")} />}
			<div className="mb-2 flex items-center gap-2">
				<span className="text-base font-medium">{t("system:config.title")}</span>
				<Tag>{`gen ${state.data.generation}`}</Tag>
				<Tag color={statusColor(state.data.apply_status)}>{state.data.apply_status}</Tag>
				{restartPending && restartPending.length > 0 && <Tag color="orange" data-testid="restart-pending-badge">{t("system:config.restartPendingBadge", { n: restartPending.length })}</Tag>}
				{(reloading || gen409) && <Tag color="gold">{t("system:config.reloadInProgressTag")}</Tag>}
				<span className="flex-1" />
				<Input
					allowClear
					className="w-56"
					placeholder={t("system:config.searchPlaceholder")}
					value={query}
					onChange={e => setQuery(e.target.value)}
				/>
				<Checkbox checked={onlyModified} onChange={e => setOnlyModified(e.target.checked)}>{t("system:config.onlyModified")}</Checkbox>
				{isSuper && <Button onClick={() => setAuditOpen(true)}>{t("system:config.auditButton")}</Button>}
				{isSuper && <SiteInfo data={state.data} />}
			</div>
			<div className="flex min-h-0 flex-1 gap-4">
				<div className="flex w-44 shrink-0 flex-col">
					<Menu
						mode="inline"
						theme={isDark ? "dark" : "light"}
						className="min-h-0 flex-1 overflow-auto"
						selectedKeys={[showSection]}
						items={viewSections.map((s) => {
							const label = DANGER_SECTIONS.has(s) ? `⚠ ${s}` : s;
							// 查询命中徽标 × 脏徽标并存合并为单徽标（T11 移交钉）：查询态显示命中数（含 0），非查询态显示脏数；
							// 新增草稿段无计数（doc 未接管）
							const n = s in pendingNewSections ? undefined : (counts ? counts[s] : sectionDirtyCount(s));
							return { key: s, label: n === undefined ? label : counts || n > 0 ? `${label} (${n})` : label };
						})}
						onClick={({ key }) => setCurrent(key)}
					/>
					<Dropdown
						menu={{
							items: Object.keys(ADDABLE_SECTIONS)
								.filter(s => !sections.includes(s) && !(s in pendingNewSections))
								.map(s => ({ key: s, label: s })),
							onClick: ({ key }) => addSection(key),
						}}
						trigger={["click"]}
					>
						<Button block size="small" className="mt-1 mb-2 shrink-0" data-testid="config-add-section">
							＋
							{" "}
							{t("system:config.addSectionButton")}
						</Button>
					</Dropdown>
				</div>
				<div className="min-w-0 flex-1 overflow-auto">
					{/* R4（docs/prd/20261216-1030 §R4）：db 段只读 DSN 行——GET 摘要无 config_path
						    （真机复核），取匿名 health 端点；userinfo 型 DSN 由 oj 侧打码，缺位显「—」 */}
					{showSection === "db" && (
						<div className="mb-2 flex items-center gap-3 py-1" data-testid="config-db-dsn">
							<span className="w-64 shrink-0 truncate font-mono text-xs">{t("system:config.dbDsnLabel")}</span>
							<Input readOnly value={configPath ?? "—"} aria-label="config-dsn" className="min-w-0 flex-1 font-mono text-xs" />
						</div>
					)}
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
									section={showSection}
									query={query}
									editable={isSuper}
									edit={sectionEdits[leaf.path]}
									onEdit={v => setEdit(showSection, leaf.path, v)}
									onRestore={() => restore(showSection, leaf.path)}
									// R3：vars 全量可删；db 仅「本次新增键」可删（已有键删除不开，保守面）
									onDelete={showSection === "vars" || (showSection === "db" && !(doc[showSection] as Record<string, unknown> | undefined)?.[leaf.path]) ? () => setEdit(showSection, leaf.path, null) : undefined}
								/>
							</div>
						))}
					{canAddKey && isSuper && (
						<div className="mt-2 flex items-center gap-2" data-testid="config-add-key">
							<Input
								allowClear
								className="w-64"
								placeholder={t("system:config.newKeyPlaceholder")}
								value={newKey}
								onChange={e => setNewKey(e.target.value)}
							/>
							<Button disabled={!newKey.trim()} onClick={addKey}>{t("system:config.addKey")}</Button>
						</div>
					)}
				</div>
			</div>
			{/* 动作条插槽：只读层不渲染（§3 只读门）；确认矩阵五流 T12 接线，收敛轮询/409 T13 接线 */}
			<div id="config-actionbar-slot">
				{isSuper && <ActionBar data={state.data} staged={state.data.apply_status === "staged" || stagedHint} isLocalDirty={isLocalDirty} localHasPendingNew={hasPendingNew} localCount={localDirtyCount} staging={staging} reloading={reloading} mutating={mutating} genLagging={genLagging} onStage={() => handleStage()} onReload={() => handleReload()} onRevert={() => handleRevert()} onRollback={() => handleRollback()} />}
			</div>
			{isSuper && <ConfigAuditDrawer open={auditOpen} onClose={() => setAuditOpen(false)} onRestore={handleRestoreSnapshot} />}
		</div>
	);
}
