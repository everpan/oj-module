# 上游需求：oj v0.2.x supervisor 空闲自退修复 + `_system/config` 写门禁契约显性化

> 状态：**已落地**（2026-12-14 起草；同日上游 oj **0.2.2**（`aa8485de`，`fix(supervisor): idle-exit
> regression and config write-gate contract`）采纳——需求一全量、需求二之 ②（403 自诊文案）并**加码收紧
> POST 触发进 superadmin 门禁**；§3.3 之 ①（手册契约行）与 ③（ops 铸签）待上游跟进。验收对照见 §4）。
> 本仓关联：`docs/prd/framework-verification-playbook.md` §7.9（配置表线首轮）、§9 三行、
> §11 **U11**（需求一即 U11 的正式化提案）、附录 A 2026-12-14 基线；
> 演练计划 `docs/plans/20261214-1049-config-table-drill.md`。
> 一句话：**oj v0.2.x 的 `oj serve`（supervisor 模式，默认开启）空闲 2 秒就静默退出**——
> 生产长驻站点不可用；配套的写门禁契约（roles 必须在 JWT payload）未写进文档，
> 生态方按「roles 走 DB」的常见口径签发 token 时**恒 403 且无自诊线索**。

## 1. 结论（两条需求）

| # | 诉求 | 性质 | 建议 |
| --- | --- | --- | --- |
| 一 | supervisor 主循环把「通道空闲」当「通道关闭」，空闲 2s 即优雅停机 | **缺陷**（无争议，无条件修） | tick 臂区分 `Empty`（空闲，喂 no-op 继续）与 `Disconnected`（真关闭，才 break） |
| 二 | `_system/config` 写门禁按 **JWT payload 顶层 `roles`** 判 superadmin，属隐性契约 | **契约显性化**（门禁语义保留） | devkit 手册补契约行 + 403 文案带自诊线索；可选加 ops 铸签入口 |

需求二门禁本身**不建议放宽**（回环豁免在远程 DB DSN 场景会引入本地提权面）；
本仓已按「payload roles」契约完成模板侧适配（`session.ts` signAccess 补 roles，
模板 vitest 1354 全绿），生态口径见 §3.3。

## 2. 需求一（U11）：supervisor 空闲 2s 自退

### 2.1 现象（2026-12-14 真机，可逐条复现）

`oj serve`（`-c config.yaml` 或 `-c sqlite://…` 皆然，v0.2.1）打印 `listening` 后数秒静默退出，
exit code **0**，日志无任何停机行。包装脚本实录：

```
OJ_EXITED code=0 at=11:05:52          # 起站后 ~11s，期间仅一次 health 请求
```

三形态实测：my-books 全模块 DSN 模式 / 同工程 YAML 模式 / 三行 manifest 的最小模块 DSN 模式，
存活窗口均在 **2~15 秒**。对照组：`python3 -m http.server` 与 `sleep 300` 同法脱离进程组后
跨调用存活——排除宿主/进程组回收，锁定 oj 自身行为。`nohup` / `--daemon` / setsid 全部无效。

### 2.2 根因（v0.2.1 源码逐行）

`oj/src/supervisor/mod.rs` `pub async fn run()` 主循环（1138 起）：

```rust
let ev = if let Some(queued) = sup.pending_events.pop_front() {
    Some(queued)
} else if tx.is_closed() {
    break;
} else {
    tokio::select! {
        e = rx.recv() => e,
        sig = tokio::signal::ctrl_c() => { … break; }
        _ = sigterm.recv() => { break; }
        // 2s tick 兜底：try_recv 的结果必须回到 ev（吞掉事件 = 事件黑洞）   ← mod.rs:1159
        _ = tokio::time::sleep(Duration::from_secs(2)) => rx.try_recv().ok(),  ← mod.rs:1160
    }
};
…
match ev {
    …
    Some(_) => {}
    None => break,          ← mod.rs:1298
}
```

链条：空闲 >2s → tick 臂胜出 → `rx.try_recv()` 在通道**开着但空**时返回
`Err(TryRecvError::Empty)` → `.ok()` 把它抹成 `None` → 命中 `None => break` →
`shutdown_all` → `Ok(())` → 进程退出 0。**`Empty`（空闲）与 `Disconnected`（真关闭）被混为一谈。**

三个加重因素：

1. **普通 HTTP 请求不产生 SupEvent**。`WorkerToSup` 帧全集（`supervisor/ipc.rs:24`）只有
   Ready/Apply/TasksStopped/QueryMeta/ConfigOp/TasksCall/TasksResp——QueryMeta 现无发送点
   （全仓 grep 仅枚举定义）。空闲站点没有任何事件流。
2. **tick 臂是 2026-12-13 才定型的**（`a0c0d3c4`，SIGTERM 支持重构时搬入现行位置；
   `None => break` 的 match 来自同日 `5fe02189` rolling handoff）——v0.1.x 无此形态，
   属 v0.2.0 新引入回归。
3. **上游 CI 未能暴露**：reload_api e2e 持续驱动配置 CRUD（每个 PUT/DELETE 都是 Apply/ConfigOp
   事件，间隔 <2s），leader-kill e2e 的轮询间隙里也恰有 respawn 事件；一旦事件间隙 >2s 即死，
   表现为「偶发 503/连接拒绝」而非确定性失败。

### 2.3 修复方案（语义先行，形状供参考）

**语义**：`try_recv()` 的 `Empty` = 空闲（tick 的本意只是周期性兜底消费 `pending_exits`），
必须继续循环；只有 `Disconnected` 才等价于既有 `rx.recv() => None` 的关闭语义。
建议形状（利用既有 `Some(_) => {}` 兜底臂，零新增分支逻辑）：

```rust
// 2s tick 兜底：Empty = 空闲（喂 no-op 继续循环，兜底消费 pending_exits）；
// Disconnected 才视为通道关闭。禁止把 Empty 抹成 None——那等于「空闲即停机」。
_ = tokio::time::sleep(Duration::from_secs(2)) => match rx.try_recv() {
    Ok(ev) => Some(ev),
    Err(mpsc::error::TryRecvError::Empty) => Some(SupEvent::Tick),   // 新增 no-op 变体（enum 私有，纯增量）
    Err(mpsc::error::TryRecvError::Disconnected) => None,
},
```

配套一条廉价可观测性（本次排查最大的痛是「静默」）：**任何导致主循环退出的分支都打一行原因**
（ctrl-c / sigterm / channel closed / worker respawn 放弃），让下次回归 3 秒可诊。

### 2.4 验收（BDD）

```gherkin
功能: supervisor 空闲保活
  场景: 起站后静置
    给定 oj serve 起站成功（listening 已打印，YAML 与 DSN 两形态各一）
    当 静置 60 秒不发任何请求
    那么 进程存活且 GET /_system/health 持续 200
  场景: 长空闲后事件流恢复
    当 静置 60 秒后发起一次 PUT ?wait=0 配置写
    那么 返回 202/staged 且服务继续存活
  场景: 通道真正关闭
    当 全部 worker 槽退出且事件通道 Disconnected
    那么 监督者按既有语义优雅退出（行为不回归）
  场景: 停机可观测
    当 主循环因任意分支退出
    那么 stderr/日志有一行含原因的停机输出
```

## 3. 需求二：`_system/config` 写门禁契约显性化

### 3.1 现象

配置表形态下，模板工程（ojm 0.2.201）superadmin **登录签发的 token** 对
`_system/config` 一切写端点（PUT/DELETE/POST 触发/rollback/revert）恒
**403 `role superadmin required`**；同 token 读端点（GET doc / workers 元数据）正常，
业务接口（notification 等）正常。换任何账号同样 403。

### 3.2 双端证据（契约相撞）

- oj 侧门禁（`serve/src/reload.rs:619-623, 628-673`）：`is_superadmin(user)` 读
  **auth 守卫验签产物**的 `roles` 数组；auth 已配时**无回环豁免**（豁免只在 auth 未配分支）。
- auth 守卫（`plugins/oj-auth/src/lib.rs:14, 110, 182`）：verify 返回
  `{"id","roles","claims"}`，`roles` **原样透传 JWT payload 顶层的 `roles`**；
  插件自测 token 全部手工带 `roles`。
- 签发入口（`src/bridge/crypto.rs:92-111`）：`jwt.sign({sub, roles, claims?, ttl_secs?})`
  ——`roles` 本就是**一等参数**，缺省 `[]`。
- ojm 模板旧口径（`auth/_shared/session.ts` 4-5 行注释）：「roles 走登录响应/资料接口，
  不进 claims」→ 签发不传 roles → payload `roles:[]` → 门禁恒拒。

即：oj 的 JWT 契约是「**角色进 payload**」，而模板沿用了一个对业务判权更优
（撤销即时生效）但与宿主门禁相撞的口径。**门禁语义本身合理**（远程 DB DSN 下
回环豁免 = 本地提权面），相撞点在契约未成文。

### 3.3 请上游做三件事（按性价比排序）

1. **devkit 手册补契约行**（`api-manual.md` CRUD 节 + `scenarios.md` 场景 95）：
   「写门禁按 JWT payload 顶层 `roles` 判 superadmin；签发方必须经 `jwt.sign` 的
   `roles` 参数携带角色；roles 不进 payload 的生态签发方将恒 403」。
2. **403 文案带自诊线索**：`role superadmin required` → 追加当前 payload roles 形态
   （如 `role superadmin required (token payload roles=[], expected ["superadmin"] in JWT payload)`
   ）——本次排查若无源码对照，这一句话能省掉整个 oj-bin 对照环节。
3. **可选（可押后）**：ops 铸签入口，如 `oj token sign --roles superadmin --ttl 15m`
   （复用 `jwt.sign` 一等参数；auth 已配站点上给运维一个不改配置、不摘段的合法临时通道，
   替代本轮被迫的 sqlite 离线手术）。安全边界与现有门禁一致：铸出的 token 仍是短时效
   superadmin 凭据，审计面不变。

**本仓已完成的模板侧适配**（随本提案同步交付，供生态参照）：
`signAccess(sub, tenant, roles)` 三参签发（登录/刷新/改密三路径均携带最新 DB 角色），
业务判权仍走 DB 每请求查询（`access.ts`）不变；代价仅为角色撤销生效上限 =
access TTL（模板默认 2h）。守卫用例：`auth-session.spec.ts` B4+UPG（登录 + refresh
双路径断言签发参数）。

### 3.4 验收

```gherkin
功能: 写门禁契约显性化
  场景: 手册可查
    当 开发者查 api-manual CRUD 节或场景 95
    那么 能看到「roles 必须在 JWT payload 顶层」的显式契约与签发示例
  场景: 误签发自诊
    给定 签发方未携带 roles（payload roles=[]）
    当 其 superadmin 账号对 _system/config 发起写
    那么 403 文案指明「payload roles=[]、期望 payload 顶层携带 ["superadmin"]」
  场景: 合规签发放行
    当 payload roles=["superadmin"] 的 token 写配置
    那么 既有语义不变（202/200/generation 递增）
```

## 4. 验收总表（2026-12-14 v0.2.2 真机对照）

| # | 验收项 | 判据 | 结果 |
| --- | --- | --- | --- |
| 一1 | 空闲保活 | YAML/DSN 两形态起站静置 60s 存活、health 200 | ✅ 双形态 70s 逐 10s 采样全活（`idle-probe.txt`） |
| 一2 | 空闲后事件恢复 | 静置 60s 后 PUT `?wait=0` 仍 202/staged | ✅ 202 + rollout_id 实录 |
| 一3 | 关闭语义不回归 | 全槽退出仍优雅退出；现有 reload_api / leader-kill e2e 全绿 | ✅ SIGTERM 优雅排空 + `oj: supervisor exiting: SIGTERM (graceful drain)`；上游 e2e 由上游自证 |
| 一4 | 停机可观测 | 任意退出分支有一行带原因的日志 | ✅ SIGINT/SIGTERM/channel closed/respawn exhausted 四分支全带 |
| 二1 | 手册契约行 | api-manual CRUD 节 + 场景 95 可查到 payload roles 契约 | ⏳ 待上游跟进 |
| 二2 | 403 自诊文案 | roles 缺失时 403 指明 payload 现值与期望 | ✅ `role superadmin required (token payload roles=["viewer"], expected ["superadmin"] in JWT payload; sign via jwt.sign roles)` |
| 二3 | 合规签发放行 | payload `roles:["superadmin"]` 写配置语义不变 | ✅ 登录 token PUT 202 → POST 触发 gen+1 → RELEASE 生效 |
| 二4 | （可选）ops 铸签 | `oj token sign` 产出短时效 superadmin token 可过门禁 | ⏳ 待上游押后（0.2.2 未含） |
| 加分 | 上游加码 | — | ✅ **POST 触发收紧进 superadmin 门禁**（0.2.1 普通用户可触发 superadmin 暂存包的安全缺口一并堵上；viewer 触发 403 实录）——本仓已同步抬 `MIN_OJ_VERSION = 0.2.2`（0.2.1 不回升） |

## 5. 证据附录

- v0.2.2 复验：`/tmp/ojm-cfg-drill/{v022-output.txt,idle-probe.txt,serve.log}`（CRUD 全链 +
  双形态 70s 探活 + SIGTERM 原因行 + viewer 触发 403 自诊文案实录）。
- 演练目录 `/tmp/ojm-cfg-drill`（打包态 0.2.201 + fresh init my-books；`serve.log`、
  `p4-output.txt`（登录 token 403 全录）、`p4c-output.txt`（回环自举 CRUD 全绿））。
- 退出实录：`probe.log` 之 `OJ_EXITED code=0 at=11:05:52`；对照 `sleep 300` /
  `python3 -m http.server` 跨调用存活。
- 源码定位（oj-bin @ v0.2.1，`git describe --tags` = v0.2.1）：
  `oj/src/supervisor/mod.rs:1159-1160`（tick 臂）、`:1297-1298`（`Some(_)=>{}` / `None=>break`）、
  `supervisor/ipc.rs:24-56`（帧全集）、`serve/src/reload.rs:619-673`（is_superadmin/gate）、
  `plugins/oj-auth/src/lib.rs:14,110,182`（verify 透传 payload roles）、
  `src/bridge/crypto.rs:92-111`（sign 一等 roles 参数）。
- 模板适配：`packages/cli/templates/src/app/api/auth/_shared/session.ts`（signAccess 三参）、
  `tests/auth-session.spec.ts` B4+UPG；模板 vitest 1354/1354、typecheck 0 error。
