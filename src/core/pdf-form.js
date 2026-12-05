'use strict';
const { PDFDocument, PDFTextField, PDFCheckBox, PDFDropdown, PDFRadioGroup } = require('pdf-lib');

/**
 * The PDF with the typed values written into its fields and flattened
 * (so every PDF reader shows them). `values`: { fieldName: string | boolean }.
 * `fontBytes`: a TTF used for the values (covers Cyrillic etc.).
 */
async function fillForm(bytes, values, fontBytes, fontkit) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  await fillFormInPlace(doc, values, fontBytes, fontkit);
  return doc.save();
}

async function fillFormInPlace(doc, values, fontBytes, fontkit) {
  doc.registerFontkit(fontkit);
  const form = doc.getForm();
  const font = fontBytes ? await doc.embedFont(fontBytes, { subset: false }) : undefined;
  for (const [name, v] of Object.entries(values || {})) {
    let f;
    try { f = form.getField(name); } catch { continue; }
    try {
      if (f instanceof PDFTextField) f.setText(String(v ?? ''));
      else if (f instanceof PDFCheckBox) { if (v) f.check(); else f.uncheck(); }
      else if (f instanceof PDFDropdown) { if (v) f.select(String(v)); else f.clear(); }
      else if (f instanceof PDFRadioGroup) { if (v) f.select(String(v)); else f.clear(); }
    } catch { /* value not allowed for this field */ }
  }
  if (font) form.updateFieldAppearances(font);
  try {
    form.flatten();
  } catch {
    // a broken widget (no page) stops flattening: the fields keep their
    // filled-in appearance instead, which every PDF reader shows as well
  }
}

module.exports = { fillForm, fillFormInPlace };
