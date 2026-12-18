const puppeteer = require('/workspace/node_modules/puppeteer-core');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = '/workspace/repo';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json' };
(async () => {
  const srv = http.createServer((rq, rs) => {
    const p = path.join(ROOT, decodeURIComponent(rq.url.split('?')[0]));
    fs.readFile(p, (e, d) => { if (e) { rs.writeHead(404); rs.end('nope'); return; } rs.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' }); rs.end(d); });
  });
  await new Promise(r => srv.listen(8896, r));
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
  const p = await b.newPage();
  await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const logs = []; p.on('pageerror', e => logs.push('ERR ' + e.message));
  await p.goto('http://localhost:8896/index.html?slice=1&path=path/spec/tight-corner.json', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction('window.SLICE && SLICE.active', { timeout: 45000 });
  await p.evaluate(() => {
    const g = window.__game;
    window.__manualStep = true;
    try { g.start(); } catch (e) {}
    g.state.mode = 'play';
    const s = document.getElementById('startScr'); if (s) s.classList.add('hidden');
    const h = document.getElementById('hud'); if (h) h.classList.remove('hidden');
  });
  const out = [];
  for (const d of [30, 40, 46, 52, 62]) {
    const info = await p.evaluate((dd) => {
      const g = window.__game, S = window.SLICE;
      g.state.dist = dd; g.state.prevDist = dd;
      for (let i = 0; i < 6; i++) g.stepLogic(0.05);
      g.render();
      const f = S.frame(g.state.dist);
      return { d: Math.round(g.state.dist), calls: g.renderer.info.render.calls, h: +f.h.toFixed(2), y: +f.y.toFixed(2), seg: f.seg ? f.seg.id : null };
    }, d);
    await p.screenshot({ path: `/workspace/shots/corner/c${String(d).padStart(3, '0')}.png` });
    out.push(info);
  }
  console.log(JSON.stringify({ frames: out, logs: logs.slice(0, 4) }, null, 1));
  await b.close(); srv.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
