'use strict';

/**
 * vault.js —— 工作台的数据层。
 * 只做一件事：把 Markdown 文件读写，包成 GUI / API 能用的结构。
 * 不引入数据库，不改变原有目录约定。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const cards = require('./cards');

let ROOT = path.resolve(process.env.WB_ROOT || path.join(__dirname, '..'));
let INBOX = path.join(ROOT, '00-收件箱');
let ATTACH = path.join(ROOT, '95-附件');
let TEMPLATES = path.join(ROOT, '90-模板');

/** Point this process at one vault. Used by the CLI and the DSH plugin. */
function configure(root) {
  ROOT = path.resolve(root);
  INBOX = path.join(ROOT, '00-收件箱');
  ATTACH = path.join(ROOT, '95-附件');
  TEMPLATES = path.join(ROOT, '90-模板');
  cards.configure(ROOT);
}

function rootDir() { return ROOT; }
function attachDir() { return ATTACH; }

const CARD_DIRS = ['10-想法', '20-知识', '30-方案', '40-复盘', '50-流程'];
const KNOWLEDGE_DIRS = ['概念', '方法', '工具', '参考'];

const KINDS = {
  idea: { type: '想法', dir: '10-想法', template: '想法卡.md', dated: true, section: '一句话', quote: true },
  concept: { type: '知识', dir: '20-知识', template: '知识卡.md', dated: false, section: '定义' },
  strategy: { type: '方案', dir: '30-方案', template: '方案卡.md', dated: false, section: '一句话假设' },
  review: { type: '复盘', dir: '40-复盘', template: '复盘卡.md', dated: true, section: '当时的判断' },
  process: { type: '流程', dir: '50-流程', template: '流程卡.md', dated: false, section: '适用场景' },
};

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf', '.csv': 'text/csv', '.txt': 'text/plain',
  '.md': 'text/markdown', '.json': 'application/json', '.html': 'text/html',
  '.zip': 'application/zip', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

const ILLEGAL = /[\\/:*?"<>|\x00-\x1f]/g;

function pad(n) { return String(n).padStart(2, '0'); }
function dateStr(d = new Date()) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function timeStr(d = new Date()) { return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function stampStr(d = new Date()) { return `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`; }

function safeName(title) {
  const name = String(title || '')
    .replace(ILLEGAL, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '');
  return name.slice(0, 80) || '未命名';
}

function isImage(name) { return /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(name); }
function isTextLike(name) { return /\.(md|txt|csv|json)$/i.test(name); }
function mimeFor(name) { return MIME[path.extname(name).toLowerCase()] || 'application/octet-stream'; }

function attachmentUrl(name) {
  return '/files/' + encodeURIComponent(`95-附件/${name}`);
}

/* ---------- front matter ---------- */

function parseMatter(text) {
  if (!text.startsWith('---')) return { meta: {}, body: text };
  const end = text.indexOf('\n---', 3);
  if (end === -1) return { meta: {}, body: text };
  const meta = {};
  for (const line of text.slice(3, end).split('\n')) {
    if (!line.trim() || line.startsWith(' ') || line.startsWith('\t') || line.startsWith('#') || !line.includes(':')) continue;
    const i = line.indexOf(':');
    meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: text.slice(end + 4).replace(/^\s*\n/, '') };
}

function parseList(value) {
  if (!value) return [];
  return value.replace(/^\[|\]$/g, '').split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}

function readableTitle(body, fallback) {
  for (const line of body.split('\n')) {
    const m = line.match(/^#\s+(.+?)\s*$/);
    if (m) return m[1];
  }
  return fallback.replace(/\.md$/, '');
}

function excerptOf(body, title = '') {
  const lines = body.split('\n');
  const all = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith('---') || t.startsWith('|') || /^\|?[-:| ]+\|?$/.test(t)) continue;
    if (/^（.*）$/.test(t)) continue;
    const plain = t.replace(/^[-*>]\s*/, '').replace(/!?\[\[([^\]]+)\]\]/g, (_, n) => `[${n}]`).trim();
    if (!plain) continue;
    if (/^(数据|时间窗|判定标准|标签|参数)\s*[:：]/.test(plain) || /________/.test(plain)) continue;
    all.push(plain);
  }
  const useful = all.filter((line) => !title || (line !== title && !line.startsWith(title.slice(0, 24))));
  if (!useful.length) return '（仅一句话，待展开）';
  return useful.slice(0, 2).join(' ').slice(0, 200);
}

function cardFromText(rel, text, mtime) {
  const { meta, body } = parseMatter(text);
  const title = readableTitle(body, path.basename(rel));
  const content = body.replace(/^\s*#\s+[^\n]*\n?/, '').trim();
  const names = parseList(meta.attachments);
  for (const name of attachmentsIn(body)) if (!names.includes(name)) names.push(name);
  return {
    path: rel,
    dir: rel.split('/')[0],
    id: meta.id || '',
    title,
    content,
    type: meta.type || '旧卡',
    status: meta.status || '',
    confidence: meta.confidence || '',
    created: meta.created || '',
    updated: meta.updated || '',
    updatedAt: cards.updatedAtOf(meta.updated, mtime),
    tags: parseList(meta.tags),
    related: parseList(meta.related),
    attachments: cards.attachmentsOf(names),
    excerpt: excerptOf(content, title),
    body: content,
    legacy: true,
    meta,
  };
}

async function listCards() {
  const files = [];
  async function walk(dir) {
    let items;
    try { items = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    await Promise.all(items.map(async (item) => {
      if (item.name.startsWith('.')) return;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) return walk(full);
      if (item.name.endsWith('.md')) files.push(full);
    }));
  }
  const [simple] = await Promise.all([
    cards.list(),
    Promise.all(CARD_DIRS.map((dir) => walk(path.join(ROOT, dir)))),
  ]);
  const legacy = await cards.mapLimit(files, 16, async (full) => {
    const rel = path.relative(ROOT, full).split(path.sep).join('/');
    const text = await fsp.readFile(full, 'utf8').catch(() => '');
    if (!text) return null;
    const { meta } = parseMatter(text);
    if (!meta.type && !meta.id) return null;
    const stat = await fsp.stat(full).catch(() => null);
    const mtime = stat ? stat.mtime : new Date();
    if (meta.type) return cardFromText(rel, text, mtime);
    return cards.cardFromText(rel, text, mtime);
  });
  const all = [...simple, ...legacy.filter(Boolean)];
  // 新卡和旧卡放在一起，按更新时间降序（最新的在前）
  all.sort(cards.byUpdatedDesc);
  return all;
}

async function readCard(rel) {
  const norm = cards.normalizeRel(rel);
  // 只读卡片目录里的 .md；其它文件（设置、代码、.git）不通过这个接口暴露
  if (!norm || !norm.endsWith('.md') || !cards.isCardPath(norm)) throw new Error('路径不合法');
  if (norm.startsWith(`${cards.CARD_DIR}/`)) return cards.read(norm);
  const text = await fsp.readFile(resolveInside(norm), 'utf8');
  const { meta } = parseMatter(text);
  if (!meta.type && meta.id) return cards.read(norm);
  const stat = await fsp.stat(resolveInside(norm)).catch(() => null);
  const card = cardFromText(norm, text, stat ? stat.mtime : undefined);
  card.raw = text;
  return card;
}

/** 路径必须是已存在的卡片 .md，否则抛错。 */
async function assertCardPath(rel) {
  await cards.cardFile(rel);
}

async function updateSimpleCard(rel, patch) {
  return cards.update(rel, patch);
}

async function deleteCard(rel) {
  return cards.remove(rel);
}

async function createSimpleCard(payload) {
  return cards.create(payload);
}

async function createSimpleInbox(payload) {
  return cards.createInbox(payload);
}

/* ---------- 收件箱 ---------- */

/* 旧收件箱里一条记录的续行：至少两个空格缩进。appendInbox 会把正文里的空行写成 "  "，
   所以只含空白的缩进行也算续行（否则多段落记录读出来被截断，删除时也匹配不上）。 */
function isContinuation(line) {
  return /^\s{2,}/.test(line);
}

function parseEntries(text, date) {
  const entries = [];
  let current = null;
  for (const line of text.split('\n')) {
    const head = line.match(/^- (\d{2}):(\d{2})\s?(.*)$/);
    if (head) {
      current = {
        date,
        time: `${head[1]}:${head[2]}`,
        title: '',
        content: head[3],
        tags: [],
        attachments: [],
        legacy: true,
      };
      entries.push(current);
      continue;
    }
    if (current && isContinuation(line)) {
      current.content += '\n' + line.trim();
    } else {
      current = null;   // 非缩进行结束当前记录，后面的缩进行不再拼进来
    }
  }
  for (const e of entries) e.content = e.content.replace(/\s+$/, '');
  for (const e of entries) e.attachments = attachmentsIn(e.content);
  return entries;
}

function isFileLike(name) {
  return /\.(png|jpe?g|gif|webp|avif|svg|pdf|csv|txt|md|json|xlsx?|docx?|zip|mp4|mov)$/i.test(name);
}

function attachmentsIn(text) {
  const names = [];
  const re = /!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
  let m;
  while ((m = re.exec(text))) {
    const name = m[1].trim();
    if (!name || /^(https?:)?\/\//.test(name)) continue;
    if (!isFileLike(name) && !fs.existsSync(path.join(ATTACH, name))) continue;
    names.push({ name, url: attachmentUrl(name), image: isImage(name), exists: fs.existsSync(path.join(ATTACH, name)) });
  }
  return names;
}

async function listInbox(limitDays = 60) {
  const byDate = new Map();
  let files = [];
  try { files = (await fsp.readdir(INBOX)).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().reverse(); } catch { /* none */ }
  const [texts, simpleEntries] = await Promise.all([
    cards.mapLimit(files, 16, (file) => fsp.readFile(path.join(INBOX, file), 'utf8').catch(() => '')),
    cards.listInbox(),
  ]);
  files.forEach((file, i) => {
    const date = file.replace(/\.md$/, '');
    const entries = parseEntries(texts[i], date).reverse();
    if (!entries.length) return;
    const group = byDate.get(date) || { date, path: `00-收件箱/${file}`, entries: [] };
    group.entries.push(...entries);
    byDate.set(date, group);
  });
  for (const entry of simpleEntries) {
    const group = byDate.get(entry.date) || { date: entry.date, path: entry.path, entries: [] };
    group.entries.push(entry);
    byDate.set(entry.date, group);
  }
  const dates = [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
  for (const group of dates) {
    group.entries.sort((a, b) => String(b.time).localeCompare(String(a.time)));
  }
  const count = dates.reduce((sum, group) => sum + group.entries.length, 0);
  return { dates: dates.slice(0, limitDays), count };
}

/* 编辑收件箱条目。新格式原地改写；旧的按日期合并的条目先转成新格式条目，再删掉原来那行。 */
async function updateInboxEntry(from, payload) {
  const p = String(from.path || '');
  if (p.startsWith('00-收件箱/') && !/^00-收件箱\/\d{4}-\d{2}-\d{2}\.md$/.test(p)) {
    return cards.updateInbox(p, payload);
  }
  const entry = await cards.createInbox(payload);
  await deleteInboxEntry({ date: from.date, time: from.time, text: from.text });
  return entry;
}

function assertInboxPath(p) {
  p = String(p || '');
  if (p.startsWith('00-收件箱/') && !/^00-收件箱\/\d{4}-\d{2}-\d{2}\.md$/.test(p)) cards.inboxFile(p);
}

async function deleteInboxEntry({ path: entryPath, date, time, text }) {
  if (entryPath && entryPath.startsWith('00-收件箱/') && !/^00-收件箱\/\d{4}-\d{2}-\d{2}\.md$/.test(entryPath)) {
    return cards.deleteInbox(entryPath);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw new Error('日期不合法');
  if (!/^\d{2}:\d{2}$/.test(String(time || ''))) throw new Error('时间不合法');
  const rel = `00-收件箱/${date}.md`;
  const full = resolveInside(rel);
  if (!full || !fs.existsSync(full)) throw new Error('收件箱文件不存在');

  const content = await fsp.readFile(full, 'utf8');
  const lines = content.split('\n');
  const prefix = `- ${time}`;
  let start = -1;
  let end = -1;

  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith(prefix)) continue;
    if (lines[i].length > prefix.length && !/\s/.test(lines[i][prefix.length])) continue;
    let body = lines[i].replace(new RegExp(`^- ${time}\\s?`), '');
    let j = i + 1;
    while (j < lines.length && isContinuation(lines[j])) {
      body += '\n' + lines[j].trim();
      j++;
    }
    body = body.replace(/\s+$/, '');
    if (body === text || body.trim() === String(text || '').trim()) {
      start = i;
      end = j;
      break;
    }
  }

  if (start === -1) throw new Error('没有找到这条记录');
  const next = [...lines.slice(0, start), ...lines.slice(end)];
  await fsp.writeFile(full, next.join('\n'), 'utf8');
  return { date, time, path: rel, removed: true };
}

async function appendInbox(text, attachmentNames = []) {
  const now = new Date();
  const date = dateStr(now);
  await fsp.mkdir(INBOX, { recursive: true });
  const file = path.join(INBOX, `${date}.md`);
  const rel = `00-收件箱/${date}.md`;
  if (!fs.existsSync(file)) await fsp.writeFile(file, `# ${date}\n\n`, 'utf8');
  const links = attachmentNames.map((n) => (isImage(n) ? `![[${n}]]` : `[[${n}]]`)).join(' ');
  const line = `${String(text || '').trim()}${links ? (text ? ' ' : '') + links : ''}`;
  const body = line.split('\n').join('\n  ');
  await fsp.appendFile(file, `- ${timeStr(now)} ${body}\n`, 'utf8');
  return {
    date,
    time: timeStr(now),
    path: rel,
    entry: { date, time: timeStr(now), text: line, attachments: attachmentsIn(line) },
  };
}

/* ---------- 附件 ---------- */

function bufferFromDataUrl(data) {
  if (!data) return Buffer.alloc(0);
  const m = String(data).match(/^data:([^;]+)?(;base64)?,(.*)$/s);
  if (m) return m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
  return Buffer.from(String(data), 'base64');
}

async function saveAttachments(files = []) {
  if (!files.length) return [];
  await fsp.mkdir(ATTACH, { recursive: true });
  const now = new Date();
  const saved = [];
  for (const file of files) {
    const original = safeName(file.name || 'file').replace(/\.[^.]+$/, '') || 'file';
    const ext = (path.extname(file.name || '') || '').toLowerCase().slice(0, 12);
    const buf = file.buffer || bufferFromDataUrl(file.data);
    if (!buf.length) continue;
    let base = `${dateStr(now)}-${stampStr(now)}-${original}`;
    let name = `${base}${ext}`;
    let n = 2;
    while (fs.existsSync(path.join(ATTACH, name))) name = `${base}-${n++}${ext}`;
    await fsp.writeFile(path.join(ATTACH, name), buf);
    saved.push({ name, original: file.name || name, size: buf.length, image: isImage(name), mime: mimeFor(name), url: attachmentUrl(name) });
  }
  return saved;
}

/* ---------- 建卡 ---------- */

async function createCard({ kind, title, text = '', tags = [], category, attachmentNames = [] }) {
  const cfg = KINDS[kind];
  if (!cfg) throw new Error('未知卡片类型');
  let base = path.join(ROOT, cfg.dir);
  if (kind === 'concept') {
    const cat = KNOWLEDGE_DIRS.includes(category) ? category : (category ? null : '概念');
    if (!cat) throw new Error('知识分类不存在');
    base = path.join(base, cat);
  }
  await fsp.mkdir(base, { recursive: true });

  const cleanTitle = title && title.trim() ? title.trim() : deriveTitle(text);
  const now = new Date();
  const date = dateStr(now);
  const displayTitle = safeName(cleanTitle);
  const stem = cfg.dated ? `${date} ${displayTitle}` : displayTitle;
  let file = path.join(base, `${stem}.md`);
  let n = 2;
  while (fs.existsSync(file)) file = path.join(base, `${stem} ${n++}.md`);

  let body = '';
  try {
    body = await fsp.readFile(path.join(TEMPLATES, cfg.template), 'utf8');
  } catch {
    body = `---\ntype: ${cfg.type}\nstatus: 草稿\ncreated: {{date}}\nupdated: {{date}}\ntags: []\nrelated: []\n---\n\n# {{title}}\n`;
  }
  body = body.replace(/\{\{title\}\}/g, cleanTitle).replace(/\{\{date\}\}/g, date).replace(/\{\{time\}\}/g, timeStr(now));

  const matterEnd = body.indexOf('\n---', 3);
  const head = body.slice(0, matterEnd);
  let rest = body.slice(matterEnd + 4);

  if (text.trim()) rest = insertSection(rest, cfg.section, text.trim(), cfg.quote);
  if (attachmentNames.length) {
    const links = attachmentNames.map((name) => (isImage(name) ? `![[${name}]]` : `[[${name}]]`)).join('\n');
    rest = appendSection(rest, '附件', `- ${links.split('\n').join('\n- ')}`);
  }

  let full = head + '\n---' + rest;
  full = full.replace(/^updated:.*$/m, `updated: ${date}`);
  if (tags.length) {
    const list = tags.map((t) => String(t).replace(/[,\[\]\n]/g, '').trim()).filter(Boolean);
    full = full.replace(/^tags:.*$/m, `tags: [${list.join(', ')}]`);
  }
  await fsp.writeFile(file, full, 'utf8');
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  return { path: rel, title: cleanTitle, kind, type: cfg.type };
}

function deriveTitle(text) {
  const clean = String(text || '')
    .replace(/!?\[\[[^\]]+\]\]/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#>*`_~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const firstSentence = clean.split(/(?<=[。！？!?；;])/)[0] || clean;
  const title = firstSentence.trim().replace(/[。！？!?；;，,、\s]+$/, '');
  return title.slice(0, 44) || '未命名';
}

function insertSection(md, section, text, quote = false) {
  const lines = md.split('\n');
  const idx = lines.findIndex((l) => l.trim() === `## ${section}`);
  const content = quote ? `> ${text.replace(/\n/g, '\n> ')}` : text;
  if (idx === -1) return md.trimEnd() + `\n\n## ${section}\n\n${content}\n`;
  let end = lines.length;
  for (let i = idx + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) { end = i; break; }
  }
  const original = lines.slice(idx + 1, end);
  let sectionBody;
  if (quote) {
    sectionBody = ['', content, ''];
  } else {
    const kept = original.filter((l) => l.trim() && !/^（.*）$/.test(l.trim()));
    sectionBody = ['', content];
    if (kept.length) sectionBody.push('', ...kept);
    sectionBody.push('');
  }
  return [...lines.slice(0, idx + 1), ...sectionBody, ...lines.slice(end)].join('\n');
}

function appendSection(md, section, content) {
  const trimmed = md.trimEnd();
  if (trimmed.includes(`\n## ${section}`)) {
    return trimmed + '\n' + content + '\n';
  }
  return trimmed + `\n\n## ${section}\n\n${content}\n`;
}

/* ---------- 外部入口 ---------- */

async function capture({ text = '', kind = 'inbox', title = '', tags = [], category, files = [] }) {
  const saved = await saveAttachments(files);
  const names = saved.map((f) => f.name);
  if (kind === 'inbox') {
    if (!text.trim() && !names.length) throw new Error('没有内容可以收录');
    const result = await appendInbox(text, names);
    return { ...result, kind: 'inbox', attachments: saved };
  }
  if (!text.trim() && !names.length) throw new Error('没有内容可以收录');
  const result = await createCard({ kind, title, text, tags, category, attachmentNames: names });
  return { ...result, attachments: saved };
}

async function search(q) {
  const query = String(q || '').trim().toLowerCase();
  if (!query) return { cards: [], entries: [] };
  const [allCards, { dates }] = await Promise.all([listCards(), listInbox(180)]);
  const cards = allCards.filter((c) =>
    String(c.title || '').toLowerCase().includes(query) ||
    String(c.content || c.body || '').toLowerCase().includes(query) ||
    c.tags.some((t) => t.toLowerCase().includes(query))
  ).slice(0, 40);
  const entries = [];
  for (const d of dates) {
    for (const e of d.entries) {
      const hit = String(e.content || '').toLowerCase().includes(query) ||
        String(e.title || '').toLowerCase().includes(query) ||
        (e.tags || []).some((t) => String(t).toLowerCase().includes(query));
      if (hit) entries.push({ ...e, path: e.path || d.path });
      if (entries.length >= 40) break;
    }
    if (entries.length >= 40) break;
  }
  return { cards, entries };
}

/** 统计。传入已经读好的 cards / inbox 时不再重复扫盘（/api/state 一次请求原来要读两遍）。 */
async function stats(preloaded = {}) {
  const [cards, { dates, count }] = await Promise.all([
    preloaded.cards || listCards(),
    preloaded.inbox || listInbox(60),
  ]);
  const today = dateStr();
  const todays = dates.find((d) => d.date === today);
  const last = dates[0]?.entries[0];
  return {
    cards: cards.length,
    inbox: count,
    today: todays ? todays.entries.length : 0,
    todayDate: today,
    lastCapture: last ? last.time : '',
    kinds: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, cards.filter((c) => c.type === v.type).length])),
  };
}

function resolveInside(rel) {
  const full = path.resolve(ROOT, rel);
  if (full !== ROOT && !full.startsWith(ROOT + path.sep)) return null;
  return full;
}

/* ---------------- 工作台自身的设置 ---------------- */

const SETTINGS_FILE = '.workbench.json';

/* 三个模块的页头名称：录入（title）、收件箱（inboxTitle）、卡片（cardsTitle）。空字符串表示用默认名称。 */
const SETTING_KEYS = ['title', 'inboxTitle', 'cardsTitle'];

async function readSettings() {
  let data = {};
  try { data = JSON.parse(await fsp.readFile(path.join(ROOT, SETTINGS_FILE), 'utf8')) || {}; } catch { /* 没有设置文件 */ }
  const out = {};
  for (const key of SETTING_KEYS) out[key] = typeof data[key] === 'string' ? data[key] : '';
  return out;
}

/** 只改 patch 里出现的字段，其余保持原值。 */
async function writeSettings(patch = {}) {
  const next = await readSettings();
  for (const key of SETTING_KEYS) {
    if (typeof patch[key] === 'string') next[key] = patch[key].replace(/\s+/g, ' ').trim().slice(0, 30);
  }
  await fsp.writeFile(path.join(ROOT, SETTINGS_FILE), `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

module.exports = {
  configure, rootDir, attachDir, KINDS, KNOWLEDGE_DIRS, MIME,
  dateStr, timeStr, mimeFor, attachmentUrl, isImage, isTextLike,
  isFileLike, parseMatter, listCards, readCard, listInbox, appendInbox, saveAttachments,
  deleteInboxEntry, updateInboxEntry, assertInboxPath, createCard, capture, search, stats, resolveInside, attachmentsIn, deriveTitle,
  createSimpleCard, createSimpleInbox, updateSimpleCard, deleteCard, assertCardPath,
  readSettings, writeSettings,
};
