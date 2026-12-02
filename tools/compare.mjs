import puppeteer from 'puppeteer';
const b = await puppeteer.launch({headless:true,args:['--no-sandbox','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']});
const p = await b.newPage(); await p.setViewport({width:1280,height:760});
p.on('pageerror',e=>console.log('PAGEERROR',e.message));
await p.evaluateOnNewDocument(() => localStorage.setItem('dffects.seen','1'));
await p.goto('http://localhost:4317',{waitUntil:'networkidle0'});
await new Promise(r=>setTimeout(r,9000));
for (const s of JSON.parse(process.argv[2])) {
  await p.evaluate((s)=>{
    [...document.querySelectorAll('#ambientSeg button')].find(b=>b.dataset.amb===String(s.amb)).click();
    [...document.querySelectorAll('#scenarioSeg button')].find(b=>b.dataset.scn===s.scn).click();
    const r=document.getElementById('time'); r.value=String(s.t); r.dispatchEvent(new Event('input'));
  }, s);
  await new Promise(r=>setTimeout(r, s.amb ? 50000 : 14000));
  console.log(s.name, 'dayness='+(await p.evaluate(()=>window.__dayness.toFixed(2))),
    await p.evaluate(()=>JSON.stringify({pupil:document.getElementById('vPupil').textContent,
      lightNote:document.getElementById('vPupil').parentElement.nextElementSibling.nextElementSibling.textContent,
      uLight:window.__dbg.light})));
  await p.screenshot({path:`/tmp/dshots/${s.name}.png`});
}
await b.close();
