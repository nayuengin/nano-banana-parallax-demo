'use strict';

(() => {
  const params = new URLSearchParams(location.search);
  const SHOT = params.get('screenshot') === '1';
  const URL_REDUCED = params.get('reducedMotion') === '1';
  const URL_P = params.has('p') ? Number(params.get('p')) : NaN;
  // Live: the OS reduce-motion switch or a pointer change can flip these while the page is open.
  const reduceQuery = matchMedia('(prefers-reduced-motion: reduce)');
  const fineQuery = matchMedia('(pointer: fine)');
  let reduced = URL_REDUCED || reduceQuery.matches;
  let finePointer = !SHOT && !reduced && fineQuery.matches;

  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const smooth = (t) => t * t * (3 - 2 * t);
  const span = (p, [a, b]) => clamp01((p - a) / (b - a));

  // One-way transitions; the rest windows sit between them.
  const T1 = [0.10, 0.18]; // s1 -> s2: truck right behind a mossy trunk
  const T2 = [0.30, 0.38]; // s2 -> s3: descend past a root band
  const T3 = [0.48, 0.58]; // s3 -> s4: zoom through the root-tunnel opening
  const T4 = [0.70, 0.78]; // s4 -> s5: truck left behind a trunk
  const T5 = [0.88, 0.94]; // s5 -> s6: tilt up through the canopy

  const motionScale = () => (reduced ? 0.35 : 1); // reduced motion shrinks camera travel
  const AMP = 0.04; // camera travel per keyframe unit, in frame fractions, before depth
  const DEPTH = { scene: 1, mid: 1.6, near: 2.6 };
  const BASE = { scene: 1.12, mid: 1.16, near: 1.22 };
  const POINTER = { scene: 0, mid: 0.005, near: 0.012 };
  const WIPE_SCALE = 1.2;

  // Camera keyframes [p, value] per scene: x/y pan (layers move against it, scaled by depth) and z dolly.
  const CAM = {
    s1: { x: [[0, 0], [0.10, 0.5], [0.18, 1.2]], y: [[0, 0]], z: [[0, 1], [0.10, 1.035], [0.18, 1.05]] },
    s2: { x: [[0.10, -1], [0.18, -0.4], [0.30, 0.4]], y: [[0.30, 0], [0.38, 1]], z: [[0.10, 1], [0.38, 1.03]] },
    s3: { x: [[0.38, 0.3], [0.48, -0.3]], y: [[0.30, -1], [0.38, -0.2], [0.42, -0.45], [0.48, -0.3]], z: [[0.38, 1], [0.48, 1.02]] },
    s4: { x: [[0.58, 0.4], [0.70, -0.2], [0.78, -1]], y: [[0, 0]], z: [[0.30, 0.955], [0.48, 0.96], [0.58, 1], [0.70, 1.03]] },
    s5: { x: [[0.70, 1], [0.78, 0.4], [0.88, -0.2]], y: [[0.88, 0], [0.94, -1]], z: [[0.70, 1], [0.94, 1.03]] },
    s6: { x: [[0, 0]], y: [[0.88, 1], [0.94, 0.2], [1, -0.1]], z: [[0.94, 1], [1, 1.06]] },
  };

  // Portrait screens only see a narrow strip of the 16:9 frame, so pan each scene onto its focal point.
  // s4 shares s3's pan because it is seen through s3's opening.
  const FOCUS_X = { s1: 0.5, s2: 0.44, s3: 0.62, s4: 0.62, s5: 0.55, s6: 0.5 };
  // On that strip the s2 ferns fall outside the left edge, leaving s2 a single flat plate; shift them in so a corner
  // of fern and clover frames the stream (the bled left edge stays offscreen).
  const PORTRAIT_X = { 's2-near': 0.15 };

  // Extra offset per layer and axis, keyed [p, frame fraction]; both keep T2 within six live 4K layers.
  // The s3 hanging roots wait above the frame while we duck under the T2 root, then drop in as the camera rises.
  // The s4 fallen log waits left of the root opening until s2 is gone; unlike the camera, these are not scaled down in
  // reduced motion, so the budget holds there too.
  const NUDGE = {
    's3-near': { y: [[0.38, -0.75], [0.42, 0]] },
    's4-mid': { x: [[0.38, -0.04], [0.44, 0]] },
  };

  // Alpha bounds (alpha > 8) in frame fractions [x0, y0, x1, y1]. A side at 0 or 1 is a bled edge that must stay offscreen.
  const FULL = [0, 0, 1, 1];
  const LAYERS = [
    ['s1-scene', 's1', 'scene', FULL],
    ['s1-mid', 's1', 'mid', [0.4458, 0, 1, 1]],
    ['s1-near', 's1', 'near', [0, 0.5917, 0.2854, 1]],
    ['s2-scene', 's2', 'scene', FULL],
    ['s2-mid', 's2', 'mid', [0.576, 0.4819, 1, 1]],
    ['s2-near', 's2', 'near', [0, 0.4986, 0.3312, 1]],
    ['s3-scene', 's3', 'scene', FULL],
    ['s3-near', 's3', 'near', [0, 0, 1, 0.6278]],
    ['s4-scene', 's4', 'scene', FULL],
    ['s4-mid', 's4', 'mid', [0, 0.4454, 0.4846, 1]],
    ['s4-near', 's4', 'near', [0.4453, 0, 1, 0.4352]],
    ['s5-scene', 's5', 'scene', FULL],
    ['s5-mid', 's5', 'mid', [0, 0.5069, 0.4091, 1]],
    ['s5-near', 's5', 'near', [0.6104, 0, 1, 0.3708]],
    ['s6-scene', 's6', 'scene', FULL],
    ['s6-mid', 's6', 'mid', [0, 0.5361, 1, 1]],
    ['s6-near', 's6', 'near', [0, 0, 1, 0.3907]],
  ].map(([id, scene, kind, box]) => ({ id, scene, kind, box }));

  // spine: columns (x wipes) or rows (y wipes) that are fully opaque across the whole image; the scene seam hides inside it.
  // dir -1 sweeps toward 0 (right-to-left / bottom-to-top), +1 toward 1.
  const WIPES = [
    { id: 't1-wipe', win: T1, axis: 0, dir: -1, box: [0.3122, 0, 0.6859, 1], spine: [0.3479, 0.6466] },
    { id: 't2-wipe', win: T2, axis: 1, dir: -1, box: [0, 0.312, 1, 0.6977], spine: [0.4259, 0.5657] },
    { id: 't4-wipe', win: T4, axis: 0, dir: 1, box: [0.3643, 0, 0.6365, 1], spine: [0.3966, 0.6029] },
    { id: 't5-wipe', win: T5, axis: 1, dir: 1, box: [0, 0.1431, 1, 0.8287], spine: [0.3708, 0.5866] },
  ];

  // s3 is an RGBA root shell; s4 shows through its opening. These come from measuring the shell's alpha:
  // zooming about ZOOM_ORIGIN, scale 4.93 already clears a 16:9 viewport (4:3 to 21:9 and portrait need less).
  const OPENING = [0.474, 0.204, 0.772, 0.765];
  const ZOOM_ORIGIN = [0.64, 0.525];
  const ZOOM_END = { scene: 5.6, near: 9 };

  const FADES = {
    'cover-title': [-1, -1, 0.03, 0.075],
    'cover-line': [-1, -1, 0.025, 0.06],
    'copy-s2': [0.18, 0.205, 0.28, 0.30],
    'copy-s3': [0.38, 0.40, 0.46, 0.48],
    'copy-s4': [0.58, 0.60, 0.68, 0.70],
    'copy-s5': [0.78, 0.80, 0.86, 0.88],
    'copy-s6': [0.94, 0.96, 2, 2],
  };

  const SCENES = ['s1', 's2', 's3', 's4', 's5', 's6'];
  const FIRST_P = { s1: 0, s2: T1[0], s3: T2[0], s4: T2[0], s5: T4[0], s6: T5[0] };

  function keyAt(keys, p) {
    if (p <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) {
      const [p1, v1] = keys[i];
      if (p <= p1) {
        const [p0, v0] = keys[i - 1];
        return v0 + ((v1 - v0) * (p - p0)) / (p1 - p0);
      }
    }
    return keys[keys.length - 1][1];
  }

  function camAt(scene, p) {
    const c = CAM[scene];
    const k = motionScale();
    return { x: keyAt(c.x, p) * k, y: keyAt(c.y, p) * k, z: 1 + (keyAt(c.z, p) - 1) * k };
  }

  function geomFor(vw, vh) {
    const W = Math.max(vw, (vh * 16) / 9);
    const H = (W * 9) / 16;
    const ox = (W - vw) / 2 / W;
    const oy = (H - vh) / 2 / H;
    return { W, H, vx0: ox, vx1: 1 - ox, vy0: oy, vy1: 1 - oy, portrait: vw / vh < 0.8 };
  }

  const fit = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));

  // Asymmetric edge clamp: a bled edge may travel outward freely but never inward past the viewport edge.
  function clampT(box, t, g) {
    const h = t.s / 2;
    const xMin = box[2] >= 1 ? g.vx1 - 0.5 - h : -Infinity;
    const xMax = box[0] <= 0 ? g.vx0 - 0.5 + h : Infinity;
    const yMin = box[3] >= 1 ? g.vy1 - 0.5 - h : -Infinity;
    const yMax = box[1] <= 0 ? g.vy0 - 0.5 + h : Infinity;
    return { s: t.s, x: fit(t.x, xMin, xMax), y: fit(t.y, yMin, yMax) };
  }

  function layerT(L, p, g, ptr) {
    const cam = camAt(L.scene, p);
    const d = DEPTH[L.kind];
    const pan = g.portrait ? (0.5 - FOCUS_X[L.scene]) * BASE.scene + (PORTRAIT_X[L.id] ?? 0) : 0;
    const px = ptr ? ptr.x * POINTER[L.kind] : 0;
    const py = ptr ? ptr.y * POINTER[L.kind] : 0;
    const n = NUDGE[L.id];
    return clampT(L.box, {
      s: BASE[L.kind] * Math.pow(cam.z, d),
      x: -cam.x * AMP * d + pan - px + (n?.x ? keyAt(n.x, p) : 0),
      y: -cam.y * AMP * d - py + (n?.y ? keyAt(n.y, p) : 0),
    }, g);
  }

  // T3: grow the layer about ZOOM_ORIGIN while carrying that point to the viewport centre.
  function zoomT(t, p, g, end) {
    const k = smooth(span(p, T3));
    const ox = 0.5 + t.s * (ZOOM_ORIGIN[0] - 0.5) + t.x;
    const oy = 0.5 + t.s * (ZOOM_ORIGIN[1] - 0.5) + t.y;
    const dx = ox + ((g.vx0 + g.vx1) / 2 - ox) * k;
    const dy = oy + ((g.vy0 + g.vy1) / 2 - oy) * k;
    const s = t.s * Math.pow(end / t.s, k);
    return { s, x: dx - 0.5 - s * (ZOOM_ORIGIN[0] - 0.5), y: dy - 0.5 - s * (ZOOM_ORIGIN[1] - 0.5) };
  }

  function wipeAt(w, p, g) {
    if (p < w.win[0] || p >= w.win[1]) return null;
    const i = w.axis;
    const lo = i ? g.vy0 : g.vx0;
    const hi = i ? g.vy1 : g.vx1;
    const c = (w.spine[0] + w.spine[1]) / 2;
    const before = WIPE_SCALE * (c - w.box[i]);
    const after = WIPE_SCALE * (w.box[i + 2] - c);
    const enter = w.dir < 0 ? hi + before : lo - after;
    const exit = w.dir < 0 ? lo - after : hi + before;
    const pos = enter + (exit - enter) * smooth(span(p, w.win));
    const shift = pos - (0.5 + WIPE_SCALE * (c - 0.5));
    return {
      pos,
      from: pos - WIPE_SCALE * (c - w.spine[0]),
      to: pos + WIPE_SCALE * (w.spine[1] - c),
      t: { s: WIPE_SCALE, x: i ? 0 : shift, y: i ? shift : 0 },
    };
  }

  const shown = (b, t) => [
    0.5 + t.s * (b[0] - 0.5) + t.x,
    0.5 + t.s * (b[1] - 0.5) + t.y,
    0.5 + t.s * (b[2] - 0.5) + t.x,
    0.5 + t.s * (b[3] - 0.5) + t.y,
  ];

  function intersect(a, b) {
    if (!a || !b) return null;
    const r = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
    return r[2] - r[0] > 1e-4 && r[3] - r[1] > 1e-4 ? r : null;
  }

  // Trim a region by wipe edges (null = no limit on that side).
  const cut = (r, x0, y0, x1, y1) => intersect(r, [x0 ?? -Infinity, y0 ?? -Infinity, x1 ?? Infinity, y1 ?? Infinity]);

  function fade(p, [a, b, c, d]) {
    if (p <= a || p >= d) return 0;
    if (p < b) return (p - a) / (b - a);
    return p > c ? (d - p) / (d - c) : 1;
  }

  const pct = (v) => `${(clamp01(v) * 100).toFixed(3)}%`;
  const within = (r, [x, y]) => x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3];
  // Viewport fractions -> frame fractions.
  const frameAt = (g, [x, y]) => [g.vx0 + x * (g.vx1 - g.vx0), g.vy0 + y * (g.vy1 - g.vy0)];

  // Pure function of scroll progress p: every transform, clip, cull flag and fade.
  function stateAt(p, g, ptr) {
    const view = [g.vx0, g.vy0, g.vx1, g.vy1];
    const t = {};
    for (const L of LAYERS) t[L.id] = layerT(L, p, g, ptr);
    if (p >= T3[0]) {
      for (const L of LAYERS) {
        if (L.scene === 's3') t[L.id] = zoomT(layerT(L, T3[0], g, ptr), p, g, ZOOM_END[L.kind]);
      }
    }
    const [w1, w2, w4, w5] = WIPES.map((w) => wipeAt(w, p, g));

    // Visible part of each scene: an incoming scene starts past the wipe's opaque spine, an outgoing one ends before it.
    const region = {
      s1: p < T1[1] ? cut(view, null, null, w1?.from, null) : null,
      s2: p >= T1[0] && p < T2[1] ? cut(view, w1?.to, null, null, w2?.from) : null,
      s3: p >= T2[0] && p < T3[1] ? cut(view, null, w2?.to, null, null) : null,
      s4: p >= T2[0] && p < T4[1]
        ? cut(p < T3[1] ? intersect(view, shown(OPENING, t['s3-scene'])) : view, w4?.to, w2?.to, null, null)
        : null,
      s5: p >= T4[0] && p < T5[1] ? cut(view, null, w5?.to, w4?.from, null) : null,
      s6: p >= T5[0] ? cut(view, null, null, null, w5?.from) : null,
    };
    const clip = {
      s1: 'none',
      s2: w1 ? `inset(0 0 0 ${pct(w1.pos)})` : 'none',
      s3: w2 ? `inset(${pct(w2.pos)} 0 0 0)` : 'none',
      s4: w2 ? `inset(${pct(w2.pos)} 0 0 0)` : 'none',
      s5: w4 ? `inset(0 ${pct(1 - w4.pos)} 0 0)` : 'none',
      s6: w5 ? `inset(0 0 ${pct(1 - w5.pos)} 0)` : 'none',
    };

    const active = new Set();
    for (const L of LAYERS) {
      if (intersect(shown(L.box, t[L.id]), region[L.scene])) active.add(L.id);
    }
    [w1, w2, w4, w5].forEach((ws, i) => {
      if (ws && intersect(shown(WIPES[i].box, ws.t), view)) {
        active.add(WIPES[i].id);
        t[WIPES[i].id] = ws.t;
      }
    });

    const fades = {};
    for (const [id, f] of Object.entries(FADES)) fades[id] = fade(p, f);
    const drift = camAt('s1', p).x - camAt('s1', 0).x;

    return {
      t,
      active,
      region,
      clip,
      fades,
      title: { x: -drift * AMP * 1.3, y: -0.05 * smooth(span(p, [0.02, 0.08])) },
      // Dark ink only while S2, the one bright scene, is what shows behind the wordmark (not the wipe or S1/S3).
      header: { shown: p > 0, dark: Boolean(g.mark && region.s2) && within(region.s2, frameAt(g, g.mark)) },
      blur: p >= T3[0] && p < T3[1] ? 2.5 * smooth(span(p, [T3[0], T3[0] + 0.05])) : 0,
    };
  }

  // ---- DOM ----------------------------------------------------------------

  const stage = document.getElementById('stage');
  const header = document.getElementById('site-header');
  const loader = document.getElementById('stage-loader');
  const loaderText = document.getElementById('loader-text');
  const reloadButton = document.getElementById('loader-reload');
  const dialog = document.getElementById('notes');
  const IMAGE_IDS = [...LAYERS.map((L) => L.id), ...WIPES.map((w) => w.id)];
  const el = {};
  for (const id of [...IMAGE_IDS, ...Object.keys(FADES)]) el[id] = document.getElementById(id);
  const group = {};
  for (const s of SCENES) group[s] = document.getElementById(`scene-${s}`);
  const firstP = {};
  for (const L of LAYERS) firstP[L.id] = FIRST_P[L.scene];
  // A wipe is on screen before the scene it uncovers, so warm it first.
  for (const w of WIPES) firstP[w.id] = w.win[0] - 0.001;

  const written = new Map();
  function set(node, prop, value) {
    const key = written.get(node) || {};
    if (key[prop] === value) return;
    key[prop] = value;
    written.set(node, key);
    node.style[prop] = value;
  }

  function loadNow(img) {
    if (!img.getAttribute('src') && img.dataset.src) img.src = img.dataset.src;
  }

  const brand = header.querySelector('.brand-mark');
  // Stage geometry plus the wordmark centre (viewport fractions), which picks the header ink.
  const measure = () => {
    const r = brand.getBoundingClientRect();
    const mark = [(r.left + r.width / 2) / stage.clientWidth, (r.top + r.height / 2) / stage.clientHeight];
    return { ...geomFor(stage.clientWidth, stage.clientHeight), mark };
  };
  let g = measure();

  function apply(st) {
    for (const id of IMAGE_IDS) {
      const img = el[id];
      if (st.active.has(id)) {
        loadNow(img);
        const t = st.t[id];
        set(img, 'transform', `translate3d(${(t.x * g.W).toFixed(2)}px, ${(t.y * g.H).toFixed(2)}px, 0) scale(${t.s.toFixed(5)})`);
        set(img, 'visibility', 'inherit');
        set(img, 'willChange', 'transform');
      } else {
        set(img, 'visibility', 'hidden');
        set(img, 'willChange', 'auto');
        set(img, 'filter', 'none');
      }
    }
    if (st.active.has('s3-near')) set(el['s3-near'], 'filter', st.blur > 0.05 ? `blur(${st.blur.toFixed(2)}px)` : 'none');
    for (const s of SCENES) {
      set(group[s], 'visibility', st.region[s] ? 'visible' : 'hidden');
      set(group[s], 'clipPath', st.clip[s]);
    }
    for (const [id, o] of Object.entries(st.fades)) {
      set(el[id], 'opacity', o.toFixed(3));
      set(el[id], 'visibility', o > 0 ? 'inherit' : 'hidden');
    }
    const title = `${(st.title.x * g.W).toFixed(2)}px ${(st.title.y * g.H).toFixed(2)}px`;
    set(el['cover-title'], 'translate', title);
    set(el['cover-line'], 'translate', title);
    const ink = st.header.dark ? 'dark' : 'light';
    if (header.inert === st.header.shown) {
      header.inert = !st.header.shown;
      header.classList.toggle('is-hidden', !st.header.shown);
    }
    if (header.dataset.ink !== ink) header.dataset.ink = ink;
  }

  const maxScroll = () => Math.max(1, document.documentElement.scrollHeight - innerHeight);
  const scrollP = () => clamp01(scrollY / maxScroll());

  let target = 0;
  let current = 0;
  let raf = 0;
  let last = 0;
  const ptr = { x: 0, y: 0 };
  const ptrTarget = { x: 0, y: 0 };

  // Resolves once the image has finished downloading, successfully or not, or after `ms` when given.
  const settle = (img, ms) => new Promise((resolve) => {
    if (img.complete) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      img.removeEventListener('load', done);
      img.removeEventListener('error', done);
      resolve();
    };
    const timer = ms ? setTimeout(done, ms) : 0;
    img.addEventListener('load', done);
    img.addEventListener('error', done);
  });

  // A frame is drawn only once every layer it shows has arrived: a 4K wipe or plate still in flight would leave a
  // bare clip seam. Until then the last complete frame stays up, and the arrival resumes the loop from it.
  const pending = new Set();
  // Normal mode: the loader stays up until the first such frame (tick).
  let loading = !SHOT;

  // A failed layer never arrives, so holding on it would freeze the page without a word: say so and offer a reload.
  function fail() {
    loading = false;
    loaderText.textContent = '画像を読み込めませんでした。';
    reloadButton.hidden = false;
    loader.style.display = '';
    loader.classList.remove('is-done');
  }

  function ready(st) {
    let ok = true;
    for (const id of st.active) {
      const img = el[id];
      loadNow(img);
      // complete is also true for a failed image; only a decoded size means it arrived.
      if (img.complete && img.naturalWidth === 0) {
        fail();
        return false;
      }
      if (img.complete) continue;
      ok = false;
      if (!pending.has(img)) {
        pending.add(img);
        settle(img).then(() => {
          pending.delete(img);
          kick();
        });
      }
    }
    return ok;
  }

  function tick(now) {
    raf = 0;
    const dt = last ? Math.min(64, now - last) : 16;
    last = now;
    let next = SHOT || reduced ? target : current + (target - current) * (1 - Math.exp(-dt / 90));
    if (Math.abs(target - next) < 1e-5) next = target;
    const k = 1 - Math.exp(-dt / 160);
    ptr.x += (ptrTarget.x - ptr.x) * k;
    ptr.y += (ptrTarget.y - ptr.y) * k;
    const pointerSettled = Math.abs(ptrTarget.x - ptr.x) + Math.abs(ptrTarget.y - ptr.y) < 1e-4;
    const pointer = finePointer ? ptr : null;
    let st = stateAt(next, g, pointer);
    // Waiting on a layer the reader is only passing through would strand them short of where they scrolled:
    // when the destination itself can be drawn, go straight there.
    if (!ready(st) && next !== target) {
      next = target;
      st = stateAt(next, g, pointer);
    }
    if (!ready(st)) {
      last = 0;
      return;
    }
    current = next;
    apply(st);
    if (loading) {
      loading = false;
      loader.classList.add('is-done');
      setTimeout(() => {
        if (loader.classList.contains('is-done')) loader.style.display = 'none';
      }, 800);
      warmRest(current, st.active);
    }
    if (current !== target || !pointerSettled) raf = requestAnimationFrame(tick);
    else last = 0;
  }

  const kick = () => {
    if (!raf) raf = requestAnimationFrame(tick);
  };

  async function warmRest(p0, booted) {
    const rest = IMAGE_IDS.filter((id) => !booted.has(id))
      .sort((a, b) => Math.abs(firstP[a] - p0) - Math.abs(firstP[b] - p0));
    for (const id of rest) {
      loadNow(el[id]);
      // decode() rejects for a broken image; ready() reports it if it ever comes on screen, so keep warming the rest.
      await el[id].decode().catch(() => {});
    }
  }

  async function boot() {
    if (SHOT) {
      document.documentElement.classList.add('is-shot');
      loader.style.display = 'none';
    }
    let p0 = Number.isFinite(URL_P) ? clamp01(URL_P) : scrollP();
    if (!SHOT && Number.isFinite(URL_P)) {
      scrollTo(0, p0 * maxScroll());
      p0 = scrollP();
    }
    target = p0;
    current = p0;
    if (!SHOT) {
      kick(); // the first frame whose layers have all arrived lifts the loader; a failed layer shows the error instead
      return;
    }
    const st = stateAt(p0, g, null);
    apply(st);
    // QA mode caps the wait: qa_capture then reports a missing layer as a broken image rather than a capture timeout.
    await Promise.all([...st.active].map((id) => settle(el[id], 15000)));
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    document.body.id = 'screenshot-ready';
  }

  addEventListener('scroll', () => {
    if (SHOT) return;
    target = scrollP();
    kick();
  }, { passive: true });

  addEventListener('resize', () => {
    g = measure();
    if (!SHOT) target = scrollP();
    kick();
  });

  addEventListener('pointermove', (e) => {
    if (!finePointer) return;
    ptrTarget.x = (e.clientX / innerWidth) * 2 - 1;
    ptrTarget.y = (e.clientY / innerHeight) * 2 - 1;
    kick();
  }, { passive: true });

  const onMotionPrefs = () => {
    reduced = URL_REDUCED || reduceQuery.matches;
    finePointer = !SHOT && !reduced && fineQuery.matches;
    if (!finePointer) {
      Object.assign(ptr, { x: 0, y: 0 });
      Object.assign(ptrTarget, { x: 0, y: 0 });
    }
    kick();
  };
  reduceQuery.addEventListener('change', onMotionPrefs);
  fineQuery.addEventListener('change', onMotionPrefs);

  document.addEventListener('click', (e) => {
    const trigger = e.target.closest('[data-action]');
    if (!trigger) return;
    e.preventDefault();
    if (trigger.dataset.action === 'notes') dialog.showModal();
    else if (trigger.dataset.action === 'top') scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
    else if (trigger.dataset.action === 'reload') location.reload();
  });

  // QA hook for the self-check: live 4K layers, their transforms and alpha bounds at p for a given viewport
  // and pointer position (x, y in -1..1; null = centred / no fine pointer).
  const BOXES = Object.fromEntries([...LAYERS.map((L) => [L.id, L.box]), ...WIPES.map((w) => [w.id, w.box])]);
  window.__STAGE__ = {
    at(p, vw, vh, pointer = null) {
      const geom = geomFor(vw, vh);
      const st = stateAt(p, geom, pointer);
      return { view: [geom.vx0, geom.vy0, geom.vx1, geom.vy1], active: [...st.active], t: st.t, region: st.region, boxes: BOXES };
    },
  };

  boot();
})();
