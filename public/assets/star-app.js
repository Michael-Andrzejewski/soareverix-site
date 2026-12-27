(() => {
  "use strict";

  const starData = window.__soareverixStar;
  const shardData = window.__soareverixShards;
  const pillars = window.__soareverixPillars;
  if (!starData || !shardData || !pillars) return;

  const N = starData.size; // 128
  const HALF = (N - 1) * 0.5;
  const TAP_SIZE = 64;
  const FONT_FAMILY = 'Consolas, "Cascadia Mono", Menlo, "DejaVu Sans Mono", monospace';
  const BG = "#06070a";
  const TAP_BG = "#0c0f15";

  const PILLAR_ORDER = ["beauty", "narrative", "normality", "agency"];
  const PILLAR_ANGLES = [-Math.PI / 2, 0, Math.PI / 2, Math.PI];
  const PILLAR_RGB = PILLAR_ORDER.map((id) => pillars[id].rgb);
  const PILLAR_PEAK = PILLAR_ORDER.map((id) => pillars[id].peakRgb);

  const canvas = document.getElementById("starCanvas");
  const ctx = canvas.getContext("2d", { alpha: false });
  const drawer = document.getElementById("drawer");
  const drawerBody = document.getElementById("drawerBody");
  const cardinalsEl = document.getElementById("cardinals");
  const btnPause = document.getElementById("btnPause");
  const btnFit = document.getElementById("btnFit");
  const btnClose = document.getElementById("btnClose");
  const btnHome = document.getElementById("btnHome");
  const labelEls = {
    beauty: document.getElementById("lblBeauty"),
    narrative: document.getElementById("lblNarrative"),
    agency: document.getElementById("lblAgency"),
    normality: document.getElementById("lblNormality"),
  };

  function decodeRowRle(s) {
    return s.indexOf("\t") >= 0 ? s.replace(/\t(\d+);/g, (_, n) => " ".repeat(Number(n))) : s;
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function smoothstep(e0, e1, x) {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function angleDiff(a, b) {
    let d = a - b;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return Math.abs(d);
  }

  // Deterministic lightweight hash for organic per-character turbulence & mass variation
  function hash2(x, y) {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return s - Math.floor(s);
  }

  // ------------------------------------------------------------------
  // 1. PRE-RENDERED GPU MONOSPACE GLYPH ATLAS (zero fillText stutter!)
  // ------------------------------------------------------------------
  // 6 color rows: 0=pearl-white, 1=beauty-gold, 2=narrative-coral, 3=normality-sage, 4=agency-blue, 5=hot-white
  const ATLAS_CHAR_START = 33;
  const ATLAS_CHAR_COUNT = 94; // ASCII 33..126
  const ATLAS_CELL = 24;
  const ATLAS_COLORS = [
    "#ece6d9", // 0: resting pearl
    "#f5c45e", // 1: beauty gold
    "#f2725c", // 2: narrative coral
    "#60d69a", // 3: normality sage
    "#54b8ff", // 4: agency blue
    "#fffdf5", // 5: incandescent peak
  ];
  const glyphAtlas = document.createElement("canvas");
  glyphAtlas.width = ATLAS_CHAR_COUNT * ATLAS_CELL;
  glyphAtlas.height = ATLAS_COLORS.length * ATLAS_CELL;
  {
    const g = glyphAtlas.getContext("2d");
    g.font = `${Math.round(ATLAS_CELL * 0.92)}px ${FONT_FAMILY}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    for (let row = 0; row < ATLAS_COLORS.length; row++) {
      g.fillStyle = ATLAS_COLORS[row];
      const cy = (row + 0.5) * ATLAS_CELL;
      for (let i = 0; i < ATLAS_CHAR_COUNT; i++) {
        g.fillText(String.fromCharCode(ATLAS_CHAR_START + i), (i + 0.5) * ATLAS_CELL, cy);
      }
    }
  }

  // ------------------------------------------------------------------
  // 2. DECODE 72 OPTICAL STAR FRAMES + PER-CELL COLOR & PARTICLE POOL
  // ------------------------------------------------------------------
  const frames = [];
  {
    const f0 = starData.base.map(decodeRowRle);
    frames.push(f0);
    let prev = f0;
    const deltas = starData.deltas || [];
    for (let i = 0; i < deltas.length; i++) {
      const next = prev.slice();
      const diff = deltas[i];
      for (let j = 0; j < diff.length; j++) {
        next[diff[j][0]] = decodeRowRle(diff[j][1]);
      }
      frames.push(next);
      prev = next;
    }
  }
  const N_FRAMES = frames.length;
  const FPS = starData.fps || 12.0;

  const GLYPH_LUMA = new Float32Array(128);
  GLYPH_LUMA.fill(0.76);
  const lumaTable = {
    "`": 0.42, "'": 0.46, ".": 0.44, ",": 0.48,
    ":": 0.56, ";": 0.62, "-": 0.58, "_": 0.60, '"': 0.58,
    "~": 0.66, "=": 0.74, "!": 0.66, "|": 0.75,
    "/": 0.74, "\\": 0.74, "(": 0.78, ")": 0.78,
    "+": 0.72, "x": 0.76, "o": 0.80, "I": 0.84,
    "X": 0.86, "O": 0.90, "H": 0.90,
    "#": 0.95, "%": 0.97, "&": 0.99, "@": 1.00,
  };
  for (const [ch, val] of Object.entries(lumaTable)) {
    GLYPH_LUMA[ch.charCodeAt(0)] = val;
  }

  // Map 128x128 ownerGrid + build individual ASCII character particle pool (~2,800 chars!)
  const ownerGrid = new Int16Array(N * N);
  ownerGrid.fill(-1);
  const cellToParticle = new Int32Array(N * N);
  cellToParticle.fill(-1);
  const alphaMap = new Map();
  for (let i = 0; i < shardData.alphabet.length; i++) {
    alphaMap.set(shardData.alphabet.charCodeAt(i), i);
  }

  const pColsList = [];
  const pRowsList = [];
  const pShardList = [];
  for (let r = 0; r < N; r++) {
    const row = shardData.ownerRows[r];
    const base = r * N;
    for (let c = 0; c < N; c++) {
      const code = row.charCodeAt(c);
      if (code === 32) continue;
      const sid = alphaMap.get(code);
      if (sid !== undefined) {
        ownerGrid[base + c] = sid;
        cellToParticle[base + c] = pColsList.length;
        pColsList.push(c);
        pRowsList.push(r);
        pShardList.push(sid);
      }
    }
  }

  const NUM_P = pColsList.length;
  const pCol = new Uint8Array(pColsList);
  const pRow = new Uint8Array(pRowsList);
  const pShard = new Uint8Array(pShardList);
  const pPillarIdx = new Uint8Array(NUM_P); // 0..3 matching PILLAR_ORDER
  const pOx = new Float32Array(NUM_P);
  const pOy = new Float32Array(NUM_P);
  const pVx = new Float32Array(NUM_P);
  const pVy = new Float32Array(NUM_P);
  const pRot = new Float32Array(NUM_P);
  const pVrot = new Float32Array(NUM_P);
  const pHold = new Float32Array(NUM_P);
  const pMass = new Float32Array(NUM_P); // lighter edge glyphs blow further & faster
  const pSeed = new Float32Array(NUM_P);

  for (let i = 0; i < NUM_P; i++) {
    const c = pCol[i], r = pRow[i];
    const sh = shardData.shards[pShard[i]];
    pPillarIdx[i] = PILLAR_ORDER.indexOf(sh.pillar);
    const rnd = hash2(c, r);
    const ch0 = frames[0][r].charCodeAt(c);
    const lum = ch0 > 32 && ch0 < 128 ? GLYPH_LUMA[ch0] : 0.6;
    pMass[i] = 0.58 + 0.55 * lum + 0.30 * rnd;
    pSeed[i] = rnd * Math.PI * 2;
  }

  // Per-cell smooth angular color LUT for intact 128x128 star glow
  const cellColR = new Float32Array(N * N);
  const cellColG = new Float32Array(N * N);
  const cellColB = new Float32Array(N * N);
  const cellPeakR = new Float32Array(N * N);
  const cellPeakG = new Float32Array(N * N);
  const cellPeakB = new Float32Array(N * N);
  const armWeights = [
    new Float32Array(N * N),
    new Float32Array(N * N),
    new Float32Array(N * N),
    new Float32Array(N * N),
  ];

  for (let r = 0; r < N; r++) {
    const dy = r - HALF;
    for (let c = 0; c < N; c++) {
      const dx = c - HALF;
      const idx = r * N + c;
      const rn = Math.hypot(dx, dy) / HALF;
      const ang = Math.atan2(dy, dx);

      let wSum = 0;
      let rr = 0, gg = 0, bb = 0;
      let pr = 0, pg = 0, pb = 0;
      for (let p = 0; p < 4; p++) {
        const d = angleDiff(ang, PILLAR_ANGLES[p]);
        const w = Math.pow(Math.max(0, Math.cos(d)), 2.5);
        armWeights[p][idx] = Math.pow(Math.max(0, Math.cos(d)), 3.2) * smoothstep(0.06, 0.24, rn);
        wSum += w;
        rr += w * PILLAR_RGB[p][0];
        gg += w * PILLAR_RGB[p][1];
        bb += w * PILLAR_RGB[p][2];
        pr += w * PILLAR_PEAK[p][0];
        pg += w * PILLAR_PEAK[p][1];
        pb += w * PILLAR_PEAK[p][2];
      }
      if (wSum > 1e-6) {
        rr /= wSum; gg /= wSum; bb /= wSum;
        pr /= wSum; pg /= wSum; pb /= wSum;
      }

      const heartMix = (1 - smoothstep(0.02, 0.17, rn)) * 0.26;
      cellColR[idx] = rr * (1 - heartMix) + 252 * heartMix;
      cellColG[idx] = gg * (1 - heartMix) + 244 * heartMix;
      cellColB[idx] = bb * (1 - heartMix) + 228 * heartMix;
      cellPeakR[idx] = pr * (1 - heartMix) + 255 * heartMix;
      cellPeakG[idx] = pg * (1 - heartMix) + 255 * heartMix;
      cellPeakB[idx] = pb * (1 - heartMix) + 255 * heartMix;
    }
  }

  // ------------------------------------------------------------------
  // 3. 48 TAPESTRY SHARDS — EACH BUILT FROM 4 LOOSE FLOATING TEXT CHUNKS
  // ------------------------------------------------------------------
  // Lazy frame-by-frame delta decoder + throttled script queue (zero zoom stutter!)
  const tapData = new Map();
  const tapManualPage = new Map();
  const tapQueued = new Set();
  const tapLoadQueue = [];
  let tapLoadingCount = 0;
  const MAX_CONCURRENT_LOADS = 2;

  function pumpTapQueue() {
    while (tapLoadingCount < MAX_CONCURRENT_LOADS && tapLoadQueue.length > 0) {
      const sh = tapLoadQueue.shift();
      const entry = tapData.get(sh.key);
      if (entry && entry.full) continue;
      tapLoadingCount++;
      const el = document.createElement("script");
      el.src = `tapestry-data/cell_${sh.gx}_${sh.gy}.js?v=${sh.v}`;
      el.onload = el.onerror = () => {
        el.remove();
        tapLoadingCount = Math.max(0, tapLoadingCount - 1);
        pumpTapQueue();
      };
      document.head.appendChild(el);
    }
  }

  function ensureTapLoaded(sh, highPriority) {
    const entry = tapData.get(sh.key);
    if ((entry && entry.full) || tapQueued.has(sh.key)) return;
    tapQueued.add(sh.key);
    if (highPriority) tapLoadQueue.unshift(sh);
    else tapLoadQueue.push(sh);
    pumpTapQueue();
  }

  // Lazy delta decoder: decodes frames incrementally on demand instead of blocking 200ms upfront
  window.__utopiaCell = (o) => {
    const key = o.x + "," + o.y;
    const prevEntry = tapData.get(key);
    if (o.v === 2 && Array.isArray(o.base)) {
      const f0 = prevEntry ? prevEntry.frames[0] : o.base.map(decodeRowRle);
      const deltas = o.deltas || [];
      tapData.set(key, {
        key,
        frames: [f0],
        deltas,
        totalFrames: 1 + deltas.length,
        full: true,
      });
    } else {
      const decoded = (o.frames || []).map((t) => t.split("\n"));
      tapData.set(key, {
        key,
        frames: decoded,
        deltas: null,
        totalFrames: decoded.length,
        full: true,
      });
    }
  };

  function getDecodedTapFrame(entry, fIdx) {
    const target = clamp(fIdx, 0, entry.totalFrames - 1);
    if (target < entry.frames.length) return entry.frames[target];
    if (!entry.deltas) return entry.frames[0];
    // Decode incrementally up to target (typically 1 step per animation tick -> <0.02ms!)
    let prev = entry.frames[entry.frames.length - 1];
    for (let i = entry.frames.length; i <= target; i++) {
      const diff = entry.deltas[i - 1];
      const next = prev.slice();
      for (let j = 0; j < diff.length; j++) {
        next[diff[j][0]] = decodeRowRle(diff[j][1]);
      }
      entry.frames.push(next);
      prev = next;
    }
    return entry.frames[target];
  }

  const shards = shardData.shards.map((raw) => {
    const p = pillars[raw.pillar];
    const pIdx = PILLAR_ORDER.indexOf(raw.pillar);
    const key = raw.gx + "," + raw.gy;
    const f0 = raw.base.map(decodeRowRle);
    tapData.set(key, { key, frames: [f0], deltas: null, totalFrames: 1, full: raw.frames <= 1 });

    // 4 loose organic quadrant sub-chunks (TL, TR, BL, BR) per tapestry piece so the
    // tapestry text loosely holds together in wind instead of moving as a stiff square block!
    const chunks = [
      { qx: 0, qy: 0, lx: -0.25, ly: -0.25 },
      { qx: 1, qy: 0, lx: 0.25, ly: -0.25 },
      { qx: 0, qy: 1, lx: -0.25, ly: 0.25 },
      { qx: 1, qy: 1, lx: 0.25, ly: 0.25 },
    ].map((q, qi) => ({
      ...q,
      ox: 0,
      oy: 0,
      vx: 0,
      vy: 0,
      rot: 0,
      vrot: 0,
      hold: 0,
      windReveal: 0,
      mass: 0.85 + 0.35 * hash2(raw.id * 5 + qi, raw.gx * 13 + raw.gy),
      seed: hash2(raw.id + 17, qi * 31) * Math.PI * 2,
    }));

    return {
      ...raw,
      key,
      pillarIdx: pIdx,
      atlasRow: pIdx + 1, // 1=beauty, 2=narrative, 3=normality, 4=agency
      rgb: p.rgb,
      peakRgb: p.peakRgb,
      hex: p.hex,
      chunks,
      // Last drawn screen bounds for crisp click hit-testing
      hitCx: 0,
      hitCy: 0,
      hitR: 0,
      hitVisible: false,
      lastDrawnBmp: null,
    };
  });

  // ------------------------------------------------------------------
  // 4. ZERO-STUTTER TRANSPARENT TAPESTRY CACHE (2 LODs + Per-Frame Budget!)
  // ------------------------------------------------------------------
  // Transparent background ONLY — pure floating ASCII text, NO dark square cards!
  // Each bitmap is cached in neutral pearl (colorRow=0) OR highlighted pillar color (colorRow=1..4).
  const tapBmpCache = new Map();
  let tapBmpBytes = 0;
  const TAP_CACHE_LIMIT = 140 * 1024 * 1024;
  let buildsThisFrame = 0;
  let lastWheelTime = 0;
  const MAX_BUILDS_PER_FRAME = 2; // Hard budget guarantees locked 60fps even mid-zoom!

  function buildTapTransparentBitmap(entry, fIdx, lod, atlasRow) {
    const rows = getDecodedTapFrame(entry, fIdx);
    const sz = TAP_SIZE * lod;
    const c = document.createElement("canvas");
    c.width = sz;
    c.height = sz;
    const g = c.getContext("2d");
    const sy = atlasRow * ATLAS_CELL;
    const drawSz = lod * 1.16;
    const pad = (lod - drawSz) * 0.5;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const dy = r * lod + pad;
      for (let col = 0; col < row.length; col++) {
        const code = row.charCodeAt(col);
        if (code < ATLAS_CHAR_START || code >= ATLAS_CHAR_START + ATLAS_CHAR_COUNT) continue;
        g.drawImage(
          glyphAtlas,
          (code - ATLAS_CHAR_START) * ATLAS_CELL, sy, ATLAS_CELL, ATLAS_CELL,
          col * lod + pad, dy, drawSz, drawSz
        );
      }
    }
    return c;
  }

  function getTapTransparentBitmap(sh, entry, fIdx, wantHighLod, atlasRow) {
    const lod = wantHighLod ? 8 : 4; // Only 2 LOD tiers: 256px (fast mid-zoom) and 512px (crisp close-up)
    const k = `${entry.key}|${fIdx}|${lod}|${atlasRow}`;
    const hit = tapBmpCache.get(k);
    if (hit) {
      tapBmpCache.delete(k);
      tapBmpCache.set(k, hit);
      sh.lastDrawnBmp = hit;
      return hit;
    }

    // Defer heavy LOD upgrades during active wheel scrolling so zooming stays 100% locked 60fps!
    const wheelBusy = (performance.now() - lastWheelTime) < 120;
    const frameBudget = wheelBusy ? 1 : MAX_BUILDS_PER_FRAME;
    if (buildsThisFrame >= frameBudget || (wheelBusy && wantHighLod)) {
      const altLod = wantHighLod ? 4 : 8;
      const altHit = tapBmpCache.get(`${entry.key}|${fIdx}|${altLod}|${atlasRow}`);
      if (altHit) return altHit;
      const f0Hit = tapBmpCache.get(`${entry.key}|0|4|${atlasRow}`) || tapBmpCache.get(`${entry.key}|0|4|0`);
      if (f0Hit) return f0Hit;
      if (sh.lastDrawnBmp) return sh.lastDrawnBmp;
    }

    buildsThisFrame++;
    const bmp = buildTapTransparentBitmap(entry, fIdx, lod, atlasRow);
    tapBmpCache.set(k, bmp);
    tapBmpBytes += bmp.width * bmp.height * 4;
    for (const [oldK, oldBmp] of tapBmpCache) {
      if (tapBmpBytes <= TAP_CACHE_LIMIT || oldK === k) break;
      tapBmpCache.delete(oldK);
      tapBmpBytes -= oldBmp.width * oldBmp.height * 4;
    }
    sh.lastDrawnBmp = bmp;
    return bmp;
  }

  function tapFrameIndex(sh, entry) {
    if (!entry || entry.totalFrames <= 1) return 0;
    if (tapManualPage.has(sh.key)) {
      return tapManualPage.get(sh.key) % entry.totalFrames;
    }
    if (sh.fps <= 0) return 0;
    return Math.floor(animClock * sh.fps) % entry.totalFrames;
  }

  // Direct ultra-crisp atlas blitting when zoomed deep (> 9px per 64x64 tapestry glyph)
  function drawTapChunkDirect(entry, fIdx, atlasRow, qx, qy, sx, sy, halfPx) {
    const rows = getDecodedTapFrame(entry, fIdx);
    const step = halfPx / 32;
    const drawSz = step * 1.15;
    const pad = (step - drawSz) * 0.5;
    const srcY = atlasRow * ATLAS_CELL;
    const rStart = qy * 32;
    const cStart = qx * 32;
    const r0 = Math.max(0, Math.floor(-sy / step));
    const r1 = Math.min(31, Math.floor((H - sy) / step));
    const c0 = Math.max(0, Math.floor(-sx / step));
    const c1 = Math.min(31, Math.floor((W - sx) / step));
    for (let r = r0; r <= r1; r++) {
      const row = rows[rStart + r];
      if (!row) continue;
      const dy = sy + r * step + pad;
      for (let c = c0; c <= c1; c++) {
        const code = row.charCodeAt(cStart + c);
        if (code < ATLAS_CHAR_START || code >= ATLAS_CHAR_START + ATLAS_CHAR_COUNT) continue;
        ctx.drawImage(
          glyphAtlas,
          (code - ATLAS_CHAR_START) * ATLAS_CELL, srcY, ATLAS_CELL, ATLAS_CELL,
          sx + c * step + pad, dy, drawSz, drawSz
        );
      }
    }
  }

  // ------------------------------------------------------------------
  // 5. SIMULATION, CAMERA & RENDERING SURFACES
  // ------------------------------------------------------------------
  const heat = new Float32Array(N * N);
  const activeMask = new Uint8Array(N * N);
  const armGlow = new Float32Array(4);
  const ripples = [];
  const windTrail = []; // Fleeting visual wind streamlines while dragging
  // Individual ASCII characters shed directly off moving tapestry pieces that fly & spring back into their squares
  const tapSparks = [];
  const MAX_TAP_SPARKS = 520;

  let paused = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let animClock = 0;
  let lastFrameIdx = -1;
  let lastTime = 0;

  let activePillar = null;
  let selectedShard = null;
  let hoverShard = null;
  let labelHover = null;
  let drawerPreviewCanvas = null;

  const cam = { x: HALF + 0.5, y: HALF + 0.5, s: 1.0 };
  let camFly = null;
  const MIN_ZOOM = 1.0;
  const MAX_ZOOM = 22.0;

  let dpr = 1, W = 0, H = 0, availW = 0;
  let viewCX = 0, targetViewCX = 0;
  let starSize = 600, baseCellPx = 5;

  const frameCache = new Array(N_FRAMES).fill(null);
  let cachedStarPx = 0;
  const starLayer = document.createElement("canvas");
  const starCtx = starLayer.getContext("2d");
  const heatMaskCanvas = document.createElement("canvas");
  heatMaskCanvas.width = N;
  heatMaskCanvas.height = N;
  const heatMaskCtx = heatMaskCanvas.getContext("2d");
  const litLayer = document.createElement("canvas");
  const litCtx = litLayer.getContext("2d");
  const bloomA = document.createElement("canvas");
  const bloomACtx = bloomA.getContext("2d");
  const bloomB = document.createElement("canvas");
  const bloomBCtx = bloomB.getContext("2d");

  function clearFrameCache() {
    for (let i = 0; i < N_FRAMES; i++) frameCache[i] = null;
  }

  function isDrawerOpen() {
    return activePillar !== null || selectedShard !== null;
  }

  function computeLayout(snap) {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);

    const drawerOpen = isDrawerOpen();
    const sideBySide = drawerOpen && W >= 960;
    const drawerW = sideBySide ? Math.min(400, Math.round(W * 0.36)) : 0;
    document.body.classList.toggle("drawer-overlay", drawerOpen && !sideBySide);
    document.documentElement.style.setProperty("--drawer-w", sideBySide ? (drawerW + "px") : "400px");
    availW = W - drawerW;

    const padY = Math.max(62, Math.min(86, H * 0.095));
    const padX = Math.max(96, Math.min(148, availW * 0.14));
    const newStarSize = Math.max(240, Math.floor(Math.min(availW - padX * 2, H - padY * 2)));

    if (Math.abs(newStarSize - starSize) >= 2 || cachedStarPx === 0) {
      starSize = newStarSize;
      baseCellPx = starSize / N;
      const phys = Math.max(256, Math.round(starSize * dpr));
      cachedStarPx = phys;
      starLayer.width = phys;
      starLayer.height = phys;
      const b1 = Math.max(128, Math.round(phys * 0.30));
      const b2 = Math.max(56, Math.round(phys * 0.13));
      litLayer.width = b1;
      litLayer.height = b1;
      bloomA.width = b1;
      bloomA.height = b1;
      bloomB.width = b2;
      bloomB.height = b2;
      clearFrameCache();
    }

    targetViewCX = availW * 0.5;
    if (snap || viewCX === 0) viewCX = targetViewCX;
    clampCamera(cam);
    positionCardinals();
  }

  function worldToScreenX(wx) {
    return (wx - cam.x) * (baseCellPx * cam.s) + viewCX;
  }

  function worldToScreenY(wy) {
    return (wy - cam.y) * (baseCellPx * cam.s) + H * 0.5;
  }

  function screenToWorld(sx, sy) {
    const scale = baseCellPx * cam.s;
    return {
      wx: (sx - viewCX) / scale + cam.x,
      wy: (sy - H * 0.5) / scale + cam.y,
    };
  }

  function clampCamera(st) {
    st.s = clamp(st.s, MIN_ZOOM, MAX_ZOOM);
    const alpha = clamp(1 - MIN_ZOOM / st.s, 0, 1);
    const home = HALF + 0.5;
    const minX = home + (-10 - home) * alpha;
    const maxX = home + (N + 10 - home) * alpha;
    const minY = home + (-10 - home) * alpha;
    const maxY = home + (N + 10 - home) * alpha;
    st.x = clamp(st.x, minX, maxX);
    st.y = clamp(st.y, minY, maxY);
    return st;
  }

  function flyTo(x, y, s) {
    const dest = clampCamera({ x, y, s });
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      cam.x = dest.x; cam.y = dest.y; cam.s = dest.s; camFly = null;
    } else {
      camFly = dest;
    }
  }

  function zoomAt(sx, sy, factor) {
    const oldScale = baseCellPx * cam.s;
    const wx = (sx - viewCX) / oldScale + cam.x;
    const wy = (sy - H * 0.5) / oldScale + cam.y;
    const nextS = clamp(cam.s * factor, MIN_ZOOM, MAX_ZOOM);
    const newScale = baseCellPx * nextS;
    cam.s = nextS;
    cam.x = wx - (sx - viewCX) / newScale;
    cam.y = wy - (sy - H * 0.5) / newScale;
    clampCamera(cam);
    camFly = null;
  }

  function zoomToShard(sh) {
    if (!sh) return;
    ensureTapLoaded(sh, true);
    const targetPx = Math.min(availW * 0.68, H * 0.68);
    const targetS = clamp(targetPx / (sh.ts * baseCellPx), 5.5, 16.0);
    flyTo(sh.tx, sh.ty, targetS);
  }

  function resetView() {
    flyTo(HALF + 0.5, HALF + 0.5, 1.0);
  }

  function positionCardinals() {
    const fade = 1 - smoothstep(1.25, 2.0, cam.s);
    cardinalsEl.style.opacity = fade.toFixed(3);
    cardinalsEl.classList.toggle("zoom-hidden", fade < 0.08);
    if (fade < 0.01) return;

    const sx0 = worldToScreenX(0);
    const sy0 = worldToScreenY(0);
    const sx1 = worldToScreenX(N);
    const sy1 = worldToScreenY(N);
    const cx = (sx0 + sx1) * 0.5;
    const cy = (sy0 + sy1) * 0.5;
    const drawSize = sx1 - sx0;
    const gapV = clamp(drawSize * 0.045, 24, 36);
    const gapH = clamp(drawSize * 0.075, 44, 68);
    const rightBound = (availW || W) - 54;

    labelEls.beauty.style.left = cx + "px";
    labelEls.beauty.style.top = Math.max(30, sy0 - gapV) + "px";
    labelEls.normality.style.left = cx + "px";
    labelEls.normality.style.top = Math.min(H - 28, sy1 + gapV) + "px";
    labelEls.agency.style.left = Math.max(46, sx0 - gapH) + "px";
    labelEls.agency.style.top = cy + "px";
    labelEls.narrative.style.left = Math.min(rightBound, sx1 + gapH) + "px";
    labelEls.narrative.style.top = cy + "px";
  }

  function getRestingFrameCanvas(f) {
    let c = frameCache[f];
    if (c) return c;

    c = document.createElement("canvas");
    c.width = cachedStarPx;
    c.height = cachedStarPx;
    const g = c.getContext("2d");
    const step = cachedStarPx / N;
    g.font = (step * 1.12).toFixed(2) + "px " + FONT_FAMILY;
    g.textAlign = "center";
    g.textBaseline = "middle";

    const buckets = [
      { max: 0.50, fill: "rgba(182, 192, 210, 0.42)", list: [] },
      { max: 0.65, fill: "rgba(212, 215, 222, 0.64)", list: [] },
      { max: 0.79, fill: "rgba(232, 228, 220, 0.80)", list: [] },
      { max: 0.91, fill: "rgba(245, 240, 230, 0.92)", list: [] },
      { max: 2.00, fill: "rgba(255, 252, 244, 1.00)", list: [] },
    ];

    const rows = frames[f];
    for (let r = 0; r < N; r++) {
      const row = rows[r];
      const py = (r + 0.5) * step;
      for (let col = 0; col < N; col++) {
        const ch = row[col];
        if (ch === " ") continue;
        const lum = GLYPH_LUMA[ch.charCodeAt(0)];
        for (let b = 0; b < buckets.length; b++) {
          if (lum <= buckets[b].max) {
            buckets[b].list.push(ch, (col + 0.5) * step, py);
            break;
          }
        }
      }
    }

    for (let b = 0; b < buckets.length; b++) {
      const arr = buckets[b].list;
      if (!arr.length) continue;
      g.fillStyle = buckets[b].fill;
      for (let i = 0; i < arr.length; i += 3) {
        g.fillText(arr[i], arr[i + 1], arr[i + 2]);
      }
    }

    frameCache[f] = c;
    return c;
  }

  function updateActiveMask(f) {
    if (f === lastFrameIdx) return;
    lastFrameIdx = f;
    const rows = frames[f];
    for (let r = 0; r < N; r++) {
      const row = rows[r];
      const base = r * N;
      for (let col = 0; col < N; col++) {
        activeMask[base + col] = row.charCodeAt(col) === 32 ? 0 : 1;
      }
    }
  }

  // ------------------------------------------------------------------
  // 6. MOUSE COLOR GLOW BRUSH + DIRECTIONAL WIND GUST PHYSICS
  // ------------------------------------------------------------------
  let pointerActive = false;
  let prevWorldX = 0, prevWorldY = 0;
  let lastWorldX = -999, lastWorldY = -999;

  function depositBrush(gx, gy, radius, strength) {
    const r0 = Math.max(0, Math.floor(gy - radius));
    const r1 = Math.min(N - 1, Math.ceil(gy + radius));
    const c0 = Math.max(0, Math.floor(gx - radius));
    const c1 = Math.min(N - 1, Math.ceil(gx + radius));
    const invTwoSig2 = 1 / (2 * (radius * 0.42) * (radius * 0.42));
    const rad2 = radius * radius;

    for (let r = r0; r <= r1; r++) {
      const dy = r - gy;
      const dy2 = dy * dy;
      const base = r * N;
      for (let c = c0; c <= c1; c++) {
        const dx = c - gx;
        const d2 = dx * dx + dy2;
        if (d2 > rad2) continue;
        const w = Math.exp(-d2 * invTwoSig2);
        const idx = base + c;
        const next = heat[idx] + strength * w;
        heat[idx] = next > 1.38 ? 1.38 : next;
      }
    }
  }

  function traceSegment(x0, y0, x1, y1, boost) {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(dist / 0.9));
    const speedFactor = Math.min(1.35, 1.0 + dist * 0.025);
    const radius = 11.0 * (0.94 + 0.12 * speedFactor);
    const strength = 0.44 * (boost || 1.0);
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      depositBrush(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius, strength);
    }
  }

  // Sweeping directional wind gust: blows apart individual star ASCII chars + loose tapestry text chunks!
  function applyWindGust(x0, y0, x1, y1, dtSec) {
    const dwx = x1 - x0;
    const dwy = y1 - y0;
    const segLen = Math.hypot(dwx, dwy);
    if (segLen < 0.08) return;

    const dirX = dwx / segLen;
    const dirY = dwy / segLen;
    // Perpendicular vector for swirling turbulence eddies
    const perpX = -dirY;
    const perpY = dirX;
    const windSpeed = clamp(segLen / Math.max(dtSec, 0.012), 16, 175);
    const gustRadius = 24.0 / Math.sqrt(Math.max(1, cam.s * 0.55));
    const gustR2 = gustRadius * gustRadius;

    // 1. Blow apart individual ASCII characters along the wind corridor
    for (let i = 0; i < NUM_P; i++) {
      const px = pCol[i] + 0.5 + pOx[i];
      const py = pRow[i] + 0.5 + pOy[i];

      // Closest point on drag segment (x0,y0) -> (x1,y1)
      const apx = px - x0;
      const apy = py - y0;
      const proj = clamp((apx * dirX + apy * dirY) / segLen, 0, 1);
      const cx = x0 + dirX * (proj * segLen);
      const cy = y0 + dirY * (proj * segLen);
      const dx = px - cx;
      const dy = py - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 > gustR2) continue;

      const dist = Math.sqrt(d2);
      const falloff = Math.pow(1 - dist / gustRadius, 1.35);
      const invMass = 1.0 / pMass[i];

      // Signed lateral offset from wind centerline -> fans characters outward as they stream downwind
      const lateral = dx * perpX + dy * perpY;
      const latSign = lateral >= 0 ? 1 : -1;
      const curl = Math.sin(pSeed[i] + animClock * 4.5 + dist * 0.25);

      const fwdBoost = windSpeed * 0.42 * falloff * invMass;
      const fanBoost = windSpeed * (0.14 * latSign + 0.13 * curl) * falloff * invMass;

      pVx[i] += (dirX * fwdBoost + perpX * fanBoost);
      pVy[i] += (dirY * fwdBoost + perpY * fanBoost);
      pVrot[i] += (curl * 3.8 + latSign * 1.4) * falloff * invMass;
      pHold[i] = Math.max(pHold[i], 0.45 + 0.65 * falloff);

      // Ignite the blown character with its pillar color!
      const cellIdx = pRow[i] * N + pCol[i];
      heat[cellIdx] = Math.min(1.38, Math.max(heat[cellIdx], 0.62 + 0.65 * falloff));
    }

    // 2. Blow loose borderless tapestry text chunks into the wake of the wind!
    const chunkRadius = gustRadius * 1.25;
    for (let s = 0; s < shards.length; s++) {
      const sh = shards[s];
      let touchedShard = false;
      for (let q = 0; q < 4; q++) {
        const ch = sh.chunks[q];
        const baseX = sh.cx + (sh.tx - sh.cx) * smoothstep(1.65, 4.75, cam.s) + ch.lx * sh.ts;
        const baseY = sh.cy + (sh.ty - sh.cy) * smoothstep(1.65, 4.75, cam.s) + ch.ly * sh.ts;
        const px = baseX + ch.ox;
        const py = baseY + ch.oy;

        const apx = px - x0;
        const apy = py - y0;
        const proj = clamp((apx * dirX + apy * dirY) / segLen, 0, 1);
        const cx = x0 + dirX * (proj * segLen);
        const cy = y0 + dirY * (proj * segLen);
        const dx = px - cx;
        const dy = py - cy;
        const dist = Math.hypot(dx, dy);
        if (dist > chunkRadius) continue;

        touchedShard = true;
        const falloff = Math.pow(1 - dist / chunkRadius, 1.3);
        const invM = 1.0 / ch.mass;
        const lateral = dx * perpX + dy * perpY;
        const latSign = lateral >= 0 ? 1 : -1;
        const eddy = Math.sin(ch.seed + animClock * 3.0);

        const fwd = windSpeed * 0.30 * falloff * invM;
        const spread = windSpeed * (0.14 * latSign + 0.08 * eddy) * falloff * invM;
        ch.vx += dirX * fwd + perpX * spread;
        ch.vy += dirY * fwd + perpY * spread;
        ch.vrot += (eddy * 0.9 + latSign * 0.35) * falloff * invM;
        ch.hold = Math.max(ch.hold, 0.72 + 0.75 * falloff);
        ch.windReveal = Math.min(1, Math.max(ch.windReveal, falloff * 1.25));

        // Shed real individual ASCII characters right off this moving tapestry chunk!
        if (falloff > 0.22 && tapSparks.length < MAX_TAP_SPARKS) {
          const entry = tapData.get(sh.key);
          if (entry) {
            const tapRows = getDecodedTapFrame(entry, tapFrameIndex(sh, entry));
            const count = falloff > 0.55 ? 3 : 2;
            for (let k = 0; k < count && tapSparks.length < MAX_TAP_SPARKS; k++) {
              const rr = ch.qy * 32 + Math.floor(Math.random() * 32);
              const cc = ch.qx * 32 + Math.floor(Math.random() * 32);
              const code = tapRows[rr] ? tapRows[rr].charCodeAt(cc) : 32;
              if (code < ATLAS_CHAR_START || code >= ATLAS_CHAR_START + ATLAS_CHAR_COUNT) continue;
              const lu = (cc / TAP_SIZE) - 0.5;
              const lv = (rr / TAP_SIZE) - 0.5;
              const homeX = sh.cx + (sh.tx - sh.cx) * smoothstep(1.6, 4.5, cam.s) + lu * sh.ts;
              const homeY = sh.cy + (sh.ty - sh.cy) * smoothstep(1.6, 4.5, cam.s) + lv * sh.ts;
              const jitter = (Math.random() - 0.5) * 0.55;
              const spSpeed = windSpeed * (0.36 + Math.random() * 0.32) * falloff;
              tapSparks.push({
                sh,
                code,
                lu,
                lv,
                ox: ch.ox + (Math.random() - 0.5) * 0.8,
                oy: ch.oy + (Math.random() - 0.5) * 0.8,
                vx: dirX * spSpeed + perpX * (windSpeed * (0.18 * latSign + jitter) * falloff),
                vy: dirY * spSpeed + perpY * (windSpeed * (0.18 * latSign + jitter) * falloff),
                rot: (Math.random() - 0.5) * 0.4,
                vrot: (Math.random() - 0.5) * 5.0,
                hold: 0.55 + Math.random() * 0.65,
                life: 1.0,
                homeX,
                homeY,
              });
            }
          }
        }
      }
      if (touchedShard) ensureTapLoaded(sh, false);
    }

    // Add fleeting translucent wind streamline point
    windTrail.push({ x: x1, y: y1, dx: dirX, dy: dirY, life: 1.0, speed: windSpeed });
    if (windTrail.length > 26) windTrail.shift();
  }

  function spawnRipple(gx, gy, rgb, strength, maxR) {
    ripples.push({
      cx: gx, cy: gy, r: 1.5, maxR: maxR || 76, speed: 82, strength: strength || 0.9, rgb: rgb || null,
    });
  }

  function spawnArmWave(pillarId) {
    const idx = PILLAR_ORDER.indexOf(pillarId);
    if (idx < 0) {
      spawnRipple(HALF, HALF, null, 0.85, 84);
      return;
    }
    ripples.push({
      cx: HALF, cy: HALF, r: 1.5, maxR: HALF + 16, speed: 78, strength: 1.0, rgb: pillars[pillarId].rgb, armOnly: idx,
    });
  }

  // Hit-testing shards (both resolved floating tapestry text AND 1x star ASCII)
  function shardAtScreen(sx, sy) {
    // 1. Check currently revealed / zoomed tapestry text footprints first
    let bestHit = null, bestDist = 1e9;
    for (let i = 0; i < shards.length; i++) {
      const sh = shards[i];
      if (!sh.hitVisible) continue;
      const d = Math.hypot(sx - sh.hitCx, sy - sh.hitCy);
      if (d <= sh.hitR && d < bestDist) {
        bestDist = d;
        bestHit = sh;
      }
    }
    if (bestHit) return bestHit;

    // 2. Fall back to 128x128 star ownerGrid
    const { wx, wy } = screenToWorld(sx, sy);
    if (wx < -3 || wx > N + 3 || wy < -3 || wy > N + 3) return null;
    const gr = Math.round(clamp(wy, 0, N - 1));
    const gc = Math.round(clamp(wx, 0, N - 1));
    const direct = ownerGrid[gr * N + gc];
    if (direct >= 0) return shards[direct];

    let best = null, bestD = 99;
    for (let dr = -2; dr <= 2; dr++) {
      const rr = gr + dr;
      if (rr < 0 || rr >= N) continue;
      for (let dc = -2; dc <= 2; dc++) {
        const cc = gc + dc;
        if (cc < 0 || cc >= N) continue;
        const sid = ownerGrid[rr * N + cc];
        if (sid >= 0) {
          const d = dr * dr + dc * dc;
          if (d < bestD) { bestD = d; best = shards[sid]; }
        }
      }
    }
    return best;
  }

  // ------------------------------------------------------------------
  // 7. SIDE DRAWER & SELECTION / HIGHLIGHTING
  // ------------------------------------------------------------------
  function syncLabelStates() {
    const curPillar = selectedShard ? selectedShard.pillar : activePillar;
    const hovPillar = hoverShard ? hoverShard.pillar : null;
    for (const id of PILLAR_ORDER) {
      const el = labelEls[id];
      el.classList.toggle("active", curPillar === id);
      el.classList.toggle("lit", hovPillar === id || labelHover === id);
    }
  }

  function setDrawerAccent(pillarId) {
    const p = pillars[pillarId] || pillars.heart;
    document.documentElement.style.setProperty("--accent", p.hex);
    document.documentElement.style.setProperty("--accent-rgb", p.rgb.join(", "));
    drawer.querySelectorAll(".drawer-tabs button").forEach((btn) => {
      const isCur = btn.dataset.pillar === pillarId;
      btn.classList.toggle("active", isCur);
      btn.setAttribute("aria-selected", String(isCur));
    });
  }

  function showDrawer() {
    document.body.classList.add("drawer-open");
    drawer.inert = false;
    drawer.setAttribute("aria-hidden", "false");
  }

  function openPillar(id, snap) {
    if (!pillars[id]) return;
    const changed = activePillar !== id || selectedShard !== null;
    selectedShard = null;
    activePillar = id;
    drawerPreviewCanvas = null;
    setDrawerAccent(id);
    showDrawer();

    const p = pillars[id];
    const itemsHtml = p.items.map((it) => {
      const heading = it.url
        ? `<a href="${it.url}" ${it.url.startsWith("http") ? 'target="_blank" rel="noopener"' : ""}>${it.title} &#8599;</a>`
        : it.title;
      return `<li class="work-item"><h3>${heading}</h3><p>${it.text}</p></li>`;
    }).join("");

    const linksHtml = p.links && p.links.length
      ? `<div class="link-row">${p.links.map((lk) =>
          `<a href="${lk.url}" ${lk.url.startsWith("http") ? 'target="_blank" rel="noopener"' : ""}>${lk.label} &#8599;</a>`
        ).join("")}</div>`
      : "";

    const pillarShards = shards.filter((s) => s.pillar === id);
    const shardsHtml = pillarShards.length
      ? `<div class="pillar-section"><div class="shard-list">${pillarShards.map((s) =>
          `<button class="shard-chip" type="button" data-shard="${s.id}"><span>${s.title}</span><span class="chip-kind">${s.medium === "paged" ? s.frames + "p" : s.medium}</span></button>`
        ).join("")}</div></div>`
      : "";

    const quoteHtml = p.quote ? `<blockquote class="quote-line">${p.quote}</blockquote>` : "";

    drawerBody.innerHTML =
      `<h2 class="pillar-title">${p.name}</h2>` +
      `<p class="pillar-lead">${p.lead}</p>` +
      `<div class="pillar-section"><ul class="work-list">${itemsHtml}</ul>${linksHtml}</div>` +
      shardsHtml +
      quoteHtml;
    drawerBody.scrollTop = 0;

    drawerBody.querySelectorAll("[data-shard]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sh = shards[Number(btn.dataset.shard)];
        if (sh) selectShard(sh, false);
      });
    });

    computeLayout(!!snap);
    syncLabelStates();
    if (changed) spawnArmWave(id);
  }

  function selectShard(sh, snap) {
    if (!sh) return;
    selectedShard = sh;
    activePillar = sh.pillar;
    ensureTapLoaded(sh, true);
    setDrawerAccent(sh.pillar);
    showDrawer();

    depositBrush(sh.cx, sh.cy, 10, 0.95);
    spawnRipple(sh.cx, sh.cy, sh.rgb, 0.85, 36);

    const isPaged = sh.medium === "paged" && sh.frames > 1;
    const linksHtml = sh.links && sh.links.length
      ? `<div class="link-row">${sh.links.map((lk) =>
          `<a href="${lk.url}" target="_blank" rel="noopener">${lk.label} &#8599;</a>`
        ).join("")}</div>`
      : "";

    const pageControls = isPaged
      ? `<button class="piece-action" id="btnPrevPage" type="button">prev</button>` +
        `<button class="piece-action" id="btnNextPage" type="button">next</button>` +
        `<span class="piece-page-label" id="pageIndicator">1 / ${sh.frames}</span>`
      : "";

    drawerBody.innerHTML =
      `<h2 class="pillar-title">${sh.title}</h2>` +
      `<p class="piece-meta">${pillars[sh.pillar].name} · ${sh.agent} · ${sh.frames > 1 ? sh.frames + (isPaged ? " pages" : " frames") : "static"}</p>` +
      `<div class="piece-preview-wrap">` +
        `<canvas class="piece-preview" id="piecePreview" width="384" height="384"></canvas>` +
        `<div class="piece-actions">` +
          `<button class="piece-action" id="btnZoomPiece" type="button">zoom to piece</button>` +
          pageControls +
        `</div>` +
      `</div>` +
      `<p class="pillar-lead">${sh.summary}</p>` +
      linksHtml;
    drawerBody.scrollTop = 0;

    drawerPreviewCanvas = document.getElementById("piecePreview");
    const btnZoom = document.getElementById("btnZoomPiece");
    if (btnZoom) btnZoom.addEventListener("click", () => zoomToShard(sh));

    if (isPaged) {
      const updatePage = (delta) => {
        const entry = tapData.get(sh.key);
        const total = entry ? entry.totalFrames : sh.frames;
        const cur = tapManualPage.has(sh.key) ? tapManualPage.get(sh.key) : 0;
        const nxt = ((cur + delta) % total + total) % total;
        tapManualPage.set(sh.key, nxt);
        const ind = document.getElementById("pageIndicator");
        if (ind) ind.textContent = `${nxt + 1} / ${sh.frames}`;
      };
      document.getElementById("btnPrevPage").addEventListener("click", () => updatePage(-1));
      document.getElementById("btnNextPage").addEventListener("click", () => updatePage(1));
    }

    computeLayout(!!snap);
    syncLabelStates();
  }

  function closeDrawer() {
    if (!isDrawerOpen()) return;
    activePillar = null;
    selectedShard = null;
    drawerPreviewCanvas = null;
    document.body.classList.remove("drawer-open");
    drawer.inert = true;
    drawer.setAttribute("aria-hidden", "true");
    computeLayout(false);
    syncLabelStates();
  }

  function drawDrawerPreview() {
    if (!selectedShard || !drawerPreviewCanvas) return;
    const entry = tapData.get(selectedShard.key);
    if (!entry) return;
    const f = tapFrameIndex(selectedShard, entry);
    const pCtx = drawerPreviewCanvas.getContext("2d");
    const sz = drawerPreviewCanvas.width;
    const bmp = getTapTransparentBitmap(selectedShard, entry, f, false, selectedShard.atlasRow);
    pCtx.clearRect(0, 0, sz, sz);
    pCtx.fillStyle = "#080a0f";
    pCtx.fillRect(0, 0, sz, sz);
    pCtx.imageSmoothingEnabled = true;
    pCtx.imageSmoothingQuality = "high";
    pCtx.drawImage(bmp, 0, 0, sz, sz);
  }

  function triggerOpeningPulse() {
    ripples.push({
      cx: HALF, cy: HALF, r: 0.5, maxR: HALF + 10, speed: 52, strength: 0.52, rgb: null,
    });
  }

  // ------------------------------------------------------------------
  // 8. MAIN 60 FPS RENDER & PHYSICS LOOP
  // ------------------------------------------------------------------
  const pointers = new Map();
  let dragMode = null; // "wind" | "pan" | "pinch" | null
  let downScreen = null;
  let downMoved = 0;
  let pinchDist = 0;
  let lastClickTime = 0, lastClickShard = null;
  let lastMoveTime = 0;

  function stepAndDraw(now) {
    const dt = lastTime === 0 ? 0.016 : clamp((now - lastTime) / 1000, 0, 0.05);
    lastTime = now;
    buildsThisFrame = 0;

    if (!paused) animClock += dt;
    const fIdx = ((Math.floor(animClock * FPS) % N_FRAMES) + N_FRAMES) % N_FRAMES;
    updateActiveMask(fIdx);
    const rows = frames[fIdx];

    // Smooth view-center slide
    if (Math.abs(targetViewCX - viewCX) > 0.35) {
      viewCX += (targetViewCX - viewCX) * (1 - Math.exp(-dt * 11));
    } else {
      viewCX = targetViewCX;
    }

    // Smooth camera flight
    if (camFly) {
      const k = 1 - Math.exp(-dt * 11.5);
      cam.x += (camFly.x - cam.x) * k;
      cam.y += (camFly.y - cam.y) * k;
      cam.s *= Math.pow(camFly.s / cam.s, k);
      if (
        Math.abs(camFly.x - cam.x) * baseCellPx * cam.s < 0.45 &&
        Math.abs(camFly.y - cam.y) * baseCellPx * cam.s < 0.45 &&
        Math.abs(camFly.s / cam.s - 1) < 0.004
      ) {
        cam.x = camFly.x; cam.y = camFly.y; cam.s = camFly.s;
        camFly = null;
      }
    }

    positionCardinals();
    const isMovedView = cam.s > 1.03 || Math.hypot(cam.x - (HALF + 0.5), cam.y - (HALF + 0.5)) > 1.5;
    btnFit.hidden = !isMovedView;

    if (pointerActive && dragMode !== "pan" && lastWorldX >= -4 && lastWorldX <= N + 4 && lastWorldY >= -4 && lastWorldY <= N + 4) {
      depositBrush(lastWorldX, lastWorldY, 8.5, dt * 1.65);
    }

    // Update individual star ASCII character wind physics
    let blownCount = 0;
    const blownIndices = [];
    for (let i = 0; i < NUM_P; i++) {
      const ox = pOx[i], oy = pOy[i], vx = pVx[i], vy = pVy[i];
      if (ox === 0 && oy === 0 && vx === 0 && vy === 0) continue;

      let hold = pHold[i];
      let nvx = vx, nvy = vy, nvr = pVrot[i];
      if (hold > 0) {
        hold = Math.max(0, hold - dt);
        pHold[i] = hold;
        // Gentle billowing flutter while carried by wind
        const flutter = Math.sin(animClock * 5.2 + pSeed[i]) * 2.4;
        nvx += (-ox * 0.75 + flutter) * dt;
        nvy += (-oy * 0.75 + Math.cos(animClock * 4.4 + pSeed[i]) * 2.4) * dt;
        const damp = Math.exp(-dt * 2.3);
        nvx *= damp; nvy *= damp;
        nvr = (nvr - pRot[i] * 1.8 * dt) * Math.exp(-dt * 2.8);
      } else {
        // Serene spring-back to exact home position in the star
        const k = 7.2 / pMass[i];
        nvx += (-ox * k) * dt;
        nvy += (-oy * k) * dt;
        const damp = Math.exp(-dt * 4.4);
        nvx *= damp; nvy *= damp;
        nvr = (nvr - pRot[i] * 10.5 * dt) * Math.exp(-dt * 5.0);
      }

      let nox = ox + nvx * dt;
      let noy = oy + nvy * dt;
      let nrot = pRot[i] + nvr * dt;

      // Soft outer leash
      const d = Math.hypot(nox, noy);
      if (d > 78) {
        const s = 78 / d;
        nox *= s; noy *= s;
        nvx *= 0.65; nvy *= 0.65;
      }

      if (d < 0.04 && Math.hypot(nvx, nvy) < 0.08 && Math.abs(nrot) < 0.008) {
        pOx[i] = 0; pOy[i] = 0; pVx[i] = 0; pVy[i] = 0; pRot[i] = 0; pVrot[i] = 0; pHold[i] = 0;
      } else {
        pOx[i] = nox; pOy[i] = noy; pVx[i] = nvx; pVy[i] = nvy; pRot[i] = nrot; pVrot[i] = nvr;
        blownCount++;
        blownIndices.push(i);
      }
    }

    // Update loose tapestry text chunk physics (4 loosely cohesive chunks per tapestry piece!)
    const zoomReveal = smoothstep(1.6, 4.5, cam.s);
    for (let s = 0; s < shards.length; s++) {
      const sh = shards[s];
      sh.hitVisible = false;
      const chunks = sh.chunks;

      // Compute sibling mean offset for soft cohesion so the 4 tapestry chunks loosely hold together!
      let avgOx = 0, avgOy = 0;
      for (let q = 0; q < 4; q++) { avgOx += chunks[q].ox; avgOy += chunks[q].oy; }
      avgOx *= 0.25; avgOy *= 0.25;

      for (let q = 0; q < 4; q++) {
        const ch = chunks[q];
        const displaced = Math.hypot(ch.ox, ch.oy) > 0.025 || Math.hypot(ch.vx, ch.vy) > 0.05 || Math.abs(ch.rot) > 0.003;
        if (displaced) {
          // Soft cohesion pulls each chunk gently toward its 3 siblings so the tapestry stays loosely recognizable
          const cohX = (avgOx - ch.ox) * 3.8;
          const cohY = (avgOy - ch.oy) * 3.8;

          if (ch.hold > 0) {
            ch.hold = Math.max(0, ch.hold - dt);
            ch.vx += (-ch.ox * 0.65 + cohX) * dt;
            ch.vy += (-ch.oy * 0.65 + cohY) * dt;
            const damp = Math.exp(-dt * 2.15);
            ch.vx *= damp; ch.vy *= damp;
            ch.vrot = (ch.vrot - ch.rot * 2.0 * dt) * Math.exp(-dt * 2.8);
          } else {
            ch.vx += (-ch.ox * 5.8 + cohX * 0.8) * dt;
            ch.vy += (-ch.oy * 5.8 + cohY * 0.8) * dt;
            const damp = Math.exp(-dt * 4.1);
            ch.vx *= damp; ch.vy *= damp;
            ch.vrot = (ch.vrot - ch.rot * 9.0 * dt) * Math.exp(-dt * 4.8);
          }

          ch.ox += ch.vx * dt;
          ch.oy += ch.vy * dt;
          ch.rot = clamp(ch.rot + ch.vrot * dt, -0.42, 0.42);

          const dist = Math.hypot(ch.ox, ch.oy);
          if (dist > 56) {
            const sc = 56 / dist;
            ch.ox *= sc; ch.oy *= sc;
            ch.vx *= 0.65; ch.vy *= 0.65;
          }
          if (dist < 0.03 && Math.hypot(ch.vx, ch.vy) < 0.06 && Math.abs(ch.rot) < 0.004) {
            ch.ox = 0; ch.oy = 0; ch.vx = 0; ch.vy = 0; ch.rot = 0; ch.vrot = 0; ch.hold = 0;
          }
        }
        const distNow = Math.hypot(ch.ox, ch.oy);
        const targetWindRev = smoothstep(1.2, 6.5, distNow);
        ch.windReveal += (targetWindRev - ch.windReveal) * (1 - Math.exp(-dt * (targetWindRev > ch.windReveal ? 12 : 4.5)));
      }
    }

    // Update individual tapestry-piece ASCII sparks (break off moving pieces, then stream back into squares!)
    for (let i = tapSparks.length - 1; i >= 0; i--) {
      const sp = tapSparks[i];
      if (sp.hold > 0) {
        sp.hold = Math.max(0, sp.hold - dt);
        sp.vx += (-sp.ox * 0.55 + Math.sin(animClock * 5.5 + i) * 2.2) * dt;
        sp.vy += (-sp.oy * 0.55 + Math.cos(animClock * 4.8 + i) * 2.2) * dt;
        const damp = Math.exp(-dt * 2.1);
        sp.vx *= damp; sp.vy *= damp;
      } else {
        sp.vx += (-sp.ox * 8.2) * dt;
        sp.vy += (-sp.oy * 8.2) * dt;
        const damp = Math.exp(-dt * 4.5);
        sp.vx *= damp; sp.vy *= damp;
      }
      sp.ox += sp.vx * dt;
      sp.oy += sp.vy * dt;
      sp.rot += sp.vrot * dt;
      sp.vrot *= Math.exp(-dt * 3.5);
      const dist = Math.hypot(sp.ox, sp.oy);
      if (dist > 68) {
        const sc = 68 / dist;
        sp.ox *= sc; sp.oy *= sc;
        sp.vx *= 0.6; sp.vy *= 0.6;
      }
      if (sp.hold <= 0 && dist < 0.35 && Math.hypot(sp.vx, sp.vy) < 1.2) {
        tapSparks.splice(i, 1);
      }
    }

    // Decay wind streamline visuals
    for (let i = windTrail.length - 1; i >= 0; i--) {
      windTrail[i].life -= dt * 3.8;
      if (windTrail[i].life <= 0) windTrail.splice(i, 1);
    }

    // Smooth hovered / selected arm illumination
    for (let p = 0; p < 4; p++) {
      const pid = PILLAR_ORDER[p];
      let target = 0;
      if (activePillar === pid && !selectedShard) target = 0.38;
      if (labelHover === pid) target = Math.max(target, 0.50);
      else if (hoverShard && hoverShard.pillar === pid && zoomReveal < 0.35) target = Math.max(target, 0.14);
      armGlow[p] += (target - armGlow[p]) * (1 - Math.exp(-dt * 7.5));
    }

    // Phosphor trail decay
    const decay = Math.exp(-dt * 1.35);
    for (let i = 0; i < N * N; i++) {
      const h = heat[i] * decay;
      heat[i] = h < 0.004 ? 0 : h;
    }

    for (let k = ripples.length - 1; k >= 0; k--) {
      const rp = ripples[k];
      rp.r += rp.speed * dt;
      if (rp.r > rp.maxR + 14) ripples.splice(k, 1);
    }

    // ------------------------------------------------------------------
    // STAGE 1: Obsidian Night Background
    // ------------------------------------------------------------------
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);

    const starScreenX0 = worldToScreenX(0);
    const starScreenY0 = worldToScreenY(0);
    const starScreenSize = starSize * cam.s;
    const centerSx = starScreenX0 + starScreenSize * 0.5;
    const centerSy = starScreenY0 + starScreenSize * 0.5;
    const scalePx = baseCellPx * cam.s;

    const bgGrad = ctx.createRadialGradient(centerSx, centerSy, starScreenSize * 0.02, centerSx, centerSy, starScreenSize * 0.62);
    bgGrad.addColorStop(0, "rgba(20, 24, 34, 0.34)");
    bgGrad.addColorStop(0.5, "rgba(10, 12, 18, 0.14)");
    bgGrad.addColorStop(1, "rgba(6, 7, 10, 0)");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    if (zoomReveal < 0.85) {
      const breathGlow = (0.065 + 0.020 * Math.sin((animClock * FPS / N_FRAMES) * Math.PI * 2)) * (1 - zoomReveal);
      const heartGrad = ctx.createRadialGradient(centerSx, centerSy, 0, centerSx, centerSy, starScreenSize * 0.24);
      heartGrad.addColorStop(0, `rgba(244, 238, 224, ${breathGlow.toFixed(3)})`);
      heartGrad.addColorStop(1, "rgba(244, 238, 224, 0)");
      ctx.fillStyle = heartGrad;
      ctx.fillRect(0, 0, W, H);
    }

    // ------------------------------------------------------------------
    // STAGE 2: Settled Macro Star ASCII + Glyph-Masked Optical Color Bloom
    // ------------------------------------------------------------------
    const macroStarAlpha = 1 - smoothstep(0.12, 0.82, zoomReveal);
    if (macroStarAlpha > 0.02) {
      const baseCanvas = getRestingFrameCanvas(fIdx);
      starCtx.globalCompositeOperation = "source-over";
      starCtx.clearRect(0, 0, cachedStarPx, cachedStarPx);
      starCtx.drawImage(baseCanvas, 0, 0);

      const physStep = cachedStarPx / N;

      // Punch out ONLY the individual characters currently blown loose by the wind!
      if (blownCount > 0) {
        starCtx.globalCompositeOperation = "destination-out";
        starCtx.fillStyle = "#000";
        const padCut = physStep * 0.16;
        for (let b = 0; b < blownIndices.length; b++) {
          const pi = blownIndices[b];
          starCtx.fillRect(
            pCol[pi] * physStep - padCut,
            pRow[pi] * physStep - padCut,
            physStep + padCut * 2,
            physStep + padCut * 2
          );
        }
      }

      // Skip expensive bloom blur once deeply zoomed out of the macro star
      const doBloom = macroStarAlpha > 0.15;
      if (doBloom) heatMaskCtx.clearRect(0, 0, N, N);
      starCtx.globalCompositeOperation = "source-atop";
      const padCell = physStep * 0.10;
      const hasArmGlow = armGlow[0] > 0.008 || armGlow[1] > 0.008 || armGlow[2] > 0.008 || armGlow[3] > 0.008;
      const hasRipples = ripples.length > 0;
      const selId = selectedShard ? selectedShard.id : -1;
      const hovId = hoverShard ? hoverShard.id : -1;
      let anyBloom = false;

      for (let r = 0; r < N; r++) {
        const base = r * N;
        for (let c = 0; c < N; c++) {
          const idx = base + c;
          if (!activeMask[idx]) continue;

          const pi = cellToParticle[idx];
          if (pi >= 0 && (pOx[pi] !== 0 || pOy[pi] !== 0)) continue;

          const sid = ownerGrid[idx];
          let energy = heat[idx];
          if (sid === selId) energy = Math.max(energy, 1.12);
          else if (sid === hovId) energy = Math.max(energy, 0.56);

          if (hasArmGlow) {
            energy += armGlow[0] * armWeights[0][idx]
              + armGlow[1] * armWeights[1][idx]
              + armGlow[2] * armWeights[2][idx]
              + armGlow[3] * armWeights[3][idx];
          }

          if (hasRipples) {
            for (let k = 0; k < ripples.length; k++) {
              const rp = ripples[k];
              const dist = Math.hypot(c - rp.cx, r - rp.cy);
              const band = Math.exp(-Math.pow((dist - rp.r) / 6.0, 2));
              if (band < 0.02) continue;
              const fade = Math.max(0, 1 - rp.r / rp.maxR);
              let mult = rp.strength * band * fade;
              if (rp.armOnly !== undefined) {
                mult *= (0.12 + 0.88 * armWeights[rp.armOnly][idx]);
              }
              energy += mult;
            }
          }

          if (energy < 0.018) continue;

          const t = Math.min(1, energy);
          const hot = clamp((energy - 0.88) * 1.15, 0, 1);
          const cr = Math.round(cellColR[idx] + (cellPeakR[idx] - cellColR[idx]) * hot);
          const cg = Math.round(cellColG[idx] + (cellPeakG[idx] - cellColG[idx]) * hot);
          const cb = Math.round(cellColB[idx] + (cellPeakB[idx] - cellColB[idx]) * hot);

          const tintAlpha = Math.min(1, Math.pow(t, 0.78));
          starCtx.fillStyle = `rgba(${cr},${cg},${cb},${tintAlpha.toFixed(3)})`;
          starCtx.fillRect(c * physStep - padCell, r * physStep - padCell, physStep + padCell * 2, physStep + padCell * 2);

          if (doBloom && energy > 0.09) {
            anyBloom = true;
            const maskA = Math.min(1, (energy - 0.07) * 0.82);
            heatMaskCtx.fillStyle = `rgba(255,255,255,${maskA.toFixed(3)})`;
            heatMaskCtx.fillRect(c, r, 1, 1);
          }
        }
      }

      if (anyBloom) {
        const b1 = litLayer.width;
        litCtx.globalCompositeOperation = "source-over";
        litCtx.clearRect(0, 0, b1, b1);
        litCtx.imageSmoothingEnabled = true;
        litCtx.imageSmoothingQuality = "high";
        litCtx.drawImage(starLayer, 0, 0, b1, b1);
        litCtx.globalCompositeOperation = "destination-in";
        litCtx.drawImage(heatMaskCanvas, 0, 0, b1, b1);

        bloomACtx.clearRect(0, 0, b1, b1);
        bloomACtx.imageSmoothingEnabled = true;
        bloomACtx.imageSmoothingQuality = "high";
        bloomACtx.globalAlpha = 0.55;
        bloomACtx.drawImage(litLayer, 0, 0);
        bloomACtx.globalAlpha = 0.28;
        bloomACtx.drawImage(litLayer, -1.4, 0);
        bloomACtx.drawImage(litLayer, 1.4, 0);
        bloomACtx.drawImage(litLayer, 0, -1.4);
        bloomACtx.drawImage(litLayer, 0, 1.4);
        bloomACtx.globalAlpha = 1;

        bloomBCtx.clearRect(0, 0, bloomB.width, bloomB.height);
        bloomBCtx.imageSmoothingEnabled = true;
        bloomBCtx.imageSmoothingQuality = "high";
        bloomBCtx.drawImage(bloomA, 0, 0, bloomB.width, bloomB.height);

        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.globalAlpha = 0.44 * macroStarAlpha;
        ctx.drawImage(bloomB, starScreenX0, starScreenY0, starScreenSize, starScreenSize);
        ctx.globalAlpha = 0.58 * macroStarAlpha;
        ctx.drawImage(bloomA, starScreenX0, starScreenY0, starScreenSize, starScreenSize);
        ctx.restore();
      }

      ctx.save();
      ctx.globalAlpha = macroStarAlpha;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(starLayer, starScreenX0, starScreenY0, starScreenSize, starScreenSize);
      ctx.restore();
    }

    // ------------------------------------------------------------------
    // STAGE 3: Tapestry Pieces — Crisp Square Cards When Settled & Zoomed,
    // Dissolving Into Loose Borderless Floating Text Chunks When Moving!
    // ------------------------------------------------------------------
    const tapZoomAlpha = smoothstep(0.05, 0.72, zoomReveal);
    for (let s = 0; s < shards.length; s++) {
      const sh = shards[s];
      let maxWindRev = 0;
      let maxChunkDisp = 0;
      for (let q = 0; q < 4; q++) {
        const ch = sh.chunks[q];
        if (ch.windReveal > maxWindRev) maxWindRev = ch.windReveal;
        const cd = Math.hypot(ch.ox, ch.oy);
        if (cd > maxChunkDisp) maxChunkDisp = cd;
      }
      if (tapZoomAlpha < 0.02 && maxWindRev < 0.03) continue;

      const baseWx = sh.cx + (sh.tx - sh.cx) * zoomReveal;
      const baseWy = sh.cy + (sh.ty - sh.cy) * zoomReveal;
      const isSel = sh === selectedShard;
      const isHov = sh === hoverShard;

      // When settled & zoomed in -> cohesive square card! When moving in wind -> square dissolves cleanly!
      const moveDissolve = smoothstep(0.45, 3.6, maxChunkDisp);
      const cardCohesion = tapZoomAlpha * (1 - moveDissolve);

      const driftBloom = 1 + (1.45 / Math.max(1, cam.s * 0.7)) * maxWindRev;
      const totalPx = sh.ts * scalePx * driftBloom;
      const halfPx = totalPx * 0.5;

      // Quick viewport cull on whole piece
      const roughSx = worldToScreenX(baseWx + sh.chunks[0].ox);
      const roughSy = worldToScreenY(baseWy + sh.chunks[0].oy);
      const cullM = totalPx * 1.4 + 140;
      if (roughSx + cullM < 0 || roughSx - cullM > W || roughSy + cullM < 0 || roughSy - cullM > H) continue;

      ensureTapLoaded(sh, isSel || isHov || cam.s > 3.5);
      const entry = tapData.get(sh.key);
      if (!entry) continue;
      const tapF = tapFrameIndex(sh, entry);

      // Compute average screen center across the 4 chunks
      let sumSx = 0, sumSy = 0;
      const chunkPos = [];
      for (let q = 0; q < 4; q++) {
        const ch = sh.chunks[q];
        const cWx = baseWx + ch.lx * sh.ts * driftBloom + ch.ox;
        const cWy = baseWy + ch.ly * sh.ts * driftBloom + ch.oy;
        const sx = worldToScreenX(cWx);
        const sy = worldToScreenY(cWy);
        sumSx += sx; sumSy += sy;
        chunkPos.push(sx, sy);
      }
      const avgSx = sumSx * 0.25;
      const avgSy = sumSy * 0.25;
      sh.hitCx = avgSx;
      sh.hitCy = avgSy;
      sh.hitR = Math.max(24, halfPx * 1.05);
      sh.hitVisible = (tapZoomAlpha > 0.14 || maxWindRev > 0.22);

      const [cr, cg, cb] = sh.rgb;
      const [pr, pg, pb] = sh.peakRgb;

      // Subtle radial glow halo behind clicked/hovered piece (fast gradient, zero CPU shadowBlur!)
      if ((isSel || isHov) && sh.hitVisible) {
        const haloR = halfPx * 1.42;
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        const hg = ctx.createRadialGradient(avgSx, avgSy, haloR * 0.12, avgSx, avgSy, haloR);
        hg.addColorStop(0, `rgba(${cr},${cg},${cb},${isSel ? 0.22 : 0.10})`);
        hg.addColorStop(0.62, `rgba(${cr},${cg},${cb},${isSel ? 0.08 : 0.03})`);
        hg.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
        ctx.fillStyle = hg;
        ctx.fillRect(avgSx - haloR, avgSy - haloR, haloR * 2, haloR * 2);
        ctx.restore();
      }

      // Square card dark backing when settled & zoomed in (fades cleanly to 0 as soon as pieces start moving!)
      if (cardCohesion > 0.02) {
        ctx.save();
        ctx.globalAlpha = cardCohesion * 0.94;
        ctx.fillStyle = TAP_BG;
        ctx.fillRect(avgSx - halfPx, avgSy - halfPx, totalPx, totalPx);
        ctx.restore();
      }

      // Highlighted/hovered or wind-blown chunks tint in pillar color; settled zoomed cards keep crisp warm pearl
      const colorAtlasRow = (isSel || (maxWindRev > 0.22 && cardCohesion < 0.5)) ? sh.atlasRow : 0;
      const wantHighLod = (totalPx * dpr) > 290;
      const useDirect = (totalPx / TAP_SIZE) > 9.5 && maxChunkDisp < 0.08;
      const bmp = useDirect ? null : getTapTransparentBitmap(sh, entry, tapF, wantHighLod, colorAtlasRow);

      for (let q = 0; q < 4; q++) {
        const ch = sh.chunks[q];
        const chAlpha = Math.max(tapZoomAlpha, ch.windReveal * 0.94);
        if (chAlpha < 0.02) continue;

        const sx = chunkPos[q * 2];
        const sy = chunkPos[q * 2 + 1];

        ctx.save();
        ctx.globalAlpha = chAlpha;
        ctx.translate(sx, sy);
        if (Math.abs(ch.rot) > 0.002) ctx.rotate(ch.rot);

        if (useDirect) {
          ctx.translate(-sx, -sy);
          drawTapChunkDirect(entry, tapF, colorAtlasRow, ch.qx, ch.qy, sx - halfPx * 0.5, sy - halfPx * 0.5, halfPx);
        } else if (bmp) {
          const halfSrc = bmp.width * 0.5;
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(
            bmp,
            ch.qx * halfSrc, ch.qy * halfSrc, halfSrc, halfSrc,
            -halfPx * 0.5, -halfPx * 0.5, halfPx, halfPx
          );
        }
        ctx.restore();
      }

      // Crisp square card border ONLY while settled & zoomed in (dissolves as pieces break apart in wind!)
      if (cardCohesion > 0.02) {
        ctx.save();
        ctx.globalAlpha = cardCohesion;
        if (isSel || isHov) {
          ctx.globalCompositeOperation = "lighter";
          ctx.fillStyle = `rgba(${cr},${cg},${cb},${isSel ? 0.09 : 0.045})`;
          ctx.fillRect(avgSx - halfPx, avgSy - halfPx, totalPx, totalPx);
          ctx.globalCompositeOperation = "source-over";
        }
        ctx.strokeStyle = isSel
          ? `rgba(${pr},${pg},${pb},0.95)`
          : isHov
            ? `rgba(${cr},${cg},${cb},0.78)`
            : `rgba(${cr},${cg},${cb},0.34)`;
        ctx.lineWidth = isSel ? 1.8 : 1.0;
        ctx.strokeRect(avgSx - halfPx + 0.5, avgSy - halfPx + 0.5, totalPx - 1, totalPx - 1);
        ctx.restore();
      }

      // Clean title beneath settled square cards (and on hovered/selected floating piece)
      const showTitle = totalPx >= 90 && ((cam.s >= 2.4 && cardCohesion > 0.25) || isSel || isHov);
      if (showTitle) {
        const titleA = smoothstep(90, 128, totalPx) * Math.max(cardCohesion, isSel || isHov ? maxWindRev : 0);
        const fontSz = clamp(Math.round(totalPx * 0.084), 10, 13);
        ctx.save();
        ctx.font = `400 ${fontSz}px ${FONT_FAMILY}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillStyle = isSel
          ? `rgba(${pr},${pg},${pb},${titleA.toFixed(3)})`
          : isHov
            ? `rgba(${cr},${cg},${cb},${(titleA * 0.92).toFixed(3)})`
            : `rgba(218,214,205,${(titleA * 0.78).toFixed(3)})`;
        const maxChars = Math.max(15, Math.floor(totalPx / (fontSz * 0.60)));
        const label = sh.title.length > maxChars ? sh.title.slice(0, maxChars - 1).trimEnd() + "…" : sh.title;
        ctx.fillText(label, avgSx, avgSy + halfPx + 6);
        ctx.restore();
      }
    }

    // ------------------------------------------------------------------
    // STAGE 3B: Individual Flying ASCII Characters Shed Off Moving Tapestry Pieces
    // ------------------------------------------------------------------
    if (tapSparks.length > 0) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      for (let i = 0; i < tapSparks.length; i++) {
        const sp = tapSparks[i];
        const sh = sp.sh;
        const baseWx = sh.cx + (sh.tx - sh.cx) * zoomReveal + sp.lu * sh.ts;
        const baseWy = sh.cy + (sh.ty - sh.cy) * zoomReveal + sp.lv * sh.ts;
        const sx = worldToScreenX(baseWx + sp.ox);
        const sy = worldToScreenY(baseWy + sp.oy);
        if (sx < -24 || sx > W + 24 || sy < -24 || sy > H + 24) continue;

        const dist = Math.hypot(sp.ox, sp.oy);
        const spAlpha = clamp(smoothstep(0.15, 1.4, dist) * 0.95, 0, 0.95);
        if (spAlpha < 0.03) continue;
        // Readable crisp flying character size (scales naturally with zoom, minimum legible 8px at 1x)
        const charPx = clamp(sh.ts * scalePx / 26, 8.5, 22);
        const halfC = charPx * 0.5;
        const srcX = (sp.code - ATLAS_CHAR_START) * ATLAS_CELL;
        const srcY = (dist > 14 ? 5 : sh.atlasRow) * ATLAS_CELL;

        ctx.globalAlpha = spAlpha;
        if (Math.abs(sp.rot) > 0.06) {
          ctx.save();
          ctx.translate(sx, sy);
          ctx.rotate(sp.rot);
          ctx.drawImage(glyphAtlas, srcX, srcY, ATLAS_CELL, ATLAS_CELL, -halfC, -halfC, charPx, charPx);
          ctx.restore();
        } else {
          ctx.drawImage(glyphAtlas, srcX, srcY, ATLAS_CELL, ATLAS_CELL, sx - halfC, sy - halfC, charPx, charPx);
        }
      }
      ctx.restore();
    }

    // ------------------------------------------------------------------
    // STAGE 4: Individual Wind-Blown Star ASCII Characters (GPU Atlas!)
    // ------------------------------------------------------------------
    if (blownCount > 0 && macroStarAlpha > 0.02) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      const glyphDrawSz = scalePx * 1.18;
      const halfG = glyphDrawSz * 0.5;

      for (let b = 0; b < blownIndices.length; b++) {
        const pi = blownIndices[b];
        const r = pRow[pi], c = pCol[pi];
        const code = rows[r].charCodeAt(c);
        if (code < ATLAS_CHAR_START || code >= ATLAS_CHAR_START + ATLAS_CHAR_COUNT) continue;

        const wx = c + 0.5 + pOx[pi];
        const wy = r + 0.5 + pOy[pi];
        const sx = worldToScreenX(wx);
        const sy = worldToScreenY(wy);
        if (sx < -24 || sx > W + 24 || sy < -24 || sy > H + 24) continue;

        const d = Math.hypot(pOx[pi], pOy[pi]);
        const cellH = heat[r * N + c];
        const isSelChar = selectedShard && pShard[pi] === selectedShard.id;
        // Blown characters ignite brightly in their pillar color; hot fast sparks glint peak white
        const atlasRow = (d > 1.0 || cellH > 0.18 || isSelChar)
          ? (d > 24 && GLYPH_LUMA[code] > 0.85 ? 5 : pPillarIdx[pi] + 1)
          : 0;
        const srcX = (code - ATLAS_CHAR_START) * ATLAS_CELL;
        const srcY = atlasRow * ATLAS_CELL;
        const alpha = macroStarAlpha * clamp(0.48 + GLYPH_LUMA[code] * 0.52, 0.45, 1.0);
        ctx.globalAlpha = alpha;

        if (Math.abs(pRot[pi]) > 0.06) {
          ctx.save();
          ctx.translate(sx, sy);
          ctx.rotate(pRot[pi]);
          ctx.drawImage(glyphAtlas, srcX, srcY, ATLAS_CELL, ATLAS_CELL, -halfG, -halfG, glyphDrawSz, glyphDrawSz);
          ctx.restore();
        } else {
          ctx.drawImage(glyphAtlas, srcX, srcY, ATLAS_CELL, ATLAS_CELL, sx - halfG, sy - halfG, glyphDrawSz, glyphDrawSz);
        }
      }
      ctx.restore();
    }

    // ------------------------------------------------------------------
    // STAGE 5: Fleeting Whisper-Thin Wind Streamlines While Dragging
    // ------------------------------------------------------------------
    if (windTrail.length > 1) {
      ctx.save();
      ctx.lineCap = "round";
      for (let i = 1; i < windTrail.length; i++) {
        const a = windTrail[i - 1], b = windTrail[i];
        const life = Math.min(a.life, b.life);
        if (life <= 0.02) continue;
        ctx.strokeStyle = `rgba(236, 232, 224, ${(life * 0.16).toFixed(3)})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(worldToScreenX(a.x), worldToScreenY(a.y));
        ctx.lineTo(worldToScreenX(b.x), worldToScreenY(b.y));
        ctx.stroke();
      }
      ctx.restore();
    }

    if (drawerPreviewCanvas) drawDrawerPreview();
    requestAnimationFrame(stepAndDraw);
  }

  // ------------------------------------------------------------------
  // 9. POINTER, WIND-DRAG, WHEEL ZOOM, CLICK-HIGHLIGHT & KEYBOARD
  // ------------------------------------------------------------------
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    camFly = null;

    if (pointers.size === 1) {
      downScreen = { x: e.clientX, y: e.clientY };
      downMoved = 0;
      const { wx, wy } = screenToWorld(e.clientX, e.clientY);
      prevWorldX = wx;
      prevWorldY = wy;
      lastWorldX = wx;
      lastWorldY = wy;
      lastMoveTime = performance.now();
      pointerActive = true;

      const forcePan = e.button === 1 || e.button === 2 || e.shiftKey;
      // Left-drag anywhere (bottom-left -> top-right, at 1x or zoomed in) sweeps directional wind!
      // Right-drag, middle-drag, Shift+drag, WASD/Arrows, or two-finger drag pans smoothly.
      dragMode = forcePan ? "pan" : "wind";
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      dragMode = "pinch";
      downMoved = 99;
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    const { wx, wy } = screenToWorld(e.clientX, e.clientY);
    const now = performance.now();

    if (!pointers.has(e.pointerId)) {
      if (!pointerActive) {
        prevWorldX = wx;
        prevWorldY = wy;
        pointerActive = true;
      }
      traceSegment(prevWorldX, prevWorldY, wx, wy, 1.0);
      prevWorldX = wx;
      prevWorldY = wy;
      lastWorldX = wx;
      lastWorldY = wy;

      const hit = shardAtScreen(e.clientX, e.clientY);
      if (hit !== hoverShard) {
        hoverShard = hit;
        if (hit && cam.s > 1.35) ensureTapLoaded(hit, false);
        canvas.classList.toggle("over-shard", !!hit);
        syncLabelStates();
      }
      return;
    }

    const prevPtr = pointers.get(e.pointerId);
    const dxPx = e.clientX - prevPtr.x;
    const dyPx = e.clientY - prevPtr.y;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 1) {
      downMoved += Math.abs(dxPx) + Math.abs(dyPx);
      const dtSec = clamp((now - lastMoveTime) / 1000, 0.008, 0.05);
      lastMoveTime = now;

      if (dragMode === "wind" && downMoved > 4) {
        canvas.classList.add("dragging");
        traceSegment(prevWorldX, prevWorldY, wx, wy, 1.15);
        applyWindGust(prevWorldX, prevWorldY, wx, wy, dtSec);
      } else if (dragMode === "pan" && downMoved > 4) {
        canvas.classList.add("dragging");
        const scale = baseCellPx * cam.s;
        cam.x -= dxPx / scale;
        cam.y -= dyPx / scale;
        clampCamera(cam);
      }

      prevWorldX = wx;
      prevWorldY = wy;
      lastWorldX = wx;
      lastWorldY = wy;
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist > 0) {
        zoomAt((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, dist / pinchDist);
      }
      pinchDist = dist;
    }
  });

  function endPointer(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size > 0) return;

    canvas.classList.remove("dragging");
    const wasClick = e.type === "pointerup" && downMoved <= 6 && downScreen && e.button === 0;
    const clickHit = wasClick ? shardAtScreen(e.clientX, e.clientY) : null;

    dragMode = null;
    downScreen = null;

    if (wasClick) {
      if (clickHit) {
        const now = performance.now();
        const isDbl = lastClickShard === clickHit && (now - lastClickTime) < 380;
        lastClickTime = now;
        lastClickShard = clickHit;
        if (isDbl) {
          selectShard(clickHit, false);
          zoomToShard(clickHit);
        } else if (selectedShard === clickHit) {
          closeDrawer();
        } else {
          selectShard(clickHit, false);
        }
      } else if (isDrawerOpen()) {
        closeDrawer();
      }
    }
  }

  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("contextmenu", (e) => { if (cam.s > 1.05) e.preventDefault(); });

  canvas.addEventListener("pointerleave", () => {
    if (pointers.size) return;
    pointerActive = false;
    hoverShard = null;
    canvas.classList.remove("over-shard");
    syncLabelStates();
  });

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    lastWheelTime = performance.now();
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0017));
    zoomAt(e.clientX, e.clientY, factor);
  }, { passive: false });

  for (const id of PILLAR_ORDER) {
    const el = labelEls[id];
    el.addEventListener("pointerenter", () => { labelHover = id; syncLabelStates(); });
    el.addEventListener("pointerleave", () => { if (labelHover === id) labelHover = null; syncLabelStates(); });
    el.addEventListener("click", () => {
      if (activePillar === id && !selectedShard) closeDrawer();
      else openPillar(id, false);
    });
  }

  drawer.querySelectorAll(".drawer-tabs button").forEach((btn) => {
    btn.addEventListener("click", () => openPillar(btn.dataset.pillar, false));
  });

  btnHome.addEventListener("click", () => {
    if (activePillar === "heart" && !selectedShard) closeDrawer();
    else openPillar("heart", false);
  });

  btnClose.addEventListener("click", closeDrawer);
  btnFit.addEventListener("click", resetView);

  btnPause.addEventListener("click", () => {
    paused = !paused;
    btnPause.textContent = paused ? "play" : "pause";
    btnPause.setAttribute("aria-pressed", String(paused));
  });

  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const panStep = 18 / cam.s;
    switch (e.key) {
      case "Escape": closeDrawer(); break;
      case "f": case "F": resetView(); break;
      case "+": case "=": zoomAt(viewCX, H * 0.5, 1.3); break;
      case "-": case "_": zoomAt(viewCX, H * 0.5, 0.77); break;
      case " ":
        if (document.activeElement && document.activeElement.tagName === "BUTTON") return;
        e.preventDefault();
        btnPause.click();
        break;
      case "ArrowUp": case "w": case "W":
        if (cam.s > 1.05) { e.preventDefault(); cam.y -= panStep; clampCamera(cam); camFly = null; }
        else if (e.key === "ArrowUp") { e.preventDefault(); openPillar("beauty", false); }
        break;
      case "ArrowRight": case "d": case "D":
        if (cam.s > 1.05) { e.preventDefault(); cam.x += panStep; clampCamera(cam); camFly = null; }
        else if (e.key === "ArrowRight") { e.preventDefault(); openPillar("narrative", false); }
        break;
      case "ArrowLeft": case "a": case "A":
        if (cam.s > 1.05) { e.preventDefault(); cam.x -= panStep; clampCamera(cam); camFly = null; }
        else if (e.key === "ArrowLeft") { e.preventDefault(); openPillar("agency", false); }
        break;
      case "ArrowDown": case "s": case "S":
        if (cam.s > 1.05) { e.preventDefault(); cam.y += panStep; clampCamera(cam); camFly = null; }
        else if (e.key === "ArrowDown") { e.preventDefault(); openPillar("normality", false); }
        break;
      case "n": case "N": {
        const cur = selectedShard ? selectedShard.id : -1;
        selectShard(shards[(cur + 1) % shards.length], false);
        break;
      }
      case "p": case "P": {
        const cur = selectedShard ? selectedShard.id : 0;
        selectShard(shards[(cur - 1 + shards.length) % shards.length], false);
        break;
      }
      case "Enter":
        if (selectedShard && document.activeElement === document.body) zoomToShard(selectedShard);
        break;
    }
  });

  window.addEventListener("resize", () => computeLayout(true));

  // Optional deterministic preview params (?trace=1, ?zoom=4.4, ?wind=1, ?shard=0)
  function applyPreviewParams() {
    const params = new URLSearchParams(window.location.search);
    if (params.get("trace") === "1") {
      traceSegment(HALF, 12, HALF, 46, 1.15);
      traceSegment(N - 14, HALF, N - 48, HALF, 1.15);
      traceSegment(14, HALF, 48, HALF, 1.15);
      traceSegment(HALF, N - 14, HALF, N - 48, 1.15);
    }
    const z = parseFloat(params.get("zoom"));
    if (!Number.isNaN(z) && z >= 1) {
      cam.s = clamp(z, MIN_ZOOM, MAX_ZOOM);
      const zx = parseFloat(params.get("x"));
      const zy = parseFloat(params.get("y"));
      if (!Number.isNaN(zx)) cam.x = zx;
      if (!Number.isNaN(zy)) cam.y = zy;
      clampCamera(cam);
    }
    if (params.get("wind") === "1") {
      // Simulate a bold diagonal bottom-left -> top-right wind gust right across the star!
      const pts = [
        [20, 108], [36, 92], [52, 76], [68, 60], [84, 44], [102, 26],
      ];
      for (let i = 1; i < pts.length; i++) {
        applyWindGust(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], 0.025);
      }
      // Step particles & chunks forward ~0.22s so the billowing gust is captured mid-flight
      for (let i = 0; i < NUM_P; i++) {
        if (pVx[i] !== 0 || pVy[i] !== 0) {
          pOx[i] += pVx[i] * 0.22;
          pOy[i] += pVy[i] * 0.22;
          pRot[i] += pVrot[i] * 0.14;
          pHold[i] = Math.max(pHold[i], 1.6);
        }
      }
      for (const sh of shards) {
        for (const ch of sh.chunks) {
          if (ch.vx !== 0 || ch.vy !== 0) {
            ch.ox += ch.vx * 0.24;
            ch.oy += ch.vy * 0.24;
            ch.rot = clamp(ch.vrot * 0.16, -0.35, 0.35);
            ch.hold = Math.max(ch.hold, 1.8);
            ch.windReveal = Math.max(ch.windReveal, smoothstep(1.0, 5.5, Math.hypot(ch.ox, ch.oy)));
          }
        }
      }
      for (const sp of tapSparks) {
        sp.ox += sp.vx * 0.22;
        sp.oy += sp.vy * 0.22;
        sp.rot += sp.vrot * 0.14;
        sp.hold = Math.max(sp.hold, 1.5);
      }
    }
    const shIdx = params.get("shard");
    if (shIdx !== null && shards[Number(shIdx)]) {
      selectShard(shards[Number(shIdx)], true);
    } else {
      const pil = params.get("pillar");
      if (pil && pillars[pil]) openPillar(pil, true);
    }
  }

  // Boot
  btnPause.textContent = paused ? "play" : "pause";
  btnPause.setAttribute("aria-pressed", String(paused));
  computeLayout(true);
  updateActiveMask(0);
  getRestingFrameCanvas(0);
  triggerOpeningPulse();
  applyPreviewParams();
  requestAnimationFrame(stepAndDraw);
})();
