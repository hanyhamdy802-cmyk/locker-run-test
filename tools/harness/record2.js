// Record the slice deterministically: k update steps of 0.05 s per captured
// frame, frames read straight off the canvas as JPEG data URLs, then encoded.
//   node record2.js <out.mp4> [kSteps] [query] [gameSeconds]
const puppeteer = require('/workspace/node_modules/puppeteer-core');
const http = require('http'), fs = require('fs'), path = require('path');
const { spawn } = require('child_process');
const ROOT = '/workspace/repo';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json' };

(async () => {
  const out = process.argv[2];
  const k = parseInt(process.argv[3] || '2', 10);
  const query = process.argv[4] || '?slice=1';
  const maxGame = parseFloat(process.argv[5] || '64');
  const srv = http.createServer((rq, rs) => {
    const p = path.join(ROOT, decodeURIComponent(rq.url.split('?')[0]));
    fs.readFile(p, (e, d) => { if (e) { rs.writeHead(404); rs.end(); return; } rs.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' }); rs.end(d); });
  });
  await new Promise(r => srv.listen(8893, r));
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--mute-audio',
      '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const logs = [];
  page.on('pageerror', e => logs.push('PAGEERROR: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') logs.push('error: ' + m.text()); });
  await page.goto('http://localhost:8893/index.html' + query, { waitUntil: 'networkidle2', timeout: 90000 });
  await page.waitForFunction('window.__game && window.SLICE && SLICE.active', { timeout: 90000 });
  await page.evaluate(() => {
    const g = window.__game;
    window.__manualStep = true;
    try { g.start(); } catch (e) {}
    g.state.mode = 'play';
    const s = document.getElementById('startScr'); if (s) s.classList.add('hidden');
    const h = document.getElementById('hud'); if (h) h.classList.remove('hidden');
  });
  const dir = '/tmp/rec2';
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  let n = 0, tele = [];
  while (true) {
    const r = await page.evaluate((k) => {
      const g = window.__game, S = window.SLICE;
      for (let i = 0; i < k; i++) g.stepLogic(0.05);
      g.render();
      const f = S.frame(g.state.dist);
      return {
        d: +g.state.dist.toFixed(1), y: +g.state.heroY.toFixed(2), gy: S.groundAt(g.state.dist),
        seg: f.seg ? f.seg.id : null, mode: g.state.mode, calls: g.renderer.info.render.calls
      };
    }, k);
    await page.screenshot({ path: path.join(dir, `f${String(n).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 55, captureBeyondViewport: false });
    n++; tele.push({ d: r.d, y: r.y, gy: r.gy, seg: r.seg, calls: r.calls, mode: r.mode });
    if (r.d >= maxGame - 0.5 || r.mode === 'end' || Date.now() - t0 > 58000) break;
  }
  const elapsed = (Date.now() - t0) / 1000;
  await browser.close(); srv.close();
  const fps = 1 / (0.05 * k);
  const ff = '/opt/instinct/media/bin/ffmpeg';
  await new Promise((res, rej) => {
    const p = spawn(ff, ['-y', '-framerate', String(fps), '-i', path.join(dir, 'f%05d.jpg'),
      '-vf', 'scale=390:-2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-crf', '26', out],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', d => err += d);
    p.on('close', c => c === 0 ? res() : rej(new Error(err.slice(-300))));
  });
  const bySeg = {};
  tele.forEach(t => { if (!t.seg) return; bySeg[t.seg] = bySeg[t.seg] || { frames: 0, maxCalls: 0, minY: 9 }; bySeg[t.seg].frames++; bySeg[t.seg].maxCalls = Math.max(bySeg[t.seg].maxCalls, t.calls); bySeg[t.seg].minY = Math.min(bySeg[t.seg].minY, t.y); });
  console.log(JSON.stringify({
    out, frames: n, fps, gameSeconds: +(tele[tele.length - 1].d).toFixed(1), elapsed: +elapsed.toFixed(1),
    msPerFrame: +(elapsed * 1000 / n).toFixed(0),
    startedAt: tele[0].d, endedAt: tele[tele.length - 1].d,
    segments: bySeg,
    gapFrames: tele.filter(t => t.gy === null).length,
    peakCalls: Math.max(...tele.map(t => t.calls)),
    lastMode: tele[tele.length - 1].mode, logs: logs.slice(0, 5)
  }, null, 1));
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
