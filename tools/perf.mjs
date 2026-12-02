import puppeteer from 'puppeteer';
const b = await puppeteer.launch({headless:true,args:['--no-sandbox','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']});
const p = await b.newPage(); await p.setViewport({width:1280,height:760});
p.on('pageerror',e=>console.log('PAGEERROR',e.message));
p.on('console',m=>{ if(m.type()==='error') console.log('CONSOLE', m.text().slice(0,200)); });
await p.evaluateOnNewDocument(() => localStorage.setItem('dffects.seen','1'));
await p.goto('http://localhost:4317',{waitUntil:'networkidle0'});
await new Promise(r=>setTimeout(r,4000));
console.log(await p.evaluate(()=>{
  const r = window.__world && window.__renderer;
  const info = (window.__rinfo||{});
  return JSON.stringify(info);
}));
// measure frame cadence
console.log(await p.evaluate(()=>new Promise(res=>{
  let n=0; const t0=performance.now();
  const tick=()=>{ if(++n<60) requestAnimationFrame(tick); else res(((performance.now()-t0)/n).toFixed(1)+' ms/frame avg (software GL)'); };
  requestAnimationFrame(tick);
})));
await b.close();
