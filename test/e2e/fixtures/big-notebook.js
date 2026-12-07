'use strict';
// Synthetic A1 poster notebook fixture for big-notebook PDF export e2e tests:
// 1 A1 PDF page (1683.78 x 2383.94 pt) with a soft colour gradient background,
// 40 text boxes (Russian, English, mixed, symbols; georgia/cambria/lato/ptserif/sans;
// 24–60 pt; left/center/right; bold/italic; 1–7 lines; fx; fixed & auto-width),
// 17 generated PNG pictures of varying sizes, and 26 strokes.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { PDFDocument, rgb } = require('pdf-lib');

const PAGE_W = 1683.78;
const PAGE_H = 2383.94;
const PAGE_ID = 'pa1poster001';

// Pure-Node RGB PNG generator (solid/gradient/striped/checker patterns).
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePng(w, h, colorA, colorB, kind) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      let t = 0;
      if (kind === 0) t = x / Math.max(1, w - 1);
      else if (kind === 1) t = y / Math.max(1, h - 1);
      else if (kind === 2) t = ((Math.floor(x / 14) + Math.floor(y / 14)) % 2);
      else t = (Math.floor((x + y) / 16) % 2) ? 0.85 : 0.15;
      const border = x < 3 || y < 3 || x >= w - 3 || y >= h - 3;
      const o = row + 1 + x * 3;
      for (let c = 0; c < 3; c++) {
        const v = border ? Math.round(colorB[c] * 0.6) : Math.round(colorA[c] + (colorB[c] - colorA[c]) * t);
        raw[o + c] = Math.max(0, Math.min(255, v));
      }
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td), 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function makePosterPdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE_W, PAGE_H]);
  // Soft vertical gradient background built from 32 pastel bands (top warm cream → bottom pale sky).
  const bands = 32;
  const bh = PAGE_H / bands;
  for (let i = 0; i < bands; i++) {
    const t = i / (bands - 1);
    const r = (252 - t * 24) / 255;
    const g = (249 - t * 14) / 255;
    const b = (242 + t * 10) / 255;
    page.drawRectangle({ x: 0, y: PAGE_H - (i + 1) * bh, width: PAGE_W, height: bh + 1, color: rgb(r, g, b) });
  }
  // Outer poster frame & subtle section panel backdrops.
  page.drawRectangle({ x: 24, y: 24, width: PAGE_W - 48, height: PAGE_H - 48, borderColor: rgb(0.75, 0.79, 0.86), borderWidth: 2 });
  page.drawRectangle({ x: 44, y: PAGE_H - 250, width: PAGE_W - 88, height: 196, color: rgb(0.93, 0.95, 0.99), borderColor: rgb(0.76, 0.82, 0.91), borderWidth: 1.5 });
  return doc.save();
}

function buildTextBoxes() {
  // 40 non-overlapping boxes across the 1683.78 x 2383.94 pt A1 canvas.
  const specs = [
    // Banner header (y 70..235)
    { x: 90, y: 74, w: 1500, fs: 60, ff: 'georgia', b: true, al: 'center', c: '#162844',
      text: 'Атлас оптики и волновых явлений' },
    { x: 180, y: 168, w: 1320, fs: 32, ff: 'lato', i: true, al: 'center', c: '#2f4568',
      text: 'Наглядное пособие по физике света, дифракции и спектральному анализу (Section A1)' },

    // Row 1: Two wide multi-line paragraphs (y 290..560)
    { x: 60, y: 290, w: 660, fs: 28, ff: 'georgia', al: 'left', c: '#1b1f24',
      text: 'Световая волна распространяется в однородной среде прямолинейно, а при переходе через границу двух прозрачных веществ меняет направление согласно закону преломления Снеллиуса и показателю среды.' },
    { x: 780, y: 290, w: 660, fs: 28, ff: 'cambria', al: 'left', c: '#1b1f24',
      text: 'Дисперсия света проявляется при прохождении узкого белого пучка сквозь стеклянную призму: короткие синие волны отклоняются заметно сильнее, чем длинные красные компоненты видимого спектра.' },
    // Right-edge auto-width box that hits textMaxWidth and wraps to multiple lines
    { x: 1475, y: 290, w: 195, aw: true, fs: 24, ff: 'georgia', al: 'center', c: '#283655',
      text: 'Полевая заметка о точности измерений на краю плаката' },

    // Row 2: Three medium columns + Latin-only Gelasio + PT Serif (y 620..880)
    { x: 60, y: 620, w: 460, fs: 26, ff: 'georgia', al: 'left', c: '#1f2937',
      text: 'Интерференция возникает при сложении двух когерентных волн с постоянной разностью фаз. Усиление колебаний наблюдается там, где разность хода кратна целой длине волны.' },
    { x: 570, y: 620, w: 460, fs: 26, ff: 'lato', al: 'left', c: '#1f2937',
      text: 'Дифракционная решётка разделяет излучение по углам с высокой разрешающей способностью. Главные максимумы зависят от периода решётки и угла падения луча.' },
    { x: 1080, y: 620, w: 520, fs: 26, ff: 'georgia', al: 'left', c: '#1f2937',
      text: 'Optical instruments combine lenses and mirrors to gather light, form sharp real images, and magnify distant structures without chromatic distortion across the field.' },

    // Row 3: Auto-width headings with stale narrow `w` (mimicking resized/bolded boxes) (y 930..1020)
    { x: 60, y: 930, w: 320, aw: true, fs: 32, ff: 'georgia', b: true, al: 'center', c: '#0f3d5e',
      text: 'Таблица основных констант 2026' },
    { x: 640, y: 930, w: 280, aw: true, fs: 32, ff: 'cambria', b: true, al: 'center', c: '#0f3d5e',
      text: 'Шкала длин волн спектра' },
    { x: 1180, y: 930, w: 120, aw: true, fs: 40, ff: 'georgia', b: true, al: 'center', c: '#7a2e0d',
      text: '400–700 nm' },

    // Row 4: Four narrow tall cards (5–7 lines each) in georgia, cambria, lato, ptserif (y 1040..1340)
    { x: 60, y: 1040, w: 260, fs: 24, ff: 'georgia', al: 'left', c: '#1e242b',
      text: 'Собирающая линза фокусирует параллельный пучок в главной фокальной плоскости за стеклом.' },
    { x: 370, y: 1040, w: 260, fs: 24, ff: 'cambria', i: true, al: 'left', c: '#1e242b',
      text: 'Рассеивающая линза даёт мнимое уменьшенное изображение предмета перед оптическим центром.' },
    { x: 680, y: 1040, w: 260, fs: 24, ff: 'lato', al: 'left', c: '#1e242b',
      text: 'Полное внутреннее отражение применяется в оптических волокнах для передачи сигналов связи.' },
    { x: 990, y: 1040, w: 260, fs: 24, ff: 'ptserif', al: 'left', c: '#1e242b',
      text: 'Поляризация поперечных световых колебаний уменьшает блики на воде и стеклянных поверхностях.' },
    { x: 1300, y: 1040, w: 310, fs: 24, ff: 'sans', al: 'left', c: '#1e242b',
      text: 'Спектрометр фиксирует линии поглощения газов и помогает определять химический состав звёзд.' },

    // Row 5: Mixed Russian + English + symbols + soft fx text + bold-italic (y 1380..1580)
    { x: 60, y: 1380, w: 500, fs: 26, ff: 'georgia', b: true, i: true, al: 'left', c: '#223344',
      text: 'Формула №1: энергия фотона E = h·ν ≈ 2.15 eV для жёлтой линии натрия в вакууме.' },
    { x: 610, y: 1380, w: 480, fs: 26, ff: 'lato', fx: 0.45, al: 'left', c: '#263238',
      text: 'Мягкое сглаживание контура (match look) сохраняет читаемость и поиск текста в PDF.' },
    { x: 1140, y: 1380, w: 480, fs: 26, ff: 'cambria', fx: 0.4, al: 'center', c: '#2c3e50',
      text: 'Показатель преломления n ≈ 1.52 для кронгласа и 1.33 для чистой воды при 20 °C.' },

    // Row 6: Rich HTML spans mixing fonts/bold/italic & centered captions (y 1560..1710)
    { x: 60, y: 1560, w: 740, fs: 26, ff: 'georgia', al: 'left', c: '#111827',
      text: 'Смешанный блок: закон Брюстера и угол полной поляризации в системе Air-Glass.',
      html: '<b>Смешанный блок:</b> закон <i>Брюстера</i> и <span data-ff="lato">угол полной поляризации</span> в системе Air-Glass.' },
    { x: 860, y: 1560, w: 740, fs: 26, ff: 'ptserif', al: 'right', c: '#111827',
      text: 'Выравнивание по правому краю проверяет расчёт ширины строки и смещение каждой линии.' },

    // Row 7: Picture captions (under row of generated PNGs placed at y 1730..1870) — y 1885..1950
    { x: 60, y: 1885, w: 220, fs: 24, ff: 'georgia', al: 'center', c: '#1f2937', text: 'Рис. 1. Призма' },
    { x: 320, y: 1885, w: 220, fs: 24, ff: 'cambria', al: 'center', c: '#1f2937', text: 'Рис. 2. Линза' },
    { x: 580, y: 1885, w: 220, fs: 24, ff: 'lato', al: 'center', c: '#1f2937', text: 'Рис. 3. Спектр' },
    { x: 840, y: 1885, w: 220, fs: 24, ff: 'ptserif', al: 'center', c: '#1f2937', text: 'Рис. 4. Волна' },
    { x: 1100, y: 1885, w: 220, fs: 24, ff: 'sans', al: 'center', c: '#1f2937', text: 'Рис. 5. Решётка' },
    { x: 1360, y: 1885, w: 240, fs: 24, ff: 'georgia', b: true, al: 'center', c: '#1f2937', text: 'Рис. 6. Фокус' },

    // Row 8: Short auto-width numeric/label badges (y 1965..2030)
    { x: 70, y: 1965, w: 75, aw: true, fs: 40, ff: 'georgia', al: 'center', c: '#1e3a5f', text: '01' },
    { x: 240, y: 1965, w: 75, aw: true, fs: 40, ff: 'georgia', b: true, al: 'center', c: '#1e3a5f', text: '02' },
    { x: 410, y: 1965, w: 100, aw: true, fs: 36, ff: 'cambria', al: 'center', c: '#1e3a5f', text: 'λ = 550' },
    { x: 640, y: 1965, w: 180, aw: true, fs: 28, ff: 'georgia', al: 'center', c: '#1e3a5f', text: 'Видимый диапазон' },
    { x: 1010, y: 1965, w: 180, aw: true, fs: 28, ff: 'lato', b: true, al: 'center', c: '#1e3a5f', text: 'Оптическая ось' },
    { x: 1330, y: 1965, w: 160, aw: true, fs: 28, ff: 'ptserif', al: 'center', c: '#1e3a5f', text: 'Фокусное расстояние' },

    // Row 9: Bottom summary columns & large callouts (y 2055..2320)
    { x: 60, y: 2055, w: 360, fs: 24, ff: 'georgia', al: 'left', c: '#1c1c1e',
      text: 'Точные лабораторные измерения требуют калибровки источника света и учёта температурного расширения.' },
    { x: 460, y: 2055, w: 360, fs: 24, ff: 'cambria', al: 'left', c: '#1c1c1e',
      text: 'Ахроматический дублет из двух сортов стекла сводит красные и синие лучи в одну точку фокуса.' },
    { x: 860, y: 2055, w: 360, fs: 24, ff: 'lato', al: 'left', c: '#1c1c1e',
      text: 'Коллиматор формирует параллельный пучок лучей перед входом в измерительную камеру прибора.' },
    { x: 1260, y: 2055, w: 360, fs: 24, ff: 'georgia', al: 'left', c: '#1c1c1e',
      text: 'Когерентный лазерный луч позволяет наблюдать чёткую интерференционную картину на большом экране.' },

    // Row 10: Footer notes (y 2245..2340)
    { x: 60, y: 2245, w: 480, fs: 24, ff: 'georgia', i: true, al: 'left', c: '#374151',
      text: 'Лабораторный практикум по геометрической и волновой оптике' },
    { x: 600, y: 2245, w: 480, fs: 24, ff: 'lato', al: 'center', c: '#374151',
      text: 'Synthetic A1 Poster Benchmark — Layout Parity Test' },
    { x: 1140, y: 2245, w: 480, fs: 24, ff: 'cambria', b: true, al: 'right', c: '#374151',
      text: 'Формат A1 • 1684 × 2384 pt' },
  ];

  return specs.map((s, idx) => ({
    id: `tb-${String(idx).padStart(2, '0')}`,
    x: s.x,
    y: s.y,
    w: s.w,
    fs: s.fs,
    c: s.c,
    ff: s.ff,
    b: !!s.b,
    i: !!s.i,
    u: false,
    al: s.al || 'left',
    text: s.text,
    ...(s.html ? { html: s.html } : {}),
    ...(s.aw ? { aw: true } : {}),
    ...(s.fx ? { fx: s.fx } : {}),
    lay: 'f',
    z: idx + 1,
  }));
}

function buildImagesAndAssets(assetsDir) {
  // 17 generated PNG pictures of varied sizes placed cleanly away from text boxes.
  const palette = [
    [[42, 92, 168], [160, 205, 245]],
    [[198, 92, 54], [248, 202, 165]],
    [[46, 138, 102], [175, 232, 205]],
    [[122, 82, 168], [216, 194, 244]],
    [[182, 136, 38], [246, 226, 152]],
    [[64, 124, 148], [186, 224, 238]],
  ];
  // Row of 6 diagrams above row-7 captions (y 1735..1870) + 11 decorative badges/thumbnails in margins/gaps.
  const placements = [
    { x: 70, y: 1735, w: 200, h: 130, pw: 120, ph: 78 },
    { x: 330, y: 1735, w: 200, h: 130, pw: 140, ph: 90 },
    { x: 590, y: 1735, w: 200, h: 130, pw: 100, ph: 65 },
    { x: 850, y: 1735, w: 200, h: 130, pw: 160, ph: 104 },
    { x: 1110, y: 1735, w: 200, h: 130, pw: 110, ph: 72 },
    { x: 1380, y: 1735, w: 200, h: 130, pw: 130, ph: 84 },
    // 5 small thumbnails along the top-right/left header corners & dividers
    { x: 60, y: 66, w: 46, h: 46, pw: 48, ph: 48 },
    { x: 1575, y: 66, w: 46, h: 46, pw: 48, ph: 48 },
    { x: 732, y: 300, w: 36, h: 180, pw: 36, ph: 140 },
    { x: 530, y: 635, w: 28, h: 140, pw: 28, ph: 110 },
    { x: 1040, y: 635, w: 28, h: 140, pw: 28, ph: 110 },
    // 6 compact chart tiles between row 4 and row 5 / bottom margin
    { x: 60, y: 1330, w: 120, h: 32, pw: 96, ph: 26 },
    { x: 370, y: 1330, w: 120, h: 32, pw: 96, ph: 26 },
    { x: 680, y: 1330, w: 120, h: 32, pw: 96, ph: 26 },
    { x: 990, y: 1330, w: 120, h: 32, pw: 96, ph: 26 },
    { x: 1300, y: 1330, w: 120, h: 32, pw: 96, ph: 26 },
    { x: 1510, y: 1330, w: 100, h: 32, pw: 80, ph: 26 },
  ];

  return placements.map((pl, idx) => {
    // library.readAsset requires a 20-char lowercase hex hash filename.
    const file = `${(0xa10000 + idx).toString(16).padStart(20, '0')}.png`;
    const [a, b] = palette[idx % palette.length];
    fs.writeFileSync(path.join(assetsDir, file), makePng(pl.pw, pl.ph, a, b, idx % 4));
    return {
      id: `img-${String(idx).padStart(2, '0')}`,
      type: 'img',
      src: `assets/${file}`,
      x: pl.x,
      y: pl.y,
      w: pl.w,
      h: pl.h,
      lay: 'b',
      z: idx + 1,
    };
  });
}

function buildStrokes() {
  // 26 strokes: horizontal section rules, highlighter bands, curved callout arcs.
  const strokes = [];
  const line = (id, x0, y0, x1, y1, c, s, t = 'pen') => ({
    id, t, c, s,
    p: [x0, y0, 0.5, (x0 + x1) / 2, (y0 + y1) / 2, 0.55, x1, y1, 0.5],
  });
  // 6 horizontal divider rules
  const divYs = [265, 595, 905, 1020, 1540, 2225];
  divYs.forEach((y, i) => strokes.push(line(`st-div-${i}`, 60, y, 1620, y, '#4a6b94', 3)));
  // 6 highlighter accent bars under/beside badges (away from text lines)
  for (let i = 0; i < 6; i++) {
    strokes.push(line(`st-hl-${i}`, 70 + i * 260, 1718, 250 + i * 260, 1718, '#ffd966', 10, 'hl'));
  }
  // 14 curved decorative ink arcs & corner ticks
  for (let i = 0; i < 14; i++) {
    const x0 = 80 + (i % 7) * 220;
    const y0 = i < 7 ? 2032 : 2352;
    const pts = [];
    for (let k = 0; k <= 6; k++) {
      const u = k / 6;
      pts.push(x0 + u * 140, y0 + Math.sin(u * Math.PI) * 8, 0.5);
    }
    strokes.push({ id: `st-arc-${i}`, t: 'pen', ps: 'ball', c: i % 2 ? '#2c5282' : '#9b2c2c', s: 2.5, p: pts });
  }
  return strokes;
}

/**
 * Create the synthetic A1 poster notebook inside `nbDir`.
 * Returns { pageId, width, height, texts, items, strokes }.
 */
async function createBigNotebook(nbDir) {
  const pagesDir = path.join(nbDir, 'pages');
  const assetsDir = path.join(nbDir, 'assets');
  fs.mkdirSync(pagesDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  const pdfBytes = await makePosterPdf();
  fs.writeFileSync(path.join(nbDir, 'source.pdf'), pdfBytes);

  const texts = buildTextBoxes();
  const items = buildImagesAndAssets(assetsDir);
  const strokes = buildStrokes();

  const notebook = {
    version: 2,
    kind: 'notebook',
    hasPdf: true,
    title: 'Synthetic A1 Poster',
    created: Date.now(),
    modified: Date.now(),
    sources: { main: { file: 'source.pdf' } },
    pages: [{ id: PAGE_ID, kind: 'pdf', pdfPage: 1, w: PAGE_W, h: PAGE_H }],
  };
  fs.writeFileSync(path.join(nbDir, 'notebook.json'), JSON.stringify(notebook, null, 2));
  fs.writeFileSync(path.join(pagesDir, `${PAGE_ID}.json`), JSON.stringify({ strokes, texts, items }, null, 2));

  return { pageId: PAGE_ID, width: PAGE_W, height: PAGE_H, texts, items, strokes };
}

module.exports = { createBigNotebook, PAGE_W, PAGE_H, PAGE_ID };
