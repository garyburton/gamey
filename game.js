/* Gamey — Phaser 4 sea-cucumber artillery (destructible terrain stays custom) */
(() => {
  const W = 960;
  const H = 540;
  const GRAVITY = 0.16;
  const MAX_POWER = 14;
  const BODY_R = 9; // ~WA coffin (9×16); was 14 with oversized sprites
  const CUKE_SCALE = 0.30; // sheet 48×56 → ~17px tall (~3.1% of 540; ~4.7% at ZOOM_PLAY 1.5)
  const TURN_TIME = 30;
  const AIM_SPEED = 0.045;
  // Neo Geo–style discrete scale steps (chunky pixel zoom, not smooth float)
  const ZOOM_STEPS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  const ZOOM_MIN = ZOOM_STEPS[0];
  const ZOOM_MAX = ZOOM_STEPS[ZOOM_STEPS.length - 1];
  const ZOOM_PLAY = 1.5;
  const ZOOM_FLIGHT = 1;
  const ZOOM_IMPACT = 2.5;

  function snapZoom(z) {
    let best = ZOOM_STEPS[0], bd = Infinity;
    for (const s of ZOOM_STEPS) {
      const d = Math.abs(s - z);
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }
  function stepZoom(z, dir) {
    const s = snapZoom(z);
    let i = ZOOM_STEPS.indexOf(s);
    if (i < 0) i = 0;
    return ZOOM_STEPS[Phaser.Math.Clamp(i + dir, 0, ZOOM_STEPS.length - 1)];
  }

  const WEAPONS = [
    { id: 'torpedo', name: 'Torpedo', sheet: 'torpedo', anim: 'torpedo-spin', scale: 1.6,
      gravity: 1, fuse: 0, sticky: false, radius: 28, damage: 45, trail: 0xa8e4ff },
    { id: 'depth', name: 'Depth Charge', sheet: 'depth-charge', anim: 'depth-spin', scale: 1.8,
      gravity: 1.55, fuse: 0, sticky: false, radius: 40, damage: 58, trail: 0xffb070 },
    { id: 'sticky', name: 'Sticky Tubules', sheet: 'sticky', anim: 'sticky-pulse', scale: 1.7,
      gravity: 0.85, fuse: 55, sticky: true, radius: 22, damage: 38, trail: 0x7dffb0 },
  ];

  const ui = {
    turnPill: document.getElementById('turnPill'),
    windLabel: document.getElementById('windLabel'),
    banner: document.getElementById('banner'),
    firePad: document.getElementById('firePad'),
    powerBar: document.getElementById('powerBar'),
    powerFill: document.getElementById('powerFill'),
    zoomLabel: document.getElementById('zoomLabel'),
    weaponLabel: document.getElementById('weaponLabel'),
    weaponBtn: document.getElementById('weaponBtn'),
  };

  let sceneRef = null;
  const keys = Object.create(null);
  const aimHold = { up: false, down: false, left: false, right: false };
  const pointers = new Map();
  let pinchStart = null;
  let aimingPointer = null;
  let panDrag = null; // { id, x, y, panned }

  function noise1(x) {
    const s = Math.sin(x * 12.9898) * 43758.5453;
    return s - Math.floor(s);
  }
  function fbm(x) {
    let v = 0, a = 0.5, f = 1;
    for (let i = 0; i < 5; i++) { v += a * noise1(x * f); f *= 2.03; a *= 0.5; }
    return v;
  }
  /** Cheap 2D value noise (no vertical column banding). */
  function noise2(x, y) {
    return noise1(x * 1.31 + y * 7.17 + 19.19) * 0.5
      + noise1(x * 0.47 - y * 3.91 + 2.3) * 0.5;
  }
  function fbm2(x, y) {
    let v = 0, a = 0.5, fx = 1, fy = 1;
    for (let i = 0; i < 4; i++) {
      v += a * noise2(x * fx, y * fy);
      fx *= 2.02; fy *= 2.02; a *= 0.5;
    }
    return v;
  }

  class MainScene extends Phaser.Scene {
    constructor() {
      super('main');
    }

    preload() {
      this.load.spritesheet('cuke-red', 'assets/cuke-red.png', { frameWidth: 48, frameHeight: 56 });
      this.load.spritesheet('cuke-blue', 'assets/cuke-blue.png', { frameWidth: 48, frameHeight: 56 });
      this.load.spritesheet('torpedo', 'assets/torpedo.png', { frameWidth: 16, frameHeight: 10 });
      this.load.spritesheet('depth-charge', 'assets/depth-charge.png', { frameWidth: 14, frameHeight: 14 });
      this.load.spritesheet('sticky', 'assets/sticky.png', { frameWidth: 12, frameHeight: 12 });
    }

    createAnims() {
      const mk = (key, sheet, frames, rate, repeat = -1) => {
        if (this.anims.exists(key)) this.anims.remove(key);
        this.anims.create({
          key,
          frames: this.anims.generateFrameNumbers(sheet, { frames }),
          frameRate: rate,
          repeat,
        });
      };
      // idle: bob + occasional blink
      mk('red-idle', 'cuke-red', [0, 1, 0, 1, 0, 2, 0, 1], 5);
      mk('blue-idle', 'cuke-blue', [0, 1, 0, 1, 0, 2, 0, 1], 5);
      mk('red-charge', 'cuke-red', [3, 3, 1, 3], 6);
      mk('blue-charge', 'cuke-blue', [3, 3, 1, 3], 6);
      mk('torpedo-spin', 'torpedo', [0, 1, 2], 12);
      mk('depth-spin', 'depth-charge', [0, 1, 2], 10);
      mk('sticky-pulse', 'sticky', [0, 1, 2], 8);
    }

    create() {
      sceneRef = this;
      this.mask = new Uint8Array(W * H);
      this.current = 0; // underwater current (was wind)
      this.cukes = [];
      this.active = 0;
      this.aim = -0.55;
      this.charging = false;
      this.power = 0;
      this.projectile = null;
      this.particles = [];
      this.phase = 'aim';
      this.settleTimer = 0;
      this.turnLeft = TURN_TIME;
      this.terrainDirty = true;
      this.terrainKey = 'terrain';
      this.weaponIndex = 0;
      this.mat = new Uint8Array(W * H); // 0 air, 1 sand, 2 rock, 3 coral, 4 shellbed, 5 wood
      this.flora = [];
      this.debris = [];
      this.t = 0;
      this.terrainSeed = 0;
      this.createAnims();
      this.refreshWeaponUI();

      // Skip Lights pipeline — it crushed the scene on mobile. Glow via pixels only.
      this.cameras.main.setBackgroundColor(0x1a4a66);
      this.cameras.main.setBounds(0, 0, W, H);
      this.camZoomFloat = ZOOM_PLAY;
      this.camFx = { mode: 'play', x: W / 2, y: H / 2, zoom: ZOOM_PLAY, follow: 0.2 };
      this.cameras.main.setZoom(snapZoom(this.camZoomFloat));

      const pg = this.make.graphics({ add: false });
      pg.fillStyle(0xffffff, 1);
      pg.fillCircle(4, 4, 4);
      pg.generateTexture('bubble', 8, 8);
      pg.destroy();

      this.terrainImage = this.add.image(W / 2, H / 2, 'bubble').setDepth(0).setAlpha(0);
      this.bubbleEmitter = this.add.particles(0, 0, 'bubble', {
        x: { min: 0, max: W },
        y: H + 10,
        lifespan: 5200,
        speedY: { min: -48, max: -14 },
        speedX: { min: -12, max: 12 },
        scale: { start: 0.4, end: 0.06 },
        alpha: { start: 0.28, end: 0 },
        frequency: 90,
        tint: 0xa8e4ff,
        advance: 2500,
      }).setDepth(5);

      this.cukeLights = [];
      this.waterGfx = this.add.graphics().setDepth(-1);
      this.waterOverlay = this.add.graphics().setDepth(6);
      this.waterY = H - 14;
      this.lifeGfx = this.add.graphics().setDepth(-0.5); // distant fish/plankton behind dirt
      this.floraGfx = this.add.graphics().setDepth(8);
      this.bubbleGfx = this.add.graphics().setDepth(9); // cuke bubbles under units
      this.aimGfx = this.add.graphics().setDepth(20);
      this.fxGfx = this.add.graphics().setDepth(15);
      this.hudGfx = this.add.graphics().setDepth(30);
      this.fish = [];
      this.plankton = [];
      this.cukeBubbles = [];


      this.input.addPointer(2);
      this.match = null;
      this.cukes = [];
      this.phase = 'lobby';

      // expose debug hooks
      window.__gamey = this;
      window.__cukes = () => this.cukes.map(c => ({ x: c.x, y: c.y, hp: c.hp, alive: c.alive, name: c.name, team: c.team }));
      window.__explode = (x, y) => this.explode(x, y);
      window.__phase = () => this.phase;
      window.__weapon = () => WEAPONS[this.weaponIndex].id;

      if (window.GameyNet) {
        GameyNet.setHandlers({
          onMatchStart: (cfg) => this.startMatch(cfg),
          onRemoteInput: (msg) => this.applyRemoteInput(msg),
          onRemoteCarve: (msg) => this.applyRemoteCarve(msg),
          onRemoteSnap: (msg) => this.applyRemoteSnap(msg),
        });
      }
    }

    weapon() { return WEAPONS[this.weaponIndex]; }

    refreshWeaponUI() {
      const w = this.weapon();
      if (ui.weaponLabel) ui.weaponLabel.textContent = w.name;
      if (ui.firePad) {
        const sub = ui.firePad.querySelector('.sub');
        if (sub) sub.textContent = w.id === 'sticky' ? 'sticks → boom' : 'hold → release';
      }
    }

    cycleWeapon(dir = 1) {
      if (this.phase !== 'aim') return;
      if (!this.ownsActiveInput()) {
        if (window.GameyNet?.isGuest()) {
          const next = (this.weaponIndex + dir + WEAPONS.length) % WEAPONS.length;
          GameyNet.sendInput({ kind: 'weapon', index: next });
          this.weaponIndex = next;
          this.refreshWeaponUI();
        }
        return;
      }
      this.weaponIndex = (this.weaponIndex + dir + WEAPONS.length) % WEAPONS.length;
      this.refreshWeaponUI();
    }

    setWeapon(idOrIndex) {
      if (this.phase !== 'aim' && this.phase !== undefined) {
        /* allow before first aim too */
      }
      if (typeof idOrIndex === 'number') {
        this.weaponIndex = ((idOrIndex % WEAPONS.length) + WEAPONS.length) % WEAPONS.length;
      } else {
        const i = WEAPONS.findIndex(w => w.id === idOrIndex);
        if (i >= 0) this.weaponIndex = i;
      }
      this.refreshWeaponUI();
    }

    idx(x, y) { return (y | 0) * W + (x | 0); }
    solid(x, y) {
      x = x | 0; y = y | 0;
      if (x < 0 || x >= W || y < 0 || y >= H) return y >= H;
      return this.mask[this.idx(x, y)] === 1;
    }
    setSolid(x, y, v) {
      x = x | 0; y = y | 0;
      if (x < 0 || x >= W || y < 0 || y >= H) return;
      this.mask[this.idx(x, y)] = v ? 1 : 0;
    }

    generateTerrain(seed = Math.random() * 1e6) {
      // Heightfield silhouette (big hills) + selective fractal caves.
      // Avoids map-wide horizontal air bands from pure density fields.
      this.terrainSeed = seed;
      this.mask.fill(0);
      this.mat.fill(0);
      this._wreckProps = null;
      const sx = seed * 0.0017;
      const sy = seed * 0.0023 + 11.3;
      // Thin water line near bottom — not a thick border band
      this.waterY = H - 14;
      const invW = 1 / W;
      const rnd = this.spawnRng((seed * 997) | 0);

      // --- 1) Irregular skyline: mixed heights, uneven gaps (not a sine) ---
      // Random-walk landmarks in a moderate band; no forced peak/trough/peak.
      const marks = [];
      marks.push({ x: 0, y: 200 + (rnd() * 50) | 0, peak: false });
      let px = 0;
      let lastKind = 2; // 0 peak, 1 high, 2 mid, 3 low, 4 trough
      while (px < W - 100) {
        const gap = (90 + rnd() * 170) | 0; // uneven spacing
        px = Math.min(W - 1, px + gap);
        if (px >= W - 55) break;
        // Prefer changing kind, but allow doubles (plateaus / twin hills)
        let kind = (rnd() * 5) | 0;
        if (kind === lastKind && rnd() < 0.65) kind = (kind + 1 + (rnd() * 3) | 0) % 5;
        // Avoid strict alternate 0/4/0/4 — if last was peak, bias away from trough next
        if (lastKind === 0 && kind === 4 && rnd() < 0.55) kind = 1 + (rnd() * 2) | 0;
        if (lastKind === 4 && kind === 0 && rnd() < 0.55) kind = 2 + (rnd() * 2) | 0;
        let y;
        if (kind === 0) y = 110 + (rnd() * 45) | 0;       // peak (mild)
        else if (kind === 1) y = 155 + (rnd() * 40) | 0;  // high
        else if (kind === 2) y = 200 + (rnd() * 40) | 0;  // mid
        else if (kind === 3) y = 245 + (rnd() * 40) | 0;  // low
        else y = 290 + (rnd() * 45) | 0;                  // trough (mild)
        lastKind = kind;
        marks.push({
          x: px,
          y: Phaser.Math.Clamp(y, 100, H - 75),
          peak: kind === 0,
        });
      }
      marks.push({ x: W - 1, y: 195 + (rnd() * 55) | 0, peak: false });
      // Soft guarantee: at least one real peak and one trough, irregularly placed
      const hasPeak = marks.some((m) => m.y <= 160);
      const hasTrough = marks.some((m) => m.y >= 280);
      if (!hasPeak) {
        const x = (140 + rnd() * (W - 280)) | 0;
        marks.push({ x, y: 110 + (rnd() * 40) | 0, peak: true });
      }
      if (!hasTrough) {
        const x = (140 + rnd() * (W - 280)) | 0;
        marks.push({ x, y: 295 + (rnd() * 35) | 0, peak: false });
      }
      marks.sort((a, b) => a.x - b.x);
      for (let i = 1; i < marks.length; i++) {
        if (marks[i].x <= marks[i - 1].x) marks[i].x = marks[i - 1].x + 40;
      }
      marks[marks.length - 1].x = W - 1;
      const heights = new Int16Array(W);
      const lerpCos = (a, b, t) => {
        const tt = (1 - Math.cos(t * Math.PI)) * 0.5;
        return a + (b - a) * tt;
      };
      for (let x = 0; x < W; x++) {
        let i = 0;
        while (i < marks.length - 2 && marks[i + 1].x < x) i++;
        const a = marks[i], b = marks[i + 1];
        const span = Math.max(1, b.x - a.x);
        let t = Phaser.Math.Clamp((x - a.x) / span, 0, 1);
        if (a.peak && t < 0.1) t = 0;
        if (b.peak && t > 0.9) t = 1;
        let y = lerpCos(a.y, b.y, t);
        y += (fbm(x * 0.014 + sx * 2) - 0.5) * 22;
        y += (fbm(x * 0.04 + 9) - 0.5) * 8;
        heights[x] = Phaser.Math.Clamp(y | 0, 100, H - 72);
      }
      for (let x = 1; x < W - 1; x++) {
        if (heights[x] !== heights[x - 1] && heights[x] !== heights[x + 1]
          && heights[x - 1] === heights[x + 1]) heights[x] = heights[x - 1];
      }

      // Fill solid from surface to canvas bottom (no empty bottom border)
      for (let x = 0; x < W; x++) {
        for (let y = heights[x]; y < H; y++) this.setSolid(x, y, 1);
      }

      // --- 2) Selective caves: warped noise pockets (organic, not ovals) ---
      for (let x = 2; x < W - 2; x++) {
        const top = heights[x];
        const xRel = x * invW;
        for (let y = top + 18; y < H - 28; y++) {
          const wx = xRel + (fbm2(xRel * 1.6 + sx, y * 0.004 + sy) - 0.5) * 0.06;
          const wy = y * 0.0045 + (fbm2(xRel * 1.6 + sx + 4, y * 0.004 + sy) - 0.5) * 0.05;
          const n = fbm2(wx * 4.0 + sx, wy * 7.8 + sy);
          const n2 = fbm2(wx * 6.8 + sx + 11, wy * 11.2 + sy + 3);
          const cave = n * 0.65 + n2 * 0.35;
          const depth = y - top;
          if (depth < 20 || y > H - 38) continue;
          if (cave > 0.64 && n2 > 0.40) {
            this.setSolid(x, y, 0);
            this.mat[this.idx(x, y)] = 0;
          }
        }
      }

      // --- 3) Worm tunnels + surface undercuts (meander, not ellipse stamps) ---
      const digDisk = (cx, cy, r, minRoof) => {
        const r2 = r * r;
        for (let y = (cy - r) | 0; y <= (cy + r) | 0; y++) {
          for (let x = (cx - r) | 0; x <= (cx + r) | 0; x++) {
            if (x < 3 || x >= W - 3 || y < 3 || y >= H - 22) continue;
            const dx = x - cx, dy = y - cy;
            if (dx * dx + dy * dy > r2) continue;
            if (y < heights[Phaser.Math.Clamp(x | 0, 0, W - 1)] + minRoof) continue;
            // Jitter edge with noise so discs aren't clean circles
            if (dx * dx + dy * dy > r2 * (0.72 + fbm2(x * 0.05, y * 0.05) * 0.35)) continue;
            this.setSolid(x, y, 0);
            this.mat[this.idx(x, y)] = 0;
          }
        }
      };
      const nWorms = 2 + (rnd() * 2) | 0;
      for (let w = 0; w < nWorms; w++) {
        let x = 80 + rnd() * (W - 160);
        const top0 = heights[x | 0];
        let y = top0 + 30 + rnd() * Math.max(24, H - top0 - 100);
        if (y > H - 50) continue;
        let ang = (rnd() - 0.5) * 1.2; // mostly horizontal wander
        const steps = 28 + (rnd() * 40) | 0;
        for (let s = 0; s < steps; s++) {
          const rad = 3.2 + rnd() * 3.8 + Math.sin(s * 0.35) * 1.2;
          digDisk(x, y, rad, 11);
          ang += (rnd() - 0.5) * 0.45;
          ang = Phaser.Math.Clamp(ang, -1.1, 1.1);
          x += Math.cos(ang) * 4.2;
          y += Math.sin(ang) * 3.2 + (fbm(s * 0.2 + w) - 0.5) * 2;
          if (x < 40 || x >= W - 40 || y > H - 40) break;
          const roof = heights[Phaser.Math.Clamp(x | 0, 0, W - 1)] + 12;
          if (y < roof) y = roof + 2;
        }
      }
      // Surface undercuts: chew a jagged bite under the skyline (arch-like, not oval)
      const nCuts = 2 + (rnd() > 0.4 ? 1 : 0);
      for (let k = 0; k < nCuts; k++) {
        const cx = (130 + rnd() * (W - 260)) | 0;
        const width = 34 + (rnd() * 36) | 0;
        for (let dx = -width; dx <= width; dx++) {
          const x = cx + dx;
          if (x < 4 || x >= W - 4) continue;
          const t = Math.abs(dx) / (width + 1);
          const top = heights[x];
          // Depth profile: deeper mid, ragged edges via noise
          const bite = (8 + (1 - t * t) * 14 + (fbm2(x * 0.04 + k, 2.2) - 0.5) * 6) | 0;
          const y0 = top + 8;
          const y1 = top + 8 + bite;
          for (let y = y0; y <= y1; y++) {
            if (y >= H - 28) break;
            // Leave some pillars / teeth
            if (fbm2(x * 0.09 + k, y * 0.08) > 0.78 && t > 0.25 && t < 0.75) continue;
            this.setSolid(x, y, 0);
            this.mat[this.idx(x, y)] = 0;
          }
        }
      }

      // Morph: fill pinholes, kill hairs (keeps surface smooth)
      const scratch = new Uint8Array(W * H);
      for (let pass = 0; pass < 2; pass++) {
        scratch.set(this.mask); // keep edges / seabed — don't zero the border
        for (let x = 1; x < W - 1; x++) {
          for (let y = 1; y < H - 1; y++) {
            let n = 0;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
              if (this.mask[(y + dy) * W + (x + dx)]) n++;
            }
            const i = y * W + x;
            if (this.mask[i] && n <= 3) scratch[i] = 0;
            else if (!this.mask[i] && n >= 7) scratch[i] = 1;
          }
        }
        this.mask.set(scratch);
      }

      // Light skyline blend — only kill 1–2px feathers, don't flatten peaks
      for (let x = 2; x < W - 2; x++) {
        const t = this.surfaceY(x);
        const avg = ((this.surfaceY(x - 1) + t + this.surfaceY(x + 1)) / 3) | 0;
        if (Math.abs(t - avg) <= 1) continue;
        if (Math.abs(t - avg) > 4) continue; // keep real slopes / cliffs
        if (t < avg) {
          for (let y = t; y < avg; y++) this.setSolid(x, y, 1);
        } else {
          for (let y = avg; y < t; y++) {
            this.setSolid(x, y, 0);
            this.mat[this.idx(x, y)] = 0;
          }
        }
      }

      // Cull tiny floaters
      const seen = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const start = this.idx(x, y);
          if (!this.mask[start] || seen[start]) continue;
          const stack = [start];
          seen[start] = 1;
          const cells = [start];
          let touchesFloor = false;
          while (stack.length) {
            const i = stack.pop();
            const cx = i % W, cy = (i / W) | 0;
            if (cy >= H - 16) touchesFloor = true;
            for (let k = 0; k < 4; k++) {
              const nx = cx + (k === 0 ? -1 : k === 1 ? 1 : 0);
              const ny = cy + (k === 2 ? -1 : k === 3 ? 1 : 0);
              if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
              const j = this.idx(nx, ny);
              if (!this.mask[j] || seen[j]) continue;
              seen[j] = 1; stack.push(j); cells.push(j);
            }
          }
          if (!touchesFloor && cells.length < 260) {
            for (const i of cells) { this.mask[i] = 0; this.mat[i] = 0; }
          }
        }
      }

      // Guarantee no bottom border gap after morph/cull
      for (let x = 0; x < W; x++) {
        for (let y = H - 12; y < H; y++) this.setSolid(x, y, 1);
      }

      // Materials
      for (let x = 0; x < W; x++) {
        const top = this.surfaceY(x);
        for (let y = 0; y < H; y++) {
          if (!this.solid(x, y)) { this.mat[this.idx(x, y)] = 0; continue; }
          if (this.mat[this.idx(x, y)] === 3) continue;
          const depth = y - top;
          const strata = fbm2(x * 0.008 + sx, y * 0.035 + sy);
          let m = 1;
          if (depth > 28 && strata > 0.6) m = 2;
          if (depth > 55 && strata > 0.74) m = 2;
          if (depth < 5 && strata > 0.9) m = 4;
          if (y >= this.waterY && m === 1 && strata > 0.5) m = 2;
          this.mat[this.idx(x, y)] = m;
        }
      }

      this.placeCoralBeds(rnd, sx, sy);
      this.placeWreck(rnd);
      this.placeFlora();
      this.paintTerrain();
    }

    placeCoralBeds(rnd, sx, sy) {
      // Dense coral patches on shelves / troughs (after materials so they stick)
      const nBeds = 3 + (rnd() * 3) | 0;
      for (let b = 0; b < nBeds; b++) {
        const cx = (80 + rnd() * (W - 160)) | 0;
        const half = 28 + (rnd() * 40) | 0;
        for (let x = cx - half; x <= cx + half; x++) {
          if (x < 4 || x >= W - 4) continue;
          const top = this.surfaceY(x);
          if (top < 100 || top > H - 60) continue;
          const fall = 1 - Math.abs(x - cx) / (half + 1);
          if (fall < 0.15) continue;
          if (fbm2(x * 0.03 + sx, b * 0.7 + sy) < 0.35 && fall < 0.7) continue;
          // Surface crust + small mounds
          for (let dy = 0; dy <= (2 + fall * 7) | 0; dy++) {
            const y = top - dy;
            if (y < 2) continue;
            const spread = dy === 0 ? 0 : ((1 - dy / 9) * 3 * fall) | 0;
            for (let dx = -spread; dx <= spread; dx++) {
              const xx = x + dx;
              if (xx < 2 || xx >= W - 2) continue;
              this.setSolid(xx, y, 1);
              this.mat[this.idx(xx, y)] = 3;
            }
          }
          // Tint a little dirt under the bed as coral too
          for (let dy = 0; dy < 6; dy++) {
            const y = top + dy;
            if (y >= H - 14 || !this.solid(x, y)) continue;
            if (fbm2(x * 0.05, y * 0.05 + b) > 0.45) this.mat[this.idx(x, y)] = 3;
          }
        }
      }
      // Shell beds on gentler flats
      for (let s = 0; s < 4; s++) {
        const cx = (60 + rnd() * (W - 120)) | 0;
        const half = 16 + (rnd() * 22) | 0;
        for (let x = cx - half; x <= cx + half; x++) {
          if (x < 4 || x >= W - 4) continue;
          const top = this.surfaceY(x);
          const slope = Math.abs(this.surfaceY(Math.max(0, x - 6)) - this.surfaceY(Math.min(W - 1, x + 6)));
          if (slope > 10 || top < 120 || top > H - 70) continue;
          for (let dy = 0; dy < 4; dy++) {
            const y = top + dy;
            if (!this.solid(x, y)) continue;
            this.mat[this.idx(x, y)] = 4;
          }
        }
      }
    }

    placeWreck(rnd) {
      // Clear side-view ship silhouette sitting on the seabed (partially sunk).
      const facing = rnd() > 0.5 ? 1 : -1; // bow points this way
      const cx = (180 + rnd() * (W - 360)) | 0;
      // Prefer a gentler shelf so the hull reads above the dirt
      let bestX = cx, bestScore = 1e9;
      for (let tries = 0; tries < 12; tries++) {
        const x = (160 + rnd() * (W - 320)) | 0;
        const y = this.surfaceY(x);
        const slope = Math.abs(this.surfaceY(x - 20) - this.surfaceY(x + 20));
        const score = slope * 3 + Math.abs(y - 240);
        if (score < bestScore && y > 130 && y < H - 80) {
          bestScore = score; bestX = x;
        }
      }
      const top = this.surfaceY(bestX);
      const len = 70;           // half-length ~70 → ~140px ship
      const deckLift = 16;      // deck clearly above local surface
      const keelDepth = 22;     // deeper midships
      const deckY = top - deckLift;
      const setWood = (x, y) => {
        if (x < 4 || x >= W - 4 || y < 4 || y >= H - 12) return;
        this.setSolid(x, y, 1);
        this.mat[this.idx(x, y)] = 5;
      };
      const clearAir = (x, y) => {
        if (x < 4 || x >= W - 4 || y < 4 || y >= H - 12) return;
        this.setSolid(x, y, 0);
        this.mat[this.idx(x, y)] = 0;
      };

      // Carve a shallow trench around the ship so wood reads against water, not sand
      for (let t = -len - 6; t <= len + 6; t++) {
        const x = bestX + t;
        if (x < 4 || x >= W - 4) continue;
        const localTop = this.surfaceY(x);
        for (let y = localTop - 2; y < deckY + keelDepth + 4; y++) {
          if (y >= H - 14) break;
          // leave seabed below the keel alone outside the hull band
          if (Math.abs(t) > len + 2 && y > localTop + 2) continue;
          clearAir(x, y);
        }
      }

      // Hull: classic boat profile — pointed bow, fuller stern, curved keel
      for (let t = -len; t <= len; t++) {
        const x = bestX + t;
        const u = t / len; // -1 … +1
        const uf = u * facing;
        // Beam: narrow at bow, fuller mid, blunt stern
        let beam;
        if (uf > 0.45) beam = Math.max(0.05, 1 - Math.pow((uf - 0.45) / 0.55, 1.15));
        else if (uf < -0.65) beam = 0.62 + 0.28 * ((uf + 1) / 0.35);
        else beam = 0.92 + 0.08 * Math.cos(uf * Math.PI);
        beam = Math.max(0.08, Math.min(1, beam));
        const keel = deckY + (keelDepth * (0.35 + 0.65 * beam)) | 0;
        const sheer = deckY - ((uf > 0.65 ? 5 : 0) + (1 - Math.abs(u)) * 1.5) | 0;
        // Fill hull wood between deck and keel — keep mostly solid so silhouette reads
        for (let y = sheer; y <= keel; y++) {
          setWood(x, y);
        }
        // Rail / gunwale bump on deck
        setWood(x, sheer - 1);
        if (Math.abs(u) < 0.85) setWood(x, sheer - 2);
      }

      // Cabin box midships
      const cabinX0 = bestX - facing * 8;
      for (let dx = -10; dx <= 14; dx++) {
        for (let dy = 1; dy <= 12; dy++) {
          setWood(cabinX0 + dx, deckY - dy);
        }
      }

      // Broken mast leaning toward stern
      const mastX = bestX - facing * 6;
      const mastBase = deckY - 2;
      const mastH = 34 + (rnd() * 10) | 0;
      const lean = -facing * 0.35;
      for (let i = 0; i < mastH; i++) {
        const x = (mastX + lean * i) | 0;
        const y = mastBase - i;
        setWood(x, y);
        setWood(x + 1, y);
        if (i > mastH * 0.45 && i < mastH * 0.55) {
          // Broken spar crosspiece
          for (let s = -12; s <= 8; s++) setWood(x + s, y);
        }
      }

      // Portholes (air circles on hull side)
      for (let p = -2; p <= 2; p++) {
        const px = bestX + p * 16;
        const py = deckY + 6;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          if (dx * dx + dy * dy <= 5) clearAir(px + dx, py + dy);
        }
      }

      this._wreckProps = {
        x: bestX, deckY, len, facing, keelDepth, mastH, lean,
      };
    }

    placeFlora() {
      this.flora = [];
      const seed = this.terrainSeed;
      // Clump centers with gaps — not a comb of thin verticals every N px
      for (let c = 0; c < 14; c++) {
        const cx = (40 + noise1(seed + c * 7.7) * (W - 80)) | 0;
        if (Math.abs(cx - 140) < 28 || Math.abs(cx - (W - 140)) < 28) continue;
        const cy = this.surfaceY(cx);
        if (cy < 110 || cy > H - 55) continue;
        const clump = 2 + (noise1(c + seed) * 3) | 0;
        for (let i = 0; i < clump; i++) {
          const x = cx + ((noise1(c * 10 + i) - 0.5) * 28) | 0;
          if (x < 12 || x >= W - 12) continue;
          if (Math.abs(x - 140) < 22 || Math.abs(x - (W - 140)) < 22) continue;
          const y = this.surfaceY(x);
          this.flora.push({
            kind: 'weed',
            x, y,
            h: 22 + (noise1(x * 0.2 + i) * 34) | 0,
            phase: noise1(x * 0.3 + i) * Math.PI * 2,
            shade: 0.8 + noise1(i + c) * 0.25,
            blades: 1 + (noise1(i * 3 + c) > 0.55 ? 1 : 0),
            thick: 3.2 + noise1(i + 9) * 2.2,
          });
        }
      }
      // Anemone + fan coral on coral beds
      for (let x = 18; x < W - 18; x += 10) {
        const y = this.surfaceY(x);
        if (this.mat[this.idx(x, Math.min(H - 1, y))] !== 3
          && this.mat[this.idx(x, Math.min(H - 1, y + 1))] !== 3) continue;
        if (Math.abs(x - 140) < 24 || Math.abs(x - (W - 140)) < 24) continue;
        const n = noise1(x * 0.15 + seed);
        if (n > 0.55) {
          this.flora.push({
            kind: 'anemone', x, y,
            h: 12 + (noise1(x) * 12) | 0,
            phase: noise1(x * 0.9) * Math.PI * 2,
            hue: noise1(x + 3) > 0.5 ? 0 : 1,
          });
        } else if (n > 0.28) {
          this.flora.push({
            kind: 'fan', x, y,
            h: 14 + (noise1(x * 1.1) * 16) | 0,
            phase: noise1(x * 0.7) * Math.PI * 2,
            hue: noise1(x + 5) > 0.5 ? 0 : 1,
            wide: 10 + noise1(x * 2) * 10,
          });
        }
      }
      // Sparse shells on flats / shell beds
      for (let x = 30; x < W - 30; x += 16) {
        if (noise1(x * 0.11 + seed) < 0.42) continue;
        if (Math.abs(x - 140) < 24 || Math.abs(x - (W - 140)) < 24) continue;
        const y = this.surfaceY(x);
        const left = this.surfaceY(x - 8), right = this.surfaceY(x + 8);
        const onShell = this.mat[this.idx(x, Math.min(H - 1, y))] === 4
          || this.mat[this.idx(x, Math.min(H - 1, y + 1))] === 4;
        if (!onShell && Math.abs(left - right) > 8) continue;
        this.flora.push({
          kind: 'shell', x: x + (noise1(x) * 6 - 3), y,
          phase: noise1(x) * Math.PI, size: 4 + (noise1(x * 1.3) * 5) | 0,
        });
      }
    }

    surfaceY(x) {
      x = Phaser.Math.Clamp(x | 0, 0, W - 1);
      for (let y = 0; y < H; y++) if (this.solid(x, y)) return y;
      return H - 1;
    }

    cullFlora() {
      this.flora = this.flora.filter(f => {
        const x = f.x | 0;
        const sy = this.surfaceY(x);
        // keep if still near solid ground (base not fully carved away)
        if (!this.solid(x, Math.min(H - 1, sy))) {
          // maybe base dropped — snap down if nearby solid within 12px
          let found = -1;
          for (let y = sy; y < Math.min(H, sy + 14); y++) if (this.solid(x, y)) { found = y; break; }
          if (found < 0) return false;
          f.y = found;
          return true;
        }
        f.y = sy;
        return true;
      });
    }

    matColor(m, x, y, top) {
      const n = fbm2(x * 0.04 + this.terrainSeed * 0.001, y * 0.035);
      const depth = Math.min(1, (y - top) / 90);
      if (m === 3) { // coral
        const warm = n > 0.5;
        return warm
          ? [(210 - depth * 40) | 0, (90 + n * 40) | 0, (130 + n * 50) | 0]
          : [(70 + n * 40) | 0, (160 - depth * 30) | 0, (150 + n * 40) | 0];
      }
      if (m === 2) { // rock
        const g = (70 + n * 35 - depth * 15) | 0;
        return [g + 10, g + 18, g + 22];
      }
      if (m === 4) { // shell bed
        return [(210 - depth * 20) | 0, (190 - depth * 20) | 0, (160 - depth * 10) | 0];
      }
      if (m === 5) { // wreck wood — darker, distinct from sand
        const warm = 72 + n * 22 - depth * 12;
        return [(warm + 48) | 0, (warm + 14) | 0, (warm - 8) | 0];
      }
      // Sand: mostly flat tone + soft 2D mottling (no layered stripe bands)
      const base = 168 - depth * 28 + (n - 0.5) * 18;
      return [
        (base + 26) | 0,
        (base + 6) | 0,
        (base - 36) | 0,
      ];
    }

    paintTerrain() {
      const canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      const ctx = canvas.getContext('2d');
      const img = ctx.createImageData(W, H);
      const d = img.data;
      const tops = new Int16Array(W);
      for (let x = 0; x < W; x++) tops[x] = this.surfaceY(x);
      this.tops = tops;

      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        if (!this.solid(x, y)) {
          // Transparent — animated water/caustics drawn underneath each frame
          d[i] = 0; d[i + 1] = 0; d[i + 2] = 0; d[i + 3] = 0;
          continue;
        }
        const top = tops[x];
        const m = this.mat[this.idx(x, y)] || 1;
        // Blend material colour with neighbours to kill column banding
        let [r, g, b] = this.matColor(m, x, y, top);
        if (x > 0 && x < W - 1 && this.solid(x - 1, y) && this.solid(x + 1, y)) {
          const [rl, gl, bl] = this.matColor(this.mat[this.idx(x - 1, y)] || 1, x - 1, y, tops[x - 1]);
          const [rr, gg, bb] = this.matColor(this.mat[this.idx(x + 1, y)] || 1, x + 1, y, tops[x + 1]);
          r = (r * 0.5 + rl * 0.25 + rr * 0.25) | 0;
          g = (g * 0.5 + gl * 0.25 + gg * 0.25) | 0;
          b = (b * 0.5 + bl * 0.25 + bb * 0.25) | 0;
        }
        const up = !this.solid(x, y - 1);
        // Mild AO — lighter so cave edges don't read as vertical ticks
        let occ = 0;
        if (this.solid(x - 1, y)) occ++;
        if (this.solid(x + 1, y)) occ++;
        if (this.solid(x, y + 1)) occ++;
        if (this.solid(x - 1, y - 1)) occ++;
        if (this.solid(x + 1, y - 1)) occ++;
        const ao = 1 - occ * 0.028;
        r = (r * ao) | 0; g = (g * ao) | 0; b = (b * ao) | 0;
        if (up) {
          // Broad plateau highlight (horizontal), not a per-column neon edge
          const plateau = (tops[Math.max(0, x - 3)] === top && tops[Math.min(W - 1, x + 3)] === top);
          const boost = plateau ? 34 : 18;
          if (m === 3) {
            r = Math.min(255, (r * 0.65 + 160) | 0);
            g = Math.min(255, (g * 0.55 + 95) | 0);
            b = Math.min(255, (b * 0.55 + 140) | 0);
          } else {
            r = Math.min(255, r + boost);
            g = Math.min(255, g + boost + 6);
            b = Math.min(255, b + (boost * 0.6) | 0);
          }
        } else {
          const buried = Math.min(1, (y - top) / 55);
          r = (r * (1 - buried * 0.2)) | 0;
          g = (g * (1 - buried * 0.2)) | 0;
          b = (b * (1 - buried * 0.2)) | 0;
        }
        // Fine grain — isotropic speckles, not column ticks
        if (fbm2(x * 0.15, y * 0.15) > 0.78 && m === 1) {
          r = Math.min(255, r + 12); g = Math.min(255, g + 8);
        }
        // Underwater dirt — cool tint (water overlays on top too)
        if (y >= (this.waterY || H - 14)) {
          r = (r * 0.55 + 30) | 0;
          g = (g * 0.65 + 55) | 0;
          b = (b * 0.55 + 90) | 0;
        }
        d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      if (this.textures.exists(this.terrainKey)) this.textures.remove(this.terrainKey);
      this.textures.addCanvas(this.terrainKey, canvas);
      this.terrainImage.setTexture(this.terrainKey);
      this.terrainImage.setDisplaySize(W, H);
      this.terrainImage.setAlpha(1);
      this.terrainImage.setLighting(false);
    }

    drawWater() {
      const g = this.waterGfx;
      if (!g) return;
      g.clear();
      const tops = this.tops;
      // Depth bands
      for (let band = 0; band < 8; band++) {
        const y0 = (H * band / 8) | 0;
        const y1 = (H * (band + 1) / 8) | 0;
        const t = band / 7;
        const col = Phaser.Display.Color.GetColor(
          (42 + t * 50) | 0, (105 + t * 60) | 0, (150 + t * 45) | 0
        );
        g.fillStyle(col, 1);
        g.fillRect(0, y0, W, y1 - y0 + 1);
      }
      // Moving caustic dapples (drift with current)
      const t = this.t;
      const drift = t * (22 + this.current * 140);
      for (let i = 0; i < 36; i++) {
        const baseX = (i * 89.3 + 40) % (W + 80);
        const x = ((baseX + drift * (0.6 + (i % 5) * 0.12)) % (W + 80)) - 40;
        const y = 30 + ((i * 67.1 + t * 8) % (H - 60));
        const pulse = 0.5 + 0.5 * Math.sin(t * 2.1 + i * 0.7);
        const a = 0.045 + pulse * 0.07;
        g.fillStyle(0xd8f6ff, a);
        g.fillEllipse(x, y, 48 + (i % 4) * 10, 14 + (i % 3) * 6);
        g.fillStyle(0xffffff, a * 0.45);
        g.fillEllipse(x + 6, y - 2, 18, 6);
      }
      // Secondary slower layer
      for (let i = 0; i < 18; i++) {
        const x = ((i * 140 + t * (10 + this.current * 60)) % (W + 100)) - 50;
        const y = 60 + (i * 97) % (H - 100);
        g.fillStyle(0xa8e4ff, 0.035 + 0.03 * Math.sin(t * 1.3 + i));
        g.fillEllipse(x, y, 70, 20);
      }
      // Murk just above seabed
      if (tops) {
        g.fillStyle(0x3a5a48, 0.12);
        for (let x = 0; x < W; x += 4) {
          const top = tops[x];
          if (top >= H - 1) continue;
          g.fillRect(x, Math.max(0, top - 22), 4, 22);
        }
      }
      // Thin water line near bottom — no thick border band
      const o = this.waterOverlay;
      if (o) {
        o.clear();
        const wy = this.waterY || H - 14;
        o.fillStyle(0x0a3a58, 0.18);
        o.fillRect(0, wy, W, H - wy);
        o.fillStyle(0x9ad8ff, 0.35);
        o.fillRect(0, wy, W, 2);
        const ripple = Math.sin(t * 2.4) * 1.2;
        o.lineStyle(1, 0xc8f0ff, 0.35);
        for (let x = 0; x < W; x += 20) {
          o.lineBetween(x, wy + ripple + Math.sin(x * 0.08 + t * 3) * 1.2, x + 10, wy + ripple);
        }
      }
    }

    seedSeaLife() {
      const rnd = this.spawnRng((this.terrainSeed || 1) + 77);
      this.fish = [];
      // Kept smaller than cukes (~17px) so they read as distant background
      for (let i = 0; i < 10; i++) {
        const dir = rnd() < 0.5 ? -1 : 1;
        const kind = rnd() < 0.55 ? 'fish' : rnd() < 0.5 ? 'jelly' : 'ray';
        this.fish.push({
          x: rnd() * W,
          y: 36 + rnd() * (H * 0.52),
          vx: dir * (0.1 + rnd() * 0.28),
          bob: 0.2 + rnd() * 0.45,
          scale: kind === 'ray' ? 0.4 + rnd() * 0.35 : 0.2 + rnd() * 0.4,
          kind,
          phase: rnd() * Math.PI * 2,
          alpha: 0.06 + rnd() * 0.09,
          tint: kind === 'jelly' ? 0xb8d4ff : kind === 'ray' ? 0x6a90a8 : 0x7eb0c8,
        });
      }
      this.plankton = [];
      for (let i = 0; i < 120; i++) {
        this.plankton.push({
          x: rnd() * W,
          y: rnd() * H,
          s: 0.35 + rnd() * 1.1,
          drift: 0.15 + rnd() * 0.55,
          phase: rnd() * 12,
          glow: rnd() < 0.16,
        });
      }
      this.cukeBubbles = [];
    }

    updateSeaLife(dtScale) {
      const cur = this.current || 0;
      const t = this.t || 0;
      for (const f of this.fish) {
        f.x += (f.vx + cur * 18) * dtScale;
        f.y += Math.sin(t * f.bob + f.phase) * 0.18 * dtScale;
        if (f.x < -40) f.x = W + 40;
        if (f.x > W + 40) f.x = -40;
        if (f.y < 24) f.y = 24;
        if (f.y > H * 0.72) f.y = H * 0.72;
      }
      for (const p of this.plankton) {
        p.x += (cur * 28 * p.drift + Math.sin(t * 0.7 + p.phase) * 0.15) * dtScale;
        p.y += (-0.08 * p.drift + Math.cos(t * 0.55 + p.phase) * 0.12) * dtScale;
        if (p.x < -4) p.x = W + 4;
        if (p.x > W + 4) p.x = -4;
        if (p.y < -4) p.y = H + 4;
        if (p.y > H + 4) p.y = -4;
      }
      // Occasional breath bubbles from cukes
      for (const c of this.cukes) {
        if (!c.alive) continue;
        if (Math.random() < 0.035 * dtScale) {
          this.cukeBubbles.push({
            x: c.x + (Math.random() - 0.5) * 6,
            y: c.y - BODY_R * 0.6,
            vx: cur * 22 + (Math.random() - 0.5) * 0.6,
            vy: -0.55 - Math.random() * 0.9,
            r: 0.55 + Math.random() * 1.15,
            life: 35 + (Math.random() * 55) | 0,
            max: 0,
          });
          this.cukeBubbles[this.cukeBubbles.length - 1].max = this.cukeBubbles[this.cukeBubbles.length - 1].life;
        }
      }
      for (const b of this.cukeBubbles) {
        b.x += b.vx * dtScale;
        b.y += b.vy * dtScale;
        b.vx += cur * 0.4 * dtScale;
        b.life -= dtScale;
      }
      this.cukeBubbles = this.cukeBubbles.filter((b) => b.life > 0 && b.y > -10);
      if (this.cukeBubbles.length > 80) this.cukeBubbles.length = 80;
    }

    drawSeaLife() {
      const g = this.lifeGfx;
      if (!g) return;
      g.clear();
      const t = this.t || 0;
      // Plankton / motes
      for (const p of this.plankton) {
        const twinkle = 0.5 + 0.5 * Math.sin(t * 2.4 + p.phase);
        if (p.glow) {
          g.fillStyle(0xc8fff0, 0.08 + twinkle * 0.12);
          g.fillCircle(p.x, p.y, p.s * 1.6);
          g.fillStyle(0xe8fff8, 0.2 + twinkle * 0.25);
          g.fillCircle(p.x, p.y, p.s * 0.55);
        } else {
          g.fillStyle(0xb8dce8, 0.08 + twinkle * 0.1);
          g.fillCircle(p.x, p.y, p.s * 0.7);
        }
      }
      // Soft silhouette fish / jellies / rays (background, low detail)
      for (const f of this.fish) {
        const dir = f.vx >= 0 ? 1 : -1;
        const s = f.scale;
        g.fillStyle(f.tint, f.alpha);
        if (f.kind === 'jelly') {
          const pulse = 1 + 0.08 * Math.sin(t * 2 + f.phase);
          g.fillEllipse(f.x, f.y, 10 * s * pulse, 7 * s);
          g.fillStyle(f.tint, f.alpha * 0.55);
          for (let i = -1; i <= 1; i++) {
            const tx = f.x + i * 2.5 * s;
            const sway = Math.sin(t * 3 + f.phase + i) * 2 * s;
            g.fillTriangle(tx, f.y + 2 * s, tx - 1.2 * s, f.y + 14 * s + sway, tx + 1.2 * s, f.y + 14 * s - sway * 0.5);
          }
        } else if (f.kind === 'ray') {
          const flap = 1 + 0.12 * Math.sin(t * 2.2 + f.phase);
          g.fillEllipse(f.x, f.y, 22 * s * flap, 8 * s);
          g.fillTriangle(
            f.x - dir * 8 * s, f.y,
            f.x - dir * 18 * s, f.y - 3 * s,
            f.x - dir * 18 * s, f.y + 3 * s
          );
        } else {
          // simple fish body + tail
          g.fillEllipse(f.x, f.y, 12 * s, 6 * s);
          g.fillTriangle(
            f.x - dir * 6 * s, f.y,
            f.x - dir * 14 * s, f.y - 5 * s,
            f.x - dir * 14 * s, f.y + 5 * s
          );
          g.fillStyle(0xffffff, f.alpha * 0.35);
          g.fillCircle(f.x + dir * 3.5 * s, f.y - 0.8 * s, 1.1 * s);
        }
      }

      const bg = this.bubbleGfx;
      if (!bg) return;
      bg.clear();
      for (const b of this.cukeBubbles) {
        const a = Math.max(0, Math.min(1, b.life / (b.max || 40))) * 0.45;
        bg.fillStyle(0xd8f4ff, a);
        bg.fillCircle(b.x, b.y, b.r);
        bg.fillStyle(0xffffff, a * 0.5);
        bg.fillCircle(b.x - b.r * 0.25, b.y - b.r * 0.25, Math.max(0.5, b.r * 0.35));
      }
    }

    carveCircle(cx, cy, r, spawnDebris = false) {
      const r2 = r * r;
      const x0 = Math.max(0, (cx - r) | 0), x1 = Math.min(W - 1, (cx + r) | 0);
      const y0 = Math.max(0, (cy - r) | 0), y1 = Math.min(H - 1, (cy + r) | 0);
      const removed = [];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const dx = x - cx, dy = y - cy;
        if (dx * dx + dy * dy > r2) continue;
        if (!this.solid(x, y)) continue;
        const m = this.mat[this.idx(x, y)] || 1;
        if (spawnDebris && ((x + y) % 3 === 0)) removed.push({ x, y, m });
        this.setSolid(x, y, 0);
        this.mat[this.idx(x, y)] = 0;
      }
      if (spawnDebris) this.spawnVoxelDebris(cx, cy, removed);
      this.cullFlora();
    }

    spawnVoxelDebris(cx, cy, removed) {
      const max = 48;
      const step = Math.max(1, (removed.length / max) | 0);
      for (let i = 0; i < removed.length; i += step) {
        const cell = removed[i];
        const [cr, cg, cb] = this.matColor(cell.m, cell.x, cell.y, cell.y);
        const ang = Math.atan2(cell.y - cy, cell.x - cx) + (Math.random() - 0.5) * 0.8;
        const spd = 1.2 + Math.random() * 3.5;
        this.debris.push({
          x: cell.x, y: cell.y,
          vx: Math.cos(ang) * spd + this.current * 8,
          vy: Math.sin(ang) * spd - 1.5 - Math.random() * 2,
          rot: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.25,
          size: 2 + (Math.random() * 4) | 0,
          r: cr, g: cg, b: cb,
          life: 50 + (Math.random() * 40) | 0,
          bounce: 1,
        });
      }
    }

    updateDebris(dtScale) {
      for (const d of this.debris) {
        d.vy += GRAVITY * 0.9 * dtScale;
        d.vx += this.current * 0.35 * dtScale;
        d.x += d.vx * dtScale;
        d.y += d.vy * dtScale;
        d.rot += d.vr * dtScale;
        d.life -= dtScale;
        if (d.bounce && d.y > 0 && this.solid(d.x, d.y)) {
          d.y -= 2; d.vy *= -0.35; d.vx *= 0.7; d.bounce = 0;
        }
      }
      this.debris = this.debris.filter(d => d.life > 0 && d.y < H + 20);
    }

    drawVoxel(fx, d) {
      const s = d.size;
      const alpha = Math.max(0, Math.min(1, d.life / 35));
      // pseudo-3D block: top + left + right faces (fake light from top-left)
      const cos = Math.cos(d.rot), sin = Math.sin(d.rot);
      const hx = s * 0.55, hy = s * 0.35;
      const x = d.x, y = d.y;
      const top = Phaser.Display.Color.GetColor(
        Math.min(255, (d.r + 50) | 0), Math.min(255, (d.g + 45) | 0), Math.min(255, (d.b + 35) | 0)
      );
      const left = Phaser.Display.Color.GetColor(d.r, d.g, d.b);
      const right = Phaser.Display.Color.GetColor(
        Math.max(0, (d.r * 0.55) | 0), Math.max(0, (d.g * 0.55) | 0), Math.max(0, (d.b * 0.55) | 0)
      );
      // top face parallelogram
      fx.fillStyle(top, alpha);
      fx.fillTriangle(x, y - hy, x + hx, y, x, y + hy * 0.15);
      fx.fillTriangle(x, y - hy, x, y + hy * 0.15, x - hx, y);
      // left face
      fx.fillStyle(left, alpha);
      fx.fillTriangle(x - hx, y, x, y + hy * 0.15, x - hx * 0.2, y + s);
      fx.fillTriangle(x, y + hy * 0.15, x + 0.2, y + s, x - hx * 0.2, y + s);
      // right face
      fx.fillStyle(right, alpha);
      fx.fillTriangle(x + hx, y, x + hx * 0.2, y + s, x, y + hy * 0.15);
      fx.fillTriangle(x, y + hy * 0.15, x + hx * 0.2, y + s, x + 0.2, y + s);
    }

    clearLight(light) {
      if (!light) return;
      try { this.lights.removeLight(light); } catch (_) {}
    }

    clearProjectile() {
      const p = this.projectile;
      if (!p) return;
      this.clearLight(p.light);
      try { p.point?.destroy(); } catch (_) {}
      try { p.sprite?.destroy(); } catch (_) {}
      this.projectile = null;
    }

    /** Seeded LCG — same seed ⇒ same spawn picks on host + guest. */
    spawnRng(seed) {
      let s = ((seed * 1000) | 0) >>> 0;
      if (!s) s = 0x9e3779b9;
      return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
      };
    }

    /**
     * Worms-style scatter: pick standable surface Xs with min spacing.
     * Not pure uniform — skip steep / deep / edge columns.
     */
    pickSpawnXs(count, seed) {
      const rnd = this.spawnRng(seed + 917);
      const margin = 48;
      const minDist = 78;
      const candidates = [];
      for (let x = margin; x < W - margin; x += 3) {
        const y = this.surfaceY(x);
        if (y < 90 || y > H - 65) continue;
        const slope = Math.abs(this.surfaceY(x - 10) - this.surfaceY(x + 10));
        if (slope > 26) continue;
        // Prefer flatter shelves a bit (Worms-ish, not pure random)
        const score = slope + Math.abs(y - (H * 0.55));
        candidates.push({ x, score });
      }
      // Shuffle, then stable-ish preference for flatter mid-height shelves
      for (let i = candidates.length - 1; i > 0; i--) {
        const j = (rnd() * (i + 1)) | 0;
        const tmp = candidates[i]; candidates[i] = candidates[j]; candidates[j] = tmp;
      }
      candidates.sort((a, b) => a.score - b.score);

      const picked = [];
      const tryAdd = (x, dist) => {
        if (picked.every((px) => Math.abs(px - x) >= dist)) {
          picked.push(x);
          return true;
        }
        return false;
      };
      for (const c of candidates) {
        if (picked.length >= count) break;
        tryAdd(c.x, minDist);
      }
      // Relax spacing if map is cramped
      if (picked.length < count) {
        for (const c of candidates) {
          if (picked.length >= count) break;
          tryAdd(c.x, minDist * 0.65);
        }
      }
      while (picked.length < count) {
        const x = margin + ((rnd() * (W - margin * 2)) | 0);
        if (!tryAdd(x, 40)) picked.push(x);
      }
      return picked;
    }

    /** Light local flatten under a spawn — same materials, just standable. */
    softenSpawnAt(sx) {
      const lo = Math.max(8, (sx - 36) | 0);
      const hi = Math.min(W - 9, (sx + 36) | 0);
      let avg = 0, n = 0;
      for (let x = lo; x <= hi; x++) { avg += this.surfaceY(x); n++; }
      avg = Math.max(120, Math.min(H - 80, (avg / n) | 0));
      for (let x = lo; x <= hi; x++) {
        const t = 1 - Math.abs(x - sx) / 36;
        const target = (Phaser.Math.Linear(this.surfaceY(x), avg, Math.max(0, t) * t * 0.5)) | 0;
        // Raise/lower mask surface toward target without changing mat identity much
        let top = this.surfaceY(x);
        if (target < top) {
          for (let y = target; y < top; y++) {
            this.setSolid(x, y, 1);
            if (!this.mat[this.idx(x, y)]) this.mat[this.idx(x, y)] = 1;
          }
        } else if (target > top) {
          for (let y = top; y < target; y++) {
            this.setSolid(x, y, 0);
            this.mat[this.idx(x, y)] = 0;
          }
        }
      }
    }

    placeCukes() {
      for (const c of this.cukes) {
        try { c.sprite?.destroy(); } catch (_) {}
        try { c.label?.destroy(); } catch (_) {}
        this.clearLight(c.light);
        try { c.point?.destroy(); } catch (_) {}
      }
      this.cukes = [];
      const rosters = this.match?.rosters || {
        0: { teamName: 'Red Reef', names: ['Spike', 'Coral', 'Glow', 'Tide'] },
        1: { teamName: 'Blue Abyss', names: ['Ink', 'Surge', 'Pearl', 'Rift'] },
      };
      const seed = this.terrainSeed || 1;
      const xs = this.pickSpawnXs(8, seed);
      for (const x of xs) this.softenSpawnAt(x);
      this.paintTerrain();

      // Assign 8 scattered Xs to units (mixed teams across the map)
      const rnd = this.spawnRng(seed + 4242);
      const assign = xs.slice();
      for (let i = assign.length - 1; i > 0; i--) {
        const j = (rnd() * (i + 1)) | 0;
        const t = assign[i]; assign[i] = assign[j]; assign[j] = t;
      }
      const teamSpecs = [
        ...[0, 1, 2, 3].map((i) => ({
          team: 0, name: rosters[0].names[i] || `Red${i + 1}`,
          sheet: 'cuke-red', idle: 'red-idle', charge: 'red-charge', glow: 0x7dffd2,
          x: assign[i],
        })),
        ...[0, 1, 2, 3].map((i) => ({
          team: 1, name: rosters[1].names[i] || `Blue${i + 1}`,
          sheet: 'cuke-blue', idle: 'blue-idle', charge: 'blue-charge', glow: 0xfff27a,
          x: assign[4 + i],
        })),
      ];
      // Turn order still R0 B0 R1 B1 … (not left-to-right)
      const order = [];
      for (let i = 0; i < 4; i++) {
        order.push(teamSpecs[i]);
        order.push(teamSpecs[4 + i]);
      }
      for (const s of order) {
        const sy = this.surfaceY(s.x) - BODY_R - 1;
        const sprite = this.add.sprite(s.x, sy, s.sheet, 0).setDepth(10).setScale(CUKE_SCALE);
        sprite.play(s.idle);
        const label = this.add.text(s.x, sy - BODY_R - 11, s.name, {
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontSize: '9px',
          color: s.team === 0 ? '#ffc4c4' : '#c4e4ff',
          stroke: '#0a1820',
          strokeThickness: 3,
          align: 'center',
        }).setOrigin(0.5, 1).setDepth(12);
        const cuke = {
          x: s.x, y: sy, vx: 0, vy: 0, hp: 100, team: s.team, alive: true,
          name: s.name, glow: s.glow, sprite, label, idle: s.idle, charge: s.charge,
          light: null, point: null,
        };
        this.dropCuke(cuke);
        this.syncCuke(cuke);
        this.cukes.push(cuke);
      }
      this.active = 0;
      this.aim = this.cukes[0].team === 0 ? -0.55 : Math.PI + 0.55;
      this.focusCuke(true);
    }

    syncCuke(c) {
      c.sprite.setPosition(c.x, c.y);
      c.sprite.setVisible(c.alive);
      c.sprite.setAlpha(c.alive ? 1 : 0);
      if (c.label) {
        c.label.setPosition(c.x, c.y - BODY_R - 11);
        c.label.setVisible(c.alive);
        const active = c === this.cukes[this.active] && this.phase === 'aim';
        c.label.setColor(c.team === 0 ? (active ? '#ffe0e0' : '#ffc4c4') : (active ? '#e8f6ff' : '#c4e4ff'));
        c.label.setAlpha(active ? 1 : 0.85);
      }
      // Face aim when active, else face toward arena center
      if (c === this.cukes[this.active] && this.phase === 'aim') {
        c.sprite.setFlipX(Math.cos(this.aim) < 0);
      } else {
        c.sprite.setFlipX(c.x > W / 2);
      }
    }

    setCukeAnim(c, which) {
      const key = which === 'charge' ? c.charge : c.idle;
      if (c.sprite.anims.currentAnim?.key !== key) c.sprite.play(key);
    }

    dropCuke(c) {
      c.vy = 0;
      for (let i = 0; i < H; i++) {
        if (this.feetOnGround(c)) break;
        c.y += 1;
        if (c.y > (this.waterY || H - 14)) { c.alive = false; c.hp = 0; break; }
      }
    }
    feetOnGround(c) {
      for (let dx = -4; dx <= 4; dx++) if (this.solid(c.x + dx, c.y + BODY_R + 1)) return true;
      return false;
    }
    collides(c, nx, ny) {
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 6) {
        if (this.solid(nx + Math.cos(a) * (BODY_R - 1), ny + Math.sin(a) * (BODY_R - 1))) return true;
      }
      return false;
    }

    applyGravity(dtScale) {
      let moving = false;
      for (const c of this.cukes) {
        if (!c.alive) continue;
        c.vy += GRAVITY * 0.85 * dtScale;
        c.vx += this.current * 0.15 * dtScale;
        const nx = c.x + c.vx * dtScale;
        const ny = c.y + c.vy * dtScale;
        if (!this.collides(c, nx, c.y)) c.x = nx; else c.vx *= -0.2;
        if (!this.collides(c, c.x, ny)) { c.y = ny; moving = true; }
        else {
          if (c.vy > 8) {
            c.hp -= Math.min(40, ((c.vy - 8) * 4) | 0);
            this.burst(c.x, c.y, c.glow, 8);
            if (c.hp <= 0) { c.alive = false; c.hp = 0; }
          }
          c.vy = 0; c.vx *= 0.55;
        }
        if (c.y > (this.waterY || H - 14)) { c.alive = false; c.hp = 0; this.burst(c.x, c.y, 0x4da3ff, 14); }
        if (Math.abs(c.vx) > 0.05 || Math.abs(c.vy) > 0.05) moving = true;
        this.syncCuke(c);
      }
      return moving;
    }

    burst(x, y, color, n) {
      for (let i = 0; i < n; i++) {
        this.particles.push({
          x, y,
          vx: (Math.random() - 0.5) * 5,
          vy: (Math.random() - 0.5) * 5 - 1.5,
          life: 28 + Math.random() * 20,
          color,
        });
      }
    }

    newCurrent() {
      this.current = (Math.random() * 2 - 1) * 0.09;
      const dir = this.current > 0.01 ? '→' : this.current < -0.01 ? '←' : '·';
      ui.windLabel.textContent = `${dir} ${Math.abs(this.current * 100).toFixed(0)}`;
    }

    setTurnUI() {
      const c = this.cukes[this.active];
      if (!c || !c.alive) return;
      const teamName = this.match?.rosters?.[c.team]?.teamName || (c.team === 0 ? 'Red' : 'Blue');
      ui.turnPill.className = 'pill ' + (c.team === 0 ? 'team-red' : 'team-blue');
      ui.turnPill.innerHTML = `Turn: <strong>${c.name}</strong> <span style="opacity:.7">(${teamName})</span> · ${Math.ceil(this.turnLeft)}s`;
    }

    ownsActiveInput() {
      const c = this.cukes[this.active];
      if (!c) return false;
      if (!window.GameyNet || GameyNet.isLocal()) return true;
      return GameyNet.canControlTeam(c.team);
    }

    clampCam() {
      const cam = this.cameras.main;
      this.camZoomFloat = Phaser.Math.Clamp(this.camZoomFloat ?? cam.zoom, ZOOM_MIN, ZOOM_MAX);
      const z = snapZoom(this.camZoomFloat);
      cam.setZoom(z);
      const halfW = (W / 2) / z;
      const halfH = (H / 2) / z;
      const mx = Phaser.Math.Clamp(cam.midPoint.x, halfW, W - halfW);
      const my = Phaser.Math.Clamp(cam.midPoint.y, halfH, H - halfH);
      cam.centerOn(mx, my);
      ui.zoomLabel.textContent = Number.isInteger(z) ? `×${z}` : `×${z}`;
    }

    focusCuke(hard = false) {
      const c = this.cukes[this.active];
      this.camFx.mode = 'play';
      if (!c || !c.alive) {
        this.camFx.x = W / 2; this.camFx.y = H / 2;
        if (hard) { this.camFx.zoom = ZOOM_PLAY; this.camZoomFloat = ZOOM_PLAY; }
        this.cameras.main.centerOn(this.camFx.x, this.camFx.y);
        this.clampCam();
        return;
      }
      this.camFx.x = c.x; this.camFx.y = c.y;
      this.camFx.zoom = hard ? ZOOM_PLAY : (this.camFx.zoom || ZOOM_PLAY);
      if (hard) this.camZoomFloat = ZOOM_PLAY;
      this.cameras.main.centerOn(c.x, c.y);
      this.clampCam();
    }

    setZoomAt(newZoom, worldX, worldY) {
      this.camFx.mode = 'play';
      this.camFx.zoom = snapZoom(newZoom);
      this.camZoomFloat = this.camFx.zoom;
      this.camFx.x = worldX; this.camFx.y = worldY;
      this.cameras.main.setZoom(this.camZoomFloat);
      this.cameras.main.centerOn(worldX, worldY);
      this.clampCam();
    }

    /** Neo Geo stepped zoom + cinematic follow (wide on shot, punch-in on boom). */
    updateCam(dt) {
      const fx = this.camFx;
      const cam = this.cameras.main;
      if (fx.mode === 'overview') {
        fx.x = W / 2; fx.y = H / 2; fx.zoom = 1; fx.follow = 0.16;
      } else if (fx.mode === 'flight' && this.projectile) {
        fx.x = this.projectile.x;
        fx.y = this.projectile.y;
        fx.zoom = ZOOM_FLIGHT;
        fx.follow = 0.14;
      } else if (fx.mode === 'impact') {
        fx.follow = 0.28;
        fx.zoom = ZOOM_IMPACT;
      } else if (fx.mode === 'stick' && this.projectile) {
        fx.x = this.projectile.x;
        fx.y = this.projectile.y;
        fx.zoom = 1.75;
        fx.follow = 0.16;
      }

      if (fx.mode !== 'play') {
        const lx = Phaser.Math.Linear(cam.midPoint.x, fx.x, fx.follow);
        const ly = Phaser.Math.Linear(cam.midPoint.y, fx.y, fx.follow);
        cam.centerOn(lx, ly);
        // Ease float zoom, display as discrete Neo Geo steps
        const ease = 1 - Math.pow(0.0008, dt);
        this.camZoomFloat = Phaser.Math.Linear(this.camZoomFloat, fx.zoom, Math.min(1, ease * 1.8));
        this.clampCam();
      }
    }

    nextTurn() {
      const redAlive = this.cukes.some(c => c.alive && c.team === 0);
      const blueAlive = this.cukes.some(c => c.alive && c.team === 1);
      if (!redAlive || !blueAlive) {
        this.phase = 'over';
        const winTeam = redAlive ? 0 : blueAlive ? 1 : -1;
        const tname = winTeam >= 0
          ? (this.match?.rosters?.[winTeam]?.teamName || (winTeam === 0 ? 'Red' : 'Blue'))
          : null;
        ui.banner.style.display = 'grid';
        ui.banner.textContent = tname ? `${tname} wins!` : 'Draw';
        ui.banner.style.color = winTeam === 0 ? 'var(--red)' : winTeam === 1 ? 'var(--blue)' : '#fff';
        this.netSnap(true);
        return;
      }
      let i = this.active;
      for (let n = 0; n < this.cukes.length; n++) {
        i = (i + 1) % this.cukes.length;
        if (this.cukes[i].alive) { this.active = i; break; }
      }
      this.aim = this.cukes[this.active].team === 0 ? -0.55 : Math.PI + 0.55;
      this.turnLeft = TURN_TIME;
      this.newCurrent();
      this.phase = 'aim';
      this.charging = false;
      this.localCharge = false;
      this.power = 0;
      ui.powerBar.style.display = 'none';
      this.beginTurnReveal();
      this.setTurnUI();
      this.netSnap(true);
    }

    beginTurnReveal() {
      // Pull out to whole stage, then ease in on the active cuke
      this.turnReveal = 0.95;
      this.camFx.mode = 'overview';
      this.camFx.x = W / 2;
      this.camFx.y = H / 2;
      this.camFx.zoom = 1;
      this.camFx.follow = 0.18;
      this.camZoomFloat = Math.min(this.camZoomFloat || ZOOM_PLAY, 1.25);
      this.cameras.main.centerOn(W / 2, H / 2);
      this.clampCam();
    }

    startCharge() {
      if (this.phase !== 'aim' || !this.cukes[this.active]?.alive) return;
      if ((this.turnReveal || 0) > 0) return;
      if (!this.ownsActiveInput()) {
        if (window.GameyNet?.isGuest()) {
          this.localCharge = true;
          this.localPower = 0;
          GameyNet.sendInput({ kind: 'chargeStart' });
          this.setCukeAnim(this.cukes[this.active], 'charge');
          ui.firePad.classList.add('held');
        }
        return;
      }
      if (!this.charging) { this.charging = true; this.power = 0; }
      this.setCukeAnim(this.cukes[this.active], 'charge');
      ui.firePad.classList.add('held');
    }
    endCharge() {
      ui.firePad.classList.remove('held');
      if (!this.ownsActiveInput()) {
        if (window.GameyNet?.isGuest() && this.localCharge) {
          GameyNet.sendInput({ kind: 'chargeEnd', power: Math.max(2.5, this.localPower || 0) });
        }
        this.localCharge = false;
        this.localPower = 0;
        this.charging = false;
        ui.powerBar.style.display = 'none';
        return;
      }
      if (this.charging) this.fire();
    }

    fire() {
      if (this.phase !== 'aim' || !this.cukes[this.active]?.alive) {
        this.charging = false; this.power = 0; ui.powerBar.style.display = 'none'; return;
      }
      const c = this.cukes[this.active];
      const w = this.weapon();
      const pwr = Math.max(2.5, this.power);
      this.clearProjectile();
      this.setCukeAnim(c, 'idle');
      const px = c.x + Math.cos(this.aim) * (BODY_R + 8);
      const py = c.y + Math.sin(this.aim) * (BODY_R + 8);
      const spr = this.add.sprite(px, py, w.sheet, 0).setDepth(16).setScale(w.scale);
      spr.play(w.anim);
      spr.setRotation(this.aim);
      this.projectile = {
        x: px,
        y: py,
        vx: Math.cos(this.aim) * pwr,
        vy: Math.sin(this.aim) * pwr,
        trail: [],
        life: 0,
        stuck: false,
        fuse: w.fuse,
        weaponId: w.id,
        radius: w.radius,
        damage: w.damage,
        gravityMul: w.gravity,
        sticky: w.sticky,
        trailColor: w.trail,
        light: null,
        point: null,
        sprite: spr,
      };
      this.power = 0; this.charging = false; ui.powerBar.style.display = 'none';
      this.phase = 'flight';
      this.camFx.mode = 'flight';
      this.camFx.x = px; this.camFx.y = py;
      this.camFx.zoom = ZOOM_FLIGHT;
      this.camFx.follow = 0.2;
      this.netSnap(true);
    }

    explode(x, y, radius = 28, damage = 45) {
      this.clearProjectile();
      this.carveCircle(x, y, radius, true);
      this.paintTerrain();
      this.burst(x, y, 0xfff0a8, 22);
      this.burst(x, y, 0x7dffd2, 14);
      for (const c of this.cukes) {
        if (!c.alive) continue;
        const dx = c.x - x, dy = c.y - y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < radius + BODY_R) {
          const falloff = 1 - dist / (radius + BODY_R);
          c.hp -= (damage * falloff) | 0;
          c.vx += (dx / (dist || 1)) * falloff * 8;
          c.vy += (dy / (dist || 1)) * falloff * 8 - 3;
          if (c.hp <= 0) { c.alive = false; c.hp = 0; }
          this.syncCuke(c);
        }
      }
      this.phase = 'settle';
      this.settleTimer = 0.85;
      this.camFx.mode = 'impact';
      this.camFx.x = x; this.camFx.y = y;
      this.camFx.zoom = ZOOM_IMPACT;
      this.camFx.follow = 0.45;
      this.cameras.main.centerOn(x, y);
      this.clampCam();
      if (window.GameyNet?.isHost()) {
        GameyNet.sendCarve(x, y, radius);
        this.netSnap(true);
      }
    }

    stickProjectile(p) {
      p.stuck = true;
      p.vx = 0;
      p.vy = 0;
      if (p.sprite) p.sprite.setTint(0xffffff);
      if (p.fuse <= 0) p.fuse = 40;
      this.camFx.mode = 'stick';
      this.camFx.x = p.x; this.camFx.y = p.y;
      this.camFx.zoom = 1.75;
    }

    updateProjectile(dtScale) {
      const p = this.projectile;
      if (!p) return;
      p.life += dtScale;

      if (p.stuck) {
        p.fuse -= dtScale;
        if (p.sprite) {
          p.sprite.setPosition(p.x, p.y);
          p.sprite.setAlpha(0.55 + 0.45 * Math.abs(Math.sin(p.life * 0.35)));
        }
        if (p.fuse <= 0) this.explode(p.x, p.y, p.radius, p.damage);
        return;
      }

      p.vy += GRAVITY * p.gravityMul * dtScale;
      p.vx += this.current * dtScale;
      // Depth charge sinks harder once past apex / mid-air
      if (p.weaponId === 'depth' && p.vy > 0) p.vy += GRAVITY * 0.35 * dtScale;

      for (let s = 0; s < 4; s++) {
        p.x += p.vx * dtScale / 4;
        p.y += p.vy * dtScale / 4;
        p.trail.push({ x: p.x, y: p.y });
        if (p.trail.length > 40) p.trail.shift();
        if (p.sprite) {
          p.sprite.setPosition(p.x, p.y);
          if (p.weaponId === 'torpedo') p.sprite.setRotation(Math.atan2(p.vy, p.vx));
          else p.sprite.rotation += 0.15 * dtScale;
        }
        if (p.life > 260) { this.explode(p.x, p.y, Math.max(18, p.radius - 8), Math.max(20, p.damage - 15)); return; }
        if (p.x < -20 || p.x >= W + 20 || p.y >= H || p.y < -80) {
          this.explode(Phaser.Math.Clamp(p.x, 0, W - 1), Phaser.Math.Clamp(p.y, 0, H - 1), p.radius - 6, p.damage - 10);
          return;
        }

        const hitTerrain = p.y > 0 && this.solid(p.x, p.y);
        let hitCuke = null;
        for (const c of this.cukes) {
          if (!c.alive || c === this.cukes[this.active]) continue;
          const dx = c.x - p.x, dy = c.y - p.y;
          if (dx * dx + dy * dy < (BODY_R + 2) ** 2) { hitCuke = c; break; }
        }

        if (hitTerrain || hitCuke) {
          if (p.sticky) {
            if (hitCuke) { p.x = hitCuke.x; p.y = hitCuke.y; }
            this.stickProjectile(p);
            return;
          }
          const dmg = hitCuke ? p.damage + 5 : p.damage;
          this.explode(p.x, p.y, p.radius, dmg);
          return;
        }
      }
    }

    aimAtWorld(wx, wy) {
      if (this.phase !== 'aim' || !this.cukes[this.active]?.alive) return;
      if (!this.ownsActiveInput()) {
        if (window.GameyNet?.isGuest()) GameyNet.sendInput({ kind: 'aimWorld', wx, wy });
        return;
      }
      const c = this.cukes[this.active];
      this.aim = Math.atan2(wy - c.y, wx - c.x);
    }

    nudge(dir) {
      if (this.phase !== 'aim' || !this.cukes[this.active]?.alive) return;
      if (!this.ownsActiveInput()) {
        if (window.GameyNet?.isGuest()) GameyNet.sendInput({ kind: 'nudge', dir });
        return;
      }
      const c = this.cukes[this.active];
      const nx = c.x + dir * 6;
      if (!this.collides(c, nx, c.y)) {
        c.x = nx; this.syncCuke(c);
        this.camFx.x = c.x; this.camFx.y = c.y;
        this.cameras.main.centerOn(c.x, c.y); this.clampCam();
      }
    }

    resetMatch(seed) {
      ui.banner.style.display = 'none';
      this.generateTerrain(seed ?? (Math.random() * 1e9));
      this.placeCukes();
      this.seedSeaLife();
      this.newCurrent();
      this.phase = 'aim';
      this.clearProjectile();
      this.particles = [];
      this.debris = [];
      this.cukeBubbles = [];
      this.power = 0;
      this.charging = false;
      ui.firePad.classList.remove('held');
      this.turnLeft = TURN_TIME;
      this.setTurnUI();
      this.netSnap(true);
    }

    startMatch(cfg) {
      this.match = cfg;
      this.resetMatch(cfg.seed);
      this.beginTurnReveal();
    }

    netSnap(force = false) {
      if (!window.GameyNet?.isHost()) return;
      this._snapAcc = (this._snapAcc || 0) + 1;
      if (!force && this._snapAcc < 5) return;
      this._snapAcc = 0;
      const p = this.projectile;
      GameyNet.sendSnap({
        phase: this.phase,
        active: this.active,
        aim: this.aim,
        power: this.power,
        current: this.current,
        weaponIndex: this.weaponIndex,
        turnLeft: this.turnLeft,
        cukes: this.cukes.map(c => ({
          x: c.x, y: c.y, vx: c.vx, vy: c.vy, hp: c.hp, alive: c.alive, team: c.team, name: c.name,
        })),
        projectile: p ? {
          x: p.x, y: p.y, vx: p.vx, vy: p.vy, weaponId: p.weaponId, stuck: p.stuck,
          fuse: p.fuse, life: p.life, radius: p.radius, damage: p.damage,
        } : null,
      });
    }

    applyRemoteInput(msg) {
      if (!window.GameyNet?.isHost()) return;
      const c = this.cukes[this.active];
      if (!c || this.phase !== 'aim') return;
      if (c.team !== 1) return; // guest is always team 1
      switch (msg.kind) {
        case 'aimWorld':
          this.aim = Math.atan2(msg.wy - c.y, msg.wx - c.x);
          break;
        case 'chargeStart':
          if (!this.charging) { this.charging = true; this.power = 0; }
          this.setCukeAnim(c, 'charge');
          break;
        case 'chargeEnd':
          // Guest sends charged power — host must accept even if chargeStart was missed
          if (typeof msg.power === 'number') this.power = msg.power;
          this.charging = true;
          this.fire();
          break;
        case 'nudge':
          {
            const nx = c.x + (msg.dir | 0) * 6;
            if (!this.collides(c, nx, c.y)) { c.x = nx; this.syncCuke(c); }
          }
          break;
        case 'weapon':
          this.weaponIndex = ((msg.index | 0) % WEAPONS.length + WEAPONS.length) % WEAPONS.length;
          this.refreshWeaponUI();
          break;
        case 'aimDelta':
          this.aim += msg.d || 0;
          break;
        default: break;
      }
    }

    applyRemoteCarve(msg) {
      if (window.GameyNet?.isHost()) return;
      this.carveCircle(msg.x, msg.y, msg.r, true);
      this.paintTerrain();
    }

    applyRemoteSnap(msg) {
      if (window.GameyNet?.isHost()) return;
      if (!this.match) return;
      try {
        const prevActive = this.active;
        const prevPhase = this.phase;
        this.phase = msg.phase;
        this.active = msg.active;
        this.aim = msg.aim;
        this.power = msg.power;
        this.current = msg.current;
        if (msg.weaponIndex != null) this.weaponIndex = msg.weaponIndex;
        if (msg.turnLeft != null) this.turnLeft = msg.turnLeft;
        this.refreshWeaponUI();
        this.setTurnUI();
        try { this.setWindUI(); } catch (_) {}
        if (msg.cukes) {
          for (let i = 0; i < this.cukes.length && i < msg.cukes.length; i++) {
            const c = this.cukes[i], s = msg.cukes[i];
            c.x = s.x; c.y = s.y; c.vx = s.vx; c.vy = s.vy; c.hp = s.hp; c.alive = s.alive;
            this.syncCuke(c);
          }
        }
        if (msg.projectile) {
          const s = msg.projectile;
          if (!this.projectile) {
            const w = WEAPONS.find(w => w.id === s.weaponId) || WEAPONS[0];
            const spr = this.add.sprite(s.x, s.y, w.sheet, 0).setDepth(16).setScale(w.scale);
            try { spr.play(w.anim); } catch (_) {}
            this.projectile = {
              x: s.x, y: s.y, vx: s.vx, vy: s.vy, trail: [], life: s.life || 0,
              stuck: !!s.stuck, fuse: s.fuse || 0, weaponId: w.id, radius: s.radius || w.radius,
              damage: s.damage || w.damage, gravityMul: w.gravity, sticky: w.sticky,
              trailColor: w.trail, light: null, point: null, sprite: spr,
            };
          } else {
            Object.assign(this.projectile, {
              x: s.x, y: s.y, vx: s.vx, vy: s.vy, stuck: s.stuck, fuse: s.fuse, life: s.life,
            });
            if (!this.projectile.trail) this.projectile.trail = [];
            this.projectile.sprite?.setPosition(s.x, s.y);
          }
          this.camFx.mode = this.projectile.stuck ? 'stick' : 'flight';
          this.camFx.x = s.x; this.camFx.y = s.y;
        } else if (this.projectile) {
          this.clearProjectile();
        }
        if (msg.phase === 'settle') {
          this.camFx.mode = 'impact';
        } else if (msg.phase === 'aim' && (prevActive !== msg.active || prevPhase !== 'aim')) {
          this.beginTurnReveal();
        }
        if (msg.phase === 'over') {
          const redAlive = this.cukes.some(c => c.alive && c.team === 0);
          const blueAlive = this.cukes.some(c => c.alive && c.team === 1);
          if (!redAlive || !blueAlive) {
            const winTeam = redAlive ? 0 : blueAlive ? 1 : -1;
            const tname = winTeam >= 0 ? (this.match?.rosters?.[winTeam]?.teamName || '') : null;
            ui.banner.style.display = 'grid';
            ui.banner.textContent = tname ? `${tname} wins!` : 'Draw';
          }
        }
      } catch (e) {
        console.error('applyRemoteSnap', e);
        window.__bootErr = String(e && e.stack || e);
      }
    }

    update(_t, dtMs) {
      const dt = Math.min(0.05, dtMs / 1000);
      const dtScale = dt * 60;
      this.t += dt;

      if (this.phase === 'lobby' || !this.match) {
        this.drawWater();
        return;
      }

      if (window.GameyNet?.isGuest()) {
        try {
          if (this.phase === 'aim' && this.ownsActiveInput() && (this.turnReveal || 0) <= 0) {
            let d = 0;
            if (keys['a'] || keys['arrowleft'] || aimHold.left) d -= AIM_SPEED * dtScale;
            if (keys['d'] || keys['arrowright'] || aimHold.right) d += AIM_SPEED * dtScale;
            if (keys['w'] || keys['arrowup'] || aimHold.up) d -= AIM_SPEED * dtScale;
            if (keys['s'] || keys['arrowdown'] || aimHold.down) d += AIM_SPEED * dtScale;
            if (d) {
              this.aim += d;
              GameyNet.sendInput({ kind: 'aimDelta', d });
            }
            if (this.localCharge) {
              this.localPower = Math.min(MAX_POWER, (this.localPower || 0) + 0.18 * dtScale);
              ui.powerBar.style.display = 'block';
              ui.powerFill.style.width = `${(this.localPower / MAX_POWER) * 100}%`;
              this.setCukeAnim(this.cukes[this.active], 'charge');
            }
          }
          if ((this.turnReveal || 0) > 0) {
            this.turnReveal -= dt;
            this.camFx.mode = 'overview';
            this.camFx.x = W / 2; this.camFx.y = H / 2;
            this.camFx.zoom = 1; this.camFx.follow = 0.2;
            if (this.turnReveal <= 0) this.focusCuke(true);
          }
          this.updateSeaLife(dtScale);
          this.drawWater();
          this.drawSeaLife();
          this.drawFlora();
          this.drawOverlay();
          this.updateCam(dt);
        } catch (e) {
          console.error('guest tick', e);
          window.__bootErr = String(e && e.stack || e);
        }
        return;
      }

      if (this.phase === 'aim') {
        if ((this.turnReveal || 0) > 0) {
          this.turnReveal -= dt;
          this.camFx.mode = 'overview';
          this.camFx.x = W / 2; this.camFx.y = H / 2;
          this.camFx.zoom = 1; this.camFx.follow = 0.18;
          if (this.turnReveal <= 0) this.focusCuke(true);
        } else if (this.ownsActiveInput()) {
          if (keys['a'] || keys['arrowleft'] || aimHold.left) this.aim -= AIM_SPEED * dtScale;
          if (keys['d'] || keys['arrowright'] || aimHold.right) this.aim += AIM_SPEED * dtScale;
          if (keys['w'] || keys['arrowup'] || aimHold.up) this.aim -= AIM_SPEED * dtScale;
          if (keys['s'] || keys['arrowdown'] || aimHold.down) this.aim += AIM_SPEED * dtScale;
        }
        // Host must build power for remote guest charges too (ownsActiveInput is false then)
        if (this.charging && (this.turnReveal || 0) <= 0) {
          this.power = Math.min(MAX_POWER, this.power + 0.18 * dtScale);
          ui.powerBar.style.display = 'block';
          ui.powerFill.style.width = `${(this.power / MAX_POWER) * 100}%`;
          this.setCukeAnim(this.cukes[this.active], 'charge');
        } else if (this.cukes[this.active]?.alive) {
          this.setCukeAnim(this.cukes[this.active], 'idle');
        }
        this.turnLeft -= dt;
        this.setTurnUI();
        if (this.turnLeft <= 0) this.nextTurn();
        this.applyGravity(dtScale * 0.45);
      } else if (this.phase === 'flight') {
        this.updateProjectile(dtScale);
      } else if (this.phase === 'settle') {
        const moving = this.applyGravity(dtScale);
        this.settleTimer -= dt;
        if (!moving && this.settleTimer <= 0) this.nextTurn();
      }

      for (const p of this.particles) {
        p.x += p.vx; p.y += p.vy; p.vy += 0.12; p.life -= 1;
      }
      this.particles = this.particles.filter(p => p.life > 0);
      this.updateDebris(dtScale);

      // bubble drift follows current
      if (this.bubbleEmitter && this.bubbleEmitter.particleEmitters) {
        /* phaser 4 emitter speedX bias via frequency already; set particle x accel approx */
      }
      if (this.bubbleEmitter) {
        try { this.bubbleEmitter.speedX = { min: -10 + this.current * 120, max: 10 + this.current * 120 }; } catch (_) {}
      }

      for (const c of this.cukes) if (c.alive) this.syncCuke(c);
      this.updateCam(dt);
      this.updateSeaLife(dtScale);
      this.drawWater();
      this.drawSeaLife();
      this.drawFlora();
      this.drawOverlay();
      this.netSnap(false);
    }

    drawFlora() {
      const g = this.floraGfx;
      g.clear();
      const cur = this.current;
      const curAmp = 14 + Math.abs(cur) * 160;
      for (const f of this.flora) {
        if (f.kind === 'weed') {
          for (let b = 0; b < f.blades; b++) {
            const baseX = f.x + (b - (f.blades - 1) / 2) * (f.thick + 1);
            let x = baseX;
            let y = f.y;
            const segs = 5;
            const bladePhase = f.phase + b * 0.9;
            const col = Phaser.Display.Color.GetColor(
              (18 * f.shade) | 0, (95 + 70 * f.shade) | 0, (55 + 35 * f.shade) | 0
            );
            const colHi = Phaser.Display.Color.GetColor(
              (40 * f.shade) | 0, (150 + 60 * f.shade) | 0, (90 + 40 * f.shade) | 0
            );
            // ribbon: two parallel strokes = thicker frond, not a hairline
            for (const [w, c, a] of [[f.thick, col, 0.88], [Math.max(1.5, f.thick * 0.35), colHi, 0.7]]) {
              g.lineStyle(w, c, a);
              g.beginPath();
              g.moveTo(baseX, f.y);
              for (let s = 1; s <= segs; s++) {
                const t = s / segs;
                const sway = cur * curAmp * t * t
                  + Math.sin(this.t * (1.4 + Math.abs(cur) * 3.2) + bladePhase) * (3 + Math.abs(cur) * 20) * t;
                x = baseX + sway;
                y = f.y - f.h * t;
                g.lineTo(x, y);
              }
              g.strokePath();
            }
            g.fillStyle(0x9aefc8, 0.3 + Math.abs(cur) * 0.35);
            g.fillCircle(x, y, Math.max(2, f.thick * 0.45));
          }
        } else if (f.kind === 'anemone') {
          const cols = f.hue ? [0xff7ab0, 0xffd0e8] : [0xffb070, 0xffe0a8];
          for (let k = 0; k < 7; k++) {
            const ang = -Math.PI / 2 + (k - 3) * 0.22;
            const sway = cur * 28 + Math.sin(this.t * 2.2 + f.phase + k) * (3 + Math.abs(cur) * 14);
            const len = f.h + (k % 2) * 3;
            const tx = f.x + Math.cos(ang) * len * 0.35 + sway * 0.15;
            const ty = f.y + Math.sin(ang) * len - 2;
            g.lineStyle(2.4, cols[0], 0.9);
            g.beginPath(); g.moveTo(f.x, f.y - 1); g.lineTo(tx, ty); g.strokePath();
            g.fillStyle(cols[1], 0.85);
            g.fillCircle(tx, ty, 2.1);
          }
          g.fillStyle(0x5a3040, 0.9);
          g.fillCircle(f.x, f.y, 3.5);
        } else if (f.kind === 'shell') {
          g.fillStyle(0xf0e0c0, 0.9);
          g.fillEllipse(f.x, f.y - 1, f.size * 1.6, f.size * 0.9);
          g.lineStyle(1.2, 0xc4a882, 0.95);
          g.strokeEllipse(f.x, f.y - 1, f.size * 1.6, f.size * 0.9);
          g.lineStyle(1, 0xd4b48a, 0.7);
          g.beginPath();
          g.arc(f.x, f.y - 1, f.size * 0.45, Math.PI * 0.15, Math.PI * 0.85, false);
          g.strokePath();
        } else if (f.kind === 'fan') {
          const cols = f.hue ? [0xff6a9e, 0xffb8d4] : [0x5ad0c8, 0xb0fff0];
          const sway = cur * 18 + Math.sin(this.t * 1.6 + f.phase) * (2 + Math.abs(cur) * 10);
          g.lineStyle(1.6, cols[0], 0.75);
          for (let k = -4; k <= 4; k++) {
            const t = k / 4;
            const tx = f.x + t * f.wide + sway * (0.3 + Math.abs(t) * 0.4);
            const ty = f.y - f.h * (0.55 + (1 - Math.abs(t)) * 0.45);
            g.beginPath(); g.moveTo(f.x, f.y); g.lineTo(tx, ty); g.strokePath();
            g.fillStyle(cols[1], 0.55);
            g.fillCircle(tx, ty, 1.6);
          }
          g.fillStyle(0x4a3060, 0.85);
          g.fillCircle(f.x, f.y, 2.4);
        }
      }
      // Wreck outline accents (hull is wood in the mask)
      const w = this._wreckProps;
      if (w) {
        const bowX = w.x + w.facing * w.len;
        const sternX = w.x - w.facing * w.len;
        g.lineStyle(2, 0x3a2210, 0.85);
        // Deck line
        g.beginPath();
        g.moveTo(sternX, w.deckY);
        g.lineTo(bowX, w.deckY - 4);
        g.strokePath();
        // Keel curve hint (polyline — Phaser Graphics has no quadraticCurveTo)
        g.lineStyle(2.2, 0x2a1808, 0.75);
        g.beginPath();
        g.moveTo(sternX + w.facing * 6, w.deckY + w.keelDepth - 2);
        g.lineTo(w.x, w.deckY + w.keelDepth + 4);
        g.lineTo(bowX - w.facing * 4, w.deckY + 6);
        g.strokePath();
        // Mast line
        g.lineStyle(3, 0x4a2a14, 0.9);
        g.beginPath();
        g.moveTo(w.x - w.facing * 6, w.deckY - 2);
        g.lineTo(w.x - w.facing * 6 + w.lean * w.mastH, w.deckY - 2 - w.mastH);
        g.strokePath();
      }
    }

    drawOverlay() {
      const g = this.aimGfx;
      g.clear();
      // HP bars (names are Phaser Text labels above each cuke)
      for (const c of this.cukes) {
        if (!c.alive) continue;
        g.fillStyle(0x000000, 0.45);
        g.fillRect(c.x - 7, c.y - BODY_R - 8, 14, 2);
        const col = c.hp > 40 ? 0x3dd68c : c.hp > 20 ? 0xf0c14b : 0xff5a5f;
        g.fillStyle(col, 1);
        g.fillRect(c.x - 7, c.y - BODY_R - 8, 14 * (c.hp / 100), 2);
      }

      if (this.phase === 'aim' && this.cukes[this.active]?.alive) {
        const c = this.cukes[this.active];
        const len = 42 + this.power * 3;
        g.lineStyle(2, 0xffffff, 0.9);
        g.beginPath();
        g.moveTo(c.x, c.y);
        g.lineTo(c.x + Math.cos(this.aim) * len, c.y + Math.sin(this.aim) * len);
        g.strokePath();
        for (let i = 1; i <= 5; i++) {
          const t = i / 5;
          g.fillStyle(0xf0c14b, 0.3 + t * 0.5);
          g.fillCircle(
            c.x + Math.cos(this.aim) * (18 + t * 50),
            c.y + Math.sin(this.aim) * (18 + t * 50),
            2
          );
        }
      }

      const fx = this.fxGfx;
      fx.clear();
      if (this.projectile) {
        fx.lineStyle(2, this.projectile.trailColor || 0xa8e4ff, 0.55);
        fx.beginPath();
        (this.projectile.trail || []).forEach((t, i) => i ? fx.lineTo(t.x, t.y) : fx.moveTo(t.x, t.y));
        fx.strokePath();
        if (!this.projectile.sprite) {
          fx.fillStyle(0xffffff, 1);
          fx.fillCircle(this.projectile.x, this.projectile.y, 5);
          fx.fillStyle(0xffc14a, 1);
          fx.fillCircle(this.projectile.x, this.projectile.y, 3);
        }
      }
      for (const p of this.particles) {
        fx.fillStyle(p.color, Math.max(0, p.life / 40));
        fx.fillRect(p.x, p.y, 3, 3);
      }
      for (const d of this.debris) this.drawVoxel(fx, d);

      // current widget (screen space via scroll factor 0)
      const hud = this.hudGfx;
      hud.clear();
      hud.setScrollFactor(0);
      hud.fillStyle(0x000000, 0.35);
      hud.fillRect(W / 2 - 50, 8, 100, 22);
      hud.lineStyle(3, 0x7dffd2, 1);
      hud.beginPath();
      hud.moveTo(W / 2 - this.current * 400, 20);
      hud.lineTo(W / 2 + this.current * 400, 20);
      hud.strokePath();
    }
  }

  const config = {
    type: Phaser.CANVAS, // Canvas: crisp pixels + reliable frame dumps for QA
    width: W,
    height: H,
    parent: 'game',
    backgroundColor: '#1a4a66',
    pixelArt: true,
    roundPixels: true,
    banner: false,
    render: {
      antialias: false,
      pixelArt: true,
      preserveDrawingBuffer: true,
    },
    scale: {
      mode: Phaser.Scale.FIT,
      autoCenter: Phaser.Scale.CENTER_BOTH,
      width: W,
      height: H,
    },
    scene: MainScene,
  };

  const game = new Phaser.Game(config);

  // --- DOM controls bridge ---
  function withScene(fn) {
    if (sceneRef) fn(sceneRef);
  }

  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    keys[k] = true;
    if (e.code === 'Space') { e.preventDefault(); keys[' '] = true; withScene(s => s.startCharge()); }
    if (e.code === 'KeyQ' || e.code === 'Tab') { e.preventDefault(); withScene(s => s.cycleWeapon(1)); }
    if (e.code === 'Digit1') withScene(s => s.setWeapon(0));
    if (e.code === 'Digit2') withScene(s => s.setWeapon(1));
    if (e.code === 'Digit3') withScene(s => s.setWeapon(2));
    if (k === 'r') withScene(s => s.resetMatch());
    if (k === '=' || k === '+') withScene(s => {
      s.camFx.mode = 'play';
      s.camFx.zoom = stepZoom(s.camZoomFloat, 1);
      s.camZoomFloat = s.camFx.zoom;
      s.clampCam();
    });
    if (k === '-' || k === '_') withScene(s => {
      s.camFx.mode = 'play';
      s.camFx.zoom = stepZoom(s.camZoomFloat, -1);
      s.camZoomFloat = s.camFx.zoom;
      s.clampCam();
    });
    if (k === '0') withScene(s => s.focusCuke(true));
  });
  window.addEventListener('keyup', (e) => {
    const k = e.key.toLowerCase();
    keys[k] = false;
    if (e.code === 'Space') { keys[' '] = false; withScene(s => s.endCharge()); }
  });

  const canvasHost = document.getElementById('game');

  function pointerList() { return [...pointers.values()]; }

  canvasHost.addEventListener('pointerdown', (e) => {
    if (e.target.closest('#stageHud')) return;
    if (!sceneRef) return;
    e.preventDefault();
    try { canvasHost.setPointerCapture(e.pointerId); } catch (_) {}
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      // Tap = aim later; drag = pan. Don't aim until we know it wasn't a drag.
      aimingPointer = e.pointerId;
      panDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, panned: false };
      pinchStart = null;
    } else if (pointers.size === 2) {
      aimingPointer = null;
      panDrag = null;
      const [a, b] = pointerList();
      pinchStart = {
        dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        zoom: sceneRef.cameras.main.zoom,
        midWorld: (() => {
          const rect = sceneRef.game.canvas.getBoundingClientRect();
          const mx = ((a.x + b.x) / 2 - rect.left) * (W / rect.width);
          const my = ((a.y + b.y) / 2 - rect.top) * (H / rect.height);
          return sceneRef.cameras.main.getWorldPoint(mx, my);
        })(),
      };
    }
  });

  canvasHost.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId) || !sceneRef) return;
    e.preventDefault();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const rect = sceneRef.game.canvas.getBoundingClientRect();
    const cam = sceneRef.cameras.main;
    if (pointers.size === 2 && pinchStart) {
      const [a, b] = pointerList();
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const newZoom = snapZoom(pinchStart.zoom * (dist / pinchStart.dist));
      sceneRef.camFx.mode = 'play';
      sceneRef.camFx.zoom = newZoom;
      sceneRef.camZoomFloat = newZoom;
      cam.setZoom(newZoom);
      const midX = (a.x + b.x) / 2, midY = (a.y + b.y) / 2;
      const gx = (midX - rect.left) * (W / rect.width);
      const gy = (midY - rect.top) * (H / rect.height);
      const wp = cam.getWorldPoint(gx, gy);
      cam.scrollX += pinchStart.midWorld.x - wp.x;
      cam.scrollY += pinchStart.midWorld.y - wp.y;
      sceneRef.clampCam();
    } else if (pointers.size === 1 && panDrag && panDrag.id === e.pointerId) {
      const dx = e.clientX - panDrag.x;
      const dy = e.clientY - panDrag.y;
      if (!panDrag.panned && (Math.abs(dx) > 7 || Math.abs(dy) > 7)) {
        panDrag.panned = true;
        aimingPointer = null; // this gesture is a pan, not an aim
      }
      if (panDrag.panned) {
        const worldDx = dx * (W / rect.width) / cam.zoom;
        const worldDy = dy * (H / rect.height) / cam.zoom;
        cam.centerOn(cam.midPoint.x - worldDx, cam.midPoint.y - worldDy);
        panDrag.x = e.clientX;
        panDrag.y = e.clientY;
        sceneRef.clampCam();
      }
    }
  });

  function endPointer(e) {
    if (panDrag && panDrag.id === e.pointerId && !panDrag.panned && sceneRef) {
      // Tap → aim
      const rect = sceneRef.game.canvas.getBoundingClientRect();
      const gx = (e.clientX - rect.left) * (W / rect.width);
      const gy = (e.clientY - rect.top) * (H / rect.height);
      const wp = sceneRef.cameras.main.getWorldPoint(gx, gy);
      sceneRef.aimAtWorld(wp.x, wp.y);
    }
    pointers.delete(e.pointerId);
    if (aimingPointer === e.pointerId) aimingPointer = null;
    if (panDrag && panDrag.id === e.pointerId) panDrag = null;
    if (pointers.size < 2) pinchStart = null;
  }
  canvasHost.addEventListener('pointerup', endPointer);
  canvasHost.addEventListener('pointercancel', endPointer);

  canvasHost.addEventListener('wheel', (e) => {
    if (!sceneRef) return;
    e.preventDefault();
    const rect = sceneRef.game.canvas.getBoundingClientRect();
    const gx = (e.clientX - rect.left) * (W / rect.width);
    const gy = (e.clientY - rect.top) * (H / rect.height);
    const before = sceneRef.cameras.main.getWorldPoint(gx, gy);
    sceneRef.camFx.mode = 'play';
    sceneRef.camFx.zoom = stepZoom(sceneRef.camZoomFloat, e.deltaY > 0 ? -1 : 1);
    sceneRef.camZoomFloat = sceneRef.camFx.zoom;
    sceneRef.cameras.main.setZoom(sceneRef.camZoomFloat);
    const after = sceneRef.cameras.main.getWorldPoint(gx, gy);
    sceneRef.cameras.main.centerOn(
      sceneRef.cameras.main.midPoint.x + (before.x - after.x),
      sceneRef.cameras.main.midPoint.y + (before.y - after.y)
    );
    sceneRef.clampCam();
  }, { passive: false });

  document.getElementById('zoomIn').addEventListener('click', () => withScene(s => {
    s.camFx.mode = 'play';
    s.camFx.zoom = stepZoom(s.camZoomFloat, 1);
    s.camZoomFloat = s.camFx.zoom;
    s.clampCam();
  }));
  document.getElementById('zoomOut').addEventListener('click', () => withScene(s => {
    s.camFx.mode = 'play';
    s.camFx.zoom = stepZoom(s.camZoomFloat, -1);
    s.camZoomFloat = s.camFx.zoom;
    s.clampCam();
  }));
  document.getElementById('zoomReset').addEventListener('click', () => withScene(s => s.focusCuke(true)));

  function bindHold(el, onStart, onEnd) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      el.classList.add('held'); onStart(e);
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
    });
    const up = (e) => { e.preventDefault(); el.classList.remove('held'); onEnd(e); };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  bindHold(ui.firePad, () => withScene(s => s.startCharge()), () => withScene(s => s.endCharge()));
  if (ui.weaponBtn) ui.weaponBtn.addEventListener('click', () => withScene(s => s.cycleWeapon(1)));
  const weaponCycle = document.getElementById('weaponCycle');
  if (weaponCycle) weaponCycle.addEventListener('click', () => withScene(s => s.cycleWeapon(1)));
  document.querySelectorAll('[data-aim]').forEach((btn) => {
    const dir = btn.getAttribute('data-aim');
    bindHold(btn, () => { aimHold[dir] = true; }, () => { aimHold[dir] = false; });
  });
  document.querySelectorAll('[data-nudge]').forEach((btn) => {
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      withScene(s => s.nudge(Number(btn.getAttribute('data-nudge'))));
    });
  });
  document.getElementById('resetBtn').addEventListener('click', () => {
    if (window.GameyNet) GameyNet.reopenLobby();
    else withScene(s => s.resetMatch());
  });
  document.getElementById('resetPad').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (window.GameyNet) GameyNet.reopenLobby();
    else withScene(s => s.resetMatch());
  });

  document.addEventListener('gesturestart', (e) => e.preventDefault());
  window.addEventListener('contextmenu', (e) => e.preventDefault());
})();
