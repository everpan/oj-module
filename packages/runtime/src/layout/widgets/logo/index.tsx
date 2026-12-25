import { Typography } from "antd";

import { clsx } from "clsx";
import { useNavigate } from "react-router";
import logo from "#src/assets/svg/logo.svg?url";

import { useGlobalStore } from "../../../store/global";
import { getHomePath } from "../../../utils/resolve-home-path";
import { headerHeight } from "../../constants";

const { Title } = Typography;

export interface LogoProps {
	sidebarCollapsed: boolean
	className?: string
}

/**
 * @zh 高度 48px
 * @en The height is 48px
 */
export function Logo({ sidebarCollapsed, className }: LogoProps) {
	const navigate = useNavigate();
	const siteTitle = useGlobalStore(s => s.siteTitle);

	return (
		<div
			style={{ height: headerHeight }}
			className={clsx("flex items-center justify-center gap-2 cursor-pointer", className)}
			onClick={() => navigate(getHomePath())}
		>
			<img
				src={logo}
				alt="logo"
				width={32}
				height={32}
			/>

			<Title
				level={1}
				className={clsx("text-sm m-0", { hidden: sidebarCollapsed })}
				ellipsis
			>
				{siteTitle}
			</Title>

		</div>
	);
}
