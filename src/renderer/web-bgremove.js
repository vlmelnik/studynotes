// Background removal for the web / Android build, page side: one browser
// worker (src/renderer/bg-worker.js) started on first use and ended after a
// few idle minutes, so the model's memory is given back.

import { toUint8Array } from './web-assets.js';

const IDLE_MS = 3 * 60_000;
const REQUEST_TIMEOUT_MS = 5 * 60_000; // single-threaded WebAssembly on a phone needs a while

const defaultWorker = () => new Worker(new URL('./bg-worker.js', import.meta.url), { type: 'module' });

export function createWebBgRemove({ createWorker = defaultWorker, idleMs = IDLE_MS, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  let worker = null, idle = null, nextId = 0;
  let active = null;
  const queue = [];

  function stop(message = 'Background removal ended') {
    clearTimeout(idle);
    idle = null;
    const w = worker;
    worker = null;
    if (w) {
      w.onmessage = null;
      w.onerror = null;
      w.onmessageerror = null;
      w.terminate();
    }
    const err = new Error(message);
    const current = active;
    active = null;
    const waiting = queue.splice(0);
    if (current) current.finish(err);
    for (const item of waiting) item.reject(err);
  }

  function start() {
    const w = createWorker();
    worker = w;
    w.onmessage = (event) => {
      if (worker !== w) return;
      const { id, result, error } = (event && event.data) || {};
      if (active && active.id === id) active.finish(error ? new Error(error) : null, result);
    };
    w.onerror = (event) => {
      if (worker !== w) return;
      event?.preventDefault?.();
      stop((event && event.message) || 'Background removal ended');
    };
    w.onmessageerror = () => {
      if (worker !== w) return;
      stop('Background removal message could not be read');
    };
  }

  function pump() {
    if (active) return;
    if (!queue.length) {
      if (worker) idle = setTimeout(() => stop(), idleMs);
      return;
    }
    clearTimeout(idle);
    idle = null;
    const item = queue.shift();
    try {
      if (!worker) start();
    } catch (error) {
      item.reject(error);
      pump();
      return;
    }
    const id = ++nextId;
    let settled = false;
    const timeout = setTimeout(() => stop('Background removal timed out'), timeoutMs);
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (active && active.id === id) active = null;
      if (error) item.reject(error);
      else item.resolve(result);
      pump();
    };
    active = { id, finish };
    try {
      worker.postMessage({ id, op: item.op, ...item.payload }, item.transfer);
    } catch (error) {
      finish(error);
    }
  }

  function call(op, payload = {}, transfer = []) {
    return new Promise((resolve, reject) => {
      queue.push({ op, payload, transfer, resolve, reject });
      pump();
    });
  }

  /** PNG (RGBA) of the picture with its background transparent. */
  async function removeBackground(bytes, opts = {}) {
    const view = toUint8Array(bytes);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return new Uint8Array(await call('remove', { bytes: copy, opts: { refine: opts.refine, maxSide: opts.maxSide } }, [copy.buffer]));
  }

  return { removeBackground, warmup: () => call('warmup'), dispose: () => stop() };
}
