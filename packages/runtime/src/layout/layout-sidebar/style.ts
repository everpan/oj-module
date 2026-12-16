import { createUseStyles } from "react-jss";

/**
 * 框架既有滚动条配色约定（同 basic-table/styles.ts）：
 * 明亮 #eaeaea / 暗黑 #909399。底槽为原生 overflow-y-auto，
 * 暗黑模式下浏览器原生滚动条默认呈白色，这里显式指定颜色。
 */
export const useStyles: (data?: any) => Record<"bottomMenu", string> = createUseStyles(({ isDark }) => {
	return {
		bottomMenu: {
			"scrollbar-width": "thin",
			"scrollbar-color": isDark ? "#909399 transparent" : "#eaeaea transparent",
		},
	};
});
