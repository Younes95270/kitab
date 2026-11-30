/* Kitab — PDF to EPUB conversion, done entirely on the device.
   Text PDFs become a reflowable EPUB (paragraphs, headings, chapters, no running headers or page numbers).
   Scanned PDFs (no text layer) become an EPUB with one picture per page. */
(function () {
  let libReady = null;
  function loadLib() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (!libReady) libReady = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'vendor/pdf.min.js';
      s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js'; res(window.pdfjsLib); };
      s.onerror = () => { libReady = null; rej(new Error('The PDF reader could not be loaded.')); };
      document.head.appendChild(s);
    });
    return libReady;
  }

  const X = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const median = a => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };

  /* ---------- text layout: items -> lines ---------- */
  function pageLines(tc, viewport) {
    const items = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const t = it.transform;
      const size = Math.hypot(t[2], t[3]) || Math.abs(t[3]) || 10;
      items.push({ s: it.str, x: t[4], y: t[5], w: it.width || 0, size });
    }
    items.sort((a, b) => (b.y - a.y) || (a.x - b.x));
    const lines = [];
    for (const it of items) {
      const L = lines[lines.length - 1];
      if (L && Math.abs(L.y - it.y) < Math.max(L.size, it.size) * 0.45) {
        const gap = it.x - L.xe;
        L.t += (gap > it.size * 0.12 && !/\s$/.test(L.t) && !/^\s/.test(it.s) ? ' ' : '') + it.s;
        L.xe = Math.max(L.xe, it.x + it.w); L.size = Math.max(L.size, it.size); L.n += it.s.length;
      } else lines.push({ t: it.s, x: it.x, xe: it.x + it.w, y: it.y, size: it.size, n: it.s.length });
    }
    for (const L of lines) { L.t = L.t.replace(/\s+/g, ' ').trim(); L.top = viewport.height - L.y; }
    return lines.filter(L => L.t);
  }

  const norm = t => t.toLowerCase().replace(/\d+/g, '#').replace(/[^a-z#àâçéèêëîïôûùüÿœ]+/g, '');
  const isPageNo = t => /^[-–—\s]*([0-9]{1,4}|[ivxlcdm]{1,6})[-–—\s]*$/i.test(t) || /^(page|p\.)\s*\d+(\s*(\/|of|sur)\s*\d+)?$/i.test(t);

  /* ---------- lines -> blocks (paragraphs and headings) ---------- */
  function buildBlocks(pages) {
    // running headers / footers: first or last two lines that repeat across pages
    const freq = new Map();
    const edge = p => [...p.lines.slice(0, 2), ...p.lines.slice(-2)];
    for (const p of pages) for (const L of new Set(edge(p))) { const k = norm(L.t); if (k) freq.set(k, (freq.get(k) || 0) + 1); }
    const minRep = Math.max(3, pages.length * 0.25);
    for (const p of pages) {
      const ed = new Set(edge(p));
      p.lines = p.lines.filter(L => !(ed.has(L) && (isPageNo(L.t) || (freq.get(norm(L.t)) || 0) >= minRep)));
    }
    const all = pages.flatMap(p => p.lines);
    const sizes = []; for (const L of all) for (let i = 0; i < Math.min(L.n, 200); i += 20) sizes.push(Math.round(L.size * 2) / 2);
    const body = median(sizes) || 10;
    const blocks = [];
    let cur = null;
    const flush = () => { if (cur && cur.t.trim()) blocks.push(cur); cur = null; };
    for (const p of pages) {
      const bodyLines = p.lines.filter(L => Math.abs(L.size - body) < body * 0.15);
      const left = bodyLines.length ? median(bodyLines.map(L => L.x)) : median(p.lines.map(L => L.x));
      const right = bodyLines.length ? Math.max(...bodyLines.map(L => L.xe)) : 0;
      const gaps = []; for (let i = 1; i < bodyLines.length; i++) { const g = bodyLines[i - 1].y - bodyLines[i].y; if (g > 0 && g < body * 3) gaps.push(g); }
      const lead = median(gaps) || body * 1.25;
      let prev = null;
      for (const L of p.lines) {
        const big = L.size >= body * 1.22 && L.t.length < 160;
        if (big) {
          const lvl = L.size >= body * 1.6 ? 1 : 2;
          if (cur && cur.h && cur.h === lvl && prev && (prev.y - L.y) < L.size * 2) { cur.t += ' ' + L.t; prev = L; continue; }
          flush(); cur = { h: lvl, t: L.t, page: p.no }; prev = L; continue;
        }
        let newPara = !cur || cur.h;
        if (!newPara && prev) {
          const gap = prev.y - L.y;
          const indented = L.x > left + body * 0.9 && L.x < left + body * 6;
          const prevShort = right && prev.xe < right - body * 4 && /[.!?:»”"…)]$/.test(prev.t);
          if (gap > lead * 1.6 || gap < 0 || indented || prevShort) newPara = true;
        }
        if (newPara) { flush(); cur = { h: 0, t: L.t, page: p.no }; }
        else if (/[A-Za-zÀ-ÿ]-$/.test(cur.t) && /^[a-zà-ÿ]/.test(L.t)) cur.t = cur.t.slice(0, -1) + L.t;
        else cur.t += ' ' + L.t;
        prev = L;
      }
      // a paragraph that runs onto the next page continues unless it clearly ended
      if (cur && !cur.h && /[.!?»”"…:]$/.test(cur.t)) flush();
    }
    flush();
    return { blocks, body };
  }

  /* ---------- blocks -> chapters ---------- */
  function chapters(blocks, nPages) {
    const heads = blocks.filter(b => b.h);
    const out = [];
    const useHeads = heads.length >= 2 && heads.length <= Math.max(200, nPages);
    if (useHeads) {
      const top = heads.some(b => b.h === 1) ? 1 : 2;
      let ch = { title: '', blocks: [] };
      for (const b of blocks) {
        if (b.h === top && (ch.blocks.length || ch.title)) { if (ch.blocks.length || ch.title) out.push(ch); ch = { title: b.t, blocks: [] }; }
        else if (b.h === top) ch.title = b.t;
        else ch.blocks.push(b);
      }
      out.push(ch);
      if (!out[0].title) out[0].title = out[0].blocks.length ? 'Opening pages' : '';
      return out.filter(c => c.title || c.blocks.length);
    }
    const per = nPages > 40 ? 20 : Math.max(nPages, 1);
    let ch = null;
    for (const b of blocks) {
      const k = Math.floor((b.page - 1) / per);
      if (!ch || ch.k !== k) { ch = { k, title: nPages > per ? `Pages ${k * per + 1}–${Math.min(nPages, (k + 1) * per)}` : '', blocks: [] }; out.push(ch); }
      ch.blocks.push(b);
    }
    return out;
  }

  function guessLang(text) {
    const s = ' ' + text.slice(0, 20000).toLowerCase() + ' ';
    const c = w => (s.match(new RegExp(' ' + w + ' ', 'g')) || []).length;
    const fr = c('le') + c('la') + c('les') + c('des') + c('et') + c('est') + c('une');
    const en = c('the') + c('and') + c('of') + c('is') + c('to') + c('a');
    const ro = c('și') + c('în') + c('este') + c('care') + c('pe');
    return ro > fr && ro > en ? 'ro' : fr > en ? 'fr' : 'en';
  }

  /* ---------- EPUB writer ---------- */
  const CSS = `body{margin:0 4%;font-family:serif;line-height:1.5}
h1{font-size:1.45em;font-weight:normal;text-align:center;margin:2em 0 1.2em;line-height:1.25}
h2{font-size:1.15em;margin:1.6em 0 .6em}
p{margin:0;text-indent:1.3em;text-align:justify}
h1+p,h2+p,p.first{text-indent:0}
.page{text-align:center;margin:0;padding:0}
.page img{max-width:100%;max-height:100vh;display:block;margin:0 auto}`;

  function xhtml(title, body, lang) {
    return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head><meta charset="utf-8"/><title>${X(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>${body}</body></html>`;
  }

  async function writeEpub({ title, author, lang, docs, cover, images }) {
    const zip = new JSZip();
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    zip.file('META-INF/container.xml', `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
    const id = 'kitab-pdf-' + Date.now().toString(36);
    const man = [], spine = [], nav = [];
    zip.file('OEBPS/style.css', CSS); man.push(`<item id="css" href="style.css" media-type="text/css"/>`);
    if (cover) {
      zip.file('OEBPS/cover.jpg', cover); man.push(`<item id="cover-image" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>`);
    }
    for (const [i, img] of (images || []).entries()) {
      zip.file(`OEBPS/img/p${i + 1}.jpg`, img); man.push(`<item id="img${i + 1}" href="img/p${i + 1}.jpg" media-type="image/jpeg"/>`);
    }
    docs.forEach((d, i) => {
      const f = `c${String(i + 1).padStart(4, '0')}.xhtml`;
      zip.file('OEBPS/' + f, xhtml(d.title || title, d.html, lang));
      man.push(`<item id="c${i + 1}" href="${f}" media-type="application/xhtml+xml"/>`);
      spine.push(`<itemref idref="c${i + 1}"/>`);
      if (d.title) nav.push(`<li><a href="${f}">${X(d.title)}</a></li>`);
    });
    if (!nav.length) nav.push(`<li><a href="c0001.xhtml">${X(title)}</a></li>`);
    zip.file('OEBPS/nav.xhtml', xhtml('Contents', `<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>${nav.join('')}</ol></nav>`, lang));
    man.push(`<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`);
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="${lang}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">${id}</dc:identifier><dc:title>${X(title)}</dc:title><dc:creator>${X(author)}</dc:creator>
<dc:language>${lang}</dc:language><meta property="dcterms:modified">${now}</meta>${cover ? '<meta name="cover" content="cover-image"/>' : ''}
</metadata>
<manifest>${man.join('')}</manifest>
<spine>${spine.join('')}</spine>
</package>`);
    return zip.generateAsync({ type: 'arraybuffer', mimeType: 'application/epub+zip', compression: 'DEFLATE' });
  }

  async function renderJpeg(page, width, quality) {
    const v1 = page.getViewport({ scale: 1 });
    const scale = width / v1.width;
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', quality));
    c.width = c.height = 0;
    return new Uint8Array(await blob.arrayBuffer());
  }

  /* ---------- main entry ---------- */
  async function pdfToEpub(buf, fileName, progress = () => {}) {
    const lib = await loadLib();
    const doc = await lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true }).promise;
    let meta = {};
    try { meta = (await doc.getMetadata()).info || {}; } catch {}
    const base = String(fileName || 'Document').replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim();
    let title = (meta.Title && String(meta.Title).trim().length > 2 && !/^(untitled|microsoft word|document)/i.test(meta.Title)) ? String(meta.Title).trim() : base;
    const author = (meta.Author && String(meta.Author).trim()) || 'Imported PDF';
    const n = doc.numPages;
    const pages = []; let chars = 0;
    for (let i = 1; i <= n; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const lines = pageLines(tc, page.getViewport({ scale: 1 }));
      chars += lines.reduce((s, L) => s + L.n, 0);
      pages.push({ no: i, lines });
      page.cleanup();
      if (i % 5 === 0 || i === n) progress(`Reading page ${i} of ${n}`);
    }
    let cover = null;
    try { const p1 = await doc.getPage(1); cover = await renderJpeg(p1, 700, 0.82); p1.cleanup(); } catch {}

    const scanned = chars / n < 60;
    if (scanned) {
      if (n > 400) throw new Error('This scanned PDF has more than 400 pages — too large to convert on the iPad.');
      const images = [], docs = [];
      const width = n > 150 ? 1000 : 1300;
      for (let i = 1; i <= n; i++) {
        const page = await doc.getPage(i);
        images.push(await renderJpeg(page, width, 0.72)); page.cleanup();
        docs.push({ title: n <= 60 || i % 10 === 1 ? `Page ${i}` : '', html: `<div class="page"><img src="img/p${i}.jpg" alt="Page ${i}"/></div>` });
        if (i % 3 === 0 || i === n) progress(`Scanning page ${i} of ${n}`);
      }
      await doc.destroy();
      progress('Building the book…');
      return { epub: await writeEpub({ title, author, lang: 'fr', docs, cover, images }), title, author, mode: 'pages' };
    }

    progress('Rebuilding paragraphs…');
    const { blocks } = buildBlocks(pages);
    const text = blocks.map(b => b.t).join(' ');
    const lang = guessLang(text);
    const chs = chapters(blocks, n);
    const docs = chs.map(ch => {
      let html = ch.title ? `<h1>${X(ch.title)}</h1>` : '';
      let first = !ch.title;
      for (const b of ch.blocks) {
        if (b.h) { html += `<h2>${X(b.t)}</h2>`; first = false; continue; }
        html += first ? `<p class="first">${X(b.t)}</p>` : `<p>${X(b.t)}</p>`; first = false;
      }
      return { title: ch.title, html: html || '<p></p>' };
    });
    await doc.destroy();
    progress('Building the book…');
    return { epub: await writeEpub({ title, author, lang, docs, cover }), title, author, mode: 'text' };
  }

  window.pdfToEpub = pdfToEpub;
})();
