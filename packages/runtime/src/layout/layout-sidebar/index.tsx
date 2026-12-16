import { theme as antdTheme, ConfigProvider } from "antd";
import { Scrollbar } from "#src/components/scrollbar";

import { usePreferences } from "#src/hooks/use-preferences";
import { cn } from "#src/utils/cn";

import LayoutMenu from "../layout-menu";
import { useMenu } from "../layout-menu/use-menu";
import { Logo } from "../widgets/logo";
import { SiderTrigger } from "../widgets/sider-trigger";
import { useStyles } from "./style";

export interface LayoutSidebarProps {
	children?: React.ReactNode
	computedSidebarWidth: number
}

export default function LayoutSidebar({ children, computedSidebarWidth }: LayoutSidebarProps) {
	const { sidebarCollapsed, sidebarTheme, isDark } = usePreferences();
	const { bottomNavItems, handleMenuSelect } = useMenu();
	const classes = useStyles();
	const {
		token: { Menu },
	} = antdTheme.useToken();

	const isFixedDarkTheme = isDark || sidebarTheme === "dark";

	return (
		<ConfigProvider
			theme={{
				algorithm: isFixedDarkTheme
					? antdTheme.darkAlgorithm
					: antdTheme.defaultAlgorithm,
			}}
		>
			<aside
				style={
					{
						// 一个像素的 border
						width: computedSidebarWidth + 1,
						backgroundColor: isFixedDarkTheme ? Menu?.darkItemBg : Menu?.itemBg,
						boxShadow: "3px 0 5px 0 rgb(29, 35, 41, 0.05)",
					}
				}
				className="fixed top-0 bottom-0 left-0 flex flex-col overflow-x-hidden overflow-y-auto transition-all border-r border-r-colorBorderSecondary"
			>
				<Logo sidebarCollapsed={sidebarCollapsed} />
				{/* 底部菜单超高时至少保留一个主菜单项的滚动视口。
				 * autoHide=false：上方菜单被底部展开挤压溢出时，滚动条常显，
				 * 用户才能发现并滚动到被遮挡的菜单项（否则 autoHide 下无滚动条）。 */}
				<div className="flex-1 min-h-10 overflow-hidden">
					<Scrollbar autoHide={false}>
						{children}
					</Scrollbar>
				</div>
				{
					/* 底部固定区菜单（order < 0，2026-10-20）：pin 在主菜单之后、
					 * SiderTrigger 之上；空表不渲染占位。
					 *
					 * 关键：底槽最多占侧栏一半高度。2026-12-16 真机——系统管理全展开
					 * （框架管理 11 个子页）会把底槽撑到 540px，无上限时 flex 把主菜单
					 * 压到 min-h-10（40px），SimpleBar 的滚动条在 40px 视口里不可用，
					 * 用户看不到也选不到上方主菜单。封顶后底槽自身滚动，主菜单恒留
					 * 约半屏可视区（≥112px @400px 视口），滚动条与选择都恢复。 */
					bottomNavItems.length > 0
						? (
							<div className={cn(sidebarCollapsed ? "shrink-0" : "min-h-0 max-h-[50%] overflow-y-auto", classes.bottomMenu)}>
								<LayoutMenu
									autoExpandCurrentMenu
									menus={bottomNavItems}
									handleMenuSelect={handleMenuSelect}
								/>
							</div>
						)
						: null
				}
				<SiderTrigger />
			</aside>
		</ConfigProvider>
	);
}
