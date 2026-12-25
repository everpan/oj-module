# packages/cli 评审 G-6 行为缺陷全量修复计划（round1）

- 日期：2026-12-25 10:25
- 分支：`fix/cli-review-g6-defects`（基线 `chore/cli-project-review` HEAD `e772bb64`，已含 OPT-1~OPT-8 零行为变更重构）
- 上游依据：用户指令 `fix all`，承接 `docs/plans/20261225-0937-cli-project-review-plan.md` 第 5.2 节全部 21 行 G-6 行为缺陷清单（去重合并自 fs/site/uc 三份评审报告 B 节），以及其中点名的假绿测试。
- 本轮性质：**缺陷修复（允许改变有缺陷的可观测行为）**，不再受 G-6「不改变原有功能」约束；但不引入未要求的新特性、新配置项或数据表迁移（Ponytail 最小完整修复）。

## 1. 范围、边界与统一口径决策

### 1.1 纳入范围

计划 5.2 节全部 21 行，拆分为下表 28 个可独立验收的修复项（`G6-01`~`G6-28`）。其中多报告重复项（XFF、`explainError`、CSV）各只修一次、共用一组用例。

### 1.2 明确不在本轮范围（取舍说明）

| 项 | 不纳入原因 |
| --- | --- |
| perf 报告 B 节 7 条「有收益但改变时序/并发/新鲜度」建议 | 属于性能/并发权衡而非功能缺陷，且不在 5.2 G-6 表中 |
| 各报告 C 节「刻意独立/误合并有害」项 | 评审已证实为刻意边界（如 C-1 强制改密页与改密卡收尾责任不同） |
| `init` 已有 `package.json` 的非空工程在无 `--yes` 时拒绝 | 保留防覆盖安全门禁与既有测试 `tests/cli/init.test.ts` 契约；只修 help/报错矛盾文案与「上次未完成（无 `package.json`）残留不可重入」 |
| 站点管理页 `FRAMEWORK_MODULES` 只显示 `framework` 模块 | 页面定位即站点基础设置；修 `label_key`/`group_label_key` 断链本身，不放开非 framework 设置项 |
| 可信代理跳数配置项（trusted proxy 新配置） | 属新增配置特性；本轮用与代理 `append` 模式一致的「XFF 最右非空段」规则消除伪造左段绕过，并在注释标注 `shortcut` 边界 |
| `bot/csv.ts` 前端 `toCsv` 的字节格式（RFC4180 + CRLF、无 BOM） | 已被 OPT-8 表征测试钉住且本身合规；后端导出/导入向其对齐，避免跨层 import 与双向 churn |
| 5.2 未列的杂项（如 `oj-config` ENOENT 文案、`org.ts` 死代码 `buildTree`） | 不在 `fix all` 锚定的 5.2 表内，不顺手扩 scope |

### 1.3 关键口径决策汇总

1. **强制改密（B-01）**：采用 `useAuthStore.getState().logout()`（`try { await logout() } finally { navigate("/login") }`）——与 `my-profile/index.tsx` 同模式；`logout` 内部 `finally` 已保证本地 `reset()` 清空 token（即使悬挂期登出接口 403 也不残留会话），不采用落盘后端的 TokenBundle 以保持页面「回登录页重新认证」既定语义。
2. **菜单覆盖 JSON 行（B-02）**：`listSettings` 排除 `type === "json"` 内部状态行；`updateSetting` 对 `type === "json"` 的键直接 `fail(400, ...)` 拒绝（引导走菜单覆盖受控接口）；前端设置页过滤条件补 `item.type !== "json"` 双保险。不动菜单覆盖正常读写。
3. **自定义角色跨租户写（site B-1）**：非 `builtin` 的自定义角色（`custom.*`）`createRole`/`updateBindings`/`deleteRole` 在 service 层加 `assertSuperAdmin()`（`access.ts:147` 已有），拒绝租户 `admin` 跨租户串改/删全局共享角色；`builtin` 角色绑定调整维持既有 `assertSystemAdmin`（AC1-18 设计，`rbac-roles.spec.ts` 已锁）。不建表、不迁移。
4. **XFF 限速口径（site B-3 / uc B-10）**：统一「大小写不敏感读 `x-forwarded-for`，按逗号拆分取**最右非空段**并 trim；无 XFF 取 `x-real-ip`（同大小写不敏感）；仍无取 `"unknown"`」。代理 `append` 模式下最右段由最外层代理写入（客户端轮换左侧伪造段不再改变限速键）。`login-throttle.ts` 与 `publish/api.ts` 共用同一提取规则（若 `auth`/`publish` manifest 依赖方向允许则共用纯函数，否则各自 3 行实现 + 对拍测试钉死一致，严禁违反 S008 引入模块依赖环），同步修正 `publish/api.ts` 「首段同口径」旧注释。
5. **`isMain: false`（B-03）**：先读 `org.ts` `setMainDepartment`/成员新增逻辑确认 `is_main` 维护方式与冗余字段；若成员模型允许 `is_main=0`（非主成员即为 0），`patch.isMain !== undefined` 时按 `setMainDepartment` 同款维护方式写入 `is_main`（含必要冗余字段同步），不再用 `if (patch.isMain)` 吞 `false`；若存在「每用户必须恰 1 主部门」硬约束，则明确 400 且前端禁止取消。实现代理须在结果中写明核实结论。
6. **CSV 契约（site B-6 / uc B-06）**：后端新增唯一纯 CSV 编解码模块（如 `_shared/csv.ts`）导出 `parseCsv`（RFC4180 引号/双引号转义、支持字段内换行、返回每条记录起始物理行号 1 起、空记录跳过但保留物理行号偏移）与 `stringifyCsv`（字段含 `,` `"` `\r` `\n` 时加双引号并双写引号、CRLF 拼接，与前端 `toCsv` 规则一致）。Bot 绑定后端导出与 OBO 审计后端导出统一用 `stringifyCsv`；`importBindings` 用 `parseCsv`，报错行号用原始物理行号，表头仍逐字校验 `provider,external_sub,user_id`，兼容外部可能带的 UTF-8 BOM（首格剥 BOM 后比对表头）。前端 OBO 导出修复 `pageSize:1_000_000` 被 `max_limit` 截断风险：核实列表接口分页上限后改为分页循环拉齐 `total` 再走 `toCsv`/`downloadCsv`（若发现后端已有可直接鉴权下载的 `/export` 且改动更小亦可，但优先不改鉴权下载链路）。
7. **`deploy` 位置参数（B-07）**：保留 `ojm deploy`（当前目录首装）、`ojm deploy <dir>`（首装简写）、`ojm deploy update [dir]`（升级）三种合法形态。当同时给出两个位置参数且第一个不是 `update`（如 `deploy updtae ./mysite` 或 `deploy ./site extra-dir`），或子命令后多余位置参数超出声明数量时，抛 `UsageError`（exit 2）并在消息中提示合法形态与「是否想执行 `ojm deploy update`」。`usage.ts` `deploy` detail/`subsParent` 文案同步写清。单个裸词首装目录的固有歧义在计划中如实记录为保留简写的代价。
8. **`init` 文案与重入（B-08）**：`usage.ts` detail 与 `init.ts` 非空报错改为真实描述（空目录直接初始化；非空需 `--yes`，会覆盖模板内文件并清理保护根多余文件，升级刷新模板前应先备份/提交本地修改）；非空报错改抛 `UsageError`（exit 2，若既有测试仅断言文案/message 则保持 message 关键子串兼容，若断言普通 Error 类则同步更新该测试断言为 UsageError）。重入豁免：目标目录**无 `package.json`**（上次 `init` 未完成）时允许不带 `--yes` 继续，以**补缺不覆盖**（`copyTemplates(..., false)`）模式重跑；installer 等中途失败时的错误提示附带「目录已部分初始化，可直接重跑原命令补缺，或加 `--yes` 覆盖重来」。已有 `package.json` 的非空工程仍拒绝无 `--yes` 重跑。
9. **回滚完整性（B-09）**：`deploy.ts` `TOP_FILES` 增补 `"global.d.ts"`、`"tsconfig.paths.json"`；`restoreBackup` 在 `manifest.distBackedUp` 为 false 且当前存在 `dist/` 时删除残留 `dist/`（回滚后不再谎报完整恢复却留半成品 `dist`）。`update.ts`/`deploy.ts` 共用回滚逻辑已收敛，改一处生效两处。
10. **`--json` 信封（B-14）**：新增纯函数解析 argv 归因：先识别首位置参数对应的 `HelpEntry`（`usage.ts` `HELP_GROUPS`），再按该 `def.options` 中各 `option.raw` 是否含 `<...>`/`[...]` 值占位跳过带值选项的参数，得出真实位置参数序列；若 `def.subs` 含第二位置参数对应子键（`config`/`trust`/`registry` 等）则 `command` 取 `<cmd> <sub>`（如 `"config ls"`、`"registry sign"`），否则取首位置命令名（如 `"view"`）。仅当 `def.options` 声明了 `--json` 时 `reportCliError` 才输出失败 JSON 信封到 stdout（修复 `build --json` 未知选项污染 stdout）；`reportUnknownCommand` 的既有「未知命令 + `--json` 输出一行信封」承诺保持不变。导出该纯函数以便直接单测（保留 `reportCliError` 原签名）。
11. **签名身份错误码（fs B3）**：缺 `--id`、内存 PEM 缺 `--id`、自定义 `--key` 缺 `--id`、`key_id` 命名空间非法、缺 registry-id 等**参数用法错误**在 `publish.ts`、`sign.ts`、`market/publish.ts` 三处统一抛 `UsageError`（exit 2）；私钥文件不存在维持/统一为业务 `Error`（exit 1，三处已一致或对齐）。
12. **`dev --port`（fs B6）**：`dev` 的端口整数判断由 `Number.isFinite` 改为与 `preview` 一致的 `Number.isInteger(portArg) && portArg > 0`，非法值仍按现状回落默认端口（不改为报错，避免额外退出码破坏）。
13. **`readLedger`（fs B4）**：`JSON.parse` 成功但结果非「非 null 非数组对象」或 `max_seq` 非整数时返回 `"corrupt"`（走 `revocations_not_monotonic` fail-closed 分支），不再被 `asRecord` 抛成 `UsageError`；数字字符串等宽松转换一并收紧为 `Number.isInteger(r.max_seq)`。
14. **`site_title`（B-15）**：统一「trim 后非空为新标题，空串/纯空格恢复默认标题」：后端 `updateSetting` 对 `framework.site_title` 存 `String(value ?? "").trim()`；runtime `global.ts` `setSiteTitle` 在 trim 后为空时把 `siteTitle` 重置为构建默认标题（与紧邻 `setHomePath` 空串重置默认模式一致，需先读 `global.ts` 确认默认常量）；`login.tsx` `document.title` 在 `r.site_title` trim 为空时回落默认标题（而非忽略不管或赋空白）；`host.tsx:365` 既有 trim 判断在 `setSiteTitle` 新语义下保持一致。改 `packages/runtime` 后由主线程重建 `shell-dist`。
15. **Shell 首页回落（B-04）**：`ShellHomeRedirect` 的 fallback 改为「路由表中存在 `/home` 时用 `/home`，否则才用 `hostRoutes[0]?.path ?? "/home"`」，与自身注释及 PRD `20261225-0844-site-home-path-design.md` 需求 2/3 对齐。改 `host.tsx` 后由主线程重建 `shell-dist`。

## 2. 28 项缺陷修复与 BDD 验收清单

> 状态列完成后勾选；全部测试标题中文开头（规避 ESLint 把英文大写缩写改小写），多条件断言用 `it.each` 数据表格。

| 编号 | 原出处 / 优先级 | 修复点（目标文件） | BDD Given / When / Then 要点 | 状态 |
| --- | --- | --- | --- | --- |
| G6-01 | uc B-01 / P1 | 强制改密成功清本地会话（`templates/src/app/web/login/pages/change-password.tsx`） | Given 用户已登录（store 有旧 token）；When 改密接口成功；Then 调用 auth store `logout`（清空本地 token）并跳转 `/login` 不被弹回首页。Given 改密接口失败；When reject；Then 不登出不跳转，页面展示错误 | [x] |
| G6-02 | uc B-02 / P1 | 菜单覆盖 JSON 行隔离（`settings.ts`、设置页前端过滤） | Given `sys_setting` 有 `framework.menu_overrides`（`type:"json"`）与普通项；When `listSettings`；Then 不含 JSON 内部行。When 直接 `updateSetting("framework.menu_overrides", "abc")`；Then 抛 400 且 DB 原值与 `getMenuOverrides` 不变。Given 普通设置项；When 正常更新；Then 行为不变 | [x] |
| G6-03 | site B-1 / P1 | 自定义角色跨租户写门禁（`roles.ts`） | Given 当前用户仅含租户 `admin` 角色（非 superadmin）；When 调 `createRole` / 对自定义角色 `updateBindings` / `deleteRole`；Then 抛 403（deny），DB 角色与绑定零变更。Given `superadmin`；When 同样操作；Then 成功。Given 租户 `admin` 调整既有 `builtin` 角色绑定；When 调 `updateBindings`；Then 仍按原契约放行（既有测试不红） | [x] |
| G6-04 | site B-2 / P2 | 6 处全量查询 `allRows`（`roles.ts` `listPermissions`/`assertCodesExist`、`solutions/api.ts` 3 处、`oj-market/api/api.ts` `journalHeads`） | Given 预置 >100 行（如 105 个权限点 / 105 条非废弃方案路由 / 105 模块迁移头）；When 分别调对应接口/函数；Then 返回/校验覆盖全部 105 行，无截断漏项；`assertCodesExist` 传 105 个有效 code 不报错 | [x] |
| G6-05 | uc B-04 / P2 | Shell 首页兜底 `/home`（`shell/src/host.tsx`）+ 修 `tests/shell/host-home-path.test.ts` 假绿 | Given `hostRoutes[0].path === "/other"` 且表中存在 `/home`；When 配置为空或配置的 home 不可达触发兜底；Then 落到 `/home` 而非 `/other`。Given 路由表无 `/home` 的外部工程；When 兜底；Then 落 `hostRoutes[0]?.path`。测试改为真实行为断言（禁止只 `toContain` 锁错源码），不再含锁 `hostRoutes[0]?.path` 无条件兜底的断言 | [x] |
| G6-06 | site B-3 + uc B-10 / P2 | 登录限速 XFF 提取（`login-throttle.ts`、`publish/api.ts`） | Given XFF 为 `"1.2.3.4, 10.0.0.1"`、`"5.5.5.5, 10.0.0.1"`；When 提取限速 IP；Then 两次均为 `"10.0.0.1"`（键稳定）。Given `X-Real-Ip` 大小写混合 header 键、纯 IP XFF、缺所有头；When 提取；Then 分别得 real-ip、纯 IP、`"unknown"`。Given 同一真实尾段轮换左段连续 30 次登录失败；When 触发 `guardLoginThrottle`；Then 命中同一 IP 限速计数（与 `publish` 同口径对拍一致） | [x] |
| G6-07 | uc B-03 / P2 | `updateMember` `isMain:false`（`org.ts`） | Given 成员当前 `is_main=1`；When `updateMember` 传 `{ isMain: false }`；Then DB 主部门标记真实更新（或存在唯一主部门硬约束时明确 400 而非假成功），返回值与审计 detail 不再假成功；`isMain:true`、`isLeader:false`、`orderNo:0` 行为正确 | [x] |
| G6-08 | uc B-05 / P2 | `moveDepartment` 目标父存在校验（`org.ts`） | Given 本地部门 A 欲移动到 `parentId=999999`（不存在或已软删）；When 调 `moveDepartment`；Then 返回 404，A 的 `parent_id` 不变、审计不记成功。Given `parentId` 移到合法根（null）或存在未删父部门；When 移动；Then 正常成功；自挂与子孙环仍拒绝 | [x] |
| G6-09 | site B-6 + uc B-06 / P2 | CSV 导出/导入统一与行号（后端新 CSV 模块、`bot.ts`、`bot-binding/export/api.ts`、`obo-audit/export/api.ts`、`OboAudit.tsx`） | Given 字段含英文逗号/双引号/换行（如 `external_sub="a,b"`）经导出或 `stringifyCsv` 生成 CSV；When 交 `importBindings`；Then 原值完整解析回导成功。Given CSV 为表头后第 2 行空行、第 3 行缺列坏行、第 4 行有效行；When 导入；Then `skipped` 报 `line 3`（原始物理行号），第 4 行正常入库。Given 带 BOM 表头；When 导入；Then 表头识别通过。OBO 前端导出在 >`max_limit`（如 1200 条）数据下能拉齐全部条数生成 CSV | [x] |
| G6-10 | uc B-07 / P2 | `deploy` 子命令与多余位置参数（`cli.ts`、`usage.ts`） | Given argv 解析到 `deploy` action：`(sub="updtae", dir="./mysite")` 或 `(sub="./site", dir="extra")` 或 `update` 带多余第 3 位置参数；When 执行；Then 抛 `UsageError`（exit 2），`deployProject`/`updateDeployment` 均未被调用，错误消息提示 `deploy [dir]` 与 `deploy update [dir]`。Given `sub="update", dir="mysite"`、`sub=undefined`、`sub="./site"`；When 执行；Then 分别正确走升级、当前目录首装、指定目录首装 | [x] |
| G6-11 | uc B-08 / P2 | `init` help/报错一致与失败残留可重入（`init.ts`、`usage.ts`） | Given 已有 `package.json` 的非空目录且无 `yes`；When `initProject`；Then 拒绝并抛 `UsageError`，文案不再自称「不会覆盖/幂等补缺」，明确需 `--yes` 且提示会覆盖。Given 上次失败留下的含 `src/` 但无 `package.json` 非空目录且无 `yes`；When 重跑 `initProject`（注入假 `ojInstaller` 成功桩）；Then 以补缺模式跑通并写出 `package.json`，已存在文件不被覆盖。Given 首次 `ojInstaller` 抛网络错；When 检查抛出的错误消息；Then 含「可直接重跑原命令补缺 / --yes」指引。`usage.ts` detail 同步真实语义 | [x] |
| G6-12 | uc B-09 / P2 | 回滚覆盖根文件与残留 `dist`（`deploy.ts`） | Given 升级前根 `global.d.ts`/`tsconfig.paths.json` 为旧内容且无 `dist/`；When 升级中 `init` 改写两文件、`build` 创建 `dist/partial.js` 后抛错触发回滚；Then 回滚后两文件恢复旧内容、`dist/` 被清理不存在，错误消息如实。Given 升级前已有 `dist/`（`distBackedUp=true`）；When 回滚；Then 原 `dist` 内容恢复。补入 `TOP_FILES` 后确认备份 tar/清单测试同步通过 | [x] |
| G6-13 | fs B1 / P2 | `registry import --site` YAML 解析（`registry-import.ts` `resolveTarget`/`extractMounts`） | Given `config.yaml` 中 `prefix: "/cdn"`（带双引号）、`web: "../cdn"`（相对 config 目录）且含行尾注释与其他 mounts 块；When 解析目标目录；Then 识别出 `/cdn` 不抛 `static_mount_missing`，返回 `path.resolve(dirname(configPath), "../cdn")` 下的 registry 绝对路径（不随 `process.cwd()` 漂移）。Given 真缺 `/cdn` mount；When 解析；Then 仍报 `static_mount_missing` | [x] |
| G6-14 | fs B2 / P2 | prerelease 包名拆分（`market/verify.ts`） | Given tgz 文件名 `demo-1.0.0-beta.1.tgz`、`demo-2.0.0-rc.1.tgz`；When `verifyMarket` 包级验签与报告版本读取；Then 切出 `name="demo"`、`version="1.0.0-beta.1"`（与 `sign.ts` canonical 一致），验签不再假阴性，普通 `demo-1.0.0.tgz` 仍正确 | [x] |
| G6-15 | site B-4 + uc B-11 / P3 | `explainError` 判序（`web/system/pages/errors.ts`、按需查 `settings/index.tsx`） | Given 后端 403 `msg="password change required"`（及带 `data.code="must_change"`）；When `explainError`；Then 返回 `system:err.mustChange.title` 而非通用 `forbidden`。Given 普通 403 `forbidden`；When `explainError`；Then 仍返回 `system:err.forbidden`。若 `ForbiddenPanel` 内部已先判 `isMustChange` 则不为改而改 | [x] |
| G6-16 | uc B-12 / P3 | `roleLabel` 空串回退（`role-label.ts`） | Given 行 `title=""`（或 `"   "`）、`title_key=null`、`name="custom.foo"`；When `roleLabel`；Then 回退返回 `custom.foo`。Given `title="自定义"` 或 `title=null`；When 调用；Then 分别返回 `title` 或回退 `name`（既有 `users-roles-display.test.ts` 只许 WP-C 按新预期同步） | [x] |
| G6-17 | uc B-13 / P3 | `jsonSchemaToSample` 遵守 `maximum`（`json-schema-sample.ts`）+ 修 `contract-mock.test.ts` F4 假绿 | Given `{type:"number", maximum:0}`、`{type:"integer", maximum:0}`、`{type:"number", minimum:-10, maximum:-5}`；When 生成示例；Then 结果满足 `<= maximum` 且在 `>= minimum` 区间内（如 `0`、`0`、区间 `[-10,-5]` 内整数/数值）。Given `maximum` 缺省；Then 维持原 `minimum ?? 1` 逻辑。`contract-mock.test.ts` F4 改用 `maximum:0` 并断言 `<= 0`（旧代码必红） | [x] |
| G6-18 | uc B-14 / P3 | `--json` 信封 `command` 归因与命令范围（`cli.ts`） | Given `["config","ls","--json"]`、`["view","--user","bob","--pass","x","@acme/demo","--json"]`；When 调命令归因解析与 `reportCliError`；Then `command` 分别为 `"config ls"` 与 `"view"`（绝不出现 `"bob"`）。Given `["build","--json"]` 触发未知选项错误；When `reportCliError`；Then stdout 无 JSON 输出，stderr 有人话且 exit 为 2。Given `registry sign ... --json` 业务失败；Then 输出 `command:"registry sign"` 失败信封 | [x] |
| G6-19 | uc B-15 / P3 | `site_title` 空白三处一致（`settings.ts`、`packages/runtime/src/store/global.ts`、`login.tsx`） | Given `PUT settings` 写 `site_title` 为 `"  我的站  "` / `"   "` / `""`；When 保存并分别读取当页 store、登录接口返回与登录页 `document.title`、重启宿主注入；Then 有标题时三处均为 trim 后标题，空白时 DB 存 `""`、当页 store 重置为默认标题、登录页 `document.title` 与重启后均为默认标题（四处一致，不再空白或残留旧标题） | [x] |
| G6-20 | fs B3 / P3 | 签名身份参数错误统一 `UsageError`（`publish.ts`、`sign.ts`、`market/publish.ts`） | Given 内存 PEM/自定义 `--key` 缺 `--id`、缺签名身份、`key_id` 非法命名空间、缺 registry-id；When 分别调三条路径的身份解析；Then 全部抛 `UsageError`（exit 2）且保留原错误 message 关键文案。Given 私钥文件不存在；When 调用；Then 抛非 `UsageError` 的业务错误（exit 1）。既有测试若锁旧 exit 1 同步改预期 | [x] |
| G6-21 | fs B4 / P3 | `readLedger` 非对象归 `corrupt`（`registry-import.ts`） | Given 账本文件内容为 `[]`、`null`、`"oops"`、`123`、`{"max_seq":"3"}`、`{"max_seq":1.5}`；When `readLedger` / 触发 `registry import` 吊销护栏；Then 识别为 `"corrupt"`，对外报 `RegistryImportError` 的 `revocations_not_monotonic`（exit 1）而非 `UsageError`（exit 2）。Given 合法账本；Then 正常单调判断通过 | [x] |
| G6-22 | fs B6 / P3 | `dev --port` 整数口径（`cli.ts`） | Given `--port 5174.5`；When 走 `dev` action；Then 与 `preview` 一致判定非整数并回落默认 `5174`（不把小数端口传给 `devServer`）。Given `--port 3000`；Then 透传 `3000`；非法/负值/0 仍回落 `5174` | [x] |
| G6-23 | site B-5 + uc 简记1 / P3 | settings `label_key`/`group_label_key` 契约与消费（`settings/api.ts`、`settings.ts`、设置页） | Given service 返回组 `{group, label_key, items:[{..., group_label_key}]}`；When 生成 `.response` 契约并经 `__client` zod `safeParse`；Then 组 `label_key` 与 item `group_label_key` 均不被剥离。Given 同组第一行 `group_label_key=""`、后续行非空；When `listSettings`；Then 组 `label_key` 取首个非空值。设置页组标题优先消费 `label_key`（空则回落 `system:setting.group.${g.group}`） | [x] |
| G6-24 | site B-9 / P3 | `.schema` 描述对齐实现（`departments/api.ts`、`users/api.ts`） | Given 实现按 `order_no desc` 与 `UNIQUE(tenant_id, username)`；When 检查 handler `.schema` 描述及再生成后的 `openapi.json`；Then `orderNo` 描述改为「值越大越靠前」语义，`username` 改为「租户内唯一」，两者不含相反旧文案 | [x] |
| G6-25 | site B-7 / P3 | `searchOboAudit` `contains`（`bot.ts`） | Given `svc` 过滤输入 `"foo_bar"` 或 `"100%"`；When `searchOboAudit` 构造查询；Then 使用 `op:"contains"`（走框架统一 `%`/`_`/`!` 转义）而非裸 `like` 拼接 | [x] |
| G6-26 | site B-10 / P3 | `recordDeny` 脏 detail 兜底（`audit.ts`） | Given 分钟内最近一条 `auth.deny` 行 `detail` 为非法 JSON、`{}`（缺 count）、`{"count":"1"}` 字符串、`{"count":null}`；When 再次触发 `auditDeny` 且等待队列清空；Then 不静默丢审计——`detail` 被规范化为合法 `{ code, count: <数字> }` 落库（数值计数正确累加或从有效基值重算，`typeof count === "number"` 且有限） | [x] |
| G6-27 | site B-8 / P3 | 系统前端硬编码中文 i18n（`wecom/index.tsx`、`departments/sync-bar.tsx`、确认后的 `mcp/index.tsx`/`WeComPluginConfig.tsx` + system locale zh-CN/en-US json） | Given 界面语言为 `en-US`；When 企微接口返回缺链接/接入结果/重设结果，或同步状态读取/启动/取消失败，以及确认后的中文 placeholder；Then 展示/抛出经 `t(...)` 翻译的英文文案（键已加入 zh-CN 与 en-US，优先复用既有 `system:wecom.*` 键），中文环境下为规范中文 | [x] |
| G6-28 | fs B7 + fs B5 / P3 | `market/setup.ts` 复用 `unwrapEnvelope`；`dev-secrets.ts` 透传 `ojBin` | Given 站点响应 `{code:10001,msg:"bad"}` 或缺 `code` 的 JSON；When market setup 请求处理；Then 抛出的错误文案与 `site.ts` `unwrapEnvelope` 完全一致（含 `[ojm]` 前缀）。Given `provisionDevSecrets` 注入 `deps.ojBin` 指向假桩；When 已有密钥对自检与试解；Then `keyPairUsable` 与 `canOpenWith` 调用的是注入的 `ojBin` 而非重新 `resolveOjBin(projectRoot)` 的真实路径 | [x] |

## 3. 批次分工与并行防冲突约束

为保证 4 个并行代理文件集合两两不相交，严格按下列边界执行：

| 批次 | 负责项 | 独占修改文件域 | 明确禁止触碰 |
| --- | --- | --- | --- |
| **批 A（CLI 参数/回滚/registry/契约 mock）** | G6-10、G6-11、G6-12、G6-13、G6-14、G6-17、G6-18、G6-20、G6-21、G6-22、G6-28（均在 `packages/cli/src/`） | `cli.ts`、`usage.ts`、`init.ts`、`deploy.ts`、`registry-import.ts`、`market/verify.ts`、`contract/json-schema-sample.ts`、`publish.ts`、`sign.ts`、`market/publish.ts`、`market/setup.ts`、`dev-secrets.ts` 及它们在 `packages/cli/src/__tests__/`、`tests/cli/`（除禁止项外）下的测试（含 `tests/cli/init.test.ts`、`tests/cli/contract-mock.test.ts`） | 任何 `templates/` 文件；`packages/runtime`；`shell/`；`tests/cli/users-roles-display.test.ts`（实际路径若在 `src/__tests__` 同名文件亦禁碰）；`tests/templates/cli-pure-characterization.test.ts`；`usage.ts` 只准批 A 改 |
| **批 B（模板后端 + 契约再生成）** | G6-02（后端部分）、G6-03、G6-04、G6-06、G6-07、G6-08、G6-09（后端 CSV 部分）、G6-19（后端 `settings.ts` trim）、G6-23（`settings/api.ts` + `settings.ts`）、G6-24、G6-25、G6-26 | `packages/cli/templates/src/app/api/**`（除禁止改 `.schema` 的只读核对目标外，全部后端文件归批 B）、新增 `_shared/` 内 helper、`packages/cli/templates/tests/*.spec.ts` 测试 | 任何 `templates/src/app/web/**`（前端页面与 locale 归批 C）；`shell/`；`packages/cli/src/**`；`packages/runtime/**`。`openapi.json` 与 `__client` 只准批 B 重新生成 |
| **批 C（模板前端 + runtime store + shell host）** | G6-01、G6-02（前端过滤）、G6-09（`OboAudit.tsx` 导出拉全量）、G6-05（`host.tsx` + `tests/shell/host-home-path.test.ts`）、G6-15、G6-16、G6-19（`global.ts` + `login.tsx`）、G6-23（仅 `settings/index.tsx` 消费 `label_key`）、G6-27 | `packages/cli/templates/src/app/web/**`（含 locale json）、`packages/runtime/src/store/global.ts`、`packages/cli/shell/src/**`、`tests/shell/host-home-path.test.ts`、根 `tests/templates/` 下新增前端测试、`packages/cli/src/__tests__/users-roles-display.test.ts`（若 roleLabel 旧断言在此） | 任何 `templates/src/app/api/**`（只读参考允许）；`openapi.json` 与 `__client`（禁止手改/再生成，类型报错由主线程在批 B 完成后统一验证）；`packages/cli/src/**`（除只读跑测试）；`tests/templates/cli-pure-characterization.test.ts`（若冲突只报告给主线程，不自行改） |

> 批 B 与批 C 并行时，`__client` 类型在批 B 完成再生成前短暂缺 `label_key`：约定批 C **只跑对口 vitest**（vitest 不查 TS 类型），三处 `tsc --noEmit` 由主线程在批 B/C 都完成后统一跑并兜底修复。`ShellHomeRedirect` 单测若直接 import `host.tsx` 副作用太重，可将纯兜底决策提取为 5 行纯函数放在 `shell/src/` 小模块导出并测试，组件调用之（同时测试断言调用结果/契约而非锁字符串）。

### 契约正规再生成（批 B 执行，禁止手改生成物）

基线上 `contract-drift-guard` 已通过（`--check` 零漂移），故再生成 diff 只应包含本轮 `.response` 与 `description` 的预期变化：

```bash
cd packages/cli/templates
# 1. oj openapi 重新生成 openapi.json（ojBin 由 resolveOjBin(TEMPLATE_DIR) 解析，本地为 templates/bin/oj）
<ojBin> openapi -c config.yaml --module-root src -b /api -o openapi.json
# 2. ojm api 重新生成 __client（in-process 调 packages/cli/src/contract/run.ts 的 runApi({ cwd: TEMPLATE_DIR })）
# 3. 校验零漂移：根 vitest 跑 tests/templates/contract-drift-guard.test.ts
```

### 子代理 TDD 与工程纪律（写入每个任务书）

1. **先写失败测试并亲眼看 RED**（保存 RED 失败摘要到汇报中），再写最小生产实现跑 GREEN；不许先改生产码再补测试，不许写锁 bug 的表征。
2. **禁止**执行 `git add` / `git commit` / `git checkout` / `git push` / `eslint --fix` 全仓 / `pnpm install` / `pnpm build`（全量构建）。提交统一由主线程在审查 diff 后顺序执行（避免 `lint-staged` 并发撞车）。
3. 后端模板测试使用 `./fixture` 的 `installDb()`（真 sqlite，参考 `rbac-roles.spec.ts` / `org-departments.spec.ts` / `rbac-settings.spec.ts`）；`globalThis` 上打桩 `http`/`db`/`crypto` 必须用 `vi.stubGlobal` 并在 `afterEach` `vi.unstubAllGlobals()`（Node 25 `crypto` 只有 getter）。
4. 三套测试运行命令：
   - CLI 包内：`pnpm exec vitest run --config packages/cli/vitest.config.ts [文件...]`
   - 模板后端：`pnpm exec vitest run --config packages/cli/templates/vitest.config.ts [文件...]`
   - 根套件（前端/`tests/cli`/`tests/shell`/`tests/templates`）：`pnpm exec vitest run [文件...]`（排除已知 Node 25 localStorage 基线坏档 5 文件与 `uni-dev-smoke.test.ts`）
5. 最小修复，不顺手加新特性/新配置；发现反常规/反常识/与业界不符的新问题只记录到汇报中，由主线程追加进第 5 节。
6. 旧测试若锁住被修缺陷（除已点名两个假绿文件外，如 `sign`/`publish` exit 码、`init` 报错文案、`verify` prerelease 名），允许把该断言更新为修复后预期并在汇报中逐一列出改了哪条旧断言、为什么原断言锁的是 bug。

## 4. 全量验收门禁（主线程执行）

- [x] 批 A/B/C 全部交付且逐项核对 28 个 G6 项均已覆盖（G6-28 两个子项分开验证）。
- [x] `packages/cli/shell/src/host.tsx` 与 `packages/runtime/src/store/global.ts` 变更后执行 `pnpm --filter @oj-module/cli build:shell` 重建本地 `shell-dist`（不入 git，已确认未追踪），跑 `tests/shell/` 含版本/lockstep 门禁测试。
- [ ] 三套 vitest 全量：
  - `pnpm exec vitest run --config packages/cli/vitest.config.ts`
  - `pnpm exec vitest run --config packages/cli/templates/vitest.config.ts`
  - `pnpm exec vitest run`（排除 5 个已知 Node 25 localStorage 基线坏档与 `uni-dev-smoke.test.ts`；若本次改动导致这 5 个文件中某个由「基线坏」变「其他失败」，单独核查说明）
- [ ] 三处 `tsc --noEmit`：根 `pnpm typecheck`；`cd packages/cli/templates && pnpm exec tsc --noEmit -p tsconfig.json` 与 `pnpm exec tsc --noEmit -p src/tsconfig.json`。
- [ ] 变更文件 ESLint `pnpm exec eslint <files>` 0 error（不跑全仓 `--fix`）。
- [x] `tests/templates/contract-drift-guard.test.ts` 全绿，`openapi.json` / `__client` diff 仅含预期字段与描述变化。
- [x] 中文开头 commit message 分逻辑批次顺序提交（禁用 `Co-Authored-By`）；不 push、不合主干、不实发 npm 包。
- [x] 回填本文档全部任务勾选、第 5 节新发现问题与第 6 节总结（含关键过程与耗时）。

## 5. 编码中新发现的问题追加记录（按反常规/反常识/与业界不符分类）

| 分类 | 问题 | 证据与本轮处理 |
| --- | --- | --- |
| **反常识（测试假阴绿）** | `market/verify.ts` 旧 `lastIndexOf("-")` 拆名与 `sign.ts` 正则拆名对 prerelease 包永远不一致 → 任何 prerelease 包即使一字未改也验签失败；既有「篡改后验签失败」测试恰好把这个恒假阴性当成正确行为锁绿 | 批 A 补「未篡改 prerelease 包验签通过」用例后先 RED（报 `signature_mismatch`）再修 GREEN（G6-14） |
| **反常识（CLI 解析器静默丢参）** | cac 声明 `deploy [sub] [dir]` 时，超出声明的第 3 个位置参数既不报错也不传给 `action` 形参（`action` 只收 `(sub, dir, opts)`），但保留在 `cli.args` | 仅在 action 形参校验抓不到 `deploy update a b`；批 A 在 `buildCli` action 包装里读 `cli.args` 拦多余位置参数（G6-10） |
| **反常规（契约生成器缩进与仓库 lint 冲突）** | `oj openapi` 裸输出固定 2 空格缩进，而仓库 `openapi.json` 基线与 ESLint `jsonc/indent` 为 Tab 缩进；直接裸跑生成器产生约 19790 行纯格式噪音 | 正规生成器写盘后对该单文件执行 `eslint --fix` 恢复 Tab，`oj openapi --check` 验证零漂移（证明 `--check` 比对语义非字节）；diff 收敛为纯 4 处预期字段/描述（G6-23/24） |
| **与既有文档/测试张力（角色 builtin 与软删语义）** | ① `roles.ts` `assertNotBuiltin` 本就硬拒一切 `builtin=1` 角色（含超管，报 `builtin role is managed by framework`），并非「builtin 可改」；② `findDepartment` 不过滤 `deleted=1`，且 `org-departments.spec.ts:144` 明确锁「软删子孙判环返回 400」 | ① 超管门禁放在 `assertNotBuiltin` 之后，builtin 角色维持原专属 403 契约不动；② `moveDepartment` 与 `createDepartment` 对齐仅对行不存在/硬删报 404，软删壳行不强行改 404（若未来要求软删父也 404，须连同 `findDepartment`/`createDepartment` 与判环测试一起立项决策）。已用硬删与 999999 不存在父 id 用例覆盖 404 |
| **与业界不符（既有测试锁 bug 断言）** | `runtime-exports.test.ts:168-169` 锁「`setSiteTitle("")` 忽略保留当前值」；`users-roles-display.test.ts` 未覆盖 `title:""`；`host-home-path.test.ts` 纯 `toContain` 锁 `hostRoutes[0]?.path`；`contract-mock.test.ts` F4 用 `maximum:5` 断言 `1<=5` | 前两者改为「恢复默认标题」「空/纯空白回退 name」预期；后两者改为真实行为断言（`resolveShellFallbackHome` 纯函数用例 + `maximum:0` 约束断言） |
| **已知小口径遗留（未扩 scope）** | `system/roles/api.ts` 与 `roles/bindings/api.ts` `.schema.description` 仍泛写「仅系统管理员」（service 现已对自定义角色收紧为仅 `superadmin`）；`OBO` 前端本地拼 CSV 与后端已有 `/obo-audit/export` 全量端点双轨并存 | 前者改描述需再触发一轮契约再生成，本轮不动并在文档留痕；后者已用 `collectAllPages` 修掉 `pageSize:1_000_000` 截断风险（服务端真截到 100 也能拉齐），不改下载鉴权链路 |

## 6. 实施结果与总结（完成后回填）

### 6.1 执行结果概览

- 5.2 节全部 21 行拆出的 **28 个 G6 修复项全部完成**（全部 `[x]`），按三个文件域互不重叠的并行代理（批 A `packages/cli/src`、批 B 模板后端+契约再生成、批 C 前端/runtime store/shell host）同时按 TDD 执行，主线程统一集成与回归。
- 每个缺陷项均有先看失败（RED）再转绿（GREEN）证据：核心 RED 包括改密 `logout` spy 调用 0 次、JSON 菜单覆盖行仍出现在设置列表且可写坏、105 权限点被截到 100、`isMain:false` 库值仍 1、`moveDepartment` 写悬空父 id 成功、prerelease 未篡改包报 `signature_mismatch`、F4 `expected 1 to be <= 0`、脏 `detail` 审计行超时不变（被空 catch 吞错）等。

### 6.2 最终全量门禁实测数据（三批合流 + `login.tsx` 模板 env 类型收窄修复后）

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| CLI 包内 vitest | `pnpm exec vitest run --config packages/cli/vitest.config.ts` | **87 passed \| 1 skipped 文件；899 passed \| 3 skipped 用例，0 失败**（基线 83 文件 / 839 用例；多出的 2 个 skip 为 `market-bundle-freshness` 自带「`shell-dist/bundles` 存在才跑」的发布形态守卫——`build:shell` 干净重建本就不产出 bundles，非本轮用 skip 藏失败） |
| 模板后端 vitest | `pnpm exec vitest run --config packages/cli/templates/vitest.config.ts` | **78 passed 文件，1435 passed 用例，0 失败**（基线 76 文件 / 1390 用例） |
| 根 vitest | `pnpm exec vitest run`（保留默认 `node_modules`/`dist` 等排除项，另排除 5 个已知基线坏档与 `uni-dev-smoke.test.ts`） | **181 passed \| 1 skipped 文件；1362 passed \| 1 skipped 用例，0 失败**（约 31.8s；基线 176 文件 / 1327 用例；含 `tests/shell/` lockstep 与 `contract-drift-guard` 全绿）。注：直接给 vitest 传 `--exclude` 会覆盖默认 `node_modules` 排除，故命令中显式补齐了默认排除 glob |
| 基线 5 坏档复核 | 单独跑 5 个未纳入上述全量的文件 | 失败仍为 Node 25 下 `TypeError: storage.setItem is not a function`（其中 `portal-container.test.tsx` 挂载点断言亦失败但控制台同样报 `storage.setItem`，本轮未改任何 ContainerLayout 文件），与本轮改动无关 |
| 三处 `tsc` | 根 `pnpm typecheck`；templates `tsc --noEmit -p tsconfig.json` 与 `-p src/tsconfig.json` | **三处全部 0 error**（修掉了批 C 在 `login.tsx` 直写 `import.meta.env.VITE_GLOB_APP_TITLE` 触发模板索引签名 `string \| boolean \| undefined` 的 `string \| true` 报错，改为 `typeof envTitle === "string" && envTitle` 收窄） |
| ESLint | 全部变更/新增 `.ts/.tsx` 文件 `pnpm exec eslint`（不含生成 json） | **exit 0，0 error**（7 条 warning 均为未改动旧行的基线 `react/purity`/`set-state-in-effect`/`setState` 等 warning） |
| 契约三重一致 | `contract-drift-guard.test.ts` + `openapi.json`/`api.schemas.ts` diff 审查 | 双 `--check` 全绿；`openapi.json` diff 仅 4 处（`orderNo`/`username` 描述、组 `label_key` 与 item `group_label_key`），`api.schemas.ts` diff 仅 2 行 |
| `shell-dist` | `pnpm --filter @oj-module/cli build:shell` | 重建成功（65 个共享资产校验通过，未入 git） |

### 6.3 关键过程与耗时总结

- **总耗时约 20 分钟**（分支建立 10:22，BDD 计划落盘提交 10:25，三批并行 TDD 约 10 分钟至 10:36 全部交付，主线程集成修类型、重建 `shell-dist`、三套全量回归与三处 `tsc`/ESLint/契约核查 10:36–10:44）。
- **关键有效做法**：① 先读齐四份评审报告 B 节原文再定 28 项口径，避免了报告标题一句话造成的歧义（如 `isMain` 置 0 vs 400、`init` 非空门禁保留）；② 文件域严格三切（`packages/cli/src` / `templates api` / `templates web + runtime store + shell`），契约生成物与 `shell-dist` 各只由一个主体写，三批并行零文件冲突；③ 生成器裸产物缩进差异用单文件 `eslint --fix` 收敛，既遵守「禁止手改生成物」又保持 diff 极小可读；④ 主线程集成时额外抓到并修了相邻 4 行的 `updateBindings` `before` 权限查询裸 `.all()` 截断，及模板 env 索引类型引起的 `login.tsx` tsc 报错。
- **保留未做事项**：未 push 远端、未合并 `feat/ojm` 或 `main`、未改 `package.json` 版本、未重打随站 `shell-dist/bundles` 方案包、未把 `roles` 两处泛写「系统管理员」的描述再改一轮契约（已在 5 节留痕）。
