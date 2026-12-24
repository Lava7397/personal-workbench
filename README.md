# 个人工作台 · Personal Workbench

本地优先的个人记录工作台：随手记进收件箱，值得留的整理成卡片。所有内容都是你磁盘上的 Markdown 文件，没有数据库，没有构建步骤，也没有第三方依赖。

*A local-first personal workbench: capture notes into an inbox and turn them into cards, stored as plain Markdown files. No database, no build step, no third-party dependencies. The interface is in Chinese.*

![卡片总览](docs/images/cards.jpg)

<sub>本页截图里的内容都是虚构的演示数据。</sub>

## 功能特色

### 想到就记，不用先分类

打开就是输入框，写完按 `⌘↵` 保存。只有内容必填，标题、标签、附件都可以空着。标签会从已有内容里自动汇总，点一下就选上；图片、PDF、CSV 可以直接拖进来，截图可以直接粘贴。

![录入页：填写内容、标题并点选标签](docs/images/capture.jpg)

### 先进收件箱，值得留的再升卡

零碎的想法先放收件箱，按日期排好。回头整理时点「升卡」，补上标题和标签再保存，就成了一张正式卡片；原条目会自动移出收件箱，不会两边重复。

![收件箱：按日期分组，每条都可以编辑、升卡或删除](docs/images/inbox.jpg)

### 读和改在同一个地方

点开卡片就能阅读，点「编辑」原地修改。编辑器是所见即所得的，不需要懂 Markdown；保存下来的仍是干净的 Markdown 文件。

| 阅读 | 编辑 |
|:---:|:---:|
| ![阅读卡片](docs/images/reader.jpg) | ![编辑卡片](docs/images/editor.jpg) |

### 一个快捷键找到所有内容

按 `⌘K` 同时搜索卡片和收件箱，标题、正文、标签都能匹配。

![检索：同时列出匹配的卡片和收件箱条目](docs/images/search.jpg)

### 日间和夜间两套主题

默认是纸面风格，点右上角切换到夜间。三个页面的大标题也可以点一下改成自己喜欢的名字。

![夜间主题](docs/images/night.jpg)

### 数据是你自己的文件

- **纯 Markdown**：每张卡片就是一个以标题命名的 `.md` 文件，可以用任何编辑器打开，也方便备份和迁移
- **只在本机**：没有账号，没有云端，服务默认只监听 `127.0.0.1`
- **零依赖**：不需要 `npm install`，也没有构建步骤

### 方便接入其他工具

- **本地 HTTP API**：脚本和其他程序可以直接写入

  ```bash
  curl -s http://127.0.0.1:62680/api/inbox \
    -H 'Content-Type: application/json' \
    -d '{"content":"阳台的薄荷该换盆了","tags":["生活"]}'
  ```

- **命令行**：`wb capture "一句话"` 随手记一条
- **可选的 DSH（DeepSeek Harness）插件**：在侧栏打开工作台，也可以让 AI 助手通过 `workbench_capture` 工具帮你记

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
