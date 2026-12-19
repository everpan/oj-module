# 源码定位请求：sheet 模块未进入部署产物，导致 office CSV 预览页空白

> 面向：**oj-office 源码开发者**（`ojm-platform` 仓库）。
> 状态：线上现象已复现、根因方向已收敛；**源码侧需要定位「为什么 sheet 没进构建产物」**，避免下次再漏。
> 日期：2026-12-18。线上站点：`https://exp.wiz.top`，部署实例路径 `/data/oj/wecom1108`（release 布局 `oj serve --config ./config-release.yaml`）。
> 本文件自包含：证据、环境差异、数据流、定位清单、临时修复与验收都在内，不需要再向排查者追问上下文。

---

## 0. 现象与影响

打开 `https://exp.wiz.top/office/sheets/<docId>/商机`（office 网盘的 CSV 预览会话）时**页面空白**，无法渲染表格。

影响面：office 网盘 CSV 文件（以及任何依赖 sheets 渲染器的预览）全部无法使用；服务端转换正常，只有前端渲染链路断在 API 调用上。

---

## 1. 环境/路径对照（先厘清，避免定位错位）

| 角色 | 路径 | 说明 |
|---|---|---|
| 源码仓库（你的 Mac） | `/Users/ever/git/only-js/oj-office/ojm-platform/` | sheet 源码 `src/sheet` 在此，commit `ff9ed45f`（2026-12-09 起存在） |
| 源码构建产物（你的 Mac） | 上述仓库 `dist/api/sheet-0.1.0.tgz`（23000 字节，12-18 22:50）、`dist/api/manifests.yaml` 第 11 行 `sheet: 0.1.0` | 本机产物齐全 |
| 线上部署机（本次排查环境） | `/data/oj/wecom1108` | 可访问；**`src/` 下只有 `app`、`oj-market`，没有 `sheet`**；`dist/api/` 无 `sheet-0.1.0/`；`cdn/` 无 sheet tgz |
| 本仓（脚手架/框架） | `/data/src/oj-module` | 只用于放本定位文档，不含 sheet 源码 |

**关键事实**：sheet 源码及其 tgz 产物只在你 Mac 上，**不在部署机**。因此「部署机执行 `oj build` 补 sheet」的前提目前不成立，需先把源码/产物送到部署机（见 §4）。

---

## 2. 证据链（线上只读探测，2026-12-18）

### 2.1 服务端转换正常，不是 CSV→xlsx 失败

- `POST /api/office/s3/preview/session` 返回 200：
  - `url = /office/sheets/f152ae630cf4d828b2d87b0da86dfbe6/商机`
  - `kind = "xlsx"`，`writable = false`
- `GET /api/files/read?docId=f152ae630cf4d828b2d87b0da86dfbe6` 返回 `size: 312425` —— `csvBytesToXlsx` 生成的最小 xlsx 快照已落库且可读。
- 结论：office@0.1.5 与 files@0.1.4 在线上运行正常，转换链路没问题。

### 2.2 缺的是服务端 sheet 路由（核心证据）

```
POST /api/sheet/open     → 404 {"code":404,"msg":"no route matched"}
POST /api/sheet/call     → 404
POST /api/sheet/close    → 404
POST /api/sheet/write    → 404
```

- 无 token 与带 Bearer token **结果相同，都是 404**——不是 401/403/405。
- 对照：`/api/files/read`、`/api/files/initiate`、`/api/office/*` 均为已注册路由（返回 401/405/400）。
- 结论：**线上 `dist/api` 没有注册 sheet 模块的 API 路由**。

### 2.3 线上模块清单里没有 sheet

- `GET /modules.json`、`GET /api/oj-market/index`：只有 `app`、`office@0.1.5`、`oj-market`、`wiz-equipment`、`wiz-plant`、`wiz-pm`、`files@0.1.4`。
- `GET /api/_platform/solutions/routes`：只有 `/office→office`、`/oj-market→oj-market`、`/wiz-pm→wiz-pm`。
- 线上 `dist/api/manifests.yaml`（本次实测）内容：

```
_platform: 0.1.0
auth: 0.1.0
files: 0.1.4
notification: 0.1.0
office: 0.1.5
oj-market: 0.2.9
personal-center: 0.1.0
publish: 0.1.0
system: 0.1.0
web: 0.1.0
wecom-bot: 0.1.0
wiz-equipment: 0.2.1
wiz-pm: 0.6.278
```

**无 `sheet: 0.1.0`**；`dist/api/sheet-0.1.0/` 目录不存在。

### 2.4 前端渲染器链路正常（排除前端问题）

- 线上 `/modules/office/0.1.5/entry.js` 与本机 `dist/web` 逐字节一致。
- `/modules/office/prebuilt/sheets/manifest.json` 返回 200，入口 chunk 返回 200，且包含 `openLazyWorkbook` 与 `/sheet/open` 调用。
- 因果链：sheets 渲染器已加载 → 冷启动调用 `POST /api/sheet/open` → 线上 404 → `openLazyWorkbook` 失败 → 页面空白。

### 2.5 部署机现场核对（本次实测）

```
$ ls src/                       → README.md  app  oj-market  styles.css  tsconfig.json   # 无 sheet
$ ls -d dist/api/sheet-*        → 无
$ ls cdn/ | grep sheet          → 无
$ POST /api/sheet/open          → 404 no route matched
```

---

## 3. 根因与数据流断裂点

**根因（已收敛）：部署遗漏。** sheet 模块自 `ff9ed45f`（2026-12-09）起存在于源码仓库，但线上部署一直只带 `office`/`files`；office@0.1.5 把 CSV 预览改为依赖 sheets 渲染器后，缺失的 `/api/sheet/*` 路由才暴露成页面空白。

数据流（闭环）：

```
src/sheet（源码，仅 Mac 仓库）
   └─ oj build --module-root src -o dist/api --no-minify
        └─ dist/api/sheet-0.1.0/ + dist/api/manifests.yaml 增加 "sheet: 0.1.0"
             └─ oj serve 扫描 dist/api 注册路由 → /api/sheet/*
                  └─ 前端 openLazyWorkbook 调用 /api/sheet/open 成功 → 表格渲染
```

线上断裂在第 2 步：`dist/api` 从未包含 sheet 产物，`manifests.yaml` 也没有 sheet 条目。

---

## 4. 需要源码开发者定位的问题清单（核心）

> 这些问题决定「为什么 sheet 没进产物」以及「下次如何不再漏」。请逐条给出结论。

### Q1（必答）构建链路为何漏掉 sheet？

- `oj build --module-root src -o dist/api --no-minify`（或你们实际用的 build 脚本）扫描 `src` 时的模块发现规则是什么？为什么 `office`、`files` 被构建而 `sheet` 没有？
- 是否存在模块白名单/显式清单（如 `init.include.yaml`、构建脚本里的模块数组、solution.yaml 的 `deps`）漏登记 `sheet`？
- 是否 `sheet` 的 `manifest.yaml` 位置/命名不符合发现规则（例如不在 `src/sheet/api/manifest.yaml` 或被 `.gitignore` 排除）？

### Q2（必答）sheet 是「源码模块」而非「市场方案」——发布链路如何覆盖？

- sheet 没有 `solution.yaml`，不走 `ojm market publish`；那它进入 `dist/api` 的唯一路径是不是只有「整仓 `oj build`」？
- 你们的发布流程（`scripts/build-apps.sh` 之类）是否对「非市场源码模块」有专门步骤？若有，为什么线上那次没执行/没带 sheet？

### Q3（必答）为什么必须用 `--no-minify`？

- 排查者的备忘写：「`--no-minify` 必须带，否则 minify 会破坏 auth 逻辑导致登录 500」。请确认根因（minify 对哪段 auth 代码做了什么）以及是否有更稳的修法，让默认构建也能安全带上 sheet。

### Q4（建议）构建期/部署期门禁缺失

- office@0.1.5 的 CSV 预览依赖 `/api/sheet/*`，但部署清单未声明该跨模块运行时依赖。请确认：
  - `sheet` 是否应作为 `office` 的 `deps`（后端 manifest 的 `deps:` 或 solution 契约的 `api.deps`）声明？
  - 构建/安装期是否能加门禁：web 方案依赖的 API 模块未在 `dist/api/manifests.yaml` 时给 warning/error，避免「前端渲染器已加载、后端路由 404」这类半装态上线？

### Q5（确认）前后端版本配套

- office@0.1.5 的 sheets 渲染器与 sheet@0.1.0 的 API 契约是否一一对应？是否存在「渲染器调用了 sheet 模块尚未实现的端点」的风险？

---

## 5. 临时修复（部署侧，等源码定位结论前后都可先做）

> 前提：先把 sheet 源码或产物送到部署机（目前部署机上没有）。

**方式 A（源码构建，优先）**：

1. 把 Mac 仓库的 `src/sheet/` 拷到部署机 `/data/oj/wecom1108/src/sheet/`（含 `api/manifest.yaml`）。
2. 在部署机执行：

```bash
cd /data/oj/wecom1108
oj build --module-root src -o dist/api --no-minify
```

3. 确认 `dist/api/manifests.yaml` 出现 `sheet: 0.1.0` 且 `dist/api/sheet-0.1.0/` 存在。
4. 重启服务：`systemctl restart oj`（本机由 systemd 监管）。

**方式 B（直接用你 Mac 的产物）**：把 `sheet-0.1.0.tgz` 传到部署机，解压到 `dist/api/sheet-0.1.0/`，并在 `dist/api/manifests.yaml` 增加 `sheet: 0.1.0`，重启。

**注意**：不要顺带做备忘里的 `drive-only.ts` 上传修复（§7）；本次只补 sheet。

---

## 6. 验收判据（上线后逐条核对）

1. `POST /api/sheet/open {"docId":"f152ae630cf4d828b2d87b0da86dfbe6"}` 带 Bearer → **200**，且 `workbook.sheets` 非空；无 token → **401**（从 404 变为 200/401 即路由注册生效）。
2. `GET /api/_platform/solutions/routes` 或 `dist/api/manifests.yaml` 能确认 sheet 已登记。
3. 打开 `https://exp.wiz.top/office/sheets/f152ae630cf4d828b2d87b0da86dfbe6/商机` → 渲染出表格，不再空白。
4. 回归：`/api/auth/login`（superadmin/aA123456）仍 200、`/api/office/*`、`/api/files/*` 未被破坏（防 minify/auth 回归）。

---

## 7. 备忘：另一项已修但未上线（独立问题，勿顺带改）

网盘「上传文件对话框」中上传按钮有时无响应：源码侧已修复并提交 `97fa5a9c`（`ojm-platform/src/office/web/drive-only.ts` 的 `guardActive()` 增加实时 `location.pathname` 判定；`useDriveOnlySync` 改用 `useTabKey()`）。该修复需重新构建 office web 产物（如 `bash scripts/build-apps.sh` 后重打包 office-0.1.5 或升新版本）才能在线上生效。

它与本次 sheets 空白**相互独立**，未经确认不要顺带改动。

---

## 8. 不要误判的点

- ❌ 不是 CSV→xlsx 转换失败：快照已生成且可读（`size: 312425`）。
- ❌ 不是缺少 sheets 渲染器：`prebuilt/sheets` 静态资源线上均返回 200。
- ❌ 不是前端路由问题：缺的是服务端 sheet 模块的 API 路由注册，`dist/api` 补齐即可。
- ❌ 不是级联到 office/files 的故障：这两个模块线上工作正常。
