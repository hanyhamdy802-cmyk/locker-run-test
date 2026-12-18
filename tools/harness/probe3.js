const puppeteer=require('/workspace/node_modules/puppeteer-core');
const http=require('http'),fs=require('fs'),path=require('path');
const ROOT='/workspace/repo';
const MIME={'.html':'text/html','.js':'text/javascript','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.json':'application/json'};
const TABLE=process.argv[2]||'path/spec/vertical.json';
const DISTS=(process.argv[3]||'60').split(',').map(Number);
(async()=>{
 const srv=http.createServer((rq,rs)=>{const p=path.join(ROOT,decodeURIComponent(rq.url.split('?')[0]));fs.readFile(p,(e,d)=>{if(e){rs.writeHead(404);rs.end('nope');return;}rs.writeHead(200,{'Content-Type':MIME[path.extname(p)]||'application/octet-stream'});rs.end(d);});});
 await new Promise(r=>srv.listen(8896,r));
 const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--mute-audio','--autoplay-policy=no-user-gesture-required']});
 const p=await b.newPage();
 await p.setViewport({width:390,height:844});
 const logs=[];p.on('console',m=>logs.push(m.type()+': '+m.text()));p.on('pageerror',e=>logs.push('PAGEERROR: '+e.message));
 await p.goto('http://localhost:8896/index.html?slice=1&path='+TABLE,{waitUntil:'domcontentloaded'});
 await new Promise(r=>setTimeout(r,10000));
 const out=[];
 for(const d of DISTS){
   await p.evaluate(dd=>{const g=window.__game;try{g.start();}catch(e){}g.state.mode='play';const s=document.getElementById('startScr');if(s)s.classList.add('hidden');g.state.dist=dd;g.state.prevDist=dd;},d);
   await new Promise(r=>setTimeout(r,1200));
   out.push(await p.evaluate(()=>{
     const g=window.__game;
     const n=x=>(typeof x==='number'?+x.toFixed(2):null);
     let fr=null; try{fr=(window.SLICE&&SLICE.frame)?SLICE.frame(g.state.dist):null;}catch(e){}
     let pose=null; try{pose=g.pose();}catch(e){}
     return {d:Math.round(g.state.dist), frameY:fr?n(fr.y):null, w:fr?n(fr.w):null,
       seg:fr&&fr.seg?fr.seg.id:null, poseY:pose?n(pose.y):null,
       poseKeys:pose?Object.keys(pose).slice(0,12):null,
       sliceKeys:window.SLICE?Object.keys(SLICE).slice(0,24):null,
       calls:g.renderer.info.render.calls};
   }));
 }
 console.log(JSON.stringify({out,logs:logs.slice(0,8)},null,1));
 await b.close();srv.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1);});
