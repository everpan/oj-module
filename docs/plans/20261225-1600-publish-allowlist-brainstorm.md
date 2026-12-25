# 方案市场发布权限改造脑暴：从「首发 key 绑定」到「publisher 角色 + 产品维护人清单」

> 日期：2026-12-25 16:00 ｜ 状态：**方案 B 决策点已确认；四方评审修正裁决见 `docs/plans/20261225-1630-publish-allowlist-review-rulings.md`（以修正版为实施基线）；未实施**
> 触发：演练中 `ojm market publish` 与 `POST /api/oj-market/upload` 两条上传路径仍因 409 产品所有权限制被拒（如 `wiz-pm` 已由 `wiz-pm.wecom-dongzhao` 首发绑定，换人换 key 后无法发布）。
> 期望：publisher 角色用户即可发布；同一产品允许多人维护、可换人、可离职交接，不按首发控制，改由用户清单控制。

---

## 1. 现状取证（代码事实，不含推断）

### 1.1 两条上传路径各自的 409 点

| 路径 | 鉴权锚 | 409 所有权落点 |
|---|---|---|
| `ojm market publish` → `POST /api/oj-market/cdn/upload` | 匿名 + Ed25519 头签名（`X-OJM-Key-Id`、`X-OJM-Signature`，canonical `cdn-upload:<registry_id>:<name>:<sha256>`），key 须在信任库 | `src/oj-market/api/cdn/api.ts:148-153` 预检 + `:168-175` 事务内复核 |
| 网页「离线包上传」→ `POST /api/oj-market/upload` | 登录态 Bearer + `assertPublisherOrAdmin()`（`superadmin` / `publisher`）+ 同批 tgz/.sig 旁车验签 | `src/oj-market/api/upload.ts:117-123` 预检 + `:136-141` 事务内复核 |

两条路径的判据**逐字同源**：

```ts
const ownerRows = await db.table("market_release")
  .select(["key_id"]).where({ field: "product", op: "eq", value: file.name }).limit(1).all();
const owner = ownerRows[0]?.key_id;
if (typeof owner === "string" && owner !== "" && owner !== sig.key_id) fail(409, ...);
```

即「取该产品 `market_release` 任一行的 `key_id`，等于首发 key 才放行」，与登录者是谁、什么角色**完全无关**。入口的 publisher 门禁（`20261218-1627` 已放通）只在更外层挡住非 publisher，挡不住这个 409。

设计源头：`docs/plans/20261106-1904-market-remote-publish.md` §一（v4 安全评审 P1「name → 首发 key 所有权绑定」，复用 `trust.ts` C2-38「首次绑定不可改」纪律），意图是防止受信 key 互相顶替抢注产品名。**当前痛点正是这条安全约束与人员流动/多人协作的业务现实冲突**；文档 §风险里其实已留开放问题「yank 授权精细度……多发布方协作留开放问题」。

### 1.2 与「人」相关的既有表与入口

| 资产 | 位置 | 关键事实 |
|---|---|---|
| 用户与角色 | `users`、`sys_role`、`sys_user_role` | `publisher` 是 builtin 角色（`seed.*.sql` 播种）；`deleteUser()` 会级联删 `sys_user_role`/`sys_refresh_token`/`users`，**不清理任何市场表** |
| 发布凭证 | `src/app/api/publish/api.ts`、`publish_credential` | `POST /api/publish/credential` 申请时 `key_id = deriveKeyId({product, username, uid})` = `<产品>.<人名段>`（`_shared/identity.ts`）；同一 `key_id` 已被他人占用 → 409；`POST /revoke` 仅能撤销未兑换凭证，**已兑换身份长期有效** |
| 归属 key 绑定 | `0011__market_owner_key` | `(user_id, key_id UNIQUE, public_key, created_at)`，持钥自证绑定，用于装/卸判权与 `mine` 标记；**一把 key 全站一个属主**，与「多人维护」不同维度 |
| 目录与审计 | `market_release`（共享表）、`market_history` | `market_release` 唯一键 `(product, version)`，行级 `key_id` 记录该版本是谁签的；`recordHistory` 记 `action=publish` 成败与 operator |
| 下线 yank | `api.ts:994-1029` | 同样按 `row.key_id === keyId` 判「仅发布者本人」；换主文案也写「换主 = 站点 superadmin 操作」 |

**关键结论**：系统里目前没有任何「产品 → 允许发布的用户清单」的概念。`key_id` 把「产品名」「个人身份」「签名公钥」三者焊死在一个字符串里，首发绑定实际上是在用「签名身份」冒充「人员授权」。

### 1.3 三类身份的错位（本问题的本质）

1. **签名身份 `key_id`**：`<product>.<person>`，是凭证兑换时生成的密码学标签，可能换机重签、离职带走私钥、CI 用机器人 key。
2. **账号身份 `user_id`**：登录态里的人，可授予/撤销 `publisher` 角色，可停用/删除（离职）。
3. **产品维护权**：「谁可以给这个 product 发新版本」，业务上应独立于上述两者，且可多人、可交接。

现行实现把 3 直接绑死在「第一个发过包的人的 `key_id`」上，于是：换人 = 换 key = 409；多人 = 多人多 key = 409；离职 = 私钥/账号失效 = 产品被锁死。

---

## 2. 方案脑暴（4 个候选，先摆取舍）

### 方案 A：最小改动 —— 仅放开 409，改判「publisher 角色 + 信任库」

- 删掉 `upload.ts` 与 `cdn/api.ts` 的 name 所有权检查，仅保留：
  - `cdn/upload`：key 在信任库 + 有效签名 + 服务端重算 sha256（密码学完整性不变）；
  - `/upload`：登录态 `publisher` / `superadmin` + 旁车签名绑定实收字节。
- 优点：改动最小（2 处文件 + 测试），立刻解 409；无需新表、新迁移、新端点。
- 缺点：
  - **任何受信 key 都能给任何产品发新版本**，无法回答「谁能维护 wiz-pm」；`publisher` 是站点级角色，一旦授予就能覆盖所有产品，包括 `oj-market` 这类第一方 bundle（Phase B 决策 #3 的「非平台 key 发 oj-market → 409」保护失效）。
  - `yank` 仍按行 `key_id` 判定，会出现「A 发的新版本 B 不能下线」的割裂。
  - 离职回收只能靠「撤销信任库公钥 / 摘 publisher 角色」，粒度仍是全站而非单产品。
- 适用：内部高度互信、产品数少、不 care 单产品隔离的站点。

### 方案 B（推荐）：产品维护人清单 —— 新表 `market_product_maintainer` + 角色双门

**核心思路**：把「name 所有权」从 `market_release.key_id` 搬到独立授权表，以 **`user_id` 清单**为唯一权威；签名 key 只负责证明「包确实由某把受信私钥签出」，不再决定「谁有权发布这个产品」。

#### B1 数据模型（站点级共享表，与 `market_release` 同口径 `tenant: false`）

```
market_product_maintainer
  id          INTEGER PK AUTOINCREMENT
  product     TEXT NOT NULL            -- 解决方案名，^[a-z][a-z0-9-]{0,63}$
  user_id     INTEGER NOT NULL         -- users.id
  role        TEXT NOT NULL DEFAULT 'maintainer'  -- 预留：maintainer / owner（见 B5）
  added_by    INTEGER                  -- 授权操作人 user_id（审计）
  created_at  INTEGER NOT NULL
  UNIQUE (product, user_id)
  INDEX idx_mpm_user (user_id)         -- 离职/删号时反查
```

设计要点：
- **清单按 `user_id` 存，不按 `key_id` 存**：换 key、换机、CI 机器人 key 都不影响授权；离职删号可按 `user_id` 一键清理，且天然跟着账号生命周期走。
- **不删 `market_release.key_id`**：继续作为「该版本由哪把 key 签出」的历史事实与安装侧验签锚，不破坏现有 DB 行、回填、catalog/detail 契约。
- **清单为空 = 该产品无指定维护人**（开放发布的兜底语义，见 B4 迁移策略）。
- 迁移序号 `0014__market_product_maintainer.{sql,mysql.sql,pg.sql}`（当前 `_platform` 最新为 `0013`）；同步登记 `schema.yaml` + `_platform/manifest.yaml` 的 `tables`（S005 双登记纪律）。

#### B2 判权规则（BDD 口径）

| 场景 | `POST /api/oj-market/upload`（登录态） | `POST /api/oj-market/cdn/upload`（匿名签名态） |
|---|---|---|
| `superadmin` | 200（恒过，管理通道） | 200（其 key 须在信任库） |
| `publisher` 且 `user_id ∈ maintainers(product)` | **200** | 见下：需要一个「账号 ↔ key」的映射才能判 |
| `publisher` 但不在清单 | **403** + 人话「请联系产品维护人加入清单」 | 同左（若可映射到 user） |
| 非 `publisher` | 403 | 403（信任库不等于角色） |
| 清单为空（存量产品未配置） | 见 B4 迁移策略 | 同左 |

**关键难点（必须正面回答）**：`cdn/upload` 是**匿名端点**，请求里只有 `key_id` + 签名，没有 `user_id`。要做「按用户清单控制」，就必须能回答「这把 `key_id` 代表哪个用户」。现有两块拼图已经给了答案：

1. `publish_credential` 表里 `(uid, key_id, username, owner_tenant)` 是**权威的 key 签发记录**——`key_id` 由服务端按 `<product>.<encodePerson(username, uid)>` 派生并落库；
2. `market_owner_key` 表是「用户主动持钥自证绑定」的 `(user_id, key_id, public_key)` 映射，且判权时 compares 公钥防抢注。

因此 `cdn/upload` 的判权链建议为：

```
key_id + 公钥验签通过（已有）
  → 查 publish_credential 中该 key_id 的 uid（首选，服务端签发、不可自报）
  → 若缺（历史 key / 外部导入），回落 market_owner_key 按 (key_id, public_key) 反查 uid
  → 查到 uid：要求 uid ∈ maintainers(product) 且该用户当前仍持 publisher 角色且账号未停用/未被删
  → 查不到 uid：403 人话「该发布 key 未关联站点用户，请由 superadmin 认领或重新申请发布凭证」
```

这也顺带解决「离职」的**密码学侧**：即使离职者私钥还在信任库里，只要其 `users` 行删除/禁用或清单摘除，`cdn/upload` 即拒。

> **安全边界说明（重要）**：绝不能仅凭请求头自报的 `key_id` 文本去查 `maintainers`——`key_id` 是 `<product>.<person>` 的可猜格式。必须同时满足「① 该 key 的公钥验签通过 + ② 该 (key_id, public_key) 在站点权威映射中关联到某 `user_id`」，否则任何人可自造公钥签 `wiz-pm.wecom-everpan` 冒充。这与 `api.ts:315` 的既有论证一脉相承。

#### B3 管理面端点（落在 oj-market 模块，`superadmin` 独占，或放开 `publisher` 仅管自己名下产品）

复用现有 `sys_user_role` 权限模型，最小端点集：

- `GET /api/oj-market/maintainers?product=` → 返回 `[{ user_id, username, display_name, added_by, created_at }]`（产品详情抽屉/发布管理页展示）
- `POST /api/oj-market/maintainers` body `{ product, user_id }` → 校验产品名合法、用户存在且未被禁用、**用户持有 `publisher` 角色**（或授予时自动补？见开放问题 Q3）、`superadmin` 门禁；幂等 200；写 `market_history`
- `DELETE /api/oj-market/maintainers?product=&user_id=` → 同上门禁；**禁止摘除最后一个维护人**（409，防产品无人可发，除非 superadmin 显式强解——建议做成「至少留一人」，superadmin 恒过兜底）
- 前端：发布管理页/方案详情增加「维护人」区（选人组件复用 `/api/_platform/users/info` 或通讯录），离职工单 = 删用户或摘维护人。

#### B4 存量迁移（不炸现有站点）

- 本次改造上线时，对 `market_release` 中每个已有 `product`，取其 `key_id` → 通过 `publish_credential` / `market_owner_key` 反查 `user_id` → 播种一条 `market_product_maintainer` 行。
- 反查不到 `user_id` 的产品（外部导入、历史遗留 key）：**不建行**，走「无清单兜底」= 仅 `superadmin` 可发，并在种子阶段写 `market_history` 提示；或由 superadmin 在 UI 手动认领。
- **严禁沿用「首发 key 永久绑定」作为回退分支**（符合本仓「不做向后兼容兜底」惯例）；迁移即切换，一次性由迁移脚本/启动对账完成。
- 同时移除 `cdn/api.ts` 与 `upload.ts` 的 409 所有权检查、同步更新 `cdn-upload.spec.ts`、`upload-package.spec.ts`、`market-api.spec.ts` 中「非首发 key 推既有 name → 409」的既有断言（这些用例是旧规则的锚，必须显式改写而非静默丢弃）。

#### B5 与 yank、凭证、信任库的联动

- **yank**：改为「`maintainers(product)` 中的用户用其绑定 key 签名，或 `superadmin`」，与上传判权同源；不再按行 `key_id` 单一绑定。
- **凭证申请** `POST /api/publish/credential`：目前 `key_id = <product>.<person>` 且同 key_id 他人占用 409。清单制下不再需要「按产品名独占 key」，但**建议保留 `key_id` 推导规则不变**（改它会牵动 CLI 目录名与历史 key），只把「同 key_id 撞号」语义从「产品归属」收敛为「身份防冲突」。
- **信任库**：仍是密码学准入门槛（未审 key 落 `needs_trust`）；清单制不会绕过信任审核，只是把「谁代表哪个产品」从首发事实改成显式授权。
- **第一方 `oj-market` 保护**：清单中只放平台维护人，`platform.release` 的 key 需由 superadmin 显式加入；非平台 key 即使入信任库，也不在 `oj-market` 的维护人清单 → 403，等价于原 409 保护。

#### B6 优点 / 代价

- 优点：真正对齐「publisher 角色 + 用户清单」；多人维护、换人、离职、换机/换 key 全部自然成立；离职按 `user_id` 一处摘除即可同时切断网页上传、远端签名推送、yank；审计可回答「谁授权了谁」。
- 代价：新增 1 张迁移表 + 3 个管理端点 + 前端维护人区 + 匿名面 `key_id → user_id` 映射链；`cdn/upload` 多 2~3 次 DB 查询（可缓存，但要注意 `invalidate` 与离职即时生效）；涉及 openapi/__client/契约守卫三处同步（本仓既有工作流）。

### 方案 C：复用 RBAC 权限点（按产品动态角色）

给每个产品建 `custom.product.<name>` 角色，把维护人挂到 `sys_user_role`，判权变成 `roles.includes("custom.product." + product)`。

- 优点：完全复用现有角色管理页与 `currentAccess()` 缓存，零新表、零新端点。
- 缺点：
  - `sys_role` 命名与 `createRole` 的 `^custom\.[a-z0-9][a-z0-9-]*$` 及保留名校验需适配产品名中的 `-`；产品下线后角色成孤儿；
  - **匿名 `cdn/upload` 依然拿不到角色**，还是要建 key → user 映射，省不掉核心难点；
  - 角色列表会被产品数污染，且「角色」语义（能力集合）与「资源授权」（谁能维护某个产品）混用。
- 判定：不推荐，仅作为「无新表」的备选。

### 方案 D：key 级清单（允许多个 `key_id` 维护同一产品）

新表 `market_product_key(product, key_id)`，把「首发单 key」放宽为「多 key 白名单」。

- 优点：不动登录态/用户体系，对 `cdn/upload` 最直接（请求里就有 `key_id`），改动量介于 A 与 B 之间。
- 缺点：**不解决离职与换人**——key 是长期持有的私钥，离职者的 key 留在白名单里就必须手工摘除，且无法回答「这个人离职后他签过的东西还算不算数」；也不能按账号一次性回收（一个人可能有多个 key）。与用户明确要求的「由用户清单来控制」不符。
- 判定：不适合作为主方案，可作为 B 的**补充能力**（允许 CI 机器人 key 通过 `key → 授权人` 间接挂在某维护人名下，见 Q4）。

---

## 3. 推荐方案与关键裁决点

**推荐 B + 局部吸收 D**：以 `market_product_maintainer(user_id)` 为授权真源，`publisher` 角色作为站点级准入门槛；远端签名推送通过 `publish_credential` / `market_owner_key` 的 `key_id → user_id` 映射把签名身份还原为账号身份，再查清单。

### 决策点裁决（2026-12-25 用户确认方案 B）

| # | 问题 | 裁决 |
|---|---|---|
| Q1 | **清单为空的产品谁能发？** | **① 仅 `superadmin`**（迁移时显式播种维护人；无清单即无普通发布人） |
| Q2 | **`publisher` 角色与清单是「与」还是「或」？** | **与**：`publisher` 角色 + `user_id ∈ maintainers(product)` 双门，superadmin 恒过 |
| Q3 | **加入清单时用户还没有 `publisher` 角色怎么办？** | **① 400 要求先由 superadmin 授角色**，不静默扩权 |
| Q4 | **CI/机器人 key 怎么归属？** | **服务账号用户**纳入 `users` 并授予 `publisher` + 加入产品维护人清单（不新增第二套 key 白名单表）；由评审核验该路径是否可在现有 CLI/凭证链跑通 |
| Q5 | **离职删用户时，其签发过的 `market_release` 行怎么办？** | **不动历史行**（G5 口径），只清 `maintainers`、`market_owner_key`、`publish_credential`；信任库公钥是否吊销留 superadmin 决策，不自动吊销 |

> 以下为方案 B 原始开放问题存档，裁决以上表为准。


---

## 4. 影响面清单（实施时按此核对，本次不动代码）

| 层 | 文件 / 资产 | 改动性质 |
|---|---|---|
| 迁移 | `_platform/migrations/0014__market_product_maintainer.{sql,mysql.sql,pg.sql}` + `schema.yaml` + `manifest.yaml` | 新增表 + 双登记（S005） |
| 后端判权 | `src/oj-market/api/cdn/api.ts`、`upload.ts`、`api.ts`（yank、新增 maintainers 端点、owner-key 映射助手） | 替换 409 所有权检查；新增 `assertProductMaintainer(product, uid)` 与 `keyIdToUserId()` |
| 用户删除 | `_platform/_shared/service/domain/users.ts:358` `deleteUser()` | 事务内清理 `market_product_maintainer` / `market_owner_key` / `publish_credential`（离职闭环） |
| 测试 | `cdn-upload.spec.ts`、`upload-package.spec.ts`、`market-api.spec.ts`、新增 `maintainers.spec.ts` | 旧 409 断言显式改写 + 新 BDD 用例 |
| 契约 | `openapi.json`、`__client`、`init.test.ts` | 按 `reference_ojm_api_contract_sync` 工作流三处同步；注意 `openapi.json` 最小补丁避免 churn |
| 前端 | `MarketApp.tsx` / 发布管理页 / 详情抽屉 + 4 份 locale | 维护人清单展示与增删；403 文案更新 |
| 版本 | `src/oj-market/solution.yaml`、`web/entry.ts`、`api/manifest.yaml` + 重签 bundle | 0.2.9 → 0.2.10（版本推进纪律） |
| 文档 | `docs/guides/solution-dev-build-publish.md`、`docs/devkit/*`（双拷贝）、`docs/plans/20261106-1904` §风险标注 | 写清「不再首发绑定，改清单授权」 |

---

## 5. BDD 验收场景草案（TDD 锚）

```gherkin
功能: 产品维护人清单控制发布权

  场景: 换人接手产品发布
    给定 wiz-pm 首发版本由 key "wiz-pm.wecom-dongzhao" 签出，
          用户 alice（publisher）已被加入 wiz-pm 维护人清单
    当  alice 用自己新申请的 key "wiz-pm.alice" 经 ojm market publish 推 wiz-pm@新版本
    那么 返回 200，market_release 写入新行（key_id = wiz-pm.alice）
    且  market_history 记 action=publish status=success

  场景: 网页离线上传同口径
    给定 同上清单
    当  alice 登录后台 POST /api/oj-market/upload 上传 wiz-pm@新版本 + 旁车
    那么 返回 200（不再 409）

  场景: 多人维护互不阻塞
    给定 alice 与 bob 均在 wiz-pm 维护人清单，两人各持不同受信 key
    当  alice 发 0.2.0、bob 发 0.3.0
    那么 均 200，且 bob 可 yank alice 发的 0.2.0

  场景: 清单外 publisher 被拒
    给定 carol 持 publisher 角色但不在 wiz-pm 清单
    当  carol 以受信 key 推 wiz-pm 新版本（两条路径各一次）
    那么 均 403，文案指向「联系 superadmin 加入维护人清单」
    且  cdn/ 无新字节、market_release 无新行

  场景: 离职即失效
    给定 dave 在 wiz-pm 清单且持受信 key
    当  superadmin 从清单摘除 dave 或删除 dave 账号
    那么 dave 的两条上传路径与 yank 均 403（即便其私钥与信任库公钥仍在）
    且  wiz-pm 既有版本与已装实例不受影响

  场景: 防 key_id 标签冒充
    给定 攻击者自造密钥对、签 canonical 时使用他人 key_id "wiz-pm.alice"
    当  发起 cdn/upload
    那么 因公钥与站点权威映射不符 → 401/403，绝不因 key_id 文本匹配清单而放行

  场景: 起点保护
    给定 非平台维护人 key 推 oj-market 任意版本
    那么 403（等价原 409 第一方保护）
```

---

## 6. 风险与注意

1. **匿名面还原 `user_id` 是整套方案的安全咽喉**：必须坚持「验签公钥 + 权威映射」双比对，不能只比 `key_id` 字符串（复用 `api.ts:315` 已论证的防抢注口径）。
2. **缓存失效**：`currentAccess()` 有角色缓存，维护人清单查询若做缓存须在增删改维护人、删用户、撤销信任 key 时同步失效；否则离职生效有延迟。
3. **并发首发**：去掉首发绑定后，两个维护人并发推同一 `product@version` 仍由 `(product, version)` 唯一键 + 事务内重读 sha256 仲裁（同字节幂等 / 异字节 409 不碰盘），该防线**必须保留**。
4. **既有测试锚是旧规则的显式契约**：`cdn-upload.spec.ts:283-313` 与 `upload-package.spec.ts` 的「name 所有权」块需重写，不能只删检查让测试变红后绕过。
5. **与 20261218-1627 权限矩阵的口径变化**：该计划把 `upload` 定为 `publisher` 恒 200；本方案收紧为「`publisher` **且**在产品维护人清单」，需同步更新 openapi description 与前端按钮可见性（列表行按 `maintains` 标记放开，而非全局 `canManage`）。
