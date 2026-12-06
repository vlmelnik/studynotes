// Shared image-only PDF fixture for the manual OCR regression and the guide.
const fs = require('node:fs');
const { PDFDocument } = require('pdf-lib');

const GERMAN = ['Der Mieter zahlt die Kaution für die Wohnung', 'in drei gleichen Raten bis zum Monatsende.'];

/** Writes a one-page PDF that is only a picture of the given lines (no text layer). */
async function writeScannedPdf(ed, file, lines = GERMAN) {
  const png = await ed(async (lines) => {
    const cv = document.createElement('canvas'); cv.width = 1240; cv.height = 1754;
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
    await document.fonts.load('400 40px "SN Serif"');
    g.fillStyle = '#111'; g.font = '400 40px "SN Serif"';
    lines.forEach((line, i) => g.fillText(line, 120, 300 + i * 70));
    const b = await new Promise((r) => cv.toBlob(r, 'image/png'));
    return [...new Uint8Array(await b.arrayBuffer())];
  }, lines);
  const doc = await PDFDocument.create();
  const img = await doc.embedPng(Buffer.from(png));
  doc.addPage([595, 842]).drawImage(img, { x: 0, y: 0, width: 595, height: 842 });
  fs.writeFileSync(file, await doc.save());
}

module.exports = { writeScannedPdf };
