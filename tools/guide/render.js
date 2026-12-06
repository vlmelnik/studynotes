/* Composite a renderer recording with the timed pointer, camera, captions and flights. */
const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d');
const { width, height } = canvas;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

function interval(keys, time) {
  const next = keys.findIndex((key) => key.time > time);
  if (next === 0) return [keys[0], keys[0], 0];
  if (next < 0) return [keys.at(-1), keys.at(-1), 0];
  const a = keys[next - 1], b = keys[next];
  return [a, b, (time - a.time) / (b.time - a.time)];
}

function pointerAt(events, time) {
  const [a, b, t] = interval(events, time);
  if (a === b) return a;
  const i = events.indexOf(a);
  const prev = events[i - 1] || a, next = events[i + 2] || b;
  const point = (axis) => {
    // Hermite interpolation rounds small turns while keeping press coordinates exact.
    const delta = Math.abs(b[axis] - a[axis]);
    const d0 = clamp((b[axis] - prev[axis]) * 0.4, -delta, delta);
    const d1 = clamp((next[axis] - a[axis]) * 0.4, -delta, delta);
    return lerp(a[axis], b[axis], ease(t)) + d0 * t * (t - 1) ** 2 + d1 * t ** 2 * (t - 1);
  };
  return { x: point('x'), y: point('y'), drawing: a.drawing };
}

function rounded(x, y, w, h, radius) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
}

const backdrop = ctx.createLinearGradient(0, 0, width, height);
backdrop.addColorStop(0, '#f3f0e9');
backdrop.addColorStop(0.52, '#dfe9f3');
backdrop.addColorStop(1, '#aebfda');
const light = ctx.createRadialGradient(width * 0.14, 0, 20, width * 0.14, 0, width * 0.8);
light.addColorStop(0, '#ffffffae');
light.addColorStop(1, '#ffffff00');

// Original SVG paths. The arrow head and the pen nib both sit on the event coordinates.
const arrowPath = new Path2D('M0 0 Q1 -1 2 0 L23 15 Q25 17 22 17 L14 18 L18 26 Q19 28 17 29 L15 30 Q13 31 12 29 L8 21 L3 27 Q1 29 1 26 Z');
const penPath = new Path2D('M0 0 Q-1 0 0 -2 L4 -11 L16 -24 Q18 -26 20 -24 L23 -21 Q25 -19 23 -17 L11 -5 Z');
const penBand = new Path2D('M4 -11 L11 -5 M14 -22 L21 -15');

function drawCursor(pointer, scale, time, events, opacity) {
  ctx.save();
  for (const press of events) {
    if (!press.click || press.time > time || time - press.time >= 0.46) continue;
    const age = (time - press.time) / 0.46;
    const p = scale(press);
    ctx.globalAlpha = opacity * (1 - age);
    ctx.beginPath();
    ctx.arc(p.x, p.y, lerp(6, 32, ease(age)), 0, 2 * Math.PI);
    ctx.fillStyle = '#4f9ef75e';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#3b84d8';
    ctx.stroke();
  }
  const pos = scale(pointer);
  ctx.globalAlpha = opacity;
  ctx.translate(pos.x, pos.y);
  const shape = pointer.drawing ? penPath : arrowPath;
  ctx.fillStyle = '#21252c';
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.4;
  ctx.lineJoin = 'round';
  ctx.shadowColor = '#151d3377';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.fill(shape);
  ctx.shadowColor = 'transparent';
  ctx.stroke(shape);
  if (pointer.drawing) {
    ctx.strokeStyle = '#b9c3cf';
    ctx.lineWidth = 0.9;
    ctx.stroke(penBand);
  }
  ctx.restore();
}

function drawCaption(keys, time) {
  if (!keys.length) return;
  const [a, b] = interval(keys, time);
  if (!a.text || time < a.time) return;
  ctx.save();
  ctx.globalAlpha = ease((time - a.time) / 0.17) * (a === b ? 1 : ease((b.time - time) / 0.16));
  ctx.font = '600 27px "Segoe UI", sans-serif';
  const w = ctx.measureText(a.text).width + 52;
  rounded((width - w) / 2, height - 90, w, 52, 26);
  ctx.fillStyle = '#102b4eed';
  ctx.shadowColor = '#142e5060';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 5;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(a.text, width / 2, height - 64);
  ctx.restore();
}

/* A flight moves a snapshot of the recording along keyed rects (app coordinates):
   { image: { at, x, y, w, h }, keys: [{ time, x, y, w, h, opacity }], lift,
     swap: { at, x, y, w, h, from, to }, shimmer: { from, to, label } }.
   The image and swap snapshots are cut from the raw recording at their times; swap
   cross-fades to the second one, and shimmer sweeps a light band over the card. */
const snapKey = ({ at, x, y, w, h }) => [at, x, y, w, h].join(':');

async function flightSnapshots(video, offset, flights) {
  const snaps = new Map();
  for (const spec of flights.flatMap(({ image, swap }) => [image, swap]).filter(Boolean)) {
    const key = snapKey(spec);
    if (snaps.has(key)) continue;
    await seek(video, offset + spec.at);
    snaps.set(key, await createImageBitmap(video, Math.round(spec.x), Math.round(spec.y), Math.round(spec.w), Math.round(spec.h)));
  }
  return snaps;
}

// Fit a snapshot into a card without stretching it.
function contain(image, x, y, w, h) {
  const fit = Math.min(w / image.width, h / image.height);
  const iw = image.width * fit, ih = image.height * fit;
  ctx.drawImage(image, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
}

function flightAt({ keys, lift = 0 }, time) {
  if (time < keys[0].time || time > keys.at(-1).time) return null;
  const [a, b, t] = interval(keys, time);
  const e = ease(t);
  const rect = {};
  for (const k of ['x', 'y', 'w', 'h']) rect[k] = lerp(a[k], b[k], e);
  const moving = a !== b && ['x', 'y', 'w', 'h'].some((k) => Math.abs(a[k] - b[k]) > 1);
  const arc = moving ? Math.sin(Math.PI * e) : 0;
  rect.y -= lift * arc;
  return { rect, arc, moving, opacity: lerp(a.opacity ?? 1, b.opacity ?? 1, t) };
}

function drawFlights(flights, snaps, time, toFrame, scale) {
  for (const flight of flights) {
    const at = flightAt(flight, time);
    if (!at || at.opacity <= 0) continue;
    const { shimmer, swap } = flight;
    const shimmering = shimmer && time >= shimmer.from && time <= shimmer.to;
    const p = toFrame(at.rect);
    const w = at.rect.w * scale, h = at.rect.h * scale, r = 7 * scale;
    ctx.save();
    ctx.globalAlpha = at.opacity;
    rounded(p.x, p.y, w, h, r);
    ctx.fillStyle = '#fff';
    ctx.shadowColor = '#18305a55';
    ctx.shadowBlur = 26 * (at.moving ? at.arc : shimmering ? 0.5 : 0);
    ctx.shadowOffsetY = 12 * (at.moving ? at.arc : shimmering ? 0.5 : 0);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.clip();
    contain(snaps.get(snapKey(flight.image)), p.x, p.y, w, h);
    if (swap) {
      const mix = ease((time - swap.from) / (swap.to - swap.from));
      if (mix > 0) {
        ctx.globalAlpha = at.opacity * mix;
        ctx.fillStyle = '#fff';
        ctx.fillRect(p.x, p.y, w, h);
        contain(snaps.get(snapKey(swap)), p.x, p.y, w, h);
      }
    }
    if (shimmering) {
      const fade = ease((time - shimmer.from) / 0.14) * ease((shimmer.to - time) / 0.14);
      const sweep = ((time - shimmer.from) / 0.75) % 1;
      const band = p.x - w * 0.6 + sweep * w * 2.2;
      const light = ctx.createLinearGradient(band - w * 0.35, 0, band + w * 0.35, 0);
      light.addColorStop(0, '#ffffff00');
      light.addColorStop(0.5, '#ffffffd0');
      light.addColorStop(1, '#ffffff00');
      ctx.globalAlpha = at.opacity * fade;
      ctx.fillStyle = '#5b8fd630';
      ctx.fillRect(p.x, p.y, w, h);
      ctx.fillStyle = light;
      ctx.fillRect(p.x, p.y, w, h);
    }
    ctx.restore();
    rounded(p.x, p.y, w, h, r);
    ctx.save();
    ctx.globalAlpha = at.opacity * (at.moving ? at.arc : shimmering ? 1 : 0);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#3b84d8';
    ctx.stroke();
    ctx.restore();
    if (shimmering && shimmer.label) {
      const fade = ease((time - shimmer.from) / 0.14) * ease((shimmer.to - time) / 0.14);
      ctx.save();
      ctx.globalAlpha = at.opacity * fade;
      ctx.font = '600 15px "Segoe UI", sans-serif';
      const dots = '.'.repeat(1 + Math.floor((time - shimmer.from) / 0.22) % 3);
      const tw = ctx.measureText(shimmer.label + '...').width + 22;
      const cx = p.x + w / 2, cy = p.y + h + 18;
      rounded(cx - tw / 2, cy - 13, tw, 26, 13);
      ctx.fillStyle = '#3b84d8';
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textBaseline = 'middle';
      ctx.fillText(shimmer.label + dots, cx - tw / 2 + 11, cy + 1);
      ctx.restore();
    }
  }
}

function drawScene(video, timeline, time, follow, opening, snaps) {
  ctx.fillStyle = backdrop;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, width, height);
  const iw = video.videoWidth, ih = video.videoHeight - 10;
  const [a, b, t] = interval(timeline.camera, time);
  const zoom = lerp(a.zoom, b.zoom, ease(t));
  const pointer = pointerAt(timeline.events, time);
  follow.x = lerp(follow.x, pointer.x, 0.085);
  follow.y = lerp(follow.y, pointer.y, 0.085);
  const base = Math.min((width - 164) / iw, (height - 110) / ih);
  const scale = base * zoom;
  const focus = clamp(zoom - 1, 0, 0.75);
  const dx = width / 2 - lerp(iw / 2, follow.x, focus * 0.78) * scale;
  const dy = height / 2 - lerp(ih / 2, follow.y + 38, focus * 0.75) * scale;
  const w = iw * scale, h = ih * scale, r = 19 * zoom;

  ctx.save();
  rounded(dx, dy, w, h, r);
  ctx.fillStyle = '#f9fafc';
  ctx.shadowColor = '#203b6664';
  ctx.shadowBlur = 46;
  ctx.shadowOffsetY = 24;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.clip();
  ctx.drawImage(video, 0, 0, iw, ih, dx, dy, w, h);
  if (opening) {
    const mix = ease((time - timeline.duration + timeline.loopFade + 0.12) / timeline.loopFade);
    if (mix > 0) {
      ctx.globalAlpha = mix;
      ctx.drawImage(opening, 0, 0, iw, ih, dx, dy, w, h);
    }
  }
  ctx.restore();
  rounded(dx, dy, w, h, r);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#ffffffce';
  ctx.stroke();

  const toFrame = ({ x, y }) => ({ x: dx + x * scale, y: dy + y * scale });
  if (timeline.flights?.length) drawFlights(timeline.flights, snaps, time, toFrame, scale);

  const opacity = ease((time - timeline.events[0].time) / 0.16) * ease((timeline.duration - time - 0.40) / 0.30);
  drawCursor(pointer, toFrame, time, timeline.events, opacity);
  drawCaption(timeline.captions, time);
}

const once = (target, type) => new Promise((resolve, reject) => {
  const events = new AbortController();
  const options = { once: true, signal: events.signal };
  target.addEventListener(type, (event) => {
    events.abort();
    resolve(event);
  }, options);
  target.addEventListener('error', () => {
    events.abort();
    reject(new Error('Failed to ' + type + ' for guide media'));
  }, options);
});

async function seek(video, time) {
  if (Math.abs(video.currentTime - time) < 0.001) return;
  const ready = once(video, 'seeked');
  video.currentTime = time;
  await ready;
}

async function sceneOffset(video) {
  const patch = document.createElement('canvas');
  patch.width = patch.height = 1;
  const sample = patch.getContext('2d', { willReadFrequently: true });
  const marked = async (time) => {
    await seek(video, time);
    sample.drawImage(video, 4, video.videoHeight - 5, 1, 1, 0, 0, 1, 1);
    const [r, g, b] = sample.getImageData(0, 0, 1, 1).data;
    return r > 165 && g < 95 && b > 165;
  };
  // The mark stays visible from the first action frame to the end of the raw recording.
  let lo = 0, hi = video.duration - 0.25;
  if (!await marked(hi)) throw new Error('No sync mark in the raw guide video');
  while (hi - lo > 0.015) {
    const mid = (lo + hi) / 2;
    if (await marked(mid)) hi = mid;
    else lo = mid;
  }
  await seek(video, hi);
  return hi;
}

window.renderGuide = async (timeline) => {
  const video = document.createElement('video');
  video.muted = true;
  const ready = once(video, 'loadeddata');
  video.src = 'raw.webm';
  await ready;
  const offset = await sceneOffset(video);
  if (video.duration - offset < timeline.duration) throw new Error('Raw guide video ended before the last shot');
  const snaps = await flightSnapshots(video, offset, timeline.flights || []);
  await seek(video, offset);

  const opening = timeline.loopFade ? await createImageBitmap(video) : null;
  const follow = { ...timeline.events[0] };
  drawScene(video, timeline, 0, follow, opening, snaps);
  const fps = 30;
  const stream = canvas.captureStream(0);
  const [track] = stream.getVideoTracks();
  const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 1_050_000 });
  const data = once(recorder, 'dataavailable');
  recorder.start();
  try {
    await video.play();
    await new Promise((resolve, reject) => {
      let start = performance.now();
      let frames = 0;
      let trimmed = false;
      const frame = async () => {
        if (timeline.cut && !trimmed && video.currentTime - offset >= timeline.cut.from) {
          const beforeSeek = performance.now();
          video.pause();
          await seek(video, offset + timeline.cut.to);
          await video.play();
          start += performance.now() - beforeSeek;
          trimmed = true;
        }
        const time = Math.min(timeline.duration, video.currentTime - offset);
        drawScene(video, timeline, time, follow, opening, snaps);
        track.requestFrame();
        frames++;
        if (time < timeline.duration) setTimeout(next, Math.max(0, start + frames * 1000 / fps - performance.now()));
        else resolve();
      };
      const next = () => frame().catch(reject);
      next();
    });
  } finally {
    video.pause();
    recorder.stop();
    stream.getTracks().forEach((track) => track.stop());
    opening?.close();
    snaps.forEach((snap) => snap.close());
  }
  return (await data).data;
};
