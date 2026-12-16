import type { Props as SimplebarProps } from "simplebar-react";

import { useEffect, useRef } from "react";
import { createUseStyles } from "react-jss";

import SimpleBar from "simplebar-react";

import { cn } from "#src/utils/cn";

/**
 * 滚动条配色沿用框架现有约定（同 basic-table/styles.ts）：
 * 明亮模式 #eaeaea，暗黑模式 #909399，由 JSSThemeProvider 注入的 isDark 决定。
 * global.css 不再硬编码颜色，避免暗黑模式下滚动条呈亮白。
 */
const useStyles: (data?: any) => Record<"scrollbar", string> = createUseStyles(({ isDark }) => {
	return {
		scrollbar: {
			"& .simplebar-scrollbar::before": {
				backgroundColor: isDark ? "#909399" : "#eaeaea",
			},
		},
	};
});

/**
 * @see https://github.com/Grsmto/simplebar/tree/master/packages/simplebar-react
 */
export function Scrollbar({ children, autoHide = true, ...other }: SimplebarProps) {
	const classes = useStyles();
	const instanceRef = useRef<any>(null);
	const scrollableNodeRef = useRef<HTMLElement | null>(null);

	/**
	 * SimpleBar 自带 ResizeObserver 只看盒子尺寸、MutationObserver 只看 childList，
	 * 两者都漏掉 antd 子菜单「动画式」增高：节点早已在 DOM、靠 inline style 把 height
	 * 从 0 动画到全高，盒子尺寸不变、也无子节点增删，于是 SimpleBar 一直认为不溢出，
	 * track 保持 hidden（真机：底槽展开后再开「方案市场」，子菜单被遮挡却无滚动条）。
	 *
	 * 这里额外监听子树上的 style 变更（antd 子菜单展开只改 inline style，不增删节点、
	 * 不会改 class），并在 rAF 里对比 scrollHeight：只有内容高度真的变了才 recalculate。
	 * 这样 hover/焦点等不改高度的 style 抖动只会触发一次廉价的高度读取，不会带来
	 * recalculate 的布局抖动；childList 由 SimpleBar 自带 observer 覆盖，不重复监听。
	 */
	useEffect(() => {
		const node = scrollableNodeRef.current;
		if (!node || typeof MutationObserver === "undefined")
			return;
		let raf = 0;
		let lastScrollHeight = node.scrollHeight;
		const observer = new MutationObserver(() => {
			cancelAnimationFrame(raf);
			raf = requestAnimationFrame(() => {
				const scrollHeight = node.scrollHeight;
				if (scrollHeight === lastScrollHeight)
					return;
				lastScrollHeight = scrollHeight;
				instanceRef.current?.recalculate?.();
			});
		});
		observer.observe(node, {
			subtree: true,
			attributes: true,
			attributeFilter: ["style"],
		});
		return () => {
			cancelAnimationFrame(raf);
			observer.disconnect();
		};
	}, []);

	return (
		<SimpleBar
			ref={instanceRef}
			autoHide={autoHide}
			scrollableNodeProps={{ ref: scrollableNodeRef }}
			clickOnTrack={false}
			{...other}
			className={cn("h-full", classes.scrollbar, other.className)}
		>
			{children}
		</SimpleBar>
	);
}
