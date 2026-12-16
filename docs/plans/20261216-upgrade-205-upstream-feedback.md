# 上游反馈：0.2.104 → 0.2.205 部署升级实测问题

> 状态：**待反馈上游**（`oj` / `@oj-bin/oj` 归 everpan/oj-bin，`ojm` 命令面归本仓 everpan/oj-module）。
> 实测环境：部署实例 `/data/oj/wecom1108`，手写 `config-release.yaml`（YAML 配置模式）+ MySQL，已装 oj-market 0.2.8 / wiz-pm 0.6.271 / wiz-equipment 0.2.1 / wiz-plant 3.3.9。
> 升级路径：`ojm update --to 0.2.205 --yes`（cli/runtime/shell 0.2.205）+ 新 CLI 自带 `ojm vendor`（oj 0.1.158 → 0.2.4）。

## P0：oj 0.2.4 linux glibc 打包形态 supervisor/worker 子进程重执行缺陷

**现象**：`oj serve` 启动即失败，主进程报 `oj serve: ready: slot 0 exited before Ready`，子进程 stderr：

```
serve: error while loading shared libraries: serve: cannot open shared object file
```

`--daemon` 与前台运行都失败；重试 3 次后退出。

**证据（strace）**：

```
# 主进程：正确，经随包 loader 拉起 oj.bin
execve(".../bin/lib/ld-linux-x86-64.so.2",
  ["ld-linux...", "--library-path", ".../bin/lib", ".../bin/oj.bin", "serve", "-c", "./config-release.yaml"])

# worker 子进程：错误，丢了 --library-path 与 oj.bin，把 serve 当共享对象
execve(".../bin/lib/ld-linux-x86-64.so.2",
  ["ld-linux...", "serve", "-c", "./config-release.yaml"])   ← 3 次
```

`bin/oj` 启动器与官方 `@oj-bin/oj-x86_64-unknown-linux-gnu@0.2.4` 包内脚本逐字一致（确认不是部署侧 vendor 损坏），`OJ_BUNDLED_LD` / `OJ_BUNDLED_LIB` 均已正确导出，oj 版本 `0.2.4` 正确。

**判断**：这是 OJ-10（v0.1.126 修复的 `exec.run(["oj",…])` 同类问题）在 **supervisor/worker spawn 路径**的回归——命令解析的「双闸门」（OJ_BUNDLED_LD 在 + 进程映像为 ld-linux）在此路径未生效，回落 `current_exe()`(=ld-linux) 后把子命令当共享对象加载。

**影响**：glibc 打包发行版上 `oj serve` 完全起不来；`OJ_SUPERVISOR=off` 仅在 YAML 配置模式可用（DSN 模式明确拒绝），DSN 站点无逃生口。

**临时绕法**（本次采用）：`Environment=OJ_SUPERVISOR=off` + systemd `Type=simple` 直接监管单进程，去掉 `--daemon`。

**建议上游修复**：

1. supervisor/worker spawn 复用 `exec.run` 的 `ResolvedCommand` 同一套双闸门解析（随包 `ld-linux --library-path <bin>/lib <bin>/oj.bin`），不要在该路径回落 `current_exe()`。
2. 补回归测试：glibc 打包布局下 `oj serve` 能起、worker 子进程 argv 含 `--library-path` 与 `oj.bin`；YAML 与 DSN 两种配置模式都覆盖。
3. 在启动失败信息中点名「打包形态解析失败」而非裸 ld 报错（参照 v0.1.126 的 fail-fast 点名风格）。

## P1：`ojm upgrade` 被移除但旧命令静默成功（exit 0 + 打印帮助）

**现象**：按既有文档/习惯执行 `ojm upgrade --to 0.2.205`，CLI 打印整页帮助后 **退出码 0**，无任何「命令已移除」提示，容易被脚本/CI 误判为升级成功（实际零写入）。

**建议**：对已移除命令保留 alias，输出迁移提示并以用法错误（exit 2）退出；至少不要以 0 退出。

## P2：跨版本升级两步走的可发现性

`ojm deploy update`（只换产物）遇到内置模块源码漂移时 fail-safe 回滚（本次 0.2.104 → 0.2.205：`modified=8 / missing=15`，含 config-audit 域与 0012 迁移），需改跑 `ojm update`。文档已写明，但评估输出只在漂移非零时给一句提示。

**建议**：`deploy update` 评估输出在漂移非零时直接给出可复制的下一步命令（`ojm update --to <version> --yes`），并说明会覆盖内置模块本地修改；考虑 `--sync-source` 一步到位选项（带确认）。

## P2：启动耗时与监管系统启动宽限

MySQL + 多方案站点在 0.2.205 上启动需跑迁移与 seed（实测 7–13s 才 Ready）。systemd 默认 `TimeoutStartSec=90` 通常够，但用短超时的监管系统易误判。

**建议**：文档给出就绪判据（`GET {base}/_system/health` 或日志 `serve: listening`）与推荐启动宽限；supervisor 修复后此项可降级为纯文档。

## 已在本仓修复、无需上游处理的观察项

- 菜单管理覆盖表在生产 shell 宿主链未加载（宿主链无 AuthGuard、不跑 setupApp）：已在 `packages/cli/shell/src/host.tsx` 补 `fetchMenuOverrides()` 两处，随 0.2.103+ 发布（本仓提交 `fa62c788`），本次升级后实测 `GET /api/system/menus` 200。
- 方案 service 模块级 `WeakMap` 以跨请求复用的 `http` 为 key 导致权限串味：由方案作者侧修复（wiz-pm 0.6.177+ 已含源码侧修复），本仓新增静态门禁与自查手册（提交 `76ae8bd8`）。
