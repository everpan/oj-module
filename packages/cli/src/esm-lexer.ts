import { initSync, parse as lexModule } from "es-module-lexer";

/** wasm 实例化只需一次；按需初始化，避免「只是 import 一下」的消费方付启动开销 */
let lexReady = false;

export function lexEsm(source: string): ReturnType<typeof lexModule> {
	if (!lexReady) {
		initSync();
		lexReady = true;
	}
	return lexModule(source);
}
