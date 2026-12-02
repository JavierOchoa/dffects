import puppeteer from 'puppeteer';
const url = process.argv[2];
const shots = JSON.parse(process.argv[3] || '[]'); // [{t, scn, nal, name}]
const b = await puppeteer.launch({
  headless: true,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--window-size=1280,760'],
});
const p = await b.newPage();
await p.setViewport({ width: 1280, height: 760, deviceScaleFactor: 1 });
const errs = [];
p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errs.push(m.type() + ': ' + m.text()); });
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
await p.evaluateOnNewDocument(() => localStorage.setItem('dffects.seen','1'));
await p.goto(url, { waitUntil: 'networkidle0' });
await new Promise((r) => setTimeout(r, 9000));
for (const s of shots) {
  await p.evaluate((s) => {
    const click = (sel, pred) => [...document.querySelectorAll(sel)].find(pred)?.click();
    if (s.scn) click('.seg button', (b) => b.dataset.scn === s.scn);
    const r = document.getElementById('time');
    r.value = String(s.t); r.dispatchEvent(new Event('input'));
    const nal = document.getElementById('naloxone');
    if (!!s.nal !== nal.checked) nal.click();
  }, s);
  await new Promise((r) => setTimeout(r, 7000));
  console.log(s.name, await p.evaluate(() => JSON.stringify(window.__dbg)));
  await p.screenshot({ path: `/tmp/dshots/${s.name}.png` });
}
console.log(errs.length ? errs.slice(0, 20).join('\n') : 'no console errors');
await b.close();
