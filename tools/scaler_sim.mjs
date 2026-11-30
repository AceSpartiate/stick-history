/* scaler_sim.mjs - run the graphics-tier watcher from index.html against simulated machines.
   Lifts the code from "const GFX={" to "function initRenderer(){" out of the file, stubs what
   it touches, and feeds it frame times from a model: a GPU that needs `ms` at "high" and
   scales with pixels (res squared) plus a fixed part, on a 60Hz screen where a frame that
   misses the refresh waits for the next one. Prints each machine's tier over two minutes,
   how many tier changes it made, the frame rate and the share of UNEVEN frames (longer
   than the one before - judder, which is what reads as choppy). 30 Nov 2026.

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
  { name: 'mini PC 14 ms + video, other screen', ms: 14, busy: 0.9 },
  { name: 'mini PC 24 ms + video, other screen', ms: 24, busy: 0.9, timer: true },
];
/* busy: a video in another window on the same GPU - each frame costs up to (1+busy) times
   as much, at random, as the other window's work lands */
function run(m, store) {
  const env = { localStorage: { getItem: k => store[k] || null, setItem: (k, v) => { store[k] = v; } }, location: { search: '' } };
  const doc = { createElement() { return { getContext() { return null; } }; } };
  const f = new Function('localStorage', 'location', 'console', 'document', `
    let renderer=null; function resize(){} function tierLook(){} function liveTier(){} function $(){return null;}
    ${code}
    updateDiag=function(){};
    return {GFX, GFX_TIERS, watchFrames, FT};`);
  const g = f(env.localStorage, env.location, { log() { } }, doc);
  let t = 0, changes = 0, late = 0, n = 0, last = g.GFX.tier; const trace = [], gaps = [];
  const VS = 1000 / 60;
  while (t < 120000) {
    const res = g.GFX_TIERS[g.GFX.tier].res;
    const cost = m.ms * (0.25 + 0.75 * res * res) * (0.9 + Math.random() * 0.2) * (1 + (m.busy || 0) * Math.random());
    /* a paced tier waits for its second refresh (animate skips the one between) */
    const minV = g.GFX_TIERS[g.GFX.tier].fps ? 2 : 1;
    const dt = Math.max(m.cap || 0, Math.max(minV, Math.ceil(cost / VS)) * VS);
    if (m.timer) { g.FT.gpu = cost; g.FT.cpu = 2; }
    g.watchFrames(dt / 1000); t += dt; n++;
    /* judder: a frame longer than the one before it - uneven, whatever the rate */
    if (gaps.length && dt > gaps[gaps.length - 1] + 1) late++; gaps.push(dt);
    if (g.GFX.tier !== last) { changes++; last = g.GFX.tier; trace.push((t / 1000).toFixed(0) + 's ' + last); }
  }
  return { tier: g.GFX.tier, changes, late: (100 * late / n).toFixed(0) + '%', fps: (1000 * n / t).toFixed(0), trace: trace.slice(0, 8).join(', ') + (trace.length > 8 ? ' ...' : '') };
}
for (const m of MACHINES) {
  const store = {};
  const a = run(m, store), b = run(m, store);
  console.log(m.name.padEnd(37), 'visit 1:', a.tier.padEnd(7), 'changes', String(a.changes).padStart(3), 'uneven', a.late.padStart(4), 'fps', a.fps.padStart(3), '|', a.trace);
  console.log(''.padEnd(37), 'visit 2:', b.tier.padEnd(7), 'changes', String(b.changes).padStart(3), 'uneven', b.late.padStart(4), 'fps', b.fps.padStart(3));
}
