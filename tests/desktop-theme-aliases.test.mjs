import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const readStyle = path => readFileSync(new URL('../desktop/' + path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const shared = readStyle('src/shared/app.css');
const design = readStyle('src/design-system.css');
const desktopStyles = [shared, design, readStyle('src/styles.css'), readStyle('src/product-polish.css')];
const declarations = (css, name) => [...css.matchAll(new RegExp(`[{;]\\s*--${name}\\s*:\\s*([^;}]+)`, 'gu'))].map(match => match[1].trim());

test('shared app styles delegate fixed colors to the entry-point palettes', () => {
  const literalColors = shared.match(/#[0-9a-f]{3,8}(?![\w-])|\b(?:rgba?|hsla?|hwb|oklch|oklab|color)\(/giu) ?? [];
  assert.equal(literalColors.length, 0, 'fixed colors in shared app styles: ' + literalColors.join(', '));
});

test('legacy settings, dashboard and sync diagram layouts ship only with the standalone previews', () => {
  const preview = readStyle('design-previews/app.css');
  for (const selector of ['.set-main', '.set-nav', '.set-panel', '.catgrid', '.dash__inner', '.hgrid--5', '.attn__top', '.diagram__inner', '.dflow', '.dloop']) {
    assert.ok(preview.includes(selector), selector + ' missing from preview styles');
    assert.ok(!shared.includes(selector), selector + ' loaded by the desktop');
  }
});

test('desktop UI, headings and prose use the Codex desktop default family', () => {
  const polish = readStyle('src/product-polish.css');
  const shell = readStyle('src/shell/shell.css');
  assert.deepEqual(declarations(design, 'ds-font-sans'), ['-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif']);
  assert.deepEqual(declarations(design, 'ds-font-display'), ['var(--ds-font-sans)']);
  assert.deepEqual(declarations(design, 'ds-weight-regular'), ['430']);
  assert.match(readStyle('src/home.css'), /\.home-heading h2\s*\{[^}]*font-family:\s*var\(--ds-font-display\)/u);
  assert.match(polish, /\.desktop-app\[data-theme\]\s*\{[^}]*font-family:\s*var\(--ds-font-sans\)/u);
  assert.doesNotMatch(polish, /\.msg--agent \.msg__text\s*\{[^}]*font-family:/u);
  assert.deepEqual(declarations(design, 'ds-text-caption'), ['var(--ds-text-meta)']);
  assert.deepEqual(declarations(design, 'ds-text-meta'), ['12px']);
  assert.deepEqual(declarations(design, 'ds-text-body'), ['var(--message-font-size, 16px)']);
  assert.match(shell, /\.shell-quote\s*\{[^}]*font-size:\s*var\(--ds-text-body\)/u);
  assert.doesNotMatch(shell, /\.shell-quote\s*\{[^}]*font-family:/u);
});

test('desktop code uses the Codex monospace fallback order and 12px block size', () => {
  assert.deepEqual(declarations(design, 'ds-font-mono'), ['ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace']);
  assert.match(readStyle('src/product-polish.css'), /\.markdown-code pre\s*\{[^}]*font-size:\s*var\(--ds-text-meta\)/u);
  assert.doesNotMatch(design, /@font-face/u);
});

test('the desktop design system is the single owner of shared aliases', () => {
  const colorAliases = [
    'bg', 'surface', 'surface-2', 'surface-3', 'border', 'border-2', 'text', 'text-2', 'text-3',
    'accent', 'accent-2', 'accent-soft', 'accent-ink', 'ok', 'ok-soft', 'warn', 'warn-soft',
    'block', 'block-soft', 'purple', 'purple-soft', 'shadow', 'shadow-dialog', 'backdrop-dialog',
  ];
  const aliases = [
    ...colorAliases, 'font-ui', 'font-mono', 'r-xs', 'r-sm', 'r', 'r-lg', 'r-xl', 'r-panel', 'r-dialog', 'ease',
  ];
  for (const alias of aliases) {
    const value = declarations(design, alias);
    assert.equal(value.length, 1, '--' + alias + ' must be defined once in design-system.css');
    assert.deepEqual(desktopStyles.flatMap(css => declarations(css, alias)), value, '--' + alias + ' has a competing desktop declaration');
  }
  for (const alias of colorAliases) {
    assert.match(declarations(design, alias)[0], /^var\(--ds-[\w-]+\)$/u, alias);
  }
});
