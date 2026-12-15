# ojm dev 配置表模式参数 — 实现报告（CT-1 + v1.1）

> 分支 `feat/dev-config-table`，commit `f2d9dd77`（CT-1，基线 `d1bd81be`）+ `bd656a32`（v1.1 `--from`）。日期 2026-12-16。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `packages/cli/src/dev.ts` | `DevOptions` 增 `configTable?: string \| boolean` 与 `configInitRunner?`（注入桩）；新纯函数 `resolveConfigTableDsn(projectRoot, opt)`（undefined/false=无开关现状；true/空串=cac 裸旗标→缺省 `sqlite://<root>/.ojm-dev-config.sqlite`；字符串原样透传）与 `maskDsnForLog(dsn)`（`scheme://user:******@host/…`，无口令形态含 sqlite:// 原样）；`defaultConfigInit`：spawn `<resolveOjBin(projectRoot)> config init --dsn <dsn> --from <tmp yaml>`（stdio inherit）；`devServer` 内在 `mergeConfigForDev`→`ensureDevCert` 之后、`starter` 之前插入：开关时打印脱敏 DSN → 跑 init（失败仅 `console.warn` 不阻断）→ `starter(dsn ?? effectiveConfigPath, apiBase, apiSource)`。merge/证书/端口预检链路原序零改动 |
| `packages/cli/src/cli.ts` | `case "dev"` 签名收 cac 末参 `opts: { configTable?: string \| boolean } = {}`，透传进 `DevOptions` |
| `packages/cli/src/usage.ts` | dev 条目 `options` 加 `--config-table [dsn]`（双语）；detail 中英各补一段（幂等 init / serve 收 DSN / 配置管理页全功能需本开关 / 缺省库跨重启持久 / 无开关 YAML 模式不变） |
| `packages/cli/src/__tests__/dev-config-table.test.ts` | 新增，设计稿 §3 表 5 用例（6 个 it） |

## 红绿证据（TDD）

- **红**：实现前跑 `pnpm -C packages/cli exec vitest run src/__tests__/dev-config-table.test.ts` → `5 failed | 1 passed (6)`（纯函数未导出 + devServer 未接线，`order` 仅 serve 一条）。
- **绿**：实现后同命令 → `6 passed (6)`，847ms。
- 防漂移：根仓 `pnpm vitest run tests/runtime/runtime-exports.test.ts` → 13 passed（cli 侧无出口变化）。
- `pnpm lint` → 0 errors（7 warnings 全为 templates 既有项，与本改动无关）；`pnpm typecheck` → 0 error。
- lint-staged pre-commit `eslint --fix` 无实质改动；提交后复跑测试仍 6/6 绿。

## 用例 → 断言映射

| # | 用例 | 断言 |
| --- | --- | --- |
| ① | 无值开关 | `true` 与 cac 裸旗标空串 `""` → `sqlite://<root>/.ojm-dev-config.sqlite` |
| ② | 自定 DSN | `mysql://user:pass@db.example.com:3306/ojm` 原样透传 |
| ③ | 无开关 | `undefined`/`false` → `undefined`（现状零变化） |
| ④ | 脱敏形态 | mysql/postgres 口令打码；sqlite 纯路径原样 |
| ⑤a | devServer 接线（开） | 注入 runner 钉序：`init:<dsn>|<root>/.ojm-tmp-config.yaml` 先于 `serve:<dsn>`；starter 实参为 DSN 非 yaml 路径；console 打印含掩码形态且不含明文口令（BDD 场景②） |
| ⑤b | devServer 接线（关，现状回归钉） | runner 零调用；starter 收 `.ojm-tmp-config.yaml`（逐字节等价现状路径） |

测试设施说明：⑤ 用临时工程（flat 布局 `web/demo/entry.ts` + `bin/oj` 桩脚本，`secret keygen/seal/open` 做哑 key 与 `ENC[...]` 恒等往返，放行 `provisionDevSecrets` 幂等链）+ 桩 shellDist/build/ojStarter/convergeTrigger，真跑 `devServer` 全链路（含 mergeConfigForDev 实合并落 tmp yaml）；config.yaml 无 `certificate_path` 使 `ensureDevCert` no-op。

## 遗留风险

1. **cac 透传形态未真机验证**（设计稿 CT-2 项）：`--config-table` / `--config-table <dsn>` / `--config-table=mysql://…` 经 pnpm 脚本的传参形态需模板站真机复核；空串兜底已覆盖裸旗标形态。
2. **`oj config init` 幂等语义以手册为准**：已初始化库再 init 的行为（跳过/报错）由 oj 侧保证；ojm 侧失败仅告警不阻断，符合设计稿简化决策。
3. **缺省 sqlite DSN 为 `sqlite://<绝对路径>` 三斜杠形态**（`sqlite:///var/...`）：按设计稿契约字面拼接，oj 侧对绝对路径 DSN 的解析需真机确认（记忆中 DSN 模式默认池有先例可循）。
4. ⑤ 测试每次 devServer 真实落 `.ojm-tmp-config.yaml`/`config.local.yaml` 于临时目录，`afterEach` 全量清理；后端端口写死 39791、前端 36174/36175，被占时会误报（概率极低，未做动态选端口）。

## v1.1 追加：`--from <yaml>` 显式导入来源（commit `bd656a32`）

| 文件 | 改动 |
| --- | --- |
| `packages/cli/src/dev.ts` | `DevOptions.configFrom?: string`；新纯函数 `resolveConfigFrom(projectRoot, from)`（相对 projectRoot 解析（绝对路径原样）+ `existsSync` 校验，不存在抛人话错误含修正指引）；`devServer` **入口**先于一切构建/监听做两项校验（零启动）：①`--from` 无 `--config-table` → `UsageError`（经 cli.ts 顶层 catch → exit 2，REG-R12 用法档）②存在性 fail-fast（普通 Error → exit 1）；有开关时 init 的 fromYaml = `explicitFrom ?? effectiveConfigPath`，终端打印行追加导入来源（相对路径显示）；ENC 声明：**不干预 yaml 内容**——ENC 段处理是 oj 侧行为，ojm 原样交 oj（usage detail 与代码注释均已声明此边界） |
| `packages/cli/src/cli.ts` | dev case opts 增 `from?: string` → 透传 `configFrom` |
| `packages/cli/src/usage.ts` | dev options 加 `--from <yaml>`（双语）；detail 中英各补一行（组合约束/存在性 fail-fast/缺省来源/ENC 边界） |
| 测试 | ⑥resolveConfigFrom 相对解析 + 不存在抛错 ⑦`--from` 单用 → `UsageError`（exit 2 钉）⑧`--config-table` + 不存在 `--from` → fail-fast 零启动 ⑤c`--config-table --from my-config.yaml` → init 收解析后指定文件而非 tmp yaml（测试桩装配提为 `startWithStubs` 助手） |

**红绿证据（v1.1）**：实现前跑 → `4 failed | 6 passed (10)`（⑤c⑥⑦⑧ 红）；实现后 → `10 passed (10)`。门禁：usage/cli/dev-secrets-merge 44/44 绿、根仓 runtime-exports 13/13 绿、lint 0 error（7 warning 均为 templates 既有）、typecheck 0 error；lint-staged `eslint --fix` 含少量既有格式收敛，提交后复跑 10/10 绿。

## CT-2 真机缺陷修复：startOj 双职责拆分（commit `fccd010f`）

**根因**（CT-2 真机 fail-fast 实锤）：`startOj` 第一参 `configPath` 双重职责——既作 spawn `-c` 实参，又是 port/host/plugins/logs 等 yaml 信息源（`readOjPort`/`readOjServerField`/`readOjPluginsDir`）。DSN 模式 dev 把 DSN 串塞进第一参 → `readOjPort` 把 `sqlite:///...` 当 yaml 读 → 「不是合法 YAML」→ fail-fast exit 1。

**修法（最小）**：
- `oj.ts startOj` 增第 7 可选参 `serveConfigOverride?: string`：仅替换 spawn 数组的 `-c` 实参（`serveConfigOverride ?? configPath`）；一切 yaml 读取保持 `configPath` 不变（DSN 模式信息源仍是 tmp yaml；`init --from` 已把含 `server.port` 的 doc 导入表，oj serve 自身从表读 port）。双职责原因已注释钉在参数处。
- `dev.ts`：`ojStarter` 桩类型与 `fallbackStarter` 扩至 7 参（TS 实现可少参，既有桩零破坏）；调用恒 `starter(effectiveConfigPath, apiBase, apiSource, undefined, undefined, undefined, dsn)`——yaml 恒第一参，DSN 只走 serveOverride。
- 测试：⑤a/⑤b/⑤c 断言翻转为新契约（第一参=tmp yaml、第 7 参=DSN）；新增 ⑨ 真跑 `startOj`：假 oj 增 `serve` 分支把 argv 落 jsonl，断言 spawn `-c` 实参为 DSN、ready 按异常退出路径秒拒（spawn 面回归钉，正是真机漏网点）。

**红绿证据**：红 `3 failed | 8 passed (11)`（⑤a/⑤c 旧契约断言 + ⑨ `-c` 为 yaml 路径）；绿 `11 passed (11)`。门禁：cli 包全量 803 passed / 3 skipped（78 文件）、根仓 runtime-exports 13/13、lint 0 error、typecheck 0 error；提交后复跑 11/11。

## 变更记录

- 2026-12-16 CT-1 完成：三处接线 + 两纯函数 + 测试红绿 + lint/typecheck/防漂移全绿，单 commit `f2d9dd77`。
- 2026-12-16 v1.1 完成：`--from <yaml>` 显式导入来源（组合校验 exit 2 / 存在性 fail-fast / 缺省仍 tmp yaml / ENC 边界声明），commit `bd656a32`。
- 2026-12-16 CT-2 真机缺陷修复：startOj 双职责拆分（serveConfigOverride 第 7 参），commit `fccd010f`。
