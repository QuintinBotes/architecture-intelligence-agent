// cfs1: Confluence Cloud storage format (XHTML) → canonical Markdown-like text for the md2
// extractor (docs/support-matrix-confluence.md). Deterministic and inert: markup is data, nothing
// is fetched, and macros and embeds are never resolved: each leaves a visible label in place of
// its content. Blocks become lines separated by a blank line; headings become `#` lines, so md2
// gives citations heading + occurrence + line selectors over this text.
import { sha256 } from '../util.ts';

export const STORAGE_CONVERTER = 'cfs1';

const BLOCK = new Set(['p', 'div', 'li', 'tr', 'blockquote', 'pre', 'table', 'tbody', 'thead', 'ul', 'ol', 'section', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
// Page layout and link bodies only wrap ordinary content.
const TRANSPARENT = new Set(['ac:layout', 'ac:layout-section', 'ac:layout-cell', 'ac:plain-text-link-body', 'ac:link-body']);
const EMBED = new Set(['script', 'style', 'iframe', 'object', 'embed', 'img']);
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…',
};
const decode = (s: string) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
  if (e[0] !== '#') return ENTITIES[e] ?? m;
  const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : m;
});
// One token per match: comment, CDATA, tag (name, attributes, self-closing) or text. Alternatives never overlap, so the scan is linear.
const TOKEN = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)|<(\/?)([A-Za-z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|[^<]+|</g;
const attr = (attrs: string, name: string) => new RegExp(`${name}\\s*=\\s*"([^"]*)"`).exec(attrs)?.[1];
export const label = (kind: string, name = '') => ` [unresolved ${kind}${name ? `: ${name.replace(/[^\w.-]/g, '') || '?'}` : ''}] `;

export interface StorageText { text: string; unresolved: string[] }

/** Convert one storage-format body. `title` is the page title from the API (it is not in the body). */
export function storageToText(xhtml: string, title: string): StorageText {
  const lines: string[] = [];
  const unresolved: string[] = [];
  let buf = '', prefix = '', skip = 0, linkStart = -1;
  const flush = () => {
    const t = buf.replace(/\s+/g, ' ').trim();
    if (t) lines.push(prefix.startsWith('#') ? `${prefix}${t}` : prefix + (t.startsWith('#') ? `\\${t}` : t)); // body text never becomes a heading
    buf = ''; prefix = '';
  };
  const mark = (kind: string, name?: string) => { const l = label(kind, name); unresolved.push(l.trim()); buf += l; };

  for (const m of xhtml.matchAll(TOKEN)) {
    const [tok, cdata, close, rawName, attrs, selfClose] = m;
    if (tok.startsWith('<!--')) continue;
    const name = rawName?.toLowerCase();
    if (skip) { // inside an unresolved element: count depth, drop everything
      if (name && !selfClose) skip += close ? -1 : 1;
      continue;
    }
    if (cdata !== undefined) { buf += cdata; continue; }
    if (!name) { buf += decode(tok); continue; }
    if (name.startsWith('ri:')) continue; // resource identifiers carry no text
    if (name === 'ac:link') {
      if (!close) linkStart = buf.length;
      else if (linkStart >= 0) { if (!buf.slice(linkStart).trim()) mark('link'); linkStart = -1; }
      continue;
    }
    if (TRANSPARENT.has(name)) continue;
    if (name.startsWith('ac:') || EMBED.has(name)) {
      if (close) continue;
      if (name === 'ac:structured-macro' || name === 'ac:macro') mark('macro', attr(attrs, 'ac:name') ?? '?');
      else mark(name.startsWith('ac:') ? name : 'embed', name.startsWith('ac:') ? '' : name);
      if (!selfClose) skip = 1;
      continue;
    }
    if (name === 'br') { const p = prefix; flush(); prefix = p.startsWith('#') ? p : ''; continue; }
    if (name === 'td' || name === 'th') { if (!close && buf.trim()) buf += ' | '; continue; }
    if (!BLOCK.has(name)) continue; // inline markup (strong, em, code, a, span, …): keep its text
    flush();
    if (!close && /^h[1-6]$/.test(name)) prefix = `${'#'.repeat(Number(name[1]))} `;
    else if (!close && name === 'li') prefix = '- ';
  }
  flush();
  const body = lines.join('\n\n');
  const front = ['---', `title: ${JSON.stringify(title)}`, 'representation: storage', `converter: ${STORAGE_CONVERTER}`,
    `source-digest: "${sha256(xhtml)}"`, `unresolved: ${unresolved.length}`, '---'].join('\n');
  return { text: `${front}\n${body}\n`, unresolved };
}
