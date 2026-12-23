# 工作台 · DSH 插件

把工作台挂到 DSH 自己的 Web 服务上，并在左侧标准面板列表里加一个「工作台」入口。

- 入口位置：左侧标准面板列表（和对话、文件、插件等并列），图标是红底「记」
- 地址：`/workbench/`（和 DSH 同源，不需要单独端口）
- 打开方式：选中面板图标后，工作台显示在中央主区域；从同一个面板列表切回对话
- 功能：完整保留 5 字段录入、拖拽/粘贴附件、收件箱、卡片、编辑/删除、检索和 JSON API
- 数据：仍然只写工作台里的 Markdown；附件在 `95-附件/`
- 模型：额外注册 `workbench_capture` 工具，可直接录入，不依赖 HTTP

## 依赖

这个 bundle 依赖它所在工作台的 `app/handler.js`、`app/vault.js` 和 `app/public/`，所以必须从工作台的 `app/dsh` 目录安装（本地目录安装会链接这个目录，而不是复制）。

默认数据目录是 `app/dsh/../..`，即工作台根目录。需要指向别处时，启动 DSH 前设置 `WB_VAULT=/path/to/vault`。

## 关闭后

停用插件会移除 `/workbench` 路由、侧栏入口和 `workbench_capture` 工具，不影响已经写入的 Markdown。独立模式仍然可用：`wb gui`。

## 已知限制

- 新安装或替换插件后，浏览器可能需要刷新或重启 DSH 才会出现/更新面板入口。
- `/workbench/` 的访问边界跟随 DSH 的 Web 服务；如果 DSH 只监听本机，它也只在本机可用。
- 通过 `workbench_capture` 工具只能录入文字，附件要用 `/workbench/` 页面。
