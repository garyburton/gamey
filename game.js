/* Gamey — Phaser 4 sea-cucumber artillery (destructible terrain stays custom) */
(() => {
  const W = 960;
  const H = 540;
  const GRAVITY = 0.16;
  const MAX_POWER = 14;
  const BODY_R = 14;
  const TURN_TIME = 30;
  const AIM_SPEED = 0.045;
  const ZOOM_MIN = 1;
  const ZOOM_MAX = 3.2;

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

  function noise1(x) {
    const s = Math.sin(x * 12.9898) * 43758.5453;
    return s - Math.floor(s);
  }
  function fbm(x) {
    let v = 0, a = 0.5, f = 1;
    for (let i = 0; i < 5; i++) { v += a * noise1(x * f); f *= 2.03; a *= 0.5; }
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
      this.createAnims();
      this.refreshWeaponUI();

      // Skip Lights pipeline — it crushed the scene on mobile. Glow via pixels only.
      this.cameras.main.setBackgroundColor(0x1a4a66);
      this.cameras.main.setBounds(0, 0, W, H);
      this.cameras.main.setZoom(1);

      const pg = this.make.graphics({ add: false });
      pg.fillStyle(0xffffff, 1);
      pg.fillCircle(4, 4, 4);
      pg.generateTexture('bubble', 8, 8);
      pg.destroy();

      this.terrainImage = this.add.image(W / 2, H / 2, 'bubble').setDepth(0).setAlpha(0);
      this.bubbleEmitter = this.add.particles(0, 0, 'bubble', {
        x: { min: 0, max: W },
        y: H + 10,
        lifespan: 4000,
        speedY: { min: -40, max: -12 },
        speedX: { min: -10, max: 10 },
        scale: { start: 0.35, end: 0.08 },
        alpha: { start: 0.35, end: 0 },
        frequency: 140,
        tint: 0xa8e4ff,
        advance: 2000,
      }).setDepth(5);

      this.cukeLights = [];
      this.aimGfx = this.add.graphics().setDepth(20);
      this.fxGfx = this.add.graphics().setDepth(15);
      this.hudGfx = this.add.graphics().setDepth(30);

      this.input.addPointer(2);
      this.resetMatch();

      // expose debug hooks
      window.__gamey = this;
      window.__cukes = () => this.cukes.map(c => ({ x: c.x, y: c.y, hp: c.hp, alive: c.alive }));
      window.__explode = (x, y) => this.explode(x, y);
      window.__phase = () => this.phase;
      window.__weapon = () => WEAPONS[this.weaponIndex].id;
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
      this.mask.fill(0);
      const waterY = H - 40;
      for (let x = 0; x < W; x++) {
        const n = fbm((x + seed) * 0.004);
        const hill = 170 + n * 230 + Math.sin((x + seed) * 0.012) * 36;
        const top = Math.max(90, Math.min(H - 90, hill | 0));
        for (let y = top; y < H; y++) this.setSolid(x, y, 1);
        if (n > 0.7) this.carveCircle(x, top + 36 + (n * 24) | 0, 16 + (n * 10) | 0);
      }
      for (const sx of [140, W - 140]) {
        for (let dx = -52; dx <= 52; dx++) {
          const x = sx + dx;
          if (x < 0 || x >= W) continue;
          for (let y = 0; y < H; y++) this.setSolid(x, y, 0);
          const padTop = waterY - 120;
          for (let y = padTop; y < H; y++) this.setSolid(x, y, 1);
        }
      }
      this.paintTerrain();
    }

    carveCircle(cx, cy, r) {
      const r2 = r * r;
      const x0 = Math.max(0, (cx - r) | 0), x1 = Math.min(W - 1, (cx + r) | 0);
      const y0 = Math.max(0, (cy - r) | 0), y1 = Math.min(H - 1, (cy + r) | 0);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const dx = x - cx, dy = y - cy;
        if (dx * dx + dy * dy <= r2) this.setSolid(x, y, 0);
      }
    }

    paintTerrain() {
      const canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      const ctx = canvas.getContext('2d');
      const img = ctx.createImageData(W, H);
      const d = img.data;
      const sandY = H - 40;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        if (!this.solid(x, y)) {
          // brighter water column (readable underwater, not black void)
          const t = y / H;
          d[i] = (70 + t * 30) | 0;
          d[i + 1] = (150 + t * 35) | 0;
          d[i + 2] = (190 + t * 25) | 0;
          d[i + 3] = 255;
          continue;
        }
        const depth = Math.min(1, (y - 80) / 400);
        // rocky seabed / sand — keep midtones so lighting isn't required
        if (y > sandY - 8) {
          d[i] = (230 - depth * 30) | 0;
          d[i + 1] = (200 - depth * 25) | 0;
          d[i + 2] = (110 - depth * 15) | 0;
        } else {
          d[i] = (95 + depth * 35) | 0;
          d[i + 1] = (145 + depth * 25) | 0;
          d[i + 2] = (105 + depth * 20) | 0;
        }
        d[i + 3] = 255;
        if (!this.solid(x, y - 1)) {
          // bioluminescent algae rim
          d[i] = 60; d[i + 1] = 235; d[i + 2] = 190;
        }
      }
      ctx.putImageData(img, 0, 0);
      if (this.textures.exists(this.terrainKey)) this.textures.remove(this.terrainKey);
      this.textures.addCanvas(this.terrainKey, canvas);
      this.terrainImage.setTexture(this.terrainKey);
      this.terrainImage.setDisplaySize(W, H);
      this.terrainImage.setAlpha(1);
      // Terrain stays unlit so the seabed stays readable; cukes carry their own glow
      this.terrainImage.setLighting(false);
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

    placeCukes() {
      for (const c of this.cukes) {
        try { c.sprite?.destroy(); } catch (_) {}
        this.clearLight(c.light);
        try { c.point?.destroy(); } catch (_) {}
      }
      this.cukes = [];
      const waterY = H - 40;
      const padY = waterY - 120 - BODY_R;
      const specs = [
        { x: 140, team: 0, name: 'Red', sheet: 'cuke-red', idle: 'red-idle', charge: 'red-charge', glow: 0x7dffd2 },
        { x: W - 140, team: 1, name: 'Blue', sheet: 'cuke-blue', idle: 'blue-idle', charge: 'blue-charge', glow: 0xfff27a },
      ];
      for (const s of specs) {
        const sprite = this.add.sprite(s.x, padY, s.sheet, 0).setDepth(10).setScale(1.35);
        sprite.play(s.idle);
        const cuke = {
          x: s.x, y: padY, vx: 0, vy: 0, hp: 100, team: s.team, alive: true,
          name: s.name, glow: s.glow, sprite, idle: s.idle, charge: s.charge,
          light: null, point: null,
        };
        this.dropCuke(cuke);
        this.syncCuke(cuke);
        this.cukes.push(cuke);
      }
      this.active = 0;
      this.aim = -0.55;
      this.focusCuke(true);
    }

    syncCuke(c) {
      c.sprite.setPosition(c.x, c.y);
      c.sprite.setVisible(c.alive);
      c.sprite.setAlpha(c.alive ? 1 : 0);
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
        if (c.y > H - 20) { c.alive = false; c.hp = 0; break; }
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
        if (c.y > H - 24) { c.alive = false; c.hp = 0; this.burst(c.x, c.y, 0x4da3ff, 14); }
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
      ui.turnPill.className = 'pill ' + (c.team === 0 ? 'team-red' : 'team-blue');
      ui.turnPill.innerHTML = `Turn: <strong>${c.name}</strong> · ${Math.ceil(this.turnLeft)}s`;
    }

    clampCam() {
      const cam = this.cameras.main;
      cam.setZoom(Phaser.Math.Clamp(cam.zoom, ZOOM_MIN, ZOOM_MAX));
      const halfW = (W / 2) / cam.zoom;
      const halfH = (H / 2) / cam.zoom;
      const mx = Phaser.Math.Clamp(cam.midPoint.x, halfW, W - halfW);
      const my = Phaser.Math.Clamp(cam.midPoint.y, halfH, H - halfH);
      cam.centerOn(mx, my);
      ui.zoomLabel.textContent = `${Math.round(cam.zoom * 100)}%`;
    }

    focusCuke(hard = false) {
      const c = this.cukes[this.active];
      const cam = this.cameras.main;
      if (!c || !c.alive) { cam.centerOn(W / 2, H / 2); if (hard) cam.setZoom(1); this.clampCam(); return; }
      cam.centerOn(c.x, c.y);
      if (hard) cam.setZoom(Math.max(1.35, cam.zoom));
      this.clampCam();
    }

    setZoomAt(newZoom, worldX, worldY) {
      const cam = this.cameras.main;
      cam.setZoom(Phaser.Math.Clamp(newZoom, ZOOM_MIN, ZOOM_MAX));
      cam.preRender();
      cam.centerOn(worldX, worldY);
      this.clampCam();
    }

    nextTurn() {
      const alive = this.cukes.filter(c => c.alive);
      if (alive.length <= 1) {
        this.phase = 'over';
        const winner = alive[0];
        ui.banner.style.display = 'grid';
        ui.banner.textContent = winner ? `${winner.name} wins!` : 'Draw';
        ui.banner.style.color = winner ? (winner.team === 0 ? 'var(--red)' : 'var(--blue)') : '#fff';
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
      this.focusCuke(false);
      this.setTurnUI();
    }

    startCharge() {
      if (this.phase !== 'aim' || !this.cukes[this.active]?.alive) return;
      if (!this.charging) { this.charging = true; this.power = 0; }
      this.setCukeAnim(this.cukes[this.active], 'charge');
      ui.firePad.classList.add('held');
    }
    endCharge() {
      ui.firePad.classList.remove('held');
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
    }

    explode(x, y, radius = 28, damage = 45) {
      this.clearProjectile();
      this.carveCircle(x, y, radius);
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
      this.settleTimer = 0.65;
      this.cameras.main.centerOn(x, y);
      this.clampCam();
    }

    stickProjectile(p) {
      p.stuck = true;
      p.vx = 0;
      p.vy = 0;
      if (p.sprite) p.sprite.setTint(0xffffff);
      if (p.fuse <= 0) p.fuse = 40;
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
        this.cameras.main.centerOn(
          Phaser.Math.Linear(this.cameras.main.midPoint.x, p.x, 0.12),
          Phaser.Math.Linear(this.cameras.main.midPoint.y, p.y, 0.12)
        );
        this.clampCam();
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
        this.cameras.main.centerOn(
          Phaser.Math.Linear(this.cameras.main.midPoint.x, p.x, 0.18),
          Phaser.Math.Linear(this.cameras.main.midPoint.y, p.y, 0.18)
        );
        this.clampCam();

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
      const c = this.cukes[this.active];
      this.aim = Math.atan2(wy - c.y, wx - c.x);
    }

    nudge(dir) {
      if (this.phase !== 'aim' || !this.cukes[this.active]?.alive) return;
      const c = this.cukes[this.active];
      const nx = c.x + dir * 6;
      if (!this.collides(c, nx, c.y)) {
        c.x = nx; this.syncCuke(c);
        this.cameras.main.centerOn(c.x, c.y); this.clampCam();
      }
    }

    resetMatch() {
      ui.banner.style.display = 'none';
      this.generateTerrain();
      this.placeCukes();
      this.newCurrent();
      this.phase = 'aim';
      this.clearProjectile();
      this.particles = [];
      this.power = 0;
      this.charging = false;
      ui.firePad.classList.remove('held');
      this.turnLeft = TURN_TIME;
      this.setTurnUI();
    }

    update(_t, dtMs) {
      const dt = Math.min(0.05, dtMs / 1000);
      const dtScale = dt * 60;

      if (this.phase === 'aim') {
        if (keys['a'] || keys['arrowleft'] || aimHold.left) this.aim -= AIM_SPEED * dtScale;
        if (keys['d'] || keys['arrowright'] || aimHold.right) this.aim += AIM_SPEED * dtScale;
        if (keys['w'] || keys['arrowup'] || aimHold.up) this.aim -= AIM_SPEED * dtScale;
        if (keys['s'] || keys['arrowdown'] || aimHold.down) this.aim += AIM_SPEED * dtScale;
        if (this.charging) {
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

      for (const c of this.cukes) if (c.alive) this.syncCuke(c);
      this.drawOverlay();
    }

    drawOverlay() {
      const g = this.aimGfx;
      g.clear();
      // HP bars + names
      for (const c of this.cukes) {
        if (!c.alive) continue;
        g.fillStyle(0x000000, 0.45);
        g.fillRect(c.x - 16, c.y - BODY_R - 16, 32, 5);
        const col = c.hp > 40 ? 0x3dd68c : c.hp > 20 ? 0xf0c14b : 0xff5a5f;
        g.fillStyle(col, 1);
        g.fillRect(c.x - 16, c.y - BODY_R - 16, 32 * (c.hp / 100), 5);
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
        this.projectile.trail.forEach((t, i) => i ? fx.lineTo(t.x, t.y) : fx.moveTo(t.x, t.y));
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
    if (k === '=' || k === '+') withScene(s => { s.cameras.main.setZoom(s.cameras.main.zoom * 1.15); s.clampCam(); });
    if (k === '-' || k === '_') withScene(s => { s.cameras.main.setZoom(s.cameras.main.zoom / 1.15); s.clampCam(); });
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
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      aimingPointer = e.pointerId;
      const p = sceneRef.cameras.main.getWorldPoint(e.clientX - canvasHost.getBoundingClientRect().left, e.clientY - canvasHost.getBoundingClientRect().top);
      // getWorldPoint needs game coords relative to canvas
      const rect = sceneRef.game.canvas.getBoundingClientRect();
      const gx = (e.clientX - rect.left) * (W / rect.width);
      const gy = (e.clientY - rect.top) * (H / rect.height);
      const wp = sceneRef.cameras.main.getWorldPoint(gx, gy);
      sceneRef.aimAtWorld(wp.x, wp.y);
      pinchStart = null;
    } else if (pointers.size === 2) {
      aimingPointer = null;
      const [a, b] = pointerList();
      pinchStart = {
        dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        zoom: sceneRef.cameras.main.zoom,
        midX: (a.x + b.x) / 2,
        midY: (a.y + b.y) / 2,
        scrollX: sceneRef.cameras.main.scrollX,
        scrollY: sceneRef.cameras.main.scrollY,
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
    if (pointers.size === 2 && pinchStart) {
      const [a, b] = pointerList();
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const newZoom = pinchStart.zoom * (dist / pinchStart.dist);
      sceneRef.cameras.main.setZoom(Phaser.Math.Clamp(newZoom, ZOOM_MIN, ZOOM_MAX));
      const midX = (a.x + b.x) / 2, midY = (a.y + b.y) / 2;
      const gx = (midX - rect.left) * (W / rect.width);
      const gy = (midY - rect.top) * (H / rect.height);
      const wp = sceneRef.cameras.main.getWorldPoint(gx, gy);
      sceneRef.cameras.main.scrollX += pinchStart.midWorld.x - wp.x;
      sceneRef.cameras.main.scrollY += pinchStart.midWorld.y - wp.y;
      sceneRef.clampCam();
    } else if (pointers.size === 1 && aimingPointer === e.pointerId) {
      const gx = (e.clientX - rect.left) * (W / rect.width);
      const gy = (e.clientY - rect.top) * (H / rect.height);
      const wp = sceneRef.cameras.main.getWorldPoint(gx, gy);
      sceneRef.aimAtWorld(wp.x, wp.y);
    }
  });

  function endPointer(e) {
    pointers.delete(e.pointerId);
    if (aimingPointer === e.pointerId) aimingPointer = null;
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
    sceneRef.cameras.main.setZoom(Phaser.Math.Clamp(
      sceneRef.cameras.main.zoom * (e.deltaY > 0 ? 1 / 1.12 : 1.12),
      ZOOM_MIN, ZOOM_MAX
    ));
    const after = sceneRef.cameras.main.getWorldPoint(gx, gy);
    sceneRef.cameras.main.scrollX += before.x - after.x;
    sceneRef.cameras.main.scrollY += before.y - after.y;
    sceneRef.clampCam();
  }, { passive: false });

  document.getElementById('zoomIn').addEventListener('click', () => withScene(s => {
    s.cameras.main.setZoom(s.cameras.main.zoom * 1.2); s.clampCam();
  }));
  document.getElementById('zoomOut').addEventListener('click', () => withScene(s => {
    s.cameras.main.setZoom(s.cameras.main.zoom / 1.2); s.clampCam();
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
  document.getElementById('resetBtn').addEventListener('click', () => withScene(s => s.resetMatch()));
  document.getElementById('resetPad').addEventListener('pointerdown', (e) => {
    e.preventDefault(); withScene(s => s.resetMatch());
  });

  document.addEventListener('gesturestart', (e) => e.preventDefault());
  window.addEventListener('contextmenu', (e) => e.preventDefault());
})();
