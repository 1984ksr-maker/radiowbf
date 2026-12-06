// The RadioWBF Journal, written in Google Docs.
// Every Google Doc in the Publish folder (Station settings: journalFolder) becomes a text
// on radiowbf.de/journal. The folder is shared "anyone with the link can view", so no key is needed.
// Lists and texts are kept for 5 minutes, so a change shows on the website within minutes.

const KEEP = 300; // seconds

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const unesc = (s) =>
  String(s)
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n));

export function slugify(s) {
  return String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'text';
}

async function cached(key, make) {
  const cache = caches.default;
  const req = new Request(`https://journal.cache/${key}`);
  const hit = await cache.match(req);
  if (hit) return hit.json();
  const value = await make();
  if (value) {
    await cache.put(req, new Response(JSON.stringify(value), { headers: { 'cache-control': `public, max-age=${KEEP}` } }));
  }
  return value;
}

// The Google Docs in the Publish folder, newest change first.
export function listDocs(folder) {
  return cached(`list-${folder}`, async () => {
    const res = await fetch(`https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folder)}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const html = await res.text();
    const docs = [];
    const entries = html.split('class="flip-entry"').slice(1);
    for (const e of entries) {
      const id = (e.match(/docs\.google\.com\/document\/d\/([\w-]+)/) || [])[1];
      const title = unesc((e.match(/flip-entry-title">([^<]*)/) || [])[1] || '').trim();
      if (id && title) docs.push({ id, title });
    }
    return docs;
  });
}

// Turns a Google Doc (exported as HTML) into clean text for the website.
export function convertDoc(raw, id) {
  const style = (raw.match(/<style[^>]*>([\s\S]*?)<\/style>/) || [])[1] || '';
  const bold = new Set();
  const italic = new Set();
  for (const m of style.matchAll(/\.(c\d+)\{([^}]*)\}/g)) {
    if (/font-weight:\s*(700|bold)/.test(m[2])) bold.add(m[1]);
    if (/font-style:\s*italic/.test(m[2])) italic.add(m[1]);
  }
  let body = (raw.match(/<body[^>]*>([\s\S]*)<\/body>/) || [])[1] || '';

  // Pictures come inside the export: serve them from our own address instead.
  const images = [];
  body = body.replace(/<img[^>]*src="data:(image\/[\w+.-]+);base64,([^"]+)"[^>]*>/g, (_, type, data) => {
    images.push({ type, data });
    return `<img src="/journal/img/${id}/${images.length - 1}" alt="" loading="lazy">`;
  });

  // Bold and italic live in style classes: turn them into <strong> and <em>.
  const stack = [];
  body = body.replace(/<span\b([^>]*)>|<\/span>/g, (tag, attrs) => {
    if (tag === '</span>') return stack.pop() || '';
    const cls = ((attrs || '').match(/class="([^"]*)"/) || [])[1]?.split(/\s+/) || [];
    const b = cls.some((c) => bold.has(c));
    const i = cls.some((c) => italic.has(c));
    stack.push((i ? '</em>' : '') + (b ? '</strong>' : ''));
    return (b ? '<strong>' : '') + (i ? '<em>' : '');
  });

  // Keep only simple, safe tags and attributes.
  const allowed = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'a', 'img', 'ul', 'ol', 'li', 'blockquote', 'br', 'hr', 'table', 'tbody', 'thead', 'tr', 'td', 'th', 'sup', 'sub']);
  body = body.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  body = body.replace(/<(\/?)([a-zA-Z0-9]+)([^>]*)>/g, (_, close, name, attrs) => {
    name = name.toLowerCase();
    if (!allowed.has(name)) return '';
    if (close) return `</${name}>`;
    if (name === 'a') {
      let href = unesc((attrs.match(/href="([^"]*)"/) || [])[1] || '');
      const q = href.match(/^https:\/\/www\.google\.com\/url\?q=([^&]+)/);
      if (q) href = decodeURIComponent(q[1]);
      if (!/^(https?:|mailto:|\/|#)/.test(href)) return '<a>';
      const ext = /^https?:/.test(href) && !/^https?:\/\/(www\.)?radiowbf\.de/.test(href);
      return `<a href="${esc(href)}"${ext ? ' rel="noopener"' : ''}>`;
    }
    if (name === 'img') {
      const src = (attrs.match(/src="(\/journal\/img\/[^"]+)"/) || [])[1];
      return src ? `<img src="${src}" alt="" loading="lazy">` : '';
    }
    return `<${name}>`;
  });
  body = body.replace(/<(strong|em)><\/\1>/g, '').replace(/<a><\/a>/g, '');

  // The lines at the top ("Kind: Essay", "By: ...", then an optional "---") describe the text.
  const KEYS = /^(kind|by|author|date|language|show|event|event date|summary|photo|photos|picture)\s*:\s*(.*)$/i;
  const meta = {};
  const plain = (h) => unesc(h.replace(/<[^>]+>/g, '')).trim();
  let cut = 0;
  for (const p of body.matchAll(/<p>([\s\S]*?)<\/p>|<h\d>[\s\S]*?<\/h\d>|<(ul|ol)>[\s\S]*?<\/\2>/g)) {
    if (!p[1] && p[1] !== '') break;
    const line = plain(p[1]);
    const m = line.match(KEYS);
    if (m) { const k = m[1].toLowerCase(); if (!(k in meta)) meta[k] = m[2].trim(); cut = p.index + p[0].length; continue; }
    if (!line) { cut = p.index + p[0].length; continue; }
    if (/^[-–—]{1,3}$/.test(line)) cut = p.index + p[0].length;
    break;
  }
  if (Object.keys(meta).length) body = body.slice(cut);
  body = body.replace(/<p>(\s|<br>|<strong><\/strong>|<em><\/em>)*<\/p>/g, '').trim();

  const text = plain(body.replace(/<\/(p|h\d|li)>/g, ' '));
  return {
    meta,
    html: body,
    images,
    cover: images.length ? `/journal/img/${id}/0` : '',
    summary: meta.summary || text.slice(0, 200).replace(/\s+\S*$/, '') + (text.length > 200 ? '…' : ''),
  };
}

export function getDoc(id) {
  return cached(`doc-${id}`, async () => {
    const res = await fetch(`https://docs.google.com/document/d/${encodeURIComponent(id)}/export?format=html`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok || !(res.headers.get('content-type') || '').includes('text/html')) return null;
    return convertDoc(await res.text(), id);
  });
}

// "06.12.2026", "2026-12-06" or "6 December 2026" → a date to sort by.
export function parseDate(s) {
  if (!s) return 0;
  const d = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})/);
  if (d) return Date.UTC(+d[3], +d[2] - 1, +d[1]);
  const t = Date.parse(s.replace(/[.]/g, ' '));
  return Number.isNaN(t) ? 0 : t;
}

// Everything the Journal pages need: every published text with its details, newest first.
export async function journal(folder) {
  const docs = (await listDocs(folder)) || [];
  const full = await Promise.all(docs.map(async (d) => ({ ...d, doc: await getDoc(d.id) })));
  const seen = new Set();
  return full
    .filter((d) => d.doc)
    .map((d) => {
      let slug = slugify(d.title);
      if (seen.has(slug)) slug = `${slug}-${d.id.slice(0, 6).toLowerCase()}`;
      seen.add(slug);
      // A first heading that only repeats the document's name is left out: the page shows the title already.
      const key = (x) => x.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
      let html = d.doc.html;
      const h = html.match(/^<h[1-3]>([\s\S]*?)<\/h[1-3]>/);
      if (h && key(h[1]) === key(d.title)) html = html.slice(h[0].length).trim();
      return { ...d, slug, when: parseDate(d.doc.meta.date), doc: { ...d.doc, html } };
    })
    .sort((a, b) => b.when - a.when || a.title.localeCompare(b.title));
}
