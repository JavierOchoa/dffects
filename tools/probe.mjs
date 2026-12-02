import puppeteer from 'puppeteer';
const b = await puppeteer.launch({headless:true,args:['--no-sandbox','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']});
const p = await b.newPage(); await p.setViewport({width:1280,height:760});
const errs=[];
p.on('pageerror',e=>errs.push('PAGEERROR: '+e.message));
p.on('console',m=>{ if(m.type()==='error' && !m.text().includes('404')) errs.push('CONSOLE: '+m.text().slice(0,300)); });
await p.evaluateOnNewDocument(() => localStorage.setItem('dffects.seen','1'));
await p.goto('http://localhost:4317',{waitUntil:'networkidle0'});
await new Promise(r=>setTimeout(r,15000));
console.log(JSON.stringify(await p.evaluate(()=>({
  phase: document.getElementById('phase').textContent,
  notes: document.getElementById('noteList').children.length,
  pupilSmall: document.getElementById('vPupil').parentElement.nextElementSibling?.nextElementSibling?.textContent,
  curveBlank: (()=>{const c=document.getElementById('curve');const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;for(let i=3;i<d.length;i+=4) if(d[i]) return false; return true;})(),
})),null,1));
console.log(errs.length?errs.join('\n'):'no errors');
await b.close();
