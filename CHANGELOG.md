# Changelog

## Unreleased

- Settings → General → Animations: like Windows, on or off, for the effects of the Pro page, the guide and handwriting that becomes text. Windows can switch off animations for all apps; "On" shows these anyway.

- Settings window: bigger – it uses the screen, with a margin around it.

- Keyboard shortcuts: a new page with a search field and commands grouped into sections, each with its keys on the right. Click the keys and press the new combination; Esc cancels. If the combination is taken, you see which command has it. A changed shortcut gets a small button that restores the default.

- StudyNotes Pro is now a page of the Settings window instead of a screen of its own, with a table that compares Free and Pro. It follows the light and the dark theme, and the unlock animation can be played again there.

- Guide: every topic about a feature now has a clip or a picture that shows where to find it, with a loading animation while it downloads.

- Notes style (Settings → AI assistant and the chat settings): preset cards that show their colours, a tidier font and size list, paper previews and compact colour fields.

- Chat: choose the assistant, model and reasoning effort right under the message box (for example "Sonnet 5.5 High"). Claude Code and Codex installed on the computer are found by themselves: the AI button appears and the assistant starts with one click, after a short note about what is sent where – no trip to Settings. The list shows only the models and levels your installed program reports, and your choice is remembered. An AI button you had switched off stays off.

- Settings → Add-ons: an add-on's page no longer stays without its state line when it is opened before the state is known.

- Lists with levels and numbers: a numbered-list button next to the bullet button, Tab and Shift+Tab move list items one level deeper or higher (five levels: • ◦ ▪, 1. a. i.), and numbers count again when you add, delete or move an item. Typing "1. " and some text, then Enter, starts a numbered list. Enter on an empty item moves it one level up, and on the first level ends the list. Wrapped lines of an item start after its marker, in the editor and in the PDF export. Ctrl+Z undoes a level or number change in one step together with the text. Older versions show the items without their indent and keep all text.

- Bullets: Enter on a bulleted line of an older box without formatting continues the list again after a plain line was split with Enter.

- Dictation (Pro): with the AI assistant set up with Claude Code, each dictated phrase in a text box is corrected a moment after it appears – misheard words, punctuation and capitals, using the nearby text of the page; nothing is added or translated. You can keep typing; Ctrl+Z brings the spoken words back. The phrase and the nearby page text are sent to Claude; Settings → Add-ons → Speech to text turns it off.

- Text bar: the size arrows keep working when the text grows (the bar used to slide away from the pointer after the first click).

- Bullets work like in a word processor: Enter in a bulleted paragraph starts the next one with a bullet, Enter on an empty bullet ends the list, and Backspace right after a bullet removes it. The list button puts one bullet per paragraph (not per line break) and, with words selected, only on the selected paragraphs.

- Text boxes and table cells without formatting: an empty line typed with Enter is stored as one empty line (it used to count twice in the saved text).

- PDF export: formulas are typeset in the PDF as on screen (no LaTeX source in the page), and selecting or copying a formula in the PDF gives its LaTeX; PDF search finds it too.

- Dictation, text while speaking: the lighter words follow the caret and formatting changes, the caret stays visible, they step aside while an input method is composing, they also show in the AI chat message box (never sent), and a new text box that is dropped when you click away before the first phrase is put back instead of losing the text.

- Dictation: text appears in the text box while you are still speaking, in a lighter colour, and is replaced by the final words at each pause. On a computer too slow for this it arrives phrase by phrase as before; "Show text while speaking" turns it off. Undo takes back one phrase at a time.

- Dictation: with the automatic language, each phrase now arrives faster (about a third less time with the Base and Small models) with the same text, and the notebook's headings, bold words and table headings help to spell names and course terms.

- Dictation: quiet speech is no longer thrown away, a phrase ends at a pause of about 1.2 s (so sentences stay whole), and the language is found automatically among Russian, German and English (or pick one in the microphone settings) instead of defaulting to English.

- Web build: Google Drive sync with the same Drive folders as the desktop, when the build has a Google web client id (see docs/web-sync.md). Sign-in uses Google Identity Services; tokens stay in memory.

- Beta and release candidate builds can update to newer test or stable releases. Stable builds only receive stable updates.

- Text boxes have H1–H3 paragraph styles. The Contents sidebar lists those headings and each imported PDF outline, lets you add another PDF, and inserts a linked contents page you can update after edits or reordering.

**Reference reader and study sessions**
- Chat with ChatGPT: Codex installed with npm (codex.cmd) starts again – its arguments were cut by the Windows shell.
- StudyNotes Pro (groundwork): Settings → General has a field for a Pro key; keys are checked on this PC, without the internet. The AI assistant (chat, "Claude writes the notes", the Claude app connection) is part of Pro in release builds; test builds always have everything.
- Text bar: a compact size stepper (− 14 +; right-click the number for the common sizes). Menus from the floating bars are dark like them and open below the bar. The font list has groups, a search field and a tick on the current font. Your own fonts: "+ Add a font…" (.ttf / .otf) – they are kept in the library and embedded in the PDF export.
- Keyboard shortcuts: Ctrl+Space toggles live handwriting to text. Reassign or reset the study session, PDF window, AI assistant, handwriting, and tool keys in Settings → General. StudyNotes-specific shortcuts have a badge, and used combinations are refused.
- Speech to text: choose between five local Whisper models – Base (~80 MB), Small (~250 MB), Medium (~990 MB), Large v3 Turbo (~1.1 GB, strongest multilingual for Russian, German, English and more) and Distil Small (~175 MB, fast, English only) – with download sizes shown in Settings and one-click removal of downloaded models to free space.
- Handwriting becomes text: a scribble, a zigzag or a box stays ink (it used to come back as loose letters like "a . ly d e"); at the start of a page look-alike capitals (КТО / KTO) follow the app language. The text caret is light on dark paper. Chat settings show the models of the engine in use (Gemini: the models of your plan).
- Formulas: while a text box is edited, one click into a formula puts the caret right there – delete, type, change a subscript; the formula keeps its form (Enter keeps the change, Esc drops it, one Ctrl+Z undoes it). A double-click still opens the LaTeX source.
- Chat: Gemini as a third engine, through your own Antigravity CLI and Google plan. Commands and changes to files are refused; reading files and web search cannot be switched off in Antigravity (Settings says so).
- Turning an object: just a curved double arrow round the corner (no circle), bigger, shown when the pointer is over the spot.
- Drawing tools (pen, highlighter, laser): stroke width responds gently to drawing speed (slower is slightly thicker, faster is thinner), simulating pressure from smoothed speed without a pressure pen and blending gently with real pen pressure.
- New page button at the bottom of a notebook: centred the + icon vertically inside its circle.
- Study session review: centred the × remove button inside its circle on collected items.
- Rotate handle: curved double-headed arrow icon and matching cursor just outside the bottom-right corner of a selection.
- Updates: once a day StudyNotes looks for a newer release on GitHub; if there is one, an "Update to …" button appears next to the Library title. A click downloads the installer and starts it.
- Handwriting becomes text: German or Russian is told apart by itself (no language setting any more); the ink shrinks into the line and the words appear from left to right, as if typed.
- Study session: a right click on a picture (any app, e.g. a picture in the browser) collects it – no menu; anywhere else the right click works as usual. Copied text keeps being collected after a clipboard read that hangs or finds the clipboard busy; if the gesture helper stops, the clipboard is watched instead. What the helper reports goes to study/hook.log.
- Reference reader (⋯ menu → Reader): a PDF in a small window that stays on top of everything – scroll, zoom, select and copy text – or next to the notes in the main window. "Dock" glides the window into the main window, "Undock" glides it back out; drag the divider, swap the sides.
- Study session, round 3: Ctrl+E works in every app – starts at once (no dialog), pauses (what was collected waits in the notebook's chat) and goes on with the same session; only Finish opens the review. The bar is small and half see-through: time, count, a mic for spoken notes, Finish. Ctrl + drag: a region (the screen darkens at once now), Alt + click: a window, Alt+S: the whole screen. Copy image in the browser is read in more forms; formats that still are not are written to a log.
- Chat: "Chat with" Claude Code or ChatGPT (Codex) – Codex uses your ChatGPT plan (also Free and Plus).
- Handwriting becomes text: read by Google from the strokes themselves – much faster and better than before, the words before go along as context; while the pen hovers it waits, so a word with a pause stays one word; the words come out of a blur as if typed. The Windows recognizer stays as a choice.
- Tables on dark paper are dark; bars that do not fit (table, pen colours on a half screen) put the rest behind "⋯"; text boxes turn from just outside the bottom-right corner; Ctrl+X takes the text bar along; Ctrl+C copies selected PDF text; the bars fade out while a box is moved; SVG code (e.g. from ChatGPT) pastes as a picture; messages at the bottom no longer block writing under them.
- Settings: "Built in" (always on: searchable scans, handwriting to text, formulas on paste) and "Add-ons" (what can be switched on or downloaded).
- Insert → PDF window… (Ctrl+D): any PDF, only to read – it is not added to the library. Duplicate is now Ctrl+Shift+D.
- Reader: selecting text copies it at once (Ctrl+C works too). Drag the window by its header to the left or right edge of the main window – a blue strip shows – and it pours in on that side; drag the docked header out to get the window back. Resizing the window no longer makes it grow by itself. Dialogs of StudyNotes are no longer hidden behind it.
- Order by time: a picture added after ink or text covers it; ink written later goes over the picture.
- Study session (Ctrl+E, or ⋯ menu → Study session…): it asks once and files into the open notebook; wishes can be dictated. Selected text is collected without Ctrl+C, Ctrl + drag takes a region (the screen darkens), "Copy image" in the browser collects the picture – also while you use ChatGPT or Claude. Claude turns text in screenshots into text and puts figures in with a caption (background removed). The start error "clip.readImage is not a function" is fixed.
- Study session details: StudyNotes steps aside and a small bar stays on top of every app. Everything you copy with Ctrl+C (text or pictures) is collected, plus regions (Ctrl+Shift+1), windows (Ctrl+Shift+2), the whole screen (Ctrl+Shift+3) and your own notes. Finish: check what was collected, then Claude writes nicely laid-out notes from it (pictures included) – or StudyNotes lays it out without AI.

**Dictation, stickers, handwriting**
- Handwriting becomes text, live (⋯ menu or Ctrl+Space, off by default): write anywhere and as big as you like; after a short pause the words move into the text line on the ruled paper, in the notes style. One Ctrl+Z brings the ink back.
- A microphone in the toolbar and in the AI chat: talk, and the text appears phrase by phrase (Whisper on this computer, with punctuation). The first click asks for the language and the model.
- Telegram stickers: a sticker button on the bar opens a panel like Telegram's – recently used stickers, every pack, and a strip of pack icons to jump between them (the wheel scrolls it sideways); "+" adds a pack by its link, right-click removes one. Packs are kept on this computer.
- What you insert last (sticker, picture, text) lies on top of what was there.
- Claude never writes notes on a title page (cover).
- Handwriting to text with the Windows recognizer works again (the recognised words were lost on the way); if nothing is recognised, the message says why.
- Settings is at the bottom of the ⋯ menu. Formulas and formatting on paste and Searchable scans are built in; Dark pages is in the ⋯ menu only.
- The AI panel header fits at any width.

**Settings, add-ons and dark pages**
- Settings in sections on the left (General, Pen & input, Library & backups, Google Drive, AI assistant, Add-ons, About).
- Add-ons as tiles with an icon and one line; a click opens the add-on's page with its settings.
- AI assistant settings in one place with three ways to connect: the Claude app with your subscription, an API key, or a local model. "Test connection" shows whether Claude Desktop can reach StudyNotes; the Microsoft Store build of Claude Desktop is supported.
- The AI panel opens on the right next to the page, like search.
- "Dark pages" is one switch in the More menu, like Dark mode.

**Chat with Claude in StudyNotes**
- Recordings in the chat (lectures, voice notes): the new add-on "Speech to text" turns them into text on this computer with Whisper (model downloaded once, about 80 or 250 MB; offline after that), and Claude works with the transcript.
- Attach pictures, PDFs and text files to a chat message (paper clip, drag and drop, Ctrl+V). Claude sees them and can put an attached picture into your notes.
- Chat history: all chats are saved on this computer; open an old one to continue it, or delete it.
- Chat settings: model, your own standing instructions for Claude, and a notes style for this notebook only. Answers show bold text and lists.
- Claude writes notes the way a person would: you get headings, paragraphs, lists, formulas and a framed "remember" box on the ruled lines, inside the margins, below what is already on the page, and onto a new page when one is full – never over a PDF page (new tool write_notes).
- A notes style (Settings → AI assistant → Notes style): font, size and colours for white and dark paper; dark paper gets light text by default. Three ready styles: Classic, Pastel markers (handwriting, a pastel marker behind headings, pink subheadings, red warnings) and Night pastel (white text, lavender formulas, yellow side notes).
- Claude can also write definitions (term: explanation), warnings in red and side notes / page references in their own colour.
- Claude sees handwriting and pictures it cannot read and can clear pages when you want old notes replaced – StudyNotes asks first, Ctrl+Z brings them back (clear_page).
- Settings → AI assistant → Claude Code: the AI panel (Ctrl+J) becomes a chat with your own Claude Code and Claude plan, like the Claude plugins for Obsidian. Claude reads and changes the notebook only through the StudyNotes tools (no files, no commands); every change is undone with Ctrl+Z. The conversation continues until "New chat".

**AI assistant (1.9)**
- A new AI button (Ctrl+J) in the notebook: ask about the selection, the page or the whole notebook; one click for a summary, an explanation, a glossary, exam questions or underlining key terms.
- Works with your own API key (Anthropic, OpenAI, Google Gemini) or a model on your computer (Ollama, LM Studio). Keys are stored encrypted. You see what is sent before it goes, and there is a monthly request limit.
- The AI never changes your notes directly: it proposes changes, you see them line by line and choose; Apply is one undo step.
- Claude (MCP) can apply such a plan too (apply_edit_plan) and sees the ids of text boxes.
- For developers: extension API version 2 with `host.ai` and `host.notebook` (docs/EXTENSIONS.md).

**Claude (MCP)**
- The Claude app can read your notebooks and, when you ask it to, add text, pages and bookmarks, with your own Claude plan (Settings → Add-ons → Claude (MCP) → Connect Claude Desktop). Changes show up in the open notebook and can be undone with Ctrl+Z. Off by default.

**Extensions**
- Optional features can now come as extensions (Settings → Add-ons): each one is switched on and off on its own, and a broken one switches itself off instead of stopping the app. Notes stay readable when an extension is off. For developers: docs/EXTENSIONS.md.

## 1.8.0

**Faster and steadier**
- Fix: every closed notebook stayed in memory with all its pages and pictures until the app was restarted. After opening and closing notebooks for a while, scrolling, zooming and drawing became slow. Closed notebooks are now freed.
- Text recognition uses as many readers side by side as the computer carries (cores and free memory; eight at most) instead of three.

**Copy, selection, narrow windows**
- Copy (Ctrl+C, Ctrl+X, the Copy button) now puts a picture of the selection on the clipboard, so it can be pasted into Word, Paint or a chat; a single picture is copied as itself. Copied text comes along as text. Pasting inside StudyNotes still gives back editable objects.
- Ctrl+C and the Copy button copy the selection and then let it go.
- Dragging a selection (text, picture, strokes) to the top or bottom edge of the window scrolls the document, so it can be carried to another page.
- In a narrow window (for example half the screen) the toolbar buttons no longer run over each other: the ones that do not fit move into "More"; the notebook title shortens.

**Make text editable**
- The blocks of a page (paragraph, table cell, heading, column) are found in the picture first, then every block is read on its own, several at a time. Table cells stay whole and are never joined across a border; a justified paragraph gets the same letter size as the rest; lines of one block keep one typeface. (Photos with shadows are read as before.)
- The short last line of a paragraph is no longer lost; headings a little larger than the text are judged bold by the same measure.
- Blocks follow the page: a table cell of several lines is one box, the next row another one; a question and its answer side by side are no longer read as one line; a number in front of an indented note stays apart from the note.
- Bold: a few bold words inside a regular line stay bold words (the line is not made bold as a whole); a heading above the text is its own box.
- Short printed labels (two lines in a frame) are no longer taken for handwriting; a label outside the frame is not pulled into the text.
- Text of one size gets one size (before, every line was measured on its own and came out a little different).
- A German or English page no longer gets single "words" in Cyrillic letters ("zur" read as "гиг"); a word read with confidence is not replaced by a similar dictionary word ("Folie" stayed "Folic").

## 1.7.0

**Fixes (re-release, 15 Nov 2026, second)**
- A text that is bold throughout is now recognised as bold (before, only bold lines next to regular ones were).
- The same text gets the same typeface every time: when no typeface clearly fits best, the everyday one of its kind (Arial-, Calibri- or Times-like) is used instead of one of several look-alikes.
- Tall pages are read by up to three recognition workers at once (faster; uses more memory while reading).
- Alt + mouse wheel shows the size in one message instead of a pile of them.

**Fixes (re-release, 15 Nov 2026)**
- "Make text editable" keeps table borders, form lines and neighbouring text: only the letters are erased.
- Form labels and table cells are no longer joined into one "paragraph"; paragraphs, lists and addresses still become one box.
- Font matching is faster on long pages (about 10–15 % less time per page).

**Fixes (re-release, 14 Nov 2026)**
- Dictionary check keeps formula symbols and variables (tf, lc, "поле B равно").
- "Make text editable" replaces only the letters: figures and the PDF around the text stay the original.
- One recognition per page at a time; red / orange text gets a matching font; very large areas give a clear message.
- Underline: no longer confused with a ruled line at the edge of the selection.
- "Read better with Google": calls no longer disturb each other; the spelling check can't hold up recognition.
- Search lists a word made editable once.

**Scans and PDFs: make printed text editable**
- Lasso tool → option "Text area": draw a rectangle around printed text on a scan, photo or PDF page; or use the new page button in the toolbar (also in the page menu) for the whole page. The normal lasso stays as it was.
- Text is recognised offline (Tesseract, German first so umlauts are right, English, Russian; very large or small text is rescaled for a second pass); the language data (7 MB) comes with the app.
- Photos: uneven light, shadows and glare are evened out before reading; tilted text (crooked scan or photo) is straightened for reading and the text boxes get the same tilt; headings are read once more at their best size.
- One typeface for the whole text, matched by drawing every font of the app (regular first, then bold / italic of the best few) and comparing them with the scan; the classic office fonts win ties; Cyrillic text only gets fonts with Cyrillic letters; bold and italic only where clearly different from the other lines; size and colour from the scan.
- Light text on a dark background (dark-mode screenshots, menus, signs) is read on the negative; colours stay light.
- A German / English page is read again without Russian (and the other way round) when stray look-alike letters show up; wide gaps split a line into separate boxes (columns, prices); very short or oversized "lines" (logos, keyboard, handwriting in a photo) need a high confidence.
- Photos taken at a slant: every line gets its own tilt.

**Match the document**
- Edited text looks like the scan around it: as soft as the original (the blur is measured from the letters' edges, independent of the font). On by itself for recognised text; a new button in the text bar and the selection bar turns it on or off for any text box (typed text takes the look of the nearest scanned text). Sharp while typing. The PDF export draws it soft too (outlines, the real text stays searchable and copyable).

**Perspective, light, bold**
- Photos taken at a slant: the size change along the lines and the letters' lean are measured for the whole page (one flat sheet, robust against single odd lines), against the chosen font drawn flat; with "Match the document" the text box is shown in that perspective (CSS matrix3d) and exported so (each letter placed by the perspective). Straight while typing.
- Glare and shadow: the ink colour along each line is measured and the text is filled with it (gradient); per letter in the PDF.
- Blur per line (a part of the page out of focus is softer).
- Bold: the real strokes are compared with the font drawn at the same size and blur, relative to the other lines; headings much larger than the text need less – semibold headings come out bold.
- Dark labels next to light paper (price tags): the original picture is read too and the lines found only there are added.

**Handwriting in photos and scans**
- Handwritten pages (letters standing unevenly, size jumping, a less sure reading) become typed text in the closest of 5 handwriting fonts (Neucha, Caveat, Pangolin, Marck Script, Bad Script – all with Cyrillic), straight and sharp; lines read less surely are kept for handwriting.
- "Read better with Google" (in the message after recognising, only for handwriting or unsure readings): the line pictures go to the user's Google Drive as a temporary Google Doc with text recognition, the text replaces the boxes' text (one undo step), the doc is deleted right away.

**More fonts**
- 14 widely used fonts plus 4 handwriting fonts (SIL OFL / Apache): Cambria style (Caladea), Georgia style (Gelasio), Garamond style (EB Garamond), Open Sans, Roboto, Inter, Lato, Source Sans 3, Fira Sans, Montserrat, Noto Sans, Noto Serif, PT Sans, PT Serif – each with bold and italic, ordered by how common they are.
- The paper is painted back where the text was (with the grain of the surrounding paper), as a picture over that area; the lines become normal text boxes on top. One undo step.

**Text recognition built in; "Editable scans" is an add-on**
- The language data (German, English, Russian, 7 MB) comes with the app – no download any more (data downloaded by early 1.7 builds is removed).
- "Make text editable" (scans/photos → editable text boxes in a matching look) is the add-on "Editable scans": turned on once – asked at its first use, or Settings → Add-ons.

**Reading and highlighting (contribution #1 by Pedro Falbo, integrated)**
- PDF letters drawn as smooth vector shapes (Settings → "Round PDF letters", on by default); pages sit on whole screen pixels and are shown 1:1 (also at 125 / 150 / 200 % Windows scaling); redrawn at the exact screen size after zooming; at high zoom the visible part is rendered again at full resolution.
- Text selection keeps the columns of a page apart; the page's text is loaded in advance; I-beam cursor over PDF text.
- Highlighter: round tip option, multiply blending (black text stays black), a free marker by default (Shift = straight line; "Always straight" and "Snap to text" are options; saved settings are moved over once).
- Shift + wheel scrolls fast. The exact page, scroll position and zoom come back when switching notebooks.
- Searchable scans – standard now, like in any PDF reader: when a PDF is opened, its scanned pages (no printed text) are recognised in the background by themselves (Settings key autoOcr = false turns it off; Search → "Recognize text (OCR)" runs / stops it by hand). It recognises scanned PDF pages with the text recognition add-on (German, English, Russian; the contribution used a second, bundled engine for Portuguese/English – adapted) and keeps the text as an invisible layer (ocr.json): search, search highlights, text selection and the highlighter work on the scan; the page itself is not changed (unlike "Make text editable").

**Handwriting → text**
- Select handwriting → "Copy as text" or "To text" (a text box in the ink colour). Uses the handwriting recognizer built into Windows (offline); Settings → Add-ons shows which languages Windows can read.
- Settings → "Export handwriting as text": the exported PDF contains the recognised handwriting as invisible, searchable and copyable text.

**Eyedropper**
- Eyedropper button next to the colours (tool options, selection bar, "More colours"): click anywhere on the page to take that colour. Shortcut: I, then click; or hold Alt and click. On ink it takes the ink's exact colour. No separate tool.

**Recognition: paragraphs, underline, logos**
- Lines that belong together become one text box: a paragraph with its line breaks and the scan's line spacing, a centred or right-aligned title of several lines. Same font, size and colour, evenly spaced and aligned; lines in perspective, tilted or handwritten stay one box per line.
- Underlined words and lines are recognised (a thin line of ink under the letters, not descenders); the scan's underline is cleaned away.
- Logos stay as they are: text next to a solid sign (a logo's mark) is not turned into a text box.
- "Combine": select several text boxes → one box (side by side → one line, one under the other → lines; bold, size, font and colour kept per part). Also in the text toolbar.
- "Read better with Google": Google's export starts with a separator line "________________" – it was taken as the text. Now the separator is ignored and of several lines the one most like ours is used.

**Recognition: dictionary check, bold words**
- Recognised text is checked against dictionaries (offline: Russian and English Hunspell, a German word list): a Russian word read with Latin look-alike letters ("Tak" → "Так"), mixed-up similar letters and a lost space after a short preposition ("сконтакторами" → "с контакторами") are corrected; when two real words fit equally well, nothing is changed; terms and acronyms stay.
- Single bold words inside a regular line become bold on their own (compared with the line's other words).

**Settings: Add-ons tab**
- Settings have two tabs, General and Add-ons. Each add-on has a real switch and its own settings: Searchable scans (on by default), Editable scans, Handwriting to text (always on; read with Windows offline or Google online with the user's Google account).
- Long texts in Settings wrap instead of running off the side; the window is wider.

**Fixes**
- PDF text selection works by whole lines, like a text editor: a drag down selects the full lines in between (not pairs of words on the left); ending next to a line's end, left of its start or between two lines no longer jumps; PDFs that write every word separately join into lines first; table rows are selected across (cells separated by a tab when copied), real two-column articles still column by column.
- Dragging on highlighted PDF text selects the text instead of a strange box with handles; a click without moving still selects the highlight.
- Double-click on a text box edits it with the lasso too (right after "Text area"); then a click into the text puts the cursor there (it used to end editing).
- Lasso: a text box can be dragged by its frame; a selected box moves when grabbed at its edge, its blue handles change its width.
- "Text area" button: the icon no longer overlaps its label.
- Windows handwriting recognizer: the "Unable to find type [Windows.Foundation.Point]" error on some PCs is fixed; if Windows still can't read handwriting, Google can be chosen.
- Library → notebook (and switching tabs) keeps the page and zoom instead of jumping to the cover.
- Objects dragged onto the next page no longer disappear behind it: they stay in front while dragging and move to that page (on top of what is there), one undo step.

## 1.6.1

**Ink**
- New line engine: a line is built from round pieces along the pen's path, so letters stay exactly as written (no wobble while writing, no change when the pen lifts), sharp turns and small curls stay clean (no triangles or spikes), and lines no longer end in a thin tail with a dot.
- Pen input filter no longer depends on the tablet's timing (uneven timing used to bend lines); pressure feels more even, light touches give a usable line.
- Pencil: fine, soft graphite grain (also while drawing).
- Pen eraser / "Erase" side button: also works when the driver reports no pressure for the eraser or sends it as a new pointer.

**Keys & tablet**
- Ctrl+Z / Ctrl+Y also for keys sent by tablet drivers with a Russian layout.
- Settings → Graphics tablet: learn which key a tablet button sends for Undo / Redo (for drivers whose Ctrl+Z arrives as something else).
- Settings → Graphics tablet → Pen check: shows what the pen sends and copies a report.

**Text**
- The selection frame always fits the real text height (after changing the width, pasting, other fonts).
- The side handles can be grabbed along the whole side of the box.
- Mouse wheel over a size field changes the size.
- Settings → "Scribbling also erases text" (off by default).

**Notebooks**
- A notebook in a background tab now keeps its page and zoom when the app closes.

## 1.6

**Ink**
- The line no longer shakes or deforms while you write: pen input is filtered (one-euro filter) and drawn with the same settings as the finished line. Small loops and dots come out right (a tap with the brush now leaves a dot).
- Settings → **Smooth my handwriting**: evens out tremor and curves, keeps your own letters.
- **Scribble to erase**: scribble back and forth over handwriting to erase it (on/off in Settings).
- Pen side button: works with pens without pressure and with drivers that send it as a right click.

**PDF**
- Select printed PDF text with the select tool → Copy, Highlight, Underline. The highlighter snaps to text lines (option "Snap to text").
- Form fields of every PDF can be clicked and typed into directly.

**Text**
- Paragraphs are kept when a word gets another colour or size; the style goes exactly to the selected characters.
- Double-click selects the word under the pointer.
- Pasting works with every tool (also after editing a text box); pasted text lies on top, pictures on top of the other pictures (below the ink).
- Long text boxes get their real height (frame and handles cover all the text).
- **Format painter** in the text bar.

**Pages & dialogs**
- Toolbar button: delete the current page (Ctrl+Z restores).
- Fixed: Cancel buttons (e.g. "Clear page") did nothing.
- Shortcuts (Ctrl+Z, Ctrl+Y, Ctrl+C …) work with every keyboard layout: German QWERTZ uses the key labelled Z, Russian the key in the Z place.

## 1.5

**Russian interface** – Settings → Language → Русский. Switches at once, no restart.

**Fill & sign** – button in the library: open a PDF form, type into its fields, tick boxes, add your signature (drawn or from a picture, saved for next time), a date or a ✓, then **Save PDF**. The values are written into the form fields of the file.

**Calmer ink and a better eraser**
- The tip of the line no longer wiggles while you write; nothing jumps when you lift the pen.
- While erasing, the rest of the line stays exactly as it was.
- Partial eraser option **Exact circle**: removes exactly the circle of the eraser.
- Eraser option **Text & pictures too**: also removes text boxes and pictures it touches (undoable).

**Pen and sizes**
- Hold the **side button of the pen** to erase – let go and you write again (also in the middle of a line).
- **Alt + mouse wheel**: resizes what is selected; with nothing selected it changes the pen / highlighter / eraser / text size.
- Pen, highlighter and eraser have the same size field as text (type a number, ▾ list, ▲▼) with higher maximums (pen 60 pt, highlighter 120 pt, eraser 300 px).

**About & licences** – Settings → About StudyNotes shows the licences of everything bundled.

## 1.4

**Start faster**
- **New notebook:** pick a **cover** (Simple / Solid) and a **paper** (Essentials, Writing papers, Planner), paper colour (cream, white, dark), size and portrait/landscape – like GoodNotes.
- Pages are **cream (#FAF6E8)** on screen and **white** in exported PDFs.
- **Add page → More templates…** opens the same picker. The add-page menu always fits in the window.
- Keep scrolling (or pull with the hand) past the last page for **half a second** to add a page.

**Open any PDF with StudyNotes**
- Right-click a PDF → **Open with → StudyNotes** (or double-click if you make StudyNotes the default).
- Your notes are written **into that PDF file** – every PDF reader shows them – shortly after you write, on **Ctrl+S**, when you close the tab and when you close the app.
- Open it again in StudyNotes and everything is still editable. These files are not added to your library and not synced.
- If the PDF is open in another program (e.g. Acrobat), saving waits until you close it there.

**Editing**
- **Group** strokes, text and pictures (Ctrl+G, Ctrl+Shift+G to ungroup). **Rotate** text, shapes and groups with the round handle.
- Text: size list with common sizes + ▲▼; the frame disappears when you stop typing. Tables: click a cell and type.
- Pens: **custom sizes** (… button). Shapes (draw & hold) keep the pen look and width. The brush paints one smooth stroke. The eraser can erase part of a shape.
- Endless board: **back to centre** button. Shortcuts work with the Russian keyboard layout.
- A **What's new** window shows once after an update (also in Settings).

**Sync**
- **Sign in with Google** in one click – nothing to set up.
- Just opening, scrolling and closing a notebook changes nothing, so nothing is uploaded or re-exported.

## 1.3

**Your notes are safe**
- Saved at most ~2 seconds after every change, and written so that a power cut can't leave a half-written file.
- **Backups:** every hour, notebooks that changed are copied to the folder next to your library (`Documents\StudyNotes Backups`). Kept: every hour of today, one per day for 7 days.
- **Restore:** right-click a notebook → **Restore from backup…**. It is added as a copy; nothing is overwritten.
- **After a crash or power cut** StudyNotes checks every notebook at the next start, repairs damaged files from the backups and tells you.

**Google Drive sync**
- Every 15 minutes, with the cloud button, with **Ctrl+S**, and **when you close the app** (a window shows the progress; "Close without syncing" skips it).
- Open notebooks are saved and uploaded too. Changes from your other PC arrive when you close the notebook.
- In Drive, "StudyNotes Library" now has three folders:
  - **PDF** – every notebook as a PDF, to look at on your phone or any PC
  - **Backups** – one `.studynotes` file per notebook and day (7 days); import it with Settings → Import notes
  - **Sync data (do not edit)** – the working files of the sync
- Status ("Synced 10:59") next to the cloud button in the library.

**Text boxes (like GoodNotes)**
- A new box starts thin and grows while you type. Frame and small blue handles only while you edit or select it.
- Tap elsewhere: editing ends and the frame disappears; tap again for a new box.
- **Text box style** in the text bar: presets (colours, rounded) or Custom (any fill, border, corners).

**Shapes:** corners join cleanly; **Fill** for shapes (shape options, or select a shape → Fill).

**Pictures** (select one with the select tool)
- Rotate: ↺ / ↻ buttons, or drag the round handle under the picture (snaps to 0°/90°/180°/270°, Shift = 15° steps).
- Transparency slider.
- **Remove background** – works offline, takes a few seconds. Ctrl+Z brings the original back. (Needs the Microsoft Visual C++ runtime, which almost every Windows PC has; if it's missing, the message tells you.)
- Transparent parts of a picture don't block your writing: clicks go through to what is behind.

**Pages**
- **Add page** (toolbar) adds a page in the same style after the current one. The small arrow next to it: choose a style, before or after.
- At the end of the notebook: **+** button, or just keep scrolling down for 2 seconds (a ring fills up).
- Page menu (right-click a thumbnail, or ⋯ → This page): **Rotate**, **Bookmark**, **Duplicate**, add page before.
- Bookmarked pages have a red ribbon; the sidebar's **Bookmarks** filter shows only them.

**Laser pointer:** red only, one smooth glowing line.

**Renaming** a notebook from the library works again (also while it is open).

## 1.2

**Look**
- Blue toolbar with the tools in the middle. Each tool's options (pen types, sizes, colours) float in a dark strip below it.
- The zoom % appears bottom-right while you zoom, then disappears.
- **Dark mode:** moon button in the library, or Settings → Appearance (Light / Dark / System). Only the interface goes dark; pages stay white.

**Text**
- GoodNotes-style text box: thin frame and blue side handles to change the width. A dark text bar appears under the box.
- Text bar: colour, size, font, **B** *I* U, alignment, bullet list, box style (none / border / filled), cut, duplicate, delete, more.
- **Select some words** → the change applies only to them. **No words selected** (or the box selected with the select tool) → it applies to the whole box.
- Any size: type a number (e.g. 37) into the size field and press Enter, or pick one from the list.

**Objects**
- **Bring to front / Send to back** now works for pictures, tables and text boxes, also over your handwriting.

**Laser pointer** (key **K**)
- Glowing dot plus a fading trail, for presenting. Nothing is saved.
- Options: colour, dot or trail.

**Google Drive sync** (built in)
- Settings → Google Drive sync → **Sign in with Google**.
- Syncs your whole library both ways (since 1.3: every 15 minutes, Ctrl+S, cloud button, when closing).
- StudyNotes can only see the files it created in your Drive, nothing else.
- A notebook that is open is synced after you close it.
- Edited on two PCs before syncing? Both versions are kept ("conflict" copy), nothing is lost.
- **One-time setup (about 15 min):** Google requires your own free "client ID":
  1. Open console.cloud.google.com and create a project ("StudyNotes").
  2. APIs & Services → Library → **Google Drive API** → Enable.
  3. OAuth consent screen → External → app name + your e-mail → add yourself as a **Test user**.
  4. Credentials → Create credentials → OAuth client ID → type **Desktop app**.
  5. Paste the Client ID and Client secret into Settings → Google Drive sync → Sign in.
  6. Recommended: OAuth consent screen → **Publish app**. Otherwise Google signs you out every 7 days.
- The steps are also in the app: Settings → "How to get a client ID".

## 1.1

- **Paste anything (Ctrl+V):**
  - Pictures and screenshots, text, and tables from Excel / Word / web pages (they become editable tables)
  - Pictures and PDFs copied in Explorer
  - After pasting, the pasted object is selected so you can move it right away
- **Select tool** (arrow, left of the pen, key **V**):
  - Click any object to select it, drag to move, corners to resize
  - Change colour, font, size; double-click text or a table cell to edit
- **Insert a PDF into a notebook:** all pages or a range like `2-5, 9`, at the start, the end or after the current page
- **Pictures and tables:** Insert menu, or drag image files into the window
- **Text:** six fonts, **bold**, *italic*, underline, per word or per box
- **Pens:** ballpoint, fountain, pencil, marker, brush, neon; bigger palette, neon colours, custom colours
- **Favourite and recent pens:** click ☆ to save the current pen; recent pens appear automatically
- **Shapes:**
  - line, arrow, double arrow, rectangle, rounded rectangle, ellipse, triangles, diamond, pentagon, hexagon, star, parallelogram, speech bubble, cross, cylinder, coordinate axes
  - Draw & hold now also recognises rounded rectangles and draws smoother shapes
- **Page templates:** college ruled, 5/10 mm grid, engineering, Cornell notes, music staff, isometric, to-do, hexagon and more
- **Endless board:** New → Endless board. A whiteboard that grows in every direction; export crops to your content
- **Send:** page or notebook as PDF by e-mail (Outlook / Thunderbird) or Telegram (Telegram opens, the PDF is on the clipboard – press Ctrl+V in the chat)
- **Backup:** Settings → export/import settings, back up all notes into one `.studynotes` file, import it again (goes into a new folder, nothing is overwritten). Files from older versions always open in newer ones
- **Smoother zoom:** animated, anchored at the mouse

