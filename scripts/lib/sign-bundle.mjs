/**
 * 随站方案包重建后的自动重签与独立验签（根治每次发版「新包体 + 旧 .sig」必红）。
 * 发布私钥只在发布机 ~/.ojm/keys（无口令非交互读取）；本函数只用仓库内当前 ojm 签与验，
 * 不使用全局/npx 旧 ojm，也不把私钥路径写死或输出私钥内容。
 */
export function signAndVerifyBundle({ runCmd, ojmBin, tgz, cwd }) {
	runCmd("node", [ojmBin, "sign", tgz, "--id", "platform.release", "--registry-id", "oj-registry", "--check"], { cwd, stdio: "inherit" });
	runCmd("node", [ojmBin, "market", "verify", "--fixture", tgz], { cwd, stdio: "inherit" });
}
