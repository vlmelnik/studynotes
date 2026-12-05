// Bundles src/main.js and copies the pdf.js worker into www/ (what Capacitor ships).
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

esbuild.buildSync({ entryPoints: [path.join(__dirname, 'src', 'main.js')], bundle: true, format: 'esm', target: 'chrome110', outfile: path.join(__dirname, 'www', 'main.js'), minify: true });
fs.copyFileSync(require.resolve('pdfjs-dist/build/pdf.worker.min.mjs'), path.join(__dirname, 'www', 'pdf.worker.min.mjs'));
fs.copyFileSync(path.join(__dirname, 'src', 'index.html'), path.join(__dirname, 'www', 'index.html'));
console.log('built www/');
