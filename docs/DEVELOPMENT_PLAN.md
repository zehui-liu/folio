# Folio 开发计划与实现记录

> 本文档保留 Folio 的开发阶段、架构与实现细节、验证结果、已知限制和后续计划。
> 面向使用者的项目介绍、功能概览和部署方式请见根目录 [README.zh-CN.md](../README.zh-CN.md)。

**当前状态（2026-11-13）**

- 已完成：P1、P2.1–P2.11
- 未开始：P3
- 当前默认主题：青瓷；默认界面语言：English（可切换中文）
- 项目徽标：项目首字母

## 文档导航

- **产品阶段**：P1、P2.1–P2.11、P3
- **交互与外观**：纸面工作台、对话 / 终端外壳、终端会话跨重启、会话交互模式
- **性能与工程**：P2.5 性能与可靠性、代码清理、代码审查修复、代码结构速览
- **限制与附录**：P1 / P2 已知限制、P3 未做、新增语言、数据位置

---

以下内容保留自旧版 README，按开发阶段整理。

Tauri 2 + React 19 + TypeScript + Vite 的本地 Claude Code 会话客户端。P1 完成原型的完整浏览与管理体验；P2.1 加入 SDK 流式会话；P2.2 加入工具权限审批；P2.3 补齐会话生命周期、多会话、PTY、原生菜单栏和打包；P2.4 补齐运行中心、斜杠命令 / @文件补全、图片附件和子代理记录；P2.5 完成 sidecar 并发、常驻 SDK 会话、流式渲染合并和耗时观测。

## P1 已实现

- 与设计原型一致的窗口外壳、主题、侧栏、标签页、详情面板、命令面板与状态栏；会话页采用单页纸面风格
- 点击 rail 的“会话”图标可收起/展开侧栏（宽屏持久化偏好）；拖动会话栏与正文之间的分隔线可调整宽度（双击恢复 280px）；用户消息使用左侧强调色竖线
- 左侧 rail 图标悬停显示名称（会话 / 指标 / 标签 / 设置 / 详情）
- 标题栏可拖动窗口；双击空白标题栏最大化/还原；右上角按钮与绿色交通灯均为标准 macOS 原生全屏幕切换，窗口菜单「全屏幕」和 `⌃⌘F` 同样可用
- 自适应窗口布局：首次打开默认使用 965×784，显示器装不下时才按可用空间收缩并居中；≥921px 使用单页纸面工作台，≤1299px 详情面板变为右侧浮动抽屉，≤920px 侧栏变为抽屉，≤920px 同时退回平铺布局；最小窗口 720×560
- 在 会话 / 指标 / 标签 / 设置 之间切换时保留 transcript 滚动位置；离开时在底部则返回时继续贴底
- macOS Dock 图标使用透明留白圆角图标组（16–1024px + icns）
- Rust 扫描 `~/.claude/projects` 主会话 JSONL
- SQLite 索引 + FTS5 全文搜索：会话元数据 + 消息正文 / thinking / 工具输出；结果带片段，可点击跳转到对应消息
- `notify` 监听会话 JSONL 变化并触发刷新
- 按文件 mtime / size 缓存未变化会话，只重新解析发生变化的 JSONL
- 增量写入 SQLite：仅 upsert 变化会话、删除失效会话、更新对应 FTS 行；设置页保留全量重建
- LiveMonitor：读取 `~/.claude/sessions/*.json`，校验 PID 后合并运行状态；监听 sessions 目录即时推送，8 秒轮询兜底；目录不可用时回退到 `claude agents --json`
- 解析 `cost-state` / `message.usage`：费用、输入/输出/缓存 token、工具调用计数
- 区分“有 cost-state 的费用”与“没有 cost-state 的未知费用”，避免把未知显示成 $0
- Transcript 只读预览：文本、thinking 折叠、tool_use + tool_result 输出、工具调用摘要、TodoWrite 清单、Edit/Write diff 预览
- Transcript 完整分页 + 虚拟列表：按字节偏移逐页加载，`@tanstack/react-virtual` 动态测量；打开会话默认定位到最近消息（尾部 4MB），可继续“加载更早”向前逐页浏览
- 当前会话 JSONL 变化时：在最近消息且贴近底部时静默追加刷新；否则显示“有新消息 · 查看最新”
- transcript 内容区提供可见滚动条，以及非底部状态下的“最新消息”跳转按钮
- 会话标题显示在标签页和左侧列表中，不再占用对话区垂直空间；重命名、恢复、退出后台进程、分叉、分支树、导出、标签、详情、复制 ID、归档和删除全部收进会话右键菜单
- 搜索覆盖标题、项目、cwd、首条/末条提问、标签名和消息正文；结果高亮，并支持标签 / 模型 / 时间组合筛选
- 打开的标签页、筛选/排序、收藏、归档、会话别名和窗口尺寸/位置持久化
- Insights：已知费用、Token、工具调用、缓存命中率、12 周活跃度、项目/模型费用分布、每日费用趋势、自定义时间范围、最贵会话
- Tags：SQLite 持久化标签 CRUD、合并、颜色选择、在会话详情中关联/移除
- Settings：English / 中文 界面切换（默认 English，语言包位于 `src/locales/`）、12 套主题（默认青瓷；纸白 / 樱花 / 沙丘 / 雾白 / 亚麻 / 石墨 / 午夜 / 梅影 / 余烬 / 石板 / 苔原，另含跟随系统实时切换）、密度、费用显示、工具调用、思考过程默认折叠、工具详情默认展开（两者独立开关）、默认模型、索引备份/项目重扫/打开日志、导出 JSON
- 损坏 JSONL 行会在 transcript 工具栏提示；React ErrorBoundary 捕获渲染错误并写入前端错误日志
- 索引进度事件与取消按钮；按项目重新扫描；索引 SQLite 备份；解析异常文件列表
- 设置中可忽略项目（从会话、指标、消息搜索中隐藏）
- 虚拟列表分页会携带跨页 tool_result 更新，工具输出上限提升到 64k 字符
- 弹窗焦点锁定、`⌘⌥↑/↓` 切换会话、窗口尺寸/位置记忆
- 会话收藏/归档（本机偏好，不修改 JSONL）
- 新建会话：原生目录选择、标题、模型，并在创建时选择「对话 / 终端」交互模式；模式写入本地数据库并在会话生命周期内锁定
- 会话右键菜单：重命名、在终端恢复、在 Finder 中显示 JSONL、添加标签、导出 JSON/Markdown/HTML、复制会话 ID、归档/恢复；归档会话可永久删除 JSONL 与 subagent 数据
- 批量选择：批量添加标签、导出；普通列表支持批量归档（收藏会话自动跳过），归档视图支持批量永久删除（仅已归档且未运行）
- 会话导出：JSON / Markdown / HTML，原生保存对话框可重命名并选择保存位置
- Node sidecar（JSON-RPC over stdio）与 Agent SDK `listSessions` 握手保留

## 运行

前置：Rust 1.90+、Node 22+、Claude Code CLI（`claude` 在 PATH 中，或通过 `CLAUDE_CODE_EXECUTABLE` 指定路径）、Xcode Command Line Tools。

```bash
npm install
cd sidecar && npm install && cd ..
npm run tauri dev
```

Tauri 窗口无原生标题栏，使用原型中的假桌面外壳；红/黄/绿按钮分别关闭、最小化、全屏；窗口四边和四角提供按住拖动的缩放手柄（最小 720×560）。打包后的 `.app` 约 20MiB（磁盘占用约 28MB）：release 使用 `codegen-units=1` + fat LTO + `opt-level=s` + `panic=abort` + `strip`，并开启 Tauri `removeUnusedCommands`；构建时生成裁剪过的 `sidecar-runtime/`（移除 SDK 自带的原生二进制、`.ts`/`.d.ts`/source map/文档，39.1MiB → 14.6MiB），改用本机已安装的 `claude` CLI；仍需系统 `node`。

## 验证

```bash
cd src-tauri
cargo test

cd ..
npm run build
npm run test:e2e
npm run test:sdk
npm run test:sdk:permission
npm run test:sdk:image
npm run test:sdk:multi
npm run test:sdk:full
```

`test:sdk` 会真实启动 sidecar、发送一条 `Reply with exactly: OK` 的短消息验证 SDK 流式链路，并清理临时会话；会产生极少量 API 调用。`test:sdk:permission` 验证真实 `Write` 权限请求与允许流程；`test:sdk:image` 发送一张 1×1 PNG，验证图片附件走流式输入；`test:sdk:multi` 验证同一会话的多轮进程复用、ack/首 token 耗时，以及中断后继续复用。

`test:sdk:full` 是真实 SDK 全链路验收：在临时目录中依次验证文本流、Write 工具调用、允许一次、拒绝、持久允许规则、子代理任务事件和流式停止，最后清理会话 JSONL、子代理目录与临时工作目录。成功时退出码为 0；同样会产生少量 API 调用。

真实 SDK 验收结果（2026-11-07）：

- `allowOnce`：收到 `Write` 权限请求，允许后文件写入成功
- `deny`：收到权限请求，拒绝后未创建文件，run 正常结束
- `persistentRule`：命中 sidecar 的持久允许规则，未弹权限，文件写入成功
- `subagent`：收到 `task_started`、`task_updated`、`task_notification`
- `stop`：首个文本增量后停止，`sdk.done` 正常到达
- 5 个验收会话的 JSONL 与临时目录已清理

注意：Claude Code 会把 `printf` 这类安全只读 Bash 命令自动放行，因此完整验收使用 `Write` 触发真实的权限审批；权限弹窗只在 SDK 判定需要审批时出现。

前端 E2E 使用 Playwright + Tauri IPC mock，覆盖消息全文搜索跳转、搜索高亮、重命名/批量归档/批量删除、右键标签、组合筛选、transcript 分页、最新消息定位、语言切换、设置项、新会话自动选中、运行中心、斜杠命令/@文件补全、图片附件、子代理记录、对话/终端模式锁定与隔离，以及项目运行默认值、提示词模板和分支对比；不需要启动真实的 Tauri 窗口或 Claude 会话。

后端测试覆盖：

- JSONL 费用/token/工具调用解析
- tool_result / thinking 解析
- 按 mtime / size 复用未变化会话的缓存解析
- 增量 SQLite/FTS 更新与失效会话删除
- 头部/尾部 transcript 分页与反向读取
- SQLite + FTS5 索引与搜索、标签名搜索
- 标签在重建索引后保留、解除关联、合并去重
- LiveMonitor 读取本机运行会话
- sidecar `hello` + `sdk.list_sessions`
- 本机主会话扫描与 transcript 读取

P1 本机验证结果（2026-11-07）：

- 9 个主会话；82 个 subagent transcript 不进入主列表
- 9 个会话中 6 个有 cost-state；已知费用合计约 `$2,542.74`，3 个会话费用未知
- sidecar 能返回 SDK 会话列表

## 目录

```text
folio-src/
  src/                  React UI（组件、纸面样式、类型）
  src/locales/          语言包：zh-CN.ts / en.ts / index.ts
  src-tauri/            Tauri shell、SQLite/FTS5 索引、notify、LiveMonitor
  sidecar/              Node + Agent SDK JSON-RPC service
  e2e/                  Playwright UI 测试
  scripts/              sidecar 裁剪与 SDK smoke 脚本
  docs/                 构建说明与纸面设计稿
  .cargo/config.toml    国内 Cargo 镜像（rsproxy）
```

## P1 已知限制

- Transcript 首屏读取前 16MB / 最多 1200 条消息，后续每页 8MB；最近模式从尾部 4MB 开始，并可按 4MB 块继续向前加载。跨页 tool_result 通过 4MB 种子窗口补挂到上一页的工具调用。
- 消息全文索引覆盖前 16MB 与尾部 4MB；介于两者之间的超大文件中段不会进入搜索结果。
- 单条 tool_result 输出截断到约 64k 字符；tool_use 输入超过 32KB 时不渲染 diff/todo 详情。
- thinking、tool_result、diff、todo 已展示；permission 卡片仍未做（历史 JSONL 通常没有可回放的授权事件）。
- 没有 cost-state 的会话标记为“费用未知”，不会估算价格。
- 收藏/归档/会话别名只存在本机 localStorage；收藏会话禁止归档，需先取消收藏；批量永久删除仅对归档视图生效，运行中的会话会被跳过。
- 索引备份需要在 Finder 中手动恢复；忽略项目只影响界面展示，不阻止底层索引扫描。
- 没有数据库迁移版本之外的升级/回滚工具。
- 新建会话直接创建锁定模式的草稿：对话会话由 SDK 创建，终端会话在应用内启动 `claude --session-id` TUI；不再通过系统 Terminal 或模式切换进入。
- 永久删除会同时删除 subagent transcript，并在后台拒绝删除运行中的会话。

## P2.1 已实现

- Agent SDK sidecar 长连接：stdout 响应与事件分流，事件通过 `sdk://event` 推送
- Composer 发送消息、流式文本/thinking、停止当前查询
- 多会话并行 run、每会话独立 composer / 停止 / 权限审批；结束后读取 JSONL 尾部对账
- 流式渲染 tool_use / tool_result、TodoWrite、工具运行状态
- 子代理 / 后台任务进度面板：运行、完成、失败、Token、耗时
- SDK sidecar 环境清理，避免继承 Claude 子会话标记

## P2.2 已实现

- SDK `canUseTool` 权限请求桥接：sidecar → Rust → `sdk://event` → React
- 权限弹窗：工具名、说明、触发原因、路径、参数预览
- 允许一次 / 始终允许（基于 SDK suggestions）/ 拒绝
- 多个权限请求排队显示
- 权限弹窗内可停止当前 run
- 停止、异常、结束时会清理该 run 的待审批请求

## P2.3 已实现

- Fork session / fork from message（SDK）
- Rename 可写回 Claude Code 的 custom-title
- 外部终端占用提示
- 多会话并行运行与消息排队
- Composer：模型选择、permission mode、按会话保存草稿、`@文件` 插入、重试、队列清空
- 子代理/任务面板下钻：任务 id、前后台、最近工具、错误、Token、耗时
- 权限规则持久化、审批审计日志、权限设置页
- 内嵌 PTY + xterm.js 终端模式：终端会话在应用内运行真实 Claude Code TUI；xterm 使用 WebGL / Unicode11，Rust 侧 base64 批量转发 PTY 输出，支持 Cmd+C/V、Cmd+K、字体缩放、重连和窗口尺寸同步
- 关闭窗口时隐藏到程序坞、macOS 原生应用菜单、系统通知
- Sidecar 崩溃检测、run 超时、错误重试
- 运行中心：状态栏入口，查看运行中与最近 80 条运行记录，支持停止、打开原会话、重试、清空历史；清空会保留运行中的记录，中断记录在重启后保留并标记
- 斜杠命令补全：通过 SDK `supportedCommands()` 按项目工作目录加载命令，支持键盘上下选择、Tab/Enter 插入
- `@文件` 补全：在项目目录内按名称/路径模糊搜索（跳过隐藏目录、node_modules、target、dist 等）
- 图片附件：PNG / JPEG / GIF / WebP，单张上限 20MB；随 SDK 流式输入发送，可在 transcript 中看到附件名
- 子代理记录下钻：运行中的任务面板和 transcript 中的 `Agent` / `Task` 工具卡片可直接打开 `subagents/agent-*.jsonl`
- Sidecar 运行时裁剪：构建时移除 SDK 自带的 305MB 原生 CLI，改用系统 `claude`；`.app` 约 51MB，仍依赖系统 Node

## P2.7 终端会话收尾

- PTY 后端保留每会话 1MB 环形输出缓冲和字节序号；WebView 重载后通过稳定 PTY id 重新 attach，回放最近输出并按序号去重，不再丢失或重复
- 原生会话列表存入 sessionStorage，只在 WebView reload 时恢复，应用冷启动不会自动拉起 Claude TUI
- PTY 生命周期串行化，避免 React StrictMode/并发挂载时重复 spawn；显式关闭和会话删除会清理 screen 会话，应用退出只 detach，保留后台终端
- PTY 输出通道改为有界 channel，UI 消费不及时时对 PTY 读取形成背压
- 新增终端设置：字号、scrollback、跟随界面/石墨/纸张主题；跟随界面直接复用当前 app 主题的 `--window`、`--panel`、`--text`、`--accent`，在十二套界面主题下都保持一致，修改立即作用于运行中的 xterm
- Shift+Enter / Option+Enter 发送 ESC+CR，对齐 Claude Code 的终端换行习惯
- 启动原生模式前重新读取 live session 文件，降低与外部 Terminal 同时 resume 的概率
- 状态栏显示当前终端会话数量，提示每个 Claude 终端约 200–300MB

## 终端会话跨重启

- 终端会话优先运行在系统 `screen` 会话中（名称 `csd-native-<sessionId>`），本地 PTY 只作为 xterm 的 attach 客户端；关闭 App、重装或 WebView 崩溃不会结束后台 Claude TUI
- 正常退出时只 detach attach 客户端，不 kill screen；冷启动读取上次终端会话并调用 `persistent_pty_info`，自动重连仍存在的 screen 会话并提示“已恢复 N 个后台终端”
- 未找到对应 screen 时才保留原来的手动恢复入口，按 `claude -r <session>` 重新拉起；`screen` 不可用时自动回退到旧的内嵌 PTY 路径
- 显式关闭终端、删除会话、重启运行时会 kill 对应 screen；空闲回收开启时同样会关闭；默认最多保留 8 个终端会话，可在「设置 → 终端 → 终端会话上限」中调整
- screen 使用 UTF-8、10k 行历史和 `Ctrl+^` 作为 command key，避免吞掉 Claude/readline 的 Ctrl+A、Ctrl+O 等输入
- macOS 自带 screen 4.00.03 只保存 16 色；终端会话会清除 `COLORTERM`，避免 Claude 输出的 24-bit SGR 被 screen 误解析成大片亮绿/洋红背景。xterm 侧使用与 App 主题一致的柔和 ANSI 调色板，并开启 4.5 最低对比度保证可读性
- 重连会恢复当前屏幕内容和进程；xterm 侧的旧 scrollback 不保证完整回放，可在 screen copy mode（`Ctrl+^ [`）中查看 screen 侧历史

## 会话交互模式（锁定）

- 每个会话在创建时必须选择一种会话类型：对话或终端；模式写入 SQLite `session_modes`，整个生命周期不可修改
- 旧会话首次打开时弹出类型选择，选择一次后永久锁定；当前已有终端 screen 的会话会默认预选终端
- 对话会话统一走 Agent SDK：消息流、权限审批、队列、附件、模型/effort 控制和文件 rewind 都只在对话界面可用
- 终端会话统一走内嵌 screen + `claude` TUI：输入、权限和命令都在终端完成；对话视图不再作为其可写界面
- 两个模式彻底隔离：后端同时校验 `start_pty` 和 `start_sdk_query`，对话会话不能启动 screen，终端会话不能启动 SDK Query
- 对话会话禁止打开系统 Terminal；终端会话的系统 Terminal 入口只在应用内 TUI 未运行时出现
- 新建终端会话使用 `claude --session-id <uuid>` 在应用内启动；新建对话会话使用 SDK `sessionId` 创建草稿，首次发送后落入 JSONL
- fork 必须继承源会话类型：对话只能 fork 出对话，终端只能 fork 出终端；不能通过 fork 改变模式
- 视觉标记分三层：项目头像使用 10 色项目色板（带同色描边）；对话模式为石板蓝、终端模式为青绿，贯穿标题徽标、列表图标、标签页和新建/首次打开的类型卡片；状态点区分工作中（琥珀脉冲）、等待审批（紫色空心环）、空闲（绿色）、系统终端（蓝色方点），历史会话不显示状态点
- 项目名不再逐行显示（头像 tooltip 和详情页可查看）；标签统一为彩色圆点 + 中性描边胶囊；未选择类型的旧会话暂不显示类型图标
- 不再提供「对话 / 终端」切换按钮或菜单项
- 终端关闭后显示「终端未运行」启动面板；「退出后台进程」用于结束终端 TUI 或空闲 SDK host
- 快速切换、热 TUI、懒交接等双引擎切换逻辑不再参与正常交互

## P2.6 交互修正

- 禅模式保留 composer，可以直接继续发送消息；仍隐藏 titlebar、rail、侧栏、标签和状态栏
- 会话标题栏主按钮改为“终端”，直接打开内嵌 xterm.js PTY 模式
- “在系统 Terminal 中打开”移到标题栏的独立图标和右键菜单，避免与内嵌终端混淆
- 异步恢复系统 Terminal 失败时复制恢复命令，提示文案不再引用 P2 计划

## P2.5 性能与可靠性

- Sidecar 请求并发化：Rust reader 按请求 id 路由响应，不再用全局锁串行所有请求；命令列表、fork、发送等不会互相阻塞
- 每会话常驻 SDK Query：同一会话的连续消息复用同一个 `claude` 进程，通过 AsyncIterable 流式输入；空闲 10 分钟后回收；空闲会话进程最多保留 4 个，活跃会话不强制回收
- 停止使用 `query.interrupt()`，正常情况下不杀进程；若 2 秒内未收敛则关闭该会话进程并回退到下一次冷启动
- Sidecar 将 text/thinking delta 每 16ms 合并为 `sdk.delta`；前端再按 33ms 合并，并对 transcript 的静态消息/工具卡片做 memo
- 流式正文放入独立的外部 store（`src/liveText.ts`）：token 更新只重渲染当前 assistant 正文和滚动跟随器，不再触发整个 App shell 的 reconciliation；中断恢复仍会持久化最近 32KB 正文
- 长回答的流式 Markdown 按段落/代码块边界增量渲染：已完成的块保持 memo，仅最新一小段用纯文本追加；未闭合的代码块以代码样式实时增长，避免每个 token 重建整篇 DOM
- 流式 delta 改为 `requestAnimationFrame` 对齐刷新；正在流式输出的 assistant 行不再放进虚拟列表，而是作为虚拟历史之后的普通流式行渲染，避免每帧 `measureElement → 总高度 → 重新布局` 造成抖动；运行期间底部跟随每帧直接贴住真实底部，并用 `ResizeObserver` 在提交后、绘制前补一次定位，不再做缓动追赶，也避免 `scrollToIndex` 对未测量行的估算回弹；`scrollbar-gutter: stable`/`overflow-anchor: none` 消除滚动条和行高变化造成的跳动；新增流式滚动稳定性 E2E（逐帧采样滚动距离）
- 外部追加消息滚动到最新时同样使用缓动；用户向上滚动会暂停自动跟随，滚回底部或点击“查看最新”后恢复
- 工具卡片折叠时不再创建详情 DOM；展开后单次预览最多 24k 字符，可一键显示完整输出，避免数百 KB 的 Bash/Read 结果拖慢长会话
- SDK 运行期间暂停 `index://changed` 触发的后台重建（完成时统一刷新一次），并对索引进度事件做 120ms 节流，避免边流式输出边扫描数百 MB JSONL
- 外部 Claude Code 写入当前会话时按字节 offset 增量读取新增行（`get_session_messages_after`），不再每个 400ms watcher tick 重读 4MB transcript；后台索引刷新限制为最多每 5s 一次，live 状态轮询至少间隔 1s
- 所有可能阻塞的 Tauri 命令（transcript/index/search/sidecar/标签/导出/日志诊断）改为 `async` + `spawn_blocking`；Tauri 的同步命令默认在主线程执行，读取 4MB transcript 或等待 sidecar 时会直接冻结点击
- dev profile 使用 `opt-level=1`（依赖 `opt-level=2`），避免 debug 构建下 serde/SQLite 慢一个数量级
- 斜杠命令改为首次输入 `/` 时懒加载并缓存，不再在选中会话时启动额外 CLI
- 运行历史记录 ack、首 token 和总耗时，运行中心可看到每轮性能数据
- 语法高亮运行时与次级视图（设置/洞察/标签/子代理）按需加载：主 JS 从约 680KB 降到 521KB（gzip 203KB→155KB），高亮 chunk（gzip 35KB）只在首个代码块出现时加载
- Composer 草稿的 localStorage 写入改为 250ms 防抖，并在 `pagehide` 时兜底 flush；筛选配置只在挂载时读取一次，避免每次渲染重复 JSON.parse
- 首次切到标签/设置/洞察时，次级视图的 Suspense fallback 使用主题背景色，不再闪出终端用的深色 `.pty-loading`；启动后空闲时预取这些 chunk，通常不会看到 fallback
- 终端打开不再闪黑：TerminalPanel chunk 在首屏空闲时预取，Suspense fallback 的背景按当前终端主题（自动/石墨/纸张）内联设置
- 终端新增光标样式（竖线/方块/下划线）和闪烁开关，默认竖线、不闪烁；修改立即作用于已打开的 xterm
- 终端显式关闭仍保留确认；关闭后显示内嵌终端启动面板
- 侧栏活动会话增加可见的“工作中”标识：busy 状态显示脉冲胶囊，idle/off 状态点也恢复可见
- 外部 Terminal 占用修复：未出现在 live registry 的启动占位从 5 分钟缩短到 30 秒自动释放；校验 live 注册表的 PID 必须仍是 Claude 进程，避免 PID 复用产生假占用；会话右键菜单新增“解除系统 Terminal 占用”，用于 Terminal 启动失败或已退出的残留占用；composer 的外部终端提示只跟应用自己的 claim 走，不再仅因 live 注册表存在就常驻显示
- 非全屏会话详情页对齐：1250px 以下 session header、transcript、toolbar、composer 使用一致的 24px 横向留白；切换会话时活动 tab 自动滚动到可见区域
- 修复 1120px 以下会话详情抽屉被 `display:none` 隐藏的问题：现在默认窗口宽度下点击左下角“详情”会打开完整 inspector（概览、工具、标签、token/cost 等），并带遮罩
- 设置 → 外观新增“多行标签页”：开启后标签超出宽度时换行，最多显示约 3 行，超出部分纵向滚动
- 非全屏宽度下收紧会话详情页：减少 header 留白、缩小标题/按钮，并把分叉/导出/标签/复制 ID 收为图标按钮（保留 tooltip）
- 修复终端主题滞后：自动终端主题改为直接用 `appThemeId` 解析，不再在子组件 effect 中读取尚未更新的 CSS 变量；切换纸白/石墨时 xterm 背景同步更新，终端工具条和状态条统一跟随 app 主题
- 修复 xterm 默认黑色 IME composition overlay：输入法预编辑文字的背景/前景改用当前终端主题色；同时显式设置 `cursorAccent`，方块光标不再把字符/单元格绘成黑色
- 窗口 resize 监听改为 rAF 合并且只在 920/1299 两个布局断点变化时更新 React state，最大化/还原时不再每帧重渲染整个 App
- 窗口与根节点统一使用 12px 圆角，最大化/还原时也保持 macOS 风格圆角，不再切成直角；resize 仍使用 rAF + 断点量化控制重渲染
- 启动时先读取 SQLite 中的会话列表并立即渲染，JSONL 冷扫描在后台继续；索引不再阻塞侧栏，避免大文件首次扫描时看起来“会话全没了”
- JSONL 追加改为从上次 EOF 前 256KB 的种子位置增量索引，不再因为单次追加超过 2MB 就重读整个 100MB+ 文件；schema v6 之前没有 `content_hash` 的旧行也不会强制全量重建
- MCP 配置列表一次读取项目批准集合，不再为每个 server 重复读取 `~/.claude.json`
- 权限 diff 计算抽到 `src/permissionDiff.ts`，同时移除未使用的 `language` 传递链，保留 `<html lang>`/消息 `lang` 标注
- 真实多轮 smoke：同一会话复用进程时首 token 约 0.4–0.5s，新建进程约 1.0–1.5s（本机样本）

## P2.8 完整度补齐

- 队列：运行中可排队、暂停、逐条编辑/删除/上移/下移、立即发送；Composer 支持“打断当前回合并发送”
- 队列与 steering 互斥：有待发送的 steering 消息时，队列自动发送会暂停，避免两条消息同时启动
- 运行恢复：中断记录支持“继续”（从上次中断处继续，而不是重发原提示词）；终端会话记录会持久化，冷启动时自动重连仍存在的后台 screen 会话，缺失时才提供手动恢复入口
- 会话写入互斥：SDK run、终端 PTY、系统 Terminal、归档/删除/重命名共享本地 claim，冲突时直接阻止并提示
- 通知点击路由：切换到 Tauri notification plugin；完成/权限通知携带 sessionId，点击后显示窗口并跳转到对应会话
- 消息全文索引：新会话与重建索引会流式扫描完整 JSONL，不再受前 16MB/尾 4MB 限制；增量变化继续只补尾部；工具输出会合并到对应的 assistant 消息索引行
- 子代理记录每 2.5 秒自动刷新，运行中的子代理输出可以直接看到，也可以手动刷新
- Plan 模式在 composer 上方显示提示；Edit/Write/MultiEdit 权限弹窗提供新旧内容 diff 预览
- 终端会话：Cmd+F 搜索、OSC 52 剪贴板、OSC 标题跟随、后台 screen 跨重启恢复、可选空闲回收（默认关闭）
- 诊断中心：Claude CLI / Node 路径与版本、sidecar 状态、数据目录、日志预览/清空/打开，缺失依赖时给出配置提示
- 运行中心：全部停止、按状态筛选、实时总耗时、会话排队消息数量

## P2.9 收口补齐（1–13）

1. **外部 Terminal 占用闭环**：系统 Terminal 启动/新会话都登记 external claim；侧栏与标题栏显示“系统 Terminal”；发送、原生模式、再次打开会拦截；live registry 观察到进程退出后自动释放；无 registry 的启动 5 分钟后兜底释放
2. **Claude / Node 路径配置**：诊断页可选择、校验并保存 CLI 路径；`runtime-paths.json` 对 sidecar（`CLAUDE_CODE_EXECUTABLE`）和 PTY 同时生效；保存后一键重启 sidecar/PTY，支持恢复自动检测
3. **Sidecar 自愈**：重启失败按指数退避（300ms–5s）重试；设置中可开启“自动恢复中断的运行”，自动把 continuation prompt 放回队列并恢复执行；连续失败暂停自动恢复；丢失的权限请求明确提示
4. **队列 / steering 附件**：队列项升级为 `{id,text,attachments}`，支持图片/PDF/文本附件、编辑时回填附件、持久化与旧字符串队列迁移；steering 同样携带附件
5. **Plan / 审批闭环**：`ExitPlanMode` 权限显示 Markdown 计划卡片，可“继续规划并反馈”或“开始执行”；开始执行会切回 default permission mode；Edit/Write 提供“允许此文件”规则；逐 hunk 接受在 P2.10 对 MultiEdit 补齐
6. **通知**：新增失败、超时、队列完成、等待输入开关，点击跳转继续使用 sessionId 路由
7. **SDK 运行控制**：运行中心显示上下文用量/自动压缩阈值；支持 `supportedModels` + 自定义模型、mid-session 切换模型、effort、thinking budget；后台任务可停止或转后台
8. **MCP / Agents / Skills**：设置新增“扩展”页；MCP 展示连接状态/错误/工具、支持重连和启停；Agents 与 Skills/命令只读展示
9. **附件输入完整化**：PDF 作为 document block、文本/JSON 作为纯文本文档发送；支持粘贴剪贴板图片、拖拽文件到窗口；composer 显示类型徽标并可移除；图片/PDF 20MB、文本 2MB 上限
10. **会话内搜索与消息操作**：对话工具栏右侧搜索图标或 Cmd+F 打开会话内查找，显示命中数、高亮全部命中、上下跳转并滚动定位；消息支持复制、重新发送、从消息分叉
11. **子代理递归下钻**：子代理 transcript 中的 Task/Agent 工具可以继续打开，支持面包屑回退和返回上一层
12. **Rewind / 检查点**：用户消息提供“回退文件检查点”；先 dry-run 展示文件数与增删行，再二次确认执行；新 SDK host 默认开启 `enableFileCheckpointing`
13. **中文搜索与索引一致性**：新增 FTS5 trigram 索引，≥3 字中文查询走 substring 索引，短查询保留 LIKE 回退；旧库首次中文搜索时惰性回填；文件缩短、首提示/创建时间变化或消息数下降时对该会话全量重建索引

## P2.10 能力补齐

- **Diff / 审批闭环**：代码块按语言语法高亮（highlight.js，仅已闭合代码块，流式尾段保持纯文本）；MultiEdit 权限按 `edits[]` 拆成独立变更，可勾选部分变更后通过 SDK `updatedInput` 只执行选中的编辑；全选时才提供“允许此文件/始终允许”，预览截断或 Write/Edit 单变更时保持文件级审批
- **消息级重试与编辑**：从用户消息重试/编辑会以该消息之前为分叉点创建新分支并发送；助手消息“重新生成”会找到对应的用户提问并从其之前分叉（首轮没有更早节点时使用重试指令兜底）；消息 DTO 增加 `parentUuid` 以精确定位分叉点；可从本应用的运行历史恢复原附件路径
- **运行状态恢复**：冷启动时（非 WebView reload）根据运行历史自动继续最多 3 个中断运行，并记录 `autoRecoveredAt` 防止重复；重启时若上次仍有未处理权限，明确提示已失效；上下文用量、模型列表、effort/thinking、MCP/agents/skills 按会话缓存，冷 host 时显示缓存并标注“上次运行状态”；effort/thinking 会在新 host 创建或复用时重新应用
- **搜索与索引可靠性**：新增预分词 CJK FTS5 索引，1–2 字中文查询使用逐字 token 短语匹配，3 字以上继续走 trigram；trigram/CJK 索引按行数差异自愈回填；JSONL 增量扫描增加固定窗口内容哈希与超过 2 MiB 增长检测，在不全量读取大文件的前提下识别中段重写并触发该会话全量重建
- **窗口移动与全屏**：标题栏按下即调用原生 `startDragging`（按钮/输入框除外），不依赖 `data-tauri-drag-region` 的子元素命中；右上角按钮和绿色交通灯统一走原生全屏；双击最大化使用应用自管的几何记录，避开无边框窗口在全屏退出后的原生 zoom 状态错乱；全屏/最大化期间的临时尺寸不再写入下次启动的窗口记忆，启动时若读到铺满工作区的旧几何会回退到 965×784 居中，避免“窗口卡在屏幕大小、拖不动”的假象
- **对话模式全宽布局**：对话正文、会话工具栏和 composer 不再限制 820/900px 居中，统一从内容卡左侧铺满可用宽度，与终端模式的编辑区宽度一致；新增与终端一致的会话工具栏（左侧显示最近消息/分页状态及加载按钮，右侧为搜索图标），搜索框默认隐藏、点击图标或 Cmd+F 才展开，Esc 关闭；移除“回到开头”按钮；Zen 模式仍保持 720px 居中阅读列
- **包体积优化**：Rust binary 15MB → 5.4MB（release size profile + strip + LTO + 移除未使用 Tauri commands）；sidecar runtime 39.1MiB → 14.6MiB（构建时裁剪类型声明、source map、文档和测试目录）；完整 `.app` 逻辑体积约 54.6MiB → 20.2MiB，磁盘占用约 76MB → 28MB
- **代码审查修复**：删除会话只接受安全 UUID，避免 `.`/`..` 递归删除项目目录；搜索片段修复 Unicode 小写展开导致的切片 panic；权限规则改为应用单一来源，设置里删除/清空会同步到 warm host；权限弹窗的“停止运行”停请求方 run；WebView reload 会释放挂起的权限请求；SDK `is_error`/`error_*` result 标记为失败；复用 host 启动阶段也能停止；多次 steer 进入队列不再覆盖；`sdk://event` 监听器只注册一次；导出/分支对比/搜索跳转读取完整 transcript；最后一行超过 4MB 时向前回溯行边界；淘汰 host 排除启动中的 host；watcher 保留首个变更路径；模型优先级统一为 sdkCache → 项目 → 全局；PTY fallback 正确传递 `--session-id`
- **权限审批默认收敛**：新安装或旧设置一次性迁移后，默认权限模式从“默认审批”改为 Claude Code 的“自动判断”：分类器自动放行安全读取和常规命令，危险或越界操作仍弹审批；composer 可随时切回默认审批 / 自动接受编辑 / 计划模式。迁移只在从未手动改过模式时发生，之后的选择不会被覆盖
- **会话头部收敛与 Zen 适配**：移除对话区固定的会话标题/元信息头部，所有操作收进会话右键菜单（退出后台进程、分叉、分支树、导出、标签、详情、复制 ID、归档/删除）；Zen 模式不显示头部，顶部保留 30px 可拖动区域，transcript、工具条和 composer 统一为 720px 内容列，窄窗口下不再出现 900px 工具条与 720px 正文错位
- **无边框窗口边缘缩放**：四边和四角新增 5–12px 拖拽热区，按住后逐帧计算 `setSize`/`setPosition`（支持 E/S/W/N 和四个角），遵守 720×560 最小尺寸；顶部 5px 用于纵向缩放，标题栏其余区域仍用于移动窗口
- **窗口与单实例**：macOS `Reopen` 会显示并聚焦主窗口；新增 single-instance 保护，重复点击 App 图标不会启动第二个进程或撞上 SQLite 锁，而是唤醒已有窗口
- **MCP 配置管理**：扩展页新增 `mcp_config_list/save/delete`，支持 user / project / local 三种范围的新增、编辑、删除；写入 `~/.claude.json` 或项目 `.mcp.json` 时保留无关字段、原子替换并维持 0600 权限；project scope 同步维护 `enabledMcpjsonServers` / `disabledMcpjsonServers`；保存后关闭对应空闲 host，让下一次运行加载新配置；环境变量/请求头值不在列表中渲染，也不会写入日志
- **标签页右键菜单**：支持关闭当前、关闭其他、关闭其他已结束标签页；会保留运行中、等待审批、有队列消息或终端会话活跃的标签；批量关闭时会自动把选中会话切到保留下来的点击标签，并继续持久化标签顺序
- 新增 E2E：MultiEdit 分块审批、代码高亮、MCP CRUD、冷启动自动恢复、权限丢失提示、冷 host 缓存、消息重试/编辑、标签页右键批量关闭

## 纸面工作台

- 宽度 ≥921px 时启用单页纸面：侧栏、正文、详情栏共用一张 `--window` 纸面，用 1px 细线分隔，不再有深色画布、悬浮卡片、圆角和阴影
- 宽度 <1300px 时详情栏变为右侧浮层抽屉（保留卡片形态）；≤920px 自动退回平铺布局，侧栏变为抽屉；侧栏拖拽分隔条在各布局下都可继续调整宽度
- 标签页使用纯文字 + 2px 强调色下划线，不再使用描边胶囊；侧栏筛选项使用无边框软底
- 用户消息改为左侧 2px 强调色竖线，隐藏头像和气泡背景；Claude 正文直接落在纸面上，不逐条套卡
- 工具调用改为上下细线夹住的一行命令，展开后的输出使用浅色内嵌块；composer 无边框、顶部一条细线，聚焦时在顶部叠加 3px accent-soft 强调带
- 详情栏使用标题 + 细线分节，不再使用卡片堆叠；标签页为“标签列表 + 标签详情”双栏细线分隔；设置页为左侧导航 + 右侧分节内容
- 指标页与标签/设置一致：页头、KPI 行、活跃度和项目/工具/模型全部用细线分节，范围切换为文字 + 软底选中态
- 会话列表选中项保留 2px 强调色竖条；working 状态保留呼吸点
- 禅模式沿用同一张纸面，composer 不再绘制卡片阴影
- 浮层（命令面板、菜单、权限弹窗、详情抽屉、队列）仍使用卡片表面与阴影，保证可读性和层级
- 索引与数据中的项目 chips 和操作按钮在窄内容区内自动换行到说明文字下方，避免描述被压缩成窄列或与控件视觉重叠

## 对话 / 终端外壳统一

- 会话状态来源：左侧列表显示模式、工作中/运行中指示，标签页显示原生模式图标，终端模式底部 footer 显示 PTY 状态（运行中 / 已退出 / 启动失败 / 终端未运行）；详情栏同步状态，避免标题与终端状态矛盾
- 终端面板内部不再重复显示“终端”标题、模式徽标和关闭按钮；顶部只保留 OSC 标题、搜索和重连。关闭终端统一走会话右键菜单“退出后台进程”，标签页关闭只关闭标签
- 新建共享 `SessionShell`：标签页位于外壳上方，不再有独立标题卡片；两种模式共用同一内容列和可选底部 footer；对话在内容列底部放 composer，终端在 footer 放状态/快捷键条
- 终端搜索与对话消息搜索占用同一位置和同一组高度、留白、输入框样式；`--session-gutter` 统一宽屏 40px、≤1250px 24px、≤880px 22px
- 终端顶部工具条和底部状态条使用 app 卡片 token；终端主题只作用于 xterm 画布，不再把终端工具条染成另一套明暗色
- 终端画布在纸面上全宽铺开，用顶部工具条细线和内边距与外壳分隔，不再套圆角卡片；窄窗口保持全宽以保留列数
- `SessionStatusPill`、`TerminalFooter`、`SessionShell` 抽为共享组件，后续新增交互模式直接复用同一套外壳
- 终端搜索工具栏新增显式搜索按钮；Cmd+F、Escape、搜索计数和焦点行为保持不变
- 原生 shell 的滚轮/触控板在 Claude fullscreen alt buffer 中转发为 SGR 滚轮事件：物理滚轮每格滚动 3 行，触控板按像素累积，鼠标上报不可用时回退 PgUp/PgDn；alt buffer 隐藏不可拖动的 xterm 滚动条，只有存在真实 scrollback 时才在悬停时显示 8px 细滚动条
- 修复原生终端中文/emoji 乱码：screen 的 attach 客户端补上 `-U`，与 server 端一致；旧客户端会把宽字符替换为 `?`。Rust 回归用例验证 attach 后 UTF-8 宽字符保持不变
- macOS 原生菜单新增「编辑」菜单（撤销/重做/剪切/复制/粘贴/全选），所有 WKWebView 输入框、composer、搜索框、重命名和设置字段都走标准 ⌘C/⌘V/⌘X/⌘A
- 原生终端支持 ⌘C/⌘V 和右键菜单（复制/粘贴/全选）；复制读取 xterm canvas 选区，粘贴走 bracketed paste，不影响 Claude 的多行输入

## 代码清理与性能

- 删除已废弃的对话/终端热切换状态机：`pendingModeSwitch`、切换轮询、排队目标、切换队列暂停和相关 effect；模式锁定后不再保留死路径
- 删除未被引用的 CSS：旧 `.mode-switch`、`.mode-switch-banner`、`.native-status`、旧权限内联卡、文件统计、数字输入、旧的终端模拟装饰类等；CSS 体积从约 126KB 降到 121KB
- 修复代码块语言标签：Markdown 渲染的是 `.code-lang`，旧 CSS 只覆盖 `.code-head`；现在语言标签重新获得正确的头部高度、边框和等宽字体
- 实时状态轮询比较不再包含 `updatedAt`（界面不展示该字段），避免运行中每 8 秒触发一次 App 全量会话重新装饰
- SDK 队列自动发送跳过已锁定为终端模式的会话，避免无意义地暂停队列或弹出“终端模式不能发送”错误
- 共享 `SessionShell` / `SessionStatusPill` / `TerminalFooter`，后续新增模式复用同一外壳；清理后 `tsc --noUnusedLocals --noUnusedParameters` 无告警
- 修复重启/重连竞态：PTY 每次启动获得独立 instance，`pty://data`/`pty://exit` 携带 instance，前端丢弃上一实例的输出和退出事件；退出事件还会调用 `pty_running` 二次确认，`start_pty` 返回 running 时重新校正状态
- `start_pty` 的拒绝回调增加 `disposed` 守卫，旧 generation 的失败不会污染新终端
- 系统 Terminal 占用会话不再显示“终端未运行”与无效的启动按钮，改为显示占用说明；解除残留占用仍通过会话右键菜单
- 终端搜索输入补充无障碍名称，工具条补充 `role="toolbar"`，详情抽屉关闭按钮补充 aria-label；Cmd+K 统一交给命令面板，不再同时清空终端
- Rust `cargo check --all-targets` 无告警；32 个 Rust 测试通过；E2E 用例扩展到 88 个；本轮新增权限规则结构化/迁移用例，原生终端滚轮、终端剪贴板、项目配置、提示词模板和分支对比用例均通过 targeted 运行

## 代码审查修复（安全与性能）

- **权限规则改为结构化锚定匹配**：Bash 只匹配完整命令，文件工具只匹配规范化绝对路径，WebFetch 只匹配 scheme + host + port，其他工具匹配稳定序列化的完整 input；不再使用展示摘要做 substring 匹配。项目作用域改用绝对 cwd，不再用项目名 basename。旧版截断/无绝对路径的 project 规则在加载时丢弃，避免升级后静默放大权限；新规则更严格，可能增加一次确认
- **@ 文件搜索移出 UI 线程**：`search_mention_files` 改为 async + `blocking`，按 cwd 缓存 20 秒文件列表；大仓库输入 `@` 不再冻结窗口
- **搜索索引**：所有 ≥3 字符查询（含 ASCII 子串）走 trigram；1-2 字符查询不再落入全表 LIKE；trigram/CJK backfill 从查询路径移到索引扫描提交后，避免首次搜索触发全表重建
- **视图切换预热**：指标 / 标签 / 设置仍按路由拆包，但应用空闲时（`requestIdleCallback`，回退 1.2s）会预热三个 chunk；rail 图标 `pointerenter`/`focus` 时也会提前加载对应模块，首次切换不再等待动态 import 和解析
- **Transcript 自动跟随改为事件驱动**：用 ResizeObserver + 明确的底部信号触发短缓动，不再在运行期间常驻 60fps rAF 强制布局；页面隐藏时暂停
- **渲染收窄**：`Transcript` 和 `Inspector` 使用 `memo`，传递稳定回调；Settings/Insights 的模型、缓存命中、7 日成本聚合改为 `useMemo`
- **WebView CSP**：启用严格 `csp` / `devCsp`（`default-src 'self'`、脚本仅 self、连接仅 IPC），禁止 object/frame，限制外部注入面
- **竞态与资源**：sidecar `sdk.start_query` 在第一个 await 前同步预留 host，阻止并发双启动；live CLI fallback 缓存 30 秒；终端 attach 前 pending buffer 上限 4MB
- **终端启动不再等索引锁**：`start_pty` / `start_sdk_query` 改为读取启动时加载、写模式时更新的内存 mode cache，避免全量索引写入期间原生终端无法 attach
- **P0 收尾**：列表/搜索/标签/分支查询改用独立只读 SQLite 连接；索引写入后执行 `wal_checkpoint(TRUNCATE)`（实测 WAL 从 1.0GB 降到约 1MB）；JSONL 尾行不再被半行消费；项目目录读取失败时中止扫描而不是删除会话；live run 等最终消息落盘后再移除；localStorage 写入统一兜底
- **P1 收尾**：新增 `ComposerInput`，composer 文本/草稿/斜杠命令/@文件菜单/发送按钮状态全部局部化，输入不再触发 App 根渲染；Sidebar 改为真正的行级虚拟化；索引刷新跳过正在流式写入的 SDK/原生路径，原生会话空闲 5s 后再补索引；缓存 sessionId → JSONL 路径；`TerminalPanel` 使用 memo；终端自动跟随可识别滚动条拖动；MCP 配置写入保留 symlink；SQLite 增加 cache/mmap/temp_store 调优
- **验证**：`npx tsc --noEmit`、`cargo check --all-targets`、35 个 Rust 测试、6 个 sidecar 权限匹配测试通过；定向 E2E 覆盖权限规则迁移、原生终端滚轮/剪贴板、transcript 定位和侧栏筛选；未运行完整 E2E
- **尚未完成**：MCP 跨进程写锁、CSP 外部导航 allowlist；首次全量索引在约 1GB JSONL 上仍会短时占用较高 CPU（终端和 WebView 可继续使用）

## P2.11 工作流增强

- **项目级运行配置**：设置 → 项目可为每个项目保存默认模型、权限模式、新会话类型、思考强度和思考预算；项目配置优先用于 composer 发送和新会话，思考强度/预算仅在会话尚未设置覆盖值时使用
- **提示词库**：设置 → 提示词库支持新建、编辑、删除模板；composer 的模板按钮支持搜索和一键插入，支持 `{{project}}`、`{{cwd}}`、`{{branch}}`、`{{date}}` 变量
- **分支对比**：分支树节点可勾选两个分支，对比共同前缀、成本/消息/工具数，以及分叉后的消息内容；只读、不修改任何 JSONL
- 项目配置和提示词模板使用 WebView localStorage 持久化；不会上传或写入会话 JSONL
- 项目配置以项目名（cwd basename）为键；同名但不同路径的项目会共享配置
- 项目级模型、权限、思考强度/预算作用于对话模式的 SDK 发送；终端模式仍由 Claude TUI 自身控制模型和权限
- 分支对比用 role + 文本判断共同前缀，分叉后每侧最多展示 300 条消息

## macOS 菜单栏

- 原生应用菜单按 `文件 / 视图 / 会话 / 窗口 / 帮助` 组织：新建会话（⌘N）、关闭标签页（⌘W）、导出 JSON/Markdown/HTML、切换会话/指标/标签（⌘1/2/3）、切换详情面板、切换主题、禅模式、系统 Terminal（仅终端模式）、分叉、分支树、会话详情、打开日志/数据目录；已移除对话/终端类型切换项
- 菜单项通过 `menu://action` 事件路由到 React，复用应用内同一套状态与确认流程；切换语言时会重建本地化菜单，About/Hide/Quit、Minimize/Zoom 等预定义项也传入本地化文案
- 「窗口 → 全屏幕」使用自定义 Tauri 命令调用 `set_fullscreen`，支持绿色交通灯和 `⌃⌘F` 切换；不再依赖 macOS 预定义 Fullscreen 菜单项
- 按需求移除了通用 `编辑` 菜单；文本输入框的常见快捷键仍由 WKWebView 处理，但不再提供 AutoFill、Start Dictation、Emoji & Symbols 等系统 Edit 菜单入口
- 不创建右上角状态栏托盘图标；关闭窗口默认隐藏到程序坞，点击 Dock 图标或再次打开应用即可恢复，也可在设置中改为关闭即退出

## 会话分支树

- 应用内创建的分叉、重试和编辑会记录到 SQLite `session_branches` 表（schema v7）：子会话、父会话、来源消息 ID、类型（完整分叉 / 消息分叉 / 重试 / 编辑）和分支文本摘要
- 会话右键菜单中的「分支树」可查看当前会话所属的完整家族：根会话、同父分支和后续子分支；点击任意节点即可直接切换会话
- 当前节点高亮；每个分支显示项目、消息数、更新时间、状态、费用和分支类型/文本摘要
- 父会话被删除时，子分支会自动提升为可见根节点；删除子会话会清理其分支记录
- 历史 fork 会按「标题去掉 (fork) / (重试分支) 后缀 + 同项目 + 同 cwd + 时间更早」推断父会话，并在节点上标注「推断」；本应用新创建的分支走精确记录
- 限制：系统 Terminal 或其他客户端中创建的 fork 只有在标题规范匹配时才能推断；被重命名过的历史分支可能无法自动关联

## 动效（P0 / P1）

P0：

- 会话详情抽屉滑入（16px / 180ms）并让遮罩轻微淡入；仅窄窗口抽屉模式启用
- 切换会话或视图时，标题区上浮 4px 淡入，正文与输入区只做透明度过渡，不移动滚动容器，避免打断阅读位置
- 新开标签页轻微落下淡入，关闭时先收缩淡出 120ms 再移除（延迟 180ms），快速连续关闭不会丢标签或误切会话
- 左侧会话选中项出现 2px 强调色竖条，随选中状态缩放淡入；working 状态保留原有呼吸点

P1：

- 详情抽屉关闭时向右滑出并淡出，遮罩同步淡出；关闭动画结束后才卸载，期间不可误点
- 输入框聚焦时边框与 3px accent 光晕平滑过渡；发送按钮按下缩放，发送/停止态切换时轻微 pop
- 新发送的用户消息气泡从下方 6px 上浮淡入；历史消息和虚拟滚动重挂载不会重复播放
- 队列 chip、队列面板和新增队列条目淡入；发送完最后一条队列消息时 chip 平滑淡出，不留下空占位
- 权限弹窗上浮 + 轻微缩放淡入；MultiEdit 勾选/取消时 hunk 透明度、边框和背景平滑过渡
- 工具卡展开/收起箭头平滑旋转，用户手动展开时内容淡入；运行中状态改为旋转 spinner
- 命令面板与遮罩使用统一 motion token

所有动效统一使用 `--motion-fast/base/slow` 与 `--ease-out`；设置中的“减少动态效果”和系统 `prefers-reduced-motion` 会统一压缩动画和过渡时间。

## 代码结构速览

- `src/App.tsx`：应用外壳、会话/运行状态、队列、权限弹窗与视图路由；纯工具逻辑已尽量下沉
- `src/components/Transcript.tsx` / `Markdown.tsx`：虚拟化 transcript、流式 Markdown、完成代码块高亮
- `src/liveText.ts`：流式正文外部 store，隔离 token 级重渲染
- `src/permissionDiff.ts`：权限 diff/hunk 拆分与 `updatedInput` 构造
- `src/sdkCache.ts`：冷 host 的最后状态缓存（context/models/effort/thinking/MCP/agents/skills）
- `src/highlight.ts` / `highlightRuntime.ts`：轻量语言归一化 + 按需加载的 highlight.js chunk
- `src/components/SessionShell.tsx` / `SessionStatus.tsx` / `TerminalFooter.tsx`：对话与终端共享的会话外壳、状态胶囊和终端底部状态条
- `src/components/Inspector.tsx`：概览、工具、用量、标签和项目信息
- `src/components/BranchTree.tsx`：会话分支树、家族关系推导和双分支对比
- `src/components/SettingsView.tsx` / `McpConfigSection.tsx`：设置页与 MCP 配置 CRUD
- `sidecar/index.mjs`：Agent SDK 常驻 host、权限桥接、MCP/context/model 控制
- `src-tauri/src/indexer.rs` / `store.rs`：JSONL 增量解析、FTS5/trigram/CJK 索引、采样内容哈希、分支元数据
- `src-tauri/src/mcp_config.rs`：三种 scope 的 MCP 配置读写与项目批准列表维护
- `src-tauri/src/pty.rs`：进程内 PTY、screen 持久会话的创建/attach/detach/kill、环形输出缓冲

## P2 仍有限制

- Rewind 只对“checkpointing 已开启期间发生的文件修改”有效；本项目新 host 默认开启，但旧会话/旧 host 产生的历史修改可能不可回退
- Plan 卡片依赖 SDK 将 `ExitPlanMode` 作为权限请求上报；逐 hunk 选择只适用于 MultiEdit（每个 `edits[]` 一项）；Edit/Write 仍是文件级允许，预览被截断时禁用部分选择
- SDK 上下文用量、MCP 状态和模型/agents/skills 的实时值需要常驻 host；host 被回收后显示按会话缓存的上次状态并标注为缓存，启动一次会话后刷新。effort/thinking 会写入会话缓存并在新 host 创建/复用时重新应用
- 中文 1–2 字查询使用预分词 CJK 索引，3 字以上走 trigram；混合了 ASCII/标点的短查询仍可能回退 LIKE。中段重写检测使用固定窗口采样哈希，仍不是完整内容哈希：如果改写只发生在采样窗口之间且未改变文件大小、首提示和消息数，可能漏检；此时可手动重建索引
- 消息重试/编辑会创建新分支，不修改原会话；首轮用户消息没有更早的分叉点，只能从助手消息使用“重新回答”兜底。历史消息的附件内容内嵌在 JSONL 中，当前只能从本应用运行历史恢复附件路径，旧会话附件会退化为纯文本重发
- MCP 配置写入使用原子替换并保留无关字段，但无法完全避免与正在运行的 Claude CLI 同时写 `~/.claude.json` 的极短竞态；修改前建议停止相关会话
- 通知点击、拖拽附件、PDF document block 和 rewind 仍需在真实 macOS 安装包上做一次人工验收
- 图片/PDF/文本附件已支持；其他文档类型可通过 `@路径` 文本引用
- 子代理记录按 `toolUseId` 查找；极旧的 transcript 若没有 `.meta.json` 则无法定位
- 应用重启后不能恢复原 SDK 进程；开启“自动恢复中断的运行”后会在冷启动时自动继续中断的会话（最多 3 个），否则仍可在运行中心手动“重试”或“继续上次中断”
- 常驻 SDK 进程在空闲 10 分钟后回收；再次发送会重新执行 `resume`，首 token 会退化为冷启动水平
- 会话类型在创建时锁定，不能切换；对话与终端使用不同的运行时和界面，避免同一 JSONL 被两个进程同时写入
- 旧会话首次打开必须选择类型；历史会话有终端 screen 时会默认预选终端，选择对话会先停止空闲 TUI
- 每个原生会话都是一个独立 `claude` TUI 进程，长时间打开多个会话会显著增加内存占用
- 终端会话默认不会自动回收，避免误杀正在执行的任务；可在设置中开启空闲回收；默认最多保留 8 个，可在设置中调整；底部状态栏显示当前终端会话数量
- 原生模式依赖 xterm.js 支持：极端大小的 TUI、终端图形协议或系统级快捷键仍需实机验证
- 通知点击依赖系统通知权限，且只对设置了 onAction 监听期间发出的通知生效
- 终端会话空闲回收默认关闭；开启后会关闭隐藏且长时间无输入/输出的 Claude TUI
- 跨重启依赖 macOS 自带的 `/usr/bin/screen`；screen 不可用时回退到进程内 PTY，退出 App 后无法保留终端进程
- screen 会话在 App 退出后仍会占用 Claude TUI 的内存；重新打开 App 会自动接回，也可在终端内退出 Claude 或显式关闭来释放
- 打包后的 app 依赖系统 `node` 与本机 `claude` CLI；裁剪后的 sidecar 资源约占 61MB
- Resume 与 iTerm 同时占用同一会话时仍可能冲突
- 已索引的超大 JSONL 在后续追加时只补尾部；内容哈希只能采样检测中段重写，极端情况下仍需要手动重建索引

## P3 未做

- 云同步、团队协作、账号体系
- 自动更新、签名、公证、分发
- 附件/图片的完整多模态 composer
- 原 SDK 进程与进行中工具调用的崩溃恢复（当前为在新 host 上自动继续）

## 新增语言

所有界面文案都有语义 key，代码里不再写中英双文。新增德语只需：

```ts
// src/locales/de.ts
import type { MessageKey } from "./zh-CN";

export const de = {
  "ui.sessions": "Sitzungen",
  // 其余 key 与 en.ts 一致
} satisfies Record<MessageKey, string>;
```

然后在 `src/locales/index.ts` 注册：

```ts
import { de } from "./de";

export const locales = {
  zh: { label: "中文", htmlLang: "zh-CN", messages: zhCN },
  en: { label: "English", htmlLang: "en", messages: en },
  de: { label: "Deutsch", htmlLang: "de", messages: de },
} as const;
```

设置里的语言选择器由 `locales` 自动生成；缺少 key 会在 TypeScript 编译时报错，不会静默显示空文案。

## 数据位置

- 会话源：`~/.claude/projects/**/*.jsonl`
- 索引数据库：`~/Library/Application Support/local.claude.sessions.desktop/index.sqlite3`
- UI 偏好与工作流数据：WebView localStorage（`cs-desktop-prefs`、`cs-desktop-starred`、`cs-desktop-archived`、`cs-desktop-project-run-configs`、`cs-desktop-prompt-templates`）
- 标签：SQLite 的 `tags` / `session_tags` 表；不会写入 JSONL
