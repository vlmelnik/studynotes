<p align="center">
  <img src="assets/icon-256.png" width="96" alt="StudyNotes logo">
</p>

<h1 align="center">StudyNotes</h1>

<p align="center">
  <b>Handwritten study notes, PDF annotation and AI study workflows for Windows — in the style of GoodNotes.</b><br>
  Write on lecture scripts with a pen, collect study material from any app, keep plain local files, and sync with your own Google Drive.
</p>

<p align="center">
  <a href="https://github.com/vlmelnik/studynotes/releases/latest"><img src="https://img.shields.io/badge/Download-Windows%2010%20%2F%2011-2f5f9e?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/github/v/release/vlmelnik/studynotes?label=version&color=2f5f9e" alt="Version">
  <img src="https://img.shields.io/badge/licence-MIT-green" alt="MIT licence">
  <img src="https://img.shields.io/badge/language-English%20%7C%20%D0%A0%D1%83%D1%81%D1%81%D0%BA%D0%B8%D0%B9-lightgrey" alt="English, Russian">
</p>

<p align="center">
  <img src="docs/images/notebook.png" width="900" alt="Physics notebook page with ink, highlighter, typed text, table and wave diagram">
</p>

## Why StudyNotes

- **Built for large lecture scripts:** multi-hundred-page PDFs open quickly, render sharply at any Windows DPI scaling, and scroll smoothly.
- **Natural ink:** pressure-sensitive pens with gentle speed-dependent stroke width, draw-and-hold shapes, and tablet side-button erasing.
- **Local-first and safe:** notes live as plain folders on your PC, autosave within ~2 seconds, keep hourly local backups, and sync to *your* Google Drive.
- **Made for real study sessions:** capture text, diagrams, windows and spoken notes from any app, read a reference PDF side by side, and turn collected material into structured notes with AI or without it.

## Features

### Notes, ink & PDF annotation
- **Notebooks, boards & PDFs:** covers and paper templates (lined, grid, dotted, Cornell, planners; cream, white or dark), endless boards, tabs, and fast PDF annotation.
- **Pens:** ballpoint, fountain, pencil, marker, brush and neon with real tablet pressure plus gentle speed-based stroke width, handwriting smoothing, and scribble-to-erase.
- **Highlighter & eraser:** multiply-blending freehand or straight-line highlighter (`Shift` or snap-to-text) and partial, exact-circle, whole-stroke, or text/picture erasing (plus pen barrel button / eraser end).
- **Lasso & shapes:** select, move across pages, recolor, resize, group (`Ctrl+G`), rotate, copy as image/objects, and draw filled shapes or draw-and-hold to snap clean geometry.
- **Text boxes & tables:** rich text with 14+ bundled and handwriting fonts, box styles, LaTeX formulas & Markdown on paste, and editable tables with header rows (including dark styling on dark paper).
- **Pictures & stickers:** paste or drop images (including SVG code), adjust transparency, rotate from the corner handle, remove backgrounds offline, and insert **Telegram stickers** from locally cached packs added by link.
- **Open any PDF in place & Fill & sign:** right-click → *Open with* → StudyNotes to save editable annotations directly into a PDF, or use **Fill & sign** to fill PDF form fields with saved signatures and dates.

<p align="center">
  <img src="docs/images/library.png" width="900" alt="StudyNotes library with folders, notebook covers, endless board and imported PDF">
</p>

<p align="center">
  <img src="docs/images/selection-picture.png" width="900" alt="Floating selection bar on a picture with opacity slider, offline background removal and rotate controls">
</p>

### Study workflow, AI & recognition
- **Study session (`Ctrl+E`):** start or pause from any app — a compact always-on-top bar collects copied/selected text, right-clicked or copied images, screen regions (`Ctrl + drag`), windows (`Alt + click`), full screens (`Alt+S`) and spoken notes, then Claude writes laid-out notes or StudyNotes lays them out without AI.
- **Reference reader (`Ctrl+D` or `⋯ → Reader`):** open any PDF in a floating always-on-top window or dock it side by side next to your notes with a draggable divider, side swap, and instant copy-on-select.
- **AI chat (`Ctrl+J`):** chat inside your notebook using **Claude Code**, **ChatGPT (Codex)** or **Gemini (Antigravity)** on your own plan, connect **Claude Desktop (MCP)**, use an Anthropic/OpenAI/Gemini API key, or run a local model (Ollama / LM Studio) — attach pictures, PDFs, text files or audio recordings, with every edit undoable via `Ctrl+Z`.
- **Live handwriting → text (`Ctrl+Space` by default):** write naturally and watch strokes convert inline to styled text via Google stroke recognition (auto-detects German and Russian) or the offline Windows recognizer; also convert selected ink and export searchable handwriting in PDFs.
- **Dictation:** click the microphone in the toolbar or AI chat to dictate phrase by phrase offline using local Whisper models.
- **Searchable & editable scans (OCR):** scanned PDFs are automatically indexed offline in the background (English, German, Russian) so search, selection and highlighting work like normal PDFs; enable **Editable scans** to turn scanned or photographed text into matching editable text boxes.

<p align="center">
  <img src="docs/images/study-review.png" width="900" alt="Study session review dialog showing collected text, captured diagrams, spoken note and filing options">
</p>

<p align="center">
  <img src="docs/images/dark-mode.png" width="900" alt="Dark mode with dark grid paper, dark table and docked Reference Reader side by side">
</p>

### Appearance, sync, backups & add-ons
- **Dark mode & dark pages:** switch the app between Light, Dark and System themes, write on dark paper templates, or toggle **Dark pages** per notebook in the `⋯` menu.
- **Google Drive sync:** one-click Google sign-in syncs every 15 minutes, on `Ctrl+S`, and on close into a *StudyNotes* folder (PDFs, daily backups, sync data); StudyNotes only sees files it created.
- **Backups & crash recovery:** atomic autosave (~2 s), automatic hourly local backups kept for 7 days, automatic repair after a crash or power cut, and `.studynotes` full archive export/import.
- **In-app updates:** checks GitHub Releases daily and shows a one-click **Update to …** button next to the Library title when a newer build is available.
- **Built in & Add-ons (`Settings`):** *Built in* configures always-on capabilities (searchable scans, handwriting to text, formulas on paste), while *Add-ons* lets you toggle or download optional features (Speech to text, Editable scans, and extensions — see [docs/EXTENSIONS.md](docs/EXTENSIONS.md)).
- **English & Russian UI:** switch languages live in Settings without restarting.

<p align="center">
  <img src="docs/images/settings-addons.png" width="900" alt="Settings window showing navigation sections and Add-ons tiles">
</p>

See the [user guide](docs/USER-GUIDE.md) for shortcuts and tips, [CLAUDE-MCP.md](docs/CLAUDE-MCP.md) for AI chat and MCP setup, and the [changelog](CHANGELOG.md) for full release history.

## Install

1. Download **`StudyNotes-Setup-x.y.z.exe`** from the [latest release](https://github.com/vlmelnik/studynotes/releases/latest) and run it.
   Updating: use the in-app **Update** button in the Library, or install the new release over the old one — your notes stay untouched.
2. Windows SmartScreen may show *"Windows protected your PC"* because builds are not code-signed: click **More info → Run anyway**.
3. Prefer a portable build? Download **`StudyNotes-x.y.z-win-x64.zip`**, extract it anywhere, and launch `StudyNotes.exe`.

**Graphics tablets:** pen pressure requires *Windows Ink* in your tablet driver (e.g. Wacom Tablet Properties → Mapping → *Use Windows Ink*). Side-button erasing and custom Undo/Redo buttons can be checked and mapped in **Settings → Pen & input**.

## Build from source

Requires **Node.js 22+** (matches CI).

```bash
npm ci                 # behind a proxy/sandbox: ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm start              # build the renderer (notices + esbuild) and launch Electron
npm run build          # generate third-party notices and build dist/
npm run dist:win       # build Windows NSIS installer + portable zip into release/
```

Google Drive sync uses a Google OAuth client whose credentials are not committed to the repository. To bundle one locally, create `src/main/google-client.local.js` (git-ignored):

```js
module.exports = { clientId: '…apps.googleusercontent.com', clientSecret: '…' };
```

or set `STUDYNOTES_GOOGLE_CLIENT_ID` / `STUDYNOTES_GOOGLE_CLIENT_SECRET`. Without them, sync still works with your own client under **Settings → Google Drive → Advanced**.

### Tests & tooling

```bash
npm test                 # unit tests (test/unit/shared, test/unit/main)
npm run build            # required before running e2e suites (they run against dist/)
npm run test:e2e:smoke   # fast Playwright smoke check in the real Electron app
npm run test:e2e         # smoke + all feature e2e suites in sequence
npm run test:ocr         # OCR quality benchmark (slow)
npm run test:all         # unit tests, build, and all e2e suites
```

- Single e2e suite: `node test/e2e/<suite>.js` (most suites support `ONLY=A,B` to filter sections, and `STUDYNOTES_EXE=<path>` to test a packaged build).
- On Linux, e2e suites need `poppler-utils` (`pdftotext`, `pdfinfo`) and `xvfb-run -a -s "-screen 0 1600x1000x24"`. On Windows, the e2e harness runs off-screen automatically (`E2E_VISIBLE=1` shows the window).
- Regenerate README screenshots into `docs/images/`: run `npm run build` then `node scripts/readme-shots.js` (prefixed with `xvfb-run` on Linux).
- CI (`.github/workflows/ci.yml`) runs unit tests on Linux and Windows, plus build and smoke e2e on Linux. See [docs/TESTING.md](docs/TESTING.md) for details.

<details>
<summary>Code overview</summary>

- `src/main/` — Electron main process: library storage & atomic writes (`library.js`), PDF export (`export.js`), Google Drive sync (`cloud.js`, `sync.js`, `drive.js`), external PDFs (`external.js`), forms (`forms.js`), local backups (`localbackup.js`, `backup.js`), OCR & handwriting (`ocr.js`, `spell.js`, `handwriting.js`), AI / MCP / chat bridges (`ai.js`, `claude-code.js`, `codex-chat.js`, `agy-chat.js`, `mcp-server.js`), study sessions (`study.js`), speech (`speech.js`), stickers (`stickers.js`), and auto-update checks (`app-update.js`).
- `src/renderer/` — UI: viewer (`viewer.js`), pen input & tools (`tools.js`), editor & objects (`editor.js`, `editor-objects.js`, `editor-panels.js`), library (`library-view.js`), AI chat panel (`ai-panel.js`), study session review (`study.js`), reference reader (`reader-view.js`, `reader-dock.js`), live ink (`live-ink.js`), dictation (`dictation.js`), stickers (`stickers.js`), Fill & sign (`fill-sign.js`), scan editing (`scan-edit.js`, `scan-geo.js`), OCR (`ocr.js`), extensions host (`extensions.js`), and i18n (`i18n.js`).
- `src/shared/` — pure logic shared between screen, export, and future platforms (no Node, Electron, or DOM; verified by `shared-guard.test.js`): ink & speed pressure (`ink.js`, `speed-pressure.js`, `pen-filter.js`), geometry (`geometry.js`), paper & dark view (`paper.js`, `dark-view.js`), rich text & paste (`richtext.js`, `textbox.js`, `paste-parse.js`, `paste-math.js`), format & migrations (`format.js`), AI context/plans & notes layout (`ai-context.js`, `ai-plan.js`, `notes-layout.js`, `capture-session.js`), and scan/OCR layout modules.
- `src/extensions/` — built-in and optional extensions loaded via the extension host ([docs/EXTENSIONS.md](docs/EXTENSIONS.md)).
- `graphify-out/` — code map (`GRAPH_REPORT.md`, `graph.html`), refreshed with `npm run graph`.

</details>

## Contributing

- Read [docs/TESTING.md](docs/TESTING.md) before opening a pull request, and [docs/EXTENSIONS.md](docs/EXTENSIONS.md) if you want to build an extension.
- For maintainer-approved tasks without a GitHub account, see [docs/contributions/README.md](docs/contributions/README.md), the [Claude on iPhone pilot](docs/contributions/COWORK.md), and the [public task queue](docs/contributions/tasks.json).

## Licence

StudyNotes is MIT-licensed © 2026 vlmelnik. Bundled open-source libraries and fonts remain under their own licences — see [THIRD-PARTY-NOTICES](assets/THIRD-PARTY-NOTICES.txt) (also in the app: **Settings → About → About StudyNotes → Licences**).

StudyNotes is an independent project and is not affiliated with GoodNotes.
