/* Gamey terrain — pure, seeded, no DOM. Runs in the browser and in Node. */
(function (root) {
  const MAT = { AIR: 0, SAND: 1, ROCK: 2, CORAL: 3, SHELL: 4, WOOD: 5 };

  // ---------- seeded randomness + coherent noise ----------
  function mulberry32(a) {
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash(ix, iy, s) {
    let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(s, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function vnoise(x, y, s) {
    const ix = Math.floor(x), iy = Math.floor(y);
    let fx = x - ix, fy = y - iy;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    const a = hash(ix, iy, s), b = hash(ix + 1, iy, s);
    const c = hash(ix, iy + 1, s), d = hash(ix + 1, iy + 1, s);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  }
  const fbm = (x, y, s) => vnoise(x, y, s) * 0.62 + vnoise(x * 2.1, y * 2.1, s + 1) * 0.26
    + vnoise(x * 4.3, y * 4.3, s + 2) * 0.12;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  function inPoly(x, y, p) {
    let inside = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const xi = p[i][0], yi = p[i][1], xj = p[j][0], yj = p[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function bbox(p) {
    const xs = p.map((v) => v[0]), ys = p.map((v) => v[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }

  // ---------- landforms: polygons in local (u across, v up from ground) ----------
  /** Break straight edges into knobbly ones so no two landforms look alike. */
  function roughen(p, amp, rnd) {
    const out = [];
    for (let i = 0; i < p.length; i++) {
      const [ax, ay] = p[i], [bx, by] = p[(i + 1) % p.length];
      const len = Math.hypot(bx - ax, by - ay);
      const n = Math.max(1, Math.round(len / 17));
      for (let k = 0; k < n; k++) {
        const x = ax + ((bx - ax) * k) / n, y = ay + ((by - ay) * k) / n;
        const push = y < -15 ? 0 : (rnd() - 0.5) * 2 * amp;
        out.push([x - ((by - ay) / (len || 1)) * push, y + ((bx - ax) / (len || 1)) * push]);
      }
    }
    return out;
  }
  function archShape(rnd) {
    const R = 66 + rnd() * 30, rise = 92 + rnd() * 34, skew = (rnd() - 0.5) * 0.5;
    const flat = 0.45 + rnd() * 0.4;
    const outer = [], inner = [];
    for (let i = 0; i <= 8; i++) {
      const c = -Math.cos((Math.PI * i) / 8), s = Math.pow(Math.max(0, Math.sin((Math.PI * i) / 8)), flat);
      const foot = i === 0 || i === 8;
      outer.push([c * (R + 30 + rnd() * 14), foot ? -50 : s * rise * (1 + skew * c) + rnd() * 18]);
      inner.push([c * (R - 14 - rnd() * 8), foot ? -50 : s * (rise - 38) * (1 + skew * c)]);
    }
    return { add: [outer.concat(inner.reverse())], sub: [], half: R + 36, dip: 20 };
  }
  function waveShape(rnd) {
    const reach = 70 + rnd() * 45, h = 108 + rnd() * 36;
    return {
      add: [[[-84, -50], [-58, h * 0.25], [-40, h * 0.6], [-32, h * 0.86], [-4, h], [reach * 0.5, h * 1.02],
        [reach, h * 0.86], [reach + 22, h * 0.64], [reach + 8, h * 0.57], [reach * 0.75, h * 0.7],
        [reach * 0.35, h * 0.69], [16, h * 0.54], [14, h * 0.3], [34, h * 0.12], [66, -50]]],
      sub: [], half: 96, dip: 0,
    };
  }
  function stackShape(rnd) {
    const h = 112 + rnd() * 36, h2 = 52 + rnd() * 30, gap = 52 + rnd() * 30;
    return {
      add: [
        [[-48, -50], [-26, h * 0.2], [-20, h * 0.56], [-52, h * 0.68], [-54, h * 0.86], [-30, h],
          [-2, h * 0.93], [28, h * 1.05], [52, h * 0.9], [50, h * 0.73], [18, h * 0.62], [16, h * 0.3], [36, -50]],
        [[gap, -50], [gap + 10, h2 * 0.5], [gap + 2, h2 * 0.8], [gap + 22, h2], [gap + 46, h2 * 0.85],
          [gap + 40, h2 * 0.45], [gap + 56, -50]],
      ],
      sub: [], half: 108, dip: 0,
    };
  }
  /** A real hill with a hollow in it: thick roof, walk-in mouth, sometimes a back door. */
  function grottoShape(rnd) {
    const top = 128 + rnd() * 24;
    const cave = [[-168, -4], [-124, 36], [-88, 44], [-58, 66], [-40, 68], [-30, 50], [-20, 68],
      [10, 72], [20, 52], [30, 72], [58, 66], [74, 40], [60, 12], [30, 0], [0, 12], [-36, -2], [-100, -4]];
    return {
      add: [[[-138, -50], [-124, 30], [-110, 76], [-74, 106], [-34, top - 14], [4, top + 10], [40, top - 8],
        [72, top - 4], [102, 90], [122, 42], [146, -50]]],
      sub: [cave], half: 140, dip: 0,
    };
  }
  function boulderShape(rnd) {
    const r = 10 + rnd() * 17, p = [];
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2, k = r * (0.7 + rnd() * 0.55);
      p.push([Math.cos(a) * k * 1.2, Math.sin(a) * k + r * 0.35]);
    }
    return p;
  }

  // ---------- the wreck: man-made straight lines, so no domain warp ----------
  const HULL = [[-72, -12], [-86, 16], [-94, 56], [-48, 52], [-42, 36], [32, 34], [40, 46],
    [76, 50], [108, 60], [86, 24], [66, 0], [44, -12]];
  const BREACH = [[-28, 17], [-19, 39], [-9, 27], [3, 44], [15, 29], [33, 41], [31, 17], [17, 2],
    [3, 9], [-11, -3], [-22, 7]];
  const SAIL = [[-46, 90], [8, 72], [5, 52], [-4, 60], [-11, 40], [-19, 59], [-30, 46], [-33, 66],
    [-44, 58]];
  const WOOD_TONE = { PLANK: 0, SEAM: 1, TRIM: 2, WINDOW: 3, BRASS: 4, GLASS: 5, MAST: 6, WEED: 7 };
  const DECO = { SAIL: 1, RIB: 2, ROPE: 3 };

  function segDist(u, v, x0, y0, x1, y1) {
    const dx = x1 - x0, dy = y1 - y0;
    const t = clamp(((u - x0) * dx + (v - y0) * dy) / (dx * dx + dy * dy), 0, 1);
    return Math.hypot(u - x0 - dx * t, v - y0 - dy * t);
  }

  function stampWreck(t, cx, baseY, slope, dir, s) {
    const { W, H, mask, mat, back, deco, tone } = t;
    for (let x = Math.max(2, cx - 150); x < Math.min(W - 2, cx + 150); x++) {
      for (let y = Math.max(2, (baseY - 150) | 0); y < Math.min(H - 14, baseY + 30); y++) {
        const i = y * W + x;
        const u = (x - cx) * dir;
        const v = baseY + slope * (x - cx) - y;
        const put = (tn) => { mask[i] = 1; mat[i] = MAT.WOOD; tone[i] = tn; back[i] = 0; deco[i] = 0; };

        // rigging + rails + sail are scenery (no collision)
        if (segDist(u, v, -44, 88, -90, 56) < 0.7 || segDist(u, v, 10, 70, 80, 52) < 0.7
          || segDist(u, v, 136, 76, 70, 92) < 0.7) deco[i] = DECO.ROPE;
        const railAt = (u0, u1, deck) => u >= u0 && u <= u1 && v > deck && v <= deck + 8
          && (v > deck + 6 || ((u - u0) | 0) % 9 < 2);
        if (railAt(-92, -50, 52) || railAt(-40, -20, 35) || railAt(52, 82, 50)) deco[i] = DECO.ROPE;
        if (inPoly(u, v, SAIL) && vnoise(u / 6, v / 6, s + 40) > 0.34) deco[i] = DECO.SAIL;

        // snapped mainmast (stump + fallen top), slipped yard, stumps, bowsprit
        const mast = segDist(u, v, -36, 34, -45, 92) < 3.6
          || segDist(u, v, -45, 92, 12, 68) < 3
          || segDist(u, v, -50, 92, 10, 71) < 1.8
          || segDist(u, v, -63, 50, -69, 74) < 2.8
          || segDist(u, v, 54, 46, 57, 62) < 2.8
          || segDist(u, v, 98, 54, 138, 76) < 2.6;
        if (mast) put(WOOD_TONE.MAST);

        if (!inPoly(u, v, HULL)) continue;
        // sand drifted over the keel
        if (v < -3 + vnoise(x / 23, 3, s + 41) * 14 && mask[i] && mat[i] !== MAT.WOOD) continue;
        if (inPoly(u, v, BREACH)) {
          mask[i] = 0; mat[i] = 0; back[i] = 2; deco[i] = 0;
          for (const rib of [-19, -5, 9, 22]) {
            if (Math.abs(u - rib - Math.sin(v * 0.11) * 3) < 2.2) deco[i] = DECO.RIB;
          }
          continue;
        }
        let tn = WOOD_TONE.PLANK;
        const sheer = v - (u * u) / 900; // planks follow the hull curve
        if (((sheer + 200) | 0) % 8 === 0) tn = WOOD_TONE.SEAM;
        else if ((((u + 200) | 0) + ((((sheer + 200) / 8) | 0) * 17)) % 31 === 0) tn = WOOD_TONE.SEAM;
        if (!inPoly(u, v + 4, HULL)) tn = WOOD_TONE.TRIM;
        if (v > 34 && v < 46 && u > -88 && u < -52 && (((u + 88) | 0) % 13) > 3) tn = WOOD_TONE.WINDOW;
        for (const [pu, pv] of [[-66, 22], [-46, 22], [42, 24], [60, 28]]) {
          const d = Math.hypot(u - pu, v - pv);
          if (d < 3.4) tn = WOOD_TONE.GLASS; else if (d < 5.4) tn = WOOD_TONE.BRASS;
        }
        if (tn !== WOOD_TONE.GLASS && fbm(u / 15, v / 9, s + 42) + (20 - v) / 190 > 0.68) tn = WOOD_TONE.WEED;
        put(tn);
      }
    }
  }

  function burrow(heights, avoid, rnd, subs, W, H) {
    let bx = 0, best = 0;
    for (let x = 70; x < W - 70; x += 6) {
      const rise = heights[x - 30] - heights[x + 30]; // >0: climbs to the right
      if (avoid.some((a) => a && Math.abs(x - a[0]) < a[1])) continue;
      if (Math.abs(rise) > Math.abs(best)) { best = rise; bx = x; }
    }
    if (Math.abs(best) < 22) return;
    const dir = best > 0 ? 1 : -1;
    let x = bx - dir * 26, y = heights[bx - dir * 14] - 6;
    const roof = [], floor = [];
    const steps = 9;
    for (let i = 0; i <= steps; i++) {
      const r = 15 + (i > steps - 4 ? 9 : 0) - (i === steps ? 10 : 0) + rnd() * 5;
      roof.push([x, y - r]);
      floor.push([x + (rnd() - 0.5) * 6, y + r * 0.8]);
      x = clamp(x + dir * (13 + rnd() * 5), 12, W - 12);
      y = Math.min(H - 60, y + 3 + rnd() * 6);
    }
    const q = roof.concat(floor.reverse());
    subs.push({ p: q, b: bbox(q) });
  }

  // ---------- stone texture (worley cells), computed once per map ----------
  function stoneTexture(W, H, s) {
    const cell = 19;
    const tex = new Int8Array(W * H);  // lightness offset
    const crack = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const wx = x + (vnoise(x / 9, y / 9, s + 7) - 0.5) * 7;
        const wy = y * 1.25 + (vnoise(x / 9, y / 9, s + 8) - 0.5) * 7;
        const gx = Math.floor(wx / cell), gy = Math.floor(wy / cell);
        let f1 = 1e9, f2 = 1e9, id = 0, ox = 0, oy = 0;
        for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
          const px = (gx + k + hash(gx + k, gy + j, s)) * cell;
          const py = (gy + j + hash(gx + k, gy + j, s + 1)) * cell;
          const d = Math.hypot(wx - px, wy - py);
          if (d < f1) { f2 = f1; f1 = d; id = hash(gx + k, gy + j, s + 2); ox = wx - px; oy = wy - py; }
          else if (d < f2) f2 = d;
        }
        const i = y * W + x;
        const bevel = clamp(-(ox + oy) * 1.1, -12, 12);
        tex[i] = clamp((id - 0.5) * 26 + bevel + (fbm(x / 45, y / 45, s + 9) - 0.5) * 34, -40, 40);
        crack[i] = f2 - f1 < 1.7 ? (id > 0.78 ? 2 : 1) : (id > 0.78 ? 3 : 0); // 2/3 = stone cell
      }
    }
    return { tex, crack };
  }

  // ---------- generate ----------
  function generate(seed, W = 960, H = 540) {
    const s = (Math.floor(seed * 97) >>> 0) % 2147483647 | 0;
    const rnd = mulberry32(s ^ 0x5eed);
    const mask = new Uint8Array(W * H), mat = new Uint8Array(W * H);
    const back = new Uint8Array(W * H), deco = new Uint8Array(W * H), tone = new Uint8Array(W * H);
    const t = { W, H, mask, mat, back, deco, tone };

    // 1) gentle irregular seabed: uneven landmarks, never an alternating wave
    const marks = [[0, 290 + rnd() * 90]];
    let px = 0;
    while (px < W) {
      px += 70 + rnd() * 110;
      marks.push([px, 255 + rnd() * 175]);
    }
    const heights = new Float32Array(W);
    for (let x = 0, i = 0; x < W; x++) {
      while (marks[i + 1][0] < x) i++;
      const [ax, ay] = marks[i], [bx, by] = marks[i + 1];
      const k = (1 - Math.cos(((x - ax) / (bx - ax)) * Math.PI)) / 2;
      heights[x] = ay + (by - ay) * k + (fbm(x / 42, 0.5, s + 3) - 0.5) * 34;
    }

    // 2) four slots: wreck + grotto + arch + one overhang/stack, shuffled
    const kinds = ['wreck', 'grotto', 'arch', rnd() < 0.5 ? 'wave' : 'stack'];
    for (let i = kinds.length - 1; i > 0; i--) {
      const j = (rnd() * (i + 1)) | 0;
      [kinds[i], kinds[j]] = [kinds[j], kinds[i]];
    }
    // grotto gets an inner slot so its mouth is never off the map
    const g = kinds.indexOf('grotto');
    if (g === 0 || g === 3) {
      const to = kinds[1] === 'wreck' ? 2 : 1;
      [kinds[g], kinds[to]] = [kinds[to], kinds[g]];
    }
    const mouthLeft = kinds.indexOf('wreck') > kinds.indexOf('grotto');
    let grotto = null;
    const slot = W / kinds.length;
    const adds = [], subs = [];
    let wreck = null;
    // give a landform footing on a straight incline, keeping the hill it sits on
    const level = (cx, half, y, tilt = 0, feather = 44) => {
      for (let x = Math.max(0, (cx - half - feather) | 0); x < Math.min(W, cx + half + feather); x++) {
        const w = clamp((half + feather - Math.abs(x - cx)) / feather, 0, 1);
        const target = y + tilt * (x - cx) + (fbm(x / 26, 2.5, s + 4) - 0.5) * 12;
        heights[x] += (target - heights[x]) * w * w * (3 - 2 * w);
      }
    };
    const incline = (cx, half, max) => clamp((heights[clamp(cx + half, 0, W - 1) | 0]
      - heights[clamp(cx - half, 0, W - 1) | 0]) / (2 * half), -max, max);
    const builders = { grotto: grottoShape, arch: archShape, wave: waveShape, stack: stackShape };
    kinds.forEach((kind, n) => {
      let dir = rnd() < 0.5 ? -1 : 1;
      if (kind === 'grotto') dir = mouthLeft ? 1 : -1; // mouth faces away from the wreck
      const half = kind === 'wreck' ? 112 : 0;
      let cx = (slot * (n + 0.5) + (rnd() - 0.5) * 26) | 0;
      if (kind === 'wreck') {
        cx = clamp(cx, 140, W - 140);
        const y = clamp(heights[cx], 300, 420), tilt = incline(cx, 90, 0.08);
        level(cx, half, y, tilt, 36);
        // listing bow-down, so one end is swallowed by the sand
        wreck = { x: cx, y: y | 0, slope: tilt + dir * (0.13 + rnd() * 0.06), dir };
        return;
      }
      const shape = builders[kind](rnd);
      const scale = 0.95 + rnd() * 0.17;
      cx = clamp(cx, shape.half * scale * 0.85, W - shape.half * scale * 0.85) | 0;
      const base = clamp(heights[cx], 290, 410);
      level(cx, shape.half * scale * 0.6, base + shape.dip * 0.4, incline(cx, shape.half, shape.sub.length ? 0 : 0.2), 60);
      if (shape.dip) level(cx, 34, base + shape.dip, 0, 30);
      const place = (p) => p.map(([u, v]) => [cx + dir * u * scale, base - v * scale]);
      if (kind === 'grotto') grotto = { x: cx, path: place([[-40, 30], [-122, 24], [-166, 40]]) };
      for (const p of shape.add) { const q = place(roughen(p, 6.5, rnd)); adds.push({ p: q, b: bbox(q) }); }
      for (const p of shape.sub) { const q = place(roughen(p, 3, rnd)); subs.push({ p: q, b: bbox(q) }); }
    });

    // loose boulders, and a burrow driven into the steepest free hillside
    for (let n = 0; n < 7; n++) {
      const cx = (30 + rnd() * (W - 60)) | 0;
      const q = boulderShape(rnd).map(([u, v]) => [cx + u, heights[cx] - v]);
      if (!wreck || Math.abs(cx - wreck.x) > 140) adds.push({ p: q, b: bbox(q) });
    }
    burrow(heights, [wreck && [wreck.x, 170], grotto && [grotto.x, 210]], rnd, subs, W, H);

    // 3) rasterise through a domain warp so polygons turn into rock
    const hit = (list, x, y) => list.some((q) => x >= q.b[0] && x <= q.b[2]
      && y >= q.b[1] && y <= q.b[3] && inPoly(x, y, q.p));
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const wx = x + (fbm(x / 34, y / 34, s + 11) - 0.5) * 20 + (vnoise(x / 8, y / 8, s + 12) - 0.5) * 4;
        const wy = y + (fbm(x / 34, y / 34, s + 17) - 0.5) * 20 + (vnoise(x / 8, y / 8, s + 18) - 0.5) * 4;
        const ground = wy >= heights[clamp(wx | 0, 0, W - 1)];
        const rock = hit(adds, wx, wy);
        if (!ground && !rock) continue;
        const i = y * W + x;
        if (hit(subs, wx, wy)) { back[i] = 1; continue; }
        mask[i] = 1;
        // rock formations keep their own colour, fading into the sand below
        const h = heights[x];
        mat[i] = rock && y < h + (vnoise(x / 15, y / 15, s + 19) - 0.35) * 26 ? MAT.ROCK : MAT.SAND;
      }
    }

    if (grotto) openEntrance(t, grotto.path);
    cleanup(t);

    // 4) coral + shell beds, measured from a snapshot so they can't stack
    const tops = surface(t);
    const nearWreck = (x) => wreck && Math.abs(x - wreck.x) < 125;
    const bed = (material, half, lift) => {
      const cx = (40 + rnd() * (W - 80)) | 0;
      for (let x = Math.max(2, cx - half); x < Math.min(W - 2, cx + half); x++) {
        if (nearWreck(x)) continue;
        const fall = 1 - Math.abs(x - cx) / half;
        const up = (vnoise(x / 5, cx, s + 23) * lift * Math.min(1, fall * 2)) | 0;
        for (let y = tops[x] - up; y < tops[x] + 3 + fall * 6 && y < H; y++) {
          const i = y * W + x;
          if (y < tops[x] || mask[i]) { mask[i] = 1; mat[i] = material; }
        }
      }
    };
    for (let n = 0; n < 4; n++) bed(MAT.CORAL, 22 + ((rnd() * 26) | 0), 8);
    for (let n = 0; n < 3; n++) bed(MAT.SHELL, 12 + ((rnd() * 16) | 0), 0);

    if (wreck) stampWreck(t, wreck.x, wreck.y, wreck.slope, wreck.dir, s);

    Object.assign(t, stoneTexture(W, H, s), { seed: s, wreck, kinds });
    return t;
  }

  /** Hills can bury a cave mouth: always dig a corridor out of it and up to open water. */
  function openEntrance({ W, H, mask, mat, back }, path) {
    const R = 15;
    const dig = (cx, cy) => {
      let hit = false;
      for (let y = Math.max(0, (cy - R) | 0); y <= Math.min(H - 14, cy + R); y++) {
        for (let x = Math.max(0, (cx - R) | 0); x <= Math.min(W - 1, cx + R); x++) {
          const i = y * W + x;
          if ((x - cx) ** 2 + (y - cy) ** 2 > R * R || !mask[i]) continue;
          mask[i] = 0; mat[i] = 0; back[i] = 1; hit = true;
        }
      }
      return hit;
    };
    for (let n = 1; n < path.length; n++) {
      const [ax, ay] = path[n - 1], [bx, by] = path[n];
      for (let k = 0; k <= 16; k++) dig(ax + ((bx - ax) * k) / 16, ay + ((by - ay) * k) / 16);
    }
    const [ex, ey] = path[path.length - 1];
    const x = clamp(ex, R + 1, W - R - 2);
    let clear = 0; // keep digging upward until we've been in open water for a while
    for (let y = ey; y > R && clear < 8; y -= 6) clear = dig(x, y) ? 0 : clear + 1;
  }

  function surface({ W, H, mask }) {
    const tops = new Int16Array(W);
    for (let x = 0; x < W; x++) {
      let y = 0;
      while (y < H - 1 && !mask[y * W + x]) y++;
      tops[x] = y;
    }
    return tops;
  }

  function cleanup(t) {
    const { W, H, mask, mat, back } = t;
    const src = mask.slice();
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      let n = 0;
      for (let j = -W; j <= W; j += W) n += src[i + j - 1] + src[i + j] + src[i + j + 1];
      if (src[i] && n <= 4) { mask[i] = 0; mat[i] = 0; }
      else if (!src[i] && n >= 6 && !back[i]) { mask[i] = 1; mat[i] = mat[i - 1] || mat[i + W] || MAT.SAND; }
    }
    for (let y = H - 12; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      mask[i] = 1; mat[i] = mat[i] || MAT.SAND;
    }
    // nothing floats: drop every solid region not joined to the seabed
    const seen = new Uint8Array(W * H), stack = [];
    for (let x = 0; x < W; x++) { const i = (H - 1) * W + x; seen[i] = 1; stack.push(i); }
    while (stack.length) {
      const i = stack.pop(), x = i % W;
      for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
        if (j >= 0 && j < W * H && mask[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
      }
    }
    for (let i = 0; i < W * H; i++) if (mask[i] && !seen[i]) { mask[i] = 0; mat[i] = 0; }
  }

  // ---------- paint (cheap enough to re-run after every explosion) ----------
  const BODY = {
    [MAT.SAND]: { top: [238, 206, 140], near: [158, 112, 84], deep: [84, 58, 68] },
    [MAT.ROCK]: { top: [112, 198, 160], near: [126, 108, 142], deep: [70, 58, 96] },
    [MAT.CORAL]: { top: [255, 150, 176], near: [204, 84, 128], deep: [120, 54, 100] },
    [MAT.SHELL]: { top: [255, 238, 208], near: [206, 178, 150], deep: [130, 108, 108] },
  };
  const WOOD = [[132, 78, 46], [70, 38, 28], [196, 142, 66], [130, 226, 214], [214, 172, 84],
    [24, 44, 62], [106, 62, 40], [62, 108, 76]];

  function paint(t, d, waterY) {
    const { W, H, mask, mat, back, deco, tone, tex, crack } = t;
    const N = W * H;
    // distance (px) from each solid pixel to open space, capped
    const dist = new Uint8Array(N);
    for (let i = 0; i < N; i++) dist[i] = mask[i] ? 60 : 0;
    const relax = (i, j) => { if (dist[j] + 1 < dist[i]) dist[i] = dist[j] + 1; };
    for (let y = 1; y < H; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x; relax(i, i - 1); relax(i, i - W); relax(i, i - W - 1); relax(i, i - W + 1);
    }
    for (let y = H - 2; y >= 0; y--) for (let x = W - 2; x > 0; x--) {
      const i = y * W + x; relax(i, i + 1); relax(i, i + W); relax(i, i + W + 1); relax(i, i + W - 1);
    }

    for (let x = 0; x < W; x++) {
      let below = 99; // solid pixels since the last open pixel above
      for (let y = 0; y < H; y++) {
        const i = y * W + x, o = i * 4;
        let r = 0, g = 0, b = 0, a = 255;
        if (!mask[i]) {
          below = 0;
          if (deco[i] === DECO.SAIL) {
            const f = (tex[i] * 0.5) + ((x + (y >> 2)) % 11 < 2 ? -18 : 0);
            r = 206 + f; g = 198 + f; b = 172 + f; a = 225;
          } else if (deco[i] === DECO.RIB) { r = 112; g = 70; b = 46; }
          else if (deco[i] === DECO.ROPE) { r = 62; g = 40; b = 32; }
          else if (back[i] === 2) { r = 34; g = 20; b = 22; }
          else if (back[i]) {
            // cave wall: rocky, shadowed under the ceiling and along the edges
            const f = tex[i] * 0.55 - (crack[i] === 1 || crack[i] === 2 ? 13 : 0);
            let sh = 1;
            if ((y > 9 && mask[i - 9 * W]) || (x > 7 && mask[i - 7]) || (x < W - 7 && mask[i + 7])) sh = 0.68;
            if (y > 3 && mask[i - 3 * W]) sh = 0.48;
            r = (62 + f) * sh; g = (58 + f) * sh; b = (90 + f) * sh;
          } else a = 0;
        } else {
          below++;
          const m = mat[i] || MAT.SAND;
          if (m === MAT.WOOD) {
            const c = WOOD[tone[i]];
            const f = tone[i] === 3 || tone[i] === 5 ? 0 : tex[i] * 0.3 + (below < 3 ? 26 : 0);
            r = c[0] + f; g = c[1] + f; b = c[2] + f;
            if (dist[i] === 1) { r *= 0.55; g *= 0.55; b *= 0.55; }
          } else {
            const p = BODY[m];
            const k = clamp((dist[i] - 13 - tex[i] * 0.22) / 7, 0, 1);
            r = p.near[0] + (p.deep[0] - p.near[0]) * k;
            g = p.near[1] + (p.deep[1] - p.near[1]) * k;
            b = p.near[2] + (p.deep[2] - p.near[2]) * k;
            const stone = m === MAT.ROCK || crack[i] >= 2;
            let f = stone ? tex[i] * (0.95 - k * 0.45) : tex[i] * 0.22;
            if (stone && (crack[i] === 1 || crack[i] === 2)) f -= 24 * (1 - k * 0.5);
            if (stone && m === MAT.SAND) { r -= 10; g -= 2; b += 12; f += 6; }
            f += (hash(x, y, 5) - 0.5) * 10;
            r += f; g += f; b += f;
            const cap = 4 + (hash(x >> 2, 0, 9) * 4 | 0);
            if (below <= cap && dist[i] <= cap) { // lit crust on anything facing up
              const n = (hash(x >> 1, y >> 1, 13) - 0.5) * 22 - (below - 1) * 7;
              r = p.top[0] + n; g = p.top[1] + n; b = p.top[2] + n;
              if (below === 1) { r += 18; g += 18; b += 14; }
            } else if (dist[i] <= 2) { r *= 0.5; g *= 0.48; b *= 0.55; } // outline
            else if (y + 6 < H && !mask[i + 6 * W]) { r *= 0.72; g *= 0.72; b *= 0.8; } // underside shade
          }
          if (y >= waterY) { r = r * 0.55 + 20; g = g * 0.65 + 45; b = b * 0.55 + 80; }
        }
        d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = a;
      }
    }
  }

  function color(m) {
    if (m === MAT.WOOD) return WOOD[0];
    const p = BODY[m] || BODY[MAT.SAND];
    return p.near;
  }

  const api = { MAT, generate, paint, color, surface };
  root.GameyTerrain = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
