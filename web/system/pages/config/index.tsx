// 配置管理页骨架（T8）：浏览视图在 T9 实现，本页先渲染最小空壳占位。
import { BasicContent } from "@oj-module/runtime";
import { useTranslation } from "react-i18next";

export default function ConfigPage() {
	const { t } = useTranslation();
	return (
		<BasicContent className="h-full">
			<div className="text-base font-medium">{t("system:config.title")}</div>
		</BasicContent>
	);
}
