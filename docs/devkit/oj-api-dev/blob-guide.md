# blob / 对象存储手册 —— local + s3（MinIO）+ 动态注册 + 分片直传

> 对象存储单册（v0.1.147 收敛稿）：`blob:` 段配置、静态 local/s3 双驱动、动态注册
> （REQ-A）、枚举与元数据（REQ-B/C）、批量（REQ-D）、分片直传（REQ-F）、带参预签名
> （REQ-E）、错误码表、陷阱速查、MinIO 真机部署配方。
> 逐 API 的简表见 [`api-manual.md`](api-manual.md)「blob」节；本册是**单一事实源**。
> 所有 API 名、字段名、报错文案均与源码（`src/bridge/blob.rs`、`blob_dynamic.rs`、
> `blob_meta.rs`、`blob_batch.rs`、`src/bridge/bootstrap.js`、`plugins/oj-blob-s3/`、
> `oj-plugin-ffi/src/blob.rs`）逐字核对，**版本 0.1.147 / ABI 14**（v0.1.154 收编
> §7.1 putStream / chunks 流式写面，口径以 api-manual §6 为准）。
>
> 「fail-fast」= 发现问题立刻报错（启动期或调用期）；新面错误统一为 **JS `Error` 带
> `.code` 属性**（message 带 `[blob.<code>]` 前缀供日志），码表见 §9。

---

## 0. 五分钟上手

```yaml
# config.yaml —— local 后端（零依赖，落盘 uploads/）
blob:
  driver: "local"
  root: "uploads"        # 相对 config 目录
```

```ts
// handler 里
await blob.put("docs/a.txt", new TextEncoder().encode("hi"), "text/plain");
const bytes = await blob.get("docs/a.txt");
const page = await blob.list({ prefix: "docs/", delimiter: "/" });
const url = await blob.url("docs/a.txt");   // local = {base}/blob/docs/a.txt（免鉴权直链）
```

下载走内置路由 `GET {base}/blob/{key}`（local 直出 / s3 302 预签名）；上传直传
`PUT {base}/blob/{key}`（过鉴权守卫，上限 `server.blob_upload_max_bytes` 默认 1GiB）。

## 1. 配置面（`blob:` 段全键）

```yaml
blob:
  # ---- 静态后端：命名多后端（backends）或平铺语法糖（= backends.default）----
  driver: "local"              # local | s3
  root: "uploads"              # local：存储根（相对 config 目录）
  # s3 专配（backends.<name> 下同形）：
  # endpoint: "http://127.0.0.1:9000"   # 空 = 厂商默认端点
  # bucket: "oj-blobs"                  # 必填
  # region: "us-east-1"                 # 必填
  # access_key: / secret_key:           # 建议 ENC[...]（secrets: 私钥在部署机）
  # session_token:                      # STS 临时凭据
  # path_style: true                    # MinIO/自建必 true；AWS 默认 false（virtual-host）
  backends:
    media: { driver: "s3", endpoint: "...", bucket: "...", region: "...", path_style: true }
  # ---- 动态后端旋钮（v0.1.147；段级；**blob 段整段 restart_pending**，改动重启生效）----
  allow_dynamic_backends: false       # 默认 false；开启动态注册（§4）
  max_dynamic_backends: 20            # **per-tenant** 配额
  dynamic_deny_private_endpoints: false  # 拒 RFC1918 私网 endpoint（loopback/云 metadata 恒拒，无开关）
  # ---- 分片上限（v0.1.147）----
  upload_part_max_bytes: 5368709120   # 单 part 咨询值（默认 5 GiB = S3 协议硬顶）
# 直传 PUT 路由硬顶在 server 段：server.blob_upload_max_bytes（默认 1 GiB，可配 ≥5GiB）
```

- 平铺字段与 `backends:` 并存且平铺非默认 → 启动歧义报错（fail fast）。
- s3 后端由 **oj-blob-s3 插件**承载（`plugins/` 随包分发）；未加载插件 → 静态 s3 装配失败、
  动态注册报 `plugin_missing`。
- 凭据密封：`echo -n 'minioadmin' | oj secret seal -k keys/secrets-public.pem` → `ENC[...]`。

## 2. 静态后端 JS 面（v0.1.47 起的基础六件 + 直传）

| API | 一句话 |
|---|---|
| `blob(name?)` | 命名实例；裸调用 = `blob("default")` |
| `put(key, bytes, contentType?)` | 写对象（显式 ct 与扩展名推断不同才落 sidecar） |
| `get(key)` / `del(key)` | 读 / **幂等删**（不存在 = 成功） |
| `url(key)` | 下载地址（local 免鉴权直链 / s3 15min 预签名） |
| `uploadUrl(key)` | s3 预签名 PUT 直传（15min；字节不经 handler） |
| `contentType(key)` | MIME（local 读 sidecar/推断；s3 无显式 ct 返回 null） |
| `copy(src,dst)` / `move(src,dst)` | **服务端搬运（字节不进 V8）**；move 后 src 不存在 |
| `readRange(key, off, len)` | 区间读（短读截断；越尾只到 EOF，过尾空数组） |

大文件三条直传/流式路：① s3 `uploadUrl` 预签名；② `PUT {base}/blob/{key}` 路由；
③ multipart 表单 > `server.max_upload_bytes` 由服务端流式落 blob（`http.files[i].key`）。
三者上限分档：handler 面 10MB / 直传路由 1GiB（可调）/ 分片咨询值 5GiB。

**key 口径（REQ-H，v0.1.148 起统一）**：所有 blob API（put/get/del/list/metadata/url/
copy/move/deleteBatch/multipart）一律接受并返回**原始逻辑 key**——中文、`%`、空格直接
写，**不要**自行 `encodeURIComponent`；物理 key 由后端按标准单次百分号编码生成。
`list` 返回的 `objects[].key`/`prefixes[]` 同样是原始 key（「list 出来的 key 可直接喂回
任何 API」）。ASCII key 行为与旧版完全一致；v0.1.147 及之前 s3 后端的 put/list 面与
签名面编码口径分裂（同一逻辑 key 指向不同物理对象），升级后自然对齐，无需迁移动作
（当时写入的非 ASCII 对象物理 key 是双重编码形态，不会被新口径解析到——重传即可）。

## 3. s3 / MinIO 部署要点

```yaml
blob:
  backends:
    default:
      driver: "s3"
      endpoint: "http://192.168.65.2:9000"   # 明文 http 端点按 scheme 自动放行
      bucket: "oj-test"
      region: "us-east-1"                     # MinIO 任意值皆可（签名 scope 用）
      access_key: "minioadmin"
      secret_key: "ENC[...]"                  # 建议密封
      path_style: true                        # MinIO 必须 true
```

- **object_store 细节**：明文 http 端点若被「建请求阶段」拒（`builder error for url`）→
  endpoint 必须 `http://` 前缀显式声明（插件按 scheme 放开 allow_http）。
- 插件 REST 面（枚举/元数据/分片 complete/桶信息）是**手写 SigV4 query auth**
  （`plugins/oj-blob-s3/src/rest.rs`，金样本向量 + MinIO 真腿双验证）；错误分类在插件侧，
  前缀契约见 §9。
- 真腿验证（env-gated，CI 不跑网络）：

```bash
container start poc-minio    # 本机 MinIO（见 minio-test-instance 纪录）；或任一 MinIO/S3
export OJ_TEST_S3='http://127.0.0.1:9000|oj-test|us-east-1|minioadmin|minioadmin|true'
export OJ_TEST_S3_VER='http://127.0.0.1:9000|oj-test-ver|us-east-1|minioadmin|minioadmin|true'  # 开 versioning 的桶
cargo test --release -p oj-blob-s3 real_
```

## 4. 动态后端注册（REQ-A，v0.1.147）

用户在界面登记的 S3 连接即时生效。**四个前置**：`blob.allow_dynamic_backends=true`；
多租户部署必须 `tenant.require_signed_claim=true`（装配期 fail-fast——裸 header 租户
可伪造时注册权等于匿名开放面）；匿名请求恒拒；有 blob 轴插件。

```ts
await blob.register("userconn", {
  driver: "s3",
  endpoint: "https://s3.example.com",
  bucket: "app",
  region: "us-east-1",
  credentials: {
    accessKey: "AKIA...",                    // 明文仅限受信系统侧
    secretRef: "ENC[...]",                   // secret.seal 产物；宿主 Rust 侧解封，明文不回 JS
  },
  pathStyle: false,
});
await blob("userconn").put("a.txt", bytes);  // 即刻可用（租户内作用域）
await blob.ping("userconn");                 // {ok, latencyMs?, error?} —— ok=端点可达+凭据可读
await blob.listRegistered();                 // 本租户清单 [{name, driver, bucket, seq}]
await blob.unregister("userconn");           // 显式：不存在 = throw not_found（不幂等静默）
```

语义契约（评审定稿）：
- **租户作用域**：键 = (服务端派生 tenant_id, name)，调用方不可自报；静态名与 `"default"`
  撞名 → `name_conflict`；解析顺序**静态优先、动态禁遮蔽**。
- **替换**：同名 register = 幂等替换（last-writer-wins，`seq` 单调可观测）；在途请求以
  开始时解析的实例继续（单 op 一致粒度，不保证旧请求失败）；物理释放随引用归零惰性发生。
- **unregister**：逻辑注销即时（配额立即回收）；注销后 `blob(name)` 报
  `blob backend '<name>' not registered`（与静态 miss 文案区分）。
- **凭据**：`secretRef`（`ENC[...]`）宿主解封；`ping.error` 是脱敏类别
  （`bucket not found`/`authentication failed`/`throttled`/`unreachable`），绝不含凭据/URL。
- **SSRF 底线**：endpoint 校验——scheme 仅 http/https；**loopback/链路本地/云 metadata
  恒拒**；RFC1918 私网默认放行（自建 MinIO 合法占用），`dynamic_deny_private_endpoints`
  部署级拒绝；动态 handle 重试收敛 2 次/30s（防坏端点占死插件 runtime）。
- **生命周期**：注册表进程级（热更存活，重启清空）；旋钮随 blob 段 restart_pending。

## 5. 枚举与元数据（REQ-B/C）

### list —— 对象枚举

```ts
let token: string | undefined;
do {
  const page = await blob("media").list({
    prefix: "uploads/2026/", delimiter: "/",   // 折叠公共前缀（目录树）
    maxKeys: 1000,                              // 整数 1..=1000；非法值参数错误（不钳制）
    continuationToken: token,
    includeVersions: false,                     // 版本视图（s3 ?versions；local 当前视图）
  });
  for (const o of page.objects) console.log(o.key, o.size, o.lastModifiedMs, o.etag);
  for (const p of page.prefixes) console.log("dir:", p);
  token = page.isTruncated ? page.nextContinuationToken : undefined;
} while (token);
```

- **翻页只看 `isTruncated` + token**——`objects.length` 可少于 maxKeys（sidecar 过滤计入
  已访问数），拿长度推断会漏页。
- **弱一致**：local（游标）无重复可能漏；s3（原生 token 透传）可能重复也可能漏——
  建索引按 key upsert 去重。
- token 不透明 base64，载荷绑定 (tenant, backend-name)：**跨后端/跨租户使用 = 参数错误**；
  篡改同罪（s3 侧由 S3 拒绝兜底）。无 TTL 设计。
- 不支持 list 的后端 → `[blob.not_supported]`（**绝不静默空页**）。

### buckets / bucketInfo / metadata / versions —— 尽力而为

```ts
await blob.buckets();            // [{name, createdAtMs?}]；local = [{name:"default"}]
await blob.bucketInfo("media");  // {versioning:"Enabled"|..., encryption?, lifecycleRules?, errors?}
await blob.metadata(key);        // {contentType?, size, lastModifiedMs, etag?, userMetadata, errors?}
await blob.versions(key);        // [{versionId, isLatest, lastModifiedMs, size, isDeleteMarker?}]
```

- `bucketInfo` 每次 **3 个探测请求**（versioning/encryption/lifecycle）；单项失败进
  `errors[{field,code,message}]`，不炸整调用。local：`versioning:"Unknown"` + errors 逐项
  `not_supported`（不编造值）。
- `metadata` **不含任何 URL 字段**；userMetadata 键保留原样、无 = `{}`；对象不存在 →
  `not_found` throw。
- `versions`：未开版本/不存在 = `[]`（列表口径恒成立）；倒序、`isLatest` 唯一。

## 6. 批量（REQ-D）

```ts
const results = await blob.deleteBatch(keys);          // [{key, ok, error?}] 同序
const moved   = await blob.moveBatch(pairs);           // [{ok, error?}]；src 不再存在
const copied  = await blob.copyBatch(pairs);           // src 保留
```

- 上限 1000 项（超限参数错误，不自动切批）；并发 clamp 1..8（默认 8）。
- **deleteBatch 幂等**：不存在 = `ok:true`（与 `del` 一致）——判存在用 `metadata`。
- 整批性错误（认证/连接类）中止余项并 throw，错误信息带**已完成前缀计数**
  （moveBatch 中断按索引续传）；单项失败仅该项 `ok:false`。
- 一次调用一个 `BLOB_BATCH` 审计事件（只记计数，不展开 key）。
- `shortcut:` s3 原生 Multi-Object Delete 未做（逐项 REST，纯性能后置项）。

## 7. 分片上传（REQ-F，字节不进 JS 堆）

```ts
const { uploadId } = JSON.parse(await blob.uploadUrl(key, { kind: "multipart", partSizeMiB: 10 }));
// ① 传过的部分可跳过（断点续传）：
const done = await blob.multipartParts(key, uploadId);   // [{partNumber, size, etag}]
// ② 逐 part 拿预签名 PUT URL 给客户端直传存储（15min TTL）：
const url = await blob.uploadPartUrl(key, uploadId, partNumber);  // partNumber 1..=10000
// ③ 收集 {partNumber, etag}（PUT 响应的 ETag 头），complete：
await blob.multipartComplete(key, uploadId, collected);  // partNumber 排序在宿主/插件强制
await blob.multipartAbort(key, uploadId);                // 主动取消（幂等）
await blob.uploadLimits();  // {maxBytes, maxPartBytes, multipartSupported} 上传前预检
```

- partSizeMiB 默认 10、clamp 5..5120；单 part 下限 5 MiB（S3 硬约束，末 part 除外）。
- **complete 重试语义**：成功后再 complete → `[blob.not_found]`（uploadId 已终结）——
  先查 `metadata` 确认对象是否已落，别无限重试。
- **abort 幂等口径 =「该 uploadId 下无未完成分片」**（已取消/已完成都算成功）；
  **abort 成功 ≠ 对象未产生**——若 complete 抢先成功对象已存在，终态以 metadata 为准。
- 同 partNumber 并发写无顺序保证（调用方不得并发写同一 partNumber）。
- `maxBytes` 对 multipart 是**咨询值**（预签名不经宿主，实际执行面在对象存储侧）；
  直传 PUT 路由才有服务端硬顶。
- orphan multipart（传一半弃掉不 abort）依赖桶 lifecycle 规则
  `AbortIncompleteMultipartUpload` 清理。
- local 后端请求 multipart → `[blob.not_supported]`（结构化，无静默缓冲）。
- **同源分片代理（REQ-G 3.2，v0.1.148）**：浏览器直连存储被 CSP `connect-src` / CORS /
  私网 http 端点强制升级（`upgrade-insecure-requests`）拦住时，改打同源
  `PUT {base}/blob/{key}/part?uploadId=&partNumber=`——宿主用已登记后端预签 part URL
  并服务器侧转发字节（体积上限同直传路由 `server.blob_upload_max_bytes`），响应
  `{"code":0,"data":{"etag":"..."}}`，把 etag 收进 complete 列表即可。浏览器全程只打
  同源请求。代价：字节过宿主（吞吐受宿主网卡约束），能直传就直传、被拦再走代理。
  配套：`server.content_security_policy`（api-manual 第 10 章 server 表）可放行直连
  源，两条路二选一。
- **与直传 PUT 的区分**：`.../part` 结尾的 key 直传不受影响——代理分支要求
  `uploadId`+`partNumber` **两个查询参数同时在场**，缺一即按普通直传处理。

### 7.1 putStream 流式写会话 + readChunks/writeChunks helper（REQ-U5，v0.1.151/152）

服务端直传 PUT 路由背后的 ABI 10 面开放给 handler/worker——逐笔过 op，堆里任意时刻
只有一块（大件分块循环骨架见 [`scenarios.md`](scenarios.md) 场景 89）：

```ts
const uploadId = await blob.putStreamOpen(key, contentType?);  // 不透明 BigInt 会话句柄
await blob.putStreamChunk(uploadId, bytes);   // 单笔 ≤ 8MiB（恰好 8MiB 放行）
await blob.putStreamFinish(uploadId);         // 提交（local 临时文件转正 / s3 complete）
await blob.putStreamAbort(uploadId);          // 失败清理（临时文件回收）
```

helper 两件（v0.1.152 起 blob global 方法，handler/worker 通用）：

```ts
// 读：async 迭代器，for await 消费；chunkBytes 默认 4MiB/块，短读仍 yield、下一 next done
for await (const blk of blob.readChunks(key, { chunkBytes: 4 * 1024 * 1024 })) { /* ... */ }
// 写：chunks 任意同步/异步 iterable，逐笔过 putStreamChunk（8MiB/笔）→ {bytes}
const { bytes } = await blob.writeChunks(key, chunks, { contentType: "application/octet-stream" });
```

- **helper 固定走 default 后端面**（与裸 blob 一致，readChunks/writeChunks 只挂 global
  面）——命名实例 `blob("media")` 是裸 BlobApi，直用 putStream 族 + readRange 写同款循环。
- **8MiB/笔上限在触碰后端之前判**：`blob put_stream_chunk: chunk exceeds 8MiB limit`；
  超限会话留在原地，由调用方 `putStreamAbort` 清理。注意这一族报错是 **op 直抛文案**
  （错误信封同 readRange），**不带 `[blob.<code>]` 前缀**——§9 码表不覆盖 putStream 面。
- **finish 后 abort = Err（v0.1.151 行为变更）**：
  `blob put_stream_abort: upload N already finished`——已转正对象**不被复写**（与 s3
  NoSuchUpload 同语义）；窗口外的未知 id abort 仍幂等成功。`multipartAbort`（本节上方
  §7）的「abort 幂等」口径不变，两个面别混。
- **uploadId 是不透明 BigInt**（op 层 `#[bigint]` 通道）：拿到后原样回传，别 `Number()`
  （大 id 静默坍缩）、别当字符串拼。

## 8. 带参预签名（REQ-E）

```ts
const url = await blob.url(key, { expiresIn: 3600, disposition: "attachment", fileName: "报表.csv" });
const caps = await blob.urlCapabilities();
// caps = {maxTtlSeconds, supportsDisposition, returnsUnauthenticatedLink}
```

- `expiresIn`：整数 **60..=604800**（非法值参数错误，不钳制）；缺省 900（现行 15min 完全兼容）。
- `disposition`：`inline | attachment` + `fileName` 必带（RFC 6266，ASCII 回退 +
  `filename*=UTF-8''`）。
- **local 后端带 opts → `[blob.not_supported]`**——local 的 `url()` 是免鉴权直链，不是
  按 TTL 生成的分享链接；先查 `urlCapabilities().returnsUnauthenticatedLink`，=true 时
  改走宿主 `/blob/` 鉴权代理，勿把裸链交给终端用户。
- 审计只记 backend/ttl/disposition，不打签名 URL 全文。

## 9. 错误码表（新面统一形状）

JS 侧 `catch (e) { e.code }` 分支；message 带 `[blob.<code>]` 前缀供日志。

| code | 场景 |
|---|---|
| `not_supported` | 后端不支持该能力 / 动态注册开关关闭 / local 带 url opts |
| `param` | 参数错误（maxKeys/expiresIn/partNumber/token 形状/bucket opt/list prefix 含 `.`/`..` 段） |
| `not_found` | 对象不存在（metadata 等）/ 动态后端未注册或已注销 / complete 后重试 |
| `name_conflict` | 动态注册撞静态名或保留名 |
| `quota_exceeded` | per-tenant 动态后端配额满 |
| `plugin_missing` | 无 blob 轴插件却调动态注册 |
| `secret` | secretRef 解封失败（无私钥/密文非法） |
| `auth` / `net` / `throttled` / `nobucket` | 插件分类的远端错误（net = 连接类，ping 判不 ok） |
| `aborted` | 批量遇整批性错误中止（error 带已完成前缀计数） |
| `backend` | 其余后端错误 |

插件侧前缀契约（宿主不猜字符串）：`blob:notfound:` / `blob:nobucket:` / `blob:auth:` /
`blob:throttled:` / `blob:net:` / `blob:param:` / `blob:not_supported:`——错误经 FFI
透传时**保持前缀原样**（宿主 ping/批量分类依赖它）。

## 10. 陷阱速查（评审 + 真机全量）

| 症状 | 原因 / 正解 |
|---|---|
| list 翻页漏项/重复 | 只按 `isTruncated`+token 翻页；弱一致按 key upsert 去重 |
| list token 换后端报错 | token 绑定 (租户,后端名)——跨用即参数错误，不是空页 |
| local url 带 opts 报 not_supported | 免鉴权直链 ≠ 分享链接；先查 urlCapabilities |
| multipartComplete 重试 not_found | uploadId 已终结——先查 metadata 确认是否已成功 |
| 大文件预检过却 413 | uploadLimits.maxBytes 对 multipart 是咨询值；只有直传路由有硬顶 |
| register 报 name_conflict/quota_exceeded | 撞静态名或 "default"；per-tenant 配额；多租户须 require_signed_claim |
| deleteBatch 里不存在的 key ok:true | 删除幂等（与 del 一致）；判存在用 metadata |
| db.asTenant 后 blob 落错租户 | asTenant 只改查询身份，不改 ReqState.tenant_id——blob 恒按请求租户作用域 |
| 明文 http 端点建请求就失败 | endpoint 带 `http://` scheme（插件据此放开 allow_http） |
| 中文/`%` key 经 list 拿到却删不掉/读不到 | v0.1.147 及之前 put/list 与签名面编码口径分裂；v0.1.148 起全部 API 用原始逻辑 key，勿自行 encodeURIComponent（旧双重编码物理对象重传即可） |
| 浏览器分片直传被 CSP/CORS 拦截 | 配 `server.content_security_policy.connect_src_append` 放行存储源，或改打同源代理 `PUT {base}/blob/{key}/part?uploadId=&partNumber=`（§7） |
| putStreamChunk 报 chunk exceeds 8MiB limit | 单笔 > 8MiB 在触碰后端前即拒（恰 8MiB 放行）；4MiB/笔起步留余量，超限会话 abort 清理（§7.1） |
| finish 后 abort 报 already finished | 已转正对象不复活（v0.1.151 行为变更）；未知 id abort 仍幂等成功——与 multipartAbort 幂等口径是两个面，别混（§7.1） |
| blob("media").readChunks 不存在 | helper 只挂 default/global 面——命名实例直用 putStream 族 + readRange 写同款循环（§7.1） |

## 11. 真机冒烟配方（bin/oj serve + MinIO 全链路）

最小 config（证书复用 sample 的示例自签；插件经 `<exe>/plugins` 自动发现）：

```yaml
secrets: { private_key_path: ./keys/secrets-private.pem, public_key_path: ./keys/secrets-public.pem }
mounts: [{ prefix: "/v1/api", api: "src" }]
server: { host: "127.0.0.1", port: 9791, public_key_path: "./config/public.pem", certificate_path: "./config/cert.jws" }
db: { default: "sqlite://smoke.sqlite" }
blob:
  allow_dynamic_backends: true
  backends:
    default: { driver: "s3", endpoint: "http://192.168.65.2:9000", bucket: "oj-test",
               region: "us-east-1", access_key: "minioadmin", secret_key: "minioadmin", path_style: true }
```

handler 面（每端点一目录 `src/smoke/<name>/api.ts`，动词方法）+ 客户端脚本骨架：

```python
# 分片直传客户端（字节不过宿主）：
d = post('mp-begin/?key=smoke/mp.bin')               # {uploadId, url1, url2}
etags = [PUT(d['url1'], part1).headers['ETag'], PUT(d['url2'], part2).headers['ETag']]
post('mp-complete/', {'key': 'smoke/mp.bin', 'uploadId': d['uploadId'],
                      'parts': [{'partNumber': 1, 'etag': etags[0]}, ...]})
# 动态注册（secretRef 宿主解封）：
post('register/', {'name': 'userconn', 'accessKey': 'minioadmin', 'secretRef': 'ENC[...]'})
```

2026-11-28 冒烟记录（v0.1.147）：静态 put/get/meta/list/url(TTL+disposition)/limits/caps、
动态 register(secretRef)/ping/dyn-put/dyn-get、12MiB 分片直传逐字节一致、repeat-complete
重试语义、batch-del 幂等、unregister 显式 not_found——全部经真实 HTTP + MinIO 验证。
冒烟捕获的胶水层缺陷（blobUnwrap 缺 await / op 参数序 ×3 / ffi_err 前缀破坏 / multipart
kind 与 partNumber 形状翻译缺失）已修复并带回归。

## 12. 验证矩阵

| 层 | 形态 | 位置 |
|---|---|---|
| 单元 | 注册表语义/SSRF/token/walk/批量保序整批中止/ping 分类 | `blob_dynamic_tests.rs` / `blob_meta_tests.rs` / `blob_batch_tests.rs` |
| 金样本 | SigV4 签名（独立 python 交叉向量）/ XML 提取 / disposition / iso8601 | `plugins/oj-blob-s3/src/rest.rs` golden |
| MinIO 真腿 | multipart 全生命周期 / 分页折叠 / 元数据 / url_ex / 版本视图 | env-gated `OJ_TEST_S3` + `OJ_TEST_S3_VER`（CI 不跑网络） |
| 真机冒烟 | HTTP 全链路（§11） | 手工，发版前建议过一遍 |
