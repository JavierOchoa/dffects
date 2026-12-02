import puppeteer from 'puppeteer';
const b = await puppeteer.launch({headless:true,args:['--no-sandbox','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']});
const p = await b.newPage(); await p.setViewport({width:1280,height:760});
p.on('pageerror',e=>console.log('PAGEERROR',e.message));
await p.evaluateOnNewDocument(() => localStorage.setItem('dffects.seen','1'));
await p.goto('http://localhost:4317',{waitUntil:'networkidle0'});
await new Promise(r=>setTimeout(r,9000));
for (const shot of JSON.parse(process.argv[2])) {
  await p.evaluate((s)=>{
    [...document.querySelectorAll('#ambientSeg button')].find(b=>b.dataset.amb===String(s.amb))?.click();
    [...document.querySelectorAll('#scenarioSeg button')].find(b=>b.dataset.scn===s.scn)?.click();
    const r=document.getElementById('time'); r.value=String(s.t); r.dispatchEvent(new Event('input'));
    if (s.raw) { window.__raw = true; document.getElementById('hud').style.display='none'; }
  }, shot);
  await new Promise(r=>setTimeout(r,45000));  // let the dayness ease settle at ~1 fps
  console.log(shot.name, "dayness=", await p.evaluate(()=>window.__dayness?.toFixed(3)));
  await p.screenshot({path:`/tmp/dshots/${shot.name}.png`});
}
await b.close();
