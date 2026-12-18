const puppeteer=require('/workspace/node_modules/puppeteer-core');
const http=require('http'),fs=require('fs'),path=require('path');
const ROOT='/workspace/repo';
const MIME={'.html':'text/html','.js':'text/javascript','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.json':'application/json'};
(async()=>{
 const srv=http.createServer((rq,rs)=>{const p=path.join(ROOT,decodeURIComponent(rq.url.split('?')[0]));fs.readFile(p,(e,d)=>{if(e){rs.writeHead(404);rs.end('nope');return;}rs.writeHead(200,{'Content-Type':MIME[path.extname(p)]||'application/octet-stream'});rs.end(d);});});
 await new Promise(r=>srv.listen(8895,r));
 const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--mute-audio','--autoplay-policy=no-user-gesture-required']});
 const p=await b.newPage();
 await p.setViewport({width:390,height:844});
 const logs=[];p.on('console',m=>logs.push(m.type()+': '+m.text()));p.on('pageerror',e=>logs.push('PAGEERROR: '+e.message));
 p.on('requestfailed',r=>logs.push('REQFAIL: '+r.url()));
 await p.goto('http://localhost:8895/index.html?slice=1&path=path/spec/tight-corner.json',{waitUntil:'domcontentloaded'});
 await new Promise(r=>setTimeout(r,12000));
 const st=await p.evaluate(()=>{
   const eb=document.getElementById('errBox');
   return {sliceActive:!!(window.SLICE&&SLICE.active), total:window.SLICE?SLICE.total:null,
     segs:window.SLICE&&SLICE.segments?SLICE.segments.length:null,
     err:eb&&!eb.classList.contains('hidden')?eb.textContent:null,
     mode:window.__game?window.__game.state.mode:null};
 });
 console.log(JSON.stringify({st,logs:logs.slice(0,12)},null,1));
 await b.close();srv.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1);});
