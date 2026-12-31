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
  try { await page.waitForFunction(() => document.querySelectorAll('button').length > 5, null, { timeout: 60000, polling: 500 }); }
  catch (err) { // say what is there instead, so that a start that fails can be understood
    const look = page.evaluate(() => ({ at: document.readyState, seen: document.visibilityState, buttons: document.querySelectorAll('button').length, version: window.desktop && window.desktop.version, scripts: [typeof S, typeof sync], text: document.body.innerText.slice(0, 300) }));
    console.log('NOT STARTED', JSON.stringify(await Promise.race([look, wait(5000).then(() => 'the page does not answer')]).catch(String)), 'page errors:', JSON.stringify(wrong));
    throw err;
  }
  await wait(2000);
  return { app, page, wrong };
}
const win = (app, what) => app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0][w](), what);
async function until(test, ms) { const end = Date.now() + ms; while (Date.now() < end) { if (await test()) return true; await wait(500); } return false; }

// The shortcuts have to take their icon from the app's own .ico file, not from the program file that updates replace.
const PINS = path.join(process.env.APPDATA || '', 'Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar');
const START = path.join(process.env.APPDATA || '', 'Microsoft/Windows/Start Menu/Programs/Super Looper.lnk');
function pin() { fs.mkdirSync(PINS, { recursive: true }); fs.copyFileSync(START, path.join(PINS, 'Super Looper.lnk')); }
// The old version is opened once, so the shortcuts carry its icon when the new one comes.
let iconBefore = '';
async function openOnce() { const { app } = await open(); iconBefore = path.basename(await app.evaluate(({ shell }, f) => shell.readShortcutLink(f).icon, START)); await app.close(); await wait(2000); }
async function checkIcons(app) {
  for (const file of [START, path.join(PINS, 'Super Looper.lnk')]) {
    const link = await app.evaluate(({ shell }, f) => shell.readShortcutLink(f), file);
    ok(/icon-[0-9a-f]{8}\.ico$/.test(link.icon) && fs.existsSync(link.icon) && link.iconIndex === 0, `own icon file: ${file}`, link);
    ok(path.normalize(link.target).toLowerCase() === path.normalize(APP).toLowerCase() && link.appUserModelId === 'local.superlooper.app', 'its target and id are as before', link);
    const seen = spawnSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Drawing; $b=(New-Object System.Drawing.Icon('${link.icon}',32,32)).ToBitmap(); $n=0; for($x=0;$x -lt $b.Width;$x++){for($y=0;$y -lt $b.Height;$y++){if($b.GetPixel($x,$y).A -gt 0){$n++}}}; $n`]).stdout.toString().trim();
    ok(Number(seen) > 200, 'the icon file holds a picture', seen);
    const own = await app.evaluate(({ app: a }) => { const get = process.getBuiltinModule; return get('crypto').createHash('sha256').update(get('fs').readFileSync(get('path').join(a.getAppPath(), 'build/icon.ico'))).digest('hex').slice(0, 8); });
    ok(link.icon.includes(`icon-${own}.ico`), 'and it is the picture of this version', { icon: link.icon, own });
    console.log('     icon before:', iconBefore || 'the program file', ' now:', path.basename(link.icon));
  }
}

// With the real mouse: a double click at the top makes the window full size and back, and dragging there moves it.
const MOUSE = `Add-Type -Namespace W -Name M -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, System.UIntPtr e);'; [void][W.M]::SetProcessDPIAware(); function go($x,$y){[void][W.M]::SetCursorPos($x,$y); Start-Sleep -Milliseconds 60}; function down(){[W.M]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 40}; function up(){[W.M]::mouse_event(4,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 40};`;
const mouse = (what) => { const r = spawnSync('powershell', ['-NoProfile', '-Command', `${MOUSE} ${what}`]); const e = r.stderr.toString().trim(); if (e) console.log(e.slice(0, 400)); };
async function checkMouse(app, page) {
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setBounds({ x: 10, y: 10, width: 980, height: 660 }); w.show(); w.focus(); }); await wait(1000);
  const point = async (where) => {
    const c = await win(app, 'getContentBounds');
    const y = where === 'strip' ? 12 : await page.evaluate(() => { const r = [...document.querySelectorAll('.cat-head, #playerView > header')].map((e) => e.getBoundingClientRect()); const h = document.querySelector('#catScroll.open') ? document.querySelector('.cat-head').getBoundingClientRect() : r[0]; return Math.round(h.top + h.height / 2); });
    return [Math.round(c.x + c.width * 0.45), c.y + y];
  };
  for (const where of ['strip', 'header']) {
    let [x, y] = await point(where); mouse(`go ${x} ${y}; down; up; down; up`);
    ok(await until(() => win(app, 'isMaximized'), 6000), `a double click on the ${where} makes the window full size`, { x, y });
    await wait(800); [x, y] = await point(where); mouse(`go ${x} ${y}; down; up; down; up`);
    ok(await until(async () => !(await win(app, 'isMaximized')), 6000), 'and another one brings it back', { x, y });
    await wait(800);
  }
  const a = await win(app, 'getBounds'); const [x, y] = await point('strip');
  mouse(`go ${x} ${y}; down; ${[10, 20, 30, 40].map((d) => `go ${x + d} ${y + d}`).join('; ')}; up`); await wait(800);
  const b = await win(app, 'getBounds'); ok(b.x - a.x >= 20 && b.y - a.y >= 20, 'dragging the strip moves the window', { a, b });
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
    await checkMouse(app, page);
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

// The app has to show its screen every time it is opened.
async function checkStarts(n) {
  const took = [];
  for (let i = 0; i < n; i++) {
    const t = Date.now(); let said = '';
    const app = await _electron.launch({ executablePath: APP, args: JSON.parse(process.env.APP_ARGS || '[]'), timeout: 90000 });
    for (const out of [app.process().stdout, app.process().stderr]) if (out) out.on('data', (d) => { said += d; });
    const page = await app.firstWindow(); const wrong = []; page.on('pageerror', (e) => wrong.push(e.message));
    const there = await until(() => page.evaluate(() => document.querySelectorAll('button').length > 5).catch(() => false), 20000);
    took.push(there ? Date.now() - t : 'EMPTY');
    const again = said.split('\n').filter((l) => /did not start/.test(l));
    if (!there || again.length) console.log('start', i + 1, there ? 'came after loading again' : 'EMPTY', JSON.stringify({ url: page.url().replace(/:\d+/, ''), again, wrong }));
    await app.close().catch(() => {});
  }
  ok(!took.includes('EMPTY'), `opened ${n} times, with its screen every time (ms: ${took.join(' ')})`, took);
}

(async () => {
  if (mode === 'install') { install(rest[0]); pin(); await openOnce(); install(rest[1], '--updated'); await checkWindow(rest[2]); await checkStarts(12); }
  else if (mode === 'starts') { install(rest[0]); await checkStarts(+rest[1]); }
  else if (mode === 'update') { install(rest[0]); await checkUpdate(rest[1]); }
  else await checkWindow(rest[0]); // `window <version>`: only opens it
  console.log(bad ? `${bad} failed` : 'all good');
  process.exit(bad ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
