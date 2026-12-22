# AGENTS.md

Guidance for any coding agent working on **Gamey**.

## What this is

Browser Worms-style turn-based artillery with **bioluminescent sea cucumbers**, underwater **current** (not wind), destructible seabed. **4v4** teams (name the team + each cuke). Online via **PeerJS** (host/join room code); local hot-seat also available.

- **Name:** keep `gamey` (generic on purpose)
- **Live:** https://gamey-garyburtons-projects.vercel.app/  
  Do **not** use `https://gamey.vercel.app/` (wrong site)
- **Repo:** https://github.com/garyburton/gamey
- **Host:** Vercel team `garyburtons-projects`, project `gamey` (git-linked deploys from `main`)

## Stack

| Piece | Choice | Why |
|-------|--------|-----|
| Engine | **Phaser 4.3** (CDN) | Camera, sprites/anims, particles; LLM-friendly API |
| Renderer | **`Phaser.CANVAS`** | Crisp pixels; reliable `canvas.toDataURL` QA dumps |
| Terrain / ballistics | **Custom bitmask** in `game.js` | Matter/Arcade ≠ diggable pixel dirt |
| UI chrome | HTML/CSS overlay | Lobby, mobile dock, zoom HUD outside the canvas |
| Online | **PeerJS 1.5** (CDN) | Cloud broker for room codes; game state P2P host-authority |
| Assets | PNG spritesheets in `assets/` | Cucumbers + weapons |

No bundler. Static files only.

## Layout

```
index.html      # shell, lobby, mobile controls, Phaser + PeerJS CDN
net.js          # PeerJS lobby, roster sync, host/guest messaging
game.js         # scene, ballistics, flora, 4v4, net hooks
terrain.js      # seeded map generator + terrain painter (no DOM)
tools/          # check-terrain.js (node), make-cukes.py (Pillow)
assets/
  cuke-red.png  # 4×48×56 spritesheet: idle, bob, blink, charge
  cuke-blue.png
  torpedo.png   # 3×16×10 spin frames
  depth-charge.png  # 3×14×14
  sticky.png        # 3×12×12
README.md
AGENTS.md       # this file
```

World size: **960×540**. Pads around x=140 and x=W-140.

## Run locally

```bash
cd /path/to/gamey
python3 -m http.server 8080
# open http://127.0.0.1:8080
```

Must be served over HTTP (module-free, but relative `assets/` need a server).

## Architecture notes

- **Terrain:** `Uint8Array` mask + parallel `mat`; `paintTerrain()` uploads a canvas texture each carve. Generator and painter live in `terrain.js` (see below).
- **Sim:** custom gravity / current / circle carve; turn phases `aim → flight → settle → aim`.
- **Walking:** `walk()` / `stepCuke()` move 1px at a time, climb up to `MAX_CLIMB` px, hug descents, fall off ledges. Only when `grounded()`; no firing mid-fall. Guests send `{kind:'walk'}` and the host applies it.
- **Current visuals:** everything reads `flowK` (current eased to -1..1) and `flow` (accumulated drift): flora bend, cuke lean, streaks, bubbles, marine snow, fish, light, ripples, embers, debris. Never multiply absolute time by `current` (drift jumps on turn change). New scenery should follow these.
- **Cukes:** 4 per team, 32×34 sprites at 1 texel = 1 world px, tentacle tips on the ground; walking circle `BODY_R=9`, plus a head hit point (`CUKE_HEAD`). Additive halo per cuke. Face aim via `flipX`. Turn order R0→B0→R1→B1…
- **Projectile:** weapon sprites + trail Graphics. Lifetime cap; always `clearProjectile()` before nulling.
- **Zoom/pan:** Neo Geo–style nearest-neighbour zoom quantised to 1/16ths; buttons use coarse levels; wide on fire, punch-in on boom. `fitCanvas()` resizes the game view to the stage's shape — never CSS-stretch the canvas.
- **Destruction / FX:** `carveCircle` throws 4px voxel cubes coloured from the painted terrain (they bounce, settle, fall again), chars the rim (`terrain.scorch`); `boomFx` does flash, shockwave, embers, shake (host and guest). Lighting is additive sprites/graphics, not the Lights pipeline.
- **Net:** Host simulates; guest sends `input` / receives `snap`+`carve`. Host=team 0, guest=team 1.
- **Debug hooks:** `window.__gamey`, `__cukes()`, `__explode(x,y)`, `__phase()`, `GameyNet`.

## Terrain generation (`terrain.js`)

Pure, seeded, DOM-free module (`GameyTerrain.generate / paint`), so host and guest build the same map and Node can run it. There is no sky: everything above the dirt is water column.

**Buffers:** `mask` (collision) · `mat` (`1` sand, `2` rock, `3` coral, `4` shell, `5` wood, `6` metal, `7` bone, `8` marble) · `back` (cave wall behind air) · `deco` (sails, ribs, rigging — no collision) · `tone` (set-piece detail) · `inlay` (buried finds) · `lump` (buried rock masses).

**Variety:** one biome (`reef`, `lagoon`, `abyss`, `kelp`: colours, water, relief) · one set piece (`galleon`, `submarine`, `whale`, `ruins`) · three landforms from `grotto`, `arch`, `wave`, `stack`, `mesa`, `vents`, `bridge`.

### Pipeline (order matters)

1. **Seabed** — 1D irregular hills, scaled by biome relief.
2. **Layout** — four slots in random order with uneven gaps; a grotto takes an inner slot, mouth facing away from the set piece.
3. **Landforms** — hand-drawn polygons, roughened per seed; bridge digs a lopsided trench; boulders and one burrow.
4. **Domain-warped rasterise** — turns polygons into rock. Subtractive polygons set `back`, except in the grotto doorway.
5. **Entrances** — dig from grotto and burrow mouths; if still buried, ramp outward and up (never a straight shaft).
6. **Cleanup** — despeckle, drop solid regions not joined to the seabed.
7. **Coral + shell beds**, then the **set piece** (rasterised without warp).
8. **Buried** — rock masses and 6–8 finds, only well below the surface.
9. **Reach check** — `generate()` re-rolls (deterministically, up to 5×) if under 60% of cave space fits a cuke from open water.
10. **Paint** — distance-to-open-water field: lit crust, outline, topsoil, stone cells, finds, cave wall.

### Failure shapes already burned once (don't reintroduce)

| Bad look / bug | Cause |
|----------|--------|
| Grain/fuzz everywhere, "tuning does nothing" | `sin()` hash used as noise without interpolation |
| Thin towers/stalks | Stamping beds while re-reading the surface you just raised |
| Cave reads as a dark sealed oval | Shallow mouth with back wall painted right up to the edge |
| Ruler-straight slit through rock | Vertical shaft dug to open a cave |
| Oval window under a bridge | Smooth symmetric trench and span |
| Buried finds look like stickers | Too many, evenly spaced, full-colour |
| Cave wall hanging in open water | Two-mouth cavern frees the roof; floater cull deletes it |
| Cuke can't walk from spawn | Body left overlapping the slope after the drop |

### QA checklist for gen tweaks

- `node tools/check-terrain.js 200` — sealed caves, spawn spots, bottom air, variety counts.
- Render several seeds and **look at them** (in-game canvas dump after `resetMatch(seed)`).
- Blast the set piece and a cave; confirm walls and sails clear with the crater.
- Walk every cuke both ways; none may end overlapping terrain.

## Hard pitfalls (do not reintroduce)

1. **Phaser `Light` has no `.destroy()`**  
   Calling `light.destroy()` throws, kills the scene update loop, and leaves a stuck glow/torpedo on screen.  
   Use `this.lights.removeLight(light)` if you use Lights at all — or **don’t enable the Lights pipeline** (current code skips it on purpose; Canvas path + readable full-bright terrain).

2. **WebGL `canvas.toDataURL` is often black**  
   Default `preserveDrawingBuffer: false`. Even with it, prefer Canvas renderer for QA. After manual `scene.update(...)`, call `game.step(now, 16)` before dumping frames or the bitmap won’t redraw.

3. **Don’t put gameplay lighting on the terrain texture**  
   `setLighting(true)` + dark ambient crushed the seabed to black blobs on mobile. Keep terrain unlit/full-bright; glow via pixel art / particles only.

4. **Deploy URL**  
   Always verify `gamey-garyburtons-projects.vercel.app`. If SSO/auth wall appears, disable Vercel deployment protection for the project.

5. **`write_file` / tools**  
   Outside this repo, Hermes sandboxes may refuse overwrites without a prior full read — not usually an issue here.

## Changing art

- Cucumbers: edit `tools/make-cukes.py`, run it from the repo root. 32×34 cells, 7 columns (`0-3` idle, `4` blink, `5-6` charge) × 5 current-lean rows. Keep `CUKE_W/H` and `createAnims()` in sync. Keep them **tall**, glowing, with tentacles (owner preference).
- Torpedo: **16×10**, 3 frames

## Verify before you claim done

1. Local: fire a long arc (`aim ≈ -1.2`, power high) — must explode and return to `aim`; `hasProj` false; no leftover sprites.
2. Force-tick loop if needed:
   ```js
   s.fire(); for (let i=0;i<300;i++){ s.update(i*16,16); if(!s.projectile) break; }
   s.game.step(performance.now(), 16);
   ```
3. Push `main` → wait for Vercel → compare live `game.js` (and new assets) SHA256 to local.
4. Dump QA frames (aim / charge / mid-flight / after) and **look at the pixels** — don’t trust vision models that invent other games.

## Code style

- Keep it one-page-game simple: vanilla JS IIFE in `game.js`, no framework creep unless Gary asks.
- Prefer small surgical edits; don’t rewrite the bitmask sim when adding a weapon.
- Commits: short imperative subject; mention user-visible behaviour.
- Never commit secrets. No need for env files for the static site.

## Roadmap (suggested order)

1. ~~More weapons (depth charge, sticky tubules)~~ — shipped  
2. ~~Underwater look: flora, current-sway seaweed, voxel debris~~ — shipped  
3. ~~Terrain: irregular hills + local caves + coral beds + wreck~~ — shipped  
4. Stronger cucumber sheets / facing walk frames  
5. PeerJS 2P online polish  
6. Optional: Matter only for non-terrain debris — **not** for digging

### Weapons

| Key | Id | Behaviour |
|-----|-----|-----------|
| 1 | `torpedo` | Classic arc, explode on hit |
| 2 | `depth` | Heavier sink, bigger blast |
| 3 | `sticky` | Sticks to terrain/cukes, fuse then boom |

Cycle: header Weapon pill, pad ⚔, or `Q` / `Tab`.

## Owner prefs

- Gary: casual, concise, no waffle; fetch docs before guessing tool setup.
- Keep the name **Gamey** through theme changes.
- Prefer team alias live URL only when reporting links.
