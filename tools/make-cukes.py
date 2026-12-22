#!/usr/bin/env python3
"""Draw the sea-cucumber sprite sheets (1 texel = 1 world px). Run from the repo root.

Rows are current lean (see LEANS), columns are frames.

Frames: 0-3 idle sway, 4 blink, 5-6 charge. Feet (tentacle tips) sit on the bottom row.
"""
import math
from PIL import Image

FW, FH, N = 32, 34, 7
LEANS = (-2, -1, 0, 1, 2)  # one sheet row each: how hard the current is pushing
TEAMS = {
    'red': dict(out=(52, 8, 40), dark=(132, 24, 78), mid=(206, 48, 100), light=(255, 112, 130),
                glow=(120, 255, 232), hot=(232, 255, 250)),
    'blue': dict(out=(12, 16, 58), dark=(34, 46, 134), mid=(52, 100, 210), light=(104, 170, 255),
                 glow=(214, 255, 110), hot=(252, 255, 224)),
}
# half-width of the body per row, crown to base: a tall tapered capsule
BODY = [2, 3, 4, 4, 5, 5, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6, 5, 5, 5]
TOP = 7  # first body row


def frame(c, i, lean_amt):
    img = Image.new('RGBA', (FW, FH), (0, 0, 0, 0))
    px = img.load()
    charge = i >= 5
    phase = (i % 4) / 4 * math.tau
    pulse = 1.0 if charge else 0.72 + 0.28 * math.sin(phase)

    def put(x, y, col, a=255):
        x, y = int(round(x)), int(round(y))
        if 0 <= x < FW and 0 <= y < FH:
            px[x, y] = (*col, a)

    def mix(a, b, t):
        return tuple(int(a[k] + (b[k] - a[k]) * t) for k in range(3))

    cx = FW // 2
    squash = 1 if charge else 0

    def bend(r):  # sideways push of body row r: most at the crown, none at the base
        return round(lean_amt * 1.3 * max(0, 1 - r / (len(BODY) - 3)))

    # crown of feeding fronds with glowing tips
    for k, (dx, h) in enumerate([(-3, 4), (-1, 6), (1, 5), (3, 4)]):
        sway = math.sin(phase + k * 1.7) * 1.3
        if charge:
            h += 1
        for s in range(h):
            t = s / h
            put(cx + bend(0) + dx + dx * t * 0.45 + sway * t * t + lean_amt * t * t * 2, TOP + squash - s, mix(c['mid'], c['glow'], t))
        put(cx + bend(0) + dx * 1.45 + sway + lean_amt * 2, TOP + squash - h, c['hot'])

    # body with a gentle lean
    body = {}
    for r, half in enumerate(BODY):
        y = TOP + r + squash
        lean = round(math.sin(phase + r * 0.16) * 0.7 * (1 - r / len(BODY))) + bend(r)
        for x in range(cx - half + lean, cx + half + lean + 1):
            u = (x - (cx + lean)) / (half + 0.5)
            col = c['mid']
            if u < -0.35:
                col = c['light']
            elif u > 0.45:
                col = c['dark']
            if r % 4 == 3 and abs(u) < 0.8:  # soft body rings
                col = mix(col, c['dark'], 0.4)
            body[(x, y)] = col
    for (x, y), col in body.items():
        put(x, y, col)
    for (x, y) in body:
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if (nx, ny) not in body:
                put(nx, ny, c['out'])

    # photophores: two rows of lights that twinkle out of step
    for n, (dx, r) in enumerate([(-4, 10), (4, 9), (-5, 14), (5, 13), (-3, 17), (3, 17), (0, 14), (1, 18)]):
        lit = 1.0 if charge else 0.5 + 0.5 * math.sin(phase + n * 2.1)
        x, y = cx + dx + bend(r), TOP + r + squash
        put(x, y, mix(c['glow'], c['hot'], lit))
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if (nx, ny) in body:
                put(nx, ny, mix(body[(nx, ny)], c['glow'], 0.25 + 0.45 * lit))

    # face
    ey = TOP + 4 + squash
    face = bend(5)
    for ex in (cx - 3 + face, cx + 1 + face):
        if i == 4:
            for dx in range(3):
                put(ex + dx, ey + 2, c['out'])
            continue
        for dx in range(3):
            for dy in range(3):
                put(ex + dx, ey + dy, (245, 252, 255))
        put(ex + (1 if not charge else 2), ey + 1, (8, 10, 24))
        put(ex + (2 if not charge else 2), ey + 2, (8, 10, 24))
    if charge:  # determined brow
        for k in range(3):
            put(cx + face - 3 + k, ey - 2 + (k > 1), c['out'])
            put(cx + face + 3 - k, ey - 2 + (k > 1), c['out'])
    for k in range(3):
        put(cx + face - 1 + k, ey + 5, c['out'])

    # tentacle skirt: roots at the base, curling outward, glowing tips
    base = TOP + len(BODY) - 1 + squash
    for k, (dx, reach) in enumerate([(-5, -7), (-3, -4), (0, -1), (1, 1), (3, 4), (5, 7)]):
        wave = math.sin(phase + k * 1.9) * 1.5
        length = 11
        prev = None
        for s in range(length + 1):
            t = s / length
            x = cx + dx + reach * t + wave * math.sin(t * math.pi) + (reach / 7) * t * t * 1.5 + lean_amt * t * t * 2.2
            y = base + (FH - 1 - base) * min(1, t * 1.35) - max(0, t - 0.75) * 7 * (abs(reach) > 3)
            col = mix(c['dark'], c['glow'], t * t * pulse)
            put(x, y, col)
            if t < 0.4:  # thicker at the root
                put(x + 1, y, col)
            prev = (x, y)
        put(*prev, c['hot'])
    return img


for name, colours in TEAMS.items():
    sheet = Image.new('RGBA', (FW * N, FH * len(LEANS)), (0, 0, 0, 0))
    for row, lean in enumerate(LEANS):
        for i in range(N):
            sheet.paste(frame(colours, i, lean), (i * FW, row * FH))
    sheet.save(f'assets/cuke-{name}.png')
    print('wrote', name, sheet.size)
