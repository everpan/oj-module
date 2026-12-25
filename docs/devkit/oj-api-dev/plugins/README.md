# 插件文档索引

本目录是 `only-js`（oj）**全部第一方插件的部署、配置、能力与契约权威文档**。
JS handler 侧的全局对象 API 契约见 [`../api-manual.md`](../api-manual.md)；第三方插件
开发范式与 FFI 契约见 [`plugin-development.md`](plugin-development.md)；宿主源码走读见
`../modules/05-ffi-and-plugins.md`。

## 第一方插件清单（`plugins/*`）

类型化轴共 9 个：`es` / `db` / `blob` / `bus` / `kv` / `auth` / `mq` / `mail` / `ldap`。
v0.1.54 起新增**泛型轴通道**（`generic(name)` 声明，JS `axis("name").op(...)`，加轴零 ABI 变更）；
v0.1.145 起 `predict` 为网关**收编轴**（不进 `axis()` 公开面，只可经 `predict.run` 触达）。

| 插件 crate | 版本 | 轴 / 类型 | 配置段 | 文档 | JS API 权威 |
|---|---|---|---|---|---|
| `oj-db-mysql` | 0.1.3 | `db`（`mysql://`） | `db:` | [oj-db-mysql.md](oj-db-mysql.md) | `api-manual.md` db / `db-guide.md` |
| `oj-db-postgres` | 0.1.3 | `db`（`postgres://` / `postgresql://`） | `db:` | [oj-db-postgres.md](oj-db-postgres.md) | `api-manual.md` db / `db-guide.md` |
| `oj-db-jdbc` | 0.1.143 | `db`（`jdbc://`，Java sidecar） | `db:` + `plugins.oj-db-jdbc` | [jdbc.md](jdbc.md) | `api-manual.md` §6 plugins / `db-guide.md` |
| `oj-kv-redis` | 0.1.1 | `kv` | `redis:` | [oj-kv-redis.md](oj-kv-redis.md) | `api-manual.md` kv |
| `oj-blob-s3` | 0.1.0 | `blob`（`driver: s3`） | `blob:` | [oj-blob-s3.md](oj-blob-s3.md) | `api-manual.md` blob / `blob-guide.md` |
| `oj-bus-kafka` | 0.1.2 | `bus` + `mq` 双轴 | `broker.kind: kafka` / `kafkas:` | [oj-bus-kafka.md](oj-bus-kafka.md) | `api-manual.md` bus / Kafka |
| `oj-bus-rabbitmq` | 0.1.1 | `bus` + `mq` 双轴 | `broker.kind: rabbitmq` / `rabbits:` | [oj-bus-rabbitmq.md](oj-bus-rabbitmq.md) | `api-manual.md` bus / RabbitMQ |
| `oj-es` | 0.1.0 | `es` | `es:` | [oj-es.md](oj-es.md) | `api-manual.md` es |
| `oj-auth` | 0.1.1 | `auth` | `auth:` | [oj-auth.md](oj-auth.md) | `api-manual.md` §8 鉴权 |
| `oj-mail` | 0.1.0 | `mail` | `smtp:` | [oj-mail.md](oj-mail.md) | `api-manual.md` Mail |
| `oj-ldap` | 0.1.0 | 泛型轴 `ldap`（v0.1.54 迁入） | `ldap:` | [oj-ldap.md](oj-ldap.md) | `api-manual.md` `axis("ldap")` |
| `oj-predict` | 0.1.1 | 收编泛型轴 `predict`（内置 mock 引擎） | `predict:` | [predict.md](predict.md) | `api-manual.md` §6 `predict.run` |
| `oj-sheet-framework` | 0.1.0 | **rlib 框架骨架**（非 cdylib） | 下游插件自定义 | [oj-sheet-framework.md](oj-sheet-framework.md) | 下游 sheet 插件 |
| `oj-xlsx-sheet` | 0.1.0 | 泛型轴 `sheet`（`xlsx-sidecar` 引擎，descriptor `xlsx-sheet`） | 无 | [oj-xlsx-sheet.md](oj-xlsx-sheet.md) | `api-manual.md` §6 `sheet.<op>(args)` |

## 插件发现与装配规则（速查）

- **磁盘发现（5 级，先到先得）**：`OJ_PLUGINS_DIR` > config `plugins_dir` > 打包布局
  （`OJ_BUNDLED_LD` 上溯两级）> `<exe>/plugins` > `<workspace_root>/bin/plugins`，再各拼 `<host-triple>/`。
- **`plugins:` 段一段三用**：键 = 严格清单（非空 map 只装配列出的插件，可写 `name@semver` pin）；
  值 = 透传 cfg（非空对象原样透传给 `init`，空对象回落轴适配器）；缺省或空 map = 扫描模式。
  旧 list 写法废弃（解析报错）。
- **ABI 严格相等门禁**：宿主与插件 `ABI_VERSION` 必须一致，否则启动 fail-fast；升级宿主后
  所有插件须同产物重编（`cargo xtask build`）。
- **凭据密封**：所有 DSN 密码 / 密钥在 `config.yaml` 中一律写 `ENC[...]`（`oj secret seal`）。
- **自描述与自省**：`descriptor.desc` 必填，经 `GET {base}/plugins` 与 JS `plugins()` / `ojInfo()` 公开。

## 插件开发文档

- [plugin-development.md](plugin-development.md) —— FFI 契约、`oj_plugin_entry!` 宏、
  `FfiFuture` 异步桥、泛型轴、conformance 清单。
- [oj-sheet-framework.md](oj-sheet-framework.md) —— sheet 泛型轴的可复用 rlib 骨架。
