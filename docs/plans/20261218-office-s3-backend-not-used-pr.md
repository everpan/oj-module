# 上游 PR 需求：office 网盘对象端点未使用已登记的 S3 命名后端，文件上传落到本地而非 MinIO

> 状态：**待上游落实**（本仓 `oj-module` 侧为分析 + 提案；落地面在 `office` 方案包 `src/office/web`/`api`）。
> 实测日期：2026-12-18；实测站点：`exp.wiz.top`（release 布局 `oj serve -c config-release.yaml`，oj v0.2.7）；被装方案：`office@0.1.3`。
> 本仓上下文：`docs/plans/20261218-office-install-smoke-compensate-pr.md`（同一站点 office 安装链路缺陷）、`docs/devkit/solution-selfcheck.md`。

## 0. 现象（一句话）

用户在 office 网盘界面登记 S3 连接（MinIO）并测试连接成功，随后上传文件，文件却落到**站点本地 `uploads/`**（默认 local blob），而非配置的 MinIO bucket；网盘列表按展示名 profile 查不到刚上传的文件，只有按连接 id 才能列出。

## 1. 证据链（`exp.wiz.top`，2026-12-18）

**① 已登记连接（S3 配置正确、探针成功）**

`s3_connection` 表连接 `sz-wechat-office`（id=2）：

| 字段 | 值 |
|---|---|
| endpoint | `http://192.168.100.25:9000` |
| bucket_default | `sz-office` |
| region | `cn-sz-01` |
| scope | `tenant` |

`POST /api/office/s3/connections/test {id:2}` → `{"ok":true,"credentialOk":true,"pingOk":true}`——MinIO 可达、凭据可解封、动态后端注册（`blob.register conn-2`）成功。

**② 上传的文件落在本地，而非 MinIO**

上传 2 个文件（8.8MB PDF + 商机.csv）后，本地出现：

```
uploads/s3browser/default/1/2/sz-office/%E3%80%90%E9%B9%8F...V2.3.pdf   (8837971 bytes, 21:00)
uploads/s3browser/default/1/2/sz-office/%E5%95%86%E6%9C%BA.csv           (78476 bytes, 21:04)
```

`uploads/` 是 `config-release.yaml` 的 `blob.root`（默认 local 后端）。命名空间格式 `s3browser/{tenant}/{owner}/{p}/{bucket}/`（`storage.js:14-20`），此处 `p=2`（连接 id）。MinIO `sz-office` bucket 无这些对象。

**③ 列表 profile 命名不一致**

```
GET /api/office/s3/objects?profile=sz-wechat-office&bucket=sz-office → items:[]
GET /api/office/s3/objects?profile=2&bucket=sz-office                → 2 个文件 ✓
```

前端列表用展示名 `sz-wechat-office`（namespace `.../sz-wechat-office/...`），上传按连接 id `2`（namespace `.../2/...`）——两者 namespace 不同，导致「上传成功但列表看不到」。

**④ 配置侧已排除**

`config-release.yaml`：`blob.driver: local` + `allow_dynamic_backends: true` + `tenant.require_signed_claim: true`（多租户开动态后端的强制前置），oj 0.2.7 装配无 fail-fast，日志无 `not_supported`。**不是配置问题**。

## 2. 根因分析

### 根因 A（主因）：对象端点用全局 `blob`（默认 local），未切到已登记的 S3 命名后端

`office` 通过 `ensureConnectionRegistered(profile)`（`_shared/blob147.js:80`）把连接注册为命名后端 `conn-<id>`（指向 MinIO）。但调用该函数的端点只有：

- `s3/buckets/api.js`（`backend = blob(reg.name ?? profile)` → `backend.buckets()`）
- `s3/bucket/[bucket]/info/api.js`

**全部对象操作端点**（25 个）都用全局 `blob`，即默认 local：

| 端点 | blob 调用 | 用命名后端 |
|---|---|---|
| `upload/single` | `blob.put` / `blob.copy` / `blob.del` | ✗ |
| `upload/multipart` | 3 处 | ✗ |
| `objects`（列表/删除） | `listLogical(blob, …)` / `blob.del` | ✗ |
| `objects/search`、`copy`、`move`、`batch-copy/move/delete`、`folder`、`index-status`、`seed-test-items` | 各 1–3 处 | ✗ |
| `download/url`、`download/batch-zip`、`shares/[token]/download` | 各 1–2 处 | ✗ |
| `preview/session`、`preview/session/[id]/commit` | 各 1–2 处 | ✗ |
| `status` | 1 处 | ✗ |

`buckets` 端点证明「切命名后端访问 S3」的代码路径已存在于方案中，只是没有推广到对象读写端点。

### 根因 B：profile 口径不统一（id vs 展示名）

`ensureConnectionRegistered` 注册名固定 `conn-<id>`（`blob147.js:107`），但 namespace `objectNamespaceFor` 用传入的 profile 字符串（`storage.js:19`）。上传端传 id `2`、列表端传展示名 `sz-wechat-office` 时，namespace 不同 → 列表查不到上传文件。即使切到 S3 后端，这个口径不一致仍会导致「上传在 A 命名空间、列表在 B 命名空间」。

### 根因 C（诱发）：配置侧动态后端前置在本站曾被阻塞

`blob.allow_dynamic_backends` 默认关，且多租户下 oj 装配期强制要求 `tenant.require_signed_claim=true`。本站原配置两者皆未开 → `blob.register` 报 `not_supported` → 连接测试失败。本次已补齐配置（oj 0.2.7 的 JWT 已保留 tenant claim，开启 `require_signed_claim` 不影响正常请求），但这只解决了「S3 连接可用」，未解决「对象端点不走 S3」。

## 3. PR 需求与验收（按优先级）

### P0：所有对象端点按 profile 解析命名后端

**需求**：把 `ensureConnectionRegistered` + `blob(name)` 的范式从 `buckets` 推广到全部对象读写端点。建议在 `_shared` 抽取统一出口（避免 25 处重复）：

```ts
// _shared/store.ts（建议新增）
export async function storeFor(profile: string) {
  const reg = await ensureConnectionRegistered(profile);
  return reg.ok ? blob(reg.name ?? profile) : blob; // 无连接回落默认（兼容纯本地方案）
}
```

然后把各端点的 `blob.put/get/del/copy/list/move/url/...` 换成 `const store = await storeFor(profile); store.put(...)`。覆盖 §2 根因 A 表格全部端点。

**验收**：

1. 登记 S3 连接后上传文件，MinIO bucket 中出现对象，本地 `uploads/` 不再新增该对象；
2. `GET /objects` 能列出刚上传的对象（配合 P0-2 的 profile 口径统一）；
3. 删除/复制/移动/下载/预览/分片上传均作用于 MinIO 后端；
4. 未登记连接的方案/纯本地方案仍走默认 local，行为不变。

### P0-2：统一 profile 口径

**需求**：`objectNamespaceFor` 的 profile 段与 `ensureConnectionRegistered` 的注册名/查连接逻辑统一——建议统一用**连接 id**（`String(row.id)`），展示名只在 UI 层显示。或 `namespace` 与 `backend name` 都用 `conn-<id>`，彻底消除 id/展示名漂移。

**验收**：上传传 id、列表传展示名时，namespace 一致，文件可见（或前端统一只传一种口径）。

### P1：连接失败时的降级语义

**需求**：`storeFor` 在连接存在但 S3 不可达（ping 失败）时，应明确报错并阻止上传，而非静默回落 local——否则用户以为传到了 S3，实际落本地（本次事故正是此现象）。回落默认后端仅限「profile 未登记连接」的合法本地方案。

**验收**：连接已登记但端点不可达时，上传返回明确错误；未登记连接时按 local 处理。

### P2：构建/自查提示

**需求**：方案自查（`docs/devkit/solution-selfcheck.md`）或 `ojm market verify` 增加提示：web 方案若声明了 `s3_connection` 表但对象端点未调用 `ensureConnectionRegistered`，给 warning（静态扫描 `blob.*` 调用点）。

> 这是**方案包侧缺陷**，不是 `oj-module` 框架缺陷：框架已提供 `blob.register` + 命名后端能力（buckets 端点已正确使用）。本仓不修改已发布方案包。

## 4. 临时应对（发布方修复前）

- 文件实际在本地 `uploads/s3browser/default/1/2/sz-office/`，用 `GET /api/office/s3/objects?profile=2&bucket=sz-office` 可列出（profile 用连接 id）。
- 若必须落 MinIO，需等 office 发布方按 P0 修复并升版本；当前版本无法通过配置让其走 S3。
- 配置侧 `allow_dynamic_backends` + `require_signed_claim` 已为修复就绪，无需回退。

## 5. 附：本次定位命令留痕

```
# 连接配置与探针
POST /api/office/s3/connections/test {id:2} → ok/pingOk:true
# 上传落点
find uploads/s3browser -type f
# 列表 profile 对比
GET /api/office/s3/objects?profile=sz-wechat-office&bucket=sz-office → []
GET /api/office/s3/objects?profile=2&bucket=sz-office                → 2 files
# 端点命名后端调用面
grep -rln ensureConnectionRegistered dist/api/office-0.1.3/s3/  # 仅 buckets、bucket/info
```
