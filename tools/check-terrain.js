// node tools/check-terrain.js [N]
// For N seeds: how much of each hollow can a cuke (r=9) reach from open water? plus sanity gates
const T = require('../terrain.js');
const W = 960, H = 540, R = 8;
const N = +(process.argv[2] || 40);
const disk = [];
for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) if (x * x + y * y <= R * R) disk.push([x, y]);
const sealed = [], stats = { caveFrac: [], spawnable: [], floating: 0, bottomAir: 0, maxTopY: 999 };
for (let n = 1; n <= N; n++) {
  const t = T.generate(n * 7919, W, H);
  const { mask, back } = t;
  const free = new Uint8Array(W * H);
  for (let y = R; y < H - R; y++) for (let x = R; x < W - R; x++) {
    let ok = 1;
    for (const [dx, dy] of disk) if (mask[(y + dy) * W + x + dx]) { ok = 0; break; }
    free[y * W + x] = ok;
  }
  const seen = new Uint8Array(W * H), st = [20 * W + 480]; seen[st[0]] = 1;
  while (st.length) { const i = st.pop(); for (const j of [i - 1, i + 1, i - W, i + W]) if (free[j] && !seen[j]) { seen[j] = 1; st.push(j); } }
  let cave = 0, reach = 0, solid = 0;
  for (let i = 0; i < W * H; i++) { if (back[i] === 1) cave++; if (mask[i]) solid++; }
  // cave pixels within R of a reachable cuke centre
  const cov = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (seen[i]) { const x = i % W, y = (i / W) | 0; for (const [dx, dy] of disk) cov[(y + dy) * W + x + dx] = 1; }
  for (let i = 0; i < W * H; i++) if (back[i] === 1 && cov[i]) reach++;
  const f = cave ? reach / cave : 0;
  if (f < 0.6) sealed.push([n * 7919, +f.toFixed(2), cave, t.kinds.join(',')]);
  stats.caveFrac.push(cave);
  const tops = T.surface(t);
  let spots = 0, last = -100;
  for (let x = 48; x < W - 48; x += 3) {
    const win = tops.slice(x - 7, x + 8);
    if (Math.max(...win) - Math.min(...win) <= 12 && tops[x] > 90 && tops[x] < H - 65 && x - last >= 70) { spots++; last = x; }
  }
  stats.spawnable.push(spots);
  stats.maxTopY = Math.min(stats.maxTopY, ...tops);
  for (let x = 0; x < W; x++) for (let y = H - 12; y < H; y++) if (!mask[y * W + x]) stats.bottomAir++;
}
console.log('sealed', sealed.length, '/', N, JSON.stringify(sealed.slice(0, 8)));
console.log('cave px min/max', Math.min(...stats.caveFrac), Math.max(...stats.caveFrac),
  '| spawn spots min', Math.min(...stats.spawnable), '| highest surface y', stats.maxTopY, '| bottom air', stats.bottomAir);
