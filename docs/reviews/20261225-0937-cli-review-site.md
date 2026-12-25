# `packages/cli` 全包评审报告 —— 站点优化专家（site）

- **评审分支**：`chore/cli-project-review`（只读评审，未切分支、未改仓库任何文件、未做任何 git 写操作）
- **依据计划**：`docs/plans/20261225-0937-cli-project-review-plan.md`（遵守 G-1 ~ G-7 准入护栏）
- **范围**：`packages/cli/templates/src/app/api/**`（重点 `_platform` 与 `system`）、`packages/cli/templates/src/oj-market/api/**`、`packages/cli/templates/src/app/web/**` 与 `src/oj-market/web/**` 前端源码、i18n locale JSON、三方言迁移与配置的一致性核对。
- **跳过范围**（按护栏与任务书）：`templates/bin/**`、`node_modules/**`、`dist/**`、所有 `__client/**` 生成物（只读查证，不建议手改）、`openapi.json`（只读查证，不建议手改）、已执行 `migrations/*.sql` 与 `seed*.sql` 的内容修改。
- **路径约定**：下文 `文件:行号` 若无特殊说明，均相对于 `packages/cli/templates/`。所有列出的行号均经 `Read` 逐段或精确检索核实。
- **验证动作**：未跑任何重型构建/全量测试。仅用 `rg`/Python 静态分析 JSON 与迁移集合，用模板内 `i18next@26.4.0` 实测键解析；按许可轻量单跑了 1 个后端测试文件：`cd packages/cli/templates && pnpm exec vitest run --config vitest.config.ts tests/query-utils.spec.ts`（结果 **1 文件通过、10/10 用例通过、94ms**）。

---

## 边界与模块规则前提（A/B 类判断的基础）

1. **跨模块别名门禁（S008）**：`src/app/api/auth/manifest.yaml`、`system/manifest.yaml`、`publish/manifest.yaml` 与 `src/oj-market/api/manifest.yaml` 均已声明 `deps: _platform: ^0.1.0`。因此这些模块内的非入口文件引用 `#/_platform/_shared/...`、`#/_platform/_lifecycle/...` 已有合法 deps 边，不新增模块耦合。
2. **路由入口不可被 import**：`api.ts`、`tree/api.ts`、`picker/api.ts` 等作为 oj 路由入口，模块内其他文件不可 import 它们。故所有共享 helper / schema 工厂均放在**非入口文件**（`_platform/_shared/respond.ts`、`_platform/_shared/base64.ts`、`_platform/_shared/service/domain/org-read.ts`、`_platform/_shared/service/domain/org.ts`、`_platform/_lifecycle/trust.ts`、`src/oj-market/api/cdn/shared.ts`）。
3. **隐式 `default_limit` 红线**：构造器顶层 `select` 不显式 `.limit()` 时会被 `db_query.default_limit`（默认 100）静默截断；`src/app/api/_platform/_shared/service/infra/query.ts:78-94` 已有 `allRows`（按 100/页 `offset` 分批拉全，且取数上限不依赖部署的 `max_limit`）。全仓模块配置 `config.yaml` 未覆盖 `db_query`/`default_limit`。
4. **表租户定性**：
   - `sys_role`（`src/app/api/_platform/schema.yaml:111-113`）、`sys_permission`（124-125）、`sys_role_permission`（132-133）均 `tenant: false`，且列入 `config.yaml:231-233` `tenant.shared_allow`（共享表，构造器不自动注入 `tenant_id`）。
   - `sys_user_role` 带 `tenant_id` 是租户表（`schema.yaml:138-143`），构造器按当前请求租户上下文自动过滤。
5. **响应信封与错误契约**：service/guard 抛 `Object.assign(new Error(msg), { status, ...extra })`，handler 内 `respond(fn)`（`src/app/api/_platform/_shared/service/.../respond` 实际为 `src/app/api/_platform/_shared/respond.ts:16-23`）捕获后经 `failWith(e)` 输出 `json.fail(status, message, extra)`。`.schema` / `.response` 驱动 `openapi.json` 与前端 `__client` zod 契约（`safeParse` 默认剥离未声明键）。

---

# A 类：零行为变更可落地清单（10 条，按性价比排序）

## A-1　收敛 17 处私有 `fail(status, message[, extra])` 抛出助手到 `_shared/respond.ts`

- **原则标签**：DRY / G-1（纯内部等价提取，不碰信封包装）
- **重复点全量列表**（均已 Read 核实）：
  - `_platform`（8 处）：
    - `src/app/api/_platform/_shared/service/domain/roles.ts:31-33`（唯一带第 3 参 `extra` 的版本）
    - `src/app/api/_platform/_shared/service/domain/users.ts:40-42`
    - `src/app/api/_platform/_shared/service/domain/org.ts:57-59`
    - `src/app/api/_platform/_shared/service/domain/org-read.ts:73-75`
    - `src/app/api/_platform/_shared/service/domain/config-audit.ts:30-32`
    - `src/app/api/_platform/_lifecycle/manifest-of-upload.ts:13-15`
    - `src/app/api/_platform/_lifecycle/trust.ts:64-66`（名为 `failStatus`）
    - `src/app/api/_platform/_shared/service/domain/bot.ts:62-64`（导出名为 `botFail`）
  - `auth`（5 处，deps 已有 `_platform`）：
    - `src/app/api/auth/_shared/ldap-login.ts:23-25`
    - `src/app/api/auth/_shared/session.ts:59-61`
    - `src/app/api/auth/_shared/wecom/sync.ts:114-116`
    - `src/app/api/auth/_shared/wecom/store.ts:53-55`
    - `src/app/api/auth/_shared/wecom/replay.ts:36-38`
  - `publish`（1 处，deps 已有 `_platform`）：
    - `src/app/api/publish/api.ts:34-36`
  - `oj-market/api`（3 处，deps 已有 `_platform`）：
    - `src/oj-market/api/api.ts:197-199`
    - `src/oj-market/api/cdn/shared.ts:102-104`（已导出 `fail`，`upload.ts:22`、`cdn/api.ts:35` 已 import 它）
    - `src/oj-market/api/cdn/signed-auth.ts:24-26`
- **重复片段关键内容摘录**：
  ```ts
  function fail(status: number, message: string): never {
      throw Object.assign(new Error(message), { status });
  }
  // roles.ts 唯一多一个可选 extra：
  function fail(status: number, message: string, extra?: Record<string, unknown>): never {
      throw Object.assign(new Error(message), { status }, extra);
  }
  ```
- **最小修法**：
  - 在现有非入口文件 `src/app/api/_platform/_shared/respond.ts` 新增导出（复用同一文件已有的错误信封职责，不新建文件）：
    ```ts
    export function fail(status: number, message: string, extra?: Record<string, unknown>): never {
        throw Object.assign(new Error(message), { status }, extra);
    }
    ```
  - 各文件改为 `import { fail } from ...`（`_platform` 内部用相对路径：domain 目录为 `../../respond`，`_lifecycle` 为 `../_shared/respond`；跨模块用 `#/_platform/_shared/respond`）。
  - 保留旧导出名（防外部引用与 G-3）：
    - `trust.ts` 内部原 `failStatus(...)` 调用处统一替换或 `import { fail as failStatus }`；若 `failStatus` 被外部 import（rg 未见外部调用，保险起见）保留 `export { fail as failStatus }`。
    - `bot.ts` 需要让本文件内大量 `botFail(...)` 调用点保持不变，正确写法是 `import { fail as botFail } from "../../respond"; export { botFail };`（注意：只写 `export { fail as botFail } from ...` 不会在本文件产生局部绑定，会让 `bot.ts` 内部调用 ReferenceError——这是本项唯一易踩的 ESM 语法坑）。
    - `cdn/shared.ts` 同理 `import { fail } from "#/_platform/_shared/respond"; export { fail };`，原 `upload.ts`、`cdn/api.ts` 的 import 行完全不用动；`api.ts` 与 `signed-auth.ts` 改为直接 import 共享 `fail`。
- **零行为变更论证**：
  - **对象属性与键插入顺序**：`Object.assign(new Error(message), { status }, extra)` 先建 `Error`（自带非枚举 `stack`/`message`），再插入可枚举自有键 `status`，最后按 `extra` 自身键序追加。`extra === undefined` 时 `Object.assign` 按 ECMAScript 规范忽略 undefined 源，结果与两参版本 `Object.assign(err, { status })` 的键集合、键顺序、描述符**逐字节相同**。
  - **参数顺序与 undefined/null**：入参透传不改写、不 trim、不默认兜底；`roles.ts` 现有的 `fail(409, msg, { holders: n })` 走同一函数签名，传实参不变。
  - **异常路径 / HTTP 状态 / 错误码**：抛出的仍是普通 `Error` 实例（非子类），`.status`、`.message` 以及 `extra` 展开字段完全一致；下游 `failWith`（`respond.ts:7-14` 剥离 `status`/`message` 后剩余 enumerable keys 作为 `data`）拿到的对象不变。唯一可观察差异是 Error `stack` 字符串里的 `throw` 帧位置落到共享 helper 定义处——属于内部堆栈位置变化，不改变 `failWith`/`explainError` 的输出（`explainError` 只看 `status/msg/data`，见 `src/app/web/system/pages/errors.ts:27-50`）。
  - **不涉及 SQL / 方言 / 分页 / 行序**。
- **现有测试覆盖与建议表征测试**：
  - 现有覆盖：`tests/rbac-roles.spec.ts`（含 `holders` extra）、`tests/rbac-users.spec.ts`、`tests/org-departments.spec.ts`、`tests/org-read.spec.ts`、`tests/config-audit.spec.ts`、`tests/auth-session.spec.ts`、`tests/auth-ldap.spec.ts`、`tests/wecom-sync.spec.ts`、`tests/publish-credential.spec.ts`、`tests/lifecycle/trust.spec.ts` 等直接断言 4xx 状态码与 message/extra。
  - 建议补一个 10 行表征用例（可挂 `tests/query-utils.spec.ts` 或新建小 spec）：断言 `fail(409, "m", { holders: 2 })` 抛出的 `e` 满足 `e instanceof Error`、`e.message === "m"`、`(e as any).status === 409`、`(e as any).holders === 2`，且 `Object.keys(e)` 精确等于 `["status", "holders"]`；两参调用 `Object.keys(e)` 为 `["status"]`。再跑一次 `tests/lifecycle/backfill.spec.ts` 确认 market 上传链路无回归。
- **风险与收益**：
  - 风险：极低（仅 ESM re-export 局部绑定写法需注意；无循环依赖，因为 `respond.ts` 不反向 import 任何 domain/service 文件——落地前先确认 `respond.ts` 顶部现有 import 不依赖上述业务文件即可，当前其只依赖 oj 全局信封）。
  - 收益：删除约 15 份重复函数体（净减约 35~45 行），统一错误构造入口，后续若需给 `fail` 加类型标注只改一处。

---

## A-2　收敛 `oj-market/api` 的 `execOf` / `sha256Of` / Ed25519 验签闭包到 `cdn/shared.ts`

- **原则标签**：DRY / G-1
- **重复点全量列表**：
  - `execOf`（4 处逐字同构）：
    - `src/oj-market/api/api.ts:245-248`
    - `src/oj-market/api/upload.ts:50-53`
    - `src/oj-market/api/cdn/api.ts:79-82`
    - `src/oj-market/api/backfill.ts:70-73`
  - `sha256Of`（4 处逐字同构）：
    - `src/oj-market/api/api.ts:267-270`
    - `src/oj-market/api/upload.ts:55-58`
    - `src/oj-market/api/cdn/api.ts:84-87`
    - `src/oj-market/api/backfill.ts:60-63`
  - `verifyEd25519` 惰性回落闭包（2 处逐字同构）：
    - `src/oj-market/api/backfill.ts:65-68`（私有函数名 `verifyOf`）
    - `src/oj-market/api/cdn/signed-auth.ts:65-68`（私有函数名 `verifyEd25519Of`）
- **重复片段关键内容摘录**（均已逐字核对：四份 `sha256Of`/`execOf` 除形参 env 类型名外函数体逐字相同）：
  ```ts
  // upload.ts:50-53（其余三处仅 env 类型名不同：MarketEnv / CdnUploadEnv / BackfillEnv）
  function execOf(env: OfflineUploadEnv): ExecFace {
      const g = globalThis as { exec?: { run: ExecFace["run"] } };
      return env.exec ?? { run: (argv, opts) => g.exec!.run(argv, opts) };
  }
  // upload.ts:55-58
  function sha256Of(env: OfflineUploadEnv): (data: Uint8Array) => string {
      const g = globalThis as { crypto?: { sha256Hex?: (data: Uint8Array) => string } };
      return env.sha256Hex ?? ((data: Uint8Array) => g.crypto!.sha256Hex!(data));
  }
  // signed-auth.ts:65-68
  function verifyEd25519Of(env: { verifyEd25519?: SignedAuthEnv["verifyEd25519"] }): (publicKey: string, msg: string, sigBase64: string) => boolean {
      const g = globalThis as { crypto?: { verifyEd25519?: (pk: string, msg: string, sig: string) => boolean } };
      return env.verifyEd25519 ?? ((pk, msg, sig) => g.crypto!.verifyEd25519!(pk, msg, sig));
  }
  ```
  注：`ExecFace` 是带 `.run(argv, opts)` 方法的对象接口（`src/app/api/_platform/_lifecycle/` 导出类型），回落返回的是 `{ run: (argv, opts) => g.exec!.run(argv, opts) }` 对象而非裸函数。
- **最小修法**：
  - 在 `src/oj-market/api/cdn/shared.ts`（文件头 1-6 行注释已明确其为 `api.ts`、`cdn/api.ts`、`backfill.ts` 共用的**非入口共享件**）导出 `execOf`、`sha256Of`、`verifyEd25519Of` 三个函数。
  - 签名用最小结构入参而非某个具体 env 类型，使四种 env 接口都能直接传入且**不修改原接口定义/导出名**：
    - `execOf(env: { exec?: ExecFace })`（返回类型 `ExecFace`，与四份原函数一致）
    - `sha256Of(env: { sha256Hex?: (data: Uint8Array) => string })`（入参与返回签名 `(data: Uint8Array) => string` 与原函数一致）
    - `verifyEd25519Of(env: { verifyEd25519?: (pk: string, msg: string, sig: string) => boolean })`
  - `backfill.ts` 内 `verifyOf` 用 import 别名兼容：`import { verifyEd25519Of as verifyOf } from "./cdn/shared";`（保留本文件调用点不变；若 `verifyOf` 在本文件还被内部引用其类型标注，一并由函数签名推导）。其余文件删私有函数改 import，调用点实参不变。
- **零行为变更论证**：
  - **惰性闭包时机完全保留**：核心风险点是不能图省事写成「工厂内立刻 `const c = g.crypto!.sha256Hex; return env.sha256Hex ?? c;`」——原实现只在 `env.sha256Hex` 缺省时返回一个**被调用时才去读 `g.crypto!.sha256Hex!`** 的箭头函数；若测试在工厂调用后才给 `globalThis.crypto` 打桩，提前取值会改变行为。`execOf` 同理在 `.run(argv, opts)` 被调用时才读 `g.exec!.run` 并以 `g.exec` 为接收者调用。本方案 helper 函数体逐字复制原函数体，闭包延迟求值与 `this` 绑定完全不变。
  - **参数顺序**：`exec.run` 保持原 `(argv, opts)` 参数顺序；`sha256Hex` 单参 `data`；`verifyEd25519` 保持 `(pk, msg, sig)` 顺序。
  - **异常路径**：不新增 try/catch，底层 `crypto`/`exec` 缺失时的 TypeError 抛出行为与原来一致（不吞错、不改 500/400 映射）。
  - **undefined/null 处理**：`??` 仅在左值为 `null`/`undefined` 时回落，与原来完全一致；`env.exec` / `env.sha256Hex` / `env.verifyEd25519` 传入值非空时原样返回（引用相等性 `===` 也不变，调用方自定义 `this` 不会因为我们解构调用而改变）。
- **现有测试覆盖与建议表征测试**：
  - 现有覆盖：`tests/lifecycle/backfill.spec.ts`、`tests/lifecycle/cdn-upload.spec.ts`、`tests/lifecycle/market-api.spec.ts`、`tests/lifecycle/upload-package.spec.ts` 均通过注入 `exec`/`sha256Hex`/`verifyEd25519` 假面走这些分支，也有走 `globalThis.crypto` 缺省面的用例。
  - 建议补 1 个小用例覆盖「先构造 `execOf({})` 闭包、后设置 `globalThis.crypto` 桩」仍能调用到新桩（钉死惰性回落语义不被后续优化破坏）。
- **风险与收益**：
  - 风险：低。注意 TS 类型方差——若各 `ExecFace` 参数类型略有差异，统一 helper 的入参/返回函数类型时以原 `upload.ts` 版定义为准（四份 rg/Read 比对逻辑相同），若类型不兼容用最小结构类型承接而非 `as any` 强转扩散。
  - 收益：消除 10 处重复闭包工厂，且全部局限在 `oj-market` 模块内部，零跨模块耦合。

---

## A-3　收敛 `readFileOrNull` / `healIfMissing` / `nowOf` 到 `cdn/shared.ts`

- **原则标签**：DRY / Ponytail（只合并逐字副本，不强并签名不同的 `backfill` 版本）
- **重复点全量列表**：
  - `readFileOrNull`（2 处逐字相同）：
    - `src/oj-market/api/upload.ts:64-71`
    - `src/oj-market/api/cdn/api.ts:102-109`
  - `healIfMissing`（2 处逐字相同）：
    - `src/oj-market/api/upload.ts:74-77`
    - `src/oj-market/api/cdn/api.ts:112-115`
  - `nowOf`（2 处逐字相同）：
    - `src/oj-market/api/upload.ts:60-62`
    - `src/oj-market/api/cdn/api.ts:89-91`
- **重复片段关键内容摘录**：
  ```ts
  async function readFileOrNull(path: string): Promise<Uint8Array | null> {
      try { return await fsFace().readFile(path); }
      catch { return null; }
  }
  async function healIfMissing(path: string, bytes: Uint8Array): Promise<void> {
      if (await readFileOrNull(path) === null)
          await atomicWriteBytes(path, bytes);
  }
  function nowOf(env: OfflineUploadEnv): number { // cdn/api.ts 版形参为 CdnUploadEnv，函数体相同
      return env.now?.() ?? Math.floor(Date.now() / 1000);
  }
  ```
- **最小修法**：
  - 在 `src/oj-market/api/cdn/shared.ts` 顶部复用现成 import 来源 `import { atomicWriteBytes, fsFace } from "#/_platform/_lifecycle/atomic";`（与 `cdn/api.ts:29`、`upload.ts:16` 完全同一模块来源），导出 `readFileOrNull(path: string)`、`healIfMissing(path, bytes)`、`nowOf(env)`（`nowOf` 入参用结构类型 `{ now?: () => number }`）。
  - `upload.ts` 与 `cdn/api.ts` 删除私有副本、改为从 `./cdn/shared`（`cdn/api.ts` 写 `./shared`）import。
  - **不碰** `src/oj-market/api/backfill.ts:75-82` 的 `readFileOrNull(f: FsFace, path: string)`：它读的是调用方注入的文件面 `f` 而非全局 `fsFace()`，用于测试隔离/依赖注入。硬合并会改变 `f` 缺省或 mock 文件系统下的行为，此处保持原样（见 C-13 说明）。
- **零行为变更论证**：
  - `readFileOrNull`：`fsFace()` 在函数体内每次调用时求值（与 `backfill` 注入 `f` 不同，这两处就是全局 `fsFace()`）；`try { await fsFace().readFile(path) } catch { return null }` 捕获一切 reject 并返回 `null` 的行为逐字一致，异常类型不改变返回值。
  - `healIfMissing`：先 `await readFileOrNull(path)`，严格 `=== null` 才调用 `atomicWriteBytes(path, bytes)`；若文件存在但字节为空 `Uint8Array(0)` 不触发重写（保留「存在即不动」语义）；两次 await 的先后顺序不变，无并发化改造（符合 G-4）。
  - `nowOf`：原式为 `env.now?.() ?? Math.floor(Date.now() / 1000)`——可选调用 `env.now?.()` 保持 `env` 接收者绑定且在 `env.now` 为 `undefined` 时返回 `undefined` 走 `??` 回落；helper 入参写结构类型 `{ now?: () => number }`（兼容 `OfflineUploadEnv` 与 `CdnUploadEnv`，无需 import 两个接口），函数体逐字不变。
- **现有测试覆盖与建议表征测试**：
  - 现有覆盖：`tests/lifecycle/upload-package.spec.ts`、`tests/lifecycle/cdn-upload.spec.ts` 已覆盖「首次落盘」「二次上传已存在文件不自愈覆盖」与 `now` 注入/缺省分支。
  - 建议补 1 个表征断言：`healIfMissing` 在已存在**空文件**（0 字节）时不调用写入（防有人把 `=== null` 误简化成 `!content` 或改 `readFileOrNull` 空数组语义）。
- **风险与收益**：
  - 风险：极低（同模块内 import 非入口文件，符合 S 规则；无循环依赖，`cdn/shared.ts` 不 import `api.ts`/`upload.ts`/`cdn/api.ts`）。
  - 收益：3 组函数去重，且顺带把「不存在才写」的幂等自愈口径单点化。

---

## A-4　收敛 `uploadBytes` 及 `index` 文件字节双路径读取到 `cdn/shared.ts`

- **原则标签**：DRY / G-1 / G-4（严格保持顺序 await，不改并发读取）
- **重复点全量列表**：
  - `uploadBytes`（2 处逐字相同）：
    - `src/oj-market/api/api.ts:515-521`
    - `src/oj-market/api/cdn/api.ts:94-100`
  - 同模式单文件双路径读取（`meta.key ? await blob.get(meta.key) : await h.file!(i)`）：
    - `src/oj-market/api/upload.ts:92-102`（`uploadPairBytes` 内 96-100 行先后读 0、1）
    - `src/oj-market/api/api.ts:529-535`（`uploadSig` 内 533-534 行读 `files[1]`）
- **重复片段关键内容摘录**：
  ```ts
  async function uploadBytes(): Promise<Uint8Array | null> {
      const h = http as { files?: Array<{ key?: string }>, file?: (i: number) => Promise<Uint8Array> };
      if (!Array.isArray(h.files) || h.files.length === 0)
          return null;
      const meta = h.files[0]!;
      return meta.key ? await blob.get(meta.key) : await h.file!(0);
  }
  ```
  注意三处函数名相似但守卫条件不同：`uploadBytes` 判 `length === 0` 取 `0`；`uploadPairBytes` 判 `length < 2` 连读 `0`、`1`；`uploadSig` 判 `length < 2` 只读 `1`。
- **最小修法**：
  - 在 `cdn/shared.ts` 导出参数化索引的单文件读取：
    ```ts
    export async function uploadFileBytesAt(index: number): Promise<Uint8Array | null> {
        const h = http as { files?: Array<{ key?: string }>, file?: (i: number) => Promise<Uint8Array> };
        if (!Array.isArray(h.files) || h.files.length <= index)
            return null;
        const meta = h.files[index]!;
        return meta.key ? await blob.get(meta.key) : await h.file!(index);
    }
    ```
  - 调用点改法（保留各调用点原有 `<2` 外层守卫不动）：
    - 两处 `uploadBytes()` 函数体改为 `return uploadFileBytesAt(0);`（保留原私有函数名与签名，调用处零改动）。
    - `upload.ts` 的 `uploadPairBytes` 保留 `if (!Array.isArray(h.files) || h.files.length < 2) return null;`，随后**分两句顺序执行** `const tgz = (await uploadFileBytesAt(0))!;` 和 `const sig = (await uploadFileBytesAt(1))!;`，最后 `return { tgz, sig };`。
    - `api.ts` 的 `uploadSig` 保留第 531-532 行 `<2` 守卫，第 533-534 行替换为 `const bytes = (await uploadFileBytesAt(1))!;`。
- **零行为变更论证**：
  - **守卫等价**：对非负整数 `length`，`Array.isArray(h.files)` 成立时 `h.files.length <= 0` 与 `h.files.length === 0` 完全等价；`uploadPairBytes`/`uploadSig` 的外层 `<2` 守卫在调用 helper 前已 return，因此 helper 内的 `<= index` 检查不会提前截获任何原本会进入读取的输入。
  - **缺文件时零副作用**：`h.files` 非数组或长度不足时，在触碰 `blob.get` 与 `h.file` 之前就返回，与原实现一致。
  - **读取顺序与并发度（G-4）**：`uploadPairBytes` 原对象字面量 `{ tgz: await ..., sig: await ... }` 是**串行**求值（`tgz` await 完成后才发起 `sig`）；改成两个顺序 `await` 语句同样严格串行，`blob.get`/`h.file` 的调用顺序与次数完全一致，不引入 `Promise.all`。
  - **`key` 分支与参数顺序**：`meta.key` 真值判断（空字符串 key 走 `h.file!(index)`）及 `blob.get(meta.key)` / `h.file!(index)` 参数顺序完全不变；`blob`/`http` 为同一 isolate 全局。
- **现有测试覆盖与建议表征测试**：
  - 现有覆盖：`tests/lifecycle/upload-package.spec.ts`、`tests/lifecycle/cdn-upload.spec.ts` 覆盖 `blob` 与 `h.file` 两条读取路径以及缺侧车 `.sig` 时 `sig_missing` 流程。
  - 建议补一个 spy 顺序断言：`uploadPairBytes` 缺第 2 个文件（`files.length === 1`）时 `blob.get`/`file` **零调用**；正常双文件时调用次序严格为 `[["get/file", 0], ["get/file", 1]]`。
- **风险与收益**：
  - 风险：低（只改私有函数内部委托，导出面不变；`cdn/shared.ts` 使用 `http`/`blob` 全局与 `api.ts`/`upload.ts` 同一运行环境）。
  - 收益：上传字节双路径口径单点化，消除 4 处重复 `http as { files... }` 类型断言。

---

## A-5　`bytesToBase64` / `bytesToB64` 收敛复用 `_platform/_shared/base64.ts`

- **原则标签**：DRY / G-1（顺带消除对 `btoa` 全局的依赖）
- **重复点全量列表**：
  - 已有唯一标准实现：`src/app/api/_platform/_shared/base64.ts:3-18`（纯查表实现，文件注释明确「服务端 isolate 无 Buffer/btoa 全局」）。
  - 副本 1：`src/app/api/_platform/_lifecycle/sha384.ts:176-182`（导出 `bytesToBase64`，内部 `btoa` + 逐字节 `String.fromCharCode` 拼串；被同文件 `sha384B64` 在 `191` 行调用，也被外部引用——如 `src/app/api/_platform/solutions/api.ts:12` 等 import `sha384B64`）。
  - 副本 2：`src/app/api/auth/_shared/wecom/crypt.ts:279-284`（导出 `bytesToB64`，实现与 `sha384.ts:176-182` 逐字相同，仅形参名 `b`）。
- **重复片段关键内容摘录**：
  ```ts
  let bin = "";
  for (const x of b) // sha384 版形参为 bytes
      bin += String.fromCharCode(x);
  return btoa(bin);
  ```
- **最小修法**：
  - `sha384.ts` 保留 `export function bytesToBase64(bytes: Uint8Array): string` 导出签名不变，函数体改为 `return base64Encode(bytes);`（文件顶部 `import { bytesToBase64 as base64Encode } from "../_shared/base64";`）。
  - `crypt.ts` 保留 `export function bytesToB64(b: Uint8Array): string` 导出名与签名不变，函数体改为 `return bytesToBase64(b);`（顶部 `import { bytesToBase64 } from "#/_platform/_shared/base64";`——`auth` 的 `manifest.yaml` 已声明 `_platform` deps，合规）。
- **零行为变更论证**：
  - **输出逐字节一致**：两者 alphabet 均为标准 Base64 `A-Z a-z 0-9 + /`，尾部 `=` 填充规则一致（`base64.ts:4-15` 对 `i+1`、`i+2` 越界补 `=` 的分支覆盖 0/1/2 余数三种长度，经数学核对与 RFC 4648 完全等价）。入参类型为 `Uint8Array`，元素恒在 `0..255`，不存在 `btoa` 因码点 >255 抛 `InvalidCharacterError` 的情形（那只在普通字符码点超 Latin1 时发生）。
  - **空数组**：`new Uint8Array(0)` 原实现循环 0 次 `btoa("")` 得 `""`；查表实现循环 0 次得 `""`，一致。
  - **异常路径**：纯查表实现不抛异常，且**不再依赖 isolate 是否注入 `btoa`**——比原实现更稳（若 isolate 有 `btoa` 则行为等价，若没有则原实现必崩而现实现正常，属于消除潜在环境差异而非改变正常行为）。性能从 O(n²) 字符串拼接变为 O(n) 拼接，输出不变（符合 G-4 等价性能优化）。
  - **导出名与外部调用**：`bytesToBase64`（`sha384.ts`）与 `bytesToB64`（`crypt.ts`）两个导出名全部保留，任何外部 import 不受影响。
- **现有测试覆盖与建议表征测试**：
  - 现有覆盖：`tests/lifecycle/sha384.spec.ts`（覆盖 `sha384B64` 与已知向量）、`tests/wecom-crypt.spec.ts`（企微加解密往返依赖 `bytesToB64` 编码密钥/密文）。
  - 建议补一组边界向量断言：长度分别为 `0, 1, 2, 3, 4, 55, 56` 的固定 `Uint8Array` 结果与 `Buffer.from(bytes).toString("base64")` 完全一致（覆盖所有 padding 余数与分块进位边界）。
- **风险与收益**：
  - 风险：极低。
  - 收益：统一 base64 编码真源，消除 isolate `btoa` 可用性隐患，去掉 O(n²) 字符串拼接。

---

## A-6　收敛 `_platform/org` 下 3 份 `DEPT_ITEM` 与 2 份成员项 response schema 到 `org-read.ts`

- **原则标签**：DRY / G-1（不动 `openapi.json` 与 `__client`，契约产物必须 0 diff）
- **重复点全量列表**：
  - `DEPT_ITEM` 三处逐字相同：
    - `src/app/api/_platform/org/tree/api.ts:10-21`
    - `src/app/api/_platform/org/departments/api.ts:7-18`
    - `src/app/api/_platform/org/picker/api.ts:6-17`
  - 成员项 schema 两处对象结构完全相同（仅 `members` 多一行源码注释）：
    - `src/app/api/_platform/org/members/api.ts:8-20`（常量名 `MEMBER_ITEM`；第 16 行多一行注释 `// 根在前的部门名路径...`）
    - `src/app/api/_platform/org/picker/api.ts:19-30`（常量名 `USER_ITEM`；无该行注释）
- **重复片段关键内容摘录**：
  ```ts
  const DEPT_ITEM = {
      type: "object",
      required: ["id", "parentId", "name", "orderNo", "memberCount"],
      properties: {
          id: { type: "number" },
          parentId: { type: ["number", "null"] },
          name: { type: ["string", "null"] },
          nameEn: { type: ["string", "null"] },
          orderNo: { type: "number" },
          memberCount: { type: "number" },
      },
  } as const;
  ```
  成员项：`required: ["userId", "username", "deptId", "deptPath", "isMain"]`，`properties` 键序为 `userId, username, displayName, deptId, deptPath, isMain`，`displayName` 与 `deptId` 等类型声明两处一致。
- **最小修法**：
  - 在已非入口、且已被这 4 个 handler import 的 `src/app/api/_platform/_shared/service/domain/org-read.ts` 中导出**工厂函数**（而非共享对象引用）：
    - `export function deptItemSchema() { return { ... } as const; }`
    - `export function memberItemSchema() { return { ... } as const; }`（保留 `deptPath` 上方注释）
  - 各 handler 删除本地常量，改为在 `.response` 引用处直接调 `deptItemSchema()` / `memberItemSchema()`（或保留本地 `const DEPT_ITEM = deptItemSchema();` 一行别名使 `.response` 行不动）。用工厂函数而非导出共享常量对象，可彻底规避构建期/OpenAPI 扫描器若原地修改 schema 对象导致的跨路由串扰。
- **零行为变更论证**：
  - **JSON 结构逐键一致**：`required` 数组元素与顺序、`properties` 键插入顺序、每个字段的 `type`（含 `["number","null"]` 数组顺序）与原字面量完全一致；注释不参与运行时对象序列化。
  - **OpenAPI / `__client` 产出**：`.response` 生成的 JSON Schema 与原来深度相等，`openapi.json` 与 `src/app/web/system/__client`（或 `_platform` 对应生成目录）**零 diff**，不触碰 G-7 保护文件。
  - **运行时响应**：这些 `get` 只把 `DEPT_ITEM` 挂在 `.response` 元数据上，不参与 handler 内数据转换逻辑；分页/行序/SQL 完全不变。
- **现有测试覆盖与建议表征测试**：
  - 现有覆盖：`tests/org-read.spec.ts` 覆盖四个读接口的业务载荷；仓内契约测试与模板 schema 检查（`packages/cli/src/__tests__/templates-schema-columns.test.ts`、`templates-migration-schema-parity.test.ts`）可从既有门禁兜底。
  - 建议补一个直接断言：对上述 4 个模块 `await import(...)` 后比较其默认导出 handler 的 `.response` JSON 快照（或序列化字符串与改动前基线完全一致）。落地后通过仓库既有契约再生成检查确认 `openapi.json` 无 diff（实现期再跑，本轮只读不跑构建）。
- **风险与收益**：
  - 风险：极低（工厂返回新对象，连共享引用风险都没有；`org-read.ts` 不 import 路由入口，无循环依赖）。
  - 收益：消除 5 份约 80 行重复 schema 字面量，未来部门项加字段只改一处且不会漏改 picker/tree 中某一个（当前 `nameEn` 在 `required` 之外这种细节靠人工同步极易漂移）。

---

## A-7　收敛 32 字节公钥 hex 转换与 `PUBLIC_KEY_HEX` 正则到 `_lifecycle/trust.ts`

- **原则标签**：DRY / G-1（外层 try/catch 与 sha256 指纹差异完整保留）
- **重复点全量列表**：
  - 32 字节 hex 解码循环（3 处）：
    - `src/app/api/_platform/_lifecycle/trust.ts:46-57`（私有 `fingerprintOf` 内嵌于 49-51 行）
    - `src/app/api/_platform/_lifecycle/steps/verify.ts:77-87`（`fingerprintOf` 内嵌于 79-81 行）
    - `src/oj-market/api/cdn/shared.ts:116-121`（私有 `hexToBytes32`，被 111-113 行 `fingerprintOf` 调用）
  - `PUBLIC_KEY_HEX` 正则常量（2 处逐字相同，均未导出）：
    - `src/app/api/_platform/_lifecycle/trust.ts:40`（`const PUBLIC_KEY_HEX = /^[0-9a-f]{64}$/;`，在 `trust.ts:132` 使用）
    - `src/oj-market/api/cdn/shared.ts:42`（在 `shared.ts:75` 使用）
- **重复片段关键内容摘录**：
  ```ts
  const raw = new Uint8Array(32);
  for (let i = 0; i < 32; i++)
      raw[i] = Number.parseInt(publicKeyHex.slice(i * 2, i * 2 + 2), 16);
  ```
  （三处外层不同：`trust.ts` 在 `try` 内解码后用 `crypto?.sha256Hex?.(raw) ?? null` 并 catch 返回 `null`；`steps/verify.ts` 在 `try` 内用注入的 `shaFace(raw)` 并 catch 返回 `null`；`cdn/shared.ts` 的 `hexToBytes32` 不包 try/catch、解码后直接返回 `Uint8Array`。）
- **最小修法**：
  - 在 `_platform` 非入口文件 `src/app/api/_platform/_lifecycle/trust.ts` 导出：
    - `export const PUBLIC_KEY_HEX_RE = /^[0-9a-f]{64}$/;`（或直接导出原名 `PUBLIC_KEY_HEX` 并内部引用同步替换）
    - `export function publicKeyBytes32(hex: string): Uint8Array`：函数体只含上面那 3 行 `raw` 解码 + `return raw;`。
  - `trust.ts` 内部把 `trust.ts:40` 改为引用导出常量（或保留原名直接加 `export`），`trust.ts:49-51` 替换为 `const raw = publicKeyBytes32(publicKeyHex);`。
  - `src/app/api/_platform/_lifecycle/steps/verify.ts` 用相对路径 `../trust` import（同模块 `_platform` 内文件引用，无 S008 问题；先确认 `trust.ts` 不反向 import `steps/verify.ts`，避免循环依赖——若存在静态环风险，则把 `publicKeyBytes32` 放到已被三者引用的 `src/app/api/_platform/_shared/base64.ts` 旁边不合适，可放到 `_shared/` 下现有 hex/字节工具文件或确认无环后放 `trust.ts`）。
  - `src/oj-market/api/cdn/shared.ts`（`oj-market` 已依赖 `_platform` 且已 import `trust.ts` 的 `isValidKeyId`，见 `shared.ts:8`）import `{ publicKeyBytes32, PUBLIC_KEY_HEX_RE }`：删除 `hexToBytes32` 改由 `fingerprintOf` 直接调 `publicKeyBytes32`，并把 75 行 `PUBLIC_KEY_HEX.test(...)` 改用共享常量。
- **零行为变更论证**：
  - **非 64 位 hex 或非 hex 字符的行为逐字保留**：`hexToBytes32`（`cdn/shared.ts:116-121`）原本不做格式预检（格式检查在外层 75 行单独做），`publicKeyBytes32` 也**不内置正则校验**，只做 `slice(i*2, i*2+2)` + `Number.parseInt(..., 16)` 写入 `Uint8Array`（`NaN` 写入 `Uint8Array` 自动归 0 的语义完全不变）。
  - **异常路径/返回差异不动**：解码循环本身不抛异常；三处外层各自的 `try { ... sha256Hex / shaFace ... } catch { return null }` 和无 try/catch 结构原封不动，只把中间的循环体替换成对 helper 的一次函数调用。
  - **正则字面量一致**：`/^[0-9a-f]{64}$/`（无 `/i`、无 `/g`，不存在 lastIndex 状态泄漏问题）字符串完全等价。
- **现有测试覆盖与建议表征测试**：
  - 现有覆盖：`tests/lifecycle/trust.spec.ts`、`tests/lifecycle/verify-checks.spec.ts`、`tests/lifecycle/cdn-upload.spec.ts` 覆盖合法/非法 key_id、坏 hex、指纹不匹配分支。
  - 建议补一个小用例：`publicKeyBytes32("zz...")` 与旧式循环写入结果一致（`NaN`→0 行为钉死），且长度恒为 32。
- **风险与收益**：
  - 风险：低。唯一前置检查是确认 `trust.ts` 与 `steps/verify.ts` 之间没有 import 环；若有环则改将纯函数放到无环的 `_platform/_shared/` 现有非入口工具文件（不为此新建文件，可加在 `_shared/base64.ts` 若语义可接受，或保留 `trust.ts` 而仅合并 `trust.ts` 与 `cdn/shared.ts` 两处，`verify.ts` 若成环则保留并在注释指向真源）。
  - 收益：统一 64-hex 正则与公钥原始字节解码细节，避免三处手工维护字节长度/进制参数。

---

## A-8　`oj-market/api` 模块内收敛 5 份 `isObj` 谓词

- **原则标签**：DRY / Ponytail（只收敛同一模块内的 5 处，不碰 `_lifecycle` 的 12 处微函数）
- **重复点全量列表**（全部位于 `oj-market` 模块内，同一依赖边界）：
  - `src/oj-market/api/api.ts:192-194`（私有 `isObj`）
  - `src/oj-market/api/mcp-catalog.ts:79-81`（私有 `isObj`）
  - `src/oj-market/api/upload.ts:45-47`（私有 `isObj`）
  - `src/oj-market/api/cdn/api.ts:74-76`（私有 `isObj`）
  - `src/oj-market/api/cdn/shared.ts:55-57`（私有 `isObj`）
- **重复片段关键内容摘录**：
  ```ts
  function isObj(v: unknown): v is Record<string, unknown> {
      return typeof v === "object" && v !== null && !Array.isArray(v);
  }
  ```
- **最小修法**：
  - `cdn/shared.ts` 把 55-57 行改为 `export function isObj(...)`（本文件内部 75 行等处的 `isObj(...)` 调用零改动）。
  - 其余 4 个文件删除私有 `isObj`，统一从 `./cdn/shared`（`cdn/api.ts` 从 `./shared`；`cdn/signed-auth.ts` 若用到亦同，本次只列核实的 4 处）import `{ isObj }`。
- **零行为变更论证**：
  - 纯函数谓词，对 `null`、数组、原始值、对象返回布尔值及 TS 类型收窄（`v is Record<string, unknown>`）签名完全一致；无副作用、无异常分支、无参数顺序差异。
  - 不跨模块复用：5 处都在 `oj-market` 内，不会触发 S008 或跨模块私有耦合。
- **现有测试覆盖与建议表征测试**：
  - 现有覆盖：`tests/lifecycle/market-api.spec.ts`、`tests/lifecycle/mcp-catalog.spec.ts`、`tests/lifecycle/upload-package.spec.ts` 包含大量畸形 JSON/数组/null 输入触发 `isObj` false 分支的用例，覆盖已充分。
  - 无需专门新增测试文件，现有畸形输入用例即为表征测试。
- **风险与收益**：
  - 风险：极低（单文件纯谓词，删本地私有函数改 import 即可）。
  - 收益：模块内统一「对象非数组非 null」判定，改动面仅 5 个同模块文件，成本极小。

---

## A-9　`org-read.ts` 内 `pageDepartments` / `pageMembers` 分页切片收尾收敛为私有函数

- **原则标签**：DRY / G-4（不改全量拉取、内存过滤、排序与切片语义）
- **重复点全量列表**（同一文件内部 2 处）：
  - `src/app/api/_platform/_shared/service/domain/org-read.ts:262-264`（`pageDepartments`）
  - `src/app/api/_platform/_shared/service/domain/org-read.ts:350-352`（`pageMembers`）
- **重复片段关键内容摘录**：
  ```ts
  const { page, size, offset } = pageArgs(opts);
  // pageDepartments: const list = rows.slice(offset, offset + size).map(d => toItem(d, idx.counts));
  // pageMembers:    const list = rows.slice(offset, offset + size);
  return { list, total: rows.length, page, size, truncated: offset + list.length < rows.length };
  ```
- **最小修法**：
  - 在 `org-read.ts` 内新增私有函数（不导出、不动 `PageResult` 接口）：
    ```ts
    function pageSlice<T, U = T>(rows: T[], opts: Parameters<typeof pageArgs>[0], mapItem?: (row: T) => U): PageResult<U> {
        const { page, size, offset } = pageArgs(opts);
        const sliced = rows.slice(offset, offset + size);
        const list = mapItem ? sliced.map(mapItem) : (sliced as unknown as U[]);
        return { list, total: rows.length, page, size, truncated: offset + list.length < rows.length };
    }
    ```
  - `pageDepartments` 尾部改为 `return pageSlice(rows, opts, d => toItem(d, idx.counts));`；`pageMembers` 尾部改为 `return pageSlice(rows, opts);`（若不传 mapper 的 TS 泛型推断稍绕，也可写更简单的 `slicePage` 返回切片元数据 `{ page, size, total, list }` 由 `pageDepartments` 在 `list` 上 `.map(toItem)`——`list` 已经是当前页切片，map 时机与次数完全一致）。
- **零行为变更论证**：
  - `pageArgs(opts)` 只调用一次且入参相同（`pageArgs` 的默认 page=1/size=20、上限 200 钳制及 `offset` 计算原样复用，不改调 `pagedFactory`）。
  - `rows.slice(offset, offset + size)` 先切片、再对切片项调用 `toItem(d, idx.counts)`（原本就是先 slice 后 map，**不会**变成先对全量 rows 做 `toItem` 再切片，无多余计算与副作用差异）。
  - `total` 仍是过滤后未分页的 `rows.length`；`truncated` 仍是 `offset + list.length < rows.length`（注意不能用 `pagedFactory` 的 `total > page * size` 替换写法以防万一越界页 `list.length=0` 时等价但表达式漂移，这里直接逐字保留原表达式）。
- **现有测试覆盖与建议表征测试**：
  - 现有覆盖：`tests/org-read.spec.ts` 大量覆盖 `pageDepartments` 与 `pageMembers` 的分页、越界页、`truncated` 真值表、`keyword` 过滤后 total。
  - 现有测试即表征测试；若想加固可单跑 `tests/org-read.spec.ts` 确认全绿（本轮未跑，遵守单文件轻量纪律）。
- **风险与收益**：
  - 风险：极低（同文件私有函数，无导出变化）。
  - 收益：统一读面两个分页出口的 `total/truncated` 计算公式，防止后续修一处漏一处（目前两处公式一致，收敛是把这种一致性固化下来）。

---

## A-10　`system/departments*` 四处 `orgDeps` 字面量收敛为共享常量

- **原则标签**：DRY / Ponytail（4 处 1 行字面量收敛，小步收尾）
- **重复点全量列表**：
  - `src/app/api/system/departments/api.ts:19`
  - `src/app/api/system/departments/members/api.ts:16`
  - `src/app/api/system/departments/move/api.ts:8`
  - `src/app/api/system/departments/detach/api.ts:11`
- **重复片段关键内容摘录**：
  ```ts
  const orgDeps: OrgDeps = { now: () => Math.floor(Date.now() / 1000) };
  ```
  （四处文件均已从 `#/_platform/_shared/service/domain/org` import `OrgDeps` 类型与部门服务函数，例如 `members/api.ts:1,3-9` 所示。）
- **最小修法**：
  - 在 `src/app/api/_platform/_shared/service/domain/org.ts`（非入口 domain 文件，`OrgDeps` 接口定义在 `org.ts:24`）导出：
    `export const DEFAULT_ORG_DEPS: OrgDeps = { now: () => Math.floor(Date.now() / 1000) };`
  - 四个 handler 改为从 `#/_platform/_shared/service/domain/org` 一并 import `{ DEFAULT_ORG_DEPS }`，删本地 `orgDeps` 常量，调用处 `orgDeps` 实参改名为 `DEFAULT_ORG_DEPS`（或保留本地 `const orgDeps = DEFAULT_ORG_DEPS;` 一行别名，diff 最小）。
- **零行为变更论证**：
  - `org.ts` 对 `deps` 的全部使用均为只读调用 `deps.now()`（已核查 `createDepartment`、`updateDepartment`、`moveDepartment`、`detachToLocal`、`addMember`、`updateMember`、`removeMember`、`setMainDepartment`、`markSeen`、`reconcileHidden`、`markDeleted` 等所有签名带 `deps: OrgDeps` 的函数，均无 `deps.x = ...` 赋值或缓存写入）。
  - `now` 是无闭包捕获状态的纯箭头函数（每次调用现取 `Date.now()`），多个调用方共享同一个函数引用与各自持有字面量引用完全等价（调用次数与时机由调用方决定，不随共享而改变）。
  - `system` 模块 `manifest.yaml` 已声明 `_platform` deps，别名 import 合法。
- **现有测试覆盖与建议表征测试**：
  - 现有覆盖：`tests/org-departments.spec.ts` 及部门相关 spec 通过 domain 注入时钟测试部门 CRUD/移动/脱离；handler 默认时钟本身为薄胶水。
  - 可复用 `tests/org-departments.spec.ts` 现有用例验证 domain 调用，无需为此单独新建测试文件。
- **风险与收益**：
  - 风险：极低（前提是遵守「domain 不 mutate `OrgDeps`」现状；若未来有人往 `OrgDeps` 加可变缓存字段需注意，可在导出常量处加一行注释说明只读共享约定）。
  - 收益：消除 4 处重复默认时钟组装，与 `OrgDeps` 类型同源维护。放在 A 类末位是因为单条收益较小，可与 A-6 同批顺手落地。

---

# B 类：行为缺陷 / 不一致清单（10 条精选；按 G-6 只记录不改代码）

## B-1　【高危·多租户隔离】自定义角色写入全局共享表，租户 admin 可跨租户查看/改绑/删除他租户角色并留下悬空授权

- **证据链**（均已 Read 核实）：
  1. `sys_role` / `sys_role_permission` 是**站点级共享表**（`src/app/api/_platform/schema.yaml:111-113,132-133` 声明 `tenant: false`，`config.yaml:231-233` 列入 `tenant.shared_allow`）。
  2. 管理端点门禁 `assertSystemAdmin` 明确放行 `"admin"`（不只是 `"superadmin"`）：`src/app/api/_platform/_shared/service/infra/access.ts:140-144` `if (!roles.includes("superadmin") && !roles.includes("admin")) deny();`。`system/roles/api.ts:7-9,14` 及 `roles/bindings/api.ts` 均走这道守卫。
  3. 写全局目录但按租户视角判占用：
     - `createRole`（`src/app/api/_platform/_shared/service/domain/roles.ts:96-108`）把 `custom.<slug>` 以 `module: "custom"` 插进全局 `sys_role`（103 行）与全局 `sys_role_permission`（105 行）。`CUSTOM_NAME` 只校验格式（36 行），不带租户命名空间，两租户建同名 `custom.foo` 撞 PK 且被 `respond` 落成非预期 500（或裸 PK 冲突错误）。
     - `listRoles`（65-83 行）列出全站所有 `custom.*` 角色；第 67 行 `holders` 统计走租户表 `sys_user_role`（只统计**当前租户**持有者），于是同一全局角色在不同租户显示的持有人数不同。
     - `updateBindings`（111-126 行）可改任意非 builtin 角色（`assertNotBuiltin` 只查 `builtin` 标记，`roles.ts:40-46`）的全局 `sys_role_permission`——租户 A 的 admin 能篡改租户 B 自定义角色的权限，直接影响租户 B 用户的权限判定；`invalidateHolders`（59-63 行）在 `sys_user_role` 上查询又只拿到当前租户的用户 ID（租户表自动过滤 `tenant_id`），**别的租户持有者缓存根本不会失效**，出现「权限已改但别租户旧权限持续有效直到缓存过期」的不一致窗口。
     - `deleteRole`（128-139 行）第 130 行只查当前租户 `sys_user_role` 计数；若本租户持有者数为 0（即使租户 B 有人绑定），第 134-137 行直接删除全局 `sys_role` 与 `sys_role_permission` 行——租户 B 的 `sys_user_role` 残留指向已删除角色的悬空 `role_name`，且 `invalidateHolders`（138 行）同样只刷本租户缓存。
- **影响**：跨租户权限配置串改、跨租户删角色致他租户授权悬空、缓存不失效导致撤权/授权延迟不一致。这是「共享角色目录 + 租户级 `admin` 可写」模型本身的结构性冲突（`schema.yaml` 与 `config.yaml` 注释把分配关系划给 `sys_user_role`，但自定义角色目录本身并未按租户隔离）。
- **为什么本轮不改（G-6 / 越界）**：涉及角色归属模型（是限制 `custom.*` 写操作仅 `superadmin` 可做、还是把自定义角色改为租户表并新增 `tenant_id` 迁移）属于业务与数据模型决策；迁移已执行 SQL 不可改，改权限门禁或表结构均改变行为与部署语义，须单独立项决策。

## B-2　【中危·隐式 100 截断】多处全量目录/路由查询未用 `allRows`，超过 100 行即静默丢数据

- **重复/漏网点全量证据**：
  1. `src/app/api/_platform/_shared/service/domain/roles.ts:86-94`：`listPermissions` 第 87 行 `db.table("sys_permission").select(["code", "module", "title_key", "deprecated"]).orderBy([{ field: "code" }]).all()` 无 `limit` 也未走 `allRows`。同文件 `listRoles`（66-68 行）三处全量查询都正确用了 `allRows`，此处是明显漏网。权限点超过 100 时 `/system/permissions`（`src/app/api/system/permissions/api.ts:2,9`）返回的权限目录静默缺项，角色授权界面看不到后续权限码。
  2. `src/app/api/_platform/_shared/service/domain/roles.ts:48-56`：`assertCodesExist` 第 51 行 `where({ field: "code", op: "in", value: codes }).all()` 同样受 100 条上限约束：一次提交 >100 个有效权限码绑定时，超过部分查不回来，被误判为 `unknown permission codes` 而报 400（正常配置被误拒）。
  3. `src/app/api/_platform/solutions/api.ts:92-96`：`verifyBody` 查 `sys_solution_route`（限当前 `module` 且 `deprecated=0`）`.all()` 无 `limit`——某方案注册非废弃路由超过 100 条时，`verify` 深检只拿前 100 条路由做可达性探针（`105` 行）与权限比对（`108-110` 行），校验报告覆盖不全却显示通过。
  4. `src/app/api/_platform/solutions/api.ts:109`：`verifyBody` 第 109 行 `sys_permission.select(["code"]).all()` 无 `limit`——权限点 >100 时深检误报 `declaredPerms` 中排在 100 名之后的权限「未声明/缺失」（误报或漏报取决于 `diffPermRows` 方向，均使深检结论失真）。
  5. `src/app/api/_platform/solutions/api.ts:179-183`：`routes.get`（前端方案路由归并数据源）查 `sys_solution_route` 全表 `deprecated=0` 并 `orderBy(module, order, path).all()` 无 `limit`——站点已装方案的路由总数超过 100 时静默只返回前 100 行，导致部分已装方案前端路由缺失（影响面比深检更大）。
  6. `src/oj-market/api/api.ts:404-409`：`journalHeads` 对 `_oj_migrations` 做 `groupBy(["module"])` 后 `.all()`，注释（403-404 行）作者已自标 `shortcut: >100 模块站点才需显式放宽`。若站点模块数超过 100，第 409 行构造的 Map 缺部分模块头版本，下游对账（消费该 Map 判断模块迁移基线）可能把「未查到 head」当落后或异常处理。
- **为何列 B 而非直接改**：虽然仓库有现成 `allRows` 且作者注释（`users.ts:116`、`bot.ts:8`）已确立「全量查询必须走 `allRows`」的编码约定，但把「截断结果」改为「完整结果」会改变 SQL 次数（1 次变 N 次）及返回行集合/深检结果/路由注入结果，按任务书「SQL 查询结果行序与行集合、权限/校验行为不可在本轮顺手改」归入 B 类供单独修复排期（修复本身代码量很小：改为 `allRows(() => ...)` 即可，`roles.ts` 内已 import `allRows`）。
- **建议表征测试（供修复轮使用）**：向 `sys_permission` 或 `sys_solution_route` 预置 105 行数据，断言接口返回行数 = 105 且按既定 `orderBy` 排序完整、无重复无遗漏。

## B-3　【安全相关·限流口径】登录限速把整个 `X-Forwarded-For` 链字符串当 IP，与 `publish` 取首段口径不一致且可被轮换伪造段绕过

- **证据**（已 Read 核实）：
  - `src/app/api/auth/_shared/login-throttle.ts:8-10`：
    `return String((http.headers || {})["x-forwarded-for"] ?? http.headers?.["x-real-ip"] ?? "unknown");`
    第 14-15 行用其拼限速键 ``rateLimit(`login:ip:${ip}`, 30, 60_000)`` 与 ``loginBlocked(`${ip}|${username}`)``。
  - `src/app/api/publish/api.ts:38-41`：注释写「反代场景读 x-forwarded-for 首段（与 login-throttle 同口径）」，实际代码是 `.split(",")[0].trim()` 取首段。
  - `src/oj-market/api/cdn/signed-auth.ts:29-33` 的 `headerOf` 采用大小写不敏感遍历 headers；而 `login-throttle.ts:9` 与 `publish/api.ts:40` 只读全小写键 `"x-forwarded-for"`。
- **问题**：
  1. 在常见反向代理**追加**模式下（客户端自带 `X-Forwarded-For: 1.2.3.4`，反代追加真实 IP 成 `"1.2.3.4, 5.6.7.8"`），`login-throttle` 把整串当键：攻击者每次请求轮换左侧伪造首段（如随机 `X-Forwarded-For`）就会产生全新的 `login:ip:<串>` 键与 `<串>|<username>` 对键，**完全绕过 30 次/分钟 IP 防撞库与账号连败锁定**（只有固定 XFF 或拒绝客户端 XFF 的反代部署下才有效）。另外若代理只覆盖 XFF 为真实客户端 IP，则登录与 publish 口径确实一致（都是纯 IP），但两者一旦遇到链式代理行为立刻分叉，且 `publish/api.ts:38` 注释声称「同口径」名不副实。
  2. header 名全小写硬编码读取依赖 oj `http.headers` 已统一小写键的隐式假设，与仓内 `headerOf` 的防御性写法不一致。
- **为什么列 B**：取首段还是最右可信段涉及反代信任边界（直接改 `.split(",")[0]` 同样会在代理追加模式下被伪造首段绕过，正确做法需明确可信代理跳数配置）。修复会改变限速键生成规则与触发阈值行为，属安全策略变更，必须单独立项并补多跳 XFF 表征用例，不可作为 DRY 顺手改。

## B-4　`explainError` 先判 `isForbidden` 再判 `isMustChange`，`must_change` 专用文案分支不可达

- **证据**：
  - `src/app/web/system/pages/errors.ts:36-40`：
    ```ts
    if (isForbidden(e))
        return t("system:err.forbidden");
    if (isMustChange(e))
        return t("system:err.mustChange.title");
    ```
  - `isForbidden`（`errors.ts:16-18`）为 `statusOf(e) === 403`；`isMustChange`（`errors.ts:21-24`）匹配 `data.code === "must_change"` 或 msg 含 `"password change required"`。
  - 后端唯一抛出 `must_change` 的位置 `src/app/api/_platform/_shared/service/infra/access.ts:106-107` 固定 `status: 403` 且 message 为 `"password change required"`。
- **后果**：后端返回 `must_change` 时 `isForbidden(e)` 先命中，永远返回通用 `system:err.forbidden`（「无权限」类提示），而永不展示专门引导改密的 `system:err.mustChange.title`；同时其他页面若靠 `isForbidden` 切 `<ForbiddenPanel>`（例如 `src/app/web/system/pages/settings/index.tsx:100-101` 直接 `if (query.error && isForbidden(query.error)) return <ForbiddenPanel .../>`），密码修改悬挂态的用户会被引导到「403 无权限面板」而不是改密引导，体验自相矛盾。
- **建议方向（留待实现轮）**：把 `isMustChange` 判断移到 `isForbidden` 之前，并让页面把 `isForbidden(e) && !isMustChange(e)` 作为通用 403 面板条件；改分支顺序会改变实际 UI 文案/面板走向，按 G-6 列 B。测试可补「`{ code: 403, msg: 'password change required', data: { code: 'must_change' } }` 经 `explainError` 返回 `err.mustChange.title`」表征用例。

## B-5　设置组 `label_key` 与项 `group_label_key` 在 `.response` 契约层丢失，被前端 zod 剥离且页面未消费

- **证据链**（均已 Read 核实）：
  1. service 已产出字段：`src/app/api/_platform/_shared/service/domain/settings.ts:44` 为每个 item 组装 `group_label_key`（类型定义在 `settings.ts:16`），第 53 行计算组级 `label_key`（类型在 `settings.ts:25`），返回结构为 `SettingGroup[] = { group, label_key, items }`。
  2. `.response` 契约漏声明：`src/app/api/system/settings/api.ts:6-22` 的 `settingItemSchema.required`（第 8 行）与 `properties`（9-21 行）均无 `group_label_key`；组对象 `get.response`（34-44 行）`required: ["group", "items"]`（38 行）与 `properties`（39-42 行）漏了组级 `label_key`。
  3. 生成物已反映该缺口（只读核实，不建议手改）：`openapi.json` 全文不含 `group_label_key`；`src/app/web/system/__client/api.schemas.ts:367-382` 的 `systemSettingsGet.data` 是 `z.array(z.object({ "group": ..., "items": z.array(z.object({ ... 无 group_label_key ... })) }))`（zod object 默认 strip 未知键）。
  4. 运行时确实剥离：`src/app/web/system/__client/index.ts:844-856` 的 `systemSettingsGet` 在第 854 行执行 `schemas["systemSettingsGet"].data.safeParse(data)`——因此**HTTP 200 响应经前端 client 返回给 React 组件时，组 `label_key` 与项 `group_label_key` 已经被 zod 静默剥掉**，不只是 TS 类型层面缺失。
  5. 前端页面也未使用它们且只显示 `framework` 模块：`src/app/web/system/pages/settings/index.tsx:103-105` 按 `FRAMEWORK_MODULES`（21 行 `new Set(["framework"])`）过滤掉所有非 `framework` 模块设置项；第 119 行组标题写死 ``t(`system:setting.group.${g.group}`, { defaultValue: g.group })``，即使 `label_key` 传过来也不会消费（DB `group_label_key` 存的是非 `system:setting.group.*` 的 i18n key 时只能回落裸组名）。
- **影响**：运营/方案侧在 `sys_setting.group_label_key` 配置的自定义组标题 i18n key 在设置页完全不生效；非 framework 模块注册的设置项在「系统设置」页不可见（需确认页面定位是否刻意只服务 `framework`，但至少 service/schema/前端三层对 `group_label_key` 的支持是半成品断链）。
- **为什么列 B**：补齐 `api.ts` `.response` 字段会改变 OpenAPI 契约与 `__client` 生成物，且改变前端 `t` 取键优先级/显示项范围，触碰 G-6 与 G-7；须另开契约修复任务，按流程更新 schema 后走正规再生成（禁止手改 `openapi.json`/`__client`），并同步核对 `system` locale 中 `setting.group.*` 键与 `group_label_key` 值是否对齐。

## B-6　机器人绑定 CSV 导出/导入与前端 CSV 工具格式互不一致，无法可靠回导且跳过错行号偏移

- **证据**（均已 Read 核实）：
  1. 后端绑定导出：`src/app/api/system/bot-binding/export/api.ts:18-22` 直接 `BINDING_COLS.join(",")` + 各字段字符串拼接 + `\n` 换行，**不做任何 CSV 引号/逗号转义**（具体行区间见该文件流式写入处）。
  2. 后端导入解析：`src/app/api/_platform/_shared/service/domain/bot.ts:274-292`：
     - 第 275 行 `const lines = csv.split(/\r?\n/).filter(l => l.trim());` 先滤掉所有空行；
     - 第 278、284 行直接 `split(",").map(s => s.trim())`（文件第 273 行注释自承「最简 split（三元组不含逗号）」），不识别双引号包裹或 `""` 转义；
     - 第 286 行报错行号用 ``line ${i + 1}``——因为 `lines` 已过滤空行，原 CSV 中间只要有一个空行，后续所有 `skipped` 报出的行号都会比用户看到的原文件行号小。
     - 而 `setBinding`/`upsertBinding`（`bot.ts:229-250`）只校验 `provider`/`externalSub`/`userId` 非空，并不拦截字段内含逗号或首尾空格被 trim 改变原值的情况——绑定字段里若含逗号，导出后重导会被 `parts.length !== 3` 判为 skip 或错切列。
  3. 前端导出工具：`src/app/web/system/pages/bot/csv.ts:2-5` `cell()` 按 RFC4180 给含逗号/引号/换行的字段加双引号并双写引号；第 8-10 行 `toCsv` 用 `\r\n` 拼接（第 7 行注释误称与后端 `json.stream` 的 CRLF 一致，实际后端流式导出用的是 `\n`）；第 20-30 行 `downloadCsv` 直接生成无 BOM 的 CSV（Excel 双击打开中文 `reason` 等字段易乱码）。
  4. OBO 审计导出第三套格式：`src/app/api/system/obo-audit/export/api.ts:18-22` 只对 `reason` 强制加双引号并转义其中引号、其余列不转义；而前端 `src/app/web/system/pages/bot/OboAudit.tsx:52-57,60-80` 导出时拉 `pageSize: 1_000_000` 列表再调前端 `toCsv`（RFC4180 + `\r\n`）——同一审计数据走后端 `/export` 与前端「导出 CSV」得到的文件字节格式不同，且 `pageSize: 1_000_000` 是否被后端/查询层 `max_limit`（注释记载默认 1000）静默钳到 1000 行也需警惕（若被 clamp，前端导出的「全量 CSV」实际只有前 1000 条）。
- **影响**：导出→修改→导入闭环在有特殊字符或空行时损坏数据或行号误报；两个 OBO 审计导出入口产物不一致；前端全量导出可能因 `max_limit` 截断而静默少行（`pageSize` 是否被 clamp 建议在修复轮用一条构造器参数单测钉死，不在本轮跑重型验证下结论，故此处作为关联疑点标注）。
- **为什么列 B**：修 CSV 转义/换行/BOM/行号都直接改变导出文件字节或导入接受域（行为变更），按 G-6 只记录。建议后续统一前后端唯一 CSV 编解码器（或后端导出也复用同一纯函数字节格式），并把 `importBindings` 的行号按**原始未过滤行数组下标**报告。

## B-7　OBO 审计 `svc` 过滤用未转义 `like`，与项目 `contains` 约定不一致，用户输入 `%`/`_` 变成通配符

- **证据**：
  - `src/app/api/_platform/_shared/service/domain/bot.ts:340-345`（`searchOboAudit` 内第 343 行附近）：对 `q.svc` 使用 `op: "like", value: \`%${q.svc}%\``。
  - 对比仓内其他子串搜索：`src/app/api/_platform/_shared/service/infra/oplog.ts:38` 与 `src/app/api/_platform/_shared/service/domain/contacts.ts:32` 均使用构造器 `contains`（自动转义 `%`、`_`、`!` 并包 `%`，转义符与 `likePattern` 同源）。
  - 接口文案：`src/app/api/system/obo-audit/api.ts:39` 描述语义为子串筛选。
- **影响**：管理员在 `svc` 输入 `_` 或 `%`（如按模块名下划线精确搜）时会命中任意字符/任意串，返回超出预期的审计行；此外 `op: "like"` 在三方言下的大小写敏感性随 SQLite/MySQL collation/PG 原生 LIKE 不同而漂移（本轮按任务书不展开 SQL 方言改动，仅记录这一事实；若统一改 `contains` 需先验证 `contains` 在三方言下的大小写行为是否与当前一致——若不一致则同样属查询行为变更，列 B 处理正合适）。
- **为什么列 B**：改变查询条件生成与结果集，触碰 G-4/G-6 中 SQL 结果行集合约束，只记录不改。

## B-8　系统前端多处用户可见错误与占位文案硬编码中文，未走 i18n

- **证据**（行号经 rg/Read 核实）：
  - `src/app/web/system/pages/wecom/index.tsx:82,89,107`：`throw new Error("企业微信未返回开通链接")` / `"企业微信未返回接入结果"` / `"企业微信未返回重设结果"`。这些错误经同文件第 162、173、183、214 行 `onError` 调 `message.error(explainError(e, t))` 展示；`explainError`（`src/app/web/system/pages/errors.ts:41-50`）未匹配到英文 msg 子串时第 50 行原样返回 `msg`——英文界面下用户直接看到中文报错。
  - `src/app/web/system/pages/departments/sync-bar.tsx:72,79,86`：`new Error("企业微信同步状态读取失败")` / `"企业微信同步未能启动"` / `"取消同步失败"`，同样会经该组件 `App.useApp()` 的 `message` 展示给用户。
  - 其余粗扫到的中文硬编码 UI 字符串：`src/app/web/system/pages/mcp/index.tsx:118` 中文 placeholder、`src/app/web/system/pages/bot/WeComPluginConfig.tsx:30-31` 中文 placeholder（本轮未深入逐行 Read 这两个文件的上下文，落地补键前请打开确认是否仅中文环境文案）。
- **附带 i18n 脆弱点**：`errors.ts:42-49` 靠后端英文报错 msg 子串（`"yourself"`、`"password too short"`、`"username exists"`、`"reserved"`）硬匹配映射 i18n——后端 service 文案一旦微调措辞就会静默退化为裸英文 msg。当前后端 `users.ts` 相关 msg 未变所以暂未失效，列为维护脆弱点备注，不单列缺陷。
- **为什么列 B**：新增/修改 locale key 与页面文案引用属于文案和 i18n 行为变更（G-6）。修复方式很直接：给 `wecom` / `sync-bar` 的错误补 `system:wecom.err.*`、`system:wecom.sync.err.*`（locale 里已有 `system:wecom.sync.err.*` 命名空间，可先核对复用既有键，避免重复造键）并在 `t` 注入组件状态机或改为抛带 key 的结构化错误由展示层翻译。

## B-9　OpenAPI / handler `.schema` 描述与真实实现相反（`orderNo` 排序方向、username 唯一范围）

- **证据**（均经 rg/Read 核实）：
  1. **排序方向相反**：
     - 实现：`src/app/api/_platform/_shared/service/domain/org.ts:109` 注释「`order_no`「值大靠前」，同值按 id 稳定排序」，对应实现按 `order_no desc, id asc` 排（109-110 行段）；前端 `src/app/web/system/pages/departments/tree.ts:19-46` `buildTreeData` 保留后端平表顺序不再二次按 `orderNo` 重排。
     - 契约文案：`src/app/api/system/departments/api.ts:80` 写 `description: "同级排序号，越小越靠前。"`，并已同步进 `openapi.json`。
     - 后果：按接口文档填入较小数字的管理员会得到**完全相反**的部门显示顺序。
  2. **username 唯一范围夸大**：
     - 契约文案：`src/app/api/system/users/api.ts:71` 写 `username: { type: "string", minLength: 1, description: "登录账号名，全局唯一。" }`（并已进 `openapi.json`）。
     - 实现/库约束：`src/app/api/_platform/migrations/0001__baseline.sql:31` 为 `UNIQUE (tenant_id, username)`，`src/app/api/_platform/schema.yaml:21` 注释明确「用户名唯一性收敛到 (tenant_id, username)」——**同一站点不同租户可以使用相同 username**，并非全局唯一（且 `users.ts` 内 username 命名空间/冲突错误文案也是按租户内唯一语义处理）。
- **为什么列 B**：修改 `.schema` `description` 会改变 `openapi.json` 生成产物（G-6/G-7 保护文件不能手改，须正规再生成），且 `orderNo` 到底应「值大靠前」还是「值小靠前」涉及产品既有排序习惯（`org.ts` 明确以「值大靠前」为实现口径），应由负责人确认「改文档对齐实现」还是「改排序对齐文档」后单独立项。最小且低风险方向是改 `description` 文案对齐 `order_no desc` 与 `(tenant_id, username)` 事实。

## B-10　403 聚合审计 `recordDeny` 遇脏 `detail` JSON 解析异常被外层静默吞掉，且计数更新为非原子读改写

- **证据**：
  - `src/app/api/_platform/_shared/service/infra/audit.ts:75-80`：取分钟内最近一条 `auth.deny` 行（`.limit(1)` 显式 limit 无 100 截断问题），若命中则在第 78 行直接 `JSON.parse(hit.detail)` 取 `.count + 1`，第 79 行 `update` 覆盖 `detail` 为 `{ code, count }`。
  - `src/app/api/_platform/_shared/service/infra/audit.ts:62-65`：`auditDeny` 把 `recordDeny` 串在 `denyQueue` 上并以 `.catch(() => {})` 收尾——**任何异常（包括 `detail` 被人工改过、历史行非合法 JSON、或 `count` 字段非数字导致 `count + 1` 变成 `NaN` 后 `JSON.stringify(NaN)` 落库成 `null`）都被空 catch 完全吞掉**。
- **影响**：
  1. 一旦某窗口锚点行 `detail` 为脏 JSON（例如历史版本写入格式不同、或运维手工补行），该分钟内后续所有同 `(user_id, code)` 的 403 聚合更新都会抛异常并被吞，既不更新计数也不落新行——静默丢审计；若 `detail` 解析成功但无数字 `count`，会写入 `"count": null`，此后 `null + 1 = 1` 计数重新从 1 跳变（若 `count` 为字符串 `"1"` 则 `"1" + 1 = "11"` 拼接污染计数）。
  2. 虽 `denyQueue` 在单进程内串行化了 `recordDeny`，但 `recordDeny` 读-改-写未走原子 SQL（多实例部署下跨 isolate 并发 403 仍会丢增量）——这一点注释已承认状态在 DB，多实例计数精度属既有设计取舍，主要可修点是 78 行的 JSON 解析与 `count` 数值兜底（如 `try { const n = Number(JSON.parse(...)?.count); ... } catch { /* 落新行或保底重建 detail */ }`）。
- **为什么列 B**：修改审计落库 detail 格式/失败回退分支会改变审计表写入内容与行数（行为与可观测结果变更），按 G-6 列 B，建议修复轮补「脏 detail 行 / count 为字符串」两条表征测试。

---

# C 类：看似重复 / 看似可疑，但不建议合并（或不应在本轮动）的项及原因

1. **C-1　`_lifecycle` 下其余 12+ 处三行 `isObj` 不纳入 A-8 合并**
   - 位置如 `src/app/api/_platform/_lifecycle/installer.ts:125`、`compensate.ts:17`、`verify-checks.ts:30`、`uninstall.ts:34`、`state.ts:184`、`steps/extract.ts:57`、`reload.ts:54`、`smoke.ts:48`、`deploy-web.ts:39`、`preflight.ts:82`、`migrate.ts:196` 等。
   - 理由：单行纯谓词、零逻辑分支，跨 12 个核心生命周期文件改动带来的 churn/回归风险远高于省下的 30 行代码；且放 `_platform/_shared` 导出会让内核内部文件多一条跨目录 import 边。Ponytail 原则下不为三行函数铺 12 个文件 diff。
2. **C-2　`contacts.ts:21-25` 与 `org-read.ts:220-229` 的 keyword 处理不能直接套用 `likePattern`（`query.ts:67-76`）**
   - 理由：`likePattern` 返回值是**已转义并包好 `%kw%`** 的字符串，给 `db` `op: "like"` 用；而 `contacts.ts` 要拿**未包 `%` 的原 kw** 交给构造器 `contains`（若套 `likePattern` 会双重包 `%` 成 `%%kw%%` 或把 `%` 当字面量），`org-read.ts:220-229` 则返回 `kw.toLowerCase()` 给 JS `.includes()` 用。且三处空值与长度边界不同：`contacts` 空串抛 `keyword too short`（与 `likePattern` 文案碰巧一致但返回值用途不同），`org-read` 空串返回 `null`（表示不过滤）、`likePattern` 空串抛错。签名与返回契约不兼容，强复用必改行为。
3. **C-3　`contacts.ts`（limit 默认/上限均 200）、`org-read.ts:390-391`（`readPicker` 默认 20/上限 50）与 `pageArgs`（默认 20/上限 200 且产 `offset`）不强行共用分页 helper**
   - 理由：默认值、最大钳制值、返回形状（limit vs `{page,size,offset}`）均不同。调用方强行套 `pageArgs` 会把 contacts 默认 200 改成 20、把 picker 上限 50 放宽到 200——都是真实行为变化。
4. **C-4　`audit.ts:22-29` 私有 `usernameOf` 与 `users.ts:58-61` 的 `usernameOf` 不合并**
   - 理由：同查 `users.username`，但 fallback 文案不同：`audit.ts` 在 `uid===0` 时返回 `"system"`、查不到用户返回 `"unknown"`；`users.ts` 查不到返回 `` `#${uid}` ``。返回值会写进 `sys_oplog.username` 或展示 target 字符串，合并必改落库审计字段内容。`users.ts:58-61` 的 fallback 格式本身也是系统内的展示约定，不宜统一成一方。
5. **C-5　`login/pages/change-password.tsx` 与 `personal-center/pages/my-profile/change-password-card.tsx` 不做整体组件合并**
   - 位置：两者均约 74 行（`src/app/web/login/pages/change-password.tsx`、`src/app/web/personal-center/pages/my-profile/change-password-card.tsx`）。
   - 理由：虽表单字段与校验结构相似，但成功回调（前者 `navigate("/login")` 重新登录 vs 后者 `await onDone()` 留在当前页）、Alert 组件 prop（`message` vs `title`——不同 Alert/封装差异）、`autoComplete` 值、Form `name`、按钮 `block` 样式、规则 message 文案与 i18n 命名空间均不同。硬抽一个带 6 个配置项的「通用改密卡片」比保留两个直白小组件更难读，违反 Ponytail。两者若存在 UX 文案不一致可留作产品微调，不抽抽象层。
6. **C-6　前端跨独立模块私有路径复用 `system/pages/errors.ts`（如给 `oj-market/web` 用）不可行**
   - 理由：`src/app/web/entry.ts` 是聚合模块 `app`（其内部 `users/index.tsx` 跨 root import `../departments/tree` 合法）；但 `src/oj-market/web` 是独立打包注册的模块 `oj-market`。独立前端模块跨私有路径引用对方内部 `pages/errors.ts` 会破坏模块独立打包/发布边界（`publish` 模块内自己的 `model.ts:51-58` 错误提取副本同理保持独立）。只能在同一 `app` 模块内共享，跨 `app`/`oj-market` 边界不可复用。
7. **C-7　`upload.ts` 的 `audit`（80-89 行）与 `cdn/api.ts` 的 `auditPublish`（118-127 行）不合并**
   - 理由：两者写 `market_history` 时 `operator` 来源不同（前者 `env.operator ?? "unknown"`，后者 `row.keyId`），`message` 文案格式也不同（前者额外拼「（发布方…，superadmin…）」后缀）。审计落库文本与操作人字段属于行为数据，不能为省几行合并改变审计内容。
8. **C-8　`query.ts` 中仓内无生产调用方的导出 `paged`（33-43 行）与 `likePattern`（67-76 行）不建议按「死代码」删除**
   - 理由：`_platform` 是公开服务内核（`manifest.yaml` 自述「跨模块服务」），`_shared/service/infra/query.ts` 的这些导出可能被**运行时安装的外部方案模块**以 `#/_platform/_shared/service/infra/query` 引用。仓库内 `rg` 找不到调用方证明不了外部 solution 消费者为零（G-3 要求证明无外部/动态引用，此处无法证明）。同理所有已有导出的 service 函数、`sha384.ts` 的 `bytesToBase64`、`bot.ts` 的 `botFail` 在 A 类收敛时均保留导出名或兼容别名。
9. **C-9　`roles.ts` 与 `users.ts` 中 `(m.get(k) ?? m.set(k, []).get(k))!.push(...)` Map 分组惯用法不抽通用 `groupBy` helper**
   - 理由：两处均为清晰的一行原生 Map 惯用写法，为两处调用抽一个泛型 `groupBy` 工具函数并不能减少认知负担，反而多一次跳转阅读。
10. **C-10　`org-read.ts:411-447` `resolveUserIds` 对显式传入 `userIds` 原样并入不列为越权缺陷、也不在重构中「顺手过滤」**
    - 理由：「显式传入的 `userIds` 原样并入结果」是接口注释写明且被测试钉死的契约（`tests/org-read.spec.ts:372` 明确断言传入的 `424242` 包含在返回集合中，供调用方按白名单自决后续用途）。若在 DRY 重构或顺手加固中改成强制过滤存在性/部门范围，会直接打破既有契约测试与调用方语义。
11. **C-11　`users/forbidden/api.ts:10` 的 `Boolean(http.body?.forbidden)` 与 `users/roles/api.ts:10` 非数组回落 `[]` 不单独立项改报错**
    - 理由：乍一看 `Boolean("false") === true` 很危险，但 `config.yaml:36` 开启了 `schema_validation: true`，HTTP 入口前 body schema（`forbidden` 为 boolean、`roles` 为 array）已对非法类型返回 400，正常 HTTP 流量到不了 handler 的强转分支（只有绕过路由直接函数调用才到达）。若改这些 fallback 为抛 400，属于内部函数直接调用行为的变更（G-6），作为防御性写法说明即可。
12. **C-12　`src/app/api/_platform/_lifecycle/semver.ts`（62 行）与 `src/oj-market/web/utils/semver.ts`（14 行）不合并**
    - 理由：前者在服务端 isolate 实现完整 semver 2.0（含 prerelease 优先级比较），后者是前端刻意简化镜像且源码注释已说明「服务端与浏览器隔离层不可跨 import」。此外语义本就不等价（前端版对含字母的 prerelease 段处理与完整 semver 不同）。注：若市场包版本允许带 `-alpha` 等 prerelease 后缀，前端简化比较把 `1.0.0-alpha` 与 `1.0.0` 视为同版本可能导致 `upgradable` 角标判断偏差——但当前发布包版本是否只允许纯数字段未在本轮核实，故仅作 C 类备注观察，不升级为 B 类结论。
13. **C-13　`backfill.ts:75-82` 的 `readFileOrNull(f: FsFace, path: string)` 不与 A-3 合并**
    - 理由：该版本依赖显式注入的 `FsFace`（参数顺序还是 `(f, path)`），调用方传入自定义文件面做测试与回填隔离；而 A-3 的 `upload.ts:64-71`、`cdn/api.ts:102-109` 用的是每次现取的全局 `fsFace()`。把两者强行合并成默认参数版本虽可行，但收益仅消 1 处重复，却增加 DI 默认分支耦合，Ponytail 取舍为保留 `backfill.ts` 独立实现。
14. **C-14　方言迁移 `mysql` 索引计数差异与 `notification` 0002 缺 `.pg.sql` 文件——经核实不是缺陷，不列 B**
    - 初筛曾发现 MySQL 迁移语句数比 sqlite/pg 少（如 `_platform/0002__market_release.mysql.sql`、`auth/0001__wecom.mysql.sql`、`publish/0001__publish_credential.mysql.sql`）以及 `notification/migrations/0002__notifications_user` 只有 `.sql` 与 `.mysql.sql`。
    - 逐文件 Read 后确认：MySQL 不支持 `CREATE INDEX IF NOT EXISTS`，房规是把索引写进 `CREATE TABLE` 的 `KEY/UNIQUE KEY` 内（故文件内分号语句更少但索引一个不少）；唯一约束核对三方言等价（`0006` 回执/隐藏表唯一键在 MySQL 用 `ALTER TABLE ADD UNIQUE KEY` 补齐，见 `notification/migrations/0006__notifications_broadcast_unique.mysql.sql:12,17`）。`0002__notifications_user.sql` 文件头注释明确「三方言可移植：sqlite/mysql/pg 均支持」，缺 `.pg.sql` 是有意让 pg 走通用兜底 `.sql`（与注释「方言覆盖必胜，通用兜底」机制一致）。这些均为**已执行迁移**，内容绝不可改，特此记录避免后续评审误报。

---

# 已核实非问题 / 基线排除说明（防止团队合并时误伤）

1. **i18n 键检查结论（机器核对 + i18next 实测）**：
   - 全部 12 个 locale 目录的 `zh-CN.json` 与 `en-US.json` 扁平键集合**完全一致**（无 zh-only / en-only 键）；`en-US.json` 所有 value 无中文字符残留。
   - 所有静态 `t("...")` 键（含 `oj-market:...`、`publish:...`、`system:...` 前缀）脚本核验均存在。动态拼接键（`login:method.${m}`、`system:setting.group.${g.group}`、`center.category.${...}`、`system:wecom.sync.err.*`）对应键集合存在。
   - **特别排误**：`src/oj-market/web` 中大量 `t("oj-market:card:error")` 写法看似多了一个冒号（会拆成命名空间 `oj-market` + key `card:error`），但用模板自带 `i18next@26.4.0` 实测（默认 `ignoreJSONStructure: true` 与 `deepFind` 兼容 `:`/`.` 混合路径）`inst.t("oj-market:card:error")` 正确返回「卡片加载失败」。同理 `login` locale 里扁平点号键 `"wecom.action"` 嵌套展开也能被 `login:method.wecom.action` 解析。**这些都不是 bug，不要改动 locale 键结构。**
   - seed 写入的 `system:setting.*`、`system:perm.*` label/title key 在 `system` locale 均存在；`_platform` 三种方言 seed 的 8 个核心权限/设置键集合一致。
   - 少数疑似未被静态字符串引用的键（如 `login:method.wecomPending`、`notification:center.scopeBroadcast`、`center.scopeUser`、`oj-market:rollback.selectLabel`、`settings.display.greeting`、`task.uninstalling`、`task.viewLog`、`publish:history.syncFailed`）可能由动态拼接或外部契约使用，**不建议按死键清理**。
2. **权限与中间件排误**：
   - `/system/menus` GET handler 内无显式 `assertPermission`，但 `config.yaml` `auth.anonymous_paths` 未包含它，oj-auth 中间件已强制登录；且读取的是站点级共享配置，非跨租户泄露。
   - `access.ts` 的 `currentAccess` 已统一拦 `forbidden` 与 `must_change`（403），`assertTenantSelf` 专门补「伪造 `X-TENANT-ID` 头时 token `sub` 在当前租户查无此人」的检查（`access.ts:119-137`），多租户读接口接入它的路径（`org-read.ts` `resolveReadFace` 等）设计自洽。
3. **基线说明**：
   - 根测试 5 个文件在 Node 25 下 happy-dom `localStorage.setItem is not a function` 失败，以及 stderr `ECONNREFUSED 127.0.0.1:3000` 均为计划载明的已知基线/噪音，不计入本次发现。
   - 本轮只实跑了 `packages/cli/templates` 下 `tests/query-utils.spec.ts`（10/10 通过）。前端 `*.test.tsx`（如 `src/oj-market/web/__tests__/CardGrid.test.tsx`）不在 `templates/vitest.config.ts`（只 include `tests/**/*.spec.ts`）收集范围内，且属根 vitest 收集域，遵守重型任务限制未运行；落地 A 类若触及前端页面外的纯后端代码不受影响（A 类 10 条全部位于后端 `.ts`，前端组件零改动——本轮 A 类无前端条目，前端渲染风险为 0）。
