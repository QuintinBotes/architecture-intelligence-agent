// md2: deterministic extraction of declared statements from Markdown decision records and notes.
// md2 = md1 plus fenced mermaid sequence diagrams and per-section uninterpreted counts; fenced lines are never prose.
// Configuration rules (#92) are md2 statements too: they add sentence forms and change no form md2 read before.
// The grammar is deliberately small; sentences it cannot read are counted, never guessed at.
// Text is data: HTML comments and anything resembling an instruction are never interpreted.
import { parseYAML } from '../../vendor/unknot/yaml.mjs';

export const MD_PARSER = 'md2';

export interface Heading { text: string; level: number; occurrence: number; startLine: number; endLine: number }
export interface Statement {
  subject: string; predicate: string; object: string; style?: string; env?: string;
  settings?: Record<string, string>; // module-federation settings a `shares` rule requires; a waiver's until, owner and reason
  ruleId?: string; severity?: 'must' | 'should' | 'may'; // from a `Rule <id> (MUST):` prefix (#127)
  line: number; heading: Heading | null; text: string;
}
export interface MarkdownFacts {
  frontmatter: Record<string, string>;
  frontmatterLines: Record<string, number>; // 1-based line of each top-level frontmatter key
  title: string | null;
  headings: Heading[];
  statements: Statement[];
  targetDate: string | null;
  uninterpreted: Record<string, number>; // per section heading: sentences or diagram lines in decision/finding sections no rule matched
  visible: string[]; // the text's lines with HTML comments blanked, so line numbers match the source
  body: number; // 0-based index of the first line after the frontmatter
}

const NAME = String.raw`([A-Za-z][\w.\-]*)`;
// Configuration rules (#92): a repository path or glob (`*` one segment, `**/` any), a key of one or two segments, a package name.
const PATH = '`?([\\w.*@/-]+)`?';
const PKG = '`?(?:@[\\w.*-]+/)?[\\w.*:-]+(?:/[\\w.*-]+)*`?';
const SETTING = '`?(?:singleton|eager|import: false)`?';
const RULES: { re: RegExp; build: (m: RegExpExecArray) => Omit<Statement, 'line' | 'heading' | 'text'> }[] = [
  { re: new RegExp(String.raw`^(?:in (\w+), )?${NAME} publishes ${NAME}(?: (asynchronously|synchronously))?\.?$`, 'i'),
    build: (m) => ({ env: m[1]?.toLowerCase(), subject: m[2], predicate: 'publishes', object: m[3], style: m[4] ? style(m[4]) : 'async-event' }) },
  { re: new RegExp(String.raw`^(?:in (\w+), )?${NAME} consumes ${NAME}\.?$`, 'i'),
    build: (m) => ({ env: m[1]?.toLowerCase(), subject: m[2], predicate: 'consumes', object: m[3] }) },
  { re: new RegExp(String.raw`^(?:in (\w+), )?${NAME} calls ${NAME}(?: (asynchronously|synchronously))?\.?$`, 'i'),
    build: (m) => ({ env: m[1]?.toLowerCase(), subject: m[2], predicate: 'calls', object: m[3], style: m[4] ? style(m[4]) : 'unspecified' }) },
  { re: new RegExp(String.raw`^(?:in (\w+), )?${NAME} no longer calls ${NAME}\.?$`, 'i'),
    build: (m) => ({ env: m[1]?.toLowerCase(), subject: m[2], predicate: 'retires-call', object: m[3] }) },
  { re: new RegExp(String.raw`^${NAME} is owned by ${NAME}\.?$`, 'i'),
    build: (m) => ({ subject: m[1], predicate: 'owned_by', object: m[2] }) },
  { re: new RegExp(String.raw`^each \x60?([\w.*@/-]+/package\.json)\x60? declares \x60?([^\s.\x60]+(?:\.[^\s.\x60]+)?)\x60?$`, 'i'),
    build: (m) => ({ subject: m[1], predicate: 'declares-key', object: m[2] }) },
  { re: new RegExp(String.raw`^${PATH} shares \x60?([\w.@/-]+)\x60? with (${SETTING}(?:(?:,? and |, )${SETTING})*)$`, 'i'),
    build: (m) => ({ subject: m[1], predicate: 'shares', object: m[2], settings: Object.fromEntries(m[3].match(/singleton|eager|import: false/gi)!
      .map((x) => (x.toLowerCase() === 'import: false' ? ['import', 'false'] : [x.toLowerCase(), 'true']))) }) },
  // #216: no file a path matches imports a package its nearest declaring package.json lists only as a devDependency.
  { re: new RegExp(String.raw`^${PATH} does not import dev dependencies( except type-only imports)?$`, 'i'),
    build: (m) => ({ subject: m[1], predicate: 'forbids-dev-deps', object: 'devDependencies', ...(m[2] ? { settings: { except: 'type_only' } } : {}) }) },
  // #195: no file a path matches imports a declared package; `*` is one segment (`@nestjs/*`, `node:*`).
  { re: new RegExp(String.raw`^${PATH} does not import packages? (${PKG}(?:(?:,? and |, )${PKG})*)( except type-only imports)?$`, 'i'),
    build: (m) => ({ subject: m[1], predicate: 'forbids-package', object: list(m[2]), ...(m[3] ? { settings: { except: 'type_only' } } : {}) }) },
  // #207: the complement, an allowlist of packages.
  { re: new RegExp(String.raw`^${PATH} may only import packages? (${PKG}(?:(?:,? and |, )${PKG})*)( except type-only imports)?$`, 'i'),
    build: (m) => ({ subject: m[1], predicate: 'allows-packages', object: list(m[2]), ...(m[3] ? { settings: { except: 'type_only' } } : {}) }) },
  // An import rule (#126): no file a path matches imports a file another path matches.
  { re: new RegExp(String.raw`^${PATH} does not import ${PATH}( except type-only imports)?$`, 'i'),
    build: (m) => ({ subject: m[1], predicate: 'forbids-import', object: m[2], ...(m[3] ? { settings: { except: 'type_only' } } : {}) }) },
  // #167: a module's public entry file.
  { re: new RegExp(String.raw`^each \x60?([\w.*@/-]+/\*)\x60? is imported only through its \x60?([\w.@-]+(?:/[\w.@-]+)*)\x60?$`, 'i'),
    build: (m) => ({ subject: m[1], predicate: 'entry-point', object: m[2] }) },
  // #168: the transitive form, through any number of imports.
  { re: new RegExp(String.raw`^${PATH} does not reach ${PATH}$`, 'i'), build: (m) => ({ subject: m[1], predicate: 'forbids-reach', object: m[2] }) },
  // #148: an allowlist, independent siblings and layers. A list is `a, b and c`, kept as `a, b, c`.
  { re: new RegExp(String.raw`^${PATH} may only import (${PATH}(?:(?:,? and |, )${PATH})*)$`, 'i'),
    build: (m) => ({ subject: m[1], predicate: 'allows-imports', object: list(m[2]) }) },
  // An inbound allowlist: only the listed paths may import the subject.
  { re: new RegExp(String.raw`^${PATH} is imported only by (${PATH}(?:(?:,? and |, )${PATH})*)$`, 'i'),
    build: (m) => ({ subject: m[1], predicate: 'allows-importers', object: list(m[2]) }) },
  { re: new RegExp(String.raw`^each \x60?([\w.*@/-]+/\*)\x60? is independent$`, 'i'), build: (m) => ({ subject: m[1], predicate: 'independent', object: m[1] }) },
  // #149: no import cycle among the children of a directory.
  { re: new RegExp(String.raw`^each \x60?([\w.*@/-]+/\*)\x60? is free of import cycles$`, 'i'), build: (m) => ({ subject: m[1], predicate: 'acyclic', object: m[1] }) },
  { re: new RegExp(String.raw`^layers, top to bottom: (${PATH}(?:(?:,? and |, )${PATH})+)$`, 'i'),
    build: (m) => { const l = list(m[1]); return { subject: l.split(', ')[0], predicate: 'layers', object: l }; } },
];
// A stable rule ID and severity before any sentence above (#127): `Rule SET-1 (MUST): checkout calls settlement`.
const RULE_PREFIX = /^rule ([A-Za-z][\w:.-]*)(?: \((must|should|may)\))?:\s+(.+)$/i;
// A waiver (#127): `Waives SET-1 for checkout/** until 2027-03-01, owned by team-checkout: <reason>`. One sentence.
RULES.push({ re: new RegExp(String.raw`^waives ([A-Za-z][\w:.-]*) for ${PATH} until (\d{4}-\d{2}-\d{2}), owned by ([^:]+?): (.+)$`, 'i'),
  build: (m) => ({ subject: m[1], predicate: 'waives', object: m[2], settings: { until: m[3], owner: m[4], reason: m[5] } }) });
const IGNORING = new RegExp(String.raw`, ignoring (${PATH}(?:(?:,? and |, )${PATH})*)$`, 'i');
const IMPORT_PREDICATES = new Set(['forbids-import', 'forbids-package', 'allows-packages', 'forbids-dev-deps', 'forbids-reach', 'entry-point', 'allows-imports', 'allows-importers', 'independent', 'layers', 'acyclic']);
const list = (s: string) => s.split(/,? and |, /).map((x) => x.replace(/`/g, '').trim()).join(', ');
const style = (w: string) => (w.toLowerCase() === 'asynchronously' ? 'async-event' : 'sync');
const INTERPRETED_SECTIONS = /^(decision|decision outcome|findings|current state)$/i;
// Mermaid sequence diagrams: solid arrows are calls (`-)` async); dotted arrows are replies and are not read.
const ARROW = /^(.+?)\s*(-->>|--\)|-->|->>|-\)|->)\s*[+-]?\s*([^:]+?)\s*(?::\s*(.*?))?$/;
const PARTICIPANT = /^(?:participant|actor)\s+(.+?)(?:\s+as\s+(.+?))?$/i;

/** `idsOf` gives the reviewed mapping ids a name resolves to; diagram participants must resolve to exactly one. */
export function extractMarkdown(text: string, idsOf: (name: string) => string[] = () => []): MarkdownFacts {
  const lines = text.split('\n');
  let body = 0;
  let frontmatter: Record<string, string> = {};
  const frontmatterLines: Record<string, number> = {};
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) {
      const parsed = parseYAML(lines.slice(1, end).join('\n'));
      if (parsed && typeof parsed === 'object') {
        frontmatter = Object.fromEntries(Object.entries(parsed as object).map(([k, v]) => [k, String(v)]));
      }
      for (let i = 1; i < end; i++) {
        const k = /^([\w-]+)\s*:/.exec(lines[i])?.[1];
        if (k && k in frontmatter && !(k in frontmatterLines)) frontmatterLines[k] = i + 1;
      }
      body = end + 1;
    }
  }
  // Blank out HTML comments (keeps line numbers) so hidden text is never interpreted.
  const visible = lines.map((l) => l);
  let inComment = false;
  for (let i = body; i < visible.length; i++) {
    let l = visible[i], out = '';
    while (l.length) {
      if (inComment) {
        const e = l.indexOf('-->');
        if (e < 0) { l = ''; break; }
        l = l.slice(e + 3); inComment = false;
      } else {
        const s = l.indexOf('<!--');
        if (s < 0) { out += l; l = ''; break; }
        out += l.slice(0, s); l = l.slice(s + 4); inComment = true;
      }
    }
    visible[i] = out;
  }

  const headings: Heading[] = [];
  const seen = new Map<string, number>();
  for (let i = body; i < visible.length; i++) {
    const m = /^(#{1,6})\s+(.+?)\s*$/.exec(visible[i]);
    if (!m) continue;
    const textH = m[2];
    const occ = (seen.get(textH) ?? 0) + 1;
    seen.set(textH, occ);
    headings.push({ text: textH, level: m[1].length, occurrence: occ, startLine: i + 1, endLine: visible.length });
  }
  for (let h = 0; h < headings.length; h++) {
    const next = headings.slice(h + 1).find((x) => x.level <= headings[h].level);
    headings[h].endLine = next ? next.startLine - 1 : visible.length;
  }
  const headingAt = (line: number) =>
    headings.filter((h) => h.startLine <= line && line <= h.endLine).sort((a, b) => b.level - a.level)[0] ?? null;

  const statements: Statement[] = [];
  const uninterpreted: Record<string, number> = {};
  let targetDate: string | null = null;
  let envHeading: Heading | null = null, env: string | undefined;
  // An open fenced block: its marker, info string, whether it is a sequence diagram (null until its first line), participant labels.
  let fence: { marker: string; info: string; seq: boolean | null; labels: Map<string, string> } | null = null;
  const resolved = (n: string | undefined) => (n && idsOf(n).length === 1 ? n : undefined);
  for (let i = body; i < visible.length; i++) {
    const raw = visible[i].trim();
    const f = /^(`{3,}|~{3,})\s*(.*)$/.exec(raw);
    if (fence && f && raw.startsWith(fence.marker) && !f[2]) { fence = null; continue; }
    if (!fence && f) { fence = { marker: f[1], info: f[2].toLowerCase(), seq: null, labels: new Map() }; continue; }
    if (!raw || raw.startsWith('#')) continue;
    const heading = headingAt(i + 1);
    if (!heading || !INTERPRETED_SECTIONS.test(heading.text)) continue;
    if (heading !== envHeading) { envHeading = heading; env = undefined; }
    const skip = () => { uninterpreted[heading.text] = (uninterpreted[heading.text] ?? 0) + 1; };
    if (fence) {
      if (raw.startsWith('%%')) continue;
      if (fence.seq === null) { fence.seq = fence.info === 'mermaid' && raw === 'sequenceDiagram'; if (fence.seq) continue; }
      if (!fence.seq) { skip(); continue; }
      const p = PARTICIPANT.exec(raw);
      if (p) { if (p[2]) fence.labels.set(p[1], p[2]); continue; }
      const a = ARROW.exec(raw);
      if (!a) { skip(); continue; }
      const name = (x: string) => resolved(fence!.labels.get(x)) ?? resolved(x);
      const from = name(a[1]), to = name(a[3]);
      const event = [to, a[4]].find((n) => resolved(n) && idsOf(n!)[0].startsWith('event:'));
      // Unresolved participants, self-arrows and dotted replies are counted, never guessed at.
      if (a[2].startsWith('--') || !from || !(to || event) || a[1] === a[3] || (!event && idsOf(from)[0] === idsOf(to!)[0])) { skip(); continue; }
      const base = { subject: from, env, line: i + 1, heading, text: raw };
      statements.push(event ? { ...base, predicate: 'publishes', object: event, style: 'async-event' }
        : { ...base, predicate: 'calls', object: to!, style: a[2] === '-)' ? 'async-event' : 'sync' });
      continue;
    }
    for (const s of raw.split(/(?<=\.)\s+/)) {
      const sentence = s.replace(/\.$/, '');
      const td = /^target date:\s*(\d{4}-(?:Q[1-4]|\d{2}(?:-\d{2})?))$/i.exec(sentence);
      if (td) { targetDate = td[1]; continue; }
      const pre = RULE_PREFIX.exec(sentence);
      const full = pre ? pre[3] : sentence;
      // #214: an import rule may leave paths out; on any other sentence the suffix is not read.
      const ig = IGNORING.exec(full), body = ig ? full.slice(0, ig.index) : full;
      const rule = RULES.map((r) => ({ r, m: r.re.exec(body) })).find((x) => x.m);
      const built = rule && rule.r.build(rule.m!);
      if (!built || (pre && built.predicate === 'waives') || (ig && !IMPORT_PREDICATES.has(built.predicate))) { skip(); continue; }
      const st = { ...built, ...(ig ? { settings: { ...built.settings, ignore: list(ig[1]) } } : {}),
        ...(pre ? { ruleId: pre[1], ...(pre[2] ? { severity: pre[2].toLowerCase() as Statement['severity'] } : {}) } : {}) };
      // md2: an environment named in a sentence applies to later sentences of the same section.
      env = st.env ?? env;
      statements.push({ ...st, env, line: i + 1, heading, text: s });
    }
  }
  const title = frontmatter.title ?? headings.find((h) => h.level === 1)?.text ?? null;
  return { frontmatter, frontmatterLines, title, headings, statements, targetDate, uninterpreted, visible, body };
}

/** Start of a quarter or date as an ISO instant; null when unparseable. */
export function dateStart(d: string | null): string | null {
  if (!d) return null;
  const q = /^(\d{4})-Q([1-4])$/.exec(d);
  if (q) return new Date(Date.UTC(Number(q[1]), (Number(q[2]) - 1) * 3, 1)).toISOString();
  const t = Date.parse(d);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}
