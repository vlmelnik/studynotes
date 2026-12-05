const { execFileSync, fork } = require('child_process');
const { once } = require('events');
const { setTimeout: delay } = require('timers/promises');

async function exitsWithRunner(script, tmp) {
  const runner = fork(script, [tmp], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  let browser;
  const running = (pid) => {
    try { process.kill(pid, 0); return true; } catch (err) {
      if (err.code !== 'ESRCH') throw err;
      return false;
    }
  };
  const waitUntilGone = async (pids) => {
    const deadline = Date.now() + 5000;
    while (pids.some(running) && Date.now() < deadline) await delay(50);
    return !pids.some(running);
  };
  try {
    const exited = once(runner, 'exit');
    [browser] = await Promise.race([
      once(runner, 'message', { signal: AbortSignal.timeout(60000) }),
      exited.then(() => { throw new Error('Browser runner exited before reporting its browser PID'); }),
    ]);
    runner.kill('SIGKILL');
    await exited;
    return await waitUntilGone([browser.root, ...browser.children]);
  } finally {
    if (runner.exitCode === null && runner.signalCode === null) runner.kill('SIGKILL');
    if (browser && running(browser.root)) {
      if (process.platform === 'win32') {
        execFileSync('taskkill', ['/pid', String(browser.root), '/T', '/F'], { stdio: 'ignore' });
      } else {
        process.kill(-browser.root, 'SIGKILL');
      }
    }
    if (browser) for (const pid of browser.children.filter(running)) process.kill(pid, 'SIGKILL');
  }
}

module.exports = { exitsWithRunner };
