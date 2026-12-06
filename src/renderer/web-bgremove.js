// Background removal for the web / Android build, page side: one browser
// worker (src/renderer/bg-worker.js) started on first use and ended after a
// few idle minutes, so the model's memory is given back.

const IDLE_MS = 3 * 60_000;
const REQUEST_TIMEOUT_MS = 5 * 60_000; // a phone without SIMD needs a while

const defaultWorker = () => new Worker(new URL('./bg-worker.js', import.meta.url), { type: 'module' });

export function createWebBgRemove({ createWorker = defaultWorker, idleMs = IDLE_MS, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  let worker = null, idle, nextId = 0;
  const pending = new Map();

  function stop(message = 'Background removal ended') {
    clearTimeout(idle);
    worker?.terminate();
    worker = null;
    for (const finish of pending.values()) finish(new Error(message));
  }

  function start() {
    worker = createWorker();
    worker.onmessage = ({ data: { id, result, error } }) => {
      pending.get(id)?.(error ? new Error(error) : null, result);
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      stop(event.message || 'Background removal ended');
    };
  }

  function call(op, payload = {}, transfer = []) {
    if (!worker) start();
    clearTimeout(idle);
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => stop('Background removal timed out'), timeoutMs);
      const finish = (error, result) => {
        clearTimeout(timeout);
        pending.delete(id);
        if (!pending.size && worker) idle = setTimeout(stop, idleMs);
        if (error) reject(error);
        else resolve(result);
      };
      pending.set(id, finish);
      try {
        worker.postMessage({ id, op, ...payload }, transfer);
      } catch (error) {
        finish(error);
      }
    });
  }

  /** PNG (RGBA) of the picture with its background transparent. */
  async function removeBackground(bytes, opts = {}) {
    const copy = Uint8Array.from(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes);
    return new Uint8Array(await call('remove', { bytes: copy, opts: { refine: opts.refine, maxSide: opts.maxSide } }, [copy.buffer]));
  }

  return { removeBackground, warmup: () => call('warmup'), dispose: () => stop() };
}
