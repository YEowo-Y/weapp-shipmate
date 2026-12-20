// @ts-check
// One transaction at a time; the store owns cloning and compare-and-swap checks.
/** @typedef {{ state: 'saved' | 'saving' | 'error'; code?: string; revision: number; dirty: boolean }} SaveStatus */

/**
 * @template Snapshot
 * @param {{
 *   store: { save: (snapshot: Snapshot, revision: number, options?: { ifChanged: boolean }) => Promise<{ revision: number }> };
 *   revision?: number;
 *   getSnapshot: (kind: 'save' | 'frame') => Snapshot;
 *   onStatus?: (state: SaveStatus) => void;
 * }} options
 */
export function createSessionPersistence({ store, revision = 0, getSnapshot, onStatus = () => {} }) {
  let generation = 0;
  let flushThrough = 0;
  let requiredThrough = 0;
  let committed = 0;
  let lastRequiredWrite = 0;
  /** @type {SaveStatus['state']} */
  let state = 'saved';
  /** @type {string | undefined} */
  let code;
  /** @type {Promise<SaveStatus> | null} */
  let active = null;
  let disposed = false;
  let transferring = false;
  let snapshotPending = false;

  const hasUnsavedChanges = () => generation !== committed || snapshotPending;
  const getState = () => ({ state, ...(code ? { code } : {}), revision, dirty: hasUnsavedChanges() });
  function publish() {
    if (disposed) return;
    // A presentation callback must not turn a committed transaction into a failure.
    try { onStatus(getState()); } catch { /* The save lifecycle remains independent of its observer. */ }
  }

  async function drain() {
    // An earlier transaction may finish before the next text frame. Only start
    // a new snapshot if that frame or a non-deferred edit has requested it.
    while (!disposed && committed < flushThrough && state !== 'error') {
      // If another delta superseded a queued paint, capture the latest text and
      // viewport together. An explicit flush or ordinary edit must still proceed.
      if (flushThrough < generation && requiredThrough <= committed) break;
      const writing = flushThrough;
      const ifChanged = lastRequiredWrite <= committed;
      let phase = 'snapshot-failed';
      try {
        // A queued paint can pick up an ordinary edit while the previous write
        // is pending. Choose at capture time, after checking superseded frames.
        const snapshot = getSnapshot(requiredThrough > committed ? 'save' : 'frame');
        phase = 'save-failed';
        const result = await store.save(snapshot, revision, { ifChanged });
        revision = result.revision;
        if (disposed) break;
        committed = writing;
        state = hasUnsavedChanges() ? 'saving' : 'saved';
        publish();
      } catch (error) {
        if (!disposed) {
          lastRequiredWrite = generation;
          state = 'error';
          const caughtCode = /** @type {{ code?: unknown } | null | undefined} */ (error)?.code;
          code = typeof caughtCode === 'string' && caughtCode ? caughtCode : phase;
        }
        break;
      }
    }
    active = null;
    if (state === 'error') publish();
    return getState();
  }

  function flush({ frame = false } = {}) {
    flushThrough = generation;
    if (!frame) requiredThrough = generation;
    if (active) return active;
    if (disposed || !hasUnsavedChanges() || state === 'error') return Promise.resolve(getState());
    active = Promise.resolve().then(drain);
    return active;
  }

  function schedule({ ifChanged = false, defer = false } = {}) {
    if (disposed) return;
    generation++;
    // A restore scroll can arrive during a save. Once that save succeeds,
    // only later edits need a new revision. Retries always write in full.
    if (!ifChanged || state === 'error' || snapshotPending) lastRequiredWrite = generation;
    if (state !== 'error') state = 'saving';
    publish();
    // Report dirty immediately. A visible text frame may supply the flush after layout.
    if (!defer) void flush();
  }

  function retry() {
    if (disposed || (code && ['conflict', 'version-change', 'apply-failed'].includes(code))) return flush();
    if (state === 'error') {
      code = undefined;
      state = hasUnsavedChanges() ? 'saving' : 'saved';
      publish();
    }
    return flush();
  }

  // The caller locks edits until this resolves. Lifecycle schedules are queued behind
  // the transaction, so they capture the newly applied state instead of the old one.
  /**
   * @template {Snapshot} Candidate
   * @param {Candidate} snapshot
   * @param {(snapshot: Candidate) => void} apply
   */
  async function commitSnapshot(snapshot, apply) {
    /** @param {string} value */
    const failure = value => Object.assign(new Error('会话未能提交，请检查保存状态后重试。'), { code: value });
    if (transferring) throw failure('busy');
    if (typeof apply !== 'function') throw failure('invalid');
    transferring = true;
    const candidateGeneration = generation;
    try {
      await flush();
      if (disposed) throw failure('disposed');
      if (state === 'error') throw failure(code || 'save-failed');
      if (hasUnsavedChanges() || generation !== candidateGeneration) throw failure('changed');
      /** @type {unknown} */
      let problem;
      snapshotPending = true; state = 'saving'; code = undefined;
      active = Promise.resolve().then(async () => {
        let phase = 'save-failed';
        try {
          const result = await store.save(snapshot, revision);
          revision = result.revision;
          if (disposed) throw failure('disposed');
          phase = 'apply-failed';
          apply(snapshot);
          state = generation !== committed ? 'saving' : 'saved';
        } catch (error) {
          // Once saved, presentation errors must never enable a retry of stale UI data.
          if (phase === 'apply-failed') {
            code = phase;
            problem = Object.assign(failure(phase), { cause: error });
          } else {
            const caughtCode = /** @type {{ code?: unknown } | null | undefined} */ (error)?.code;
            const storeCode = typeof caughtCode === 'string' && caughtCode ? caughtCode : undefined;
            code = storeCode ?? phase;
            problem = storeCode ? error : failure(phase);
          }
          state = 'error';
        } finally {
          snapshotPending = false; active = null; publish();
        }
        return getState();
      });
      publish();
      const result = await active;
      if (problem) throw problem;
      return result;
    } finally {
      transferring = false;
      if (!disposed && state !== 'error' && generation !== committed) void flush();
    }
  }

  function dispose() {
    disposed = true;
    if (hasUnsavedChanges()) { state = 'error'; code = 'disposed'; }
  }

  return { schedule, flush, retry, commitSnapshot, getState, hasUnsavedChanges, dispose };
}
