# `ojm init` 生成工程 devDependencies 缺 @dnd-kit 三件套修复计划（2026-12-10 10:36）

## 背景

2026-12-10 全量线演练（§0.5 打包态 cli/runtime 0.2.106）实锤：`ojm init` 全新工程跑
`pnpm typecheck`（根 tsconfig，include `src` 且排除 `src/*/api`）失败 exit=2：

```
src/app/web/system/pages/menus/drag-sequence.ts(1,27): error TS2307: Cannot find module '@dnd-kit/sortable'
src/app/web/system/pages/menus/index.tsx(1,35): error TS2307: Cannot find module '@dnd-kit/core'
src/app/web/system/pages/menus/index.tsx(5,66): error TS2307: Cannot find module '@dnd-kit/core'
src/app/web/system/pages/menus/index.tsx(6,75): error TS2307: Cannot find module '@dnd-kit/sortable'
src/app/web/system/pages/menus/index.tsx(7,21): error TS2307: Cannot find module '@dnd-kit/utilities'
（连带 TS7006 implicit-any ×N，同为类型解析失败的级联）
```

**根因**：模板自带模块 `src/app/web/system/pages/menus/`（2026-12-09 菜单管理拖拽排序引入）
import `@dnd-kit/{core,sortable,utilities}`，而 `packages/cli/src/init.ts` 的
`generatePackageJson` 硬编码 devDependencies 未含这三个包——模板内容与生成器依赖清单
双写漂移（与 scripts 双写同类问题，scripts 已有 `init-packagejson.test.ts` 守卫，
devDependencies 没有）。`vendor/host-versions.json` 中三个包版本齐备
（core 6.3.1 / sortable 10.0.0 / utilities 3.2.2），模板工程自身 workspace 安装正常，
故模板仓内任何门禁都测不出，**真机首发**（全新 init 工程是第一个跑全量 typecheck 的地方）。

**反常识记录**：「同 monorepo workspace 内模板永远绿」不等于「init 出来的独立工程绿」——
模板消费方（init 生成器）与模板内容的依赖契约没有任何门禁看守，新增模板 import
必须同步生成器清单，否则缺陷直达最终用户。

## 目标（SMART）

- `ojm init` 生成工程的 `package.json` devDependencies 含 `@dnd-kit/core`、
  `@dnd-kit/sortable`、`@dnd-kit/utilities`，值为 `host-versions.json` 的具体版本
  （非 `"*"`），全新工程 `pnpm typecheck`（根 gate）exit=0。
- 建立生成器 devDependencies 与模板 import 的双写守卫测试，杜绝再漂移。
- 版本推进 0.2.106 → 0.2.107（cli + runtime lockstep）。

## 非目标

- 不改模板 menus 页实现（内容无恙，缺的是依赖声明）。
- 不引入「扫描模板 import 全量对账」的自动化（本期先钉三件套守卫 + 补依赖；
  全量对账另案评估）。
- 不处理 §5 演练中另见的 `vitest.config.ts` tsc(paths) 边界问题（生成工程无
  @types/node/vitest——按演练边界归类，不入本计划）。

## BDD 用例（TDD 锚）

```gherkin
功能: ojm init 生成工程的 devDependencies 覆盖模板直接 import 的包

  场景: 生成 package.json 含 @dnd-kit 三件套且版本具体
    给定 generatePackageJson(cliRoot, "demo")
    那么 devDependencies["@dnd-kit/core"] = host-versions.json 中的具体版本（非 "*"）
         devDependencies["@dnd-kit/sortable"] 同上
         devDependencies["@dnd-kit/utilities"] 同上

  场景: 双写守卫——模板 web/system 直接 import 的 @dnd-kit 系包必须出现在生成 devDependencies
    给定 模板 src/app/web/system/pages/menus/ 下源文件 import @dnd-kit/*
    当  扫描这些 import 并按包名去重
    那么 每个包名都存在于 generatePackageJson 的 devDependencies（值为具体版本）
```

注：场景 2 为守卫测试（防再漂移），场景 1 为修复本身的回归锚。守卫只覆盖
`src/app/web/**` 的直接 import（生成工程 typecheck 根 gate 的覆盖面），
node_modules 解析型间接依赖不在其列。

## 任务（INVEST）

- [x] T1 本计划文档（本文档）
- [x] T2 分支 `fix/init-dnd-kit-devdeps`
- [x] T3 红测：`init-packagejson.test.ts` 追加 devDependencies 两场景（2 红，签名 =
      `devDependencies 缺 @dnd-kit/*` / `双写漂移`）
- [x] T4 修复 `packages/cli/src/init.ts`：devDeps 补三行 `pin("@dnd-kit/…")`
- [x] T5 绿测 + 全量 cli 单测（根仓 `pnpm test:cli`）+ eslint——4/4 绿；全量 758 全绿；eslint 零问题
- [x] T6 版本推进 0.2.106 → 0.2.107（cli + runtime 两包），host-versions.json 同步产物一并提交
- [ ] T7 合回 feat/ojm（--no-ff）；演练续跑（重 pack 0.2.107）

## 风险与备注

- `pin()` 缺号时 warn 并退 `"*"`——host-versions.json 三个包齐备，预期拿到具体版本；
  若未来被摘除，守卫测试会同时红（值为 "*" 即不满足「具体版本」断言）。
- runtime 包无实际代码变更，仅 lockstep 版本对齐（既有发版纪律）。

## 总结（2026-12-10 回填）

- **关键过程**：全量线 §5 实锤第二个框架缺陷——模板 menus 页（2026-12-09 菜单管理）
  import @dnd-kit 三件套而 init 生成器 devDependencies 漏配，全新工程根 gate
  `pnpm typecheck` exit=2 TS2307 ×5；模板仓 workspace 内恒绿（依赖由根仓提供），
  故为「真机首发」型缺陷。定性：模板内容与生成器依赖清单双写漂移，scripts 已有
  `init-packagejson.test.ts` 守卫而 devDependencies 没有。TDD：2 红 → init.ts 补三行
  pin()（host-versions.json 有号）→ 4/4 绿 + 全量 758 绿 + eslint 零问题；
  版本 0.2.107，host-versions.json 同步产物随提交，--no-ff 合回 feat/ojm。
  教训入库：新增模板 import 必须同步生成器 devDependencies（守卫测试已钉）。
- **耗时**：定位+定性 ≈10min（§5 门禁输出直给）；计划+TDD 修复+bump+合并 ≈15min；
  合计 ≈25min。
