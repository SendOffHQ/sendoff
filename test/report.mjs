// Reporting a race or a photo from the race page, and the admins' list of
// what was reported. The worker's side is worker/test/reports.mjs.
//
//   node test/report.mjs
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
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
const page = await ctx.newPage();
page.on('pageerror', e => errs.push(e.message));
await page.goto(BASE + '/index.html');
await page.evaluate(() => localStorage.setItem('race-hub-tutorial-v1', JSON.stringify({ racer: 99, pit: 99, race: 99 })));

// A photo on leg 1, taken by the crew, and a heart from somebody else.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const photoId = await page.evaluate(async ([slug, png]) => {
  const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
  const r = await (await fetch(`/api/media?id=${slug}&leg=1&w=1&h=1`, { method: 'POST',
    headers: { Authorization: 'Bearer crew', 'Content-Type': 'image/png' }, body: bytes })).json();
  await fetch('/api/media/react', { method: 'POST', headers: { Authorization: 'Bearer someone-else', 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: r.media.id, emoji: '🔥' }) });
  return r.media.id;
}, [SLUG, PNG]);

const openStrip = async (url) => {
  await page.goto(BASE + url);
  await page.locator('[data-media-leg="1"]').waitFor({ state: 'attached', timeout: 20000 });
  // The leg log starts folded; open it the way a person would.
  if (!(await page.locator('[data-media-leg="1"]').isVisible())) await page.locator('.leglog.collapsed .leglog-head').first().click();
  await page.click('[data-media-leg="1"]');
  await page.waitForSelector(`[data-media-strip="1"] [data-react-for]`, { timeout: 5000 });
};
const lastReport = () => page.evaluate(async () => (await fetch('/api/report-last')).json());

console.log('\nthe race, signed out, by a share link');
await openStrip(`/race.html?id=${SLUG}&t=stub-${SLUG}`);
ok('a Report this race link, at the foot of the page', await page.isVisible('#report-race'), true);
await page.click('#report-race');
await page.waitForSelector('.modal-overlay');
ok('it asks what is wrong', [await page.textContent('.modal-title'), await page.$$eval('.report-reason', e => e.length)], ['Report this race', 5]);
ok('and asks for an email only because they are signed out', await page.isVisible('#rpt-email'), true);
await page.click('.modal-primary');
ok('nothing goes without a reason', [await page.textContent('.modal-msg'), await lastReport()], ['Pick what is wrong.', null]);
await page.check('input[name="rpt-reason"][value="harassment"]');
await page.fill('#rpt-details', 'A rude name');
await page.click('.modal-primary');
await page.waitForFunction(() => /Thank you/.test(document.querySelector('.modal-body').textContent), null, { timeout: 5000 });
const r1 = await lastReport();
ok('sent: the race, the reason and what they typed', [r1.kind, r1.slug, r1.reason, r1.details], ['race', SLUG, 'harassment', 'A rude name']);
ok('and it thanks them, with one button to close', [await page.isVisible('.modal-primary'), (await page.textContent('.modal-cancel')).trim()], [false, 'Close']);
await page.click('.modal-cancel');

console.log('\na photo');
ok('every photo has a Report link', await page.isVisible('[data-media-strip="1"] [data-report-photo]'), true);
await page.click('[data-media-strip="1"] [data-report-photo]');
await page.waitForSelector('.modal-overlay');
ok('which reports that photo', await page.textContent('.modal-title'), 'Report this photo');
await page.check('input[name="rpt-reason"][value="inappropriate"]');
await page.click('.modal-primary');
await page.waitForFunction(() => /Thank you/.test(document.querySelector('.modal-body').textContent), null, { timeout: 5000 });
const r2 = await lastReport();
ok('sent with the photo\'s id', [r2.kind, r2.photoId, r2.reason], ['photo', photoId, 'inappropriate']);
await page.click('.modal-cancel');

console.log('\nthe admin page');
await page.evaluate(base => localStorage.setItem('race-hub-session-v1', JSON.stringify({ session: 'stub', proxyUrl: base + '/api',
  email: 'admin@example.com', role: 'admin', expiresAt: Date.now() + 7 * 24 * 3600e3 })), BASE);
await page.goto(BASE + '/admin.html');
await page.waitForSelector('#reports-list .rpt-row', { timeout: 15000 });
const row = await page.textContent('#reports-list .rpt-row');
ok('lists the report, with the race, the reason and who sent it', [/Fixture race/.test(row), /Nudity, violence/.test(row), /Not for kids/.test(row), /viewer@example.com/.test(row)], [true, true, true, true]);
ok('a photo report offers to take it down, or dismiss', await page.$$eval('#reports-list [data-rpt]', e => e.map(x => x.dataset.rpt)), ['remove-photo', 'dismiss']);
await page.click('#reports-list [data-rpt="dismiss"]');
await page.waitForSelector('#reports-list .rpt-row', { state: 'detached', timeout: 5000 });
ok('dismissing it asks the worker and empties the list',
  [await page.evaluate(async () => (await (await fetch('/api/resolve-last')).json()).action), /Nothing has been reported/.test(await page.textContent('#reports-list'))], ['dismiss', true]);

ok('no page errors', errs, []);
await b.close(); srv.kill('SIGKILL');
console.log(bad ? `\n${bad} failed\n` : '\nall good\n');
process.exit(bad ? 1 : 0);
