// Bundle the renderer and copy static assets into dist/ (desktop) or dist-web/ (--web).
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const pdfjs = path.join(root, 'node_modules', 'pdfjs-dist');

// Google Identity Services (sign-in) and the Drive API, allowed only in a
// web build that has a Google client id.
const GOOGLE_CSP = {
  'script-src': ['https://accounts.google.com/gsi/client'],
  'style-src': ['https://accounts.google.com/gsi/style'],
  'frame-src': ['https://accounts.google.com/gsi/'],
  // Drive API and resumable upload sessions (their Location stays under /upload/drive/v3/).
  'connect-src': ['https://accounts.google.com/gsi/', 'https://www.googleapis.com/drive/v3/', 'https://www.googleapis.com/upload/drive/v3/'],
};

// Appends sources to one CSP directive; a missing directive starts from default-src.
function addCspSources(html, directive, sources) {
  const csp = /(http-equiv="Content-Security-Policy"\s+content=")([^"]*)(")/.exec(html);
  if (!csp) throw new Error('Expected a Content-Security-Policy meta tag in src/renderer/index.html');
  const parts = csp[2].split(';').map((d) => d.trim()).filter(Boolean);
  const i = parts.findIndex((d) => d.split(/\s+/)[0] === directive);
  if (i >= 0) {
    const have = new Set(parts[i].split(/\s+/));
    parts[i] = [parts[i], ...sources.filter((s) => !have.has(s))].join(' ');
  } else {
    const def = parts.find((d) => d.split(/\s+/)[0] === 'default-src');
    parts.push([directive, ...(def ? def.split(/\s+/).slice(1) : []), ...sources].join(' '));
  }
  return html.slice(0, csp.index) + csp[1] + parts.join('; ') + csp[3] + html.slice(csp.index + csp[0].length);
}

function rewriteWebIndexHtml(html, { googleClientId = '' } = {}) {
  let replaced = false;
  let out = String(html).replace(/(font-src\s+[^;"]+)/, (match) => {
    replaced = true;
    return /\bblob:/.test(match) ? match : `${match.trimEnd()} blob:`;
  });
  if (!replaced) throw new Error('Expected font-src CSP directive in src/renderer/index.html');
  if (googleClientId) {
    for (const [directive, sources] of Object.entries(GOOGLE_CSP)) out = addCspSources(out, directive, sources);
  }
  out = out.replace(
    /(\r?\n)(\s*)(<script type="module" src="app\.js"><\/script>)/,
    '$1$2<script src="webview-check.js"></script>$1$2$3',
  );
  return out.replace(/(\r?\n)(<\/head>)/, '$1  <meta name="robots" content="noindex, nofollow">$1$2');
}

// A Web OAuth client id is public, but it ends up in code: accept only its shape.
function checkGoogleClientId(id) {
  if (id && !/^[A-Za-z0-9._-]{1,200}$/.test(id)) throw new Error('STUDYNOTES_WEB_GOOGLE_CLIENT_ID does not look like a Google client id');
  return id || '';
}

// Text recognition in the page (src/renderer/web-ocr.js): the bundled models
// (the desktop's assets/ocr), the recognition worker (src/renderer/ocr-worker.js,
// a classic script that checks the models and then loads tesseract.js' browser
// worker script) and the LSTM-only WebAssembly cores (the worker picks relaxed
// SIMD, SIMD or plain).
const OCR_CORES = ['tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'];
async function buildWebOcr(dist, { minify, target = 'chrome119' }) {
  const { OCR_MODELS } = require(path.join(root, 'src', 'shared', 'ocr-pool.js'));
  fs.mkdirSync(path.join(dist, 'ocr'), { recursive: true });
  for (const { file } of OCR_MODELS) fs.copyFileSync(path.join(root, 'assets', 'ocr', file), path.join(dist, 'ocr', file));
  fs.mkdirSync(path.join(dist, 'tesseract'), { recursive: true });
  fs.copyFileSync(path.join(root, 'node_modules', 'tesseract.js', 'dist', 'worker.min.js'), path.join(dist, 'tesseract', 'worker.min.js'));
  for (const file of OCR_CORES) fs.copyFileSync(path.join(root, 'node_modules', 'tesseract.js-core', file), path.join(dist, 'tesseract', file));
  await esbuild.build({
    entryPoints: [path.join(root, 'src', 'renderer', 'ocr-worker.js')],
    outfile: path.join(dist, 'tesseract', 'ocr-worker.js'),
    bundle: true,
    format: 'iife',
    target,
    sourcemap: true,
    minify,
    logLevel: 'warning',
  });
}

async function build({ web = false, minify = false, proOpen = false, googleClientId = '', outDir = null } = {}) {
  const outName = web ? 'dist-web' : 'dist';
  const dist = outDir ? path.resolve(outDir) : path.join(root, outName);
  googleClientId = web ? checkGoogleClientId(googleClientId) : '';

  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(dist, { recursive: true });

  // Extensions (docs/EXTENSIONS.md): every src/extensions/<id>/index.js is
  // bundled in; the renderer imports the list from 'studynotes:extensions'.
  const extDir = path.join(root, 'src', 'extensions');
  const extIds = fs.existsSync(extDir) ? fs.readdirSync(extDir).filter((d) => /^[a-z0-9-]+$/.test(d) && fs.existsSync(path.join(extDir, d, 'index.js'))).sort() : [];
  const extensionsPlugin = {
    name: 'studynotes-extensions',
    setup(b) {
      b.onResolve({ filter: /^studynotes:extensions$/ }, () => ({ path: 'extensions', namespace: 'sn-ext' }));
      b.onLoad({ filter: /.*/, namespace: 'sn-ext' }, () => ({
        resolveDir: extDir,
        contents: extIds.map((id, k) => `import e${k} from './${id}/index.js';`).join('\n') + `\nexport default [${extIds.map((id, k) => `e${k}`).join(', ')}];\n`,
      }));
    },
  };

  // Web and Android WebView builds target Chrome 119+ (matching
  // capacitor.config.json android.minWebViewVersion: 119) and keep pdf.js's
  // legacy bundle + worker: modern pdf.mjs in pdfjs-dist 6.4.x uses ES2025/2026
  // features (Map.prototype.getOrInsertComputed, Iterator helpers, Uint8Array
  // hex/base64) absent on Chrome 119, whereas legacy polyfills those while
  // requiring Chrome 119+ (Promise.withResolvers, transferToFixedLength).
  // Desktop Electron keeps the modern build.
  const webTarget = 'chrome119';
  const pdfjsLegacyPlugin = {
    name: 'studynotes-pdfjs-legacy',
    setup(b) {
      b.onResolve({ filter: /^pdfjs-dist\/build\/pdf\.mjs$/ }, () => ({
        path: path.join(pdfjs, 'legacy', 'build', 'pdf.mjs'),
      }));
    },
  };

  const entry = web ? path.join(root, 'src', 'renderer', 'web-entry.js') : path.join(root, 'src', 'renderer', 'main.js');
  const entryPoints = {
    app: entry,
    'vad-worker': path.join(root, 'src', 'renderer', 'vad-worker.js'),
  };
  if (web) {
    entryPoints['spell-worker'] = path.join(root, 'src', 'renderer', 'spell-worker.js');
    entryPoints['bg-worker'] = path.join(root, 'src', 'renderer', 'bg-worker.js');
  }
  await esbuild.build({
    entryPoints,
    plugins: web ? [extensionsPlugin, pdfjsLegacyPlugin] : [extensionsPlugin],
    // CSS imported by extensions (their own, katex) goes to app.css; its fonts next to it
    loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' },
    assetNames: 'ext-assets/[name]-[hash]',
    bundle: true,
    format: 'esm',
    target: web ? webTarget : 'chrome130',
    outdir: dist,
    sourcemap: true,
    minify,
    define: web ? {
      __STUDYNOTES_VERSION__: JSON.stringify(pkg.version),
      __STUDYNOTES_PRO_OPEN__: JSON.stringify(Boolean(proOpen)),
      __STUDYNOTES_WEB_GOOGLE_CLIENT_ID__: JSON.stringify(googleClientId),
    } : undefined,
    logLevel: 'warning',
  });

  if (!fs.existsSync(path.join(dist, 'app.css'))) fs.writeFileSync(path.join(dist, 'app.css'), '');
  const indexSrc = path.join(root, 'src', 'renderer', 'index.html');
  const indexDst = path.join(dist, 'index.html');
  if (web) {
    fs.writeFileSync(indexDst, rewriteWebIndexHtml(fs.readFileSync(indexSrc, 'utf8'), { googleClientId }));
    fs.copyFileSync(path.join(root, 'src', 'renderer', 'webview-update.html'), path.join(dist, 'webview-update.html'));
    fs.copyFileSync(path.join(root, 'src', 'renderer', 'webview-check.js'), path.join(dist, 'webview-check.js'));
    fs.writeFileSync(path.join(dist, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
  } else {
    fs.copyFileSync(indexSrc, indexDst);
  }
  // Fonts: the same TTF files the PDF export embeds, so screen and export match.
  const { fontFaceCss } = require(path.join(root, 'src', 'shared', 'fonts.js'));
  fs.cpSync(path.join(root, 'assets', 'fonts'), path.join(dist, 'fonts'), { recursive: true });
  fs.copyFileSync(path.join(root, 'assets', 'DejaVuSans.ttf'), path.join(dist, 'fonts', 'DejaVuSans.ttf'));
  // Silero VAD (src/renderer/vad-worker.js): pinned ONNX model and
  // onnxruntime-web's single WebAssembly binary (SIMD, CPU backend), shipped
  // in both desktop (dist/) and web/Android (dist-web/) builds.
  const { SILERO_VAD_MODEL } = require(path.join(root, 'src', 'shared', 'vad-silero.js'));
  fs.mkdirSync(path.join(dist, 'models'), { recursive: true });
  fs.copyFileSync(path.join(root, 'assets', 'models', SILERO_VAD_MODEL.file), path.join(dist, 'models', SILERO_VAD_MODEL.file));
  fs.copyFileSync(path.join(root, 'assets', 'models', 'NOTICE.txt'), path.join(dist, 'models', 'NOTICE.txt'));
  fs.mkdirSync(path.join(dist, 'ort'), { recursive: true });
  fs.copyFileSync(path.join(root, 'node_modules', 'onnxruntime-web', 'dist', 'ort-wasm-simd-threaded.wasm'), path.join(dist, 'ort', 'ort-wasm-simd-threaded.wasm'));
  if (web) {
    fs.cpSync(path.join(root, 'assets', 'dict'), path.join(dist, 'dict'), { recursive: true });
    fs.copyFileSync(path.join(root, 'assets', 'THIRD-PARTY-NOTICES.txt'), path.join(dist, 'THIRD-PARTY-NOTICES.txt'));
    await buildWebOcr(dist, { minify, target: webTarget });
    // Background removal (src/renderer/bg-worker.js): the desktop's model
    // (shares dist-web/ort/ort-wasm-simd-threaded.wasm with vad-worker.js).
    const { BG_MODEL } = require(path.join(root, 'src', 'shared', 'bg-mask.js'));
    fs.copyFileSync(path.join(root, 'assets', 'models', BG_MODEL.file), path.join(dist, 'models', BG_MODEL.file));
  }
  fs.writeFileSync(path.join(dist, 'styles.css'), fontFaceCss('fonts/') + '\n' + fs.readFileSync(path.join(root, 'src', 'renderer', 'styles.css'), 'utf8'));
  fs.copyFileSync(path.join(root, 'assets', 'icon-256.png'), path.join(dist, 'icon.png'));
  const pdfWorkerSrc = web
    ? path.join(pdfjs, 'legacy', 'build', 'pdf.worker.min.mjs')
    : path.join(pdfjs, 'build', 'pdf.worker.min.mjs');
  fs.copyFileSync(pdfWorkerSrc, path.join(dist, 'pdf.worker.min.mjs'));
  for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    const src = path.join(pdfjs, dir);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(dist, dir), { recursive: true });
  }
  console.log(`built ${outDir ? dist : outName + '/'}${googleClientId ? ' (Google Drive sync on)' : ''}`);
}

module.exports = { build, rewriteWebIndexHtml };

if (require.main === module) {
  build({
    web: process.argv.includes('--web'),
    minify: process.argv.includes('--minify'),
    proOpen: process.argv.includes('--pro-open') || process.env.STUDYNOTES_WEB_PRO_OPEN === '1',
    googleClientId: (process.env.STUDYNOTES_WEB_GOOGLE_CLIENT_ID || '').trim(),
  }).catch((err) => { console.error(err); process.exit(1); });
}
