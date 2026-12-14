// Record every scene in scenes.json as a 1920x1080 .webm in footage/.
//   source "app":  drives the running app with Playwright steps (real product footage)
//   source "html": plays an animated HTML scene (title, problem, diagram, CTA) for its timed length
// Usage: node capture.mjs scenes.json [--only scene-id] [--base http://localhost:3000] [--headed]
// Run narrate.py first so HTML scenes last exactly as long as their narration.
// Requires: npm i -D playwright && npx playwright install chromium
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
// Resolve Playwright from the project being filmed (cwd), not from the skill folder.
const require = createRequire(path.join(process.cwd(), 'package.json'));
let chromium;
try { ({ chromium } = require('playwright')); }
catch { console.error('Playwright not found in this project. Ask the user, then: npm i -D playwright && npx playwright install chromium'); process.exit(1); }

const args = process.argv.slice(2);
const shotsPath = args[0];
if (!shotsPath) { console.error('Usage: node capture.mjs scenes.json [--only id] [--base url] [--headed]'); process.exit(1); }
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const only = flag('--only');
const shots = JSON.parse(await fs.readFile(shotsPath, 'utf8'));
const baseUrl = flag('--base') || shots.baseUrl || 'http://localhost:3000';
const size = shots.viewport || { width: 1920, height: 1080 };
const outDir = path.resolve(path.dirname(shotsPath), shots.outDir || 'footage');
await fs.mkdir(outDir, { recursive: true });
const rootDir = path.dirname(path.resolve(shotsPath));
let durations = {};
try { durations = JSON.parse(await fs.readFile(path.join(rootDir, 'audio', 'durations.json'), 'utf8')); }
catch { console.warn('No audio/durations.json yet: HTML scenes use minSeconds (run narrate.py first).'); }
// Same timing rule as assemble.py: voice starts 0.3 s in, 0.7 s of air after it.
const sceneSeconds = (sc) => Math.max(sc.minSeconds ?? 3, (durations[sc.id] ?? 0) + 1.0);

// A visible cursor dot and click ripple, because headless recordings show no pointer.
const cursorScript = `
  window.addEventListener('DOMContentLoaded', () => {
    const c = document.createElement('div');
    c.id = '__demo_cursor';
    Object.assign(c.style, { position: 'fixed', width: '22px', height: '22px', borderRadius: '50%',
      background: 'rgba(176,141,87,0.85)', border: '2px solid #fff', boxShadow: '0 2px 8px rgba(0,0,0,.35)',
      pointerEvents: 'none', zIndex: 2147483647, transform: 'translate(-50%,-50%)', left: '-40px', top: '-40px',
      transition: 'transform 120ms ease' });
    document.body.appendChild(c);
    document.addEventListener('mousemove', e => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    document.addEventListener('mousedown', () => { c.style.transform = 'translate(-50%,-50%) scale(0.7)'; }, true);
    document.addEventListener('mouseup', () => { c.style.transform = 'translate(-50%,-50%) scale(1)'; }, true);
  });`;
// Override the dot colour per app with shots.cursorColor (any CSS colour).
const cursor = shots.cursorColor ? cursorScript.replace('rgba(176,141,87,0.85)', shots.cursorColor) : cursorScript;

async function moveTo(page, selector) {
  const el = page.locator(selector).first();
  await el.waitFor({ state: 'visible', timeout: 15000 });
  await el.scrollIntoViewIfNeeded();
  const box = await el.boundingBox();
  if (!box) throw new Error(`No box for ${selector}`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 28 });
  await page.waitForTimeout(150);
  return el;
}

async function runStep(page, s) {
  switch (s.type) {
    case 'goto': await page.goto(new URL(s.url, baseUrl).toString(), { waitUntil: 'networkidle' }); break;
    case 'waitFor': await page.locator(s.selector).first().waitFor({ state: 'visible', timeout: s.timeout ?? 20000 }); break;
    case 'hover': await moveTo(page, s.selector); break;
    case 'click': { await moveTo(page, s.selector); await page.mouse.down(); await page.mouse.up(); break; }
    case 'type': { const el = await moveTo(page, s.selector); await el.click(); await page.keyboard.type(s.text, { delay: s.delay ?? 45 }); break; }
    case 'press': await page.keyboard.press(s.key); break;
    case 'upload': await page.setInputFiles(s.selector, path.resolve(path.dirname(shotsPath), s.file)); break;
    case 'scroll': { const n = Math.max(1, Math.round(Math.abs(s.y) / 60)); for (let i = 0; i < n; i++) { await page.mouse.wheel(0, Math.sign(s.y) * 60); await page.waitForTimeout(16); } break; }
    case 'pause': await page.waitForTimeout(s.ms ?? 1000); break;
    default: throw new Error(`Unknown step type: ${s.type}`);
  }
}

// HTML scenes are rendered frame by frame: animations are paused and stepped exactly 1/fps at a time,
// then encoded with ffmpeg. Frame-accurate, so no dropped, early or half-painted frames.
async function renderHtmlScene(browser, scene) {
  const fps = shots.fps || 30;
  const n = Math.ceil(sceneSeconds(scene) * fps) + Math.round(fps * 0.5);
  const frameDir = path.join(outDir, `${scene.id}_frames`);
  await fs.rm(frameDir, { recursive: true, force: true });
  await fs.mkdir(frameDir, { recursive: true });
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto('file://' + path.resolve(rootDir, scene.html), { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => document.body.classList.add('go'));
  await page.evaluate(() => document.getAnimations().forEach(a => a.pause()));
  for (let k = 0; k < n; k++) {
    await page.evaluate((ms) => document.getAnimations().forEach(a => { a.currentTime = ms; }), (k * 1000) / fps);
    await page.screenshot({ path: path.join(frameDir, `${String(k).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 95 });
  }
  await context.close();
  const dest = path.join(outDir, `${scene.id}.mp4`);
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(frameDir, '%05d.jpg'),
    '-c:v', 'libx264', '-crf', '14', '-pix_fmt', 'yuv420p', dest], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('ffmpeg failed to encode frames');
  await fs.rm(frameDir, { recursive: true, force: true });
  await fs.rm(path.join(outDir, `${scene.id}.webm`), { force: true });
  await fs.writeFile(path.join(outDir, `${scene.id}.json`), JSON.stringify({ contentStart: 0 }));
  return { dest, frames: n };
}

// CHROMIUM_PATH lets you use an already-installed Chrome/Chromium instead of Playwright's download.
const browser = await chromium.launch({ headless: !args.includes('--headed'), executablePath: process.env.CHROMIUM_PATH || undefined });
let failed = 0;
for (const scene of shots.scenes) {
  if (only && scene.id !== only) continue;
  if ((scene.source ?? 'app') === 'html') {
    const t1 = Date.now();
    try {
      const { dest, frames } = await renderHtmlScene(browser, scene);
      console.log(`✓ ${scene.id} → ${path.relative(process.cwd(), dest)} (${frames} frames, ${((Date.now() - t1) / 1000).toFixed(1)}s)`);
    } catch (err) { failed++; console.error(`✗ ${scene.id}: ${err.message}`); }
    continue;
  }
  const context = await browser.newContext({
    viewport: size, deviceScaleFactor: 1, colorScheme: shots.colorScheme || 'light',
    recordVideo: { dir: outDir, size },
  });
  await context.addInitScript(cursor);
  const page = await context.newPage();
  const video = page.video();
  const t0 = Date.now();
  let contentStart = null; // seconds into the recording when the first page finished loading
  try {
    {
      for (const step of scene.steps ?? []) {
        await runStep(page, step);
        if (contentStart === null && step.type === 'goto') contentStart = (Date.now() - t0) / 1000;
      }
      await page.waitForTimeout(scene.holdMs ?? 1200);
    }
  } catch (err) {
    failed++;
    console.error(`✗ ${scene.id}: ${err.message}`);
  }
  await context.close();
  const dest = path.join(outDir, `${scene.id}.webm`);
  try {
    await video.saveAs(dest); await video.delete();
    await fs.writeFile(path.join(outDir, `${scene.id}.json`), JSON.stringify({ contentStart: contentStart ?? 0 }));
  }
  catch (err) { failed++; console.error(`✗ ${scene.id}: video not saved (${err.message.split('\n')[0]})`); continue; }
  console.log(`✓ ${scene.id} → ${path.relative(process.cwd(), dest)} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
}
await browser.close();
if (failed) { console.error(`${failed} scene(s) failed; re-run with --only <id> after fixing.`); process.exit(1); }
