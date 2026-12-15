# ojm dev 可选开启配置表模式（设计稿 v1）

> 需求：`pnpm dev`（ojm dev）默认 YAML 配置后端，配置管理页恒空态（dsn_mode 分流）。
> 增加可选参数以配置表（DSN）模式启动后端，使 dev 环境可完整使用配置管理
> （编辑/暂存/reload/回滚/审计）。

## 1. 契约

```
ojm dev [port] [--config-table [dsn]]
```

- `--config-table`（无值）：DSN = `sqlite://<projectRoot>/.ojm-dev-config.sqlite`
- `--config-table <DSN>`：自定 DSN（`sqlite://` / `mysql://` / `postgres://`，原样透传 oj）
- 不带开关：现状零变化（YAML 模式，回归钉）

## 2. 行为

| # | 行为 | 细节 |
| --- | --- | --- |
| 1 | yaml 派生链不变 | `mergeConfigForDev`（收敛 token 注入/证书供给/深合并）照常执行——`readOjPort`/`readOjServerField`/健康检查仍读 tmp yaml；DSN 模式只改变 oj serve 的 `-c` 实参 |
| 2 | 首启导入初始 doc | DSN 为 sqlite 且库文件不存在时：`<ojBin> config init --dsn <DSN> --from <tmp-config.yaml>`（离线初始化，初始 doc = dev 合并配置，port/base 与 yaml 一致）；init 失败 fail-fast 人话报错。库已存在（含用户自定 mysql/postgres，无法以文件存在性判断时**总是先试 init**——init 幂等语义由 oj 保证，已初始化再 init 的行为以手册为准：跳过或报错均走人话提示不阻断）→ 简化：**每次启动都跑 init**，oj 侧幂等；失败仅 `warn` 不阻断（首装收敛同款容错哲学） |
| 3 | oj serve 实参 | `startOj` 收到的 configPath 换成 DSN 串（`-c <DSN>`）；spawn 其余不变 |
| 4 | 打印脱敏 | 终端打印 DSN 时 userinfo 打码（`scheme://user:******@host/…`）；sqlite 形态直接显示路径 |
| 5 | 停止语义 | q 退出终止 oj 不变；sqlite 库文件保留（配置跨重启持久——配置表模式语义） |

## 3. 实现

| 文件 | 改动 |
| --- | --- |
| `packages/cli/src/usage.ts` | dev 命令 `options` 加 `{ raw: "--config-table [dsn]", zh, en }`；detail 补一行说明 |
| `packages/cli/src/cli.ts` | `case "dev"` 签名收 options（cac options 恒为末参），透传 `configTable` 进 `DevOptions` |
| `packages/cli/src/dev.ts` | `DevOptions.configTable?: string | boolean`；新纯函数 `resolveConfigTableDsn(projectRoot, opt): string`（无值拼缺省 sqlite 路径，值即透传）；devServer 内开关时打印脱敏 DSN + 跑 `config init`（spawn `<resolveOjBin> config init --dsn ... --from ...`，`configInitRunner?` 可注入桩）+ `starter(effectiveDsn, ...)` 替代 yaml 路径 |
| `packages/cli/src/__tests__/dev-config-table.test.ts` | 新增：①无值 → 缺省 sqlite 路径 ②带值 → 原样 ③无开关 → undefined（现状）④脱敏函数形态 ⑤initRunner 决策（库存在与否的分支由 runner 注入侧钉） |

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
