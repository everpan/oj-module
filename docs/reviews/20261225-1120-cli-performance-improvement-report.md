# packages/cli 性能提升报告（评审优化 OPT-7 实测复盘）

- 日期：2026-12-25 11:20
- 测量对象：`packages/cli` 评审优化中的显式性能批次 **OPT-7**（提交 `ab8bf61c`），对照基线为其直接父提交 **`5d8d3ba5`**（OPT-6 末、OPT-7 前，排除后续 G-6 缺陷修复对性能对比的干扰）。
- 运行环境：macOS（darwin arm64）、Node `v25.2.1`、`tsx` 直跑 `.mts` 基准脚本调用生产导出函数（非手写复刻函数体）。
- 统计口径：所有耗时均为**中位数（median）**，预热后正式采样（各项目样本 13~80 次不等），并附 `min` 对照；每个对比用例均先断言**新旧返回结果完全一致**（`assert.deepEqual` / JSON 序列化相等）才计入耗时，确保测的是等价计算而非少做了事。
- 基准隔离：基线源码用 `git archive 5d8d3ba5 packages/cli/src` 解到 `node_modules/.cache/` 下与 `packages/cli` 同层级的临时目录（保证相对 import、`import.meta.url`、`node_modules` 解析一致）；元数据与 tgz 基准工程放 `os.tmpdir()` 临时目录（软链真实 `node_modules`），跑完 `finally` 全部清理删除，真实仓库源码零残留。

## 1. 先给结论（一页速览）

本轮真正带来可测量运行时性能提升的只有 **OPT-7** 一个批次（其余 OPT-1~OPT-6 是 DRY/代码结构收敛，G-6 是行为缺陷修复，性能上基本中性或仅有有意的正确性成本）。OPT-7 四项改动**全部实测有效**，在模板工程/典型包规模下：

| 基准项（生产调用路径） | 基线 `5d8d3ba5` 中位耗时 | 优化后中位耗时 | 绝对节省 | 降幅 | 结果等价断言 |
| --- | --- | --- | --- | --- | --- |
| **B1** 7 个 web 模块元数据读取循环（`readModuleDefinition`，与 `buildModules` 循环内调用序列一致） | **164.40 ms**（min 162.04） | **75.27 ms**（min 73.95） | **-89.13 ms** | **-54.2%** | 7 模块 `name`/`version` 等深度相等 ✅ |
| 　├ 其中：纯裸导入全树扫描次数对比（`collectBareImportedNames` 连续 7 次 vs 1 次） | **66.96 ms**（7 次） | **9.52 ms**（1 次） | **-57.44 ms** | **-85.8%** | 同一 Map 键序与数组值（OPT-7 表征测试锁定）✅ |
| **B2** `implementedRouteKeys`（模板 10 个 API 模块根） | **10.42 ms**（min 10.06） | **9.18 ms**（min 8.81） | **-1.24 ms** | **-11.9%** | 返回 `Set` 元素与顺序相等 ✅ |
| **B3** `checkApi({ cwd: templates })` 整体（含 B2 读盘去重 + `apiRootOf` 缓存的实际端到端效果） | **62.20 ms**（min 60.85） | **59.85 ms**（min 59.09） | **-2.35 ms** | **-3.8%** | `violations` 均为 0、长度一致 ✅ |
| **B4-a** `verifyMarket`（12 个 tgz，每包 2MB 原始前端产物，压缩包共 **1.81MB**，压缩比 ~3:1 贴近 minified JS） | **22.03 ms** | **11.66 ms** | **-10.37 ms** | **-47.1%** | 完整返回对象 JSON 逐字节一致 ✅ |
| **B4-b** `verifyMarket`（12 个 tgz，每包 6MB 原始前端产物，压缩包共 **5.39MB**） | **61.39 ms**（min 区间稳定） | **31.77 ms** | **-29.62 ms** | **-48.2%** | 完整返回对象 JSON 逐字节一致 ✅ |

> 另有早期一组高重复文本模拟包（压缩后极小）实测：`verifyMarket` 12 包 9.23→5.61ms（↓39.2%）、8 包 19.82→9.42ms（↓52.5%），与上表真实压缩比结果方向完全一致——**迁移一致性检查原本的第二次 `readFileSync` + `gunzip` + `untar` 约占 `verifyMarket` 同步耗时的近一半，OPT-7 基本把这一半拿掉了**。

## 2. 各优化项「实际落地范围 vs 评审原始建议」对照（不夸大口径）

评审性能报告 A 节提了 4 条建议，OPT-7 在落地时主动收窄了其中 3 条的范围（Ponytail 控制 diff 与签名 churn）。本报告所有数字**只对应实际落地的子集**，未落地部分一律不计入收益：

| 项 | 评审 A 建议原貌 | 本轮 OPT-7 实际落地（纳入收益） | 本轮明确未做（**不计收益**） |
| --- | --- | --- | --- |
| **A1 → OPT-7 元数据** | `buildModules` + `bundle.ts`（`planBundle`/`buildBundle`/`assertSolutionFileContract`）多循环全部预计算 `collectBareImportedNames` | 仅 `buildModules`（`module-build.ts` 循环外懒算一次 `sharedBareNames`，经可选第 3 参传给 `readModuleDefinition`）。`readModuleDefinition` 对树外入口自动回退原自扫路径 | `bundle.ts` 内多循环未改，走原逻辑。故 `oj bundle`/`planBundle` 链路的重复扫描收益**不在**上表内 |
| **A2 → OPT-7 契约扫描** | 一次扫描同时产出 `handlers` 与 `implemented` 两个集合，消除两遍 AST `ts.createSourceFile` | 只做两步中的「单文件内去重」：`implementedRouteKeys` 已读出的 `text` 传给 `scanHandlerFile(..., text)`，消除同一文件第 2 次 `readFileSync` | `checkApi` 第 2 遍 `handlers` 全量扫描**未合并**，两遍 AST parse 仍在跑——所以 B2 只省 **1.24ms（11.9%）**，而非评审预估完整版的 14~31ms |
| **A3 → OPT-7 布局解析** | `planStubWrites` `apiRootOf` 缓存 + `checkApi` 复用 `layout`/`apiModuleRoots`（3 次 `tryResolveLayout` 合 1） | 只做了 `checkFromOpenapi`/`runFromOpenapi` 内 `apiRootOf` 闭包局部 `Map<string,string>` 缓存（`planStubWrites` 结束即销毁，写 stub 前已释放） | `checkApi` 内 3 次 `tryResolveLayout`、2 次 `apiModuleRoots` 未合并。实测 `apiSrcOf` 单次 0.128ms、同模块连调 100 次 **12.01ms**——缓存使单次 `planStubWrites` 内同一模块从「分组数 G 次扫描」降为「不同模块数 M 次扫描」，但放在整个 `checkApi` 62ms 里只占小头（实测整体仅 ↓2.35ms / 3.8%） |
| **A4 → OPT-7 验包解包** | `verifyMarket` 首遍成功 `readTgz` 的 entries 存局部 Map，第二遍迁移一致性检查直接复用 | **完整落地**：私有 `structureCheck` 与 `migrationConsistencyCheck` 内部共享局部 `parsedTgz: Map`；首遍 `readTgz` 失败的坏包不入 Map，第二遍按原 `try/catch` 跳过语义处理 | 无（唯一未变的是每包仍各读一次盘、解一次包，以及 `.sig` 验签本身——验签本就只有一次） |

## 3. 对日常命令的真实体感换算（诚实边界）

1. **`ojm dev` 防抖热重建 / `ojm build` 元数据阶段（B1）**：
   - 元数据阶段在模板规模（7 个 web 模块）下从 ~164ms 降到 ~75ms，单次省 **~89ms**；更重要的是这 89ms 全部是**主线程同步文件遍历/读盘阻塞**，在 `ojm dev` 改代码触发的热重建循环里每次都会发生。
   - **边界声明**：这不是整条 `buildModules` 的端到端降幅——`buildModules` 还包括 esbuild 打包每个模块、写产物等耗时（评审曾测整条元数据阶段 142.9ms，与本基准 164.4ms 同一量级；完整 esbuild 打包链路总耗时更长，故整条 build 的百分比降幅会低于 54%）。模块数越多、`src` 源码文件越多（本次扫描覆盖约 277 个源文件），线性放大越明显；小工程文件很少时单次全扫只有几毫秒，绝对节省也小。
2. **`ojm api --check` / 契约门禁（B2/B3）**：
   - `checkApi` 整体只快 **~2.35ms（3.8%）**。属于「确定性正向收益但体感微弱」级；之所以只有 3.8%，正是因为完整版 A2（合并两遍 AST）与完整版 A3（复用 layout）被刻意留在未做清单里。本次不把它包装成大提升。
3. **`ojm market verify` / 发布验包（B4）**：
   - 这是四项中**单位占比收益最大且最稳定**的一项（连续 3 组不同规模与压缩比下均稳定砍掉约一半同步耗时）。
   - 在实测 12 包、解压总量 24MB~72MB 规模下，单次调用节省 **10.4ms~29.6ms** 纯 CPU + IO 同步阻塞。真实市场方案包含完整前端 `dist/web` 产物、包数上百时，解压后字节量可达数百 MB，按「第二次 gunzip+untar 占一半」的实测结构，单次 `verifyMarket` 可省数百毫秒级同步阻塞，并避免双倍 entries 内存峰值。
   - 同时由于缓存 `Map` 是 `verifyMarket` 函数局部变量、且首遍到 `migrationConsistencyCheck` 之间**全程同步无 `await`**，不存在「验到一半文件被替换导致读到旧缓存」的并发竞态窗口。

## 4. 其余批次与 G-6 修复对性能的影响（不冒功、不藏成本）

- **OPT-1~OPT-6（DRY 重构）**：目标是消除重复实现与漂移面，不改变算法与 IO 次数，**预期性能变化 ≈ 0**，本报告不为其编造性能数字。其中 OPT-6 把 `esm-exports.ts` 与 `module-build.ts` 的 `es-module-lexer` 封装收敛到非公开 `src/esm-lexer.ts`（懒 `initSync`），共享同一份已初始化 lexer 状态，属顺带消除模块重复初始化的小好处（未单独计量）。
- **OPT-8（纯测试）**：生产代码 0 改动，运行时性能影响严格为 0。
- **G-6 行为缺陷修复（后续 `fix all`）**：以正确性优先，个别项存在**明确且必要的成本**：
  - **6 处 `allRows` 补齐（G6-04）**：`allRows` 页大小 100，最后一页 `rows.length < pageSize` 即停。因此**结果行数 ≤100 时仍只发 1 次 SQL（不增加查询次数）**；只有当结果真的超过 100 行时，才从「1 次 SQL 但静默丢数据」变为「多次分页 SQL 取全量」。多出来的 SQL 是「不把 >100 权限点 / >100 方案路由静默丢掉」的必要正确性代价，且消除了原先误以为查全量而返工的隐性排障成本。
  - **`registry import --site` 用 `yaml` 真解析替代手搓正则（G6-13）**：`yaml.parse` 解析小型 `config.yaml` 为亚毫秒级一次性成本（仅 `--site` 导入命令调用一次），换取引号/注释/相对路径正确，方向正确。
  - **CSV 统一 `parseCsv`/`stringifyCsv`（G6-09）**：导入解析从裸 `split` 变为状态机解析字符数组，量级同为 O(N) 线性，百/千行 CSV 差异在毫秒以下；换来字段含逗号/引号/换行不丢行与真实物理行号。
  - **自定义角色 `assertSuperAdmin()`（G6-03）**：写路径（建/改/删角色）多一次当前用户 roles 读取（有判权缓存时近零开销），非热路径，换跨租户写安全。

## 5. 尚未兑现的性能余量（供后续排期参考，均非本轮成果）

以下数据引自评审时 perf 报告的原始测量，**本轮未实施、未在本报告复测**，列出仅供判断「还值不值得继续做」：

| 未做项 | 评审原估收益 | 建议优先级与理由 |
| --- | --- | --- |
| 完整版 A2：合并 `implementedRouteKeys` 与 `checkApi` 的 `handlers` 两遍扫描（读 1 次 + AST parse 1 次代替读 2 次 + parse 2 次） | 再省约 **12~29ms/次** `checkApi`（AST 双遍合一的大头，本次只拿了读盘小头） | 中：`checkApi` 每次只快 60ms→约 30ms 量级，但要把 `checkFromOpenapi` 私有签名贯通改参数，churn 可控；只有契约 watch/CI 频繁跑 `--check` 时收益才明显 |
| 完整版 A3：`checkApi` 内 `tryResolveLayout` 3 次合一、`apiModuleRoots` 2 次合一 | 约 **数 ms/次**（含在 B3 未做的部分里） | 低：单次毫秒级，和 `checkFromOpenapi` 签名改动绑定，适合与完整版 A2 一起做 |
| A1 剩余部分：`bundle.ts` 的 `planBundle`/`buildBundle`/`assertSolutionFileContract` 也传入预计算 `bareNames` | 按模块数与循环次数线性，约 **数十 ms/次** `bundle` 命令 | 中：`bundle.ts` 有 fail-fast 顺序与 `Promise.all` 并发语义，需按评审论证在 `Promise.all` 前同步算一次传入，避免并行闭包共享懒变量竞态 |
| perf 报告 B 类 7 条（SQL 合并、连接并发、缓存新鲜度等改变时序/并发顺序的建议） | 各报告原估不等（多为 ms~数十 ms 级） | **不建议贸然做**：会改变 SQL 次数/到达顺序或缓存失效时机，与本轮「最小风险修缺陷」原则冲突，需有真实性能瓶颈 profile 支撑再单独立项 |
| perf 报告 C 类（如 `build.mts` 单模块 `entry.js` 重复读 4 次/sha384 2 次） | 实测总收益仅几 ms，且只在发布打包 `build:shell` 跑一次 | 不做：远低于噪声门槛 |

## 6. 复现方式说明

本报告基准脚本在测量完成后已清理（遵循不在仓库遗留临时文件约定），复现口径如下：

1. `mkdir -p node_modules/.cache/ojm-perf-base/packages/cli && git archive 5d8d3ba5 packages/cli/src packages/cli/package.json | tar -x -C node_modules/.cache/ojm-perf-base`（测后删除 `node_modules/.cache/ojm-perf-base`）。
2. 基准通过 `pathToFileURL` 分别动态 `import()` 基线目录与 `packages/cli/src` 下的同一模块（`build/module-def.ts`、`contract/handler-scan.ts`、`contract/check.ts`、`market/verify.ts`）。
3. 元数据基准：把 `packages/cli/templates` 的 `src`、`config.yaml`、`package.json` 拷到 `/tmp` 临时工程并软链 `templates/node_modules`，取 7 个 `<src>/<mod>/web/entry.ts` 排序后串行 `await readModuleDefinition(entry, proj)`（新侧模拟 `buildModules` 循环外懒算 `collectBareImportedNames(layout.modulesSrc)` 传第 3 参）；warmup 2 轮后采 13 轮取 median，断言模块元数据一致。
4. `verifyMarket` 基准：在 `/tmp` 构造含 `mounts` `/cdn` 与 `server.port` 的 `api/config.yaml`，为 6 个模块各打 `1.0.0`/`1.1.0` 两个含 `manifest.yaml`、`migrations/0001_init.sql` 与 `dist/web/assets/app-*.js`（伪随机标识符组合，压缩比约 2.8~3.1:1）的 `createDeterministicTgz` 包，不放 `.sig`（新旧两侧同样走 `sig_missing` 分支，对对比公平）；先 `assert.deepEqual` 新旧返回 JSON 完全一致，再各 warmup 4 次、交替采样 31 次取 median，消除缓存温度偏差。
5. `checkApi` / `implementedRouteKeys` 直接对 `packages/cli/templates` 只读运行（`implementedRouteKeys` warmup 10 次采 80 次，`checkApi` warmup 3 次采 25 次）。

## 7. 下次性能提升基线（2026-12-25 11:30 固化）

后续 `packages/cli` 性能优化**直接以下列数值作为「优化前」对照基线**（即 OPT-7 落地后的当前实现，对应提交 `ba13d747` 的 `packages/cli/src`，与 `ab8bf61c` 源码一致）：

| 指标 | 下次优化前基线值（median） | 测量口径锚点 |
| --- | --- | --- |
| 7 个 web 模块 `readModuleDefinition` 循环 | **75.27 ms** | 模板 7 个 `entry.ts`，循环外传共享 `bareNames`；min 73.95 ms |
| `collectBareImportedNames` 单次全树扫描 | **9.52 ms** | 模板 `src` 全量扫描（约 277 个源文件）；min 9.28 ms |
| `implementedRouteKeys` | **9.18 ms** | `apiModuleRoots` 10 个根；min 8.81 ms |
| `checkApi` 整体 | **59.85 ms** | `checkApi({ cwd: templates })`；min 59.09 ms |
| `apiSrcOf` 单次（缓存命中路径） | **0.128 ms** | 同模块重复调用；同模块 100 次累计 12.01 ms |
| `verifyMarket`（12 包，压缩共 1.81 MB） | **11.66 ms** | 2 MB 原始/包，压缩比约 3:1 |
| `verifyMarket`（12 包，压缩共 5.39 MB） | **31.77 ms** | 6 MB 原始/包，压缩比约 3:1 |

**下次对比纪律**：
1. 记录新基线提交 SHA 与 Node 版本（本次环境 macOS arm64、Node v25.2.1），跨机器对比须先重测本机基线。
2. 用 `git archive <base-sha> packages/cli/src packages/cli/package.json` 解到 `node_modules/.cache` 同层级目录跑旧实现，工作树跑新实现；每轮必须先断言新旧输出 `deepEqual`/JSON 完全一致再计时。
3. 预热 ≥3 轮、正式采样 ≥25 轮取 median（`verifyMarket` 用交替采样消除缓存温度偏差），临时目录在 `finally` 中清理。
4. 下一批优先兑现的余量（当前仍未做）：`checkApi` 两遍 AST 合一、`bundle.ts` 循环共享预计算 `bareNames`（在 `Promise.all` 前同步算一次）。
