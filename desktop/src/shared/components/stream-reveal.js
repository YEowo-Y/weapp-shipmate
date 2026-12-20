// @ts-check
// Style only the newly painted end of ordinary prose. Leave links, formatted
// spans, tables and code alone, including while their Markdown is incomplete.
/** @param {HTMLElement} host */
function proseTail(host) {
  let node = host.lastElementChild;
  while (node?.lastElementChild) node = node.lastElementChild;
  if (node?.tagName !== 'SPAN' || !node.parentElement?.matches('p, li')) return;
  return node.firstChild?.nodeType === 3 ? /** @type {Text} */ (node.firstChild) : undefined;
}

/** @param {Document} doc */
export function createStreamReveal(doc) {
  const win = doc.defaultView;
  const registry = win?.CSS?.highlights;
  if (!win?.Highlight || !win.StaticRange || !registry) return;

  // Batch frames in two short paint phases. No extra text nodes, layout reads,
  // Markdown renders or delayed delivery to copy, assistive tech or persistence.
  /** @type {Highlight | undefined} */
  let fresh;
  /** @type {Highlight | undefined} */
  let settling;
  /** @type {number | undefined} */
  let timer;
  const advance = () => {
    if (settling && registry.get('shipmate-settling') === settling) registry.delete('shipmate-settling');
    settling = fresh;
    fresh = undefined;
    timer = undefined;
    if (settling && registry.get('shipmate-arriving') === settling) {
      registry.delete('shipmate-arriving');
      registry.set('shipmate-settling', settling);
      timer = win.setTimeout(advance, 60);
    }
  };
  return {
    /** @param {HTMLElement} host */
    beforePaint(host) {
      if (doc.body.dataset.motion !== 'system' || doc.visibilityState !== 'visible') return;
      const before = proseTail(host);
      const offset = before?.length ?? 0;
      return () => {
        const tail = proseTail(host);
        if (!tail) return;
        const start = before === tail ? offset : 0;
        if (tail.length <= start) return;
        if (!fresh) {
          fresh = new win.Highlight();
          registry.set('shipmate-arriving', fresh);
        }
        fresh.add(new win.StaticRange({
          startContainer: tail, startOffset: start, endContainer: tail, endOffset: tail.length,
        }));
        timer ??= win.setTimeout(advance, 60);
      };
    },
    clear() {
      if (timer !== undefined) win.clearTimeout(timer);
      if (fresh && registry.get('shipmate-arriving') === fresh) registry.delete('shipmate-arriving');
      if (settling && registry.get('shipmate-settling') === settling) registry.delete('shipmate-settling');
      timer = fresh = settling = undefined;
    },
  };
}
