import puppeteer from 'puppeteer';
const b = await puppeteer.launch({headless:true,args:['--no-sandbox','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']});
const p = await b.newPage(); await p.setViewport({width:1280,height:760});
p.on('pageerror',e=>console.log('PAGEERROR',e.message));
await p.goto('http://localhost:4317',{waitUntil:'networkidle0'});
await new Promise(r=>setTimeout(r,10000));
for (const s of JSON.parse(process.argv[2])) {
  await p.evaluate((s)=>{
    [...document.querySelectorAll('#drugSeg button')].find(b=>b.dataset.drug===s.drug)?.click();
    [...document.querySelectorAll('#scenarioSeg button')].find(b=>b.dataset.scn===s.scn)?.click();
    if (s.amb !== undefined) [...document.querySelectorAll('#ambientSeg button')].find(b=>b.dataset.amb===String(s.amb))?.click();
    const r=document.getElementById('time'); r.value=String(s.t); r.dispatchEvent(new Event('input'));
  }, s);
  await new Promise(r=>setTimeout(r, s.amb ? 45000 : 9000));
  console.log(s.name, await p.evaluate(()=>JSON.stringify(window.__dbg)));
  await p.screenshot({path:`/tmp/dshots/${s.name}.png`});
}
await b.close();
