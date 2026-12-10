# `ojm build` 元数据读取裸导入桩缺 JSX 导出面修复计划（2026-12-10 10:26）

## 背景

2026-12-10 全量线演练（§0.5 打包态 cli/runtime 0.2.105）实锤：用户模块 `entry` 图含**顶层 JSX**
（`src/<mod>/web/pages/routes.tsx` 写 `element: <BooksPage />`）时，`ojm build` 在元数据读取
阶段（`readModuleDefinition`）抛：

```
TypeError: (0 , import_jsx_runtime2.jsx) is not a function
    at …/.ojm-tmp-*/entry.js:276:58
```

错误无人话指引、不指路根因，整个 build 挂死（exit 1）。

**根因**（桩机制三层）：

1. `readModuleDefinition` 用 esbuild（`jsx: "automatic"`）把 entry 打成单文件后真 `import()`
   读 `defineModule` 元数据；裸导入一律经 `makeBareImportStubPlugin` 桩成「可无限链式调用的代理」。
2. 桩的具名导出面 `names`（ownKeys / getOwnPropertyDescriptor 白名单）来自
   `collectBareImportedNames` 对**源码级 import** 的扫描 + 成员访问推断——它只看得见
   `import { x } from "y"` / `ns.foo()` 这种显式写法。
3. esbuild `jsx: "automatic"` 编译器**注入**的 `import { jsx, jsxs, Fragment } from
   "react/jsx-runtime"` 在源码中不存在 → 桩的 `names = []` → esbuild 的 `__toESM` 拷贝
   （按 ownKeys 枚举）零具名导出 → `import_jsx_runtime.jsx === undefined` → 顶层 JSX
   求值即炸。entry 图无顶层 JSX（教程形态 `lazy(() => import(...))` + `createElement`）时
   永不触发该路径，故历史演练与模板自带模块全绿——**用户最常见的 routes 写法恰恰必炸**。

**反常识记录**：esbuild 的 JSX 注入导入对源码扫描不可见——「自动」通道不改变源码文本，
任何依赖「扫描源码推导导出面」的机制都必须把编译器注入通道的导出面作为内置知识。

## 目标（SMART）

- `readModuleDefinition` 对含顶层 JSX 的 entry 图成功返回 `{name, version}`（不再抛
  not-a-function）；教程形态（lazy + createElement）行为零变化。
- 修复落在桩具名导出面：对 `react/jsx-runtime` 恒补自动 JSX 导出面
  `["jsx", "jsxs", "Fragment", "jsxDEV", "jsxsDEV"]`（值恒为可调用代理，多声明零副作用；
  dev 形态 `jsxDEV` 与生产 `jsx` 同覆盖）。
- 版本推进 0.2.105 → 0.2.106（cli + runtime lockstep）。

## 非目标

- 不改 `collectBareImportedNames` 的扫描语义（源码级推断对其余裸导入仍然需要——
  `__toESM` 拷贝依赖具名导出面真实存在，全量放开 names 会让拷贝语义漂移）。
- 不在本计划处理「错误无人话指引」（同面改进，另案）。
- 不触碰 vite 模块构建本体（缺陷在元数据读取段，构建段无恙）。

## BDD 用例（TDD 锚）

```gherkin
功能: readModuleDefinition 支持顶层 JSX 的 entry 图

  场景: entry 图含顶层 JSX（routes.tsx 的 element: <Comp />）
    给定 工程 src/demo/web/entry.ts（defineModule + routes 引 ./pages/routes）
          且 src/demo/web/pages/routes.tsx 顶层写 element: <DemoPage />
          且 src/demo/web/pages/index.tsx 导出 DemoPage 组件（含 JSX）
    当  调用 readModuleDefinition(entry.ts, projectRoot)
    那么 返回 { name: "demo", version: "0.1.0" }，不抛 "(0 , import_jsx_runtime" 系错误

  场景: 教程形态回归（lazy + createElement，无顶层 JSX）
    给定 同上工程但 routes 用 lazy(() => import("./pages/index")) + createElement 图标
    当  调用 readModuleDefinition
    那么 同样成功返回 name/version（行为与修复前一致）

  场景: 其它裸导入桩语义不漂移
    给定 工程内存在显式 import { useQuery } from "@tanstack/react-query" 的源文件
    当  调用 readModuleDefinition
    那么 桩具名导出面仍含 useQuery（既有推断路径不被内置导出面覆盖逻辑破坏）
```

## 任务（INVEST）

- [x] T1 本计划文档（本文档）
- [x] T2 红测：`packages/cli/src/__tests__/module-def-jsx-stub.test.ts`（3 场景，临时工程夹具）——2 红 1 绿（顶层 JSX 两场景复现缺陷签名）
- [x] T3 修复 `packages/cli/src/build/module-def.ts`：`makeBareImportStubPlugin` 对
      `react/jsx-runtime` 并集内置导出面
- [x] T4 绿测 + 全量 cli 单测（根仓 `pnpm test:cli`）+ eslint——758 全绿（含 2 例既有
      vendor-devkit 失败随 prepack devkit 同步产物落盘而愈合）；eslint 零问题
- [x] T5 版本推进 0.2.105 → 0.2.106（cli + runtime 两包 package.json version 字段）
- [ ] T6 合回 feat/ojm（--no-ff）；演练继续（重 pack 0.2.106 续跑全量线）

## 风险与备注

- 内置导出面只对 `react/jsx-runtime` 这一个「编译器注入通道」特判——未来若 esbuild 支持
  其它自动注入裸导入（如 `jsxImportSource` 自定义），同模式追加。
- 修复后 `pnpm dev` 同路径受益（dev 也走 `readModuleDefinition`）。

## 总结（2026-12-10 回填）

- **关键过程**：全量线 §5 实锤用户模块 routes.tsx 顶层 JSX 必炸；隔离复现到
  `readModuleDefinition` 的 esbuild 桩 bundle——`react/jsx-runtime` 桩 `names=[]` →
  `__toESM` 零拷贝 → `jsx` undefined。根因定性为「编译器注入导入对源码扫描不可见」
  （反常识，已记文首）。TDD：3 场景红测（2 红）→ 桩 onLoad 对 jsx-runtime 并集内置
  导出面 → 全绿。cli 单测 758 全绿（既有 2 例 vendor-devkit 失败随 prepack devkit
  同步产物落盘愈合）；eslint 零问题；版本 0.2.106。
- **耗时**：定位根因 ≈25min（含打包副本 OJM_DEBUG 堆栈与 bundle 解剖）；计划+TDD
  修复+bump ≈15min；合计 ≈40min。
