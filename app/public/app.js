'use strict';

/* 个人工作台 —— 录入台前端
   没有框架，没有构建。所有数据来自本地 API，最终仍然落在 Markdown 里。 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const TOKEN = (() => {
  const fromUrl = new URLSearchParams(location.search).get('token');
  if (fromUrl) { localStorage.setItem('wb_token', fromUrl); return fromUrl; }
  return localStorage.getItem('wb_token') || '';
})();

const state = {
  cards: [],
  dates: [],
  stats: null,
  settings: null,
  // 三个模块的页头名称，可编辑；存在 vault 根目录的 .workbench.json 里
  titles: { capture: '个人工作台', inbox: '收件箱', cards: '卡片' },
  today: '',
  kind: 'inbox',
  attachments: [],
  tags: [],
  editorTags: [],
  readerPath: '',
  readerCard: null,
  editorCard: null,
  editorAttachments: [],
  promoteFrom: null,   // 升卡来源的收件箱条目
  editFrom: null,      // 正在编辑的收件箱条目
  theme: 'day',
};

/* ---------------- 基础 ---------------- */

async function api(path, options = {}) {
  const headers = { Accept: 'application/json', ...(options.headers || {}) };
  if (TOKEN) headers['x-wb-token'] = TOKEN;
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, { ...options, headers });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
  return data;
}

function fileUrl(name) {
  let url = 'files/' + encodeURIComponent('95-附件/' + name);
  if (TOKEN) url += '?token=' + encodeURIComponent(TOKEN);
  return url;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('is-error', isError);
  el.classList.add('is-visible');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('is-visible'), 3000);
}

function setApiStatus(ok) {
  $('#apiDot').classList.toggle('is-off', !ok);
  $('#apiDot').lastChild.textContent = ok ? '本地' : '离线';
}

/* 卡片更新时间：2026-01-01 17:17；旧卡只记了日期的，只显示日期 */
function formatUpdated(card) {
  const raw = String((card && card.updated) || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const ms = card && card.updatedAt ? card.updatedAt : Date.parse(raw);
  if (!ms || Number.isNaN(ms)) return raw;
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function cardLabel(card) {
  return card.legacy ? '旧卡' : '卡片';
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function dayLabel(date) {
  const d = new Date(date + 'T00:00:00');
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
  return `${d.getMonth() + 1}月${String(d.getDate()).padStart(2, '0')}日 · ${week}`;
}

const FILE_TOKEN = /\.(png|jpe?g|gif|webp|avif|svg|pdf|csv|txt|md|json|xlsx?|docx?|zip|mp4|mov)$/i;

function attachmentsOf(text) {
  const files = [];
  const clean = String(text).replace(/!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g, (token, name) => {
    const n = name.trim();
    if (!n || /^(https?:)?\/\//.test(n)) return token;
    if (!FILE_TOKEN.test(n)) return token;
    files.push({ name: n, image: /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(n) });
    return '';
  }).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  return { text: clean, files };
}

/* ---------------- 加载与渲染 ---------------- */

let lastLoadedAt = 0;
let loadingState = null;
let reloadAfter = null;

/* 正在加载时再次调用：不能直接复用进行中的请求——它可能是在刚才保存之前发出的，
   返回的是旧数据（新建的卡片不出现）。这里排一次紧随其后的加载，多次调用合并成一次。 */
async function loadState(options = {}) {
  if (loadingState) {
    if (!reloadAfter) {
      reloadAfter = loadingState.then(() => {
        reloadAfter = null;
        return loadState(options);
      });
    }
    return reloadAfter;
  }
  const { quiet = false } = options;
  loadingState = (async () => {
    try {
      const data = await api('api/state');
      state.cards = data.cards;
      state.dates = data.dates;
      state.stats = data.stats;
      state.today = data.today;
      state.settings = data.settings || null;
      lastLoadedAt = Date.now();
      applyTitles(state.settings || {});
      setApiStatus(true);
      renderAll();
      if (composerTagPicker) composerTagPicker.refresh();
      if (editorTagPicker) editorTagPicker.refresh();
    } catch (err) {
      setApiStatus(false);
      if (!quiet) toast('读不到工作台：' + err.message, true);
    }
  })().finally(() => { loadingState = null; });
  return loadingState;
}

/* 界面不自己定时重绘。只在真正需要的时机静默对齐一次数据：
   窗口重新获得焦点、从后台回到前台、切换视图。 */
function userIsBusy() {
  const editor = $('#readerEditor');
  const search = $('#searchModal');
  return Boolean(editor && !editor.hidden) || Boolean(search && !search.hidden);
}

function refreshQuietly({ minAge = 1500 } = {}) {
  if (!lastLoadedAt) return;          // 首次加载交给 init
  if (userIsBusy()) return;           // 正在编辑或检索，别动界面
  if (Date.now() - lastLoadedAt < minAge) return;
  return loadState({ quiet: true });
}

/* ---------------- 页头名称 ---------------- */

/* 三个模块的页头名称都可以点一下就地修改；存在 vault 根目录的 .workbench.json 里。 */
const TITLE_MAX = 30;
const VIEW_TITLES = {
  capture: { key: 'title', el: '#captureTitle', fallback: '个人工作台', local: 'wb_title' },
  inbox: { key: 'inboxTitle', el: '#inboxTitle', fallback: '收件箱', local: 'wb_title_inbox' },
  cards: { key: 'cardsTitle', el: '#cardsTitle', fallback: '卡片', local: 'wb_title_cards' },
};

function localTitle(view) {
  try { return localStorage.getItem(VIEW_TITLES[view].local) || ''; } catch { return ''; }
}

function cacheTitle(view, name) {
  try {
    if (name) localStorage.setItem(VIEW_TITLES[view].local, name);
    else localStorage.removeItem(VIEW_TITLES[view].local);
  } catch { /* 隐身模式等拿不到 localStorage */ }
}

function viewTitle(view) {
  return state.titles[view] || VIEW_TITLES[view].fallback;
}

function documentTitle(view) {
  const name = viewTitle('capture');
  if (view !== 'inbox' && view !== 'cards') return name;
  return `${viewTitle(view)} · ${name}`;
}

function applyViewTitle(view, raw) {
  const name = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);
  state.titles[view] = name || VIEW_TITLES[view].fallback;
  const el = $(VIEW_TITLES[view].el);
  if (el && !el.isContentEditable) el.textContent = state.titles[view];
  document.title = documentTitle(state.view);
}

/** 用服务端设置刷新三个名称；服务端没有值时用本机缓存（DSH 未重启、旧版服务端没有这些字段时） */
function applyTitles(settings = {}) {
  for (const [view, cfg] of Object.entries(VIEW_TITLES)) {
    applyViewTitle(view, settings[cfg.key] || localTitle(view));
  }
}

function renderAll() {
  renderStats();
  renderRecent();
  if (state.view === 'inbox') renderInbox();
  if (state.view === 'cards') renderCards();
}

function renderStats() {
  const s = state.stats || {};
  $('#statCards').textContent = s.cards ?? 0;
  $('#statToday').textContent = s.today ?? 0;
  const d = new Date();
  $('#clock').textContent = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  $('#todayLabel').textContent = dayLabel(state.today || new Date().toISOString().slice(0, 10));
}

const localTags = new Set();

function tagHue(tag) {
  let h = 0;
  for (const char of String(tag)) h = (h * 31 + char.codePointAt(0)) % 360;
  return h;
}

function tagChip(tag, options = {}) {
  const el = document.createElement(options.button ? 'button' : 'span');
  if (options.button) el.type = 'button';
  el.className = 'tag-chip' + (options.active ? ' is-active' : '') + (options.interactive ? ' is-interactive' : '');
  el.style.setProperty('--tag-h', String(tagHue(tag)));
  el.textContent = (options.pool ? '+ ' : '') + tag;
  if (options.onClick) el.addEventListener('click', options.onClick);
  if (options.onRemove) {
    const x = document.createElement('span');
    x.className = 'tag-x';
    x.textContent = '×';
    x.setAttribute('aria-hidden', 'true');
    x.addEventListener('click', (event) => { event.stopPropagation(); options.onRemove(); });
    el.style.paddingRight = '4px';
    el.appendChild(x);
  }
  return el;
}

function tagStrip(tags) {
  const wrap = document.createElement('div');
  wrap.className = 'tag-strip';
  for (const tag of tags) wrap.appendChild(tagChip(tag));
  return wrap;
}

function allKnownTags() {
  const counts = new Map();
  const add = (tag) => {
    if (!tag) return;
    counts.set(tag, (counts.get(tag) || 0) + 1);
  };
  for (const card of state.cards) for (const tag of card.tags || []) add(tag);
  for (const day of state.dates) for (const entry of day.entries || []) for (const tag of entry.tags || []) add(tag);
  for (const tag of localTags) if (!counts.has(tag)) counts.set(tag, 0);
  return [...counts.keys()].sort((a, b) => (counts.get(b) - counts.get(a)) || a.localeCompare(b, 'zh'));
}

function normalizeTag(raw) {
  return String(raw || '').trim().replace(/^#+/, '').replace(/[,，]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30);
}

function createTagPicker({ selectedEl, poolEl, inputEl, getSelected, setSelected }) {
  const pick = (tag) => {
    const current = getSelected();
    if (current.includes(tag)) return;
    localTags.add(tag);
    setSelected([...current, tag]);
    render();
  };
  const remove = (tag) => {
    setSelected(getSelected().filter((item) => item !== tag));
    render();
  };
  const render = () => {
    const selected = getSelected();
    selectedEl.innerHTML = '';
    if (!selected.length) {
      const empty = document.createElement('span');
      empty.className = 'tag-empty';
      empty.textContent = '未选择';
      selectedEl.appendChild(empty);
    }
    for (const tag of selected) {
      selectedEl.appendChild(tagChip(tag, {
        button: true,
        active: true,
        interactive: true,
        onRemove: () => remove(tag),
      }));
    }
    poolEl.innerHTML = '';
    const pool = allKnownTags().filter((tag) => !selected.includes(tag));
    for (const tag of pool) {
      poolEl.appendChild(tagChip(tag, {
        button: true,
        pool: true,
        interactive: true,
        onClick: () => pick(tag),
      }));
    }
    if (!pool.length) {
      const hint = document.createElement('span');
      hint.className = 'tag-hint';
      hint.textContent = selected.length ? '没有更多标签' : '还没有标签，输入一个';
      poolEl.appendChild(hint);
    }
  };
  const commitInput = () => {
    const tag = normalizeTag(inputEl.value);
    inputEl.value = '';
    if (tag) pick(tag);
  };
  inputEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
      event.preventDefault();
      commitInput();
      return;
    }
    if (event.key === 'Backspace' && !inputEl.value) {
      const selected = getSelected();
      if (selected.length) remove(selected[selected.length - 1]);
    }
  });
  inputEl.addEventListener('blur', () => { if (inputEl.value.trim()) commitInput(); });
  return { render, refresh: render, getSelected };
}

let composerTagPicker = null;
let editorTagPicker = null;

function setComposerTags(tags) {
  state.tags = [...(tags || [])];
  if (composerTagPicker) composerTagPicker.refresh();
}

function setupTagPickers() {
  composerTagPicker = createTagPicker({
    selectedEl: $('#tagSelected'),
    poolEl: $('#tagPool'),
    inputEl: $('#tagInput'),
    getSelected: () => state.tags,
    setSelected: (tags) => { state.tags = tags; },
  });
  editorTagPicker = createTagPicker({
    selectedEl: $('#editorTagSelected'),
    poolEl: $('#editorTagPool'),
    inputEl: $('#editorTagInput'),
    getSelected: () => state.editorTags,
    setSelected: (tags) => { state.editorTags = tags; },
  });
  composerTagPicker.render();
  editorTagPicker.render();
}

function attachmentStrip(files) {
  const wrap = document.createElement('div');
  wrap.className = 'ti-att';
  for (const file of files) {
    if (file.image) {
      const a = document.createElement('a');
      a.href = fileUrl(file.name);
      a.target = '_blank';
      a.rel = 'noopener';
      const img = document.createElement('img');
      img.src = fileUrl(file.name);
      img.alt = file.name;
      img.loading = 'lazy';
      a.appendChild(img);
      wrap.appendChild(a);
    } else {
      const a = document.createElement('a');
      a.className = 'chip';
      a.href = fileUrl(file.name);
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = '⌁ ' + file.name;
      wrap.appendChild(a);
    }
  }
  return wrap;
}

function deleteTool(entry) {
  let armed = false;
  let timer = null;
  const button = toolButton('删除', async () => {
    if (!armed) {
      armed = true;
      button.textContent = '确认删除';
      button.classList.add('is-danger');
      button.title = '再点一次确认，附件不会被删除';
      timer = setTimeout(() => {
        armed = false;
        button.textContent = '删除';
        button.classList.remove('is-danger');
        button.title = '';
      }, 3000);
      return;
    }
    clearTimeout(timer);
    button.disabled = true;
    button.textContent = '删除中';
    try {
      await api('api/inbox/delete', {
        method: 'POST',
        body: JSON.stringify({
          path: entry.path,
          date: entry.date,
          time: entry.time,
          text: entry.content || '',
        }),
      });
      await loadState({ quiet: true });
      toast('已删除这条收件箱记录');
    } catch (err) {
      toast(err.message, true);
      armed = false;
      button.disabled = false;
      button.textContent = '删除';
      button.classList.remove('is-danger');
      button.title = '';
    }
  });
  return button;
}

function toolButton(label, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tool-btn';
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

function renderRecent() {
  const wrap = $('#recentCards');
  wrap.innerHTML = '';
  const cards = state.cards.slice(0, 4);
  if (!cards.length) {
    const p = document.createElement('p');
    p.className = 'search-idle';
    p.textContent = '还没有卡片。第一张卡片，从上面的框里开始。';
    wrap.appendChild(p);
    return;
  }
  cards.forEach((card, i) => {
    const a = document.createElement('a');
    a.href = '#';
    a.className = 'recent-card';
    a.style.animationDelay = `${i * 50}ms`;
    a.innerHTML = `<div class="rc-top"><span>${escapeHtml(cardLabel(card))}</span><span>·</span><span>${escapeHtml(formatUpdated(card))}</span></div>`;
    const h3 = document.createElement('h3');
    h3.textContent = card.title || '（无标题）';
    const p = document.createElement('p');
    p.textContent = card.excerpt || '（空白卡片）';
    a.append(h3, p);
    a.addEventListener('click', (e) => { e.preventDefault(); openCard(card.path); });
    wrap.appendChild(a);
  });
}

/* ---------------- 录入 ---------------- */

function setKind(kind) {
  state.kind = kind === 'card' ? 'card' : 'inbox';
  $$('.kind').forEach((b) => {
    const active = b.dataset.kind === state.kind;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-selected', String(active));
  });
  // 切回收件箱就不再是升卡了，不能顺手把原条目删掉
  if (state.kind !== 'card') setPromoteFrom(null);
  // 切到卡片就不再是编辑收件箱条目
  if (state.kind === 'card') setEditFrom(null);
  updateComposerLabel();
}

/* ---------------- 编辑收件箱条目 ---------------- */

function editEntry(entry) {
  setView('capture');
  setKind('inbox');
  $('#text').value = entry.content || '';
  $('#title').value = entry.title || '';
  setComposerTags(entry.tags);
  state.attachments = (entry.attachments || []).map((f) => ({
    name: f.name, image: f.image, url: f.url, existing: true,
  }));
  renderAttachments();
  setEditFrom({
    path: entry.path || '',
    date: entry.date || '',
    time: entry.time || '',
    text: entry.content || '',
    label: `${entry.date || ''} ${entry.time || ''}`.trim(),
  });
  $('#text').focus();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function setEditFrom(source) {
  state.editFrom = source;
  const note = $('#editNote');
  if (note) {
    note.hidden = !source;
    if (source) $('#editLabel').textContent = source.label;
  }
  updateComposerLabel();
}

/* ---------------- 升卡 ---------------- */

/* 升卡：把收件箱条目填进录入框（卡片模式），并记住来源。
   创建卡片成功后，服务端把来源条目移出收件箱——内容流转到卡片，收件箱不再重复展示。 */
function promoteEntry(entry) {
  setView('capture');
  setKind('card');
  $('#text').value = entry.content || '';
  $('#title').value = entry.title || '';
  setComposerTags(entry.tags);
  state.attachments = (entry.attachments || []).map((f) => ({
    name: f.name, image: f.image, url: f.url, existing: true,
  }));
  renderAttachments();
  setPromoteFrom({
    path: entry.path || '',
    date: entry.date || '',
    time: entry.time || '',
    text: entry.content || '',
    label: (entry.title || entry.content || '').split('\n')[0].slice(0, 40),
  });
  $('#text').focus();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  toast('已填入录入框，创建卡片后会移出收件箱');
}

function setPromoteFrom(source) {
  state.promoteFrom = source;
  const note = $('#promoteNote');
  if (!note) return;
  note.hidden = !source;
  if (source) $('#promoteLabel').textContent = source.label || `${source.date} ${source.time}`;
}

function updateComposerLabel() {
  const btn = $('#captureBtn');
  if (!btn) return;
  btn.firstChild.textContent = state.kind === 'card' ? '创建卡片' : (state.editFrom ? '保存修改' : '收进收件箱');
}

function resetComposer() {
  $('#text').value = '';
  $('#title').value = '';
  state.tags = [];
  if (composerTagPicker) composerTagPicker.refresh();
  state.attachments = [];
  renderAttachments();
  setPromoteFrom(null);
  setEditFrom(null);
  updateComposerLabel();
}

function renderAttachments() {
  const wrap = $('#attachments');
  wrap.innerHTML = '';
  wrap.hidden = state.attachments.length === 0;
  state.attachments.forEach((file, index) => {
    const tile = document.createElement('div');
    tile.className = 'att';
    if (file.image) {
      const img = document.createElement('img');
      img.src = file.data || (file.existing ? fileUrl(file.name) : '');
      img.alt = file.name;
      tile.appendChild(img);
    } else {
      const icon = document.createElement('span');
      icon.className = 'att-icon';
      icon.textContent = (file.name.split('.').pop() || 'FILE').toUpperCase().slice(0, 4);
      tile.appendChild(icon);
    }
    const text = document.createElement('span');
    text.className = 'att-text';
    const name = document.createElement('span');
    name.className = 'att-name';
    name.textContent = file.name;
    const size = document.createElement('span');
    size.className = 'att-size';
    size.textContent = file.existing ? '已有附件' : formatSize(file.size || 0);
    text.append(name, size);
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'att-x';
    x.setAttribute('aria-label', '移除 ' + file.name);
    x.textContent = '✕';
    x.addEventListener('click', () => {
      state.attachments.splice(index, 1);
      renderAttachments();
    });
    tile.append(text, x);
    wrap.appendChild(tile);
  });
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('读取失败'));
    reader.readAsDataURL(file);
  });
}

async function addFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  let added = 0;
  for (const file of files) {
    if (file.size > 25 * 1024 * 1024) {
      toast(`${file.name} 超过 25 MB，未加入`, true);
      continue;
    }
    if (/\.(md|txt)$/i.test(file.name) && file.size < 160 * 1024) {
      try {
        const text = await file.text();
        const ta = $('#text');
        ta.value = ta.value.trim() ? ta.value.replace(/\s+$/, '') + '\n\n' + text.trim() : text.trim();
        toast(`已读取 ${file.name} 的正文`);
      } catch {
        toast(`${file.name} 读取失败`, true);
      }
      continue;
    }
    try {
      const data = await readAsDataUrl(file);
      state.attachments.push({
        name: file.name,
        size: file.size,
        image: /^image\//.test(file.type) || /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(file.name),
        data,
      });
      added++;
    } catch {
      toast(`${file.name} 读取失败`, true);
    }
  }
  if (added) {
    renderAttachments();
    toast(`已挂上 ${added} 个文件`);
  }
}

async function submitCapture(event) {
  if (event) event.preventDefault();
  const content = $('#text').value.trim();
  if (!content) {
    toast('内容不能为空');
    $('#text').focus();
    return;
  }
  const btn = $('#captureBtn');
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const title = $('#title').value.trim();
    const tags = [...state.tags];
    const keep = state.attachments.filter((f) => f.existing).map((f) => f.name);
    const files = state.attachments.filter((f) => !f.existing && f.data).map((f) => ({ name: f.name, data: f.data }));

    if (state.kind === 'card') {
      const fromInbox = state.promoteFrom
        ? { path: state.promoteFrom.path, date: state.promoteFrom.date, time: state.promoteFrom.time, text: state.promoteFrom.text }
        : undefined;
      const res = await api('api/cards', {
        method: 'POST',
        body: JSON.stringify({ title, content, tags, keep, files, fromInbox }),
      });
      resetComposer();
      await loadState({ quiet: true });
      if (!fromInbox) toast('已创建卡片');
      else if (res.inboxRemoved) toast('已升卡，原条目已移出收件箱');
      else toast(`卡片已创建，但收件箱条目没有移除：${res.inboxError || '未知原因'}`, true);
      return;
    }

    if (state.editFrom) {
      const from = state.editFrom;
      await api('api/inbox/update', {
        method: 'POST',
        body: JSON.stringify({ path: from.path, date: from.date, time: from.time, text: from.text, title, content, tags, keep, files }),
      });
      resetComposer();
      await loadState({ quiet: true });
      toast('已保存修改');
      setView('inbox');
      return;
    }

    await api('api/inbox', {
      method: 'POST',
      body: JSON.stringify({ title, content, tags, keep, files }),
    });
    resetComposer();
    await loadState({ quiet: true });
    toast('已收进收件箱');
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    updateComposerLabel();
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

async function revealFile(rel) {
  try {
    await api('api/reveal', { method: 'POST', body: JSON.stringify({ path: rel }) });
  } catch (err) {
    toast(err.message, true);
  }
}

/* ---------------- 视图 ---------------- */

function setView(view) {
  if (!['capture', 'inbox', 'cards'].includes(view)) view = 'capture';
  state.view = view;
  $$('.view').forEach((v) => { v.hidden = v.id !== `view-${view}`; });
  $$('.rail-link').forEach((a) => a.classList.toggle('is-active', a.dataset.view === view));
  document.title = documentTitle(view);
  if (location.hash !== `#/${view}`) history.replaceState(null, '', `${location.pathname}${location.search}#/${view}`);
  if (view === 'inbox') renderInbox();
  if (view === 'cards') renderCards();
  window.scrollTo({ top: 0 });
  refreshQuietly({ minAge: 1200 });
}

function renderInbox() {
  const wrap = $('#inboxList');
  wrap.innerHTML = '';
  if (!state.dates.length) {
    const p = document.createElement('p');
    p.className = 'card-empty';
    p.textContent = '收件箱是空的。';
    wrap.appendChild(p);
    return;
  }
  state.dates.forEach((day) => {
    const section = document.createElement('section');
    section.className = 'inbox-day';
    const head = document.createElement('div');
    head.className = 'inbox-day-head';
    const h2 = document.createElement('h2');
    h2.textContent = dayLabel(day.date);
    const count = document.createElement('span');
    count.textContent = `${day.entries.length} 条 · ${day.date}`;
    head.append(h2, count);
    section.appendChild(head);

    day.entries.forEach((entry) => {
      const row = document.createElement('div');
      row.className = 'inbox-entry';
      row.setAttribute('data-key', `${day.date} ${entry.time}`);
      const time = document.createElement('time');
      time.textContent = entry.time;
      const body = document.createElement('div');
      if (entry.title) {
        const title = document.createElement('div');
        title.className = 'ie-title';
        title.textContent = entry.title;
        body.appendChild(title);
      }
      const p = document.createElement('div');
      p.className = 'ie-text';
      p.textContent = entry.content || '';
      if (entry.content) body.appendChild(p);
      if (entry.tags && entry.tags.length) body.appendChild(tagStrip(entry.tags));
      if (entry.attachments && entry.attachments.length) {
        const att = attachmentStrip(entry.attachments);
        att.className = 'ie-att';
        body.appendChild(att);
      }
      const tools = document.createElement('div');
      tools.className = 'ie-tools';
      tools.appendChild(toolButton('复制', async () => { await copyText(entry.content || ''); toast('已复制'); }));
      tools.appendChild(toolButton('编辑', () => editEntry({ ...entry, date: day.date, path: entry.path || day.path })));
      tools.appendChild(toolButton('升卡', () => promoteEntry({ ...entry, date: day.date, path: entry.path || day.path })));
      tools.appendChild(toolButton('定位', () => revealFile(entry.path || day.path)));
      tools.appendChild(deleteTool({ ...entry, date: day.date, path: entry.path || day.path }));
      row.append(time, body, tools);
      section.appendChild(row);
    });
    wrap.appendChild(section);
  });
}

function renderCards() {
  const wrap = $('#cardsGrid');
  wrap.innerHTML = '';
  if (!state.cards.length) {
    const p = document.createElement('p');
    p.className = 'card-empty';
    p.textContent = '还没有卡片。先去录入。';
    wrap.appendChild(p);
    return;
  }
  state.cards.forEach((card, i) => {
    const el = document.createElement('article');
    el.className = 'card';
    el.style.animationDelay = `${Math.min(i * 35, 280)}ms`;
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    const top = document.createElement('div');
    top.className = 'card-top';
    top.innerHTML = `<span class="card-type">${escapeHtml(cardLabel(card))}</span>`;
    const h3 = document.createElement('h3');
    h3.textContent = card.title || '（无标题）';
    const p = document.createElement('p');
    p.textContent = card.excerpt || '（空白卡片）';
    el.append(top, h3, p);
    if (card.tags && card.tags.length) {
      const tags = tagStrip(card.tags);
      tags.className = 'tag-strip card-tags';
      el.appendChild(tags);
    }
    const foot = document.createElement('div');
    foot.className = 'card-foot';
    foot.innerHTML = `<span>更新 ${escapeHtml(formatUpdated(card))}</span><span>阅读 →</span>`;
    el.appendChild(foot);
    el.addEventListener('click', () => openCard(card.path));
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openCard(card.path); } });
    wrap.appendChild(el);
  });
}

/* ---------------- 阅读 ---------------- */

function stripAttachmentTokens(text) {
  return String(text || '').replace(/!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g, (token, name) => {
    const n = name.trim();
    if (!n || /^(https?:)?\/\//.test(n)) return token;
    return FILE_TOKEN.test(n) ? '' : token;
  }).replace(/[ \t]+$/gm, '').trim();
}

/* 富文本 → Markdown 时转义会被误读成格式的字符。mdToHtml 会把这些转义还原，
   因此"编辑-保存"可以反复进行而不累积反斜杠。`_` 不转义：渲染器不把它当强调，
   转义了只会让 file_name 这类词在 Markdown 里变成 file\_name。 */
function escapeMd(text) {
  return String(text).replace(/([\\`*[\]])/g, '\\$1');
}

/* 段落行首的 # > - + * 1. 会被当成标题/引用/列表，转义掉 */
function escapeBlockStart(text) {
  return String(text)
    .split('\n')
    .map((line) => line
      .replace(/^(\s*)(\d+)\.(\s)/, '$1$2\\.$3')
      .replace(/^(\s*)(#{1,6}\s|>|[-+*]\s|\|)/, (_, sp, mark) => `${sp}\\${mark}`))
    .join('\n');
}

function unescapeHtml(text) {
  return String(text)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function htmlToMarkdown(root) {
  const blocks = [];
  const inline = (node) => {
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        out += escapeMd(child.textContent.replace(/\s+/g, ' '));
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.tagName.toLowerCase();
      if (tag === 'br') { out += '\n'; continue; }
      if (tag === 'strong' || tag === 'b') { out += `**${inline(child).trim()}**`; continue; }
      if (tag === 'em' || tag === 'i') { out += `*${inline(child).trim()}*`; continue; }
      if (tag === 'code') { out += '`' + child.textContent.replace(/`/g, '\\`') + '`'; continue; }
      if (tag === 'a' && child.classList.contains('wikilink')) {
        // 双链还原成 [[名称]] / [[名称|别名]]，原来会变成 [名称]() 而丢失
        const name = child.dataset.name || child.textContent.trim();
        const label = child.textContent.trim();
        out += label && label !== name ? `[[${name}|${label}]]` : `[[${name}]]`;
        continue;
      }
      if (tag === 'a') {
        const href = child.getAttribute('href') || '';
        out += `[${inline(child).trim()}](${href})`;
        continue;
      }
      if (tag === 'img') continue;
      if (tag === 'ul' || tag === 'ol') continue;
      out += inline(child);
    }
    return out.replace(/[ \t]+\n/g, '\n').replace(/[ \t]{2,}/g, ' ');
  };
  const list = (node, ordered, depth = 0) => {
    const lines = [];
    const items = [...node.children].filter((child) => child.tagName.toLowerCase() === 'li');
    items.forEach((li, index) => {
      let text = '';
      for (const child of li.childNodes) {
        if (child.nodeType === Node.ELEMENT_NODE && /^(ul|ol)$/i.test(child.tagName)) continue;
        if (child.nodeType === Node.ELEMENT_NODE) text += inline(child);
        else if (child.nodeType === Node.TEXT_NODE) text += escapeMd(child.textContent.replace(/\s+/g, ' '));
      }
      text = text.trim();
      lines.push(`${'  '.repeat(depth)}${ordered ? `${index + 1}.` : '-'} ${text}`);
      for (const child of li.children) {
        if (/^(ul|ol)$/i.test(child.tagName)) lines.push(list(child, child.tagName.toLowerCase() === 'ol', depth + 1));
      }
    });
    return lines.join('\n');
  };
  const table = (node) => {
    const rows = [...node.querySelectorAll('tr')].map((tr) => [...tr.children].map((cell) => inline(cell).trim()));
    if (!rows.length) return '';
    const width = Math.max(...rows.map((row) => row.length));
    const padded = rows.map((row) => [...row, ...Array(width - row.length).fill('')]);
    const lines = [`| ${padded[0].join(' | ')} |`, `| ${padded[0].map(() => '---').join(' | ')} |`];
    for (const row of padded.slice(1)) lines.push(`| ${row.join(' | ')} |`);
    return lines.join('\n');
  };
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.textContent.replace(/\s+/g, ' ').trim();
        if (text) blocks.push(escapeBlockStart(escapeMd(text)));
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) {
        const text = inline(child).trim();
        if (text) blocks.push(`${'#'.repeat(Number(tag[1]))} ${text}`);
        continue;
      }
      if (tag === 'p') {
        const text = inline(child).trim();
        if (text) blocks.push(escapeBlockStart(text));
        continue;
      }
      if (tag === 'blockquote') {
        const text = inline(child).trim();
        if (text) blocks.push(text.split('\n').map((line) => `> ${line}`).join('\n'));
        continue;
      }
      if (tag === 'pre') {
        const text = child.textContent.replace(/\n$/, '');
        blocks.push(`\`\`\`\n${text}\n\`\`\``);
        continue;
      }
      if (tag === 'hr') { blocks.push('---'); continue; }
      if (tag === 'ul' || tag === 'ol') { blocks.push(list(child, tag === 'ol')); continue; }
      if (tag === 'table') { const text = table(child); if (text) blocks.push(text); continue; }
      if (tag === 'br') { blocks.push(''); continue; }
      if (tag === 'div' || tag === 'section' || tag === 'article') { walk(child); continue; }
      const text = inline(child).trim();
      if (text) blocks.push(escapeBlockStart(text));
    }
  };
  walk(root);
  return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

function renderEditorAttachments() {
  const wrap = $('#editorAttachments');
  wrap.innerHTML = '';
  wrap.hidden = state.editorAttachments.length === 0;
  state.editorAttachments.forEach((file, index) => {
    const tile = document.createElement('div');
    tile.className = 'att';
    if (file.image) {
      const img = document.createElement('img');
      img.src = file.data || (file.existing ? fileUrl(file.name) : '');
      img.alt = file.name;
      tile.appendChild(img);
    } else {
      const icon = document.createElement('span');
      icon.className = 'att-icon';
      icon.textContent = (file.name.split('.').pop() || 'FILE').toUpperCase().slice(0, 4);
      tile.appendChild(icon);
    }
    const text = document.createElement('span');
    text.className = 'att-text';
    const name = document.createElement('span');
    name.className = 'att-name';
    name.textContent = file.name;
    const meta = document.createElement('span');
    meta.className = 'att-size';
    meta.textContent = file.existing ? '已有附件' : formatSize(file.size || 0);
    text.append(name, meta);
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'att-x';
    x.setAttribute('aria-label', '移除 ' + file.name);
    x.textContent = '✕';
    x.addEventListener('click', () => {
      state.editorAttachments.splice(index, 1);
      renderEditorAttachments();
    });
    tile.append(text, x);
    wrap.appendChild(tile);
  });
}

async function addEditorFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  for (const file of files) {
    if (file.size > 25 * 1024 * 1024) {
      toast(`${file.name} 超过 25 MB`, true);
      continue;
    }
    try {
      const data = await readAsDataUrl(file);
      state.editorAttachments.push({
        name: file.name,
        size: file.size,
        image: /^image\//.test(file.type) || /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(file.name),
        data,
      });
      renderEditorAttachments();
    } catch {
      toast(`${file.name} 读取失败`, true);
    }
  }
}

function setReaderReading(card) {
  $('#readerTitle').hidden = false;
  $('#readerMeta').hidden = false;
  $('#readerBody').hidden = false;
  $('#readerAttachments').hidden = !(card.attachments && card.attachments.length);
  $('#readerTags').hidden = !(card.tags && card.tags.length);
  $('#readerEditor').hidden = true;
  $('#readerEdit').hidden = false;
  $('#readerDelete').hidden = false;
  $('#readerReveal').hidden = false;
  $('#readerType').textContent = card.legacy ? `旧卡${card.type ? ' / ' + card.type : ''}` : '卡片';
}

function applyEditorCommand(cmd) {
  const editor = $('#editorContent');
  editor.focus();
  if (cmd === 'bold' || cmd === 'italic') {
    document.execCommand(cmd);
    return;
  }
  if (cmd === 'ul') {
    document.execCommand('insertUnorderedList');
    return;
  }
  const current = String(document.queryCommandValue('formatBlock') || '').toLowerCase();
  const block = (value) => document.execCommand('formatBlock', false, value);
  if (cmd === 'h2') { block(current === 'h2' ? 'p' : 'h2'); return; }
  if (cmd === 'quote') { block(current === 'blockquote' ? 'p' : 'blockquote'); return; }
  if (cmd === 'code') { block(current === 'pre' ? 'p' : 'pre'); return; }
  if (cmd === 'link') {
    const url = window.prompt('链接地址');
    if (!url) return;
    if (document.execCommand('createLink', false, url)) return;
    document.execCommand('insertText', false, url);
  }
}

function openEditor(card) {
  state.editorCard = card;
  state.editorAttachments = (card.attachments || []).map((f) => ({
    name: f.name,
    image: f.image,
    url: f.url,
    existing: true,
  }));
  $('#editorTitle').value = card.title || '';
  state.editorTags = [...(card.tags || [])];
  if (editorTagPicker) editorTagPicker.refresh();
  const content = stripAttachmentTokens(card.content || '');
  $('#editorContent').innerHTML = content ? mdToHtml(content) : '';
  renderEditorAttachments();
  $('#readerTitle').hidden = true;
  $('#readerMeta').hidden = true;
  $('#readerBody').hidden = true;
  $('#readerAttachments').hidden = true;
  $('#readerTags').hidden = true;
  $('#readerEdit').hidden = true;
  $('#readerDelete').hidden = true;
  $('#readerReveal').hidden = true;
  $('#readerEditor').hidden = false;
  $('#readerType').textContent = '编辑卡片';
  $('#editorContent').focus();
}

function cancelEditor() {
  const card = state.editorCard || state.readerCard;
  state.editorCard = null;
  state.editorAttachments = [];
  if (card) {
    setReaderReading(card);
    openCard(card.path);
  }
}

async function saveEditor() {
  const card = state.editorCard;
  if (!card) return;
  const content = htmlToMarkdown($('#editorContent')).trim();
  if (!content) {
    toast('内容不能为空');
    $('#editorContent').focus();
    return;
  }
  const btn = $('#editorSave');
  btn.disabled = true;
  try {
    const title = $('#editorTitle').value.trim();
    const tags = [...state.editorTags];
    const keep = state.editorAttachments.filter((f) => f.existing).map((f) => f.name);
    const files = state.editorAttachments.filter((f) => !f.existing && f.data).map((f) => ({ name: f.name, data: f.data }));
    const res = await api('api/card/update', {
      method: 'POST',
      body: JSON.stringify({ path: card.path, title, content, tags, keep, files }),
    });
    state.editorCard = null;
    await loadState({ quiet: true });
    // 改了标题文件会跟着改名，用服务端返回的新路径打开
    await openCard((res.card && res.card.path) || card.path);
    toast('已保存');
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function openCard(rel) {
  try {
    const card = await api('api/card?path=' + encodeURIComponent(rel));
    state.readerPath = rel;
    state.readerCard = card;
    state.editorCard = null;
    resetReaderDelete();
    setReaderReading(card);
    $('#readerTitle').textContent = card.title || '（无标题）';
    const meta = $('#readerMeta');
    meta.innerHTML = '';
    const fields = [
      ['更新', formatUpdated(card)],
      ...(card.legacy && card.status ? [['状态', card.status]] : []),
      ...card.tags.map((t) => ['标签', t]),
    ].filter(([, v]) => v);
    for (const [label, value] of fields) {
      const chip = document.createElement('span');
      chip.className = 'meta-chip';
      chip.innerHTML = `${escapeHtml(label)} <b>${escapeHtml(value)}</b>`;
      meta.appendChild(chip);
    }
    const tags = $('#readerTags');
    tags.innerHTML = '';
    tags.hidden = !(card.tags && card.tags.length);
    if (card.tags && card.tags.length) tags.appendChild(tagStrip(card.tags));
    $('#readerBody').innerHTML = mdToHtml(String(card.content || card.body || ''));
    renderReaderAttachments(card.attachments || []);
    const reader = $('#reader');
    reader.setAttribute('aria-hidden', 'false');
    document.body.classList.add('reader-open');
    const panel = $('.reader-panel');
    if (panel) panel.scrollTop = 0;
  } catch (err) {
    toast(err.message, true);
  }
}

function renderReaderAttachments(files) {
  const wrap = $('#readerAttachments');
  wrap.innerHTML = '';
  wrap.hidden = !files.length;
  if (!files.length) return;
  const title = document.createElement('div');
  title.className = 'reader-att-title';
  title.textContent = `附件 · ${files.length}`;
  wrap.appendChild(title);
  wrap.appendChild(attachmentStrip(files));
}

let readerDeleteArmed = false;
let readerDeleteTimer = null;

function resetReaderDelete() {
  readerDeleteArmed = false;
  clearTimeout(readerDeleteTimer);
  const btn = $('#readerDelete');
  if (btn) {
    btn.textContent = '删除';
    btn.classList.remove('is-danger');
    btn.disabled = false;
    btn.title = '';
  }
}

function closeReader() {
  $('#reader').setAttribute('aria-hidden', 'true');
  document.body.classList.remove('reader-open');
  state.readerPath = '';
  state.readerCard = null;
  state.editorCard = null;
  state.editorAttachments = [];
  $('#readerEditor').hidden = true;
  resetReaderDelete();
}

/* ---------------- Markdown ---------------- */

function inlineMd(text) {
  const code = [];
  let out = text.replace(/`([^`]+)`/g, (_, c) => {
    code.push(`<code>${c}</code>`);
    return `\u0000C${code.length - 1}\u0000`;
  });

  // 反斜杠转义（\* \[ \# …）：先换成占位符，最后还原成字面字符
  const escaped = [];
  out = out.replace(/\\([\\`*_[\]#>+\-.!|~])/g, (_, ch) => {
    escaped.push(ch);
    return `\u0000E${escaped.length - 1}\u0000`;
  });

  // 注意：text 在 mdToHtml 里已经整体 escapeHtml 过，这里的名称不能再转义一次（否则 & 显示成 &amp;）
  out = out.replace(/!\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g, (_, name) => {
    const n = name.trim();
    if (/\.(png|jpe?g|gif|webp|avif|svg)$/i.test(n)) {
      return `<img class="md-img" src="${escapeHtml(fileUrl(unescapeHtml(n)))}" alt="${n}">`;
    }
    return `<span class="file-chip">⌁ ${n}</span>`;
  });

  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    const safe = /^(https?:|mailto:|#|\/)/i.test(href) ? href : '#';
    return `<a href="${safe}" target="_blank" rel="noopener">${label}</a>`;
  });

  out = out.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, name, alias) => {
    const label = alias || name;
    const n = name.trim();
    if (/\.(png|jpe?g|gif|webp|avif|svg|pdf|csv|md|txt|xlsx?)$/i.test(n)) {
      return `<span class="file-chip">⌁ ${n}</span>`;
    }
    return `<a class="wikilink" data-name="${n}">${label.trim()}</a>`;
  });

  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[\s(（])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/\u0000C(\d+)\u0000/g, (_, i) => code[Number(i)]);
  out = out.replace(/\u0000E(\d+)\u0000/g, (_, i) => escaped[Number(i)]);
  return out;
}

function mdToHtml(markdown) {
  const source = escapeHtml(String(markdown || ''));
  const codeBlocks = [];
  const lines = source.replace(/```([\s\S]*?)```/g, (_, body) => {
    codeBlocks.push(`<pre><code>${body.replace(/^\n/, '')}</code></pre>`);
    return `\u0000CODE${codeBlocks.length - 1}\u0000`;
  }).split('\n');

  const html = [];
  let listType = '';
  let paragraph = [];
  let quote = [];
  let table = [];

  const flushList = () => { if (listType) { html.push(`</${listType}>`); listType = ''; } };
  const flushParagraph = () => {
    if (paragraph.length) { html.push(`<p>${inlineMd(paragraph.join('\n')).replace(/\n/g, '<br>')}</p>`); paragraph = []; }
  };
  const flushQuote = () => {
    if (quote.length) { html.push(`<blockquote>${quote.map((q) => `<p>${inlineMd(q)}</p>`).join('')}</blockquote>`); quote = []; }
  };
  const flushTable = () => {
    if (!table.length) return;
    const rows = table.map((r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
    if (rows.length >= 2) {
      const head = rows[0].map((c) => `<th>${inlineMd(c)}</th>`).join('');
      const body = rows.slice(2).map((r) => `<tr>${r.map((c) => `<td>${inlineMd(c)}</td>`).join('')}</tr>`).join('');
      html.push(`<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`);
    }
    table = [];
  };
  const flushAll = () => { flushList(); flushParagraph(); flushQuote(); flushTable(); };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) { flushAll(); continue; }

    if (/^\u0000CODE\d+\u0000$/.test(trimmed)) { flushAll(); html.push(trimmed); continue; }

    const heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (heading) { flushAll(); html.push(`<h${heading[1].length}>${inlineMd(heading[2])}</h${heading[1].length}>`); continue; }

    if (/^([-*_])\1{2,}$/.test(trimmed)) { flushAll(); html.push('<hr>'); continue; }

    if (trimmed.startsWith('|')) {
      flushList(); flushParagraph(); flushQuote();
      table.push(trimmed);
      continue;
    }
    flushTable();

    if (trimmed.startsWith('>')) {
      flushList(); flushParagraph();
      quote.push(trimmed.replace(/^>\s?/, ''));
      continue;
    }
    flushQuote();

    const ul = trimmed.match(/^[-*]\s+(.*)$/);
    if (ul) {
      flushParagraph();
      if (listType !== 'ul') { flushList(); html.push('<ul>'); listType = 'ul'; }
      const content = ul[1].replace(/^\[([ xX])\]\s*/, (_, mark) => (mark === ' ' ? '☐ ' : '☑ '));
      html.push(`<li>${inlineMd(content)}</li>`);
      continue;
    }
    const ol = trimmed.match(/^\d+\.\s+(.*)$/);
    if (ol) {
      flushParagraph();
      if (listType !== 'ol') { flushList(); html.push('<ol>'); listType = 'ol'; }
      html.push(`<li>${inlineMd(ol[1])}</li>`);
      continue;
    }
    flushList();
    paragraph.push(trimmed);
  }
  flushAll();

  return html.join('\n').replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeBlocks[Number(i)]);
}

/* ---------------- 搜索 ---------------- */

let searchTimer = null;
let searchSeq = 0;

function openSearch() {
  $('#searchModal').hidden = false;
  const input = $('#searchInput');
  input.value = '';
  clearTimeout(searchTimer);
  searchSeq++;
  $('#searchResults').innerHTML = '<p class="search-idle">输入关键词。卡片按标题与正文匹配，收件箱按原文匹配。</p>';
  setTimeout(() => input.focus(), 30);
}

function closeSearch() {
  $('#searchModal').hidden = true;
}

async function runSearch(query) {
  // 只渲染最后一次输入的结果：先发的请求可能后回来，覆盖掉更新的结果
  const seq = ++searchSeq;
  if (!query.trim()) {
    $('#searchResults').innerHTML = '<p class="search-idle">输入关键词。卡片按标题与正文匹配，收件箱按原文匹配。</p>';
    return;
  }
  try {
    const res = await api('api/search?q=' + encodeURIComponent(query));
    if (seq !== searchSeq || $('#searchModal').hidden) return;
    const box = $('#searchResults');
    box.innerHTML = '';
    if (!res.cards.length && !res.entries.length) {
      box.innerHTML = '<p class="search-idle">没有找到。换个词试试。</p>';
      return;
    }
    if (res.cards.length) {
      const title = document.createElement('div');
      title.className = 'search-group-title';
      title.textContent = `卡片 · ${res.cards.length}`;
      box.appendChild(title);
      res.cards.forEach((card) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'search-hit';
        b.innerHTML = `<span class="sh-title">${escapeHtml(card.title || '（无标题）')}</span><span class="sh-meta">${escapeHtml(cardLabel(card))} · ${escapeHtml(card.path)}</span><span class="sh-snippet">${escapeHtml(card.excerpt || '')}</span>`;
        b.addEventListener('click', () => { closeSearch(); openCard(card.path); });
        box.appendChild(b);
      });
    }
    if (res.entries.length) {
      const title = document.createElement('div');
      title.className = 'search-group-title';
      title.textContent = `收件箱 · ${res.entries.length}`;
      box.appendChild(title);
      res.entries.forEach((entry) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'search-hit';
        b.innerHTML = `<span class="sh-title">${escapeHtml((entry.title || entry.content || '').split('\n')[0])}</span><span class="sh-meta">${escapeHtml(entry.date)} ${escapeHtml(entry.time)} · ${escapeHtml(entry.path || '')}</span>`;
        b.addEventListener('click', () => {
          closeSearch();
          setView('inbox');
          requestAnimationFrame(() => {
            const el = document.querySelector(`[data-key="${entry.date} ${entry.time}"]`);
            if (!el) return;
            el.scrollIntoView({ block: 'center' });
            el.classList.add('is-flash');
            setTimeout(() => el.classList.remove('is-flash'), 1800);
          });
        });
        box.appendChild(b);
      });
    }
  } catch (err) {
    toast(err.message, true);
  }
}

/* ---------------- 主题 / 时钟 / 事件 ---------------- */

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme === 'night' ? 'night' : 'day');
  localStorage.setItem('wb_theme', theme);
  $('#themeBtn').textContent = theme === 'night' ? '☾' : '☀';
}

/* ---------------- 宿主主题 ---------------- */

/* 嵌在 DSH 面板里时，把 DSH 的主题色桥接过来，让底色和宿主连成一片。
   单独打开（wb gui）时走上面的纸面主题。 */
const HOST_TOKENS = {
  bg: '--dsw-alias-bg-base',
  text: '--dsw-alias-label-primary',
  text2: '--dsw-alias-label-secondary',
  text3: '--dsw-alias-label-tertiary',
  border1: '--dsw-alias-border-l1',
  border2: '--dsw-alias-border-l2',
  border3: '--dsw-alias-border-l3',
};

function colorToRgb(raw) {
  const value = String(raw || '').trim();
  const fn = value.match(/^rgba?\(([^)]+)\)$/i);
  if (fn) {
    const parts = fn[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) return parts.slice(0, 3);
    return null;
  }
  const hex = value.replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(hex)) return [...hex].map((c) => parseInt(c + c, 16));
  if (/^[0-9a-f]{6}$/i.test(hex)) return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return null;
}

function isDarkColor(raw) {
  const rgb = colorToRgb(raw);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}

/* iframe 背后真正显示的颜色：从宿主容器往外找第一层不透明的底色 */
function backdropColor(frame) {
  const visible = (value) => Boolean(value) && value !== 'transparent' && !/^rgba\(0,\s*0,\s*0,\s*0\)$/.test(value);
  try {
    let el = frame.parentElement;
    while (el) {
      const bg = getComputedStyle(el).backgroundColor;
      if (visible(bg)) return bg;
      el = el.parentElement;
    }
    const root = getComputedStyle(frame.ownerDocument.documentElement).backgroundColor;
    return visible(root) ? root : '';
  } catch {
    return '';
  }
}

function dshTokens() {
  const frame = window.frameElement;
  if (window.parent === window || !frame) return null;
  let styles;
  try { styles = getComputedStyle(frame); } catch { return null; }
  const pick = (name) => (styles.getPropertyValue(name) || '').trim();
  const bg = backdropColor(frame) || pick(HOST_TOKENS.bg);
  if (!bg) return null;
  const dark = isDarkColor(bg);
  return {
    bg,
    text: pick(HOST_TOKENS.text) || (dark ? '#f9fafb' : '#0f1115'),
    text2: pick(HOST_TOKENS.text2) || (dark ? '#cfd3d6' : '#61666b'),
    text3: pick(HOST_TOKENS.text3) || (dark ? '#adb2b8' : '#81858c'),
    border1: pick(HOST_TOKENS.border1) || (dark ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.04)'),
    border2: pick(HOST_TOKENS.border2) || (dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.1)'),
    border3: pick(HOST_TOKENS.border3) || (dark ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.16)'),
  };
}

const HOST_VARS = ['--dsh-bg', '--dsh-text', '--dsh-text-2', '--dsh-text-3', '--dsh-border-1', '--dsh-border-2', '--dsh-border-3'];

function applyHostTheme() {
  const root = document.documentElement;
  const tokens = dshTokens();
  if (!tokens) {
    if (root.dataset.host === 'dsh') {
      root.removeAttribute('data-host');
      for (const name of HOST_VARS) root.style.removeProperty(name);
    }
    return false;
  }
  root.dataset.host = 'dsh';
  root.dataset.theme = isDarkColor(tokens.bg) ? 'night' : 'day';
  const values = {
    '--dsh-bg': tokens.bg,
    '--dsh-text': tokens.text,
    '--dsh-text-2': tokens.text2,
    '--dsh-text-3': tokens.text3,
    '--dsh-border-1': tokens.border1,
    '--dsh-border-2': tokens.border2,
    '--dsh-border-3': tokens.border3,
  };
  for (const [name, value] of Object.entries(values)) root.style.setProperty(name, value);
  return true;
}

function initHostTheme() {
  const frame = window.frameElement;
  if (!applyHostTheme() || !frame) return;
  const sync = () => requestAnimationFrame(applyHostTheme);
  try {
    const doc = frame.ownerDocument;
    const observer = new MutationObserver(sync);
    observer.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme', 'data-mode', 'data-color-scheme'],
    });
    if (doc.body) {
      observer.observe(doc.body, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-theme', 'data-mode', 'data-color-scheme'],
      });
    }
  } catch { /* 跨域时读不到宿主，保持自己的主题 */ }
  try {
    window.parent.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', sync);
  } catch { /* 同上 */ }
}

function initTheme() {
  const param = new URLSearchParams(location.search).get('theme');
  if (param === 'night' || param === 'day') { applyTheme(param); return; }
  const saved = localStorage.getItem('wb_theme');
  if (saved) { applyTheme(saved); return; }
  applyTheme(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day');
}

/* 页头名称：点一下就地改名，回车保存，Esc 取消。录入、收件箱、卡片三个模块共用。 */
function initTitleEdit() {
  for (const view of Object.keys(VIEW_TITLES)) bindTitleEdit(view);
}

function bindTitleEdit(view) {
  const cfg = VIEW_TITLES[view];
  const el = $(cfg.el);
  if (!el) return;
  let saving = false;

  const setMode = (on) => {
    if (on) el.setAttribute('contenteditable', 'plaintext-only');
    else el.removeAttribute('contenteditable');
    el.classList.toggle('is-editing', on);
    el.title = on ? '回车保存 · Esc 取消' : '点击修改名称';
  };

  const start = () => {
    if (el.isContentEditable || saving) return;
    setMode(true);
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  };

  const commit = async () => {
    if (!el.isContentEditable) return;
    const current = viewTitle(view);
    const next = el.textContent.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);
    setMode(false);
    if (!next) {
      el.textContent = current;
      toast('名称不能为空', true);
      return;
    }
    if (next === current) { el.textContent = current; return; }
    saving = true;
    try {
      const res = await api('api/settings', { method: 'POST', body: JSON.stringify({ [cfg.key]: next }) });
      const saved = res.settings && res.settings[cfg.key];
      // 旧版服务端不认识这个字段时不会回传它，先存在本机
      if (!saved) throw new Error('服务端未保存');
      if (state.settings) state.settings[cfg.key] = saved;
      applyViewTitle(view, saved);
      cacheTitle(view, saved);
      toast('名称已更新');
    } catch {
      // 服务端还没有这个设置时（例如 DSH 尚未重启），先存在本机
      applyViewTitle(view, next);
      cacheTitle(view, next);
      toast('名称已保存在本机');
    } finally {
      saving = false;
    }
  };

  el.addEventListener('click', start);
  el.addEventListener('keydown', (e) => {
    if (!el.isContentEditable) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); start(); }
      return;
    }
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();   // 只取消改名，不要连带关掉阅读器 / 工作台
      el.textContent = viewTitle(view);
      setMode(false);
      el.blur();
    }
  });
  el.addEventListener('blur', () => { if (el.isContentEditable) commit(); });
  el.addEventListener('input', () => {
    if (el.textContent.length > TITLE_MAX) {
      const text = el.textContent.slice(0, TITLE_MAX);
      el.textContent = text;
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
  });
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const text = (e.clipboardData || window.clipboardData).getData('text') || '';
    document.execCommand('insertText', false, text.replace(/\s+/g, ' ').slice(0, TITLE_MAX));
  });
}

function initDrag() {
  let depth = 0;
  const overlay = $('#dropOverlay');
  const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');

  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    overlay.hidden = false;
    $('#composer').classList.add('is-dragging');
  });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) { overlay.hidden = true; $('#composer').classList.remove('is-dragging'); }
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    $('#composer').classList.remove('is-dragging');
    if (e.dataTransfer.files && e.dataTransfer.files.length) addIncomingFiles(e.dataTransfer.files);
  });
}

function editorIsOpen() {
  const editor = $('#readerEditor');
  return Boolean(editor && !editor.hidden);
}

/* 粘贴 / 拖入的文件：正在编辑卡片时挂到编辑器上，否则挂到录入框。
   原来一律进录入框——编辑卡片时粘贴的截图会跑到被遮住的录入页里。 */
function addIncomingFiles(files) {
  if (editorIsOpen()) return addEditorFiles(files);
  return addFiles(files);
}

function bindEvents() {
  $('#composer').addEventListener('submit', submitCapture);
  $('#promoteCancel').addEventListener('click', () => {
    setPromoteFrom(null);
    toast('不再关联收件箱条目，创建卡片后原条目保留');
  });
  $('#editCancel').addEventListener('click', () => { resetComposer(); toast('已取消编辑'); });

  $$('.kind').forEach((btn) => btn.addEventListener('click', () => setKind(btn.dataset.kind)));

  $('#pickBtn').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', (e) => {
    addFiles(e.target.files);
    e.target.value = '';
  });

  document.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    const files = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length) { e.preventDefault(); addIncomingFiles(files); }
  });

  $('#themeBtn').addEventListener('click', () => applyTheme(state.theme === 'night' ? 'day' : 'night'));
  $('#refreshBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.classList.add('is-spinning');
    btn.addEventListener('animationend', () => btn.classList.remove('is-spinning'), { once: true });
    await loadState();
  });
  $('#searchBtn').addEventListener('click', openSearch);

  $$('[data-close-reader]').forEach((el) => el.addEventListener('click', closeReader));
  $$('[data-close-search]').forEach((el) => el.addEventListener('click', closeSearch));
  $('#readerReveal').addEventListener('click', () => state.readerPath && revealFile(state.readerPath));

  $('#readerEdit').addEventListener('click', () => {
    if (state.readerCard) openEditor(state.readerCard);
  });

  $('#editorAddFile').addEventListener('click', () => $('#editorFileInput').click());
  $('#editorFileInput').addEventListener('change', (e) => {
    addEditorFiles(e.target.files);
    e.target.value = '';
  });
  $('#editorSave').addEventListener('click', saveEditor);
  $('#editorCancel').addEventListener('click', cancelEditor);
  $('#editorContent').addEventListener('click', (e) => {
    const link = e.target.closest('a[href]');
    if (link) e.preventDefault();
  });

  $$('#readerEditor [data-cmd]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => applyEditorCommand(btn.dataset.cmd));
  });

  $('#readerDelete').addEventListener('click', async () => {
    const card = state.readerCard;
    if (!card) return;
    const btn = $('#readerDelete');
    if (!readerDeleteArmed) {
      readerDeleteArmed = true;
      btn.textContent = '确认删除';
      btn.classList.add('is-danger');
      btn.title = '再点一次确认，会同时清理这张卡片的附件副本';
      readerDeleteTimer = setTimeout(resetReaderDelete, 3000);
      return;
    }
    clearTimeout(readerDeleteTimer);
    readerDeleteArmed = false;
    btn.disabled = true;
    btn.textContent = '删除中';
    try {
      const res = await api('api/card/delete', {
        method: 'POST',
        body: JSON.stringify({ path: card.path }),
      });
      const cleaned = res.attachments && res.attachments.length;
      closeReader();
      await loadState({ quiet: true });
      toast(cleaned ? `已删除卡片，清理附件 ${cleaned} 个` : '已删除卡片');
    } catch (err) {
      toast(err.message, true);
      resetReaderDelete();
    }
  });



  $('#searchInput').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    const value = e.target.value;
    searchTimer = setTimeout(() => runSearch(value), 180);
  });

  document.addEventListener('click', (e) => {
    if (e.target.closest('#editorContent')) return;
    const link = e.target.closest('.wikilink');
    if (!link) return;
    const name = link.dataset.name;
    const card = state.cards.find((c) => c.title === name || c.title.includes(name));
    if (card) openCard(card.path);
    else toast(`没有找到「${name}」这张卡片`);
  });

  window.addEventListener('keydown', (e) => {
    const meta = e.metaKey || e.ctrlKey;
    const editing = !$('#readerEditor').hidden;
    if (meta && e.key === 'Enter') {
      e.preventDefault();
      if (editing) saveEditor();
      else submitCapture(new Event('submit'));
    }
    if (meta && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#searchModal').hidden ? openSearch() : closeSearch(); }
    if (e.key === 'Escape') {
      if (editing) { e.preventDefault(); cancelEditor(); return; }
      closeSearch(); closeReader();
    }
  });

  window.addEventListener('hashchange', () => setView(location.hash.replace(/^#\//, '')));
}

function initBackLink() {
  const params = new URLSearchParams(location.search);
  if (params.get('from') !== 'dsh') return;
  const link = $('#backToDsh');
  if (!link) return;

  const sameOrigin = (value) => {
    try {
      const parsed = new URL(value);
      if (parsed.origin !== location.origin || parsed.username || parsed.password) return null;
      return parsed;
    } catch {
      return null;
    }
  };
  const here = location.href;
  let target = null;
  const back = sameOrigin(params.get('back') || '');
  if (back && back.href !== here) target = back.href;
  if (!target) {
    const referrer = sameOrigin(document.referrer);
    if (referrer && referrer.href !== here) target = referrer.href;
  }

  link.hidden = false;
  link.addEventListener('click', (event) => {
    event.preventDefault();
    if (target) { window.location.assign(target); return; }
    if (window.history.length > 1) { window.history.back(); return; }
    window.location.assign('/');
  });
}

function initEmbeddedClose() {
  if (new URLSearchParams(location.search).get('embedded') !== '1') return;
  const close = () => {
    closeSearch();
    closeReader();
    try { window.parent.postMessage({ type: 'workbench:close' }, location.origin); } catch { /* not embedded */ }
  };
  const button = $('#closeEmbedded');
  if (button) {
    button.hidden = false;
    button.addEventListener('click', close);
  }
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    // 正在编辑卡片时，Esc 只退出编辑（交给下面的全局处理），不能连带关掉阅读器丢弃修改
    if (editorIsOpen()) return;
    // 正在改页头名称时，Esc 只取消改名
    if (document.activeElement && document.activeElement.isContentEditable) return;
    close();
  }, true);
}

async function init() {
  initTheme();
  initHostTheme();
  initBackLink();
  initEmbeddedClose();
  initDrag();
  initTitleEdit();
  bindEvents();
  setupTagPickers();
  renderAttachments();
  setKind(state.kind);
  updateComposerLabel();
  renderStats();
  const params = new URLSearchParams(location.search);
  const route = location.hash.replace(/^#\//, '');
  setView(route || 'capture');
  await loadState();
  const deepCard = params.get('card');
  if (deepCard) openCard(deepCard);
  if (params.has('token') || params.has('theme') || params.has('card')) {
    history.replaceState(null, '', location.pathname + location.hash);
  }
  setInterval(renderStats, 30000);   // 只更新时钟，不拉数据
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    applyHostTheme();
    refreshQuietly({ minAge: 3000 });
  });
  window.addEventListener('focus', () => {
    applyHostTheme();
    refreshQuietly({ minAge: 3000 });
  });
}

init();
