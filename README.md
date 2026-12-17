# Gamey

Bioluminescent **sea cucumber** artillery in the browser (Worms-style). Underwater currents, destructible seabed, hot-seat 2 players. Built with **Phaser 4**.

## Play

**Live:** https://gamey-garyburtons-projects.vercel.app/

Or locally:

```bash
python3 -m http.server 8080
# http://127.0.0.1:8080
```

**Controls**
- Tap / mouse aim · hold Fire / Space to charge · release to shoot
- D-pad / `A``D``W``S` aim · nudge buttons · `R` new map
- Pinch / scroll / `+``-` zoom · `0` or ⊡ recenter on active cucumber

## Stack

- Phaser 4.3 (Canvas renderer, camera, particles, sprite-sheet anims)
- Pixel cucumber + torpedo sheets in `assets/`
- Custom bitmask terrain + ballistics (Matter/Arcade don’t give Worms-style diggable dirt)

## Status

Underwater look pass: material terrain (sand/rock/coral/shell beds), swaying seaweed + anemones/shells, shaded voxel debris on digs. Weapons: Torpedo / Depth Charge / Sticky Tubules. PeerJS online later.

Agents working on this repo: see **[AGENTS.md](./AGENTS.md)** (architecture, pitfalls, verify steps).

## Repo

https://github.com/garyburton/gamey
