const puppeteer=require('/workspace/node_modules/puppeteer-core');
const http=require('http'),fs=require('fs'),path=require('path');
const ROOT='/workspace/repo';
const MIME={'.html':'text/html','.js':'text/javascript','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.json':'application/json'};
const TABLE=process.argv[2]||'path/spec/vertical.json';
const SS=(process.argv[3]||'88,93,97,131,133').split(',').map(Number);
(async()=>{
 const srv=http.createServer((rq,rs)=>{const p=path.join(ROOT,decodeURIComponent(rq.url.split('?')[0]));fs.readFile(p,(e,d)=>{if(e){rs.writeHead(404);rs.end('nope');return;}rs.writeHead(200,{'Content-Type':MIME[path.extname(p)]||'application/octet-stream'});rs.end(d);});});
 await new Promise(r=>srv.listen(8899,r));
 const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--mute-audio','--autoplay-policy=no-user-gesture-required']});
 const p=await b.newPage();
 await p.setViewport({width:390,height:844});
 await p.goto('http://localhost:8899/index.html?slice=1&path='+TABLE,{waitUntil:'domcontentloaded'});
 await new Promise(r=>setTimeout(r,10000));
 const out=await p.evaluate(list=>{
   const T=window.THREE, g=window.__game;
   const res=[];
   for(const s of list){
     const f=window.SLICE.frame(s);
     const org=new T.Vector3(f.x, f.y+3.0, f.z);
     const rc=new T.Raycaster(org, new T.Vector3(0,-1,0), 0, 12);
     const hits=rc.intersectObjects(g.scene.children, true).filter(h=>h.distance>0.05);
     res.push({s, seg:f.seg&&f.seg.id, ground:window.SLICE.groundAt(s), frameY:+f.y.toFixed(2),
       firstHit:hits.length?{name:hits[0].object.name||hits[0].object.type, y:+(org.y-hits[0].distance).toFixed(2), d:+hits[0].distance.toFixed(2)}:null});
   }
   return res;
 }, SS);
 console.log(JSON.stringify(out,null,1));
 await b.close();srv.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1);});
