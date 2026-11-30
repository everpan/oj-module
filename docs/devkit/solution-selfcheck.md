# 方案模块自查与修复：跨请求状态串味

> 适用对象：**方案（solution）作者 / 接手他人方案的维护者 / 审核方案包的运维**。
> 本文自包含：不需要工程仓库里的其它文档即可完成自查与修复。
> 配套能力：`ojm build` 的 `module-state-guard` 静态预警（warn 模式，`OJM_MODULE_STATE_STRICT=1` 收紧）。

## 0. 一句话结论

oj **每请求重建的是 `api.ts` 等 handler 模块**，但你 `import` 的 `api/**/_shared/service/**`
在 isolate 内是 **ESM 单例、跨请求常驻**。把请求内状态（判权快照、当前权限码、当前用户）
缓存在这些 service 的模块级 `let / Map / WeakMap / Set` 里，尤其以 `http` 全局对象为 key，
后一个请求就会读到前一个用户的身份与权限——这就是「跨请求状态串味」。

## 1. 症状速判（命中任意一条就继续查）

| 现象 | 典型形态 |
|---|---|
| 管理员登录后菜单/权限突然全消失 | superadmin 打开方案市场，页面显示某方案「可升级」后，侧栏菜单被清空或变成某个普通用户的菜单 |
| 同一账号连续请求结果不一致 | 同一个 token 连打 5 次同一个权限端点，返回的角色/权限集在两组值之间交替 |
| 刷新后偶发恢复 | 不同请求被分配到不同 isolate，各自缓存了不同用户 |
| 写入串到别的用户 | A 用户提交的数据带上了 B 用户的创建人 ID / 数据范围 |

> 这类问题的特征是**单测全绿、规格全过、真机偶发坏**——模块级状态在「直引 service 的
> vitest」里不会跨用例存活，只有真 oj 的 isolate 复用才会暴露。

## 2. 自查清单（按顺序做，约 10 分钟）

### 2.1 构建期预警（最快）

```bash
cd <方案工程根>
ojm build                              # 看输出里有没有「模块级可变状态预警」
OJM_MODULE_STATE_STRICT=1 ojm build    # CI 用：命中即构建失败
ojm market publish --real              # 发布链路同样会扫
```

门禁只扫**方案模块**的 service 层（路径含 `_shared/`、`service/`、`domain/`、`infra/`），
内置模块 `src/app`、`src/oj-market` 自治不扫。只读常量集 `const X = new Set([...])` 不报。

### 2.2 源码 grep（不依赖 CLI 版本）

```bash
# 模块级可变容器 / 变量（顶格声明）
grep -rnE '^(const|let|var) [A-Za-z_$][A-Za-z0-9_$]*\s*=\s*new (Map|WeakMap|WeakSet)' src/*/api
grep -rnE '^let [A-Za-z_$]' src/*/api

# 以跨请求复用的 http 全局为 key 的缓存（最危险）
grep -rnE '\.(set|get|has|delete)\(http[,)]' src/*/api

# 模块级 Set 又被写入
grep -rnE '^(const|let) [A-Za-z_$][A-Za-z0-9_$]*\s*=\s*new Set' src/*/api | grep -E '\.add\(|\.delete\(|\.clear\('
```

命中后逐条判断：该状态是否**只在一个请求内有效**？若是，按 §3 修；若确实需要跨请求，落库。

### 2.3 端点行为自查（真机）

登录一个高权限账号，连打你们的「我的权限 / 当前用户」端点：

```bash
for i in 1 2 3 4 5; do
  curl -s <站点>/api/<你的模块>/my-access \
    -H "Authorization: Bearer $TOKEN" -H "X-TENANT-ID: <租户>" \
  | python3 -c "import sys,json; d=json.load(sys.stdin)['data']; print(d.get('roles'), len(d.get('permissions') or []))"
done
```

**判定**：5 次输出必须完全一致且包含你自己的角色。出现别的角色、或角色在两组之间交替，即已串味。

### 2.4 回归测试（防复发）

加一个「同一 isolate 内多用户交替请求」用例：两个不同角色的用户交替打权限端点，断言每次
都返回自己的角色/权限。用例要点：

- 模拟 oj 的真实模型：**`http` 全局对象跨请求复用，只有 `http.user` 每请求新建**；
- 同时钉住三件事：平台判权出口不串味、`http.user` 作 key 不串味、`http` 作 key 的反例确实串味（反证门禁必要性）。

框架模板仓库在 `packages/cli/templates/tests/module-state-cross-request.spec.ts` 有一份
可直接复制的参考实现；业务工程若随模板带了 `tests/` 目录，可照此跑。

## 3. 修复方案（按推荐顺序）

### 方案 A：删掉自带判权缓存，直连平台出口（首选）

判权/权限列表这类数据，**不要**在方案里自带第二套缓存——平台 `_platform/_shared/service/infra/access`
已是 DB 权威 + `tenant|uid` 短 TTL，方案里再包一层 `WeakMap<http>` 只会引入串味。

```ts
// ✗ 错：共享代理里的跨请求缓存
const accessCache = new WeakMap<object, AccessSnapshot>();
function currentAccess() {
  const hit = accessCache.get(http);
  if (hit) return hit;
  const fresh = load();
  accessCache.set(http, fresh); // 第二个用户会命中这里
  return fresh;
}

// ✓ 对：直连平台出口（平台自带缓存，方案零状态）
function currentAccess() {
  return platformCurrentAccess().then(async t => ({
    roles: t.roles,
    bindings: await loadBindings(t.roles),
  }));
}
```

### 方案 B：请求内临时值以 `http.user` 为 key

需要在 handler → service 之间传递「当前权限码」「当前操作上下文」这类**仅本请求有效**的值时，
key 必须用**每请求新建**的 `http.user` 对象，不能用跨请求复用的 `http`：

```ts
const codeByRequest = new WeakMap<object, string>();
const setCode = (code: string) => {
  if (http.user)
    codeByRequest.set(http.user, code);
};
const getCode = () => (http.user ? codeByRequest.get(http.user) ?? "" : "");
```

> 更彻底的做法是用框架提供的 request-local 面（若你的 cli 版本有），让模块不再自己管理 WeakMap。

### 方案 C：确实需要跨请求的状态一律落库

限速、节流、去重窗口、审批聚合等跨请求状态，必须落库或走 oj 持久面。模板先例：
`sys_login_throttle` / `sys_rate_window`（迁移 `0009`）、以 `sys_oplog` 自身为锚的 deny 聚合窗口。
不要期待「进程内 Map 在 oj 下能跨请求」——它连单实例都跑不对。

### 豁免（仅限确认安全的模块级缓存）

```ts
// ojm-allow-module-state: D10 判权短 TTL 缓存，写路径同步失效
const cache = new Map<string, number>();
```

豁免注释必须写原因；没有原因的豁免视为未修复。

## 4. 修复后验证

```bash
OJM_MODULE_STATE_STRICT=1 ojm build            # 门禁零命中（或只剩带原因的豁免）
pnpm exec vitest run --config packages/cli/templates/vitest.config.ts module-state-cross-request
# 真机：§2.3 连打 5 次一致；两个不同角色账号交替请求各取各的权限
```

## 5. 已发布方案包的处置

- **不要直接改 CDN 上的 tgz**：签名覆盖整包 sha256，改一个字节即验签失败；没有发布私钥就无法重签。
- 按 §3 修好**源码**后升版本号重新构建、签名、发布（如 `0.6.172+`）。
- 在发布说明里注明「修复跨请求权限串味」，便于部署方判断是否升级。
- 部署方升级前若已在生产，可先重启 `oj serve` 清掉被污染的 isolate 作为临时缓解——
  这不是修复，重新加载后仍会复发。

## 6. 仍无法定位时

带上以下信息提问：① `ojm build` 的预警输出；② §2.2 的 grep 命中清单；
③ §2.3 连续 5 次的实际返回；④ 方案版本与 cli/oj 版本（`ojm --version`、`oj --version`）。
