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
game.js         # scene, terrain, ballistics, 4v4, net hooks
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

- **Terrain:** `Uint8Array` mask + parallel `mat` + `paintTerrain()` uploads a canvas texture each carve. Generator is **heightfield-first** (see below) — not a whole-map density field.
- **Sim:** custom gravity / current / circle carve; turn phases `aim → flight → settle → aim`.
- **Cukes:** 4 per team, WA-scale sprites (`CUKE_SCALE=0.30` → ~17px; collision `BODY_R=9` like WA ~9×16). Face aim via `flipX`. Turn order R0→B0→R1→B1…
- **Projectile:** weapon sprites + trail Graphics. Lifetime cap; always `clearProjectile()` before nulling.
- **Zoom/pan:** Neo Geo discrete steps; cinematic wide on fire / punch-in on boom.
- **Net:** Host simulates; guest sends `input` / receives `snap`+`carve`. Host=team 0, guest=team 1.
- **Debug hooks:** `window.__gamey`, `__cukes()`, `__explode(x,y)`, `__phase()`, `GameyNet`.

## Terrain generation (`generateTerrain`)

Team17’s WA generator is unpublished (LEV = seed only). We use a **heightfield-first** pipeline inspired by community notes (Fietkau fBm for *caves*, irregular landmarks for silhouette) — not stamped circle swiss-cheese and not a pure 2D density fill.

**Materials (`mat`):** `0` air · `1` sand · `2` rock · `3` coral · `4` shellbed · `5` wood (wreck).

**Water:** dirt fills to `H-1`. `waterY = H - 14` is a thin overlay/drown line — not a blank air strip or thick bottom border.

### Pipeline (order matters)

1. **Irregular 1D surface silhouette** — walk X with uneven gaps (~90–260px). Pick mixed height kinds (peak / high / mid / low / trough) in a **moderate** band (~110–335). Bias against strict peak↔trough alternation (that reads as a sine tooth). Soft-guarantee ≥1 peak and ≥1 trough if the walk missed them. Cosine-interpolate marks; add light 1D fBm crust only. Kill lone 1px spikes. **Do not** stack large sines, force even peak/trough/peak, or run aggressive midpoint-displacement / wide blur (washes hills into one slope). There is no sky — the open area above the dirt is water column.
2. **Fill** — solid from `heights[x]` down to canvas bottom.
3. **Local caves** — anisotropic domain-warped fBm pockets below the surface (high threshold ~0.64/0.40, roof margin, skip seabed slab). Target caveShare ~2–6%. Reject anything that opens a map-wide underground air row.
4. **Worm tunnels + surface undercuts** — meandering disks with noise-jittered edges (not ellipse stamps); jagged under-surface bites with leftover pillars. Local only — never full-width ovals.
5. **Morph cleanup** — `scratch.set(mask)` first (zero-init scratch then `mask.set(scratch)` deletes the seabed border). 2-pass close/open on interior. Soft surface blend only for 1–2px feathers (`|Δ|≤4`). Cull floaters `<260` cells that don’t touch the floor. Re-force bottom ~12 rows solid.
6. **Base materials** — depth + 2D fBm mottling (sand/rock/shell). No hard `((y/N)%K)` stripe bands.
7. **Feature stamps AFTER materials** (so morph/materials don’t wipe them):
   - `placeCoralBeds` — 3–5 coral mound patches (mat=3) + a few shell beds (mat=4) on gentle flats.
   - `placeWreck` — one side-view ship on the seabed: pointed bow, blunt stern, hollow hold, cabin, leaning mast + spar, portholes (mat=5 wood). Drawn above the dirt so it reads as a wreck, not a brown blob.
8. **Flora** — seaweed clumps; anemones + fan coral on coral mats; shells on flats/shell beds. Sway with current in `drawFlora`.
9. **Paint** — `matColor` + mild AO + surface highlight → terrain texture.

### Failure shapes already burned once (don’t reintroduce)

| Bad look | Cause |
|----------|--------|
| Vertical barcode | Per-column height + flora every N px |
| Floating ovals / swiss cheese | Many random `carveCircle` / ellipse stamps |
| Map-wide cave strip | Pure 2D density + Y-fade as the *whole* fill |
| Blank / thick bottom border | Air under a water Y, or morph into a zeroed scratch |
| Feathery surface | High-freq fractal surface without soft blend |
| Sine-tooth silhouette | Strict alternate peak/trough on even gaps, extreme amps |
| “Basically smooth” hill | Over-blur / midpoint-displace after landmarks; judging span alone |
| Oval chamber look | Ellipse stamps for caves — use worm tunnels + noise jitter instead |
| Unreadable wreck blob | Hull buried in dirt with no bow/stern/mast silhouette |

### QA checklist for gen tweaks

- Regenerate several seeds; plot **mask** `surfaceY` (not canvas RGB — sprites/UI fool PIL).
- `bottomAir ≈ 0`; no underground row with huge air% across most columns.
- Modest `caveShare`; coral/wood counts non-zero after feature stamps.
- Skyline irregular (low lag autocorr, uneven peak spacing); span in a moderate band.
- Dump overview + silhouette; **look at the pixels**. Don’t trust vision models on canvas dumps.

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

Regenerate sheets with a small script (Pillow) or edit PNGs in place:

- Cucumber sheet: **frameWidth 48, frameHeight 56**, 4 frames horizontal  
  `0 idle · 1 bob · 2 blink · 3 charge`
- Torpedo: **16×10**, 3 frames  
- After changing frames, keep `preload()` / `createAnims()` in sync in `game.js`.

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
