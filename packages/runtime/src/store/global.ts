import { create } from "zustand";

/**
 * @zh 应用的初始状态
 * @en Initial state of the application
 */
const defaultSiteTitle = import.meta.env.VITE_GLOB_APP_TITLE || "Omni Solutions";

const initialState = {
	/**
	 * @zh 全局加载动画是否显示
	 * @en Whether the global spinning animation is shown
	 */
	globalSpin: false,

	/**
	 * 站点标题（左侧菜单 / 双列侧栏 / 全屏布局展示）。
	 *
	 * 初值取构建期 `VITE_GLOB_APP_TITLE` 作兜底：首帧、匿名端点不可用、离线都不会空白。
	 * 运行期由宿主启动读 DB 的 `framework.site_title`（经匿名端点 `system/login-methods`
	 * 回传）调用 setSiteTitle 覆盖；站点设置页保存后即时覆盖。**DB 为权威，env 仅为兜底**。
	 */
	siteTitle: defaultSiteTitle,

	/**
	 * 站点首页路由：初值取构建期 `VITE_BASE_HOME_PATH`（宿主预构建为 `/home`），
	 * 运行期由宿主启动读匿名端点回传的 `framework.home_path` 覆盖，站点管理页保存即覆盖。
	 */
	homePath: import.meta.env.VITE_BASE_HOME_PATH || "/home",
};

const defaultHomePath = import.meta.env.VITE_BASE_HOME_PATH || "/home";

/** 首页路径前端统一校验与归一：非法返回 null，空串/纯空白返回 ""（调用方决定回落目标），合法去尾斜杠 */
export function normalizeHomePathInput(path: string | null | undefined): string | null {
	const trimmed = (path ?? "").trim();
	if (!trimmed)
		return "";
	if (!trimmed.startsWith("/") || trimmed.startsWith("//") || /[\s\\?#]/.test(trimmed))
		return null;
	return trimmed.replace(/\/+$/, "") || "/";
}

type GlobalState = typeof initialState;

interface GlobalAction {
	openGlobalSpin: () => void
	closeGlobalSpin: () => void
	/** 注入运行期站点标题；trim 后非空生效，空串/纯空白恢复默认标题 */
	setSiteTitle: (title: string) => void
	/** 注入运行期首页路由；空串恢复默认，非站内路径忽略 */
	setHomePath: (path: string) => void
};

export const useGlobalStore = create<GlobalState & GlobalAction>(set => ({
	...initialState,

	openGlobalSpin: () => {
		return set({
			globalSpin: true,
		});
	},

	closeGlobalSpin: () => {
		return set({
			globalSpin: false,
		});
	},

	setSiteTitle: (title: string) => {
		return set({ siteTitle: title.trim() || defaultSiteTitle });
	},

	setHomePath: (path: string) => {
		const normalized = normalizeHomePathInput(path);
		if (normalized === null)
			return;
		return set({ homePath: normalized || defaultHomePath });
	},

}));
