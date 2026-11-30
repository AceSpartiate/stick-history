/* perf_probe.mjs - measure where the frame time goes, chapter by chapter.
   Launches its own headless Chrome (separate profile, --mute-audio, real GPU via ANGLE),
   loads the game from the dev server, enters each chapter, skips to free roam, and records:
     - frame intervals (p50 / p95 / p99, frames over 33 ms and 50 ms)
     - JS time per frame in each update*() system and in renderer.render
     - render time with a GPU sync (readPixels), so a fill-bound frame shows up
     - draw calls and triangles; the CPU profile's top self-time functions
   Silent: no audio leaves the machine. 30 Nov 2026.

     node tools/perf_probe.mjs [--port 8123] [--cpu 4] [--tier high|medium|low] [--secs 6]
            [--only ch1,ch15] [--walk] [--out file.json]

   --cpu N throttles the CPU N times (4 is a fair school Chromebook). The adaptive tier is
   locked for the run so two builds are compared on the same pixels. */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const A = process.argv.slice(2);
const arg = (k, d) => { const i = A.indexOf('--' + k); return i < 0 ? d : (A[i + 1] && !A[i + 1].startsWith('--') ? A[i + 1] : true); };
const PORT = +arg('port', 8123), CPU = +arg('cpu', 1), TIER = arg('tier', 'high'), SECS = +arg('secs', 6);
const WALK = !!arg('walk', false), OUT = arg('out', null);
const ONLY = arg('only', null);
const CHS = ONLY ? String(ONLY).split(',') : Array.from({ length: 15 }, (_, i) => 'ch' + (i + 1));
const W = +arg('w', 1600), H = +arg('h', 900);
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(p => fs.existsSync(p));
const DBG = 9300 + Math.floor(Math.random() * 400);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'shperf-'));
const ch = spawn(CHROME, ['--headless=new', '--remote-debugging-port=' + DBG, '--user-data-dir=' + prof,
  '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-angle='+arg('angle','d3d11'), ...(arg('angle','d3d11')==='swiftshader'?['--enable-unsafe-swiftshader']:['--enable-gpu']),
  '--ignore-gpu-blocklist', ...(arg('uncap',false)?['--disable-gpu-vsync','--disable-frame-rate-limit']:[]), '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows', '--window-size=' + W + ',' + H, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, id = 0; const pend = new Map();
function send(method, params = {}) { return new Promise((res, rej) => { const i = ++id; pend.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); }); }
async function ev(expr, timeout = 120000) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 600));
  return r.result.value;
}
async function main() {
  let list;
  for (let k = 0; k < 50; k++) { try { list = await (await fetch(`http://127.0.0.1:${DBG}/json/list`)).json(); if (list.length) break; } catch (e) { } await sleep(200); }
  const page = list.find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.method === 'Runtime.exceptionThrown') console.log('PAGE ERROR:', (d.params.exceptionDetails.exception && d.params.exceptionDetails.exception.description || d.params.exceptionDetails.text).slice(0, 300), '@' + d.params.exceptionDetails.lineNumber); if (d.id && pend.has(d.id)) { const p = pend.get(d.id); pend.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); } };
  await send('Runtime.enable'); await send('Page.enable'); await send('Profiler.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  if (CPU > 1) await send('Emulation.setCPUThrottlingRate', { rate: CPU });
  /* --init JS runs before the page's own scripts (e.g. force antialias off); --exp JS runs after each
     chapter is entered, before measuring. Both are for experiments, never for a baseline. */
  if (arg('init', null)) await send('Page.addScriptToEvaluateOnNewDocument', { source: String(arg('init')) });
  await send('Page.navigate', { url: `http://localhost:${PORT}/${arg('page','index.html')}${arg('query','')}` });
  for (let k = 0; k < 100; k++) { await sleep(300); try { if (await ev('typeof beginWorld==="function"&&document.readyState==="complete"')) break; } catch (e) { } }
  await sleep(1500);
  const gpu = await ev(`(function(){try{const c=document.createElement('canvas').getContext('webgl');const e=c.getExtension('WEBGL_debug_renderer_info');return e?c.getParameter(e.UNMASKED_RENDERER_WEBGL):c.getParameter(c.RENDERER);}catch(e){return String(e)}})()`);
  console.log('gpu:', gpu, '| cpu x' + CPU, '| tier', TIER, '|', W + 'x' + H);
  if (arg('drill', null)) {
    /* --drill: play the chapters through tools/voice_drill.js (silent) and report page errors
       and unrecorded lines, instead of measuring */
    const only = ONLY ? JSON.stringify(CHS) : 'null';
    await ev(`window.DRILL_ONLY=${only};fetch('tools/voice_drill.js').then(r=>r.text()).then(eval);true`);
    const t0 = Date.now();
    for (;;) {
      await sleep(5000);
      const d = await ev('window.DRILL?{log:DRILL.log.slice(),miss:DRILL.miss.length,errs:DRILL.errs.slice()}:null');
      if (d && d.log.length && /ALL DONE/.test(d.log[d.log.length - 1])) {
        console.log('drill done in', Math.round((Date.now() - t0) / 1000) + 's');
        console.log(d.log.join(String.fromCharCode(10))); console.log('misses', d.miss, '| errors', d.errs.length); d.errs.forEach(e => console.log('  ERR', e));
        if (d.miss) console.log(JSON.stringify(await ev('DRILL.miss'), null, 0).slice(0, 2000));
        break;
      }
      if (Date.now() - t0 > 40 * 60000) { console.log('drill TIMEOUT', JSON.stringify(d).slice(0, 800)); break; }
    }
    return;
  }
  await ev(PAGE_SETUP);
  const results = [];
  for (const c of CHS) {
    const t0 = Date.now();
    let r;
    try {
      const enter = await ev(`__perfEnter(${JSON.stringify(c)})`, 180000);
      if (arg('exp', null)) await ev(String(arg('exp')));
      if (arg('shot', null)) { await sleep(400); const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }); fs.writeFileSync(path.join(String(arg('shot')), c + (arg('tag', '') ? '_' + arg('tag') : '') + '.jpg'), Buffer.from(data, 'base64')); }
      if (arg('anatomy', null)) { console.log(c, JSON.stringify(await ev(fs.readFileSync(String(arg('anatomy')), 'utf8')), null, 1)); continue; }
      if (arg('trace', null)) {
        /* the browser's own frame work - style, layout, paint, compositing, GC - which a JS
           profile shows only as "(program)" */
        const evs = []; const onTr = m => { const d = JSON.parse(m.data); if (d.method === 'Tracing.dataCollected') evs.push(...d.params.value); };
        ws.addEventListener('message', onTr);
        const done = new Promise(r => { const f = m => { if (JSON.parse(m.data).method === 'Tracing.tracingComplete') { ws.removeEventListener('message', f); r(); } }; ws.addEventListener('message', f); });
        await send('Tracing.start', { categories: 'devtools.timeline,v8,blink,cc,gpu,disabled-by-default-devtools.timeline', transferMode: 'ReportEvents' });
        await ev(`(async()=>{${WALK ? 'moveVec.x=0.3;moveVec.y=-1;' : ''}await new Promise(r=>setTimeout(r,3000));moveVec.x=0;moveVec.y=0;})()`);
        await send('Tracing.end'); await done; ws.removeEventListener('message', onTr);
        const main = new Map(); for (const e of evs) if (e.name === 'thread_name' && e.args && e.args.name === 'CrRendererMain') main.set(e.pid + ':' + e.tid, 1);
        const agg = {}; for (const e of evs) { if (e.ph !== 'X' || !main.has(e.pid + ':' + e.tid)) continue; agg[e.name] = (agg[e.name] || 0) + (e.dur || 0) / 1000; }
        console.log(c, 'renderer main thread ms over 3s:', Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 18).map(([k, v]) => k + ' ' + v.toFixed(0)).join(' | '));
      }
      await send('Profiler.setSamplingInterval', { interval: 500 });
      await send('Profiler.start');
      r = await ev(`__perfRun(${SECS},${WALK},${JSON.stringify(TIER)})`, 180000);
      const { profile } = await send('Profiler.stop');
      r.enter = enter; r.top = topSelf(profile, 14);
    } catch (e) { r = { err: String(e).slice(0, 400) }; }
    r.ch = c; r.wall = Date.now() - t0; results.push(r);
    line(r);
  }
  if (OUT) fs.writeFileSync(OUT, JSON.stringify({ gpu, cpu: CPU, tier: TIER, w: W, h: H, walk: WALK, results }, null, 1));
}
function topSelf(p, n) {
  const self = new Map(), byId = new Map(p.nodes.map(x => [x.id, x]));
  const dt = p.timeDeltas; let tot = 0;
  for (let i = 0; i < p.samples.length; i++) {
    const nd = byId.get(p.samples[i]); const f = nd.callFrame;
    const k = (f.functionName || '(anon)') + ':' + (f.lineNumber + 1);
    self.set(k, (self.get(k) || 0) + (dt[i] || 0)); tot += dt[i] || 0;
  }
  return [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, +(100 * v / tot).toFixed(1)]);
}
function line(r) {
  if (r.err) { console.log(r.ch, 'ERROR', r.err); return; }
  const sys = Object.entries(r.sys).filter(e => e[1] >= 0.05).sort((a, b) => b[1] - a[1]).slice(0, 8).map(e => e[0].replace(/^update/, '') + ' ' + e[1].toFixed(2)).join(', ');
  console.log(`${r.ch.padEnd(5)} frames ${r.n} p50 ${r.p50} p95 ${r.p95} p99 ${r.p99} >33:${r.over33} >50:${r.over50} | js ${r.js.toFixed(2)}ms render ${r.render.toFixed(2)} gpu ${r.gpu.toFixed(2)} sync ${r.sync.toFixed(2)} | draws ${r.calls} tris ${r.tris} objs ${r.objs} | heap ${r.heap}MB | enter ${r.enter}ms`);
  console.log('      sys/frame ms: ' + sys);
  console.log('      top self: ' + r.top.slice(0, 8).map(t => t[0] + ' ' + t[1] + '%').join(' | '));
}
/* ---- in the page ---- */
const PAGE_SETUP = `(function(){
  try{const P=HTMLMediaElement.prototype;if(!P.__m){P.__m=P.play;P.play=function(){this.muted=true;this.volume=0;return P.__m.apply(this,arguments);};}}catch(e){}
  try{speechSynthesis.cancel();speechSynthesis.speak=function(){};}catch(e){}
  try{if(typeof S!=="undefined"&&S)S.musicOn=false;}catch(e){}
  try{saveGame=function(){};checkpoint=function(){};}catch(e){}
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const on=id=>{const e=document.getElementById(id);return e&&e.classList.contains('on');};
  async function cont(){for(let k=0;k<20;k++){
    if(on('mResult')){document.getElementById('resBtn').click();await sleep(300);continue;}
    if(typeof CS!=="undefined"&&CS.active){document.getElementById('cineSkip').click();await sleep(400);continue;}
    if(on('mBoard')){document.getElementById('boardClose').click();await sleep(250);continue;}
    break;}}
  window.__perfEnter=async function(c){
    const t=performance.now();
    if(typeof closeAllModals==="function")closeAllModals();
    beginWorld(c);
    const built=performance.now()-t;
    await sleep(1800);await cont();await sleep(600);await cont();
    try{closeAllModals();setPaused(false);}catch(e){}
    return Math.round(built);
  };
  window.__perfRun=async function(secs,walk,tier){
    /* lock the tier */
    if(!window.__wf0)window.__wf0=watchFrames;
    if(tier!=="auto"){try{setTier(tier);}catch(e){}
      watchFrames=function(){};}
    const names=Object.keys(window).filter(n=>/^update[A-Z]/.test(n)&&typeof window[n]==="function").concat(["strayCheck"]);
    const acc={},orig={};
    for(const n of names){const f=window[n];orig[n]=f;acc[n]=0;
      window[n]=function(){const t=performance.now();try{return f.apply(this,arguments);}finally{acc[n]+=performance.now()-t;}};}
    const R=renderer, r0=R.render, gl=R.getContext(), px=new Uint8Array(4);
    let rT=0,sT=0,sync=false,calls=0,tris=0,nR=0;
    const tq=gl.getExtension&&gl.getExtension("EXT_disjoint_timer_query_webgl2");let gq=null,gT=0,gN=0;
    R.render=function(){
      if(tq&&gq&&gl.getQueryParameter(gq,gl.QUERY_RESULT_AVAILABLE)){if(!gl.getParameter(tq.GPU_DISJOINT_EXT)){gT+=gl.getQueryParameter(gq,gl.QUERY_RESULT)/1e6;gN++;}gl.deleteQuery(gq);gq=null;}
      const qq=(tq&&!gq&&!sync)?gl.createQuery():null;if(qq)gl.beginQuery(tq.TIME_ELAPSED_EXT,qq);
      const t=performance.now();r0.apply(this,arguments);const t1=performance.now();rT+=t1-t;
      if(qq){gl.endQuery(tq.TIME_ELAPSED_EXT);gq=qq;}
      if(sync){gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px);sT+=performance.now()-t;}
      calls+=R.info.render.calls;tris+=R.info.render.triangles;nR++;};
    const a0=window.animate;let aT=0;
    window.animate=function(){const t=performance.now();try{return a0.apply(this,arguments);}finally{aT+=performance.now()-t;}};
    if(walk){moveVec.x=0.3;moveVec.y=-1;}
    /* phase A: natural frames */
    const iv=[];let last=performance.now(),go=true;
    (function tick(){if(!go)return;const n=performance.now();iv.push(n-last);last=n;requestAnimationFrame(tick);})();
    await sleep(secs*1000);go=false;
    const nA=nR, jsA=aT, rA=rT, cA=calls, tA=tris;
    const sysA={};for(const n of names)sysA[n]=acc[n];
    /* phase B: GPU-synced render time */
    sync=true;const nB0=nR;sT=0;await sleep(1500);sync=false;const nB=nR-nB0;
    if(walk){moveVec.x=0;moveVec.y=0;}
    for(const n of names)window[n]=orig[n];R.render=r0;window.animate=a0;watchFrames=window.__wf0;
    iv.shift();const s=iv.slice().sort((a,b)=>a-b),q=p=>+(s[Math.min(s.length-1,Math.floor(p*s.length))]||0).toFixed(1);
    const sys={};for(const n in sysA)sys[n]=sysA[n]/Math.max(1,nA);
    let objs=0;scene.traverse(()=>objs++);
    return {n:iv.length,p50:q(.5),p95:q(.95),p99:q(.99),over33:iv.filter(x=>x>33.4).length,over50:iv.filter(x=>x>50).length,
      js:(jsA-rA)/Math.max(1,nA),gpu:tq?(gN?gT/gN:-1):-2,render:rA/Math.max(1,nA),sync:sT/Math.max(1,nB),calls:Math.round(cA/Math.max(1,nA)),
      tris:Math.round(tA/Math.max(1,nA)),objs,sys,tierNow:GFX.tier,canvas:R.domElement.width+"x"+R.domElement.height,
      heap:performance.memory?Math.round(performance.memory.usedJSHeapSize/1048576):-1};
  };
  return true;
})()`;
main().catch(e => { console.error(e); }).finally(() => { try { ws && ws.close(); } catch (e) { } ch.kill(); setTimeout(() => { try { fs.rmSync(prof, { recursive: true, force: true }); } catch (e) { } process.exit(0); }, 800); });
