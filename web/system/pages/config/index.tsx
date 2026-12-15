// 配置管理页（T8 骨架 + T9 浏览视图）。
import { BasicContent } from "@oj-module/runtime";

import ConfigView from "./config-view";

export default function ConfigPage() {
	return (
		<BasicContent className="h-full">
			<ConfigView />
		</BasicContent>
	);
}
