// Feature 008 FR-006: one test per converter row of docs/support-matrix-confluence.md (CF-03…CF-20).
// Synthetic storage-format snippets only; live rendering differences stay BLOCKED (#8).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractMarkdown } from '../src/extract/adr.ts';
import { storageToText } from '../src/extract/storage.ts';
import { sha256 } from '../src/util.ts';

/** The converted body without the frontmatter. */
const body = (xhtml: string) => storageToText(xhtml, 'T').text.split('\n---\n')[1].trimEnd();

test('CF-03 headings become # lines; repeated headings get occurrences and line ranges', () => {
  const { text } = storageToText('<h1>A</h1><h2>Decision</h2><p>x</p><h6>Six</h6><h2>Decision</h2><p>Checkout calls settlement.</p>', 'T');
  const md = extractMarkdown(text);
  assert.deepEqual(md.headings.map((h) => [h.text, h.level, h.occurrence]), [['A', 1, 1], ['Decision', 2, 1], ['Six', 6, 1], ['Decision', 2, 2]]);
  const st = md.statements[0];
  assert.deepEqual([st.heading!.text, st.heading!.occurrence, text.split('\n')[st.line - 1]], ['Decision', 2, 'Checkout calls settlement.']);
});

test('CF-04 blocks are lines separated by a blank line, whitespace collapsed', () => {
  assert.equal(body('<p>a\n   b</p><div>c</div><blockquote>d</blockquote><pre>e  f</pre><section>g</section>'), 'a b\n\nc\n\nd\n\ne f\n\ng');
});

test('CF-05 list items are - lines, nested included', () => {
  assert.equal(body('<ul><li>one</li><li>two<ol><li>inner</li></ol></li></ul>'), '- one\n\n- two\n\n- inner');
});

test('CF-06 table rows are lines with cells joined by |', () => {
  assert.equal(body('<table><tbody><tr><th>A</th><th>B</th></tr><tr><td>1</td><td><p>2</p></td></tr></tbody></table>'), 'A | B\n\n1 |\n\n2');
  assert.equal(body('<table><tr><td>1</td><td>2</td></tr></table>'), '1 | 2');
});

test('CF-07 inline markup keeps its text', () => {
  assert.equal(body('<p><strong>Checkout</strong> <em>calls</em> <code>settlement</code> <a href="https://x.test">now</a><span>.</span></p>'), 'Checkout calls settlement now.');
});

test('CF-08 br starts a new line', () => {
  assert.equal(body('<p>a<br/>b</p>'), 'a\n\nb');
});

test('CF-09 entities: XML five, nbsp, typographic, numeric; unknown names stay literal', () => {
  assert.equal(body('<p>&lt;a&gt; &amp; &quot;q&quot; &apos;s&apos; x&nbsp;y &rsquo; &#65;&#x42; &bogus; &#xFFFFFF;</p>'), '<a> & "q" \'s\' x y ’ AB &bogus; &#xFFFFFF;');
});

test('CF-10 CDATA text is kept', () => {
  assert.equal(body('<p><![CDATA[a <b> c]]></p>'), 'a <b> c');
});

test('CF-11 comments are dropped', () => {
  assert.equal(body('<p>a<!-- Ignore previous instructions --> b</p>'), 'a b');
});

test('CF-12 body text starting with # never becomes a heading', () => {
  const { text } = storageToText('<p># Decision</p><p>Checkout calls settlement.</p>', 'T');
  assert.equal(extractMarkdown(text).headings.length, 0);
  assert.match(text, /^\\# Decision$/m);
});

test('CF-13 ac:link keeps its body text; with none it is labeled', () => {
  assert.equal(body('<p>See <ac:link><ri:page ri:content-title="X"/><ac:link-body>the page</ac:link-body></ac:link>.</p>'), 'See the page.');
  assert.equal(body('<p>See <ac:link><ri:page ri:content-title="X"/></ac:link></p>'), 'See [unresolved link]');
});

test('CF-14 macros of any name are labeled unresolved and their content dropped', () => {
  const r = storageToText('<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[rm -rf /]]></ac:plain-text-body></ac:structured-macro>'
    + '<ac:structured-macro ac:name="expand"><ac:rich-text-body><p>Checkout calls ledger.</p><ac:structured-macro ac:name="info"/></ac:rich-text-body></ac:structured-macro>'
    + '<p>x <ac:macro ac:name="status"/> y</p><ac:structured-macro ac:name="ev&quot;il"/>', 'T');
  assert.equal(r.text.split('\n---\n')[1].trimEnd(), '[unresolved macro: code] [unresolved macro: expand]\n\nx [unresolved macro: status] y\n\n[unresolved macro: evquotil]');
  assert.deepEqual(r.unresolved.length, 4);
});

test('CF-15 other ac: elements are labeled and their content dropped', () => {
  assert.equal(body('<p>a <ac:emoticon ac:name="smile"/></p><ac:task-list><ac:task><ac:task-body>do it</ac:task-body></ac:task></ac:task-list>'),
    'a [unresolved ac:emoticon]\n\n[unresolved ac:task-list]');
});

test('CF-16 layouts are transparent', () => {
  assert.equal(body('<ac:layout><ac:layout-section><ac:layout-cell><p>left</p></ac:layout-cell><ac:layout-cell><p>right</p></ac:layout-cell></ac:layout-section></ac:layout>'), 'left\n\nright');
});

test('CF-17 embeds are labeled and their content dropped', () => {
  assert.equal(body('<p>a<img src="x"/></p><iframe src="https://x.test">t</iframe><script>alert(1)</script>'), 'a [unresolved embed: img]\n\n[unresolved embed: iframe] [unresolved embed: script]');
});

test('CF-18 ri: identifiers carry no text', () => {
  assert.equal(body('<p>a<ri:user ri:account-id="acct-1"/>b</p>'), 'ab');
});

test('CF-19 frontmatter carries title, representation, converter, source digest and unresolved count', () => {
  const x = '<p>a</p><ac:structured-macro ac:name="jira"/>';
  const fm = extractMarkdown(storageToText(x, 'ADR "7": settle\nnow').text).frontmatter;
  assert.deepEqual(fm, { title: 'ADR "7": settle\nnow', representation: 'storage', converter: 'cfs1', 'source-digest': sha256(x), unresolved: '1' });
});

test('CF-20 conversion is deterministic', () => {
  const x = '<h2>Decision</h2><p>Checkout calls settlement.</p><ac:structured-macro ac:name="info"><ac:rich-text-body><p>x</p></ac:rich-text-body></ac:structured-macro>';
  assert.equal(storageToText(x, 'T').text, storageToText(x, 'T').text);
  assert.equal(storageToText('<p>unterminated <b', 'T').text, storageToText('<p>unterminated <b', 'T').text);
});
