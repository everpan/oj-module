# 配置表（DSN）方式演练计划（2026-12-14 10:49）

## 背景

oj v0.2.0 起 `-c` / `--dsn` 指向 DB DSN（`sqlite://` / `mysql://` / `postgres://`）时，
配置存入该库的 `_oj_config` 表，`oj serve` 以 supervisor/worker 形态运行，
`{base}/_system/config` 升级为完整 CRUD（`api-manual.md`「v0.2.0：DSN 表配置 + CRUD」、
`scenarios.md` 场景 95）。当前 `framework-verification-playbook.md` 只覆盖 YAML 文件配置形态。

本轮目标：以 cli/runtime `0.2.201` + oj `0.2.1` 发布包形态 fresh init 工程，
读取工程 `config.yaml` 的 `db.default` 作为目标库，用 `oj config init --dsn <db.default> --from config.yaml`
导入配置表，并以 `-c <db.default>` 起站跑通演练手册关键链路。

## BDD 用例（验收锚）

```gherkin
功能: 用 config.yaml 的 db.default 导入配置表并起站演练
  场景: 离线导入 db.default 配置表
    给定 fresh init 的 my-books 工程，config.yaml 的 db.default 为 sqlite://db.sqlite
    当 读取 db.default 并执行 oj config init --dsn <db.default> --from config.yaml
    那么 db.sqlite 内出现 _oj_config 表，导出文档含 server/db/auth/platform 段
  场景: 配置表模式起站与业务链路
    当 oj serve -c <db.default> --module-root src -b /api --console-log
    那么 supervisor/worker 就绪，_system/health 与登录、业务列表、出厂 oj-market 收敛均通过
  场景: _system/config CRUD 与热换代
    当 superadmin GET /api/_system/config
    那么 返回脱敏 doc（jwt_secret 为 ******）与 generation
    当 PUT {"patch":{"vars":{...}}}?wait=0 → 202 暂存 → POST 空 body 触发
    那么 generation 递增且新 vars 生效；POST ?rollback=1 回滚上一代
    且非 superadmin PUT 返回 403
  场景: 回写 playbook
    当 演练完成
    那么 framework-verification-playbook.md 新增可重复执行的「配置表（DSN）演练」小节
```

## 任务

- [x] P1 本计划文档
- [x] P2 §0.5 pack 0.2.201 双包 → fresh init `my-books`（含 `global.d.ts` 单一真源与 S009 检查验证）
- [x] P3 读取 `config.yaml` `db.default` → `oj config init` 导入 → `oj serve -c <dsn>` 起站
- [x] P4 跑 §6/§7/§7.6 核心检查点 + `_system/config` CRUD / 热更 / 回滚 / 权限负向
- [x] P5 结果回写 `framework-verification-playbook.md`（新增配置表演练节 + 演练记录），回填本计划总结

## 边界

- 不改 `ojm dev` / `ojm preview` 的 YAML 配置链路（DSN 直起走 `bin/oj serve`）。
- 若真机暴露 ojm 侧缺陷（如安装器 DSN 兼容），另起 TDD 修复并补守卫测试。

## 变更记录

- 2026-12-14 10:49 初版。
- 2026-12-14 11:32 全部任务闭环；实锤 2 项跨仓缺陷（supervisor 空闲自退 / 写门禁 roles 相撞），
  playbook 新增 §7.9 + §9 三行 + §11 U11 + 附录 A 基线。
- 2026-12-14 11:55 缺陷处置：上游需求提案
  `docs/migration/oj-requirement-supervisor-idle-exit.md`（U11 修复方案 + 写门禁契约显性化）；
  ojm 侧 roles-in-payload 适配 TDD 落地（`session.ts` signAccess 三参 + `auth-session.spec.ts`
  B4+UPG，模板 vitest 1354/1354 + tsc 0 error）并**真机复验**（auth 段完整位型下登录 token
  PUT 直通 202 → gen+1 → RELEASE 生效）。
- 2026-12-14 12:45 上游 **oj 0.2.2**（`aa8485de`，同日落地的提案采纳）真机复验：U11 空闲保活
  （DSN/YAML 双形态 70s 逐 10s 采样全活 + SIGTERM 原因行）、403 自诊文案、POST 触发收紧
  （viewer 403 实录）、CRUD/回滚/脱敏/删段/导出全链复跑全过；`MIN_OJ_VERSION` 抬 **0.2.2**
  （0.2.1 有 POST 触发安全缺口不回升），vendor/info/init 门禁测试 55/55 绿。
  playbook/§9/§11/提案文档同步标 ✅。

## 总结

- **关键过程**：
  1. P2：§0.5 打包态（0.2.201 双 tgz → 解包 overrides 钉本地）→ fresh init `my-books` →
     build → `ojm api --check` 0/0；REQ-UPG-02a `global.d.ts` 单一真源真机复验（同步 + `.bak`）。
  2. P3：`oj config init --dsn "sqlite://db.sqlite" --from config.yaml` 导入 5 段
     （server/db/vars/auth/tenant；跳过 mounts/platform/fs/secrets）→ DSN 直起
     supervisor/worker 就绪（117 路由行 / 53 api 文件 / migrate 全过）。
  3. P4 遇阻与排查（本轮主戏）：serve 起站后数秒静默自退（exit 0，无日志）。对照实验排除宿主
     进程回收（python http.server 对照组存活、`sleep 300` 存活、oj 自带 `--daemon` 同死）后，
     按用户指示只读 `../oj-bin`（v0.2.1 源码）定位：**`oj/src/supervisor/mod.rs` 主循环 select
     2s tick 臂 `rx.try_recv().ok()` 在通道 Empty 时产出 `None`，命中循环尾 `None => break`
     → `shutdown_all` → exit 0**（tick 臂 2026-12-13 `a0c0d3c4` 定型；普通 HTTP 请求不产生
     SupEvent，>2s 空闲即死）→ 记 §11 U11。
  4. P4 续：superadmin 登录 token 写 `_system/config` 恒 403 `role superadmin required`——
     对照 `serve/src/reload.rs::gate_superadmin`（要 payload `roles`）与 oj-auth 插件（verify 透传
     payload roles）vs 模板口径（roles 不进 claims）→ 交叉缺陷记 §9（模板 `signAccess` 补 roles
     列待办 TDD）。铸签路（`oj exec`）不通（DSN 不吃 / `-d` 挂载检查拒绝），jwt_secret 静态加密
     不可读 → 改走 oj 文档认可的**回环自举**：离线摘 auth 段 + 关 `tenant.require_signed_claim`
     （后者硬依赖 auth 守卫，fail-fast 实锤 §9 第三行）→ **P4c 全绿**：202 暂存+rollout_id →
     POST 触发 gen+1（restart_pending=[vars]）→ RELEASE 生效 sha 变化 → 负向 400×2 →
     脱敏回写 unchanged → rollback gen+1 doc 还原 → 删非保护段 gen+1 → export 段集一致。
     三烟囱（登录/notification/oj-market index 带 token）200。
  5. P5：playbook 新增 **§7.9 配置表（DSN）演练**（含线路表行、回环自举手术脚本、检查点清单、
     4 项已知坑）；§9 增 3 行；§11 增 U11；文首「上次演练结论」与附录 A 各补一条。
- **验证结果**：§7.9 检查点清单 10 项全过（回环自举形态）；三项写入 playbook 的缺陷均有
  源码级定位或双端对照证据；打包态前置链路全绿。
- **遗留**：① ~~模板 roles-in-claims 适配~~ **已修**（TDD + 真机复验，见变更记录第三条）；② ~~U11~~ **已随上游 0.2.2 闭环复验**；
  ③ 安装器平台特权（platform.exec）在 DSN 站点的配置可用性未深验（platform 段不进表，§7.9 坑位③）；
  ④ 旧模板存量工程需重跑 init 或等重打包获 roles 修复；⑤ 提案需求二的 ops 铸签与手册契约行待上游跟进。
- **耗时**：全轮约 43 分钟（10:49–11:32）；其中缺陷定位（含源码对照）约 25 分钟。
