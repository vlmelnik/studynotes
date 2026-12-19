'use strict';

// Shared math & variable-width ink helpers for all StudyNotes tour scenes.
const TourMath = (() => {
  const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
  const inv = (t, a, b) => clamp((t - a) / (b - a));
  const easeInOut = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const easeOut = t => 1 - Math.pow(1 - t, 3);
  const lerp = (a, b, t) => a + (b - a) * t;

  function arcPoint(p0, p1, u, arc = 0.14) {
    const t = easeInOut(clamp(u));
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const mx = (p0[0] + p1[0]) * 0.5 - dy * arc;
    const my = (p0[1] + p1[1]) * 0.5 + dx * arc;
    const it = 1 - t;
    return [
      it * it * p0[0] + 2 * it * t * mx + t * t * p1[0],
      it * it * p0[1] + 2 * it * t * my + t * t * p1[1],
    ];
  }

  function clickPulse(t, t0, t1) {
    if (t < t0 || t > t1) return { press: 0, ripple: 0 };
    const u = (t - t0) / (t1 - t0);
    const press = u < 0.45 ? easeOut(u / 0.45) : 1 - easeInOut((u - 0.45) / 0.55);
    return { press, ripple: u };
  }

  // Smooth Catmull-Rom subdivision of [x, y, pressure] points
  function smoothCatmull(pts, segsPerSpan = 5) {
    if (pts.length < 2) return pts;
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      const n = i === pts.length - 2 ? segsPerSpan : segsPerSpan - 1;
      for (let s = 0; s <= n; s++) {
        const u = s / segsPerSpan;
        const u2 = u * u;
        const u3 = u2 * u;
        const cr = (a, b, c, d) =>
          0.5 * ((2 * b) + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u2 + (-a + 3 * b - 3 * c + d) * u3);
        out.push([
          cr(p0[0], p1[0], p2[0], p3[0]),
          cr(p0[1], p1[1], p2[1], p3[1]),
          lerp(p1[2] ?? 0.6, p2[2] ?? 0.6, u),
        ]);
      }
    }
    return out;
  }

  // Precompute cumulative arc lengths along [x, y, p] polyline
  function withLengths(pts) {
    const cum = [0];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      cum.push(total);
    }
    return { pts, cum, total: Math.max(total, 1e-4) };
  }

  // Slice polyline smoothly by normalized arc length u in [0..1]
  function sliceStroke(stroke, u) {
    const t = clamp(u);
    if (t <= 0) return [];
    if (t >= 1) return stroke.pts;
    const target = t * stroke.total;
    const { pts, cum } = stroke;
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      if (cum[i] < target) {
        out.push(pts[i]);
      } else {
        const span = Math.max(1e-5, cum[i] - cum[i - 1]);
        const f = clamp((target - cum[i - 1]) / span);
        out.push([
          lerp(pts[i - 1][0], pts[i][0], f),
          lerp(pts[i - 1][1], pts[i][1], f),
          lerp(pts[i - 1][2] ?? 0.6, pts[i][2] ?? 0.6, f),
        ]);
        break;
      }
    }
    return out;
  }

  // Convert [x, y, pressure] polyline to a tapered variable-width SVG polygon path
  function ribbonPath(pts, maxW = 4.6) {
    if (!pts || pts.length < 2) return '';
    const left = [];
    const right = [];
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(n - 1, i + 1)];
      let dx = next[0] - prev[0];
      let dy = next[1] - prev[1];
      const len = Math.hypot(dx, dy) || 1;
      dx /= len;
      dy /= len;
      const nx = -dy;
      const ny = dx;
      const endTaper = Math.min(1, i / 2.2, (n - 1 - i) / 2.2);
      const r = maxW * 0.5 * (pts[i][2] ?? 0.65) * (0.35 + 0.65 * endTaper);
      left.push([pts[i][0] + nx * r, pts[i][1] + ny * r]);
      right.push([pts[i][0] - nx * r, pts[i][1] - ny * r]);
    }
    let d = `M${left[0][0].toFixed(1)} ${left[0][1].toFixed(1)}`;
    for (let i = 1; i < left.length; i++) d += `L${left[i][0].toFixed(1)} ${left[i][1].toFixed(1)}`;
    for (let i = right.length - 1; i >= 0; i--) d += `L${right[i][0].toFixed(1)} ${right[i][1].toFixed(1)}`;
    return d + 'Z';
  }

  function samplePolyline(pts, u) {
    const t = clamp(u);
    const segs = pts.length - 1;
    const f = t * segs;
    const i = Math.min(segs - 1, Math.floor(f));
    const local = f - i;
    return [
      lerp(pts[i][0], pts[i + 1][0], local),
      lerp(pts[i][1], pts[i + 1][1], local),
    ];
  }

  function polylineD(pts) {
    return pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  }

  return { clamp, inv, easeInOut, easeOut, lerp, arcPoint, clickPulse, smoothCatmull, withLengths, sliceStroke, ribbonPath, samplePolyline, polylineD };
})();

(() => {
  const { clamp, inv, easeInOut, easeOut, lerp, arcPoint, clickPulse, smoothCatmull, withLengths, sliceStroke, ribbonPath, samplePolyline, polylineD } = TourMath;

  /* ---------- Scene 2 (Draw) geometry on Calculus Grid 5 mm paper ---------- */
  // Coordinates aligned with axes drawn at x=396..896, y=394 in 1280x760 SVG space
  function buildWave(phase, steps = 120) {
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const deg = (i / steps) * 360;
      const x = 396 + (deg / 360) * 468;
      const y = 394 - 110 * Math.sin((deg * Math.PI) / 180 + phase);
      pts.push([x, y]);
    }
    return { pts, d: polylineD(pts) };
  }
  const SIN_WAVE = buildWave(0);
  const COS_WAVE = buildWave(Math.PI / 2);

  /* ---------- Scene 3 (Scribble to erase) handwriting & natural hatch ---------- */
  // Modelled on tools/guide/word.js (individual baselines, natural slant, variable pressure)
  // Placed right after "The sun rises in the " (x ≈ 528..658, baseline y ≈ 284)
  function makeHandStrokes(rawStrokes, ox, oy, sx = 1, sy = 1) {
    return rawStrokes.map((raw, sIdx) => {
      const pts = raw.map(([x, y], i) => {
        const p = 0.56 + 0.22 * Math.sin(i * 0.85 + sIdx * 1.1) - 0.16 * (i === 0 || i === raw.length - 1 ? 1 : 0);
        return [ox + x * sx, oy + y * sy, clamp(p, 0.32, 0.92)];
      });
      return withLengths(smoothCatmull(pts, 4));
    });
  }

  // Handwritten "west" (wrong word in "The sun rises in the west")
  const WORD_WEST = makeHandStrokes([
    // w
    [[0, 2], [4, 15], [7, 24], [11, 22], [15, 11], [18, 6], [20, 15], [24, 24], [28, 22], [32, 10], [36, 1]],
    // e
    [[41, 14], [48, 12], [55, 8], [56, 3], [51, 1], [44, 5], [40, 13], [41, 21], [47, 25], [55, 24], [61, 20]],
    // s
    [[80, 4], [74, 1], [67, 4], [65, 9], [70, 13], [77, 16], [79, 21], [74, 25], [66, 25], [61, 22]],
    // t stem
    [[94, -12], [91, -1], [89, 11], [88, 21], [91, 25], [97, 25], [103, 21]],
    // t crossbar
    [[82, 4], [91, 3], [101, 2]],
  ], 548, 248, 1.05, 1.02);

  // Handwritten "east" (right word written in its place)
  const WORD_EAST = makeHandStrokes([
    // e
    [[2, 14], [10, 12], [17, 8], [18, 3], [13, 1], [6, 5], [2, 13], [3, 21], [9, 25], [17, 24], [23, 20]],
    // a
    [[44, 5], [38, 1], [31, 4], [27, 12], [27, 20], [32, 24], [39, 22], [44, 14], [46, 5], [44, 15], [45, 23], [50, 24], [55, 21]],
    // s
    [[74, 4], [68, 1], [61, 4], [59, 9], [64, 13], [71, 16], [73, 21], [68, 25], [60, 25], [55, 22]],
    // t stem
    [[88, -12], [85, -1], [83, 11], [82, 21], [85, 25], [91, 25], [97, 21]],
    // t crossbar
    [[76, 4], [85, 3], [95, 2]],
  ], 550, 248, 1.05, 1.02);

  // Natural flowing scribble over "west" — modelled directly on hatchPoints() in tools/guide/scenes.js:
  // organic curved diagonal sweeps with varied slope, reach, pressure and bend (no rigid mechanical zig-zag).
  function buildNaturalHatch() {
    const turns = [
      [544, 274], [572, 238], [562, 278], [596, 235], [584, 280],
      [622, 236], [610, 279], [646, 234], [634, 277], [670, 238], [662, 272],
    ];
    const pts = [[turns[0][0], turns[0][1], 0.42]];
    for (let i = 1; i < turns.length; i++) {
      const [x0, y0] = turns[i - 1];
      const [x1, y1] = turns[i];
      for (const u of [0.25, 0.54, 0.82, 1]) {
        const bend = Math.sin(u * Math.PI) * Math.sin(i * 2.3 + u) * 3.8;
        const pressure = 0.56 + 0.16 * Math.sin(i * 1.7 + u * 4.8) + 0.06 * Math.sin(i * 3.1 + u * 9);
        pts.push([
          x0 + (x1 - x0) * u + bend,
          y0 + (y1 - y0) * u - bend * 0.7,
          clamp(pressure, 0.38, 0.92),
        ]);
      }
    }
    return withLengths(smoothCatmull(pts, 3));
  }
  const HATCH_STROKE = buildNaturalHatch();

  /* ---------- Scene 4 (Shapes) rough hand-drawn geometry ---------- */
  const ROUGH_CIRCLE = (() => {
    const pts = [];
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2 - Math.PI / 2;
      const r = 72 + 6.4 * Math.cos(3 * a) + 3.1 * Math.sin(5 * a) + 2.2 * Math.sin(2 * a);
      const p = 0.6 + 0.16 * Math.sin(i * 0.45);
      pts.push([468 + Math.cos(a) * r, 396 + Math.sin(a) * r, p]);
    }
    return withLengths(smoothCatmull(pts, 2));
  })();

  const ROUGH_ARROW = (() => {
    const raw = [
      [558, 399], [586, 394], [616, 400], [648, 393], [689, 397],
      [673, 385], [690, 396], [674, 408],
    ];
    return { pts: raw, d: polylineD(raw) };
  })();

  const ROUGH_RECT = (() => {
    const raw = [
      [708, 338], [762, 333], [824, 337], [878, 334],
      [874, 386], [879, 434], [875, 458],
      [818, 461], [758, 456], [707, 459],
      [711, 408], [706, 362], [710, 337],
    ];
    return { pts: raw, d: polylineD(raw) };
  })();

  /* Helper: paint multi-stroke handwritten word progressively for u in [0..1] */
  function renderHandWord(paths, strokes, u, maxW) {
    const totalLen = strokes.reduce((s, st) => s + st.total, 0);
    let budget = clamp(u) * totalLen;
    let tip = null;
    for (let i = 0; i < strokes.length; i++) {
      const st = strokes[i];
      if (budget <= 0) {
        paths[i].setAttribute('d', '');
      } else if (budget >= st.total) {
        paths[i].setAttribute('d', st.fullD);
        budget -= st.total;
        tip = st.pts[st.pts.length - 1];
      } else {
        const sub = sliceStroke(st, budget / st.total);
        paths[i].setAttribute('d', ribbonPath(sub, maxW));
        tip = sub[sub.length - 1];
        budget = 0;
      }
    }
    return tip;
  }

  /* ---------------- Main Tour Scenes (6 scenes) ---------------- */
  const mainScenes = [
    /* 1. Paper styles: Library -> click New -> real dialog -> try styles & paper color -> Create -> opens Grid paper */
    {
      id: 'paper',
      duration: 7400,
      entryPos: [52, 48],
      init(panel) {
        this.newRing = panel.querySelector('.paper-new-ring');
        this.dlgLined = panel.querySelector('.paper-dlg-lined');
        this.dlgDotted = panel.querySelector('.paper-dlg-dotted');
        this.dlgDark = panel.querySelector('.paper-dlg-darkpaper');
        this.dlgGrid = panel.querySelector('.paper-dlg-grid');
        this.createRing = panel.querySelector('.paper-create-ring');
        this.created = panel.querySelector('.paper-created');
      },
      render(t, _panel, tour) {
        const pNew = [83.69, 10.18];
        const pDotted = [37.97, 48.25];
        const pColor = [50.84, 28.70];
        const pGrid = [70.31, 48.25];
        const pCreate = [75.25, 89.07];
        const pRest = [41.41, 8.55]; // lands smoothly near Pen tool for Scene 2 handoff!

        const cNew = clickPulse(t, 0.11, 0.18);
        const cDotted = clickPulse(t, 0.30, 0.36);
        const cColor = clickPulse(t, 0.45, 0.51);
        const cGrid = clickPulse(t, 0.60, 0.66);
        const cCreate = clickPulse(t, 0.75, 0.82);

        let pos;
        let pulse = { press: 0, ripple: 0 };
        if (t < 0.11) {
          pos = arcPoint(tour.entryPos, pNew, inv(t, 0, 0.11), -0.14);
        } else if (t < 0.19) {
          pos = pNew; pulse = cNew;
        } else if (t < 0.30) {
          pos = arcPoint(pNew, pDotted, inv(t, 0.19, 0.30), 0.16);
        } else if (t < 0.37) {
          pos = pDotted; pulse = cDotted;
        } else if (t < 0.45) {
          pos = arcPoint(pDotted, pColor, inv(t, 0.37, 0.45), -0.14);
        } else if (t < 0.52) {
          pos = pColor; pulse = cColor;
        } else if (t < 0.60) {
          pos = arcPoint(pColor, pGrid, inv(t, 0.52, 0.60), 0.14);
        } else if (t < 0.67) {
          pos = pGrid; pulse = cGrid;
        } else if (t < 0.75) {
          pos = arcPoint(pGrid, pCreate, inv(t, 0.67, 0.75), -0.12);
        } else if (t < 0.83) {
          pos = pCreate; pulse = cCreate;
        } else {
          pos = arcPoint(pCreate, pRest, inv(t, 0.83, 0.99), -0.14);
        }

        const newRingOp = easeOut(inv(t, 0.08, 0.13)) * (1 - easeInOut(inv(t, 0.16, 0.20)));
        this.newRing.style.opacity = newRingOp.toFixed(3);
        this.newRing.style.transform = `scale(${lerp(0.95, 1, newRingOp).toFixed(3)})`;

        const dlgIn = easeOut(inv(t, 0.16, 0.22));
        this.dlgLined.style.opacity = dlgIn.toFixed(3);
        this.dlgLined.style.transform = `scale(${lerp(0.98, 1, dlgIn).toFixed(4)})`;

        this.dlgDotted.style.opacity = easeOut(inv(t, 0.32, 0.36)).toFixed(3);
        this.dlgDark.style.opacity = easeOut(inv(t, 0.47, 0.51)).toFixed(3);
        this.dlgGrid.style.opacity = easeOut(inv(t, 0.61, 0.64)).toFixed(3);

        const crRingOp = easeOut(inv(t, 0.72, 0.76)) * (1 - easeInOut(inv(t, 0.80, 0.84)));
        this.createRing.style.opacity = crRingOp.toFixed(3);

        const openU = easeOut(inv(t, 0.80, 0.89));
        this.created.style.opacity = openU.toFixed(3);
        this.created.style.transform = `scale(${lerp(0.985, 1, openU).toFixed(4)})`;

        tour.setCursor(pos[0], pos[1], pulse);
      },
    },

    /* 2. Draw: directly on the Calculus Grid 5 mm paper just created */
    {
      id: 'ink',
      duration: 5800,
      entryPos: [41.41, 8.55],
      init(panel) {
        this.axesG = panel.querySelector('.ink-axes');
        this.sinLbl = panel.querySelector('.sin-lbl');
        this.cosLbl = panel.querySelector('.cos-lbl');
        this.sinEl = panel.querySelector('.curve-sin');
        this.cosEl = panel.querySelector('.curve-cos');
        this.pulseEl = panel.querySelector('.tool-pulse');
        this.sinEl.setAttribute('d', SIN_WAVE.d);
        this.cosEl.setAttribute('d', COS_WAVE.d);
        this.sinLen = this.sinEl.getTotalLength();
        this.cosLen = this.cosEl.getTotalLength();
        this.sinEl.style.strokeDasharray = this.sinLen;
        this.cosEl.style.strokeDasharray = this.cosLen;
      },
      render(t, _panel, tour) {
        const penBtn = [41.41, 8.55];
        const sinStart = [SIN_WAVE.pts[0][0] / 12.8, SIN_WAVE.pts[0][1] / 7.6];
        const sinEnd = [SIN_WAVE.pts.at(-1)[0] / 12.8, SIN_WAVE.pts.at(-1)[1] / 7.6];
        const cosStart = [COS_WAVE.pts[0][0] / 12.8, COS_WAVE.pts[0][1] / 7.6];
        const cosEnd = [COS_WAVE.pts.at(-1)[0] / 12.8, COS_WAVE.pts.at(-1)[1] / 7.6];

        const axesOp = easeOut(inv(t, 0.04, 0.16));
        this.axesG.style.opacity = axesOp.toFixed(3);

        const sinU = easeInOut(inv(t, 0.20, 0.54));
        const cosU = easeInOut(inv(t, 0.62, 0.93));

        this.sinEl.style.strokeDashoffset = (this.sinLen * (1 - sinU)).toFixed(2);
        this.sinEl.style.visibility = sinU > 0.002 ? 'visible' : 'hidden';
        this.cosEl.style.strokeDashoffset = (this.cosLen * (1 - cosU)).toFixed(2);
        this.cosEl.style.visibility = cosU > 0.002 ? 'visible' : 'hidden';
        this.sinLbl.style.opacity = easeOut(inv(t, 0.30, 0.42)).toFixed(3);
        this.cosLbl.style.opacity = easeOut(inv(t, 0.70, 0.82)).toFixed(3);

        const penClick = clickPulse(t, 0.06, 0.14);
        if (penClick.ripple > 0 && penClick.ripple < 1) {
          this.pulseEl.style.opacity = ((1 - penClick.ripple) * 0.85).toFixed(3);
          this.pulseEl.style.transform = `translate(-50%, -50%) scale(${(0.75 + easeOut(penClick.ripple) * 0.85).toFixed(3)})`;
        } else {
          this.pulseEl.style.opacity = '0';
        }

        let pos;
        let pulse = { press: 0, ripple: 0 };
        if (t < 0.06) {
          pos = arcPoint(tour.entryPos, penBtn, inv(t, 0, 0.06), 0.1);
        } else if (t < 0.14) {
          pos = penBtn; pulse = penClick;
        } else if (t < 0.20) {
          pos = arcPoint(penBtn, sinStart, inv(t, 0.14, 0.20), 0.16);
        } else if (t < 0.54) {
          const pt = samplePolyline(SIN_WAVE.pts, sinU);
          pos = [pt[0] / 12.8, pt[1] / 7.6];
          pulse = { press: 0.78, ripple: 0 };
        } else if (t < 0.62) {
          pos = arcPoint(sinEnd, cosStart, inv(t, 0.54, 0.62), -0.18);
        } else if (t < 0.93) {
          const pt = samplePolyline(COS_WAVE.pts, cosU);
          pos = [pt[0] / 12.8, pt[1] / 7.6];
          pulse = { press: 0.78, ripple: 0 };
        } else {
          pos = arcPoint(cosEnd, [48, 38], inv(t, 0.93, 1), 0.12);
        }

        tour.setCursor(pos[0], pos[1], pulse);
      },
    },

    /* 3. Scribble to erase: "The sun rises in the west" -> natural flowing hatch -> dissolves -> "east" written */
    {
      id: 'erase',
      duration: 6400,
      entryPos: [48, 38],
      init(panel) {
        const NS = 'http://www.w3.org/2000/svg';
        this.wrongG = panel.querySelector('.erase-wrong-g');
        this.rightG = panel.querySelector('.erase-right-g');
        this.scribEl = panel.querySelector('.erase-scribble-ribbon');
        this.puffG = panel.querySelector('.erase-puff-g');
        this.wrongG.innerHTML = '';
        this.rightG.innerHTML = '';
        for (const st of WORD_WEST) {
          st.fullD = ribbonPath(st.pts, 4.4);
          const p = document.createElementNS(NS, 'path');
          p.setAttribute('fill', '#1f3b70');
          p.setAttribute('d', st.fullD);
          this.wrongG.appendChild(p);
        }
        this.rightPaths = WORD_EAST.map(st => {
          st.fullD = ribbonPath(st.pts, 4.4);
          const p = document.createElementNS(NS, 'path');
          p.setAttribute('fill', '#155e75');
          this.rightG.appendChild(p);
          return p;
        });
      },
      render(t, _panel, tour) {
        const hatchStart = [HATCH_STROKE.pts[0][0] / 12.8, HATCH_STROKE.pts[0][1] / 7.6];
        const hatchEnd = [HATCH_STROKE.pts.at(-1)[0] / 12.8, HATCH_STROKE.pts.at(-1)[1] / 7.6];
        const eastStart = [WORD_EAST[0].pts[0][0] / 12.8, WORD_EAST[0].pts[0][1] / 7.6];
        const eastEnd = [WORD_EAST.at(-1).pts.at(-1)[0] / 12.8, WORD_EAST.at(-1).pts.at(-1)[1] / 7.6];

        // 1. Natural flowing hatch scribble over "west" during [0.14..0.44]
        const scribU = easeInOut(inv(t, 0.14, 0.44));
        const vanishU = easeOut(inv(t, 0.45, 0.58));

        const wrongOp = 1 - vanishU;
        this.wrongG.style.opacity = wrongOp.toFixed(3);
        this.wrongG.style.transform = `translate3d(0, ${(-6 * vanishU).toFixed(2)}px, 0) scale(${(1 - 0.10 * vanishU).toFixed(3)})`;

        if (scribU > 0.004 && vanishU < 0.995) {
          const sub = sliceStroke(HATCH_STROKE, scribU);
          this.scribEl.setAttribute('d', ribbonPath(sub, 4.8));
          this.scribEl.setAttribute('opacity', (1 - vanishU).toFixed(3));
        } else {
          this.scribEl.setAttribute('d', '');
          this.scribEl.setAttribute('opacity', '0');
        }

        // Soft dissolve ring
        const puffU = inv(t, 0.45, 0.62);
        if (puffU > 0 && puffU < 1) {
          this.puffG.style.opacity = ((1 - puffU) * 0.55).toFixed(3);
          this.puffG.style.transform = `scale(${(0.75 + easeOut(puffU) * 2.2).toFixed(3)})`;
        } else {
          this.puffG.style.opacity = '0';
        }

        // 2. Write the right word "east" smoothly during [0.64..0.92]
        const writeU = easeInOut(inv(t, 0.64, 0.92));
        const writeTip = renderHandWord(this.rightPaths, WORD_EAST, writeU, 4.4);

        let pos;
        let pulse = { press: 0, ripple: 0 };
        if (t < 0.14) {
          pos = arcPoint(tour.entryPos, hatchStart, inv(t, 0, 0.14), 0.15);
        } else if (t < 0.44) {
          const sub = sliceStroke(HATCH_STROKE, scribU);
          const tip = sub[sub.length - 1] || HATCH_STROKE.pts[0];
          pos = [tip[0] / 12.8, tip[1] / 7.6];
          pulse = { press: 0.82, ripple: 0 };
        } else if (t < 0.64) {
          pos = arcPoint(hatchEnd, eastStart, inv(t, 0.46, 0.64), -0.18);
        } else if (t < 0.92 && writeTip) {
          pos = [writeTip[0] / 12.8, writeTip[1] / 7.6];
          pulse = { press: 0.78, ripple: 0 };
        } else {
          pos = arcPoint(eastEnd, [37, 43], inv(t, 0.92, 1), 0.12);
        }

        tour.setCursor(pos[0], pos[1], pulse);
      },
    },

    /* 4. Shapes: rough circle -> hold -> snap -> arrow -> snap -> rectangle -> snap -> labelled sketch */
    {
      id: 'shapes',
      duration: 7400,
      entryPos: [37, 43],
      init(panel) {
        const NS = 'http://www.w3.org/2000/svg';
        this.circleRoughG = panel.querySelector('.sh-circle-rough');
        this.circleRoughG.innerHTML = '';
        this.circleRoughPath = document.createElementNS(NS, 'path');
        this.circleRoughPath.setAttribute('fill', '#1d4ed8');
        this.circleRoughG.appendChild(this.circleRoughPath);

        this.circleClean = panel.querySelector('.sh-circle-clean');
        this.holdRing = panel.querySelector('.sh-hold-ring');

        this.arrowRough = panel.querySelector('.sh-arrow-rough');
        this.arrowRough.setAttribute('d', ROUGH_ARROW.d);
        this.arrowLen = this.arrowRough.getTotalLength();
        this.arrowRough.style.strokeDasharray = this.arrowLen;
        this.arrowClean = panel.querySelector('.sh-arrow-clean');

        this.rectRough = panel.querySelector('.sh-rect-rough');
        this.rectRough.setAttribute('d', ROUGH_RECT.d);
        this.rectLen = this.rectRough.getTotalLength();
        this.rectRough.style.strokeDasharray = this.rectLen;
        this.rectClean = panel.querySelector('.sh-rect-clean');

        this.lbl1 = panel.querySelector('.sh-lbl-1');
        this.lbl2 = panel.querySelector('.sh-lbl-2');
        this.lbl3 = panel.querySelector('.sh-lbl-3');
      },
      render(t, _panel, tour) {
        const cTop = [468 / 12.8, 324 / 7.6];
        const aStart = [558 / 12.8, 399 / 7.6];
        const aEnd = [688 / 12.8, 396 / 7.6];
        const rStart = [708 / 12.8, 338 / 7.6];

        // Circle: draw [0.07..0.28], hold [0.28..0.37], snap [0.37..0.41]
        const cDraw = easeInOut(inv(t, 0.07, 0.28));
        const cSnap = easeOut(inv(t, 0.37, 0.42));
        if (cDraw > 0.004 && cSnap < 0.99) {
          const sub = sliceStroke(ROUGH_CIRCLE, cDraw);
          this.circleRoughPath.setAttribute('d', ribbonPath(sub, 4.4));
          this.circleRoughPath.setAttribute('opacity', (1 - cSnap).toFixed(3));
        } else {
          this.circleRoughPath.setAttribute('d', '');
          this.circleRoughPath.setAttribute('opacity', '0');
        }
        this.circleClean.setAttribute('opacity', cSnap.toFixed(3));

        // Hold pulse ring at end of circle & arrow
        const hold1 = inv(t, 0.28, 0.37);
        const hold2 = inv(t, 0.56, 0.61);
        const hold3 = inv(t, 0.82, 0.87);
        if (hold1 > 0 && hold1 < 1) {
          this.holdRing.setAttribute('cx', '468');
          this.holdRing.setAttribute('cy', '324');
          this.holdRing.setAttribute('opacity', ((1 - hold1) * 0.9).toFixed(3));
          this.holdRing.style.transform = `scale(${(0.7 + easeOut(hold1) * 1.4).toFixed(3)})`;
        } else if (hold2 > 0 && hold2 < 1) {
          this.holdRing.setAttribute('cx', '688');
          this.holdRing.setAttribute('cy', '396');
          this.holdRing.setAttribute('opacity', ((1 - hold2) * 0.9).toFixed(3));
          this.holdRing.style.transform = `scale(${(0.7 + easeOut(hold2) * 1.2).toFixed(3)})`;
        } else if (hold3 > 0 && hold3 < 1) {
          this.holdRing.setAttribute('cx', '710');
          this.holdRing.setAttribute('cy', '337');
          this.holdRing.setAttribute('opacity', ((1 - hold3) * 0.9).toFixed(3));
          this.holdRing.style.transform = `scale(${(0.7 + easeOut(hold3) * 1.2).toFixed(3)})`;
        } else {
          this.holdRing.setAttribute('opacity', '0');
        }

        // Arrow: draw [0.46..0.56], hold [0.56..0.61], snap [0.61..0.65]
        const aDraw = easeInOut(inv(t, 0.46, 0.56));
        const aSnap = easeOut(inv(t, 0.61, 0.65));
        this.arrowRough.style.strokeDashoffset = (this.arrowLen * (1 - aDraw)).toFixed(2);
        this.arrowRough.setAttribute('opacity', (aDraw > 0.005 ? 1 - aSnap : 0).toFixed(3));
        this.arrowClean.setAttribute('opacity', aSnap.toFixed(3));

        // Rectangle: draw [0.69..0.82], hold [0.82..0.87], snap [0.87..0.91]
        const rDraw = easeInOut(inv(t, 0.69, 0.82));
        const rSnap = easeOut(inv(t, 0.87, 0.91));
        this.rectRough.style.strokeDashoffset = (this.rectLen * (1 - rDraw)).toFixed(2);
        this.rectRough.setAttribute('opacity', (rDraw > 0.005 ? 1 - rSnap : 0).toFixed(3));
        this.rectClean.setAttribute('opacity', rSnap.toFixed(3));

        // Clean labels appear after each shape snaps
        this.lbl1.setAttribute('opacity', easeOut(inv(t, 0.40, 0.47)).toFixed(3));
        this.lbl2.setAttribute('opacity', easeOut(inv(t, 0.63, 0.70)).toFixed(3));
        this.lbl3.setAttribute('opacity', easeOut(inv(t, 0.89, 0.96)).toFixed(3));

        let pos;
        let pulse = { press: 0, ripple: 0 };
        if (t < 0.07) {
          pos = arcPoint(tour.entryPos, cTop, inv(t, 0, 0.07), 0.12);
        } else if (t < 0.28) {
          const sub = sliceStroke(ROUGH_CIRCLE, cDraw);
          const tip = sub[sub.length - 1] || ROUGH_CIRCLE.pts[0];
          pos = [tip[0] / 12.8, tip[1] / 7.6];
          pulse = { press: 0.8, ripple: 0 };
        } else if (t < 0.38) {
          pos = cTop;
          pulse = { press: 0.85, ripple: 0 };
        } else if (t < 0.46) {
          pos = arcPoint(cTop, aStart, inv(t, 0.38, 0.46), 0.14);
        } else if (t < 0.56) {
          const pt = samplePolyline(ROUGH_ARROW.pts, aDraw);
          pos = [pt[0] / 12.8, pt[1] / 7.6];
          pulse = { press: 0.8, ripple: 0 };
        } else if (t < 0.62) {
          pos = aEnd;
          pulse = { press: 0.85, ripple: 0 };
        } else if (t < 0.69) {
          pos = arcPoint(aEnd, rStart, inv(t, 0.62, 0.69), -0.14);
        } else if (t < 0.82) {
          const pt = samplePolyline(ROUGH_RECT.pts, rDraw);
          pos = [pt[0] / 12.8, pt[1] / 7.6];
          pulse = { press: 0.8, ripple: 0 };
        } else if (t < 0.88) {
          pos = rStart;
          pulse = { press: 0.85, ripple: 0 };
        } else {
          pos = arcPoint(rStart, [66, 54], inv(t, 0.88, 1), 0.12);
        }

        tour.setCursor(pos[0], pos[1], pulse);
      },
    },

    /* 5. Paste formulas: floating LaTeX card -> cursor picks it up -> Ctrl+V -> lands & morphs into real KaTeX render */
    {
      id: 'formula',
      duration: 6200,
      entryPos: [66, 54],
      init(panel) {
        this.card = panel.querySelector('.latex-card');
        this.keys = panel.querySelector('.formula-keys');
        this.pasted = panel.querySelector('.formula-pasted');
      },
      render(t, _panel, tour) {
        // Card starts right-center (50.5%, 42%), lands squarely on the right-of-margin aligned formula block (26.2%, 23.5%)
        const cardStart = [50.5, 42.0];
        const cardEnd = [26.2, 23.5];
        const dragU = easeInOut(inv(t, 0.25, 0.58));
        const cx = lerp(cardStart[0], cardEnd[0], dragU);
        const cy = lerp(cardStart[1], cardEnd[1], dragU);

        const cardIn = easeOut(inv(t, 0.03, 0.14));
        const morphOut = easeInOut(inv(t, 0.62, 0.72));
        const lift = Math.sin(dragU * Math.PI);
        const cardScale = lerp(0.95, 1.0, cardIn) + 0.035 * lift - 0.04 * morphOut;
        const cardOp = cardIn * (1 - morphOut);

        this.card.style.opacity = cardOp.toFixed(3);
        const pxX = (cx / 100) * tour.viewW;
        const pxY = (cy / 100) * tour.viewH;
        this.card.style.transform = `translate3d(${pxX.toFixed(1)}px, ${pxY.toFixed(1)}px, 0) scale(${cardScale.toFixed(4)})`;

        // Ctrl + V key cap appears right before landing & presses
        const keysIn = easeOut(inv(t, 0.48, 0.56)) * (1 - easeInOut(inv(t, 0.73, 0.82)));
        const keyPress = clickPulse(t, 0.58, 0.67).press;
        this.keys.style.opacity = keysIn.toFixed(3);
        this.keys.style.transform = `translate3d(0, ${(lerp(8, 0, keysIn) + keyPress * 3).toFixed(1)}px, 0) scale(${(1 - keyPress * 0.04).toFixed(3)})`;

        // Real KaTeX pasted render emerges smoothly as the LaTeX card lands!
        const pasteU = easeOut(inv(t, 0.63, 0.75));
        this.pasted.style.opacity = pasteU.toFixed(3);

        const grabPt = [cardStart[0] + 19, cardStart[1] + 9];
        const dropPt = [cardEnd[0] + 19, cardEnd[1] + 9];
        let pos;
        let pulse = { press: 0, ripple: 0 };
        if (t < 0.18) {
          pos = arcPoint(tour.entryPos, grabPt, inv(t, 0, 0.18), -0.12);
        } else if (t < 0.25) {
          pos = grabPt;
          pulse = clickPulse(t, 0.18, 0.25);
        } else if (t < 0.58) {
          pos = [cx + 19, cy + 9];
          pulse = { press: 0.78, ripple: 0 };
        } else if (t < 0.68) {
          pos = dropPt;
          pulse = clickPulse(t, 0.59, 0.67);
        } else {
          pos = arcPoint(dropPt, [20.68, 3.05], inv(t, 0.72, 1), -0.14);
        }

        tour.setCursor(pos[0], pos[1], pulse);
      },
    },

    /* 6. Google Drive sync (12.6s full story: Desktop synced -> neutral Drive folder & Backups -> Web app & Phone sign-in -> same notebooks open) */
    {
      id: 'drive',
      duration: 12600,
      entryPos: [20.68, 3.05],
      init(panel, tour) {
        this.shelf = panel.querySelector('.drive-shelf');
        this.badge = panel.querySelector('.sync-badge');
        this.badgeText = panel.querySelector('.sync-text');
        this.browser = panel.querySelector('.drive-browser');
        this.bkCard = panel.querySelector('.drive-bk-card');
        this.bkNav = panel.querySelector('.drive-nav-bk');
        this.bkDrawer = panel.querySelector('.drive-backups-drawer');
        this.webWin = panel.querySelector('.web-win');
        this.webShelf = panel.querySelector('.web-shelf');
        this.webOpen = panel.querySelector('.web-open');
        this.webHl = panel.querySelector('.web-hl');
        this.webAcct = panel.querySelector('.web-acct');
        this.signinCard = panel.querySelector('.signin-card');
        this.signinPick = panel.querySelector('.signin-pick');
        this.phoneSignin = tour.phoneEl.querySelector('.phone-signin');
        this.phoneSigninAcct = tour.phoneEl.querySelector('.phone-signin-acct');
        this.phoneShelf = tour.phoneEl.querySelector('.phone-shelf');
        this.phonePdf = tour.phoneEl.querySelector('.phone-pdf');
        this.phoneHl = tour.phoneEl.querySelector('.phone-hl');
      },
      render(t, _panel, tour) {
        // Phone comes forward during sign-in + phone open, or when manually focused
        const autoPhone = t >= 0.80 && t < 0.96;
        const phoneFront = tour.manualFocus !== null ? tour.manualFocus === 'phone' : autoPhone;
        tour.setPhoneFocus(phoneFront);

        // Beat 1 [0.00..0.22]: Desktop PDF -> Library synced (cloud badge)
        const shelfVisible = easeInOut(inv(t, 0.08, 0.14));
        this.shelf.style.opacity = shelfVisible.toFixed(3);

        const badgeOp = easeOut(inv(t, 0.11, 0.16)) * (1 - easeInOut(inv(t, 0.22, 0.26)));
        this.badge.style.opacity = badgeOp.toFixed(3);
        this.badge.style.transform = `translateY(${lerp(8, 0, badgeOp).toFixed(2)}px)`;
        if (this.badgeText.textContent !== 'Synced to Google Drive') {
          this.badgeText.textContent = 'Synced to Google Drive';
        }

        // Beat 2 [0.22..0.48]: Neutral Drive folder view ("StudyNotes" with notebooks, PDFs & "Backups" dated backups)
        const brIn = easeOut(inv(t, 0.22, 0.27));
        const brOut = easeInOut(inv(t, 0.45, 0.49));
        const brOp = brIn * (1 - brOut);
        this.browser.style.opacity = brOp.toFixed(3);
        this.browser.style.transform = `translate3d(0, ${(lerp(5, 0, brIn) + brOut * 4).toFixed(2)}%, 0) scale(${(lerp(0.96, 1, brIn) - brOut * 0.03).toFixed(4)})`;

        const bkOn = t >= 0.34 && t < 0.48;
        this.bkCard.classList.toggle('is-picked', bkOn);
        this.bkNav.classList.toggle('is-on', bkOn);
        const bkDrawOp = easeOut(inv(t, 0.34, 0.38)) * (1 - brOut);
        this.bkDrawer.style.opacity = bkDrawOp.toFixed(3);
        this.bkDrawer.style.transform = `translateY(${lerp(10, 0, bkDrawOp).toFixed(1)}px)`;

        // Beat 3 [0.49..0.74]: Browser window with real Web app + Phone open -> "Continue with Google" (student@example.com)
        const webIn = easeOut(inv(t, 0.49, 0.54));
        this.webWin.style.opacity = webIn.toFixed(3);
        this.webWin.style.transform = `translate3d(0, ${lerp(5, 0, webIn).toFixed(2)}%, 0) scale(${lerp(0.96, 1, webIn).toFixed(4)})`;

        const signInOp = easeOut(inv(t, 0.51, 0.55)) * (1 - easeInOut(inv(t, 0.69, 0.73)));
        this.signinCard.style.opacity = signInOp.toFixed(3);
        this.signinCard.style.transform = `translate(-50%,-50%) scale(${lerp(0.94, 1, signInOp).toFixed(4)})`;

        const pickOp = easeOut(inv(t, 0.60, 0.64)) * (1 - easeInOut(inv(t, 0.69, 0.73)));
        this.signinPick.style.opacity = pickOp.toFixed(3);
        this.signinPick.style.transform = `translateY(${lerp(6, 0, pickOp).toFixed(1)}px)`;

        const acctOp = easeOut(inv(t, 0.70, 0.75));
        this.webAcct.style.opacity = acctOp.toFixed(3);

        // Phone sign-in card mirrors web sign-in, then clears as notebooks appear
        const phSignOp = easeOut(inv(t, 0.52, 0.57)) * (1 - easeInOut(inv(t, 0.70, 0.74)));
        this.phoneSignin.style.opacity = phSignOp.toFixed(3);
        this.phoneSigninAcct.style.opacity = easeOut(inv(t, 0.63, 0.67)).toFixed(3);

        // Beat 4 [0.73..1.00]: Same notebooks appear on BOTH web app & phone, then Waves and sound opens!
        const webShelfOp = easeOut(inv(t, 0.72, 0.77));
        const webOpenOp = easeOut(inv(t, 0.83, 0.88));
        const webHlU = t < 0.89 ? 0 : easeInOut(inv(t, 0.89, 0.96));
        this.webShelf.style.opacity = webShelfOp.toFixed(3);
        this.webOpen.style.opacity = webOpenOp.toFixed(3);
        this.webHl.style.opacity = (webOpenOp > 0.1 && webHlU > 0 ? webOpenOp : 0).toFixed(3);
        this.webHl.style.transform = `scaleX(${webHlU.toFixed(3)})`;

        const pShelfOp = easeOut(inv(t, 0.74, 0.79));
        const pOpenOp = easeOut(inv(t, 0.85, 0.90));
        const pHlU = t < 0.90 ? 0 : easeInOut(inv(t, 0.90, 0.96));
        this.phoneShelf.style.opacity = pShelfOp.toFixed(3);
        this.phonePdf.style.opacity = pOpenOp.toFixed(3);
        this.phonePdf.style.transform = `scale(${lerp(0.96, 1, pOpenOp).toFixed(4)})`;
        this.phoneHl.style.opacity = (pOpenOp > 0.1 && pHlU > 0 ? pOpenOp : 0).toFixed(3);
        this.phoneHl.style.transform = `scaleX(${pHlU.toFixed(3)})`;

        // Single continuous cursor choreography across desktop -> Drive Backups -> Continue with Google -> account -> open notebook
        const dClose = tour.desktopToStage(19.5, 3.2, phoneFront);
        const dCloud = tour.desktopToStage(89.5, 10.2, phoneFront);
        const dBackups = tour.desktopToStage(34.5, 29.0, phoneFront);
        const dSignBtn = tour.desktopToStage(50.0, 56.5, phoneFront);
        const dSignAcct = tour.desktopToStage(50.0, 67.5, phoneFront);
        const dWebWaves = tour.desktopToStage(36.0, 35.0, phoneFront);
        const pWaves = tour.phoneToStage(82.0, 29.0, phoneFront);
        const pSettle = tour.phoneToStage(52.0, 44.5, phoneFront);

        let pos;
        let pulse = { press: 0, ripple: 0 };
        if (t < 0.06) {
          pos = arcPoint(tour.entryPos, dClose, inv(t, 0, 0.06), 0.12);
        } else if (t < 0.10) {
          pos = dClose; pulse = clickPulse(t, 0.06, 0.10);
        } else if (t < 0.16) {
          pos = arcPoint(dClose, dCloud, inv(t, 0.10, 0.16), -0.10);
        } else if (t < 0.21) {
          pos = dCloud; pulse = clickPulse(t, 0.16, 0.20);
        } else if (t < 0.31) {
          pos = arcPoint(dCloud, dBackups, inv(t, 0.21, 0.31), 0.14);
        } else if (t < 0.36) {
          pos = dBackups; pulse = clickPulse(t, 0.31, 0.36);
        } else if (t < 0.54) {
          pos = arcPoint(dBackups, dSignBtn, inv(t, 0.40, 0.54), 0.12);
        } else if (t < 0.60) {
          pos = dSignBtn; pulse = clickPulse(t, 0.54, 0.60);
        } else if (t < 0.65) {
          pos = arcPoint(dSignBtn, dSignAcct, inv(t, 0.60, 0.65), 0.08);
        } else if (t < 0.70) {
          pos = dSignAcct; pulse = clickPulse(t, 0.65, 0.70);
        } else if (t < 0.79) {
          pos = arcPoint(dSignAcct, dWebWaves, inv(t, 0.71, 0.79), -0.14);
        } else if (t < 0.84) {
          pos = dWebWaves; pulse = clickPulse(t, 0.79, 0.84);
        } else if (t < 0.88) {
          pos = arcPoint(dWebWaves, pWaves, inv(t, 0.84, 0.88), -0.12);
        } else if (t < 0.91) {
          pos = pWaves; pulse = clickPulse(t, 0.88, 0.91);
        } else {
          pos = arcPoint(pWaves, pSettle, inv(t, 0.91, 0.99), 0.10);
        }

        tour.setCursor(pos[0], pos[1], pulse);
      },
    },
  ];

  /* ---------------- Pro Tour Scenes (Always Black Theme, 5 scenes) ---------------- */
  // Right edge (% of stage) of each dictated word in pro-voice-done, per line, measured in the app.
  const DICTATION_LINES = [
    { top: 31.2, bottom: 34.4, left: 26.5, ends: [31.07, 34.96, 36.42, 37.36, 42.33, 45.44, 50.07, 51.99] },
    { top: 34.4, bottom: 37.3, left: 27.3, ends: [28.43, 32.19, 37.95, 40.96, 41.9, 45.67, 49.01] },
    { top: 37.3, bottom: 40.4, left: 27.3, ends: [31.16, 34.99, 37.36, 41.65, 43.25, 49.25] },
  ];
  const DICTATION_COUNT = DICTATION_LINES.reduce((n, l) => n + l.ends.length, 0);

  // Crop helper for flying a review-dialog tile smoothly across the 1280x760 stage
  function placeCropTile(el, srcRect, dstRect, opacity, stageW, stageH, readOp = 0) {
    el.style.opacity = opacity.toFixed(3);
    if (opacity <= 0.004) return;
    const x = (dstRect.x / 100) * stageW;
    const y = (dstRect.y / 100) * stageH;
    const w = (dstRect.w / 100) * stageW;
    const h = (dstRect.h / 100) * stageH;
    el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    el.style.width = `${w.toFixed(1)}px`;
    el.style.height = `${h.toFixed(1)}px`;
    const img = el.firstElementChild;
    const scaleX = w / ((srcRect.w / 100) * stageW);
    const scaleY = h / ((srcRect.h / 100) * stageH);
    img.style.width = `${(stageW * scaleX).toFixed(1)}px`;
    img.style.height = `${(stageH * scaleY).toFixed(1)}px`;
    img.style.left = `${(-(srcRect.x / 100) * stageW * scaleX).toFixed(1)}px`;
    img.style.top = `${(-(srcRect.y / 100) * stageH * scaleY).toFixed(1)}px`;
    const badge = el.querySelector('.fly-read');
    if (badge) badge.style.opacity = readOp.toFixed(3);
  }

  function lerpRect(a, b, u, liftY = 0) {
    const t = easeInOut(clamp(u));
    return {
      x: lerp(a.x, b.x, t),
      y: lerp(a.y, b.y, t) - Math.sin(t * Math.PI) * liftY,
      w: lerp(a.w, b.w, t),
      h: lerp(a.h, b.h, t),
    };
  }

  const proScenes = [
    /* Pro 1: Voice to text (as before) */
    {
      id: 'voice',
      duration: 6000,
      entryPos: [54, 48],
      init(panel) {
        this.recImg = panel.querySelector('.voice-rec');
        this.lineImgs = [...panel.querySelectorAll('.voice-line')];
        this.doneImg = panel.querySelector('.voice-done');
        this.lastCount = -1;
      },
      render(t, _panel, tour) {
        const micBtn = [81.77, 8.55];
        const pageRest = [46, 56];

        // click the mic: it lights and the recording bar appears; click again: the bar goes
        this.recImg.style.opacity = easeInOut(inv(t, 0.21, 0.25)).toFixed(3);
        this.doneImg.style.opacity = easeInOut(inv(t, 0.83, 0.88)).toFixed(3);

        // the words stream onto the page one by one (cut from the real result)
        const count = Math.floor(inv(t, 0.3, 0.78) * DICTATION_COUNT + 0.0001);
        if (count !== this.lastCount) {
          this.lastCount = count;
          let left = count;
          DICTATION_LINES.forEach((line, i) => {
            const shown = Math.min(left, line.ends.length);
            left -= shown;
            this.lineImgs[i].style.clipPath = shown
              ? `inset(${line.top}% ${(100 - line.ends[shown - 1] - 0.15).toFixed(2)}% ${(100 - line.bottom).toFixed(2)}% ${line.left}%)`
              : '';
          });
        }

        let pos;
        let pulse = { press: 0, ripple: 0 };
        if (t < 0.17) {
          pos = arcPoint(tour.entryPos, micBtn, inv(t, 0, 0.17), -0.14);
        } else if (t < 0.25) {
          pos = micBtn; pulse = clickPulse(t, 0.17, 0.25);
        } else if (t < 0.72) {
          pos = arcPoint(micBtn, pageRest, inv(t, 0.26, 0.48), 0.14);
        } else if (t < 0.79) {
          pos = arcPoint(pageRest, micBtn, inv(t, 0.72, 0.79), -0.12);
        } else if (t < 0.86) {
          pos = micBtn; pulse = clickPulse(t, 0.79, 0.86);
        } else {
          pos = arcPoint(micBtn, [52.15, 14.58], inv(t, 0.86, 1), 0.1);
        }

        tour.setCursor(pos[0], pos[1], pulse);
      },
    },

    /* Pro 2: Text from scans (real app: frame lines on a photo -> text boxes -> edit -> same look as the scan) */
    {
      id: 'scans',
      duration: 11000,
      entryPos: [52.15, 14.58],
      init(panel) {
        this.zoom = panel.querySelector('.scan-zoom');
        this.lassoRect = panel.querySelector('.scan-lasso-rect');
        this.boxes = panel.querySelector('.scan-boxes');
        this.areaImg = panel.querySelector('.scan-area-img');
        this.selectImg = panel.querySelector('.scan-select-img');
        this.editedImg = panel.querySelector('.scan-edited-img');
        this.doneImg = panel.querySelector('.scan-done-img');
        this.reading = panel.querySelector('.scan-reading');
        this.note = panel.querySelector('.scan-note');
      },
      render(t, _panel, tour) {
        // coordinates measured in the real app (1280 x 760)
        const pChip = [52.15, 14.6];
        const area = { x: 24.47, y: 42.33, w: 42.42, h: 15.31 };
        const dragA = [area.x, area.y];
        const dragB = [area.x + area.w, area.y + area.h];
        const pWord = [36.6, 45.85];
        const pOut = [80, 62];
        const pRest = [62, 70];

        // 1. Frame the four instruction lines with "Text area" [0.12..0.28]
        const dragU = easeInOut(inv(t, 0.12, 0.28));
        this.lassoRect.style.opacity = (easeOut(inv(t, 0.12, 0.14)) * (1 - easeInOut(inv(t, 0.36, 0.40)))).toFixed(3);
        this.lassoRect.style.width = (dragU * area.w).toFixed(2) + '%';
        this.lassoRect.style.height = (dragU * area.h).toFixed(2) + '%';

        // 2. Recognising (on the device) [0.29..0.37], then text boxes [0.36..]
        const readOp = easeOut(inv(t, 0.29, 0.31)) * (1 - easeInOut(inv(t, 0.35, 0.37)));
        this.reading.style.opacity = readOp.toFixed(3);
        this.reading.style.transform = 'translateX(-50%) scale(' + lerp(0.94, 1, readOp).toFixed(3) + ')';
        this.areaImg.style.opacity = easeOut(inv(t, 0.36, 0.40)).toFixed(3);
        this.boxes.style.opacity = (easeOut(inv(t, 0.37, 0.40)) * (1 - easeInOut(inv(t, 0.47, 0.51)))).toFixed(3);

        // 3. Double-click the room, type the new one [0.55..0.70]
        this.selectImg.style.opacity = easeOut(inv(t, 0.56, 0.58)).toFixed(3);
        this.editedImg.style.opacity = easeOut(inv(t, 0.64, 0.68)).toFixed(3);

        // 4. Click away: the line keeps the photo's look [0.73..]
        this.doneImg.style.opacity = easeOut(inv(t, 0.74, 0.77)).toFixed(3);

        // 5. Zoom in to compare with the lines around it [0.79..0.95]
        const z = easeInOut(inv(t, 0.79, 0.86)) * (1 - easeInOut(inv(t, 0.95, 1)));
        this.zoom.style.transform = 'scale(' + (1 + z * 1.15).toFixed(4) + ')';
        const noteOp = easeOut(inv(t, 0.84, 0.87)) * (1 - easeInOut(inv(t, 0.95, 0.99)));
        this.note.style.opacity = noteOp.toFixed(3);
        this.note.style.transform = 'translateX(-50%) translateY(' + lerp(8, 0, noteOp).toFixed(1) + 'px)';

        let pos;
        let pulse = { press: 0, ripple: 0 };
        if (t < 0.06) {
          pos = arcPoint(tour.entryPos, pChip, inv(t, 0, 0.06), 0.1);
        } else if (t < 0.09) {
          pos = pChip; pulse = clickPulse(t, 0.06, 0.09);
        } else if (t < 0.12) {
          pos = arcPoint(pChip, dragA, inv(t, 0.09, 0.12), 0.15);
        } else if (t < 0.28) {
          pos = [lerp(dragA[0], dragB[0], dragU), lerp(dragA[1], dragB[1], dragU)];
          pulse = { press: 0.78, ripple: 0 };
        } else if (t < 0.46) {
          pos = dragB;
        } else if (t < 0.52) {
          pos = arcPoint(dragB, pWord, inv(t, 0.46, 0.52), -0.14);
        } else if (t < 0.58) {
          pos = pWord;
          pulse = t < 0.55 ? clickPulse(t, 0.52, 0.55) : clickPulse(t, 0.55, 0.58);
        } else if (t < 0.70) {
          pos = pWord;
        } else if (t < 0.73) {
          pos = arcPoint(pWord, pOut, inv(t, 0.70, 0.73), 0.12);
        } else if (t < 0.76) {
          pos = pOut; pulse = clickPulse(t, 0.73, 0.76);
        } else {
          pos = arcPoint(pOut, pRest, inv(t, 0.76, 0.84), 0.1);
        }
        // the cursor stays put while the view zooms
        tour.setCursor(pos[0], pos[1], pulse);
      },
    },

    /* Pro 3: Your AI (Settings -> AI assistant: a local model on this computer, a model is picked) */
    {
      id: 'ai',
      duration: 8000,
      entryPos: [62, 70],
      init(panel) {
        this.details = panel.querySelector('.ai-details-img');
        this.pick = panel.querySelector('.ai-pick-img');
        this.picked = panel.querySelector('.ai-picked-img');
        this.slogan = panel.querySelector('.ai-slogan');
      },
      render(t, _panel, tour) {
        const pLocal = [32.6, 66.4];
        const pModel = [39.6, 63.3];
        const pOption = [37.5, 78.1];
        const pRest = [60, 84];

        const sl = easeOut(inv(t, 0.06, 0.14));
        this.slogan.style.opacity = sl.toFixed(3);
        this.slogan.style.transform = 'translateY(' + lerp(10, 0, sl).toFixed(1) + 'px)';

        // the list scrolls to the local model's details [0.30..0.36]
        const d = easeInOut(inv(t, 0.30, 0.36));
        this.details.style.opacity = d.toFixed(3);
        this.details.style.transform = 'translateY(' + lerp(4, 0, d).toFixed(2) + '%)';
        this.pick.style.opacity = easeOut(inv(t, 0.50, 0.53)).toFixed(3);
        this.picked.style.opacity = easeOut(inv(t, 0.67, 0.70)).toFixed(3);

        let pos;
        let pulse = { press: 0, ripple: 0 };
        if (t < 0.22) {
          pos = arcPoint(tour.entryPos, pLocal, inv(t, 0, 0.22), -0.1);
        } else if (t < 0.29) {
          pos = pLocal; pulse = clickPulse(t, 0.25, 0.29);
        } else if (t < 0.46) {
          pos = arcPoint(pLocal, pModel, inv(t, 0.36, 0.46), 0.12);
        } else if (t < 0.51) {
          pos = pModel; pulse = clickPulse(t, 0.47, 0.51);
        } else if (t < 0.63) {
          pos = arcPoint(pModel, pOption, inv(t, 0.54, 0.63), -0.12);
        } else if (t < 0.68) {
          pos = pOption; pulse = clickPulse(t, 0.64, 0.68);
        } else {
          pos = arcPoint(pOption, pRest, inv(t, 0.72, 0.85), 0.1);
        }
        tour.setCursor(pos[0], pos[1], pulse);
      },
    },

    /* Pro 4: AI chat (ask the AI panel -> answer -> Apply puts the summary on a new page) */
    {
      id: 'chat',
      duration: 10000,
      entryPos: [60, 84],
      init(panel) {
        this.typed = panel.querySelector('.chat-typed-img');
        this.working = panel.querySelector('.chat-working-img');
        this.answer = panel.querySelector('.chat-answer-img');
        this.applied = panel.querySelector('.chat-applied-img');
        // the answer comes in whole lines: one strip of the answer shot per line (measured in the app)
        const tops = [[59.03, 2.42], [61.79, 2.42], [64.55, 2.42], [67.32, 2.42], [70.08, 2.42], [74.05, 2.42], [77.42, 2.32],
          [79.82, 2.32], [83, 2.32], [85.39, 2.32], [88.58, 2.32], [90.97, 2.32], [94.95, 4.47]];
        const cuts = [57.6, ...tops.slice(1).map(([y], i) => (tops[i][0] + tops[i][1] + y) / 2), 100];
        this.lines = tops.map((_, i) => {
          const img = this.answer.cloneNode();
          img.className = 'layer-img chat-line';
          img.alt = '';
          img.style.clipPath = 'inset(' + cuts[i].toFixed(2) + '% 0 ' + (100 - cuts[i + 1]).toFixed(2) + '% 72%)';
          panel.insertBefore(img, this.applied);
          return img;
        });
      },
      render(t, _panel, tour) {
        const prompt = { x: 73.03, y: 35.89, w: 25.88, h: 10.05 };
        const pPrompt = [80, 40];
        const pSend = [96.5, 53.8];
        const pApply = [75.6, 97.1];
        const pRest = [46, 60];

        // typing: the typed shot shows inside the prompt box, letter by letter (left to right)
        const typeU = inv(t, 0.14, 0.34);
        if (t < 0.14) this.typed.style.opacity = '0';
        else {
          this.typed.style.opacity = '1';
          const right = prompt.x + prompt.w * typeU;
          this.typed.style.clipPath = typeU >= 1 ? 'none'
            : 'inset(' + prompt.y.toFixed(2) + '% ' + (100 - right).toFixed(2) + '% ' + (100 - prompt.y - prompt.h).toFixed(2) + '% ' + prompt.x.toFixed(2) + '%)';
        }
        this.working.style.opacity = (easeOut(inv(t, 0.42, 0.44)) * (1 - easeOut(inv(t, 0.545, 0.555)))).toFixed(3);
        // the answer appears line by line, each line whole
        const n = this.lines.length;
        this.lines.forEach((img, i) => {
          const at = 0.55 + (0.17 * i) / n;
          img.style.opacity = easeOut(inv(t, at, at + 0.014)).toFixed(3);
        });
        this.applied.style.opacity = easeOut(inv(t, 0.82, 0.86)).toFixed(3);

        let pos;
        let pulse = { press: 0, ripple: 0 };
        if (t < 0.09) {
          pos = arcPoint(tour.entryPos, pPrompt, inv(t, 0, 0.09), 0.12);
        } else if (t < 0.13) {
          pos = pPrompt; pulse = clickPulse(t, 0.09, 0.13);
        } else if (t < 0.36) {
          pos = pPrompt;
        } else if (t < 0.40) {
          pos = arcPoint(pPrompt, pSend, inv(t, 0.36, 0.40), -0.12);
        } else if (t < 0.44) {
          pos = pSend; pulse = clickPulse(t, 0.40, 0.44);
        } else if (t < 0.78) {
          pos = arcPoint(pSend, pApply, inv(t, 0.70, 0.78), 0.12);
        } else if (t < 0.82) {
          pos = pApply; pulse = clickPulse(t, 0.78, 0.82);
        } else {
          pos = arcPoint(pApply, pRest, inv(t, 0.84, 0.96), -0.1);
        }
        tour.setCursor(pos[0], pos[1], pulse);
      },
    },

    /* Pro 3: Study session (15s full story: start -> neutral tutor -> Ctrl+drag & right-click -> review -> Claude writes notes) */
    {
      id: 'study',
      duration: 18600,
      entryPos: [46, 60],
      init(panel) {
        this.menuImg = panel.querySelector('.study-menu-img');
        this.tutorWin = panel.querySelector('.tutor-win');
        this.tutorScroll = panel.querySelector('.tutor-scroll');
        this.tutorBody = panel.querySelector('.tutor-body');
        this.tutorDef = panel.querySelector('.tutor-def');
        this.wikiWin = panel.querySelector('.wiki-win');
        this.wikiScroll = panel.querySelector('.wiki-scroll');
        this.wikiBody = panel.querySelector('.wiki-body');
        this.wikiList = panel.querySelector('.wiki-list');
        this.wikiSel = panel.querySelector('.wiki-sel');
        this.readerWin = panel.querySelector('.reader-win');
        this.readerBody = panel.querySelector('.reader-body');
        this.readerHit = panel.querySelector('.reader-hit');
        this.readerSel = panel.querySelector('.reader-sel');
        this.tutorDiag = panel.querySelector('.tutor-diag');
        this.tutorSel = panel.querySelector('.tutor-sel-box');
        this.tutorRClick = panel.querySelector('.tutor-rclick-ring');
        this.hud = panel.querySelector('.study-hud');
        this.hudCount = panel.querySelector('.study-hud-count');
        this.ctrlKey = panel.querySelector('.study-ctrl');
        this.rmouse = panel.querySelector('.study-rmouse');
        this.flyCap = panel.querySelector('.study-fly-cap');

        this.rev0 = panel.querySelector('.study-rev-0');
        this.rev1 = panel.querySelector('.study-rev-1');
        this.rev2 = panel.querySelector('.study-rev-2');
        this.claudeRing = panel.querySelector('.study-claude-ring');

        this.pageBlank = panel.querySelector('.study-page-blank');
        this.revPic = panel.querySelector('.study-reveal-pic');
        this.revDef = panel.querySelector('.study-reveal-def');
        this.revList = panel.querySelector('.study-reveal-list');
        this.pageFinal = panel.querySelector('.study-page-final');

        this.flyPic = panel.querySelector('.fly-pic');
        this.flyDef = panel.querySelector('.fly-def');
        this.flyList = panel.querySelector('.fly-list');
      },
      render(t, panel, tour) {
        const ms = t * 18600;
        const BROWSE_END = 11550;
        // before the browsing and after it the earlier 15 s timeline plays (shifted by 3.6 s)
        if (ms < 1950) this.renderStory(ms / 15000, panel, tour);
        else if (ms >= BROWSE_END) this.renderStory((ms - 3600) / 15000, panel, tour);
        else {
          this.renderStory(0.13, panel, tour);
          this.renderBrowse(ms, panel, tour);
        }
        if (ms >= BROWSE_END || ms < 1950) { this.wikiWin.style.opacity = '0'; this.readerWin.style.opacity = '0'; }
        const count = ms < 4800 ? 0 : ms < 6300 ? 1 : ms < 9300 ? 2 : ms < 11400 ? 3 : 4;
        if (this.hudCount.textContent !== String(count)) this.hudCount.textContent = String(count);
      },

      // Two sites and a PDF reader: Ctrl+drag and right-click, every capture counted
      renderBrowse(ms, panel, tour) {
        const W = tour.viewW;
        const H = tour.viewH;
        const stage = panel.getBoundingClientRect();
        const rectOf = (el, pad = 0) => {
          const b = el.getBoundingClientRect();
          return {
            x: (b.left - stage.left) / stage.width * 100 - pad,
            y: (b.top - stage.top) / stage.height * 100 - pad * 1.6,
            w: b.width / stage.width * 100 + pad * 2,
            h: b.height / stage.height * 100 + pad * 3.2,
          };
        };
        const frameIn = (sel, bodyEl, box, u, op) => {
          const body = rectOf(bodyEl);
          sel.style.left = ((box.x - body.x) / body.w * 100).toFixed(2) + '%';
          sel.style.top = ((box.y - body.y) / body.h * 100).toFixed(2) + '%';
          sel.style.width = (box.w * u / body.w * 100).toFixed(2) + '%';
          sel.style.height = (box.h * u / body.h * 100).toFixed(2) + '%';
          sel.style.opacity = op.toFixed(3);
        };
        const win = (el, inA, inB, outA, outB) => {
          const a = easeOut(inv(ms, inA, inB));
          const b = easeInOut(inv(ms, outA, outB));
          el.style.opacity = (a * (1 - b)).toFixed(3);
          el.style.transform = 'translate3d(' + (lerp(6, 0, a) - b * 6).toFixed(2) + '%, ' + lerp(3, 0, a).toFixed(2) + '%, 0) scale(' + lerp(0.97, 1, a).toFixed(3) + ')';
        };

        // windows: tutor site, encyclopedia site, PDF reader
        win(this.tutorWin, 1950, 2500, 6600, 7000);
        win(this.wikiWin, 6900, 7400, 9500, 9900);
        win(this.readerWin, 9800, 10300, 11150, 11550);
        this.tutorScroll.style.transform = 'translate3d(0, ' + (-easeInOut(inv(ms, 2700, 3500)) * 12).toFixed(2) + '%, 0)';
        this.wikiScroll.style.transform = 'translate3d(0, ' + (-easeInOut(inv(ms, 7500, 8100)) * 24).toFixed(2) + '%, 0)';

        const defBox = rectOf(this.tutorDef, 0.3);
        const diagBox = rectOf(this.tutorDiag, 0.3);
        const listBox = rectOf(this.wikiList, 0.3);
        const hitBox = rectOf(this.readerHit, 0.3);
        const pDiag = [diagBox.x + diagBox.w * 0.5, diagBox.y + diagBox.h * 0.5];
        const start = box => [box.x, box.y];
        const end = box => [box.x + box.w, box.y + box.h];

        // Ctrl + drag on the tutor site, the encyclopedia and in the PDF reader
        const ctrlOp = Math.max(
          easeOut(inv(ms, 3400, 3600)) * (1 - easeInOut(inv(ms, 4500, 4800))),
          easeOut(inv(ms, 8000, 8200)) * (1 - easeInOut(inv(ms, 9000, 9300))),
          easeOut(inv(ms, 10200, 10400)) * (1 - easeInOut(inv(ms, 11100, 11400))));
        this.ctrlKey.style.opacity = ctrlOp.toFixed(3);
        const u1 = easeInOut(inv(ms, 3600, 4300));
        const u3 = easeInOut(inv(ms, 8200, 8900));
        const u4 = easeInOut(inv(ms, 10400, 11000));
        frameIn(this.tutorSel, this.tutorBody, defBox, u1, easeOut(inv(ms, 3600, 3650)) * (1 - easeInOut(inv(ms, 4400, 4700))));
        frameIn(this.wikiSel, this.wikiBody, listBox, u3, easeOut(inv(ms, 8200, 8250)) * (1 - easeInOut(inv(ms, 9000, 9300))));
        frameIn(this.readerSel, this.readerBody, hitBox, u4, easeOut(inv(ms, 10400, 10450)) * (1 - easeInOut(inv(ms, 11100, 11400))));

        // Right-click captures the diagram
        const rOp = easeOut(inv(ms, 5000, 5300)) * (1 - easeInOut(inv(ms, 6000, 6300)));
        this.rmouse.style.left = (diagBox.x + diagBox.w + 1.2).toFixed(2) + '%';
        this.rmouse.style.top = (pDiag[1] - 3).toFixed(2) + '%';
        this.rmouse.style.opacity = rOp.toFixed(3);
        this.rmouse.style.transform = 'scale(' + lerp(0.92, 1, rOp).toFixed(3) + ')';
        const body = rectOf(this.tutorBody);
        this.tutorRClick.style.left = ((diagBox.x - body.x) / body.w * 100).toFixed(2) + '%';
        this.tutorRClick.style.top = ((diagBox.y - body.y) / body.h * 100).toFixed(2) + '%';
        this.tutorRClick.style.width = (diagBox.w / body.w * 100).toFixed(2) + '%';
        this.tutorRClick.style.height = (diagBox.h / body.h * 100).toFixed(2) + '%';
        this.tutorRClick.style.opacity = (easeOut(inv(ms, 5500, 5650)) * (1 - easeInOut(inv(ms, 5900, 6200)))).toFixed(3);

        // every capture flies into the counter
        const flight = [[defBox, 4300, 4900], [diagBox, 5800, 6400], [listBox, 8900, 9400], [hitBox, 11000, 11500]]
          .find(([, from, to]) => ms > from && ms < to);
        if (flight) {
          const [box, from, to] = flight;
          const raw = inv(ms, from, to);
          const u = easeInOut(raw);
          this.flyCap.style.opacity = Math.sin(raw * Math.PI).toFixed(3);
          this.flyCap.style.transform = 'translate3d(' + (lerp(box.x + box.w * 0.4, 86, u) / 100 * W).toFixed(1) + 'px, ' + (lerp(box.y + box.h * 0.3, 3.5, u) / 100 * H).toFixed(1) + 'px, 0) scale(' + lerp(1, 0.25, u).toFixed(3) + ')';
        } else {
          this.flyCap.style.opacity = '0';
        }

        const pStudyItem = [80.8, 89.1];
        const pFinish = [93.2, 4.4];
        let pos;
        let pulse = { press: 0, ripple: 0 };
        if (ms < 3600) pos = arcPoint(pStudyItem, start(defBox), inv(ms, 1950, 3550), -0.12);
        else if (ms < 4300) { pos = [defBox.x + defBox.w * u1, defBox.y + defBox.h * u1]; pulse = { press: 0.8, ripple: 0 }; }
        else if (ms < 5450) pos = arcPoint(end(defBox), pDiag, inv(ms, 4500, 5400), 0.12);
        else if (ms < 5800) { pos = pDiag; pulse = clickPulse(ms, 5450, 5750); }
        else if (ms < 8200) pos = arcPoint(pDiag, start(listBox), inv(ms, 6400, 8150), -0.1);
        else if (ms < 8900) { pos = [listBox.x + listBox.w * u3, listBox.y + listBox.h * u3]; pulse = { press: 0.8, ripple: 0 }; }
        else if (ms < 10400) pos = arcPoint(end(listBox), start(hitBox), inv(ms, 9300, 10350), 0.12);
        else if (ms < 11000) { pos = [hitBox.x + hitBox.w * u4, hitBox.y + hitBox.h * u4]; pulse = { press: 0.8, ripple: 0 }; }
        else pos = arcPoint(end(hitBox), pFinish, inv(ms, 11050, 11550), -0.14);
        tour.setCursor(pos[0], pos[1], pulse);
      },

      // The earlier 15 s timeline (t of 15 s): start, review dialog and Claude writing the notes
      renderStory(t, panel, tour) {
        const W = tour.viewW;
        const H = tour.viewH;

        const pMore = [98.09, 8.55];
        const pStudyItem = [80.8, 89.1];
        const pChatMid = [48, 44];
        const pFinish = [93.2, 4.4];
        const pSw1 = [25.65, 52.35];
        const pSw2 = [25.65, 67.67];
        const pClaude = [71.16, 85.87];
        const pSettle = [46, 54];

        // 1. Start session: open More menu [0.04..0.11]
        const menuOp = easeOut(inv(t, 0.04, 0.06)) * (1 - easeInOut(inv(t, 0.10, 0.12)));
        this.menuImg.style.opacity = menuOp.toFixed(3);

        // Floating Study session HUD visible [0.10..0.56]
        const hudOp = easeOut(inv(t, 0.10, 0.13)) * (1 - easeInOut(inv(t, 0.54, 0.57)));
        this.hud.style.opacity = hudOp.toFixed(3);
        this.hud.style.transform = `translateY(${lerp(-6, 0, hudOp).toFixed(1)}px)`;

        // 2. Neutral TutorDesk browser slides forward [0.13..0.50]
        const tutorIn = easeOut(inv(t, 0.13, 0.18));
        const tutorOut = easeInOut(inv(t, 0.48, 0.52));
        const tutorOp = tutorIn * (1 - tutorOut);
        this.tutorWin.style.opacity = tutorOp.toFixed(3);
        this.tutorWin.style.transform = `translate3d(0, ${lerp(5, 0, tutorIn) + tutorOut * 4}%, 0) scale(${lerp(0.96, 1, tutorIn) - tutorOut * 0.03})`;

        // Scroll chat down during [0.18..0.24] so definition, list & diagram are cleanly framed
        const scrollU = easeInOut(inv(t, 0.18, 0.24));
        this.tutorScroll.style.transform = `translate3d(0, ${(-scrollU * 19).toFixed(2)}%, 0)`;

        // The frames follow the real position of the example's blocks, at every window size.
        const stage = panel.getBoundingClientRect();
        const rectOf = (el, pad = 0) => {
          const b = el.getBoundingClientRect();
          return {
            x: (b.left - stage.left) / stage.width * 100 - pad,
            y: (b.top - stage.top) / stage.height * 100 - pad * 1.6,
            w: b.width / stage.width * 100 + pad * 2,
            h: b.height / stage.height * 100 + pad * 3.2,
          };
        };
        const body = rectOf(this.tutorBody);
        const frame = (el, box, u) => {
          el.style.left = `${((box.x - body.x) / body.w * 100).toFixed(2)}%`;
          el.style.top = `${((box.y - body.y) / body.h * 100).toFixed(2)}%`;
          el.style.width = `${(box.w * u / body.w * 100).toFixed(2)}%`;
          el.style.height = `${(box.h * u / body.h * 100).toFixed(2)}%`;
        };
        const defBox = rectOf(this.tutorDef, 0.3);
        const listBox = rectOf(this.tutorDef, 0.3);
        const diagBox = rectOf(this.tutorDiag, 0.3);
        const start = box => [box.x, box.y];
        const end = box => [box.x + box.w, box.y + box.h];
        const pDiag = [diagBox.x + diagBox.w * 0.5, diagBox.y + diagBox.h * 0.5];

        // 3. Ctrl + drag captures two passages, one after the other [0.24..0.37]
        const ctrlOp = easeOut(inv(t, 0.23, 0.25)) * (1 - easeInOut(inv(t, 0.345, 0.37)));
        this.ctrlKey.style.opacity = ctrlOp.toFixed(3);
        const selU1 = easeInOut(inv(t, 0.25, 0.28));
        const selU2 = easeInOut(inv(t, 0.305, 0.335));
        const second = t >= 0.303;
        frame(this.tutorSel, second ? listBox : defBox, second ? selU2 : selU1);
        this.tutorSel.style.opacity = (second
          ? easeOut(inv(t, 0.305, 0.31)) * (1 - easeInOut(inv(t, 0.34, 0.36)))
          : easeOut(inv(t, 0.25, 0.255)) * (1 - easeInOut(inv(t, 0.285, 0.30)))).toFixed(3);

        // 4. Right-click captures the diagram [0.39..0.47]
        const rmouseOp = easeOut(inv(t, 0.38, 0.41)) * (1 - easeInOut(inv(t, 0.46, 0.49)));
        this.rmouse.style.left = `${(diagBox.x + diagBox.w + 1.2).toFixed(2)}%`;
        this.rmouse.style.top = `${(pDiag[1] - 3).toFixed(2)}%`;
        this.rmouse.style.opacity = rmouseOp.toFixed(3);
        this.rmouse.style.transform = `scale(${lerp(0.92, 1, rmouseOp).toFixed(3)})`;
        frame(this.tutorRClick, diagBox, 1);
        this.tutorRClick.style.opacity = (easeOut(inv(t, 0.41, 0.43)) * (1 - easeInOut(inv(t, 0.45, 0.48)))).toFixed(3);

        // Every capture flies into the counter
        const flight = [[defBox, 0.28, 0.32], [listBox, 0.335, 0.37], [diagBox, 0.43, 0.48]]
          .find(([, from, to]) => t > from && t < to);
        if (flight) {
          const [box, from, to] = flight;
          const raw = inv(t, from, to);
          const u = easeInOut(raw);
          this.flyCap.style.opacity = Math.sin(raw * Math.PI).toFixed(3);
          this.flyCap.style.transform = `translate3d(${(lerp(box.x + box.w * 0.4, 86, u) / 100 * W).toFixed(1)}px, ${(lerp(box.y + box.h * 0.3, 3.5, u) / 100 * H).toFixed(1)}px, 0) scale(${lerp(1, 0.25, u).toFixed(3)})`;
        } else {
          this.flyCap.style.opacity = '0';
        }

        // 5. Real Study session review dialog [0.56..0.77]
        const revFadeOut = 1 - easeInOut(inv(t, 0.76, 0.79));
        this.rev0.style.opacity = (easeOut(inv(t, 0.545, 0.57)) * revFadeOut).toFixed(3);
        this.rev1.style.opacity = (easeOut(inv(t, 0.63, 0.65)) * revFadeOut).toFixed(3);
        this.rev2.style.opacity = (easeOut(inv(t, 0.68, 0.70)) * revFadeOut).toFixed(3);
        const clRingOp = easeOut(inv(t, 0.72, 0.74)) * (1 - easeInOut(inv(t, 0.76, 0.79)));
        this.claudeRing.style.opacity = clRingOp.toFixed(3);

        // 6. Real Biology page + Claude writes the notes build-up (as in docs/guide/media/study-roles.webm) [0.77..1.0]
        const blankOp = easeOut(inv(t, 0.77, 0.80));
        this.pageBlank.style.opacity = blankOp.toFixed(3);

        // Tile source rects from coords.studyReview
        const srcT1 = { x: 22.72, y: 43.16, w: 17.31, h: 11.26 };
        const srcT2 = { x: 22.72, y: 58.48, w: 17.31, h: 11.26 };
        const srcT3 = { x: 40.5, y: 43.16, w: 11.43, h: 11.26 };

        // Destination rects on page & inside AI chat panel from coords.studyFinal
        const dstPic = { x: 13.59, y: 59.85, w: 32.51, h: 26.49 };
        const dstChat1 = { x: 74.0, y: 40.0, w: 11.5, h: 7.6 };
        const dstChat2 = { x: 86.2, y: 40.0, w: 11.5, h: 7.6 };
        const dstDef = { x: 13.59, y: 29.6, w: 43.78, h: 6.81 };
        const dstList = { x: 14.35, y: 45.01, w: 23.26, h: 10.66 };

        // Picture tile glides straight onto page [0.79..0.86]
        const picFly = inv(t, 0.79, 0.86);
        const picOp = picFly > 0 && picFly < 1 ? Math.sin(clamp(picFly) * Math.PI) : 0;
        placeCropTile(this.flyPic, srcT3, lerpRect(srcT3, dstPic, picFly, 5.5), picOp, W, H);
        this.revPic.style.opacity = easeOut(inv(t, 0.84, 0.87)).toFixed(3);

        // Text tiles glide into AI chat -> "Reading…" -> glide onto page as typed notes [0.83..0.96]
        const defIn = inv(t, 0.83, 0.875);
        const defOut = inv(t, 0.905, 0.945);
        if (t >= 0.83 && t <= 0.955) {
          const rect = t < 0.875 ? lerpRect(srcT1, dstChat1, defIn, 4)
            : t < 0.905 ? dstChat1
            : lerpRect(dstChat1, dstDef, defOut, 3.5);
          const op = easeOut(inv(t, 0.83, 0.845)) * (1 - easeInOut(inv(t, 0.935, 0.955)));
          const readOp = t >= 0.87 && t <= 0.91 ? 1 : 0;
          placeCropTile(this.flyDef, srcT1, rect, op, W, H, readOp);
        } else {
          this.flyDef.style.opacity = '0';
        }
        this.revDef.style.opacity = easeOut(inv(t, 0.93, 0.955)).toFixed(3);

        const listIn = inv(t, 0.845, 0.89);
        const listOut = inv(t, 0.92, 0.96);
        if (t >= 0.845 && t <= 0.97) {
          const rect = t < 0.89 ? lerpRect(srcT2, dstChat2, listIn, 4)
            : t < 0.92 ? dstChat2
            : lerpRect(dstChat2, dstList, listOut, 3.5);
          const op = easeOut(inv(t, 0.845, 0.86)) * (1 - easeInOut(inv(t, 0.95, 0.97)));
          const readOp = t >= 0.885 && t <= 0.925 ? 1 : 0;
          placeCropTile(this.flyList, srcT2, rect, op, W, H, readOp);
        } else {
          this.flyList.style.opacity = '0';
        }
        this.revList.style.opacity = easeOut(inv(t, 0.945, 0.97)).toFixed(3);
        this.pageFinal.style.opacity = easeOut(inv(t, 0.955, 0.985)).toFixed(3);

        // Single continuous cursor choreography
        let pos;
        let pulse = { press: 0, ripple: 0 };
        if (t < 0.035) {
          pos = arcPoint(tour.entryPos, pMore, inv(t, 0, 0.035), -0.14);
        } else if (t < 0.055) {
          pos = pMore; pulse = clickPulse(t, 0.035, 0.055);
        } else if (t < 0.085) {
          pos = arcPoint(pMore, pStudyItem, inv(t, 0.055, 0.085), 0.14);
        } else if (t < 0.11) {
          pos = pStudyItem; pulse = clickPulse(t, 0.085, 0.11);
        } else if (t < 0.19) {
          pos = arcPoint(pStudyItem, pChatMid, inv(t, 0.11, 0.19), -0.15);
        } else if (t < 0.25) {
          pos = arcPoint(pChatMid, start(defBox), inv(t, 0.19, 0.25), 0.12);
        } else if (t < 0.28) {
          pos = [defBox.x + defBox.w * selU1, defBox.y + defBox.h * selU1];
          pulse = { press: 0.8, ripple: 0 };
        } else if (t < 0.305) {
          pos = arcPoint(end(defBox), start(listBox), inv(t, 0.28, 0.305), 0.1);
        } else if (t < 0.335) {
          pos = [listBox.x + listBox.w * selU2, listBox.y + listBox.h * selU2];
          pulse = { press: 0.8, ripple: 0 };
        } else if (t < 0.41) {
          pos = arcPoint(end(listBox), pDiag, inv(t, 0.335, 0.41), 0.14);
        } else if (t < 0.46) {
          pos = pDiag; pulse = clickPulse(t, 0.41, 0.45);
        } else if (t < 0.53) {
          pos = arcPoint(pDiag, pFinish, inv(t, 0.46, 0.53), -0.14);
        } else if (t < 0.56) {
          pos = pFinish; pulse = clickPulse(t, 0.53, 0.56);
        } else if (t < 0.62) {
          pos = arcPoint(pFinish, pSw1, inv(t, 0.56, 0.62), 0.14);
        } else if (t < 0.65) {
          pos = pSw1; pulse = clickPulse(t, 0.62, 0.65);
        } else if (t < 0.675) {
          pos = arcPoint(pSw1, pSw2, inv(t, 0.65, 0.675), -0.12);
        } else if (t < 0.70) {
          pos = pSw2; pulse = clickPulse(t, 0.675, 0.70);
        } else if (t < 0.74) {
          pos = arcPoint(pSw2, pClaude, inv(t, 0.70, 0.74), 0.12);
        } else if (t < 0.77) {
          pos = pClaude; pulse = clickPulse(t, 0.74, 0.77);
        } else {
          pos = arcPoint(pClaude, pSettle, inv(t, 0.78, 0.95), -0.12);
        }

        tour.setCursor(pos[0], pos[1], pulse);
      },
    },
  ];

  window.__tourScenes = { mainScenes, proScenes };
})();
