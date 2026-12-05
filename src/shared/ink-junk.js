// "Handwriting becomes text" (live): is this ink a drawing rather than words?
// A scribble, a zigzag or a box is still sent to the recognizer, and it always
// answers something – loose letters and dots ("a . ly d e m"). Pure: no DOM, no Node.

/** strokes: [{ p: [x, y, pressure, …], sh? }]; text: what the recognizer read. */
function notText(strokes, text) {
  const list = Array.isArray(strokes) ? strokes : [];
  // a shape made with draw-and-hold is never text
  if (list.length && list.every((st) => st && st.sh)) return true;
  const t = String(text || '').trim();
  if (!t) return true;
  // one closed loop read as one sign (a circle or a box → "o", "0", "D", "口")
  if (list.length === 1 && [...t.replace(/\s+/g, '')].length <= 1 && closedLoop(list[0])) return true;
  // loose letters and dots: most "words" are one sign or only punctuation
  const words = t.split(/\s+/);
  // (a formula is loose signs too – "U = R · I" – but has operators)
  if (words.length >= 4 && !/[=+\-−·×÷*/<>≤≥^]/.test(t)) {
    const loose = words.filter((w) => [...w].length <= 1 || !/[\p{L}\p{N}]/u.test(w)).length;
    const punct = words.some((w) => !/[\p{L}\p{N}]/u.test(w));
    if (loose / words.length >= 0.8 || (punct && loose / words.length >= 0.6)) return true;
  }
  return false;
}

// the stroke ends where it began, relative to its size
function closedLoop(st) {
  const p = (st && st.p) || [];
  if (p.length < 12) return false;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i + 1 < p.length; i += 3) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]); }
  const size = Math.hypot(x1 - x0, y1 - y0);
  return size > 0 && Math.hypot(p[0] - p[p.length - 3], p[1] - p[p.length - 2]) < size * 0.2;
}

module.exports = { notText };
