---
name: oj-api-dev
description: 在 oj (only-js) 框架业务项目中开发 API 模块时使用——新增或修改 api.ts / ws.ts handler、manifest.yaml、模块测试，或排查路由/信封/鉴权/租户行为时。触发场景：写 handler、建模块、目录镜像路由、.route 参数路由、json 信封、db 查询、多源资源选择（`--db/--redis/--blob/--es/--broker/--kafka/--rabbit` 选 profile，v0.1.34）、多库迁移与对账、Kafka/RabbitMQ 消费任务、tasks 长任务、oj test。
---

# oj API 模块开发

oj（only-js）是一个低代码后端框架：你用 JS/TS 写 handler，框架负责 HTTP 服务、路由、
数据库、鉴权、多租户。路由按目录镜像生成——`src/user/profile/api.ts` 就是
`GET {base}/user/profile/`，不用手写路由表。业务响应统一走 `{code,msg,data}` 信封
（`json.ok` / `json.fail`），框架替你写回 HTTP。

本 skill 与参考手册 `api-manual.md`、场景集 `scenarios.md` 同目录。**按章节号按需读章，不要盲读全文。**

## 工作流

1. **读章**：新项目/新模块 → 手册 §2；写 handler → §4 + §6；用鉴权/租户 → §8；
   写测试 → §9；配置问题 → §10；构建发布 → §11。**要扩展全局对象（`json.page()`
   之类）→ §6 末「ext_boot.js」，不要去改 handler。**
   **命中下面这些典型需求时，先读 `scenarios.md` 照抄**（配置 + 代码 + 验证 + 常见坑四段）：
   公开分享页按租户读数据（`db.asTenant` + `tenant.allow_as_tenant`）/ SPA 深链回落与每页
   meta（web 挂载 `spa: true` + `html_meta` 构建期 JSON / `html_meta_handler` 按数据注入，v0.1.25）
   / 部署期常量不硬编码（顶层 `vars:` + `vars.get`，v0.1.25）/ `oj test` 测试库隔离与 `--db`、`--anonymous` /
   列表 LIMIT 分页与 `X-OJ-Row-Limit` / `anonymous_paths` 通配四形态 /
   多库项目按库迁移与对账（`oj migrate --db <name>`）/ 大整数 id 的生成与回写（`toBigInt`）。
   **接 Kafka/RabbitMQ 或写长任务 → §6「命名 MQ 客户端与长任务」**（任务文件放
   `src/tasks/`，命名 `task_{name}.*` / `{name}_task.*`）。**每轮被驱动的轮询/心跳/
   cron 任务 → §6「池化任务与 cron」**（命名导出 `setup`/`loop_body`/`teardown`，
   crontab.yaml，管理面 `{base}/tasks`，v0.1.28）。
   **发邮件 → §6「mail」**（配置顶层 `smtp:` + `oj-mail` 插件；`send/sendSync/enqueue/result/sendRaw`；
   **发件人/收件人白名单 fail-closed**，空表即拒；附件用 `{blobKey}`/`{path}` 引用，勿内联 base64）。
   **跑外部命令 → §6「exec」**；实时日志流式（`exec.spawn` 句柄）/ 中途 kill（整组击杀）→ scenarios 场景 39/40（v0.1.78）。
   完整手册见仓库 `docs/mail-smtp.md`。
   **LDAP/AD 登录鉴证或目录查询 → §6「ldap」**（配置顶层 `ldap:` + `oj-ldap` 插件；
   v0.1.54 起调用面为 `axis("ldap").bind/search/search_paged/whoami/compare`，reject 模型，
   仅 `bind` 凭据错返回 `false`；filter 用户输入**必须转义**）。完整手册见仓库
   `docs/ldap-integration.md`，可照抄代码见 `scenarios.md` 场景 11。
   **新增登录来源（企业 HTTP 表单 / CAS SSO）→ 不改 oj-auth 插件**——它只是守卫
   （验签 + 匿名路径 + CSRF），登录端点全是普通业务模块；照抄 `src/oidc/`，
   可照抄代码见 `scenarios.md` 场景 28。
   **全文检索（不上 ES）→ §6「db」+ `src/_platform/_shared/search.ts`**
   （三引擎原生 FTS 统一面；ensureIndex 禁入 db.tx；sqlite 短词自动 LIKE 回退；
   模块内部自带方言白名单，未知方言抛 `OJ_DB_UNSUPPORTED`——业务别自己按 `db.dialect()` 分派），可照抄
   代码见 `scenarios.md` 场景 29。   **内容版本化 / 历史 / diff / 回滚 →
   `src/_platform/_shared/versions.ts`**（CAS 去重 + UNIQUE 乐观锁 + 行级 diff；
   撞版本 409），见 `scenarios.md` 场景 30。
   **模块要放任意深度目录 / monorepo 聚合 / URL 前缀要改名 → `--module-root`
   + manifest `prefix`**（v0.1.85，递归发现，身份取 name），见 `scenarios.md` 场景 43。
2. **脚手架**：模块 = `src/<模块名>/`（首层子目录），内放 `manifest.yaml`
   （`name` 必须等于目录名，违反启动失败）+ 子目录 `api.ts`。
   **v0.1.85 起模块可放任意深度目录**：`oj serve/build --module-root <目录>` 在该子树
   内递归发现 `manifest.yaml`，模块身份取 manifest 的 `name`（目录名只作定位）；
   此时 `name` 不必等于目录名，URL 前缀由 manifest 可选 `prefix` 决定（缺省 = `name`）。
3. **写 handler**：遵守下方红线；响应一律 `json.ok` / `json.fail` 统一返回。
4. **测试**：先 L2 vitest 测逻辑（快，不起服务），再 L1 `oj test` 测端到端（真，连真实 DB）。
   两层都绿才算完（§9）。`oj test` 的写法走读（生命周期 / 测试库隔离 / 照抄样板 / 坑）
   见 `oj-test-guide.md`。
5. **发布检查**：`oj build` → 确认 `dist/manifests.yaml` 锁与版本目录产物（§11）。
   release 启动默认 `migrate_on_start: verify`，**先 `oj migrate`**；config `db:` 段有命名库时
   逐个 `oj migrate -c config.yaml -d dist --db <name>`（未声明库名会报错，不会回落 default）。

## 红线（不可违反）

- **SQL 注入**：动态标识符（表名/列名）**只**来自 `db.table()` 查询构造器（白名单），
  绝不来自 JS 字符串拼接；值**只**通过绑定参数（`db.query("... where id = ?", [id])` 或构造器的 `value`）。
- **方法名**：DELETE 的方法名是 `del`，不是 `delete`（`get/post/put/del/patch/head/options`）。
- **信封**：业务响应只经 `json.ok(data)` / `json.fail(code, msg, data?)` 写回，
  HTTP 状态 = `code`（0→200）；标准协议端点（对外契约 JSON）可用 `json.raw(data)`
  出裸 JSON 200（§6）。
- 路径参数（`http.param`）已 percent-decode，仅用于参数化查询与类型转换，
  **勿拼接文件路径 / URL**。
- **消费门禁**：MQ 消费方法（`poll/commit/ack/nack`）**只在 `src/tasks/` 任务文件里
  用**；HTTP/WS handler 里调用直接报错——HTTP 侧发消息用 `send`/`publish`。
- **任务等待**：运行时无 timer 全局，`setTimeout/setInterval` 不可用；任务里等待
  一律 `await tasks.sleep(ms)`，循环退出条件一律 `!tasks.stopping()`。
- **大整数（雪花 id / i64）**：DB 的 `|v| > 2^53-1` 的整数读出来是**十进制字符串**（不是
  number）；**绝不用 `Number()`**（会静默坍缩成 f64 网格值 → 主键 dup 500，即 U38 事故），
  运算与回写一律 `toBigInt(row.id) + 1n` 并把结果直接当参数传回（§6「大整数与 i64」）。
  **取号优先用 `db.nextSeq(name)`**（v0.1.24，原子且并发安全），别再自己写 `max+1`；
  无符号 64 位（仅 MySQL `BIGINT UNSIGNED`）用 `toUBigInt()`。
- **事务边界**：一个请求内的事务用 `db.tx`；要跨请求（向导/审批）用 `db.session`——
  它的 id 是 **bearer 凭据**，绝不回给客户端、不写日志、不进 URL；会话内**禁**手写
  `BEGIN`/`COMMIT`/`ROLLBACK`/`SET`/`USE` 等（MySQL 隐式提交 ⇒ 假回滚），提交/回滚只用
  `db.session.commit/rollback`，且与 `db.tx` 互斥（v0.1.95，§4.5）。

## 新模块 checklist

- [ ] `src/<模块>/manifest.yaml` 存在且 `name` = 目录名
- [ ] 目录映射核对：`src/<模块>/<路径>/api.ts` ↔ `GET {base}/<模块>/<路径>/`
- [ ] 方法名映射核对（特别是 `del`）
- [ ] 用了 `.route`？→ 确认镜像路径已按替换语义放弃；确认 build 会剥 `.route`
- [ ] 响应全部走 `json.ok`/`json.fail`（重定向走 `json.redirect`，别用 `header`+`fail` 拼）；错误码符合 §7 场景表
- [ ] SQL 全部参数化；动态标识符全部走构造器
- [ ] 共享代码用别名（`#_shared/x` 本模块根 / `#/user/_shared/x` src 根），不再数 `../`；
      跨模块别名已在 `manifest.deps` 声明；本地导入目标都是 `.ts`。
      **跨模块导入首选 `#/m/x`**（`m` = 模块名，v0.1.85 起与目录名无关）——不随目录
      结构调整失效，dev/release 同解析；相对路径留给目录固定且相邻的存量代码
- [ ] 用了 `mail`？→ `smtp:` 段已配对应 profile，且 `allowed_from`/`allowed_recipients` **非空**
      （空表 fail-closed）；附件用 `{blobKey}`/`{path}` 引用而非内联
- [ ] L2 + L1 测试跑过并全绿

## 常见陷阱速查
- **v0.2.0 `_system/config` 写**：`PUT`/`DELETE` 仅 DSN 模式（`-c` 指向 DB DSN）——YAML
  模式恒 409，热更走 `POST`（空 body）触发；`auth`/`db`/`server` 段删除必须带
  `&confirm=reset-<名>`；`GET` 回文中的 `******` 占位 PUT 回写会**自动还原**为库存
  原值——想真把某密钥改成字面 `******` 做不到（fail-closed）；匿名请求即使命中
  `anonymous_paths` 也在该端点 401（端点自身门禁优先）；`?wait=0` 只暂存（202），
  换代要再 POST 触发。
- **v0.2.3 `_system/config` 读门禁与审计**：普通认证用户 `GET` 响应**没有** `workers`/
  `leader_status` 键，`doc.platform` 与 `pending.platform` 也一并省略（进程拓扑/特权面
  仅 `superadmin`，字段省略非 403——页面只读视图取 `doc`/`generation` 不受影响）；
  `platform` 段已转表管理段（superadmin PUT 可在线改、随换代生效），`fs` 仍本机禁改；
  配置改动溯源用 `GET /_system/config/audit`（superadmin，`?limit=N`）——写动词/暂存/
  revert/rollback/触发（含 POST 与 JS `server.reloadConfig`）/`oj config init` 导入全落
  服务端流水（`actor` = JWT `sub`，回环豁免记 `loopback`，JS/触发记 `reload_api`），
  页面侧 `system/config-audit` 只是老站点兼容层；审计 `patch` 落库已脱敏、`sha256` 与
  GET 同口径可直接对账；**SQL 直写 `_oj_config` 表不产生流水**（绕开 oj 的路径审计不到，
  属部署纪律）。


| 症状 | 原因 |
|---|---|
| 想「强制重载配置」，却去改 config.yaml 凑 diff（如自增哨兵键）——改完还要担心污染用户配置 | **别凑 diff（v0.1.123）**：`POST {base}/_system/config?force=1` 或特权 JS `server.reloadConfig(true)` 直接跳过幂等闸门强制换代（零差异也装配，`applied` 可空；busy/空 body 校验不豁免；裸 `?force`——无 `=` 的旗——不算强制，值必须 `1`/`true`，v0.1.124 收紧）。反过来，`unchanged` 响应是「活代已与盘上一致」的**幂等成功**——调用方（如安装器）收到它应正常收尾，不是失败 |
| 装完/升级模块（只动 `dist/manifests.yaml`）以为还要手动重启 supervisor（v0.2.7 及此前确实要） | **不用了（v0.2.8）**：supervisor 形态 manifests 锁 diff 已入换代判定——`POST {base}/_system/config?force=1`（或特权 JS `server.reloadConfig(true)`）即 N+1 滚动换代，`applied` 含 `±name@ver` 就是生效凭证；非 force reload 也因锁变判 changed。**文件全部落盘后再调**：锁/挂载解析失败 = 预检 400（不换代）；模块树不完整 = 500 整代回滚（旧代码续服务，修好重调）。改代码**不升版本号**不产生锁 diff（非 force 判 unchanged）——升版本或显式 force。`unchanged` 幂等成功契约不变；staged CAS 段随 reload/force 连带提交 |
| 升级 v0.1.116 后响应多出 `Content-Encoding`/`Vary`/`Cache-Control` 头 / 静态资产被浏览器「永远」缓存 | v0.1.116 静态压缩与默认缓存**默认开**（CHANGELOG 行为变更）。回退：`server.static.compression: false` / `server.static.web_cache_policy: none`。未哈希资产（文件名无哈希段）恒 `no-cache` 是**特性**——要长缓存给 `mounts[].headers` 显式配；`config-production.js` 这类纯字母段名不会被误钉 immutable |
| 前置 CDN/缓存层出现压缩体/明文体互串 | 缓存层没按 `Vary: Accept-Encoding` 分键（oj 恒带该头）。确认不了就 `server.static.compression: false` 让前置层独揽压缩；oj 之上再挂 nginx gzip 属双压冗余（nginx 见 `Content-Encoding` 会跳过，但缓存分键问题仍在） |
| 升级后 HEAD 探针不再 405，但监控流量/副作用暴涨 | v0.1.116 起 HEAD **真实执行 GET handler**（含鉴权与副作用）——HEAD 不再是空操作。探针选轻路由、拉长间隔；按状态码族判活（受保护端点无 token → 401 是正常语义不是宕机；证书过期期 HEAD 同 403）。有副作用的「GET」应改成 POST 或自写 `head()` 顶掉镜像 |
| 压缩缓存目录膨胀 | `<config_dir>/compress-cache` 是派生数据：可整目录删除按需重建；v0.1.119 起按键前 2 hex 分 `<2hex>/` 子目录落盘（旧平铺文件启动时自动迁入）。键含 mtime+len+inode+算法+质量，写新清旧恒一代。只读根/多实例：`compress_cache_dir: ""`（内存直压）或各实例指各自目录 |
| 租户 scoped 表在 sql_guard 下 `db.import` 被拒（`import_under_guard` / `OJ_DB_UNSUPPORTED(capability="import_under_guard")`） | **守卫只能验「某参数=当前 tid」，无法证明导入的每一行都属于该租户**——已登记且 tenant-scoped 的表在 Warn/Deny 下 fail-closed 是刻意设计（放行绝不宽于等效裸 INSERT）。绕行：非 scoped 表导入，或逐行带 tenant 列的 upsert 等逐行租户强制的未来能力；别试图用未登记表绕——Deny 档未登记同样拒 |
| 取消 sqlite 导入后 `importStatus.rows` 是 0、库也是空的 | sqlite append/upsert 走**全单事务**（性能关键）：cancel/fail = 整回滚。PG/MySQL 才是「已提交批保留（rows>0）」。跨方言代码勿假设取消后 rows>0，按 state 分流 |
| 同一份 CSV `db.import` 跑两遍报主键冲突 | **append 不误称幂等**——重复导入撞约束是预期行为。要幂等用 `mode:"upsert"`（PG 任意唯一键 / MySQL 需表上有唯一键 / sqlite 仅 `conflictKeys:["rowid"]`）或 `mode:"replace"` |
| skip 模式 `samples` 的 `line` 对不上「第几行数据」 | `line` = **源文件绝对行号**（1-based，csv header 计 1）——拿去编辑器行号定位原行；换算「第 N 条数据」要再减 header 偏移 |
| 内联 `rows` 导入的列序和 JS 对象书写序不一致 | 缺省列序 = 首行键的 BTreeMap 排序序（serde_json 无 preserve_order）——**生产用法显式给 `columns`**；blob 源同理优先 `columns` 而不是赌表头 |
| 想判定哪些列被降级编码，于是嗅探 `$` 前缀（v0.1.111） | **权威面是语句级清单**：查询响应 `X-OJ-Degraded` 头（按 `{col,type}` 去重，干净结果不打头）/ 导出任务 `exportStatus(taskId).degraded`（干净导出 `[]`）。前缀 `$<type>:` 只是单元格编码——TEXT 列字面量可能恰好撞形，嗅探会误判 |
| 导出 CSV / 查询结果里出现 `$inet:…` / `$point:…` 这类值（v0.1.111） | PG 未解码类型的 base64 编码（按列声明类型降级，替代旧「整条 400」）：查降级清单拿列名 → `atob(payload)` 解码；MySQL `GEOMETRY` 家族仍报错（sqlx 0.9 无字节出口），别期待对称行为 |
| 命令用了「别人家」的配置 / 行为与预期不符（v0.1.57 起） | `-c` 省略时按 **CWD 逐级向上 → `$HOME/.oj/config.yaml`** 搜索——上级目录甚至 home 兜底有一份 config.yaml 就会被采用。`serve`/`migrate`/`openapi` 等依赖后端配置的场景若回落默认会向 stderr 打 `note: no config.yaml found …`；**`oj exec` / `oj info` 自 v0.1.60 起静默回落、不再打该 note**。排查：怀疑被「别人家」config 影响时显式 `-c` 锁定，或 `oj info` 看实际装配的配置段键名 |
| DELETE 返回 405 | 方法名写成了 `delete`，应为 `del` |
| release 下参数路由 404 | build 剥了 `.route`，路由以 routes.js 为准——确认先 `oj build` |
| 启动/`oj build` 报 `verb key 'x' … expected handler function` 或 `non-verb key 'x' … expected nested group object` | v0.1.64 嵌套组判别红线：动词键必须是函数，非动词键必须是普通对象——组上误挂的 `cccc.foo = []` / `cccc.x = 1` / 函数 helper 一律可操作报错（不再静默丢弃）；`.route`/`.schema` 等元数据只挂 handler 函数 |
| release 启动报 `illegal handler chain` | `routes.js` 的 `handler` 段非法（含 `/`、空段、`__proto__`/`constructor`/`prototype`，或段间多一个 `.`）——手改产物恢复或重新 `oj build`；嵌套上限 4 层、自引用在内省期即失败 |
| 组 `.route` 挂了之后目录镜像 404 | 符合预期：组动词各自替换目录镜像（与顶层 `.route` 同语义）；要镜像可达就别挂 `.route` |
| 端点该拆目录、用嵌套组还是平铺（选型） | 同实体多端点用嵌套组、**以实体对象为根**（组名=实体，子组=子资源）；端点独立演化/多人分权拆目录；≤3 个同形端点平铺——详见 api-manual §4「何时采用」与场景 31 |
| 启动失败 manifest | `name` 与目录名不一致（仅平铺树 `-d`；`--module-root` 递归模式下 name 与目录名无关，v0.1.85） |
| `-d` 与 `--module-root` 同时给报错（v0.1.85） | 两者都是「源码树根」，clap 层互斥（exit 2）——嵌套/任意深度布局用 `--module-root`，平铺树继续 `-d` |
| `--module-root` 报 `no manifest.yaml under module root …`（v0.1.85） | 显式指定却命中 0 个 manifest → 非零退出（防 CI 假绿）。确认指向的是含 `<模块>/manifest.yaml` 的源码树根 |
| `--module-root` 报 `is a release tree`（v0.1.85） | 指向了 build 产物（含 `manifests.yaml`）——`--module-root` 只认源码树；产物树用 `-d dist` |
| `--module-root` 下 URL 不是预期路径 / 404（v0.1.85） | URL 前缀取 manifest 可选 `prefix`（缺省 = `name`），**不再由目录结构决定**：`<prefix>/xxx/yyy/api.ts` → `GET <prefix>/xxx/yyy`。核对 manifest 的 `prefix` 与 `name`（`ws.ts` 同口径，v0.1.87） |
| 启动报 `url prefix '…' declared by both module …` / `illegal url prefix '…'`（v0.1.85） | 两个模块 URL 前缀相同（含默认 = name 撞车）→ 给一个加 `prefix` 改名；`prefix` 形状白名单：分段 `[A-Za-z0-9_-]`，禁空段/`.`/`..`/`\`/首尾斜杠 |
| `#/m/x` 跨模块导入在 `--module-root` 下找不到（v0.1.85） | `m` 是 **manifest `name`** 不是目录名——嵌套布局下按 name 写（`#/user/_shared/x`），勿用目录名 |
| postgres 占位符 | **0.1.67 起三引擎统一用 `?`**（宿主对 postgres 自动改写 `$n`）；存量 `$n` 继续有效（`$n`+`?` 混用按序号续接）。计数不匹配在 PG 上提前报 `placeholder count N != params M`；jsonb 存在性判断用 `jsonb_exists(doc,'key')`，**别写裸 `?` 运算符** |
| 在 catch 里按 `e.message` 前缀判别错误类型（或升级 v0.1.88 后 `^ffi db ` 匹配失效） | db 的 reject 自带 `e.code` / `e.retryable` / `e.sessionDisposition` / `e.data`（v0.1.88）——**按 `e.code` 判别**（`OJ_DB_CONSTRAINT` / `OJ_DB_TIMEOUT` / `OJ_DB_UNSUPPORTED` …），引擎原始码看 `e.data.vendor_code`（mysql 数字 / pg SQLSTATE 串）。同时宿主去掉了重复的 `ffi <op>: ` 前缀：`ffi db query: db query: <原文>` → `db query: <原文>` |
| 接了新方言插件后，构造器 / `listTables` / `nextSeq` / `search.*` / `oj migrate` / seed 重放（冷启动或 `oj migrate --with-seed`）报 `OJ_DB_UNSUPPORTED` 但 `db.query` 能用 | **预期（v0.1.88，v0.1.125 补 `--with-seed`）**：宿主只对 `sqlite`/`mysql`/`postgres` 生成 SQL；其他方言上一期只开放裸 SQL 路径（`db.query`/`db.exec`/`db.stream`/`db.tx`）。`e.data.capability` 会点名是哪个 API（`query_build`/`query_sql`/`list_tables`/`next_seq`/`migrate`/`seed`）。别自己按 sqlite 语义拼 SQL 绕 |
| oj-db-jdbc 后端上 `db.dialect()` 恒 `"jdbc"`（vendor 段没进方言名）/ 构造器、`db.import` 报 `OJ_DB_UNSUPPORTED`（v0.1.141） | **预期**：`jdbc:` 后端方言名逐字恒 `"jdbc"`（`jdbc:dm:` 的 vendor 只进诊断日志）；生成 SQL 路径全门控——`e.data.capability` ∈ `query_build`/`list_tables`/`next_seq`/`migrate`/`seed`/`import`。正解 = 裸 `DB("dm").query(sql, params)`（占位符 `?`）+ `db.stream`；`db.export` 导出走流式泵**照常可用**不受门控。完整手册见仓库 `docs/devkit/plugins/jdbc.md` |
| jdbc 后端 DECIMAL 列回 string / DM 的 INT 列回 number（v0.1.141） | 按 `getScale()` 分流：scale>0 的 DECIMAL/NUMERIC 一律 **string**（保精度，别 `Number()` 强转）；scale==0 走整数族回 number——达梦驱动把 INT 上报 NUMERIC，不判 scale 整数列全变 string。超 2^53-1 的整数仍是 `$oj$i64`/`$oj$u64` 十进制串，用 `toBigInt` |
| jdbc 后端 `''` 读回不一定是 null（v0.1.141） | **驱动特定**：Oracle 系把 `''` 存成 NULL，达梦 8 实测**原样保留空串**——跨厂商代码别按任一口径写死，业务侧显式归一 |
| jdbc 信封 DSN 里内嵌 `ENC[...]` 解不开 / 密码被当密文发给了驱动（v0.1.141） | `is_sealed` 要求**整串**密封：config 静态 DSN（裸 URL 或整条 `jdbc:{...}` 信封）整体 `oj secret seal` 成 `ENC[...]`；信封内嵌 `ENC[...]` 字段**不解密**。运行时 `db.client.register` 场景（无静态位可封）用信封 `"password":{"$env":"VAR"}` 降级 |
| 用 `db.dialect()` 猜能力（`d === "mysql" ? A : B`） | 方言名是**开放集**（v0.1.88 起插件 `describe()` 声明什么就是什么），新方言接入后 `else` 分支会把错 SQL **静默**发给它（占位符/`ON DUPLICATE KEY` 全错，报错落在引擎侧）。能力问题**直接调用**并接 `OJ_DB_UNSUPPORTED`；确需方言特有 SQL 用白名单 + 未知方言 `throw`（api-manual「方言边界」/ 场景 45） |
| `cargo xtask plugin <name>` 之后 `oj serve` 报 `plugin file not in plugins.lock.json: …` | 清单锁（v0.1.88）：`xtask plugin` 只拷单库、**不刷新** `plugins.lock.json`。新增/替换插件后跑 `cargo xtask build`（整体归置 + 重写锁）；部署时整体拷贝 `bin/`，禁止增量覆盖 |
| `db.export` 重启后 taskId 报 not found | **有意语义**（非 bug）：id 内嵌 boot tag，跨重启一律 not found 不 failed——防把重启误读成 SQL 错。导出UI应在 not found 时引导重新发起，不是重试轮询 |
| 导出想卡 statement_timeout_ms | 导出是长任务，**不吃**语句超时（合法导出天然超语句窗口）；导出自己的闸 = `maxBytes`（产物字节，超限 failed）。查询响应闸（max_result_bytes）与导出闸是两个 |
| 导出并发被拒分不清是谁满 | 看文案：「global export concurrency limit」= 全局满（等别人）；「per-subject …」= 本人满（等自己的旧任务收尾/取消） |
| 轮询 db.exportStatus 想要 percent | 流式无总行数（percent 需额外 COUNT + 竞态）——不确定进度条 + rows/bytes 文本；`totalRows` 是留档扩展位 |
| REQ-05 语句超时 sqlite「不生效」（单条递归 CTE 跑完才返回） | sqlite 驱动同步步进**饿死 current_thread 定时器**——deadline 只在让步点触发；网络型后端（mysql/pg 插件轴）准点。sqlite 大查询用 `max_result_bytes`（边拉边计真早停）+ `max_rows` 挡（api-manual §13 架构边界行） |
| 超时后 UI 宣称「已向数据库下发取消」 | 只有**插件轴** `e.data.cancelled=false`——宿主弃 FfiFuture 只 free state，服务端语句可能仍在跑（真取消 = ABI 13 车）；**内置 sqlx 三方言（sqlite/mysql/pg DSN）= `true`**（v0.1.114 close_on_drop 真关连接，语句即死）。UI 按 `e.data.cancelled` 措辞：true 说「已停止」、false 说「已超时」 |
| `db.stream` 想拿「是否截断」只看行数 | 用 `it.info()`（**async，须 await**）：`{rows, bytes, truncated, degraded}`——truncate 档的显式信令；`degraded` 是本流 cellenv 降级清单 `[{col,type}]`（按值去重，干净流显式 `[]`，v0.1.112 起，与 `exportStatus.degraded` 同形态——流式无响应头通道，info() 是权威面）。fail 档（缺省）以中途错行 `OJ_DB_CAPACITY` 表达。`timeoutMs` 超配置拒 `OJ_DB_CAPACITY` 点名 `statement_timeout_ms`（只能收紧） |
| `db.forSchema("x")` 在 sqlite 上报 `OJ_DB_UNSUPPORTED` | **预期**：sqlite 无 schema 概念，不静默给垃圾数据（capability=`for_schema`）。sqlite 的「库」清单用 `db.listDatabases()`（database_list：main + attached） |
| pg 上 `forSchema` 想跨 **database** | pg 的 database = 独立连接，物理不可行——`listDatabases()` 只出**清单**（任意库连出 pg_database，不换连接）；跨 database 内视 = 再登记一个别名（一连接=一库）。mysql 无此问题：schema≡database，`forSchema` 即跨库 |
| `forSchema("不存在")` 拿空数组当出错 | 空数组 = scope 下无对象或 scope 名畸形（>128 / 控制字符）——两者**都**返回空（不报错不泄漏），与 listColumns 的「不存在/无权限/别的 schema」同口径。先 `listSchemas()` 确认名字 |
| mysql 上 `listSchemas()` 与 `listDatabases()` 结果一样 | **预期**：mysql schema≡database，两腿同一份 schemata（系统库已滤）。别当 bug 重报 |
| 以为 `db.catalog("ddl")` 的输出是纯定义文本（v0.1.109） | mysql 的 `SHOW CREATE TABLE` 输出**含 `AUTO_INCREMENT=<当前计数值>`**——照抄重放会把计数器固化；pg 拼接器是 best-effort 快照（5 查询无事务），Pool 臂可落不同连接，高并发 DDL 下偶发不一致；跨库重放须自行换索引名（同 schema 唯一） |
| `db.ddlDiff` 把 `to` 写成 `{columns: [...]}` 后 diff 视图全是 DROP / 或以为旧索引会被保留（v0.1.109） | **缺省维度 = 不参与 diff；空数组 = 期望为空（出 DROP）**——`to` 只给 `columns` 时旧表的索引/约束/外键一个不动（这是对的）；显式 `indexes: []` 才会 DROP 全部索引。给 UI 传 to-Structure 时全维度都要带（from 用 `listColumns`/`listIndexes`/`listForeignKeys` 拼） |
| 拿 `db.ddlDiff` 的 statements 直接 `db.tx` 里跑（v0.1.109） | 别——MySQL DDL **隐式提交**，事务里跑会断事务。走 `db.exec` + `allow_ddl`（如 `db.asSystem().exec`）逐条执行 |
| `db.ddlDiff` 里塞带 `;` 的 default/类型/约束定义（v0.1.109） | 预期被拒——verbatim 片段（nativeType/default/definition）拒含 `;`（防语句拆分注入）；标识符只做方言引号+翻倍（合法名可含非 ASCII/空格），NUL/控制字符也拒 |
| 改列名没填 `previousName`，数据没了（v0.1.112） | 不填 `to.columns[].previousName` 的同型一删一增 = **DROP COLUMN + ADD COLUMN**（数据丢失），只在 `warnings` 里给「疑似改名」告警——改名要保数据，必须在 to 列上带 `previousName`（产单条 `RENAME COLUMN`，PG/MySQL 8.0+，索引/约束自动跟随）。MySQL 5.7 无 RENAME COLUMN → 报错 fail-loud |
| 查询结果里的 bytea/blob 内容突然变成 `$bytea:aGVsbG8=`（v0.1.112，breaking） | PG `BYTEA` / MySQL `BLOB`/`BINARY`/`VARBINARY` **含合法 UTF-8 内容**也恒定 cellenv 信封（原 lossy 裸串废止）——别按「内容像不像文本」判别：TEXT 家族永不落入（sqlx 对 binary charset 拒 String 解码）。解码取 `$<type>:` 后 base64，权威列清单看 `X-OJ-Degraded` 头 |
| `db.forSchema("x").catalog("processlist"/"users"/"roles"/"triggers")` 报 `OJ_DB_UNSUPPORTED(for_schema)`（v0.1.112） | 预期——四类是全实例/全库语义，无范围谓词可替换，显式拒绝不静默。要跨 schema 取 triggers 用裸 SQL 查 information_schema/pg_trigger |
| `db.catalog("ddl")` 对视图/函数在低权限 MySQL 账号下报错（v0.1.112） | MySQL 按对象类型选 SHOW 动词（`SHOW CREATE VIEW/FUNCTION/…`），低权限账号可能拒——fail-loud 不换动词；换高权限账号或 `information_schema` 裸 SQL 绕行。跨库视图（scope≠当前库）类型探测落空回退 TABLE 动词也会报错（一期范围） |
| 拿 `db.ddlDiff` 给 serial 表加列后期望它建序列（v0.1.109） | ddlDiff **不生成序列对象**——serial 的 `CREATE SEQUENCE` 不在 ALTER 流里；identity 列自管序列（渲染 `GENERATED ... AS IDENTITY`），且 identity 列跳过 default 文本比对（nextval 是派生物） |
| pg 的 diff 视图里看不到列位置变化 / mysql 出 `AFTER`（v0.1.109） | 预期——pg 无列位置 DDL（位置差忽略，changed 无 position 项）；mysql 位置差产 `AFTER`/`FIRST` |
| 给 `db.ddlDiff` 的列加 `identity` 在 mysql 上报参数错误（v0.1.109） | 预期——identity 是 **pg-only** 能力（`GENERATED ... AS IDENTITY` 非 MySQL 语法）；mysql 的自增是 `AUTO_INCREMENT`（须配 key），不在 ddlDiff 抽象里。pg 上翻转 identity 出 changed + `ADD/DROP IDENTITY` 语句 |

| 按受影响行数判存在/归属，幂等二写失灵（如「已读」再点误报 403） | `run()` 行数三方言在 oj 上都是**匹配行**——mysql 连接协商了 `CLIENT_FOUND_ROWS`（裸 mysql 客户端默认只算「实际变更行」，同值 UPDATE 得 0，这才是坑的来源；oj 运行时已拉齐）。**别依赖行数**：先 `SELECT` 按 `(id, user_id)` 断言归属，再无条件 UPDATE、行数不读——跨引擎安全的幂等写见 api-manual §6「受影响行数的三方言语义」 |
| 启动即退出 | 证书两路径缺一（必配不可绕过）或 redis 连不上（fail-fast） |
| `oj exec` 报 `module '…' missing manifest.yaml` 或 `service dir not found` | 裸 `oj exec` 在没有 config/mounts/`-d` 时会向上**猜** api 目录——在源码仓根会撞上仓库自己的 `src/`。exec **不需要** config.yaml：纯计算脚本直接 `-e` 跑；要后端就 `-c <项目config>` 或 `-d <api目录>` 显式给（v0.1.58 起探测只认「像业务树」的候选，非业务 `src/` 已跳过） |
| 启动报 `no mounts configured` / `mounts[i]: 挂载目录 … No such file` | 准入门（v0.1.58）：顶层 `mounts:`（config + CLI 折叠后）为空——加一条挂载或传 `--api-path`/`--app-path`；挂载目录存在性由装配期 fail-fast（报错含挂载序号与前缀）。CLI 路径相对 CWD，config 挂载目录相对 config 目录。旧 `server.app_path` 等五键已删，出现即报错并输出迁移 YAML |
| 启动失败报 `invalid \`.schema\` on …` | 三种之一：①用了白名单外关键字（`$ref` / `oneOf` / `format` …）或 pattern 不是合法 Rust regex —— 一律 fail-fast，**不会**静默跳过；②`params`/`query` 声明 array/object（死契约）；③**顶层通道名拼错**（`param` / `bodys` / `responce` …，v0.1.70 起通道白名单 `params`/`query`/`body`/`response`，**v0.1.130 起增 `description`**——组级说明，string-only，透传 openapi/MCP；别删它）。报错带 method/pattern/handler/文件 |
| 升级到 v0.1.70 后启动报 `unsupported channel` | 该通道**以前也从未生效**（被静默忽略，接口一直在裸奔）——改名或删除。**不要**用 `schema_validation: false` 绕：该开关只关运行期校验，声明合法性审计不受它影响，绕了还会连带关掉全部入参校验 |
| 请求 400 且 handler 没执行 | 入参违反 `.schema`（校验在 JS 之前）；`params`/`query` 是字符串，声明 integer 时会强转，转不动即 400。逃生门：`server.schema_validation: false`（只关运行期校验） |
| 声明了 `.schema.response`（或平级 `.response`，v0.1.72）但返回字段不合规却没报错 | **这是预期行为**：`response` 只作文档与生成真源（产物带 `x-oj-response-enforced: false`），运行期**不**校验响应（校验失败时请求已执行完，无处可去）。别把它当守卫，也别当脱敏边界。四个声明位并存时优先级：动词 `.response` > 组 `.response` > 动词 `.schema.response` > 组 `.schema.response` |
| 升级 v0.1.73 后下游 client 的 `delXxx()` 编译不过 | `oj openapi`（v0.1.73）把 `del` 动词归一为 OpenAPI 标准 `delete` 操作键，生成函数随之改名 `deleteXxx()`——一次性重命名，调用点全局替换即可；`openapi.json` 里此前手工改的 `"delete"` 不再漂移 |
| `.schema` 里写联合类型 / `format: "email"` 被拒 | 都不在白名单：联合（`oneOf`/`anyOf`/`discriminatedUnion`）改「可选字段 + 单形态」，判别逻辑进 handler；`format` 改 `pattern`。完整对照表见 api-manual「表达力边界：与 zod 的对照表」 |
| 前端 zod 的 `.regex()` 与 oj 侧行为不一致（或 `new RegExp` 直接抛错） | `pattern` 是 **Rust regex** ≠ ECMA-262：lookahead / 反向引用在 JS 里要么编译失败、要么**语义漂移**（Rust 拒的字符串在 JS 放行 = 前端校验被绕过）。只写两边都成立的保守正则，复杂校验下移到 handler |
| `query`/`params` 数值 `enum` 报 `must be one of [1,2], got 1.0` | 旧版根因（已修）：`enum` 按 serde_json 数字变体严格比较，强转得到的 `1.0` 不命中字面量 `1`。**升 v0.1.69+** 即消，**不要**为绕行在 handler 内重校验 / 删 `enum`（那是临时壳，根因已修复——数值 `enum` 现按值比较，`1` 与 `1.0` 等价） |
| CI 里 `oj openapi --check` 非零退出 | 路由表生成的 OpenAPI 与已提交 `openapi.json` 漂移（加了路由/`.schema` 没重新生成）；跑 `oj openapi -c … -d … [--base …] [-o …]` 重新落盘提交即可。`.schema.params` 与路由 pattern 不一致也会在此步 fail-fast。**升 v0.1.70 必须重生成一次**：产物新增 `tags`（模块归属）、`responses.200` 落地、`x-oj-file` 改相对路径 |
| `oj openapi` 报 `operationId … is derived from two different routes` | 两条路由（如 `/user/profile` 与 `/user-profile`）派生出同名 operationId —— 下游 codegen 按它命名符号会静默覆盖；给其中一条设显式 `.route` 改名 |
| seed 没生效/语法错 | 先看启动日志：`seed ok module=… version=… file=… dialect=…` 打的是**实际执行的文件**——只有 `seed.mysql.sql` 时 `seed.sql` 被跳过是预期（v0.1.121 起方言件胜出、兜底件绝不双跑）。语句按 `;` 切分，语句内不得含分号字面量；前置 `--` 注释行允许（v0.1.66 起，方言改写判定先剥注释——此前注释打头会让 `INSERT OR IGNORE` 原样下发 mysql → 1064）。方言相关的写法拆到 `seed.<sqlite\|mysql\|pg>.sql`，别混装进通用件。文件名不规范（`seed.postgres.sql` / `Seed.Sql`）会被忽略并 warn，`oj check` 报 S006 |
| 模糊搜索想手写 `LIKE '%x%'` | **别手写**——用语义化 op：`contains` / `startswith` / `endswith`（v0.1.81），引擎自动转义 `%`/`_`/转义符并渲染 `LIKE ? ESCAPE ?`（转义符为绑定参数，默认 `\`），业务零转义、零方言知识；`like` 只留作高级/框架内部逃生舱（其 `escape` 仅须单字符，多字符报错；不设白名单） |
| `orIgnore()` 写完用 `if (n === 1)` 判幂等 | **错**：三方言 affected-rows 不一致——mysql 协商 `CLIENT_FOUND_ROWS` 命中重复键返回**匹配行 1**，pg/sqlite `ON CONFLICT DO NOTHING` 返回 **0**；应靠唯一约束/事务保证「不重复写」，行数只读「写几条」 |
| `fromSelect` 列对不齐 / select 自带 tenant | 目标 `cols` 与源 select 列按位置一一对齐，列数不符报 `insert declares N columns but the source select yields M`；`cols` 含 `tenant_id` 直接拒（tenant 由服务端按当前租户注入）；`values` 与 `fromSelect` 二选一 |
| mysql 上 `.returning(['id'])` 取回的 id 与库内真值不符 / 想包 `db.tx` 防串号 | v0.1.120 起已修：mysql 无 RETURNING，宿主把 insert 与 `SELECT LAST_INSERT_ID()` **钉在同一连接**（池路径自动包短事务，事务内直接用会话）——`LAST_INSERT_ID()` 是 session 级状态，旧版分两次 acquire 会读到别的连接的上一次插入。事务外也安全，无需再包 `db.tx`；取 id 或提交失败会整条回滚 |
| 升级到 v0.1.83 后 `fromSelect` 报跨模块表访问被拒（`ownership_guard: deny`） | 预期收紧：**源 select 也在归属守卫覆盖内**（此前源表绕过守卫，等于 `INSERT...SELECT` 跨模块搬运）——源表属其他模块就在 manifest 补 `deps:` 声明，或改走已授权路径 |
| `.as("")` / 数字开头等怪表别名报 `illegal alias '<a>'` | v0.1.83 起表别名与聚合/CTE 别名**同一道形状门**（`^[A-Za-z_][A-Za-z0-9_]*$`），请求反序列化期点名拒绝——此前漏到 SQL 渲染只换回一句看不懂的 DB 原生报错 |
| sqlite 上 `fromSelect(...).orIgnore()` | **已支持**（v0.1.128；v0.1.82 曾构造期拒绝）：sqlite 渲染 `INSERT OR IGNORE`、mysql 渲染 `INSERT IGNORE`、pg 渲染 `ON CONFLICT DO NOTHING`。两个必须记住的点：① **只幂等唯一键冲突**——目标表须真有唯一约束，否则连跑两次重复落；② **故障模式跨方言相反**——pg 上 NOT NULL/CHECK 违例照常报错，sqlite/mysql 的宽形态对同样脏数据**静默丢行**。措辞用「只幂等唯一键冲突」，别笼统说「幂等」 |
| 去重计数用 `distinct().all()` 拉行再 `.length` | **静默漏算**：顶层 select 未给 limit 隐式补 100、显式也被 clamp 到 max_limit（默认 1000）——总数超限就少算。用 `select([{fn:"count",distinct:true,field,as}])`（v0.1.82）：聚合一行返回，与 LIMIT 无关 |
| 「清空整表」写裸 `db.exec("delete from t", [])` | 用 `db.table("t").truncate().run()`（v0.1.82）：命名式明示、可 grep。**租户表上只清当前租户的行**（守卫照常注入，清不出租户边界）——要整库清空在 `db.asSystem` 下执行；带 where 报 `truncate does not accept where` |
| 卸载/巡检要枚举当前库的表，按方言分支 `information_schema`/`sqlite_master` | 用 `db.listTables(prefix?)`（v0.1.82）：三内置方言同口径（其他方言 `OJ_DB_UNSUPPORTED`）、前缀转义引擎做（绑定参数）、未登记 registry 的表也返回、按名排序。sqlite 内部表（`sqlite_*`）已排除 |
| JDBC 后端想用 `db.dialect()` 判断真实厂商方言（恒 `"jdbc"`） | 用 `db.describe()`（v0.1.159）：`dialect` 仍 `"jdbc"`，但 `vendorCapabilities` 给出七方言矩阵（duckdb/snowflake/...）。**vendor 值仅作能力路由，绝不拼进 SQL 标识符**；七方言 `db.catalog`/`listTables` 仍受 known-dialect 门控，元数据摄取继续用 `db.query` + `information_schema` |
| 按方言拼 `information_schema`/`pragma_*` 拿列/索引/外键 | 用 `db.listColumns`/`db.listIndexes`/`db.listForeignKeys`（v0.1.90）：三方言同构返回、`nativeType` 是方言原始声明文本（零归一化）、`origin` 统一为 `c`/`u`/`pk`、`name` 只有 sqlite 外键为 null。表名只经绑定参数，不内联 |
| 把 `listColumns` 返回的列名回填 `db.table()` 构造器或拼进裸 SQL | **禁止**：内省是目录读，不是标识符白名单；构造器只认 `SchemaRegistry`（未登记表报 `unknown table`）。需要白名单走 schema.yaml |
| 把 `listColumns/Indexes/ForeignKeys` 的空数组当成「查询出错」 | 空数组 = 当前账号在当前 schema 下**看不到该表**（不存在/无权限/在别的 schema 都归空数组），不报错不区分。要校验表名先用 `db.listTables(prefix)` |
| `listColumns("foo_bar")` 的 `_` 当成 LIKE 通配符去「前缀模糊匹配」 | 表名是**等值绑定参数**，`_` 是字面量，能精确查到名为 `foo_bar` 的表 |
| `select(["*"])` 带 join | 直接报错——全列展开只出基表列，join 列会丢、`undefined` 拿去做授权判断即隐患；要 join 列就显式列名 |
| 上传 413 | 超 `max_upload_bytes`（axum 2x 兜底 + handle 双闸）；**直传路由 `PUT {base}/blob/{key}` 的 413 看 `blob_upload_max_bytes`（默认 1 GiB），两者独立** |
| WS 握手 401 / 连不上（v0.1.30 行为变更） | WS 升级过 oj-auth 守卫了——把 ws 路径加进 `auth.anonymous_paths` 才匿名；浏览器走 cookie 会话天然带 Cookie，CLI 挂 `Authorization` 头 |
| cookie 登录后 GET 通、POST 401 `missing or invalid csrf token` | CSRF 双提交：非安全方法须带 `csrf_header`（默认 `x-csrf-token`），值 = csrf cookie 值；Bearer 命中的请求不查 |
| 登录响应要同时下发 `oj_sess` + `oj_csrf` 两枚 cookie | v0.1.46 起 `json.header` 同名头追加、`Set-Cookie` 合法双发（此前响应头单值，csrf 只能 body 下发 + 前端写 `document.cookie`）；登出记得两枚都 `Max-Age=0` |
| 要接企业 HTTP 表单 / CAS SSO（或任何新登录来源） | 别改 oj-auth 插件——它只是守卫（验签 + 匿名路径 + CSRF），改它 = 动 ABI；登录端点全是业务模块，照抄 `src/oidc/`（场景 28）。**登录端点必须进匿名列表**（无 token 可言，form 与 302 跳转请求都是，`auth.`/`tenant.` 两条都加）；JIT 建号用「`来源:provider:tenant:用户` 键 + `"!<来源>"` 非法占位 hash」（verify 恒 false，锁死密码登录）；CAS 交接 token 不进 URL、302 目标只认 `/` 开头相对路径 |
| `search.ensureIndex` 报 `DDL inside db.tx` | ensureIndex 是 DDL——MySQL 会隐式提交调用方事务；移到事务外，index/remove/query 留在事务内（同连接自动路由） |
| sqlite 全文检索 2 个字查不到 | trigram 对 <3 字符静默零命中——`_shared/search` 自动回退业务表 LIKE；自写 FTS SQL 也要处理该边界 |
| pg 上 `search.query` 报 `placeholder count 1 != params N` | 旧版 `_shared/search` 自写 `$n` 与 v0.1.67 统一占位符计数校验冲突（v0.1.68 已修，升级即消）——业务裸 SQL 同理：**别手写 `$n` 却按 `?` 的个数绑参** |
| `versions.commit` 报 409 `version conflict` | 乐观锁：`expect` 与当前 head 不符或并发撞 `UNIQUE(entity_type,entity_id,version)`——重读 head 重试；省 `expect` 即 last-write-wins |
| 裸 import 报 `Package subpath 'x' is not defined by "exports"` | v0.1.30 起有 `exports` 即封闭语义（Node 一致）：未命中的子路径**不回落** `main`/`module`——检查包的真实导出键，或该包确未导出此子路径 |
| CJS `require("path")` 报 `Node builtin 'path' is not available in oj runtime` | Node 内建不可用——找该包的浏览器/wasm 构建（与 wasm 引擎包同款约定） |
| `blob.uploadUrl` 报 `local blob backend has no upload presign` | local 后端无预签名——s3 才返回预签名 URL；local 用直传路由 `PUT {base}/blob/{key}`（记得带鉴权头） |
| `oj test fixture` 报非幂等 INSERT | fixtures 须幂等写法（`INSERT OR IGNORE` / `ON CONFLICT DO NOTHING`，判据同 S006；v0.1.52 门禁）——改成幂等写法即可重复灌 |
| 子目录里的 `*.test.ts` 没被执行 | v0.1.52 起 `oj test` 递归扫 `tests/`（`_` 前缀目录跳过）——此前只扫首层是静默忽略；升级后注意子目录测试会开始跑 |
| `ws.broadcast` 传对象直接报错 | v0.1.52 起 data 与 `ws.send` 对称：只收 string / ArrayBuffer / Uint8Array，其余报错（此前会发 `"[object Object]"` 垃圾帧） |
| `route_timeouts` 配了不生效 | pattern 匹配**含 base 全路径**（如 `/v1/api/convert/**`），且按声明序首个命中——诊断时先核对全路径与顺序 |
| `{id}.json` 路由没建 | matchit 参数段不得混字面，拆成静态多段 |
| es/blob 调用报错 | config 未配置 `es.endpoint` / `blob:` 段，配置即启用 |
| `fs.*` 报 `NotCapable` | 未配置 `fs:` 段（fail-closed，启用即写 `fs: {root: ./data}`）、路径越出 `fs.root`、或 readonly 下调用写 API |
| `axis("ldap").bind` 一直抛而不是返回 false | 抛 = 连接/协议错；只有 LDAP 拒绝凭据（rc≠0，含 49）才返回 `false`——检查网络/`url`/服务账号，别把 `false` 分支当异常路径 |
| `ldap.*` 报 `ldap not configured` 但 `ldap:` 段已配 | v0.1.54 起 oj-ldap 迁移**泛型轴**——调用面改成 `axis("ldap").<op>(...)`；类型化 `ldap`/`LDAP` 全局是遗留双轨面，装配迁移版插件后报 not configured |
| `axis("x")` 报 `unknown generic axis '<x>'` | 轴没装上（插件未加载/ABI 不匹配）或名字拼错——报错里的 available 列表即当前已注册泛型轴；确认插件在 `plugins:` 清单或扫描目录里 |
| 打包发行版（deploy.sh / npm 启动器）启动报 `no auth plugin loaded`（插件文件齐全）或 `oj serve --daemon` 秒退 | v0.1.55 及更早：glibc 打包形态进程映像是 ld-linux，`current_exe()` 指向加载器，插件发现候选与 daemon re-exec 全部落空——升 v0.1.56+；临时绕法：显式 `OJ_PLUGINS_DIR` |
| `oj serve --daemon` 报 `daemon child (pid N) exited during startup: …` | 子进程启动期失败（config / 证书 / 插件 / 端口任一环节），**真因即冒号后内容**——父进程已从「假成功」改为带因并非零退出，按报错修配置即可；若真因不可捕获（子进程被 kill -9 / 段错误），提示转 server logs 目录 |
| 泛型轴插件撞名（插件作者） | 泛型轴名**避开 10 个保留名**（es/db/blob/bus/kv/auth/mq/mail/ldap/sheet）——撞名的泛型轴会被宿主按名字直接当成定型后端处理；**`sheet` 例外：generic 声明装配期整包拒载**（v0.1.152 保留名 fail-fast，见上）；同名泛型轴多插件提供 → 装配期 fail-fast |
| `ldap.search` 报 size limit | 服务端返回上限（AD 默认 1000 条）——换 `axis("ldap").search_paged(base, { pageSize: 500 })` |
| ldap 查询结果对不上 | `scope` 默认 `sub`（整棵子树）；只查下一层要显式 `scope: "one"`；`filter` 记得 RFC 4515 转义用户输入 |
| `ldap:` 段改了不生效并报错双配置 | 同时写了顶层 `ldap:` 段与非空 `plugins.ldap` 透传——二选一（透传静默胜出，装配期报错拦截） |
| `start_tls` 配在 ldaps:// 上启动报错 | ldaps 已隐式 TLS，StartTLS 无意义——`ldap://` 口才用 `start_tls: true` |
| `search` 报 `operationsError: 必须先完成 bind` | 匿名绑定被目录拒绝——`ldap:` 段只配了 `bind_dn` 却没给 `bind_pw`，又没在 `search`/`search_paged` 用 opts 的 `bindPw` 补上；服务账号 DN 留 config、密码走运行时参数（`axis("ldap").search(base, { …, bindPw })`），二者合并生效 |
| 服务账号密码不想落配置 | config 只写 `bind_dn`，`bind_pw` 经每次 `search`/`search_paged` 的 opts `bindPw` 传入（与 config 的 `bind_dn` 合并，取一即可）；`whoami`/`compare` 仍需 config 同时有 `bind_dn`+`bind_pw` |
| 启动 stderr 打 `unconsumed config sections: […]`（v0.1.54） | 有顶层 config 段没被宿主也没被任何插件消费——多半是段名拼错（如 `cahce`）或对应插件没装；已加载插件只认 `config: "key"` 自报段与 `plugins:<name>` 非空透传。`oj info` / `ojInfo()` 可复查 |
| 插件 init 收到 `{}`（config key 段已配）（v0.1.54，插件作者） | 三级解析第 2 级：自报 `config: "key"` 的段**未配置就给 `{}`**（段可选是既有语义）——插件 init 必须容忍空 cfg 或自行 fail-fast，别假设段必在 |
| 重编后的新插件在旧宿主上加载（插件作者） | 旧插件无需重编（`oj_plugin_axes` 缺失回落 per-axis dlsym）；但**新插件必须配新宿主**——旧 cdylib 换新宿主、或新 cdylib 配旧宿主都须 `cargo xtask build` 全量联编，勿混跑版本 |
| WS 连上但收不到广播 | 订阅只在 WS 会话内有效（`bus.subscribe` 在 HTTP 路径报错）；release 下 URL 含版本段 |
| `bus.subscribe(topic, { group })` 没分摊（每台都收到，v0.1.139） | group 只在 **kafka 臂**生效（同组跨实例分摊：一个事件恰一个实例处理）；进程内总线与 rabbitmq 臂（匿名排他队列天然广播）**忽略 group**——先 `await bus.kind()` 判型；另注意 kafka 臂显式 group 时 `auto.offset.reset=latest`（只收订阅之后的新事件，停机窗口内事件按设计丢弃），缺省组维持 earliest |
| `ws.rooms_cluster: true` 启动被拒（v0.1.140） | 两道门禁缺一即拒：broker 必须是 kafka/rabbitmq（进程内 Bus / InMemoryKV 出不了实例）、kv 必须是 redis 插件——单实例部署**不应开此旗**；broker 是外置集群却没开时只 WARN |
| `ws.close(3003)` 报错（v0.1.140） | 只放行 `1000` 与 `4000-4999` 应用保留区间（RFC 6455），协议保留码（1xxx/2xxx/3xxx）一律拒绝，reason ≤123 字节——表达「不可重试」语义用 4xxx（如 `4403`） |
| `upgrade()` 钩子没拦住越权连接（v0.1.140） | `json.fail(status, msg)` 即拒绝握手（客户端拿到该 HTTP 状态，无 101）；`json.ok` 或**钩子缺席 = 放行**，返回值被忽略——钩子参数带 GET RequestInfo（query/headers/user），鉴权逻辑写这里，别指望 connection() 再补救（那时 101 已发） |
| `roomState` 两客户端互踩（v0.1.140） | 房间态按连接键入：`ws.roomStateSet("room", "<connId>/cursor", pos)`（`<>` 内换自己的键），退出时 `ws.roomStateDel("room", "<connId>/cursor")`——裸键是共享 LWW 语义，会被别人覆盖 |
| 改了 `ext_boot.js` 没生效 | 不做热重载，装配期已冻结 spec——必须重启进程 |
| `ext_boot.js` 里 `await` 报 SyntaxError | 文件无 import/export，被 CJS 启发式包进非 async 函数——加一句 `export {};` |
| fs 相对路径「找不到文件」 | 相对路径解析到 **fs.root** 之下（不是进程 cwd）——想读进程 cwd 的文件请用绝对路径，且绝对路径也必须在 root 内 |
| `fs.readDir` 拿到不是数组 | 返回异步迭代器（Deno 语义）：`for await (const e of await fs.readDir("sub"))` 取 `e.name` |
| handler 里 `await fs…` 顶层报 SyntaxError | run_with/短脚本顶层非 module——包 `(async () => { … })()`；api.ts handler 直接 `async function` + `export default` 即可 |
| `ext_boot.js` 副作用被放大成百上千次 | boot 每个新建 runtime 都跑（模块数 + `pool_size` + WS Worker 数，每路由 `ws.workers_per_route` 个）——只做全局装配，别写库/发广播/打外部接口 |
| `Kafka("x")` / `RabbitMQ("x")` 是 undefined | config `kafkas:`/`rabbits:` 段没配该实例名（或对应插件未装配） |
| poll 报 "requires a task context" | 消费方法只能在 `src/tasks/` 任务文件里用；HTTP/WS 侧发消息用 `send`/`publish` |
| 任务里 `setTimeout` 报 not defined | 运行时无 timer 全局——用 `await tasks.sleep(ms)` |
| `mounts[].api` 填了 URL 但启动报 `URL api requires sha256 integrity anchor` | 远程挂载必须声明 64 hex `sha256` 完整性锚（v0.1.77）——不声明就拒启，别指望它「信任」任何 CDN |
| 远程挂载启动报 `sha256 mismatch` | 下载内容摘要与 config 声明不符——CDN 漂移 / 被篡改 / 缓存损坏都会触发；本地用 `oj build --bundle` 打出并打印 sha256 重新核对 |
| 远程挂载报 `dist root missing manifests.yaml` / `extraction rejected` | dist 根 tarball 解压后须含 `manifests.yaml`；条目若带符号链接 / tar-slip / 特殊文件会被解压器 fail-fast 拒启（与本地 `dist/` 一致，发布前先本地 `oj build` 验证） |
| `oj build --bundle` 报 `manifest not found` 或产物根不对 | `--bundle` 要求先有 `dist/manifests.yaml`；它打的是「整站 dist 根」空前缀包（解压即 dist 根），不是单模块 `*.tgz`——别把 per-module `*.tgz` 当远程挂载源 |
| `--api-path` 传了 URL 启动报错 | 远程挂载的 sha256 只在 config 声明期存在，CLI 折叠期无此上下文——改在 `config.yaml` 的 `mounts[].api` 里声明（v0.1.77） |

| poll 报 "instance busy" | 同一实例已有活跃 poller（任务上下文单 poller）——别并发 poll |
| 任务收不到消息就退了/killed | `timeoutMs` 应远小于 `stop_grace_secs`；被 killed = 宽限到期看门狗强杀（不响应 `tasks.stopping()`） |
| 重启后整段消息重复消费 | commit 按 offset+1 推进该分区——多分区主题按分区各 commit 一次（at-least-once，处理须幂等） |
| 改了任务文件没生效 | 任务无热重载——重启进程（转译缓存按 mtime 自动失效）；池化任务可用管理面 `POST {base}/tasks/{name}/reload`（v0.1.28） |
| 池化任务跑几轮就 `failed` | 单轮 `loop_body` 超 `tasks.pool.loop_body_timeout_ms`（默认 5s）即 teardown + failed 退避重连——长轮询（>5s 一次的等待）别用池化，继续用 TLA + `tasks.sleep` |
| 池化任务里 `tasks.stopping()` 恒 false | 池化任务由 worker 每轮驱动：`loop_body` 返回即一轮结束，天然无需停机轮询/`tasks.sleep`（v0.1.28） |
| 大文件 `http.file(i)` 报 "was streamed to blob"（v0.1.38） | > `max_upload` 的 multipart 文件被服务端流式直落 blob（内存恒定）——用 `files[i].key` 取；要搬运就 `blob.move(files[i].key, 目标key)`（v0.1.47，**别** `blob.get` + `blob.put`），小文件 `http.file(i)` 照常 |
| `blob.readRange` 拿到的数组比 `len` 短 / 是空的（v0.1.47） | 短读截断是契约：`offset+len` 越尾只读到实际末尾，`offset` 过尾返回空数组——按 `head.length` 判分支，别假设拿满 |
| `blob.readRange` 报 `offset must be a non-negative integer`（v0.1.47） | `offset` / `len` 传了负数、小数或 NaN（数据截断比静默取整安全）——取整后再传 |
| `blob.move` 之后 src 读不到 / `blob.copy` 之后 src 还在（v0.1.47） | 就是语义：`move` = 搬移（src 消失）、`copy` = 复制（src 保留）；`src == dst` 两者都是 no-op |
| `db.stream` 在 `db.tx` 里报 `db.stream within an active transaction is not supported (streaming queries run on the connection pool only)` | 流式查询只走直连池，事务内不支持——先 `db.query` 取 id 集，或把 `db.stream` 挪到 `db.tx` 外 |
| `db.stream` 报 `backend does not support streaming` | 该后端没有逐行拉取能力。**真流式**的是核心 sqlite/mysql/postgres 连接与 `oj-db-mysql` / `oj-db-postgres` 两个插件；其余后端要么回落全量（不报错）、要么直接报这个错——改用 `db.query` + 分页 |
| `db.stream` 没报错但内存照样爆 | 后端不支持逐行拉取时宿主会一次取全量（行为等同 `db.query`，只失去内存优势，**不报错**）——按结果集大小分页，或换到 `oj-db-mysql` / `oj-db-postgres` 后端 |
| `db.stream` 取消在 pg/mysql 下是「真取消」，sqlite 只是「协作式」 | v0.1.42 起：`postgres://`/`mysql://` DSN 游标走**专用连接**，取消 = `pg_cancel_backend`/`KILL QUERY` + 断连 → 服务端慢查询立即终止；core/Any（sqlite 等）无服务端句柄，只能**协作式**（下一批返回 `{"error":"cancelled"}`）。别指望 sqlite 的取消能打断正在跑的查询 |
| `db.stream` 报 `too many concurrent cursors (limit 8)` | v0.1.84：pg/mysql 的 typed 游标每条独占一条池外连接（真取消语义的前提），并发上限 8、超限 fail-loud——并行大导出改串行，或及时 abort/close 释放配额（Any 回退路径走池不占闸） |
| 用了 `json.stream` 又 `json.ok` | 流式响应已接管 body，二者互斥——`json.stream`/`sse` 后 handler 直接 `return`，别再包信封 |
| 启动报 `config has ENC[...] sealed values but no decryption key: …` | config 里有密封值却找不到私钥——设 `OJ_SECRET_KEY`（PEM）/ `OJ_SECRET_KEY_FILE` / `secrets.private_key_path`。**不会**静默把密文当明文用（v0.1.33） |
| `ENC[…]` 解不开 / 报 `aes-gcm open failed` | 私钥与加密用的公钥不是一对（换机器时只拷了 config 没拷私钥） |
| 报 `sealed value is v1 (RSA) — v1 信封已移除` | 手头是旧版 RSA(v1) 密文，新版已不再支持；用 `oj secret seal` 以 X25519 重新加密（v1 已整体移除，密钥配置只认 X25519 一套） |
| 想让密文更短 | 信封本就是 X25519 + AES-256-GCM，密文≈明文+62B；`oj secret keygen --out-dir keys` 生成即可，无需额外开关 |
| 拿 `keygen --alg ed25519` 的产物去 `seal`/`open` | 不行——ed25519 是**签名**密钥（`crypto.verifyEd25519` 的作者侧），密封只认 X25519；报 `not a OJ X25519 … PEM` 就是喂错了密钥。反之 `ed25519-public.hex`（raw 32B hex）才是喂 `verifyEd25519` 的，别喂 PEM（v0.1.80） |
| 想把 `--value` 写进 shell 命令 | 别——命令行参数进 shell history 与 `ps`；用 `echo -n 'pwd' \| ./bin/oj secret seal -k pub.pem`（尾换行会被剥除） |
| `/tasks/{name}/start` 对 cron 任务报 400 | 跨 kind 命令被拒：cron 用 `enable`/`disable`，long 用 `start`/`stop`（v0.1.28） |
| `run-once` 对 long 任务报 400 | `run-once` 仅 cron 任务（v0.1.28）；long 任务的「立即跑一轮」= `reload` 或等下一轮 |
| 任务池 CPU 飙高 / `runCount` 暴涨 | `interval_ms` 太小或为 0（0 = 不限制，压测语义）——默认 100ms≈10 轮/s；实测无节奏 4 任务聚合 24.8 万轮/s、CPU 134%（多核空转）。先算写放大（轮率 × 每轮 IO）再调小（§6「性能特征与调优」） |
| `PATCH /tasks/{name}` 报 400 | 只接受 `{enabled, cron}` 两字段（无用户可传脚本路径入口，结构性白名单） |
| `server.reload_api: true` 改了 `db:`/`redis:`/`plugins:` 等后端段没即时换 | 这些是 `restart_pending`：热更**复用首代连接池与插件后端实例**，不重建后端——返回清单提示，实际生效要**重启进程**（`_system/config` 看 `restart_pending`） |
| `server.reload_api: true` 改了 `server.port`/`host`/证书路径没生效 | `server` 段是 `kept_listener`：listener 永生，改了也下个进程才生效（`_system/config` 看 `kept_listener`） |
| `POST {base}/_system/config` 报 403 | 未配 `auth:` 时只允许**回环**调用；远程调度走 Bearer 守卫须先配 `auth:` 段 |
| 配了 `auth:` 的 DSN 模式下 superadmin 账号写 `_system/config` **恒 403**，读却正常（v0.2.2 显性化） | 写/触发门禁（PUT/DELETE/POST 全部形态含 `?revert`/`?rollback`/`?force=1`）判 superadmin 读的是 **JWT payload 顶层 `roles`**：签发没走 `jwt.sign` 的 `roles` 参数（如「roles 走 DB」口径）→ payload `roles` 空/**缺失**（缺键按 `[]` 解码，不 401）→ 恒 403。403 文案自带现值与期望（`token payload roles=[…], expected ["superadmin"] in JWT payload`），看到它就改签发侧，不必怀疑账号/守卫 |
| `oj serve` 起站后数秒静默退出（exit 0，无停机日志），`nohup`/`--daemon`/setsid 全无效 | v0.2.0~v0.2.1 的 supervisor 主循环把「事件通道空闲」误判为「关闭」——空闲 >2s 即优雅停机（U11）。**v0.2.2 已修**：升级即可；同版本可在 stderr 看到任何停机分支的原因行（`oj: supervisor exiting: …`） |
| `POST {base}/_system/config` 报 409 | 上一次热更还在跑（串行锁占用）——等上一次完成再发 |
| `POST {base}/_system/config` 报 400 且 body 非空 | 该端点**只接受空 body**，改配置请直接改落盘文件再 POST 触发 |
| 热装模块报 400 `platform module '…' must not be hot-installed`（v0.1.122） | 装的是 `platform.modules` 特权名——热装特权名 = 继承特权，被抢注拦截（零副作用）。特权模块由部署方放入 `platform.root` 后**重启**生效 |
| 只改了 `dist/manifests.yaml`（没动 config.yaml），POST reload 却返回了新 `applied` | **特性不是 bug**（v0.1.122）：锁纳入变化检测，装/卸/升级模块免重启；`applied` 里 `+name@ver`/`-name@ver` 就是模块条目（升级成对 `-旧 +新`）。空锁 = 卸载全部（reload 放行；冷启动空锁仍 fail-fast） |
| 改 `vars:` 段 POST reload 后新模块没读到新值 / 返回里 `vars` 出现在 `restart_pending`（v0.1.122 行为修正） | `vars`/`oidc`/`db_query`/`db_trace`/`ws` 是**冻结段**——旧版误标进 `applied`（实际从未热生效），现如实报 `restart_pending`，须**重启**生效。模块热装（锁）与 vars 热生效是两回事 |
| 每装一个市场模块就重启一次 `oj serve`（v0.1.146 修） | 旧版把 `auth` 段**整段**报 `restart_pending`——安装器给新模块接线 `anonymous_paths` 后误判「须重启」。0.1.146 起 auth 键粒度：仅 `anonymous_paths` 变化归 `applied`（匿名清单随换代即时生效）；`jwt_secret`/`signing_method`/token 时长/`cookie` 任一变化仍整段 pending。新模块路由本就随 reload swap 即时生效（全量影子装配）——「装完必重启」是安装器对旧 pending 的误读，装器侧升级后即可免重启 |
| `tenant.anonymous_paths` 命中却还是 401 | 它只豁免**缺租户头 400**，**不免 Bearer 验签**——免验签只能配 `auth.anonymous_paths`（v0.1.122 起命中即在前置管线短路、不再调守卫 verify；清单随换代即时生效） |
| `auth.anonymous_paths` 配了 `/_system/**`、`/tasks/**` 启动失败 | 保留段黑名单（v0.1.122）：`_platform`/`_system`/`_lifecycle`/`tasks` 前缀下的匿名条目 fail-fast 拒装——平台保留面有自己的守卫，匿名豁免进不来；`auth` 段不设限（`/auth/login` 本就是业务匿名路由） |
| `--module-root` 下 WS 路由 404 / 握手 401（v0.1.87） | WS 与 api.ts **同口径**：`src/wiki/api/ws.ts`（manifest 在 `src/wiki/api/`）→ `GET {base}/wiki/ws`，`api` 是模块根（布局分隔符）不是路由段；`anonymous_paths` 按守卫面写 `/wiki/ws`。release 仍带版本段（`…/wiki-0.1.0/ws`），与 dev 不同源。新增/删除 `ws.ts` 要重启。**唯一权威面是启动打印的 `ws: N mount(s)` 清单**——别从目录结构推 |
| WS 路由 404（文件明明在） | 文件名必须小写 `ws.ts`/`ws.js`——`WS.ts` 无效（v0.1.5 约定）；路径拿不准就看启动打印的挂载清单 |
| （v0.1.9 已消除）旧帧循环的 const 重复声明 | 新契约为生命周期钩子：模块每 Worker 预载一次——无需处理；可变跨帧状态放 `sess.state`（模块作用域只是只读缓存），见 api-manual §ws.ts |
| WS 帧内 `bus.publish` 自己也收到 | 自回声语义：fan-out 不排除本连接——按字段客户端过滤或发布到别的 topic |
| 查询被拦截 / 启动报 `tenant_id` 相关错（v0.1.15 sql_guard） | `sql_guard: "deny"` 拦截租户条件不匹配的查询（`"warn"` 只告警）：跨租户操作（对账/报表）走 `await db.asSystem()`（请求级 + 审计日志）；共享表须 schema.yaml `tenant: false` **且** config `tenant.shared_allow` 列出，双声明才豁免 |
| 裸 SQL 被 deny 拦「遗漏 tenant_id」 | `db.query`/`db.exec` 的字面检查（best-effort）要求 SQL 显式带租户条件——优先改走 `db.table()` 构造器（自动注入），系统身份走 `db.asSystem()` |
| `db.asTenant` 抛错（v0.1.20） | 三道门禁：`tenant.allow_as_tenant: true` 未开 / 请求不是匿名（未命中 `anonymous_paths` 或已带租户头）/ id 为空；且**请求级只能设一次**（防中途换身份）。公开页正确姿势见 `scenarios.md` 场景 1 |
| **`forTenant(请求参数)` = 跨租户泄露事故**（语句级，v0.1.129） | `db.table(t).forTenant(id)` 的 `id` 吃什么都生效（防护照常、只是换注入值），**必须服务端派生**（企微回调 `corp_id` 查表、管理员重设等）——直接吃 `http.query`/`http.body` 的租户参数就是事故模板。同请求其他语句不受影响；只许顶层语句（子查询/union/cte/fromSelect 源带它必报错）；`toSQL()` 产物别经 `db.query` 回放（守卫按请求租户校验参数，会拒）；命中记审计 `DB_TENANT_OVERRIDE`（`cross=true` 即真跨租户） |
| 尾 `/*` 匿名路径收不到豁免（v0.1.20） | **auth 侧**尾 `/*` 已统一为**严格一层**（旧 oj-auth 是任意深度）；跨层改 `/x/**`。**租户侧自始就是严格一层，无此变更**。装配期只对 `auth.anonymous_paths` 里「旧式前缀形态（只有尾段一个 `*`、其余段全字面）且确实丢了面（有更深的已注册路由）」的条目打聚合迁移 WARN（v0.1.23 起，结构条目与仅差 `**` 零层的都不再点名）；确属有意一层可写 `- { path: "/x/*", one_layer: true }` 消音。`tenant.` 与 `auth.` 两条匿名列表独立，OIDC 跳转请求要都加 |
| 要 302 跳转只会 `header`+`fail` 拼 | 拼出来的是**失败信封体**（非标准形态）。用 `json.redirect(url[, code])`（v0.1.26）：3xx + `Location` + RFC 9110 §15.4 注记（HEAD 为空 body）；`code` 非 3xx 回落 302 |
| SPA 深链 404 / 只回 100 条数据 | 前者：web 挂载写 `spa: true`（v0.1.58 起逐挂载，默认关，api 挂载前缀下的 404 不被吞）；后者：没写 `limit()` 吃了 `db_query.default_limit`（默认 100，看 `X-OJ-Row-Limit` 头） |
| IM 预览 / 爬虫只看到默认 title（页面上 JS 改了没用——爬虫不执行 JS） | 构建期已知路由 → `server.html_meta` 的 `__meta/<path>.json`；**按数据**（issue 标题/分享页正文）→ `server.html_meta_handler` 指一个 GET handler（v0.1.25，`http.query.path` 是**已剥命中 web 挂载前缀**的站点内路径；返回 `title`/`og:*`/… 或信封），配 `html_cache_control` 防盲缓存。见 `scenarios.md` 场景 2 |
| 注入的 meta「生效了但还是看到旧 title」 | 不会：head 里**同名旧标签会先被摘掉**再放新的（浏览器/爬虫只认第一个，v0.1.25 起替换而非追加）。若真没变：壳的 `<title>` 在 `</head>` 之外，或 head 里是 `<script>` 拼出来的（脚本内容不参与替换） |
| 动态 meta handler 里 `db.asTenant` 抛错 / `http.tenantId` 是 null | 派发**恒匿名**：请求头（含租户头）一律不传递（安全边界：否则 `sql_guard: deny` 会把攻击者指定的租户当过滤条件）。按 URL 派生 id → `db.asTenant(id)`，并开 `tenant.allow_as_tenant: true` |
| 预览卡片只在本地对、生产不对 | oj 只在**自己送静态文件**时注入；生产由 nginx/Caddy/CDN 直出 SPA 的话要么改走 oj 托管（web 挂载），要么在反代层做注入 |
| 启动报 `server.html_meta_handler: "…" 不在路由表` / `未映射 GET 方法` | 动态 meta 源必须命中一个 **GET** 路由（v0.1.25 装配期 fail-fast）——常见错因：路径写错、或该路径只有 POST |
| 日志 `warn: html_meta_handler: …` 但页面照常 200 | fail-open 是设计：handler 非 2xx / 超时 / 非 JSON / 信封 `code != 0` 时按静态结果送出。按 WARN 里的原因修 handler，页面不会 500 |
| `vars.get("X")` 恒 `null` | 只有写进 config 顶层 `vars:` 段的键可读（fail-closed；平台**不**读 OS env，也没有读任意 config 键的口子）。值只能是标量（`PORT: 3000` 读成 `"3000"`，嵌套 map/list 是配置错误） |
| `oj test` 读到/写坏了开发库数据 | 未声明 `db.test`（或未给 `--db <name>`）——`oj test` 默认落 `db.test`，启动日志打印 `oj test: using db "..."`；测公开面 handler 要加 `--anonymous` |
| `oj exec` 脚本输出没看到 | `json.ok(x)` 空转（无 HTTP 消费方）——输出用 `console.log`/`log.*`；但 `console` 仅 exec 可用，同一脚本拷进 handler 是 `ReferenceError` |
| `oj exec` 管道里拿到 `INFO` 前缀 / `log.*` 字段混进结果 | v0.1.55 起通道分离：`console.log`/`info` **原样** stdout（无前缀）；`console.debug`/`warn`/`error` 与 `log.*`（含 info 级）走 **stderr** 带级别标签——管道只收 `console.log` 本体；`--log-file` JSONL 语义不变 |
| `oj exec` 的 `-- -x` 被 clap 拒 / 脚本里 `args` 是空数组 | 透传参数必须放在 `--` **之后**（`oj exec s.ts -c config.yaml -- --dry-run`），经 `globalThis.args: string[]` 注入；`--` 前的都归 CLI 自己 |
| `oj exec` import 报 escapes project root / 找不到 `./util` | 相对导入钳制在项目根（config 所在目录）内且**必须显式扩展名**（`import "./util.ts"`）；脚本放项目外连 `./util.ts` 都导不了 |
| `oj exec -e/--code` / `--repl` 里 `import "./util"` 报找不到 | 内联代码与 REPL 行**无基准目录**，不支持相对 import——要复用抽出的模块请改走 `oj exec <file>` |
| `oj exec` 报迁移相关意外 | exec 迁移默认 **off**（serve dev 缺省 auto，两命令相反）；config 显式 `migrate_on_start` 才执行 |
| `yaml.parse` 报 `node budget exceeded` / `alias budget exceeded` | 输入在 1MB 内但 alias 链式展开超预算（billion laughs 防护，v0.1.75）——压缩引用层数；正常 manifests.yaml（千节点级）远离预算。超 2^53-1 的整数为十进制字符串，不是 number |
| `yaml.stringify` 回写 config.yaml 后注释全丢 | stringify 是 serde_yaml 往返，只保语义不保文本——**禁用于 config.yaml**；回写走文本手术三步模式（`fs.readTextFile` → 只改目标段 → `yaml.parse` 复检 → 写回） |
| `yaml.parse` 报 `non-string mapping key` / `expected a single YAML document` | int/bool/null 键与多文档（`---`）都不接受——需键值对齐 machine 产物形态；重复键后键覆盖（不报错） |
| `oj exec --log-file` 没生成文件 | 打开失败只 stderr warn 一次、不中断脚本——看 stderr 首行 warn（路径不可写等） |
| 并发取号撞主键 / 序号重复 | 手写 `select max(id)+1` 的竞态——改用 `db.nextSeq(name)`（v0.1.24，单语句原子；见 `scenarios.md` 场景 7） |
| `db param: u64 value … is not supported on this path` | 在 PG/SQLite 上用了 `toUBigInt()`（它们的 bigint 是 i64）——改存 text 或换 MySQL `BIGINT UNSIGNED` |
| `db(mysql): column 'x' has MySQL type 'GEOMETRY' … does not decode yet` | MySQL 读侧**仍未支持**的类型（`GEOMETRY` 家族、`SET` 等）——**报错而非静默给 `null`**。`DECIMAL`/`DATE`/`TIME`/`DATETIME`/`TIMESTAMP`/`YEAR`/`JSON`/`BIT` 自 **v0.1.94** 起可直接读（十进制与 JSON 出**字符串**，时间出 ISO 8601，`BIT` 出位串），无需再 cast。另：MySQL `BOOLEAN`/`TINYINT(1)` 读出是 `1`/`0`，不是 `true`/`false` |
| PG 读出来 `12.3` 而不是 `12.30`；`1.5` 也不会变 `1.5000`（v0.1.94） | PG `numeric` 走**去尾零规范形式**（sqlx 解 numeric 会丢服务端 dscale，不规范化会出 `1.5000` 这种假精度）。数值精确、不经 f64；要固定小数位用 `to_char(n,'FM999990.00')`。MySQL `DECIMAL` 则保留声明标度（`12.30` → `"12.30"`） |
| `column "n" is of type numeric but expression is of type text`（PG `42804`） | v0.1.94 新支持的类型（`numeric`/日期时间/`jsonb`/`uuid`/数组）**只读**：回写须显式转换 `values (?::numeric)`；数组 `?::int4[]` |
| `tenant guard: tenant id "…" is not a valid integer for numeric column …` | `tenant_id` 列是数值类型但租户头不是十进制字面量——用数字租户 id，或把列改成 text。**注意：`sql_guard: warn` 也硬失败**（warn 只放行「无法判定」，不放行「判定为不匹配」） |
| 启动 / `oj build` / `oj migrate` 报 `tenant_id` 类型非法（v0.1.24） | `tenant_id` 声明类型只能是 `text` / `integer` / `bigint`——`double`/`boolean`/`blob` 直接 fail-fast（没有「等值租户 id」语义）。数值列上 insert/update 的租户等值接受字符串/数字/`toBigInt`/`toUBigInt` 四种形态 |
| 雪花 id / 大整数算错、主键 dup 500 | i64 超 `2^53-1` 读出来是**字符串**；`Number(row.id) + 1` 会静默坍缩到 f64 网格值（下次分配撞主键）。范式：`toBigInt(rows[0].m) + 1n` → 直接回写 `db.exec(..., [next])`（v0.1.22，见 `scenarios.md` 场景 7） |
| `toBigInt` 抛 `not a safe integer` | 传进去的是已坍缩的 number（多为 `Number(...)` 的产物）——传 DB 原样给出的**十进制字符串** |
| PG 报 `column "x" is of type bigint but expression is of type text` | 回写用了字符串——字符串是文本意图，整数要用 `toBigInt(...)`（PG 不做隐式转换；MySQL/SQLite 会转换但别依赖） |
| 同一 SQL 混合参数类型后报 `invalid byte sequence for encoding "UTF8": 0x00` / `insufficient data left in message` | **v0.1.24 起平台自动按参数形态分缓存键，无需再规避**（PG 插件给 SQL 前置 `/*oj:<形态>*/` 签名；MySQL 无此问题）。若仍出现，检查 PG 插件是否随宿主重建 |
| 多库项目只有 `default` 迁了 / 某库启动报 M004 | v0.1.142 起 `oj migrate` 按模块 `manifest.yaml` 的 `db:` 绑定逐组路由——**一条命令全覆盖**，命名库的模块要在 manifest 写 `db: <profile>`（绑定库未声明会 fail-fast 点名，不会静默回落 default） |
| `--db "x" 无绑定模块（…只作用于 manifest.yaml db: 段绑定到该库的模块）` | v0.1.142 起 `--db` 是**过滤器**只跑绑定模块，不再是整轮目标库。报这个 = 没有任何模块 `db:` 绑定到 x（常见于只声明了库、忘了在 manifest 写绑定）；想全量跑就不带 `--db` |
| 模块写了 `db:` 绑定、serve 启动（dev auto / release verify）却把迁移打到 default / verify 报 M004 | **已知缺口（v0.1.142）**：`server.migrate_on_start` 启动门禁与启动期 seed 重放尚不读 `db:` 绑定，只作用 default 库。serve 前先手动 `oj migrate -c config.yaml -d <dir>` 一次（它已按绑定路由）；启动门禁的绑定路由在后续版本跟进 |
| `oj migrate --db X` 把别的模块的表也建进了 X | v0.1.141 及更早的 `--db` 是**整轮**目标库、不读 `db:` 绑定——**v0.1.142 起已修复**（过滤器语义），升级即可；老版本 workaround 是 `--db X --module M` 逐组合跑 |
| 生产看 logs 看不到 SQL / 信封里没有 `_sql` | SQL 追踪 dev 默认开、release 默认关（`v0.1.51`）。生产要开就在 config 加 `db_trace.enabled: true`；dev 模式（无 `dist/manifests.yaml`）直接就有，看 `target="oj::sql"` 的日志或响应信封 `_sql` 字段 |
| 追踪日志/画像里 `params` 是 `"3 params"` 看不到真实值 | `db_trace.redact_params` 默认 `true`（防密码/手机号泄漏）。本地排障关掉脱敏：`db_trace.redact_params: false`（值经 JSON 序列化）；**切勿在生产开明文** |
| `db.sqlProfile()` 返回空对象 `{}` | 追踪未开启（release 默认 / `enabled:false`）——dev 模式或 `db_trace.enabled: true` 下才有数据；同一请求内调用，跨请求重置 |
| `--db "x" not declared in config (db keys: […])` | 库名不在 config `db:` 段（键即库名）——工具**故意不回落** `default`，防迁移打在开发库上 |
| `--redis/--blob/--es/--broker/--kafka/--rabbit` 报 `profile 'X' not declared (available: […])` | 选中的资源 profile 不在对应 config 段（如 `--blob` 不在 `config.blob.backends`）；工具**故意不回落** `default`，防误用开发库/错后端。核对报错里的可用 profile 列表，或补上对应 profile |
| 一份 config 想同时接多源、又只跑同一条 `oj test`/`oj exec` | v0.1.34 起各资源根 key 都支持 `--<key> <profile>` 选源（`db`/`redis`/`blob`/`es`/`broker`/`kafka`/`rabbit`），选中的 profile 在装配期别名为字面 `default`，JS 全局无需改代码 |
| WS 二进制帧 `http.body` 是 null | 设计如此（不做 UTF-8 有损转换）——取字节用 `await http.bodyBytes()`（v0.1.16） |
| 回显二进制协议帧型变成 Text | `ws.send` 帧型由参数类型决定：Uint8Array → Binary(0x2)，string → Text(0x1)——别把字节 decode 成 string 再发 |
| `import "#x"` 报「未找到模块根」 | 该文件不在模块内（`tests/` 用例、`src/tasks/` 任务池），或 `--api-path` 在 project root 之外——这些场景用相对路径（v0.1.18 别名锚点 = 向上最近的 `manifest.yaml`） |
| `oj build` 报「别名 #/m/x 跨模块引用 M 未声明依赖」 | S008 门禁：`M/manifest.yaml` 补 `deps: { M: "^<版本>" }`，或把共享代码放进本模块（`#x` 无需声明） |
| `oj build` / `oj build --check` 报「S009: api.ts 不可被 import」 | 某文件 import 了 `api.ts`（路由入口，相对/别名/`?query`/`#frag` 写法均拦）：**共享逻辑下沉至 `src/<module>/api/_shared/*.ts`，路由入口 `api.ts` 只导出 handler**；npm 裸包 `pkg/api` 不受此限（第三方包子路径） |
| `oj build` 报「扩展名不会进产物」 | 本地导入目标是 `.js`/`.json`——产物只转译 `.ts`，改目标为 `.ts` 或内联 |
| `.route = "_id_"` 没参数化（v0.1.27） | `.route` 值是 matchit 语法：`_name_` 在其中是**字面段**；参数写 `{name}`——`_name_` 是**目录**写法（dev/build 会对该形态打 warn） |
| 请求 `/…/_aa_/…` 落进了参数路由（v0.1.27） | `_aa_` 目录转换后不再有静态 `_aa_` 路由；URL 里写 `_aa_` 会被 `{aa}` 当实参吃掉（实参值就是 `"_aa_"`）。`_shared` 无尾下划线不受影响 |
| 多站点 miss 后 404，明明另一个站点有同名文件（v0.1.27） | **不跨站**是设计：最长前缀命中后只在该站解析 + SPA 回落。`/docs/x` 命中 `/docs` 站就不会回落 `/` 站的 `docs/x`；要共享文件请放各自站点的目录里 |
| `oj build` 报「manifest.yaml 只能出现在模块根」 | 子目录里多了 `manifest.yaml`——它会被当成 `#` 别名的新锚点，删掉即可 |
| `mail.send` 报 `mail not configured` | 未配顶层 `smtp:` 段，或 `oj-mail` 插件未加载（`cargo xtask plugin mail`） |
| `mail.send` 返回 `code:5`（白名单） | `allowed_from`/`allowed_recipients` **空表 fail-closed**——显式列出；或发件人/收件人**未全等命中**条目（条目只能是完整地址或 `@domain`，不做子域通配） |
| `mail.send` 返回 `code:5`（附件路径） | `{path}` 越出 project root（`ensure_within` 拒绝）——用仓内相对路径或改 `{blobKey}` |
| `enqueue` 拿不到结果 | 返回的是 `{code:0,data:{jobId}}`——取 `res.data.jobId`（宿主生成，传入的 jobId 会被剥掉）；完成经 `bus.subscribe("mail.result")`。**跨 profile/模块/租户查不到**是设计（`mail.result` 按归属过滤） |
| `mail.enqueue` 返回 `code:4` | 队列满（背压）：调大 `smtp.queue_capacity` / `workers`，或降低并发 |
| `code !== 0` 想自动重试 | **不行**：`2`/`3` 未启用，永久失败与瞬时失败都归 `1`，分不出可重试性——见 `api-manual.md` §6 |
| IDE 报 `Cannot find module '#_shared/x'` | 该文件尚不存在或不在模块内；`paths` 无法表达「模块相对」别名——创建 `<模块>/_shared/x.ts` 即解析（`global.d.ts` 已加 `#*` 通配兜底消除报错） |
| 流式响应收到的是 `{code,msg,data}` 而非裸流 | 用了 `json.ok`——流式必须 `json.stream`/`json.sse`，二者**绕过信封**直接写裸 body（v0.1.35） |
| SSE 客户端收不到帧 | 用了 `json.stream` 却没按 `data: X\n\n` 帧格式——要自动帧化用 `json.sse`；心跳保活 15s（`:\n\n`），静默超 15s 的连接可能被代理掐断（v0.1.35） |
| `json.stream`/`json.sse` 的 `opts` 想设 `event:`/`id:` | 不支持——`opts` 仅 `status`/`contentType`/`fileName`/`disposition`；自定义 SSE 字段自己拼进 `write("event: x\ndata: y\n\n")` |
| 流式写二进制（图片/附件）乱码或不全 | `write` 传了 `string`——会被当 UTF-8 文本而失真（v0.1.65 前根本不支持二进制）。**二进制必须传 `Uint8Array`/`ArrayBuffer`/类型化数组**，走字节通道逐字节无损；`fileName` 一并设 `Content-Disposition` 让浏览器另存为原名（无需 302 到免鉴权 blob 路由）。文本 CSV/JSON/SSE 行仍传 `string` |
| 跨域启动直接报错退出 | `server.cors.credentials: true` 且 `origins` 为空——带凭据的 `*` 非法；配显式 `origins`（v0.1.35） |
| 跨域响应没有 `Access-Control-*` 头 | `server.cors` 段没写（缺省不挂 CORS 层，与旧版一致）；或 `origins: ["*"]` 不展开——放行任意源就把 `origins` 留空（v0.1.35） |
| `crypto.aesGcmEncrypt` 传 24 字节密钥报错 | 不支持 AES-192——密钥仅 16（AES-128）/32（AES-256）字节的 hex 或 base64；应用层加解密，密钥自管不进 config（v0.1.35） |
| `crypto.verifyEd25519` 报 `verifyEd25519: key not hex/base64` | 公钥传了 base64url（含 `-`/`_`）或 PEM——只收 hex/base64 编码的 32 字节**原始** key（PEM/SPKI 不支持）；签名同理只收标准 base64（**base64url 不支持**）。格式错抛错、验签不过返回 `false`（v0.1.75） |
| 特权模块运行时报 `NotCapable: module 'x' is not platform-privileged` | 部署形态陷阱：模块必须部署在 `platform.root` 下**且**该目录列为 `mounts[].api` 条目（归属与路由只能来自挂载 discover），再加 `platform.modules` 名单——三缺一都拿不到特权；`platform:` 段整个不配则报 `platform not configured`（fail-closed，v0.1.75） |
| `kv.lock` 的 `unlock()`/`extend()` 返回 `false`（v0.1.138） | **租约已失（过期或被夺）——必须立即放弃所守护的工作**，不是「重试一次」。正确性不得依赖锁：压实/换快照类关键提交在提交点再 `kv.cas(代际键, expected, new)` 校验（kv CAS 失败则禁止一切后续写），锁只是吞吐优化。另注意：`unlock` 二次调用返回 `false` 是正常语义（token 已删），不是 bug |
| 多实例部署用内存 KV 的 `kv.cas/setNX/getSet/lock` 做跨实例协调（v0.1.138） | 内存 KV（未配 `redis.default`）的原子原语与锁**进程本地**——多实例下 `kv.lock` 会**各自成功**（假单飞），压实类任务可能并发双跑写坏数据。跨实例协调必须配 `redis.default`（见 api-manual §13 限制表） |
| `exec.run` 报 `NotCapable: … not authorized for exec` / `template mismatch` / `ambiguous` | **exec 授权 ≠ `platform.modules`**（两名单独立，只配一边拿不到另一边）：`platform.exec.<模块>.allow` 里要有匹配的 argv 模板——literal token 逐字相等、`${path:}`/`${raw:}` 占位符恰吸一 token、同一 argv 命中两条模板即歧义拒绝（v0.1.75） |
| `exec.run` 里给子进程传相对路径就以为出不了 jail | cwd 钉在 fs.root 但**不构成隔离边界**——路径越界防线在 `${path:}` 占位符校验（`fs.root ∪ trusted_paths`），别把越出集合的路径交给子进程（v0.1.75） |
| exec 子进程里 `argv[0]` 和模板首 token 不一致 | 预期：宿主侧把首 token 解析为**绝对路径**（"oj"→服务进程自身；其余 PATH 解析，Windows 裸名再按 `PATHEXT` 补 `.exe`/`.cmd`）再传给子进程；模板首 token 必须是裸名（路径分隔符直接拒）（v0.1.75） |
| linux glibc 打包部署里 `exec.run(["oj","migrate",…])` 子进程 exit 127、stderr 有 `error while loading shared libraries: migrate: cannot open shared object file` | v0.1.125 及更早的 OJ-10 缺陷：该形态进程映像是随包 `ld-linux`，旧解析照原样 spawn → ld 把 `"migrate"` 当共享对象加载。升 **v0.1.126+** 后 `"oj"` 自动经随包加载器重定向到 `oj.bin`（spawn 语义不变）；此前加的消费方 wrapper 补丁（如 `ojmig`）可撤（v0.1.126） |
| `exec.run` 大 stdin 报 `exec timed out after N ms` | stdin 写入也在超时窗口内：子进程不读 stdin 且输入大时 write 阻塞 → 超时兜底组杀（缺省 30s）——大 DDL / 大输入显式调大 `timeoutMs`（硬上限 600s，超出钳制）（v0.1.75） |
| `exec.run` 回调形态 / `exec.spawn` 里传 `stdin` 没生效 | v0.1.83 订正：此前仅无回调的 `exec.run` 支持 `stdin`，回调 / `spawn` 形态**静默丢弃**（子进程 stdin 恒 null，`sh -c cat` 直接吃空输入）；现在三形态语义一致（一次性写入后关写端）——老代码里为绕过而写的临时方案可以删了 |
| `exec.run` 跑 `oj migrate` 大 DDL 报 `exec timed out after 30000 ms` | 经 `exec.run` 调 `oj migrate` 执行大表 `ALTER`/索引迁移时，30s 默认超时不够（迁移**不**走 stdin 写入，但仍受同一 `timeoutMs` 窗口约束）——显式 `timeoutMs` 调大（< 600s 硬上限），否则超时组杀留下半截账本（v0.1.75） |
| Windows 上 `exec.run(["sh","-c",...])` 必败（`command resolve failed`） | Windows 无 `sh` 可执行、且不自动探测 Git Bash——跨平台模板别写 `sh -c`，改用 `cmd /c`：`["cmd","/c","echo","hello"]` / `["cmd","/c","type","__JAIL__/in.txt"]`。`cmd` / `tar` 等裸名由 resolver 按 `PATHEXT` 补全为 `cmd.exe` / `tar.exe` 后 spawn（v0.1.117 起支持；此前 Windows 分支只按字面名找文件，裸名恒失败） |
| Windows 上 exec 输出中文 / `tar -tvzf` 结果出现 `�`（U+FFFD） | 子进程输出是本地代码页（GBK / CP1252）。v0.1.117 起缓冲形态与回调形态**一致按有损解码**返回（非法序列 → U+FFFD），结果带 `encoding: "lossy"`（**仅非 UTF-8 时出现**），不再抛 `not valid UTF-8`。要精确字节用 `exec.spawn` 取原始 `Uint8Array` 并按实际代码页解码（如 `new TextDecoder("gbk")`）；`chcp 65001` 只改控制台、不改管道编码，别指望它 |
| Windows 上 exec 输出比对总差一个 `\r` | `cmd /c echo` 恒以 CRLF 收尾、`cmd /c type` 原样吐文件字节（不补行尾），oj **不做** CRLF→LF 归一（与 `Deno.Command.output` / Node 同口径）——跨平台文本比对用 `trimEnd()` / `split(/\r?\n/)`，别写死 `"\n"`（v0.1.79） |
| Windows 上 `cmd /c echo` 同时配了 `${raw:word}` 和 `%${raw:NAME}%`，`echo %VAR%` 恒报 `exec template ambiguous` | 同一位置的**裸 raw 是 `%…%` 包裹 raw 的超集**：`%X%` 形态 argv 同时命中两条 → 歧义拒绝（不静默择一，报错只给命中条数不给模板原文）。错开办法：其中一条写成全字面模板（`cmd /c echo hello`），或换不同命令名 / 不同 literal 段落（v0.1.79） |
| 安装器靠 `oj migrate --format json` 的 JSON 解析成功就当迁移成功 | json `error` 字段已脱敏（`<scheme>://***@host`，不漏密码），但**退出码**才是成败真源：任一模块失败 json 仍成功解析、只是 `results[]` 里 `ok=false` 且进程退非 0——安装器必须校验 exit code，不能只 `JSON.parse` 成功 |
| 装完带 `seed.sql` 的模块，数据面是空的（要等重启才灌） | **预期（v0.1.125 前）**：seed 只在冷启动 `!reused` 时重放，安装器 `ojm install` 只跑迁移、不跑 seed。运维/CI 直跑 `oj migrate --with-seed -c config.yaml -d dist <module>` 把迁移+seed 一起做完（严格 migrate→seed、幂等可重跑）；安装器端到端接入（`buildMigrateCmd` 传旗标 + `platform.exec` 白名单 + `MIN_OJ_VERSION`）留待下游单独交付，别误以为装完即就绪 |
| release 启动报 ``manifests.yaml missing or empty — run oj build first`` / ``lock points to missing version dir`` / ``symlinked version dir`` | （v0.2.9）seed 重放与路由同口径只认 `manifests.yaml` 活跃版本锁，历史版本目录不再重放、也不回退全扫（避免旧 seed 把旧权限写回）；先 `oj build` 刷新锁与活跃目录，活跃目录不得是软链；热更复用空锁合法放行。升级前若历史版本目录仍在，须先停机、备份并移出非锁 `wiz-pm-*` 目录再重启（退出码 1） |
| `oj migrate --with-seed` / `oj schema diff` / fixture 报 ``missing or empty — run oj build first``（或 `lock points to missing version dir`） | **预期（v0.2.9）**：这些冷启动入口与路由同口径 fail-closed——release 树只认 `manifests.yaml` 活跃版本锁（空锁 `{}` / 坏锁 / 锁指向缺失或软链目录即拒，迁移前零副作用）。先 `oj build` 刷新锁与活跃目录；`-d dist` 指向产物树按 `dist/manifests.yaml` 是否存在判定 mode（文件整个缺失 = dev 树） |
| `oj migrate --with-seed` 报「语句类型 … 不在白名单」/「非幂等 INSERT」 | 新入口 fail-closed：只放行**幂等 INSERT**，拒绝 DDL / `UPDATE` / `DELETE` / `REPLACE` / `PRAGMA` / `ATTACH` / 事务控制 / `INSERT … SELECT` / 裸 `INSERT`（含 `/*x*/ DROP` 行首注释绕过）。执行前全量预扫、命中即零行落库——把 seed.sql 改成 `INSERT OR IGNORE` / `INSERT IGNORE` / `ON CONFLICT DO NOTHING` 后重跑；或去掉旗标交由下次冷启动 |
| `oj migrate --with-seed` 迁移成功却退非 0 | seed 失败使**整条命令**退非 0（迁移已提交、seed 未灌）。看 stderr 前置诊断点名的模块/文件/语句，修复后重跑本命令（幂等、安全重试）；`--format json` 顶层 `seed.results[]` 的 `ok=false` 携脱敏原因。与 `--baseline` 互斥 |
| 升级后 `crypto.sha256Hex(123)` / `sha256Hex(null)` 抛 TypeError | v0.1.75 行为变更（fail-loud）：非 string/二进制入参旧版经 `String()` 强转求摘要，现直接抛错——旧脚本显式 `String(x)` 再传，或改传 `Uint8Array` |
| `crypto.md5Hex` 用在凭据/签名/完整性校验上 | MD5 已密码学破损——仅限**非安全场景**（缓存键/etag/旧系统兼容），安全用途改 `sha256Hex` 或 `bcrypt`（v0.1.75） |
| 写 `http.module.name = "x"` 抛 `TypeError: Cannot assign to read only property` | 预期（v0.1.76）：`http.module` 是框架授信依据（归属守卫/bound_db/平台特权）故冻结只读。strict（ESM / api 文件 CJS 包装）下写/delete 抛错；`require()` 的 CJS 代码（sloppy）写它静默无效——两条路径都改不了框架状态。只读用即可；测试要伪造身份走真实路由 |
| `http.module` 是 `null`，`http.module.name` 直接 TypeError | 按 handler 文件所在目录判定（非请求来源）：任务桥、WS 帧（含模块目录内的 `ws.ts`）、`run_with`、启动期内省期无模块上下文——先判 `null`（与 `http.user` 匿名同款）；页面 meta 合成派发在模块目录内**有值**（v0.1.76） |
| 把 `http.module.version` 回显给外部客户端 | version 是指纹面——日志/内部打点用即可，勿进响应体/错误消息外发给客户端（v0.1.76） |
| `exec.spawn` 后不 `for await` 消费，子进程卡住不退 | 真实子进程背压：stdout 经有界 mpsc（16 槽 × 8KiB）送达，JS 不拉取 → 通道满 → drain 在 send 挂起 → 子进程管道满 → 子进程自然暂停。不是 bug；先消费（或 break）再 `h.exit()` 才会返回（v0.1.78） |
| `exec.run` 带 `onStdout`/`onStderr` 回调后还想要整段 stdout | 回调形态**其实也缓冲**（v0.1.79 订正：实现把全部分块攒在内存后 merge，返回 `{ code, stdout, stderr }`，只是解码为**有损**、非 UTF-8 不抛）——真正不占内存、拿原始字节的是 `exec.spawn` 逐块消费；用回调形态仍受 10MB 合计上限约束 |
| 拿 `exec.spawn` 的 `rid` 去 kill 别人的进程 | 句柄 rid 是本次 runtime 的 ResourceId，进程内局部；`kill` 只杀自己 spawn 的会话，无 pid 入参，跨模块 / 跨请求不可达（v0.1.78） |
| `exec.run` 带回调 / `exec.spawn` 时超时或输出超限却没抛错，以为跑成功了 | **只有无回调的缓冲形态抛** `exec timed out` / `output limit exceeded`；回调与流式形态是整组击杀后把 `code` 打成 **137** 并截断输出（不抛）。别用 `try/catch` 判成功——必须同时校验 `code`，且别把截断的 stdout 当完整结果（v0.1.79） |
| 给某库配了 `db_access.<alias>.read_only: true` 却没生效（v0.1.89） | 该库条目的 `enforce` **继承** `defaults`（默认 `off`）= 不设防。要么把 `enforce: deny` 写进 `defaults`，要么在该库条目里显式再写一遍——**整条覆盖的直觉在这里是错的**（逐键继承正是为了防「全局设防被局部微调静默解除」） |
| `db_access` 的 `allow.sources` 写了 `ws` / `anon` 永不命中（v0.1.89） | source **只有** `http` / `task` 两个取值：WS 帧跑在 HTTP 桥上记 `http`，没有 `ws`/`anon`。定时任务（无 user/module/tenant）走 `sources: [task]` |
| 定时任务访问被授权库报 `db_not_granted`（v0.1.89） | 任务桥 `run_task` 走默认 `RequestInfo` = 无 user、无 module、无 tenant，只有 `sources` 维可命中——别指望 roles/tenants/modules 维 |
| `db.asSystem()` 之后 `db_access` 仍然拒绝（v0.1.89） | asSystem **只绕过租户防护**，不豁免访问控制（有意设计：否则它就是 access control 的万能逃生口）。升级到 `deny` 档前先查存量 asSystem handler |
| 裸 SQL 在 `deny` 档被判 `db_unknown_risk` 但业务看着很正常（v0.1.89） | 风险分类是**词法**不是解析器：串未闭合（反斜杠）、注释断词、CTE/窗口/存储过程体都会落 `unknown` 并按最严档拒。修法就是文案里那句——**改用 `db.table()` 构造器**（走精确意图判定，不依赖词法）；真要裸 SQL 就先 `warn` 灰度看日志 |
| 配了 `db_access` 就以为库被保护住了（v0.1.89） | 它是**宿主侧护栏层**：`read_only` 是文本级判定（真写防线仍是 DB 账号 GRANT），`max_rows` 对 `db.query` 是**取回后截断**（不是限流）。且**不约束**平台自生成 SQL 与 `oj migrate` 等 CLI 通道 |
| 用 `db.client.register` 登记了数据源，查询却报 `db_not_granted`（v0.1.91） | 未声明 `db_access.<name>` 的动态库**默认 deny**（fail-closed，防「登记即全员可查内网库」）：必须在 `db_access.<name>.allow` 显式授权后才能 `DB(name).query/exec/introspect`。`db.client` 只暴露**管理面**，使用面一律 `DB(name)` |
| `db_client.enabled` 没开就报 `db_client_disabled`（v0.1.91） | 默认 false（fail-closed）。`enabled=true` 且 `allow` 四维全缺会被装配期拒启动（防「开了忘配」全开，SSRF 面）；`max_entries==0` 同样拒启动 |
| `db.asSystem()` 之后 `db.client.register` 仍被拒（v0.1.91） | 登记门与库级访问控制一致：`identity` 不读 `ReqState.system`，asSystem 只绕过租户防护、不豁免授权。管理员通道走 `db_client.allow.roles` |
| `db.client.delete` 后立刻 `DB(name)` 拿到陈旧实例（v0.1.91） | `delete` **已自动** `dbCache.delete(name)`；若业务绕过 `delete` 自行改注册表、或直接复用一个被删别名，须自己驱逐 `DB()` 缓存，否则读到陈旧连接 |
| `oj serve` 重启后动态登记的库全没了（v0.1.92） | 框架**不**自动落盘：`db.client.register` 构造的实例是进程内存的，进程退出 / HUP 全量重建后全部丢失。要跨重启保留，由**应用侧**负责——应用在自己表里存 `(name, ENC[...] 密文 dsn)`，启动初始化 handler 里逐条 `db.client.register` 重建；框架不提供 `db_client.persistence` 之类的自动落盘配置 |
| `db.client.test` 连试几口内网地址后被锁一阵（v0.1.97） | 刻意的防扫描锁退：同主体**连续 8 次 connect 失败**（含 5s 拨号超时 / 认证失败）→ 60s 内一律在**拨号之前**拒绝（错误带 retry 秒数），成功一次即清零。批量试连请逐个验证 DSN 正确性，别把 `test` 当扫描器；被锁等 60s 或重启进程 |
| 动态库上开很多 `db.stream` 报 `stream budget exhausted (db_client.max_streams)`（v0.1.97） | 所有动态别名共享一条**全局**流游标预算（缺省 32，不排队）。关掉跑完的流（`signal`/`db.cancel`/close 都会自动释放名额）或调大 `db_client.max_streams`；容量规划看 db-guide §11.6 的真实并发算式（`max_entries × (池 + 8)`） |
| 同一用户登记到第 33 个动态库被拒 `per-owner cap`（v0.1.97） | 单主体登记上限（缺省 32）：先 `db.client.delete` 腾名额，或管理员调大 `db_client.max_per_owner`（不得大于 `max_entries`，装配期会拒启动） |
| 日志里 grep 不到 `DB_SESSION_*` / `DB_CLIENT_AUDIT` 前缀了（v0.1.98） | 审计事件 stderr 归一为 **`OJ_AUDIT: kind=…`** 单一格式（旧散点前缀退役，日志解析器要更新）；同时事件入进程内环形存储，用 `audit.query({kind, user, alias, sinceMs, limit})` 检索（读门 = `audit.allow`，缺省不限制 → 装配期 warn） |
| `audit.query` 查不到重启前的操作 / 审计被删 | 审计存储是**进程内**环形缓冲（缺省 2000 条 / 24h，双限自动清理），**不跨重启**、无防篡改——要持久化/防篡改接外部 sink（导出走 `audit.query`，或从宿主 `audit::emit` 单一出口接） |
| 想让应用自己落盘 DSN 却直接存明文（v0.1.92） | 应用侧持久化 DSN 必须复用既有 `ENC[...]` 密封（`secret.seal`），绝不写明文；解封失败（无 `OJ_SECRET_KEY`）应 fail-loud，不当明文用 |
| 改 `db_access` / `db_client` 段以为热更即时生效（v0.1.93） | 这两段不在热更即时生效范围（StableState 不可变），改了会被标 `restart_pending` 提示重启，不会静默盲区。运行期零重启改授权请用 `db.access.grant/revoke` |
| `db.access.revoke` 当「删库」用（v0.1.93） | revoke 只撤运行期授权项、别名**回落 config**（非删 config）；对纯 config 兜底项 revoke 显式报错（防越权/DoS 撤销他人静态授权）。真删库是 `db.client.delete` |
| `db.access.grant` 填空 allow 想「对全员放行」（v0.1.93） | 空 allow 被 host 拒（运行时授权严禁对全员放行）。必须至少限制 `modules`/`roles`/`tenants`/`sources` 一维 |
| 以为 `db.access.grant` 能覆盖 config 的 `deny`/`read_only`/`max_rows`（v0.1.93） | 运行期 grant **只注入放行维 allow**，不放开 config 的 `read_only`/`max_rows`——防提权；config 无 allow 时 grant 成为白名单（`off` 抬到 `deny`），已有 allow 时逐维并集追加 |
| 以为 `enforce: deny` = 拒所有人（v0.1.93 校正） | `deny` 是「拒绝违规」：写了 `allow` 就是白名单（命中放行）；没写 `allow`（= 不限制主体）则主体全放行、策略位照常执行。拒所有人要用动态库未声明或 `allow: {roles: []}` |
| 跨 isolate 失效依赖 `db.epoch` 当安全边界（v0.1.93） | 查询 op 始终按名从 host registry 重解析 accessor，正确性不依赖 JS 持有的 epoch；即便恶意 handler 覆写缓存 epoch 跳过失效，也拿不到已删连接（host 直接报未登记） |
| 多步流程想把一个事务跨请求（把 `db.tx` 回调里 `await` 下一个请求 / 自己存连接） | 做不到——`db.tx` 的事务边界就是**一个请求**，handler 返回即提交。跨请求用 **`db.session`**（v0.1.95）：`begin()` 拿 `tx_ab12_…` id，后续请求 `attach(id)` 后所有 `db.query`/`db.table()` 都落同一条连接，最后 `commit(id)`。缺省**关闭**（`db_session.enabled: true` 且 `allow` 命中），不开就报 `db session: cross-request transactions are disabled (set db_session.enabled: true and declare db_session.allow)` |
| 把 `db.session` 的 id 当普通业务字段回给前端 / 写进日志 | id 是 **bearer token**（谁拿到谁能改这个事务的未提交数据）。日志与报错只出现 `tx_ab12_…` 前 8 字符；存服务端会话记录或加密下发，别放 URL / 埋点 |
| 会话里手写 `BEGIN` / `SET` / `USE` 想「控制事务」 | 一律拒绝：`... is not allowed inside a cross-request transaction`。**为什么**：MySQL 这些语句**隐式提交**，先写→`BEGIN`→`rollback` 会得到假回滚（数据已落库）。提交/回滚只用 `db.session.commit/rollback`；会话里也别开 `db.tx`（双向互斥），`db.stream` 也不可用 |
| 一个 `db.session` 想跨两个库别名 / attach 后另一个库照常查 | 会话锁**一个别名**的一条连接：跨别名报 `db session is attached to db 'x', not 'y' (detach first)`；判权用会话登记的别名而非当前请求的模块绑定（防「A 库判权、B 库执行」）。要换库先 `detach()` |
| 开了会话后同别名其它请求莫名卡住（sqlite） | sqlite 池刻意只有 **1** 条连接，会话独占它直到 commit/rollback/超时。装配期已 `warn:`——跨请求事务只用 mysql/postgres |
| 会话里的数据过一会「自己没了」/ 进程重启后 id 失效 | 生命周期归 host：空闲 `idle_timeout_secs`、总寿命 `max_lifetime_secs` 到期 → 先 rollback 再摘表（`DB_SESSION_TIMEOUT`），**没有自动提交**；`db.client.delete/reRegister` 会判死该别名全部会话。长流程每步 `touch(id)` 只推空闲计时；真要持久化请落业务表 |
| 给「只读展示型向导」开会话又怕它被用来写（G9，v0.1.99） | `db.session.begin({ readOnly: true })`——位 begin 时定死，该会话 Write/DDL 在 **op 层**被拒（直发 op 也拦得住）；错误 `… is read-only …` 且 `e.sessionDisposition === "keep"`（会话不被判死）。位不可变：要写就开新会话 |
| 危险语句靠 `allow_dangerous: true` 一刀放开（G9，v0.1.99） | 加 `dangerous_confirm_token`：配 token 后即便 `allow_dangerous: true` / `enforce: off`，危险写仍须请求头 `x-oj-confirm` **逐字**匹配（前端「确认执行」弹窗的用武之地）；放行每条落 `DB_DANGEROUS_CONFIRM` 审计。token 只来自 config——运行期 `db.access.grant` 绕不过 |
| `db.catalog("sequences")` 在 sqlite / `db.catalog("ddl","表")` 在 pg 报 `OJ_DB_UNSUPPORTED`（v0.1.100） | 刻意的：catalog 是 **kind × 方言能力矩阵**（sqlite 批 a 只有 views/ddl；pg 的表 DDL 无原生等价、仅视图定义）——**报错不静默回落**。矩阵见 db-guide §6；缺的能力等批 b 或走业务 handler |
| 想用 `axis("mongo")` 直调管理面 connector（v0.1.100） | 调不到——`mgmt.axes` 收编的轴在装配期从 `axis()` 公开面**消失**（特权旁路封堵，防绕过双档 allow/审计/并发闸）。管理调用只走 `mgmt.call`；`readOnly` 是插件自报（宿主不可验证），connector 须第一方 |
| 想用 `axis("predict")` 直调预测引擎（v0.1.145） | 调不到——`predict.axis` 与 `mgmt.axes` 同款收编：装配期从 `axis()` 公开面消失（报 `unknown generic axis 'predict'`），`ojInfo().generic_axes` 也不含。引擎只可经 `predict.run`（宿主三闸：dataScope fail-closed / consent 授权表 / timeout + ticket 契约；`OJ_PREDICT_SCOPE`/`OJ_PREDICT_CONSENT`/`OJ_PREDICT_ENGINE` 按闸分流）；租户数据出境走自建 `fetch` 外呼预测服务 = 绕过合规治理（无审计痕迹） |
| `predict.run` 的 consent 不是交互式授权（v0.1.145） | `predict.policy.grants` 是**部署期静态表**（id + scopes + `not_after_ms` unix 毫秒，过期 fail-closed）——不是用户在线授权流；改授权 = 改 config 重启。dataScope 也是声明式：网关只校验「声明 ⊆ 白名单」，**不解析 PQL** 验证取数与声明一致（引擎契约自律）；`dataScope` 缺省/空 = 声明零触达、闸 1 恒过 |
| 想取消在途预测 / 担心超时后引擎继续吃资源（阶段 3） | `predict.cancel({ticket})`（或裸字符串）：owner/tenant 门——跨主体抛 `OJ_PREDICT_FORBIDDEN`，未知票 `{cancelled:false}` 幂等，重复 cancel 仍 true。置位注册表后引擎迟到结果被丢弃（审计 `cancelled_late`）；超时分支宿主有界下发引擎 cancel（≤1s，审计 status=timeout 带 capabilityMissing）；引擎须按 `run.deadlineMs`（=`predict.serverTimeoutMs`，缺省回落 `timeout_ms`）自中断——这是宿主 cancel 外的 B 兜底。引擎未实现 cancel 记 capabilityMissing 靠 deadlineMs 兜底，不回归 |
| 把 `predict` 写进 `mgmt.axes` 想「纳管」引擎（v0.1.145） | 启动即拒（装配期 fail-fast）——重叠会让引擎轴静默归 mgmt，`mgmt.call` 可零三闸（dataScope/consent/PREDICT 审计）触达引擎 = 合规旁路。修法：从 mgmt.axes 删掉，或改 `predict.axis` 换名。`predict.timeout_ms: 0` 同样装配期拒启（恒立即超时） |
| `secret.seal` 报 `secret axis not configured`（v0.1.101） | 该装配没有任何密钥：配置 `secrets.private_key_path` / `OJ_SECRET_KEY`（私钥，open 必需）或 `secrets.public_key_path`（仅 seal）。报错是 fail-closed 设计，不会静默当明文用；见 db-guide §11.9 |
| 拿 `secret.seal` 的密文判等 / 当查询条件（v0.1.101） | 不行——信封每次随机（临时密钥 + 随机 nonce），同一明文两次 seal 密文必然不同。要比对就先 `secret.open` 再比明文；等值检索存明文哈希列 |
| `secret.open` 报 `no private key`（v0.1.101） | 该装配配了 `secrets.public_key_path`（seal-only）但没有私钥——解密权只在部署机。每次 open 落 `SECRET_OPEN` 审计（`audit.query({kind:"SECRET_OPEN"})` 可查） |
| 跳板机后的库连不上，想让 oj 内置 SSH 隧道（U-16） | 平台不做（条件项未触发）。用部署级隧道：`ssh -L`/autossh/socat 配方见 `deploy-tunnel-recipe.md`（devkit）；隧道断开在 oj 的表现 = 普通连接失败（category `connection`） |
| 把「取消长导出」做成让前端断开请求（v0.1.114 起**部分会停**） | 直连池 `db.query`/`db.exec` 已全量登记——客户端真 FIN 断开后 serve 层尽力取消在飞语句（pg/mysql 真杀）。**尽力而为**：已提交结果不写回；`db.tx`/`db.session` 内执行与 WS 派发不登记。**不带回调也能挂断取消**，只是 JS 拿不到 executionId。确定性取消仍用 **`db.cancel(executionId)`**（v0.1.96/114）：`onOpen`/`it.executionId()` 拿 `exec_…` 句柄存 `kv`，同一主体任意请求调用即停 |
| 取消后把流的中断当「导出完成」 | `db.cancel` 后发起方**下一次拉取抛错** `… was cancelled via db.cancel`（不是静默 done）；`onRow` 形态的 Promise reject。按错误分流，已交付的行保留 |
| 把 `db.cancel` 的 `exec_…` id 回给前端 / 写日志 | id 是 **bearer 凭据**（同主体可停别人的执行）。日志与错误只出前 8 字符；完整 id 存服务端（`kv`/业务表），前端只回 `slice(0, 8)` |
| `onOpen` 回调里抛异常把查询弄挂了（v0.1.114） | 不会——`onOpen` 抛异常只记 warn（尽力而为），语句照跑。但也别在 onOpen 里做重活：它在执行链路上同步调用，拖慢语句起跑 |
| 按 onProgress 相位写「完成」逻辑却漏了收尾（v0.1.114） | poll 模型下 **`done` 相位恒发一次**（必含行数/受影响数），但 100ms 节流意味着快语句可能只有 `sent`+`done` 两个相位——进度 UI 别把 `fetching` 当必经态；完成判定只认 `done` |
| 取消池执行后池子「少了一条连接」/ 取消风暴下池抖动（v0.1.114） | 预期：被取消的连接**报废绝不回池**（真杀语义 = 连接关闭级），池瞬时补员新连接——单次取消的代价是一条新连接的握手。高频取消场景按池容量规划余量；`db.cancel` 幂等，重复调用不会重复报废 |
| 以为 `db.explain` 会真执行语句（ANALYZE 语义）/ 有副作用（v0.1.108） | 不会——`EXPLAIN` 只出计划不执行。要实测代价得显式 `ANALYZE` 或跑一遍；`db.explain` 永不触发写副作用，可安全对生产只读库使用 |
| 在 sqlite（或第三方不支持方言）上跑 `db.explain` 报 `OJ_DB_UNSUPPORTED`（v0.1.108） | 预期：目前只有 postgres/mysql 支持，`capability` 字段是 `explain`，错误/限制表可查；老版本引擎上 `db.explain` 是 `undefined`，跨版本代码先探 `typeof db.explain === "function"` 再调用 |
| 给 `db.explain` 传 `EXPLAIN ...` 前缀 SQL（v0.1.108） | 不用——只传内层语句，框架按方言自己拼前缀（pg 文本计划 / mysql `FORMAT=JSON`）；手拼前缀会被剥掉或触发护栏分类（`explain ...; drop table` 照样按 DDL 拒） |
| MCP `{base}/mcp` 返回 406（v0.1.110） | `Accept: */*` 被拒——端点要求显式 `Accept: application/json`（curl 加 `-H 'accept: application/json'`；MCP client 自带） |
| MCP `{base}/mcp` 启动即 fail-fast：`server.mcp.enabled requires an auth plugin...`（v0.1.110） | `mcp.enabled: true` 但 config 无 `auth:` 段——tool 枚举面绝不静默匿名外露：装 oj-auth 插件并配 `auth:`，或显式 `allow_anonymous: true`（仅内网/演示） |
| `{base}/rpc` 启动同样 fail-fast（v0.1.110 终审） | `rpc.enabled: true` 与 mcp 同口径——无 `auth:` 段须显式 `rpc.allow_anonymous: true`；两端共用执行链，门控一严一宽就是口子 |
| `tools/list` 是空列表（v0.1.110） | `server.mcp.modules` 白名单 fail-closed：与任何模块 tag 无交集 = 空 catalog（**不回落全集**）——核对模块名（= manifest `name`/tag）；没配 `modules` 则不过滤 |
| `tools/call` 返回 `missing/invalid path argument`（-32602，v0.1.110） | path 参数恒必填且须字符串可编码：单段参数值含 `/` 会 encode 后正确 miss（不是走私）；catch-all `{*name}` 才接受带 `/` 的值 |
| `tools/call` 成功但无 `structuredContent`（v0.1.110） | 上游不是统一信封（`json.raw`）或业务 `code!=0`（→ `isError:true`）——MCP 结果映射与 HTTP 状态码解耦，先看 `isError` 再看 `content` |
| 把写操作注册成 GET 给 agent 用（v0.1.110） | 不要——GET tool 带 `readOnlyHint`，agent 会免确认直接调；写操作走 POST/PUT/PATCH/DELETE（DELETE 带 `destructiveHint`），让 agent 的确认链生效 |
| 线路 A（`oj mcp` 产物）少了新加的接口（v0.1.110） | 文件型快照，不自动跟随路由表——**路由变更须重跑 `oj mcp`**；线路 B（serve 内建）则自动。产物头注释的 spec_hash 可比对漂移 |
| `oj mcp` 生成的 stdio server 连不上服务 / 401（v0.1.110） | 运行时 env：`OJ_BASE`（必，含 origin 不含 base path）、`OJ_TOKEN`（Bearer JWT）；config 声明租户头时还要 `OJ_TENANT`（头名已内嵌，值走 env）。诊断全在 stderr（stdout 只出协议） |
| ddlDiff 改分区/表选项却「成功」零语句或 diff 里找不到（v0.1.113 前静默）（v0.1.113 已改为报错） | `from != null` 时 partitionBy/options 有差异 → `OJ_DB_UNSUPPORTED`（`ddl_diff_partition`/`ddl_diff_table_options`）——不支持自动迁移分区，手写迁移 |
| ddlDiff 的 definition/partitionBy 被 `;` 拒掉（与列 default 混用经验）（v0.1.113） | **语句体**字段（view/routine 等 definition、partitionBy）含 `;`/换行**合法**（拒 NUL/限 64 KiB）；**嵌入片段**（列 default/constraint definition）仍拒 `;`——两档校验别套用 |
| `db.exec` 重放 ddlDiff 产的分区建表语句 MySQL 1064（v0.1.113 登记） | MySQL 分区 DDL 不受 prepared 协议支持——走迁移通道/raw 执行；非分区语句不受影响 |
| table 的 ddlDiff `to:null` 曾静默零语句（v0.1.113 已改为参数错误） | DROP TABLE 是独立高危语义，不进 ddlDiff——删表走显式迁移；objectType=view/index/sequence/routine/trigger 的 to:null 才是 drop |
| MySQL 表改名语句序（v0.1.113） | 表 `previousName` 产 `ALTER TABLE old RENAME TO new`（**RENAME TO**，非 RENAME TABLE）恒首条；与列级 previousName 同 spec 时表 rename 在先、列 rename 用新表名 |
| 直连想用 HTTP/2 但 curl/fetch 都跑成 1.1（v0.1.118） | 明文端口仅支持 **h2c prior knowledge**（无 `Upgrade: h2c`）——显式用 `curl --http2-prior-knowledge` / `node:http2`；升级式客户端静默按 1.1 完成，不是故障。**WS 必须走 HTTP/1.1**（无 RFC 8441）；浏览器 h2 由反代 ALPN 承担。见场景 70 |
| read 档 svc token 打 `/mcp` 全 401 或全 403（v0.1.130） | 分清两道门：**守卫** 401（token 没验过/过期）与 **admit** 403（scopes 档位不符，文案 `missing scope: <tier>`）。端点级 POST 在 `/auth/obo`、`/mcp`、`/rpc` 是传输动词非业务动词——scopes **不做端点级判定**（按工具/路由以真实动词收口）；jti 门在这三个端点照常查 |
| svc token 刚吊销还能用一会儿（v0.1.130；签发即时可见为 v0.1.132 修正；伪造 jti 负缓存 v0.1.133） | jti 门走 30s TTL **正**缓存 + miss 穿透 + **全局 2s 负缓存窗**（所有未知 jti 共享，整窗至多 1 次真查）：吊销后最长 30s 全网失效（等窗口过——deadline 轮询，勿固定 sleep 猜）；**新签发/轮换的 jti 即时可过门**（miss 穿透重查）；伪造/未知 jti 负缓存窗内不打库直接拒（探测量与 DB 查询解耦）；查库失败恒 fail-closed 拒 |
| 机器人直连工具判权限（客户端 scopes 解码）（v0.1.130） | **不要**——三档收口在服务端 admit 单点（`/mcp`、`/rpc`、直连 REST 三面同规则）；`tools/list` 裁剪只是展示面，调用面不裁（被裁 tool 直呼得 403 非 -32601）。客户端只管带 token 调，403 按 `[code=403] missing scope: <tier>` 提示换签发档位 |
| 以为 svc 的 scopes 约束换签产物（v0.1.130） | **不约束**——scopes 收口机器人直连面；obo 换签出的受托 token 按**员工本人 roles** 生效（10min、`claims.act` 指回 svc 名）。想约束代操作面用 `server.mcp.act_mask_destructive: true`（act 会话拒 delete） |
| `jwt.sign` 带 `claims` 后守卫读不到 / 报保留键（v0.1.130） | claims 是**平铺**进 JWT 顶层的（`http.user.claims` 读回全部）；`sub/roles/iat/exp` 是保留键不能进 `claims`（防伪造时效）。`ttl_secs` 上限 90 天，越界按上限钳不报错 |
| obo 换签失败按 HTTP 状态分流（v0.1.130） | 四失败路径 HTTP 恒 500（code>599 钳制）——**按信封 `code` 分流**：40310 未绑定 / 40311 已吊销 / 40312 非 svc / 40313 员工停用。受托 token 401 → 重换签**一次**再试（10min 短时效设计），仍 401 告警 |
| MCP 错误文案做等值断言（v0.1.130） | isError/message 带 `[code=<n>] ` 前缀且**文案冻结**——断言用前缀正则 `^\[code=(\d+)\] `，勿全文等值（msg 后续可能充实）。`tools/list` 结果勿跨会话缓存（scopes 裁剪因 token 而异） |
| 给机器人开 WS 工具面（v0.1.130） | `/ws` 升级**不经** admit（scopes/jti/act_mask 均不查，只过守卫 verify）——敏感路由勿开 WS 面；线路 A 静态快照同样不经 scopes 展示裁剪（执行仍由服务端收口） |
| 代理 handler 用 `fetch` 回环本进程转发（v0.1.131 已解） | 进程内 `fetch("http://127.0.0.1:…")` 让内层 handler 再占一个公共 actor 槽——并发 ≥ pool_size 全池互相等待**永久挂死**（看门狗熔断不了 host 侧 await）。改用 **`bridge.call({method, path, headers?, body?})`**：目标在隔离内部分发池执行，自环并发任意高不死锁。见 api-manual「bridge」节与 scenarios.md 场景 76 |
| `bridge.call` 的目标里再 `bridge.call`（v0.1.131） | 深度限 1：dispatch 目标（内部分发池上运行的 handler）再 call → 503 `nested bridge.call is not supported`——编排链压扁成一次直达。同理**不要**用 `bridge.call` 转 SSE/长下载（体整体缓冲 64 MiB/30s，超限 502） |
| dispatch 目标（内部池 handler）里 `fetch` loopback 被拒 | 预期护栏：内部池上运行的 handler `fetch` `localhost`/`127.*`/`::1`/`0.0.0.0` 发真实请求前即报 TypeError 点名 `use bridge.call`——防「外层公共槽等内部池 handler、内部 handler 又占公共槽」的同构死锁；runtime 不知自身监听地址故 loopback 一律拦（其他本地端口服务同受限）。同进程端点用 `bridge.call`，出进程走对外地址 |
| 0.1.134 上模块名以 oj 开头（如 `oj-market`）起站报 `uses reserved prefix oj_` | 0.1.135 已把保留**前缀**收窄为保留**精确名**（只拦 `oj_search_tools`/`oj_list_groups`）——升级到 ≥0.1.135 即解；**卡在 0.1.134 时** modules 白名单不豁免（该版扫描不过滤），唯一自救是 `server.mcp.enabled: false`（站点暂失 MCP）或改模块名 |
| `oj_search_tools` 空 query 拉平全目录（≤0.1.134） | 空串是任意串子串：routed 模式（list 只回元工具、靠检索发现）被一次 `{"query":""}` call 枚举整个目录 + 完整 inputSchema，折叠设计形同虚设——v0.1.135 起空 query -32602 两线同拒；≤0.1.134 的部署别开 routed，或升级 |
| 线路 A（`oj mcp` 产物）里 modules 白名单没生效（≤0.1.134） | 该版 codegen 从不过滤 `server.mcp.modules`：产物 DISPATCH 含全量模块，站点配的暴露限制被静默放大——v0.1.135 起生成期固化白名单（与 serve 同一份共享实现）；≤0.1.134 用手工裁剪产物或升级 |
| routed 模式 client 报「list 里只有 2 个工具/业务工具不见了」（v0.1.134） | 预期：`tools/list` 只回 `oj_search_tools`/`oj_list_groups` 元工具——spec 允许 call 名不在 list 内（warden/Codex 先例），client 应先调 `oj_search_tools` 检索再直呼返回的 name；只认 list 白名单的 client 用 `grouped` 或 `flat`（调用面三模式一致，直呼永远可用） |
| `oj_search_tools` 查不到以为坏了 / 拿它当语义搜索（v0.1.134） | 是**大小写不敏感子串**匹配（score = name 2/description 1/group 1，score desc + name asc），非分词/向量语义——搜模块名/动词/路径片段；`group` 参数是精确过滤、不是加分项；无权工具**同形状空数组**（防探测：空≠不存在，直呼被裁工具得 403 而非 -32601）。命中率看 serve 日志 `mcp search: … zero=… elapsed_ms=…` |
| 裸嵌入式（不经 App 自建 Bridge）里 `bridge.call` 抛 `dispatch not available`（v0.1.131） | 预期：dispatch 槽只在 `App::from_config`（`oj serve` / `oj test`）装配。**注意 `oj test` 里它真能用**——经真实管线派发、有真实副作用，测试里当集成腿用、数据自理 |
| svc bearer 快到期就等 admin 重签（v0.1.132 R6 已解） | 用自轮换端点：临近 `expires_at` 或收到 40311 → `POST /v1/api/system/service-token/rotate`（旧 bearer 自身认证）换新回写；启动恢复用 `GET …/current`（v0.1.136 起只认**当前 active** bearer）。零 admin 介入、密钥不出 oj |
| rotate 完立刻用旧 bearer 再 rotate 报 409（v0.1.132） | 幂等护栏：同一 name 任意时刻至多一行 active，不要再换。旧 bearer 在**24h 宽限内**仍可过 jti 门（在途请求平滑），过期自动 40311——不是 bug。**v0.1.136 起宽限内的旧 bearer 调 `GET current` 也 40311**（被轮换凭据无权读出新令牌）——最新 token 以 rotate 响应为准立即回写共享存储；多实例拿到 409 就重读共享存储（rotator 已写入），不要拿旧票去刷 current |
| 「先 SELECT 校验状态再 UPDATE 翻转」防并发（v0.1.133 rotate 竞态收口） | **防不住**：SELECT 与 UPDATE 之间无锁，两个并发请求都通过校验后各自 UPDATE+INSERT。并发栅栏必须做进**写语句**——条件 UPDATE（`WHERE … AND (status IS NULL OR status='active')`）按影响行数判胜负：行锁串行化后后到者命中 0 行 → 409，参考 `sample/src/system/service-token/rotate/api.ts` |
| 给 rotate/current 端点发 scopes 豁免就当免认证（v0.1.132） | **不是**：豁免的只有 scopes 动词档位（read 档也要能自轮换）；jti 门照常——吊销的、宽限过期的旧 bearer 一律 40311 换不动（fail-closed） |
| 拿 `sql.parse` 的 `lineage.sources` 当全量递归血缘用（v0.1.143 口径） | `lineage.sources` **单层口径不变**：只穿透一层 CTE / 派生子查询，链式 `b→a` 停在 `{table:"a"}` 不追到 `t1`；要递归到基表用 v0.1.159 新字段 `sourcesRecursive`（平行同序，`sources[].path` 带别名链如 `["b","a"]`）。自引用 CTE 抛 `lineage_cycle`、深度 >32 抛 `lineage_depth`，DAG 重复引用不误判环 |
| `sql.parse` 对 DDL 返回空 columns/lineage、对多语句直接抛错（v0.1.143） | 契约：create/alter/drop 只出 tables（create_definitions 是 schema 定义非引用）；多语句（`;` 分隔）一次一句显式拒绝（`reason:"syntax"` + `statements` 计数）——批量 SQL 先按语句拆分再逐句解析 |
| `sql.parse` 传 `pg`/`mssql` 以为没识别、或传 `duckdb` 报 dialect 错（v0.1.159 已改） | `pg→postgresql`、`mssql→transactsql` 是内置别名（返回 `dialect` 为归一后名）；**duckdb v0.1.159 起支持**：走 pg 兼容子集转写（标准 SELECT/CTE/JOIN、`::`/`ILIKE`、反引号→双引号），返回 `dialect:"duckdb"`；`QUALIFY`/`PIVOT`/`read_*()`/专有时间函数/集合 cast 抛 `unsupported_duckdb_syntax`（附 construct），**不静默降级**。方言缺失/未知仍抛 `reason:"dialect"` 且 `supported` 带全表，无魔法默认 |
| ClickHouse jar 装上了却报 `No suitable driver`（v0.1.144） | **classifier 拿错了**：0.11.x 必须 `-all-dependencies`（内嵌 slf4j）；`-all` 不内嵌 slf4j，驱动类实例化即 `NoClassDefFoundError`，症状与没装 jar 一模一样——`cargo xtask jdbc-drivers` 已钉正确版本，手工下载照 `docs/devkit/plugins/jdbc.md` 分发矩阵 |
| Kyuubi/Trino 连不上也报驱动问题（v0.1.144） | Kyuubi 必须 `kyuubi-hive-jdbc-shaded`（`org.apache.hive:hive-jdbc` thin 171KB 平面目录不可用）；Trino 周级发版 + JDK 基线 470 起提到 11——升级 pinned 版本先读 release notes 再重跑 `e2e_driver_smoke` 腿 |
| DuckDB 大查询顶爆 JVM 堆（v0.1.144） | **全量内存无流式**：结果集全量物化，`db.stream` 对它只是分批搬运不省内存；约束冲突不回 SQLState（错误落 `internal` 兜底，按 message 判别）；内存库 `jdbc:duckdb:` 离线可用——七方言唯一零服务端可全链自测的方言 |
| 一个 drivers 目录放多家驱动后行为诡异（v0.1.144） | 装载按文件名排序、共享一个 UCL、**同名不同版先到先得**——「一目录一版本」；随包三件套（自包含 shaded）可共处（实测），DM/金仓/Oracle 等非自包含驱动仍建议单部署单厂商 |
| HeavyDB（OmniSci/MapD）驱动装不上（v0.1.144） | 上游 2026-05-27 官宣废弃，Maven 停在 2022 的 6.1.0 且是 thin jar（需 `-Pfatjar` 自构）——oj 只承诺通用连接 + 用户自备 jar，插件诊断方言族为 `heavydb`（旧前缀 mapd/omnisci 同臂识别） |
| Trino `connect` 成功却连不上服务器（v0.1.144） | **懒连接**：Trino 驱动 connect 只建对象不开 TCP，不可达端点 connect 也成功，网络错误落在首个查询——健康探针至少补一刀 `select 1`，勿以 connect 成功为连通判据 |
| jdbc 错误里找不到是哪家的库出错（v0.1.144） | 结构化错误信封 `data.vendor` 附方言族诊断名（postgresql/…/duckdb 七方言全表，URL 前缀识别、未知原样透出）——多 vendor 共处部署用它定位 |
| blob.list 翻页漏项/重复 | **只按 `isTruncated` + token 翻页**，别用 `objects.length` 推断（sidecar 过滤会让页内条目少于 maxKeys）；枚举是弱一致——local 可能漏、s3 可能重也可能漏，建索引按 key upsert 去重（v0.1.147） |
| blob.list token 换个后端就报错 | token 绑定（租户, 后端名）——跨后端/跨租户使用是参数错误（不是空页），篡改同罪（v0.1.147） |
| local 后端 blob.url 带 opts 报 not_supported | local 的 `url()` 是**免鉴权直链**，不是按 TTL 生成的分享链接——先查 `urlCapabilities().returnsUnauthenticatedLink`，=true 改走宿主 `/blob/` 鉴权代理（v0.1.147） |
| multipartComplete 收到 not_found 又不知道成没成功 | complete 后重试遇 `[blob.not_found]` = uploadId 已终结——**先查 `metadata` 确认对象是否已落**，别无限重试；abort 成功同理只代表「无未完成分片」（v0.1.147） |
| 大文件按 uploadLimits.maxBytes 预检通过却被 413 | `maxBytes` 对 multipart 是**咨询值**（预签名直传不经宿主）；只有 `PUT {base}/blob/{key}` 直传路由有服务端硬顶（v0.1.147） |
| blob.register 报 name_conflict / quota_exceeded | 动态名撞静态配置名或 `"default"` 保留名；单租户配额默认 20（`blob.max_dynamic_backends`）；租户启用时装配期强制 `tenant.require_signed_claim=true`；匿名请求恒拒（v0.1.147） |
| deleteBatch 里有 key 明明不存在却 ok:true | 删除是**幂等**的（与 `blob.del` 一致）——不存在 = 成功；靠 `ok:false` 判断「删除前是否存在」不成立，用 `metadata`（v0.1.147） |
| 中文/`%` key 写入后 list 拿到却读不到/删不掉 | v0.1.147 及之前 s3 后端 put/list 面与签名面编码口径分裂；**v0.1.148 起全部 blob API 统一用原始逻辑 key**——直接写中文/空格/`%`，勿自行 `encodeURIComponent`；旧双重编码物理对象不会被新口径解析到，重传即可（v0.1.148） |
| 浏览器分片直传被 CSP / CORS / http 强制升级拦截 | 二选一：① 配 `server.content_security_policy.connect_src_append` 放行存储源（`upgrade_insecure_requests: false` 去升级指令）；② 改打同源代理 `PUT {base}/blob/{key}/part?uploadId=&partNumber=`（宿主预签并转发，回 `{etag}`；local 后端 501）（v0.1.148） |
| `new Worker("./x.ts")` 写了扩展名，dev 好使 release 404 | worker spec **别写扩展名**：`new Worker("./convert-worker")`——loader 按 `.ts`→`.js` 候选探测，dev/release 双形态零改写；写了扩展名则**逐字解析**（`oj build` 只改写 import 语句 specifier、不改字符串字面量），release/dist 形态下 `"./x.ts"` 必 404（v0.1.149） |
| 改了 worker 代码没生效 | worker 代码**钉死构造时刻**（`?v=<mtime>` 快照）：dev 热重载不波及已存 worker——重建 = **`new Worker`**（唯一入口，不自动补员）；`work:` 的 `idle_ttl_secs` 只回收空闲者，不等它救（v0.1.149） |
| `w.post` 第二笔撞 busy，`try { w.post(...) }` 却抓不到 | busy 是 **Promise reject（异步）不是同步 throw**——必须 `await` + catch。处理深度 1：上一笔未落定再 post 即 busy，「见回包立刻下一笔」的串行消费不撞，两笔并发 post 必有一笔撞；按 kind=busy 有界重试或消费方自己排队（框架不排队）（v0.1.149） |
| handler 抛错/超时了 `w.onerror` 却没触发 | onerror **只收死亡类**（oom/crashed/terminated）；handler/busy/overweight 走 post/recv 的 reject（信封 `{error:true,kind,message,data?}`，按 kind 分流：handler 可重试、budget/oom/crashed/terminated 须重建）（v0.1.149） |
| 大 ArrayBuffer 过通道被拒 kind=overweight | 通道字节**双闸双向**：单条消息（载荷**与回包**同闸）超 `work.max_message_bytes`（默认 128MiB）、回报缓冲在途总字节超 `work.max_slab_bytes`（默认 256MiB）都落 overweight——分块走 `bytes`（Uint8Array/ArrayBuffer）或调大闸（v0.1.149） |
| CI 里 `oj probe runtime` 退码非 0 不知道哪来的 | 退码契约冻结：**0=全过 / 1=任一 fail / 3=任一未豁免 skip / 2=用法错**（clap 参数错误、未知探针名、非法 `--format`）——CI 门禁直接按退码分流，勿解析 stdout 文案；`--format json` 单行、只按 `verdict` 分流（metrics 键不冻结）；skip 要放行须显式 `--allow-missing <probe>`（v0.1.149） |
| serve/exec 里 `new Worker` 报 `worker plane not configured` | v0.1.150 起 Worker 面**已接线**：serve handler / `oj exec` / `oj test` 三形态都能 `new Worker`（v0.1.149 的「未接线」披露已解除），`work:` 配置段生效（`max_workers` 全局配额、`budget_ms` 缺省预算、消息/slab 双闸、`idle_ttl_secs` 空闲回收）；该错只剩裸嵌入式 Bridge（不经 `App::from_config`）或旧二进制会抛（v0.1.150） |
| 裸 `require('buffer')` 拿到的是 npm 包还是 shim 不确定（v0.1.150） | **node_modules 优先**：项目装了同名包即命中包、全程未命中才回落 shim——装包前后同一段代码行为会变（`node:buffer` 前缀则恒走 shim，无歧义） |
| 照抄 Node 全 API 用 shim，报 `node:<mod>.<name> is not in oj's shim surface (see probe-nodecompat)`（v0.1.150） | 预期白名单拒绝：shim 只承诺逐成员清单（`zlib.gzipSync`、`crypto.scrypt` 等直接 throw，含原型成员）——先看 api-manual §5 承诺表或跑 `oj probe runtime nodecompat`，缺的成员自己补等价实现 |
| `import * as ns from 'node:zlib'` 后 `ns.gzipSync` 是 undefined 而不报错（v0.1.150） | ESM 命名空间对象**挂不了 Proxy**——冻结 throw 只在 require / default import 通道生效，命名空间通道读未承诺成员**静默 undefined、不抛**。诊断/探测未承诺成员走 `import z from 'node:zlib'` 或 `require('zlib')`；承诺成员两通道都可用（测试有意钉 `.default` 通道） |
| 以为 shim 是完整 Node 内建移植（v0.1.150） | shim 是**薄壳**：`createHash`/`createHmac` 只有 md5/sha1/sha256，cipher 只有 aes-128/192/256-cbc 族 + rc4（**RC4-MD5 不在面**、gcm/ctr 不在面）；zlib 只有 raw deflate 两个 Sync 函数——cbc `update()` 只累积、运算在 `final()` 一次性做，别按流式分块语义用 |
| worker 消息没超 max_message_bytes 却被拒 overweight（v0.1.150） | overweight 阈值 = **`min(max_message_bytes, 生效堆/2)`**（heap 50% 前置闸，**只作用于投递口 `w.post`**；回包向仍按 `max_message_bytes` 单闸）——生效堆 = `heapLimitBytes` 或缺省 `server.js_heap_limit_bytes`，**调小堆会同步收紧投递闸**（如 64MiB 堆 → 32MiB 闸）；缺省 256MiB/128MiB 下行为不变 |
| worker terminate 后重建，旧句柄 `post` 报 `unknown worker handle`（v0.1.154） | 句柄**一次性**：重建（`new Worker`）时框架按死亡门禁 reap 死句柄条目（池化 runtime 不复读累积）——terminate→重建之间旧句柄仍报 `kind=terminated`（Minor#5 不变），重建后旧句柄即失效：死亡重建模式一律换新句柄（照抄场景 91） |
| 任务 `export const budgetMs = 0` 看着声明了却没生效 / `new Worker` 或 `post` opts 传 `budgetMs: 0` 首跑即死 / `post` opts 传 `budgetMs: 0.5` 报「message not serializable (circular?)」（v0.1.154） | 声明面只认**正整数**，`=0` 当缺失处理（0ms 看门狗曾把任务首跑永久打进 Failed、日志误导「loop_body timeout (0ms)」）；Worker 构造与 `post` 的 `budgetMs: 0` 同样**回落缺省预算**（v0.1.159 评审修复，不再武装 0ms 看门狗秒杀 worker）；post opts 非整数在胶水层回落 Worker 缺省预算，不再误标 circular |
| shim 拿不到/拿错时的探针口（v0.1.150） | `oj probe runtime nodecompat` 裸跑验收承诺面（官方测试向量：MD5/SHA/HMAC/PBKDF2/AES-CBC/RC4/zlib）+ 未承诺成员 throw 文案 + 裸名回落与 node_modules 优先——CI 可直接当 shim 门禁；`worker` 探针现六腿（补 OOM 回收 / 主 loop 延迟 < 500ms 两腿） |
| 几十 MB 级大件 `blob.get`/`readRange` 一口吞（或一把 `put` 塞进堆） | 大件走**分块循环**（v0.1.151 chunk 通道）：写侧 `blob.putStreamOpen` → 逐笔 `putStreamChunk`（**每笔 ≤ 8MiB**，超限抛 `blob put_stream_chunk: chunk exceeds 8MiB limit`）→ `putStreamFinish`；读侧 `readRange` 按块（4MiB 起步）滚动——逐块过手任意时刻堆里只有一块在飞，`probe-channel` 用 48MiB 往返在 128MiB 堆预算内验证堆闸不触发（v0.1.151） |
| 想用 `readChunks`/`writeChunks` helper 却 import 不到 | **不用 import**——v0.1.152 起 helper 是 **blob global 方法**（`blob.writeChunks(key, chunks, opts?)` / `blob.readChunks(key, opts?)`，handler/worker 通用；v0.1.151 的 lazy 内嵌通道仅探针可达，**已接线解除**）。仍是 **async** 形态（`for await (const blk of blob.readChunks(key))` 消费；`writeChunks` 接受同步/异步 iterable，async function* 产块）；helper 固定走 **default 后端面**——命名实例（`blob("s3")`）直用 putStream 族 + readRange 写同款循环（骨架照抄场景 89）；语义由 `probe-channel` 探针钉住（v0.1.151） |
| wasm 大线性内存没触发 `js heap limit exceeded` 以为没事 | V8 heap guard **只盯 JS 堆**，`WebAssembly.Memory` 的 backing store 不在其中——`Memory({initial:N}).grow(N)` 多大的线性内存都不触发堆闸（堆闸只拦得住 JS 侧搬运的字节）；页数预算自己管，`--wasm-max-mem-pages` 进程级 flag 登记为边界不启用；装载/线性内存面由 `oj probe runtime wasm` 验收（v0.1.151） |
| `pbkdf2Sync` 派生超长 key 抛 `pbkdf2: keylen exceeds 1MiB limit` | keylen 上限 **1 MiB**（排除式 `>`，恰好 1 MiB 放行）——单笔派生大分配防线（v0.1.151）；需要更多派生材料分段派生再拼接（v0.1.151） |
| 插件装不上，报 `axis 'sheet' is provided both by typed slot ('…') and generic declaration`（v0.1.156） | sheet 分发已落**泛型轴通道**（docs/19 S1）：typed SheetVtable 槽（探测面，无 JS 分发）与 `generic(sheet)` 声明**互斥**——同现装配期整包拒载，二选一即可；两个 generic `sheet` 提供者仍受单提供者规则拒（v0.1.54 原口径） |
| handler 里 `sheet.*` 抛 `unknown generic axis 'sheet' (available: […])`（v0.1.156；v0.2.7 补第一方插件） | sheet 轴插件缺位/未启用——装载 `generic(sheet)` 插件即通（第一方 `oj-xlsx-sheet` 已入仓随 `cargo xtask build` 归置）；fail loud 同旧桩哲学（属性**访问**不抛，调用才抛）；args 顶层 `Uint8Array`/`ArrayBuffer` 自动 base64（浅层；响应侧自行 `atob` 还原），内联 JSON 上限 256KiB（**`open` 放宽至 64MiB**，约装 48MiB 原簿；超限 `payload_too_large`），大件走 blob 键；**inline `open` 用毕必调 `sheet.close`**（否则 `sheet-stage-<pid>-*` 暂存目录留到 1h TTL 清扫）；op 词表 19 个见 api-manual §6「sheet 轴」 |
| `chrome.evaluate` reject `chrome: no Chrome/Chromium found (set chrome.path or CHROME_PATH)`（v0.1.153） | 机器上没找到 Chrome：`chrome.path` 未配、`CHROME_PATH` 未设、平台候选也不在——配 `chrome.path` 或装 Chrome；**段缺省也会自动探测系统 Chrome**（不是「没配 `chrome:` 段就用不了」） |
| 改了 `chrome:` / `work:` 段没生效（v0.1.153 / v0.1.159） | ChromeManager 与 WorkerManager 都是**进程级单例、配置以首次装配为准**：热更沿用同一实例（profile/会话跨代存活）——热更接口将两段如实报入 `restart_pending`（v0.1.159 前 `chrome:` 漏进顶层 diff 清单、`work:` 误标 `applied`），段变更须**重启进程**；profile 目录 `<config_dir>/.oj-chrome/p<pid>/` 可整目录删除按需重建（派生数据；Windows 无进程探活，框架不跨 pid 清扫以防误删活 profile） |
| `chrome.*` 多实例需求（v0.1.153） | JS 面**单实例语义**：原语隐式作用于当前活跃实例（无实例懒启动 + 复用，崩溃自动退避重拉）；`maxInstances > 1` 的分派**只经 Rust API**（`ChromeManager::launch` 显式拿实例 id），JS 面不做实例选择 |
| CI 无 Chrome 机器上 `oj probe runtime` 退码 3 以为坏了（v0.1.153） | **skip≠fail**：`cdp` 探针（第七探针）在机器找不到 Chrome 时落 **skip verdict、绝不 fail**——这是契约；未豁免的 skip 触发退出码 3，CI 门禁传 `--allow-missing cdp` 后退 0（skip 结果仍如实呈现）；有 Chrome 的机器上跑五腿全检（launch/navigate/evaluate/脚本开关/PDF） |
| 容器/root 里 Chrome 起不来（v0.1.153） | **sandbox 默认保留**：默认参数**不含** `--no-sandbox`——root/无 namespace 容器里 spawn 会失败；要跑就在 `chrome.args` **显式声明** `["--no-sandbox"]`（自知风险；args 附加在后、重复 flag 后者胜） |
| `chrome.printToPDF` / `chrome.screenshot` 报 `chrome: payload exceeds 256MiB limit`（v0.1.153；v0.2.7 补截图） | 产物体积闸：printToPDF / screenshot 输出 > **256MiB** 拒（evaluate 返回 > 10MiB 同款闸，文案 `chrome: payload exceeds <n>MiB limit` n=闸值）——PDF 大多在 `printBackground`/页面规模，分页渲染或调小页面再拼；截图可调小 `clip`/视口尺寸或改 `format:"jpeg"`；闸值不随 config 可调（代码冻结） |
| `printToPDF({ format: "A4" })` 出来的不是 A4（v0.1.153） | **`format` 不是 CDP 参数**（Puppeteer 层字段）——opts 原样透传 `Page.printToPDF`，Chrome 静默忽略落默认 Letter：用英寸 `paperWidth: 8.27, paperHeight: 11.69`，或 `preferCSSPageSize: true` 跟随页面 `@page` |
| 并发 `chrome.printToPDF` 产出串页/内容张冠李戴（v0.1.153） | **chrome.* 无内置排队**——并发调用隐式作用于同一活跃实例的同一 tab，navigate/evaluate/printToPDF 交错执行即串页出**错误结果**（不是排队而是坏产出）：消费方必须单飞（常驻 Worker 单发派发，pdfium 单飞模式即此）；多实例分派只经 Rust API |
| blob 全部细节（配置/动态注册/分片/预签名/错误码表/MinIO 配方） | 已收敛进独立单册 `blob-guide.md`（随 devkit 发布）——本表只留高频陷阱，逐 API 语义以其为准（v0.1.147） |
| `vector.createCollection` 报 `OJ_VECTOR_SCOPE`（v0.1.159） | collection 名走 `vector.collections` 白名单（**精确串、区分大小写**），空白名单 = 一切被拒（fail-closed）；collection 名只做匹配、绝不拼进 SQL 标识符 |
| `vector` 维度/数量/metric 越界报 `OJ_VECTOR_DIM`（v0.1.159） | dimension ∈ [1, maxDimension]、`upsert` 数量 ∈ [1, maxVectors]、metric ∈ cosine\|l2\|ip——fail-loud 不裁剪；写入/检索向量维度须等于建集合维度（后端校验），不静默补齐 |
| 想绕过网关 `axis("vector")` 直连后端（v0.1.159） | 后端轴经 `vector.axis` **收编**出 `axis()`（`axis("vector")` 报 unknown，`ojInfo().generic_axes` 不含）——只可经 `vector.*` 网关触达；后端缺席报 `OJ_VECTOR` 不静默降级 |
| `vector.migrate` 想当场拿到重建完的索引（v0.1.159） | migrate 返 `{ticket}` 立即交付（不占宿主超时窗口），长任务由插件异步跑；须 `await vector.progress(ticket)` 轮询到 `state:"done"`（pending→running→done\|failed）；未知票 fail-closed。reembed 跨数据重嵌入在 JS handler 侧编排 |
| `jobs.acquire` 报 `OJ_JOB_DB`（v0.1.159） | DB 是租约/审计信任根，须在 `config.db` 配 `default`——无库或 DB 故障 fail-fast，绝不静默退化成单机假单飞（内存互斥多实例各自成功 = 数据损坏级错误）；KV CAS 仅单机/无 DB 降级快路径 |
| 模块 job 副作用前没做 `jobs.check`（v0.1.159） | fencing token 持久单调，但租约过期即可能被别的实例接手重放——**每次副作用前必 `check({...,fence}).valid`**，过期令牌拒写（落 `JOB_FENCED_REJECT` 审计）。「至多一次 + 可恢复」≠ 恰好一次，业务仍须幂等键；长任务周期 `jobs.renew` 续期 |
| 把 `overlap` 当并发开关 / `release` 报 `released:true` 就以为只跑一次（v0.1.159） | `overlap=skip` = 第二实例记 `JOB_SKIPPED` 跳过；`queue` = 入 `oj_job_queue` 等首轮 `release` 提升（预留 30s 租约 + 新 fence + 落 `JOB_PROMOTED`，队列满 10000 报 `OJ_JOB_CAPACITY`）。`released:true` 仅表示本次确实释放，不代表全局恰好执行一次 |
| `overlap: "queue"` 拿到 `{queued:true}` 后直接 return，排队任务再没跑（v0.1.159） | 跨进程没有自动回调——被提升方须在同一 `owner` 下**轮询 `jobs.acquire`**（建议在 <30s 的截止窗口内每 200ms 一次，可照抄场景「jobs ②」），领到与 `release` 配发一致的 `fence` 后再 `check` → 执行 → `release`；超期未领租约自动回收 |
| 模块 `jobs:` 配了 `timeoutMs` 但挂死任务没被切断（v0.1.159） | 现作为 cron 一次性执行的看门狗预算接入运行期（默认 600000ms），超时 terminate isolate 并把任务标 Failed；别再当成仅供 S010 校验的声明字段 |
| 站点 `crontab.yaml` 与模块 `jobs:` 给同一 job 起名（v0.1.159） | 启动 fail-fast——站点 cron 是单机权威（`resume` 闸），模块 jobs 每实例投递 + DB 租约去重，语义不同不可同名；模块 `jobs:` 由 S010 静态校验（cron 5 段 / handler 模块内存在 / overlap·tenantScope 枚举 / timeoutMs>0） |

## 手册

`api-manual.md`（同目录）共 13 章：1 快速开始 / 2 项目结构与模块约定 / 3 模块数据层 /
4 编写 api.ts / 5 导入解析 / 6 全局对象 API 参考 / 7 响应信封与错误码 / 8 鉴权与多租户 / 9 测试 /
10 配置 config.yaml / 11 构建与发布 / 12 运维要点 / 13 安全红线与已知限制 / 14 MCP 与 JSON-RPC（agent 接入）.

`scenarios.md`（同目录）场景速查：公开分享页匿名读租户数据 / SPA 深链回落与 meta 注入 /
测试库隔离 / LIMIT 分页 / 匿名路径通配 / 多库项目按库迁移与对账（`--db`）/
大整数 id（雪花）的生成与精确回写 / 302 重定向到 blob 预签名 URL /
路径参数路由（`_name_` 目录 vs `.route`）/ 池化长任务 + cron /
流式响应与 SSE（v0.1.35）/ 前端跨域 CORS（v0.1.35）/ 应用层 AES-GCM 对称加密（v0.1.35）/
泛型轴插件调用（`axis(name)`，v0.1.54）。

类型提示：把同目录 `global.d.ts` 拷进业务项目源码根，编辑器/agent 即获得全局对象
（json/http/db/kv/blob/bus/es/mail/Kafka/RabbitMQ/tasks…）的完整类型。
`#` 开头的导入别名（`paths` 无法表达「引用方模块相对」解析）由同目录 **`oj-modules.d.ts`**
兜底（**非模块** `.d.ts` 里的 `declare module "#*"`，须一并拷贝并纳入 tsconfig `include`）：
已存在的别名仍走真实类型，未创建/不在枚举内的降级为 `any` 且不报 TS2307。

邮件投递完整手册（架构/附件与 `sendRaw` 语义/反馈通道/安全/运维/已知限制）：
仓库 `docs/mail-smtp.md`。
