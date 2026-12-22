/* Gamey terrain — pure, seeded, no DOM. Runs in the browser and in Node. */
(function (root) {
  const MAT = { AIR: 0, SAND: 1, ROCK: 2, CORAL: 3, SHELL: 4, WOOD: 5, METAL: 6, BONE: 7, MARBLE: 8 };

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
    // tall mouth in the side of the hill, ragged ceiling, flat walk-in floor
    const cave = [[-182, -2], [-168, 58], [-134, 70], [-104, 64], [-88, 76], [-74, 56], [-60, 74], [-30, 80],
      [-16, 52], [0, 78], [34, 74], [44, 56], [60, 66], [82, 42], [66, 18], [74, 2], [38, -4], [10, 8], [-34, -4], [-120, -2]];
    return {
      add: [[[-132, -50], [-124, 36], [-116, 66], [-138, 80], [-112, 98], [-74, 110], [-34, top - 10], [4, top + 12],
        [40, top - 8], [72, top - 2], [104, 92], [122, 44], [146, -50]]],
      sub: [cave], half: 140, dip: 0, mouth: true,
    };
  }
  function mesaShape(rnd) {
    const h = 92 + rnd() * 40, w = 56 + rnd() * 30, neck = w * (0.45 + rnd() * 0.2);
    return {
      add: [[[-neck - 24, -50], [-neck, h * 0.25], [-neck + 4, h * 0.62], [-w - 14, h * 0.74], [-w - 8, h],
        [w * 0.2, h + 5], [w + 6, h - 2], [w + 14, h * 0.76], [neck - 2, h * 0.64], [neck + 2, h * 0.24], [neck + 28, -50]]],
      sub: [], half: w + 24, dip: 0,
    };
  }
  function ventShape(rnd) {
    const add = [], n = 3 + ((rnd() * 2) | 0);
    let u = -((n - 1) * 22);
    for (let i = 0; i < n; i++) {
      const h = 48 + rnd() * 96, w = 9 + rnd() * 9;
      add.push([[u - w - 10, -50], [u - w, h * 0.3], [u - w * 0.5, h * 0.7], [u - w * 0.9, h * 0.92], [u - w * 0.6, h],
        [u + w * 0.6, h * 0.98], [u + w * 0.5, h * 0.62], [u + w, h * 0.28], [u + w + 12, -50]]);
      u += 34 + rnd() * 20;
    }
    return { add, sub: [], half: 92, dip: 0 };
  }
  /** A lopsided trench with a ragged rock span across it. */
  function bridgeShape(rnd) {
    const span = 80 + rnd() * 26, h = 4 + rnd() * 18, peak = (rnd() - 0.5) * span;
    const under = [];
    for (let k = 4; k >= -4; k--) {
      const u = (k / 5) * span;
      under.push([u, h - 16 - (k & 1 ? 2 : 10 + rnd() * 22) * (Math.abs(k) < 4 ? 1 : 0.4)]);
    }
    return {
      add: [[[-span - 40, -30], [-span - 30, 3], [-span * 0.6, h * 0.5], [peak, h + 8 + rnd() * 8], [span * 0.6, h * 0.6],
        [span + 30, 3], [span + 40, -30]].concat(under)],
      sub: [], half: span + 44, dip: 0,
      trench: { half: span, depth: 58 + rnd() * 34, left: 30 + rnd() * 66, right: 30 + rnd() * 66 },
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

  // ---------- set pieces: man-made / skeletal shapes, so no domain warp ----------
  const HULL = [[-72, -12], [-86, 16], [-94, 56], [-48, 52], [-42, 36], [32, 34], [40, 46],
    [76, 50], [108, 60], [86, 24], [66, 0], [44, -12]];
  const BREACH = [[-28, 17], [-19, 39], [-9, 27], [3, 44], [15, 29], [33, 41], [31, 17], [17, 2],
    [3, 9], [-11, -3], [-22, 7]];
  const SAIL = [[-46, 90], [8, 72], [5, 52], [-4, 60], [-11, 40], [-19, 59], [-30, 46], [-33, 66],
    [-44, 58]];
  const SUB_BREACH = [[-52, 12], [-44, 36], [-31, 29], [-22, 44], [-9, 27], [-17, 11], [-33, 3]];
  const SKULL = [[46, -4], [50, 30], [64, 49], [86, 50], [108, 36], [136, 14], [134, 6], [106, 13], [84, 15], [66, 0]];
  const PLINTH = [[-112, -8], [-98, 8], [-92, 8], [-84, 17], [84, 17], [92, 8], [98, 8], [112, -8]];
  const TONE = [[132, 78, 46], [70, 38, 28], [196, 142, 66], [130, 226, 214], [214, 172, 84], [24, 44, 62],
    [106, 62, 40], [62, 108, 76], [112, 130, 142], [62, 76, 92], [164, 90, 54], [190, 74, 58], [228, 220, 194],
    [172, 158, 132], [46, 32, 36], [200, 208, 198], [134, 148, 148]];
  const C = { PLANK: 0, SEAM: 1, TRIM: 2, WINDOW: 3, BRASS: 4, GLASS: 5, MAST: 6, WEED: 7, STEEL: 8,
    STEEL_DARK: 9, RUST: 10, PAINT: 11, BONE: 12, BONE_DARK: 13, SOCKET: 14, MARBLE: 15, MARBLE_DARK: 16 };
  const DECO = { SAIL: 1, RIB: 2, ROPE: 3 };
  const solidAs = (mat, tone) => ({ mat, tone });
  const hole = (rib) => ({ hole: true, deco: rib ? DECO.RIB : 0 });

  function segDist(u, v, x0, y0, x1, y1) {
    const dx = x1 - x0, dy = y1 - y0;
    const t = clamp(((u - x0) * dx + (v - y0) * dy) / (dx * dx + dy * dy), 0, 1);
    return Math.hypot(u - x0 - dx * t, v - y0 - dy * t);
  }
  function porthole(u, v, pu, pv) {
    const d = Math.hypot(u - pu, v - pv);
    return d < 3.4 ? C.GLASS : d < 5.4 ? C.BRASS : -1;
  }

  const PIECES = {
    galleon: {
      half: 116,
      draw(u, v, s) {
        if (inPoly(u, v, HULL)) {
          if (inPoly(u, v, BREACH)) return hole([-19, -5, 9, 22].some((r) => Math.abs(u - r - Math.sin(v * 0.11) * 3) < 2.2));
          let tn = C.PLANK;
          const sheer = v - (u * u) / 900; // planks follow the hull curve
          if (((sheer + 200) | 0) % 8 === 0) tn = C.SEAM;
          else if ((((u + 200) | 0) + ((((sheer + 200) / 8) | 0) * 17)) % 31 === 0) tn = C.SEAM;
          if (!inPoly(u, v + 4, HULL)) tn = C.TRIM;
          if (v > 34 && v < 46 && u > -88 && u < -52 && (((u + 88) | 0) % 13) > 3) tn = C.WINDOW;
          for (const [pu, pv] of [[-66, 22], [-46, 22], [42, 24], [60, 28]]) {
            const q = porthole(u, v, pu, pv);
            if (q >= 0) tn = q;
          }
          if (tn !== C.GLASS && fbm(u / 15, v / 9, s + 42) + (20 - v) / 190 > 0.68) tn = C.WEED;
          return solidAs(MAT.WOOD, tn);
        }
        // snapped mainmast (stump + fallen top), slipped yard, stumps, bowsprit
        if (segDist(u, v, -36, 34, -45, 92) < 3.6 || segDist(u, v, -45, 92, 12, 68) < 3
          || segDist(u, v, -50, 92, 10, 71) < 1.8 || segDist(u, v, -63, 50, -69, 74) < 2.8
          || segDist(u, v, 54, 46, 57, 62) < 2.8 || segDist(u, v, 98, 54, 138, 76) < 2.6) return solidAs(MAT.WOOD, C.MAST);
        if (inPoly(u, v, SAIL) && vnoise(u / 6, v / 6, s + 40) > 0.34) return { deco: DECO.SAIL };
        const rail = (u0, u1, deck) => u >= u0 && u <= u1 && v > deck && v <= deck + 8
          && (v > deck + 6 || ((u - u0) | 0) % 9 < 2);
        if (rail(-92, -50, 52) || rail(-40, -20, 35) || rail(52, 82, 50)
          || segDist(u, v, -44, 88, -90, 56) < 0.7 || segDist(u, v, 10, 70, 80, 52) < 0.7
          || segDist(u, v, 136, 76, 70, 92) < 0.7) return { deco: DECO.ROPE };
        return null;
      },
    },
    submarine: {
      half: 116,
      draw(u, v, s) {
        const halfH = u < -38 ? 27 * (1 - Math.pow((-u - 38) / 68, 1.6)) : 27 * Math.sqrt(Math.max(0, 1 - Math.pow(Math.max(0, u - 58) / 40, 2)));
        const rust = fbm(u / 17, v / 13, s + 43) > 0.63;
        if (u > -100 && u < 98 && Math.abs(v - 19) < halfH) {
          if (inPoly(u, v, SUB_BREACH)) return hole([-42, -30, -18].some((r) => Math.abs(u - r) < 1.8));
          let tn = v < 6 ? C.PAINT : C.STEEL;
          if (((u + 200) | 0) % 27 === 0 || (v > 33 && v < 35)) tn = C.STEEL_DARK;
          if (v > 30 && v < 33 && ((u + 200) | 0) % 6 === 0) tn = C.TRIM; // rivets
          if (rust) tn = C.RUST;
          for (const pu of [8, 30, 52]) {
            const q = porthole(u, v, pu, 20);
            if (q >= 0) tn = q;
          }
          return solidAs(MAT.METAL, tn);
        }
        // conning tower, periscope, fins, propeller
        const tower = u > -4 && u < 34 && v > 40 && v < 74 - Math.pow(Math.max(0, Math.abs(u - 15) - 13), 2) / 4;
        if (tower) return solidAs(MAT.METAL, v > 68 ? C.STEEL_DARK : porthole(u, v, 15, 59) >= 0 ? porthole(u, v, 15, 59) : rust ? C.RUST : C.STEEL);
        if (segDist(u, v, 20, 72, 20, 100) < 2.4 || segDist(u, v, 20, 100, 31, 100) < 2.4
          || segDist(u, v, 6, 72, 6, 84) < 1.8) return solidAs(MAT.METAL, C.STEEL_DARK);
        if (segDist(u, v, -82, 22, -96, 44) < 4 || segDist(u, v, -82, 16, -96, -2) < 4) return solidAs(MAT.METAL, C.STEEL_DARK);
        if (segDist(u, v, -100, 19, -110, 19) < 2.5) return solidAs(MAT.METAL, C.STEEL_DARK);
        if (Math.pow((u + 111) / 4.5, 2) + Math.pow((Math.abs(v - 19) - 10) / 11, 2) < 1) return solidAs(MAT.METAL, C.BRASS);
        if (segDist(u, v, 20, 98, 96, 26) < 0.7 || segDist(u, v, 6, 82, -92, 42) < 0.7) return { deco: DECO.ROPE };
        return null;
      },
    },
    whale: {
      half: 130,
      draw(u, v, s) {
        const bone = (dark) => solidAs(MAT.BONE, dark ? C.BONE_DARK : C.BONE);
        if (inPoly(u, v, SKULL)) {
          if (Math.hypot(u - 70, v - 30) < 7) return solidAs(MAT.BONE, C.SOCKET);
          return bone(v < 20 || segDist(u, v, 76, 36, 126, 16) < 1.2);
        }
        if (segDist(u, v, 58, 2, 100, -2) < 5 || segDist(u, v, 100, -2, 134, 4) < 3.6) return bone(false);
        if (u > 90 && u < 126 && v > 3 && v < 13 && ((u | 0) % 8) < 3) return bone(true); // teeth
        const spine = [[54, 38], [26, 60], [-8, 68], [-44, 60], [-76, 42], [-104, 20], [-124, 4]];
        for (let i = 1, along = 0; i < spine.length; i++) {
          const [ax, ay] = spine[i - 1], [bx, by] = spine[i];
          const len = Math.hypot(bx - ax, by - ay);
          for (let d = 0; d < len; d += 10, along++) {
            const x = ax + ((bx - ax) * d) / len, y = ay + ((by - ay) * d) / len;
            const r = 7.2 - along * 0.2;
            if (Math.hypot(u - x, v - y) < r) return bone(Math.hypot(u - x, v - y) > r - 1.6);
            if (segDist(u, v, x, y, x - 5, y + 16 - along * 0.6) < 2) return bone(true);
          }
        }
        // ribs: most stop short of the floor, so a cuke can walk in under them
        for (const [x0, y0, x1, y1] of [[30, 58, 34, 4], [10, 65, 22, 28], [-10, 66, 3, 23], [-30, 62, -16, 27], [-50, 54, -44, 3]]) {
          const mx = (x0 + x1) / 2 + 17, my = (y0 + y1) / 2 + 4;
          if (segDist(u, v, x0, y0, mx, my) < 3.4 || segDist(u, v, mx, my, x1, y1) < 2.8) return bone(u < x0);
        }
        if (segDist(u, v, 46, 14, 26, -2) < 3.5 || segDist(u, v, 26, -2, 6, 0) < 2.4) return bone(true);
        return null;
      },
    },
    ruins: {
      half: 118,
      draw(u, v, s) {
        const marble = (dark) => solidAs(MAT.MARBLE, fbm(u / 9, v / 9, s + 44) > 0.66 ? C.WEED : dark ? C.MARBLE_DARK : C.MARBLE);
        const tall = 74 + hash(1, 0, s) * 26;
        const cols = [[-74, tall], [-34, tall], [30, 36 + hash(2, 0, s) * 34], [72, 46 + hash(3, 0, s) * 42]];
        if (inPoly(u, v, PLINTH)) return marble(v < 8 || (((u + 200) | 0) % 23 === 0));
        for (let i = 0; i < cols.length; i++) {
          const [cu, h] = cols[i];
          const du = u - cu, snapped = i > 1;
          const top = 17 + h + (snapped ? (du * (i === 2 ? 0.7 : -0.6)) + vnoise(u / 3, i, s) * 9 : 0);
          if (v >= 17 && v < top) {
            if (Math.abs(du) < 8) return marble(du > 3 || ((du + 16) | 0) % 5 === 0);
            if (Math.abs(du) < 11 && (v < 23 || (!snapped && v > top - 6))) return marble(true);
          }
        }
        // lintel + broken pediment over the standing pair
        const y0 = 17 + tall;
        if (u > -90 && u < -16 && v >= y0 && v < y0 + 13) return marble(v < y0 + 3 || ((u + 200) | 0) % 19 === 0);
        if (inPoly(u, v, [[-86, y0 + 13], [-54, y0 + 33], [-44, y0 + 24], [-40, y0 + 13]])) return marble(v < y0 + 17);
        const drum = Math.hypot(u - 2, v - 28);
        if (drum < 11.5) return marble(drum > 8.5 || drum < 3);
        if (segDist(u, v, 46, 22, 60, 24) < 6) return marble(true);
        return null;
      },
    },
  };

  function stampPiece(t, piece, s) {
    const { W, H, mask, mat, back, deco, tone } = t;
    const { x: cx, y: baseY, slope, dir, kind } = piece;
    for (let x = Math.max(2, cx - 160); x < Math.min(W - 2, cx + 160); x++) {
      for (let y = Math.max(2, baseY - 175); y < Math.min(H - 14, baseY + 34); y++) {
        const c = PIECES[kind].draw((x - cx) * dir, baseY + slope * (x - cx) - y, s);
        if (!c) continue;
        const i = y * W + x;
        // sand drifted over the bottom edge
        const low = baseY + slope * (x - cx) - y < -3 + vnoise(x / 23, 3, s + 41) * 13;
        if (c.mat) {
          if (low && mask[i] && mat[i] < MAT.WOOD) continue;
          mask[i] = 1; mat[i] = c.mat; tone[i] = c.tone; back[i] = 0; deco[i] = 0;
        } else if (c.hole) {
          mask[i] = 0; mat[i] = 0; back[i] = 2; deco[i] = c.deco;
        } else if (!mask[i]) deco[i] = c.deco;
      }
    }
  }

  // ---------- buried interest: rock masses + finds that blasting uncovers ----------
  const INLAY = [null, [208, 190, 156], [116, 96, 86], null, null, [128, 80, 44], [244, 200, 74], [192, 110, 70],
    [138, 122, 128], [170, 150, 140], [86, 70, 76]];

  function buryFinds(t, tops, rnd, s) {
    const { W, H, mask, mat } = t;
    const inlay = new Uint8Array(W * H), lump = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!mask[i] || mat[i] !== MAT.SAND || y < tops[x] + 26) continue;
      const n = fbm(x / 54, y / 40, s + 50) + (vnoise(x / 11, y / 11, s + 51) - 0.5) * 0.09;
      if (n > 0.6) lump[i] = n < 0.622 ? 2 : 1;
    }
    const put = (x, y, c) => {
      x |= 0; y |= 0;
      const i = y * W + x;
      if (x >= 0 && x < W && y < H && mask[i] && mat[i] <= MAT.ROCK && y > tops[x] + 14) inlay[i] = c;
    };
    const disc = (cx, cy, r, c) => {
      for (let y = -Math.ceil(r); y <= r; y++) for (let x = -Math.ceil(r); x <= r; x++) if (x * x + y * y <= r * r) put(cx + x, cy + y, c);
    };
    const line = (x0, y0, x1, y1, r, c) => {
      const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0));
      for (let k = 0; k <= n; k++) disc(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n, r, c);
    };
    const finds = {
      ammonite(x, y) {
        disc(x, y, 12, 2); disc(x, y, 10.5, 1);
        for (let a = 0; a < 15; a += 0.12) disc(x + Math.cos(a) * a * 0.68, y + Math.sin(a) * a * 0.68, 0.8, 2);
      },
      fish(x, y, d) {
        line(x - 18 * d, y, x + 12 * d, y, 1.2, 1);
        for (let k = -12; k <= 8; k += 5) line(x + k * d, y - 7 + Math.abs(k) / 3, x + (k - 3) * d, y + 7 - Math.abs(k) / 3, 0.8, 1);
        disc(x + 15 * d, y, 5, 1); disc(x + 16 * d, y - 1, 1.5, 2);
        line(x - 18 * d, y, x - 25 * d, y - 7, 1, 1); line(x - 18 * d, y, x - 25 * d, y + 7, 1, 1);
      },
      starfish(x, y, d) {
        for (let k = 0; k < 5; k++) {
          const a = k * 1.2566 + d;
          line(x, y, x + Math.cos(a) * 7, y + Math.sin(a) * 7, 2.6, 7);
          line(x, y, x + Math.cos(a) * 12, y + Math.sin(a) * 12, 1.2, 7);
        }
      },
      crystals(x, y) {
        disc(x, y + 3, 15, 10);
        for (const [a, len] of [[-2.5, 12], [-1.95, 17], [-1.4, 20], [-0.8, 14], [-0.3, 10]]) {
          line(x, y + 9, x + Math.cos(a) * len, y + 9 + Math.sin(a) * len, 2.4, 4);
          line(x, y + 7, x + Math.cos(a) * (len - 2), y + 8 + Math.sin(a) * (len - 2), 0.9, 3);
        }
      },
      chest(x, y) {
        for (let dy = -10; dy <= 8; dy++) for (let dx = -13; dx <= 13; dx++) {
          if (dy < -3 && (dx * dx) / 169 + ((dy + 3) * (dy + 3)) / 49 > 1) continue;
          put(x + dx, y + dy, Math.abs(dx) === 8 || dy === -3 || Math.abs(dx) === 13 ? 6 : 5);
        }
        disc(x, y, 2.4, 6);
        for (let k = 0; k < 14; k++) disc(x + 12 + rnd() * 14, y + 4 + rnd() * 6, 1.8, 6);
      },
      amphora(x, y, d) {
        for (let dy = -11; dy <= 11; dy++) for (let dx = -8; dx <= 8; dx++) if ((dx * dx) / 60 + (dy * dy) / 121 <= 1) put(x + dx, y + dy, 7);
        line(x, y - 11, x, y - 18, 2.6, 7); line(x - 4, y - 19, x + 4, y - 19, 1.2, 7);
        line(x - 2, y - 16, x - 8, y - 8, 1, 7); line(x + 2, y - 16, x + 8, y - 8, 1, 7);
        line(x - 7, y - 2, x + 7, y - 2, 0.8, 2);
      },
      anchor(x, y) {
        line(x, y - 16, x, y + 13, 2.2, 8); line(x - 9, y - 10, x + 9, y - 10, 1.6, 8);
        for (let a = 0.35; a < 2.8; a += 0.08) disc(x + Math.cos(a) * 15, y - 1 + Math.sin(a) * 15, 2, 8);
        for (let a = 0; a < 6.3; a += 0.2) disc(x + Math.cos(a) * 4, y - 19 + Math.sin(a) * 4, 1, 8);
      },
      pebbles(x, y) {
        for (let k = 0; k < 11; k++) {
          const px = x + (rnd() - 0.5) * 38, py = y + (rnd() - 0.5) * 18, r = 2 + rnd() * 3.4;
          disc(px, py, r + 1, 10); disc(px - 0.6, py - 0.6, r - 0.4, 9);
        }
      },
    };
    const names = Object.keys(finds);
    for (let i = names.length - 1; i > 0; i--) {
      const j = (rnd() * (i + 1)) | 0;
      [names[i], names[j]] = [names[j], names[i]];
    }
    const want = 6 + ((rnd() * 3) | 0), spots = [];
    for (let tries = 0; tries < 160 && spots.length < want; tries++) {
      const x = (24 + rnd() * (W - 48)) | 0;
      const lo = tops[x] + 40, hi = H - 30;
      if (hi - lo < 10 || spots.some(([px]) => Math.abs(px - x) < 70)) continue;
      const y = (lo + rnd() * (hi - lo)) | 0;
      if (![[-18, 0], [18, 0], [0, -18], [0, 16]].every(([dx, dy]) => mask[(y + dy) * W + clamp(x + dx, 0, W - 1)])) continue;
      finds[names[spots.length]](x, y, rnd() < 0.5 ? -1 : 1);
      spots.push([x, y]);
    }
    return { inlay, lump };
  }

  function burrow(heights, avoid, minRise, rnd, subs, W, H) {
    let bx = 0, best = 0;
    for (let x = 70; x < W - 70; x += 6) {
      const rise = heights[x - 30] - heights[x + 30]; // >0: climbs to the right
      if (avoid.some((a) => a && Math.abs(x - a[0]) < a[1])) continue;
      if (Math.abs(rise) > Math.abs(best)) { best = rise; bx = x; }
    }
    if (!bx || Math.abs(best) < minRise) return;
    const dir = best > 0 ? 1 : -1;
    let x = bx - dir * 26, y = heights[bx - dir * 14] - 6;
    const door = [[x + dir * 30, y + 9], [x, y]]; // inside → outside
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
    return door;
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

  // ---------- biomes ----------
  const THEMES = {
    reef: { water: [[42, 105, 150], [92, 165, 195]], relief: 1,
      sand: { top: [238, 206, 140], near: [158, 112, 84], deep: [84, 58, 68] },
      rock: { top: [112, 198, 160], near: [126, 108, 142], deep: [70, 58, 96] },
      cave: [62, 58, 90], lump: [106, 88, 112], glow: [120, 236, 218] },
    lagoon: { water: [[38, 138, 166], [128, 208, 202]], relief: 0.72,
      sand: { top: [252, 232, 176], near: [204, 156, 106], deep: [130, 90, 80] },
      rock: { top: [248, 176, 112], near: [186, 112, 96], deep: [114, 68, 82] },
      cave: [96, 60, 70], lump: [168, 108, 92], glow: [255, 222, 130] },
    abyss: { water: [[9, 20, 46], [28, 56, 92]], relief: 1.22,
      sand: { top: [122, 188, 204], near: [66, 76, 112], deep: [36, 36, 62] },
      rock: { top: [96, 236, 222], near: [76, 64, 112], deep: [40, 34, 72] },
      cave: [30, 30, 58], lump: [64, 54, 98], glow: [150, 255, 236] },
    kelp: { water: [[28, 80, 86], [80, 144, 118]], relief: 0.92,
      sand: { top: [192, 198, 110], near: [114, 100, 68], deep: [62, 54, 46] },
      rock: { top: [140, 192, 88], near: [102, 110, 104], deep: [56, 66, 66] },
      cave: [46, 58, 54], lump: [88, 94, 78], glow: [204, 255, 138] },
  };
  const BUILDERS = { grotto: grottoShape, arch: archShape, wave: waveShape, stack: stackShape,
    mesa: mesaShape, vents: ventShape, bridge: bridgeShape };
  const WIDTH = { grotto: 270, arch: 215, wave: 200, stack: 205, mesa: 190, vents: 170, bridge: 270,
    galleon: 235, submarine: 225, whale: 260, ruins: 225 };

  /** One set piece + three landforms, in a random order with uneven gaps. */
  function layout(rnd, W) {
    const shuffle = (a) => {
      for (let i = a.length - 1; i > 0; i--) {
        const j = (rnd() * (i + 1)) | 0;
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    };
    const piece = Object.keys(PIECES)[(rnd() * 4) | 0];
    const pool = shuffle(['arch', 'wave', 'stack', 'mesa', 'vents', 'bridge']);
    const kinds = shuffle(rnd() < 0.6 ? [piece, 'grotto', pool[0], pool[1]] : [piece, pool[0], pool[1], pool[2]]);
    // a grotto gets an inner slot so its mouth is never off the map
    const g = kinds.indexOf('grotto');
    if (g === 0 || g === 3) {
      const to = kinds[1] === piece ? 2 : 1;
      [kinds[g], kinds[to]] = [kinds[to], kinds[g]];
    }
    const free = W - kinds.reduce((a, k) => a + WIDTH[k], 0);
    const gaps = [0, 1, 2, 3, 4].map(() => 0.2 + rnd());
    const sum = gaps.reduce((a, b) => a + b, 0);
    let x = 0;
    const xs = kinds.map((k, n) => {
      x += free > 0 ? (free * gaps[n]) / sum : (n ? free / 3 : 0);
      const c = x + WIDTH[k] / 2;
      x += WIDTH[k];
      return c | 0;
    });
    return { piece, kinds, xs };
  }

  /** Share of cave space a cuke-sized body can actually get to from open water. */
  function reach({ W, H, mask, back }) {
    const N = W * H;
    const chamfer = (isSeed) => {
      const d = new Uint16Array(N);
      for (let i = 0; i < N; i++) d[i] = isSeed[i] ? 0 : 60000;
      const relax = (i, j, c) => { if (d[j] + c < d[i]) d[i] = d[j] + c; };
      for (let y = 1; y < H; y++) for (let x = 1; x < W - 1; x++) {
        const i = y * W + x; relax(i, i - 1, 3); relax(i, i - W, 3); relax(i, i - W - 1, 4); relax(i, i - W + 1, 4);
      }
      for (let y = H - 2; y >= 0; y--) for (let x = W - 2; x > 0; x--) {
        const i = y * W + x; relax(i, i + 1, 3); relax(i, i + W, 3); relax(i, i + W + 1, 4); relax(i, i + W - 1, 4);
      }
      return d;
    };
    const toSolid = chamfer(mask);
    const seen = new Uint8Array(N), stack = [10 * W + (W >> 1)];
    seen[stack[0]] = 1;
    while (stack.length) {
      const i = stack.pop();
      for (const j of [i - 1, i + 1, i - W, i + W]) {
        if (j >= 0 && j < N && !seen[j] && toSolid[j] > 24) { seen[j] = 1; stack.push(j); }
      }
    }
    const toSeen = chamfer(seen);
    let cave = 0, ok = 0;
    for (let i = 0; i < N; i++) if (back[i] === 1 && !mask[i]) { cave++; if (toSeen[i] <= 27) ok++; }
    return cave ? ok / cave : 1;
  }

  // ---------- generate ----------
  /** Same seed ⇒ same map. Re-rolls (deterministically) if a cave came out sealed. */
  function generate(seed, W = 960, H = 540) {
    const s = (Math.floor(seed * 97) >>> 0) % 2147483647 | 0;
    let t;
    for (let attempt = 0; attempt < 5; attempt++) {
      t = build((s + attempt * 1000003) | 0, W, H);
      t.reach = reach(t);
      t.attempts = attempt + 1;
      if (t.reach >= 0.6) break;
    }
    return t;
  }

  function build(s, W, H) {
    const rnd = mulberry32(s ^ 0x5eed);
    const mask = new Uint8Array(W * H), mat = new Uint8Array(W * H);
    const back = new Uint8Array(W * H), deco = new Uint8Array(W * H), tone = new Uint8Array(W * H);
    const t = { W, H, mask, mat, back, deco, tone };
    const themeName = Object.keys(THEMES)[(rnd() * 4) | 0];
    const theme = THEMES[themeName];

    // 1) irregular seabed: uneven landmarks, never an alternating wave
    const floor = () => 342 + (rnd() - 0.5) * 175 * theme.relief;
    const marks = [[0, floor()]];
    let px = 0;
    while (px < W) {
      px += 70 + rnd() * 110;
      marks.push([px, floor()]);
    }
    const heights = new Float32Array(W);
    for (let x = 0, i = 0; x < W; x++) {
      while (marks[i + 1][0] < x) i++;
      const [ax, ay] = marks[i], [bx, by] = marks[i + 1];
      const k = (1 - Math.cos(((x - ax) / (bx - ax)) * Math.PI)) / 2;
      heights[x] = ay + (by - ay) * k + (fbm(x / 42, 0.5, s + 3) - 0.5) * 34 * theme.relief;
    }

    // 2) place the set piece and landforms
    const plan = layout(rnd, W);
    const adds = [], subs = [];
    let piece = null, grotto = null, bridge = null;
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
    plan.kinds.forEach((kind, n) => {
      let dir = rnd() < 0.5 ? -1 : 1;
      let cx = (plan.xs[n] + (rnd() - 0.5) * 20) | 0;
      if (kind === plan.piece) {
        const half = PIECES[kind].half;
        cx = clamp(cx, half + 20, W - half - 20) | 0;
        const y = clamp(heights[cx], 305, 415), tilt = incline(cx, 90, 0.08);
        level(cx, half, y, tilt, 36);
        const list = kind === 'galleon' ? dir * (0.13 + rnd() * 0.06)
          : kind === 'submarine' ? (rnd() - 0.5) * 0.24 : 0;
        piece = { kind, x: cx, y: y | 0, slope: tilt + list, dir, half };
        return;
      }
      if (kind === 'grotto') dir = plan.kinds.indexOf(plan.piece) > n ? 1 : -1; // mouth faces away from the set piece
      const shape = BUILDERS[kind](rnd);
      const scale = 0.93 + rnd() * 0.18;
      cx = clamp(cx, shape.half * scale * 0.85, W - shape.half * scale * 0.85) | 0;
      const base = clamp(heights[cx], 295, shape.trench ? 390 : 410);
      level(cx, shape.half * scale * 0.6, base + shape.dip * 0.4, incline(cx, shape.half, shape.sub.length ? 0 : 0.2), 60);
      if (shape.dip) level(cx, 34, base + shape.dip, 0, 30);
      if (shape.trench) {
        bridge = cx;
        for (let x = 0; x < W; x++) {
          const { half, depth, left, right } = shape.trench;
          const k = clamp((half * scale - Math.abs(x - cx)) / (x < cx ? left : right), 0, 1);
          const floorY = base + depth + (fbm(x / 19, 7.5, s + 5) - 0.5) * 44;
          if (k) heights[x] = Math.max(heights[x], Math.min(H - 48, heights[x] + (floorY - heights[x]) * k * k * (3 - 2 * k)));
        }
      }
      const place = (p) => p.map(([u, v]) => [cx + dir * u * scale, base - v * scale]);
      if (kind === 'grotto') {
        grotto = { x: cx, dir, scale, path: place([[-60, 30], [-128, 28], [-168, 44]]) };
        level(cx - dir * 158 * scale, 34, base + 2, 0, 34); // flat doorstep
      }
      for (const p of shape.add) { const q = place(roughen(p, kind === 'vents' ? 3.5 : 6.5, rnd)); adds.push({ p: q, b: bbox(q) }); }
      for (const p of shape.sub) { const q = place(roughen(p, 3, rnd)); subs.push({ p: q, b: bbox(q) }); }
      if (shape.trench) { // fallen rubble, off to one side
        const rx = cx + (rnd() < 0.5 ? -1 : 1) * (14 + rnd() * 30);
        const q = boulderShape(rnd).map(([u, v]) => [rx + u, heights[rx | 0] - v]);
        adds.push({ p: q, b: bbox(q) });
      }
    });

    // loose boulders, and a burrow driven into the steepest free hillside
    const taken = [[piece.x, piece.half + 24], bridge != null && [bridge, 120]];
    for (let n = 0, count = 3 + ((rnd() * 7) | 0); n < count; n++) {
      const cx = (30 + rnd() * (W - 60)) | 0;
      if (taken.some((a) => a && Math.abs(cx - a[0]) < a[1])) continue;
      const q = boulderShape(rnd).map(([u, v]) => [cx + u, heights[cx] - v]);
      adds.push({ p: q, b: bbox(q) });
    }
    const tunnel = burrow(heights, [[piece.x, piece.half + 60], grotto && [grotto.x, 210], bridge != null && [bridge, 170]],
      grotto ? 22 : 0, rnd, subs, W, H);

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
        if (hit(subs, wx, wy)) {
          // no back wall in the doorway, so open water shows the way in
          const doorway = grotto && Math.abs(x - grotto.x) < 200
            && ((wx - grotto.x) * grotto.dir) / grotto.scale < -84 + (vnoise(x / 9, y / 9, s + 20) - 0.5) * 30;
          back[i] = doorway ? 0 : 1;
          continue;
        }
        mask[i] = 1;
        // rock formations keep their own colour, fading into the sand below
        const h = heights[x];
        mat[i] = rock && y < h + (vnoise(x / 15, y / 15, s + 19) - 0.35) * 26 ? MAT.ROCK : MAT.SAND;
      }
    }

    if (grotto) openEntrance(t, grotto.path);
    if (tunnel) openEntrance(t, tunnel);
    cleanup(t);

    // 4) coral + shell beds, measured from a snapshot so they can't stack
    const tops = surface(t);
    const bed = (material, half, lift) => {
      const cx = (40 + rnd() * (W - 80)) | 0;
      for (let x = Math.max(2, cx - half); x < Math.min(W - 2, cx + half); x++) {
        if (Math.abs(x - piece.x) < piece.half + 12) continue;
        const fall = 1 - Math.abs(x - cx) / half;
        const up = (vnoise(x / 5, cx, s + 23) * lift * Math.min(1, fall * 2)) | 0;
        for (let y = tops[x] - up; y < tops[x] + 3 + fall * 6 && y < H; y++) {
          const i = y * W + x;
          if (y < tops[x] || mask[i]) { mask[i] = 1; mat[i] = material; }
        }
      }
    };
    for (let n = 0, c = 2 + ((rnd() * 4) | 0); n < c; n++) bed(MAT.CORAL, 22 + ((rnd() * 26) | 0), 8);
    for (let n = 0; n < 3; n++) bed(MAT.SHELL, 12 + ((rnd() * 16) | 0), 0);

    stampPiece(t, piece, s);
    Object.assign(t, stoneTexture(W, H, s), buryFinds(t, surface(t), rnd, s),
      { seed: s, piece, theme, themeName, kinds: plan.kinds });
    return t;
  }

  /** Hills can bury a cave mouth: always dig a corridor out of it and up to open water. */
  function openEntrance({ W, H, mask, mat, back }, path) {
    const R = 14;
    const dig = (cx, cy) => {
      let hit = false;
      for (let y = Math.max(0, (cy - R) | 0); y <= Math.min(H - 14, cy + R); y++) {
        for (let x = Math.max(0, (cx - R) | 0); x <= Math.min(W - 1, cx + R); x++) {
          const i = y * W + x;
          if ((x - cx) ** 2 + (y - cy) ** 2 > R * R || !mask[i]) continue;
          mask[i] = 0; mat[i] = 0; back[i] = 0; hit = true;
        }
      }
      return hit;
    };
    for (let n = 1; n < path.length; n++) {
      const [ax, ay] = path[n - 1], [bx, by] = path[n];
      for (let k = 0; k <= 16; k++) dig(ax + ((bx - ax) * k) / 16, ay + ((by - ay) * k) / 16);
    }
    // still buried? carry on outward and up as a ragged ramp (walkable, unlike a shaft)
    let [x, y] = path[path.length - 1];
    const out = Math.sign(x - path[path.length - 2][0]) || 1;
    for (let n = 0, clear = 0; n < 60 && y > R && clear < 3; n++) {
      x = clamp(x + out * (6 + vnoise(n / 2, 3.3, 77) * 4), R + 1, W - R - 2);
      y -= 3 + vnoise(n / 2, 9.1, 78) * 5;
      clear = dig(x, y) ? 0 : clear + 1;
    }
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
  const BEDS = {
    [MAT.CORAL]: { top: [255, 150, 176], near: [204, 84, 128], deep: [120, 54, 100] },
    [MAT.SHELL]: { top: [255, 238, 208], near: [206, 178, 150], deep: [130, 108, 108] },
  };

  function paint(t, d, waterY) {
    const { W, H, mask, mat, back, deco, tone, tex, crack, inlay, lump, theme } = t;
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
            r = (theme.cave[0] + f) * sh; g = (theme.cave[1] + f) * sh; b = (theme.cave[2] + f) * sh;
          } else a = 0;
        } else {
          below++;
          const m = mat[i] || MAT.SAND;
          if (m >= MAT.WOOD) {
            const c = TONE[tone[i]];
            const f = tone[i] === C.WINDOW || tone[i] === C.GLASS || tone[i] === C.SOCKET ? 0 : tex[i] * 0.3 + (below < 3 ? 26 : 0);
            r = c[0] + f; g = c[1] + f; b = c[2] + f;
            if (dist[i] === 1) { r *= 0.55; g *= 0.55; b *= 0.55; }
          } else {
            const p = m === MAT.SAND ? theme.sand : m === MAT.ROCK ? theme.rock : BEDS[m];
            const k = clamp((dist[i] - 13 - tex[i] * 0.22) / 7, 0, 1);
            r = p.near[0] + (p.deep[0] - p.near[0]) * k;
            g = p.near[1] + (p.deep[1] - p.near[1]) * k;
            b = p.near[2] + (p.deep[2] - p.near[2]) * k;
            const mass = lump[i] && dist[i] > 14 ? lump[i] : 0;
            if (mass) { [r, g, b] = theme.lump; }
            const stone = mass > 0 || m === MAT.ROCK || crack[i] >= 2;
            let f = stone ? tex[i] * (0.95 - k * 0.45) : tex[i] * 0.22;
            if (stone && (crack[i] === 1 || crack[i] === 2)) f -= 24 * (1 - k * 0.5);
            if (stone && !mass && m === MAT.SAND) { r -= 10; g -= 2; b += 12; f += 6; }
            if (mass === 2) f -= 24;
            f += (hash(x, y, 5) - 0.5) * 10;
            r += f; g += f; b += f;
            const find = inlay[i];
            if (find && dist[i] > 6) {
              const c = find === 3 ? theme.glow : find === 4 ? theme.glow.map((v) => v * 0.62) : INLAY[find];
              if (find === 10 && mass === 0) { r = r * 0.62 + theme.glow[0] * 0.12; g = g * 0.62 + theme.glow[1] * 0.12; b = b * 0.62 + theme.glow[2] * 0.12; }
              else {
                const shade = (inlay[i - W] !== find ? 22 : 0) - (inlay[i + W] !== find ? 34 : 0) + (hash(x, y, 6) - 0.5) * 14;
                // glowing/precious things stay bright, the rest is stained by the surrounding dirt
                const m2 = find === 3 || find === 6 ? 1 : find === 4 ? 0.85 : 0.72;
                r += (c[0] + shade - r) * m2; g += (c[1] + shade - g) * m2; b += (c[2] + shade - b) * m2;
              }
            } else if (dist[i] > 16 && hash(x >> 1, y >> 1, 21) > 0.9975) [r, g, b] = theme.glow; // glowing specks
            const cap = 4 + (hash(x >> 2, 0, 9) * 4 | 0);
            if (below <= cap && dist[i] <= cap) { // lit crust on anything facing up
              const n = (hash(x >> 1, y >> 1, 13) - 0.5) * 22 - (below - 1) * 7;
              r = p.top[0] + n; g = p.top[1] + n; b = p.top[2] + n;
              if (below === 1) { r += 18; g += 18; b += 14; }
            } else if (dist[i] <= 2) { r *= 0.5; g *= 0.48; b *= 0.55; } // outline
            else if (y + 6 < H && !mask[i + 6 * W]) { r *= 0.72; g *= 0.72; b *= 0.8; } // underside shade
          }
          // light falls off with depth; blasted rims are charred
          const sc = t.scorch ? t.scorch[i] / 255 : 0;
          const lit = (1.1 - (y / H) * 0.26) * (1 - sc * 0.62);
          r *= lit; g *= lit; b *= lit + 0.02;
          if (y >= waterY) { r = r * 0.55 + 20; g = g * 0.65 + 45; b = b * 0.55 + 80; }
        }
        d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = a;
      }
    }
  }

  function color(m, theme) {
    if (m >= MAT.WOOD) return TONE[m === MAT.METAL ? C.STEEL : m === MAT.BONE ? C.BONE : m === MAT.MARBLE ? C.MARBLE : C.PLANK];
    return m === MAT.SAND ? theme.sand.near : m === MAT.ROCK ? theme.rock.near : BEDS[m].near;
  }

  const api = { MAT, THEMES, generate, paint, color, surface, reach };
  root.GameyTerrain = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
