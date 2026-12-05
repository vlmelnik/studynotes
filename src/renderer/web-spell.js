export function createWebSpeller() {
  let worker, idle, nextId = 0;
  const pending = new Map();

  function stop(message = 'Spelling check ended') {
    clearTimeout(idle);
    worker?.terminate();
    worker = null;
    for (const finish of pending.values()) finish(new Error(message));
  }

  function start() {
    worker = new Worker(new URL('./spell-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, result, error } }) => {
      pending.get(id)?.(error ? new Error(error) : null, result);
      if (!pending.size) idle = setTimeout(stop, 120000);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      stop(event.message || 'Spelling check ended');
    };
  }

  async function check(lines) {
    if (!worker) start();
    clearTimeout(idle);
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => stop('Spelling check timed out'), 60000);
      const finish = (error, result) => {
        clearTimeout(timeout);
        pending.delete(id);
        if (error) reject(error);
        else resolve(result);
      };
      pending.set(id, finish);
      try {
        worker.postMessage({ id, lines });
      } catch (error) {
        finish(error);
        if (!pending.size) idle = setTimeout(stop, 120000);
      }
    });
  }

  return { check, dispose: stop };
}
