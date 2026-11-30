/* scaler_sim.mjs - run the graphics-tier watcher from index.html against simulated machines.
   Lifts the code from "const GFX={" to "function initRenderer(){" out of the file, stubs what
   it touches, and feeds it frame times from a model: a GPU that needs `ms` at "high" and
   scales with pixels (res squared) plus a fixed part, on a 60Hz screen where a frame that
   misses the refresh waits for the next one. Prints each machine's tier over two minutes,
   how many tier changes it made and the share of late (judder) frames. 30 Nov 2026.

     node tools/scaler_sim.mjs [index.html]          (git show HEAD:index.html > old.html to compare) */
import fs from 'node:fs';
const src = fs.readFileSync(process.argv[2] || new URL('../index.html', import.meta.url), 'utf8');
const code = src.slice(src.indexOf('const GFX={'), src.indexOf('function initRenderer(){'));
const MACHINES = [
  { name: 'desktop (2 ms at high)', ms: 2 },
  { name: 'mini PC, near the line (19 ms)', ms: 19 },
  { name: 'mini PC, weak iGPU (30 ms)', ms: 30 },
  { name: 'Chromebook, very weak (55 ms)', ms: 55 },
  { name: 'software GL (120 ms)', ms: 120 },
  { name: '30fps battery saver, GPU timer 2 ms', ms: 2, cap: 1000 / 30, timer: true },
  { name: 'mini PC 19 ms, with a GPU timer', ms: 19, timer: true },
];
function run(m, store) {
  const env = { localStorage: { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; } }, location: { search: '' } };
  const f = new Function('localStorage', 'location', 'console', `
    let renderer=null; function resize(){} function tierLook(){} function liveTier(){} function $(){return null;}
    ${code}
    updateDiag=function(){};
    return {GFX, GFX_TIERS, watchFrames, FT};`);
  const g = f(env.localStorage, env.location, { log() { } });
  let t = 0, changes = 0, late = 0, n = 0, last = g.GFX.tier; const trace = [];
  const VS = 1000 / 60;
  while (t < 120000) {
    const res = g.GFX_TIERS[g.GFX.tier].res;
    const cost = m.ms * (0.25 + 0.75 * res * res) * (0.9 + Math.random() * 0.2);
    const dt = Math.max(m.cap || 0, Math.max(1, Math.ceil(cost / VS)) * VS);
    if (m.timer) { g.FT.gpu = cost; g.FT.cpu = 2; }
    g.watchFrames(dt / 1000); t += dt; n++; if (dt > 22) late++;
    if (g.GFX.tier !== last) { changes++; last = g.GFX.tier; trace.push((t / 1000).toFixed(0) + 's ' + last); }
  }
  return { tier: g.GFX.tier, changes, late: (100 * late / n).toFixed(0) + '%', trace: trace.slice(0, 8).join(', ') + (trace.length > 8 ? ' ...' : '') };
}
for (const m of MACHINES) {
  const store = {};
  const a = run(m, store), b = run(m, store);
  console.log(m.name.padEnd(34), 'visit 1:', a.tier.padEnd(7), 'changes', String(a.changes).padStart(3), 'late', a.late.padStart(4), '|', a.trace);
  console.log(''.padEnd(34), 'visit 2:', b.tier.padEnd(7), 'changes', String(b.changes).padStart(3), 'late', b.late.padStart(4));
}
