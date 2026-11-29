/**
 * Browser smoke test: loads the app, walks every page, and fails on console
 * errors or unhandled exceptions. Also writes screenshots to /tmp/shots.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const URL = process.env.APP_URL ?? 'http://localhost:5177/';
const OUT = process.env.SHOT_DIR ?? 'D:/work/biaozhu/userFeedBack/task-data/44991/workspace/.shots';
mkdirSync(OUT, { recursive: true });

const EXE = process.env.CHROME_EXE ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = await chromium.launch({
  timeout: 60000,
  executablePath: EXE,
  headless: true,
  channel: undefined,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
const errors = [];
const warnings = [];
page.on('console', (msg) => {
  const t = msg.type();
  if (t === 'error') errors.push(msg.text());
  else if (t === 'warning') warnings.push(msg.text());
});
page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}\n${err.stack ?? ''}`));

await page.goto(URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);
await page.screenshot({ path: `${OUT}/01-schemes.png` });

const pages = ['连杆设计', '刮刷运动', '视野区校核', '雨水效果', '报告', '方案列表'];
let i = 2;
for (const label of pages) {
  const btn = page.locator('.nav button', { hasText: label }).first();
  if ((await btn.count()) === 0) {
    errors.push(`nav button not found: ${label}`);
    continue;
  }
  await btn.click({ timeout: 8000 });
  await page.waitForTimeout(label === '刮刷运动' || label === '雨水效果' ? 2500 : 1600);
  await page.screenshot({ path: `${OUT}/${String(i).padStart(2, '0')}-${label}.png` });
  i++;
}

// interact with a slider on the linkage page to prove live re-analysis
await page.locator('.nav button', { hasText: '连杆设计' }).first().click();
await page.waitForTimeout(800);
const sliders = page.locator('.inspector input[type=range]');
const n = await sliders.count();
if (n > 0) {
  await sliders.nth(0).evaluate((el) => {
    const input = el;
    input.value = String(Number(input.value) * 1.15);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/${String(i).padStart(2, '0')}-slider-change.png` });
  i++;
}

// capture status text
const statusText = await page.locator('.status').innerText().catch(() => '');
console.log('STATUS:', statusText.replace(/\n/g, ' | '));

await browser.close();

if (warnings.length) {
  console.log('\nWARNINGS:');
  for (const w of warnings.slice(0, 10)) console.log('  -', w.slice(0, 300));
}
if (errors.length) {
  console.log('\nERRORS:');
  for (const e of errors.slice(0, 20)) console.log('  -', e.slice(0, 600));
  process.exit(1);
}
console.log('\nNo console errors.');
