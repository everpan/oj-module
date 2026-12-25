# 根治发版随站方案包签名不匹配与 verify 路径缺陷

- 日期：2026-12-25 15:05
- 分支：`fix/release-bundle-autosign`（完成后并入 `feat/ojm` 并删除，本地仅保留 `feat/ojm`）
- 背景：每次执行 `scripts/publish-packages.mjs`（含 `--dry-run`）都在 `2/5 产物重建` 阶段报 `signature_mismatch` 中止，要求人工重签，用户要求彻底修复。

## 1. 根因分析

1. **结构矛盾（主根因）**：`publish-packages.mjs` 的 `rebuildArtifacts()` 每次都从当前 `templates` 源码确定性重建 `oj-market-<ver>.tgz`（C2-32）。任何被入包的源码/生成物变动（如 `13:42` 的 `47da5e59` 只同步了 `src/oj-market/web/__client/index.ts` 的 JSDoc）都会改变 tgz 的 sha256，使 `templates/dist` 里上一次手工签的 `.sig` 失效。
2. **把非安全边界的「手工」当闸门**：`ojm sign --id platform.release` 直接读 `~/.ojm/keys/platform.release/private.pem`（无口令、无交互、无硬件确认），所谓「发布人手工签名」实际只是人工敲一条命令，并不构成额外审批边界；流水线在 `build --bundle` 后不同步重签、直接拿新包验旧签，fail-closed 就每次必红。
3. **`market verify --fixture` 两处路径反直觉**（本次实测复现）：
   - 相对 `--fixture dist/x.tgz` 被 `path.join(layout.dir, file)` 拼进 CDN 目录而非 cwd/projectRoot，报 `文件不存在`（`verify.ts:61`）。
   - 即使 `--fixture` 传绝对路径，`verifyMarket` 仍无条件调 `resolveCdnLayout(projectRoot)` 读取 `api/config.yaml`，在仓库根目录等非站点目录执行直接 `ENOENT api/config.yaml` 崩溃。
4. **文档/提示自伤**：`sync-bundles.mjs:94` 的错误处置提示仍写 `npx ojm sign`，容易解析到全局/缓存旧版 ojm 签出 `canon: v1`（同文件 119 行又警告勿用全局旧 ojm）。

## 2. BDD 用例

| 编号 | Given | When | Then |
|---|---|---|---|
| B1 | 临时目录无 `api/config.yaml`，内有已签名 tgz | `verifyMarket({ file: "<绝对路径>" })`（不传 `projectRoot`） | 不抛 ENOENT，签名与 manifest 检查通过 |
| B2 | 临时目录 `dist/` 下已签名 tgz，cwd 为该临时目录且无 `api/config.yaml` | `verifyMarket({ file: "dist/<name>-<ver>.tgz" })` | 按 cwd 解析到该 tgz 并验签通过（不拼 CDN 目录） |
| B3 | 工程 cdn 目录有已签名包，仅传 cdn 内文件名（历史调用方式） | `verifyMarket({ projectRoot, file: "<文件名>" })` | 回退 cdn 目录解析，行为不回归 |
| B4 | 发版脚本签验函数（可注入 exec 便于单测） | 重建 tgz 后执行签验步骤 | 先调仓库内 `sign --id platform.release --registry-id oj-registry --check`，再调 `market verify --fixture`；任一步非零即抛错中止，绝不带着旧签继续收编 |

## 3. 任务清单

- [ ] T1 写 B1–B4 失败测试（RED）
- [ ] T2 实现 `verify.ts` 相对路径 cwd 优先与 layout 惰性解析；`publish-packages.mjs` 拆出自动重签+验签步骤并接入 `rebuildArtifacts`；修正 `sync-bundles.mjs` 提示
- [ ] T3 测试转绿 + 全量相关测试与 typecheck + 真实 dry-run 链路验证
- [ ] T4 回填总结并合并回 `feat/ojm`、删除临时分支

## 4. 边界与纪律

- `ojm build --bundle` 本身保持只出包不碰私钥（`sign.ts:6` 私钥红线），自动重签只发生在发版流水线 `publish-packages.mjs`。
- 签名后仍跑独立 `market verify` 与 `sync-bundles.mjs` 的 canon v2 / 版本一致性闸门，安全校验一道不减。
- 提交中文 conventional 格式，禁用 `Co-Authored-By`。
