// @ts-check
import MarkdownIt from './vendor/markdown-it/markdown-it.esm.min.mjs';

/** @typedef {import('./vendor/markdown-it/markdown-it.esm.min.mjs').MarkdownToken} MarkdownToken */
/** @typedef {{ tag: string; children: MessageNode[]; attrs: Record<string, string>; text?: string }} MessageNode */
/** @typedef {{ messageId: string; partIndex: string; copyCode: boolean }} RenderContext */

/** @typedef {{ entries: { source: string; nodes: MessageNode[] }[]; references?: string }} InlineCache */
const options = { html: false, breaks: true, linkify: false, typographer: false };
const markdown = new MarkdownIt(options);
/** @type {MarkdownIt | undefined} */
let blocks;
const allowedTags = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'ul', 'ol', 'li', 'strong', 'em', 's', 'table', 'thead', 'tbody', 'tr', 'th', 'td']);
/** @type {WeakMap<Element, MessageNode>} */
const rendered = new WeakMap();
/**
 * @param {string} tag
 * @param {MessageNode[]} [children]
 * @param {Record<string, string>} [attrs]
 * @param {string} [text]
 * @returns {MessageNode}
 */
const block = (tag, children = [], attrs = {}, text) => ({ tag, children, attrs, text });
/** @param {string} value */
const text = value => block('span', [], {}, value);

// V8 slices can retain their entire input. Give each retained stream block
// its own backing string so older frames can be collected in WebView2.
/** @param {string} value */
const streamContent = value => (' ' + value).slice(1);

/** @param {string | null} value */
function safeHref(value) {
  if (!value || !/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
/** @param {string | null} value */
function linkAttrs(value) {
  const href = safeHref(value);
  return href ? { href, target: '_blank', rel: 'noopener noreferrer' } : null;
}
/**
 * @param {MarkdownToken[]} tokens
 * @param {RenderContext} context
 * @param {string} [path]
 * @param {(token: MarkdownToken, path: string) => MessageNode[]} [inline]
 */
function tokenTree(tokens, context, path = '', inline) {
  /** @type {MessageNode[]} */
  const root = [];
  const stack = [root];
  tokens.forEach((token, index) => {
    // markdown-it marks the paired paragraph tokens of a tight list hidden.
    if (token.hidden) return;
    const key = `${context.partIndex}:${path}${index}`;
    const children = stack[stack.length - 1];
    if (token.nesting === -1) { if (stack.length > 1) stack.pop(); return; }
    if (token.type === 'inline') {
      const nested = `${path}${index}.`;
      children.push(...(inline ? inline(token, nested) : tokenTree(token.children || [], context, nested)));
      return;
    }
    if (token.type === 'fence' || token.type === 'code_block') {
      const info = token.info.trim().split(/\s+/)[0];
      const language = (inline ? streamContent(info) : info) || '纯文本';
      children.push(block('div', [
        block('div', [text(language), ...(context.copyCode ? [block('button', [], {
          type: 'button', 'data-action': 'copy-code', 'data-message-id': context.messageId,
          'data-block-key': key, 'aria-label': '复制代码',
        }, '复制代码')] : [])], { class: 'markdown-code__header' }),
        block('pre', [block('code', [], {}, inline ? streamContent(token.content) : token.content)], {
          tabindex: '0', role: 'region', 'aria-label': `${language} 代码`, 'data-reading-key': key,
        }),
      ], { class: 'markdown-code' }));
      return;
    }
    if (token.type === 'image') {
      const attrs = linkAttrs(token.attrGet('src'));
      const label = token.content || '图片';
      children.push(attrs ? block('a', [], attrs, `图片：${label}（打开链接）`) : text(`图片：${label}`));
      return;
    }
    if (token.nesting === 1) {
      /** @type {Record<string, string>} */
      const attrs = {};
      let tag = allowedTags.has(token.tag) ? token.tag : 'span';
      if (token.type === 'link_open') {
        const safe = linkAttrs(token.attrGet('href'));
        if (safe) { tag = 'a'; Object.assign(attrs, safe); }
      }
      if (tag === 'ol') {
        const start = token.attrGet('start');
        if (start && /^\d+$/.test(start)) attrs.start = start;
      }
      if (tag === 'th' || tag === 'td') {
        const alignment = /^text-align:(left|center|right)$/.exec(token.attrGet('style') || '');
        if (alignment) attrs.class = `markdown-align-${alignment[1]}`;
      }
      const node = block(tag, [], attrs);
      if (tag === 'table') children.push(block('div', [node], {
        class: 'markdown-table', tabindex: '0', role: 'region', 'aria-label': '表格，可横向滚动', 'data-reading-key': key,
      }));
      else children.push(node);
      stack.push(node.children);
      return;
    }
    if (token.type === 'code_inline') children.push(block('code', [], {}, token.content));
    else if (token.type === 'softbreak' || token.type === 'hardbreak') children.push(block('br'));
    else if (token.type === 'hr') children.push(block('hr'));
    else children.push(text(token.content));
  });
  return root;
}

// A late reference definition can change earlier blocks. Compare the parsed
// result once per top-level block before walking any of its DOM descendants.
/** @param {MessageNode} a @param {MessageNode} b */
function sameBlock(a, b) {
  if (a.tag !== b.tag || a.text !== b.text || a.children.length !== b.children.length) return false;
  for (const name in a.attrs) if (a.attrs[name] !== b.attrs[name]) return false;
  for (const name in b.attrs) if (!(name in a.attrs)) return false;
  for (let i = 0; i < a.children.length; i++) {
    if (!sameBlock(a.children[i], b.children[i])) return false;
  }
  return true;
}

// Reconcile trusted descriptors, not HTML. Stable block/pre nodes preserve focus
// and independent reading positions while the last streamed token changes.
/** @param {Element} host @param {MessageNode[]} descriptors */
function reconcile(host, descriptors, topLevel = false) {
  descriptors.forEach((next, index) => {
    let node = host.children[index];
    const previous = node && rendered.get(node);
    if (topLevel && previous && sameBlock(previous, next)) return;
    if (!node || previous?.tag !== next.tag) {
      const replacement = host.ownerDocument.createElement(next.tag);
      if (node) node.replaceWith(replacement);
      else host.append(replacement);
      node = replacement;
    }
    for (const name of Object.keys(previous?.attrs || {})) {
      if (!(name in next.attrs)) node.removeAttribute(name);
    }
    for (const [name, value] of Object.entries(next.attrs)) {
      if (previous?.attrs[name] !== value) node.setAttribute(name, value);
    }
    if ((/** @type {Element & { dataset?: DOMStringMap }} */ (node)).dataset?.copyState && next.tag === 'button') {
      // Clipboard state belongs to the interaction controller.
    } else if (next.text !== undefined) {
      const current = node.textContent;
      if (current !== next.text) {
        // Keep selections in a stable prefix, including when the suffix
        // becomes its own emphasis or link node as Markdown is completed.
        const child = /** @type {Text | null} */ (node.firstChild);
        if (child?.nodeType === 3 && !child.nextSibling && current &&
            (next.text.startsWith(current) || current.startsWith(next.text))) {
          const offset = Math.min(current.length, next.text.length);
          child.replaceData(offset, current.length - offset, next.text.slice(offset));
        } else node.textContent = next.text;
      }
    } else {
      if (previous?.text !== undefined) node.textContent = '';
      reconcile(node, next.children);
    }
    rendered.set(node, next);
  });
  while (host.children.length > descriptors.length) host.children[host.children.length - 1].remove();
}

// Read the same trusted descriptors as the renderer. Inline nodes concatenate,
// while block boundaries remain separate and code whitespace stays untouched.
/** @param {unknown} value */
export function messageSearchText(value, role = 'assistant') {
  const source = String(value || '').replace(/\r\n?/g, '\n');
  if (role === 'user') return source.replace(/\n+$/, '');
  const tree = tokenTree(markdown.parse(source, {}), { messageId: '', partIndex: '0', copyCode: false });
  let result = '', separator = '';
  const boundary = () => { if (result && !result.endsWith('\n')) separator = '\n'; };
  /** @param {MessageNode} node */
  function visit(node) {
    if (node.tag === 'br') { result += separator + '\n'; separator = ''; return; }
    const separate = /^(?:p|h[1-6]|blockquote|[uo]l|li|div|pre|table|thead|tbody|tr|th|td|hr)$/.test(node.tag);
    if (separate) boundary();
    if (node.text !== undefined) { result += separator + node.text; separator = ''; }
    else node.children.forEach(visit);
    if (separate) boundary();
  }
  tree.forEach(visit);
  return result;
}

// Parse all blocks on every frame. A later definition can change any earlier
// link or image, so compare markdown-it's full label -> { title, href } table.
/** @param {string} source @param {RenderContext} context @param {InlineCache} stream */
function streamTree(source, context, stream) {
  blocks ??= new MarkdownIt(options).disable('inline');
  /** @type {Record<string, unknown>} */
  const env = {};
  const tokens = blocks.parse(source, env);
  const references = env.references ? JSON.stringify(env.references) : undefined;
  const { entries } = stream;
  if (stream.references !== references) {
    entries.length = 0;
    stream.references = references;
  }
  let index = 0;
  const tree = tokenTree(tokens, context, '', (token, path) => {
    const entry = entries[index];
    if (entry?.source === token.content) {
      index++;
      return entry.nodes;
    }
    const sourceText = streamContent(token.content);
    const children = markdown.parseInline(sourceText, env)[0].children || [];
    const nodes = tokenTree(children, context, path);
    entries[index++] = { source: sourceText, nodes };
    return nodes;
  });
  entries.length = index;
  return tree;
}

/**
 * @param {HTMLElement} host
 * @param {unknown} value
 * @param {{ copyCode?: boolean; stream?: InlineCache }} [options]
 */
export function renderMessageText(host, value, { copyCode = true, stream } = {}) {
  const source = String(value || '').replace(/\r\n?/g, '\n');
  const context = { messageId: host.dataset?.messageId || '', partIndex: host.dataset?.partIndex || '0', copyCode };
  const literal = host.dataset?.role === 'user';
  const normalized = literal ? source.replace(/\n+$/, '') : source;
  const tree = literal
    ? (normalized ? normalized.split(/\n{2,}/).map(value => block('p', [], {}, value)) : [])
    : stream ? streamTree(normalized, context, stream) : tokenTree(markdown.parse(normalized, {}), context);
  reconcile(host, tree, true);
}
