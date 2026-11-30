/* Kitab — free ebook reader (PWA). No build step; epub.js + JSZip loaded before this file. */
{
'use strict';
const VERSION = '1.4.0';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = encodeURIComponent;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hashStr = s => { let h = 5381; for (const c of String(s)) h = ((h << 5) + h + c.charCodeAt(0)) >>> 0; return h.toString(36); };
const hue = s => parseInt(hashStr(s), 36) % 360;

/* ------------------------------------------------------------------ storage */
const LS = {
  get(k, d) { try { const v = localStorage.getItem('kitab.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('kitab.' + k, JSON.stringify(v)); } catch {} }
};

const DB = (() => {
  let p;
  const open = () => p ||= new Promise((res, rej) => {
    const r = indexedDB.open('kitab', 1);
    r.onupgradeneeded = () => { const db = r.result; db.createObjectStore('books', { keyPath: 'id' }); db.createObjectStore('files'); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const run = async (store, mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => res(req ? req.result : undefined);
      t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('aborted'));
    });
  };
  return {
    all: () => run('books', 'readonly', s => s.getAll()),
    get: id => run('books', 'readonly', s => s.get(id)),
    put: b => run('books', 'readwrite', s => s.put(b)),
    getFile: id => run('files', 'readonly', s => s.get(id)),
    putFile: (id, buf) => run('files', 'readwrite', s => s.put(buf, id)),
    del: async id => { await run('books', 'readwrite', s => s.delete(id)); await run('files', 'readwrite', s => s.delete(id)); }
  };
})();

const settings = Object.assign({
  font: 'literata', size: 100, spacing: 1.5, margin: 'm', theme: 'white', columns: 'auto',
  proxy: '', translateTo: 'fr', sort: 'recent', filter: 'all', storeLang: ['fr', 'en'], storeSource: 'picks'
}, LS.get('settings', {}));
const save = () => LS.set('settings', settings);
if (!settings.v2) { if (settings.font === 'iowan') settings.font = 'literata'; settings.v2 = 1; save(); }

/* ------------------------------------------------------------------ ui helpers */
let toastT;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}
function openSheet(el) { $('#scrim').hidden = false; el.hidden = false; }
function closeSheets() { $('#scrim').hidden = true; $$('.sheet,.panel').forEach(s => s.hidden = true); }
$('#scrim').addEventListener('click', closeSheets);

function genCover(title, author) {
  return `<div class="gen" style="--h:${hue(title)}"><span class="t">${esc(title)}</span><span class="a">${esc(author)}</span></div>`;
}

/* ------------------------------------------------------------------ network */
async function netFetch(url, { viaProxy = false } = {}) {
  const proxied = () => {
    if (!settings.proxy) throw new Error('blocked');
    return fetch(settings.proxy.replace(/\/+$/, '') + '/?url=' + enc(url));
  };
  if (!navigator.onLine) throw new Error('offline');
  let r;
  if (!viaProxy) {
    try { r = await fetch(url); } catch (e) { r = null; }
    if (r && r.ok) return r;
  }
  if (settings.proxy || viaProxy) {
    const pr = await proxied();
    if (pr.ok) return pr;
    throw new Error('HTTP ' + pr.status);
  }
  throw new Error(r ? 'HTTP ' + r.status : 'blocked');
}

async function readWithProgress(res, onP) {
  const total = +res.headers.get('content-length') || 0;
  if (!res.body || !res.body.getReader) return res.arrayBuffer();
  const reader = res.body.getReader(); const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    onP(total ? got / total : null, got);
  }
  const out = new Uint8Array(got); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out.buffer;
}

/* ------------------------------------------------------------------ books */
async function addBook(buf, extra = {}) {
  const head = new Uint8Array(buf.slice(0, 2));
  if (head[0] !== 0x50 || head[1] !== 0x4b) throw new Error('not-epub');
  const book = ePub(buf);
  let md = {}, cover = null;
  try {
    await book.opened;
    md = await book.loaded.metadata;
    const u = await book.coverUrl();
    if (u) cover = await (await fetch(u)).blob();
  } catch (e) { console.warn('metadata', e); }
  try { await Promise.race([book.ready, sleep(4000)]); } catch {}
  try { book.destroy(); } catch {}
  const title = (extra.title || md.title || 'Untitled').trim();
  const author = (extra.author || md.creator || 'Unknown author').trim();
  const id = extra.id || 'local:' + hashStr(title + '|' + author + '|' + buf.byteLength);
  const old = await DB.get(id);
  const rec = Object.assign({
    id, title, author, lang: String(md.language || extra.lang || '').slice(0, 2).toLowerCase(),
    source: extra.source || 'import', page: extra.page || '', addedAt: Date.now(), lastOpened: 0,
    cfi: null, percent: 0, status: 'new', bookmarks: [], locations: null, cover: null, size: buf.byteLength
  }, old || {}, { title, author, size: buf.byteLength });
  rec.cover = cover || (old && old.cover) || null;
  if (!rec.cover && extra.coverUrl) {
    try { rec.cover = await (await netFetch(extra.coverUrl)).blob(); } catch {}
  }
  await DB.putFile(id, buf);
  await DB.put(rec);
  return rec;
}

$('#file-import').addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = '';
  let ok = 0;
  for (const f of files) {
    try {
      const buf = await f.arrayBuffer();
      const head = new Uint8Array(buf.slice(0, 5));
      const isPdf = String.fromCharCode(...head) === '%PDF-' || /\.pdf$/i.test(f.name);
      if (isPdf) {
        toast(`Converting “${f.name}”…`, 600000);
        const r = await pdfToEpub(buf, f.name, msg => toast(`${f.name}: ${msg}`, 600000));
        await addBook(r.epub, { title: r.title, author: r.author, source: 'pdf' });
        if (r.mode === 'pages') toast('This PDF is a scan, so its pages were kept as pictures (no resizing of text).', 6000);
      } else {
        toast(`Importing “${f.name}”…`, 8000);
        await addBook(buf, {});
      }
      ok++;
    } catch (err) {
      console.error(err);
      toast(/not-epub/.test(err.message) ? `“${f.name}” is not an EPUB or PDF file.` : `“${f.name}” could not be imported: ${err.message}`, 6000);
      await sleep(2500);
    }
  }
  if (ok) { await sleep(400); toast(ok === 1 ? 'Book added to your library' : `${ok} books added`); }
  go('library');
});

/* ------------------------------------------------------------------ navigation */
let current = 'library';
function go(view) {
  current = view;
  for (const v of ['library', 'store', 'settings']) $('#view-' + v).hidden = v !== view;
  $$('.tabbar button').forEach(b => b.classList.toggle('on', b.dataset.go === view));
  if (location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
  if (view === 'library') renderLibrary();
  if (view === 'store' && !storeLoaded) storeSearch();
  if (view === 'settings') renderSettings();
  window.scrollTo(0, 0);
}
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]');
  if (g) go(g.dataset.go);
});

/* ------------------------------------------------------------------ library */
let coverURLs = [];
async function renderLibrary() {
  let books = [];
  try { books = await DB.all(); } catch (e) { toast('Storage is not available in this browser mode.'); }
  $('#lib-sort').value = settings.sort;
  $$('#lib-filter button').forEach(b => b.classList.toggle('on', b.dataset.v === settings.filter));
  const all = books.length;
  renderHero(books);
  if (settings.filter !== 'all') books = books.filter(b => b.status === settings.filter);
  const by = {
    recent: (a, b) => (b.lastOpened || b.addedAt) - (a.lastOpened || a.addedAt),
    title: (a, b) => a.title.localeCompare(b.title),
    author: (a, b) => sortName(a.author).localeCompare(sortName(b.author)) || a.title.localeCompare(b.title)
  }[settings.sort];
  books.sort(by);
  coverURLs.forEach(u => URL.revokeObjectURL(u)); coverURLs = [];
  $('#lib-empty').hidden = all > 0;
  const grid = $('#lib-grid');
  grid.innerHTML = all && !books.length ? `<p class="hint">No books in this filter.</p>` : books.map((b, i) => {
    const pct = Math.round((b.percent || 0) * 100);
    let src = '';
    if (b.cover instanceof Blob) { src = URL.createObjectURL(b.cover); coverURLs.push(src); }
    return `<article class="card">
      <button class="cover" data-open="${i}" aria-label="Open ${esc(b.title)}">
        ${src ? `<img src="${src}" alt="">` : genCover(b.title, b.author)}
        ${b.status === 'new' ? '<span class="badge">New</span>' : ''}
      </button>
      <div class="cmeta"><div class="t">${esc(b.title)}</div><div class="a">${esc(b.author)}</div></div>
      <div class="cfoot">
        ${b.status === 'finished' ? '<small>Finished</small><span style="flex:1"></span>' : b.status === 'new' ? '<span style="flex:1"></span>' : `<div class="bar"><span style="width:${pct}%"></span></div><small>${pct}%</small>`}
        <button class="more" data-menu="${i}" aria-label="More options for ${esc(b.title)}"><svg><use href="#i-more"/></svg></button>
      </div>
    </article>`;
  }).join('');
  grid.onclick = e => {
    const o = e.target.closest('[data-open]'); if (o) return openBook(books[+o.dataset.open].id);
    const m = e.target.closest('[data-menu]'); if (m) return bookMenu(books[+m.dataset.menu]);
  };
}
const sortName = n => { const p = String(n).trim().split(/\s+/); return (p.length > 1 ? p[p.length - 1] + ' ' : '') + p.join(' '); };
$('#lib-sort').addEventListener('change', e => { settings.sort = e.target.value; save(); renderLibrary(); });
$('#lib-filter').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; settings.filter = b.dataset.v; save(); renderLibrary(); });

let heroURL = '';
function renderHero(books) {
  const h = $('#lib-hero');
  const cur = books.filter(b => b.status === 'reading' && b.lastOpened).sort((a, b) => b.lastOpened - a.lastOpened)[0];
  if (heroURL) { URL.revokeObjectURL(heroURL); heroURL = ''; }
  if (!cur) { h.hidden = true; h.innerHTML = ''; return; }
  if (cur.cover instanceof Blob) heroURL = URL.createObjectURL(cur.cover);
  const pct = Math.round((cur.percent || 0) * 100);
  h.innerHTML = `<button class="cover hero-cover" data-resume aria-label="Resume ${esc(cur.title)}">${heroURL ? `<img src="${heroURL}" alt="">` : genCover(cur.title, cur.author)}</button>
    <div class="hero-txt">
      <p class="hero-k">Continue reading</p>
      <h2>${esc(cur.title)}</h2>
      <p class="hero-a">${esc(cur.author)}</p>
      <div class="hero-bar"><span style="width:${pct}%"></span></div>
      <p class="hero-p">${pct}% read</p>
      <button class="btn sun" data-resume>Resume</button>
    </div>`;
  h.hidden = false;
  h.onclick = e => { if (e.target.closest('[data-resume]')) openBook(cur.id); };
}

function bookMenu(b) {
  const m = $('#sheet-menu');
  const mb = (b.size / 1048576).toFixed(1);
  m.innerHTML = `<h3>${esc(b.title)}</h3><p>${esc(b.author)} · ${mb} MB${b.page ? ` · <a href="${esc(b.page)}" target="_blank" rel="noopener">Source page</a>` : ''}</p>
    <button data-a="open">Open</button>
    <button data-a="toggle">${b.status === 'finished' ? 'Mark as unread' : 'Mark as finished'}</button>
    <button data-a="del" class="danger">Remove from this iPad</button>
    <button data-a="cancel">Cancel</button>`;
  m.onclick = async e => {
    const a = e.target.closest('button')?.dataset.a; if (!a) return;
    if (a === 'cancel') return closeSheets();
    if (a === 'open') { closeSheets(); return openBook(b.id); }
    if (a === 'toggle') {
      const r = await DB.get(b.id);
      if (r.status === 'finished') { r.status = 'new'; r.percent = 0; r.cfi = null; } else { r.status = 'finished'; r.percent = 1; }
      await DB.put(r); closeSheets(); return renderLibrary();
    }
    if (a === 'del') {
      const btn = e.target.closest('button');
      if (!btn.dataset.sure) { btn.dataset.sure = '1'; btn.textContent = 'Tap again to remove — this cannot be undone'; return; }
      await DB.del(b.id); closeSheets(); toast('Book removed'); renderLibrary();
    }
  };
  openSheet(m);
}

/* ------------------------------------------------------------------ store */
let storeLoaded = false, storeNext = null, storeItems = [], storeQuery = '', storeSeq = 0;
function syncStoreControls() {
  $$('#store-source button').forEach(b => b.classList.toggle('on', b.dataset.v === settings.storeSource));
  $('#store-lang').hidden = settings.storeSource === 'picks';
  $('#store-q').placeholder = settings.storeSource === 'picks' ? 'Filter Claude’s picks' : 'Title or author — e.g. Hugo, Austen, Le Comte de Monte-Cristo';
  $$('#store-lang button').forEach(b => b.classList.toggle('on', settings.storeLang.includes(b.dataset.v)));
}
$('#store-source').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  settings.storeSource = b.dataset.v; save(); syncStoreControls(); storeSearch(storeQuery);
});
$('#store-lang').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const v = b.dataset.v; const set = new Set(settings.storeLang);
  set.has(v) ? set.delete(v) : set.add(v);
  if (!set.size) set.add(v === 'fr' ? 'en' : 'fr');
  settings.storeLang = [...set]; save(); syncStoreControls(); storeSearch(storeQuery);
});
$('#store-form').addEventListener('submit', e => { e.preventDefault(); $('#store-q').blur(); storeSearch($('#store-q').value.trim()); });
$('#store-more').addEventListener('click', () => storeSearch(storeQuery, true));

const flipName = n => String(n || '').replace(/^([^,]+),\s*(.+?)(\s*\(.*\))?$/, '$2 $1').trim();

async function storeSearch(q = '', more = false) {
  storeLoaded = true; storeQuery = q;
  const seq = ++storeSeq;
  const st = $('#store-status'), list = $('#store-list'), moreBtn = $('#store-more');
  if (!more) { storeItems = []; list.innerHTML = ''; list.className = 'results'; storeNext = null; }
  moreBtn.hidden = true;
  if (settings.storeSource === 'picks') return renderPicks(q);
  if (!navigator.onLine) { st.textContent = 'You are offline. Your downloaded books are in the Library.'; return; }
  st.textContent = more ? 'Loading more…' : (q ? `Searching for “${q}”…` : 'Loading popular books…');
  try {
    let items = [];
    if (settings.storeSource === 'gutenberg') {
      const url = more && storeNext ? storeNext : `https://gutendex.com/books/?languages=${settings.storeLang.join(',')}${q ? '&search=' + enc(q) : ''}`;
      const data = await (await netFetch(url)).json();
      storeNext = data.next;
      items = data.results.map(r => ({
        id: 'gutenberg:' + r.id, source: 'gutenberg', title: r.title.replace(/\s*\$[a-z]\s*/g, ' — ').replace(/\s+/g, ' ').trim(),
        author: flipName(r.authors?.[0]?.name) || 'Anonymous', lang: r.languages?.[0] || '',
        coverUrl: r.formats['image/jpeg'] || '',
        epub: r.formats['application/epub+zip'] || `https://www.gutenberg.org/ebooks/${r.id}.epub3.images`,
        page: `https://www.gutenberg.org/ebooks/${r.id}`,
        extra: `${(r.download_count || 0).toLocaleString()} downloads`
      }));
      if (!q && !more) st.dataset.label = 'Most popular';
    } else {
      if (!q) { if (seq === storeSeq) st.textContent = 'Type a title or an author to search Wikisource.'; return; }
      const offset = more ? (storeNext || 0) : 0;
      const per = await Promise.all(settings.storeLang.map(async lang => {
        const u = `https://${lang}.wikisource.org/w/api.php?action=query&list=search&srsearch=${enc(q)}&srnamespace=0&srlimit=30&sroffset=${offset}&format=json&origin=*`;
        const d = await (await netFetch(u)).json();
        return (d.query?.search || []).filter(r => !r.title.includes('/')).map(r => ({
          id: `wikisource:${lang}:${r.title}`, source: 'wikisource', title: r.title, author: 'Wikisource', lang,
          coverUrl: '', epub: `https://ws-export.wmcloud.org/?format=epub-3&lang=${lang}&page=${enc(r.title)}`,
          page: `https://${lang}.wikisource.org/wiki/${enc(r.title.replace(/ /g, '_'))}`,
          extra: (new DOMParser().parseFromString(r.snippet || '', 'text/html').body.textContent || '').slice(0, 90) + '…'
        }));
      }));
      items = per.flat();
      storeNext = offset + 30;
      if (!items.length && !more) { if (seq === storeSeq) st.textContent = 'No complete works found. Try another title.'; return; }
    }
    if (seq !== storeSeq) return;
    const have = new Set((await DB.all().catch(() => [])).map(b => b.id));
    const start = storeItems.length;
    storeItems.push(...items);
    list.insertAdjacentHTML('beforeend', items.map((it, k) => `<li class="res">
        <span class="cover">${it.coverUrl ? `<img src="${esc(it.coverUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : genCover(it.title, it.author)}</span>
        <div><h3>${esc(it.title)}</h3><p>${esc(it.author)} · ${esc(it.lang.toUpperCase())}${it.extra ? ' · ' + esc(it.extra) : ''}</p></div>
        <button class="btn${have.has(it.id) ? ' done' : ''}" data-i="${start + k}">${have.has(it.id) ? 'Read' : 'Download'}</button>
      </li>`).join(''));
    st.textContent = storeItems.length ? (q ? `Results for “${q}”` : 'Most popular') : 'Nothing found.';
    moreBtn.hidden = !(settings.storeSource === 'gutenberg' ? storeNext : items.length);
  } catch (e) {
    if (seq !== storeSeq) return;
    st.innerHTML = e.message === 'offline' ? 'You are offline.' :
      `Couldn’t reach the catalogue (${esc(e.message)}). Check your connection${settings.proxy ? '' : ', or set a download proxy in Settings'}.`;
  }
}

async function renderPicks(q) {
  const st = $('#store-status'), list = $('#store-list');
  st.textContent = 'Loading…';
  let shelf;
  try { shelf = await (await fetch('shelf.json', { cache: 'no-cache' })).json(); }
  catch { try { shelf = await (await fetch('shelf.json')).json(); } catch { st.textContent = 'The picks list is not available offline yet. Open the app once with internet.'; return; } }
  const ql = (q || '').toLowerCase();
  storeItems = shelf.books.filter(b => !ql || (b.title + ' ' + b.author + ' ' + b.category).toLowerCase().includes(ql))
    .map(b => ({ ...b, source: 'picks', coverUrl: b.cover, epub: b.file, page: '', extra: '' }));
  const have = new Set((await DB.all().catch(() => [])).map(b => b.id));
  const missing = storeItems.filter(it => !have.has(it.id)).length;
  st.innerHTML = storeItems.length ? `${storeItems.length} free books chosen for you · ${missing ? `<button class="btn ghost" id="dl-all" style="min-height:36px;margin-left:8px">Download all (${missing})</button>` : 'all in your library'}` : 'No pick matches this filter.';
  const cats = [...new Set(storeItems.map(it => it.category))];
  list.className = 'shelves';
  list.innerHTML = cats.map(cat => {
    const its = storeItems.map((it, i) => [it, i]).filter(([it]) => it.category === cat);
    return `<li class="shelf"><div class="shelf-h"><h2>${esc(cat)}</h2><span>${its.length} books</span></div>
      <div class="shelf-row">${its.map(([it, i]) => `<div class="tile">
        <button class="cover" data-p="${i}" aria-label="About ${esc(it.title)}">${it.coverUrl ? `<img src="${esc(it.coverUrl)}" alt="" loading="lazy">` : genCover(it.title, it.author)}${it.lang === 'fr' ? '' : '<span class="lang">EN</span>'}</button>
        <div class="tt">${esc(it.title)}</div><div class="ta">${esc(it.author)}</div>
        <button class="get${have.has(it.id) ? ' done' : ''}" data-i="${i}">${have.has(it.id) ? 'Read' : 'Download'}</button>
      </div>`).join('')}</div></li>`;
  }).join('');
  $('#store-more').hidden = true;
  const all = $('#dl-all');
  if (all) all.onclick = async () => {
    all.disabled = true;
    const btns = $$('#store-list button[data-i]:not(.done)');
    let n = 0;
    for (const b of btns) { all.textContent = `Downloading ${++n} of ${btns.length}…`; await downloadItem(storeItems[+b.dataset.i], b, true); }
    all.textContent = 'Done'; toast('All picks are in your library');
  };
}

async function downloadItem(it, btn, quiet = false) {
  btn.disabled = true; btn.textContent = '0%';
  try {
    const r = await netFetch(it.epub);
    const buf = await readWithProgress(r, (p, got) => { btn.textContent = p == null ? (got / 1048576).toFixed(1) + ' MB' : Math.round(p * 100) + '%'; });
    btn.textContent = 'Saving…';
    await addBook(buf, it);
    btn.disabled = false; btn.classList.add('done'); btn.textContent = 'Read';
    if (!quiet) toast(`“${it.title}” is in your library`);
    return true;
  } catch (err) {
    btn.disabled = false; btn.textContent = 'Download';
    if (!quiet) downloadFailed(it, err); else toast(`“${it.title}” failed: ${err.message}`);
    return false;
  }
}
$('#store-list').addEventListener('click', e => {
  const p = e.target.closest('[data-p]');
  if (p) return pickSheet(+p.dataset.p);
  const btn = e.target.closest('button[data-i]'); if (!btn) return;
  const it = storeItems[+btn.dataset.i];
  if (btn.classList.contains('done')) return openBook(it.id);
  if (btn.disabled) return;
  downloadItem(it, btn);
});

function pickSheet(i) {
  const it = storeItems[i]; const m = $('#sheet-menu');
  const tileBtn = $(`#store-list button[data-i="${i}"]`);
  const done = tileBtn && tileBtn.classList.contains('done');
  m.innerHTML = `<div class="pick"><div class="cover">${it.coverUrl ? `<img src="${esc(it.coverUrl)}" alt="">` : genCover(it.title, it.author)}</div>
    <div><h3>${esc(it.title)}</h3><p>${esc(it.author)} · ${(it.size / 1048576).toFixed(1)} MB · ${it.lang === 'fr' ? 'Français' : 'English'}</p>
    <p class="pick-b">${esc(it.blurb || '')}</p>
    <button class="btn wide" data-a="get">${done ? 'Read now' : 'Download'}</button></div></div>`;
  m.onclick = ev => {
    if (!ev.target.closest('[data-a=get]')) return;
    closeSheets();
    const b = $(`#store-list button[data-i="${i}"]`);
    if (b && b.classList.contains('done')) openBook(it.id); else if (b) downloadItem(it, b);
  };
  openSheet(m);
}

function downloadFailed(it, err) {
  const m = $('#sheet-menu');
  const why = err.message === 'not-epub' ? 'The site did not return an EPUB file (it may still be generating it — try again in a minute).'
    : err.message === 'offline' ? 'You are offline.'
    : 'The site refused a download made from inside the app.';
  m.innerHTML = `<h3>Download didn’t work</h3>
    <p>${esc(why)}</p>
    <p>You can still get the book: open its page, download the EPUB in Safari, then use <b>Import</b> in the Library (the file is in Files › Downloads).</p>
    <p><a href="${esc(it.epub)}" target="_blank" rel="noopener">Download the EPUB in Safari</a>${it.page ? ` &nbsp;·&nbsp; <a href="${esc(it.page)}" target="_blank" rel="noopener">Open the book’s page</a>` : ''}</p>
    ${settings.proxy ? '' : '<p>To make in-app downloads work, set up the free download proxy (Settings › Download proxy).</p>'}
    <button data-a="cancel">Close</button>`;
  m.onclick = e => { if (e.target.closest('button')) closeSheets(); };
  openSheet(m);
}

/* ------------------------------------------------------------------ settings view */
function renderSettings() {
  $('#set-version').textContent = 'v' + VERSION;
  $('#set-proxy').value = settings.proxy;
  $('#set-translate').value = settings.translateTo;
  if (navigator.storage?.estimate) navigator.storage.estimate().then(async est => {
    const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
    $('#set-storage').textContent = `${(est.usage / 1048576).toFixed(1)} MB used${est.quota ? ` of about ${(est.quota / 1073741824).toFixed(1)} GB available` : ''}. ${persisted ? 'Protected from automatic clean-up.' : 'Not yet protected from automatic clean-up.'}`;
  });
}
$('#set-proxy').addEventListener('change', e => {
  let v = e.target.value.trim();
  if (v && !/^https:\/\//.test(v)) v = 'https://' + v.replace(/^\w+:\/\//, '');
  settings.proxy = v.replace(/\/+$/, ''); e.target.value = settings.proxy; save();
});
$('#set-translate').addEventListener('change', e => { settings.translateTo = e.target.value; save(); });
$('#set-proxy-test').addEventListener('click', async () => {
  const msg = $('#set-proxy-msg');
  settings.proxy = $('#set-proxy').value.trim().replace(/\/+$/, ''); save();
  if (!settings.proxy) { msg.textContent = 'Enter the proxy address first.'; return; }
  msg.textContent = 'Testing…';
  try { const r = await netFetch('https://gutendex.com/books/?ids=1342', { viaProxy: true }); await r.json(); msg.textContent = 'Proxy works.'; }
  catch (e) { msg.textContent = 'Proxy not reachable (' + e.message + ').'; }
});
$('#set-persist').addEventListener('click', async () => {
  if (!navigator.storage?.persist) return toast('Not supported on this device.');
  const ok = await navigator.storage.persist();
  toast(ok ? 'Your books are protected from clean-up.' : 'iPadOS decides this itself — adding Kitab to the Home Screen helps.');
  renderSettings();
});

/* ================================================================== READER */
const THEMES = {
  white: { bg: '#ffffff', fg: '#1a1a1a', link: '#1a5a8a', sel: 'rgba(15,124,126,.25)', label: 'Aa' },
  sepia: { bg: '#f6ecd6', fg: '#4b3a26', link: '#7a4f12', sel: 'rgba(160,110,40,.28)', label: 'Aa' },
  green: { bg: '#e3eedf', fg: '#25331f', link: '#2f5c2a', sel: 'rgba(60,120,60,.25)', label: 'Aa' },
  dark: { bg: '#1c1c1e', fg: '#d8d5ce', link: '#8cc0e6', sel: 'rgba(120,190,200,.3)', label: 'Aa' },
  black: { bg: '#000000', fg: '#bdbbb6', link: '#8cc0e6', sel: 'rgba(120,190,200,.3)', label: 'Aa' }
};
const FONTS = {
  publisher: { label: 'Original', css: null },
  literata: { label: 'Literata', css: 'Literata,"Iowan Old Style",Georgia,serif' },
  iowan: { label: 'Iowan', css: '"Iowan Old Style","Palatino Linotype",Palatino,Georgia,serif' },
  georgia: { label: 'Georgia', css: 'Georgia,"Times New Roman",serif' },
  palatino: { label: 'Palatino', css: 'Palatino,"Palatino Linotype","Book Antiqua",serif' },
  avenir: { label: 'Avenir', css: '"Avenir Next",Avenir,"Segoe UI",Helvetica,Arial,sans-serif' }
};
const SPACING = { 1.3: 'Tight', 1.5: 'Normal', 1.8: 'Airy' };
const MARGIN = { s: ['Narrow', 18], m: ['Normal', 44], l: ['Wide', 90] };
const COLUMNS = { auto: 'Two in landscape', single: 'Always one' };

const R = { hist: [], book: null, rendition: null, rec: null, loc: null, locReady: false, saveT: null, toc: [], busy: false };

function bookCSS() {
  const t = THEMES[settings.theme] || THEMES.white;
  const f = FONTS[settings.font]?.css;
  const fu = n => new URL('fonts/literata-latin-' + n + '.woff2', location.href).href;
  return `@font-face{font-family:Literata;font-style:normal;font-weight:400;src:url(${fu('400-normal')}) format('woff2')}
@font-face{font-family:Literata;font-style:italic;font-weight:400;src:url(${fu('400-italic')}) format('woff2')}
@font-face{font-family:Literata;font-style:normal;font-weight:600 700;src:url(${fu('600-normal')}) format('woff2')}
html,body{background:${t.bg}!important;color:${t.fg}!important}
body{font-size:${settings.size}%!important;-webkit-text-size-adjust:none!important}
${f ? `body,body p,body div,body span,body li,body blockquote,body td,body dd,body dt{font-family:${f}!important}` : ''}
body p,body div,body li,body blockquote,body dd{line-height:${settings.spacing}!important}
body *{color:inherit!important;background-color:transparent!important}
a,a *{color:${t.link}!important}
img,svg,image{max-width:100%!important}
img{max-height:92vh!important;object-fit:contain}
body p{text-align:justify!important;-webkit-hyphens:auto!important;hyphens:auto!important;widows:2;orphans:2}
h1,h2,h3{-webkit-hyphens:none!important;hyphens:none!important;line-height:1.25!important;text-align:center}
h1,h2{margin-top:1.6em!important}
section.epub-type-contains-word-titlepage h1,section.epub-type-contains-word-titlepage p,section.epub-type-contains-word-colophon h2,section.epub-type-contains-word-imprint h2,[epub\\:type~="title"][style*="-999"]{display:none!important}
${settings.theme === 'dark' || settings.theme === 'black' ? 'img{opacity:.88}' : ''}
::selection{background:${t.sel}}`;
}
function injectCSS(doc) {
  let s = doc.getElementById('kitab-css');
  if (!s) { s = doc.createElement('style'); s.id = 'kitab-css'; (doc.head || doc.documentElement).appendChild(s); }
  s.textContent = bookCSS();
}
let relayoutT;
function setMeasure() {
  const wrap = $('#viewer-wrap');
  const W = window.innerWidth;
  const base = MARGIN[settings.margin][1];
  const spread = settings.columns !== 'single' && W >= 900;
  // keep lines at a comfortable book measure (about 65–75 characters), like a printed page
  const maxText = Math.round(660 * Math.max(1, settings.size / 100));
  const mx = spread ? Math.max(base, (W - 2 * maxText - 80) / 2) : Math.max(base, (W - maxText) / 2);
  wrap.style.setProperty('--mx', Math.round(mx) + 'px');
  wrap.classList.toggle('spread', spread);
}
function applyReaderStyle(relayout = true) {
  const reader = $('#reader');
  reader.dataset.theme = settings.theme;
  setMeasure();
  document.querySelector('meta[name=theme-color]').content = THEMES[settings.theme].bg;
  if (!R.rendition) return;
  try { R.rendition.getContents().forEach(c => injectCSS(c.document)); } catch {}
  if (!relayout) return;
  clearTimeout(relayoutT);
  relayoutT = setTimeout(async () => {
    const cfi = R.loc?.start?.cfi;
    try { R.rendition.resize(); if (cfi) await R.rendition.display(cfi); } catch {}
  }, 180);
}

async function openBook(id) {
  if (R.busy) return; R.busy = true;
  try {
    const rec = await DB.get(id); const buf = await DB.getFile(id);
    if (!rec || !buf) { toast('This book’s file is missing — download it again.'); return; }
    closeSheets();
    const reader = $('#reader');
    reader.hidden = false; reader.classList.remove('chrome');
    $('#r-title').textContent = rec.title; $('#r-head-title').textContent = rec.title;
    $('#r-chapter').textContent = ''; $('#r-pos').textContent = 'Opening…';
    $('#r-slider').disabled = true; $('#r-slabel').textContent = 'Counting pages…';
    applyReaderStyle(false);
    document.body.style.overflow = 'hidden';

    const book = ePub(buf);
    // iPad Safari ignores touch listeners inside a script-less sandboxed iframe, so the frame
    // must allow scripts; strip any script the book itself carries before it is rendered.
    book.spine.hooks.serialize.register((output, section) => {
      section.output = String(output)
        .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
        .replace(/<script\b[^>]*\/>/gi, '')
        .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');
    });
    R.book = book; R.rec = rec; R.loc = null; R.locReady = false; R.toc = []; R.chEnds = null; R.lastTurn = null;
    const rendition = book.renderTo('viewer', {
      width: '100%', height: '100%', flow: 'paginated', manager: 'default',
      spread: settings.columns === 'single' ? 'none' : 'auto', minSpreadWidth: 900, allowScriptedContent: true
    });
    R.rendition = rendition;
    rendition.hooks.content.register(onContent);
    rendition.on('relocated', onRelocated);
    rendition.on('selected', onSelected);
    rendition.on('keyup', onKey);
    rendition.on('linkClicked', () => { if (R.loc) { R.hist.push(R.loc.start.cfi); updateReturn(); } });
    const ls = LS.get('pos.' + rec.id, null);
    if (ls && ls.cfi && (!rec.cfi || (ls.at || 0) > (rec.posAt || 0))) rec.cfi = ls.cfi;
    R.hist = []; updateReturn();
    try { await rendition.display(rec.cfi || undefined); }
    catch { await rendition.display(); }

    book.loaded.navigation.then(nav => { R.toc = flatToc(nav.toc); updateFooter(); }).catch(() => {});
    if (rec.locations) {
      try { book.locations.load(rec.locations); R.locReady = true; updateFooter(); } catch { rec.locations = null; }
    }
    if (!R.locReady) {
      book.locations.generate(1200).then(() => {
        if (R.book !== book) return;
        R.locReady = true; rec.locations = book.locations.save(); persist(); updateFooter();
      }).catch(() => {});
    }
    rec.lastOpened = Date.now();
    if (rec.status === 'new') rec.status = 'reading';
    persist();
  } catch (e) {
    console.error(e); toast('Couldn’t open this book.'); closeReader();
  } finally { R.busy = false; }
}

function closeReader() {
  flushSave();
  try { R.book && R.book.destroy(); } catch {}
  R.book = R.rendition = R.rec = null;
  $('#viewer').innerHTML = '';
  $('#reader').hidden = true; closeSheets();
  document.body.style.overflow = '';
  document.querySelector('meta[name=theme-color]').content = '#1f2a5c';
  if (current === 'library') renderLibrary();
}

function persist() { clearTimeout(R.saveT); R.saveT = setTimeout(flushSave, 700); }
function flushSave() { clearTimeout(R.saveT); if (R.rec) DB.put(R.rec).catch(() => {}); }
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
window.addEventListener('pagehide', flushSave);

function flatToc(items, depth = 0, out = []) {
  for (const it of items || []) { out.push({ label: (it.label || '').trim(), href: it.href, depth }); flatToc(it.subitems, depth + 1, out); }
  return out;
}
function chapterFor(href) {
  if (!href || !R.toc.length) return '';
  const base = h => decodeURIComponent(String(h).split('#')[0]).replace(/^.*\//, '');
  const target = base(href); let found = '';
  for (const t of R.toc) if (base(t.href) === target) { found = t.label; break; }
  return found;
}

function onRelocated(loc) {
  R.loc = loc;
  const rec = R.rec; if (!rec) return;
  rec.cfi = loc.start.cfi; rec.posAt = Date.now();
  LS.set('pos.' + rec.id, { cfi: rec.cfi, at: rec.posAt });
  if (R.locReady) rec.percent = R.book.locations.percentageFromCfi(loc.start.cfi) || 0;
  if (loc.atEnd) { rec.percent = 1; rec.status = 'finished'; }
  else if (rec.status === 'finished' && rec.percent < .98) rec.status = 'reading';
  updateFooter(); updateMarkIcon(); flushSave();
  $('#sheet-dict').hidden = true;
}

const spineIdx = cfi => { const m = /epubcfi\(\/6\/(\d+)/.exec(cfi || ''); return m ? +m[1] / 2 - 1 : -1; };
function chapterEnds() {
  if (R.chEnds || !R.locReady) return R.chEnds;
  const ends = {}; const L = R.book.locations._locations || [];
  L.forEach((c, i) => { ends[spineIdx(c)] = i; });
  return (R.chEnds = ends);
}
const readSpeed = () => LS.get('speed', 1100); // characters per minute, learnt from your reading
function learnSpeed(locIdx) {
  const now = Date.now(), p = R.lastTurn;
  R.lastTurn = { t: now, i: locIdx };
  if (!p || locIdx <= p.i || locIdx - p.i > 3) return;
  const min = (now - p.t) / 60000;
  if (min < 0.08 || min > 4) return;
  const cpm = (locIdx - p.i) * 1200 / min;
  LS.set('speed', Math.round(readSpeed() * 0.85 + Math.min(4000, Math.max(300, cpm)) * 0.15));
}
const fmtMin = m => m < 1 ? 'Less than a minute' : m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, '0')}`;
function updateFooter() {
  const loc = R.loc, rec = R.rec; if (!loc || !rec) return;
  const ch = chapterFor(loc.start.href);
  $('#r-head-title').textContent = ch || rec.title;
  if (R.locReady) {
    const total = R.book.locations.length();
    const idx = R.book.locations.locationFromCfi(loc.start.cfi) || 0;
    const pct = Math.round(rec.percent * 100);
    learnSpeed(idx);
    const ends = chapterEnds() || {};
    const end = ends[spineIdx(loc.start.cfi)];
    const leftCh = end != null ? Math.max(0, end - idx + 1) * 1200 / readSpeed() : null;
    const leftBook = Math.max(0, total - idx) * 1200 / readSpeed();
    $('#r-chapter').textContent = `Page ${idx + 1} of ${total}`;
    $('#r-pos').textContent = R.footMode === 'book' ? `${fmtMin(leftBook)} left in book · ${pct}%` : `${leftCh != null ? fmtMin(leftCh) + ' left in chapter' : ''} · ${pct}%`;
    const sl = $('#r-slider'); sl.disabled = false;
    if (!sl.matches(':active')) sl.value = Math.round(rec.percent * 1000);
    $('#r-slabel').textContent = `${ch ? ch + ' · ' : ''}${pct}%`;
    $('#r-prog').style.width = (rec.percent * 100).toFixed(2) + '%';
  } else {
    const p = loc.start.displayed;
    $('#r-chapter').textContent = p ? `Page ${p.page} of ${p.total} in this chapter` : '';
    $('#r-pos').textContent = 'Counting pages…';
  }
}
$('#r-pos').addEventListener('click', () => { R.footMode = R.footMode === 'book' ? 'chapter' : 'book'; updateFooter(); });

$('#r-slider').addEventListener('input', e => {
  if (!R.locReady) return;
  $('#r-slabel').textContent = Math.round(e.target.value / 10) + '%';
});
$('#r-slider').addEventListener('change', e => {
  if (!R.locReady) return;
  const cfi = R.book.locations.cfiFromPercentage(e.target.value / 1000);
  if (cfi) jumpTo(cfi);
});

/* ---- gestures inside the book frame ---- */
function onContent(contents) {
  const doc = contents.document, win = contents.window;
  injectCSS(doc);
  let sx = 0, sy = 0, st = 0, touched = false;
  const frameX = clientX => {
    const fr = win.frameElement, vw = $('#viewer-wrap').getBoundingClientRect();
    const r = fr ? fr.getBoundingClientRect() : { left: 0 };
    return { x: r.left + clientX - vw.left, w: vw.width };
  };
  const gesture = (dx, dy, dt, clientX, target) => {
    const sel = win.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim()) return;
    if (target && target.closest && target.closest('a[href]')) return;
    const adx = Math.abs(dx), ady = Math.abs(dy);
    if (adx > 40 && adx > ady * 1.2 && dt < 900) { dx < 0 ? next() : prev(); return; }
    if (adx > 10 || ady > 10 || dt > 500) return;
    const { x, w } = frameX(clientX);
    if (x < w * 0.28) prev(); else if (x > w * 0.72) next(); else toggleChrome();
  };
  doc.addEventListener('touchstart', e => { const t = e.changedTouches[0]; sx = t.clientX; sy = t.clientY; st = Date.now(); touched = true; }, { passive: true });
  doc.addEventListener('touchend', e => { const t = e.changedTouches[0]; gesture(t.clientX - sx, t.clientY - sy, Date.now() - st, t.clientX, e.target); }, { passive: true });
  doc.addEventListener('mousedown', e => { if (touched) return; sx = e.clientX; sy = e.clientY; st = Date.now(); });
  doc.addEventListener('mouseup', e => {
    if (touched) { setTimeout(() => touched = false, 600); return; }
    gesture(e.clientX - sx, e.clientY - sy, Date.now() - st, e.clientX, e.target);
  });
  doc.addEventListener('keydown', onKey);
}
function onKey(e) {
  if (!R.rendition || $('#reader').hidden) return;
  if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault?.(); next(); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault?.(); prev(); }
  else if (e.key === 'Escape') { if (!$('#scrim').hidden || !$('#panel-toc').hidden || !$('#sheet-aa').hidden || !$('#sheet-dict').hidden) closeSheets(); else closeReader(); }
}
window.addEventListener('keydown', onKey);
/* ---- "back to where you were" after a jump (contents, bookmark, slider, link) ---- */
function jumpTo(target) {
  if (!R.rendition) return;
  if (R.loc) { const c = R.loc.start.cfi; if (R.hist[R.hist.length - 1] !== c) R.hist.push(c); }
  updateReturn();
  R.rendition.display(target);
}
function updateReturn() {
  const b = $('#r-return'); if (!b) return;
  const n = (R.hist || []).length;
  b.hidden = !n;
}
$('#r-return').addEventListener('click', () => {
  const c = R.hist.pop(); updateReturn();
  if (c && R.rendition) R.rendition.display(c);
});
$('#r-prev').addEventListener('click', () => R.rendition && R.rendition.prev());
$('#r-next').addEventListener('click', () => R.rendition && R.rendition.next());

const calm = matchMedia('(prefers-reduced-motion: reduce)');
async function turn(dir) {
  if (!R.rendition || R.turning) return;
  hideChrome(); R.turning = true;
  const v = $('#viewer');
  try {
    if (!calm.matches && v.animate) await v.animate([{ opacity: 1, transform: 'none' }, { opacity: .25, transform: `translateX(${dir * -18}px)` }], { duration: 90, easing: 'ease-in' }).finished;
    await (dir > 0 ? R.rendition.next() : R.rendition.prev());
    if (!calm.matches && v.animate) await v.animate([{ opacity: .25, transform: `translateX(${dir * 18}px)` }, { opacity: 1, transform: 'none' }], { duration: 140, easing: 'ease-out' }).finished;
  } catch {} finally { R.turning = false; }
}
function next() { turn(1); }
function prev() { turn(-1); }
function toggleChrome() {
  const r = $('#reader');
  if (!$('#sheet-aa').hidden || !$('#panel-toc').hidden || !$('#sheet-dict').hidden) { closeSheets(); return; }
  r.classList.toggle('chrome');
}
function hideChrome() { $('#reader').classList.remove('chrome'); $$('#reader .sheet,#reader .panel').forEach(s => s.hidden = true); }

let lastResize;
window.addEventListener('resize', () => {
  clearTimeout(lastResize);
  lastResize = setTimeout(() => { setMeasure(); if (R.rendition) { const cfi = R.loc?.start?.cfi; try { R.rendition.resize(); if (cfi) R.rendition.display(cfi); } catch {} } }, 250);
});

$('#r-back').addEventListener('click', closeReader);

/* ---- Aa sheet ---- */
function segHTML(map, cur, cls = '') {
  return Object.entries(map).map(([k, v]) => `<button data-v="${esc(k)}" class="${cls}${String(k) === String(cur) ? ' on' : ''}">${esc(Array.isArray(v) ? v[0] : (v.label || v))}</button>`).join('');
}
function renderAa() {
  $('#aa-size').textContent = settings.size + '%';
  $('#aa-font').innerHTML = Object.entries(FONTS).map(([k, v]) => `<button data-v="${k}" class="f${k === settings.font ? ' on' : ''}" style="font-family:${esc(v.css || 'inherit')}">${esc(v.label)}</button>`).join('');
  $('#aa-theme').innerHTML = Object.entries(THEMES).map(([k, t]) => `<button data-v="${k}" aria-label="${k} theme" class="${k === settings.theme ? 'on' : ''}" style="background:${t.bg};color:${t.fg}">${t.label}</button>`).join('');
  $('#aa-spacing').innerHTML = segHTML(SPACING, settings.spacing);
  $('#aa-margin').innerHTML = segHTML(MARGIN, settings.margin);
  $('#aa-columns').innerHTML = segHTML(COLUMNS, settings.columns);
}
$('#r-aa').addEventListener('click', () => { renderAa(); $('#panel-toc').hidden = true; $('#sheet-dict').hidden = true; $('#sheet-aa').hidden = !$('#sheet-aa').hidden; });
$('#aa-minus').addEventListener('click', () => { settings.size = Math.max(60, settings.size - 10); save(); renderAa(); applyReaderStyle(); });
$('#aa-plus').addEventListener('click', () => { settings.size = Math.min(240, settings.size + 10); save(); renderAa(); applyReaderStyle(); });
const pick = (sel, key, conv = v => v, after) => $(sel).addEventListener('click', e => {
  const b = e.target.closest('button[data-v]'); if (!b) return;
  settings[key] = conv(b.dataset.v); save(); renderAa(); (after || applyReaderStyle)();
});
pick('#aa-font', 'font');
pick('#aa-theme', 'theme', v => v, () => applyReaderStyle(false));
pick('#aa-spacing', 'spacing', Number);
pick('#aa-margin', 'margin');
pick('#aa-columns', 'columns', v => v, () => { if (R.rendition) { R.rendition.spread(settings.columns === 'single' ? 'none' : 'auto', 900); applyReaderStyle(); } });

/* ---- contents & bookmarks ---- */
let tocTab = 'toc';
function renderToc() {
  $$('#toc-tabs button').forEach(b => b.classList.toggle('on', b.dataset.v === tocTab));
  const body = $('#toc-body');
  if (tocTab === 'toc') {
    const cur = R.loc ? chapterFor(R.loc.start.href) : '';
    body.innerHTML = R.toc.length ? `<ul>${R.toc.map((t, i) => `<li><a href="#" data-t="${i}" style="padding-left:${20 + t.depth * 18}px" class="${t.label === cur ? 'cur' : ''}">${esc(t.label || '—')}</a></li>`).join('')}</ul>` : '<p class="p-empty">This book has no table of contents.</p>';
  } else {
    const bm = R.rec?.bookmarks || [];
    body.innerHTML = bm.length ? bm.map((b, i) => `<div class="bm"><a href="#" data-b="${i}" style="padding:0;border:0">${esc(b.excerpt || b.label || 'Bookmark')}<small>${esc(b.label || '')} · ${Math.round((b.percent || 0) * 100)}%</small></a><button data-x="${i}" aria-label="Delete bookmark"><svg><use href="#i-close"/></svg></button></div>`).join('') : '<p class="p-empty">No bookmarks yet. Tap the ribbon icon at the top to bookmark a page.</p>';
  }
}
$('#toc-body').addEventListener('click', e => {
  const a = e.target.closest('[data-t],[data-b],[data-x]'); if (!a) return;
  e.preventDefault();
  if (a.dataset.t != null) { jumpTo(R.toc[+a.dataset.t].href); hideChrome(); }
  else if (a.dataset.b != null) { jumpTo(R.rec.bookmarks[+a.dataset.b].cfi); hideChrome(); }
  else { R.rec.bookmarks.splice(+a.dataset.x, 1); persist(); renderToc(); updateMarkIcon(); }
});
$('#toc-tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { tocTab = b.dataset.v; renderToc(); } });
$('#r-toc').addEventListener('click', () => { $('#sheet-aa').hidden = true; renderToc(); $('#panel-toc').hidden = false; });
$('#toc-close').addEventListener('click', () => { $('#panel-toc').hidden = true; });

function markIndex() {
  if (!R.loc || !R.rec) return -1;
  const s = R.loc.start.cfi, e = R.loc.end.cfi;
  const C = new ePub.CFI();
  return (R.rec.bookmarks || []).findIndex(b => { try { return C.compare(b.cfi, s) >= 0 && C.compare(b.cfi, e) <= 0; } catch { return b.cfi === s; } });
}
function updateMarkIcon() { $('#r-mark use').setAttribute('href', markIndex() >= 0 ? '#i-mark-on' : '#i-mark'); }
$('#r-mark').addEventListener('click', async () => {
  if (!R.loc) return;
  const i = markIndex(); R.rec.bookmarks ||= [];
  if (i >= 0) { R.rec.bookmarks.splice(i, 1); toast('Bookmark removed'); }
  else {
    let excerpt = '';
    try { const range = await R.book.getRange(R.loc.start.cfi); excerpt = (range?.startContainer?.textContent || '').trim().slice(0, 90); } catch {}
    R.rec.bookmarks.push({ cfi: R.loc.start.cfi, label: chapterFor(R.loc.start.href), percent: R.rec.percent, excerpt, at: Date.now() });
    R.rec.bookmarks.sort((a, b) => (a.percent || 0) - (b.percent || 0));
    toast('Page bookmarked');
  }
  persist(); updateMarkIcon();
});

/* ================================================================== DICTIONARY */
let selT;
function onSelected(cfiRange, contents) {
  clearTimeout(selT);
  selT = setTimeout(() => {
    const text = (contents.window.getSelection()?.toString() || '').replace(/\s+/g, ' ').trim();
    if (text && text.length <= 400) lookup(text);
  }, 450);
}
const ELISION = /^(?:l|d|j|m|n|s|t|c|qu|jusqu|lorsqu|puisqu|quoiqu)['’]/i;
function cleanWord(w, lang) {
  w = w.replace(/^[^\p{L}]+|[^\p{L}'’-]+$/gu, '').replace(/[’']+$/, '');
  if (lang === 'fr') w = w.replace(ELISION, '');
  return w.replace(/’/g, "'");
}
function stripHTML(h) { return (new DOMParser().parseFromString(String(h), 'text/html').body.textContent || '').trim(); }

function cleanWiki(s) {
  for (let i = 0; i < 4; i++) {
    s = s.replace(/\{\{([^{}]*)\}\}/g, (m, inner) => {
      const parts = inner.split('|').map(x => x.trim());
      const name = parts[0].toLowerCase();
      if (['lien', 'l', 'w', 'ws', 'nom w pc', 'petites capitales', 'pc', 'smcp'].includes(name)) return parts[1] || '';
      if (name === 'term' || name === 'terme') return parts[1] ? `(${parts[1]})` : '';
      if (/^(figuré|familier|vieilli|littéraire|soutenu|populaire|péjoratif|argot|désuet|par extension|par analogie|rare|ironique|poétique|didactique|vulgaire|religion|marine|droit|médecine|botanique|zoologie|militaire|cuisine|musique|sport|informatique|histoire)$/i.test(name)) return `(${name})`;
      return '';
    });
  }
  return s.replace(/<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>/g, '')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/'{2,}/g, '').replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ').replace(/^\W+(?=\()/, '').replace(/^[\s:,.;]+/, '').trim();
}
const POS_OK = /^(nom|verbe|adjectif|adverbe|pronom|préposition|conjonction|interjection|article|locution|prénom|particule|onomatopée|forme|suffixe|préfixe|symbole|numéral|déterminant|adj|adv|art|prép|conj|interj|pron|onoma|loc)/i;
const POS_FR = { adj: 'adjectif', adv: 'adverbe', art: 'article', prép: 'préposition', conj: 'conjonction', interj: 'interjection', pron: 'pronom', onoma: 'onomatopée', loc: 'locution' };
function parseFrWikitext(wt) {
  const m = wt.match(/==\s*\{\{langue\|fr\}\}\s*==/); if (!m) return [];
  let sec = wt.slice(m.index + m[0].length);
  const nx = sec.search(/\n==\s*\{\{langue\|/); if (nx >= 0) sec = sec.slice(0, nx);
  const out = []; let cur = null;
  for (const line of sec.split('\n')) {
    const h = line.match(/^===+\s*\{\{S\|([^|}]+)(\|[^}]*)?\}\}/);
    if (h) {
      const pos = h[1].trim();
      if (POS_OK.test(pos)) { cur = { pos: (POS_FR[pos] || pos) + (/flexion/.test(h[2] || '') ? ' (forme)' : ''), defs: [] }; out.push(cur); }
      else cur = null;
      continue;
    }
    if (cur && /^#(?![*:#])/.test(line) && cur.defs.length < 5) {
      const t = cleanWiki(line.replace(/^#\s*/, '')); if (t) cur.defs.push(t);
    }
  }
  return out.filter(o => o.defs.length);
}

async function defineFr(w) {
  for (const cand of [...new Set([w, w.toLowerCase()])]) {
    try {
      const d = await (await netFetch(`https://fr.wiktionary.org/w/api.php?action=parse&page=${enc(cand)}&prop=wikitext&redirects=1&format=json&origin=*`)).json();
      const wt = d.parse?.wikitext?.['*']; if (!wt) continue;
      const groups = parseFrWikitext(wt); if (groups.length) return { groups, url: `https://fr.wiktionary.org/wiki/${enc(cand)}` };
    } catch {}
  }
  return null;
}
async function defineEn(w) {
  try {
    const d = await (await netFetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${enc(w.toLowerCase())}`)).json();
    if (Array.isArray(d) && d.length) {
      const groups = [];
      for (const e of d) for (const m of e.meanings || []) groups.push({ pos: m.partOfSpeech, defs: (m.definitions || []).slice(0, 4).map(x => x.definition) });
      return { groups: groups.slice(0, 5), phon: d[0].phonetic || '', url: `https://en.wiktionary.org/wiki/${enc(w.toLowerCase())}` };
    }
  } catch {}
  return defineWiktEN(w, 'en');
}
async function defineWiktEN(w, lang) {
  for (const cand of [...new Set([w, w.toLowerCase()])]) {
    try {
      const d = await (await netFetch(`https://en.wiktionary.org/api/rest_v1/page/definition/${enc(cand)}`)).json();
      const arr = d[lang]; if (!arr) continue;
      return { groups: arr.slice(0, 5).map(g => ({ pos: g.partOfSpeech, defs: (g.definitions || []).slice(0, 4).map(x => stripHTML(x.definition)).filter(Boolean) })), url: `https://en.wiktionary.org/wiki/${enc(cand)}#${lang}` };
    } catch {}
  }
  return null;
}
async function translate(text, from, to) {
  try {
    const d = await (await netFetch(`https://api.mymemory.translated.net/get?q=${enc(text)}&langpair=${from}|${to}`)).json();
    const t = d.responseData?.translatedText || '';
    if (!t || /MYMEMORY WARNING|INVALID|QUERY LENGTH/i.test(t)) return null;
    return stripHTML(t);
  } catch { return null; }
}
function guessLang(text) {
  if (/[àâçéèêëîïôûùüÿœæ]/i.test(text) || /\b(le|la|les|des|une|est|et|que|qui|dans|pour)\b/i.test(text)) return 'fr';
  return 'en';
}

let dictSeq = 0;
async function lookup(text) {
  const seq = ++dictSeq;
  const words = text.split(' ');
  const lang = (R.rec?.lang && /^(fr|en)$/.test(R.rec.lang)) ? R.rec.lang : guessLang(text);
  const isWord = words.length <= 3;
  const word = isWord ? (words.length === 1 ? cleanWord(text, lang) : text.replace(/[^\p{L}\s'’-]/gu, '').trim()) : text;
  let to = settings.translateTo; if (to === lang) to = lang === 'fr' ? 'en' : 'fr';
  $('#sheet-aa').hidden = true; $('#panel-toc').hidden = true;
  $('#d-word').textContent = isWord ? word : '“' + (text.length > 60 ? text.slice(0, 60) + '…' : text) + '”';
  const body = $('#d-body');
  if (!navigator.onLine) { body.innerHTML = '<p class="hint">The dictionary needs an internet connection.</p>'; $('#sheet-dict').hidden = false; return; }
  body.innerHTML = '<p class="hint">Looking up…</p>';
  $('#sheet-dict').hidden = false;
  const [def, tr] = await Promise.all([
    isWord && word ? (lang === 'fr' ? defineFr(word) : lang === 'en' ? defineEn(word) : defineWiktEN(word, lang)) : Promise.resolve(null),
    translate(isWord ? word : text, lang, to)
  ]);
  if (seq !== dictSeq) return;
  const langName = { fr: 'French', en: 'English', ro: 'Romanian', ar: 'Arabic' };
  let html = '';
  if (tr) html += `<h4>Translation · ${langName[to] || to}</h4><p class="tr" dir="auto">${esc(tr)}</p>`;
  if (def) {
    html += `<h4>Definition${def.phon ? ' · ' + esc(def.phon) : ''}</h4>` + def.groups.map(g => `<p class="pos">${esc(g.pos)}</p><ol>${g.defs.map(x => `<li>${esc(x)}</li>`).join('')}</ol>`).join('');
  } else if (isWord) html += `<h4>Definition</h4><p class="hint">No definition found for “${esc(word)}”.</p>`;
  if (!tr && !def) html = '<p class="hint">Nothing found. The dictionary services may be unavailable — try again later.</p>';
  const gt = `https://translate.google.com/?sl=${lang}&tl=${to}&text=${enc(isWord ? word : text)}`;
  html += `<div class="links">${isWord ? `<a href="${esc(def?.url || (lang === 'fr' ? 'https://fr.wiktionary.org/wiki/' : 'https://en.wiktionary.org/wiki/') + enc(word))}" target="_blank" rel="noopener">Wiktionary</a>` : ''}<a href="${esc(gt)}" target="_blank" rel="noopener">Google Translate</a></div>`;
  body.innerHTML = html;
}
$('#d-close').addEventListener('click', () => { $('#sheet-dict').hidden = true; try { R.rendition?.getContents().forEach(c => c.window.getSelection().removeAllRanges()); } catch {} });

/* ================================================================== boot */
syncStoreControls();
const start = (location.hash || '').slice(1);
go(['library', 'store', 'settings'].includes(start) ? start : 'library');
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if (navigator.storage?.persisted) navigator.storage.persisted().then(p => { if (!p && navigator.storage.persist) navigator.storage.persist().catch(() => {}); });
window.addEventListener('online', () => { if (current === 'store' && !storeItems.length) storeSearch(storeQuery); });
}
