# oj-blob-s3

## 概述

提供 `blob` 轴的 S3 兼容对象存储 cdylib 插件，底层 `object_store` 0.11（`AmazonS3`）+ 手写 SigV4 REST 扩展面（`src/rest.rs`）。完整能力矩阵与运维手册见 `../blob-guide.md`。

## 提供的后端轴

- 入口：`oj_plugin_entry!(init, blob => &VTABLE)`（`init cfg = {}`；每后端 `connect(name, BlobCfg JSON)`）。
- 支持静态 profile 与 `dynamic: true` 动态注册。

## 设计与架构

- **双引擎分工**：
  - `object_store::AmazonS3` 负责 `put/get/del/copy/move/readRange`、分片上传（`MultipartUpload`）与下载/上传预签名。
  - `rest.rs`（手写 SigV4 query auth + HMAC-SHA256）补齐 `object_store` 未覆盖的桶管理、版本控制、对象元数据、分片预签名三段（Create/UploadPart/Complete）与批量接口。
- **句柄保留凭据**：`stores: handle → (Arc<AmazonS3>, S3Cfg)`，REST 族调用复用句柄凭据签名。
- **流式上传缓冲**：`putStream*` 以 8 MiB 定长 part 缓冲（S3 下限 5 MiB，R2 等长约束兼容）。
- **逻辑 key 统一口径**：`Path::parse`（逐字存储，不二次编码）+ 白名单校验（拒 `..` / 空段 / `\` / 控制字符），object_store 面与 SigV4 签名面均以原始逻辑 key 单次 URI 编码对齐。
- **动态后端收紧重试**：`dynamic: true` 时收紧超时/重试预算（`object_store` 默认重试 1000s，坏端点会占死 2-worker 插件 runtime）。

```mermaid
flowchart TB
    subgraph Plugin["oj-blob-s3（自有 tokio runtime）"]
        H["handle → (AmazonS3, S3Cfg)<br/>+ uploads 流式会话表"]
        H --> OS["object_store::AmazonS3<br/>put / get / range / presign"]
        H --> REST["rest.rs 手写 SigV4<br/>buckets / versions / multipart 预签名 / batch"]
    end
    Host["宿主 blob.rs"] -->|BlobBackendVtable| H
    OS --> S3[("S3 / MinIO")]
    REST --> S3
```

## 配置

```yaml
blob:
  driver: s3
  endpoint: "http://127.0.0.1:9000"   # 省略走 AWS 默认端点
  bucket: "oj-test-versions"
  region: "us-east-1"
  access_key: "ENC[...]"
  secret_key: "ENC[...]"
  path_style: true                    # MinIO 通常需开
```

## 能力与边界

- `content_type` 恒为 `null`（MIME 由 S3 对象自身元数据负责）；`url()` 预签名默认 15 分钟。
- 分片预签名已由 `src/rest.rs` 实现；大文件直传优先用 `blob.uploadUrl` / `multipart*`。
- `list` 分页为弱一致（见 `../blob-guide.md` 枚举章节）。

## 应用示例

```ts
// 生成浏览器直传地址
const key = `uploads/${Date.now()}-${http.param("name", "file.bin")}`;
const url = await blob.uploadUrl(key, { ttl_secs: 300 });
json.ok({ key, url, method: "PUT" });
// 浏览器：fetch(url, { method: "PUT", body: file })
// 完成后：await blob.metadata(key) 校验存在性
```

## 依赖与测试

- `cargo xtask plugin blob-s3` 产出 `bin/plugins/<host-triple>/liboj_blob_s3.*`。
- 真 S3 / MinIO 测试：`OJ_TEST_S3='http://127.0.0.1:9000|us-east-1|ak|sk|oj-test-versions' cargo test --release -p oj-blob-s3`。
