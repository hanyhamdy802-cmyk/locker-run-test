// Deterministic recording of the slice: the game is stepped at a fixed dt and
// one screenshot is taken per step, so the recording is the real run at real
// game speed regardless of how slowly headless Chrome can render.
//   node record.js <out.mp4> [fps] [query] [maxSeconds]
const puppeteer = require('/workspace/node_modules/puppeteer-core');
const http = require('http'), fs = require('fs'), path = require('path');
const { spawn } = require('child_process');
const ROOT = '/workspace/repo';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const out = process.argv[2];
  const fps = parseInt(process.argv[3] || '12', 10);
  const query = process.argv[4] || '?slice=1';
  const maxSec = parseFloat(process.argv[5] || '75');
  const srv = http.createServer((rq, rs) => {
    const p = path.join(ROOT, decodeURIComponent(rq.url.split('?')[0]));
    fs.readFile(p, (e, d) => { if (e) { rs.writeHead(404); rs.end(); return; } rs.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' }); rs.end(d); });
  });
  await new Promise(r => srv.listen(8891, r));
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--mute-audio',
      '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const logs = [];
  page.on('console', m => { const t = m.type(); if (t === 'error') logs.push(t + ': ' + m.text()); });
  page.on('pageerror', e => logs.push('PAGEERROR: ' + e.message));
  await page.goto('http://localhost:8891/index.html' + query, { waitUntil: 'networkidle2', timeout: 90000 });
  await page.waitForFunction('window.__game && window.SLICE && SLICE.active', { timeout: 90000 });
  await page.evaluate(() => {
    const g = window.__game;
    window.__manualStep = true;
    try { g.start(); } catch (e) {}
    g.state.mode = 'play';
    const s = document.getElementById('startScr'); if (s) s.classList.add('hidden');
    const h = document.getElementById('hud'); if (h) h.classList.remove('hidden');
  });
  const dir = '/tmp/rec';
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const dt = 1 / fps;
  const frames = [];
  let n = 0, gameT = 0, last = null;
  while (gameT < maxSec) {
    const st = await page.evaluate((dt) => {
      const g = window.__game;
      g.stepLogic(dt);
      g.render();
      const S = window.SLICE, f = S.frame(g.state.dist);
      return { d: +g.state.dist.toFixed(2), y: +g.state.heroY.toFixed(2), gy: S.groundAt(g.state.dist),
        mode: g.state.mode, calls: g.renderer.info.render.calls, seg: f.seg ? f.seg.id : null, h: +f.h.toFixed(2) };
    }, dt);
    const file = path.join(dir, `f${String(n).padStart(5, '0')}.jpg`);
    await page.screenshot({ path: file, type: 'jpeg', quality: 52 });
    n++; gameT += dt; last = st;
    frames.push(st);
    if (st.mode === 'end') break;
  }
  await browser.close(); srv.close();
  const ff = '/opt/instinct/media/bin/ffmpeg';
  await new Promise((res, rej) => {
    const p = spawn(ff, ['-y', '-framerate', String(fps), '-i', path.join(dir, 'f%05d.jpg'),
      '-vf', 'scale=390:-2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '24', out],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', d => err += d);
    p.on('close', c => c === 0 ? res() : rej(new Error(err.slice(-400))));
  });
  // telemetry: the gap, the drop, the descent, the end
  const segs = {};
  frames.forEach(f => { if (f.seg) { segs[f.seg] = segs[f.seg] || { n: 0, minY: 99, maxCalls: 0 }; segs[f.seg].n++; segs[f.seg].minY = Math.min(segs[f.seg].minY, f.y); segs[f.seg].maxCalls = Math.max(segs[f.seg].maxCalls, f.calls); } });
  const gapFrames = frames.filter(f => f.gy === null);
  console.log(JSON.stringify({
    out, frames: n, fps, gameSeconds: +gameT.toFixed(1), final: last,
    segmentsVisited: segs, framesOverGap: gapFrames.length,
    gapSamples: gapFrames.slice(0, 3).map(f => ({ d: f.d, y: f.y })),
    peakCalls: Math.max(...frames.map(f => f.calls)),
    endMode: last && last.mode, logs: logs.slice(0, 6)
  }, null, 1));
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
