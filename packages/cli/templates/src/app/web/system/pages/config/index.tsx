// 配置管理页（T8 骨架 + T9 浏览视图）。
import { BasicContent } from "@oj-module/runtime";

import ConfigView from "./config-view";

// 模板站模块构建（esbuild）无 Tailwind 编译器——手写工具类随模块 css 产物注入（20261216-0008）
import "./config-styles.css";

export default function ConfigPage() {
	return (
		<BasicContent className="h-full">
			<ConfigView />
		</BasicContent>
	);
}
