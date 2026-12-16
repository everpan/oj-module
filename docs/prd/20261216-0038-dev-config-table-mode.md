# ojm dev 可选开启配置表模式（设计稿 v1）

> 需求：`pnpm dev`（ojm dev）默认 YAML 配置后端，配置管理页恒空态（dsn_mode 分流）。
> 增加可选参数以配置表（DSN）模式启动后端，使 dev 环境可完整使用配置管理
> （编辑/暂存/reload/回滚/审计）。

## 1. 契约

```
ojm dev [port] [--config-table [dsn]] [--from <yaml>]
```

- `--config-table`（无值）：DSN = `sqlite://<projectRoot>/.ojm-dev-config.sqlite`
- `--config-table <DSN>`：自定 DSN（`sqlite://` / `mysql://` / `postgres://`，原样透传 oj）
- `--from <yaml>`：**配置导入来源**（v1.1）——`oj config init --from` 的 yaml 由用户指定（路径相对 projectRoot，不存在 fail-fast 人话报错）；缺省 = dev 合并产物 `.ojm-tmp-config.yaml`。仅与 `--config-table` 组合有效，单独使用报错退出（退出码 2）
- 不带开关：现状零变化（YAML 模式，回归钉）

## 2. 行为

| # | 行为 | 细节 |
| --- | --- | --- |
| 1 | yaml 派生链不变 | `mergeConfigForDev`（收敛 token 注入/证书供给/深合并）照常执行——`readOjPort`/`readOjServerField`/健康检查仍读 tmp yaml；DSN 模式只改变 oj serve 的 `-c` 实参 |
| 2 | 首启导入初始 doc | `<ojBin> config init --dsn <DSN> --from <yaml>`（离线初始化）；`--from` 缺省 = dev 合并产物 tmp yaml（port/base 与 yaml 一致），用户 `--from xx.yaml` 时以指定文件为准（相对 projectRoot 解析；**不做 ENC 解封**——yaml 内容原样交 oj 解析，ENC 段处理是 oj 侧行为）。**实测边界**（真机）：含 `ENC[...]` 密封值的 yaml（如其他站点的 tracked config）在 oj config init 解封失败（`aes-gcm open failed`）→ ojm warn 不阻断启动，但初始 doc 未导入（空表走 oj 内置默认）。dev 场景建议：`--from` 用不含 ENC 的配置，或省略 `--from` 用缺省 tmp yaml（已注入 dev jwt_secret、无 ENC）。init 失败 fail-fast 人话报错。库已存在（含用户自定 mysql/postgres，无法以文件存在性判断时**总是先试 init**——init 幂等语义由 oj 保证，已初始化再 init 的行为以手册为准：跳过或报错均走人话提示不阻断）→ 简化：**每次启动都跑 init**，oj 侧幂等；失败仅 `warn` 不阻断（首装收敛同款容错哲学） |
| 3 | oj serve 实参 | `startOj` 收到的 configPath 换成 DSN 串（`-c <DSN>`）；spawn 其余不变 |
| 4 | 打印脱敏 | 终端打印 DSN 时 userinfo 打码（`scheme://user:******@host/…`）；sqlite 形态直接显示路径 |
| 5 | 停止语义 | q 退出终止 oj 不变；sqlite 库文件保留（配置跨重启持久——配置表模式语义） |

## 3. 实现

| 文件 | 改动 |
| --- | --- |
| `packages/cli/src/usage.ts` | dev 命令 `options` 加 `{ raw: "--config-table [dsn]", zh, en }` 与 `{ raw: "--from <yaml>", zh, en }`；detail 补说明 |
| `packages/cli/src/cli.ts` | `case "dev"` 签名收 options（cac options 恒为末参），透传 `configTable` / `from` 进 `DevOptions` |
| `packages/cli/src/dev.ts` | `DevOptions.configTable?: string | boolean`、`DevOptions.configFrom?: string`；新纯函数 `resolveConfigTableDsn(projectRoot, opt): string`（无值拼缺省 sqlite 路径，值即透传）、`resolveConfigFrom(projectRoot, from): string`（相对路径解析 + 存在性校验）+ `maskDsnForLog(dsn: string): string`（userinfo 打码）；devServer 内开关时校验 `--from` 组合合法 → 打印脱敏 DSN + 跑 `config init`（spawn `<resolveOjBin> config init --dsn ... --from ...`，`configInitRunner?` 可注入桩）+ `starter(effectiveDsn, ...)` 替代 yaml 路径 |
| `packages/cli/src/__tests__/dev-config-table.test.ts` | 新增：①无值 → 缺省 sqlite 路径 ②带值 → 原样 ③无开关 → undefined（现状）④脱敏函数形态 ⑤initRunner 决策（库存在与否的分支由 runner 注入侧钉）⑥resolveConfigFrom 相对解析与不存在报错 ⑦--from 单用报错 |

CAC 坑自查（memory ojm-cac-cli-quirks）：`--config-table [dsn]` 可选值选项；`pnpm dev --config-table` 透传形态真机验证。

## 4. BDD

```gherkin
功能: ojm dev 配置表模式
  场景: 缺省 DSN
    当 ojm dev --config-table（无值）
    那么 resolveConfigTableDsn 返回 sqlite://<root>/.ojm-dev-config.sqlite，
      starter 收到的 configPath 为该 DSN 而非 yaml 路径，config init 先于 serve 执行
  场景: 自定 DSN
    当 ojm dev --config-table mysql://user:pass@host/db
    那么 DSN 原样透传 starter；终端打印为 scheme://user:******@host/…（口令不出现）
  场景: 显式导入来源（v1.1）
    当 ojm dev --config-table --from my-config.yaml
    那么 config init 的 --from 为 my-config.yaml（相对 projectRoot 解析）而非 tmp yaml
    当 ojm dev --from my-config.yaml（无 --config-table）
    那么 报错退出（退出码 2）：--from 需与 --config-table 同用
    当 ojm dev --config-table --from 不存在.yaml
    那么 fail-fast 人话报错（文件不存在），零启动

  场景: 现状回归
    当 ojm dev 不带开关
    那么 starter 收 yaml 路径，行为与改动前逐字节一致
  场景: 真机
    当 模板站 pnpm dev --config-table 后以 superadmin 登录
    那么 配置管理页不再是空态（doc 段渲染、gen 徽标出现），暂存/reload 可用
```

## 5. 任务

| # | 任务 | 交付 |
| --- | --- | --- |
| CT-1 | usage/cli/dev 三处 + 纯函数 + 测试（TDD 红绿） | commit |
| CT-2 | lint/typecheck/模板+根测试全量 + 模板站真机 `pnpm dev --config-table` 验证 → 并入 feat/ojm | 门禁记录 + merge |

分支 `feat/dev-config-table`（自 feat/ojm 切出）。

## 6. 变更记录

- 2026-12-16 00:38 初版：契约/行为/实现面/BDD/任务分解；`oj config init --from` 导入语义据 devkit 手册 v0.2.0 段。
- 2026-12-16 00:45 v1.1：增 `--from <yaml>` 显式导入来源（用户需求），缺省仍为 dev 合并产物；组合校验与存在性校验入契约；ENC 段处理声明为 oj 侧行为，ojm 不干预。
- 2026-12-16 00:55 CT-2 真机验证补录：cac 裸旗标透传 ✅、单用 `--from` UsageError exit 2 ✅、init ENC 失败 warn 兜底 ✅；**抓到 startOj 双职责缺陷**（configPath 同时是 `-c` 实参与 yaml 信息源——`readOjPort` 把 DSN 当 yaml 读 fail-fast），修复：startOj 增第 7 可选参 `serveConfigOverride`（`-c` 用它，port/host 仍读 yaml），dev.ts DSN 模式经第 4-7 参透传，桩签名扩展对现有测试零破坏。
- 2026-12-16 01:05 修复后真机复验全过（`fccd010f`）：`pnpm dev --config-table`（缺省导入 tmp yaml，无 ENC 顺利）→ init 无告警 → `oj serve listening 9778`（**DSN 从表读 port 实锤**）→ dev 5174；superadmin 登录配置页**非空态实锤**（`gen 0` + `idle` 徽标、危险段目录、动作条四键、审计按钮——截图 `ct-page.png`）。暂存链未在模板站复跑（模板站 bin 为 oj v0.2.1 旧版；暂存/reload/审计全链已在 0.2.3 探针站仓库 Vite E2E 全绿）。
- 2026-12-16 R-fix：出厂对账 converge HTTP 404 修复（用户报告）。**根因**：converge token 每次启动 `randomBytes` 重生成并注入派生 yaml，而表模式下服务端 vars 来自**首次 import_if_empty 的表快照**——第二次启动起 CLI token 与表内旧值漂移，端点 fail-closed 摘成 404（`readDeploymentVar` 走运行时 vars 全局=表值，yaml 注入对表模式不再生效）。**修复**（dev.ts）：① token 按 DSN 持久化 `.ojm-dev-converge-tokens.json`（首启生成后复用；表重置→重导入 yaml 亦对上）；② 存量表升级路径 `alignConvergeTokenInTable`（node:sqlite 仅本地 sqlite DSN，config init 后、worker 读取前把 vars 行 token 对齐为当前值；vars 可写段 dev-only 凭据，SQL 直写绕审计已知限制可接受）；③ 非 sqlite DSN 跳过（远程库 CLI 无从直写，留表重置或手动 PUT 收敛）。**验证**：存量表首启「已对齐配置表 converge token」+「出厂对账已触发」（404 消失）；二启复用（无对齐行、converge 仍 200）。测试 +3。
