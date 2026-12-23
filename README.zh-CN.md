<p align="center">
  <img src="src-tauri/icons/icon.png" width="96" height="96" alt="Folio 图标" />
</p>

<h1 align="center">Folio</h1>

<p align="center">
  <strong>本地优先的 macOS Claude Code 会话工作台</strong>
</p>

<p align="center">
  <a href="README.md">English</a> | 中文
</p>

Folio 是一个运行在本机的桌面客户端，用来浏览、检索和管理 `~/.claude/projects` 中的 Claude Code 会话，并在同一个应用里使用**结构化对话**或**原生终端**。

Folio 不是 Anthropic 官方产品。它不提供 Claude 账号、模型或网络代理；使用前需要在本机安装并登录 Claude Code CLI。

## 界面预览

![会话工作台](docs/screenshots/workspace.png)

| 首次使用引导 | 帮助中心 |
| --- | --- |
| ![首次使用引导](docs/screenshots/onboarding.png) | ![帮助中心](docs/screenshots/help-center.png) |

| 指标 | 外观与主题 |
| --- | --- |
| ![指标](docs/screenshots/insights.png) | ![设置](docs/screenshots/settings.png) |

*截图使用 mock 模式的演示数据生成。*

## 1. 项目介绍

Folio 面向长期在本地使用 Claude Code 的开发者：会话文件继续由 Claude Code 管理，Folio 只负责索引、展示和交互，自身没有云端服务。

核心特点：

- **本地优先**：读取本地 JSONL，使用 SQLite + FTS5 建立索引；应用本身不做云同步。
- **两种锁定模式**：每个会话在创建时选择结构化对话或原生终端，生命周期内不可切换，避免两个进程同时写同一份 JSONL。
- **纸面界面**：单页纸面布局、细线分隔、12 套主题（默认青瓷），默认英文界面，可切换中文。
- **为长会话设计**：虚拟列表、分页加载、流式渲染、增量索引，适合数百个会话和 GB 级 JSONL。
- **可追溯**：费用、Token、工具调用、缓存命中率和活跃度都可以在指标页查看。

当前状态：P1、P2.1–P2.11 已完成，P3 尚未开始。实现细节、历史记录和已知限制见 [开发计划](docs/DEVELOPMENT_PLAN.md)。

## 2. 功能

### 2.1 会话与索引

- 扫描 `~/.claude/projects/**/*.jsonl`，增量建立 SQLite FTS5 索引，支持中文、英文和工具输出搜索
- 会话摘要常驻索引，消息全文索引按需建立：首次搜索时在后台补建，设置中可清空消息索引并按需重建
- 会话搜索覆盖标题、项目、工作目录、首末提问、标签和消息正文，结果可跳转到对应消息
- 会话列表支持收藏、归档、标签、批量标签/导出、批量归档，以及归档后的批量删除
- 会话右键菜单：重命名、恢复/退出后台进程、分叉、分支树、导出 JSON/Markdown/HTML、Finder 中显示、复制 ID、详情、删除
- Transcript 支持分页、虚拟滚动、thinking 折叠、tool_use / tool_result、TodoWrite、Edit/Write diff、子代理 transcript 下钻
- 会话详情面板、项目信息、费用/Token/工具统计和活动时间线

### 2.2 结构化对话

- 通过 Node sidecar + Claude Agent SDK 驱动真实 Claude Code 会话
- 流式文本、thinking、工具调用和任务进度；支持停止、重试、编辑后重发和文件 rewind
- 权限审批：默认自动判断，可切换 default / acceptEdits / plan；支持按项目记住规则
- 消息队列、steering、斜杠命令、`@文件` 补全、图片/PDF 附件
- 模型与 effort 选择、项目级运行默认值、提示词库（prompt templates）
- 运行中心：查看运行中/最近任务、停止、重试、清空历史
- MCP 配置管理、子代理记录查看、系统通知

### 2.3 原生终端

- 内嵌 xterm.js + PTY，实际运行 Claude Code TUI
- 通过 GNU `screen` 保持后台终端：关闭窗口、重装或 WebView 崩溃后可重连
- 支持复制/粘贴、终端搜索、滚轮/触控板浏览、字体缩放、CJK 宽字符和主题跟随
- terminal footer 显示 PTY 状态、快捷键和运行提示；空闲终端可回收，数量上限可配置

### 2.4 指标、标签与整理

- 指标页：费用、Token、工具调用、缓存命中率、12 周活跃度、项目/模型分布、每日费用、最贵会话和时间范围筛选
- 标签：SQLite 持久化、颜色、合并、在会话详情中关联/移除
- 收藏、归档、批量操作和 JSON/Markdown/HTML 导出

### 2.5 外观与设置

- 纸面风格工作台：单页纸面、细线分隔、无卡片嵌套；窄窗口自动切换抽屉布局
- 12 套界面主题：青瓷（默认）、纸白、樱花、沙丘、雾白、亚麻、石墨、午夜、梅影、余烬、石板、苔原，支持跟随 macOS
- 界面语言：English（默认）/ 中文，即时切换
- 设置项：会话列表密度、多行标签页、项目徽标、通知、终端、索引与数据、模型与费用、项目、提示词、快捷键、扩展、诊断
- 窗口拖动/双击最大化/原生全屏、禅模式、侧栏与详情栏自适应
- 首次使用引导：4 步设置向导、环境检查、入门清单、帮助中心、快捷键与可选界面导览

### 2.6 本地数据与隐私

- 会话来源：`~/.claude/projects/**/*.jsonl`
- 索引数据库：`~/Library/Application Support/local.claude.sessions.desktop/index.sqlite3`
- 偏好、标签页、收藏和归档保存在本机 WebKit localStorage
- 应用本身不保存 Claude 账号凭据，也没有自建服务器；对话内容会按本机 Claude Code / Agent SDK 的配置发送给模型提供方（默认 Anthropic）
- 删除会话会移除对应 JSONL 和 subagent 数据，建议先备份

## 3. 部署方式

### 3.1 环境要求

- macOS（当前主要支持平台）
- Xcode Command Line Tools
- Rust 1.90+
- Node.js 22+
- 已安装并登录 Claude Code CLI，`claude` 在 `PATH` 中，或通过 `CLAUDE_CODE_EXECUTABLE` 指定
- 原生终端使用 macOS 自带的 `screen`

### 3.2 从源码运行

```bash
npm install
(cd sidecar && npm install)
npm run tauri dev
```

首次启动会扫描本地会话并建立索引；会话较多或 JSONL 较大时需要等待索引完成。

### 3.3 构建发布包

```bash
npm run tauri build
```

该命令会生成裁剪后的 `sidecar-runtime/` 并构建 `src-tauri/target/release/claude-sessions-desktop`。当前配置的 `bundle.active` 为 `false`，默认不生成 `.app`；如需 Tauri 直接打包，将 `src-tauri/tauri.conf.json` 中的 `bundle.active` 改为 `true`，或按 [构建说明](docs/BUILD.md) 自行组装 Folio.app。

### 3.4 数据与备份

- 会话原文：`~/.claude/projects`
- SQLite 索引：`~/Library/Application Support/local.claude.sessions.desktop/index.sqlite3`
- 设置页提供索引备份、项目重扫和打开数据目录；升级或大规模删除前建议手动备份会话目录和索引

更完整的依赖、测试和打包步骤见 [docs/BUILD.md](docs/BUILD.md)。

## 4. 免责声明

- **非官方项目**：Folio 是个人开发的第三方本地客户端，与 Anthropic 没有隶属、赞助或背书关系。Claude、Claude Code 及相关名称为其各自权利人的商标。
- **需要自有账号**：Folio 不提供 Claude 访问权限、账号或 API Key；使用 Claude Code 产生的费用、额度和合规责任由使用者承担，并受 Anthropic 的服务条款约束。
- **本地数据风险**：应用会读取、重命名、分叉和删除本机会话文件；删除操作不可恢复。请自行备份重要数据，并在批量操作前确认范围。
- **权限与命令风险**：结构化对话的工具审批、原生终端中的命令都按本机用户权限执行；请仔细检查审批内容，不要放行来源不明或高风险操作。
- **无担保**：本项目按“现状”提供，不保证适销性、特定用途适用性、安全性或与未来 Claude Code 版本的兼容性；作者不对数据丢失、费用、服务中断或任何间接损失承担责任。
- **个人使用**：当前未针对多用户、企业合规或安全审计场景设计和验证；在生产或敏感环境中使用前请自行评估。

## 5. 技术栈

| 层 | 技术 |
| --- | --- |
| 桌面外壳 | Tauri 2、Rust |
| 界面 | React 19、TypeScript、Vite |
| 索引 | SQLite、FTS5、rusqlite |
| 模型交互 | Node.js sidecar、Claude Agent SDK |
| 终端 | xterm.js、portable-pty、GNU screen |
| 数据 | 本地 JSONL、SQLite、WebKit localStorage |

## 6. 目录结构

```text
folio-src/
  src/                  React UI、纸面样式、类型和语言包
  src-tauri/            Tauri shell、SQLite/FTS5 索引、PTY、菜单
  sidecar/              Node + Agent SDK JSON-RPC service
  e2e/                  Playwright UI 测试
  scripts/              sidecar 裁剪与 SDK smoke 脚本
  docs/
    BUILD.md            依赖、开发、测试和构建说明
    DEVELOPMENT_PLAN.md 开发阶段、实现细节、验证和后续计划
    design/             纸面风格设计稿
  .cargo/config.toml    Cargo 镜像配置
```

## 7. 文档

- [构建与开发说明](docs/BUILD.md)
- [开发计划与实现记录](docs/DEVELOPMENT_PLAN.md)
- [纸面风格设计稿](docs/design/paper-mockup.html)

## 8. 许可证

本项目源代码采用 [Apache License 2.0](LICENSE) 许可，Copyright 2026 Folio contributors。

许可证仅覆盖本项目代码；Folio 名称、图标和商标不随许可证授权。源文件带有 SPDX 许可头，分发二进制时请同时保留 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。第三方依赖仍受其各自许可证或服务条款约束，其中 `@anthropic-ai/claude-agent-sdk` 为 Anthropic 的专有软件，不属于 Apache-2.0 授权范围；详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
