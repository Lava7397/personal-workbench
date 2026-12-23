# 个人工作台 · Personal Workbench

本地优先的个人记录工作台：随手记进收件箱，值得留的整理成卡片。所有内容都是你磁盘上的 Markdown 文件，没有数据库，没有构建步骤，也没有第三方依赖。

*A local-first personal workbench: capture notes into an inbox and turn them into cards, stored as plain Markdown files. No database, no build step, no third-party dependencies. The interface is in Chinese.*

## 功能

- **快速录入**：打字后按 `⌘↵` 保存；支持拖入图片、PDF、CSV、Markdown，或直接粘贴截图
- **收件箱 → 卡片**：先记下来，之后用「升卡」整理成卡片
- **富文本编辑**：在阅读页直接改，保存为 Markdown
- **标签与检索**：点选标签，`⌘K` 搜索卡片和收件箱
- **日间 / 夜间主题**，页头名称可自定义
- **本地 HTTP API**，方便脚本和其他程序写入
- **可选的 DSH（DeepSeek Harness）插件**：侧栏入口和 `workbench_capture` 工具

## 快速开始

需要 Node.js 20+；使用 `wb` 命令行还需要 Python 3。主要在 macOS 上使用；其他系统可以运行服务，但自动打开浏览器和「定位文件」依赖 macOS 的 `open` 命令。

```bash
git clone https://github.com/Lava7397/personal-workbench.git
cd personal-workbench
node app/server.js
```

打开 <http://127.0.0.1:62680>。目录会在第一次保存时自动创建。

想在任何目录使用 `wb`，在仓库目录里执行：

```bash
echo "alias wb=\"$PWD/bin/wb\"" >> ~/.zshrc
source ~/.zshrc
```

```bash
wb gui               # 启动图形界面并打开浏览器
wb capture "一句话"   # 追加到今天的收件箱
wb find 关键词        # 全文搜索
wb list              # 列出卡片
```

## 数据格式

卡片和收件箱条目共用 5 个字段，只有内容必填：

| 字段 | 说明 |
|---|---|
| ID | 自动生成，如 `C-20260101-2041-01` |
| 标题 | 选填 |
| 内容 | **必填**，支持 Markdown |
| 标签 | 选填 |
| 附件 | 选填，文件存在 `95-附件/` |

```markdown
---
id: C-20260101-2041-01
title: "周会安排"
tags: ["会议", "安排"]
attachments: ["2026-01-01-204100-agenda.pdf"]
updated: 2026-01-01T20:41:00+08:00
---

正文内容。
```

| 目录 | 内容 |
|---|---|
| `00-收件箱/` | 收件箱条目 |
| `10-卡片/` | 卡片，文件名取标题 |
| `95-附件/` | 上传文件的副本 |
| `90-模板/` | `wb new` 使用的分类模板（可选的旧式用法） |

删除卡片时，会一并清理没有被其他内容引用的附件副本；不会动你电脑里的原始文件。

## 数据与隐私

- 笔记、附件和界面设置默认写在仓库目录里，已全部列入 `.gitignore`，不会被提交。
- 想把数据和代码分开，可以用环境变量指定数据目录：`WB_ROOT=~/notes node app/server.js`。
- 服务默认只监听 `127.0.0.1`，且不需要登录。要在局域网访问，请务必设置令牌：`WB_TOKEN=你的口令 node app/server.js --host 0.0.0.0`。流量是未加密的 HTTP，不要直接暴露到公网。

## 文档

- [本地 API](app/API.md)
- [DSH 插件](app/dsh/README.md)
- [给 AI 助手的记录规约](AGENTS.md)

## 许可证

[MIT](LICENSE)
