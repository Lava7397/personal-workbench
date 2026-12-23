'use strict';

/**
 * handler.js —— 工作台的 HTTP 处理器。
 * 同一份逻辑有两个入口：app/server.js（独立端口）和 DSH 插件（挂到 DSH 的 webServer）。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const vault = require('./vault');

const MAX_BODY = 80 * 1024 * 1024;
const ASSETS = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, code, message) {
  sendJson(res, code, { ok: false, error: message });
}

function authorized(req, url, token) {
  if (!token) return true;
  const header = req.headers['x-wb-token'] || '';
  const auth = req.headers.authorization || '';
  return header === token || auth === `Bearer ${token}` || url.searchParams.get('token') === token;
}

async function readBody(req, limit = MAX_BODY) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw httpError(413, '内容过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseMultipart(buffer, boundary) {
  const fields = {};
  const files = [];
  const delimiter = Buffer.from(`--${boundary}`);
  let pos = buffer.indexOf(delimiter);
  if (pos === -1) throw new Error('multipart 格式错误');
  while (pos !== -1) {
    const next = buffer.indexOf(delimiter, pos + delimiter.length);
    if (next === -1) break;
    let start = pos + delimiter.length;
    if (buffer.slice(start, start + 2).toString() === '\r\n') start += 2;
    const end = next - 2;
    const part = buffer.slice(start, end);
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const headerText = part.slice(0, headerEnd).toString('utf8');
      const content = part.slice(headerEnd + 4);
      const nameMatch = headerText.match(/name="([^"]*)"/);
      const fileMatch = headerText.match(/filename="([^"]*)"/);
      const typeMatch = headerText.match(/Content-Type:\s*([^\r\n]+)/i);
      if (nameMatch) {
        if (fileMatch && fileMatch[1]) {
          files.push({ field: nameMatch[1], name: path.basename(fileMatch[1]), mime: typeMatch ? typeMatch[1].trim() : '', buffer: content });
        } else {
          fields[nameMatch[1]] = content.toString('utf8');
        }
      }
    }
    pos = next;
  }
  return { fields, files };
}

async function payloadFrom(req) {
  const type = String(req.headers['content-type'] || '');
  const raw = await readBody(req);
  if (type.includes('application/json')) {
    let data;
    try { data = JSON.parse(raw.toString('utf8') || '{}'); } catch { throw new Error('JSON 解析失败'); }
    const files = (data.attachments || []).map((f) => ({ name: f.name, mime: f.mime, data: f.data }));
    return { fields: data, files };
  }
  if (type.includes('multipart/form-data')) {
    const match = type.match(/boundary=(?:"([^"]+)"|([^;]+))/);
    const boundary = match && (match[1] || match[2]);
    if (!boundary) throw new Error('multipart 缺少 boundary');
    const { fields, files } = parseMultipart(raw, boundary);
    return { fields, files: files.map((f) => ({ name: f.name, mime: f.mime, buffer: f.buffer })) };
  }
  return { fields: { text: raw.toString('utf8') }, files: [] };
}

function publicCard(card) {
  const { body, raw, meta, ...rest } = card;
  return rest;
}

/** 读 JSON 请求体；解析失败给出中文错误，而不是 SyntaxError 原文。 */
async function readJson(req, limit = MAX_BODY) {
  const raw = (await readBody(req, limit)).toString('utf8');
  try {
    const data = JSON.parse(raw || '{}');
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    throw httpError(400, 'JSON 解析失败');
  }
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function tagsFrom(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[,，\s]+/);
  return list.map((t) => String(t).trim()).filter(Boolean);
}

/** 保留的已有附件名：只接受字符串，拒绝绝对路径和 `..`。 */
function keepFrom(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((n) => typeof n === 'string' && n.trim())
    .map((n) => n.trim())
    .filter((n) => !path.isAbsolute(n) && !n.split(/[\\/]/).includes('..'));
}

function filesFrom(value) {
  return Array.isArray(value) ? value.filter((f) => f && typeof f === 'object') : [];
}

async function state() {
  const [cards, inbox, settings] = await Promise.all([
    vault.listCards(), vault.listInbox(60), vault.readSettings(),
  ]);
  const stats = await vault.stats({ cards, inbox });
  return {
    now: new Date().toISOString(),
    today: vault.dateStr(),
    cards: cards.map(publicCard),
    dates: inbox.dates,
    stats,
    settings,
  };
}

async function handleApi(req, res, url, pathname) {
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api') {
    return sendJson(res, 200, {
      name: '个人工作台 API',
      capture: 'POST /api/capture  {text, kind, title, category, tags, attachments:[{name,data}]}',
      upload: 'POST /api/capture (multipart/form-data: text, kind, title, files)',
      state: 'GET /api/state',
      cards: 'GET /api/cards?type=想法&status=种子&q=',
      card: 'GET /api/card?path=10-想法/xxx.md',
      search: 'GET /api/search?q=会议',
      inboxCreate: 'POST /api/inbox  {title, content, tags, files, keep}',
      inboxDelete: 'POST /api/inbox/delete  {path} 或 {date, time, text}',
      cardCreate: 'POST /api/cards  {title, content, tags, files, keep}',
      cardUpdate: 'POST /api/card/update  {path, title, content, tags, files, keep}',
      cardDelete: 'POST /api/card/delete  {path}',
      reveal: 'POST /api/reveal  {path}',
      settings: 'POST /api/settings  {title, inboxTitle, cardsTitle}',
    });
  }

  if (method === 'GET' && pathname === '/api/state') {
    return sendJson(res, 200, await state());
  }

  if (method === 'POST' && pathname === '/api/capture') {
    const { fields, files } = await payloadFrom(req);
    const tags = String(fields.tags || '').split(/[,，\s]+/).filter(Boolean);
    const result = await vault.capture({
      text: String(fields.text || ''),
      kind: fields.kind || 'inbox',
      title: String(fields.title || ''),
      category: fields.category ? String(fields.category) : undefined,
      tags,
      files,
    });
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (method === 'GET' && pathname === '/api/cards') {
    let cards = await vault.listCards();
    const type = url.searchParams.get('type');
    const status = url.searchParams.get('status');
    const q = (url.searchParams.get('q') || '').toLowerCase();
    if (type) cards = cards.filter((c) => c.type === type);
    if (status) cards = cards.filter((c) => c.status === status);
    if (q) cards = cards.filter((c) => c.title.toLowerCase().includes(q) || c.body.toLowerCase().includes(q));
    return sendJson(res, 200, { cards });
  }

  if (method === 'GET' && pathname === '/api/card') {
    const rel = url.searchParams.get('path');
    if (!rel) return sendError(res, 400, '缺少 path');
    const card = await vault.readCard(rel);
    return sendJson(res, 200, card);
  }

  if (method === 'GET' && pathname === '/api/search') {
    return sendJson(res, 200, await vault.search(url.searchParams.get('q') || ''));
  }

  if (method === 'POST' && (pathname === '/api/inbox' || pathname === '/api/inbox/update' || pathname === '/api/cards' || pathname === '/api/card/update')) {
    const body = await readJson(req, MAX_BODY);
    const payload = {
      title: String(body.title || ''),
      content: String(body.content || ''),
      tags: tagsFrom(body.tags),
    };
    // 先校验再落附件：内容为空或路径非法时，不留下没人引用的附件文件
    if (!payload.content.trim()) throw httpError(400, '内容不能为空');
    if (pathname === '/api/card/update') await vault.assertCardPath(String(body.path || ''));
    if (pathname === '/api/inbox/update') vault.assertInboxPath(body.path);
    const saved = await vault.saveAttachments(filesFrom(body.files));
    payload.attachments = [...new Set([...keepFrom(body.keep), ...saved.map((f) => f.name)])];
    if (pathname === '/api/inbox') {
      return sendJson(res, 200, { ok: true, entry: await vault.createSimpleInbox(payload) });
    }
    if (pathname === '/api/inbox/update') {
      const from = { path: body.path, date: String(body.date || ''), time: String(body.time || ''), text: String(body.text || '') };
      return sendJson(res, 200, { ok: true, entry: await vault.updateInboxEntry(from, payload) });
    }
    if (pathname === '/api/cards') {
      const card = await vault.createSimpleCard(payload);
      // 升卡：卡片建好后，把来源的收件箱条目移出收件箱（附件保留，卡片仍引用它们）
      const from = body.fromInbox && typeof body.fromInbox === 'object' ? body.fromInbox : null;
      if (!from) return sendJson(res, 200, { ok: true, card });
      try {
        await vault.deleteInboxEntry({
          path: from.path ? String(from.path) : undefined,
          date: String(from.date || ''),
          time: String(from.time || ''),
          text: String(from.text || ''),
        });
        return sendJson(res, 200, { ok: true, card, inboxRemoved: true });
      } catch (err) {
        // 卡片已经建好，不能因为收件箱那边失败就报错让用户重试（会建出重复卡片）
        return sendJson(res, 200, { ok: true, card, inboxRemoved: false, inboxError: err.message });
      }
    }
    return sendJson(res, 200, { ok: true, card: await vault.updateSimpleCard(String(body.path || ''), payload) });
  }

  if (method === 'POST' && pathname === '/api/card/delete') {
    const body = await readJson(req, 1024 * 1024);
    const result = await vault.deleteCard(String(body.path || ''));
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (method === 'POST' && pathname === '/api/inbox/delete') {
    const body = await readJson(req, 2 * 1024 * 1024);
    const result = await vault.deleteInboxEntry({
      path: body.path ? String(body.path) : undefined,
      date: String(body.date || ''),
      time: String(body.time || ''),
      text: String(body.text || body.content || ''),
    });
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (method === 'POST' && pathname === '/api/settings') {
    const body = await readJson(req, 1024 * 1024);
    // 只传了哪个名称就改哪个，改卡片页名称不能把录入页名称清空
    const patch = {};
    for (const key of ['title', 'inboxTitle', 'cardsTitle']) if (key in body) patch[key] = String(body[key] ?? '');
    const settings = await vault.writeSettings(patch);
    return sendJson(res, 200, { ok: true, settings });
  }

  if (method === 'POST' && pathname === '/api/reveal') {
    const { path: rel } = await readJson(req, 1024 * 1024);
    const full = vault.resolveInside(String(rel || ''));
    if (!full || !fs.existsSync(full)) return sendError(res, 404, '文件不存在');
    execFile('open', ['-R', full], () => {});
    return sendJson(res, 200, { ok: true });
  }

  return sendError(res, 404, '接口不存在');
}

async function serveStatic(res, pathname, publicDir) {
  const asset = ASSETS[pathname];
  if (!asset) return false;
  try {
    const data = await fsp.readFile(path.join(publicDir, asset[0]));
    res.writeHead(200, { 'Content-Type': asset[1], 'Cache-Control': 'no-store' });
    res.end(data);
    return true;
  } catch {
    return false;
  }
}

async function serveFile(res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname.replace(/^\/files\//, '')); } catch { return sendError(res, 400, '路径编码错误'); }
  const full = vault.resolveInside(rel);
  const attachRoot = vault.attachDir();
  if (!full || !full.startsWith(attachRoot + path.sep)) return sendError(res, 403, '不可访问');
  let stat;
  try { stat = await fsp.stat(full); } catch { return sendError(res, 404, '文件不存在'); }
  if (!stat.isFile()) return sendError(res, 404, '不是文件');
  const name = path.basename(full);
  const ext = path.extname(name).toLowerCase();
  const risky = ext === '.html' || ext === '.htm' || ext === '.svg';
  const mime = vault.mimeFor(name);
  const headers = {
    // 文本类附件带上 charset，否则中文 CSV / Markdown 在浏览器里会乱码
    'Content-Type': /^text\/|\/json$/.test(mime) ? `${mime}; charset=utf-8` : mime,
    'Content-Length': stat.size,
    'Cache-Control': 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `${ext === '.html' || ext === '.htm' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name)}`,
  };
  if (risky) headers['Content-Security-Policy'] = 'sandbox';
  // 不监听 error 的读流一旦出错（文件在 stat 之后被删/改名）会抛出未捕获异常，直接把整个进程带走
  const stream = fs.createReadStream(full);
  stream.on('open', () => {
    res.writeHead(200, headers);
    stream.pipe(res);
  });
  stream.on('error', (err) => {
    if (!res.headersSent) sendError(res, err.code === 'ENOENT' ? 404 : 500, '读取文件失败');
    else res.destroy(err);
  });
  res.on('close', () => stream.destroy());
}

/**
 * Build a request handler over one vault.
 * @param {{root?: string, prefix?: string, publicDir?: string, token?: string}} options
 *   root: vault directory; prefix: mount path such as `/workbench`; token: optional access token.
 */
function createHandler({ root, prefix = '', publicDir = path.join(__dirname, 'public'), token = process.env.WB_TOKEN || '' } = {}) {
  if (root) vault.configure(root);
  const base = prefix && prefix !== '/' ? String(prefix).replace(/\/+$/, '') : '';
  const publicRoot = publicDir;

  return async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    const originalPath = url.pathname;
    let pathname = originalPath;

    if (base) {
      if (originalPath === base) {
        res.writeHead(302, { Location: `${base}/${url.search}` });
        res.end();
        return;
      }
      if (!originalPath.startsWith(`${base}/`)) return sendError(res, 404, '页面不存在');
      pathname = originalPath.slice(base.length) || '/';
    }

    try {
      if (token && (pathname.startsWith('/api') || pathname.startsWith('/files/')) && !authorized(req, url, token)) {
        return sendError(res, 401, '需要访问令牌');
      }
      if (pathname.startsWith('/api')) return await handleApi(req, res, url, pathname);
      if (pathname.startsWith('/files/')) return await serveFile(res, pathname);
      if (await serveStatic(res, pathname, publicRoot)) return;
      return sendError(res, 404, '页面不存在');
    } catch (err) {
      console.error('[wb]', req.method, originalPath, err);
      if (res.headersSent) { res.end(); return; }
      // ENOENT 的原始信息里带本机绝对路径，不回给前端
      if (err && err.code === 'ENOENT') sendError(res, 404, '文件不存在');
      else sendError(res, err && err.status ? err.status : 400, (err && err.message) || '请求失败');
    }
  };
}

module.exports = { createHandler };
