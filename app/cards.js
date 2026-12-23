'use strict';

/**
 * cards.js —— 简化后的 5 字段卡片 / 收件箱条目。
 * 字段：id、title、content、tags、attachments；只有 content 必填。
 * 新卡片在 10-卡片/，新收件箱条目在 00-收件箱/<id>.md。
 * 旧的结构由 vault.js 兼容读取。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const CARD_DIR = '10-卡片';
const CARD_DIRS = ['10-卡片', '10-想法', '20-知识', '30-方案', '40-复盘', '50-流程'];
const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf', '.csv': 'text/csv', '.txt': 'text/plain',
  '.md': 'text/markdown', '.json': 'application/json',
};

let ROOT = path.resolve(process.env.WB_ROOT || path.join(__dirname, '..'));
let INBOX = path.join(ROOT, '00-收件箱');
let ATTACH = path.join(ROOT, '95-附件');

function configure(root) {
  ROOT = path.resolve(root);
  INBOX = path.join(ROOT, '00-收件箱');
  ATTACH = path.join(ROOT, '95-附件');
}

function pad(n) { return String(n).padStart(2, '0'); }
function dateStr(d = new Date()) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function timeStr(d = new Date()) { return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
/** 本地时间的 ISO 字符串，带时区：2026-01-01T17:17:49+08:00 */
function isoLocal(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${dateStr(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** 解析 updated 字段：完整时间按 ISO 解析，只有日期的按本地零点；解析不了返回 NaN。 */
function parseTime(value) {
  const s = String(value || '').trim();
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime();
  return s ? Date.parse(s) : NaN;
}

/**
 * 卡片的更新时间（毫秒）。优先用 front matter 的 updated；
 * 旧卡只写了日期、且文件就是那天改的，用文件修改时间补上时分；没有 updated 时用文件修改时间。
 */
function updatedAtOf(value, mtime) {
  const t = parseTime(value);
  const m = mtime instanceof Date ? mtime.getTime() : NaN;
  if (Number.isNaN(t)) return Number.isNaN(m) ? 0 : m;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value).trim()) && !Number.isNaN(m) && dateStr(mtime) === String(value).trim()) return m;
  return t;
}

/** 卡片排序：更新时间降序，最新的在前；同一时间按 ID 降序。 */
function byUpdatedDesc(a, b) {
  return (b.updatedAt || 0) - (a.updatedAt || 0)
    || String(b.id || '').localeCompare(String(a.id || ''))
    || String(a.title || '').localeCompare(String(b.title || ''), 'zh');
}

function isImage(name) { return /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(name); }
function isFileLike(name) { return /\.[a-z0-9]{1,8}$/i.test(name); }
function attachmentUrl(name) { return '/files/' + encodeURIComponent(`95-附件/${name}`); }

function parseMatter(text) {
  if (!text.startsWith('---')) return { meta: {}, body: text };
  const end = text.indexOf('\n---', 3);
  if (end === -1) return { meta: {}, body: text };
  const meta = {};
  for (const line of text.slice(3, end).split('\n')) {
    if (!line.trim() || line.startsWith(' ') || line.startsWith('\t') || !line.includes(':')) continue;
    const i = line.indexOf(':');
    meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: text.slice(end + 4).replace(/^\s*\n/, '') };
}

function parseList(value) {
  if (!value) return [];
  // simpleText 写出的是合法 JSON 数组；先按 JSON 读，引号、反斜杠才能原样往返
  if (/^\[.*\]$/.test(value)) {
    try {
      const list = JSON.parse(value);
      if (Array.isArray(list)) return list.map((s) => String(s).trim()).filter(Boolean);
    } catch { /* 手写的 [a, b] 走下面的宽松解析 */ }
  }
  return value.replace(/^\[|\]$/g, '').split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}

/** 并发上限的 map，避免几百个文件时一次性打开过多句柄。 */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** 附件名只能是 95-附件/ 下的单个文件名，不能带目录或 `..`。 */
function isSafeAttachmentName(name) {
  const s = String(name || '');
  return Boolean(s) && s !== '.' && s !== '..' && !/[\\/\x00]/.test(s);
}

function scalar(value) {
  const s = String(value == null ? '' : value).trim();
  if (s.startsWith('"')) {
    try { return JSON.parse(s); } catch { /* fall through */ }
  }
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1);
  return s;
}

function titleFromContent(content, fallback) {
  for (const line of String(content).split('\n')) {
    const text = line.replace(/^#+\s*/, '').trim();
    if (text) return text.slice(0, 80);
  }
  return fallback || '未命名';
}

function excerptOf(content, title = '') {
  const text = String(content || '')
    .replace(/!?\[\[[^\]]+\]\]/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = text.slice(0, 200);
  return cut || (title ? `（${title}）` : '（空白）');
}

function attachmentsOf(names = []) {
  const seen = new Set();
  const out = [];
  for (const raw of names) {
    const name = scalar(raw);
    if (!name || seen.has(name) || !isFileLike(name)) continue;
    seen.add(name);
    out.push({ name, url: attachmentUrl(name), image: isImage(name), exists: fs.existsSync(path.join(ATTACH, name)) });
  }
  return out;
}

function attachmentsIn(text) {
  const names = [];
  const re = /!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
  let m;
  while ((m = re.exec(String(text)))) {
    const name = m[1].trim();
    if (name && isFileLike(name)) names.push(name);
  }
  return names;
}

function parseId(id) {
  const m = /^C-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})-(\d{2,})$/.exec(String(id || ''));
  if (!m) return null;
  return { date: `${m[1]}-${m[2]}-${m[3]}`, time: `${m[4]}:${m[5]}` };
}

async function nextId() {
  const now = new Date();
  const base = `C-${dateStr(now).replace(/-/g, '')}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  let max = 0;
  const bump = (id) => {
    if (!id.startsWith(`${base}-`)) return;
    const n = Number(id.slice(base.length + 1));
    if (Number.isInteger(n) && n > max) max = n;
  };
  await Promise.all([...CARD_DIRS.map((name) => path.join(ROOT, name)), INBOX].map(async (dir) => {
    let files = [];
    try { files = await fsp.readdir(dir); } catch { return; }
    const others = [];
    for (const file of files) {
      if (!file.endsWith('.md')) continue;
      if (file.startsWith(`${base}-`)) bump(file.slice(0, -3));
      else others.push(file);
    }
    // 文件名不是本分钟 ID 的，才需要读 front matter 里的 id（手写/改名的卡）
    await mapLimit(others, 16, async (file) => {
      const text = await fsp.readFile(path.join(dir, file), 'utf8').catch(() => '');
      if (text.includes(base)) bump(scalar(parseMatter(text).meta.id));
    });
  }));
  return `${base}-${pad(max + 1)}`;
}

/* 同一进程里的建卡/建条目串行执行：否则并发请求会拿到同一个 ID，后写的覆盖先写的。 */
let idLock = Promise.resolve();
function withIdLock(fn) {
  const run = idLock.then(fn, fn);
  idLock = run.catch(() => {});
  return run;
}

/* ---------- 卡片文件名 = 标题 ---------- */

/* 文件名里不能出现的字符：系统非法字符，以及 Obsidian 双链里有特殊含义的 # ^ [ ] */
const STEM_ILLEGAL = /[\\/:*?"<>|#^\[\]\x00-\x1f]/g;
const STEM_MAX_BYTES = 180;   // 文件名上限 255 字节；中文 3 字节一个，留出 " 99.md" 的余量

/** 由标题得到文件名（不含 .md）；标题清洗后为空时用 ID。 */
function fileStem(title, id) {
  const clean = String(title || '')
    .replace(STEM_ILLEGAL, ' ')
    .replace(/\s+/g, ' ')
    // 去掉首尾的点和空格：以 . 开头的文件会被当成隐藏文件，列表里就看不到这张卡了
    .replace(/^[.\s]+|[.\s]+$/g, '');
  let out = '';
  for (const ch of clean) {
    if (Buffer.byteLength(out + ch) > STEM_MAX_BYTES) break;
    out += ch;
  }
  return out.trim() || String(id || '未命名');
}

function stemCandidates(stem) {
  return Array.from({ length: 999 }, (_, i) => (i === 0 ? `${stem}.md` : `${stem} ${i + 1}.md`));
}

/** 当前文件名已经对应这个标题（含重名时加的 " 2" 后缀），就不用改名。 */
function nameMatchesStem(file, stem) {
  const cur = file.replace(/\.md$/, '');
  if (cur === stem) return true;
  return cur.startsWith(`${stem} `) && /^\d+$/.test(cur.slice(stem.length + 1));
}

/** 卡片标题对应的文件名不一致时改名；返回新的相对路径。用硬链接占位，重名时不会覆盖别的卡片。 */
async function relocate(norm) {
  if (!norm.startsWith(`${CARD_DIR}/`)) return norm;   // 旧目录里的卡不动位置
  const dir = path.join(ROOT, CARD_DIR);
  const full = safeResolve(norm);
  const file = path.basename(norm);
  const card = cardFromText(norm, await fsp.readFile(full, 'utf8'));
  const stem = fileStem(card.title, card.id);
  if (nameMatchesStem(file, stem)) return norm;
  for (const name of stemCandidates(stem)) {
    const target = path.join(dir, name);
    if (name.toLowerCase() === file.toLowerCase()) {
      // 只差大小写：大小写不敏感的磁盘上是同一个文件，直接改名
      await fsp.rename(full, target);
      return `${CARD_DIR}/${name}`;
    }
    try {
      await fsp.link(full, target);
    } catch (err) {
      if (err.code === 'EEXIST') continue;
      // 不支持硬链接的磁盘：先确认目标不存在再改名
      if (fs.existsSync(target)) continue;
      await fsp.rename(full, target);
      return `${CARD_DIR}/${name}`;
    }
    await fsp.unlink(full);
    return `${CARD_DIR}/${name}`;
  }
  throw new Error('无法生成卡片文件名');
}

/** 按 ID 找卡片文件：旧链接、旧路径（C-....md）在改名后仍能打开。 */
async function findCardById(id) {
  if (!parseId(id)) return null;
  const dir = path.join(ROOT, CARD_DIR);
  let files = [];
  try { files = await fsp.readdir(dir); } catch { return null; }
  const hits = await mapLimit(files.filter((f) => f.endsWith('.md') && !f.startsWith('.')), 16, async (file) => {
    const text = await fsp.readFile(path.join(dir, file), 'utf8').catch(() => '');
    return text.includes(id) && scalar(parseMatter(text).meta.id) === id ? `${CARD_DIR}/${file}` : null;
  });
  return hits.find(Boolean) || null;
}

/** 分配 ID 并独占创建文件（wx）；即使有别的进程同时写，也不会覆盖已有文件。
 *  stemFor 给出时（卡片），文件名取标题，重名加 " 2"；否则（收件箱）文件名就是 ID。 */
function writeNew(dir, payload, stemFor) {
  return withIdLock(async () => {
    await fsp.mkdir(dir, { recursive: true });
    let id = await nextId();
    if (stemFor) {
      const text = simpleText({ ...payload, id });
      for (const name of stemCandidates(stemFor(id))) {
        try {
          await fsp.writeFile(path.join(dir, name), text, { encoding: 'utf8', flag: 'wx' });
          return { id, file: name };
        } catch (err) {
          if (err.code !== 'EEXIST') throw err;
        }
      }
      throw new Error('无法生成卡片文件名');
    }
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        await fsp.writeFile(path.join(dir, `${id}.md`), simpleText({ ...payload, id }), { encoding: 'utf8', flag: 'wx' });
        return { id, file: `${id}.md` };
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        const m = /^(.*-)(\d+)$/.exec(id);
        id = `${m[1]}${pad(Number(m[2]) + 1)}`;
      }
    }
    throw new Error('分配卡片 ID 失败');
  });
}

function simpleText({ id, title, content, tags, attachments, updated }) {
  const safeTags = (tags || []).map((t) => String(t).replace(/[,\[\]\n]/g, ' ').trim()).filter(Boolean);
  const safeAttachments = (attachments || []).map((a) => String(a).replace(/[,\[\]\n]/g, ' ').trim()).filter(Boolean);
  return [
    '---',
    `id: ${id}`,
    `title: ${JSON.stringify(title || '')}`,
    `tags: [${safeTags.map((t) => JSON.stringify(t)).join(', ')}]`,
    `attachments: [${safeAttachments.map((a) => JSON.stringify(a)).join(', ')}]`,
    // 卡片才有更新时间；收件箱条目不写
    ...(updated ? [`updated: ${updated}`] : []),
    '---',
    '',
    String(content || '').trim(),
    '',
  ].join('\n');
}

function cardFromText(rel, text, mtime = new Date()) {
  const { meta, body } = parseMatter(text);
  const id = scalar(meta.id) || path.basename(rel, '.md');
  const content = body.trim();
  const title = scalar(meta.title) || titleFromContent(content, id);
  const names = parseList(meta.attachments);
  for (const name of attachmentsIn(content)) if (!names.includes(name)) names.push(name);
  const stamp = parseId(id);
  const updatedAt = updatedAtOf(scalar(meta.updated), mtime);
  return {
    path: rel,
    dir: rel.split('/')[0],
    id,
    title,
    content,
    body: content,
    type: '卡片',
    status: '',
    confidence: '',
    created: stamp ? stamp.date : '',
    updated: updatedAt ? isoLocal(new Date(updatedAt)) : '',
    updatedAt,
    tags: parseList(meta.tags),
    related: [],
    attachments: attachmentsOf(names),
    excerpt: excerptOf(content, title),
    legacy: false,
    meta,
  };
}

async function list() {
  const dir = path.join(ROOT, CARD_DIR);
  let files = [];
  try { files = await fsp.readdir(dir); } catch { return []; }
  files = files.filter((file) => file.endsWith('.md') && !file.startsWith('.'));
  const loaded = await mapLimit(files, 16, async (file) => {
    const full = path.join(dir, file);
    const [text, stat] = await Promise.all([
      fsp.readFile(full, 'utf8').catch(() => ''),
      fsp.stat(full).catch(() => null),
    ]);
    return text ? cardFromText(`${CARD_DIR}/${file}`, text, stat ? stat.mtime : new Date()) : null;
  });
  const cards = loaded.filter(Boolean);
  cards.sort(byUpdatedDesc);
  return cards;
}

/** 读卡：只允许卡片目录或收件箱里的 .md，避免借 /api/card 读到 vault 里的任意文件。 */
async function read(rel) {
  let norm = normalizeRel(rel);
  if (!norm || !norm.endsWith('.md') || !(isCardPath(norm) || norm.startsWith('00-收件箱/'))) throw new Error('路径不合法');
  if (norm.startsWith(`${CARD_DIR}/`) && !fs.existsSync(safeResolve(norm))) {
    norm = (await findCardById(path.basename(norm, '.md'))) || norm;
  }
  const full = safeResolve(norm);
  const text = await fsp.readFile(full, 'utf8');
  const stat = await fsp.stat(full).catch(() => null);
  const card = cardFromText(norm, text, stat ? stat.mtime : new Date());
  card.raw = text;
  return card;
}

async function create({ title = '', content = '', tags = [], attachments = [] }) {
  if (!String(content).trim()) throw new Error('内容不能为空');
  const { file } = await writeNew(
    path.join(ROOT, CARD_DIR),
    { title, content, tags, attachments, updated: isoLocal() },
    (id) => fileStem(String(title).trim() || titleFromContent(String(content).trim(), id), id),
  );
  return read(`${CARD_DIR}/${file}`);
}

/** 校验并规范化卡片路径：必须是卡片目录下已存在的 .md。旧的 ID 文件名会按 ID 找到改名后的文件。 */
async function cardFile(rel) {
  let norm = normalizeRel(rel);
  if (!norm || !norm.endsWith('.md') || !isCardPath(norm)) throw new Error('不是卡片路径');
  if (!fs.existsSync(safeResolve(norm)) && norm.startsWith(`${CARD_DIR}/`)) {
    norm = (await findCardById(path.basename(norm, '.md'))) || norm;
  }
  const full = safeResolve(norm);
  if (!fs.existsSync(full)) throw new Error('卡片不存在');
  return { norm, full };
}

async function update(rel, { title = '', content = '', tags = [], attachments = [] }) {
  if (!String(content).trim()) throw new Error('内容不能为空');
  const { norm, full } = await cardFile(rel);
  const raw = await fsp.readFile(full, 'utf8');
  const { meta } = parseMatter(raw);
  const id = scalar(meta.id) || await withIdLock(nextId);
  await fsp.writeFile(full, simpleText({ id, title, content, tags, attachments, updated: isoLocal() }), 'utf8');
  // 标题改了，文件名跟着改（与建卡共用锁，避免并发时抢到同一个文件名）
  const next = await withIdLock(() => relocate(norm));
  return read(next);
}

async function remove(rel, { deleteAttachments = true } = {}) {
  const { norm, full } = await cardFile(rel);
  const card = await read(norm);
  const names = card.attachments.map((a) => a.name).filter(isSafeAttachmentName);
  await fsp.unlink(full);
  const deleted = [];
  if (deleteAttachments && names.length) {
    // 删除卡片后再扫一遍引用：所有 Markdown 只读一次，而不是每个附件各扫一遍
    const texts = await referenceTexts();
    for (const name of names) {
      if (texts.some((text) => text.includes(name))) continue;
      const file = path.join(ATTACH, name);
      if (path.dirname(file) !== ATTACH || !fs.existsSync(file)) continue;
      await fsp.unlink(file).catch(() => {});
      deleted.push(name);
    }
  }
  return { path: norm, removed: true, attachments: deleted };
}

/* 判断附件是否还被引用时要扫的目录：卡片、收件箱，以及归档（归档卡的附件不能误删）。 */
const REFERENCE_DIRS = [...CARD_DIRS, '00-收件箱', '99-归档'];

async function collectMarkdown(dir, out) {
  let items = [];
  try { items = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  await Promise.all(items.map(async (item) => {
    if (item.name.startsWith('.')) return;
    const full = path.join(dir, item.name);
    if (item.isDirectory()) return collectMarkdown(full, out);
    if (item.name.endsWith('.md')) out.push(full);
  }));
}

async function referenceTexts() {
  const files = [];
  await Promise.all(REFERENCE_DIRS.map((dir) => collectMarkdown(path.join(ROOT, dir), files)));
  return mapLimit(files, 16, (file) => fsp.readFile(file, 'utf8').catch(() => ''));
}

async function attachmentReferenced(name) {
  const needle = String(name);
  return (await referenceTexts()).some((text) => text.includes(needle));
}

async function listInbox() {
  let files = [];
  try { files = (await fsp.readdir(INBOX)).filter((f) => f.endsWith('.md') && !/^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().reverse(); } catch { return []; }
  const loaded = await mapLimit(files, 16, async (file) => {
    const text = await fsp.readFile(path.join(INBOX, file), 'utf8').catch(() => '');
    if (!text) return null;
    const { meta, body } = parseMatter(text);
    if (!meta.id) return null;
    const id = scalar(meta.id);
    const stamp = parseId(id);
    if (!stamp) return null;
    const content = body.trim();
    const names = parseList(meta.attachments);
    for (const name of attachmentsIn(content)) if (!names.includes(name)) names.push(name);
    return {
      id,
      date: stamp.date,
      time: stamp.time,
      title: scalar(meta.title),
      content,
      tags: parseList(meta.tags),
      attachments: attachmentsOf(names),
      path: `00-收件箱/${file}`,
      legacy: false,
    };
  });
  const entries = loaded.filter(Boolean);
  entries.sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`) || b.id.localeCompare(a.id));
  return entries;
}

async function createInbox({ title = '', content = '', tags = [], attachments = [] }) {
  if (!String(content).trim()) throw new Error('内容不能为空');
  const { id } = await writeNew(INBOX, { title, content, tags, attachments });
  const rel = `00-收件箱/${id}.md`;
  const stamp = parseId(id);
  return {
    id,
    date: stamp.date,
    time: stamp.time,
    title,
    content: String(content).trim(),
    tags,
    attachments: attachmentsOf(attachments),
    path: rel,
    legacy: false,
  };
}

async function deleteInbox(rel) {
  const norm = inboxFile(rel);
  await fsp.unlink(safeResolve(norm));
  return { path: norm, removed: true };
}

function inboxFile(rel) {
  const norm = normalizeRel(rel);
  // 只能删 00-收件箱/ 下一层的 .md，且不能借 `..` 跳出去
  if (!norm || !/^00-收件箱\/[^/]+\.md$/.test(norm)) throw new Error('不是收件箱路径');
  if (/^00-收件箱\/\d{4}-\d{2}-\d{2}\.md$/.test(norm)) throw new Error('旧格式请按行删除');
  const full = safeResolve(norm);
  if (!fs.existsSync(full)) throw new Error('条目不存在');
  return norm;
}

/** 编辑收件箱条目：原地改写，ID 与文件名不变。 */
async function updateInbox(rel, { title = '', content = '', tags = [], attachments = [] }) {
  if (!String(content).trim()) throw new Error('内容不能为空');
  const norm = inboxFile(rel);
  const full = safeResolve(norm);
  const id = scalar(parseMatter(await fsp.readFile(full, 'utf8')).meta.id);
  if (!id) throw new Error('条目缺少 ID');
  await fsp.writeFile(full, simpleText({ id, title, content, tags, attachments }), 'utf8');
  const stamp = parseId(id) || { date: '', time: '' };
  return {
    id, date: stamp.date, time: stamp.time, title,
    content: String(content).trim(), tags,
    attachments: attachmentsOf(attachments), path: norm, legacy: false,
  };
}

function isCardPath(rel) {
  return CARD_DIRS.some((dir) => rel.startsWith(`${dir}/`));
}

function safeResolve(rel) {
  const full = path.resolve(ROOT, String(rel || ''));
  if (full !== ROOT && !full.startsWith(ROOT + path.sep)) return null;
  return full;
}

/** 把相对路径规范化成 `a/b.md` 形式（消掉 `..`、`./`、反斜杠）；跳出 vault 返回 null。 */
function normalizeRel(rel) {
  const full = safeResolve(rel);
  if (!full || full === ROOT) return null;
  return path.relative(ROOT, full).split(path.sep).join('/');
}

/** 把 10-卡片/ 下所有卡片的文件名改成标题；返回 [{from, to}]。不改内容，保留文件修改时间。 */
async function renameAllToTitle() {
  const dir = path.join(ROOT, CARD_DIR);
  let files = [];
  try { files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.md') && !f.startsWith('.')).sort(); } catch { return []; }
  const moved = [];
  for (const file of files) {
    const from = `${CARD_DIR}/${file}`;
    const to = await withIdLock(() => relocate(from));
    if (to !== from) moved.push({ from, to });
  }
  return moved;
}

module.exports = {
  CARD_DIR, CARD_DIRS, configure, dateStr, timeStr,
  isFileLike, parseMatter, parseList, scalar, parseId,
  attachmentsOf, attachmentsIn, cardFromText,
  list, read, create, update, remove,
  listInbox, createInbox, deleteInbox, updateInbox, inboxFile,
  isCardPath, safeResolve, normalizeRel, isSafeAttachmentName, cardFile,
  attachmentReferenced, mapLimit,
  isoLocal, updatedAtOf, byUpdatedDesc,
  fileStem, relocate, renameAllToTitle, findCardById,
};
