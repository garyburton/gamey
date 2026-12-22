/* Gamey — Phaser 4 sea-cucumber artillery (destructible terrain stays custom) */
(() => {
  const W = 960;
  const H = 540;
  const GRAVITY = 0.16;
  const MAX_POWER = 14;
  const BODY_R = 9; // ~WA coffin (9×16); was 14 with oversized sprites
  const MAX_CURRENT = 0.09;
  const CUKE_W = 32, CUKE_H = 34, CUKE_FRAMES = 7; // tools/make-cukes.py — 1 texel = 1 world px
  const CUKE_HEAD = 9; // the sprite stands taller than the walking circle; shots can hit the head
  const TURN_TIME = 30;
  const AIM_SPEED = 0.045;
  const WALK_SPEED = 0.7; // px per frame
  const MAX_CLIMB = 3;    // px up per px forward (about 70°)
  // Neo Geo–style discrete scale steps (chunky pixel zoom, not smooth float)
  const ZOOM_STEPS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  const ZOOM_MAX = ZOOM_STEPS[ZOOM_STEPS.length - 1];
  const ZOOM_PLAY = 1.5;
  const ZOOM_FLIGHT = 1;
  const ZOOM_IMPACT = 2;

  function fitZoom() { // zoom at which the whole stage is on screen
    const cam = sceneRef?.cameras?.main;
    return cam ? Math.min(1, cam.width / W, cam.height / H) : 1;
  }
  // Neo Geo hardware shrank in fine nearest-neighbour steps: quantise to 1/16ths
  function snapZoom(z) {
    return Phaser.Math.Clamp(Math.round(z * 16) / 16, fitZoom(), ZOOM_MAX);
  }
  function stepZoom(z, dir) { // the zoom buttons jump between coarse levels
    const levels = [fitZoom(), ...ZOOM_STEPS.filter((s) => s > fitZoom() + 0.05)];
    if (dir > 0) return levels.find((s) => s > z + 0.05) ?? ZOOM_MAX;
    return [...levels].reverse().find((s) => s < z - 0.05) ?? levels[0];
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
  const walkHold = { '-1': false, 1: false };
  const pointers = new Map();
  let pinchStart = null;
  let aimingPointer = null;
  let panDrag = null; // { id, x, y, panned }

  function noise1(x) {
    const s = Math.sin(x * 12.9898) * 43758.5453;
    return s - Math.floor(s);
  }
  class MainScene extends Phaser.Scene {
    constructor() {
      super('main');
    }

    preload() {
      this.load.spritesheet('cuke-red', 'assets/cuke-red.png', { frameWidth: CUKE_W, frameHeight: CUKE_H });
      this.load.spritesheet('cuke-blue', 'assets/cuke-blue.png', { frameWidth: CUKE_W, frameHeight: CUKE_H });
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
      // one set per lean row: key = `${team}-${pose}-${row}`
      for (let row = 0; row < 5; row++) {
        for (const team of ['red', 'blue']) {
          const f = (list) => list.map((i) => row * CUKE_FRAMES + i);
          mk(`${team}-idle-${row}`, `cuke-${team}`, f([0, 1, 2, 3, 0, 1, 2, 3, 0, 4, 2, 3]), 6);
          mk(`${team}-charge-${row}`, `cuke-${team}`, f([5, 6]), 9);
        }
      }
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
      this.camZoomFloat = ZOOM_PLAY;
      this.camFx = { mode: 'play', x: W / 2, y: H / 2, zoom: ZOOM_PLAY, follow: 0.2 };
      this.cameras.main.setZoom(snapZoom(this.camZoomFloat));

      const pg = this.make.graphics({ add: false });
      pg.fillStyle(0xffffff, 1);
      pg.fillCircle(4, 4, 4);
      pg.generateTexture('bubble', 8, 8);
      pg.destroy();

      const glow = (key, rgb) => {
        const cv = document.createElement('canvas');
        cv.width = cv.height = 64;
        const cx = cv.getContext('2d');
        const gr = cx.createRadialGradient(32, 32, 0, 32, 32, 32);
        gr.addColorStop(0, `rgba(${rgb},0.9)`);
        gr.addColorStop(0.35, `rgba(${rgb},0.4)`);
        gr.addColorStop(1, `rgba(${rgb},0)`);
        cx.fillStyle = gr;
        cx.fillRect(0, 0, 64, 64);
        if (!this.textures.exists(key)) this.textures.addCanvas(key, cv);
      };
      glow('glow-aqua', '90,255,225');
      glow('glow-lime', '205,255,90');
      glow('glow-fire', '255,170,80');
      this.rayGfx = this.add.graphics().setDepth(-0.8).setBlendMode('ADD');
      this.glowGfx = this.add.graphics().setDepth(17).setBlendMode('ADD');
      this.shotGlow = this.add.image(0, 0, 'glow-fire').setDepth(15.5).setBlendMode('ADD').setVisible(false);
      this.booms = [];

      this.terrainImage = this.add.image(W / 2, H / 2, 'bubble').setDepth(0).setAlpha(0);
      // ambient bubbles + motion streaks are drawn by hand so the current can carry them
      this.flowK = 0;   // current as -1..1, eased so scenery swings round rather than snapping
      this.flow = 0;    // accumulated drift distance
      this.risers = Array.from({ length: 46 }, () => ({
        x: Math.random() * W, y: Math.random() * H, r: 0.6 + Math.random() * 1.5,
        rise: 0.2 + Math.random() * 0.6, phase: Math.random() * 6.3,
      }));
      this.streaks = Array.from({ length: 34 }, () => ({
        x: Math.random() * W, y: 20 + Math.random() * (H - 60), v: 0.6 + Math.random() * 0.9, len: 0.6 + Math.random(),
      }));
      this.cukeLights = [];
      this.waterGfx = this.add.graphics().setDepth(-1);
      this.waterOverlay = this.add.graphics().setDepth(6);
      this.waterY = H - 14;
      this.lifeGfx = this.add.graphics().setDepth(-0.5); // distant fish/plankton behind dirt
      this.floraGfx = this.add.graphics().setDepth(8);
      this.bubbleGfx = this.add.graphics().setDepth(9); // cuke bubbles under units
      this.aimGfx = this.add.graphics().setDepth(20);
      this.fxGfx = this.add.graphics().setDepth(15);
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
      // All shape + paint logic lives in terrain.js (pure + seeded, so host and guest match)
      const t = GameyTerrain.generate(seed, W, H);
      this.terrain = t;
      this.terrainSeed = seed;
      this.mask = t.mask;
      this.mat = t.mat;
      // Thin water line near bottom — not a thick border band
      this.waterY = H - 14;
      this.placeFlora();
      this.paintTerrain();
    }

    placeFlora() {
      this.flora = [];
      const seed = this.terrainSeed;
      // Clump centers with gaps — not a comb of thin verticals every N px
      for (let c = 0; c < 11; c++) {
        const cx = (40 + noise1(seed + c * 7.7) * (W - 80)) | 0;
        const cy = this.surfaceY(cx);
        if (cy < 110 || cy > H - 55) continue;
        const clump = 2 + (noise1(c + seed) * 3) | 0;
        for (let i = 0; i < clump; i++) {
          const x = cx + ((noise1(c * 10 + i) - 0.5) * 28) | 0;
          if (x < 12 || x >= W - 12) continue;
          if (this.onSetPiece(x)) continue;
          const y = this.surfaceY(x);
          if (this.mat[this.idx(x, y)] === GameyTerrain.MAT.ROCK) continue;
          this.flora.push({
            kind: 'weed',
            x, y,
            h: 10 + (noise1(x * 0.2 + i) * 26) | 0,
            phase: noise1(x * 0.3 + i) * Math.PI * 2,
            shade: 0.8 + noise1(i + c) * 0.25,
            blades: 1 + (noise1(i * 3 + c) > 0.55 ? 1 : 0),
            thick: 2 + noise1(i + 9) * 1.6,
          });
        }
      }
      // Anemone + fan coral on coral beds
      for (let x = 18; x < W - 18; x += 10) {
        const y = this.surfaceY(x);
        if (this.mat[this.idx(x, Math.min(H - 1, y))] !== 3
          && this.mat[this.idx(x, Math.min(H - 1, y + 1))] !== 3) continue;
        if (this.onSetPiece(x)) continue;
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
        if (this.onSetPiece(x)) continue;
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
      // keep flora whose footing survived (sliding down a little); drop the rest
      this.flora = this.flora.filter((f) => {
        const x = f.x | 0;
        for (let y = f.y - 2; y < f.y + 10; y++) {
          if (this.solid(x, y)) { f.y = y; return true; }
        }
        return false;
      });
    }

    onSetPiece(x) {
      const p = this.terrain?.piece;
      return !!p && Math.abs(x - p.x) < p.half;
    }

    paintTerrain() {
      if (!this.paintCanvas) {
        this.paintCanvas = document.createElement('canvas');
        this.paintCanvas.width = W;
        this.paintCanvas.height = H;
      }
      const ctx = this.paintCanvas.getContext('2d');
      const img = ctx.createImageData(W, H);
      GameyTerrain.paint(this.terrain, img.data, this.waterY || H - 14);
      ctx.putImageData(img, 0, 0);
      this.paintData = img.data;
      const tops = new Int16Array(W);
      for (let x = 0; x < W; x++) tops[x] = this.surfaceY(x);
      this.tops = tops;
      if (this.textures.exists(this.terrainKey)) this.textures.remove(this.terrainKey);
      this.textures.addCanvas(this.terrainKey, this.paintCanvas);
      this.terrainImage.setTexture(this.terrainKey);
      this.terrainImage.setDisplaySize(W, H);
      this.terrainImage.setAlpha(1);
      this.terrainImage.setLighting(false);
    }

    drawWater() {
      const g = this.waterGfx;
      if (!g) return;
      g.clear();
      // Depth bands
      const BANDS = 64; // enough that the gradient doesn't stripe
      for (let band = 0; band < BANDS; band++) {
        const y0 = (H * band / BANDS) | 0;
        const y1 = (H * (band + 1) / BANDS) | 0;
        const t = band / (BANDS - 1);
        const [c0, c1] = this.terrain?.theme.water || [[42, 105, 150], [92, 165, 195]];
        const col = Phaser.Display.Color.GetColor(...c0.map((v, k) => (v + (c1[k] - v) * t) | 0));
        g.fillStyle(col, 1);
        const above = band === 0 ? H : 0, below = band === BANDS - 1 ? H : 0;
        g.fillRect(-W, y0 - above, W * 3, y1 - y0 + 1 + above + below);
      }
      // Slow shafts of light from the surface
      const rays = this.rayGfx;
      rays.clear();
      const strength = this.terrain?.themeName === 'abyss' ? 0.45 : 1;
      for (let i = 0; i < 7; i++) {
        const span = W + 260;
        const x = (((i * 157 + this.flow * 0.3) % span) + span) % span - 130 + Math.sin(this.t * 0.4 + i) * 14;
        const w = 22 + (i % 3) * 17;
        const a = (0.028 + 0.018 * Math.sin(this.t * 0.8 + i * 2.3)) * strength;
        for (let k = 0; k < 3; k++) { // three nested shafts = soft edges
          const in1 = w * k * 0.16;
          rays.fillStyle(0x9fe8ff, a);
          rays.fillTriangle(x + in1, 0, x + w - in1, 0, x - 130 + in1, H * 0.85);
          rays.fillTriangle(x + w - in1, 0, x + w - 130 - in1, H * 0.85, x - 130 + in1, H * 0.85);
        }
      }

      // Moving caustic dapples (drift with current)
      const t = this.t;
      const wrap = (v, m) => ((v % m) + m) % m;
      for (let i = 0; i < 36; i++) {
        const baseX = (i * 89.3 + 40) % (W + 80);
        const x = wrap(baseX + this.flow * (0.6 + (i % 5) * 0.12), W + 80) - 40;
        const y = 30 + ((i * 67.1 + t * 8) % (H - 60));
        const pulse = 0.5 + 0.5 * Math.sin(t * 2.1 + i * 0.7);
        const a = 0.025 + pulse * 0.04;
        g.fillStyle(0xd8f6ff, a);
        g.fillEllipse(x, y, 48 + (i % 4) * 10, 14 + (i % 3) * 6);
        g.fillStyle(0xffffff, a * 0.45);
        g.fillEllipse(x + 6, y - 2, 18, 6);
      }
      // Secondary slower layer
      for (let i = 0; i < 18; i++) {
        const x = wrap(i * 140 + this.flow * 0.45, W + 100) - 50;
        const y = 60 + (i * 97) % (H - 100);
        g.fillStyle(0xa8e4ff, 0.035 + 0.03 * Math.sin(t * 1.3 + i));
        g.fillEllipse(x, y, 70, 20);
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
        const run = ((this.flow % 20) + 20) % 20; // wavelets travel downstream
        o.lineStyle(1, 0xc8f0ff, 0.35);
        for (let x = -20; x < W; x += 20) {
          o.lineBetween(x + run, wy + ripple + Math.sin((x - this.flow) * 0.08 + t * 3) * 1.2, x + run + 10, wy + ripple);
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
      this.flowK += (cur / MAX_CURRENT - this.flowK) * Math.min(1, 0.04 * dtScale);
      const k = this.flowK;
      this.flow += k * 1.8 * dtScale;
      for (const b of this.risers) {
        b.x = (b.x + (k * 2.2 * (0.5 + b.rise) + Math.sin(t * 1.4 + b.phase) * 0.15) * dtScale + W) % W;
        b.y -= b.rise * dtScale;
        if (b.y < -4) { b.y = H; b.x = Math.random() * W; }
      }
      for (const p of this.streaks) p.x = (p.x + k * 4.5 * p.v * dtScale + W) % W;
      for (const f of this.fish) {
        f.x += (f.vx + k * 1.3) * dtScale;
        f.y += Math.sin(t * f.bob + f.phase) * 0.18 * dtScale;
        if (f.x < -40) f.x = W + 40;
        if (f.x > W + 40) f.x = -40;
        if (f.y < 24) f.y = 24;
        if (f.y > H * 0.72) f.y = H * 0.72;
      }
      for (const p of this.plankton) {
        p.x += (k * 3 * p.drift + Math.sin(t * 0.7 + p.phase) * 0.15) * dtScale;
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
            vx: k * 1.6 + (Math.random() - 0.5) * 0.4,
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
        b.vx += k * 0.035 * dtScale;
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
      const k = this.flowK;
      const push = Math.abs(k);
      // streaks: invisible in slack water, long and bright in a strong current
      if (push > 0.12) {
        for (const p of this.streaks) {
          const len = (8 + 26 * push) * p.len * Math.sign(k);
          g.lineStyle(1, 0xc8f4ff, 0.06 + 0.2 * push);
          g.lineBetween(p.x - len, p.y, p.x, p.y);
          g.fillStyle(0xe8fdff, 0.12 + 0.3 * push);
          g.fillRect(p.x - 1, p.y - 0.5, 2, 1);
        }
      }
      for (const b of this.risers) {
        g.fillStyle(0xa8e4ff, 0.22);
        g.fillCircle(b.x, b.y, b.r);
      }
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
      const x0 = Math.max(0, (cx - r - 7) | 0), x1 = Math.min(W - 1, (cx + r + 7) | 0);
      const y0 = Math.max(0, (cy - r - 7) | 0), y1 = Math.min(H - 1, (cy + r + 7) | 0);
      // sample the painted terrain first, so the chunks are the actual stuff that was there
      if (spawnDebris) this.spawnVoxelDebris(cx, cy, r);
      const scorch = this.terrain.scorch || (this.terrain.scorch = new Uint8Array(W * H));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const dx = x - cx, dy = y - cy, d2 = dx * dx + dy * dy, i = this.idx(x, y);
        if (d2 > r2) { // char the rim of the crater
          const d = Math.sqrt(d2) - r;
          if (d < 7 && this.mask[i]) scorch[i] = Math.max(scorch[i], (255 * (1 - d / 7)) | 0);
          continue;
        }
        this.terrain.back[i] = 0; // blast through cave walls + sails too
        this.terrain.deco[i] = 0;
        this.mask[i] = 0;
        this.mat[i] = 0;
      }
      this.cullFlora();
    }

    /** Break the blast area into 4px cubes coloured from the painted terrain. */
    spawnVoxelDebris(cx, cy, r) {
      const px = this.paintData;
      if (!px) return;
      const cells = [];
      for (let y = (cy - r) | 0; y <= cy + r; y += 4) {
        for (let x = (cx - r) | 0; x <= cx + r; x += 4) {
          if (x < 0 || x >= W || y < 0 || y >= H || (x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
          if (this.solid(x, y)) cells.push([x, y]);
        }
      }
      for (const [x, y] of cells) {
        const o = this.idx(x, y) * 4;
        const away = Math.atan2(y - cy, x - cx) + (Math.random() - 0.5) * 0.7;
        const near = 1 - Math.hypot(x - cx, y - cy) / (r + 1);
        const spd = 1.1 + near * 2.6 + Math.random() * 1.8;
        this.debris.push({
          x, y,
          vx: Math.cos(away) * spd,
          vy: Math.sin(away) * spd - 1.6 - Math.random() * 2.2,
          size: Math.random() < 0.25 ? 5 : Math.random() < 0.5 ? 4 : 3,
          r: px[o], g: px[o + 1], b: px[o + 2],
          life: 110 + Math.random() * 90,
          rest: false,
        });
      }
      if (this.debris.length > 320) this.debris.splice(0, this.debris.length - 320);
    }

    updateDebris(dtScale) {
      for (const d of this.debris) {
        d.life -= dtScale;
        if (d.rest) {
          if (this.solid(d.x, d.y + d.size)) continue;
          d.rest = false;
        }
        d.vy = Math.min(9, d.vy + GRAVITY * 1.1 * dtScale);
        d.vx += this.current * 0.8 * dtScale;
        const nx = d.x + d.vx * dtScale, ny = d.y + d.vy * dtScale;
        if (this.solid(nx, d.y)) d.vx *= -0.45; else d.x = nx;
        if (this.solid(d.x, ny + d.size - 1)) {
          if (Math.abs(d.vy) < 1.3) { d.rest = true; d.vx = d.vy = 0; }
          else { d.vy *= -0.4; d.vx *= 0.7; }
        } else d.y = ny;
      }
      this.debris = this.debris.filter((d) => d.life > 0 && d.y < H + 20);
    }

    /** A lit cube: front face, bright top, shaded side. Plain rects keep the pixels crisp. */
    drawVoxel(fx, d) {
      const s = d.size, depth = (s + 1) >> 1;
      const x = Math.round(d.x - s / 2), y = Math.round(d.y);
      const a = Math.min(1, d.life / 30);
      const shade = (k) => Phaser.Display.Color.GetColor(
        Math.min(255, (d.r * k + (k > 1 ? 26 : 0)) | 0), Math.min(255, (d.g * k + (k > 1 ? 24 : 0)) | 0),
        Math.min(255, (d.b * k + (k > 1 ? 20 : 0)) | 0));
      const top = shade(1.35), side = shade(0.5);
      for (let k = 1; k <= depth; k++) {
        fx.fillStyle(top, a); fx.fillRect(x + k, y - k, s, 1);
        fx.fillStyle(side, a); fx.fillRect(x + s + k - 1, y - k + 1, 1, s);
      }
      fx.fillStyle(shade(0.95), a);
      fx.fillRect(x, y, s, s);
    }

    /** Flash, shockwave, embers and shake — shared by host and guest. */
    boomFx(x, y, r) {
      const flash = this.add.image(x, y, 'glow-fire').setDepth(18).setBlendMode('ADD').setDisplaySize(r * 7, r * 7);
      const core = this.add.image(x, y, 'glow-fire').setDepth(19).setBlendMode('ADD').setDisplaySize(r * 2.4, r * 2.4);
      this.booms.push({ x, y, r, age: 0, flash, core });
      this.cameras.main.shake(260, r * 0.00022);
      for (let i = 0; i < 26; i++) {
        const a = Math.random() * Math.PI * 2, v = 1 + Math.random() * 4;
        this.particles.push({
          x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 1, life: 22 + Math.random() * 26,
          color: Math.random() < 0.6 ? 0xffb347 : 0x7dffd2,
        });
      }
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
        let lo = y, hi = y;
        for (let dx = -7; dx <= 7; dx++) {
          const s = this.surfaceY(x + dx);
          lo = Math.min(lo, s); hi = Math.max(hi, s);
        }
        const slope = hi - lo;
        if (slope > 12) continue;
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

    placeCukes() {
      for (const c of this.cukes) {
        try { c.sprite?.destroy(); } catch (_) {}
        try { c.label?.destroy(); } catch (_) {}
        c.halo?.destroy();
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
        const sprite = this.add.sprite(s.x, sy, s.sheet, 0).setDepth(10)
          .setOrigin(0.5, (CUKE_H - BODY_R - 1) / CUKE_H); // tentacle tips on the ground
        const halo = this.add.image(s.x, sy, s.team === 0 ? 'glow-aqua' : 'glow-lime')
          .setDepth(9.5).setBlendMode('ADD').setDisplaySize(52, 58);
        sprite.play(`${s.idle}-2`);
        const label = this.add.text(s.x, sy - BODY_R - 23, s.name, {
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
          halo, light: null, point: null,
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
      if (c.halo) {
        const on = c === this.cukes[this.active];
        c.halo.setPosition(c.x, c.y - 5).setVisible(c.alive)
          .setAlpha((on ? 0.5 : 0.28) + Math.sin(this.t * (on ? 5 : 2.2) + c.x) * 0.09);
      }
      if (c.label) {
        c.label.setPosition(c.x, c.y - BODY_R - 23);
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
      this.setCukeAnim(c, c.pose || 'idle');
    }

    setCukeAnim(c, which) {
      c.pose = which;
      // sheet is mirrored when the cuke faces left, so mirror the lean to match
      const lean = Math.round(Phaser.Math.Clamp((this.flowK || 0) * 2, -2, 2)) * (c.sprite.flipX ? -1 : 1);
      const key = `${which === 'charge' ? c.charge : c.idle}-${lean + 2}`;
      const cur = c.sprite.anims.currentAnim?.key;
      if (cur !== key) c.sprite.play({ key, startFrame: cur ? c.sprite.anims.currentFrame.index - 1 : 0 });
    }

    dropCuke(c) {
      c.vy = 0;
      for (let i = 0; i < H; i++) {
        if (this.feetOnGround(c)) break;
        c.y += 1;
        if (c.y > (this.waterY || H - 14)) { c.alive = false; c.hp = 0; break; }
      }
      // on a slope the feet test can leave the body overlapping — lift clear
      while (c.y > BODY_R && this.collides(c, c.x, c.y)) c.y -= 1;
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
      this.current = (Math.random() * 2 - 1) * MAX_CURRENT;
      this.setWindUI();
    }

    setWindUI() {
      const k = this.current / MAX_CURRENT;
      const bars = Math.ceil(Math.abs(k) * 3 - 0.15); // 0-3 arrows = strength
      const arrows = bars > 0 ? (k > 0 ? '→' : '←').repeat(bars) : '·';
      ui.windLabel.textContent = `${arrows} ${Math.abs(this.current * 100).toFixed(0)}`;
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
      this.camZoomFloat = Phaser.Math.Clamp(this.camZoomFloat ?? cam.zoom, fitZoom(), ZOOM_MAX);
      const z = snapZoom(this.camZoomFloat);
      cam.setZoom(z);
      const halfW = (cam.width / 2) / z;
      const halfH = (cam.height / 2) / z;
      const mx = halfW * 2 >= W ? W / 2 : Phaser.Math.Clamp(cam.midPoint.x, halfW, W - halfW);
      const my = halfH * 2 >= H ? H / 2 : Phaser.Math.Clamp(cam.midPoint.y, halfH, H - halfH);
      cam.centerOn(mx, my);
      ui.zoomLabel.textContent = `×${+z.toFixed(2)}`;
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
      if (!this.grounded(this.cukes[this.active])) return; // no firing mid-fall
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
      this.boomFx(x, y, radius);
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
          if (dx * dx + dy * dy < (BODY_R + 2) ** 2 || dx * dx + (dy - CUKE_HEAD) ** 2 < 49) { hitCuke = c; break; }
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

    grounded(c) { return this.collides(c, c.x, c.y + 3); }

    /** One pixel along the ground: climb slopes and steps, hug the way down, fall off ledges. */
    stepCuke(c, dir) {
      if (!this.grounded(c)) return false;
      const nx = c.x + dir;
      if (nx < BODY_R || nx > W - BODY_R) return false;
      for (let up = 0; up <= MAX_CLIMB; up++) {
        if (this.collides(c, nx, c.y - up)) continue;
        let y = c.y - up;
        for (let down = 0; down < up + MAX_CLIMB && !this.collides(c, nx, y + 1); down++) y++;
        c.x = nx; c.y = y; c.vx = 0; c.vy = 0;
        return true;
      }
      return false; // too steep
    }

    walk(dir, dist) {
      const c = this.cukes[this.active];
      if (!c?.alive || this.charging || !dir) return;
      if (Math.cos(this.aim) * dir < 0) this.aim = Math.PI - this.aim; // face the way we walk
      this.facing = dir;
      c.walkAcc = (c.walkAcc || 0) + dist;
      while (c.walkAcc >= 1) {
        c.walkAcc -= 1;
        if (!this.stepCuke(c, dir)) { c.walkAcc = 0; break; }
      }
      this.syncCuke(c);
    }

    walkDir() {
      return (keys['arrowright'] || walkHold[1] ? 1 : 0) - (keys['arrowleft'] || walkHold[-1] ? 1 : 0);
    }

    /** Aim change this tick. A/D rotate; up/down raise or lower whichever way the cuke faces. */
    aimStep(step) {
      if (Math.abs(Math.cos(this.aim)) > 0.01) this.facing = Math.sign(Math.cos(this.aim));
      let d = 0;
      if (keys['a'] || aimHold.left) d -= step;
      if (keys['d'] || aimHold.right) d += step;
      const raise = (keys['w'] || keys['arrowup'] || aimHold.up ? 1 : 0)
        - (keys['s'] || keys['arrowdown'] || aimHold.down ? 1 : 0);
      if (!raise) return d;
      const f = this.facing || 1;
      let next = this.aim + d - raise * step * f;
      if (Math.cos(next) * f < 0) next = Math.sin(next) < 0 ? -Math.PI / 2 : Math.PI / 2; // stop at vertical
      return next - this.aim;
    }

    followWalker() {
      const c = this.cukes[this.active];
      if (!c) return;
      const cam = this.cameras.main;
      cam.centerOn(Phaser.Math.Linear(cam.midPoint.x, c.x, 0.1), Phaser.Math.Linear(cam.midPoint.y, c.y, 0.1));
      this.clampCam();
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
          if (!this.grounded(c)) break;
          if (typeof msg.power === 'number') this.power = msg.power;
          this.charging = true;
          this.fire();
          break;
        case 'walk':
          this.walk(Math.sign(msg.dir), Phaser.Math.Clamp(+msg.d || 0, 0, 3));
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
      this.boomFx(msg.x, msg.y, msg.r);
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
            const d = this.aimStep(AIM_SPEED * dtScale);
            if (d) {
              this.aim += d;
              GameyNet.sendInput({ kind: 'aimDelta', d });
            }
            const dir = this.walkDir();
            if (dir && !this.localCharge) {
              GameyNet.sendInput({ kind: 'walk', dir, d: WALK_SPEED * dtScale });
              this.followWalker();
            }
            if (this.localCharge) {
              this.localPower = Math.min(MAX_POWER, (this.localPower || 0) + 0.18 * dtScale);
              ui.powerBar.style.display = 'block';
              ui.powerFill.style.width = `${(this.localPower / MAX_POWER) * 100}%`;
          ui.firePad.style.setProperty('--p', this.localPower / MAX_POWER);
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
          for (const p of this.particles) {
            p.vx += this.flowK * 0.07;
            p.x += p.vx; p.y += p.vy; p.vy += 0.12; p.life -= 1;
          }
          this.particles = this.particles.filter(p => p.life > 0);
          this.updateDebris(dtScale);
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
          this.aim += this.aimStep(AIM_SPEED * dtScale);
          const dir = this.walkDir();
          if (dir && !this.charging) {
            this.walk(dir, WALK_SPEED * dtScale);
            this.followWalker();
          }
        }
        // Host must build power for remote guest charges too (ownsActiveInput is false then)
        if (this.charging && (this.turnReveal || 0) <= 0) {
          this.power = Math.min(MAX_POWER, this.power + 0.18 * dtScale);
          ui.powerBar.style.display = 'block';
          ui.powerFill.style.width = `${(this.power / MAX_POWER) * 100}%`;
          ui.firePad.style.setProperty('--p', this.power / MAX_POWER);
          this.setCukeAnim(this.cukes[this.active], 'charge');
        } else if (this.cukes[this.active]?.alive) {
          this.setCukeAnim(this.cukes[this.active], 'idle');
        }
        this.turnLeft -= dt;
        this.setTurnUI();
        if (this.turnLeft <= 0) this.nextTurn();
        this.applyGravity(dtScale * 0.45);
        // walked (or fell) to their doom: don't leave the turn hanging
        if (this.phase === 'aim' && this.cukes[this.active] && !this.cukes[this.active].alive) this.nextTurn();
      } else if (this.phase === 'flight') {
        this.updateProjectile(dtScale);
      } else if (this.phase === 'settle') {
        const moving = this.applyGravity(dtScale);
        this.settleTimer -= dt;
        if (!moving && this.settleTimer <= 0) this.nextTurn();
      }

      for (const p of this.particles) {
        p.vx += (this.flowK || 0) * 0.07;
        p.x += p.vx; p.y += p.vy; p.vy += 0.12; p.life -= 1;
      }
      this.particles = this.particles.filter(p => p.life > 0);
      this.updateDebris(dtScale);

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
      const k = this.flowK || 0; // -1..1
      const push = Math.abs(k);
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
                // bend downstream; the flutter rides on top and quickens with strength
                const sway = k * f.h * 0.7 * t * t
                  + Math.sin(this.t * (1.3 + push * 3) + bladePhase - t * 2) * (2.4 - push) * t;
                x = baseX + sway;
                y = f.y - f.h * t * (1 - 0.28 * push * t);
                g.lineTo(x, y);
              }
              g.strokePath();
            }
            g.fillStyle(0x9aefc8, 0.3 + push * 0.35);
            g.fillCircle(x, y, Math.max(2, f.thick * 0.45));
          }
        } else if (f.kind === 'anemone') {
          const cols = f.hue ? [0xff7ab0, 0xffd0e8] : [0xffb070, 0xffe0a8];
          for (let k = 0; k < 7; k++) {
            const ang = -Math.PI / 2 + (k - 3) * 0.22;
            const sway = this.flowK * f.h * 0.75 + Math.sin(this.t * (2 + push * 3) + f.phase + k) * (3 - push);
            const len = f.h + (k % 2) * 3;
            const tx = f.x + Math.cos(ang) * len * 0.35 + sway;
            const ty = f.y + Math.sin(ang) * len * (1 - push * 0.2) - 2;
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
          const sway = k * f.h * 0.6 + Math.sin(this.t * (1.6 + push * 2) + f.phase) * (2 - push);
          g.lineStyle(1.6, cols[0], 0.75);
          for (let k = -4; k <= 4; k++) {
            const t = k / 4;
            const tx = f.x + t * f.wide * (1 - push * 0.3) + sway * (0.8 + Math.abs(t) * 0.2);
            const ty = f.y - f.h * (0.55 + (1 - Math.abs(t)) * 0.45);
            g.beginPath(); g.moveTo(f.x, f.y); g.lineTo(tx, ty); g.strokePath();
            g.fillStyle(cols[1], 0.55);
            g.fillCircle(tx, ty, 1.6);
          }
          g.fillStyle(0x4a3060, 0.85);
          g.fillCircle(f.x, f.y, 2.4);
        }
      }
    }

    drawOverlay() {
      const g = this.aimGfx;
      g.clear();
      // HP bars (names are Phaser Text labels above each cuke)
      for (const c of this.cukes) {
        if (!c.alive) continue;
        g.fillStyle(0x000000, 0.45);
        g.fillRect(c.x - 7, c.y - BODY_R - 21, 14, 2);
        const col = c.hp > 40 ? 0x3dd68c : c.hp > 20 ? 0xf0c14b : 0xff5a5f;
        g.fillStyle(col, 1);
        g.fillRect(c.x - 7, c.y - BODY_R - 21, 14 * (c.hp / 100), 2);
      }

      const glow = this.glowGfx;
      glow.clear();
      if (this.phase === 'aim' && this.cukes[this.active]?.alive && (this.turnReveal || 0) <= 0) {
        this.drawAim(g, glow, this.cukes[this.active]);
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
      const shot = this.projectile;
      this.shotGlow.setVisible(!!shot);
      if (shot) this.shotGlow.setPosition(shot.x, shot.y).setDisplaySize(64, 64).setAlpha(0.6 + Math.sin(this.t * 20) * 0.15);
      for (const d of this.debris) this.drawVoxel(fx, d);
      for (const p of this.particles) {
        glow.fillStyle(p.color, Math.min(1, p.life / 26));
        glow.fillRect(Math.round(p.x) - 1, Math.round(p.y) - 1, 3, 3);
      }
      this.booms = this.booms.filter((b) => {
        b.age += 1;
        const k = b.age / 22;
        if (k >= 1) { b.flash.destroy(); b.core.destroy(); return false; }
        b.flash.setAlpha((1 - k) * (1 - k));
        b.core.setAlpha(1 - k);
        glow.lineStyle(3 * (1 - k) + 1, 0xbfffee, (1 - k) * 0.8);
        glow.strokeCircle(b.x, b.y, b.r * (0.5 + 1.3 * Math.sqrt(k)));
        return true;
      });
    }

    /** Marching chevrons that fill with power, ending in a reticle. */
    drawAim(g, glow, c) {
      const dx = Math.cos(this.aim), dy = Math.sin(this.aim);
      const ox = c.x, oy = c.y - 6;
      const power = this.charging || this.localCharge
        ? Math.max(this.power || 0, this.localPower || 0) / MAX_POWER : 0;
      const tint = c.team === 0 ? 0x7dffe4 : 0xd8ff6a;
      const N = 6;
      const chevron = (gfx, d, w, colour, alpha, width) => {
        const x = ox + dx * d, y = oy + dy * d;
        gfx.lineStyle(width, colour, alpha);
        gfx.beginPath();
        gfx.moveTo(x - dx * 3 - dy * w, y - dy * 3 + dx * w);
        gfx.lineTo(x + dx * 2, y + dy * 2);
        gfx.lineTo(x - dx * 3 + dy * w, y - dy * 3 - dx * w);
        gfx.strokePath();
      };
      const march = (this.t * 9) % 8;
      for (let i = 0; i < N; i++) {
        const d = 17 + i * 8 + march;
        const w = 2.2 + i * 0.45;
        const lit = power * N > i;
        const hot = i < 2 ? 0x7dffb0 : i < 4 ? 0xffd84a : 0xff5a5f;
        const colour = power ? (lit ? hot : 0x6f8fa0) : tint;
        const alpha = i === 0 ? march / 8 : 0.95;
        chevron(g, d, w, 0x041018, alpha * 0.8, 3.5);
        chevron(g, d, w, colour, alpha, 1.8);
        if (lit || !power) chevron(glow, d, w, colour, alpha * 0.28, 5);
      }
      const tx = ox + dx * 74, ty = oy + dy * 74;
      const spin = this.t * 1.6;
      g.lineStyle(3, 0x041018, 0.8); g.strokeCircle(tx, ty, 5);
      g.lineStyle(1.4, 0xffffff, 0.95); g.strokeCircle(tx, ty, 5);
      g.fillStyle(tint, 1); g.fillRect(tx - 1, ty - 1, 2, 2);
      for (let k = 0; k < 4; k++) {
        const a = spin + (k * Math.PI) / 2;
        g.lineStyle(1.6, tint, 1);
        g.lineBetween(tx + Math.cos(a) * 6, ty + Math.sin(a) * 6, tx + Math.cos(a) * 10, ty + Math.sin(a) * 10);
      }
      glow.fillStyle(tint, 0.2); glow.fillCircle(tx, ty, 9);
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
      mode: Phaser.Scale.NONE, // fitCanvas() sizes the view to the stage shape
      width: W,
      height: H,
    },
    scene: MainScene,
  };

  const game = new Phaser.Game(config);

  // Match the canvas to the stage's shape so pixels stay square (no stretching)
  function fitCanvas() {
    const r = document.getElementById('game').getBoundingClientRect();
    if (!r.width || !r.height || !game.isBooted) return;
    const a = r.width / r.height;
    const w = Math.round(a > W / H ? W : H * a), h = Math.round(a > W / H ? W / a : H);
    if (w !== game.scale.width || h !== game.scale.height) {
      game.scale.resize(w, h);
      if (sceneRef?.cameras?.main) sceneRef.clampCam();
    }
  }
  new ResizeObserver(fitCanvas).observe(document.getElementById('game'));
  game.events.once('ready', fitCanvas);

  // --- DOM controls bridge ---
  function withScene(fn) {
    if (sceneRef) fn(sceneRef);
  }

  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k.startsWith('arrow') && e.target.tagName !== 'INPUT') e.preventDefault();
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
          const mx = ((a.x + b.x) / 2 - rect.left) * (sceneRef.scale.width / rect.width);
          const my = ((a.y + b.y) / 2 - rect.top) * (sceneRef.scale.height / rect.height);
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
      const gx = (midX - rect.left) * (sceneRef.scale.width / rect.width);
      const gy = (midY - rect.top) * (sceneRef.scale.height / rect.height);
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
        const worldDx = dx * (sceneRef.scale.width / rect.width) / cam.zoom;
        const worldDy = dy * (sceneRef.scale.height / rect.height) / cam.zoom;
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
      const gx = (e.clientX - rect.left) * (sceneRef.scale.width / rect.width);
      const gy = (e.clientY - rect.top) * (sceneRef.scale.height / rect.height);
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
    const gx = (e.clientX - rect.left) * (sceneRef.scale.width / rect.width);
    const gy = (e.clientY - rect.top) * (sceneRef.scale.height / rect.height);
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
  document.querySelectorAll('[data-walk]').forEach((btn) => {
    const dir = btn.getAttribute('data-walk');
    bindHold(btn, () => { walkHold[dir] = true; }, () => { walkHold[dir] = false; });
  });
  // never leave a key "held" (and a cuke walking off a cliff) after tabbing away
  window.addEventListener('blur', () => {
    for (const k in keys) keys[k] = false;
    walkHold[1] = walkHold[-1] = false;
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
