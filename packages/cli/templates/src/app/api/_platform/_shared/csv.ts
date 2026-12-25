// 后端统一 RFC4180 CSV 编解码（纯函数、无外部依赖）：与前端 bot/csv.ts toCsv 字节规则对齐（CRLF、无 BOM）。

function cell(v: string): string {
	const s = String(v ?? "");
	return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, "\"\"")}"` : s;
}

/** 行集 → CSV 文本（行间 CRLF、末尾 CRLF；每字段含 , " CR LF 时双引号包裹并双写引号）。 */
export function stringifyCsv(rows: string[][]): string {
	return rows.length ? `${rows.map(r => r.map(cell).join(",")).join("\r\n")}\r\n` : "";
}

/**
 * CSV 解析为记录数组（支持双引号包裹、`""` 转义、字段内 CRLF/LF 原样保留、CRLF/LF 换行）。
 * 跳过纯空白记录；`line` 为每条记录原始物理起始行号（1 起，含表头与字段内换行占行）。
 */
export function parseCsv(text: string): Array<{ fields: string[], line: number }> {
	const records: Array<{ fields: string[], line: number }> = [];
	let fields: string[] = [];
	let cur = "";
	let inQuotes = false;
	let line = 1;
	let startLine = 1;
	let nonBlank = false;
	const endRecord = () => {
		fields.push(cur);
		if (nonBlank)
			records.push({ fields, line: startLine });
		fields = [];
		cur = "";
		nonBlank = false;
		startLine = line;
	};
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (inQuotes) {
			if (ch === "\"") {
				if (text[i + 1] === "\"") {
					cur += "\"";
					i++;
				}
				else {
					inQuotes = false;
				}
			}
			else {
				cur += ch;
				if (ch === "\n")
					line++;
			}
			continue;
		}
		if (ch === "\"" && cur === "") {
			inQuotes = true;
			nonBlank = true;
		}
		else if (ch === ",") {
			fields.push(cur);
			cur = "";
		}
		else if (ch === "\r" || ch === "\n") {
			if (ch === "\r" && text[i + 1] === "\n")
				i++;
			line++;
			endRecord();
		}
		else {
			cur += ch;
			if (!/\s/.test(ch))
				nonBlank = true;
		}
	}
	if (cur !== "" || fields.length > 0 || nonBlank)
		endRecord();
	return records;
}
