# `window.api`

The renderer calls `window.api` on desktop and web. The Electron implementation
is defined in `src/main/preload.js` and forwards requests to handlers in
`src/main/main.js`. The in-page web implementation is defined in
`src/renderer/api-local.js`. Every method returns a Promise unless noted.

`test/unit/main/api-doc.test.js` checks that this file lists exactly the
methods that `preload.js` exposes. When you add, rename or remove a method
in `preload.js`, change the tables here as well.

Paths named `rel` are library-relative paths with `/` separators, for
example `Physics/Mechanics`. An empty string is the library root.

The last column describes the planned scope of Android 2.0, including methods
already implemented in the web build.

- `needed`: the editor cannot open, edit, save, export or sync a notebook without it.
- `later`: useful, but not required for 2.0.
- `desktop-only`: depends on Windows, a desktop window, local file paths or a desktop program; not planned for Android.

Two handlers exist only when the app runs with `STUDYNOTES_TEST` set
(automated tests): `exportTo`, `testExportBackup`, `testImportBackup`.

## App & settings

| Method | Arguments | Result | What it does | Android 2.0 |
| --- | --- | --- | --- | --- |
| `info` | none | `{ libraryRoot, settings, version, platform, capabilities, test, pro, purchasePending? }` | Returns the library folder, the saved settings, the app version, the platform and the host capabilities. Desktop reports whether a purchase is pending without exposing its reference. | needed |
| `setSettings` | `settings` (partial object) | the merged settings object | Merges settings and writes the config file. If supplied, `keys` replaces the shortcut overrides and updates the global study binding. Invalid or unavailable bindings reject the update. | needed |
| `setTheme` | `pref` (`'dark'`, `'system'` or other = light) | nothing | Sets the native window theme and its background colour. | needed |
| `chooseLibrary` | none | new library path, or `null` if cancelled | Opens a folder dialog and switches the library to the chosen folder. | desktop-only |
| `showLibraryFolder` | none | string (empty on success, else an error message) | Opens the library folder in the system file manager. | desktop-only |
| `closeReady` | none | nothing | Called when the editor has saved everything: writes pending external PDFs, ends the session and closes the window. | desktop-only |
| `closeAck` | none | nothing | Tells the main process that the editor received the before-close event, so it does not force-close after 4 seconds. | desktop-only |
| `notices` | none | string | Returns the text of the third-party notices file (empty string if missing). | later |
| `startupReport` | none | `{ crashed, repaired, unrepairable }` or `null` | Returns once the result of the crash check done at start-up, then forgets it. | later |
| `exportSettings` | `settings` | file path, or `null` if cancelled | Asks for a file and writes the settings to it as JSON. | later |
| `importSettings` | none | the merged settings, or `null` if cancelled | Asks for a settings file, merges it into the saved settings. | later |

## Library (notebooks, folders)

| Method | Arguments | Result | What it does | Android 2.0 |
| --- | --- | --- | --- | --- |
| `list` | `rel` | `{ path, folders, notebooks }` | Lists the sub-folders and notebooks of one folder. | needed |
| `allFolders` | none | list of folders | Lists all folders of the library (for the "move to" picker). | needed |
| `createFolder` | `parentRel`, `name` | `rel` of the new folder | Creates a folder with a unique name under the parent. | needed |
| `createNotebook` | `parentRel`, `opts` (title, paper, size, cover colour, page count, kind, landscape, ...) | `rel` of the new notebook | Creates a notebook folder with its `notebook.json`. | needed |
| `importDialog` | `parentRel` | list of new notebook `rel`s (empty if cancelled) | Opens a PDF picker (multi-select) and imports each PDF as a notebook. | needed |
| `importFiles` | `parentRel`, `files` (absolute paths; on the web, `File` objects) | list of new notebook `rel`s | Imports the given PDF files (drag and drop) as notebooks; other file types are skipped. | later |
| `readNotebook` | `rel` | notebook object | Reads and migrates `notebook.json` and attaches the saved view state. | needed |
| `writeNotebook` | `rel`, `notebook` | modified time (number) | Writes `notebook.json` and schedules a write-back if the notebook is an external PDF. | needed |
| `rename` | `rel`, `name` | new `rel` | Renames a folder, or a notebook (title and directory). | needed |
| `move` | `rel`, `destFolderRel` | new `rel` | Moves a folder or notebook into another folder. | needed |
| `duplicate` | `rel` | `rel` of the copy | Copies a notebook next to the original. | needed |
| `trash` | `rel` | nothing | Moves a folder or notebook to the Recycle Bin (deletes it if that fails); refuses the library root. | needed |
| `search` | `query` | list of `{ path, title, hits, titleMatch }` | Searches titles, indexed PDF and OCR text, and typed notes across the library on desktop and web. | needed |

## Pages & assets

| Method | Arguments | Result | What it does | Android 2.0 |
| --- | --- | --- | --- | --- |
| `readPages` | `rel` | object: page id to page data | Reads every stored page file of a notebook. | needed |
| `writePage` | `rel`, `pageId`, `data` | nothing | Writes one page file (deletes it if the page is empty) and schedules a write-back for external PDFs. | needed |
| `cleanupPages` | `rel` | list of removed page ids | Removes page files that `notebook.json` no longer lists; returns an empty list while a sync is running. | later |
| `readText` | `rel`, `src` | text data or `null` | Reads the extracted PDF text of one source (used by search). | needed |
| `writeText` | `rel`, `data`, `src` | nothing | Stores the extracted PDF text of one source. | needed |
| `writeAsset` | `rel`, `bytes`, `ext` | asset name, e.g. `assets/<hash>.png` | Stores an image under a content hash (same bytes give the same file). | needed |
| `writeCover` | `rel`, `bytes` (PNG) | nothing | Writes `cover.png` of a notebook. | needed |
| `addSourceDialog` | `rel` | `{ id, file, name }` or `null` if cancelled | Opens a PDF picker and copies the PDF into the notebook as an extra source; refuses external PDFs. | later |
| `addSourceFile` | `rel`, `file` (absolute path; on the web, a `File`) | `{ id, file, name }` | Copies the given PDF into the notebook as an extra source; refuses external PDFs. | later |
| `pickImages` | none | list of `{ name, bytes }` (empty if cancelled) | Opens an image picker (multi-select) and returns the file contents. | needed |
| `readImageFile` | `file` (absolute path) | file bytes | Reads an image file from disk; throws if the extension is not an image type. | later |
| `removeBackground` | `bytes` | image bytes | Removes the background of an image with an offline model: in a worker thread with onnxruntime-node on the desktop, in a browser worker with onnxruntime-web (WebAssembly) in the web build. | later |

## Export

| Method | Arguments | Result | What it does | Android 2.0 |
| --- | --- | --- | --- | --- |
| `exportPdf` | `rel`, `pageIds` (or `null` for all), `inline` (optional extension pictures by key, docs/EXTENSIONS.md), `editorPages` (optional current page list on web) | saved file path on desktop, `null` if cancelled, or download filename on web | Builds the PDF and opens the file manager after saving on desktop. On web, starts a browser download and accepts up to 50 MiB of source PDFs. | needed |
| `exportTo` | `rel`, `pageIds`, `outFile`, `inline` (optional) | `outFile` | Builds the PDF at a given path without a dialog; registered only in test mode. | desktop-only |
| `send` | `rel`, `pageIds`, `via` (`'mail'` or other = Telegram), `label` | `{ file, method, ... }` | Exports a PDF to a temp folder and opens the mail client or Telegram with it. | desktop-only |

## Sync & cloud (Drive)

| Method | Arguments | Result | What it does | Android 2.0 |
| --- | --- | --- | --- | --- |
| `cloudInfo` | none | `{ configured, ownClient, account, status, auto }`; the web build adds `ownClientSupported: false`, `licence: false` and `signInHint` | Returns the sync set-up, the signed-in account and the current status. | needed |
| `cloudConfigure` | `cfg` (Drive settings) | same as `cloudInfo` | Saves the Drive settings and re-arms the sync timer. On web only `auto` applies. | needed |
| `cloudSignIn` | none | `{ account, info }` | Signs in to Google through the browser. On web, Google Identity Services opens a pop-up; call it from a click. | needed |
| `cloudSignOut` | none | same as `cloudInfo` | Signs out, deletes the stored token and the sync state. On web the token was only in memory. | needed |
| `cloudSync` | `opts` | sync result | Runs a sync; a call during a running sync queues one more run. | needed |
| `cloudOpenNotebooks` | `list` (array of `rel`) | nothing | Tells the sync which notebooks are open in the editor. | needed |

In the web build these methods work only when it was built with a Google client id (see [web-sync.md](web-sync.md)); otherwise `capabilities.driveSync` is false and they reject as not supported.

## Recognition (OCR, handwriting, spelling)

| Method | Arguments | Result | What it does | Android 2.0 |
| --- | --- | --- | --- | --- |
| `ocrStatus` | none | `{ installed, langs, workers, files }` | Reports which recognition languages passed their model check (desktop and web). | later |
| `ocrRecognize` | `image`, `langs` | recognition result (lines and words) | Reads text from an image with the built-in recognizer: Node worker threads on desktop, browser workers on web. | later |
| `ocrGoogle` | `images`, `lang` | recognition result | Reads text from images with Google Drive's text recognition (one call at a time). | later |
| `readOcr` | `rel`, `src` | stored recognition data or `null` | Reads the saved text recognition result of one source. | later |
| `writeOcr` | `rel`, `data`, `src` | nothing | Stores the text recognition result of one source. | later |
| `ocrSpell` | `lines` | `{ lines }` with corrected text and words | Corrects recognized lines with bundled dictionaries in a desktop subprocess or a web worker. | later |
| `inkRecognize` | `strokes`, `recognizer` | `{ words, text }` | Recognizes handwriting with the Windows recognizer through PowerShell. | desktop-only |
| `inkRecognizeLive` | `strokes`, `recognizer` | `{ words, text }` | Like `inkRecognize` through one PowerShell that stays open (live handwriting to text). | desktop-only |
| `inkGoogle` | strokes `[[x, y, …]]`, `{ lang, pre }` | `{ text }` | Live handwriting read by Google from the strokes (online, fast). | desktop-only |
| `inkRecognizers` | none | list of recognizer names | Lists the installed Windows handwriting recognizers. | desktop-only |

## Backup

| Method | Arguments | Result | What it does | Android 2.0 |
| --- | --- | --- | --- | --- |
| `exportBackup` | none | `{ file, ... }` or `null` if cancelled | Asks for a file and writes the whole library to a `.studynotes` archive. | later |
| `importBackup` | none | `{ rel, files }` or `null` if cancelled | Asks for a `.studynotes` or `.zip` archive and unpacks it into a new `Imported <date>` folder. | later |
| `testExportBackup` | `file` | export result | Writes the library archive to a given path; registered only in test mode. | desktop-only |
| `testImportBackup` | `file` | `{ rel, files }` | Imports an archive from a given path; registered only in test mode. | desktop-only |
| `backupSnapshotNow` | none | `{ saved, error? }` | Takes a local snapshot of changed notebooks now (one at a time). | later |
| `backupList` | `rel` | list of snapshots | Lists the local snapshots of one notebook. | later |
| `backupRestore` | `rel`, `stamp` | `rel` of the restored copy | Restores a snapshot as a new notebook next to the original; never overwrites. | later |
| `backupOpenFolder` | none | string (empty on success, else an error message) | Opens the local backup folder in the file manager. | desktop-only |

## External PDFs

PDFs opened with "Open with" are not in the library. The notes are written
back into the PDF file itself.

| Method | Arguments | Result | What it does | Android 2.0 |
| --- | --- | --- | --- | --- |
| `extPending` | none | list of file paths | Returns the PDF paths given at start-up and marks the renderer as ready. | desktop-only |
| `extOpen` | `file` (absolute path) | `{ rel }` | Opens an external PDF as a hidden notebook under `.external/`. | desktop-only |
| `extPath` | `rel` | file path or `null` | Returns the original file path of an external notebook. | desktop-only |
| `extWrite` | `rel` | write-back result | Writes the notes of one external notebook into its PDF file. | desktop-only |
| `extWriteAll` | none | list of `{ path, message }` for failed writes | Writes all pending external notebooks. | desktop-only |
| `extPickFill` | none | file path or `null` | Opens a PDF picker for the fill-and-sign flow. | desktop-only |

## Signatures & forms

| Method | Arguments | Result | What it does | Android 2.0 |
| --- | --- | --- | --- | --- |
| `formFields` | `rel` | list of form fields | Reads the form fields of the main PDF of a notebook (empty if none). | later |
| `sigList` | none | list of `{ id, bytes }` | Lists the saved signature images. | later |
| `sigSave` | `bytes` (PNG) | id string | Saves a signature image. | later |
| `sigRemove` | `id` | nothing | Deletes a saved signature. | later |

## Other

| Method | Arguments | Result | What it does | Android 2.0 |
| --- | --- | --- | --- | --- |
| `screenPixel` | `x`, `y` | colour as `#rrggbb`, or `null` | Captures the window and returns the colour of one pixel (eyedropper). | desktop-only |
| `clipboardFiles` | `opts?` (`{ bytes?: boolean }`) | list of `{ kind, path, name, bytes? }` | Returns image (with bytes) and PDF files copied in the file manager. With `{ bytes: true }` (chat attachments) it also lists text files (`.txt`, `.md`, `.csv`, `.json`, `.tex`) and recordings, all with bytes, capped at 40 MB per picture, 30 MB per PDF, 2 MB per text file and 500 MB per recording, and at most 20 files; files without bytes come back flagged `tooLarge`, `unreadable` or `skipped` (over 20), other types as `kind: 'other'`. | desktop-only |
| `copyToClipboard` | `{ png?, rect?, text, html }` | `true` when a picture was written | Writes a copy to the system clipboard: picture (given PNG bytes or a screenshot of `rect`), text and HTML. | needed |
| `pathForFile` | `file` (a dropped `File`) | absolute path, on the web the `File` itself (synchronous) | Returns the value that `importFiles` and `addSourceFile` take for a dropped file: its path on desktop (preload script, no handler), the `File` on the web, which has no paths. | desktop-only |
| `setProKey` | `key` | `{ pro, reason, name?, expires?, accountBound? }` | Activates a key online or clears the local activation with an empty string. Returns the current state. | desktop-only |
| `activatePro` | `key, transfer?, useGoogle?` | `{ state, key?, code?, reason?, canTransfer?, transferAt? }` | Activates for this computer by default. Pass true for useGoogle to link the signed-in account, or true for transfer to move an eligible activation. An empty key clears the local activation. Requires agreement acceptance. The transfer date is in epoch milliseconds. | desktop-only |
| `restorePro` | none | `{ state, key?, code? }` | Restores an account-linked activation using the current Google Drive sign-in. Requires agreement acceptance. | desktop-only |
| `releasePro` | none | `{ state, key?, code? }` | Releases a device-only binding online and clears local credentials on success. | desktop-only |
| `proOffer` | none | `{ available, price?, currency? }` | Checks the configured shop after agreement acceptance. | desktop-only |
| `buyPro` | none | boolean | Saves a pending purchase and opens the validated checkout for the current offer. | desktop-only |
| `claimPro` | none | `{ state?, key?, code? }` | Polls the saved purchase with device proof and installs the verified key and activation. | desktop-only |
| `cancelPurchase` | none | nothing | Discards the pending local reference. Payments are managed in the browser. | desktop-only |
| `onProChanged` | `fn(state)` | nothing | Passes the current Pro state to each window after activation, removal or a revocation list changes the local state. | desktop-only |
| `listFonts` | none | file names | The user's own fonts (.ttf / .otf in the library's `.fonts` folder); also registers them for the export. | desktop-only |
| `addFonts` | none | file names | Asks for font files and copies them into `.fonts`. | desktop-only |
| `removeFont` | `file` | file names | Deletes one of the user's fonts. | desktop-only |
| `openFontsFolder` | none | nothing | Opens the `.fonts` folder in Explorer. | desktop-only |
| `getUpdate` | none | `{ version, name, url, size, page }` or `null` | The newer release found on GitHub, if any (checked at most once a day). | desktop-only |
| `installUpdate` | none | `true` when the installer was started | Downloads the newer installer, starts it and closes the app. | desktop-only |

## Events (main process to renderer)

Each method registers a listener and returns nothing. They are plain
`ipcRenderer.on` listeners, not Promise calls.

| Method | Arguments | Result | What it does | Android 2.0 |
| --- | --- | --- | --- | --- |
| `onBeforeClose` | `fn()` | nothing | Called when the window is about to close, so the editor can save. | desktop-only |
| `onOpenFile` | `fn(file)` | nothing | Called with the path of a PDF opened with the app while it is running. | desktop-only |
| `onUpdate` | `fn(update)` | nothing | Called when a newer release was found (see `getUpdate`). | desktop-only |
| `onUpdateProgress` | `fn(p)` | nothing | Download progress of the installer, 0 to 1. | desktop-only |
| `onExtConflict` | `fn({ rel, path })` | nothing | Called when an external PDF changed on disk and was not overwritten. | desktop-only |
| `onExtError` | `fn({ rel, message })` | nothing | Called when writing an external PDF failed; the write is retried later. | desktop-only |
| `onCloudStatus` | `fn(status)` | nothing | Called whenever the sync status changes. | needed |
| `onCloudRequestSync` | `fn()` | nothing | Called by the 15-minute timer: the editor should save everything and then call `cloudSync`. | needed |
| `onLibraryChanged` | `fn()` | nothing | Called when a sync changed files in the library. | needed |
| `aiInfo` | – | `{ providers, keys, used }` | AI providers, which have a saved key (never the key), requests this month. | needed |
| `aiSetKey` | `provider`, `key` (empty: remove) | nothing | Saves an API key encrypted with the system key store. | needed |
| `aiModels` | `{ provider, baseUrl }` | `[model ids]` | The models the provider offers. | needed |
| `aiRequest` | `{ provider, model, baseUrl, monthlyLimit }`, `{ system, user }` | `{ text, model, usage }` | One AI request (counted and logged without content). | needed |
| `chatAuth` | `engine`, `action` | `{ state, host?, code? }` or boolean for open | Beta. Start the installed CLI's login or logout, read progress, cancel, or open its validated sign-in link. No credentials or raw CLI output. | desktop-only |
| `chatInfo` | `path`, `engine` (default claude) | `{ found, state, path?, version?, account?, plan? }` | Checks the installed assistant's version and sign-in status. | desktop-only |
| `chatDetect` | `{ claude, codex, agy }` (optional paths) | `{ claude, codex, agy }` (booleans) | Which chat assistants are installed. Looks for the programs only; nothing is started. | desktop-only |
| `chatModels` | `engine`, `path`, `refresh?` (bypass cache) | `{ models: [{ id, resolved, name, efforts, effort, more }], model, effort }` or `null` | The models and reasoning efforts the installed program reports, and what a plain run uses. No message is sent to a model. | desktop-only |
| `chatSend` | `id`, `{ prompt, sessionId, model, effort, bin, attachments? }` | `true` | One chat turn with Claude Code (or the engine named in `engine`); events come through `onChatEvent`. `attachments`: `[{ name, mime, data }]` (base64 pictures or PDFs, sent as content blocks). | desktop-only |
| `speechStatus` | – | `{ supported, ready, modelId, model, size, supportsStreaming, streaming, languages, tier, gpus, loaded, downloading }` | The speech model in use (the chosen one, else the best downloaded or suggested one for the user's languages), whether it is on this computer and which graphics cards the engine sees. | desktop-only |
| `speechModels` | – | `{ models, selectedId, suggestedId, tier, gpus }` | The model catalogue (transcribe.cpp GGUF models with languages, size, licence, reference benchmarks) with each model's `state` (`downloadable`, `downloading`, `verifying`, `installed`), `downloaded` bytes, `linkedFrom` and `active`. | desktop-only |
| `speechDownload` | `id`, `progressId` | `{ cancelled }` | Downloads a model once with Pro from Hugging Face, resumable and checked by SHA-256 (progress through `onSpeechProgress`). | desktop-only |
| `speechCancelDownload` | `id` | – | Stops a running download; the part already loaded is kept for the next try. | desktop-only |
| `speechRemove` | `id` | – | Deletes a downloaded model, or stops using a linked file (which stays on disk). | desktop-only |
| `speechLink` | `path` | `[id]` | Uses model files already on this computer (a `.gguf` file or a folder) in place, after checking them against the catalogue. | desktop-only |
| `speechOldModels` | – | `{ bytes }` | Size of the speech models older versions downloaded (Whisper). | desktop-only |
| `speechRemoveOldModels` | – | – | Deletes them. | desktop-only |
| `speechUnload` | – | `true` if unloaded, `false` while in use | Frees the memory of the loaded model. | desktop-only |
| `speechBegin` | `{ raw }` | `{ session, streaming }` | Starts a dictation with Pro; `streaming` says whether the model shows text while speaking. `raw` keeps filler words. A dictation in another window ends with its text so far. | desktop-only |
| `speechFeed` | `session`, `Float32Array` (16 kHz mono) | `{ revision, preview: { committed, tentative } }`, or `{ ended, message }` when another window took over | Adds audio to the dictation; streaming models answer with the text so far. | desktop-only |
| `speechFinish` | `session` | `{ text, ended? }` | Ends the dictation and returns its text (for one another window took over: the text heard before). | desktop-only |
| `speechCancel` | `session` | – | Ends the dictation without text. | desktop-only |
| `speechTranscribe` | `Float32Array` (16 kHz mono), `{ raw, job }` | `{ text, language }` or `{ cancelled: true }` | Transcribes a recording on this computer with Pro (transcribe.cpp, on the graphics card when there is one), in pieces of about 30 s so a dictation can go first; progress through `onSpeechProgress(job, fraction)`. `language` is the fixed language, or `null` for automatic. | needed |
| `speechTranscribeCancel` | `job` | – | Stops the transcription of a recording at its next piece (the file was removed from the chat). | desktop-only |
| `onSpeechProgress` | `(id, bytes or fraction, verifying)` | – | Download progress (bytes) and transcription progress (fraction of the recording). | desktop-only |
| `stickerPack` | link or name | `{ name, title, stickers: [{ file, emoji, kind, w, h }] }` | A Telegram sticker pack through the StudyNotes worker; kept in userData/stickers. | needed |
| `stickerPicture` | file id | `{ bytes, mime }` | One sticker picture (kept after the first download). | needed |
| `stickerRemove` | name | – | Forgets a kept pack. | needed |
| `readerOpen` | `{ rel, file, title, page, zoom }` | `true` | Opens the floating reference reader (always on top). | desktop-only |
| `readerDock` | state, ratio, side | `true` | Glides the floating reader into the main window; the main window gets `reader:docked`. | desktop-only |
| `readerUndock` | state, `{ x, y, width, height }` | `true` | From the docked pane out into its own window, gliding to its last place. | desktop-only |
| `readerPick` | – | state or `null` | Picks a PDF only to read (served by a token, not added to the library). | desktop-only |
| `readerReport` | state | – | The floating reader tells where it is (page, zoom). | desktop-only |
| `readerYield` | `on` | – | The reader steps behind a dialog of the main window (and back). | desktop-only |
| `copyText` | text | – | Puts text on the clipboard (the reader copies a selection at once). | needed |
| `onReaderZone` | `(side)` | – | The floating reader is dragged to the left or right edge: show where it docks. | desktop-only |
| `readerClose` | – | – | Closes the floating reader. | desktop-only |
| `onReaderState` | `(state)` | – | The floating reader gets what to show. | desktop-only |
| `onReaderDocked` | `(state)` | – | The main window shows the docked reader. | desktop-only |
| `onReaderUndocked` | `()` | – | The docked reader left the main window. | desktop-only |
| `studyStart` | `{ topic, prompt, rel }` | state | Starts a study session: bar on top, clipboard collected, Ctrl+Shift+1/2/3. | desktop-only |
| `studyState` | – | state or `null` | The running session. | desktop-only |
| `studyCapture` | kind: region or page | – | Captures from the screen. | desktop-only |
| `studyToggle` | optional `{ topic, prompt, rel }` | state | Starts, pauses or resumes a study session. Starting requires a notebook path. | desktop-only |
| `studyNote` | text | – | Adds an own note. | desktop-only |
| `studyRemove` | id | – | Removes an item. | desktop-only |
| `studyFinish` | `cancel` | state | Ends the session; the main window gets `study:done`. | desktop-only |
| `studyImage` | hash | PNG bytes | A captured picture. | desktop-only |
| `studyBarHeight` | px | – | Resizes the session bar. | desktop-only |
| `snipDone` | rect or `null` | – | The region drawn on the screenshot. | desktop-only |
| `onStudyState` | `(state)` | – | The bar gets the session. | desktop-only |
| `onStudyPaused` | `(state with fresh items)` | – | The session was paused; the new items go into the chat. | desktop-only |
| `onStudyHotkey` | `(running, key)` | – | The global study shortcut was pressed while the main window was focused or when no session was running. `key` is null when the window is unfocused. | desktop-only |
| `onStudyError` | `(message)` | – | A capture failed. | desktop-only |
| `onStudyDone` | `(state)` | – | The session came back to the main window. | desktop-only |
| `onSnipRect` | `(rect)` | – | The rectangle of a Ctrl + drag region while drawing. | desktop-only |
| `onSnipImage` | `(dataUrl)` | – | The screenshot to draw a region on. | desktop-only |
| `chatList` | – | `[{ id, title, notebook, updated, sessionId }]` | All saved chats, newest first (userData/chats.json, up to 300). | needed |
| `chatGet` | `id` | chat or `null` | One saved chat with its messages. | needed |
| `chatSave` | `chat` | – | Saves a chat (`id`, `title`, `notebook`, `sessionId`, `messages`). | needed |
| `chatDelete` | `id` | – | Deletes a saved chat. | needed |
| `chatStop` | `id` | nothing | Stops a running chat turn. | desktop-only |
| `onChatEvent` | `fn(id, { kind: 'session' \| 'text' \| 'tool' \| 'done', … })` | nothing | Events of a chat turn. | desktop-only |
| `mcpSetEnabled` | `on` | `true` when the pipe for Claude is open | Opens or closes the local connection for Claude (MCP), see `src/main/mcp-server.js`. | desktop-only |
| `mcpInstallClaude` | – | `{ file, files }` | Adds StudyNotes to Claude Desktop's MCP servers in every config copy (normal and Microsoft Store build), keeps a `.bak`. | desktop-only |
| `mcpTest` | – | `{ files, pipe, bridge, tools, error }` | Checks the connection like Claude Desktop: config entries, and the bridge answering. | desktop-only |
| `onMcpCall` | `fn({ id, name, args })` | nothing | Called for each tool call from Claude; answer with `mcpResult`. | desktop-only |
| `mcpResult` | `id`, `{ ok, result \| error }` | nothing | The answer to one tool call. | desktop-only |
