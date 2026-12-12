// The suites of test/e2e on the web host (STUDYNOTES_HOST=web): true = it runs
// there (single sections may still be skipped, see onDesktop() in
// harness/app.js), a text = it is about the desktop only and is skipped as a
// whole, with this reason in the report.
'use strict';

const CHAT = 'the AI chat runs assistants installed on the computer (Claude Code, Codex, Antigravity)';

const WEB_SUITES = {
  smoke: true,
  run: true,
  v11: true,
  v12: true,
  v13: true,
  v14: true,
  v15: true,
  v16: true,
  v161: true,
  v17: true,
  v17b: true,
  v19: true,
  contents: true,
  'layout-narrow': true,
  touch: true,
  'select-flicker': true,
  'text-size-bullets': true,
  'ui-feedback': true,
  fonts: true,
  'big-notebook-export': true,
  shortcuts: true,
  soak: true,
  guide: true,
  agreement: true,
  'scan-layout': true,
  'extensions-host': true,
  'extensions/formula-inplace': true,
  'extensions/formula-export': true,
  'extensions/dark-view': true,
  'extensions/rich-paste': true,
  'live-ink': 'requires the desktop handwriting recognizer and its test double',
  pro: true,

  capabilities: 'it switches the desktop features on and off; web-smoke checks the set of the web build',
  'extensions-host-v2': 'extensions ask the AI through the main process; the web build has no AI connection',
  ai: 'AI requests and their keys are handled in the main process',
  providers: CHAT,
  'claude-chat': CHAT,
  'chat-picker': CHAT,
  'write-notes': 'notes by Claude come in through the MCP tools of the desktop app',
  mcp: 'the MCP server is a program next to the desktop app',
  dictation: 'speech is recognised by a native engine on the computer',
  stickers: 'sticker packs are downloaded by the main process',
  reader: 'the reference reader is a window of its own',
  study: 'a study session captures other programs on the desktop',
  'app-update': 'the installer update is for the Windows app; a web page is always the current version',
};

module.exports = { WEB_SUITES };

async function run() {
  const path = require('path');
  const { spawnSync } = require('child_process');
  const { build } = require('../../scripts/build');
  const { skip } = require('./harness/report');
  const builds = path.resolve(__dirname, '../out/web');
  const filter = (process.env.SUITE_FILTER || '').split(',').map(s => s.trim().replace(/^test\/e2e\//, '').replace(/\.js$/, '')).filter(Boolean);
  const selected = Object.entries(WEB_SUITES).filter(([suite]) => !filter.length || filter.includes(suite));
  // A filtered workflow may request only the separate web-smoke step.
  if (!selected.length && filter.includes('web-smoke')) return;
  if (!selected.length) throw new Error('No matching web suites');
  const shard = process.env.WEB_SHARD;
  const suites = shard ? selected.filter((_, i) => i % 4 === Number(shard)) : selected;
  if (!suites.length) return;
  for (const variant of ['open', 'locked']) {
    await build({ web: true, proOpen: variant === 'open', outDir: path.join(builds, variant) });
  }
  const failed = [];
  for (const [suite, enabled] of suites) {
    if (enabled !== true) { skip(suite, enabled); continue; }
    console.log('Web suite:', suite);
    const result = spawnSync(process.execPath, [path.join(__dirname, suite + '.js')], {
      stdio: 'inherit', timeout: 480000,
      env: { ...process.env, STUDYNOTES_HOST: 'web', STUDYNOTES_WEB_BUILDS: builds },
    });
    if (result.status !== 0) {
      console.error('FAIL ', suite, result.error || result.signal || result.status);
      failed.push(suite);
    }
  }
  if (failed.length) throw new Error('Web suites failed: ' + failed.join(', '));
}

if (require.main === module) run().catch(err => { console.error(err); process.exitCode = 1; });
