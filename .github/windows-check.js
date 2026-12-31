// Checks on a real Windows machine at GitHub, started by release.yml.
//   node windows-check.js install <old installer> <new installer> <new version>
//        puts the new version over the old one, opens it, and tries the window and its buttons
//   node windows-check.js update <old installer> <new version>
//        opens the old version and lets it update itself from the public release
const { _electron } = require('playwright');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const [mode, ...rest] = process.argv.slice(2);
const APP = process.env.APP_EXE || path.join(process.env.LOCALAPPDATA || '', 'Programs/super-looper/Super Looper.exe');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const ok = (good, what, more = '') => { if (!good) bad++; console.log(good ? 'ok  ' : 'FAIL', what, good ? '' : JSON.stringify(more)); };

function install(file, ...more) {
  const { status, error } = spawnSync(path.resolve(file), [...more, '/S'], { timeout: 240000 });
  ok(status === 0 && fs.existsSync(APP), `installed ${path.basename(file)}`, { status, error: error && error.message });
}
const installed = () => spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Item '${APP}').VersionInfo.ProductVersion`]).stdout.toString().trim();

async function open() {
  const app = await _electron.launch({ executablePath: APP, args: JSON.parse(process.env.APP_ARGS || '[]'), timeout: 90000 });
  const page = await app.firstWindow();
  const wrong = [];
  page.on('pageerror', (e) => wrong.push(e.message));
  await page.waitForLoadState('load');
  await page.waitForFunction(() => document.querySelectorAll('button').length > 5, null, { timeout: 60000 });
  await wait(2000);
  return { app, page, wrong };
}
const win = (app, what) => app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0][w](), what);
async function until(test, ms) { const end = Date.now() + ms; while (Date.now() < end) { if (await test()) return true; await wait(500); } return false; }

// The shortcuts have to take their icon from the app's own .ico file, not from the program file that updates replace.
const PINS = path.join(process.env.APPDATA || '', 'Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar');
const START = path.join(process.env.APPDATA || '', 'Microsoft/Windows/Start Menu/Programs/Super Looper.lnk');
function pin() { fs.mkdirSync(PINS, { recursive: true }); fs.copyFileSync(START, path.join(PINS, 'Super Looper.lnk')); }
async function checkIcons(app) {
  for (const file of [START, path.join(PINS, 'Super Looper.lnk')]) {
    const link = await app.evaluate(({ shell }, f) => shell.readShortcutLink(f), file);
    ok(/icon-[0-9a-f]{8}\.ico$/.test(link.icon) && fs.existsSync(link.icon) && link.iconIndex === 0, `own icon file: ${file}`, link);
    ok(path.normalize(link.target).toLowerCase() === path.normalize(APP).toLowerCase() && link.appUserModelId === 'local.superlooper.app', 'its target and id are as before', link);
    const seen = spawnSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Drawing; $b=(New-Object System.Drawing.Icon('${link.icon}',32,32)).ToBitmap(); $n=0; for($x=0;$x -lt $b.Width;$x++){for($y=0;$y -lt $b.Height;$y++){if($b.GetPixel($x,$y).A -gt 0){$n++}}}; $n`]).stdout.toString().trim();
    ok(Number(seen) > 200, 'the icon file holds a picture', seen);
  }
}

async function checkWindow(version) {
  const { app, page, wrong } = await open();
  ok(await page.evaluate(() => window.desktop.version) === version, `it is ${version}`);
  await page.screenshot({ path: 'window.png' });
  if (fs.existsSync(path.join(PINS, 'Super Looper.lnk'))) await checkIcons(app);
  if (await page.evaluate(() => !!window.desktop.ownFrame)) {
    const [outer, inner] = [await win(app, 'getBounds'), await win(app, 'getContentBounds')];
    ok(outer.height - inner.height < 20, 'no bar from Windows on top', { outer, inner });
    const press = (name) => page.locator(`button[data-do="frame:${name}"]`).click({ timeout: 10000 });
    for (const name of ['min', 'max', 'close']) {
      const b = await page.locator(`button[data-do="frame:${name}"]`).boundingBox();
      ok(b && b.x >= 0 && b.y >= 0 && b.x + b.width <= inner.width, `the ${name} button is inside the window`, b);
    }
    await press('max'); ok(await until(() => win(app, 'isMaximized'), 8000), 'Maximize works');
    await press('max'); ok(await until(async () => !(await win(app, 'isMaximized')), 8000), 'Restore works');
    await press('min'); ok(await until(() => win(app, 'isMinimized'), 8000), 'Minimize works');
    await win(app, 'restore'); await wait(1000);
    const closed = new Promise((r) => app.on('close', () => r(true)));
    press('close').catch(() => {});
    ok(await Promise.race([closed, wait(20000)]), 'Close works');
  } else await app.close();
  ok(!wrong.length, 'no errors in the window', wrong);
}

async function checkUpdate(version) {
  const { app, page } = await open();
  const from = await page.evaluate(() => window.desktop.version);
  const began = Date.now();
  let last = '';
  const ready = await until(async () => {
    const u = await page.evaluate(() => S.upd);
    if (u.state !== last) console.log(`${Math.round((Date.now() - began) / 1000)} s: ${last = u.state} ${u.version}`);
    return u.state === 'ready' && u.version === version;
  }, 420000);
  ok(ready, `${from} found and downloaded ${version} by itself`);
  await page.screenshot({ path: 'update.png' });
  if (!ready) return;
  const closed = new Promise((r) => app.on('close', () => r(true)));
  page.evaluate(() => { ACT.updateNow(); }).catch(() => {});
  ok(await Promise.race([closed, wait(30000)]), 'Restart and update closes the app');
  ok(await until(() => installed().startsWith(version), 180000), `${version} is installed`, installed());
  const running = () => spawnSync('tasklist', ['/FI', 'IMAGENAME eq Super Looper.exe']).stdout.toString().includes('Super Looper');
  ok(await until(running, 60000), 'the app opens again');
}

(async () => {
  if (mode === 'install') { install(rest[0]); pin(); install(rest[1], '--updated'); await checkWindow(rest[2]); }
  else if (mode === 'update') { install(rest[0]); await checkUpdate(rest[1]); }
  else await checkWindow(rest[0]); // `window <version>`: only opens it
  console.log(bad ? `${bad} failed` : 'all good');
  process.exit(bad ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
