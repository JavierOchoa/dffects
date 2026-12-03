import puppeteer from 'puppeteer';
const b = await puppeteer.launch({headless:true,args:['--no-sandbox','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']});
const p = await b.newPage(); await p.setViewport({width:1280,height:760});
const errs=[];
p.on('pageerror',e=>errs.push('PAGEERROR: '+e.message));
p.on('console',m=>{ if(m.type()==='error' && !m.text().includes('404')) errs.push('CONSOLE: '+m.text().slice(0,300)); });
await p.goto('http://localhost:4317',{waitUntil:'networkidle0'});
await new Promise(r=>setTimeout(r,12000));
const snap = () => p.evaluate(()=>({
  brand: document.getElementById('brandDrug').textContent.trim(),
  phase: document.getElementById('phase').textContent.trim(),
  scenarios: [...document.querySelectorAll('#scenarioSeg button')].map(b=>b.dataset.scn),
  vitals: [...document.querySelectorAll('#vitalsList .vital')].map(v=>
    v.querySelector('label').textContent+': '+v.querySelector('strong').textContent.trim()),
  ticks: [...document.querySelectorAll('#ticks span')].map(s=>s.textContent).join(' '),
  toggleHidden: document.getElementById('toggleWrap').hidden,
  notes: document.getElementById('noteList').children.length,
  sliderMax: document.getElementById('time').max,
}));
console.log('--- fentanyl (default) ---');
console.log(JSON.stringify(await snap(),null,1));
await p.evaluate(()=>[...document.querySelectorAll('#drugSeg button')].find(b=>b.dataset.drug==='cannabis').click());
await new Promise(r=>setTimeout(r,4000));
console.log('--- cannabis ---');
console.log(JSON.stringify(await snap(),null,1));
await p.evaluate(()=>{[...document.querySelectorAll('#scenarioSeg button')].find(b=>b.dataset.scn==='edible').click();});
await new Promise(r=>setTimeout(r,3000));
console.log('--- cannabis / edible ---');
console.log(JSON.stringify(await snap(),null,1));
console.log(errs.length?'\nERRORS:\n'+errs.join('\n'):'\nno errors');
await b.close();
