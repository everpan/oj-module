# 下游反馈双修复:陈旧 global.d.ts 类型错误 + 已装方案旁车告警降噪

日期:2026-12-04 11:19
分支:`fix/downstream-global-dts-sidecar`(基线 `feat/ojm`)

## 背景(下游反馈原文)

> 1. `pnpm run typecheck:api` 仍报告上游(wecom-bot 模板)自身的 4 个类型错误,但不阻断正式构建。
> 2. 构建提示 `oj-market@0.2.8` 的 Web 旁车文件缺失,属市场模块部署警告,不影响当前模块构建。

两个均为**非阻断**问题,但都会困扰下游,逐一根治。

## 根因(排查结论)

### 问题①:陈旧 global.d.ts

- 下游工程由 **0.2.90 之前**的 CLI 首装(2026-11-12 前,彼时无 wecom-bot),后重跑 `ojm init` 补缺。
- 补缺语义「已存在文件永不覆盖」:`src/app/api/wecom-bot/**`(新文件)被拷入,而 `global.d.ts` 已存在 → **永远跳过**。
- 新代码依赖的全局声明是后加的:`bridge`(2026-11-12 随 wecom-bot 同 commit 加入)、`StreamWriter.write(Uint8Array)`(2026-11-06 U2 流式修复)。旧声明下产生 4 条 tsc 错误(`TS2304 Cannot find name 'bridge'` ×2、`TS2345 Uint8Array→string` 等)。
- 仓库内 templates 目录直接跑 `typecheck:api` 通过(已实测),故只有「老首装 + 重跑 init」的工程中招。
- 框架全局声明(`global.d.ts`)实为**上游自治文件**,却被当用户文件对待——这是设计与现实的错位。

### 问题②:旁车告警

- 台账 `modules/.solutions/state.yaml` 提交进 git,而它指向的 `dist/` 被 gitignore。
- 干净克隆 / `rm -rf dist` 后首次 `ojm build`:台账记 `oj-market@0.2.8` 已装,但 `dist/web/modules/oj-market/0.2.8/` 不存在 → `installed-merge.ts` 的 `mergeInstalledModules` 走「旁车缺失」分支告警。
- 旁车(`.ojm-module.json`)**刻意不进 tgz**(防字节漂移破坏 `.sig` 幂等,2026-11-07 drill3 实锤),由安装时 `deploy-web` 在站点侧落盘——不是打包缺文件。
- 属设计好的降级,但「本工作副本从未物化」(干净克隆,必然发生)与「面目录受损」(dist 在盘但内容缺失,异常)共用同一 ⚠️ 告警,前者是噪音。

## 修复方案

### 修复①:init 刷新框架全局声明(覆盖+备份)

`initProject` 新增一步 `refreshFrameworkGlobals`:对 `global.d.ts`(框架全局声明,单一名单常量),目标已存在且内容与**当前模板渲染结果**(占位符替换 + demo-only 剥离,复用 `writeTemplateFile` 同一变换链)不一致时:

1. 旧文件备份为 `global.d.ts.bak`(直接覆盖旧备份);
2. 写入新版;
3. `report.warnings` 提示:用户扩展请移到 `types/` 目录(`src/tsconfig.json` 已 include,init 永不触碰其中的用户新增文件)。

内容一致 → 零动作(新装工程零噪音)。同步更新 `init.ts` 步骤 4 注释与 `vendor.ts` 中「用户可编辑不覆盖」的过时注释。

**明确不做**(控制范围):`env.d.ts`、`types/` 存量文件的同类漂移本次不修(未收到下游报告;`types/` 内用户新增文件天然无冲突),记入遗留。

### 修复②:区分「从未物化」与「面目录受损」

`mergeInstalledModules` 的旁车缺失分支按 `fs.existsSync(faceDir)` 分流:

- **face 目录不存在**(干净克隆 / dist 被清,必然形态)→ `console.log` 提示级,文案说明「dist 不入库、首次构建属预期,站点启动自动收敛或 `ojm install <name>@<ver>` 立即恢复」;
- **face 目录在盘但旁车与 entry.js 均缺**(受损)→ 保留原 ⚠️ 告警。

合并语义不变:两种形态都不并入清单(登记不凭空重建)。

## 用例(BDD)

### 修复① `tests/cli/init.test.ts`

| # | Given | When | Then |
|---|-------|------|------|
| 1 | 已 init 工程,`global.d.ts` 被替换为旧版内容(缺 `bridge` 声明) | 重跑 `initProject`(yes) | `global.d.ts` 恢复为当前模板内容;`global.d.ts.bak` 为旧内容;report 有刷新记录与迁移提示 warning |
| 2 | 已 init 工程,`global.d.ts` 与模板一致 | 重跑 init | 无 `.bak` 产生,report 无刷新记录(幂等零噪音) |
| 3 | 全新工程 | init | `global.d.ts` 与模板渲染结果逐字节一致(现有零漂移门禁不破) |

### 修复② `packages/cli/src/__tests__/installed-merge.test.ts`

| # | Given | When | Then |
|---|-------|------|------|
| 1 | state 记 `oj-market@0.2.0` 已装,face 目录**不存在** | `mergeInstalledModules` | 不并入;**无 console.warn**;console.log 含「未在本工作副本物化」与愈合指引 |
| 2 | state 记已装,face 目录**存在但为空**(无旁车无 entry.js) | 同上 | 不并入;**保留 console.warn**(受损告警) |
| 3 | face 有 entry.js 无旁车 | 同上 | 重建最小条目并入(既有行为,不回归) |

## 任务

- [x] T1 排查定位两根因(子代理 + 本机复现验证)
- [x] T2 计划文档(本文)
- [x] T3 分支 `fix/downstream-global-dts-sidecar`
- [x] T4 修复①测试先行(用例 1/2/3)
- [x] T5 修复①实现(`init.ts` refreshFrameworkOwnedFiles + 注释更新)
- [x] T6 修复②测试先行(用例 1/2,改既有「face 缺失告警」用例)
- [x] T7 修复②实现(`installed-merge.ts` 分流)
- [x] T8 全量验证(cli 测试 + lint + typecheck)
- [x] T9 文档收尾:任务状态勾选 + 总结段落

## 总结

2026-12-04 11:19–11:25,约 6 分钟(不含前置排查约 10 分钟)。

关键过程:两路并行子代理排查定位根因 → 用户确认修复①取向(覆盖+备份)→ 严格 TDD(先红后绿)→ 全量验证。

- 修复①:`init.ts` 抽出 `renderTemplate` 共用变换链,新增 `FRAMEWORK_OWNED_FILES` + `refreshFrameworkOwnedFiles`(陈旧 → `.bak` 备份 + 覆盖 + warning 指引迁移 `types/`);同步更正 init 头注、步骤 4 注释、`vendor.ts` 的「用户可编辑不覆盖」过时表述。
- 修复②:`installed-merge.ts` 旁车缺失分支按 face 目录是否存在分流——不存在(干净克隆必然形态)降 `console.log` 提示,存在但受损保留 ⚠️。
- 验证:cli 包 751 过、`tests/cli` 450 过、lint 0 error、typecheck 干净;新增 4 条用例全绿。
- 偏差记录:无;唯一计划外动作是 `writeTemplateFile` 重构出 `renderTemplate`(比对与落盘必须同一变换链,属实现的必要前提)。

## 遗留与风险

- `env.d.ts` / `types/` 存量漂移:同机制但未暴发,暂不修;若下游再报,按同一「覆盖+备份」模式扩展名单常量即可。
- 用户确实魔改过 `global.d.ts` 的工程:重跑 init 会被覆盖(有 `.bak` 兜底 + warning 指引迁移到 `types/`),这是本次确认接受的取舍。
- `ojm upgrade` 不做模板重脚手架,老工程需重跑一次 `ojm init`(文档已有此惯例)。

---

# 第二轮:框架声明文件漂移根治 + devkit 明确规定(2026-12-04 11:35 追加)

## 背景

用户指令:修复漂移,并检查 devkit 是否明确规定「应用模块不允许修改框架文件」。

排查结论:

1. **漂移面不止 global.d.ts**:`env.d.ts`、`types/oj-modules.d.ts`、`types/stream-probes/*` 同为模板下发的框架声明(init.include.yaml 白名单 `global.d.ts`/`env.d.ts`/`types`),同样被「已存在永不覆盖」挡在陈旧版本上——同一缺陷家族,第一轮只修了名单里的一个。
2. **devkit 无明确规定**:`templates/src/README.md`(随脚手架下发,「动手前必读」)与 `newcomer.md`/`manual.md` 只规定 `src/app`、`src/oj-market` 两个保护根「不许改」;工程根框架声明文件(global.d.ts / env.d.ts / types/ 模板下发件)**无任何「不允许修改」表述**。且 `manual.md` 三处「已有文件永不覆盖、--yes 是唯一例外」的表述已被第一轮修复①改过时。

## 方案

### A. 漂移根治(代码)

`refreshFrameworkOwnedFiles` 的名单从单一 `global.d.ts` 扩为:**根两件(`global.d.ts`、`env.d.ts`)+ 模板 `types/` 目录递归枚举**(动态枚举模板侧文件,模板新增声明文件自动纳入,不产生名单漂移;用户自建 `types/*.d.ts` 不在枚举内,天然不动)。刷新语义与第一轮一致:渲染比对 → 不一致则 `.bak` 备份 + 覆盖 + warning。

### B. devkit 明确规定(文档)

1. `templates/src/README.md`(随脚手架下发):「不许改」节扩充——工程根框架声明文件(global.d.ts / env.d.ts / types/ 模板下发件)同属框架自治,不许改;扩展类型的正确姿势是**在 types/ 下新建自己的 .d.ts**(init 永不触碰);改了会被 init 覆盖刷新(旧版备份 .bak)。
2. `docs/devkit/manual.md`:工程树注释(33–37 行)给框架文件标注「框架自治,勿手改」;三处「永不覆盖 / --yes 唯一例外」表述补上框架自治文件例外。
3. `docs/devkit/newcomer.md`:工程结构表补一行工程根框架声明文件「不要改」。

**明确不做**:不把根框架文件纳入 scaffold-guard 保护根门禁(build fail-fast)——与「覆盖+备份」的愈合语义冲突,门禁只守 src/app、src/oj-market 现状不变。

## 用例(BDD,追加)

| # | Given | When | Then |
|---|-------|------|------|
| 4 | 已 init 工程,`env.d.ts` 被换成旧版内容 | 重跑 init | 刷新为模板版,`.bak` 为旧内容 |
| 5 | 已 init 工程,`types/oj-modules.d.ts` 被换成旧版内容 | 重跑 init | 刷新为模板版,`.bak` 为旧内容 |
| 6 | 已 init 工程,用户在 `types/` 下自建 `my-own.d.ts` | 重跑 init | 用户文件原样保留,无 `.bak` |

## 任务(第二轮)

- [x] T10 分支 `fix/framework-files-drift-round2`
- [x] T11 用例 4/5/6 测试先行
- [x] T12 实现 A(名单扩展 + types/ 动态枚举)
- [x] T13 实现 B(三处文档明确规定 + 过时表述修正)
- [x] T14 全量验证 + 文档收尾

## 第二轮总结

2026-12-04 11:25–11:28,约 3 分钟。

- A:`FRAMEWORK_OWNED_FILES` 扩为 `global.d.ts` + `env.d.ts`,新增 `frameworkOwnedFiles()` 对模板 `types/` 递归枚举(模板新增声明自动纳入);用户自建 `types/*.d.ts` 不在枚举内,用例 6 钉死不动。
- B:`templates/src/README.md` 新增「工程根的框架声明文件(也不许改)」节(随脚手架下发,用户最先读到);`manual.md` 工程树标注「框架自治,勿手改」+ 三处「永不覆盖/唯一例外」过时表述补例外;`newcomer.md` 结构表补一行。
- 验证:cli 包 751 过、`tests/cli` 452 过(新增 2 用例先红后绿)、lint 0 error、typecheck 干净。
- 结论性回答:devkit 此前**没有**「应用模块不允许修改框架文件」的明确规定(只有 src/app、src/oj-market 两个保护根的门禁说明),本轮已在三处补齐。
