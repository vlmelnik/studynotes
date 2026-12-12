# Notes: Android

## 2026-11-21 — Share file digests with the WebView

Added synchronous `md5Hex`, `sha1Hex`, and `sha256Hex` for byte arrays and
UTF-8 strings. The shared module reuses the memory adapter's MD5 and SHA-256
rounds and provides SHA-1 for asset names. The three digests share block
handling. It reads complete blocks directly from the input view and copies
only the tail for padding to keep memory use bounded for large byte arrays.

The tests use standard vectors and Node's `crypto.createHash` for padding
edges, UTF-8, and a 1 MiB byte array. The large-input test reports elapsed time
per digest without enforcing a machine-specific deadline.

Platform adapter migration and performance testing on an Android device remain
open.

Next, use the shared digests in the WebView adapter and replace the memory
adapter's duplicate fallback code. Keep the adapter's existing asynchronous
API and use the same digest formats for sync checksums and stored asset names.

## 2026-11-23 — Share naming and case-only rename rules

Added `safeName`, `uniqueName`, `caseOnlyRename`, and `renamePlan` in
`src/shared/names.js`. Names fit both 120 UTF-16 units and 255 UTF-8 bytes
without cutting a character. Suffixes and the temporary `.renaming` marker
stay intact at both limits. Windows device names are prefixed even before an
extension. The caller supplies the exact source spelling and a snapshot of
sibling names. Per-character uppercase comparison recognizes Greek sigma's
two lowercase forms without treating `ß` as `SS`.

The plan does not touch the filesystem. Next, wire it into the desktop and
Android adapters. Recheck destination availability when applying the plan,
and handle rollback or recovery if the second rename fails. Verify the
case-only path on both platforms before replacing the existing library logic.

## 2026-12-06 — Text recognition in the page

`src/shared/ocr-pool.js` holds the recognition pool once: the queue in call
order, readers by device, language switching, the 180 s job and 30 s startup
timeouts, the two-minute idle stop, the size and SHA-256 model check, and the
failure rules. The first startup failure rejects every queued job with the
same error and invalidates the model check. A check whose reads did not finish
is not kept: the next call checks again, and a job that needs such a language
gets the retry message. `close()` ends the pool for good (the web API calls it
on teardown); the idle stop can still restart. The pool takes a worker
factory, a model reader, a digest function and a clock.

The desktop (`src/main/ocr.js`) keeps Node worker threads, reads the models
from `assets/ocr` and captures the thread through `worker_threads`
diagnostics. The web build (`src/renderer/web-ocr.js`) uses tesseract.js
browser workers. `npm run build:web` copies the same model files to
`dist-web/ocr/`, and tesseract.js' worker script and the three LSTM
WebAssembly cores to `dist-web/tesseract/`. It also builds
`src/renderer/ocr-worker.js` there. The page checks the models with
WebCrypto, with a 20 s deadline per file. Each worker starts as
`ocr-worker.js`, which replaces the worker's `fetch` and then loads
tesseract.js' worker script. A model file reaches Tesseract only if the bytes
the worker fetched have the shipped size and SHA-256; otherwise the language
fails with the data error. The worker is a plain same-origin script, so the
page's CSP does not block its WebAssembly. tesseract.js 7 cannot take
in-memory model bytes: `initialize` joins `data` instead of `code` for
language objects.

`npm run test:web` reads the desktop reference image
(`test/golden/ocr/v17-h-body.png`) and German, English and Russian lines
rendered in the page. Each PNG then goes through the desktop engine in Node.
Lines, words, confidences, boxes and baselines matched exactly in Chromium on
Windows x86-64.

Measure on Android devices in Phase 5b:
- recognition time and memory per reader in the WebView, and the reader count
  (`webReaderCount` estimates free memory from `navigator.deviceMemory`);
- which core the device loads (relaxed SIMD, SIMD or plain). The equality
  above was measured on x86-64 only, so compare the reference image on ARM;
- WebView limits on several Web Workers that each hold a WebAssembly heap.

## 2026-12-06 — Google Drive sync in the web build

The web build syncs with Google Drive when built with
`STUDYNOTES_WEB_GOOGLE_CLIENT_ID`. Sign-in uses Google Identity Services
(token model, `drive.file`), tokens stay in memory, and the shared engine and
Drive client (`src/core/sync.js`, `src/core/drive.js`) keep the desktop's
folder layout. The desktop-only `PDF/` and `Backups/` folders are skipped.
Setup in Google Cloud, the same-project requirement and open points:
[web-sync.md](web-sync.md).

For Capacitor, GIS pop-ups do not work in the WebView: a native sign-in
plugin must provide the same token provider interface.

## 2026-12-06 — Background removal in the web build (5f)

The math around the ISNet model (input tensor, mask post-processing,
compositing, PNG container) is in `src/shared/bg-mask.js`. The desktop keeps
onnxruntime-node in a worker thread. The web build runs onnxruntime-web in a
browser worker (`src/renderer/bg-worker.js`). It loads
`dist-web/models/isnet-general-use-int8.onnx`, checks its size and SHA-256,
and passes the checked bytes to the session. Both runtimes use the same session
options. On the test picture in `npm run test:web`, the web and desktop masks
are identical.

Decisions:
- onnxruntime-web is listed explicitly at the version already locked through
  `@huggingface/transformers`, so no new package is installed. The ORT project
  publishes both onnxruntime-web and onnxruntime-node under the MIT licence.
- The web build uses only the WebAssembly CPU backend (`onnxruntime-web/wasm`,
  one 14 MB `.wasm`). WebGPU would need the 27 MB JSEP/asyncify binary in
  addition, and its arithmetic would differ from the desktop.
- Single-threaded: ORT's thread pool needs cross-origin isolation (COOP/COEP)
  and would start the worker bundle again as its helper threads.
- No CSP change: WebAssembly is compiled inside the worker. A same-origin
  worker script gets its CSP from its own response headers, not from the page.
  A host that sends a CSP header for worker scripts must allow
  `'wasm-unsafe-eval'` there.

Speed (desktop PC, one 1024×1024 inference): native onnxruntime-node about
2 s; onnxruntime-web WASM about 26 s single-threaded, about 8 s with
4 threads (measured in Node). The first request in the page also fetches and
checks the 45 MB model, so it took about 30 s in total. This is usable but
slow, and a phone will be slower. Next steps: enable threads under
cross-origin isolation in the Android WebView, or use the native
onnxruntime-android if that is still too slow.

## 2026-12-07 — Capacitor 8 app shell and on-device storage (5c)

The web build (`dist-web/`) is wrapped in a Capacitor 8 Android project
(`android/`, `capacitor.config.json`, application ID
`io.github.vlmelnik.studynotes`, `minSdk 29`, `compileSdk`/`targetSdk 36`,
`android.minWebViewVersion: 119`, `server.errorPath: "webview-update.html"`).
`android/app/build.gradle` reads `versionName` directly from `package.json`,
excludes `*.map` source maps from the packaged APK assets, and
`AndroidManifest.xml` sets `android:allowBackup="false"` so Android Auto Backup
does not upload private notebooks or partial snapshots to Google cloud backup.
`capacitor.config.json` sets `"loggingBehavior": "none"` (preventing Capacitor
from logging base64 payloads to logcat) and relies on Capacitor's default
debug-only `webContentsDebuggingEnabled`.

### WebView compatibility

The minimum supported Android System WebView / Chromium version is **119**
(`android.minWebViewVersion: 119`). Below Chromium 119, PDF.js 6.4.x fails to
open or render PDFs (`Promise.withResolvers` landed in Chromium 119;
`ArrayBuffer.prototype.transferToFixedLength` is also required by its worker).
Devices with an older WebView are routed by Capacitor's `server.errorPath` (and
in plain browsers by `dist-web/webview-check.js`) to a static English + Russian
page (`dist-web/webview-update.html`) with a Google Play link
(`market://details?id=com.google.android.webview`).

The web/Android build (`scripts/build.js --web`) targets `chrome119` and keeps
`pdfjs-dist/legacy/build/pdf.mjs` and `pdfjs-dist/legacy/build/pdf.worker.min.mjs`,
because modern `pdf.mjs` in `pdfjs-dist` 6.4.x uses ES2025/2026 APIs
(`Map.prototype.getOrInsertComputed`, `Iterator` helpers, `Uint8Array`
hex/base64) that are absent in Chromium 119, whereas `legacy` polyfills those
and runs cleanly on Chromium 119+. Desktop Electron keeps the modern `pdf.mjs`
build.

### Storage, atomicity and startup

`src/platform/capacitor.js` implements the `Platform` contract on top of
`@capacitor/filesystem` (`Directory.Data`, `library/` and `state/` roots —
same notebook folder layout as desktop: `notebook.json`, `pages/*.json`,
`source.pdf`, assets) paired with a small native plugin (`SnFilesPlugin.java`):

- **Atomic writes & fsync:** `@capacitor/filesystem`'s `rename` deletes the
  destination before renaming and `writeFile` does not `fsync`. On Android,
  `SnFiles` is required at startup (missing `SnFiles` fails startup with a clear
  error rather than silently falling back to non-atomic delete-then-rename).
  `SnFilesPlugin` runs all operations on a single-threaded FIFO executor
  (`shutdown()` on destroy so queued writes finish in order), restricts paths
  strictly to `DATA/{library,state}` and `CACHE/export`, maps full-disk errors
  to `ENOSPC`, aborts and deletes temp files on `fsync` failure, and `fsync`s
  the parent directory after `Os.rename` where supported. Large files (> 768 KiB)
  write in chunks via `writeFile` + `appendFile` and finish with
  `SnFiles.atomicRename` (`fsync` + `Os.rename` + parent dir `fsync`). Leftover
  `.sn-*.tmp` files are cleaned up on startup.
- **Large files:** reads stream raw binary bytes via
  `Capacitor.convertFileSrc` + `fetch` (with explicit debug counters exposed for
  emulator verification rather than silent fallback), `md5File` hashes natively
  in 64 KiB chunks via `SnFiles.md5File`, and PDF imports cap both individual
  files and multi-file batches at 100 MiB total while reading picked files
  sequentially.
- **Lifecycle & back button:** `src/renderer/web-entry.js` installs
  `@capacitor/app` `pause` and `visibilitychange` handlers to flush all open
  editors and pending/in-flight settings whenever the app backgrounds, and only
  exits from the library root after a successful flush (asking the user if a
  save fails, like desktop). Back first closes menus, dismissible modals,
  panels, active text edits and selections before closing the notebook;
  non-dismissible first-run modals exit cleanly instead of trapping the user.

At startup, `src/renderer/web-entry.js` checks `Capacitor.isNativePlatform()`:
native Android uses the Capacitor + `SnFiles` adapter, `@capacitor/share`, and
`@capacitor/app`; a plain browser keeps the existing IndexedDB adapter. The
desktop Electron build (`src/renderer/main.js`) does not load any Capacitor code.

### Building and installing the CI / debug APK

- **From CI:** `.github/workflows/android.yml` builds `app-debug.apk` on pull
  requests and pushes touching `android/`, `capacitor.config.json`, `src/`,
  `scripts/build.js`, or `package*.json`, runs the required API 35 (`google_apis`
  x86_64) emulator smoke test, and uploads the APK as the
  `studynotes-android-debug-apk` artifact. Download the zip, unpack
  `app-debug.apk`, and install it on a tablet/phone (allow installing from
  unknown sources) or via `adb install -r app-debug.apk`.
- **Stable CI signing:** CI APKs are signed with a stable test key
  (`studynotes-test`, decoded into `$RUNNER_TEMP` from repository secrets) so
  newer CI APKs can be installed directly over older ones without uninstalling.
  Fork PRs without secrets fall back to the default Android debug keystore with
  a build warning. No keystore is ever committed to the repository.
- **Data safety warning:** the Android build does not yet have Google Drive sync
  or `.studynotes` backup export/import. **Uninstalling the app deletes all
  on-device notes permanently.** Export important notebooks as PDFs before
  uninstalling or switching between locally signed and CI-signed APKs.
- **Locally** (requires Node 22, JDK 21, and Android SDK platform 36):
  ```bash
  npm ci
  npm run build:android
  cd android && ./gradlew assembleDebug
  adb install -r app/build/outputs/apk/debug/app-debug.apk
  ```

### What works on Android

- On-device library stored as real files in app-private storage (`files/library/`),
  persisting across restarts in the desktop folder format.
- Notebooks, folders, trash, pen/highlighter/eraser/shapes/text/images, pinch
  zoom, "draw with finger", and safe-area / edge-to-edge layout (`SystemBars` +
  `viewport-fit=cover`).
- Importing PDFs and images through the standard file picker (`<input type="file">`,
  handled by Capacitor's `BridgeWebChromeClient`).
- Exporting and sharing PDFs: writes the PDF to `Directory.Cache` and opens the
  Android share sheet via `@capacitor/share` (both from **Export** and **Share**).
- Hardware back button via `@capacitor/app`: closes an open menu, dialog, or
  panel first, then closes the open notebook, navigates up a library folder, and
  exits the app from the library root.
- Offline background removal and editable scans use browser workers (Pro).
  The Pro-open test build can exercise them. The installed app has no native
  licence activation or purchase restore.
- The emulator smoke test checks page insertion and deletion, undo and redo,
  text and ink after restart, background saving, Back and trash recovery.
  It waits for the foreground WebView to have focus before sending Back.

### What is hidden on Android

The following workflows are unavailable. Some entry points, such as AI
settings, can still appear. See [the parity matrix](PARITY.md) for coverage.

- Desktop-only workflows: Fill & Sign, opening/saving external PDFs in place,
  Windows Ink driver settings, reference reader dock, study capture, dictation,
  AI chat through a CLI or API key, MCP, stickers, and choosing a custom library folder.
- `.studynotes` zip backup export/import and automatic local backups.
- Google Drive sync (browser GIS pop-ups do not work in the Android WebView;
  needs a native Google sign-in plugin).
- Handwriting-to-text (`inkToText`), Google Cloud OCR, and both manual and automatic
  PDF search indexing via OCR. The worker itself runs in the web build.

