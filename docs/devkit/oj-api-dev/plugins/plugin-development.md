# oj 插件开发手册（第三方）

插件系统把外部分布式后端（db 方言、blob 驱动、bus 消息、kv 存储、es 引擎，以及
v0.1.54 起任意自命名泛型轴）抽成**动态链接库**，宿主按平台目录扫描或按清单装配。

**给谁读**：第三方插件作者。本手册覆盖从环境准备、生命周期、入口宏范式、轴选择、
配置、错误约定、调试到发布与迁移的全流程，并附系统架构总览（§13，含架构图/启动
时序图）与设计决策记录（§14：为什么是 cdylib + C-ABI FFI）。**新轴起手请直接拷贝
[`tools/plugin-template`](../../../tools/plugin-template/README.md)**（泛型轴骨架，命名/
宏/配置/构建四契约齐全）。宿主侧装配语义见 `dev-guide.md` §13；配置写法见
`user-manual.md` §3 与 devkit api-manual §10。

## 1. 开发环境准备

- **工具链**：Rust stable（edition 2024；rustc 版本基线见 CI 矩阵
  `.github/workflows/plugin-matrix.yml`）。目标机无需 Rust——发行产物是 cdylib +
  宿主二进制。
- **宿主构建辅助**：在 oj 仓库内开发时用 `cargo xtask`（一律 `--release`，
  debug 构建不在支持范围内）：
  ```bash
  cargo xtask bin                    # 主程序 → bin/oj
  cargo xtask plugin <name>          # 构建插件 + 拷入 bin/plugins/<host-triple>/
  cargo xtask plugin <name> --check  # PluginLoader 预检（§9）
  cargo xtask build                  # oj + 全部第一方插件 + devkit 归置 bin/
  ```
- **起手两条路径**（细节照模板 README）：
  - **路径 A（推荐）**：`cp -r tools/plugin-template plugins/oj-<name>` → 删模板
    Cargo.toml 的空 `[workspace]` 段 → 加进根 workspace members →
    `cargo xtask plugin <name>` 联编。
  - **路径 B（独立仓库）**：`cargo build --release` 自编译，按 loader 文件名
    （`lib<name>.dylib`，`<name>` = descriptor.name 而非 crate 名）手动拷入
    `bin/plugins/<host-triple>/`。
- **依赖纪律**：插件只依赖 `oj-plugin-ffi`（path 依赖，随插件仓库拷贝）+ 各自后端
  SDK；**不依赖宿主 crate**（§12）。

## 2. 插件生命周期（load → ABI 门禁 → init → 轴注册）

单次 `dlopen`，四个阶段（`src/bridge/plugin_loader.rs` 的 `load_one`）：

1. **load**：`dlopen`（`ffi::load_forget`），句柄**进程期泄漏**（设计如此，不
   dlclose；vtable 指针永久有效）。
2. **ABI 门禁**：`oj_plugin_abi_version()` 与宿主 `ABI_VERSION`（当前 **12**）
   **严格相等**才继续；不等 → fail fast（`plugin ABI mismatch: plugin=N host=M`）。
   构建指纹（rustc/契约 crate/triple）仅诊断，不匹配只告警。
3. **init**：`oj_plugin_init(host, cfg)`——宏内 `catch_unwind` 把 panic 收敛为
   `RResult::Err("panic in plugin init")`（§8）。插件在此建 runtime/单例状态、
   校验 cfg（fail-fast 哲学：未知键返回 Err，装配期拒绝加载，不静默忽略拼错的
   配置），并返回 `PluginDescriptor`（内嵌 abi_version 由宿主二次校验）。
   cfg 字符串由三级解析产出（§7）。**init 必须幂等**：重复 init 返回已有
   descriptor（`OnceLock`/`get_or_init` 兜底）。
4. **轴注册（探测）**：v0.1.54 起**自报清单优先**——`dlsym("oj_plugin_axes")`
   取 `RVec<AxisDecl>`（轴名 + kind + vtable），按 kind 分类：TYPED 且名在
   `TYPED_AXES`（es/db/blob/bus/kv/auth/mq/mail/ldap/sheet，10 个；sheet 的泛型
   声明自 v0.1.156 起允许——分发通道落泛型轴，与 typed 槽互斥，见 §5）→ 填 typed 槽；
   GENERIC → 泛型轴注册表（JS `axis("name")` 面）；名不在 TYPED_AXES 的类型化
   自报 typed 轴名不在宿主表 → stderr 告警并忽略（v0.1.58 起不再收进
   `unknown_axes` 字段——泛型轴通道承接一切合法新轴）。清单符号缺失的**旧插件回落逐轴 dlsym**
   （`oj_plugin_axis_<name>`，deprecated 告警）。之后装配层 `build_registries`
   做冲突检查（同名泛型轴多插件 / 单槽轴多插件 → fail fast），注册表随进程
   生命周期冻结。

生命周期全景（fail-fast 分支即上列四阶段的拒绝路径）：

```mermaid
flowchart TD
    A["宿主打开插件动态库<br/>（加载后常驻，不会卸载）"] --> B{"ABI 版本对得上吗？<br/>（双方都必须是 12）"}
    B -->|对不上| X1["拒绝加载，启动失败<br/>（报 plugin ABI mismatch）"]
    B -->|对得上| C["调用插件初始化 init<br/>（插件在此建运行时、校验配置；<br/>崩溃会被拦下变成错误）"]
    C -->|初始化失败| X2["拒绝加载，启动失败"]
    C -->|初始化成功| D{"插件会自报家底吗？<br/>（新版插件会交轴清单）"}
    D -->|会，新版插件| E["按清单登记：<br/>内置 9 轴 → 各就各位<br/>自定义轴 → 进泛型轴名册<br/>没见过的内置名 → 打警告"]
    D -->|不会，老插件| F["老办法：逐个名字探测轴符号<br/>（打已过时警告，功能不受影响）"]
    E --> G["查重：同一个轴两个插件抢 → 拒绝启动"]
    F --> G
    G --> H["登记完毕，锁死到进程结束"]
```

## 3. 契约类型面（oj-plugin-ffi）

宿主与插件只通过 `oj-plugin-ffi` crate 的类型跨边界（**唯一允许**）；tokio/tracing
等运行时类型绝不过线。

| 类型 | 说明 |
|------|------|
| `RString` | stabby `String`，`repr(C)`，`&s[..]` 取 `&str` |
| `RBytes` | stabby `Vec<u8>`（字节载荷） |
| `RVec<T>` | stabby `Vec`（轴自报清单载体） |
| `RResult<T,E>` | stabby `Result`；`Ok`/`Err` 是**关联函数**——只能构造、不能模式匹配；消费侧 `std::result::Result::from(r)` 转标准 Result 后 match（`?` 对 stabby Result 无效） |
| `RArc<T>` | stabby `Arc`（`HostContext` 的载体） |
| `FfiFuture` | `{ state, poll, take, free }` 异步句柄（§6） |
| `HostContext` | 宿主回调集：`log(level, msg)`（level: 0=trace 1=debug 2=info 3=warn 4=error）、`deliver(topic, payload)`（bus 订阅回投；插件线程调用须返回快） |
| `PluginDescriptor` | `{ name, semver, abi_version, fingerprint, desc }`（desc 必填，§10） |
| `GenericVtable` | 泛型轴 vtable：`call(op: RString, args: RString) -> FfiFuture`（v0.1.54） |
| `AxisDecl` | 自报清单条目：`{ name, vtable, kind }`，kind = `AXIS_KIND_TYPED`(0) / `AXIS_KIND_GENERIC`(1) |

各类型化轴 vtable 见 `oj-plugin-ffi/src/{es,db,blob,bus,kv,auth}.rs`（ldap/mail/mq
同目录）。方法签名形态：同步函数返回 `FfiFuture`；`connect` 产 handle
（`{"handle":N}` JSON），`close` 释放。**auth 轴特例**（`AuthGuardVtable`，唯一同步
轴，不返回 `FfiFuture`）：`verify(path_no_base, method, authorization, headers_json)
-> RResult<RString, RString>`，ok 值 JSON `null` = 匿名放行、对象 = 注入 `http.user`，
Err = 401 消息。请求级热路径，参考第一方 `plugins/oj-auth`。

### db 轴：工厂级 `describe()` + 结构化错误信封（ABI 12）

db 轴是唯一带**能力协商**的轴。`DataAccessorVtable` 的 `describe()` 在 connect 之前
返回该插件的方言描述符 JSON：

```jsonc
{ "dialect": "oracle", "capabilities": ["placeholder_colon", "id_none", "stream"] }
```

- **能力串是闭集**（宿主 `dialect_caps.rs` 的 8 个常量）：
  - 占位符组（**必选一**）：`placeholder_q` / `placeholder_dollar` / `placeholder_colon`
  - 自增 ID 组（**必选一**）：`id_returning` / `id_two_step` / `id_none`
  - 可选：`stream`（实现 `stream_open/next/cancel/close`）、`cancel`（语句级取消）
- 装配期**严格校验**：缺组、组内多项、未知串（typo）一律拒绝该 db 插件并点名
  （`plugin db capability error: …`）；`dialect` 为空同样拒绝。宁可拒绝启动，
  也不让「裸 `?` 发给 Oracle」这类错配活到运行期。
- **方言名是开放集**，不是枚举：宿主不再把未知名回落成 sqlite。代价是「宿主替你
  生成 SQL」的能力（查询构造器 / `listTables` / `nextSeq` / `search.*` / `migrate` /
  `seed`）对未识别方言明确 `OJ_DB_UNSUPPORTED`；**裸 SQL 路径（`db.query` /
  `db.exec` / `db.stream` / `db.tx`）对任何方言全量可用**——新方言接入零宿主逻辑
  分支（§10 的 ABI 纪律：能力位是渐进面，不要求宿主认识你）。
- **能力矩阵**（`ffi.rs`）：声明了但调用返回 unsupported → 如实报错（宿主不替你兜
  默认实现）；未声明但实现了 → 采纳并 stderr 告警（说明 describe 写漏了）；声明的
  `cancel` 落到默认实现 → unsupported（声明即承诺）。

错误一律走**信封**（`Err(RString)` 载荷是 JSON，**不是**裸文案）：

```jsonc
{ "category": "constraint", "retryable": false, "session_disposition": "keep",
  "message": "db query: Duplicate entry 'a' for key 'PRIMARY'", "data": { "vendor_code": 1062 } }
```

`category` ∈ syntax / constraint / timeout / connection / capacity / unsupported /
cancelled / internal；未知值宿主按 `internal` 处理（**禁止猜**）。`data.vendor_code`
原样透传（mysql 用引擎错误号，pg 用 SQLSTATE 串），宿主不改写。宿主的
`message` 就是这里的原文（不再叠 `ffi <op>: ` 前缀）；JS 侧另有 `e.code`
（`OJ_DB_*`）/ `e.retryable` / `e.sessionDisposition` / `e.data`。

## 4. `oj_plugin_entry!` 范式全解

入口宏生成全部导出符号，**禁止手写 `#[no_mangle]` 绕过**（descriptor 内
abi_version 二次校验兜底）。语法（与 `oj-plugin-ffi/src/lib.rs` 宏注释逐字一致）：

```rust
oj_plugin_entry!(init);                                          // 零轴
oj_plugin_entry!(init, kv => &KV_VT);                            // 单轴（类型化 kind）
oj_plugin_entry!(init, kv => &KV_VT, auth => &AUTH_VT);          // 多轴
oj_plugin_entry!(init, config: "cache", kv => &KV_VT);           // 带配置键
oj_plugin_entry!(init, config: "cache", generic(cache) => &CACHE_VT);  // 泛型轴
// 类型化与泛型可混用；条目列表后的尾逗号被容忍（oj_plugin_entry!(init, kv => &VT,)）：
oj_plugin_entry!(init, config: "cache", kv => &KV_VT, generic(cache) => &CACHE_VT,);
```

生成符号清单：

| 符号 | 何时生成 | 说明 |
|---|---|---|
| `oj_plugin_abi_version()` | 恒 | 返回 `ABI_VERSION`（严格相等门禁） |
| `oj_plugin_init(host, cfg)` | 恒 | 内建 `catch_unwind`，panic → `Err("panic in plugin init")` |
| `oj_plugin_axis_<name>()` | 每个轴臂 | 返回静态 vtable 指针（擦除为 `*const c_void`）；**轴标识 `:lower` 进符号名** |
| `oj_plugin_axes()` | 恒 | 轴自报清单 `RVec<AxisDecl>`（v0.1.54 宿主优先路径；kind 区分类型化/泛型） |
| `oj_plugin_config_key()` | **仅当**写了 `config: "<key>"` | 宿主 cfg 三级解析第 2 级依据 |

规则与红线：

- **`config: "<key>"` 必须前置**（单独宏规则避免与轴名 ident 歧义）。
- `axis => &VT` 是类型化 kind 臂（10 个保留轴才用）；`generic(name) => &VT` 是泛型
  kind 臂——泛型轴**必须写 `generic(...)`**：裸名字按类型化 kind 进清单，旧宿主会
  把 `GenericVtable` 当类型化 vtable 解释（UB）。
- **轴名手写小写**：per-axis 符号强制 `:lower`，但自报清单 `stringify!` 原样——
  大写轴名会出现「清单名 ≠ 符号名」的失配。
- **vtable 必须静态可寻址**：`static VT: GenericVtable = ...;`。堆上 vtable =
  悬垂指针。
- **轴 ↔ vtable 类型配对由作者保证**：宏对 vtable 表达式是裸传擦除，写错类型
  **能通过编译**、宿主按轴转型后 UB。类型化臂推荐用 `oj_plugin_ffi::axis::<轴>`
  helper（每个 helper 只接受该轴 vtable 类型，写错编译不过）：
  ```rust
  oj_plugin_ffi::oj_plugin_entry!(init, db => oj_plugin_ffi::axis::db(&VTABLE));
  ```
- 未列出的轴不导出符号 = 不提供该轴；`oj_plugin_entry!(init)` 零轴 = 纯自描述插件。
- **desc 必填**：一句人话写清轴 + 驱动 + 宿主最低版本（会出现在
  `GET {base}/plugins` 与 JS `plugins()`，运维据此辨识）。

## 5. 类型化轴 vs 泛型轴：选择与协议设计

| | 类型化轴（10 槽） | 泛型轴（v0.1.54 起） |
|---|---|---|
| 轴名 | 只能是 es/db/blob/bus/kv/auth/mq/mail/ldap/sheet | 任意小写名（**避开 10 个保留名**；`sheet` 自 v0.1.156 起即泛型分发通道——docs/19 S1：sheet 轴插件经 `generic(sheet)` 声明，JS 面为 `sheet.<op>(args)` 信封分发，与 typed SheetVtable 槽**互斥**——同现装配期 fail-fast） |
| 宿主改动 | 加新类型化轴要改宿主（`TYPED_AXES` + `Registrations` + `fill_typed_slot`） | **零宿主改动、零 ABI 变更** |
| JS 调用面 | 宿主装配的全局对象（`db`/`kv`/`mail`…，签名由宿主全局类定义） | `axis("name").op(...args, opts?)` Proxy |
| 入参校验 | 宿主白名单层（如 ldap/mail 的宿主 `validate_call`）+ 插件纵深 | **插件全权负责**（宿主只查表转发） |
| 适用 | 替换/扩展第一方后端实现（db 方言、blob 驱动、kv、auth 守卫…）；要宿主全局面与既有生态一致 | **新轴**（cache/queue/任何自定义后端）；迭代快的私有协议 |

**泛型通道 JSON 协议设计建议**（照 oj-ldap 的 `plugins/oj-ldap/src/lib.rs` 头部
协议表）：

- `args` 恒为**位置参数 JSON 数组**字符串；约定末位可选 opts 对象承载命名参数
  （实例选单 `key`、分页 `pageSize`、凭据覆盖等）；未知 opts 键忽略。
- 结果走 **JSON bytes**；布尔判定型 op（bind/compare）返回 `true|false` 而非
  信封——「业务上的失败」与「错误」分开：错误一律 future Err。
- op 集合固定可查：未知 op 报错**带 known 列表**：
  `ldap: unknown op '<op>'（known: bind|search|search_paged|whoami|compare）`。
- 错误文案规范：稳定、机器可读的 `<轴>.<op>: <字段> must be <约束>` 形态
  （校验错在插件内抛出前给出，与宿主侧历史文案逐字一致可无缝迁移调用方）。

**性能特征**：通道纯开销基准（`benches/bridge.rs` 的 `bench_ldap_channel`，
mock vtable 立即返回、N=1000/迭代，两次运行）——typed ~1674/~3358 ns/call，
generic ~447/~1305 ns/call，**泛型通道快 2.6~3.7x**。架构原因：typed 宿主通道
是「JS 全局方法 → `op_ldap_call` → **宿主入参白名单校验** → 校验后 Value
**再序列化** → `FfiLdapBackend::call` → vtable → 插件**再解析**」的多层结构；
泛型通道是「`axis()` Proxy → `op_axis_call` → 查表取句柄 → **(op, args) 字符串
直通** vtable → 插件解析一次」——省掉宿主校验层与一次完整 JSON 序列化/解析往返。
注意这是**纯通道开销**：真实后端延迟（ms 级起）主导端到端时延时差距缩小；
typed 通道多出的宿主校验层是安全纵深，迁泛型意味着校验责任转移到插件（§11）。

### 5.1 sheet 轴的可复用骨架：`oj-sheet-framework`

`sheet` 是保留轴名，但自 v0.1.156 起分发走泛型轴（`generic(sheet)`），与 typed `SheetVtable`
槽互斥。上方的「args = 位置参数 JSON 数组」是一般泛型轴的约定；**sheet 例外**：args 是
**单个 JSON 对象字符串**（§3.2 camelCase 业务字段，无帧头），op 名走 `call` 第一参数，
v0.1.157 起绑定层还强制 args 必须是单普通对象（否则 `invalid_request`）。

为免每个 sheet 引擎重复实现门禁/信封/暂存，框架侧提供 rlib crate
`plugins/oj-sheet-framework`（不声明 `oj_plugin_entry!`）：框架持有 `SheetEngine` 注入 trait、
`OPS` 词表门禁、内联限额（256 KiB / open 64 MiB）、§3.4 信封与 inline 字节暂存回收；
下游插件实现引擎并 `register_engine(...)`。

> 框架职责、下游最小骨架、演进边界与跨仓对拍门禁见 [oj-sheet-framework.md](oj-sheet-framework.md)。

## 6. FfiFuture 异步桥（唯一异步路径）

插件内自建 tokio runtime（`#[tokio::main]` 不经用——插件 init 在宿主线程调用）。
推荐形态（见第一方插件 `oj-kv-redis` / `oj-blob-s3`）：

```rust
struct CallState {
    rx: tokio::sync::oneshot::Receiver<Result<Vec<u8>, String>>,
    result: Option<Result<Vec<u8>, String>>,
}
// poll: try_recv → 1 成功 / -1 错误 / 0 未就绪（宿主 yield_now 轮询）
// take: result.take() → RResult<RBytes, RString>
// free: Box::from_raw 释放（幂等，null 安全）
```

`spawn_ffi_future(&state().rt, async { ... })`：异步工作 `spawn` 到插件 runtime，
oneshot 收结果，返回 `FfiFuture`（poll/take/free 已由 ffi 统一实现，照
`plugins/oj-db-mysql` 的 future 助手用法）。同步完成的 mock/纯计算用
`ready_ok(bytes)` / `ready_err(msg)`。

**返回编码约定**：结构化返回值走 JSON 字节（如 `get` → `"value"`/`null`、
`expire` → `true`，`connect` → `{"handle":N}`）；空操作返回空字节。时长跨线
以秒计（Redis EXPIRE 整秒契约）。

## 7. 插件配置：`plugins:` 一段三用 + cfg 三级解析（v0.1.54）

`config.yaml` 的 `plugins:` 段统一为 **map**（旧 list 写法 `plugins: [a, b]` 已废弃，
解析报错 fail-fast）：

```yaml
plugins:
  kv-redis: {}                        # 键 = 要加载的插件名；空对象 = 透传回落轴适配器
  auth:
    jwt_secret: "change-me"           # 非空对象 = 原样透传为该插件 init cfg（跳过回落）
  my-plugin:
    endpoint: "http://127.0.0.1:9200" # schema 归插件所有（init 校验，非法 Err fail-fast）
```

- **键 = 严格清单**：非空 map 只装配列出的插件（沿用清单门禁：缺文件/身份/`@semver`
  pin 不符 fail fast）；**缺省/空 map = 扫描模式**（加载 `plugins_dir` 全部）。
- **值 = cfg 透传**：非空对象原样透传给插件 `init(cfg)`；**空对象 `{}` = 跳过透传，回落
  轴适配器**（第一方插件由宿主把对应 config 段映射成 cfg，如 es→`cfg.es`、auth→
  `cfg.auth`；无适配器的轴回落 `"{}"`）。

**cfg 三级解析**：插件 `init` 收到的 cfg 字符串按序取第一个命中——

1. `plugins:<name>` 非空对象 → 原样透传（如上）；
2. 插件自报 **config key**（入口宏 `config: "key"`）→ 顶层 `<key>` 段的**全量 Value**。
   段是「读」不是「占」——撞宿主已知段名合法；段未配置给 `"{}"`（段可选是既有语义，
   init 须容忍空 cfg 或自行 fail-fast）；
3. 按名遗留臂（es/auth/mail/ldap 等第一方适配器；无适配器 → `"{}"`）。

未被子报 key 或 `plugins:<name>` 非空透传消费的**未知顶层段**，启动打
`[oj-serve] unconsumed config sections: […] (typo? or plugin not loaded)` 诊断
（拼写错误 / 插件没装的早期信号）；`oj info` CLI 与 JS `ojInfo()` 的 `unconsumed`
段可复查。

## 8. 错误与 panic 约定

**双层收敛（红线）**：

- **init panic**：宏内 `catch_unwind` → `RResult::Err("panic in plugin init")` →
  装配期拒绝加载。init 里做 cfg 校验/资源建立，别留半截全局状态。
- **vtable 方法 panic**：宿主对 vtable 方法**没有** catch_unwind——跨界 unwind
  跨 cdylib 边界是 **UB**。每个 vtable 方法必须用 `catch_future` / `catch_value` /
  `catch_void` 收敛：
  ```rust
  extern "C" fn call(op: RString, args: RString) -> FfiFuture {
      oj_plugin_ffi::catch_future(|| dispatch(op, args)) // panic → 立即错误 future
  }
  ```
  panic 由入口宏（init 层）与 `catch_future`（方法层）双层兜底成 Err。

**错误传递约定**：

- 业务错误经 future 的 **Err** 透传（`ready_err(...)` / oneshhot 送 `Err`），JS 侧
  收到 reject（异常）；**不要**用 ok 值编码错误（布尔型业务判定除外，见 §5）。
- 错误文案规范：稳定前缀 `<轴>.<op>:` + 机器可读约束描述 + 已知集合列表
  （`（known: …）`）；校验错在插件内抛出前给出。文案即契约——改文案是
  **用户可见变更**（调用方按文案分支/排查）。
- 错误消息**不得含机密**（cfg 里的凭据、连接串）；插件日志同理（§9）。

**panic=unwind（禁止 abort）**：插件 **必须**保持 `panic=unwind` profile（不得覆盖
为 abort）。运行期异步任务内 panic 会中止该任务（不拖垮宿主；宿主 panic hook 归因，
见 §9）。根 `Cargo.toml` 的 `[profile.release] panic = "unwind"` 已对第一方插件
生效；第三方 crate 不要自行覆盖 profile。

## 9. 调试与诊断

```bash
# 预检：经宿主 PluginLoader（与真实装配同一入口）加载校验，打印 desc + provided axes
cargo xtask plugin <name> --check
```

- **预检覆盖**：ABI 严格相等 / 身份（descriptor.name == 文件名 stem）/ `@semver`
  pin / 轴符号探测（自报清单 + per-axis 回退）。输出 desc 与 provided axes 清单——
  泛型轴不在 9 轴预检渲染表内，看 `oj info` 的 `generic_axes` 行确认注册。
- **插件日志**：经 `HostContext.log(level, msg)` 上送宿主 tracing（level:
  0=trace 1=debug 2=info 3=warn 4=error）——不要在插件内自建 println!/文件日志，
  统一上送才能拿到宿主的分级/归因。
- **panic 归因**：宿主 panic hook（装配首个插件前安装）输出
  `[oj-plugin] panic while loading plugin '<name>' (host fingerprint: …)` 后透传
  原始 panic。
- **符号级调试**：在 `bin/plugins/<triple>/` 旁保留对应构建的符号文件
  （`symbols/` 目录），`lldb`/`gdb` 附加后 `bt` 定位。

运行宿主（dev）验证：`./bin/oj serve -c config.yaml --api-path src`，JS 侧
`plugins()` / `ojInfo()` / `axis("name").op()` 逐层确认。

## 10. 发布与 ABI 约定

- `ABI_VERSION`（u32，**严格相等**）是唯一硬门禁；构建指纹仅诊断，不匹配告警
  不拒绝。ABI 规则表：

| 变更 | 是否 bump ABI |
|------|--------------|
| 新增一条类型化轴（新 `oj_plugin_axis_<name>` 符号 + 新 vtable 类型） | **否**（探测式，缺符号 = 不提供） |
| 新增泛型轴 / 新增 `oj_plugin_axes` 清单 / 新增 `oj_plugin_config_key` | **否**（v0.1.54 起，探测式） |
| 既有轴 vtable 的 `repr(C)` 形状变更（加方法、改签名） | **是** |
| `PluginDescriptor` / `HostContext` / `AxisDecl` 字段变更 | **是** |
| cfg JSON 新增可选键（schema 归插件所有） | **否**（向后兼容演进走 cfg 字段） |

- **升级顺序**：先升插件到新 ABI 并验证，再升宿主（或同版本原子升级）。
  `cargo xtask build` 全量联编产出宿主 + 全部第一方插件；`bin/plugins/` 随宿主
  二进制一并替换。**不 bump ABI ≠ 可以混跑版本**：跨边界线形状（如
  `{"$oj$i64":…}` / `{"$oj$u64":…}`）是源码级共享约定，旧插件不认识新标记会静默
  串化成文本（错值）。
- **per-axis 符号回退与兼容矩阵**：

| 插件 \ 宿主 | ≥ v0.1.54（kind 判别 + 泛型通道） | < v0.1.54（pre-kind，逐轴 dlsym） |
|---|---|---|
| 新插件（`oj_plugin_axes` 双发） | 全能力：自报清单按 kind 路由，泛型轴 `axis()` 可调 | 加载成功（per-axis 符号回退，泛型轴**不可达**——dlsym 表无此名）；`config:` 自报被忽略，cfg 走按名臂；**泛型臂撞保留名 = 误 cast（UB），禁止部署** |
| 旧插件（无清单符号） | 加载成功，回落逐轴 dlsym（deprecated 告警） | 原行为 |

- 插件自描述 `descriptor.desc` 必填；语义化版本进 `semver`，`@semver` pin 在
  严格清单模式下核对。
- **插件须自包含**：插件依赖自己 + 各自后端 SDK（sqlx、rdkafka、object_store、
  redis、reqwest…），可脱离宿主 workspace 单独编译、独立仓库发版。系统级依赖
  （如 rdkafka 的 librdkafka、openssl）要么静态/vendored 链接，要么在插件 README
  **显式声明**运行环境要求（部署侧 glibc 基线见 CI 矩阵）。共享逻辑不抽公共运行时
  ——复制可接受（决策记录：接受复制）。Windows 上 `oj-bus-kafka` 的 cmake 构建
  特例见原踩坑记录（`cargo xtask` 不重建运行中的自身；`/MT` 混链 LNK4098 良性）。

## 11. 迁移指南：类型化轴插件迁泛型轴（oj-ldap 实例）

动机：新轴零宿主改动；通道开销更低（§5）；配置自报。参考实例
`plugins/oj-ldap`（v0.1.54 由 `LdapVtable` 迁 `GenericVtable`）与
`docs/ldap-integration.md` 的双轨记录。

步骤清单：

1. **vtable 换形**：`LdapVtable { call(req_json) }` →
   `GenericVtable { call(op, args) }`；`static` 保形：
   `static VT: GenericVtable = GenericVtable { call };`
2. **dispatch 收编**：op 分派从「宿主校验后的 req JSON」改为「插件自解析
   (op, args)」——args 是位置参数数组，约定末位 opts 对象。op 集与语义**不变**。
3. **入参校验搬家**：宿主 `validate_call` 白名单逐 op 收进插件（纵深防御不丢），
   **错误文案逐字保持**——调用方按文案排查，文案即契约。
4. **`config: "<key>"` 声明**：沿用既有 config 段名（oj-ldap 用 `config: "ldap"`），
   三级解析第 2 级自动生效；init 对 cfg 做键白名单 fail-fast。
5. **宏臂改写**：`ldap => &LDAP_VT` → `generic(ldap) => &LDAP_VT`；若轴名撞
   保留名（oj-ldap 即 `ldap`），**部署宿主必须 ≥ v0.1.54**（旧宿主误 cast，UB）。
6. **desc 注明宿主最低版本**（如
   `"generic axis, requires host >= v0.1.54"`）。
7. **联编验证**：`cargo xtask plugin <name>` + `--check`；宿主侧 `oj info` 的
   `generic_axes` 应列出轴名；JS `axis("<name>").<op>` e2e 过一遍。
8. **双轨语义确认**：迁移后宿主不再装配对应 typed 槽——宿主遗留全局（如
   `ldap.*`）调用报 `not configured`。这是预期行为：调用面整体切到 `axis()`，
   或让部署方继续用旧版 typed 插件（二者择一，勿混）。

验收对照（oj-ldap）：op 集 `bind/search/search_paged/whoami/compare` 不变；
实例选单从 `new LDAP("ad")` 改为 opts `key`；错误文案与旧版逐字一致；配置段
`ldap:` 不变；`plugins()` 清单 desc 带最低版本声明。

## 12. 第一方插件清单（参照模板）

全部第一方插件的版本、配置段、部署与能力文档见 [README.md](README.md)（单一索引）。
可作为各类轴参照的模板：

| 插件 | 轴 | 驱动 | 迁移来源 |
|------|-----|------|---------|
| `oj-es` | es | reqwest | core `bridge/es.rs` |
| `oj-db-mysql` / `oj-db-postgres` | db | sqlx Any 单方言 | core `accessor_sqlx.rs` |
| `oj-blob-s3` | blob | object_store aws | core `bridge/blob.rs` S3Blob |
| `oj-bus-kafka` / `oj-bus-rabbitmq` | bus（+ mq 双轴） | rdkafka / lapin | core `bridge/broker/` |
| `oj-kv-redis` | kv | redis | core `bridge/kv.rs` RedisKV |
| `oj-auth` | auth | jsonwebtoken | core `bridge/auth.rs`（守卫；auth 端点已 JS 化） |
| `oj-mail` | mail | lettre | core `bridge/mail.rs`（v0.1.19 起插件化） |
| `oj-ldap` | ldap（**泛型轴**，v0.1.54 迁移） | ldap3 | 目录查询 + bind 鉴证；参考 §11 |
| `oj-predict` | predict（**收编泛型轴**，v0.1.145） | 内置 mock | 网关三闸 + 引擎契约模板；见 [predict.md](predict.md) |
| `oj-xlsx-sheet`（oj-office 仓） | sheet（**泛型轴**，v0.1.156 起） | xlsx-engine | 框架骨架复用本仓 `oj-sheet-framework`（rlib，非插件），引擎适配留在 oj-office；见 §5.1 |

> 所有第一方插件源码统一位于 `plugins/`；构建产物（cdylib）归置
> `bin/plugins/<triple>/`，由 `.gitignore` 忽略。范式骨架见
> [`tools/plugin-template`](../../../tools/plugin-template/README.md)。
> `oj-sheet-framework` 是 rlib 骨架而非独立插件，不进此表的插件产物路径。

## 13. 系统架构与注册机制（总览）

宿主与插件只经 `oj-plugin-ffi` 契约跨界（§3）；加载期宿主主动 `dlopen` + 符号探测
（§2），运行期调用面分两路：类型化轴走宿主装配的全局对象（`db`/`kv`/`mail`/…），
泛型轴走 `axis("name").op()` Proxy 直通（§5）。插件自描述（`PluginInfo`）在装配期
收集，经公共端点 **`GET {base}/plugins`**（ok 信封）与 JS `plugins()` / `ojInfo()`
同源可查，供运维/监控辨识当前进程装配了什么。

```mermaid
flowchart LR
    subgraph JSR["JS 侧（V8 运行时）"]
        G["内置全局对象<br/>db / kv / mail / ldap…"]
        AX["axis('名字').任意方法()<br/>（自定义轴）"]
        SI["plugins() / ojInfo()<br/>（看看装了啥）"]
    end
    subgraph HOST["Rust 宿主"]
        OPS["桥接命令层<br/>（JS 的调用落到这里）"]
        PL["插件加载器<br/>查版本 → 初始化 → 问提供哪些轴"]
        RG["10 个内置轴槽位 + 自定义轴名册<br/>（查重后锁死）"]
        EP["GET /plugins<br/>（插件清单给运维看）"]
    end
    subgraph LIBS["插件动态库（bin/plugins/平台目录/）"]
        TP["内置轴插件<br/>MySQL / Redis / auth…"]
        GP["自定义轴插件<br/>如 oj-ldap、你新写的轴"]
    end
    FFI["跨界契约（双方共享的规则）<br/>字符串 / 字节 / 异步句柄 / 轴清单"]
    G --> OPS
    AX --> OPS
    OPS --> RG
    SI --> EP
    PL --> RG
    TP -->|启动时被打开| PL
    GP -->|启动时被打开| PL
    TP === FFI
    GP === FFI
    PL === FFI
```

宿主启动装配时序（`oj serve` 视角；`oj info` 走同一装配面的零连接变体）：

```mermaid
sequenceDiagram
    participant CLI as oj 启动
    participant ASM as 装配层
    participant LD as 加载器
    participant SO as 插件库
    participant RG as 注册表
    participant RT as JS 运行时

    CLI->>ASM: 读配置（plugins 段）
    ASM->>ASM: 配置点名了就装点名的；没点名就扫目录全装
    loop 对每个插件
        ASM->>LD: 装载这个插件
        LD->>SO: 打开动态库，问 ABI 版本
        SO-->>LD: 报版本（必须完全一致，否则拒装）
        LD->>SO: 调初始化（把配置交给它）
        SO-->>LD: 报身份（名字 / 版本 / 说明）
        LD->>SO: 问：你提供哪些轴？
        SO-->>LD: 报轴清单（老插件答不上就逐个试符号）
        LD-->>ASM: 登记结果（内置槽 / 自定义轴 / 陌生名告警）
    end
    ASM->>RG: 查重，锁定注册表
    ASM->>RT: 后端连接和插件清单就位，启动 JS 池
    RT-->>CLI: 服务就绪（GET /plugins 可查清单）
```

要点（细则见对应章节）：

- **探测优先级**：自报清单 `oj_plugin_axes` 优先（kind 判别路由）；清单缺失的旧
  插件回落逐轴 `dlsym`（deprecated 告警，免重编兼容）——§2。
- **fail-fast 面**：ABI 严格相等、init Err/panic、同名泛型轴多插件、单槽轴多插件、
  严格清单缺文件/身份/`@semver` pin 不符——装配期一律拒绝启动，不静默降级——§2/§7。
- **配置**：`plugins:` 一段三用 + cfg 三级解析，未被消费的未知顶层段启动打
  `unconsumed config sections` 诊断——§7。
- **版本兼容**：「不 bump ABI」≠「可混跑版本」——跨边界线形状（`{"$oj$i64":…}` 等）
  是源码级共享约定，宿主与插件必须同批重建发布；泛型轴撞 9 保留名须宿主
  ≥ v0.1.54——§10 兼容矩阵。

## 14. 设计决策记录：为什么是 cdylib + C-ABI FFI

现行插件系统经历过一次路线更换（2026-09）：最初完成的是**进程内 `Plugin` trait**
方案（编译期链接，trait + `BridgeBuilder` + db 方言 `DbBackend` 注册表，feature-gate
拆分驱动），其依赖倒置成果（`Arc<dyn Trait>` 后端注入 `Extras`/`StableState`）保留
至今；但该路线随后被 **cdylib + C-ABI FFI**（stabby 契约）整体取代。决策要点：

- **进程内方案的硬上限**：依赖仍编译进核心二进制——feature-gate 只能削减驱动
  种类，做不到「不装 kafka 就没有 rdkafka」的按需装卸；`Plugin` 也无法跨仓库
  独立发版（与宿主同工具链、同 workspace 才能编）。
- **FFI 路线的三个已知风险及其化解**（原方案风险节逐一对应）：
  - `Arc` 跨 `.so` 边界 allocator 不匹配 → drop UB → **stabby 类型全权跨界**
    （`RString`/`RArc`/`RVec` 稳定布局，§3），宿主与插件只共享 `oj-plugin-ffi`；
  - `deno_core::Extension` 非 `repr(C)` 过不了边界 → **插件不碰 Extension**，只导出
    `extern "C"` 符号（入口宏生成，§4）；
  - Rust future（`!Unpin`/编译器私有）不可跨 C-ABI → **`FfiFuture` 手写状态机**
    （state/poll/take/free，§6），异步工作留在插件自建 runtime，宿主只轮询。
- **换来的能力**：后端依赖随插件装卸（扫描/清单装配）、插件崩溃隔离
  （`catch_unwind` 双层收敛成 Err 而非 abort 宿主，§8）、第三方可独立仓库发版
  （模板骨架，§1 路径 B）。
- **付出的约束**：ABI 严格相等门禁 + 线形状同批发布（§10）；vtable 方法 panic 必须
  插件内收敛（§8）；tokio/tracing 等运行时类型绝不过线（§3）；无热插拔——op
  命名空间在 `JsRuntime::new` 时一次固定，插件只能在启动装配期装载（这是 V8
  isolate 的本质约束，两条路线下相同）。

> 原方案全文（进程内 trait 路线的完整设计与分阶段计划，未执行）留存于 git 历史
> （`docs/devkit/plugins/plugin-architecture.md`，已删除）。


## 15. 新增数据库方言：从零接入的 conformance 清单

> 面向第三方插件作者。**能力位闭集**（§3 的 db 轴）决定了能声明什么；本节决定「怎么算接入
> 完成」。除「裸 SQL 能跑」之外的每一条都要有测试，且每能力位**一正一反**。

### 15.1 五步接入

1. **`describe()` 定能力位**——只声明你**真做得到**的：声明即承诺（宿主不会替你兜默认实现）。
2. **错误信封**——插件侧 `Err(RString)` 恒为信封 JSON（§3），每条失败路径都要过映射函数。
3. **值映射**——六类 schema 类型 × 读侧 JSON 契约，见 `docs/devkit/db-guide.md` §10.6。
4. **驱动生命周期**——进程内驱动（cdylib 直接连）或子进程 sidecar（本节 15.4）。
5. **发布形态**——`bin/plugins/<triple>/` 整体拷贝 + 清单锁 + 能力位在启动横幅可见（15.5）。

> **起手用骨架**：[`tools/plugin-template-db`](../../../tools/plugin-template-db/README.md) 是可拷贝的
> db 轴 cdylib 模板——上列五步的代码面已经摆好（`describe()` 能力位自报、信封构造函数、
> 流式三态信封、句柄/事务/游标生命周期），并带 11 个自检用例（对应 15.6）。真实驱动只需替换
> 12 个 `do_*`；能力位与行为由同一组常量驱动，翻一个布尔值两侧同时翻转，不会漂移。

### 15.2 能力位注册表（8 个，一正一反）

| 能力串 | 语义 | 宿主消费点 | 正例（必须做） | 反例（必须拒绝/降级） |
|---|---|---|---|---|
| `placeholder_q` | 原生占位符是 `?` | `placeholder.rs`（不改写） | `select * from t where id = ?` 直接下发 | ——（三选一必选） |
| `placeholder_dollar` | 原生是 `$n` | `placeholder.rs` 把 `?` 依次改写为 `$1..$n` | 带 2 个参数时产出 `$1`/`$2` | 参数量不符 → `count mismatch` 报错，不静默 |
| `placeholder_colon` | 原生是 `:n` | 宿主**不改写**（`:n` 改写归插件内部） | 宿主原样透传 `:1`/`:2` | 插件内部改写失败 → `syntax` 信封 |
| `id_returning` | 插入可 `RETURNING` 取自增 | `query.rs::exec_route` | 单条 insert 拿到 id | 批量插入 → 走「无 id」路径，不假装 |
| `id_two_step` | 需 `LAST_INSERT_ID()` 类二次查询 | 同上 | 取到正确 id | 无自增列时 → `id_none` 语义，无 id |
| `id_none` | 不取自增（客户端生成主键） | 同上 | 返回「无 id」而不报错 | 上层要 id → 由 `db.nextSeq` 或业务生成 |
| `stream` | 实现 `stream_open/next/cancel/close` | `op_db_stream_open` | 分批取行、`done` 收尾 | 未实现却声明 → 四象限矩阵第一格：**如实 unsupported**，不回退 `fetch_all` |
| `cancel` | 语句级真取消（服务端中断） | `stream_cancel` | 慢查询在 ≤5s 内从服务端消失 | 未声明 → 走标准兜底；声明却落默认实现 → unsupported |

> 反例纪律：**未声明**某能力但运行时出现了 → 采纳 + stderr 告警（说明 describe 写漏）；
> **声明了**却返回 unsupported → 如实报错（不改写成「看起来能用」）。

### 15.3 错误映射骨架

`sqlx` 驱动按 `ErrorKind` + SQLSTATE 类别分；非 sqlx 驱动（go-ora / DPI / JDBC）按厂商码查表。
**未知厂商码 → `internal` + `retryable=false` + `data.vendor_code` 原样透传，禁止猜**。

| category | retryable | session_disposition | 判据（示例） |
|---|---|---|---|
| `constraint` | false | keep | 唯一/外键/非空/检查违例（SQLSTATE `23`；mysql 1062；Oracle `ORA-00001`/`ORA-02291`/`ORA-02292`） |
| `syntax` | false | keep | 语法错、对象/列不存在、权限不足（SQLSTATE `42`；Oracle `ORA-00942`/`ORA-00904`） |
| `timeout` | true | keep | 语句/锁等待超时、死锁（SQLSTATE `40`；Oracle `ORA-00060`） |
| `connection` | true | close | 断连、握手失败、TLS 失败（SQLSTATE `08`；Oracle `ORA-03135`/`ORA-12170`） |
| `capacity` | true | keep | 资源不足：连接/表空间/临时段（SQLSTATE `53`） |
| `cancelled` | false | keep | 用户主动取消（SQLSTATE `57`；Oracle `ORA-01013`） |
| `unsupported` | false | keep | 宿主侧门控（能力位缺失），**不由插件产生** |
| `internal` | false | keep | 兜底：未识别厂商码、驱动内部错误 |

**达梦（DM8）已核实的样例码**（来自 dbx `agents/drivers/dameng` 的既有处理，二手证据，M2 真库复核）：
`-5669` 权限不足、`-6118` 元数据 DATETIME 转换失败、`-3325`/`-2207` 元数据不可用——均为
`internal`（目录/工具面问题，不是语句错误，重试无益）。约束/语法/超时类码**必须**在 M2 由真库
用例钉死，不许照抄 Oracle 的编号（DM 与 Oracle 错误号不通用）。

### 15.4 驱动生命周期（子进程 sidecar 形态）

进程内驱动跳过本节。sidecar（如 Oracle 的 go-ora）必须满足五条，缺一条就是运行期事故：

1. **协议纯净**：请求/响应带自增 id，一请求一响应；**stdout 只走协议**，日志全部走 stderr
   （否则一行日志就能撑爆 64KB 管道缓冲，或永久阻塞一个请求）。
2. **读看门狗**：超时（默认小于 `server.timeout`）= kill 进程组 + `category=timeout`、
   `session_disposition=reset`。
3. **父子同命**：进程组 + Linux `prctl(PDEATHSIG)`；插件内异步 reaper 收尸（distroless/PID 1
   形态没有 init 帮你回收僵尸）。
4. **崩溃处置**：该 sidecar 的全部会话 → `connection` / `close`；重启走指数退避 + 连续失败熔断。
5. **两形态验收**：`--daemon`（setsid，物理机）与容器各一条用例：`kill <pid>` 后 sidecar 必须消失。

实物随 `bin/plugins/<triple>/` 以**版本钉死的同级文件**发布（不做嵌入抽取）；`xtask` 需能按
triple 构建它（Go 工具链进构建矩阵是 M2 入口项）。

### 15.5 发布形态与排障入口

- `cargo xtask build` 产出的 `bin/plugins/<triple>/plugins.lock.json` 记录 `{name, abi, fingerprint}`；
  目录里多出的未登记 `.so` 会被**拒载并点名**（增量覆盖残留旧库的典型症状）。
- 启动横幅打印 host ABI 与每插件的 `abi / fp / caps`；`plugins()` 与 `GET {base}/plugins`
  的 `caps` 列同源——**先看这里**确认能力位真的生效了。
- 只换了单个库（`cargo xtask plugin <name>`）而没刷新锁 → 可能撞锁；收尾一律 `cargo xtask build`。

### 15.6 验收清单（可拷贝进 PR）

下表是人工/CI 自查项。骨架侧已有机器可跑的对应物：
`cd tools/plugin-template-db && cargo test --release`（11 用例，逐条映射见该目录 README 的
「自检」表）；把它当作「第 0 版实现」，缺哪条补哪条。

```markdown
- [ ] `describe()` 能力位闭集合法（两组各一项 + 可选 stream/cancel），装配期无告警
- [ ] 占位符：正例（带参改写/透传）+ 参数量不符反例
- [ ] 取 ID：`id_*` 与实际行为一致（含批量/无自增列的反例）
- [ ] `stream`：分批 + done + 中途错误（带内 `{"error":…}`）+ 与 `db.query` 逐值一致
- [ ] `cancel`：真库 ≤5s 服务端查询消失；未声明时走标准兜底
- [ ] 四象限矩阵：声明+unsupported 不回退、未声明+unsupported 回退、未声明+实现 告警采纳、声明+默认实现 unsupported
- [ ] 错误信封：六类各一条真实错误 → category/retryable/disposition/vendor_code 断言
- [ ] 未知厂商码 → internal + vendor_code 原样透传（禁止猜）
- [ ] 值映射：六类 schema 类型建表 + 读回契约（超精度 → 十进制串、ISO 8601、blob 约定）
- [ ] 读侧扩展类型（v0.1.94 口径，可选但**建议**）：`DECIMAL`/`NUMERIC`、`DATE`/`TIME`/
      `DATETIME`/`TIMESTAMP`(±TZ)、`JSON`/`JSONB`、`BIT`、`UUID`、一维数组——每个类型
      **query / stream / tx 三条路径逐值一致**（同一 `row_to_json` 实现是唯一可靠做法；
      分头实现会出现「流式能读、查询报错」）
- [ ] 若走 `sqlx::Any`：确认它**解得出**你要声明的类型（`Any` 只实现 bool/i16/i32/i64/f32/
      f64/String/Vec<u8> 的解码，`NUMERIC`/`JSON`/`UUID`/数组一律取不出）——取不出就把
      池 typed 化（参照 `oj-db-postgres` 的 `Pooled` / `TxInner` 双路枚举），别只修行转换函数
- [ ] 读侧未识别列类型**报错**而非静默 null（点名列名 + 类型 + cast 指引 + 文档锚点）
- [ ] 未知方言六门控点（构造器 / exec_route / 占位符 / listTables / nextSeq / search.*）→ `OJ_DB_UNSUPPORTED`
- [ ] 裸 SQL 四条路径（query/exec/stream/tx）在该方言上全量可用
- [ ] sidecar（若有）：五条生命周期契约 + `kill` 用例（daemon/容器各一）
- [ ] 发布：`cargo xtask build` 后锁与指纹一致，启动横幅 caps 正确
```

### 15.7 事务可能**跨请求**存活（v0.1.95 起的额外契约）

宿主在 v0.1.95 引入 `db.session`（跨请求事务，见 `docs/devkit/db-guide.md` §4.5）：`tx_begin`
返回的事务不再是「请求结束就收尾」的短命对象，而是挂在**进程级注册表**里、按 id 路由的
长事务，寿命由 `db_session.idle_timeout_secs` / `max_lifetime_secs` 约束（默认 300s / 1800s，
上限内可能空转很久）。插件侧因此多五条要求：

1. **`TxSession: Send`**（宿主契约本就如此，`ActiveTx` 用 `tokio::sync::Mutex<Box<dyn TxSession>>`
   装它并挂在 `StableState` 上）。不要把 `!Send` 的句柄（裸 `Rc`、`RefCell`、线程绑定游标）
   塞进事务对象——单请求事务下侥幸不炸，跨请求一定炸。
2. **不得把请求级身份烧进事务对象**：`tx_begin` 时捕获的 tenant / user / module / `ReqState` /
   trace span 在后续请求里全是**错的**（甚至属于别人）。判权一律由宿主在每个 op 重判
   （`db_session.allow` + `db_access` + `require_identity`）；插件只负责「按 SQL 干活」。
   需要审计维度就从宿主传入的参数取，不要自己缓存「谁开的」。
3. **`tx_commit` / `tx_rollback` 可能与 `tx_begin` 不在同一个请求、同一个 isolate、同一个线程**：
   别依赖调用栈连续、别在事务对象上挂 `LocalSet` 任务或「等着被同一请求取走」的 channel。
4. **收尾可能永远不会到来**：超时判定后宿主先 `rollback` 再**丢弃**（判死，连接不归还）；
   进程崩溃则连 rollback 都没有。所以① 连接/事务的 `Drop` 必须安全（断开即可，别留后台任务
   持有它）；② 依赖服务端的事务/空闲超时做最后兜底；③ 别在插件里做「跨语句累积状态」
   假设（如自己维护 SAVEPOINT 栈）——宿主已在会话内**禁止** `BEGIN`/`COMMIT`/`ROLLBACK`/
   `SAVEPOINT`/`RELEASE`/`START`/`SET`/`USE`/`ATTACH`/`DETACH`/`PRAGMA`（MySQL 隐式提交会让
   回滚变假回滚），插件也不要偷偷补发这些语句。
5. **`tx_query`/`tx_exec` 要能被打断**：宿主对绑定会话的语句施加寿命上限（到点即判死事务），
   故单次调用不要做无界重试、不要自行 sleep 退避到超时之后——重试策略留在业务层。

自查补一条（接在 15.6 清单末尾）：

```markdown
- [ ] 事务跨请求：`TxSession: Send`；无请求级身份/`!Send` 句柄被捕获；`Drop` 安全；不自行发事务控制语句
```
