import test from 'node:test';
import assert from 'node:assert/strict';
import { updateMessageText } from '../desktop/design-previews/components/message.js';
import MarkdownIt from '../desktop/src/shared/components/vendor/markdown-it/markdown-it.esm.min.mjs';
import { messageSearchText, renderMessageText } from '../desktop/design-previews/components/message-markdown.js';
import { requireDesktop } from './helpers/react-desktop.mjs';
import { createPreviewDocument } from './helpers/preview-dom.mjs';

const descendants = node => [node, ...node.children.flatMap(descendants)];
function host(role = 'assistant') {
  const node = createPreviewDocument().createElement('div');
  Object.assign(node.dataset, { role, messageId: 'reply-1', partIndex: '2' });
  return node;
}
test('search text agrees with rendered inline content, including inert markup and image labels', () => {
  const node = host();
  const source = '仅为**待你确认**的导航建议 &amp; <b>literal</b> [safe](https://example.com/target) [relative](/settings) [invalid](javascript:alert(1)) ![**alt**](https://example.com/x.png)';
  updateMessageText(node, source);
  assert.equal(messageSearchText(source), node.children[0].textContent);
  assert.match(messageSearchText(source), /仅为待你确认的导航建议/);
  assert.doesNotMatch(messageSearchText(source), /example\.com|\/settings/);
});

test('search text keeps code and line breaks without copy controls or Markdown fences', () => {
  const node = host(), source = '> before\n> next\n\n```js\n  **literal**\n\n  [code](target)\n```';
  updateMessageText(node, source);
  const code = descendants(node).find(item => item.tag === 'pre').textContent;
  const extracted = messageSearchText(source);
  assert.ok(extracted.includes(code));
  assert.match(extracted, /before\nnext/);
  assert.doesNotMatch(extracted, /复制代码|```|> /);
  assert.equal(messageSearchText('**user**\r\n\r\n  next\n', 'user'), '**user**\n\n  next');
});

test('assistant Markdown renders semantic typography, decoded entities, lists and tables', () => {
  const node = host();
  updateMessageText(node, '# Title &amp; text\n\n**strong** *em* ~~gone~~ `code`\n\n> Quote\n\n1. one\n2. two\n\n| A | B |\n| --- | --- |\n| X | Y |');
  const tags = descendants(node).map(item => item.tag);
  for (const tag of ['h1', 'strong', 'em', 's', 'code', 'blockquote', 'ol', 'li', 'table', 'th', 'td']) assert.ok(tags.includes(tag), tag);
  assert.equal(node.children[0].textContent, 'Title & text');
});
test('untrusted output remains inert and only explicit safe external links navigate', () => {
  const node = host();
  updateMessageText(node, '<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1)) [relative](/settings) [host](//example.com) [safe](https://example.com)\n\n![remote](https://example.com/a.png)');
  const nodes = descendants(node);
  assert.equal(nodes.some(item => ['img', 'script', 'iframe'].includes(item.tag)), false);
  const links = nodes.filter(item => item.tag === 'a');
  assert.deepEqual(links.map(item => item.attributes.href), ['https://example.com/', 'https://example.com/a.png']);
  assert.ok(links.every(item => item.attributes.rel === 'noopener noreferrer'));
  assert.match(node.textContent, /<img src=x onerror=alert\(1\)>/);
});
test('streaming keeps stable paragraphs and active code elements, including unfinished fences', () => {
  const node = host();
  updateMessageText(node, 'Before\n\n```js\nconst x =');
  const first = node.children[0];
  const pre = descendants(node).find(item => item.tag === 'pre');
  pre.scrollLeft = 70;
  updateMessageText(node, 'Before\n\n```js\nconst x = 1;\n```\n\nAfter');
  assert.equal(node.children[0], first);
  assert.equal(descendants(node).find(item => item.tag === 'pre'), pre);
  assert.equal(pre.scrollLeft, 70);
  assert.equal(pre.children[0].textContent, 'const x = 1;\n');
  const button = descendants(node).find(item => item.tag === 'button');
  assert.equal(button.dataset.action, 'copy-code');
  assert.equal(button.dataset.messageId, 'reply-1');
  assert.ok(button.dataset.blockKey.startsWith('2:'));
  assert.equal(pre.attributes.tabindex, '0');
});
test('user Markdown stays literal and empty updates remove prior content', () => {
  const node = host('user');
  updateMessageText(node, '**literal**\r\nnext');
  assert.equal(node.textContent, '**literal**\nnext');
  assert.equal(descendants(node).some(item => item.tag === 'strong'), false);
  updateMessageText(node, '');
  assert.equal(node.children.length, 0);
});

test('streaming supports nested blocks, unique reading keys and preserves local copy feedback', () => {
  const node = host();
  const source = '> ```ts\n> first\n> ```\n\n```js\nsecond\n```';
  updateMessageText(node, source);
  const buttons = descendants(node).filter(item => item.tag === 'button');
  assert.equal(new Set(buttons.map(button => button.dataset.blockKey)).size, 2);
  buttons[0].dataset.copyState = 'success';
  buttons[0].textContent = '已复制';
  updateMessageText(node, source + '\n\nMore');
  assert.equal(descendants(node).filter(item => item.tag === 'button')[0], buttons[0]);
  assert.equal(buttons[0].textContent, '已复制');
});

test('stable blocks avoid descendant reads while later reference definitions still update earlier links', () => {
  const node = host();
  const source = '**固定段落**\n\n参考 [说明][ref]\n\n';
  updateMessageText(node, source);
  const stable = node.children[0], children = stable.children;
  let reads = 0;
  Object.defineProperty(stable, 'children', { get() { reads++; return children; } });
  for (const url of ['https://example.org/a', 'https://example.org/abc']) {
    updateMessageText(node, source + '[ref]: ' + url);
    assert.equal(node.children[0], stable);
    assert.equal(reads, 0);
    assert.equal(descendants(node.children[1]).find(item => item.tag === 'a').attributes.href, url);
  }
});

test('streaming reuses unchanged inlines for one frame and invalidates them around references', t => {
  const node = host(), stream = { entries: [] };
  const inline = t.mock.method(MarkdownIt.prototype, 'parseInline');
  const lead = '**固定** [链接][ref]\n\n';
  const draw = source => renderMessageText(node, source, { stream });
  draw(lead + '回答');
  draw(lead + '回答中');
  assert.deepEqual(inline.mock.calls.map(call => call.arguments[0]), ['**固定** [链接][ref]', '回答', '回答中']);
  for (const url of ['https://example.org/a', 'https://example.org/b']) {
    draw(lead + '[ref]: ' + url);
    const calls = inline.mock.callCount();
    draw(lead + '[ref]: ' + url + '\n\n下一段');
    assert.equal(inline.mock.callCount(), calls + 1);
    assert.equal(descendants(node).find(item => item.tag === 'a').attributes.href, url);
  }
  draw(lead + '[ref]: javascript:alert(1)');
  assert.equal(descendants(node).some(item => item.tag === 'a'), false);
  draw(lead + '完成');
  assert.equal(descendants(node).some(item => item.tag === 'a'), false);
  draw('');
  assert.equal(stream.entries.length, 0);
  assert.equal(stream.references, undefined);
});

test('streaming reuses closed paragraphs and balanced runs of one long paragraph', t => {
  const counters = { parse: 0, parseInline: 0 };
  for (const name of Object.keys(counters)) {
    const original = MarkdownIt.prototype[name];
    t.mock.method(MarkdownIt.prototype, name, function (value, env) {
      counters[name] += value.length;
      return original.call(this, value, env);
    });
  }
  for (const ending of ['\n\n', '。。']) {
    const chunk = '测试报告：请核对 **定位** 及 [依据](https://example.org/) 的状态。'.padEnd(62, '。') + ending;
    const node = host(), stream = { entries: [] };
    counters.parse = counters.parseInline = 0;
    for (let n = 1; n <= 64; n++) renderMessageText(node, chunk.repeat(n), { stream });
    const source = chunk.repeat(64);
    assert.ok(counters.parse <= 2 * source.length, JSON.stringify(counters));
    assert.ok(counters.parseInline <= 2 * source.length, JSON.stringify(counters));
    const fresh = host();
    renderMessageText(fresh, source);
    assert.equal(node.textContent, fresh.textContent);
    assert.deepEqual(descendants(node).map(item => [item.tag, item.attributes]), descendants(fresh).map(item => [item.tag, item.attributes]));
  }
});

test('stable stream boundaries match a fresh parse across appends, edits and reference changes', () => {
  const node = host(), stream = { entries: [] };
  const snapshot = item => ({ tag: item.tag, attrs: item.attributes, text: item.textContent, children: item.children.map(snapshot) });
  const start = '结果 **成功** [依据](https://example.org/) 后续';
  const lead = start + '\n\n待定 [参考][ref]\n\n';
  for (const sample of [
    start + '\u00a0\u3000  \t文字',
    start + '*未完 **强调** 内容继续*、下一段\n---\n\n重写',
    start + '[未闭合 **强调** 后续](https://example.org/2)后续',
    start + ' &amp; `代码` <https://example.org/> ![图](pic) \u0000',
    lead + '|甲|乙|\n|---|---|\n|1|2|\n\n~~~js\n\n代码\n~~~',
    lead + '> - **列表**\n>\n>   继续\n\n[ref]: https://example.org/',
    lead + '[ref]: javascript:alert(1)',
    '变更\n\n[参考][ref]\n\n[ref]: https://example.org/again',
  ]) {
    for (let i = 1; i <= sample.length; i++) {
      const source = sample.slice(0, i), fresh = host();
      renderMessageText(node, source, { stream });
      renderMessageText(fresh, source);
      assert.deepEqual(snapshot(node), snapshot(fresh), source);
    }
  }
});

test('backwards selection in a stable prefix survives growth and a Markdown suffix becoming a link or emphasis', t => {
  const { JSDOM } = requireDesktop('jsdom');
  const { window } = new JSDOM('<main></main>');
  t.after(() => window.close());
  const node = window.document.querySelector('main'), selection = window.getSelection();
  const stream = { entries: [] };
  for (const [before, delta] of [
    ['前面文字', '继续'],
    ['前面文字 [参考][ref]', '\n\n[ref]: https://example.org/'],
    ['前面文字 **重点', '**'],
    ['~~~js\n前面文字', '继续\n~~~'],
  ]) {
    renderMessageText(node, before, { stream });
    const text = node.querySelector('code, p > span').firstChild;
    selection.setBaseAndExtent(text, 3, text, 1);
    renderMessageText(node, before + delta, { stream });
    assert.equal(selection.toString(), '面文', before);
    assert.equal(selection.anchorNode, text);
    assert.equal(selection.focusNode, text);
    assert.deepEqual([selection.anchorOffset, selection.focusOffset], [3, 1]);
  }
});

test('stream frames agree with one-shot Markdown through rewrites, nested blocks and late references', () => {
  const node = host(), stream = { entries: [] };
  const snapshot = item => ({ tag: item.tag, attrs: item.attributes, text: item.textContent, children: item.children.map(snapshot) });
  const samples = [
    '> - **列表** [链接][ref]\r\n> - _下一行_\n\n[ref]: https://example.org/guide "说明"\n',
    '| a\\|b | &amp; |\n|---|---:|\n| ![图](data:,x) | 文字\u0000 |\n\n~~~js\n<x>\n~~~',
    '[链接][ref]\n\n[ref]: /local\n\n# [链接][ref]\n\n    code\n\n**列表** [链接][ref]',
  ];
  for (const source of samples) {
    for (let i = 1; i <= source.length; i++) {
      const prefix = source.slice(0, i), fresh = host();
      renderMessageText(node, prefix, { stream });
      renderMessageText(fresh, prefix);
      assert.deepEqual(snapshot(node), snapshot(fresh), JSON.stringify(prefix));
    }
  }
});

test('streamed token structure converges with one-shot parsing across every character', () => {
  const source = '## Heading\n\n- **bold** and `code`\n- [safe](https://example.com)\n\n```js\n<script>literal</script>\n```\n\n| A | B |\n| :--- | ---: |\n| 1 | 2 |';
  const streamed = host();
  for (let length = 1; length <= source.length; length++) updateMessageText(streamed, source.slice(0, length));
  const complete = host();
  updateMessageText(complete, source);
  const snapshot = node => ({ tag: node.tag, attrs: node.attributes, text: node.textContent, children: node.children.map(snapshot) });
  assert.deepEqual(snapshot(streamed), snapshot(complete));
});

test('data URLs, credentials, relative and protocol-relative image destinations stay inert', () => {
  const node = host();
  updateMessageText(node, '[data](data:text/html,hello) [vb](vbscript:bad) [obfuscated](jav&#x61;script:bad) [credentials](https://name:password@example.com) ![relative](../secret) ![host](//example.com/x)');
  assert.equal(descendants(node).some(item => item.tag === 'a' || item.tag === 'img'), false);
});

test('unfinished fences preserve whitespace and tight nested lists omit hidden paragraph wrappers', () => {
  const node = host();
  updateMessageText(node, '```js\r\n  line\r\n\r\n');
  assert.equal(descendants(node).find(item => item.tag === 'code').textContent, '  line\n\n');
  updateMessageText(node, '> - parent\n>   - child\n>   - another');
  const nodes = descendants(node);
  assert.equal(nodes.filter(item => item.tag === 'ul').length, 2);
  assert.equal(nodes.filter(item => item.tag === 'li').length, 3);
  assert.equal(nodes.filter(item => item.tag === 'p').length, 0);
});
