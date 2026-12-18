const puppeteer = require('/workspace/node_modules/puppeteer-core');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = '/workspace/repo';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json' };
(async () => {
  const srv = http.createServer((rq, rs) => {
    const p = path.join(ROOT, decodeURIComponent(rq.url.split('?')[0]));
    fs.readFile(p, (e, d) => { if (e) { rs.writeHead(404); rs.end(); return; } rs.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' }); rs.end(d); });
  });
  await new Promise(r => srv.listen(8899, r));
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio'] });
  const page = await b.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const logs = []; page.on('console', m => logs.push(m.type() + ': ' + m.text())); page.on('pageerror', e => logs.push('ERR: ' + e.message));
  await page.goto('http://localhost:8899/index.html?slice=1', { waitUntil: 'networkidle2' });
  await page.waitForFunction('window.__game && window.SLICE && SLICE.active', { timeout: 60000 });
  const dists = JSON.parse(process.argv[2] || '[475]');
  for (const d of dists) {
    const out = await page.evaluate(async (dd) => {
      const g = window.__game, S = window.SLICE;
      if (g.state.mode !== 'play') g.start();
      g.state.dist = dd; g.state.prevDist = dd;
      await new Promise(r => setTimeout(r, 900));
      const cam = g.camera, hero = g.heroGroup;
      const byName = {};
      g.scene.traverse(o => { if (o.isMesh && o.visible) { const n = o.name || '(unnamed)'; const p = o.parent && o.parent.name; const k = p ? p + '/' + n : n; byName[k] = (byName[k] || 0) + 1; } });
      const f = S.frame(g.state.dist);
      return {
        dist: Math.round(g.state.dist), calls: g.renderer.info.render.calls,
        cam: [+cam.position.x.toFixed(2), +cam.position.y.toFixed(2), +cam.position.z.toFixed(2)],
        hero: [+hero.position.x.toFixed(2), +hero.position.y.toFixed(2), +hero.position.z.toFixed(2)],
        ground: S.groundAt(g.state.dist),
        frame: { y: +f.y.toFixed(2), h: +f.h.toFixed(2), w: +f.w.toFixed(2) },
        visibleMeshes: byName, report: S.report()
      };
    }, d);
    console.log(JSON.stringify(out));
  }
  console.log('LOGS ' + JSON.stringify(logs.slice(0, 10)));
  await b.close(); srv.close();
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
