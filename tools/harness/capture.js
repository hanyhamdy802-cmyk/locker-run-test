// LOCKER RUN capture harness: serves the repo, drives the game, captures frames
// and draw-call numbers, and records a run to mp4 through CDP screencast.
//
//   node capture.js frames <outdir> <dist,dist,...> [settleMs] [query]
//   node capture.js video  <out.mp4>  [query] [seconds]
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('/workspace/node_modules/puppeteer-core');

const ROOT = '/workspace/repo';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.css': 'text/css' };

function serve(port) {
  return new Promise(res => {
    const srv = http.createServer((req, rq) => {
      const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
      fs.readFile(p, (e, d) => {
        if (e) { rq.writeHead(404); rq.end('no'); return; }
        rq.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
        rq.end(d);
      });
    });
    srv.listen(port, () => res(srv));
  });
}

async function open(port, query, w = 390, h = 844) {
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--mute-audio',
      '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
      '--autoplay-policy=no-user-gesture-required', `--window-size=${w},${h}`]
  });
  const page = await browser.newPage();
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const logs = [];
  page.on('console', m => { const t = m.type(); if (t === 'error' || t === 'warning') logs.push(t + ': ' + m.text()); });
  page.on('pageerror', e => logs.push('PAGEERROR: ' + e.message));
  await page.goto(`http://localhost:${port}/index.html${query || ''}`, { waitUntil: 'networkidle2', timeout: 90000 });
  await page.waitForFunction('window.__game && window.__game.state && window.__game.scene', { timeout: 90000 });
  return { browser, page, logs };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const mode = process.argv[2];
  const port = 8800 + Math.floor(Math.random() * 150);
  const srv = await serve(port);
  try {
    if (mode === 'frames') {
      const outdir = process.argv[3];
      const dists = (process.argv[4] || '0').split(',').map(Number);
      const settle = parseInt(process.argv[5] || '2200', 10);
      const query = process.argv[6] || '?demo=1';
      fs.mkdirSync(outdir, { recursive: true });
      const { browser, page, logs } = await open(port, query);
      const rows = [];
      for (const d of dists) {
        await page.evaluate(dd => {
          const g = window.__game;
          if (g.state.mode !== 'play') { try { g.start(); } catch (e) {} }
          g.state.mode = 'play';
          const s = document.getElementById('startScr'); if (s) s.classList.add('hidden');
          g.state.dist = dd; g.state.prevDist = dd;
        }, d);
        await sleep(settle);
        const info = await page.evaluate(() => {
          const g = window.__game, r = g.renderer.info.render;
          return { dist: Math.round(g.state.dist), calls: r.calls, tris: r.triangles };
        });
        const f = path.join(outdir, `d${String(Math.round(d)).padStart(4, '0')}.png`);
        await page.screenshot({ path: f });
        rows.push({ ...info, file: f });
      }
      console.log(JSON.stringify({ frames: rows, logs: logs.slice(0, 25) }, null, 1));
      await browser.close();
    } else if (mode === 'video') {
      const out = process.argv[3];
      const query = process.argv[4] || '?demo=1';
      const secs = parseFloat(process.argv[5] || '20');
      const fps = 30;
      const { browser, page, logs } = await open(port, query);
      await page.evaluate(() => {
        const g = window.__game;
        try { g.start(); } catch (e) {}
        g.state.mode = 'play';
        const s = document.getElementById('startScr'); if (s) s.classList.add('hidden');
        const h = document.getElementById('hud'); if (h) h.classList.remove('hidden');
      });
      const client = await page.createCDPSession();
      const dir = '/tmp/screencast';
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      let n = 0;
      client.on('Page.screencastFrame', async ev => {
        const file = path.join(dir, `f${String(n++).padStart(5, '0')}.jpg`);
        fs.writeFileSync(file, Buffer.from(ev.data, 'base64'));
        try { await client.send('Page.screencastFrameAck', { sessionId: ev.sessionId }); } catch (e) {}
      });
      await client.send('Page.startScreencast', { format: 'jpeg', quality: 82, maxWidth: 390, maxHeight: 844, everyNthFrame: 1 });
      const t0 = Date.now();
      const samples = [];
      while (Date.now() - t0 < secs * 1000) {
        await sleep(500);
        samples.push(await page.evaluate(() => {
          const g = window.__game, r = g.renderer.info.render;
          return { d: Math.round(g.state.dist), c: r.calls, y: +g.state.heroY.toFixed(2), m: g.state.mode };
        }));
      }
      await client.send('Page.stopScreencast');
      await browser.close();
      const ff = '/opt/instinct/media/bin/ffmpeg';
      await new Promise((res, rej) => {
        const p = spawn(ff, ['-y', '-framerate', String(fps), '-i', path.join(dir, 'f%05d.jpg'),
          '-vf', 'scale=390:-2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '23', out],
          { stdio: ['ignore', 'ignore', 'pipe'] });
        let err = ''; p.stderr.on('data', d => err += d);
        p.on('close', c => c === 0 ? res() : rej(new Error(err.slice(-500))));
      });
      console.log(JSON.stringify({ out, frames: n, samples, logs: logs.slice(0, 25) }, null, 1));
    }
  } finally { srv.close(); }
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
