# 工作台本地 API

图形界面和外部程序共用同一套接口。卡片只有 5 个字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 自动 | `C-YYYYMMDD-HHMM-NN` |
| `title` | 否 | 标题 |
| `content` | **是** | 正文，Markdown |
| `tags` | 否 | 字符串数组 |
| `attachments` | 否 | `95-附件/` 里的文件名数组 |

卡片另有一个系统维护的 `updated`（更新时间，如 `2026-01-01T17:17:49+08:00`）：创建、编辑时自动写入，不需要传。卡片列表按它降序排列，最新的在前；没有这个字段的旧卡按文件修改时间排。收件箱条目没有 `updated`。

```bash
wb gui                     # 默认 http://127.0.0.1:62680
node app/server.js --port 62680
```

安装 DSH 插件后，同一套接口也挂在 DSH 的 Web 服务下：`http://127.0.0.1:<DSH 端口>/workbench/api/...`。服务默认只监听本机；局域网访问用：

```bash
WB_TOKEN=口令 node app/server.js --host 0.0.0.0
```

之后 `/api/*` 和 `/files/*` 需要 `X-WB-Token`（或 `Authorization: Bearer`，或 `?token=`）。

---

## 创建卡片

### `POST /api/cards`

```bash
curl -s http://127.0.0.1:62680/api/cards \
  -H 'Content-Type: application/json' \
  -d '{"content":"周会改到周四下午，提前一天发议程","title":"周会安排","tags":["会议","安排"]}'
```

只有 `content` 必填。`files` 用来上传新附件：

```json
{
  "title": "白板截图",
  "content": "讨论后的最终版本",
  "tags": ["会议"],
  "files": [{ "name": "shot.png", "data": "data:image/png;base64,..." }]
}
```

返回 `{ "ok": true, "card": { "path": "10-卡片/周会安排.md", "id": "C-...", ... } }`。

卡片文件名取标题（非法字符替换为空格）；没有标题时取正文第一行；重名时加 ` 2`、` 3`。收件箱条目的文件名仍是 ID。

**升卡**：再传 `fromInbox`，卡片建好后会把这条收件箱条目移出收件箱（附件保留）。格式同 `/api/inbox/delete`：

```json
{ "content": "...", "fromInbox": { "path": "00-收件箱/C-20260101-1715-01.md" } }
```

返回里多 `inboxRemoved`（`true`/`false`）；移除失败时卡片仍然建好，原因在 `inboxError`。

### `POST /api/inbox`

同样 5 字段，写进 `00-收件箱/<ID>.md`，返回 `{ ok, entry }`。

### 旧接口

`POST /api/capture` 仍保留旧类型建卡（`kind: idea/concept/...`）用于兼容；新内容请用上面两个接口。

---

## 编辑 / 删除

### `POST /api/card/update`

```json
{
  "path": "10-卡片/旧标题.md",
  "title": "新标题",
  "content": "新内容",
  "tags": ["a"],
  "keep": ["旧附件.png"],
  "files": [{ "name": "新附件.png", "data": "data:image/png;base64,..." }]
}
```

`keep` 是保留的已有附件名；`files` 是新上传。改了标题时文件会跟着改名，以返回的 `card.path` 为准。旧格式卡片也可以更新，保存后会变成 5 字段。

### `POST /api/card/delete`

```json
{ "path": "10-卡片/周会安排.md" }
```

删除卡片，并清理它引用、且没有任何其他卡片/收件箱条目引用的 `95-附件/` 副本。返回 `attachments` 为被清理的文件名。不会删原始文件。

### `POST /api/inbox/update`

```json
{ "path": "00-收件箱/C-20260101-1715-01.md", "title": "", "content": "新内容", "tags": [], "keep": [], "files": [] }
```

原地改写，ID 和文件名不变，返回 `{ ok, entry }`。旧的按日期合并的条目传 `{ date, time, text }`（同 `/api/inbox/delete`），保存时会转成新格式条目（拿到新 ID）并删掉原行。

### `POST /api/inbox/delete`

- 新格式：`{ "path": "00-收件箱/C-....md" }`
- 旧格式：`{ "date": "2026-01-01", "time": "19:50", "text": "原文" }`

新格式只删条目文件；旧格式删当日行。收件箱删除不清理附件。

---

## 读取

| 接口 | 作用 |
|---|---|
| `GET /api/state` | 近 60 天收件箱、全部卡片（按更新时间降序）、统计 |
| `GET /api/cards?q=` | 卡片列表 |
| `GET /api/card?path=...` | 单张卡片的 5 字段和 Markdown |
| `GET /api/search?q=` | 搜索卡片和收件箱 |
| `GET /files/95-附件/<文件名>` | 读取附件 |
| `POST /api/reveal` | Finder 定位：`{"path":"..."}` |

卡片返回字段包括 `id`、`title`、`content`、`tags`、`attachments`、`updated`、`updatedAt`（毫秒时间戳）、`legacy`、`path`。旧卡 `legacy: true`，`id` 可能为空。

---

## 工作台设置

录入、收件箱、卡片三个模块的页头名称都可以在界面上点一下直接改；它们也走接口：

### `POST /api/settings`

```json
{ "title": "我的工作台", "inboxTitle": "待整理", "cardsTitle": "知识库" }
```

`title` 是录入页，`inboxTitle` 是收件箱，`cardsTitle` 是卡片；只传要改的字段，没传的保持不变。名称存在 vault 根目录的 `.workbench.json`，最多 30 个字符；传空字符串表示恢复默认。`GET /api/state` 的 `settings` 会带上当前值。

---

## 从模型里调用

DSH 内优先调用 `workbench_capture` 工具：

- `content` 必填
- `title`、`tags` 选填
- `target`：`inbox`（默认）或 `card`

外部程序用上面的 HTTP 接口。服务不可用时，按 5 字段文件格式直接写，不要使用旧模板。
