// node tools/check-terrain.js [N] — sanity gates over N seeds
const T = require('../terrain.js');
const W = 960, H = 540;
const N = +(process.argv[2] || 40);
const count = {}, sealed = [];
let spawnMin = 99, topMin = 999, bottomAir = 0, rerolls = 0, slow = 0;
for (let n = 1; n <= N; n++) {
  const t0 = Date.now();
  const t = T.generate(n * 7919, W, H);
  slow = Math.max(slow, Date.now() - t0);
  for (const k of [t.themeName, ...t.kinds]) count[k] = (count[k] || 0) + 1;
  if (t.reach < 0.6) sealed.push([n * 7919, +t.reach.toFixed(2)]);
  if (t.attempts > 1) rerolls++;
  const tops = T.surface(t);
  let spots = 0, last = -100;
  for (let x = 48; x < W - 48; x += 3) {
    const win = tops.slice(x - 7, x + 8);
    if (Math.max(...win) - Math.min(...win) <= 12 && tops[x] > 90 && tops[x] < H - 65 && x - last >= 70) { spots++; last = x; }
  }
  spawnMin = Math.min(spawnMin, spots);
  topMin = Math.min(topMin, ...tops);
  for (let x = 0; x < W; x++) for (let y = H - 12; y < H; y++) if (!t.mask[y * W + x]) bottomAir++;
}
console.log('seeds', N, '| sealed caves', sealed.length, JSON.stringify(sealed.slice(0, 5)), '| rerolled', rerolls);
console.log('min spawn spots', spawnMin, '| highest surface y', topMin, '| bottom air', bottomAir, '| slowest gen ms', slow);
console.log(JSON.stringify(count));
