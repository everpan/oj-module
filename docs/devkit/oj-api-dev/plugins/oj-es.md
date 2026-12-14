# oj-es

## 概述

提供 `es` 轴的 Elasticsearch HTTP 客户端 cdylib 插件，底层 `reqwest` 0.13（rustls），迁自核心 `EsClient`。JS 契约见 `../api-manual.md` es 章节及 `../../api/11-es.md`。

## 提供的后端轴

- 入口：`oj_plugin_entry!(init, es => &ES_VTABLE)`。
- 单后端：`es` 轴无 `connect` 方法，init 时固定绑定 handle 0。

## 设计与架构

- **零信任边界切分**：索引名 / 文档 id 的合法性校验留在宿主 `src/bridge/es.rs` op 层，插件信任宿主已校验的标识符，只负责 HTTP 路径拼装与响应解析。
- **黑洞防护**：`no_proxy()` 避免系统代理劫持内网 ES 流量；连接超时 5s、请求超时 30s（无超时会让宿主 408 后插件任务与 socket 永久泄漏）。
- **响应直通与错误透传**：2xx → 原样返回 ES JSON；非 2xx → 错误串带状态码与 ES 响应体。

```mermaid
sequenceDiagram
    participant JS as JS handler
    participant OP as 宿主 es.rs（标识符校验）
    participant ES as oj-es（reqwest）
    participant S as Elasticsearch
    JS->>OP: es.index("goods", id, doc)
    OP->>ES: index_doc(handle=0, index, id, doc)
    ES->>S: PUT /goods/_doc/{id}?refresh=true
    alt 2xx
        S-->>JS: 原始 JSON（雪花 long 出口降十进制字符串）
    else 非 2xx / 超时
        S-->>JS: HTTP 状态码 + ES 响应体
    end
```

## 配置

```yaml
es:
  endpoint: "http://127.0.0.1:9200"
```

## 能力与边界

- 仅暴露 `search` / `index` / `del` 三个操作（无 `_bulk` / `_aliases`）；写后 `?refresh=true` 实时可查。
- 同进程切换 ES 源需重启或换 `--es <profile>`。

## 应用示例

```ts
// 写库成功后同步索引（重复提交同 id 覆盖）
await es.index("goods", String(goodsId), {
  title: "蓝牙耳机",
  price: 199.0,
  tenant: http.tenant,
});
const res = await es.search("goods", {
  query: { match: { title: "耳机" } },
  size: 10,
});
json.ok(res.hits.hits.map((h: any) => h._source));
```

## 依赖与构建

- `cargo xtask plugin es` 产出 `bin/plugins/<host-triple>/liboj_es.*`，无原生库依赖。
