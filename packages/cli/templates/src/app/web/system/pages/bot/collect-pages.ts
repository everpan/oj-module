/** 分页循环拉齐列表数据：累计达 total 或返回空页即停（兼容服务端 clamp pageSize） */
export async function collectAllPages<T>(
	fetchPage: (args: { current: number, pageSize: number }) => Promise<{ list: T[], total: number }>,
	pageSize = 500,
): Promise<T[]> {
	const rows: T[] = [];
	for (let current = 1; ; current++) {
		const data = await fetchPage({ current, pageSize });
		const list = data.list ?? [];
		rows.push(...list);
		if (list.length === 0 || rows.length >= data.total)
			return rows;
	}
}
