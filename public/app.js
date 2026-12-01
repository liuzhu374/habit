import { renderRich, renderInline, plainInline, enhance } from './render.js';
import { SAMPLES } from './samples.js';
import { buildList } from './listing.js';

// 安卓版没有内置服务器：数据读写由 native.js 在本地完成；Mac 版走 HTTP
const native = window.Capacitor?.isNativePlatform?.() ? await import('./native.js').then((m) => m.init()) : null;

const main = document.getElementById('main');
const fileInput = document.getElementById('file-input');
const dialog = document.getElementById('dialog');

// ---------- 小工具 ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const stripExt = (name) => name.replace(/\.[^.]+$/, '');

async function api(url, { method = 'GET', body } = {}) {
  if (native) return native.request(method, url, body);
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
  return data;
}

async function upload(file) {
  if (native) return native.upload(file);
  const res = await fetch('/api/upload', {
    method: 'POST',
    headers: { 'X-Filename': encodeURIComponent(file.name || 'pasted.png'), 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '上传失败');
  return data;
}

const embedMarkdown = ({ url, name, kind }) => (kind === 'pdf' ? `[📄 ${name}](${url})` : `![${stripExt(name)}](${url})`);

let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

const COLORS = ['sky', 'grape', 'mint', 'amber', 'coral', 'rose'];
function subjectColor(subject) {
  let h = 0;
  for (const ch of subject) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}
const subjectChip = (s) => (s ? `<span class="chip c-${subjectColor(s)}">${esc(s)}</span>` : '');

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return '夜深了 🌙';
  if (h < 11) return '早上好 ☀️';
  if (h < 14) return '中午好 🌤';
  if (h < 18) return '下午好 🍵';
  return '晚上好 🌙';
}

// ---------- 路由 ----------

let viewId = 0; // 防止快速切换页面时，旧请求的结果覆盖新页面
let keyHandler = null;
let dropHandler = null;
let prevHash = '#/';
let currentHash = location.hash || '#/';
let idleSince = 0; // “今日”页处于可安全刷新的状态（未翻开）的起始时间

const APP = new URLSearchParams(location.search).get('app'); // mac / win / 空（浏览器、安卓）
const IS_MAC = APP === 'mac' || (!APP && /Mac/.test(navigator.platform));
if (APP === 'mac') document.body.classList.add('mac-app');
if (native) document.body.classList.add('android-app');

// 窗口一直开着（或 App 留在后台）、隔了很久再切回来时，重新挑一条
const refreshIfIdle = () => {
  if (!idleSince || Date.now() - idleSince <= 30 * 60_000) return;
  session.skip = []; // 隔了这么久算新的一次：之前跳过的、忘了的都可以再出现
  route();
};
window.addEventListener('focus', refreshIfIdle);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && refreshIfIdle());

function route() {
  prevHash = currentHash;
  currentHash = location.hash || '#/';
  keyHandler = dropHandler = null;
  idleSince = 0;
  document.body.classList.remove('wide');
  const v = ++viewId;
  let m;
  let page;
  if ((m = currentHash.match(/^#\/review\/(\w+)$/))) page = showToday(v, { id: m[1] });
  else if (currentHash === '#/library') page = showLibrary(v);
  else if ((m = currentHash.match(/^#\/edit\/(\w+)$/))) page = showEditor(v, m[1] === 'new' ? null : m[1]);
  else page = showToday(v);
  page.catch((err) => {
    console.error(err);
    main.innerHTML = `<article class="card empty"><div class="emoji">🙈</div><h2>出了点小问题</h2><p>${esc(err.message)}</p>
      <div class="actions"><button class="btn ghost" onclick="location.reload()">刷新试试</button></div></article>`;
  });
}

function setNav(name) {
  for (const a of document.querySelectorAll('[data-nav]')) a.classList.toggle('on', a.dataset.nav === name);
}

window.addEventListener('hashchange', route);

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest('input, textarea, select, dialog')) return;
  keyHandler?.(e);
});

// 拖拽文件：资料库页 = 导入，编辑页 = 插入
let dragTimer;
document.addEventListener('dragover', (e) => {
  if (!dropHandler || !e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  document.body.classList.add('dragging');
  clearTimeout(dragTimer);
  dragTimer = setTimeout(() => document.body.classList.remove('dragging'), 120);
});
document.addEventListener('drop', (e) => {
  if (!dropHandler || !e.dataTransfer.files.length) return;
  e.preventDefault();
  document.body.classList.remove('dragging');
  dropHandler([...e.dataTransfer.files], e);
});

// ---------- 今日 ----------

const REASONS = {
  relearn: ['上次忘了', 'rose', '上次没想起来，这次再试一次'],
  due: ['到期复习', 'coral', '它快要从记忆里溜走了，趁现在抓住它'],
  new: ['新内容', 'sky', '今天来认识一位新朋友'],
  ahead: ['提前巩固', 'mint', '到期的都复习完啦，再加固一条'],
  manual: ['手动复习', 'grape', '你亲自挑的这一条'],
};

const RATES = [
  [1, '😵‍💫', '忘了', 'rose'],
  [2, '🤔', '模糊', 'amber'],
  [3, '😎', '记得', 'mint'],
];

const CHEERS = {
  1: ['没关系，忘记也是记忆的一部分', '再见一次，就更熟一点', '下次一定认出它'],
  2: ['差一点点，已经在路上了', '模糊也是进步', '再磨一磨就亮了'],
  3: ['记得牢牢的！', '大脑 +1 ✨', '稳稳拿下', '又进步了一点 🌱'],
};

const session = { skip: [] }; // 本次打开里“换一个”跳过的、答“忘了”的内容

function hello(stats, line = '开始学习之前，先热热身') {
  return `<section class="hello">
    <h1>${greeting()}</h1>
    <p>${line}</p>
    <div class="pills">
      <span class="pill">🔥 连续<b>${stats.streak}</b>天</span>
      <span class="pill">共<b>${stats.total}</b>条</span>
    </div>
  </section>`;
}

async function showToday(v, { id } = {}) {
  setNav('today');
  const data = await api(id ? `/api/today?id=${id}` : `/api/today?skip=${session.skip.join(',')}`);
  if (v !== viewId) return;
  if (!data.item) return renderEmpty(v, data.stats);
  if (session.skip.includes(data.item.id)) session.skip = []; // 全都跳过一轮了，重新开始
  renderReview(v, data);
}

function renderReview(v, { item, reason, previews, stats }) {
  const [label, color, line] = REASONS[reason];
  main.innerHTML = `${hello(stats, line)}
    <article class="card review">
      <div class="card-top"><span class="chip c-${color}">${label}</span>${subjectChip(item.subject)}</div>
      <h2 class="title">${renderInline(item.title)}</h2>
      ${item.prompt ? `<p class="prompt">${renderInline(item.prompt)}</p>` : ''}
      <div class="front-hint">
        <div class="think">💭</div>
        <p>先别急着翻——在脑海里或草稿纸上把它完整回想一遍</p>
        <button class="btn primary big" data-act="reveal">翻开看看</button>
      </div>
      <div class="answer rich" hidden></div>
      <div class="rate" hidden>
        <p class="rate-q">刚才回想得怎么样？</p>
        <div class="rate-btns">
          ${RATES.map(([g, face, text, c]) => `
            <button class="rate-btn c-${c}" data-rate="${g}">
              <span class="face">${face}</span><b>${text}</b><small>${g === 1 ? '下次优先复习' : `${previews[g]}后再见`}</small>
            </button>`).join('')}
        </div>
      </div>
      ${reason === 'manual' ? '' : '<footer class="card-foot"><button class="link" data-act="skip">换一个</button></footer>'}
    </article>`;

  const card = main.querySelector('.review');
  enhance(card.querySelector('.title'));
  if (item.prompt) enhance(card.querySelector('.prompt'));
  idleSince = Date.now();
  let revealed = false;
  let busy = false;

  const reveal = () => {
    if (revealed) return;
    revealed = true;
    idleSince = 0;
    card.querySelector('.front-hint').remove();
    const answer = card.querySelector('.answer');
    answer.innerHTML = item.content.trim() ? renderRich(item.content) : '<p class="muted">这条还没有写内容，去资料库里补充一下吧。</p>';
    enhance(answer);
    answer.hidden = false;
    card.querySelector('.rate').hidden = false;
  };

  const rate = async (g) => {
    if (!revealed || busy) return;
    busy = true;
    try {
      const res = await api('/api/review', { method: 'POST', body: { id: item.id, rating: g } });
      if (g === 1) session.skip.push(item.id); // 忘了的这条下次再来，这一次不马上重考
      if (v === viewId) renderDone(v, g, res);
    } catch (err) {
      busy = false;
      toast(err.message);
    }
  };

  const skip = () => {
    session.skip.push(item.id);
    showToday(v);
  };

  card.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act], [data-rate]');
    if (!t) return;
    if (t.dataset.rate) rate(Number(t.dataset.rate));
    else if (t.dataset.act === 'reveal') reveal();
    else if (t.dataset.act === 'skip') skip();
  });

  keyHandler = (e) => {
    if (!revealed && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); reveal(); }
    else if (revealed && ['1', '2', '3'].includes(e.key)) rate(Number(e.key));
  };
}

function renderDone(v, g, { next, stats }) {
  const color = RATES[g - 1][3];
  main.innerHTML = `${hello(stats, '这一条搞定了')}
    <article class="card done">
      <div class="burst c-${color}">${g === 1 ? '↺' : '✓'}</div>
      <h2>${pick(CHEERS[g])}</h2>
      <p>${g === 1 ? '下次打开时，它会<b>第一个</b>来找你' : `下次见面：<b>${next}后</b>`}</p>
      <div class="actions">
        <button class="btn ghost" data-act="more">再来一个<kbd>N</kbd></button>
        <button class="btn primary" data-act="finish">去学习吧 →</button>
      </div>
    </article>`;
  idleSince = Date.now();
  const more = () => { location.hash === '#/' ? showToday(v) : (location.hash = '#/'); };
  const finish = () => renderFinish(v, stats);
  main.querySelector('.done').addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'more') more();
    if (act === 'finish') finish();
  });
  keyHandler = (e) => {
    if (e.key === 'n' || e.key === 'N') more();
    if (e.key === 'Enter') finish();
  };
}

function renderFinish(v, stats) {
  main.innerHTML = `
    <article class="card done" style="margin-top:40px">
      <div class="burst c-sky">🎯</div>
      <h2>热身完毕，开始专注吧！</h2>
      <p>今天已复习 <b>${stats.reviewedToday}</b> 条 · 连续打卡 <b>${stats.streak}</b> 天</p>
      <div class="actions"><button class="link" data-act="more">再复习一个</button></div>
    </article>`;
  main.querySelector('[data-act="more"]').addEventListener('click', () => {
    location.hash === '#/' ? showToday(v) : (location.hash = '#/');
  });
  keyHandler = null;
  idleSince = Date.now();
}

function renderEmpty(v, stats) {
  const allPaused = stats.total > 0;
  main.innerHTML = `${allPaused ? hello(stats) : ''}
    <article class="card empty">
      <div class="emoji">🌱</div>
      <h2>${allPaused ? '所有内容都暂停复习了' : '还没有要复习的内容'}</h2>
      <p>${allPaused
        ? '去资料库恢复几条，或者添加新的内容吧。'
        : '把想记住的公式、定理证明、知识点放进来。每次学习前打开 Habit，它会按照记忆曲线挑出这一次最该复习的那一条。'}</p>
      <div class="actions">
        <a class="btn primary" href="#/edit/new">添加第一条</a>
        ${allPaused ? '<a class="btn ghost" href="#/library">去资料库</a>' : '<button class="btn ghost" data-act="samples">先放几条示例看看</button>'}
      </div>
    </article>`;
  main.querySelector('[data-act="samples"]')?.addEventListener('click', async () => {
    await api('/api/items', { method: 'POST', body: { items: SAMPLES } });
    toast('放好了 4 条示例 ✨');
    showToday(v);
  });
}

// ---------- 资料库 ----------

const lib = {
  query: '',
  subject: '',
  subjects: [],
  groups: [],
  open: new Set(), // 展开着的分组；只记在内存里，重新打开 App 时全部折叠
  shut: new Set(), // 搜索 / 筛选时分组会自动展开，这里记下被手动收起的
  selecting: false,
  selected: new Set(),
  newInGroup: '', // 在分组里点“＋”新建时，新卡片默认放进这个分组
};

function itemRow(i) {
  const m = i.meta.mastery;
  const meter = m === null ? '<span class="meter"></span>'
    : `<span class="meter" title="当前记忆度 ${m}%"><i class="${m < 60 ? 'bad' : m < 85 ? 'low' : ''}" style="width:${m}%"></i></span>`;
  const cls = i.paused ? '' : i.meta.state === 'due' ? 'hot' : i.meta.state === 'new' ? 'new' : '';
  const picked = lib.selecting && lib.selected.has(i.id);
  return `<li><a class="row ${i.paused ? 'paused' : ''} ${picked ? 'picked' : ''}" href="#/edit/${i.id}" data-id="${i.id}">
    ${lib.selecting ? `<span class="check ${picked ? 'on' : ''}" aria-hidden="true"></span>` : ''}
    <div class="row-main"><span class="row-title">${renderInline(i.title)}</span>${subjectChip(i.subject)}</div>
    <div class="row-side">${meter}<span class="due-label ${cls}">${i.meta.dueLabel}</span></div>
  </a></li>`;
}

function groupRow(g, open) {
  const name = esc(g.name);
  const due = g.items.filter((i) => !i.paused && i.meta.state === 'due').length;
  const picked = g.items.filter((i) => lib.selected.has(i.id)).length;
  const check = picked === g.items.length ? 'on' : picked ? 'some' : '';
  return `<li class="group ${open ? 'open' : ''}">
    <div class="row group-head">
      ${lib.selecting ? `<button class="check ${check}" data-act="pick-group" data-group="${name}" aria-label="选中整组"></button>` : ''}
      <button class="group-toggle" data-act="toggle-group" data-group="${name}" aria-expanded="${open}">
        <span class="caret" aria-hidden="true"></span>
        <span class="group-name">${name}</span>
        <span class="group-count">${g.items.length} 条</span>
      </button>
      <div class="row-side">
        ${due ? `<span class="chip c-coral">${due} 待复习</span>` : ''}
        ${lib.selecting ? '' : `<a class="icon-btn" href="#/edit/new" data-act="new-in-group" data-group="${name}" title="在这个分组里新建">＋</a>
          <button class="icon-btn" data-act="edit-group" data-group="${name}" title="重命名或解散分组">⋯</button>`}
      </div>
    </div>
    ${open ? `<ul class="list group-items">${g.items.map(itemRow).join('')}</ul>` : ''}
  </li>`;
}

function settingsPanel(s, dataDir) {
  return `<details class="card settings">
    <summary>设置与备份</summary>
    <div class="body">
      <label class="setting"><span>每天最多引入几条新内容<small>到期的内容总是优先，没有到期内容时才会出现新内容</small></span>
        <input type="number" name="newPerDay" min="0" max="50" value="${s.newPerDay}"></label>
      <label class="setting"><span>目标记忆率（%）<small>越高复习越频繁；推荐 90</small></span>
        <input type="number" name="retention" min="70" max="97" value="${Math.round(s.retention * 100)}"></label>
      <div class="setting"><span>备份<small>每天自动备份一份（保留 14 天）；也可以手动导出 / 恢复</small></span>
        <span style="display:flex;gap:8px">${native
          ? '<button class="btn ghost" data-act="export">导出</button>'
          : '<a class="btn ghost" href="/api/export" download>导出</a>'}<button class="btn ghost" data-act="restore">恢复</button></span></div>
      ${native ? '' : `<div class="setting"><span>数据位置<small>${esc(dataDir)}</small></span>
        <button class="btn ghost" data-act="open-data">${IS_MAC ? '在访达中打开' : '打开文件夹'}</button></div>`}
    </div>
  </details>`;
}

async function showLibrary(v) {
  setNav('library');
  const data = await api('/api/items');
  if (v !== viewId) return;
  const { items, settings } = data;
  lib.subjects = data.subjects;
  lib.groups = data.groups;
  lib.selecting = false;
  lib.selected.clear();
  main.innerHTML = `<div class="library">
    <section class="lib-head">
      <h1>资料库<span class="count">${items.length} 条</span></h1>
      <div class="btns">
        <button class="btn ghost" data-act="import">导入文件</button>
        <a class="btn primary" href="#/edit/new">＋ 新建</a>
      </div>
    </section>
    <div class="filters">
      <input class="search" type="search" placeholder="搜索标题、科目、分组或内容…" value="${esc(lib.query)}">
      <div class="toolbar">
        ${data.subjects.length > 1 ? `<div class="chips">
          <button class="chip" data-subject="">全部</button>
          ${data.subjects.map((s) => `<button class="chip c-${subjectColor(s)}" data-subject="${esc(s)}">${esc(s)}</button>`).join('')}
        </div>` : ''}
        ${items.length ? `<div class="tool-right">
          <div class="seg" role="group" aria-label="排序方式">
            <button data-sort="review" title="最该复习的排在最前">复习顺序</button>
            <button data-sort="alpha" title="按标题首字母排序">A→Z</button>
          </div>
          <button class="btn ghost small" data-act="select">选择</button>
        </div>` : ''}
      </div>
    </div>
    <ul class="list"></ul>
    ${settingsPanel(settings, data.dataDir)}
    <div class="select-bar" hidden>
      <span>已选 <b class="n">0</b> 条</span>
      <button class="link" data-act="select-all">全选</button>
      <span class="spacer"></span>
      <button class="btn ghost small" data-act="ungroup">移出分组</button>
      <button class="btn primary small" data-act="to-group">放进分组…</button>
      <button class="link" data-act="select-done">完成</button>
    </div>
    <div class="drop-hint">松手即可导入 ✨</div>
  </div>`;

  if (!data.subjects.includes(lib.subject)) lib.subject = '';
  const root = main.querySelector('.library');
  const listEl = main.querySelector('.list');
  const bar = main.querySelector('.select-bar');
  let shown = [];
  let filtering = false;
  const isOpen = (name) => (filtering ? !lib.shut.has(name) : lib.open.has(name));

  const draw = () => {
    const q = lib.query.trim().toLowerCase();
    filtering = Boolean(q || lib.subject);
    shown = items.filter((i) => (!lib.subject || i.subject === lib.subject)
      && (!q || `${i.title}\n${i.subject}\n${i.group || ''}\n${i.prompt}\n${i.content}`.toLowerCase().includes(q)));
    for (const c of main.querySelectorAll('[data-subject]')) c.classList.toggle('on', c.dataset.subject === lib.subject);
    for (const b of main.querySelectorAll('[data-sort]')) b.classList.toggle('on', b.dataset.sort === settings.librarySort);
    listEl.innerHTML = buildList(shown, settings.librarySort)
      .map((e) => (e.type === 'group' ? groupRow(e, isOpen(e.name)) : itemRow(e.item))).join('')
      || `<li class="list-empty">${items.length ? '没有找到匹配的内容' : '还是空的——点“新建”，或者把 .md / 图片 / PDF 拖进窗口'}</li>`;
    root.classList.toggle('selecting', lib.selecting);
    bar.hidden = !lib.selecting;
    bar.querySelector('.n').textContent = lib.selected.size;
    bar.querySelector('[data-act="select-all"]').textContent = shown.length && shown.every((i) => lib.selected.has(i.id)) ? '全不选' : '全选';
    for (const b of bar.querySelectorAll('.btn')) b.disabled = !lib.selected.size;
  };
  draw();

  const setSelecting = (on) => {
    lib.selecting = on;
    lib.selected.clear();
    draw();
  };
  const toggleAll = (list) => {
    const all = list.every((i) => lib.selected.has(i.id));
    for (const i of list) all ? lib.selected.delete(i.id) : lib.selected.add(i.id);
    draw();
  };
  const groupMembers = (name) => shown.filter((i) => i.group === name);
  const regroup = async (ids, group) => {
    await api('/api/groups/assign', { method: 'POST', body: { ids, group } });
    toast(group ? `已放进「${group}」` : `已移出分组`);
    if (v === viewId) showLibrary(v);
  };

  main.querySelector('.search').addEventListener('input', (e) => {
    lib.query = e.target.value;
    lib.shut.clear();
    draw();
  });
  root.addEventListener('click', async (e) => {
    // 选择模式下点卡片 = 勾选，而不是打开
    const row = lib.selecting && e.target.closest('[data-id]');
    if (row) {
      e.preventDefault();
      lib.selected.has(row.dataset.id) ? lib.selected.delete(row.dataset.id) : lib.selected.add(row.dataset.id);
      return draw();
    }
    const t = e.target.closest('[data-subject], [data-sort], [data-act]');
    if (!t) return;
    const { act, group } = t.dataset;
    try {
      if (t.dataset.subject !== undefined) { lib.subject = t.dataset.subject; lib.shut.clear(); draw(); }
      else if (t.dataset.sort) {
        settings.librarySort = t.dataset.sort;
        draw();
        await api('/api/settings', { method: 'PUT', body: { librarySort: settings.librarySort } });
      }
      else if (act === 'toggle-group') {
        const set = filtering ? lib.shut : lib.open;
        set.has(group) ? set.delete(group) : set.add(group);
        draw();
      }
      else if (act === 'pick-group') toggleAll(groupMembers(group));
      else if (act === 'new-in-group') lib.newInGroup = group;
      else if (act === 'edit-group') await editGroup(v, group);
      else if (act === 'select') setSelecting(true);
      else if (act === 'select-done') setSelecting(false);
      else if (act === 'select-all') toggleAll(shown);
      else if (act === 'ungroup') await regroup([...lib.selected], '');
      else if (act === 'to-group') {
        const name = await askGroup(lib.selected.size);
        if (name) await regroup([...lib.selected], name);
      }
      else if (act === 'import') chooseFiles('.md,.markdown,.txt,.png,.jpg,.jpeg,.gif,.webp,.pdf', (files) => importFiles(v, files));
      else if (act === 'restore') chooseFiles('.json', (files) => importFiles(v, files));
      else if (act === 'open-data') await api('/api/open-data', { method: 'POST' });
      else if (act === 'export') await native.exportBackup();
    } catch (err) { toast(err.message); }
  });
  main.querySelector('.settings').addEventListener('change', async (e) => {
    const { name, value } = e.target;
    if (!name) return;
    try {
      const res = await api('/api/settings', { method: 'PUT', body: { [name]: name === 'retention' ? Number(value) / 100 : Number(value) } });
      e.target.value = name === 'retention' ? Math.round(res.settings.retention * 100) : res.settings[name];
      toast('设置已保存');
    } catch (err) { toast(err.message); }
  });
  keyHandler = (e) => { if (e.key === 'Escape' && lib.selecting) setSelecting(false); };
  dropHandler = (files) => importFiles(v, files);
}

// ---------- 弹窗 ----------

/**
 * 打开一个表单弹窗。唯一的提交按钮是主操作（回车即触发）；
 * 其他按钮写成 data-close="动作名"。返回 { action, form }，取消或按 Esc 时返回 null。
 */
function ask(html) {
  dialog.innerHTML = `<form method="dialog">${html}</form>`;
  dialog.returnValue = '';
  const form = dialog.querySelector('form');
  form.addEventListener('click', (e) => {
    const b = e.target.closest('[data-close]');
    if (b) dialog.close(b.dataset.close);
  });
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      const action = dialog.returnValue;
      resolve(action && action !== 'cancel' ? { action, form } : null);
    }, { once: true });
  });
}

const options = (id, values) => `<datalist id="${id}">${values.map((s) => `<option value="${esc(s)}">`).join('')}</datalist>`;

async function askGroup(count) {
  const res = await ask(`<h2>把 ${count} 条放进分组</h2>
    <label class="field"><span>分组名称 <small>· 输入新名字就会新建一个分组</small></span>
      <input class="text" name="group" list="group-options" placeholder="例如：Daily Derivation" maxlength="80" required autofocus></label>
    ${options('group-options', lib.groups)}
    <div class="actions" style="justify-content:flex-end">
      <button type="button" class="btn ghost" data-close="cancel">取消</button>
      <button class="btn primary" value="ok">放进去</button>
    </div>`);
  return res?.form.group.value.trim() || null;
}

async function editGroup(v, name) {
  const res = await ask(`<h2>分组</h2>
    <label class="field"><span>名称 <small>· 改成另一个分组的名字，两个分组会合并</small></span>
      <input class="text" name="group" value="${esc(name)}" maxlength="80" required autofocus></label>
    <p class="muted" style="font-size:14px;margin:0">解散分组后，里面的卡片都会保留，只是不再放在一起。</p>
    <div class="actions" style="justify-content:space-between">
      <button type="button" class="btn danger" data-close="dissolve">解散分组</button>
      <span style="display:flex;gap:8px">
        <button type="button" class="btn ghost" data-close="cancel">取消</button>
        <button class="btn primary" value="ok">保存</button>
      </span>
    </div>`);
  if (!res) return;
  const to = res.action === 'dissolve' ? '' : res.form.group.value.trim();
  if (to === name) return;
  await api('/api/groups/rename', { method: 'POST', body: { from: name, to } });
  if (lib.open.delete(name) && to) lib.open.add(to);
  toast(to ? `已改名为「${to}」` : '分组已解散，卡片都还在');
  if (v === viewId) showLibrary(v);
}

function chooseFiles(accept, onPick) {
  // 安卓的文件选择器认不出 .md 这类扩展名，会把文件全部变灰；交给导入逻辑自己筛选
  fileInput.accept = native ? (accept.split(',').every((a) => /^\.(png|jpe?g|gif|webp)$/.test(a)) ? 'image/*' : '') : accept;
  fileInput.value = '';
  fileInput.onchange = () => fileInput.files.length && onPick([...fileInput.files]);
  fileInput.click();
}

/** 一个 .md 文件里的每个一级标题（# 标题）都会成为一条内容；没有一级标题时整个文件算一条。 */
function parseMarkdown(text, fallbackTitle) {
  const parts = text.split(/^# +(.+)$/m);
  if (parts.length < 3) return [{ title: fallbackTitle, content: text.trim() }];
  const out = parts[0].trim() ? [{ title: fallbackTitle, content: parts[0].trim() }] : [];
  for (let i = 1; i < parts.length; i += 2) out.push({ title: parts[i].trim(), content: (parts[i + 1] || '').trim() });
  return out;
}

async function importFiles(v, files) {
  try {
    let restored = false;
    const drafts = [];
    for (const f of files) {
      if (/\.json$/i.test(f.name)) {
        const res = await api('/api/import', { method: 'POST', body: JSON.parse(await f.text()) });
        toast(`已恢复备份：新增 ${res.added} 条，共 ${res.total} 条`);
        restored = true;
      } else if (/\.(md|markdown|txt)$/i.test(f.name)) {
        drafts.push(...parseMarkdown(await f.text(), stripExt(f.name)));
      } else if (/\.(png|jpe?g|gif|webp|pdf)$/i.test(f.name)) {
        drafts.push({ title: stripExt(f.name), file: f });
      }
    }
    if (!drafts.length) {
      if (!restored) toast('没有可导入的文件（支持 .md .txt、图片、PDF）');
      else if (v === viewId) showLibrary(v);
      return;
    }
    const target = await askImportTarget(drafts);
    if (!target) return;
    for (const d of drafts) if (d.file) d.content = embedMarkdown(await upload(d.file));
    await api('/api/items', { method: 'POST', body: { items: drafts.map((d) => ({ title: d.title, ...target, content: d.content })) } });
    toast(`导入了 ${drafts.length} 条 🎉`);
    if (v === viewId) showLibrary(v);
  } catch (err) {
    toast(err.message);
  }
}

async function askImportTarget(drafts) {
  const res = await ask(`<h2>导入 ${drafts.length} 条内容</h2>
    <ul>${drafts.slice(0, 100).map((d) => `<li>${esc(d.title)}</li>`).join('')}</ul>
    <div class="two-even">
      <label class="field"><span>科目 <small>· 可留空</small></span>
        <input class="text" name="subject" list="import-subjects" placeholder="例如：概率论" value="${esc(lib.subject)}"></label>
      <label class="field"><span>分组 <small>· 可留空</small></span>
        <input class="text" name="group" list="import-groups" placeholder="例如：Daily Derivation" maxlength="80"></label>
    </div>
    ${options('import-subjects', lib.subjects)}${options('import-groups', lib.groups)}
    <div class="actions" style="justify-content:flex-end">
      <button type="button" class="btn ghost" data-close="cancel">取消</button>
      <button class="btn primary" value="ok">导入</button>
    </div>`);
  return res && { subject: res.form.subject.value.trim(), group: res.form.group.value.trim() };
}

// ---------- 编辑 ----------

async function showEditor(v, id) {
  setNav('library');
  document.body.classList.add('wide');
  const data = await api('/api/items');
  if (v !== viewId) return;
  const group = id ? '' : lib.newInGroup;
  lib.newInGroup = '';
  // 在分组里新建时，科目默认和组里其他卡片一样
  const subject = lib.subject || (group && data.items.find((i) => i.group === group)?.subject) || '';
  const item = id ? data.items.find((i) => i.id === id) : { title: '', subject, group, prompt: '', content: '', paused: false };
  if (!item) {
    main.innerHTML = '<article class="card empty"><div class="emoji">🔍</div><h2>找不到这条内容</h2><div class="actions"><a class="btn ghost" href="#/library">回资料库</a></div></article>';
    return;
  }
  const back = () => { location.hash = /^#\/(library|review\/\w+)?$/.test(prevHash) ? prevHash : '#/library'; };

  main.innerHTML = `
    <section class="editor-head">
      <h1>${id ? '编辑' : '新建内容'}</h1>
      <a class="link" href="#/library">← 返回资料库</a>
    </section>
    <form class="card editor" autocomplete="off">
      <div class="field">
        <label for="title-input"><span>标题 <small>· 可以用 $…$ 写公式，也可以放图片</small></span></label>
        <input class="text title-input" id="title-input" name="title" placeholder="例如：$N(\\mu,\\sigma^2)$ 的概率密度函数" value="${esc(item.title)}">
        <div class="tools">
          <button type="button" class="link" data-act="title-image">🖼 给标题加图片</button>
          <span>也可以把截图粘贴或拖到标题框里</span>
        </div>
      </div>
      <div class="three">
        <label class="field"><span>科目</span>
          <input class="text" name="subject" list="subject-list" placeholder="例如：概率论" value="${esc(item.subject)}"></label>
        <label class="field"><span>分组 <small>· 可选</small></span>
          <input class="text" name="group" list="group-list" placeholder="例如：Daily Derivation" maxlength="80" value="${esc(item.group)}"></label>
        <label class="field"><span>回想提示 <small>· 可选，翻开之前显示</small></span>
          <input class="text" name="prompt" placeholder="例如：写出密度函数、期望和方差" value="${esc(item.prompt)}"></label>
      </div>
      ${options('subject-list', data.subjects)}${options('group-list', data.groups)}
      <div class="field">
        <span>内容 <small>· 支持 Markdown 和 LaTeX：行内 $x^2$，独立公式 $$\\int_0^1 f(x)\\,dx$$</small></span>
        <div class="split">
          <textarea class="text" name="content" placeholder="把要记住的东西写在这里……">${esc(item.content)}</textarea>
          <div class="preview rich"></div>
        </div>
        <div class="tools">
          <button type="button" class="link" data-act="attach">📎 插入图片 / PDF</button>
          <span>也可以直接粘贴截图，或把文件拖进来</span>
        </div>
      </div>
      <div class="editor-foot">
        ${id ? `<button type="button" class="btn danger" data-act="delete">删除</button>
          <button type="button" class="btn ghost" data-act="pause">${item.paused ? '恢复复习' : '暂停复习'}</button>
          ${item.srs ? '<button type="button" class="btn ghost" data-act="reset">重置进度</button>' : ''}` : ''}
        <span class="spacer"></span>
        <button type="button" class="btn ghost" data-act="cancel">取消</button>
        <button type="submit" class="btn primary">保存<kbd>${IS_MAC ? '⌘S' : 'Ctrl+S'}</kbd></button>
      </div>
      ${item.srs ? `<p class="meta-line">已复习 ${item.srs.reps} 次 · 忘记 ${item.srs.lapses} 次 · 当前记忆度 ${item.meta.mastery}% · 下次：${item.meta.dueLabel}
        · <a class="link" href="#/review/${id}">现在复习一次 →</a></p>` : ''}
    </form>`;

  const form = main.querySelector('form');
  const textarea = form.content;
  const preview = form.querySelector('.preview');
  let dirty = false;
  let timer;

  const drawPreview = () => {
    const title = form.title.value.trim();
    const prompt = form.prompt.value.trim();
    const head = title || prompt
      ? `<div class="pv-head">${title ? `<div class="pv-title">${renderInline(title)}</div>` : ''}${prompt ? `<div class="pv-prompt">${renderInline(prompt)}</div>` : ''}</div>`
      : '';
    preview.innerHTML = head + (textarea.value.trim() ? renderRich(textarea.value) : '');
    enhance(preview, { embedPdf: false });
  };
  drawPreview();
  if (!id) form.title.focus();

  form.addEventListener('input', () => {
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(drawPreview, 150);
  });

  const insertFiles = async (files) => {
    const ok = files.filter((f) => /^image\/|\/pdf$/.test(f.type) || /\.(png|jpe?g|gif|webp|pdf)$/i.test(f.name));
    if (!ok.length) return toast('只能插入图片或 PDF');
    try {
      for (const f of ok) {
        toast(`正在上传 ${f.name || '图片'}…`);
        const md = embedMarkdown(await upload(f));
        const { selectionStart: s, selectionEnd: e2 } = textarea;
        const pad = s > 0 && textarea.value[s - 1] !== '\n' ? '\n' : '';
        textarea.setRangeText(`${pad}${md}\n`, s, e2, 'end');
      }
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      toast('已插入 ✨');
    } catch (err) { toast(err.message); }
  };

  // 标题里的图片以 ![](/uploads/xxx.png) 的形式插在光标处，和公式一样可以与文字混排
  const insertTitleImages = async (files) => {
    const ok = files.filter((f) => /^image\//.test(f.type) || /\.(png|jpe?g|gif|webp)$/i.test(f.name));
    if (!ok.length) return toast('标题里只能放图片');
    const input = form.title;
    try {
      for (const f of ok) {
        toast(`正在上传 ${f.name || '图片'}…`);
        const { url } = await upload(f);
        const { selectionStart: s, selectionEnd: e2, value } = input;
        const pad = s > 0 && !/\s/.test(value[s - 1]) ? ' ' : '';
        input.setRangeText(`${pad}![](${url})`, s, e2, 'end');
      }
      input.dispatchEvent(new Event('input', { bubbles: true }));
      toast('已插入 ✨');
    } catch (err) { toast(err.message); }
  };

  const pasteInto = (el, handler) => el.addEventListener('paste', (e) => {
    const files = [...e.clipboardData.files];
    if (!files.length) return;
    e.preventDefault();
    handler(files);
  });
  pasteInto(textarea, insertFiles);
  pasteInto(form.title, insertTitleImages);
  dropHandler = (files, e) => (e?.target?.closest?.('[name=title]') ? insertTitleImages(files) : insertFiles(files));

  const save = async () => {
    const body = { title: form.title.value, subject: form.subject.value, group: form.group.value, prompt: form.prompt.value, content: textarea.value };
    if (!body.title.trim()) { form.title.focus(); return toast('先给它起个标题吧'); }
    try {
      if (id) await api(`/api/items/${id}`, { method: 'PUT', body });
      else await api('/api/items', { method: 'POST', body });
      dirty = false;
      toast('已保存 ✨');
      back();
    } catch (err) { toast(err.message); }
  };

  form.addEventListener('submit', (e) => { e.preventDefault(); save(); });
  form.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); save(); }
  });

  form.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    const act = btn?.dataset.act;
    if (!act) return;
    try {
      if (act === 'attach') chooseFiles('.png,.jpg,.jpeg,.gif,.webp,.pdf', insertFiles);
      if (act === 'title-image') chooseFiles('.png,.jpg,.jpeg,.gif,.webp', insertTitleImages);
      if (act === 'cancel' && (!dirty || confirm('放弃没保存的修改？'))) back();
      if (act === 'delete' && confirm(`确定删除「${plainInline(item.title)}」吗？`)) {
        await api(`/api/items/${id}`, { method: 'DELETE' });
        toast('已删除');
        location.hash = '#/library';
      }
      if (act === 'pause') {
        item.paused = !item.paused;
        await api(`/api/items/${id}`, { method: 'PUT', body: { paused: item.paused } });
        btn.textContent = item.paused ? '恢复复习' : '暂停复习';
        toast(item.paused ? '已暂停，它不会再出现在“今日”里' : '已恢复复习');
      }
      if (act === 'reset' && confirm('重置后，这条会当作新内容重新开始记忆。确定吗？')) {
        await api(`/api/items/${id}/reset`, { method: 'POST' });
        toast('已重置');
        form.querySelector('.meta-line')?.remove();
        btn.remove();
      }
    } catch (err) { toast(err.message); }
  });
}

route();
