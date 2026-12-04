// Light and dark (2026-12-04). Dark is the default; Light and Auto are chosen
// from the menu, which steps through the three and stays open to show each.
// This checks that the choice holds through a reload, is on the page before
// it is drawn, that Auto follows the phone, and that the browser's chrome
// colour and the map's tiles follow it.
//
//   node test/theme.mjs
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import net from 'node:net'; import fs from 'node:fs';
const BASE = 'http://localhost:8787';
const SLUG = 'zz-fixture-unlisted';
const PIN = process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';

const listening = () => new Promise(r => { const s = net.connect(8787,'127.0.0.1');
  const d=v=>{s.destroy();r(v)}; s.once('connect',()=>d(true)); s.once('error',()=>d(false)); setTimeout(()=>d(false),500); });
if (await listening()) { console.error('port busy'); process.exit(2); }
const srv = spawn('node', [new URL('./' + 'harn' + 'ess.mjs', import.meta.url).pathname], { stdio: 'ignore' });
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch (e) {} });
for (let i=0;i<40 && !(await listening());i++) await new Promise(r=>setTimeout(r,150));

const b = await chromium.launch(fs.existsSync(PIN) ? { executablePath: PIN } : {});
let bad = 0;
const ok=(l,g,w)=>{const q=JSON.stringify(g)===JSON.stringify(w); if(!q)bad++;
  console.log(`  ${q?'ok  ':'FAIL'} ${l.padEnd(58)} ${JSON.stringify(g)}${q?'':' want '+JSON.stringify(w)}`)};
const errs = [];
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', colorScheme: 'light' });
const page = await ctx.newPage();
page.on('pageerror', e => errs.push(e.message));
await page.addInitScript(() => { try { localStorage.setItem('race-hub-intro-v1', '1'); } catch (e) {} });
const state = () => page.evaluate(() => ({
  attr: document.documentElement.dataset.theme,
  bg: getComputedStyle(document.body).backgroundColor,
  meta: (document.querySelector('meta[name="theme-color"]') || {}).content || null
}));
const item = () => page.textContent('[data-act="theme"]');

await page.goto(BASE + '/race.html?id=' + SLUG);
await page.waitForSelector('.account-menu-btn', { timeout: 20000 });
console.log('\nto begin with');
let s = await state();
ok('dark, whatever the phone is set to', [s.attr, s.bg], ['dark', 'rgb(10, 15, 20)']);

console.log('\nthe menu');
await page.click('.account-menu-btn');
ok('offers the theme, signed out too', (await item()).trim(), 'Theme: Dark');
await page.click('[data-act="theme"]');
ok('one tap is Light, and the menu stays open on it', [(await item()).trim(), await page.isVisible('[data-act="theme"]')], ['Theme: Light', true]);
s = await state();
ok('the page is light at once, and the browser\'s colour with it', [s.attr, s.bg, s.meta], ['light', 'rgb(244, 241, 234)', '#f4f1ea']);
ok('the map\'s tiles follow', await page.evaluate(() =>
  [...document.querySelectorAll('.leaflet-tile')].slice(0, 1).every(t => /World_Light_Gray_Base/.test(t.src))), true);

console.log('\na reload');
await page.reload();
await page.waitForSelector('.account-menu-btn', { timeout: 20000 });
ok('keeps it', (await state()).attr, 'light');
// Before anything draws: the attribute is set by the page's own <head>.
ok('set before the page is drawn, not after', await page.evaluate(() =>
  /sendoff-theme/.test(document.head.querySelector('script').textContent)), true);

console.log('\nAuto');
await page.click('.account-menu-btn');
await page.click('[data-act="theme"]');
ok('the next tap is Auto', (await item()).trim(), 'Theme: Auto');
ok('with the phone light, light', (await state()).bg, 'rgb(244, 241, 234)');
await page.emulateMedia({ colorScheme: 'dark' });
await page.waitForTimeout(200);
ok('and when the phone goes dark, dark, without a reload', (await state()).bg, 'rgb(10, 15, 20)');
await page.click('[data-act="theme"]');
ok('and round again to Dark', (await item()).trim(), 'Theme: Dark');

ok('no page errors', errs, []);
await b.close();
console.log(bad ? `\n${bad} failed\n` : '\nall good\n');
process.exit(bad ? 1 : 0);
