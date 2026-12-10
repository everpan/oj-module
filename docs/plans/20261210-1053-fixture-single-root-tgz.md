# walkthrough/publish fixture 包扁平布局与安装器 §2.9 单根复核不兼容修复计划（2026-12-10 10:53）

## 背景

2026-12-10 全量线演练（§7.4 `ojm market walkthrough`）实锤：**13 项 5 PASS / 8 FAIL**，
8 个失败项全部同一根因——

```
✗ install / reinstall / enable / verify / upgrade / rollback / uninstall / neg-stranger
  —— status=failed stage=extracting：解压复核失败：staging 顶层缺 manifest.yaml
     ——非 §2.9 单根布局包（--strip-components=1 要求包内容为 <name>-<version>/ 单根），不猜包根
```

**根因**（双写漂移 + 单侧硬化）：

1. 安装器 `templates/src/app/api/_platform/_lifecycle/steps/extract.ts`（3f365f5d，
   2026-11-30）解压改 `--strip-components=1` 直接剥离单根，并新增布局复核：staging
   顶层缺 bundle manifest（扁平包被 strip 整体剥掉）即明确失败——**§2.9 单根从此是硬要求**。
2. 但合成 fixture 包的生产端 `packages/cli/src/market/publish.ts` `buildFixture()`
   自 phase0（7e359b41）起就是 `createDeterministicTgz(pkg.dir, tgzPath)`——
   `createDeterministicTgz` 成员路径**相对传入目录**，传 `<staging>/<name>-<version>`
   产出的是**扁平包**（`manifest.yaml`、`api/...` 直接为成员名）。
3. 用户真实链路 `bundle.ts` 组包是 `<staging>/<name>-<version>/` 后**打包父目录**，
   单根无恙（§7.5 D 实测 `crm-0.1.0/manifest.yaml` 单根）——故只有 walkthrough /
   `market publish --fixture` 这条合成通道踩雷。3f365f5d 晚于最近一次 walkthrough
   基线（2026-11-12），期间无演练覆盖，缺陷潜伏 10 天到本次真机首发。

**反常识记录**：硬化安全校验（解压布局复核）时，必须同步审计**所有合成/测试载荷
生产端**——单侧硬化会让自演练先红，且 8 项连锁失败把根因藏进「前置安装失败」
噪声里，定位成本高。

## 目标（SMART）

- `ojm market publish --fixture name@ver` 与 walkthrough 产出的 tgz 成员全部以
  `<name>-<version>/` 为根（含 `<name>-<version>/manifest.yaml`），与安装器
  `--strip-components=1` + 布局复核兼容。
- 加布局守卫测试（publish.test.ts 断言 tgz 成员根前缀），防再漂移。
- walkthrough 回到 13/13 PASS。版本推进 0.2.107 → 0.2.108（cli + runtime lockstep）。

## 非目标

- 不改安装器 §2.9 复核语义（单侧正确，是 fixture 生产端要跟上）。
- 不改 `bundle.ts` 组包（本就单根）。
- neg-evil 手造 zip-slip tgz 维持扁平（它就是测 R1 拒收的，期望失败口径不变）。

## BDD 用例（TDD 锚）

```gherkin
功能: market publish --fixture 产出的合成方案包符合 §2.9 单根布局

  场景: tgz 成员全部以 <name>-<version>/ 为根
    给定 publishPackage({ fixture: "demo-solution@0.1.0", ... })
    当  tar -tzf 列出成员
    那么 每个成员都匹配 ^demo-solution-0\.1\.0/（含根目录成员本身）
         且 demo-solution-0.1.0/manifest.yaml 在列

  场景: 根 manifest 内容可经单根路径解出（与 db-seed 抽取口径一致）
    给定 同上 tgz
    当  读 demo-solution-0.1.0/manifest.yaml
    那么 name=demo-solution 且 version=0.1.0
```

## 任务（INVEST）

- [x] T1 本计划文档（本文档）
- [x] T2 分支 `fix/fixture-single-root-tgz`
- [x] T3 红测：`market/__tests__/publish.test.ts` 追加布局两场景（2 红，签名 = 成员缺
      `<name>-<version>/` 根前缀）
- [x] T4 修复 `packages/cli/src/market/publish.ts` buildFixture：打包父目录
- [x] T5 绿测 + 全量 cli 单测 + eslint——15/15 绿；全量 760 绿（期间 verify.test.ts
      同形状解包测试的平面假设暴露并同步修订）；eslint 零问题
- [x] T6 版本推进 0.2.107 → 0.2.108（cli + runtime），host-versions.json 同步产物随提交
- [x] T7 合回 feat/ojm（--no-ff）；重 pack 0.2.108 续跑演练——walkthrough **13/13 PASS**
      （exit 0），`--only neg-evil` 单跑 PASS，报告脱敏 grep 恒空

## 风险与备注

- `createDeterministicTgz(parent)` 时 tgzPath 位于被打的目录内：walk 先于 write、
  staging 为专用 mkdtemp（buildSignedPackage 保证），成员不含自身；注释钉此不变量，
  未来复用者勿把 tgzPath 放进有存量文件的目录。
- walkthrough 的 upgrade/rollback 断言依赖 fixture 0001 逐字节一致——布局变更
  不影响成员内容字节，预期不受影响（绿测验证）。

## 总结（2026-12-10 回填）

- **关键过程**：§7.4 walkthrough 8 项连锁失败（5/13 PASS），根因定位 ≈20min——
  8 个失败全带「前置安装失败」噪声，剥到 stage=extracting 的同一文案后才对齐到
  3f365f5d（2026-11-30，晚于上次 walkthrough 基线 2026-11-12）的 §2.9 单侧硬化：
  安装器要单根，fixture 生产端（phase0 老代码）产扁平包。修复一行（打包父目录），
  但 T5 全量单测把 verify.test.ts 里同形状的平面假设也炸了出来——测试与实现同错
  是「单侧硬化」的典型伴生伤，一并修订。TDD：2 红 → 1 行修复 → 15/15 → 全量 760 绿
  → bump 0.2.108 → 合回 → 重 pack 真机复跑 walkthrough **13/13 PASS**（exit 0），
  `--only` 原子性与报告脱敏检查同绿。教训入库：硬化校验时审计所有合成/测试载荷
  生产端；walkthrough 这类自演练不能跨版本断档 10 天。
- **耗时**：根因定位 ≈20min（8 项噪声里剥根因）；计划+TDD 修复+bump+合并+复跑
  ≈25min；合计 ≈45min。
