import { ArrowLeftOutlined } from "@ant-design/icons";
import { getHomePath } from "@oj-module/runtime";
import { Button, Result } from "antd";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";

export default function Exception404() {
	const { t } = useTranslation();
	const navigate = useNavigate();

	const Result404 = (
		<Result
			status="404"
			title="404"
			subTitle={t("exception:404SubTitle")}
			extra={(
				<Button
					icon={<ArrowLeftOutlined />}
					type="primary"
					onClick={() => {
						navigate(getHomePath());
					}}
				>
					{t("common.backHome")}
				</Button>
			)}
		/>
	);

	return Result404;
}
