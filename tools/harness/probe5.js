const puppeteer=require('/workspace/node_modules/puppeteer-core');
const http=require('http'),fs=require('fs'),path=require('path');
const ROOT='/workspace/repo';
const MIME={'.html':'text/html','.js':'text/javascript','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.json':'application/json'};
const TABLE=process.argv[2]||'path/spec/vertical.json';
const DISTS=(process.argv[3]||'70').split(',').map(Number);
(async()=>{
 const srv=http.createServer((rq,rs)=>{const p=path.join(ROOT,decodeURIComponent(rq.url.split('?')[0]));fs.readFile(p,(e,d)=>{if(e){rs.writeHead(404);rs.end('nope');return;}rs.writeHead(200,{'Content-Type':MIME[path.extname(p)]||'application/octet-stream'});rs.end(d);});});
 await new Promise(r=>srv.listen(8898,r));
 const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--mute-audio','--autoplay-policy=no-user-gesture-required']});
 const p=await b.newPage();
 await p.setViewport({width:390,height:844});
 await p.goto('http://localhost:8898/index.html?slice=1&path='+TABLE,{waitUntil:'domcontentloaded'});
 await new Promise(r=>setTimeout(r,10000));
 const out=[];
 for(const d of DISTS){
   await p.evaluate(dd=>{const g=window.__game;try{g.start();}catch(e){}g.state.mode='play';const s=document.getElementById('startScr');if(s)s.classList.add('hidden');g.state.dist=dd;g.state.prevDist=dd;g.state.speed=0;},d);
   await new Promise(r=>setTimeout(r,1500));
   out.push(await p.evaluate(()=>{
     const g=window.__game;
     const n=x=>(typeof x==='number'?+x.toFixed(3):null);
     const cam=g.camera||window.camera;
     const f70=window.SLICE.frame(g.state.dist);
     const f0=window.SLICE.frame(70);
     return {d:n(g.state.dist), speed:n(g.state.speed), mode:g.state.mode,
       frame_now:{x:n(f70.x),y:n(f70.y),z:n(f70.z),seg:f70.seg&&f70.seg.id,t:n(f70.t)},
       frame_70:{x:n(f0.x),y:n(f0.y),z:n(f0.z),seg:f0.seg&&f0.seg.id},
       cam:cam?{x:n(cam.position.x),y:n(cam.position.y),z:n(cam.position.z)}:null,
       camKeys:cam?Object.keys(cam).slice(0,5):null};
   }));
 }
 console.log(JSON.stringify(out,null,1));
 await b.close();srv.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1);});
