# 配置管理（oj 框架配置）实施计划（2026-12-15 15:40）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `web/system` 新增「配置管理」页，管理 oj 框架配置表（`_system/config` CRUD），含暂存→reload 换代、审计与快照恢复。

**Architecture:** runtime 新 API 域封装 `_system/config` 信封（202 形变专用解析）；页面为 VS Code 风格单段切换表单 + 动作条状态矩阵；模板平台新增 `sys_config_audit` 审计域（页面写动作落审计 + doc 快照，快照恢复走整份脱敏 doc 回写）。

**Tech Stack:** React 19 + AntD 6 + TanStack Query + ky；模板后端 oj（handler = `api/system/<域>/api.ts`）；vitest（根 `tests/` + templates 测试根）。

**Spec:** `docs/prd/20261215-1527-config-management-design.md`（v3 终稿，P0 探针回填）——本计划从该文档出发，BDD 用例在其 §8。

## Global Constraints

- 分支 `feat/config-management`（自 `feat/ojm` 切出），完成后并入 `feat/ojm` 并删除
- 代码风格：Tab 缩进、双引号、分号；ESLint（@antfu）过 `pnpm lint`；`pnpm typecheck` 0 error
- commitlint conventional；subject CJK 开头（大写英文开头会被拒）；禁 Co-Authored-By
- 信封与错误契约以 §7.9 真机形状为准（plan §Global Facts）；`loaded_at` 是**数值** epoch 秒
- fake：`basename: "/api"`（fake url 写 `/system/config` 形式即匹配 `/api/system/config`）；`_oj_config` 段集恒 5 段（server/db/vars/auth/tenant），**严禁编造 platform/fs**
- 页面 patch 构建：**整段替换语义**（P0 探针②实锤）——每个编辑段下发整段值（GET 段值 + edits 深合并），未触碰项（含 masked `******`）原样回传（oj 自动还原真值）；未编辑的段不进 patch，edits 空不发 PUT；类型按基准值保真（boolean/number 原生类型，探针②已证接受）
- 审计写入权限 superadmin；页面在写动作成功后调审计记录（页面侧留痕限制已在设计 §6.4 声明）

## Global Facts（实现者必读的契约形状）

- `GET /api/_system/config` → `{code:0, data:{doc, pending, sha256, apply_status, generation, workers, leader_status, dsn_mode, loaded_at}}`（P0 探针①实测字段全集；**无 `sections`/`config_path`**——段列表 = Object.keys(doc)，config_path 仅 yaml 模式有）
- **段级替换（P0 探针②实锤）**：PUT patch 顶层键=段名，段值**整段替换**——单键 patch 静默抹掉同段兄弟键（基线两键被抹实证）；前端必须整段下发：整段值 = GET 段值 + edits 深合并，未触碰项（含 masked `******`）原样回传，oj 自动还原真值
- `PUT /api/_system/config?wait=0` body `{"patch":{段:值|null}}` → **`{code:202, msg:"{\"staged\":true,\"rollout_id\":\"ro-…\"}"}`**（data 缺位）
- `POST /api/_system/config`（空 body）→ `{code:0, data:{generation, applied, restart_pending, kept_listener, unchanged?}}`
- `POST /api/_system/config?rollback=1` → `{code:0, data:{rolled_back:true, generation}}`；`?revert=1` → `{code:0, data:{…}}`
- `PUT /api/_system/config` body 完整脱敏 doc → `{code:0, data:{unchanged?…}}`（`******` 自动还原）
- 错误：匿名 401 / 非 superadmin 写 403 / body 400 / YAML 模式 PUT 409 / 无上一代 409 / 并发触发 409 `reload in progress`
- 全局错误管线：`options.silentError: true` 免全局 toast（error-response.ts）；写动作 400/409 全局已 toast，页面不重复弹

## Review Focus（最可能咬人的输入类 → 已钉进任务的测试）

1. 整段提交漏带未改键静默抹掉兄弟键 → Task 5 `buildSectionPatch` 整段含未触碰键断言；masked 未触碰以 `******` 原样回传（oj 自动还原真值，§7.9 ④ 已证）
2. 202 暂存成功被通用信封解包吞成 undefined → Task 5 `parseStagedEnvelope` 负向用例（误用通用解包必红）
3. 类型漂移：`false` vs `"false"` 误判脏 → Task 5 `isDirtyLeaf` 类型感知断言
4. fake 段集编造 platform/fs 与真机从第一天漂移 → Task 7 fake fixture 断言 sections 恒 5 段
5. `loaded_at` 按字符串解析（v0.1.127 起为数值）→ Task 5 类型与断言钉死为 number
6. YAML 站点 GET 404 触发全局 toast + 空态双报 → Task 6 `fetchSystemConfig` 带 `silentError:true` 断言

---

# Phase P0：真机双探针 + 暂存跨重启（动工闸门）

**探针现场复用**：`/Users/ever/git/only-js/ojm-config-verify`（§7.9 演练 DSN 站点，vendored oj ≥0.2.2，`db.sqlite` + `bin/`）。所有探针在**副本库**上执行，不动原库。默认账号：`superadmin/aA123456`；非 superadmin 用 `admin/aA123456`（D12 账号名=角色名；若登录失败查 `_platform/seed.sql` 默认口令）。serve 端口用 **9783**（避开 9781/9778 常用位）。

### Task 1: 探针① GET 读门禁（非 superadmin token）

**Files:** 无代码产出；结论回填 Task 4。

- [ ] **Step 1: 备副本并起站**

```bash
cd /Users/ever/git/only-js/ojm-config-verify
cp db.sqlite probe-tmp.sqlite
OJ_PLUGINS_DIR="$PWD/bin/plugins" ./bin/oj serve -c "sqlite://probe-tmp.sqlite" --module-root src -b /api --console-log
```

后台运行；就绪判定：`GET /api/_system/health` 200。

- [ ] **Step 2: 取双 token**

```bash
curl -s -X POST http://127.0.0.1:9783/api/auth/login -H 'content-type: application/json' \
  -d '{"username":"superadmin","password":"aA123456","tenant":"default"}'   # → T_SUPER
curl -s -X POST http://127.0.0.1:9783/api/auth/login -H 'content-type: application/json' \
  -d '{"username":"admin","password":"aA123456","tenant":"default"}'        # → T_ADMIN（roles 无 superadmin）
```

- [ ] **Step 3: 非超管 GET 探针**

```bash
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:9783/api/_system/config -H "authorization: Bearer $T_ADMIN"
curl -s http://127.0.0.1:9783/api/_system/config -H "authorization: Bearer $T_ADMIN" | head -c 400
```

记录：状态码；200 时 `data.config_path` 是否含 DSN 明文（带密码与否）。

- [ ] **Step 4: 停站清理**（kill serve 进程，`rm probe-tmp.sqlite`）

- [ ] **Step 5: 结论记录**：`GET 门禁 = 200开放 / 403收紧`；config_path 脱敏口径。写入 Task 4。

### Task 2: 探针② 段级 patch merge/replace 语义 + 非字符串容忍度

- [ ] **Step 1: 起站（同 Task 1 Step 1，端口 9783）**
- [ ] **Step 2: 记录基线**：`GET _system/config`（superadmin token），抄下 `doc.vars` 全部键与 `data.generation`
- [ ] **Step 3: 单键 patch 暂存并触发**

```bash
curl -s -X PUT 'http://127.0.0.1:9783/api/_system/config?wait=0' -H 'content-type: application/json' \
  -H "authorization: Bearer $T_SUPER" -d '{"patch":{"vars":{"PROBE_MERGE":"v1"}}}'
curl -s -X POST http://127.0.0.1:9783/api/_system/config -H "authorization: Bearer $T_SUPER"
```

- [ ] **Step 4: 再单键 patch 验兄弟键存活**

```bash
curl -s -X PUT 'http://127.0.0.1:9783/api/_system/config?wait=0' -H 'content-type: application/json' \
  -H "authorization: Bearer $T_SUPER" -d '{"patch":{"vars":{"PROBE_MERGE2":"v2"}}}'
curl -s -X POST http://127.0.0.1:9783/api/_system/config -H "authorization: Bearer $T_SUPER"
curl -s http://127.0.0.1:9783/api/_system/config -H "authorization: Bearer $T_SUPER" | grep -o 'PROBE_MERGE'
```

判定：`PROBE_MERGE` 仍在 = **键级 merge**；消失 = **段级替换**。

- [ ] **Step 5: 非字符串 patch 容忍度**：`PUT ?wait=0 {"patch":{"vars":{"PROBE_BOOL":false}}}` → 记录 202 还是 400 及文案
- [ ] **Step 6: 停站清理（含 `rm probe-tmp.sqlite`）**
- [ ] **Step 7: 结论记录**：merge/replace + 非字符串容忍度 → 写入 Task 4。

### Task 3: 探针③ 暂存跨进程重启生命周期（运维必答项）

- [ ] **Step 1: 起站（同上）**
- [ ] **Step 2: 暂存不触发**：`PUT ?wait=0 {"patch":{"vars":{"PROBE_STAGED":"s1"}}}` → 记 202 + `rollout_id`；GET `apply_status=staged`
- [ ] **Step 3: kill serve → 重新起站（同库）**
- [ ] **Step 4: 重启后 GET**：`apply_status` 与 `doc.vars.PROBE_STAGED` 是否还在；若在，POST 触发一次观察是否自动/仍可生效
- [ ] **Step 5: 停站清理 + 结论记录**（三种可能：暂存持久可触发 / 暂存持久自动生效 / 暂存丢失）→ 写入 Task 4

### Task 4: P0 小结 + 设计文档终稿回填（Phase P1）

**Files:**
- Modify: `docs/prd/20261215-1527-config-management-design.md`（§3 权限表分支、§5 合并语义段、§7 数据表、§9 暂存跨重启行、§11 变更记录）

- [x] **Step 1: 按探针结论翻转设计文档的条件分支**
	- 探针① 200 → §3 维持 admin 只读（已定稿）；**只读层不渲染基建元数据**（站点信息区仅 superadmin 可见）
	- 探针② **段级替换** → §5/§7 改「整段回写」（整段值 = GET 段值 + edits 深合并），Task 5 `buildSectionPatch` 语义同步改
	- 探针③ **持久可触发** → §9 实证结论落稿，黄条文案（Task 13）定稿
	- 探针② 非字符串容忍度 = **接受** → §4.1 注记（Switch/InputNumber 原生类型直发）
- [x] **Step 2: 变更记录追加 P0 三探针结果与日期**
- [x] **Step 3: 提交** `docs(prd): 配置管理设计终稿——P0 三探针结论回填（段级替换/GET开放含pending/暂存跨重启持久）`
- [x] **Step 4: Phase P0 小结**：在本计划「任务状态」表勾选 P0 四任务，追加小结段落（关键过程/耗时）

---

# Phase P2：runtime API 域 + fake（TDD）

### Task 5: 纯函数层（flatten/patch 构建/脏判定/202 解析）——先测后码

**Files:**
- Create: `packages/runtime/src/api/platform-config/patch.ts`
- Test: `tests/runtime/platform-config.test.ts`

**Interfaces (Produces):**
- `type LeafKind = "string" | "boolean" | "number" | "masked" | "composite"`
- `interface FlatLeaf { path: string; value: unknown; kind: LeafKind }`（path 为点分路径；`value === "******"` 判 masked）
- `flattenLeaves(sectionDoc: unknown, prefix?: string): FlatLeaf[]`——object/array 整体记为 `composite` 叶（不递归展开，只读+CLI 指引）
- `buildSectionPatch(sectionDoc: unknown, edits: Record<string, unknown>): Record<string, unknown> | null`——**段级替换语义（P0 探针②定稿）**：返回整段值 = sectionDoc 深合并 edits，未触碰键（含 masked）原样保留；edits 值 `null` 为删键哨兵（整段中移除该键）；无任何 edit 返回 `null`（免提交，不发 PUT）
- `isDirtyLeaf(leaf: FlatLeaf, edited: unknown): boolean`——类型感知相等（`false !== "false"`；masked 项 `edited === "******"` 判未改）
- `parseStagedEnvelope(env: { code: number; msg?: string; data?: unknown }): { staged: boolean; rolloutId?: string }`——code 202 时解析 `msg` JSON 字符串；data 缺位不抛
- `type SystemConfigData = { doc: Record<string, unknown>; pending: Record<string, unknown>; generation: number; sha256: string; apply_status: string; workers: Array<{ worker_index: number; pid: number; generation: number }>; leader_status: unknown; dsn_mode: boolean; loaded_at: number }`（**无 `sections`/`config_path`**；loaded_at: number）

- [ ] **Step 1: 写失败测试**（`tests/runtime/platform-config.test.ts`，BDD 注释对齐设计 §8 数据表）：
	- flatten：`{a:{b:"x"},c:false,d:1,e:[1,2],f:"******"}` → 5 叶且 kind 正确、`loaded_at` 相关无
	- buildSectionPatch 替换语义：baseline `{R:"r1",F:"on"}` + edits `{R:"r2"}` → `{R:"r2",F:"on"}`（整段含未触碰键）；masked 基准 `{JWT:"******"}` 未触碰 → 原样 `******` 回传；edits `{DEL:null}` → DEL:null（删键哨兵）；edits 空 → null（免提交，不发 PUT）
	- masked 未触碰不进 patch；`isDirtyLeaf(false,"false")===false`；`isDirtyLeaf(masked,"******")===false`、`isDirtyLeaf(masked,"new")===true`
	- parseStagedEnvelope：`{code:202,msg:'{"staged":true,"rollout_id":"ro-1"}'}` → staged true；`{code:202,msg:"garbage"}` → staged false 不抛；通用解包负向：`(env as any).data?.staged === undefined`（钉死误用必红的语义说明）
	- 类型断言：`loaded_at` 以 number 参与比较的用例（`expect(data.loaded_at > 0)` 于 fixture `1710000000`）
- [ ] **Step 2: 跑红**：`pnpm vitest run tests/runtime/platform-config.test.ts` → FAIL（模块不存在）
- [ ] **Step 3: 实现 `patch.ts`**（段级替换语义直实现——P0 探针②定稿整段回写，无 merge 分支/开关）
- [ ] **Step 4: 跑绿**（同命令 PASS）
- [ ] **Step 5: Commit** `feat(runtime): platform-config 纯函数层——flatten/patch/脏判定/202 解析（TDD）`

### Task 6: API 域封装（信封 + silentError + 专用 putStage）

**Files:**
- Create: `packages/runtime/src/api/platform-config/index.ts`
- Modify: `packages/runtime/src/index.ts`（re-export，同 `api/rbac` 方式）
- Test: `tests/runtime/platform-config-api.test.ts`

**Interfaces (Consumes):** Task 5 全部导出；`request` from `#src/utils/request`（rbac 同款信封助手模式）。
**Interfaces (Produces):**
- `fetchSystemConfig(): Promise<SystemConfigData>`——`GET _system/config`，带 `silentError: true`（404/形态异常由页面空态消费；返回类型无 `sections`，段列表 = Object.keys(data.doc)）
- `stageSystemConfig(patch: Record<string, unknown>): Promise<{ staged: boolean; rolloutId?: string }>`——`PUT _system/config?wait=0`，经 `parseStagedEnvelope`
- `triggerSystemConfig(): Promise<{ generation: number; applied: string[]; restart_pending: string[]; kept_listener: string[] }>`
- `rollbackSystemConfig(): Promise<{ rolled_back: boolean; generation: number }>`
- `revertSystemConfig(): Promise<unknown>`
- `rewriteSystemConfigDoc(doc: unknown): Promise<unknown>`——整份脱敏 doc PUT（快照恢复）

- [ ] **Step 1: 写失败测试**：mock `#src/utils/request` 的 get/put/post，断言：URL（含 `?wait=0`）、silentError 传递、202 经 parseStagedEnvelope、写动词不传 silentError（全局 toast 接管 400/409）
- [ ] **Step 2: 跑红**：`pnpm vitest run tests/runtime/platform-config-api.test.ts`
- [ ] **Step 3: 实现**（rbac 同款 `get/put/post` 助手 + putStage 专用路径；不复用通用 `put<T>` 于 202）
- [ ] **Step 4: 跑绿 + `pnpm typecheck`**
- [ ] **Step 5: Commit** `feat(runtime): _system/config API 域——putStage 202 专用解析与 silentError 探测（TDD）`

### Task 7: fake 状态机（dev 常态可开发）

**Files:**
- Create: `fake/platform-config.fake.ts`
- Modify: `fake/README.md`（文件表加一行）

**Interfaces (Consumes):** §Global Facts 形状；`ojOk` from `fake/utils.ts`。
- [x] **Step 1: 实现内存态状态机**：初始 doc = 5 段样例（server/db/vars/auth/tenant；auth 含 `jwt_secret: "******"` 样例、tenant 含 `require_signed_claim: false`）；`apply_status` idle/staged；staged patch 槽 + generation 计数 + 上一代 doc 栈（rollback）；revert 清槽；整份 PUT 支持 masked 还原语义（`******` 键跳过）；restart_pending 返回 `["vars"]`（对齐 §7.9 实锤）；audit 内存数组（供 `/system/config-audit` fake，Task 17 复用）
- [x] **Step 2: 路由**（basename /api 已配，url 写相对）：`/_system/config` GET/PUT/POST/DELETE（DELETE 不实现 → 405 文案「页面不含删段能力」）；`/system/config-audit` GET/POST
- [x] **Step 3: 自检**：文件内 fixture 断言 `Object.keys(doc)` 恒 5 段（Review Focus #4）
- [x] **Step 4: Commit** `feat(fake): platform-config 状态机 mock——暂存/换代/回滚/审计`
- [x] **Step 5: Phase P2 小结**：勾选任务表 + 小结段落

---

# Phase P3：页面骨架与浏览（TDD）

### Task 8: 路由 + 菜单 + i18n 骨架

**Files:**
- Modify: `web/system/entry.ts`（`/system/config` 子路由；`roles` 按 Task 4 结论取 `["admin"]` 或 `["superadmin"]`；icon 用 `ControlOutlined`）
- Create: `web/system/pages/config/index.tsx`（先渲染空壳 BasicContent + 页头占位）
- Modify: `web/system/locales/zh-CN.json`、`en-US.json`（`menu.config` + `config.*` 命名空间首批键）
- Modify: `fake/async-routes.fake.ts` 或 `fake/system.fake.ts`（菜单树加 config 项，name `system:menu.config`，对齐 settings 项写法）

**Interfaces (Produces):** 页面默认导出 `ConfigPage`；i18n 键 `system:menu.config`、`system:config.title`。
- [ ] **Step 1**: 写失败测试 `tests/module/config-entry.test.ts`：entry 路由含 `/system/config` 子路由、handle.title === "system:menu.config"；locales 两份 JSON 的 `menu.config` 键同时存在（复用 `tests/module/module-i18n-consistency.test.ts` 的既有跑法会顺带覆盖）
- [ ] **Step 2: 跑红 → 实现 → 跑绿**
- [ ] **Step 3: Commit** `feat(system): 配置管理路由与 i18n 骨架`

### Task 9: GET 浏览视图（类型映射 / 只读门 / 空态 / 站点信息）

**Files:**
- Modify: `web/system/pages/config/index.tsx`
- Create: `web/system/pages/config/config-view.tsx`（左 Menu + 右表单 + 头部徽标 + 站点信息折叠区）
- Test: `tests/module/config-view.test.tsx`

**Interfaces (Consumes):** Task 5 `flattenLeaves`/`SystemConfigData`；Task 6 `fetchSystemConfig`；`useUserStore(s => s.roles)`。
- [ ] **Step 1: 写失败测试**（mock `@oj-module/runtime` 的 fetchSystemConfig）：
	- fixture 5 段 → 左目录 5 项顺序一致；vars 选中渲染 `RELEASE`(Input)/`PROBE_BOOL`(Switch)/嵌套对象(composite 只读行)
	- masked 渲染 `Input.Password`-形态（type=password）值为 `******`
	- 只读门：roles 不含 superadmin → 顶部 Alert + 全输入 disabled + 动作条不渲染
	- 空态谓词：`dsn_mode` 为 false/缺失 → 人话空态；fetchSystemConfig reject 404 → 同空态，且组件未调用全局 message（断言 mock 未触发 toast 通道）
	- 站点信息：superadmin 可见 sha256 为空串时显示「—」、loaded_at 数值格式化、workers 列表渲染；非 superadmin 不渲染
- [ ] **Step 2: 跑红 → 实现 config-view.tsx（TanStack Query `["system-config"]`）→ 跑绿**
- [ ] **Step 3: Commit** `feat(system): 配置管理浏览视图——类型映射/只读门/YAML 空态/站点信息（TDD）`

### Task 10: 搜索与「只看已修改」

**Files:**
- Modify: `web/system/pages/config/config-view.tsx`
- Test: `tests/module/config-filter.test.tsx`

**Interfaces (Produces):** `filterLeaves(leaves: FlatLeaf[], query: string): FlatLeaf[]`（key 路径 + 非脱敏值匹配，大小写不敏感）——放 `patch.ts` 同域或 config-view 内导出，测试直接 import。
- [x] **Step 1: 写失败测试**：query 命中子串高亮段落、脱敏值不作为匹配源、无命中空态文案
- [x] **Step 2: 跑红 → 实现 → 跑绿**
- [x] **Step 3: Commit** `feat(system): 配置搜索与只看已修改筛选`

> Phase P3 到此收束。

- [x] **Step 4: Phase P3 小结**：勾选任务状态表 + 在本文件追加小结段落（关键过程/耗时）

---

# Phase P4：编辑 / 暂存 / reload / 回滚（TDD）

### Task 11: 编辑态与状态矩阵（脏标 / 还原 / vars 增删键 / 保存暂存）

**Files:**
- Modify: `web/system/pages/config/config-view.tsx`、`index.tsx`
- Test: `tests/module/config-editing.test.tsx`

**Interfaces (Consumes):** Task 5 `isDirtyLeaf`/`buildSectionPatch`；Task 6 `stageSystemConfig`。
**Interfaces (Produces):** 页面态机 `useConfigEditor`（config-view 内导出的 hook）：`{ edits: Record<string, unknown>, setEdit(path, v), restore(path), sectionDirtyCount, isLocalDirty }`。
- [ ] **Step 1: 写失败测试**：
	- setEdit → 项级「已修改」蓝条 + 段徽标计数；restore → 回基准且 edits 剔除
	- 保存暂存：本地脏启用 → 调 stageSystemConfig（断言 patch 内容按 buildSectionPatch）→ 成功后 `isLocalDirty=false`、黄条「已暂存」
	- vars 段「添加键」→ 新 string 键进 edits；「删键」→ `null` 进 edits；两者均可还原
	- 撤销暂存按钮仅在 `apply_status==="staged"` 启用（只读门下的禁用已由 Task 9 覆盖）
- [ ] **Step 2: 跑红 → 实现 → 跑绿**
- [ ] **Step 3: Commit** `feat(system): 配置编辑态——脏标/还原/vars 增删键/保存暂存（TDD）`

### Task 12: 确认矩阵 + 并发复核

**Files:**
- Modify: `web/system/pages/config/config-view.tsx`
- Create: `web/system/pages/config/confirm-flows.tsx`
- Test: `tests/module/config-confirm.test.tsx`

**Interfaces (Consumes):** Task 6 全部写动词；Task 11 `useConfigEditor`。
**Interfaces (Produces):** `recheckMismatch(lastKnown: {generation:number;apply_status:string}, fresh: 同形): boolean`（patch.ts 同域导出）；`confirmReload(ctx)` / `confirmDangerStage(section)` / `confirmRollback()` / `confirmRevert()` / `confirmRestore(snapshot)`（经 `App.useApp().modal`）。
- [ ] **Step 1: 写失败测试**：
	- reload：本地脏 → 确认框清单含未暂存键；确认 → 先 stage 再 trigger（断言调用序）；取消 → 零网络调用
	- 危险段（db/auth/server/tenant）保存暂存 → 输入段名错误不发 PUT、正确发
	- 复核：`recheckMismatch({gen:1,staged:"idle"},{gen:2,staged:"idle"})` true；PUT/trigger 前 mismatch → 弹确认且取消不发请求
	- rollback/revert 确认文案要素（模拟 modal.confirm 断言 content 含关键词「supervisor」「本地编辑」）
- [ ] **Step 2: 跑红 → 实现 → 跑绿**
- [ ] **Step 3: Commit** `feat(system): 配置确认矩阵与并发二元组复核（TDD）`

### Task 13: reload 收敛轮询 / 409 / restart_pending 持久化 / 暂存跨重启文案

**Files:**
- Modify: `web/system/pages/config/config-view.tsx`
- Test: `tests/module/config-reload.test.tsx`

**Interfaces (Consumes):** Task 6 `triggerSystemConfig`/`fetchSystemConfig`；Task 12 confirmReload。
- [ ] **Step 1: 写失败测试**（vi.useFakeTimers）：
	- trigger 成功 → 轮询 GET 至 `workers[].generation` 全等 → 黄条转绿；单 worker 落后 → 保持「worker N 未跟上代」
	- trigger 409（`reload in progress`）→ 头部「换代进行中」、不误报成功
	- restart_pending 含段 → 头部「N 段待重启」徽标；重新 GET 发现 `loaded_at` 变化 → 徽标清除
	- 黄条文案按探针③结论渲染（staged 持久不自动生效、可安全等待；pending 可展开可视化——Task 9/12 断言衔接）
- [ ] **Step 2: 跑红 → 实现 → 跑绿**
- [ ] **Step 3: Commit** `feat(system): reload 收敛轮询/409/待重启持久化（TDD）`

### Task 14: 离开守卫（路由 / 关 tab / 浏览器刷新）

**Files:**
- Modify: `web/system/pages/config/index.tsx`
- Modify: `packages/runtime/src/layout/…/tabbar` 关闭动作处（以 useConfigEditor 的 dirty 态为源；hook 点在计划执行时按 tabs store 实际结构落——守卫函数放 `web/system/pages/config/leave-guard.ts`，tabbar 仅注入一个可选回调，不改 tabs store 形状）
- Test: `tests/module/config-leave-guard.test.tsx`

- [x] **Step 1: 写失败测试**：本地脏 → `leave-guard.shouldBlock()` true；useBlocker 触发确认文案；无脏 → false 不拦
- [x] **Step 2: 跑红 → 实现（React Router `useBlocker` + `beforeunload`；tabbar 回调注入）→ 跑绿**
- [x] **Step 3: Commit** `feat(system): 配置页脏态离开守卫（TDD）`
- [x] **Step 4: Phase P4 小结**：勾选 + 小结段落

---

# Phase P5：审计域 + 抽屉 + 快照恢复 + i18n（TDD）

### Task 15: 模板审计域（表迁移 + service + handler）

**Files:**
- Create: `packages/cli/templates/src/app/api/_platform/migrations/0012__config_audit.sql` + `.mysql.sql` + `.pg.sql`
- Create: `packages/cli/templates/src/app/api/_platform/_shared/service/domain/config-audit.ts`
- Create: `packages/cli/templates/src/app/api/system/config-audit/api.ts`
- Modify: `_platform/seed.sql` + `seed.mysql.sql` + `seed.pg.sql`（`sys_menu` 加 config 行，name `system:menu.config`，对齐 settings 行）
- Test: `packages/cli/templates/tests/config-audit.spec.ts`

**Interfaces (Produces):**
- 表 `sys_config_audit(id, username, action, generation, sha256_before, sha256_after, patch_keys, doc_snapshot, created_at)`
- service：`recordConfigAudit(entry: { username; action; generation; sha256Before; sha256After; patchKeys: string[]; docSnapshot: unknown }, deps): Promise<void>`；`listConfigAudit({ page, size }, deps): Promise<{ rows: AuditRow[]; total: number }>`（deps 注入 dbo，仿 users domain 模式）
- handler：`GET/POST /system/config-audit`（POST 校验 superadmin，仿 settings/obo-audit 守卫）

- [x] **Step 1: 写失败测试**（templates 测试根：`cd packages/cli/templates && pnpm exec vitest run tests/config-audit.spec.ts`；先跑既有套件确认跑法绿）：
	- record → 表内一行、patch_keys JSON 序列化、doc_snapshot 全量
	- list 分页 total 正确；非 superadmin 写拒绝（handler 层负向）
- [x] **Step 2: 跑红 → 实现（迁移三方言 + service + handler + seed 菜单行）→ 跑绿**
- [x] **Step 3: templates `typecheck` 过（`pnpm -C packages/cli/templates typecheck:api`）
- [x] **Step 4: Commit** `feat(templates): sys_config_audit 审计域——迁移/service/handler/菜单 seed（TDD）`

### Task 16: runtime 审计 API + 页面审计抽屉 + 快照恢复

**Files:**
- Modify: `packages/runtime/src/api/platform-config/index.ts`（+`fetchConfigAuditList(page)`、`recordConfigAudit(entry)`）
- Create: `web/system/pages/config/audit-drawer.tsx`
- Modify: `web/system/pages/config/config-view.tsx`（写动作成功后调 recordConfigAudit——before 快照取当前 GET data.doc）
- Test: `tests/module/config-audit-drawer.test.tsx`

**Interfaces (Consumes):** Task 15 handler；Task 6 `rewriteSystemConfigDoc`。

**契约对齐（控制器裁定）：**
- T15 线格式：GET `system/config-audit?page=&size=` → `{ rows: AuditRow[], total }`（snake_case，`created_at` 为 epoch **毫秒**）；POST body camelCase `{ action, generation, sha256Before?, sha256After?, patchKeys?, docSnapshot }`（username 服务端自取）。`confirmRestore` 的 `time` 与 dev fake 审计统一按毫秒对齐。
- 老站点无 `/system/config-audit`（404）：`fetchConfigAuditList` / `recordConfigAudit` 均带 `silentError: true`；调用方 `recordConfigAudit(...).catch(() => {})` 静默吞错，绝不让审计失败拖垮已成功的写动作。
- `docSnapshot` 语义钉：stage 取「暂存后目标 doc」（before doc + 整段 patch 合并）；reload/revert/rollback/restore 取动作后最新 GET `doc`（无新鲜 GET 时回退动作前/快照 doc）；sha 空值展示 `—`；epoch 毫秒渲染。

**BDD 用例表：**

| 场景 | Given | When | Then |
|---|---|---|---|
| API 契约与静默 | 请求打桩 | 调 fetch/record | URL/方法/searchParams 正确且均带 silentError:true；404 reject 不弹 toast |
| 抽屉流水渲染 | 超管 + 2 行审计（含空 sha） | 点「审计与快照」 | 展示 username/动作 Tag/毫秒时间/gen/patch_keys/`sha 前 → 后`（空为 —）+ §6.4 Alert |
| 快照恢复成功 | 抽屉一行 doc_snapshot | 恢复此版本 → 确定 | PUT `_system/config` 整份回写 → 清草稿 + invalidate → POST restore 行 → 抽屉刷新出新行 |
| 恢复前复核拦截 | 服务端代际已变 | 恢复此版本 → 确定恢复 → 取消并发确认 | 零 PUT，抽屉保持打开 |
| 写动作留痕 | stage/reload/revert/rollback 各成功一次 | 执行动作 | 各 record 一次（action/前后 sha/patchKeys 符合契约） |
| 审计失败静默 | record reject 404 | stage 成功 | stage 照常成功、无全局错误 toast |
| 只读门 | 非 superadmin | 渲染配置页 | 无「审计与快照」按钮 |
| 恢复留痕时序（修复轮1） | 审计 POST 延迟 resolve | 恢复此版本成功 | 抽屉 refetch 等审计 POST 落定后才触发 |
| 陈旧缓存回退（修复轮1） | 写后重 GET 失败回退旧缓存 | restore / rollback / reload | 不拿旧缓存冒充写后状态（restore 用 row.doc_snapshot；rollback/reload 用动词返回 gen；reload 超时回退触发前 doc 与空 shaAfter） |
| reload 复核基线（修复轮1） | reload 前 GET 代际变化并确认继续 | 确认 reload | sha256Before 取复核 fresh.sha256 |
| 抽屉分页复位（修复轮1） | 抽屉停留第 2 页 | 恢复成功 / 重开抽屉 | 页码复位第 1 页以展示最新 restore 行 |
| 写失败/取消零留痕（修复轮1） | 四写动词 reject 或确认取消 | 执行动作 | recordConfigAudit 零调用；confirmRestore 时间按毫秒渲染非 1970 |

- [x] **Step 1: 写失败测试**：抽屉渲染流水（username/action/键集/sha 前后）；「恢复此版本」→ 确认框 → 调 rewriteSystemConfigDoc(doc_snapshot) → 审计列表新增 restore 行（mock 断言）；reload/rollback/revert/stage 成功后 record 被调一次
- [x] **Step 2: 跑红 → 实现 → 跑绿**
- [x] **Step 3: Commit** `feat(system): 审计抽屉与快照恢复——写动作留痕（TDD）`

**Task 16 小结（2026-12-15）：**
- **关键过程**：先落 BDD 用例表与 API/抽屉失败测试（跑红），再实现 runtime `fetchConfigAuditList`/`recordConfigAudit`（双 `silentError: true`，调用方 `.catch(() => {})` 静默容错老站点 404）、`RUNTIME_STUB_SOURCE` 同步、`audit-drawer.tsx`（分页 Table + §6.4 限制 Alert + 内联错误态）与 `config-view.tsx` 四写动作留痕及快照恢复流。`confirmRestore` 与 dev fake 审计统一对齐 T15 毫秒时间戳与 camelCase POST 线格式。
- **排障与连带修复**：① 发现 TanStack Query structuralSharing 在深等数据下复用旧引用（`after === before` 既可能是重 GET 失败回退，也可能是数据未变），`refetchConfig` 返回 `{ data, isFresh }` 兼顾黄条乐观置位与审计读取；② reload 收敛后不再多发冗余 GET（直接读 `pollConvergence` 末轮缓存），避免干扰 T13 `loaded_at` 重启探测时序；③ 补齐 T14 遗漏的 `config-editing.test.tsx` / `config-filter.test.tsx` data-router 包装（原 HEAD 即红）。
- **耗时**：约 30 分钟（含红绿循环、reload 回归排查与静态门禁）。
- **修复轮 1**：`recordAudit` 返回吞错 Promise 并在 restore 返回前 await（修抽屉 refetch 竞态）；写后重 GET 失败（`isFresh=false`）时 restore/rollback/reload 分别回退 `row.doc_snapshot` / 动词返回 gen / 触发前 doc 与目标 gen；reload 跨 mismatch 基线改用复核 `fresh`；抽屉关闭与跨页恢复复位第 1 页；补四写动词失败/取消零留痕负向用例与毫秒时间断言。

### Task 17: i18n 补全与一致性

**Files:**
- Modify: `web/system/locales/zh-CN.json`、`en-US.json`
- Modify: `web/system/pages/config/config-filter.ts`、`config-view.tsx`（§4.3 危险键行内 ⓘ）
- Test: `tests/module/config-entry.test.ts`、`config-view.test.tsx`、`config-confirm.test.tsx`、`config-reload.test.tsx`

**现状盘点（T17 前置审计）：** 既有 80 个唯一 `system:config.*` 键（55 个字面量 + 27 个动态 `c()`，25 个仅动态引用）在 zh-CN / en-US 全量齐套（0 缺失、0 冗余）；但 `module-i18n-consistency.test.ts` 仅 grep 字面量 `t("system:...")`，漏掉 `confirm-flows.tsx` 的 `c("...")` 动态键与 `system:config.${...}` 模板拼接。

**BDD 用例表：**

| 场景 | Given | When | Then |
|---|---|---|---|
| 双语键齐套 | `system/locales/zh-CN.json` 与 `en-US.json` | 拍平比较全量 key 路径 | 两侧 key 集完全一致（0 缺失 / 0 多余） |
| 动态键可解析 | `pages/config/*.{ts,tsx}` 中全部字面量 `t("system:...")` 与 `c("...")` 调用 | 对照两份 locale 解析嵌套键 | 每个被引用键在 zh/en 均存在 |
| 危险键行内 ⓘ | `server.port` / `server.host` / `auth.token_ttl` / `tenant.require_signed_claim` / `tenant.enable` | 渲染对应段行 | 标签旁显示 ⓘ 图标，悬停/聚焦出双语风险说明 Tooltip |
| 普通键无 ⓘ | `auth.jwt_secret`、`vars.RELEASE` 等非危险键 | 渲染对应段行 | 不渲染 ⓘ 风险图标 |
| 测试输出洁净 | `config-confirm` / `config-reload` 执行写动作 | 运行 vitest | mock `recordConfigAudit`，stderr 无 `ECONNREFUSED 127.0.0.1:3000` |

- [x] **Step 1**: 补齐全部 `system:config.*` 键双语（含危险键 ⓘ 说明、确认矩阵文案、审计抽屉、空态引导）
- [x] **Step 2**: `pnpm vitest run tests/module/module-i18n-consistency.test.ts` 绿
- [x] **Step 3: Commit** `feat(system): 配置管理 i18n 双语补全`
- [x] **Step 4: Phase P5 小结**：勾选 + 小结段落

**Task 17 小结（2026-12-15）：**
- **关键过程**：先审计 `web/system/pages/config/*.{ts,tsx}` 全部 80 个唯一 `system:config.*` 键（含 `confirm-flows.tsx` 动态 `c("...")` 键），确认既有双语 0 缺失、0 冗余；按 TDD 先补红测（危险键行内 ⓘ Tooltip + `config-entry.test.ts` 双语全量 key 路径齐套与动态 `c()` 键解析钉），再在 `config-filter.ts` 落 `DANGER_KEY_HINTS`（5 个危险键 → i18n key），`config-view.tsx` 行标签旁渲染 `InfoCircleOutlined` + `Tooltip`，zh/en 各补 6 条 `dangerHint*` 文案。连带修复 T16 评审遗留：`config-confirm.test.tsx` / `config-reload.test.tsx` 补 `recordConfigAudit: vi.fn()` mock，消除写动作测试的 `ECONNREFUSED 127.0.0.1:3000` stderr 噪声（`config-view` / `config-leave-guard` 无写动作，核实无噪声）。
- **验证**：`tests/module/config-*` 8 文件 89 例全绿（0 ECONNREFUSED）；`module-i18n-consistency.test.ts` 绿；`pnpm lint` 0 error；`pnpm typecheck` 干净。
- **耗时**：约 8 分钟（含前置审计、TDD 红绿循环与静态门禁）。

---

# Phase P6：全量门禁 + 真机验收

### Task 18: 静态门禁全绿

- [x] **Step 1**: `pnpm lint && pnpm typecheck && pnpm test && pnpm check:circular-deps` 全绿（模板侧 `pnpm -C packages/cli/templates typecheck:api` + templates vitest 一并）
- [x] **Step 2: 修复发现的问题**（如有，逐项 commit）——补 T15 漏重生成的模板 `openapi.json` + `__client` + `host-versions.json` 0.2.204（86bdbea5）
- [x] **Step 3: Commit**（若有修复）`fix(templates): 同步配置审计契约产物与宿主版本锚点`

### Task 19: §7.9 DSN 真机验收

**Files:** 验收修复 + 记录回填本计划 + 设计 §11 变更记录
- [x] **Step 1**: 仓库内 `ojm 0.2.204` fresh init（`$CLAUDE_JOB_DIR/tmp/config-drill`，oj 0.2.2，DSN `sqlite://.../drill-config.sqlite`）起站 9783；`VITE_REAL_API=1 VITE_PROXY_TARGET=http://127.0.0.1:9783 pnpm dev` 起前端 3333
- [x] **Step 2**: Playwright（本机 Chrome 无头，`$CLAUDE_JOB_DIR/tmp/t19-e2e.mjs`）全链绿：菜单进入 → 浏览 5 段 → vars 增 `DRILL_PROBE` 暂存（202）→ reload（确认框全量 pending 清单）→ 收敛转绿（200，写 reload 审计）→ 审计抽屉 stage/reload 双全 → 回滚上一代（200）→ 快照恢复（gen 9，`DRILL_PROBE` 复原）→ `admin` 只读门（无动作条/无审计按钮）
- [x] **Step 3**: 漂移清单核对（0.2.2 实测）：
  - 首代 `sha256` 已为 64 位非空哈希（与 0.1.87 空串不同，「—」兜底仍保留）；
  - **0.2.2 DSN GET 缺位 `loaded_at`**：站点信息原渲染 `1970/1/1`，已修缺位显示「—」；重启探测基线升级为 `loaded_at ?? worker pid 集`；
  - **worker 代际独立递增**：0.2.2 顶层 `generation` 与 `workers[i].generation` 不同步（reload 后顶层 7 / worker 8），收敛判定由 `!== target` 修为 `< target`，消除常驻「worker #0 未跟上代」与「换代进行中」；
  - `apply_status` 实测 `idle | staged`；`rollback` 后 `pending: {}`（不保留，与 fake 一致）；`trigger` 返回 `restart_pending: ["vars"]`（vars 变更重启 worker）；
  - YAML 空态谓词 `dsn_mode !== true` 已由 T9 单测钉住，0.2.2 无独立 YAML 配置变更面。
- [x] **Step 4**: 暂存跨重启复核：暂存 `DRILL_RESTART_PROBE=keepme`（202）后重启 supervisor，`generation` 归零为 0、`apply_status: "staged"`、`committed: null`、`pending.vars.DRILL_RESTART_PROBE: "keepme"`，确认持久且不自动生效。
- [x] **Step 5**: 真机连带修复并提交：
  1. `resolveLoginRoute` 调 `_internalSetRoutes` 仅传 `baseRoutes`，触发 RR 7.18 HMR 树冻结，导致外部 login 模块在场时全站动态路由深链/刷新落 404——改为一次性装入过滤后 base + 全部模块路由，并补回归测试；
  2. `app.tsx` `RouterProvider` 改从 `react-router/dom` 导入，消除守卫 `navigate(..., { flushSync: true })` 失效告警；
  3. `web/system/entry.ts` 父级/配置路由/`requiredRoles` 补 `"superadmin"`（种子 superadmin 仅持 `superadmin` 角色，原被 `roles:["admin"]` 挡在页外）；
  4. reload 审计 `patchKeys` 过滤未变化的 pending 叶子。
  停站清理（9783/3333 进程已停）+ Commit。
- [x] **Step 6: Phase P6 小结**

> **Phase P6 小结（T18–T19，2026-12-15 17:30–21:10，约 3.7h）**：
> T18 静态门禁首轮抓到 T15 漏重生成模板契约产物（`openapi.json`/`__client`/`host-versions.json`），补齐后 lint 0 error、typecheck 0 error、根仓 1266 用例与模板 1361 用例全绿。
> T19 以 ojm 0.2.204 fresh init + oj 0.2.2 真机跑通 Playwright 全链，验证了「单测全绿 ≠ 真机可用」：单测基于 0.1.87 探针假设与全注入 mock，未能发现 RR 7.18 `_internalSetRoutes` 冻结动态路由分支、superadmin 角色不匹配、0.2.2 缺 `loaded_at` 及 worker 代际口径漂移四处真实缺陷；均在真机暴露后按 TDD 最小修复并回填设计变更记录。演练站点与进程已全部清理。

---

# Phase P7：收尾并入

### Task 20: 并入 feat/ojm

- [x] **Step 1**: `git checkout feat/ojm && git merge --no-ff feat/config-management`（合并 8ded352c，52 files +6160/-157，ort 零冲突）
- [x] **Step 2**: 合并后门禁复跑全绿：根仓 175 文件 1281 例（+1 skipped）+ 模板 72 文件 1361 例 + lint 0 error + typecheck/typecheck:api 0 error + circ 0
- [x] **Step 3**: 删除特性分支 `git branch -d feat/config-management`
- [x] **Step 4**: 本计划收尾：任务状态全勾 + 总结段落（关键过程与耗时）+ Commit `docs(plan): 配置管理全阶段收尾总结`

---

## 任务状态表

| Phase | Task | 状态 |
|---|---|---|
| P0 | T1 探针① GET 门禁 | - [x] |
| P0 | T2 探针② merge 语义 + 非字符串 | - [x] |
| P0 | T3 探针③ 暂存跨重启 | - [x] |
| P0/P1 | T4 设计终稿回填 | - [x] |
| P2 | T5 纯函数层 | - [x] |
| P2 | T6 API 域 | - [x] |
| P2 | T7 fake | - [x] |
| P3 | T8 路由+i18n 骨架 | - [x] |
| P3 | T9 浏览视图 | - [x] |
| P3 | T10 搜索/筛选 | - [x] |
| P3 | T10.5 P3 小结 | - [x] |
| P4 | T11 编辑态 | - [x] |
| P4 | T12 确认矩阵+复核 | - [x] |
| P4 | T13 reload 收敛 | - [x] |
| P4 | T14 离开守卫 | - [x] |
| P5 | T15 模板审计域 | - [x] |
| P5 | T16 抽屉+快照恢复 | - [x] |
| P5 | T17 i18n 补全 | - [x] |
| P6 | T18 静态门禁 | - [x] |
| P6 | T19 真机验收 | - [x] |
| P7 | T20 并入 feat/ojm | - [x] |

## 变更记录

- 2026-12-15 15:40 初版（v2 设计稿对齐；P0 三探针含暂存跨重启必答项）。
- 2026-12-15 P0 回填：Global Facts 补 GET 实测字段全集与段级替换事实；Task 5/6/9/13/19 断言与文案按六条裁定（A-F）同步；T1-4 勾选；追加 Phase P0 小结。
- 2026-12-15 22:20 T20 收尾：终审修复轮（F1–F6 六 commits + Minor #1 加固 f9dcd8a6）经复审 CLEAN 后 `--no-ff` 并入 feat/ojm（8ded352c），合并后全量门禁绿；任务状态全勾，Phase P7 小结与全阶段总结入档。
- 2026-12-15 P2 闭环：T5/T6/T7 勾选；追加 Phase P2 小结。
- 2026-12-15 P3 闭环：T8/T9/T10/T10.5 勾选；追加 Phase P3 小结。

## Phase P0 小结（2026-12-15）

- **探针①**：GET 读门禁 = 任意已登录用户 200 开放（admin 与 superadmin 返回无差别，含全量 doc + pending + 元数据）；写面 PUT/POST 仅 superadmin（403 带 roles 自诊）；脱敏仅 3 字段 `******`，`db.default` 等 DSN 原文可见（UI「凭据型叶子」打码缓解 + oj 侧缺口记 upstream 诉求）。
- **探针②**：段级 patch = **整段替换**（单键 patch 静默抹掉同段兄弟键实锤；`mode:"merge"` 被静默忽略；点路径 400）；非字符串 patch（boolean）202 接受并按 JSON 类型保真落库。
- **探针③**：暂存跨进程重启 = **持久可触发**（pending_json + rollout_id 落 `_oj_config`；重启后 `apply_status:"staged"`、不自动生效、POST 触发后正常生效）；`generation` 为进程内计数、重启归零（重启探测改用 loaded_at / workers pid 集）。
- **环境偏差**：站点 vendored oj 实为 0.1.87（`-c` 不收 DSN、端口 9790），改借 oj-wiki-docs 的 oj 0.2.2 二进制完成；0.2.2 登录签发 JWT `roles:[]` → superadmin 写门禁恒 403（缺陷未修，探针按报错口径自签 token 兜底）——真机验收须 fresh init（ojm 0.2.204 模板，roles-in-payload 已修）+ oj 0.2.2 二进制；DSN 模式默认 db 池按 `doc.db.default` 解析，运行时行写入原库（验收须种子 db.default 指向演练库）。
- **耗时**：约 40 分钟（含环境排障）。
- 结论已全部回填设计文档 v3（六条裁定 A-F）与本计划 Global Facts / Task 5 / Task 6 / Task 9 / Task 13 / Task 19。

## Phase P2 小结（2026-12-15）

- **T5 纯函数层**（d8274ade→376cab31，review clean）：flatten/buildSectionPatch（段级替换 + null 删键哨兵）/isDirtyLeaf（类型感知 + masked 触碰判脏）/parseStagedEnvelope（202 msg JSON 专用解析），单测全绿；写侧布尔归一（"true"/"false" 串落布尔）为修复轮补充。
- **T6 API 域**（460d9fb8→9a22bbf5，review clean）：六函数 `#src/api/platform-config`（fetch 带 silentError、putStage 202 专用路径、写动词不带 silentError）；连带补 `packages/cli/src/build/module-def.ts` 10 条 RUNTIME_STUB（防漂移守卫强制）；`config_path?` 可选字段 + 404 负向钉为修复轮补充。
- **T7 fake 状态机**（e8435195）：`fake/platform-config.fake.ts` 按真机线格式模拟——5 段 fixture（文件内自检，编造段/乱序即炸）；PUT ?wait=0 → 202 形变（data 缺位、payload 在 msg JSON 串、`ro-<ts>-<n>`）；整份直传 masked `******` 跳过还原；触发 pending 整段并入 doc（gen+1、restart_pending 含 vars 才返回）、回滚弹上一代 doc 栈（gen 继续递增、栈空 rolled_back=false）、revert 清槽回 idle；DELETE 钉 405「页面不含删段能力」；`/system/config-audit` GET 分页（新流水在前）/POST 追加行（Task 17 复用）。冒烟 26 断言全绿（esbuild bundle + node 直调 response 闭包），途中抓出并修复「触发原位改 doc 污染上一代栈」别名缺陷（push 前克隆）。
- **耗时**：T5/T6 见各自报告；T7 约 25 分钟（含冒烟脚本与别名缺陷排查）。
- **带去 P3+ 的契约钉**：fake 202 形态与 T6 `parseStagedEnvelope` 对齐（勿改 data）；pending 按段整段暂存、同段覆盖他段保留；页面对 `rolled_back:false`/`unchanged:true` 需有消费分支。

## Phase P3 小结（2026-12-15）

- **T8 路由与 i18n 骨架**（35383557→38d05652，review clean）：`/system/config` 路由 + `system:config.*` 首批 i18n 键（zh/en）；parked info×2（骨架 fs 断言脆、entry 直接 import 对顶层副作用敏感）。
- **T9 浏览视图**（b141c98e→0d0d11bf，review clean，fix×2）：左段目录（危险段 ⚠）+ 右单段只读表单（§4.1 类型映射全禁用）+ 只读门 + YAML/404/403 分流（silentError 防双报）+ 站点信息折叠区；修复轮1 落 Ruling D 的 DSN 凭据叶打码（scheme 保留/userinfo→`***`/host 保留），修复轮2 加固正则（scheme 大小写 i flag + `lastIndexOf("@")` 防密码残余回显）+ workers/loaded_at 缺位兜底；composite 内嵌 DSN 不打码 deferred→T11（credential kind 升级时覆盖）。
- **T10 搜索与只看已修改**（0d0d11bf→63a2539b）：`config-filter.ts` 纯函数（`filterLeaves` 匹配 key 路径 + 非脱敏值、大小写不敏感、query trim；masked 值不作搜索源——防 `******` 误命中且不泄露；DSN 叶按打码后形态匹配——明文凭据段不可搜、host/db 仍可搜；composite 以 JSON 串为源）+ `getDirtyPaths(): Set<string>` 预留接口（T11 编辑态落地前恒空集）；视图接搜索框（纯前端无防抖）/段命中数徽标 `(N)`/命中子串 `<mark>` 高亮（保原大小写）/选中段零命中自动落到首个命中段/无命中空态 + 清除按钮/「只看已修改」Checkbox（空集行为钉死，文案接线 T11）。测试 9 项（5 单元 + 4 组件）先红后绿；连带把 `displayValue` 迁入 config-filter.ts（react-refresh/only-export-components 门禁要求非组件导出独立文件）。
- **P3 状态**：T8/T9/T10 全部完成；遗留 parked 项已逐条记 progress.md，P4（T11 编辑态）自 `getDirtyPaths`/整段 patch 契约钉接续。
- **耗时**：T10 约 15 分钟（含 react-refresh 拆文件返工）；T8/T9 见各自报告。

## Phase P4 小结（2026-12-15）

- **T11 编辑态**（d939b752→f90aedfa，review clean，fix×1）：`useConfigEditor` 覆盖层 + 脏标/还原/vars 增删键/保存暂存；只看已修改×搜索改交集；`getDirtyPaths` 升 `Map<section, Set<path>>`；修复幻影脏项、首脏行 scrollIntoView、hooks 顺序崩溃与暂存乐观 hint。
- **T12 确认矩阵与并发复核**（7fedecdc，review clean）：`confirm-flows.tsx` 六确认流 + `(generation, apply_status)` 二元组复核（PUT/reload 前，复核 GET 失败放行且注释如实）；裁定取消=零写请求（GET 建清单必需）、stage↔trigger 不二次复核、多危险段字典序锚点。
- **T13 reload 收敛与外部代际**（ccb6982f，review clean）：1.5s×10 轮询至 workers generation 全等转绿，超时/落后保留警示；409 换代进行中、restart_pending 持久化与 loaded_at 重启探测；外部代际草稿弹窗（保留/丢弃，丢弃中止当前写）。
- **T14 离开守卫**（本提交）：`leave-guard.ts` 三路守卫（useBlocker 路由离开、tabs store `beforeClose` 关 tab + 新增 `runBeforeClose` 把守 tabbar 刷新丢 KeepAlive 节点、beforeunload），确认离开同步落 dirtyRef 防二次弹窗、卸载条件清理防幽灵 tab；并落 T13 三处 discard 后 stagedHint 重算与 409 注释修正。
- **耗时**：T14 约 30 分钟（含子代理 429 中断后控制器接手验证与 lint 修复）；T11–T13 见各自报告。

## Phase P5 小结（2026-12-15）

- **T15 模板审计域**（03878557→f75f9f19，review clean，补防伪冒归属与参数负向用例）：`sys_config_audit` 三方言迁移 + `_platform/schema.yaml` / `manifest.yaml` / `config.yaml` `tenant.shared_allow` 装配声明 + `config-audit.ts` service + `GET/POST /system/config-audit` handler（双端点 `assertSuperAdmin`，username 服务端回填）；按 Ruling G 不改 seed。templates 72 文件 1361 例、CLI 77 文件 792 例全绿。
- **T16 runtime 审计 API + 抽屉与快照恢复**（456e3300→25313aa3，review clean，fix×1）：`fetchConfigAuditList` / `recordConfigAudit`（双 `silentError` + 调用方静默吞错容错老站点 404）；`audit-drawer.tsx` 分页流水 + §6.4 限制提示 + 内联错误态；stage/reload/revert/rollback/restore 五动作留痕与快照整份回写。修复轮1 闭环审计 POST 竞态、`refetchConfig` `isFresh` 防陈旧缓存冒充写后状态、reload 跨 mismatch 基线取复核 fresh、抽屉分页复位与写失败零留痕负向钉。
- **T17 i18n 补全与危险键 ⓘ**（本提交）：既有 80 个 `system:config.*` 键审计零缺失，新增动态 `c()` 键与双语全量齐套回归测试；落 §4.3 危险键行内 ⓘ 风险说明（5 键 × 双语）；清理 T16 写动作测试 `recordConfigAudit` 未 mock 导致的 `ECONNREFUSED` stderr 噪声。
- **耗时**：T15 约 10 分钟，T16 约 30 分钟，T17 约 8 分钟（不含各轮评审等待）。

## Phase P7 小结（2026-12-15）

- **终审**：全分支终审（opus，范围 `7c713180..ac9c746f` 28 commits）verdict "With fixes"（0 Critical / 4 Important / 5 Minor）。裁定：4 Important 全修（回滚清草稿+fake pending 对齐 / `{staged:false}` 拦截 / 审计快照脱敏+恢复密钥不回退提示 / 暂存黄条展开 pending 明细），Minor #1 写防重入、#2 空 workers 收敛兜底、#5 upstream 诉求文档顺手修；Minor #3 维持 T12 裁定（reload 确认框已列全量清单）、#4 维持 parked。
- **修复轮**：单轮修复 F1–F6 六 commits（`8b4cd825..91ce32c2`，先红后绿），范围化复审 verdict CLEAN（6/6 ADDRESSED、无 Important 级新破坏）；复审 Minor #1（DSN 模式 reload/revert/rollback/restore 审计快照行落明文 DSN——终审 Important #3 同族）裁定顺手修（`f9dcd8a6` 四处一行级包 `maskAuditSnapshot` + 文档缓解表述校正）；Minor #2（no-op 回滚清草稿）parked（真机不可达）。修复轮 1 因上游配额 429 零副作用夭折，重派轮 2 完成。
- **合并与门禁**：`--no-ff` 并入 feat/ojm（merge `8ded352c`，52 files +6160/-157，ort 零冲突）；合并后全量门禁绿——根仓 175 文件 1281 例（+1 skipped，较基线 +15 为修复轮新增）+ 模板 72 文件 1361 例 + lint 0 error（7 warning 既有）+ typecheck / typecheck:api 0 error + circ 0。特性分支已删。
- **耗时**：约 1.2h（21:10–22:20，含 429 中断重派与两轮评审等待）。

## 全阶段总结（2026-12-15）

**交付**：系统管理新增「配置管理」——VS Code 风格左段目录+搜索+右侧单段表单；只读基准层 + 管理员暂存覆盖层（reload 换代生效、可回滚）；浏览/搜索/编辑/暂存/触发/回滚/审计抽屉/快照恢复全链；`#src/api/platform-config` 六函数域 + 段级替换纯函数层 + fake 状态机；模板侧 `sys_config_audit` 三方言迁移 + `system/config-audit` 双端点。合计 52 files +6160/-157、35 个特性 commit，ojm 0.2.204（runtime dist + shell-dist 已随 bump 重建，lockstep 产物就绪）。

**耗时**（2026-12-15 15:27 设计稿起 → 22:20 并入完成，约 6.9h，不含各轮评审等待）：P0 探针约 40min（含环境排障）→ P2 T7 约 25min → P3 T10 约 15min → P4 T14 约 30min（含 429 中断控制器接手）→ P5 T15/16/17 约 10/30/8min → P6 真机验收约 3.7h → P7 终审修复+合并约 1.2h；T5/T6/T8/T9/T11–T13 耗时见各任务报告。

**关键过程与教训**：
- 先探针后编码：P0 三探针产出六条裁定（A–F），段级替换、GET 开放含 pending、暂存跨重启持久、generation 进程内计数等真机事实直接改写设计，避免按假设实现后返工。
- 「单测全绿 ≠ 真机可用」（P6 核心教训）：RR 7.18 `_internalSetRoutes` HMR 分支冻结致全站动态路由 404、superadmin 单角色不匹配、0.2.2 缺 `loaded_at`、worker 代际独立递增四处缺陷均只在真机暴露——TDD 全绿后仍需真机验收兜底。
- 终审闭环：全分支终审 4 Important 全修 + 复审 CLEAN + 同族安全 Minor 一并加固；安全语义（明文凭据不得落审计表任何一行）作为修复口径由修复者同形外推到全部审计行。

**裁定链**：Ruling A–L 共 12 条，全程记于 SDD 账本（`.superpowers/sdd/20261215-1540-config-management-plan/progress.md`，workspace 已按流程清理后以本节与本变更记录为准）。

**遗留（parked / upstream）**：
- no-op 回滚清草稿+记审计：真机 oj 生命周期内不可达（回滚仅限本 supervisor 生命周期且有 prev），确认框文案已声明——parked。
- `maskAuditSnapshot` 单层叶子口径：嵌套对象内密钥名键不在范围，当前契约无此形态，上游扩展时需同步。
- oj upstream 三缺口（服务端配置审计持久化 / GET DSN 凭据脱敏 / GET 读门禁开放）：已记 `docs/migration/oj-requirement-config-audit-and-masking.md` 含当前缓解与建议采纳形态。
