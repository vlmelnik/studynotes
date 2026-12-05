// The user's own fonts on screen: registered in FONTS (shared with the export)
// and loaded with @font-face from the library's .fonts folder (sn://lib/.fonts/…).
import { addUserFonts, userFontId } from '../shared/fonts.js';
import { libUrl } from './lib-url.js';

let style = null;

export function showUserFonts(files) {
  addUserFonts(files);
  if (!style) { style = document.createElement('style'); style.id = 'user-fonts'; document.head.append(style); }
  style.textContent = (files || []).map((f) => `@font-face{font-family:"SN User ${userFontId(f)}";src:url("${libUrl('.fonts', f)}");font-display:block;}`).join('\n');
}

export async function loadUserFonts() {
  try { showUserFonts(await window.api.listFonts()); } catch { /* no library yet */ }
}

/** Asks for font files; resolves to the id of the first new one (or null). */
export async function addFonts() {
  const before = new Set(await window.api.listFonts().catch(() => []));
  const files = await window.api.addFonts();
  showUserFonts(files);
  const added = files.find((f) => !before.has(f));
  return added ? userFontId(added) : null;
}
