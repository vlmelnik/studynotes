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
