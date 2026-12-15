// 配置确认矩阵（T12，设计 §4.3）：五确认流经 App.useApp().modal，各返回 Promise<boolean>
// （true = 确认放行）。确认内容按矩阵逐项落键（i18n 双语）；列表行超 LIST_CAP 截断。
// hook 独立于组件文件（react-refresh 门禁），快照恢复流为占位（T16 接数据）。
import type { FlatLeaf } from "@oj-module/runtime";
import type { ReactNode } from "react";
import type { ConfigEdits } from "./config-filter";

import { displayValue, flattenLeaves } from "@oj-module/runtime";
import { Alert, App, Input } from "antd";
import { useTranslation } from "react-i18next";

export interface ReloadCtx {
	doc: Record<string, unknown>
	edits: ConfigEdits
	dirtyPaths: Map<string, Set<string>>
	pending: Record<string, unknown>
	generation: number
	mismatch: boolean
}

export interface RestoreSnapshot {
	operator?: string
	/** 审计行 created_at：epoch 毫秒（与 loaded_at 的 epoch 秒不同，T15 契约） */
	time?: number
	generation?: number
}

const LIST_CAP = 30;

// 新值展示：字符串带引号（区分 "true"/true），其余 JSON 形态
function fmtValue(v: unknown): string {
	return typeof v === "string" ? `"${v}"` : JSON.stringify(v);
}

function renderList(lines: string[], listMore: (n: number) => string): ReactNode {
	return (
		<div>
			{lines.slice(0, LIST_CAP).map(line => <div key={line} className="font-mono text-xs">{line}</div>)}
			{lines.length > LIST_CAP && <div className="text-xs opacity-70">{listMore(lines.length - LIST_CAP)}</div>}
		</div>
	);
}

// §4.4 页面 last-known 元组由调用方折算（stagedHint 乐观窗口以页面信念为准）
export function useConfigConfirms(): {
	confirmReload: (ctx: ReloadCtx) => Promise<boolean>
	confirmDangerStage: (sections: string[]) => Promise<boolean>
	confirmRollback: (from: number, to: number) => Promise<boolean>
	confirmRevert: () => Promise<boolean>
	confirmRestore: (snapshot: RestoreSnapshot) => Promise<boolean>
	confirmMismatch: () => Promise<boolean>
	confirmExternalGen: () => Promise<boolean>
} {
	const { modal } = App.useApp();
	const { t } = useTranslation();
	const c = (key: string, params?: Record<string, unknown>): string => t(`system:config.${key}`, params);
	const buttons = { okText: c("confirmOk"), cancelText: c("confirmCancel") };

	// 通用 ask：OK → true / 取消 → false（okText/cancelText 可覆盖默认「确定/取消」）
	function ask(opts: { title: string, content: ReactNode, okText?: string, cancelText?: string }): Promise<boolean> {
		return new Promise((resolve) => {
			modal.confirm({ ...buttons, ...opts, onOk: () => resolve(true), onCancel: () => resolve(false) });
		});
	}

	function confirmReload(ctx: ReloadCtx): Promise<boolean> {
		const dirtyLines: string[] = [];
		for (const [section, paths] of ctx.dirtyPaths) {
			for (const path of paths) {
				const v = ctx.edits[section]?.[path];
				dirtyLines.push(`${section}.${path} = ${v === null ? c("deleted") : fmtValue(v)}`);
			}
		}
		// 服务端 pending 实际内容（含其他会话暂存项）：复用 runtime displayValue（打码/JSON 形态）
		const pendingLines: string[] = [];
		for (const [section, val] of Object.entries(ctx.pending)) {
			for (const leaf of flattenLeaves(val) as FlatLeaf[])
				pendingLines.push(`${section}.${leaf.path} = ${displayValue(leaf)}`);
		}
		return ask({
			title: c("reloadTitle"),
			content: (
				<div className="flex flex-col gap-1 text-sm">
					<div>{c("reloadEffective")}</div>
					<div>{c("reloadTargetGen", { from: ctx.generation, to: ctx.generation + 1 })}</div>
					{dirtyLines.length > 0 && (
						<div>
							<div>{c("reloadDirtyList")}</div>
							{renderList(dirtyLines, n => c("listMore", { n }))}
						</div>
					)}
					{pendingLines.length > 0 && (
						<div>
							<div>{c("reloadPendingList")}</div>
							{renderList(pendingLines, n => c("listMore", { n }))}
						</div>
					)}
					<Alert className="mt-1" type="warning" showIcon message={c("reloadRestartWarn")} />
					{ctx.mismatch && <Alert type="error" showIcon message={c("mismatchBadge")} />}
				</div>
			),
		});
	}

	// 危险段输入段名确认：段名不符时确定钮禁用（不发 PUT，§4.3 对齐 oj reset-<名> 交互）
	// shortcut: 多危险段取字典序首个作输入锚点（内容列全部段）；逐段输入留待真机反馈再加
	function confirmDangerStage(sections: string[]): Promise<boolean> {
		const anchor = [...sections].sort()[0];
		return new Promise((resolve) => {
			let typed = "";
			const inst = modal.confirm({
				...buttons,
				title: c("dangerStageTitle"),
				okButtonProps: { disabled: true },
				content: (
					<div className="flex flex-col gap-2 text-sm">
						<div>{c("dangerStageDesc", { sections: sections.join(", "), section: anchor })}</div>
						<Input
							aria-label={c("dangerStagePlaceholder")}
							placeholder={c("dangerStagePlaceholder")}
							autoFocus
							onChange={(e) => {
								typed = e.target.value;
								inst.update({ okButtonProps: { disabled: typed.trim() !== anchor } });
							}}
						/>
					</div>
				),
				onOk: () => resolve(true),
				onCancel: () => resolve(false),
			});
		});
	}

	const confirmRollback = (from: number, to: number): Promise<boolean> =>
		ask({ title: c("rollbackTitle"), content: <div className="text-sm">{c("rollbackDesc", { from, to })}</div> });

	const confirmRevert = (): Promise<boolean> =>
		ask({ title: c("revertTitle"), content: <div className="text-sm">{c("revertDesc")}</div> });

	// 快照恢复确认（T16 接数据）：动作者/时间（epoch 毫秒）/generation 元信息 + 整份回写明示
	const confirmRestore = (snapshot: RestoreSnapshot): Promise<boolean> => {
		const meta = c("restoreMeta", {
			operator: snapshot.operator ?? "—",
			time: snapshot.time === undefined ? "—" : new Date(snapshot.time).toLocaleString(),
			generation: snapshot.generation ?? "—",
		});
		return ask({ title: c("restoreTitle"), content: (
			<div className="flex flex-col text-sm">
				<div>{c("restoreDesc")}</div>
				<div>{meta}</div>
				{/* 终审 F3：快照脱敏语义明示——密钥在快照中为 ******，恢复不会回退已轮换密钥 */}
				<div>{c("restoreMaskHint")}</div>
			</div>
		) });
	};

	const confirmMismatch = (): Promise<boolean> =>
		ask({ title: c("mismatchTitle"), content: <div className="text-sm">{c("mismatchContent")}</div> });

	// §4.4 外部代际变化 + 本地草稿：true = 保留草稿 / false = 丢弃并刷新（不静默清空）
	const confirmExternalGen = (): Promise<boolean> =>
		ask({
			title: c("externalGenTitle"),
			okText: c("externalGenKeep"),
			cancelText: c("externalGenDiscard"),
			content: <div className="text-sm">{c("externalGenContent")}</div>,
		});

	return { confirmReload, confirmDangerStage, confirmRollback, confirmRevert, confirmRestore, confirmMismatch, confirmExternalGen };
}
