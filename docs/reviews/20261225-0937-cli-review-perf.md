# `packages/cli` 全包性能评审报告（perf-reviewer）

- 评审对象：`packages/cli/src/`、`packages/cli/shell/`、`packages/cli/templates/`（后端 handler 与前端页面/组件）。已按约束跳过 `templates/bin/`、`shell-dist/`（仅只读跑基准）、`node_modules/`、`__client`、`openapi.json`；未改动 `packages/runtime`。
- 评审依据：`docs/plans/20261225-0937-cli-project-review-plan.md`（G-4 后端等价、G-5 前端渲染护栏，宁可少改也不改变可观测行为）。
- 纪律执行：全程只读仓库（结束时 `git status --porcelain` 为空），未做任何 git 写操作，未运行 `pnpm build`/`build:shell`/`ojm dev/build` 或全量 vitest。所有微基准脚本均放 `/tmp`，涉及 `readModuleDefinition`（内部会 mkdtemp/rmSync 临时目录）的测试在 `/tmp` 临时拷贝工程内运行，跑完已删除；临时基准脚本已清理。
- 环境：Node v25.2.1，macOS，tsx 运行 `.mts` 基准脚本。基准均给出实测数字，未做任何外推夸大。

## 结论摘要

**A 类仅报 4 条过硬项，不凑数**（遵循任务“若确实只有 4 条过硬就报 4 条并如实说明”的要求，以及“CLI 短时命令 1ms 级节省列 C 类”的门槛）。
前端 React 部分**没有够格的 A 类项**：全仓 `shell/` 与 `templates/src` 未发现内联 `Context.Provider value={{...}}`（仅 `templates/src/oj-market/web/api/context.ts:6` 用常量 `httpMarketClient` 作默认值），主要页面列表（`mcp/index.tsx`、`users/index.tsx`、`departments/index.tsx`、`menus/index.tsx`）已正确使用 `useMemo`，剩余小数组 filter 不值得动。

---

## A 类：零行为变更、证据充分（4 条）

### A1. 消除 `readModuleDefinition` 每次重复全量扫描裸导入名（`collectBareImportedNames` 懒加载一次复用）

- **位置**：
  - `packages/cli/src/build/module-def.ts:264-322`（`collectBareImportedNames`）、`389-396`（`readModuleDefinition` 每次调用都重算）
  - 主要调用方：`packages/cli/src/build/module-build.ts:249-256`（每个启用模块串行 `await readModuleDefinition`）
  - 其他调用方：`packages/cli/src/bundle.ts:241`（`planBundle`）、`398`（`buildBundle` 用 `Promise.all` 并发跑各 target）、`577-586`（`assertSolutionFileContract` 第二遍循环经 `tryReadEntryDefinition` 再调）、`packages/cli/src/solution-readiness-guard.ts:144-158`（`tryReadEntryDefinition` 在 `solution-readiness-guard.ts:153` 调 `readModuleDefinition`）
- **热路径证据与循环规模**：
  - `buildModules` 在 `ojm build`（`cli.ts:197`）和 `ojm dev` 每次防抖热重建（`dev.ts:481`）都执行。
  - `collectBareImportedNames` 对 `modulesSrc` 做递归同步 `readdirSync` + `readFileSync` + 每个文件 3 次 `matchAll` + 按 import 绑定 `new RegExp`（`module-def.ts:294-315`），并**无排除地遍历子目录**。
  - 在 `templates/src`（3.0MB 源码、7 个 web 模块：about/access/app/exception/oj-market/outside/route-nest）上实测：单次全扫覆盖 **277 个源文件、170 个目录**。`buildModules` 当前一次构建执行 **7 次全量扫描**；且 `buildModules` 与 `assertSolutionFileContract` / `planBundle` 同处一条 `ojm build` 链（`cli.ts:194-197`、`bundle.ts:577-586,241`），一次完整 bundle build 还会再扫多轮。
- **现状开销（实测）**：
  - 精确复刻 `module-def.ts:264-322` 函数体做纯 CPU+IO 基准：7 次全扫 **73.5ms** vs 1 次全扫 **9.2ms**，单此一项每次 `buildModules` 浪费 **~64ms 同步阻塞 IO**。
  - 在 `/tmp` 拷贝工程（真实 `esbuild` + `import()` + `rmSync`）实测 7 个 web 入口 `readModuleDefinition` 总耗时 **142.9ms**（about 34.4 / access 16.5 / app 23.9 / exception 16.0 / oj-market 21.5 / outside 15.7 / route-nest 15.0），`collectBareImportedNames` 占元数据阶段总耗时 **~51%**（`73.5/142.9`）。工程源码文件越多、模块越多，收益线性放大。
- **最小改法**：
  1. 导出内部函数 `collectBareImportedNames`（或在 `module-def.ts` 内导出，供 `module-build.ts`/`bundle.ts` 内部使用）。
  2. 给 `readModuleDefinition(entryFile, projectRoot, bareNames?: Map<string, string[]>)` 增加**可选第 3 参**：当未传第 3 参，或 `entryFile` 所在目录不在 `modulesSrc` 内（用 `path.relative(modulesSrc, path.dirname(entryFile))` 判断，以 `..` 开头或为绝对路径即树外）时，保持原 `collectBareImportedNames(modulesSrc, path.dirname(entryFile))`；仅当第 3 参已传入且 `dirname(entryFile)` 在 `modulesSrc` 内时直接使用第 3 参。保留函数内 `resolveLayout(projectRoot)` 的其他行为不变（第 396 行 `modulesSrc` 取值口径一致）。
  3. 在 `buildModules` 循环外声明 `let bareNames: Map<string, string[]> | undefined;`，在 `module-build.ts:256` 处懒加载传入：`bareNames ??= collectBareImportedNames(layout.modulesSrc)`。同理在 `buildBundle` 的 `Promise.all`（`bundle.ts:398`）**之前**同步算一次 `bareNames`，传给 `planBundle` → `readModuleDefinition`；`assertSolutionFileContract` 第二遍循环（`bundle.ts:577-586`）同理在循环前算一次传给 `tryReadEntryDefinition`。
- **零行为变更论证（5 项）**：
  - **返回值（含引用/顺序/重复）**：`bareNames` 是 `Set<string>` 再 `[...set]` 转数组（`module-def.ts:265,321`），集合语义去重。原第 1 根 `modulesSrc` 本来就先走（`module-def.ts:319-320`），第 2 根 `dirname(entryFile)` 是 `modulesSrc` 的子目录，二次 `walk` 只会把**已存在的字符串重新加入已存在的 `Set`**（不新增元素、不改变 `Set` 插入顺序），`found.set(spec, set)` 对已有 Map 键重复 `set` 也**不改变 Map 键顺序**。因此输出 `Map<string, string[]>` 的键顺序与每个数组的元素顺序逐字节一致。每个模块的 `makeBareImportStubPlugin(bareNames)` 生成物与 `esbuild` bundle 字节不变，`import()` 返回的 `definition` 引用与字段不变（不同模块各自返回各自对象，互不共享可变返回值）。对树外 `entryFile` 明确回落旧两参路径，连该边角也不变。
  - **抛错类型与消息**：`walk` 内部已 `try/catch` 吞掉 `readdirSync` 错误（`module-def.ts:280-284`）；`readFileSync` 异常类型/消息不变；`esbuild` 失败、`default 导出缺少 name 或 version` 检查（`module-def.ts:423-425`）及 `finally` 中 `rmSync` 顺序均不变。`bareNames` 提前算不改变首个 `entry.ts` 执行前的任何代码顺序（懒加载在首个模块的 `readModuleDefinition` 内同位置执行）。
  - **副作用次数与顺序**：临时目录 `.ojm-tmp-*` 的创建/删除次数与顺序完全不变；减少的只是重复的只读 `readdirSync`/`readFileSync`。**唯一理论边角**：模块 1 的 `entry.ts` 顶层副作用若在模块 2 扫描前向 `modulesSrc` 内写入新的含裸 import 的 `.ts` 源文件，结果会不同——但 `entry.ts` 是模块元数据声明（非代码生成步骤），且 `buildModules` 自身的写盘都在 `dist` 产物目录而非 `modulesSrc` 源码目录。`buildBundle` 原实现就是 `Promise.all` 同步段内并发发起全部扫描（在各 `import()` 执行前已全部同步扫完），提前到 `Promise.all` 前扫描时序等价。
  - **日志输出**：`collectBareImportedNames` 无日志；`buildModules`/`readModuleDefinition` 的 `console.log`/`warn` 次数、顺序、内容均不变。
  - **缓存失效时机**：不引入跨命令缓存，Map 仅在单次 `buildModules`/`planBundle` 调用栈内存活，函数返回即丢弃，无缓存失效问题（符合 G-4）。
- **现有测试与建议表征测试**：
  - 现有覆盖：`tests/cli/build-layout.test.ts`、`tests/cli/entry-meta.test.ts`、`packages/cli/src/__tests__/module-def-jsx-stub.test.ts`（均以 2 参数调 `readModuleDefinition`，可选第 3 参完全向后兼容）；`tests/cli/cli-build.test.ts`、`packages/cli/src/lifecycle/__tests__/market-bundle.test.ts`。
  - 建议补 1 个表征用例：对 `dirname(entryFile)` 在 `modulesSrc` 内与树外两种入口，断言传/不传预计算 `bareNames` 返回的 `definition` `toEqual`；并断言两次独立调用的 `bareNames` 序列化 `JSON.stringify` 与逐目录调用的原始结果相等（含重复导出、`as` 别名、`default` 种子）。
- **风险**：低。只需注意预计算 Map 不要在跨多次 `buildModules` 调用之间缓存（每次调用局部变量即可）。

---

### A2. `api.ts` handler 单遍读取与 AST 解析，消除 `implementedRouteKeys` 与 `handlers` 的双遍扫描

- **位置**：
  - `packages/cli/src/contract/handler-scan.ts:276-278`（`scanHandlerFile` 内部第 277 行 `readFileSync` + 278 行 `ts.createSourceFile`）、`384-397`（`implementedRouteKeys`：388 行先 `readFileSync` 判 stub 头正则，392 行又调 `scanHandlerFile` 再读一遍再 parse 一遍 AST）
  - `packages/cli/src/contract/check.ts:401-406`（`checkFromOpenapi` 内第 405 行调 `implementedRouteKeys(roots)`）、`435-441`（`checkApi` 内第 437 行重算 `roots`、439-440 行对所有 `walkApiFiles` 再 `scanHandlerFile` 一遍）、`426`（`await checkFromOpenapi` 与 `439-441` 之间无任何写文件调用）
  - 同模式还存在于 `packages/cli/src/contract/run.ts:109-115`（`implementedRouteKeys(roots)`，但 `run.ts` 只做单遍实现键扫描，无双遍 handlers，此处不强制改）
- **热路径证据与循环规模**：
  - `checkApi`（`ojm api --check`，以及契约漂移门禁 `tests/templates/contract-drift-guard.test.ts`、watch 检查链路）每次运行都对全部 `api.ts` 做两遍完整工作：
    - 第 1 遍 `implementedRouteKeys`：读文件 + 非 stub 文件 `ts.createSourceFile` + AST 遍历（`scanHandlerFile` 内部 `collectRouteDecls`/`collectObjectDecls`/`collectCallDecls`/`walk` 整棵树）；
    - 第 2 遍 `checkApi` 第 439-440 行：再读一遍 + 再 `ts.createSourceFile` + 再 AST 遍历（**包含 stub 文件**，因为 `handlers` 要对账全部 handler）。
  - 在 `templates` 上实测：模块 api 树共 **56 个 `api.ts`（全部非 stub）、121 条端点**；`checkApi` 单次总耗时 **89.6ms**。此外 `checkApi` 第 445/448 行 `checkWsAnonymous`/`checkApiImports` 也会 parse 源文件（`checkApiImports` 遍历约 131 个 `.ts` 文件做 AST，实测 ~52ms，含跨路由 import 逻辑，不在本条最小改法内合并以免碰判定逻辑）。
- **现状开销（实测）**：
  - 对 `templates` 的 `apiModuleRoots` 实测：`implementedRouteKeys(roots)` 耗时 **14.9–33.2ms**（多次测量区间，冷/热 fs cache 差异），第 2 遍 `scanHandlerFile` 全量扫描耗时 **13.9–31.6ms**，合计 **~29–47ms**，其中约 **14–31ms** 是对非 stub `api.ts` 的纯重复读取与重复 `ts.createSourceFile`（约占 `checkApi` 89.6ms 总时长的 **15%–30%**）。
- **最小改法**：
  1. `scanHandlerFile`（`handler-scan.ts:276`）增加可选第 4 参 `text?: string`，第 277 行改为 `const source = text ?? readFileSync(filePath, "utf8");`（默认参数行为与原来逐字节一致）。
  2. `implementedRouteKeys`（`handler-scan.ts:392`）改为把已读出的 `text` 传给 `scanHandlerFile(f, root.dir, root.name, text)`（独立消除第 388→392 行的重复 `readFileSync`）。
  3. 新增内部小函数（不导出或仅内部用）一次产出 `{ handlers, implemented }`：按 `roots` 顺序、`walkApiFiles` 顺序遍历每个 `f`，读一次 `text`，调用一次 `scanHandlerFile(f, root.dir, root.name, text)` 得 `rows`，把 `rows` push 进 `handlers`；仅当 `!/^\/\/ (?:ojm|ram)-api:stub /.test(text)` 时把 `rows` 的 `pathKey(row.method, handlerAbs(row))` 加入 `implemented`（判断条件与 `handler-scan.ts:390` 完全相同）。
  4. 在私有函数 `checkFromOpenapi`（`check.ts:377`，已用 `rg` 确认未导出、无外部引用）与 `checkApi` 之间共享该次扫描结果：`checkFromOpenapi` 内用传入的 `implemented` 替代第 405 行现场调用 `implementedRouteKeys(roots)`，`checkApi` 第 439-440 行直接用返回/共享的 `handlers` 传给 `reconcileRoutes`。保持第 426-441 行 `violations` 先 push `checkFromOpenapi` 的违规、再 push `reconcileRoutes` 的违规顺序不变。
- **零行为变更论证（5 项）**：
  - **返回值（含引用/顺序/重复）**：`handlers` 元素顺序与原 `roots.flatMap(...walkApiFiles...scanHandlerFile)` 完全一致（同一个 `walkApiFiles` 遍历顺序、每文件 `rows` 顺序一致）；`implemented` 是按相同 `roots`/`walkApiFiles` 顺序、跳过相同 stub 头正则文件后加入相同字符串键的 `Set<string>`，键插入顺序也完全一致。且 `implemented` 在下游 `emit-stub.ts:132-135` 仅通过 `opts.implemented.has(...)` 做成员查询（已核实），不依赖任何外部引用。每次调用新建数组/Set，不跨调用共享可变对象。
  - **抛错类型与消息**：读取失败抛出的 `ENOENT` 等 `fs` 错误类型/消息一致（都是 `readFileSync` utf8）；AST 解析在 `ts.createSourceFile` 对普通字符串不抛业务异常；`reconcileRoutes`/`planStubWrites` 输入相同故行为相同。
  - **副作用次数与顺序**：两者都是纯同步只读函数（已读 `scanHandlerFile` 全文 `handler-scan.ts:276-363`，无任何写文件或 `console`）。把第 2 遍扫描合并进第 1 遍位置后，只是提前了纯读时间，自身进程在 `checkFromOpenapi` 与 `checkApi` 扫描之间**没有任何文件写入**（`client-path.ts` 的 `loadClientOwners` 无写文件调用、`emitClient` 纯内存生成、`planStubWrites` 只做 `readFileSync` 规划，写盘函数 `applyStubWrites` 在 `emit-stub.ts:214` 且 `checkApi` 从不调用——均已 grep 核实）。减少的 `readFileSync`/`ts.createSourceFile` 本身无可观测外部副作用。
  - **日志输出**：`scanHandlerFile`/`implementedRouteKeys` 均无日志，`violations` 顺序不变故最终打印/返回的违规顺序不变。
  - **缓存失效时机**：单次函数调用内的局部变量，函数返回即释放，无跨命令缓存，不影响 G-4 新鲜度。
- **现有测试与建议表征测试**：
  - 现有覆盖：`packages/cli/src/contract/__tests__/check-api.test.ts`（直接 3 处 `checkApi(`）、`tests/cli/contract-check.test.ts`、`tests/cli/contract-nested-groups.test.ts`、`tests/cli/contract-exempt.test.ts`、`tests/cli/template-notification.test.ts`、`tests/templates/contract-drift-guard.test.ts`（另有全仓 42 个测试文件引用 `checkApi(`）。
  - 建议表征测试：构造同时含「非 stub 正常 handler、stub 头 `// ojm-api:stub ` 文件、多目录同路由键、`method` 大小写混合」的临时 api 根，断言新合并函数产出的 `handlers` 与 `implemented` 分别与旧两段代码 `toEqual`（含 `Set` 转数组顺序）。
- **风险**：低。注意不要为省事直接用 `handlers` 反推 `implemented` 而漏掉 stub 过滤条件——按文件保留 `isStub` 或在合并循环里同步生成两个集合即可严格等价（上面最小改法已按此给出）。

---

### A3. 单次命令内 `apiSrcOf`/`apiModuleRoots`/`tryResolveLayout` 局部去重，消除 `apiRootOf` 触发的 O(组数 × 模块数) 目录树扫描

- **位置**：
  - `packages/cli/src/layout.ts:322-329`（`apiSrcOf`：`layout.kind === "module-root"` 时每次调用 `scanModules(layout).find(...)` → 全量 `scanModuleRoot` readdir + `statSync`；legacy 分支只是纯 `path.join` 很便宜）
  - `packages/cli/src/contract/check.ts:381,384`（`checkFromOpenapi` 内 `tryResolveLayout(cwd)`、`apiModuleRoots(layout)`）、`399`（`apiSrcDir`）、`404`（`apiRootOf: (m) => apiSrcOf(layout, m)`）、`435,436,437`（`checkApi` 第 2 次 `tryResolveLayout`/`apiSrcDir`/`apiModuleRoots`）、`451`（第 3 次 `tryResolveLayout(opts.cwd)`）
  - `packages/cli/src/contract/emit-stub.ts:149-153`（`planStubWrites` 按排序后的 `groups` 逐组调 `opts.apiRootOf(module)`）
  - `packages/cli/src/contract/run.ts:105-112`（`runFromOpenapi` 同样的 `apiRootOf` 模式）
- **热路径证据与循环规模**：
  - `planStubWrites` 为每个契约模块分组调用一次 `apiRootOf`。在模板工程上契约 `openapi.json` 有 97 paths / 121 endpoints、约 100 个未实现/部分实现分组（`planStubWrites` 的 `apiRootOf` 按组调用）；多模块大型工程分组数可达数百，模块数 M 也可能几十，复杂度 O(组数 × 模块数) 的 `scanModuleRoot` stat 风暴。
  - `tryResolveLayout` 会读布局标记/manifest 文件，`apiModuleRoots` 也会扫描模块目录，单次 `checkApi` 重复跑了 3 遍 `tryResolveLayout`、2 遍 `apiModuleRoots`。
- **现状开销（实测）**：
  - 在 `templates` 上实测 200 次循环：`scanModules` 平均 **0.1165ms/次**，`apiSrcOf` 平均 **0.1063ms/次**；**连续 100 次 `apiSrcOf` 耗时 11.0ms**（而实际 `planStubWrites` 内不同模块名重复出现时几乎全是重复扫描）。在几百组、更大模块树的工程上仅这项就可达数十到上百 ms。
- **最小改法**：
  1. 在 `checkFromOpenapi`（`check.ts:401-405`）和 `runFromOpenapi`（`run.ts:109-114`）的 `apiRootOf` 闭包外加一个局部 `Map<string, string>`：
     `const apiRootCache = new Map<string, string>();` 闭包内 `let v = apiRootCache.get(m); if (v === undefined) { v = apiSrcOf(layout, m); apiRootCache.set(m, v); } return v;`（返回的是字符串原始值，非对象引用）。注意该 Map 只活在 `planStubWrites` 调用期间，`planStubWrites` 一结束闭包即弃，**不跨 `applyStubWrites` 复用**。
  2. 在 `checkApi` 内复用布局与扫描根：在 `openapiPath` 校验抛错之后（`check.ts:432` 之后，保证缺 `openapi.json` 时仍先抛 431 行原错误）计算一次 `layout`/`apiSrcDir`/`roots`，传给私有 `checkFromOpenapi`（私有签名内部调整），`checkApi` 第 435–437、451 行直接复用同一 `layout`/`roots`/`apiSrcDir`（`layout?.apiDist` 替代 451 行第 3 次 `tryResolveLayout`）。若 A2 同时实施，`implemented` 也可一并传入。
- **零行为变更论证（5 项）**：
  - **返回值（含引用/顺序/重复）**：`apiSrcOf(layout, m)` 对同一 `(layout, m)` 纯函数返回相同字符串；`apiModuleRoots(layout)`、`apiSrcDir`、`layout.apiDist` 在同一命令执行期间输入对象相同则输出值相同；`roots` 数组元素内容一致，下游 `.flatMap` 顺序不变。无对象引用共享外泄（`roots` 本来就是每次新建的数组，若改为共享同一数组需注意下游是否原地修改——已核查 `check.ts:384,437,445,448` 及 `implementedRouteKeys`/`walkApiFiles` 均只读 `roots`，不做原地 push/splice；如需绝对稳妥可传 `roots.map(r => ({...r}))` 或确认只读，这里核查结果为只读，引用语义一致）。
  - **抛错类型与消息**：`layout` 计算提前/复用都在 `checkApi` 第 432 行缺 `openapi.json` 检查之后、第 438 行 `existsSync(apiSrcDir)` 分支判断之前；`tryResolveLayout`/`apiModuleRoots` 原本在 437 行也会执行，提前到 434 行后仍在同一个同步块且无新写盘插入，抛错类型/消息与先后不变（`tryResolveLayout` 失败返回 null 而非抛错）。
  - **副作用次数与顺序**：`apiSrcOf`/`scanModules`/`tryResolveLayout` 均为只读 `statSync`/`readdirSync`/`readFileSync`。在 `checkFromOpenapi` 的 `planStubWrites` 期间没有任何代码修改 `manifest.yaml` 或模块目录结构（已核实 `planStubWrites` 内只 `readFile`）；`checkApi` 在 426–451 行之间也没有任何写盘调用。`runFromOpenapi` 的 `apiRootOf` 缓存只在 `planStubWrites` 阶段存活，在 `applyStubWrites`（`run.ts:116`）**之前**销毁，不会把旧模块布局缓存带进写 stub 之后。
  - **日志输出**：这些 layout 函数无日志；诊断 `diag.warnings`（`run.ts:120-121`）由 `planStubWrites` 产生，输入不变故输出不变。
  - **缓存失效时机**：严格限定为单次 `planStubWrites` 调用 / 单次 `checkApi` 调用内的局部变量，无任何模块级缓存，完全符合 G-4。
- **现有测试与建议表征测试**：
  - 现有覆盖：`tests/cli/layout.test.ts`、`tests/cli/contract-check.test.ts`、`tests/cli/contract-run.test.ts`、`tests/cli/contract-nested-groups.test.ts`、`packages/cli/src/contract/__tests__/check-api.test.ts`。
  - 建议表征测试：构造「聚合容器 `src/app/api/<name>` 与平铺 `src/<name>/api` 混存 + 缺目录回落路径 + legacy `api/src/<name>` 布局」三类 fixture，断言记忆化 `apiRootOf` 与直接调 `apiSrcOf` 对每个模块返回值 `toBe` 一致；断言 `checkApi` 返回的 `violations` 与改动前快照 `toEqual`。
- **风险**：低。`roots` 数组复用已核查下游全部只读；若后续有人给 `checkApi` 加写 `manifest.yaml` 的逻辑需同步收紧缓存范围（当前无此调用）。

---

### A4. `verifyMarket` 复用首遍 tgz 解压结果，消除迁移一致性检查的二次读盘 + gunzip + untar

- **位置**：
  - `packages/cli/src/market/verify.ts:59-73`（`verifyMarket`：65 行已读 `bytes`，71 行调 `structureCheck(bytes, file)`）
  - `packages/cli/src/market/verify.ts:125-132`（`structureCheck` 内部第 128 行 `readTgz(bytes)` 解压并解 ustar，结果未传出）
  - `packages/cli/src/market/verify.ts:163-182`（私有 `migrationConsistencyCheck`：165 行按同一 `files` 数组重走一遍，167 行再 `existsSync`、171 行再次 `readFileSync` + `readTgz`（gunzip + untar））
- **热路径证据与循环规模**：
  - `verifyMarket` 在 `ojm market verify` 及发布/试车验包链路对整个 CDN 目录下所有 `.tgz`（第 57 行 `readdirSync` 过滤 `.tgz` 后 `.sort()`）逐个检查。
  - 当前每个 `.tgz` 在内存里被完整 gunzip + ustar 解析 **2 次**、磁盘读 **2 次**（外加 `.sig` 读取）。`verifyMarket` 第 59–73 行是**纯同步代码块，中间没有任何 `await`**。
  - 本地仓库 `packages/cli/templates/dist/*.tgz`（19 个包）实测单遍「`readFileSync` + `readTgz`」耗时 **8.9ms**（这 19 个仅含后端/小包的 tgz 压缩体积共 0.4MB）。真实市场方案包内嵌 `dist/web` 前端产物与后端产物（本仓 `templates/dist` 目录含 web 产物达 42MB 量级），包体常为数百 KB 至数 MB，第二遍 `gunzipSync` + untar 会放大到数十至数百 ms 级 CPU 阻塞，且纯内存占用翻倍。
- **现状开销（实测）**：
  - 上述 19 个 tgz 单遍读+解 = **8.9ms**，即 `migrationConsistencyCheck` 第 171 行重做一遍就白白多花 **~8.9ms**（含 19 次多余磁盘读和 gunzip/ustar），大包场景同比例随解压后字节数增长。
- **最小改法**：
  - 不改 `structureCheck` 的对外返回契约，最小且最稳的做法是：在 `verifyMarket` 第 59–72 行第一遍循环中，顺便记录每个 `file` 成功解出的 tgz entries（或只记录 `migrationConsistencyCheck` 需要的 `mig.content` sha256 结果）。例如给私有 `structureCheck` 加一个可选收集参数，或在 `verifyMarket` 第一遍循环用一个私有 Map `parsed = new Map<string, ReturnType<typeof readTgz>>()`：注意 `structureCheck` 第 128 行 `readTgz` 在 try 里，最小侵入改法是让私有 `structureCheck` 返回时附带或回调出 `entries`（它本就是模块内私有函数，非导出 API）；或者更简单地复用 `bytes`（`Map<string, Uint8Array>` 存第 65 行已读出的 `bytes`），传给 `migrationConsistencyCheck` 的第 3 参，第 171 行改为优先取 `cachedBytes.get(file)` 再 `readTgz`。
  - **推荐传 `bytes` 而非 `entries`**：改动最小（`structureCheck` 一行都不用动），只消除重复磁盘读和 `Uint8Array` 分配的一半，但 `gunzipSync`+untar 仍做两次——**若要连 gunzip/untar 一起省掉（主要收益）则传 `entries` Map**：在第一遍循环里把 `readTgz` 结果存 `Map`，`migrationConsistencyCheck` 命中 Map 就跳过 167–175 行的 `existsSync`/`readFileSync`/`readTgz` try 块，未命中（仅理论兜底）走原逻辑，`catch { continue }` 语义原样保留。
  - 无论哪种，严格保持 `migrationConsistencyCheck` 里 `for (const file of files)` 的遍历顺序、`byName` 的 push/`set` 顺序和 `mig` 的 `find` 正则（`verify.ts:176`）不变。
- **零行为变更论证（5 项）**：
  - **返回值（含引用/顺序/重复）**：`checks` 数组元素内容、字段、顺序完全一致；`passed` 与 `conclusion`（含 `checks.length`）完全一致。`migrationConsistencyCheck` 内部 `byName` 的键插入顺序与每个 `list` 元素 push 顺序（决定不一致时报错信息里的 `versions` 数组顺序）不变，因为两次循环遍历的是**同一个 `tgzFiles` 数组、同一顺序**（`verify.ts:59` 与 `165`），且 `mig.content` 字节完全相同则 sha256 完全相同。
  - **抛错类型与消息**：首遍 `readFileSync`（65 行）在文件不存在时已由 61 行 `existsSync` 拦截（61 行行为不变）；`readTgz` 解压失败原本在 `structureCheck`（130-131 行）和 `migrationConsistencyCheck`（173-174 行）都各自 catch 并走“继续/记失败”分支、**从不向外抛 `readTgz` 错误**。传 `entries` 时需保证：只有首遍 `readTgz` **成功**的 entries 才入 Map，失败的不入 Map，这样第二处 catch 跳过逻辑与原来完全等价（坏包两处都按原路径报“包无法解开”并 `continue`）。`verifyMarket` 外层从不向调用者抛出 `readTgz` 异常。
  - **副作用次数与顺序**：减少的只是对同一文件的第 2 次只读 `readFileSync`/`existsSync` 和第 2 次纯内存 gunzip/untar；验签 `.sig` 读取与 `checks.push` 顺序完全不变。**事件循环零让步论证**：`verifyMarket` 从第 59 行循环到第 73 行 `migrationConsistencyCheck` 全程同步、无任何 `await`，JS 单线程保证本进程没有任何其他代码能在此期间删改 tgz 文件（跨进程在几毫秒内并发删改验包目录属于外部竞态，本就非确定性保证范围）。
  - **日志输出**：`verifyMarket` 及两个私有子函数均无 `console` 输出，结果字符串逐字节相同。
  - **缓存失效时机**：`Map` 是 `verifyMarket` 函数体内局部变量，随单次同步调用结束即释放，绝无跨命令陈旧缓存。
- **现有测试与建议表征测试**：
  - 现有覆盖：`packages/cli/src/market/__tests__/verify.test.ts`；`packages/cli/src/lifecycle/__tests__/market-bundle.test.ts` 等链路测试。
  - 建议表征测试：准备 3 类 tgz fixture——正常含 `0001` 迁移且两版本一致、两版本迁移不一致（断言报错 detail 中版本列表顺序一致）、损坏不可 gunzip 的 tgz 与缺迁移文件的 tgz——断言优化前后 `verifyMarket({ file })` / `verifyMarket({ projectRoot })` 整个返回对象 `toEqual`。
- **风险**：低。只需留意 `readTgz` 失败项不入缓存 Map（或缓存为哨兵并在第二处保持 `continue`），不要把“解析失败”和“无缓存”混为一谈导致行为分叉。

---

## B 类：存在收益但有行为/时序风险，只记录证据不改代码（7 条）

> 以下均涉及 SQL 语句数/顺序、连接池并发到达顺序、锁/错误时机或并发写交错，触碰 G-4 红线，不建议在“零行为变更”前提下直接改。

1. **B1. 权限安装/同步嵌套 N+1 查询与逐行 UPDATE**
   - 位置：`packages/cli/templates/src/app/api/_platform/_shared/service/domain/solution-perms.ts:54-91`（`m.roles` 循环内每个角色查 `sys_role`（约 55 行）、每个权限 code 查 `sys_role_permission`（约 68 行）、每个声明权限查 `sys_permission`（约 79 行）；另有过期项逐条 UPDATE（约 91、98 行））。
   - 开销机制：查询次数 = O(角色数 × 每角色权限数 + 声明权限数)，模块注册/权限同步时随角色和权限声明规模放大。
   - 为何 B 而非 A：合并为 `IN (...)` 批量查询或并发查询会改变 SQL 语句数、返回行序、部分失败时已执行的写副作用与错误码时机（G-4）。

2. **B2. 模块注册阶段按 setting / route / 废弃键逐条查写**
   - 位置：`packages/cli/templates/src/app/api/_platform/_lifecycle/steps/register.ts:145,179-216`（约 180 行每个 setting `SELECT sys_setting`、216 行每个路由 `SELECT sys_solution_route`、145 行循环逐 key `UPDATE deprecated:1`，另 279–281 行多次全表扫描）。
   - 开销机制：每次模块注册/升级对 N 个配置项和 M 条路由产生 N+M 次网络往返。
   - 为何 B：批量预取 + 内存 Map 比对虽常见，但批量 UPDATE 合并会改变行锁顺序、唯一约束冲突触发时机与部分写入边界；且注册处于 lifecycle 补偿事务流程中，失败补偿语义敏感（G-4）。

3. **B3. 角色与用户绑定关系的循环单条 INSERT（事务内 N 次往返）**
   - 位置：`packages/cli/templates/src/app/api/_platform/_shared/service/domain/roles.ts:102-106`（`createRole` 循环 insert 权限）、`117-121`（`updateBindings` 循环 insert）；`packages/cli/templates/src/app/api/_platform/_shared/service/domain/users.ts:260-264`（`updateUserRoles` 循环 insert 用户角色）。
   - 开销机制：角色权限数/用户角色数为 k 时，事务内执行 k 次单行 INSERT 网络往返。
   - 为何 B：合并为多行批量 INSERT 会改变自增主键分配、语句数、触发器执行次数/顺序以及部分唯一约束冲突时的错误表现（G-4）。注：`roles.ts` 删除角色后 `invalidateHolders` 与 `sys_user_role` 查询先后属于正确性话题，非本次性能范畴，不混入。

4. **B4. 鉴权快照 `loadSnapshot` 未命中缓存时 3 次串行 DB 往返**
   - 位置：`packages/cli/templates/src/app/api/_platform/_shared/service/infra/access.ts:37`（模块级 `cache` TTL 10s）、`45-52`（依次查 `users`（46）→ `sys_user_role`（47）→ `sys_role_permission`（51））；`80-83` `invalidateUser` 线性遍历缓存键。
   - 开销机制：缓存未命中时 3 次串行 RTT；高并发缓存同时过期时（thundering herd）请求都会走 3 串行查询。
   - 为何 B：`userRows` 与 `roleRows` 虽无数据依赖，但改 `Promise.all` 并发会改变连接池占用数、SQL 到达后端顺序与首个失败抛出时机；而调整 TTL、跨请求去重或缓存粒度又会直接改变数据新鲜度与多请求可见性，违反 G-4。

5. **B5. 分页查询 `count` 与 `list` 严格串行（`paged` / `pagedFactory`）**
   - 位置：`packages/cli/templates/src/app/api/_platform/_shared/service/infra/query.ts:33-43`（`paged`）、`49-61`（`pagedFactory`，尤其 54–59 行先 `count` 再按 `total !== 0` 条件查 `list`）；另 `86-94` `allRows` 按 `offset` 循环翻页（offset 依赖前页结果无法并发，属固有设计）。
   - 开销机制：分页接口每次固定 2 次串行 DB RTT。
   - 为何 B：`pagedFactory` 在 `total === 0` 时当前**不会执行 list 查询**；若改 `Promise.all` 并发，空结果页也会多打一次 list 查询，且改变 SQL 并发执行与错误先后顺序（G-4）。

6. **B6. `updateUserRoles` 单请求内对同一目标用户重复 `rolesOf` 查询**
   - 位置：`packages/cli/templates/src/app/api/_platform/_shared/service/domain/users.ts:80-85`（`assertCanManageTarget` 内 `rolesOf(targetUid)` 与 `rolesOf(actorId)`）与 `237-252`（`updateUserRoles` 内第 252 行 `before` 再次 `rolesOf(targetUid)`，以及 `assertMembershipAllowed` 相关角色查询）。
   - 开销机制：一次修改用户角色接口对同一 `sys_user_role` 键重复 SELECT 2 次（外加操作者角色查询）。
   - 为何 B：虽然第 81 行与第 252 行之间表面没有针对 `sys_user_role` 的本事务写，但合并/复用读结果会把两个不同时间点的读快照折叠为一个，改变并发管理员同时改角色时的可见性（TOCTOU 语义变化），按 G-4 从严归 B。

7. **B7. 站点物化（`site-materialize`）按模块顺序串行读写文件与状态**
   - 位置：`packages/cli/templates/src/app/api/_platform/_lifecycle/site-materialize.ts:182-187` 与 `235-244`（循环内逐个 `await fsFace().readFile(...)` / `state.write(...)`）；同类小循环还有 `overlay.ts:207-214` 的逐行串行 `await upsertOverlayRow(...)`（`overlay.ts:207` 循环里 `existing.find` 的 O(n×m) 因 n/m 很小归入 C 类）。
   - 开销机制：模块数 × 文件数的串行 await，I/O 延迟线性累加。
   - 为何 B：改并发或调整写入顺序会改变 fs/sidecar 写入交错顺序和中途失败时落盘的半成品集合（部分失败可见性），触碰 G-4。

---

## C 类：微收益（<1ms 或相对快但总收益极小）、非热路径或刻意设计（不建议改）

以下均经过实测或核实，**明确不值得为性能改动**，特别包含几个“初看像 A 类、实测后按 1ms 门槛退回 C”的点：

1. **`entry.js` 在 `buildModules` 里被读 4 次、sha384 2 次 —— 实测总收益仅几 ms，归 C**
   - 位置：`packages/cli/src/build/module-build.ts:77-80`（`sha384` 每次内部 `readFileSync`）、`347-349`（require-stub 检查读 utf-8）、`377`（`chunks` 循环 sha384）、`397`（`assertResolvableSpecifiers` → `collectBareSpecifiers`（136–138 行）再读 utf-8）、`406`（顶层 `integrity: sha384(...)` 再读再哈希）。
   - 实测：在真实构建产物 `packages/cli/templates/dist/web/modules/app/0.1.0/entry.js`（1053KB）上，当前「4 读 + 2 哈希」= **3.19ms** vs 「1 读 + 1 哈希 + 一次 utf8 解码」= **1.34ms**，单模块省 **1.85ms**；`oj-market`（81KB）省 **0.17ms**（0.30→0.13ms）。7 个模块合计约省 2–4ms/次构建（`build/modules` 下小型 entry 只有 0.7–2.4KB，单模块节省在微秒级）。虽逻辑上可合并为纯局部变量复用、不改变任何字节输出，但按“CLI 短时命令 1ms 级节省不值得改”门槛退回 C，留给 team-lead 自行斟酌（若顺手做，只需局部 `buf` + 调已导出的 `collectBareSpecifiersFromSource`（`module-build.ts:114`），风险极低）。

2. **`seedMarketRelease` 对同一 tgz 读两次并解两次 —— 单次 <1ms，归 C**
   - 位置：`packages/cli/src/market/db-seed.ts:41-42`（私有 `manifestOf` 内 `readFileSync` + `readTgz`）、`66-68`（`seedMarketRelease` 第 66 行已读 `bytes`，第 68 行 `manifestOf(tgzPath)` 又读又解一遍）。
   - 实测参考：19 个 tgz 平均每个读+解约 **0.47ms**（8.9ms/19）。虽改成 `manifestOf(bytes, tgzPath)` 只需 2 行且纯函数等价，但每次 seed 仅省亚毫秒级（`walkthrough.ts:300,326,469` 连续 seed 多个 fixture 时累计也就几 ms），按门槛归 C。

3. **mock 路由匹配每次请求重算 `segmentsOf` 与 `toUpperCase` —— 相对快 3.7 倍，绝对值太小**
   - 位置：`packages/cli/src/contract/mock.ts:71-82`（`matchContractRoute` 每次循环对每条 route `route.method.toUpperCase()` 和 `segmentsOf(route.pattern)` 生成新 Seg 对象数组），调用点 `packages/cli/src/dev.ts:359`（前端纯 mock 模式下每个 `/api` 请求调 `resolveMock`）。
   - 实测：121 条路由下 10,000 次匹配当前 **78.3ms（7.8µs/次）**，预编译 segments 原型 **21.1ms（2.1µs/次）**。相对提速 3.7 倍，但一次页面加载 50 个 API 请求仅省 **~0.28ms**，相对网络/渲染开销完全不可感知；若加缓存还要考虑路由表动态替换失效。归 C。

4. **`mcp-catalog.ts` 串行回环调用 MCP 工具 —— 刻意设计，禁止并发化**
   - 位置：`packages/cli/templates/src/oj-market/api/mcp-catalog.ts:245,255-262`（`enumerateRoutedGroups` 循环内串行 `await callMetaTool(deps, headers, "oj_search_tools", ...)` 回环请求本服务）。
   - 证据：第 **245 行注释原文**写明：“顺序调用（不并发）：本函数经 canonical origin 回环取数，并发会挤占服务端 actor 槽”。这是明确的自我保护设计，看着像慢 N+1 循环但绝不能并发或合并，归 C。

5. **shell 导出完整性门禁对同一批 assets 重复读文件/词法解析 —— 仅发布期跑一次**
   - 位置：`packages/cli/src/esm-exports.ts:236-251`（`collectDynamicRequires`）、`343-355`（`collectUnresolvedSpecifiers`）、`398-438`（`collectExportGaps`，414 行 parse imports、406 行 exports 有缓存），由 `packages/cli/shell/scripts/build.mts:814-850` 的 `assertSharedExportsComplete` 依次串行调用（前面 `collectPreloadClosure` 等也读过一遍 assets）。
   - 实测：在真实 `shell-dist/assets`（65 个 `.js`、约 12MB JS，其中 antd 2.2MB、icons 1.55MB）上：`exportGaps` **43ms** + `unresolved` **20ms** + `dynReq` **9ms** = **72ms**。这只在发布 cli/shell 的 `build:shell` 脚本里跑一次（相比数分钟的 rolldown/vite 构建可忽略），且属于发布门禁代码（改动风险与收益不成比例）。另 `esm-exports.ts:316` `collectStaticClosure` 的 `queue.shift()` 队列仅百级，微秒级忽略。归 C。

6. **`collectDefaultModuleDrift` 默认模块防漂移比对每次 `ojm build` 读 2×307 个文件 —— 17.7ms 一次**
   - 位置：`packages/cli/src/scaffold-guard.ts:252-280`（`collectDefaultModuleDrift` 逐文件两侧读入并 `replaceAll("\r\n", "\n")` 比对，约 1.47MB/侧）；另 `readInitInclude`/`readInitExclude` 各解析一次同一 YAML。
   - 实测：307 个受保护文件全量比对 **17.7ms**，每次 `ojm build` 只跑一次（不在 dev 热更新循环里，发布/构建元数据读取开销面前很小）。归 C。

7. **契约文件二次读 YAML 与“先检查后告警”双循环 —— 文件极小且不可合并循环**
   - 位置：`packages/cli/src/bundle.ts:554-568`（循环 1：解析每个契约 YAML 并检查 C2-04/tables/locales）与 `577-592`（循环 2：578 行再次读并 parse 同一 YAML；`checkTables`/`checkLocales` 在 `bundle.ts:503-532`）。YAML 解析本身每个文件仅 ~0.1–0.2ms（合计 ~0.2ms 级）。
   - 特别提示：**绝不能为“复用 YAML 解析结果/合并循环”把循环 1 和循环 2 合并**。循环 1 结束后第 570 行会 fail-fast `throw`；合并会导致原本不该执行的 esbuild `readModuleDefinition` 或 readiness 告警 `console.warn` 提前执行，改变副作用次数与顺序。归 C 并立此警示。

8. **`manifest-contract.ts` 与后端 `preflight.ts` 循环内 `new RegExp` —— 几十 µs 级**
   - 位置：`packages/cli/src/manifest-contract.ts:117`（`nameKeyRe`）、`370`（每个元素为 `web.css` 建 `RegExp`）、在 `400`（permissions）、`432`（roles）、`488,492`（routes）、`531`（settings groups）循环中调用；后端镜像 `templates/src/app/api/_platform/_lifecycle/steps/preflight.ts:88,457-462,478`。
   - 开销：权限/角色/路由声明每项仅数十到数百条，`new RegExp` 一次百 ns 级，每次校验合计几十 µs。提升为模块级正则虽零风险但收益低于噪声门槛，归 C。

9. **`oj-config.ts` 四个读取函数各自重读重 parse `config.yaml` —— 仅启动期少量调用**
   - 位置：`packages/cli/src/oj-config.ts:19,50,79,99`（`readOjApiPrefix`、`readOjPort`/`readOjServerField`、`readOjPluginsDir` 各做 `readFileSync` + `yamlParse`）。
   - 调用点核实：只在启动期调用数次（`dev.ts:258,261,262`、`oj.ts:128,141,168`、`info.ts:84,85`），**不在请求或构建循环里**，一次 YAML 解析亚毫秒级。若做缓存反而有 dev 改配置后不生效的陈旧风险（G-4）。归 C。

10. **`dev.ts` 每请求调用 `proxyApi(ojTarget)` / `proxyWsUpgrade` 生成闭包 —— 相对网络 RTT 可忽略**
    - 位置：`packages/cli/src/dev.ts:355,388`（每 HTTP 请求调 `proxyApi(ojTarget)`）与 `dev.ts:404`（WS upgrade 调 `proxyWsUpgrade`）。
    - 开销：每次仅一次 `new URL` 和一个闭包分配，微秒级，相对代理网络往返毫秒级延迟可忽略。归 C。

11. **前端小组件派生数组未 `useMemo` 与 `host.tsx` 内联 `theme` 对象 —— 不满足 G-5 改动性价比**
    - 位置：`packages/cli/shell/src/host.tsx:500-533`（`HostProviders` 给 antd `ConfigProvider` 传内联 `theme={{...}}`）、`packages/cli/templates/src/app/web/notification/pages/center/index.tsx:59`（`(data ?? []).filter(...)`）与 `packages/cli/templates/src/oj-market/web/components/HistoryDrawer.tsx:37`（`all.filter(...)`）小数组 `filter`（非热路径大列表）。
    - 证据：`HostProviders` 只在偏好变化时重渲染，且偏好真变时主题本来就需要重算；小组件列表只有几条到几十条数据，`filter` 耗时微秒级。React 侧统一结论：**无够格 A 类项**。归 C。
