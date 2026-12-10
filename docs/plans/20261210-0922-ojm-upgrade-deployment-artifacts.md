# `ojm upgrade` 只升部署产物计划（2026-12-10 09:22）

## 背景

真机核查（2026-12-10）确认 `ojm upgrade` 对**部署实例**有两个口径性缺陷：

1. **二进制产物未覆盖**：升级链（评估 → 备份 → `pnpm add` → 新 CLI `init --yes` → 漂移检）
   没有任何 vendor 步骤——`upgrade.ts` 全文不引用 `vendorCommand`；`init --yes` 对已存在的
   `bin/oj` 幂等跳过（`init.ts:195`）；cli 包无 postinstall，`pnpm add` 也不碰 `bin/`。
   连带**闸门死锁**：S4 由新 CLI 跑 init，其 `assertExistingOjUsable`（`init.ts:127`）发现
   部署机旧二进制低于新 CLI 的 `MIN_OJ_VERSION`（钉最新发布版 0.1.137）→ 抛错 → 整体回滚。
   部署实例二进制旧一截就永远升不上去，除非手动 `ojm vendor`——升级命令自己恰恰不覆盖
   它该覆盖的二进制。
2. **升级做的是源码同步而非部署产物**：S4 在盘面上的全部动作是源码面（恢复保护根
   `src/app`、`src/oj-market`、刷新框架自治文件、重写 builtin 清单）；真正的部署产物被
   显式声明不动（`upgrade.ts:254`「不受影响：…cdn/ 与 dist/、站点 DB」）。升级"成功"后，
   部署实例跑的还是旧 `bin/oj`、serve 的还是旧 `dist/`——对部署零生效。

## 目标（SMART）

`ojm upgrade [--yes] [--to <version>] [--registry <url>]` 语义收敛为**只升部署产物**：

1. 升级面 = `package.json` 两个 devDep + `node_modules`（pnpm）+ `bin/`（新 CLI 跑
   `ojm vendor` 覆盖）+ `cdn/` 随站 bundle（从新 CLI 的 shell-dist/bundles 刷新）。
2. **不做源码同步**：`init --yes` 退出升级链，`src/`（保护根与自定义模块）全程零接触；
   漂移预览降级为评估信息（提示升级后可手动 `ojm init --yes`）。
3. `dist/` 不自动重建：`mergeShellSite` 会 `rmSync` 清空整个 `dist/`（含 `dist/api`、
   `dist/modules`），只换壳不安全，全量重建需源码走 `ojm build`——收尾提示按需手动执行。
4. 备份 + 回退保持：执行前备份（保留 3 份轮换）；S3（pnpm add）/ S4（vendor）失败回滚
   并报告阶段 + 原始错误 + 备份路径；S5（bundle 刷新）为派生数据，失败降级为警告不回滚。
5. bin/ 仍不在回滚面（前进-only）：vendor 装上的新二进制与回滚后的旧框架可共存
   （能力闸门保证兼容），原设计立场保持。
6. **空目录直接部署**：目标目录不存在或严格为空时，`ojm upgrade` 退化为一次性部署——
   `pnpm add` 钉版目标版本 → 新 CLI 跑 `init --yes` 全量脚手架（src/、config.yaml、证书、
   bin/ 由 init 内置 vendor 下载、cdn/ 随站 bundle）。空目录无既有物，跳过备份；任一阶段
   失败清空已建内容回到空目录。非空且未钉 cli 的目录仍按现状拒绝（不是 ojm 工程）。

## 非目标

- 不自动 `ojm build` 重建 `dist/`（源码构建是部署侧显式动作，且构建失败面大）。
- 不清理 `cdn/` 旧版本 tgz（与 init 既有行为一致：bundles.json 只列新版，converge
  上拉不下拉，旧文件惰性留存）——已知限制，另案处理。
- 不做 DB 迁移（站点运行时自行迁移，既有机制）。

## 命令面

```
ojm upgrade [--yes] [--to <version>] [--registry <url>]
  评估（只读）→ 备份 → pnpm add 新 cli/runtime → 新 CLI 跑 ojm vendor 覆盖 bin/ →
  cdn/ 随站 bundle 刷新（best-effort）→ 收尾提示（init --yes / ojm build 按需手动）
  S3/S4 失败：回滚备份 + 报告（阶段 / 原始错误 / 备份路径）；S5 失败：警告不回滚
```

`--registry` 贯穿全链路：S3 已透传 pnpm add；S4 经 `NPM_CONFIG_REGISTRY` 环境变量传给
vendor 子进程（其内部 `npm view` / `npm install` 同源尊重该变量）。

执行序（每步可失败）：

| 阶段 | 动作 | 失败处置 |
|---|---|---|
| S1 评估 | packument 裁决版本 + 目标模板漂移预览（信息面）+ bin/ 本地版本与 vendor 预告 + 受影响/不受影响声明 | 零写入，无需回滚 |
| S2 备份 | 顶层清单文件（package.json、lock、workspace、config.yaml、web.config.ts、tsconfig 等）→ `.ojm-upgrade/backup-<ts>/` + sha256 清单；保留 3 份 | 备份失败 → 中止（零改动） |
| S3 换版 | `pnpm add -D @oj-module/cli@<to> @oj-module/runtime@<rt>`（显式 --registry 时转发） | 回滚：恢复备份 + `pnpm install` |
| S4 二进制 | spawn `node <proj>/node_modules/@oj-module/cli/bin/ojm.mjs vendor`（新 CLI 闸门裁决；显式 --registry → NPM_CONFIG_REGISTRY） | 回滚同 S3；bin/ 本身不回滚（声明） |
| S5 bundle | `cdn/` 随站 bundle 刷新（新 CLI `shell-dist/bundles` → `cdn/` + bundles.json 重写） | 警告不回滚（派生数据，可重跑补齐） |

保护根整树备份从备份面移除（升级不再写 `src/`，备份随之收敛为顶层文件）。

## BDD 用例（TDD 锚）

```gherkin
功能: ojm upgrade 只升部署产物
  背景: 工程 package.json devDependencies 钉 @oj-module/cli = 0.2.97，
        registry 最新 = 0.2.98；保护根 src/app 有 1 个本地修改文件；
        bin/.oj-version 标记 v0.1.120（旧于新 CLI 门禁）

  场景: 只评估不执行（无 --yes）
    当 运行 ojm upgrade（无 --yes）
    那么 输出含 当前 0.2.97 → 目标 0.2.98、漂移预览（modified=1，注明不再自动恢复）、
      bin/ 本地版本与「vendor 覆盖」预告、「不做源码同步」的受影响面声明
    且 package.json / src/app / bin/ / .ojm-upgrade 均未被写入
    且 退出提示加 --yes 执行

  场景: 已是最新版本
    当 运行 ojm upgrade（当前 = latest）
    那么 输出「已是最新」且零写入，退出码 0
    且 输出提示「如需单独升级二进制：ojm vendor」

  场景: --to 指定不存在的版本
    当 运行 ojm upgrade --to 9.9.9
    那么 拒绝并列出可用的最近版本，退出码 1，零写入

  场景: 完整升级成功路径（无随站 bundle）
    当 运行 ojm upgrade --yes（node_modules 无新 CLI bundle 目录）
    那么 依次：评估输出 → 备份落盘（manifest 含 package.json）→
      pnpm add 收到 cli@0.2.98 + runtime@0.2.98 →
      spawn 新 CLI bin/ojm.mjs 以 ["vendor"] 在工程根执行 →
      bundle 刷新走「无内置 bundle」警告跳过 → 输出「升级完成」
    且 src/app/api/x.ts 本地修改内容逐字节不变（不再 init）
    且 config.yaml、自定义模块 src/my-mod 逐字节不变

  场景: 随站 bundle 刷新
    当 node_modules/@oj-module/cli/shell-dist/bundles/ 有 oj-market-0.2.110.tgz(+.sig)
    那么 cdn/ 收到同名 tgz 与 .sig，bundles.json 列出 name=oj-market/version=0.2.110

  场景: 显式 --registry 贯穿 vendor
    当 运行 ojm upgrade --yes --registry https://reg.example
    那么 pnpm add 带 --registry，且 vendor 子进程收到 NPM_CONFIG_REGISTRY=https://reg.example
    当 未显式给 --registry
    那么 pnpm add 与 vendor 子进程均不带 registry

  场景: pnpm add 失败回滚
    当 pnpm add 以非零退出
    那么 package.json 与 pnpm-lock.yaml 恢复备份内容，回滚后补 pnpm install，
      输出含 失败阶段=S3、原始错误、备份路径，退出码 1
    且 vendor 未被执行

  场景: vendor 失败回滚
    当 新 CLI 的 vendor 以非零退出
    那么 package.json/lock 恢复并 pnpm install，输出含 失败阶段=S4 与原因，
      且声明 bin/ 不在回滚面，退出码 1

  场景: bundle 刷新失败不回滚
    当 cdn/ 被同名文件占位导致刷新抛错
    那么 输出警告（含原因与补齐途径），status=upgraded，package.json 保持新版本

  场景: 备份轮换
    当 .ojm-upgrade 已有 3 份备份再升级
    那么 最旧一份被清理，备份总数 ≤ 3

  场景: runtime 目标版本不存在
    那么 回退 runtime latest 并在输出注明

功能: 空目录直接部署
  背景: 目标目录不存在或严格为空（readdir 为零项），registry 最新 = 0.2.98

  场景: 空目录只评估（无 --yes）
    当 运行 ojm upgrade（无 --yes）
    那么 输出「空目录：直接部署」与目标版本、零写入、提示加 --yes

  场景: 空目录 --yes 部署成功
    当 运行 ojm upgrade --yes
    那么 pnpm add -D cli@0.2.98 + runtime@0.2.98 落在空目录（package.json 由 pnpm 生成）→
      spawn 新 CLI 以 ["init","--yes"] 全量脚手架 → 输出「部署完成」
    且 不产生 .ojm-upgrade 备份目录（无既有物可备份）
    且 不单独跑 vendor 步骤（init 对缺失 bin/ 自带下载）

  场景: 空目录部署失败回滚
    当 新 CLI init --yes 以非零退出
    那么 目录回到空状态（部署期创建的内容全部清除），输出失败阶段与原因，退出码 1

  场景: 非空且未钉 cli 的目录仍拒绝
    当 目录有文件但 package.json 未钉 @oj-module/cli
    那么 按现状报「不是 ojm 工程」，零写入
```

## 任务（INVEST 切分）

- [x] T1 本计划文档（本文档）
- [x] T2 `init.ts`：`placeBundledSolutions` 抽出可复用核心
      （`placeBundledSolutions(destDir, bundlesDir)` 返回落位清单或 null；init 内包装保持
      report/warnings 行为零变化）
- [x] T3 `upgrade.ts`：注入点 `spawnInit` → `spawnOjm`（含 env 参数）；新增 S4 vendor
      （显式 registry → NPM_CONFIG_REGISTRY）与 S5 bundle 刷新（best-effort）；删除
      init --yes 与后置漂移检；评估/收尾文案改口径（bin 预告、不再同步源码、后续手动
      init/build 提示）；备份面收敛为顶层文件（去保护根整树）；空目录分支：跳过备份、
      失败清空回空目录
- [x] T4 测试重写 `packages/cli/src/__tests__/upgrade.test.ts`（上表 15 场景）
- [x] T5 `usage.ts` upgrade 帮助文案（zh/en）同步新口径；确认 `cli.ts` 接线无需动
- [x] T6 版本推进 0.2.104 → 0.2.105（cli + runtime 两包 lockstep，仅 package.json
      version 字段；workspace:* 依赖由发布流水线解析）
- [x] T7 门禁：cli 单测全量 + typecheck + eslint；merge --no-ff 回 feat/ojm；
      回填本文档任务状态与总结

## 风险与备注

- **反常规发现**：`mergeShellSite`（`site-merge.ts:20`）先 `rmSync` 清空整个 `dist/` 再拷
  shell-dist——「只换宿主壳」会连带删掉 `dist/api` 与 `dist/modules`，对部署实例是灾难。
  故 dist/ 刷新不进升级链，只能由全量 `ojm build`（需源码）完成，收尾提示承接。
- **闸门死锁根因**：原 S4 新 CLI init 探测旧 bin/oj 低于新门禁即抛错回滚。新序 vendor
  先行覆盖二进制，init 若后续手动执行时闸门自然通过。
- **vendor 半途失败**（cpSync 中断留下混合 bin/）理论存在：沿用原「前进-only、新旧共存」
  立场，不为此加事务。
- `--registry` → vendor 经 `NPM_CONFIG_REGISTRY`：npm 的 view/install 均尊重该环境变量，
  与 S3 透传 pnpm 同一「用户 registry 意图贯穿全链路」纪律（2026-11-22 真机教训）。
- `UpgradeDeps.spawnInit` 是唯一被移除的注入点：upgrade 不在包公开 exports，仅 cli.ts
  与测试引用，无外部消费者。

## 变更记录

- 2026-12-10 09:22 初版（范围拍板：只升部署产物，源码同步退出升级链）。
- 2026-12-10 09:40 追加两条需求：空目录跑 `ojm upgrade` 直接部署（目标 6 + BDD 第二功能块 +
  T 序调整）；随本变更 bump 版本 0.2.104 → 0.2.105（T6）。

## 总结（2026-12-10 回填）

- **关键过程**：
  - 核查坐实两缺陷（升级链零 vendor 步骤 + init 幂等跳过已有 bin/oj → 部署实例二进制
    永不覆盖；新 CLI 能力闸门拒旧二进制 → 升级死锁回滚；升级的全部写面是源码同步，
    dist/ 与 cdn/ 被显式声明不动）。
  - TDD：先重写 `upgrade.test.ts`（15 场景，红 12）→ `init.ts` 抽 `placeBundledSolutions`
    核心（行为零变化，init 侧改包装）→ `upgrade.ts` 重构（`spawnOjm` 注入点 + S4 vendor +
    S5 bundle 刷新 + 空目录 deploy 分支 + 备份面收敛）→ `usage.ts` 文案 → 版本 bump。
  - 修复桩即发现的测试盲区：bundle-刷新失败场景的 runCmd 桩未模拟 pnpm add 落盘
    package.json，断言「换版保持」会假失败——桩必须模拟真实副作用。
- **门禁**：upgrade 15/15 绿；`pnpm test:cli` 751 过 + 2 存量失败（vendor-devkit 缺
  `devkit/runtime-api-reference.md` 本机同步产物）；根仓 `pnpm test` 与 typecheck 的
  23 项失败 / 1 项报错经 **git stash 基线重跑对比逐字相同**（shell-dist/versions.json
  钉 0.2.13 未随 workspace 重建、缺外部 `oj-wiki-solution` 目录、集成冒烟需 :3000 活
  服务）——本次改动零新增失败；eslint 改动文件零问题；check:circular-deps 通过
  （upgrade→init 新边无环）。
- **分类记录（反常规）**：`mergeShellSite` 以 `rmSync` 清空整个 `dist/` 再拷 shell-dist，
  「升级时只换宿主壳」会连带删掉 `dist/api` 与 `dist/modules`——dist/ 重建只能走全量
  `ojm build`，故不进升级链。另：`pnpm test` 经 `| tail` 管道会把 vitest 非零退出码
  掩成 0，门禁脚本勿加尾管道。
- **耗时**：核查 + 范围拍板 ≈20min；计划文档 ≈10min；TDD 实现 + 重构 ≈20min；
  门禁 + 两轮基线对比 ≈20min；合计 ≈70min。
