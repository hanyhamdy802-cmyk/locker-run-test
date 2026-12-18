const puppeteer=require('/workspace/node_modules/puppeteer-core');
const http=require('http'),fs=require('fs'),path=require('path');
const ROOT='/workspace/repo';
const MIME={'.html':'text/html','.js':'text/javascript','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.json':'application/json'};
const TABLE=process.argv[2]||'path/spec/vertical.json';
const DISTS=(process.argv[3]||'60').split(',').map(Number);
(async()=>{
 const srv=http.createServer((rq,rs)=>{const p=path.join(ROOT,decodeURIComponent(rq.url.split('?')[0]));fs.readFile(p,(e,d)=>{if(e){rs.writeHead(404);rs.end('nope');return;}rs.writeHead(200,{'Content-Type':MIME[path.extname(p)]||'application/octet-stream'});rs.end(d);});});
 await new Promise(r=>srv.listen(8897,r));
 const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--mute-audio','--autoplay-policy=no-user-gesture-required']});
 const p=await b.newPage();
 await p.setViewport({width:390,height:844});
 const logs=[];p.on('console',m=>logs.push(m.type()+': '+m.text()));p.on('pageerror',e=>logs.push('PAGEERROR: '+e.message));
 await p.goto('http://localhost:8897/index.html?slice=1&path='+TABLE,{waitUntil:'domcontentloaded'});
 await new Promise(r=>setTimeout(r,10000));
 const out=[];
 for(const d of DISTS){
   await p.evaluate(dd=>{const g=window.__game;try{g.start();}catch(e){}g.state.mode='play';const s=document.getElementById('startScr');if(s)s.classList.add('hidden');g.state.dist=dd;g.state.prevDist=dd;},d);
   await new Promise(r=>setTimeout(r,1500));
   out.push(await p.evaluate(()=>{
     const g=window.__game, T=window.THREE;
     const cam=g.camera||window.camera;
     const res={d:Math.round(g.state.dist), cam:null, hits:[]};
     if(!cam||!T) { res.note='no camera or THREE on window'; return res; }
     res.cam={x:+cam.position.x.toFixed(2),y:+cam.position.y.toFixed(2),z:+cam.position.z.toFixed(2)};
     const rc=new T.Raycaster();
     const dir=new T.Vector3(0,0,-1).applyQuaternion(cam.quaternion);
     rc.set(cam.position, dir);
     const hits=rc.intersectObjects(g.scene.children, true).slice(0,6);
     res.hits=hits.map(h=>({name:h.object.name||h.object.type, mat:(h.object.material&&h.object.material.name)||'', dist:+h.distance.toFixed(2)}));
     return res;
   }));
 }
 console.log(JSON.stringify({out,logs:logs.slice(0,6)},null,1));
 await b.close();srv.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1);});
