# Notebook parity

Web means the standard browser build. Android runs the same renderer in a Capacitor WebView. **Shared** means the code is available there but the device smoke test does not repeat the browser assertions. Pro features can be exercised with the test build. The shipped mobile build cannot activate a desktop licence.

| Feature | Desktop | Web | Android | Coverage | Gap or next step |
|---|---|---|---|---|---|
| Notebook storage, undo, pages, trash | Files | IndexedDB | Private files | smoke, run, v11?v161, web-smoke, android-emulator-smoke | Device test checks text and ink across restart, including background save. |
| PDF import, annotations, contents and search | Yes | Yes | Shared, import tested | run, contents, v16, v17b, android-emulator-smoke | Searchable PDF text and typed notes work independently of scan indexing. |
| PDF export and send | File, email or Telegram | Download | Share sheet | run, big-notebook-export, fonts, extensions/formula-export, Android bridge unit tests | Check the receiving app on a device. Browser sharing would need file-share support. |
| Touch, selection and layout | Yes | Yes | Shared | touch, layout-narrow, select-flicker, text-size-bullets, v19, ui-feedback | Check real stylus pressure, palm rejection and the soft keyboard on hardware. |
| Ink copy and eyedropper | Window capture | Ink PNG, page canvases | Shared | run, v17 | Mixed selections lack a full screenshot. Canvas sampling excludes DOM text and pictures. |
| Rich paste, formulas and dark pages | Yes | Yes | Shared | extensions-host, extensions/* | AI-dependent extension calls need a provider. |
| Guide, shortcuts, agreement and Pro | Yes | Subset | Shared | guide, shortcuts, agreement, pro | Native hotkeys, licence activation, checkout and restore need host integrations. |
| Editable scans and background removal | Pro | Pro workers | Shared | scan-layout, v17, web-smoke | Profile large images and memory on ARM. |
| PDF OCR search index | Manual and automatic | Off | Off | v17 L, web-smoke tests the engine | Enable editor indexing after measuring worker cost and cancellation. |
| Backups and settings transfer | Yes | No | No | v11, v13, pro | Stream archives through browser downloads and Android document pickers. Add scheduled snapshots separately. |
| Library folder selection | Yes | No | No | capabilities | Add persistent directory access and handle revoked permissions. |
| Drive sync | Yes | Optional client ID | No | v12, web-smoke with fake Drive | Supply native OAuth tokens on Android. Browser sync omits PDF and backup mirrors. |
| Reader | Docked window | No | No | reader | Provide a second document pane and independent navigation. |
| Study session | Desktop capture | No | No | study | Add consent-based screen capture and mobile session controls. |
| Stickers | Yes | No | No | stickers | Port pack download, validation and caching. |
| Handwriting to text | Native or online | No | No | live-ink, v17 E | Supply a stroke recognizer and language models. Windows Ink driver settings are platform-specific. |
| Cloud OCR | Google | No | No | v17 J | Add authorized upload, recognition and cleanup. |
| Dictation | Native engine | No | No | dictation | Add audio permissions and a supported transcription engine. |
| AI chat by API key | Yes | No | No | ai, providers | Provide secure credentials and a supported request transport. |
| CLI assistants and MCP | Local processes | No | No | claude-chat, chat-picker, mcp, write-notes | Require an authenticated companion service or mobile equivalent. |
| Fill & Sign and external PDFs | In-place edits | No | No | v14 L, v15 H, v16 H | Port form editing, signature storage and permission-aware writeback. |

See [Testing](TESTING.md) for the browser runner. The feature gates are in `src/shared/capabilities.js`, with host overrides in `web-entry.js` and `api-local.js`. An explicit SKIP reports a host dependency, never a successful check.
