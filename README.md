# Gamey

Bioluminescent **sea cucumber** artillery in the browser (Worms-style). Underwater currents, destructible seabed, **4v4** teams with naming. Online via PeerJS room codes, or local hot-seat. Built with **Phaser 4**.

## Play

**Live:** https://gamey-garyburtons-projects.vercel.app/

Or locally:

```bash
python3 -m http.server 8080
# http://127.0.0.1:8080
```

**Lobby**
- **Host room** — share the short code · friend **Join room**
- Name your team + each of 4 cukes · Ready (both) → match
- Or **Local hot-seat** — name both teams, Start

**In match**
- Tap / mouse aim · hold Fire / Space to charge · release to shoot
- Walk: `←` `→` or ⇦ ⇨ (hold) — climbs slopes, falls off ledges
- Aim: `↑` `↓` / `W` `S` raise and lower · `A` `D` / ◀ ▶ rotate · tap to aim
- `Q` / ⚔ cycle weapons
- Pinch / scroll / `+``-` zoom · New map returns to lobby

## Stack

- Phaser 4.3 (Canvas) + PeerJS 1.5
- Pixel cucumber + weapon sheets in `assets/`
- Custom bitmask terrain + ballistics

## Status

4v4 lobby + PeerJS host-authority online. Underwater look: material seabed, swaying flora, voxel debris. Weapons: Torpedo / Depth Charge / Sticky Tubules.

Agents: **[AGENTS.md](./AGENTS.md)**

## Repo

https://github.com/garyburton/gamey
