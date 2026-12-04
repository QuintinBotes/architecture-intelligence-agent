// mw1: MediaWiki wikitext → the same canonical Markdown-like text cfs1 produces (src/extract/storage.ts)
// for the md2 extractor (docs/support-matrix-mediawiki.md). Deterministic and inert: templates, parser
// functions, files, tables and extension tags are never expanded (expanding would pull in other pages
// at their current revision); each leaves a visible label. Headings become `#` lines, so md2 gives
// citations heading + occurrence + line selectors; blocks are lines separated by a blank line.
import { sha256 } from '../util.ts';
import { label, type StorageText } from './storage.ts';

export const WIKITEXT_CONVERTER = 'mw1';

// HTML MediaWiki allows in wikitext: the tag is dropped, its text kept. Any other tag is an extension tag.
const HTML = new Set(['b', 'i', 'u', 's', 'em', 'strong', 'code', 'tt', 'kbd', 'var', 'samp', 'sup', 'sub', 'small', 'big', 'span', 'del', 'ins', 'abbr', 'font',
  'p', 'div', 'center', 'blockquote', 'pre', 'br', 'nowiki', 'q', 'cite', 'mark']);
// One token per match: a tag (close, name, self-closing) or text; alternatives never overlap, so the scan is linear.
const TOKEN = /<(\/?)([a-z][\w-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>|[^<]+|</gi;
const LINK = /\[\[([^[\]|]*)(?:\|([^[\]]*))?\]\]/g;
const EXTERNAL = /\[(?:https?:)?\/\/[^\s\]]+(?:\s+([^\]]*))?\]/g;

/** Convert one revision's main-slot wikitext. `title` is the page title from the API (it is not in the text). */
export function wikitextToText(wikitext: string, title: string): StorageText {
  const unresolved: string[] = [];
  const mark = (kind: string, name?: string) => { const l = label(kind, name); unresolved.push(l.trim()); return l; };
  const templateName = (t: string) => /^\{\{\s*#?([^|:}\n]*)/.exec(t)![1].trim();
  let s = wikitext.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?(?:-->|$)/g, '');

  // Templates and parser functions, nested: one label for each outermost one; an unclosed one runs to the end.
  let out = '', depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.startsWith('{{', i)) { if (!depth++) { out += s.slice(start, i); start = i; } i++; }
    else if (depth && s.startsWith('}}', i)) { if (!--depth) { out += mark('template', templateName(s.slice(start, i))); start = i + 2; } i++; }
  }
  s = depth ? out + mark('template', templateName(s.slice(start))) : out + s.slice(start);

  // Extension tags (ref, gallery, math, …): one label, content dropped to the matching close (or the end).
  out = '';
  let skip = '';
  for (const [tok, close, raw, self] of s.matchAll(TOKEN)) {
    const name = raw?.toLowerCase();
    if (skip) { if (name === skip && !self && !(depth += close ? -1 : 1)) skip = ''; continue; }
    if (!name) out += tok;
    else if (name === 'br') out += ' ';
    else if (!HTML.has(name) && !close) { out += mark('tag', name); if (!self) { skip = name; depth = 1; } }
  }
  s = out;
  // Inner links first: a file caption may hold links.
  for (let k = 0; k < 5 && s.includes('[['); k++) {
    s = s.replace(LINK, (_m, target: string, text?: string) => /^\s*:?\s*(?:file|image|media)\s*:/i.test(target) ? mark('file')
      : /^\s*category\s*:/i.test(target) ? '' : (text ?? target.replace(/^\s*:/, '')).trim());
  }
  s = s.replace(EXTERNAL, (_m, text?: string) => text?.trim() || mark('link')).replace(/'{2,5}/g, '').replace(/__[A-Z]+__/g, '');

  const lines: string[] = [];
  let para: string[] = [], table = 0;
  const block = (t: string, prefix = '') => { t = t.replace(/\s+/g, ' ').trim(); if (t) lines.push(prefix + (!prefix && t.startsWith('#') ? `\\${t}` : t)); };
  const flush = () => { block(para.join(' ')); para = []; };
  for (const l of s.split('\n')) {
    if (/^\s*\{\|/.test(l)) { if (!table++) { flush(); lines.push(mark('table').trim()); } continue; }
    if (table) { if (/^\s*\|\}/.test(l)) table--; continue; }
    const h = /^(={1,6})(.+?)\1\s*$/.exec(l);
    if (h) { flush(); block(h[2], `${'#'.repeat(h[1].length)} `); continue; }
    const li = /^[*#]+(.*)$/.exec(l);
    if (li) { flush(); block(li[1], '- '); continue; }
    if (!l.trim() || /^-{4,}\s*$/.test(l)) { flush(); continue; }
    if (/^[:;\s]/.test(l)) { flush(); block(l.replace(/^[:;]+/, '')); continue; } // indent, definition, preformatted: own block
    para.push(l);
  }
  flush();
  const front = ['---', `title: ${JSON.stringify(title)}`, 'representation: wikitext', `converter: ${WIKITEXT_CONVERTER}`,
    `source-digest: "${sha256(wikitext)}"`, `unresolved: ${unresolved.length}`, '---'].join('\n');
  return { text: `${front}\n${lines.join('\n\n')}\n`, unresolved };
}
