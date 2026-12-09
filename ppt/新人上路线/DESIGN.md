# DESIGN.md — 新人上路线：从空目录到第一个方案包

## 一、全局视觉约定

### ① 画布与安全区
- 画布 1280×720，padding 上下左右各 60px，内容区 1160×600（y 60–660）
- 四区纵向区间：页眉 y60–92（章节标签行）｜标题 y104–156（主标 40px）｜正文 y176–660（484px）｜页脚 y670–690
- 出血仅封面 / 章节页 / 封底；内容页与目录页一切元素不越安全区
- 页脚顶边固定 y=670，字号 14px，全篇不漂移；封面 / 目录 / 章节页 / 封底不出现页脚

### ② 配色方案（成人培训档 · 大学色板 · 学术蓝，全篇锁定一套）
| 角色 | 取值 | 用途 |
| --- | --- | --- |
| 主色 | `#1E4FA8` | 页眉标签底、编号块、结论条底、流程节点 |
| 深色 | `#0E3F8C` | 封面下半深底、章节页底、强调块 |
| 浅色 | `#E6EFF8` / `#F0F5FC` | 卡片底、表头浅底 |
| 中色 | `#3D7BD9` | 链接、描边、图表第二色 |
| 警示 / 对比 | `#D9534F` | 红线、坑点、拒绝口径；单页 ≤3% |
| 数据黄 | `#FFC107` | 关键数字点缀；单页 ≤3% |
| 文本 | `#1A2230` / `#4A5568` / `#8B97A8` | 主 / 副 / 辅助 |
| 线框 | `#D6DCE5` / `#E5E7EB` | 描边、表格线 |
| 背景 | `#FFFFFF`（主）/ `#F7F9FC`（次档） | 主背景 |

色彩面积纪律：背景色 ≥50%；每页 3–6 个色块组件、至少 1 处主色底框（白字，对比度 ≥4.5:1），色块合计 25–45%；主色 Hero 页 15–20%、其余页 ≤5%（页眉标签 + 编号块 + 结论条已计入）；警示色 + 数据黄合计 ≤5%；金色 = 0。

### ③ 字体系统
- 中文：标题 `腾讯体 W7`，正文 `腾讯体 W3`
- 西文 / 数字：`Arial`；代码块由 CodeBlock 组件自带等宽字体
- 字号阶梯：封面主标 60px / 章节大字 64px / 页面主标 40px Bold / 卡片小标 20px Bold / 正文 19px / 表格 16px / 注释 15px / 页脚 14px

### ④ 视觉母题
全篇一个贯穿结构元素：**左上角主色实底章节标签块（白字，28px 高）+ 标题下 1px 贯通细线（#D6DCE5）**，只落主标题一处，不下放到卡片与小标题。页脚右下固定页码。

### ⑤ 配图清单（跨页全局）
| 文件 | 用途 | 生成方式 | 真实内容 | 使用页 |
| --- | --- | --- | --- | --- |
| —（无位图） | — | — | — | — |

**配图说明（写明理由）**：本课件为工程操作培训，全部内容为命令、目录结构、端口、契约链路等结构化事实，无可用真实照片；按成人培训档「确实无图用规范示意图并写明理由」执行，全部视觉主体改用 SVG 规范示意图（目录树、双进程链路、契约生成链、四步流水线、发布链），满足「每页至少 1 个图形 / 图表主体」「整页只有文字 = 返工」的硬要求。禁止卡通情境插画、emoji、装饰性地景带。

## 二、逐页规格

### P1 封面
- type: cover / role: hero / rhythm: peak
- layout: 上半白底大标题 + 下半深色块承载主路径六步
- visual: 主色六步链路胶囊（anchor）
- density: 字数约 70 / 图 1 组 / 留白约 40%
- anti_pattern: 禁止全页居中堆字；禁止给标题加衬底蒙层；禁止页脚与页码
- description: 标题「新人上路线」，副标「从空目录到第一个方案包」；下半深色块列出主路径六步：搭脚手架 → 建模块 → 自包含 → 编译 → 发布 → 升级

### P2 目录
- type: catalog / role: supporting / rhythm: valley
- layout: 左窄栏深色块放「目录」+ 右宽栏四章编号块
- visual: 四章编号块（01–04）
- density: 字数约 80 / 图 0 / 留白约 35%
- anti_pattern: 禁止页脚与页码；禁止把四章写成等宽四卡横排
- description: 四章索引，标注章节编号、标题与页码区间：01 心智模型 P05–P07、02 搭起来 P09–P14、03 做对 P16–P17、04 发出去 P19–P22

### P3 学完这一课，你能独立走通六步
- type: content / role: supporting / rhythm: valley
- layout: 上四张学习目标卡 + 下六步流程链
- visual: F1 流程链（六节点，SVG）
- density: 字数约 150 / 图 1 组 / 留白约 25%
- anti_pattern: 禁止把六步画成等宽六卡无箭头；禁止目标卡与流程链重复同一句话
- description: 四条学习目标（建工程、建模块、过自包含门禁、发出并装上方案包）；下方主路径六步链，每步标注对应章节号

### P4 章节页 01
- type: section / role: transition / rhythm: transition
- layout: 深色底 + 左侧大编号 01 + 右侧章节标题与一句话导语
- visual: 大编号 01
- density: 字数约 40 / 留白约 55%
- anti_pattern: 禁止四卡片预览；禁止铺满正文段落；禁止页脚与页码
- description: 01 心智模型——先花十分钟，后面全是细节

### P5 两个框架包，版本必须严格相等
- type: content / role: supporting / rhythm: valley
- layout: 左右双栏对照（5a）+ 底部结论条
- visual: 双栏对照卡（@oj-module/cli vs @oj-module/runtime）
- density: 字数约 170 / 图 1 组 / 留白约 25%
- anti_pattern: 禁止两栏写成对称罗列的"N 大优势"；禁止结论条与正文重复
- description: 左栏 cli 的七个子命令（init/dev/build/api/bundle/new/publish）；右栏 runtime 的四类能力（路由/布局/store/请求）；底部结论条：ojm info 第一件事就是核对两者同号，不等直接被门禁拒

### P6 模块就是一个目录，entry.ts 是元数据唯一来源
- type: content / role: supporting / rhythm: valley
- layout: 左目录树示意（SVG）+ 右三条约束编号块
- visual: src/<name>/ 目录树（anchor）
- density: 字数约 160 / 图 1 组 / 留白约 25%
- anti_pattern: 禁止把目录树写成代码块；禁止右栏与左栏内容重复
- description: 前端侧 src/<name>/web/（entry.ts 必备）、后端侧 src/<name>/api/，可只存在一侧；entry.ts 承载 name/version/routes/i18n/lifecycle，没有单独的 package.json / meta.json；两个内置特殊模块 src/app 与 src/oj-market 上游自治

### P7 运行态是双进程，契约只朝一个方向生成
- type: content / role: supporting / rhythm: valley
- layout: 上双进程示意（5174 / 9778）+ 下契约单向生成链
- visual: 双进程框图 + F1 四节点契约链
- density: 字数约 170 / 图 2 组 / 留白约 22%
- anti_pattern: 禁止把两条链路画成同一张图；禁止出现双向箭头
- description: pnpm dev = 前端 devServer 5174 + oj 后端 9778（端口以 config.yaml 为准），登录 superadmin / aA123456；契约链：handler 动词挂 .schema + 平级 .response → oj openapi 汇总 openapi.json → ojm api 生成前端 __client，不手写 client、不改生成物

### P8 章节页 02
- type: section / role: transition / rhythm: transition
- layout: 深色底 + 大编号 02 + 章节标题与导语
- visual: 大编号 02
- density: 字数约 45 / 留白约 55%
- anti_pattern: 禁止四卡片预览；禁止页脚与页码
- description: 02 搭起来——从空目录到第一个能跑通接口的模块

### P9 建工程先钉精确版本，别用 @latest
- type: content / role: supporting / rhythm: valley
- layout: 左代码块（建工程四行命令）+ 右两条滞后源说明 + 底部豁免命令条
- visual: CodeBlock（bash）
- density: 字数约 180 / 图 1 组 / 留白约 22%
- anti_pattern: 禁止把豁免命令塞进代码块当注释；禁止右栏只写"注意版本"
- description: V=$(npm view @oj-module/cli version) 钉版本 → pnpm dlx init → pnpm install → pnpm dev；两条滞后源：registry dist-tags 缓存、pnpm minimum-release-age 供应链策略；撞 ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION 时单次豁免命令

### P10 --yes 落位了什么，以及验收四连
- type: content / role: supporting / rhythm: valley
- layout: 左产物表（八行）+ 右验收四连编号块
- visual: D10 表格壳 + C3 编号块
- density: 字数约 230 / 图 1 组 / 留白约 18%
- anti_pattern: 禁止表格列宽挤压命令列；禁止验收四连只列命令不给判据
- description: 八项落位产物（src/app、src/oj-market、模板下发类型声明、config.yaml、openapi.json + __client、cdn、bin/oj + bin/devkit、src/.ojm-builtin.json）；验收四连 ojm info / ojm api --check / ojm build / ojm preview 及各自判据

### P11 建第一个模块，命名不对就零写入
- type: content / role: supporting / rhythm: valley
- layout: 左代码块（pnpm new）+ 右拒绝口径三条 + 底部落位结构条
- visual: CodeBlock + C3 编号块
- density: 字数约 170 / 图 1 组 / 留白约 25%
- anti_pattern: 禁止把落位结构写成第二段代码块；禁止拒绝口径写成模糊提示
- description: pnpm new books --layout container --api 等价于 ojm new；落位 src/books/{solution.yaml, api/{manifest.yaml,api.ts}, web/{entry.ts,pages,locales}}；三条拒绝口径：重名、大写非 kebab、保留名 auth 与内置名 home，拒绝时零写入

### P12 每加一个接口，都是这四步
- type: content / role: supporting / rhythm: valley
- layout: 纵向四步流水线（每步编号 + 动作 + 产物）
- visual: F1 流程链（四节点纵向展开）
- density: 字数约 200 / 图 1 组 / 留白约 20%
- anti_pattern: 禁止四步写成等宽横排四卡；禁止步骤里只写命令不写产物
- description: ① handler 动词挂 .schema（入参）+ 平级 .response（出参，可省略）② 写业务逻辑，数据访问走 db.table 构造器 ③ ./bin/oj openapi 汇总 + ojm api 生成 src/books/web/__client/{index.ts, api.schemas.ts} ④ entry.ts 的 lifecycle.onInit 里 createBooksClient(ctx) 一次，页面 import 裸函数

### P13 新表是三件套，缺一不可
- type: content / role: supporting / rhythm: valley
- layout: 左三件套编号块 + 右 tenant_id 红线条
- visual: C3 编号块 + C2 结论条（警示色）
- density: 字数约 180 / 图 1 组 / 留白约 22%
- anti_pattern: 禁止三件套写成一句并列短语；禁止红线与正文同色
- description: api/migrations/0001__*.sql（DDL 真身）+ api/schema.yaml（声明，与 DDL 逐字段一致）+ api/manifest.yaml 的 tables；tenant.sql_guard: deny 下业务表必须有 tenant_id text not null 列，seed 行带 'default'，构造器 insert 自动注入当前租户

### P14 哪些改动要重启，哪些保存即生效
- type: content / role: supporting / rhythm: peak
- layout: 四行对照表（改动 → 生效方式），右列强调色标出"必须重启"两行
- visual: D10 表格壳
- density: 字数约 150 / 图 1 组 / 留白约 28%
- anti_pattern: 禁止整行填色；禁止用三列以上把表拆散
- description: 已有 api.ts 文件内容保存即热更；新增/删除后端模块目录或端点文件必须重启 pnpm dev；改 schema.yaml / migrations / config.yaml 必须重启；前端 web/** 模块重建 + 浏览器自动刷新

### P15 章节页 03
- type: section / role: transition / rhythm: transition
- layout: 深色底 + 大编号 03 + 章节标题与导语
- visual: 大编号 03
- density: 字数约 45 / 留白约 55%
- anti_pattern: 禁止四卡片预览；禁止页脚与页码
- description: 03 做对——模块能跑不等于能带走，过完自包含与编译两道门

### P16 自包含八条：拔出来就能跑
- type: content / role: supporting / rhythm: valley
- layout: 2×4 关键词矩阵（编号 + 标题 + 一句判据）
- visual: S2 矩阵 / 5h 关键词矩阵
- density: 字数约 280 / 图 1 组 / 留白约 15%
- anti_pattern: 禁止八条写成无编号长列表；禁止每格超过两行说明
- description: entry.ts 默认导出 defineModule；import 只有三类；i18n 双语齐备；client 一模块一建；路由 handle 写对；依赖进 devDependencies 两档分工；接管 provider 整套接管；一切 ctx.register.* 在 onInit 内完成

### P17 编译四连与产物判据
- type: content / role: supporting / rhythm: valley
- layout: 左四条命令块 + 右产物判据清单 + 底部方案包形态条
- visual: C3 编号块 + C2 结论条
- density: 字数约 200 / 图 1 组 / 留白约 20%
- anti_pattern: 禁止把四条命令写成表格；禁止判据只写"构建成功"
- description: pnpm build / pnpm typecheck / pnpm typecheck:api / ojm api --check 三腿对账；产物判据：dist/api/versions.json 存在、dist/web 有 index.html/assets/modules/modules.json/versions.json、modules.json 必含 app；方案包 ojm build --bundle [name]，同输入重复打包 sha256 逐字节一致；内置模块自治门禁恢复方式

### P18 章节页 04
- type: section / role: transition / rhythm: transition
- layout: 深色底 + 大编号 04 + 章节标题与导语
- visual: 大编号 04
- density: 字数约 45 / 留白约 55%
- anti_pattern: 禁止四卡片预览；禁止页脚与页码
- description: 04 发出去——方案包签名进市场，装上站点，再谈升级

### P19 发布五步链：拿身份 → 签 → 进市场 → 验 → 装
- type: content / role: supporting / rhythm: valley
- layout: 横向五步流程链 + 下方产品名一致红线条
- visual: F1 流程链（五节点）
- density: 字数约 220 / 图 1 组 / 留白约 20%
- anti_pattern: 禁止五步写成等宽卡片无箭头；禁止把产品名红线埋进正文
- description: ① ojm keygen --credential 拿发布身份（私钥只在 ~/.ojm/keys/<id>/）② ojm sign --check ③ ojm market publish --real（多方案工程被拒，走显式四步）④ ojm market verify --rebuild-index 七项全 ✓ ⑤ ojm install，首装必停 needs_trust，superadmin 信任审核后重试到 done；红线：产品名 = 方案应用名，填错全链对不上号，改名 = 重新申请凭证

### P20 升级三件事：脚手架、模块版本、迁移纪律
- type: content / role: supporting / rhythm: valley
- layout: 三栏并列（5b），第三栏用警示色标迁移纪律
- visual: C1 三栏卡
- density: 字数约 240 / 图 1 组 / 留白约 18%
- anti_pattern: 禁止三栏等宽等重无主次；禁止把手动四步塞进卡片正文
- description: A 脚手架首选 ojm upgrade（评估→备份 .ojm-upgrade/ 留 3 份→换版→新 CLI 重跑 init --yes→漂移检，失败自动回滚），只动两个 devDep + node_modules + 保护根；B 模块升版本四处同步 solution.yaml 的 version/web.entry/archive.file、manifest.yaml 的 version、entry.ts 的 version；C 迁移纪律：已应用迁移一个字不能改，变更 = 新增 0002__*.sql，seed.sql 必须幂等

### P21 排错第一站与按序阅读路径
- type: content / role: supporting / rhythm: valley
- layout: 左三条排错入口 + 右学习路径表
- visual: C3 编号块 + D10 表格壳
- density: 字数约 220 / 图 1 组 / 留白约 18%
- anti_pattern: 禁止两栏内容互相重复；禁止学习路径写成无阶段长列表
- description: 排错三站：SKILL.md 常见陷阱速查按症状查表、manual.md §8 排查五步 + ojm info 输出完整粘贴报障、后端行为查 .claude/skills/oj-api-dev/；右栏学习路径按阶段（现在 / 第一次建模块前 / 第一次发包前 / 接管 provider / 构建细节 / 方案包契约 / 企业微信）列出对应文档

### P22 命令速查
- type: content / role: supporting / rhythm: valley
- layout: 全页两列表格（要做什么 / 命令），按操作分组
- visual: D10 表格壳
- density: 字数约 300 / 图 1 组 / 留白约 12%
- anti_pattern: 禁止命令列自动换行挤压；禁止表格拆成两页
- description: 十二行命令速查：建新工程、起开发、建新模块、契约再生成、编译、类型检查、预览 release、恢复内置模块、发布身份、发布方案、安装方案、升级 oj 二进制、版本矩阵报障

### P23 封底
- type: ending / role: hero / rhythm: peak
- layout: 深色底 + 大字收束 + 三条下一步动作
- visual: 深色底 + 主色三步行动块
- density: 字数约 80 / 留白约 45%
- anti_pattern: 禁止页脚与页码；禁止写"谢谢观看"式空话收尾
- description: 收束句「先跑通一条链，再补细节」+ 三条下一步：照 §1 建工程并跑完验收四连、照 §2 建 books 模块跑通四步流水线、发包前读 publish-walkthrough.md
