import type { SystemPermissionsGetData } from "../../__client";
import { Checkbox, Typography } from "antd";
import { useTranslation } from "react-i18next";

type PermRow = SystemPermissionsGetData[number];

export interface PermissionPickerProps {
	perms: PermRow[]
	/** 受控整集选中项（兼容 antd Form.Item 注入的 value/onChange） */
	value?: string[]
	onChange?: (next: string[]) => void
}

/**
 * 权限点按模块分组勾选器（布局沿用成员资格页 users/roles.tsx 的分组 Checkbox.Group）。
 * 已废弃权限点置灰不可新勾，但已绑定的保留可取消勾选（摘掉即撤销）。
 */
export default function PermissionPicker({ perms, value = [], onChange }: PermissionPickerProps) {
	const { t } = useTranslation();
	const groups = new Map<string, PermRow[]>();
	for (const p of perms) {
		const list = groups.get(p.module) ?? [];
		list.push(p);
		groups.set(p.module, list);
	}

	return (
		<div style={{ maxHeight: 320, overflowY: "auto" }}>
			{[...groups.entries()].map(([mod, rows]) => {
				const codes = new Set(rows.map(r => r.code));
				return (
					<div key={mod} style={{ marginBottom: 8 }}>
						<Typography.Text strong>{mod}</Typography.Text>
						<div style={{ paddingLeft: 12, paddingTop: 4 }}>
							<Checkbox.Group
								style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px" }}
								options={rows.map(p => ({
									label: `${p.title_key ? t(p.title_key, { defaultValue: p.code }) : p.code}${p.deprecated ? ` (${t("system:rolesPage.deprecated")})` : ""}`,
									value: p.code,
									disabled: p.deprecated && !value.includes(p.code),
								}))}
								value={value.filter(v => codes.has(v))}
								onChange={vals => onChange?.([...value.filter(v => !codes.has(v)), ...(vals as string[])])}
							/>
						</div>
					</div>
				);
			})}
		</div>
	);
}
