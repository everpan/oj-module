# 发布权限方案 B 四方评审与修正裁决（2026-12-25 16:30）

> 评审对象：`docs/plans/20261225-1600-publish-allowlist-brainstorm.md` 方案 B
> 评审方：架构师 / 产品经理 / 工程师 / 发布运维（第一轮独立取证） + 架构师 / 产品经理交叉质辩（第二轮）
> 纪律：不许引用原方案论证链条，必须自行 Read/Grep 取 `file:line` 证据；第二轮互喂冲突主张并自我修正。
> 状态：**修正后的实施基线，仍未动代码**。

---

## 1. 结论先行

方案 B 的**授权模型方向成立**（`publisher` 角色 AND 产品维护人清单，替掉首发 key 绑定），但**原稿不可直接实施**：匿名面 `key_id → user_id` 的权威映射选错、Q4 服务账号链路走不通、存量迁移会导致发布冻结、7 步接手链有 2 步无 UI、CLI 403 文案误导。以下 6 项 P0 修正为开工前置。

---

## 2. 六项 P0 修正（开工前置）

### P0-1 匿名面映射权威源改正：不得以 `publish_credential.uid` 首选

- **证据**：`src/app/api/publish/migrations/0001__publish_credential.sql:15-39` 无 `public_key` 列、`key_id` 仅普通索引 `idx_publish_credential_key`（非唯一）；`publish/api.ts:199-207` 同 `key_id` 不同 uid 才拒、同人重复申请允许；`0011__market_owner_key.sql:9-16` 有 `(user_id, key_id UNIQUE, public_key)`；`oj-market/api/api.ts:315-318,342-353` 既有判权强制「比公钥不比 key_id 标签」。
- **修正**：唯一权威映射 = **`(key_id, public_key)` → `user_id`**，以 `market_owner_key`（持钥自证绑定）为准，`market_release.sig_public_key` 校验该 key 的实际签名公钥；`publish_credential.uid` 仅作辅助归因，**不得单独作判权依据**。判权链改为：

```
① authenticateSignedKey 验头 + 信任库公钥 + 限速（既有）
② verifyCanonicalSig 用信任库公钥验包体签名（既有，不采信 sig 声明值）
③ 查 market_owner_key (key_id, public_key) 三元组一致 → user_id
④ 校验 user_id ∈ maintainers(product) 且持 publisher 角色且 users.is_forbidden=0
⑤ 查不到映射 → 403「该发布 key 未绑定站点用户，请 ojm market bind-key 后重试」
```

- **连带**：`upload.ts` 网页上传路径也必须校验「登录 uid 与旁车 `sig.key_id` 的映射 uid 一致」，不能只按登录态放行（否则登录的维护人可借用未审/他人 key 签名发包，`upload.ts:84-96` 现状即如此）。

### P0-2 存量迁移拆成「DDL + 运行时对账播种」，禁止空清单硬切

- **证据**：既有迁移 `0011__market_owner_key.sql`、`0001__publish_credential.sql` 均为纯 DDL，`0013__site_home_path.sql:2` 仅常量 INSERT；`users.ts:358-375` 的级联清理靠运行时维护；Q1 裁决「空清单仅 superadmin」。
- **修正**：
  - `0014__market_product_maintainer` 三方言迁移**只建表**；
  - 启动/首个市场编排请求触发**一次性幂等对账播种**：扫 `market_release` 各 `product` → 取 `key_id` + `sig_public_key` → 经 `market_owner_key` 反查 `user_id` → 播种维护人行；
  - **fail-closed**：播种失败直接阻断发布并记 `market_history`，不静默留空表；反查不到 `user_id` 的存量产品，上线手册要求 superadmin 在冻结发布窗口内显式指定初始维护人（写明幂等键 `(product, user_id)` 与行数核对）；
  - 上线顺序：**先迁移+回填并核对行数，再切新判权，最后发新 CLI**；迁移前 DB 快照，回滚保留停机窗口（因不做向后兼容双路径）。

### P0-3 Q4 CI/机器人 key 必须复用 `market_owner_key` 绑定

- **证据**：`keygen.ts:46-69` 离线生成 key 只落 `~/.ojm/keys/<id>`，站点零记录；`cdn/signed-auth.ts:47` 明确「须经 `--credential` 兑换」；`publish/api.ts:197` 的 `deriveKeyId` 把产品名焊进 key_id；`0011__market_owner_key.sql:16` `UNIQUE(key_id)` 使一把机器人 key 无法多产品复用。
- **修正**：机器人 = `users` 中服务账号（授 `publisher` + 加入各产品维护人清单）；其 key 经 `ojm market bind-key` 持钥自证绑定进 `market_owner_key` + superadmin `ojm trust add` 入信任库。**不新增第二套 key 白名单表**，但 CI 需按产品各持一把 `<product>.<ci-slug>` key（受 `UNIQUE(key_id)` 约束）。文档须写明「服务账号建号/口令轮转/凭据续期」，否则 Q4 不可落地。

### P0-4 凭证撞号 409 与 yank 403 纳入必改清单

- **证据**：`publish/api.ts:197-207` 申请凭证时同 `key_id` 不同 uid 即 409「请换一个产品名」；`publish/_shared/identity.ts:38-50` 人名段归一化不含 uid 兜底（纯中文才退化为 `u<uid>`）；`oj-market/api/api.ts:1022-1024` yank 仍按 `row.key_id !== keyId` 判 403「换主 = 站点 superadmin 操作」。
- **修正**：
  - 凭证撞号文案改为「该发布身份已被占用，请检查用户名或联系 superadmin」，不再误导「换产品名」；是否放宽 `deriveKeyId` 留实施期定（当前同产品不同人名即可通过，与「同产品多 key」不矛盾）；
  - **yank 必改**：从「行 `key_id` 单一绑定」切到「`maintainers(product)` 中的用户签名或 superadmin」，否则换人后无法下线旧版本。

### P0-5 维护人管理端点独立 `assertSuperadmin()` + 三处共享表登记

- **证据**：`oj-market/api/api.ts:375-379` `assertPublisherOrAdmin()` 覆盖 5 处（`:1101,1276,1295,1302,1349`）；`assertSuperAdmin()` 先例在 `:1256,1324,1335,1476,1539`；共享表须 `schema.yaml tenant:false` + `config.yaml:226-243 shared_allow` + `_platform/manifest.yaml:5-28 tables` 三处一致（`templates-tenant-scope.test.ts:10-17,84-96`）；`oj-market/api/manifest.yaml:8` 当前 `tables: []`。
- **修正**：维护人端点复用 `assertSuperAdmin()`（不放 `publisher`，防横向越权改任意产品清单）；新表登记三处并同步 `0014` 三方言迁移 + `templates-schema-columns.test.ts:124` / `templates-tenant-scope.test.ts:128-143` 表清单与计数断言。

### P0-6 接手链 UI 闭环：7 步 → 补 2 处入口

- **证据**：`web/publish/pages/index.tsx:24-34` 仅「列凭证/申请/撤销」；`system/routes.ts:68` 已有用户角色分配页；`system/users/roles/api.ts:3,15` `PUT /api/system/users/roles?uid=` 仅系统管理员可用；`usage.ts:420` 有 `ojm market bind-key` CLI 但无 Web 入口；`remote-push.ts:74-80` 对任何 403 无差别追加 `ojm trust add`。
- **修正**：
  - Q3 死锁不成立——superadmin 加清单时复用既有 `PUT /api/system/users/roles` 授 `publisher`，**不新增申请/审批流**；
  - 发布管理页新增「产品维护人」Tab（选人组件，非手填 user_id）；
  - 403 分流：`remote-push.ts` 按服务端错误码/文案区分「信任库未收（附 `trust add`）」与「不在维护人清单（附加入指引）」；
  - 交接 SOP 写清 7 步顺序（授角色 → 加清单 → 申请凭证 → keygen → bind-key → 信任审核 → 推送），其中第 5 步提供 Web 引导或保留 CLI。

---

## 3. 已撤回 / 已修正的评审主张（诚实账）

| 主张 | 处置 |
|---|---|
| 原方案 B2「`publish_credential.uid` 首选映射」 | **撤回**，架构师第二轮自我修正：该表无 public_key、key_id 非唯一，改以 `market_owner_key` 为核心 |
| 架构师第一轮「缓存失效是主要风险」 | **撤回**，工程师证据 `access.ts:4-5`「oj 每请求重建模块实例，缓存恒不命中」；改为每请求直查库 |
| 原方案 §4「0.2.9 → 0.2.10」 | **更正**：`solution.yaml:8` 已是 **0.2.10**，应升 **0.2.10 → 0.2.11** 并 `platform.release` 重签 bundle（`sync-bundles.mjs:85-122` fail-closed 卡漂移） |
| 产品经理「Q3 造成授角色死锁」 | **修正**：`PUT /api/system/users/roles` 已存在，不构成死锁；但 7 步接手链 + 2 处无 UI 仍成立 |
| 发布运维「CI 走 `ojm keygen --id` 离线签发」 | **反驳**（架构师第二轮）：离线 key 站点零记录，无法回答 `user_id`，会绕过主判权链；改复用 `market_owner_key` |
| 工程师「共享表漏第三处登记」 | **修正**：计 `schema.yaml` + `config.yaml:shared_allow` + `_platform/manifest.yaml:tables` 三处 |
| 架构师「用新产品名申请才可」 | **修正**（产品）：同产品不同人名即可通过，409 只按 `uid` 判（`publish/api.ts:206`） |

---

## 4. 其他 P1/P2（实施期纳入清单）

- **P1 并发 TOCTOU**：`cdn/api.ts:148-175` 与 `upload.ts:117-141` 的清单判权须放进 `db.tx` 内与 `market_release` 同事务重读；`sigUploadBody`（`cdn/api.ts:91-105`）无所有权检查且先落旁车，须在 `.sig` 阶段即判权防非维护人预占旁车。
- **P1 契约同步**：`openapi.json` 最小补丁（避免 8000 行 churn）、两份 `__client`、`tests/cli/init.test.ts:397,399`、`tests/lifecycle/anonymous-wiring.spec.ts:17`、`api.ts:1606,1617-1620` description、4 份 locale、devkit 双拷贝 + `docs/guides/solution-dev-build-publish.md` + `CHANGELOG.md:43`。
- **P1 离职闭环**：`deleteUser()`（`users.ts:358-375`）事务内补清 `market_product_maintainer` / `market_owner_key` / `publish_credential`；注意 `publish_credential` 若删会断 `key_id → uid` 历史归因，但迁移已完成故可接受；`invalidateUser()` 只清角色缓存不影响每请求直查的清单。
- **P1 信任库与 `platform.release`**：Q5 不自动吊销公钥，手册补「按 key_id 吊销清单」与 `platform.release`（`bootstrap.ts:23-43`，仅信任库文件不存在时播种一次）保护条款。
- **P2 `db.table()` 约束**：devkit `global.d.ts` 证实支持 `in`/`and`/`or`/`join`/`exists`/`whereIf`，`db.tx` 内可读表；`in []` 须空数组守卫；禁裸 SQL 与 `tx` 内 `db.stream`。
- **P2 灰度**：`remote-push.ts:113-130` 无版本协商；新后端按清单拒旧 key，旧后端仍按 409 首发绑定——须冻结发布窗口并按「后端+回填 → CLI」顺序推进。

---

## 5. 修正后的判权矩阵（工人实施锚）

| 能力 | superadmin | publisher ∈ maintainers(product) | publisher ∉ 清单 | 普通用户 |
|---|---|---|---|---|
| `POST /api/oj-market/upload` | 200 | 200（旁车 key 须映射本人） | 403 | 403 |
| `POST /api/oj-market/cdn/upload` | 200（受信 key） | 200 | 403 | 403 |
| `POST /api/oj-market/yank` | 200 | 200 | 403 | 403 |
| `GET/POST/DELETE /api/oj-market/maintainers` | 200 | 403 | 403 | 403 |
| 安装/启停/信任审核（既有口径） | 200 | 200 | 200 | 403 |

---

## 6. BDD 验收场景增补（在原稿 §5 基础上）

```gherkin
  场景: 凭证撞号不再误导换产品名
    给定 wiz-pm.wecom-dongzhao 已存在，alice 用 wiz-pm 申请凭证
    当  alice 与 dongzhao 用户名归一化后撞名
    那么 409 文案提示「身份已被占用，请联系 superadmin」，不含「换一个产品名」

  场景: 网页上传不得借用他人 key
    给定 alice 在 wiz-pm 维护人清单，bob 不在
    当  alice 登录态上传由 bob 的 key 签出的旁车
    那么 403（旁车 key 映射 uid ≠ 登录 uid）

  场景: 迁移播种 fail-closed
    给定 存量产品 wiz-pm 的 key 无法反查到 user_id
    当  启动对账播种
    那么 发布被阻断并记 market_history，不静默放行也不静默留空清单

  场景: 离职删号清理闭环
    给定 dave 在 wiz-pm 清单且持有 bind-key 与 publish_credential
    当  superadmin 删除 dave
    那么 market_product_maintainer / market_owner_key / publish_credential 相关行均清除
    且  dave 的存量 key 签名推送 403，既有 market_release 行不变
```
