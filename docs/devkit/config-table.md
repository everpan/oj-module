# 配置表（DSN）模式开发手册

> 本文**自包含**：讲清「配置表模式是什么、怎么开、开发期怎么用、边界与排障」，
> 不需要工程仓库里的其它文档。它面向用 `ojm` 开发工程的开发者；后端 handler
> 与全局对象的细节仍以 `oj-api-dev` skill 为准（那套文档由 oj 二进制分发）。

## 1. 两种配置后端

`ojm`/`oj` 工程的配置有两种存放形态：

| 形态 | 配置来源 | 谁改 | 典型场景 |
|---|---|---|---|
| **YAML 模式**（默认） | 工程根 `config.yaml`（dev 期为合并产物 `.ojm-tmp-config.yaml`） | 编辑文件 → reload | 本地开发默认、无数据库依赖 |
| **配置表模式（DSN）** | 一个数据库（DSN，如 `sqlite://…` / `mysql://…` / `postgres://…`）的 `_oj_config` 表 | 配置管理页（web）或 `oj config` | 线上/需要 web 可视化改配置、审计、按段灰度 |

配置管理页（`系统管理 → 基础管理 → 配置管理`，路径 `/system/framework/config`）
**只在配置表模式下有内容**；YAML 模式下页面显示人话空态：
「当前站点未启用配置表模式：YAML 模式请用 `oj config` 命令或编辑 config.yaml 后 reload 生效」。
所以想在开发期验证配置管理页（段列表、编辑/暂存/reload、审计抽屉），必须开配置表模式。

> 判据一句话：看配置页是否非空 / 看 `oj serve -c` 收到的是文件路径还是 DSN 串。

## 2. 开启配置表模式（dev）

```sh
# 缺省 DSN：sqlite://<工程根>/.ojm-dev-config.sqlite
ojm dev --config-table

# 自定 DSN（原样透传 oj）
ojm dev --config-table sqlite:///absolute/path/to/custom.sqlite
ojm dev --config-table mysql://user:pass@host/db
ojm dev --config-table postgres://user:pass@host/db
```

`package.json` 里的 `pnpm dev` 透传参数，所以模板工程可直接：

```sh
pnpm dev --config-table
```

### 显式导入来源 `--from`

`--config-table` 启动时，会把初始配置导入到表里（`oj config init --dsn <DSN> --from <yaml>`）。
默认导入源是 dev 合并产物 `.ojm-tmp-config.yaml`（已注入 dev 专用 jwt_secret、无 ENC 密封值）。
要指定别的 yaml：

```sh
ojm dev --config-table --from my-config.yaml   # 路径相对工程根
```

约束：

- `--from` **只能和 `--config-table` 一起用**；单独 `--from` 会报 UsageError（退出码 2）。
- 指定的文件不存在 → fail-fast 人话报错，不启动。
- `--from` 指向含 `ENC[...]` 密封值的 yaml（例如从别的站点拷来的 tracked config）时，
  oj 解封失败（`aes-gcm open failed`）→ ojm 仅告警不阻断，但初始 doc 未导入，
  空表会走 oj 内置默认。开发期建议省略 `--from` 用缺省 tmp yaml，或用不含 ENC 的配置。
- ENC 段的处理是 **oj 侧行为**，ojm 不干预。

### 不带开关 = 零变化

不带 `--config-table` 时 `ojm dev` 行为完全不变（YAML 模式），配置页保持空态。
这是回归基线，不要以为「装了新版本 dev 就自动切表配置」。

## 3. 启动链路（发生了什么）

1. yaml 派生链照常：`mergeConfigForDev`（收敛 token 注入、证书供给、深合并）仍执行；
   `readOjPort` / `readOjServerField` / 健康检查仍读 tmp yaml。
2. 开关打开时，先跑 `oj config init --dsn <DSN> --from <yaml>` 导入初始 doc
   （每次启动都尝试，oj 侧幂等；失败仅 warn 不阻断首装）。
3. `oj serve` 的 `-c` 实参换成 DSN 串；port/host 等仍从 yaml 读（两条信息源职责分离）。
4. 终打印 DSN 时 userinfo 打码：`scheme://user:******@host/…`；sqlite 形态显示路径。
5. `q` 退出终止 oj；sqlite 库文件**保留**（配置跨重启持久——这正是表配置模式的语义）。

## 4. 出厂对账 token（多启动次不 404）

配置表模式下，服务端从表的 `vars` 段读 converge token。早期实现每次启动都
`randomBytes` 重生成并注入 yaml，导致第二次启动起 CLI token 与表内旧值漂移，
出厂对账端点 fail-closed 变成 404。现在：

- token 按 DSN 持久化在工程根 `.ojm-dev-converge-tokens.json`（首启生成后复用）；
- 存量表升级路径：`alignConvergeTokenInTable` 在 init 后、worker 读取前，把 vars 行
  token 对齐为当前值（仅本地 sqlite DSN；SQL 直写绕审计，dev-only 凭据，已知限制）；
- 非 sqlite DSN（远程 mysql/pg）CLI 无从直写 → 跳过，漂移留给表重置或手动 PUT 收敛。

日志里若出现「已对齐配置表 converge token（存量表升级路径）」后紧接
「出厂对账已触发」，就是这条修复链在正常工作，不是错误。

## 5. 配置管理页怎么用（dev 验证路径）

以 superadmin 登录（seed 口令 `aA123456`，must_change=0）：

1. 进 `系统管理 → 基础管理 → 配置管理`（`/system/framework/config`），
   左侧段列表出现 `auth` / `db` / `platform` / `server` / `tenant` / `vars` 等段；
2. 改某个键 → 蓝框脏标识 → 点「暂存」（危险段如 `db`/`platform` 需输入段名确认）；
3. 点「reload」让新 doc 生效；状态徽标（generation / apply_status）随之变化；
4. 审计抽屉可看变更记录；`db` 段顶部只读行显示配置表 DSN（脱敏形态）。

> 段列表背景在明亮/暗黑模式下都跟随主题；暗黑下若看到白色条带，说明主题适配回归。
> 防护用例：`tests/e2e/templates/config-dark-theme.spec.ts`。

## 6. 边界与排障

| 症状 | 原因 | 处置 |
|---|---|---|
| 配置页显示「未启用配置表模式」空态 | dev 没带 `--config-table` | 重启加 `--config-table` |
| `--from xxx.yaml` 报 UsageError 退出码 2 | `--from` 单用，没配 `--config-table` | 两者一起用，或省略 `--from` |
| `aes-gcm open failed` 告警、初始 doc 没导入 | `--from` 指向含 ENC 的 yaml | 省略 `--from` 用缺省 tmp yaml，或去掉 ENC |
| 出厂对账 404（已修复） | 存量表 token 漂移 | 确认按 DSN 的 `.ojm-dev-converge-tokens.json` 存在；二启应自动对齐 |
| 段列表在暗黑模式是白底 | antd v6 Menu 的 `theme` prop 未随 isDark | 防护用例 `config-dark-theme.spec.ts`；修复口径见框架 `layout-menu/index.tsx:171` |
| 远程 DSN 初次配置后改不动 | CLI 无从直写远程库 | 走配置页或 `oj config` 手动 PUT |

## 7. 与其它文档的关系

- `ojm dev` 的完整 CLI 参数见 `manual.md` §10.1；devkit 文件清单见 `README.md`；
- 后端 `oj config init` / `_oj_config` 表结构 / `vars` 段语义见 `oj-api-dev` skill
  （权威源随 oj 二进制分发，本仓 `docs/devkit/oj-api-dev/` 是快照）；
- 本文件是自包含的操作手册；“为什么这么设计”的设计稿在框架仓库中维护，
  业务工程不需要那些设计稿也能按本文完成开发与验证。
