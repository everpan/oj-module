# 配置管理页第二轮增强设计（菜单下沉 / db 添加键 / DSN 只读行 / JSON textarea）

日期：2026-12-16 10:30
状态：实施中
上游：`docs/prd/20261215-2248-config-server-audit-design.md`（服务端审计抽屉，已合并）
载体：`packages/cli/templates/src/app/web/system/pages/config/*` + `packages/runtime/src/api/platform-config/patch.ts`
真机环境：模板站 `pnpm dev --config-table`，superadmin / aA123456（seed.sql 口令，must_change=0）

## §0 需求（用户原话 → 工程项）

| # | 原话 | 工程项 |
|---|---|---|
| R1 | 采用 superadmin 登录 | 真机验证口径（E2E 全程 superadmin 身份） |
| R2 | 将配置管理菜单放入 基础管理，成为子菜单 | `/system/config` → `/system/framework/config`，路由对象移入 framework children |
| R3 | 配置管理中的 db 无法添加，需要增加添加键值 | add-key 从 vars 专属泛化为 vars+db；db 仅允许删「本次新增键」 |
| R4 | db('--config') 也需要只读显示配置表 DSN | db 段顶部只读行：`config_path`（0.2.3 GET 摘要回显打码 DSN） |
| R5 | serve 配置中 json 配置值用 textarea 表达多行 | `kind === "composite"` 叶改 Input.TextArea（pretty JSON），解析成功才落 edits |
| R9 | superadmin 的加密信息在 password 输入框末端加查看明文小眼睛，便于对比设置是否 ok；其余用户只能看密文 | masked 叶：editable（superadmin）改用 `Input.Password`（自带眼睛切换，核对所输入明文）；只读层纯密文 Input 无切换——GET 恒服务端脱敏（******），明文不出网，眼睛只揭示当前输入框内容 |
| R8.1 | blob 是否也存在 key 命名区分不同存储配置 | 实锤：blob 双形态——平铺单后端（driver/root 直放段下）与 `blob.backends.<name>` 命名多后端（HashMap，与 db/redis 命名模式同构）并存且平铺非默认即歧义报错；补 blob.driver/root/backends 三键双语文档（骨架保持平铺 local 最小启用形态） |
| R8 | 部署形态段（redis/kafka/es/smtp/oidc 等）也应该有地方添加，否则表配置模式用户无法增加 | 「＋ 添加段」入口（ADDABLE_SECTIONS 骨架字典 6 段：redis/es/blob/smtp/kafkas/rabbits——骨架=最小启用形态，文案源 oj sample/config.yaml）：本地草稿段并入视图/暂存/reload 全套（未触键骨架也随 patch 落库），doc 接管后草稿自动剔除；oidc 形状未证暂不入列表（reload 失败回滚宁缺毋滥） |
| R7 | 「对象/数组以 JSON 文本编辑」此类提示太多；希望每个配置 key/value 的解释放置到每个配置之前，便于确认如何配置与作用 | 新增 config-docs.ts 逐 key 文档字典（29 键 × 双语，文案源 = oj config.yaml 注释 + api-manual）：LeafRow 在每行上方渲染说明行；composite 脚注提示退场（JSON 编辑语义并入各 key 文档） |
| R6 | 同样需要展示 platform 相关配置管理；增加 textarea 的宽度 | **两轮演进**：① 先落地只读伪段（oj LOCAL_ONLY 快照展示）；② 用户裁定「web 表单可增加与修改」→ platform 从 LOCAL_ONLY 移出转**常规表管理段**（oj-bin 0e9513e：WRITABLE_SECTIONS+boot 自播种升级兜底；非 superadmin doc 摘段），页面走既有段编辑/暂存/reload 全套并列入 DANGER_SECTIONS；compositeHint 移入编辑器底部一行（原行内常驻提示列挤压 textarea 宽度） |

## §1 关键事实（代码考古）

- 「基础管理」= `/system/framework`（routes.ts:58，`layout: "parent"` 纯分组），settings/wecom/mcp
  均以其子路由呈现——config 下沉后路径对齐 `/system/framework/config`。
- add-key 现为 vars 专属（config-view.tsx:752 `showSection === "vars"`）；onDelete 同样仅 vars
  （null 哨兵，§8 数据表）。db 段键为单层扁平键（flattenLeaves 不递归，path=键名）。
- `SystemConfigData.config_path`：oj 0.2.3 起 DSN 模式 GET 摘要**有值**（构造期过
  redact_dsn_shape 打码 `scheme://user:******@host/…`，changelog 实锤）——patch.ts 注释
  「DSN 模式实测无此字段」是 0.2.2 旧探针结论，须更新。
- composite 叶现状：LeafRow 走 default 分支单行 Input 展示 `JSON.stringify(value)`；编辑会把
  **对象替换为字符串**（patch 污染，潜在缺陷——R5 顺带修复）；`isDirtyLeaf` 对 composite 用
  引用不等（`leaf.value !== edited`），JSON.parse 产生新对象恒判脏（须深度比对）。
- runtime src 变更（patch.ts 的 isDirtyLeaf/composite 相关）→ **必须重建 shell-dist**
  （memory: ojm-shell-dist-stale-on-src-change），否则 ojm dev 宿主拿旧 runtime。

## §2 方案

### R2 菜单下沉
routes.ts：`/system/config` 路由对象整体移入 `/system/framework` children，path 改
`/system/framework/config`，handle 不变（`system:menu.config` + SYSTEM_ROLES）。i18n 键不动
（标题取 handle.title，与 JSON 层级解耦）。同步：`tests/config-page.spec.ts` 路由断言改钉新路径。

### R3 db 添加键
- `canAddKey(section) = section === "vars" || section === "db"`；`addVarKey` 泛化为
  `addKey(section)`（值默认 `""`，string 输入，§8 语义不变）。
- onDelete 泛化：vars 全量；db **仅新增键**（`!(doc[section] ?? {})[leaf.path]`）——已有键删除
  是危险动作，本轮不开（保守面，与用户诉求最小对齐）。
- db 是 DANGER_SECTIONS 成员：添加键 → 暂存时走既有「危险段输入段名确认」流，无需新增流。

### R4 db 段只读 DSN 行
db 段叶子列表顶部插入只读行（data-testid="config-db-dsn"）：label
「配置表 DSN（--config）」，mono 只读 Input 可复制不可改，缺位显「—」。
**数据源修正（真机复核 2026-12-16）**：oj changelog 称「GET 摘要回显 config_path」，实机
DSN 模式 GET `_system/config` 顶层键 apply_status/doc/dsn_mode/generation/leader_status/
pending/sha256/workers——**无 config_path**（upstream 反例，登记）；该字段在匿名
`GET _system/health` 上。故 runtime 新增 `fetchSystemConfigPath()`（health，silentError，
失败/缺位 null），页面 react-query 消费、30s stale。userinfo 型 DSN 由 oj 侧
redact_dsn_shape 打码后回显，页面不再二次打码。

### R5 composite JSON textarea
LeafRow 新增 `composite` 分支（全段通用，不止 serve——同一代码路径，不加段判断）：
- 展示：`Input.TextArea`，值 = `JSON.stringify(value, null, 2)`（pretty 多行），autoSize；
- 编辑：组件内本地文本态（useState + 挂载/外部值变化时同步）；onChange → `JSON.parse` 成功
  → `onEdit(parsed)`（edits 存**解析后对象**，buildSectionPatch 深合并语义不变）；解析失败 →
  行内红字提示（`system:config.jsonInvalid`），**不落 edits**（防字符串污染 patch）；
- 只读层 disabled；删除键不适用（既有 composite 约束不变）。
- runtime `isDirtyLeaf` 补 composite 分支：`JSON.stringify(leaf.value) !== JSON.stringify(edited)`
  （解析后对象引用不等 → 恒脏的假阳性修复）；restore（还原）语义随之正确。

## §3 BDD 验收

```gherkin
场景: 菜单下沉基础管理
  当 superadmin 登录模板站
  那么 「基础管理」组下可见「配置管理」子项（/system/framework/config）
  且 旧路径 /system/config 不再命中该页

场景: db 段添加键值
  假设 superadmin 选中 db 段
  当 输入新键名并点「添加键」
  那么 行集出现新行（string 空值、蓝框脏标识）
  且 暂存时弹危险段确认（输入 db 放行）→ 暂存成功 → reload 收敛后 GET doc 含该键
  且 新增行可删（行内「删除」）；db 已有键无删除按钮

场景: db 段只读 DSN
  当 superadmin 选中 db 段
  那么 顶部只读行显示配置表 DSN（scheme://user:******@host/… 打码形态，可复制不可改）

场景: composite JSON textarea
  当 superadmin 选中 serve 段（或任一含对象值的段）
  那么 对象值叶渲染多行 textarea（pretty JSON 缩进 2 格）
  且 改为合法 JSON → 蓝框脏标识、暂存 patch 内为对象（非字符串）
  且 改为非法 JSON → 行内红字提示、不产生脏标识、暂存不含该键
  且 「还原」恢复基线后脏标识消失（深度比对生效）
  且 提示文案收进编辑器底部一行，textarea 占满行宽（R6 用户反馈）

场景: platform 只读伪段（R6，跨仓：oj-bin GET 摘要新增 superadmin 只读 platform 块）
  假设 superadmin 登录且本机 config.yaml 含 platform 段（supervisor 启动期快照进 GET 摘要）
  当 选中菜单底部「platform（本机）」
  那么 只读面板逐字段展示 modules/root/trusted_paths/exec
  且 面板顶部提示 LOCAL_ONLY 语义（表配置不可改写；改本机 config.yaml 后重启/热更）
  且 无叶行/无添加键/不进暂存；非 superadmin 菜单无此项（字段省略，旧版 oj 为 null 同隐）
```

## §4 改动面与同步点

| 文件 | 改动 |
|---|---|
| `templates/src/app/web/system/routes.ts` | R2 移路由改路径 |
| `templates/.../pages/config/config-view.tsx` | R3/R4/R5 |
| `templates/.../pages/config/config-styles.css` | textarea 需要的工具类补齐（若有新增） |
| `packages/runtime/src/api/platform-config/patch.ts` | R5 isDirtyLeaf composite 深度比对 + config_path 注释更新 |
| `templates/src/app/web/system/locales/zh-CN.json` / `en-US.json` | `jsonInvalid`、`dbDsnLabel` 双语对称 |
| `templates/tests/config-page.spec.ts` | 路由断言改钉 + R3/R4/R5 防漂移钉 |
| **门禁** | runtime src 变更 → `pnpm -C packages/cli build:shell` 重建 shell-dist 后才可 dev 真机验证 |

## §5 已知限制与真机学习（2026-12-16 E2E 复核）

- **db 段键=数据库名、值须合法 DSN**（`open db '<名>': unknown db scheme` 实锤）：
  db 段「添加键」默认值取 `memory://`（合法无害、落库前改真 DSN）——默认 "" 会让新 worker
  启动即崩 → rollout 3 连败自动回滚（fail-safe 正确，但用户困惑）。vars 段默认 "" 不变。
- **db 段「删除已有键」本轮不开**（保守面）：键 apply 进 committed doc 后 UI 无法删
  （含 drill 残留清理须走 API 整段替换 patch——PUT patch 为整段替换语义，P0 探针② 口径
  二次实锤：部分删除形态 `{key:null}` 会被当作「名为 key 的库、DSN null」→ 同样 3 连败回滚）。
- composite 编辑要求合法 JSON 全文（增量输入中途必经非法态 → 行内红字提示为预期交互，非缺陷）。
- `/system/config` 旧路径不重定向（内部站点无书签负担，直改直用）。
- **web/system（仓库自带模块）不随本轮同步**：其路由为旧扁平结构（无「基础管理」分组）、
  宿主 fake 站恒 YAML 模式（config 页空态，R3/R4 无消费面）。R2-R5 单侧落 templates
  （新结构真源），与 20261216-0008 移植先例同口径；未来 web/system 升级 framework 分组时
  整体对位。
- **upstream 反例登记**：oj changelog 称 GET 摘要回显 `config_path`，DSN 模式实机顶层键无此
  字段（health 端点才有）——R4 数据源已改走 health。
