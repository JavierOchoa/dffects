import puppeteer from 'puppeteer';
const b = await puppeteer.launch({headless:true,args:['--no-sandbox','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']});
const p = await b.newPage(); await p.setViewport({width:1280,height:760});
p.on('pageerror',e=>console.log('pageerror',e.message));
await p.evaluateOnNewDocument(() => localStorage.setItem('dffects.seen','1'));
await p.goto('http://localhost:4317',{waitUntil:'networkidle0'});
await new Promise(r=>setTimeout(r,2500));
if (process.argv[2]==='day') { await p.evaluate(()=>[...document.querySelectorAll('#ambientSeg button')].find(b=>b.dataset.amb==='1').click()); await new Promise(r=>setTimeout(r,45000)); }
await p.evaluate(()=>{
  window.__raw = true;
  document.getElementById('hud').style.display='none';
  const c = window.__world.camera;
  c.position.set(2.5, 9, 4);          // local to the head group
  c.rotation.set(-0.95, 0.15, 0);
  c.updateProjectionMatrix();
  // freeze the pose so update() stops overwriting the head transform
  window.__world.update = () => {};
});
await new Promise(r=>setTimeout(r,900));
await p.screenshot({path:'/tmp/dshots/debugcam-'+(process.argv[2]||'night')+'.png'});
await b.close();
