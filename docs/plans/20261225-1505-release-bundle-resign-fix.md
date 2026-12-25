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

- [x] T1 写 B1–B4 失败测试（RED）
- [x] T2 实现 `verify.ts` 相对路径 cwd 优先与 layout 惰性解析；`publish-packages.mjs` 拆出自动重签+验签步骤并接入 `rebuildArtifacts`；修正 `sync-bundles.mjs` 提示
- [x] T3 测试转绿 + 全量相关测试与 typecheck + 真实 dry-run 链路验证
- [x] T4 回填总结并合并回 `feat/ojm`、删除临时分支

## 4. 边界与纪律

- `ojm build --bundle` 本身保持只出包不碰私钥（`sign.ts:6` 私钥红线），自动重签只发生在发版流水线 `publish-packages.mjs`。
- 签名后仍跑独立 `market verify` 与 `sync-bundles.mjs` 的 canon v2 / 版本一致性闸门，安全校验一道不减。
- 提交中文 conventional 格式，禁用 `Co-Authored-By`。

## 5. 编码中发现的问题与分类

1. **反常识：把「人工敲命令」当成安全闸门**——旧守卫测试写死 `publish-packages.mjs` 不得调用 `sign`（理由「私钥红线、签名是人工动作」），但实测 `platform.release/private.pem` 是无口令明文 PKCS8，`ojm sign` 非交互秒完，没有任何人工确认环节；再叠加每次发版都从源码确定性重建 tgz，形成「每次必改 hash → 每次必红 → 人复制命令重签 → 重跑几分钟构建」的死循环。经用户明确要求根治后推翻旧闸门，改为流水线内自动重签 + 独立验签，私钥仍留在本机 `~/.ojm/keys` 不输出不外传。
2. **反直觉的 `--fixture` 相对路径口径**——`verifyMarket({ file })` 对非绝对路径一律 `path.join(layout.dir, file)`，导致传 `dist/x.tgz` 实际去 CDN 目录找 `dist/x.tgz`。
3. **隐性环境耦合**——`verifyMarket` 即使拿到存在的绝对 tgz 路径，仍第一行读站点 `api/config.yaml` 解析 CDN layout，使离线验包在仓库根目录直接 ENOENT；改为惰性 `cdnDir()`，仅缺省扫目录或回退查 CDN 时才读配置。
4. **提示自伤**——`sync-bundles.mjs` 同一文件 119 行告诫「勿用全局旧 ojm」，94 行处置提示却写 `npx ojm sign`；统一改为仓库内 `node ../bin/ojm.mjs`。

## 6. 总结

- 起止时间：15:05:14 → 15:08:41（约 3 分 27 秒，不含后续合并提交耗时）。
- 关键过程：根因核实（`47da5e59` JSDoc 同步改动包体 hash 使 13:29 旧签失效）→ 计划与分支 → TDD 先出 5 条 RED（2 条 `verify` ENOENT + 3 条 helper 未实现）→ 实现 `verify.ts` 惰性 layout + 相对路径本地优先、`scripts/lib/sign-bundle.mjs` 自动重签+验签并接入发版 `rebuildArtifacts` → 更新 2 条旧静态契约守卫 → 真机跑 `node scripts/publish-packages.mjs --dry-run --skip-tests` 全链路退出 0（重签→独立验签→收编全部通过、未发布）→ 仓库根目录相对路径 `market verify` 实测通过。
- 验证结果：`pnpm test:cli` 911 passed | 1 skipped；`tests/cli` + `tests/shell/kit-shared` 472 passed；`pnpm typecheck` 0 错误；改动文件 ESLint 0 error。
