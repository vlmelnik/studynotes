'use strict';

// A downloaded file:// preview cannot run the web editor from a file URL.
if (location.protocol === 'file:') {
  for (const link of document.querySelectorAll('a[href="../"]')) {
    link.href = 'https://vlmelnik.github.io/studynotes/';
  }
}

const params = new URLSearchParams(location.search);
const RECORD_SCENE = params.get('record') || '';
const THEME_PARAM = params.get('theme') || '';
if (THEME_PARAM === 'light' || THEME_PARAM === 'dark' || THEME_PARAM === 'black') {
  document.documentElement.dataset.theme = THEME_PARAM;
}
const lightQuery = matchMedia('(prefers-color-scheme: light)');
const isLightTheme = () => {
  const forced = document.documentElement.dataset.theme;
  if (forced === 'light') return true;
  if (forced === 'dark' || forced === 'black') return false;
  return lightQuery.matches;
};

const { clamp, easeOut, lerp } = TourMath;

/**
 * Shared Tour component used by BOTH the main product tour and the Pro Black-theme tour.
 * - Single continuous clock (totalElapsed) across scenes: constant speed within each scene,
 *   zero freeze or jump-back across scene boundaries, resets only at the loop end.
 * - Hovering never pauses; only Space/Escape on a focused tab and leaving the viewport pause.
 * - Responsive tab bar with smooth left/right scroll fades and active-tab auto-centering.
 * - Deterministic seek(scene, ms) + ?record=<scene>&theme=light for in-app Guide recording.
 */
class Tour {
  constructor(root, scenes, opts = {}) {
    this.root = root;
    this.scenes = scenes;
    this.themed = Boolean(opts.themed);
    this.barWrap = root.querySelector('.tour-bar-wrap');
    this.tabsEl = root.querySelector('.tour-tabs');
    this.pillEl = root.querySelector('.tour-pill');
    this.progressEl = root.querySelector('.tour-progress-fill');
    this.statusEl = root.querySelector('.tour-status');
    this.stageEl = root.querySelector('.tour-stage');
    this.viewportEl = root.querySelector('.tour-viewport');
    this.desktopEl = root.querySelector('.tour-desktop-wrap');
    this.phoneEl = root.querySelector('.tour-phone');
    this.cursorEl = root.querySelector('.tour-cursor');
    this.cursorDot = root.querySelector('.cursor-dot');
    this.cursorRipple = root.querySelector('.cursor-ripple');
    this.tabBtns = [...root.querySelectorAll('[role="tab"]')];
    this.panels = new Map(
      [...root.querySelectorAll('[data-scene-panel]')].map(el => [el.dataset.scenePanel, el]),
    );
    // The 2x shots are large: the next scene's are decoded in the background (see warm).
    this.warmedFor = -1;

    // Build single-clock timeline offsets
    this.sceneStarts = [];
    let acc = 0;
    for (const s of this.scenes) {
      this.sceneStarts.push(acc);
      acc += s.duration;
    }
    this.totalDuration = Math.max(acc, 1);

    this.index = -1;
    this.totalElapsed = 0;
    this.localElapsed = 0;
    this.lastTime = 0;
    this.visible = false;
    this.keyPaused = false;
    this.deterministic = Boolean(RECORD_SCENE);
    this.manualFocus = null; // 'phone' | 'desktop' | null
    this.stageW = 1280;
    this.stageH = 760;
    this.viewW = 1280;
    this.viewH = 760;
    this.tabSegments = [];

    this.cursorPos = [52, 48];
    this.entryPos = [52, 48];

    this.initScenes();
    this.bindEvents();
    this.measure();
    this.applyTheme();
    this.applySceneIndex(0, { deterministicEntry: true, instantScroll: true });
    this.renderFrame();

    this.io = new IntersectionObserver(
      ([entry]) => {
        this.visible = entry.isIntersecting;
        this.lastTime = performance.now();
      },
      { threshold: 0.02 },
    );
    this.io.observe(this.root);

    this.ro = new ResizeObserver(() => this.measure());
    this.ro.observe(this.stageEl);
    this.ro.observe(this.tabsEl);
    if (this.barWrap) this.ro.observe(this.barWrap);

    this._raf = requestAnimationFrame(t => this.tick(t));
  }

  initScenes() {
    for (const s of this.scenes) {
      s.panel = this.panels.get(s.id);
      if (s.init) s.init(s.panel, this);
    }
  }

  bindEvents() {
    this.tabBtns.forEach((btn, i) => {
      btn.addEventListener('click', () => {
        this.deterministic = false;
        this.manualFocus = null;
        this.jumpToScene(i);
      });
      btn.addEventListener('keydown', e => {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          const next = (i + 1) % this.scenes.length;
          this.tabBtns[next].focus();
          this.deterministic = false;
          this.jumpToScene(next);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          const prev = (i - 1 + this.scenes.length) % this.scenes.length;
          this.tabBtns[prev].focus();
          this.deterministic = false;
          this.jumpToScene(prev);
        } else if (e.key === ' ' || e.key === 'Escape') {
          e.preventDefault();
          this.keyPaused = !this.keyPaused;
          this.root.dataset.paused = String(this.keyPaused);
          if (this.statusEl) {
            this.statusEl.textContent = this.keyPaused ? 'Tour paused.' : 'Tour playing.';
          }
          this.lastTime = performance.now();
        }
      });
    });

    if (this.barWrap) {
      this.barWrap.addEventListener('scroll', () => this.updateBarFades(), { passive: true });
    }

    if (this.phoneEl) {
      this.phoneEl.addEventListener('click', () => {
        const driveIdx = this.scenes.findIndex(s => s.id === 'drive');
        if (this.index !== driveIdx && driveIdx >= 0) this.jumpToScene(driveIdx);
        this.manualFocus = this.stageEl.classList.contains('phone-focus') ? 'desktop' : 'phone';
        this.setPhoneFocus(this.manualFocus === 'phone');
      });
    }
    if (this.desktopEl) {
      this.desktopEl.addEventListener('click', () => {
        if (this.scenes[this.index].id === 'drive' && this.stageEl.classList.contains('phone-focus')) {
          this.manualFocus = 'desktop';
          this.setPhoneFocus(false);
        }
      });
    }
  }

  measure() {
    const sr = this.stageEl.getBoundingClientRect();
    if (sr.width > 0 && sr.height > 0) {
      this.stageW = sr.width;
      this.stageH = sr.height;
    }
    if (this.viewportEl) {
      const vr = this.viewportEl.getBoundingClientRect();
      if (vr.width > 0 && vr.height > 0) {
        this.viewW = vr.width;
        this.viewH = vr.height;
      }
    }
    const barW = this.tabsEl.clientWidth || 1;
    const edges = [0];
    for (let i = 0; i < this.tabBtns.length - 1; i++) {
      const a = this.tabBtns[i];
      const b = this.tabBtns[i + 1];
      const mid = (a.offsetLeft + a.offsetWidth + b.offsetLeft) * 0.5;
      edges.push(clamp(mid / barW));
    }
    edges.push(1);
    this.tabSegments = this.tabBtns.map((_, i) => [edges[i], edges[i + 1]]);
    this.updatePill();
    this.updateBarFades();
    if (this.index >= 0) this.renderFrame();
  }

  updateBarFades() {
    if (!this.barWrap) return;
    const maxScroll = this.barWrap.scrollWidth - this.barWrap.clientWidth;
    if (maxScroll <= 2) {
      this.barWrap.classList.remove('has-left', 'has-right');
      return;
    }
    this.barWrap.classList.toggle('has-left', this.barWrap.scrollLeft > 4);
    this.barWrap.classList.toggle('has-right', this.barWrap.scrollLeft < maxScroll - 4);
  }

  ensureActiveTabVisible(instant = false) {
    if (!this.barWrap) return;
    const btn = this.tabBtns[this.index];
    if (!btn) return;
    const maxScroll = this.barWrap.scrollWidth - this.barWrap.clientWidth;
    if (maxScroll <= 2) {
      this.updateBarFades();
      return;
    }
    const pad = 38;
    const left = btn.offsetLeft - pad;
    const right = btn.offsetLeft + btn.offsetWidth + pad;
    const viewL = this.barWrap.scrollLeft;
    const viewR = viewL + this.barWrap.clientWidth;
    let target = viewL;
    if (left < viewL) target = Math.max(0, left);
    else if (right > viewR) target = Math.min(maxScroll, right - this.barWrap.clientWidth);
    if (Math.abs(target - viewL) > 1) {
      this.barWrap.scrollTo({ left: target, behavior: instant ? 'auto' : 'smooth' });
    }
    this.updateBarFades();
  }

  updatePill() {
    const btn = this.tabBtns[this.index];
    if (!btn || !this.pillEl) return;
    this.pillEl.style.setProperty('--pill-x', btn.offsetLeft + 'px');
    this.pillEl.style.setProperty('--pill-w', btn.offsetWidth + 'px');
  }

  applyTheme() {
    if (!this.themed) return;
    const theme = isLightTheme() ? 'light' : 'dark';
    for (const img of this.root.querySelectorAll('img[data-themed]')) {
      const next = `shots/${img.dataset.themed}-${theme}.webp`;
      if (img.getAttribute('src') !== next) img.src = next;
    }
  }

  setPhoneFocus(on) {
    this.stageEl.classList.toggle('phone-focus', on);
    if (this.phoneEl) this.phoneEl.setAttribute('aria-pressed', String(on));
  }

  applySceneIndex(idx, { deterministicEntry = false, instantScroll = false } = {}) {
    const nextIdx = ((idx % this.scenes.length) + this.scenes.length) % this.scenes.length;
    if (nextIdx === this.index && !deterministicEntry) return;
    this.index = nextIdx;
    this.manualFocus = null;
    const active = this.scenes[this.index];
    this.entryPos = deterministicEntry
      ? [...(active.entryPos || [52, 48])]
      : [...this.cursorPos];

    this.tabBtns.forEach((b, i) => {
      b.setAttribute('aria-selected', String(i === this.index));
      b.tabIndex = i === this.index ? 0 : -1;
    });
    for (const s of this.scenes) {
      s.panel.classList.toggle('is-active', s === active);
    }

    const isDrive = active.id === 'drive';
    this.stageEl.classList.toggle('is-drive', isDrive);
    if (!isDrive) this.setPhoneFocus(false);

    this.updatePill();
    this.ensureActiveTabVisible(instantScroll);
  }

  jumpToScene(idx) {
    const nextIdx = ((idx % this.scenes.length) + this.scenes.length) % this.scenes.length;
    this.totalElapsed = this.sceneStarts[nextIdx];
    this.localElapsed = 0;
    this.lastTime = performance.now();
    this.applySceneIndex(nextIdx);
    this.renderFrame();
  }

  // Deterministic seek for in-app Guide recording & visual tests (no wall clock)
  seek(sceneId, ms = 0) {
    const idx = typeof sceneId === 'number'
      ? clamp(sceneId, 0, this.scenes.length - 1)
      : this.scenes.findIndex(s => s.id === sceneId);
    if (idx < 0) return null;
    this.deterministic = true;
    document.documentElement.classList.add('is-seeking');
    const scene = this.scenes[idx];
    const clampedMs = clamp(Number(ms) || 0, 0, scene.duration);
    this.localElapsed = clampedMs;
    this.totalElapsed = this.sceneStarts[idx] + clampedMs;
    this.applySceneIndex(idx, { deterministicEntry: true, instantScroll: true });
    this.renderFrame();
    return {
      scene: scene.id,
      ms: clampedMs,
      duration: scene.duration,
      progress: parseFloat(this.root.dataset.progress || '0'),
    };
  }

  setCursor(xPct, yPct, { visible = true, press = 0, ripple = 0 } = {}) {
    this.cursorPos = [xPct, yPct];
    if (!visible) {
      this.cursorEl.style.opacity = '0';
      return;
    }
    const px = (xPct / 100) * this.stageW;
    const py = (yPct / 100) * this.stageH;
    this.cursorEl.style.opacity = '1';
    this.cursorEl.style.transform = `translate3d(${px.toFixed(2)}px, ${py.toFixed(2)}px, 0)`;
    const scale = 1 - 0.26 * press;
    this.cursorDot.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)})`;
    if (ripple > 0.01 && ripple < 0.99) {
      const rs = 0.55 + easeOut(ripple) * 1.95;
      const ro = (1 - ripple) * 0.72;
      this.cursorRipple.style.opacity = ro.toFixed(3);
      this.cursorRipple.style.transform = `translate(-50%, -50%) scale(${rs.toFixed(3)})`;
    } else {
      this.cursorRipple.style.opacity = '0';
    }
  }

  phoneToStage(pxPct, pyPct, focused) {
    const compact = this.stageW < 780;
    const wFrac = compact ? (focused ? 0.38 : 0.24) : (focused ? 0.215 * 1.06 : 0.215 * 0.9);
    const hFrac = (wFrac * (810 / 390)) / (760 / 1280);
    let leftFrac;
    if (compact && focused) {
      leftFrac = 0.5 - wFrac * 0.5;
    } else if (focused) {
      leftFrac = 1 - 0.022 - 0.215 * 0.44 - wFrac;
    } else {
      leftFrac = 1 - (compact ? 0.015 : 0.022) - wFrac;
    }
    const topFrac = 0.5 - hFrac * 0.5;
    const sx = (leftFrac + wFrac * (0.04 + 0.92 * (pxPct / 100))) * 100;
    const sy = (topFrac + hFrac * (0.025 + 0.95 * (pyPct / 100))) * 100;
    return [sx, sy];
  }

  desktopToStage(dxPct, dyPct, focusedPhone) {
    const scale = focusedPhone ? 0.76 : 0.80;
    const x = dxPct * scale;
    const y = 50 + (dyPct - 50) * scale;
    return [x, y];
  }

  renderFrame() {
    const scene = this.scenes[this.index];
    const t = clamp(this.localElapsed / scene.duration);

    // Constant velocity within each scene; zero jump or pause across scene edges
    const seg = this.tabSegments[this.index] || [this.index / this.scenes.length, (this.index + 1) / this.scenes.length];
    const progress = lerp(seg[0], seg[1], t);
    this.progressEl.style.clipPath = `inset(0 ${((1 - progress) * 100).toFixed(3)}% 0 0)`;
    this.root.dataset.progress = progress.toFixed(5);
    this.root.dataset.scene = scene.id;

    scene.render(t, scene.panel, this);
    this.cullCovered(scene.panel);
    // halfway through a scene, decode the next scene's pictures in the background
    if (t > 0.5 && this.warmedFor !== this.index) {
      this.warmedFor = this.index;
      this.warm((this.index + 1) % this.scenes.length);
    }
  }

  // A full-size shot that is fully shown hides the shots stacked under it, so they
  // are not drawn every frame (the stacks are in DOM order, lowest first).
  cullCovered(panel) {
    if (!panel) return;
    if (!panel._stacks) {
      panel._stacks = [panel, ...panel.querySelectorAll('.scan-zoom')].map((parent) =>
        [...parent.querySelectorAll(':scope > img.layer-img')].map((el) => ({ el, clip: getComputedStyle(el).clipPath !== 'none' })));
    }
    for (const stack of panel._stacks) {
      let covered = false;
      for (let i = stack.length - 1; i >= 0; i--) {
        const { el, clip } = stack[i];
        const vis = covered ? 'hidden' : '';
        if (el.style.visibility !== vis) el.style.visibility = vis;
        const op = parseFloat(el.style.opacity === '' ? getComputedStyle(el).opacity : el.style.opacity);
        if (!covered && !clip && !el.style.clipPath.replace('none', '') && op >= 0.999) covered = true;
      }
    }
  }

  warm(idx) {
    const panel = this.scenes[idx] && this.scenes[idx].panel;
    if (!panel) return;
    for (const img of panel.querySelectorAll('img')) img.decode().catch(() => {});
  }

  tick(now) {
    // Only Space/Escape pause, leaving the viewport, or deterministic seek/record pause the clock.
    // Hovering over the tab bar NEVER pauses playback.
    const paused = !this.visible || this.keyPaused || this.deterministic;
    if (!paused) {
      const dt = this.lastTime ? Math.min(100, Math.max(0, now - this.lastTime)) : 0;
      if (dt > 0) {
        this.totalElapsed = (this.totalElapsed + dt) % this.totalDuration;
        let idx = this.scenes.length - 1;
        for (let i = 0; i < this.scenes.length; i++) {
          if (this.totalElapsed < this.sceneStarts[i] + this.scenes[i].duration) {
            idx = i;
            break;
          }
        }
        this.localElapsed = this.totalElapsed - this.sceneStarts[idx];
        if (idx !== this.index) this.applySceneIndex(idx);
        this.renderFrame();
      }
    }
    this.lastTime = now;
    this._raf = requestAnimationFrame(ts => this.tick(ts));
  }
}

const { mainScenes, proScenes } = window.__tourScenes;
const mainTour = new Tour(document.getElementById('main-tour'), mainScenes, { themed: true });
const proTour = new Tour(document.getElementById('pro-tour'), proScenes, { themed: false });

lightQuery.addEventListener('change', () => mainTour.applyTheme());
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => mainTour.applyTheme());

// Public deterministic API for the in-app Guide recorder & automated checks
window.__tour = {
  seek(sceneId, ms = 0) {
    if (mainScenes.some(s => s.id === sceneId)) return mainTour.seek(sceneId, ms);
    if (proScenes.some(s => s.id === sceneId)) return proTour.seek(sceneId, ms);
    return null;
  },
  play() {
    document.documentElement.classList.remove('is-seeking');
    mainTour.deterministic = false;
    proTour.deterministic = false;
    const now = performance.now();
    mainTour.lastTime = now;
    proTour.lastTime = now;
  },
  scenes() {
    return [
      ...mainScenes.map(s => ({ id: s.id, tour: 'main', duration: s.duration })),
      ...proScenes.map(s => ({ id: s.id, tour: 'pro', duration: s.duration })),
    ];
  },
};

// Recording mode: ?record=<scene>&theme=light shows only that scene's window filling 1280x800
if (RECORD_SCENE) {
  const isMain = mainScenes.some(s => s.id === RECORD_SCENE);
  const isPro = proScenes.some(s => s.id === RECORD_SCENE);
  if (isMain || isPro) {
    document.documentElement.classList.add('is-record');
    const host = document.getElementById(isMain ? 'demo' : 'pro');
    if (host) host.classList.add('is-record-host');
    const targetTour = isMain ? mainTour : proTour;
    requestAnimationFrame(() => {
      targetTour.measure();
      window.__tour.seek(RECORD_SCENE, 0);
    });
  }
}

// Keep the verified stable installer link usable if GitHub rate-limits the API.
if (!RECORD_SCENE) {
  fetch('https://api.github.com/repos/vlmelnik/studynotes/releases/latest')
    .then(response => (response.ok ? response.json() : null))
    .then(release => {
      if (!release || !/^v\d+\.\d+\.\d+$/.test(release.tag_name)) return;
      const file = 'StudyNotes-Setup-' + release.tag_name.slice(1) + '.exe';
      if (release.assets.some(asset => asset.name === file)) {
        document.querySelector('[data-setup]').href =
          'https://github.com/vlmelnik/studynotes/releases/download/' + release.tag_name + '/' + file;
      }
    })
    .catch(() => {});
}
