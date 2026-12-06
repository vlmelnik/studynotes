// Bundle the renderer and copy static assets into dist/ (desktop) or dist-web/ (--web).
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const pdfjs = path.join(root, 'node_modules', 'pdfjs-dist');

function rewriteWebIndexHtml(html) {
  let replaced = false;
  const out = String(html).replace(/(font-src\s+[^;"]+)/, (match) => {
    replaced = true;
    return /\bblob:/.test(match) ? match : `${match.trimEnd()} blob:`;
  });
  if (!replaced) throw new Error('Expected font-src CSP directive in src/renderer/index.html');
  return out;
}

// Text recognition in the page (src/renderer/web-ocr.js): the bundled models
// (the desktop's assets/ocr), the recognition worker (src/renderer/ocr-worker.js,
// a classic script that checks the models and then loads tesseract.js' browser
// worker script) and the LSTM-only WebAssembly cores (the worker picks relaxed
// SIMD, SIMD or plain).
const OCR_CORES = ['tesseract-core-relaxedsimd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'];
async function buildWebOcr(dist, { minify }) {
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
    target: 'chrome130',
    sourcemap: true,
    minify,
    logLevel: 'warning',
  });
}

async function build({ web = false, minify = false, proOpen = false } = {}) {
  const outName = web ? 'dist-web' : 'dist';
  const dist = path.join(root, outName);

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

  const entry = web ? path.join(root, 'src', 'renderer', 'web-entry.js') : path.join(root, 'src', 'renderer', 'main.js');
  const entryPoints = { app: entry };
  if (web) {
    entryPoints['spell-worker'] = path.join(root, 'src', 'renderer', 'spell-worker.js');
    entryPoints['bg-worker'] = path.join(root, 'src', 'renderer', 'bg-worker.js');
  }
  await esbuild.build({
    entryPoints,
    plugins: [extensionsPlugin],
    // CSS imported by extensions (their own, katex) goes to app.css; its fonts next to it
    loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' },
    assetNames: 'ext-assets/[name]-[hash]',
    bundle: true,
    format: 'esm',
    target: 'chrome130',
    outdir: dist,
    sourcemap: true,
    minify,
    define: web ? {
      __STUDYNOTES_VERSION__: JSON.stringify(pkg.version),
      __STUDYNOTES_PRO_OPEN__: JSON.stringify(Boolean(proOpen)),
    } : undefined,
    logLevel: 'warning',
  });

  if (!fs.existsSync(path.join(dist, 'app.css'))) fs.writeFileSync(path.join(dist, 'app.css'), '');
  const indexSrc = path.join(root, 'src', 'renderer', 'index.html');
  const indexDst = path.join(dist, 'index.html');
  if (web) fs.writeFileSync(indexDst, rewriteWebIndexHtml(fs.readFileSync(indexSrc, 'utf8')));
  else fs.copyFileSync(indexSrc, indexDst);
  // Fonts: the same TTF files the PDF export embeds, so screen and export match.
  const { fontFaceCss } = require(path.join(root, 'src', 'shared', 'fonts.js'));
  fs.cpSync(path.join(root, 'assets', 'fonts'), path.join(dist, 'fonts'), { recursive: true });
  if (web) {
    fs.cpSync(path.join(root, 'assets', 'dict'), path.join(dist, 'dict'), { recursive: true });
    fs.copyFileSync(path.join(root, 'assets', 'DejaVuSans.ttf'), path.join(dist, 'fonts', 'DejaVuSans.ttf'));
    await buildWebOcr(dist, { minify });
    // Background removal (src/renderer/bg-worker.js): the desktop's model and
    // onnxruntime-web's single WebAssembly binary (SIMD, CPU backend).
    const { BG_MODEL } = require(path.join(root, 'src', 'shared', 'bg-mask.js'));
    fs.mkdirSync(path.join(dist, 'models'), { recursive: true });
    fs.copyFileSync(path.join(root, 'assets', 'models', BG_MODEL.file), path.join(dist, 'models', BG_MODEL.file));
    fs.mkdirSync(path.join(dist, 'ort'), { recursive: true });
    fs.copyFileSync(path.join(root, 'node_modules', 'onnxruntime-web', 'dist', 'ort-wasm-simd-threaded.wasm'), path.join(dist, 'ort', 'ort-wasm-simd-threaded.wasm'));
  }
  fs.writeFileSync(path.join(dist, 'styles.css'), fontFaceCss('fonts/') + '\n' + fs.readFileSync(path.join(root, 'src', 'renderer', 'styles.css'), 'utf8'));
  fs.copyFileSync(path.join(root, 'assets', 'icon-256.png'), path.join(dist, 'icon.png'));
  fs.copyFileSync(path.join(pdfjs, 'build', 'pdf.worker.min.mjs'), path.join(dist, 'pdf.worker.min.mjs'));
  for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    const src = path.join(pdfjs, dir);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(dist, dir), { recursive: true });
  }
  console.log(`built ${outName}/`);
}

module.exports = { build, rewriteWebIndexHtml };

if (require.main === module) {
  build({
    web: process.argv.includes('--web'),
    minify: process.argv.includes('--minify'),
    proOpen: process.argv.includes('--pro-open') || process.env.STUDYNOTES_WEB_PRO_OPEN === '1',
  }).catch((err) => { console.error(err); process.exit(1); });
}
