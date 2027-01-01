// Makes what the Android devices read from a release: a small file that says what is new (latest-tablet.json), and
// the app's code as a zip. Checks the signed installer that is already in the draft. Signs nothing.
//   node device-files.js make <version> <folder with the source zip and the installers> <result folder> [devices left out]
// Afterwards, once the release is public:
//   node device-files.js check <version> <owner/repo> [devices left out]
//   node device-files.js update <version> <source zip of the version before> [devices left out]   does that version find and load this one?
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

// The fingerprint of the one key that may sign: an installer with another key can't be installed over the older one.
const KEY = '3e8a0b85c1af3d51d9ea0873b3554b6030be69e701fcd1b43c48320a4c79c8d4';
const DEVICES = {
  tablet: { name: 'Super-Looper-Tablet', id: 'local.superlooper.tablet', key: KEY },
  phone: { name: 'Super-Looper-Phone', id: 'local.superlooper.phone', key: KEY },
};
const LEFT_OUT = ['android', 'test', 'scripts']; // what a device doesn't need to run the app
const [what, version, a, b, c] = process.argv.slice(2);
const stop = (message) => { console.error('STOP: ' + message); process.exit(1); };
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const sh = (cmd, args, options) => execFileSync(cmd, args, { maxBuffer: 1e9, ...options });
if (!/^\d+\.\d+\.\d+$/.test(version || '')) stop('no version');
const without = ((what === 'make' ? c : b) || '').split(/[\s,]+/).filter(Boolean);
const describe = (file) => { const data = fs.readFileSync(file); return { file: path.basename(file), size: data.length, sha256: sha256(data) }; };

function tool(name) {
  const home = path.join(process.env.ANDROID_HOME || '', 'build-tools');
  const newest = fs.readdirSync(home).sort((x, y) => x.localeCompare(y, 'en', { numeric: true })).pop();
  return path.join(home, newest, name);
}

function make() {
  const from = path.resolve(a); const to = path.resolve(b); fs.mkdirSync(to, { recursive: true });
  const source = path.join(from, `super-looper-source-${version}.zip`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'device-'));
  sh('unzip', ['-q', source, '-d', tmp]);
  const top = path.join(tmp, 'super-looper');
  for (const [device, { name, id, key }] of Object.entries(DEVICES)) {
    const shellFile = path.join(top, device, 'shell.json');
    if (!fs.existsSync(shellFile)) stop(`the source has no part for the ${device}; every version must be built on the newest one`);
    if (without.includes(device)) { console.log(`${device}: left out of this release`); continue; }
    const needs = JSON.parse(fs.readFileSync(shellFile, 'utf8')).needs;
    if (!Number.isInteger(needs) || needs < 1) stop(`${device}/shell.json doesn't say which Android part it needs`);

    const apk = path.join(from, `${name}-${version}.apk`);
    if (!fs.existsSync(apk)) stop(`${path.basename(apk)} is not in the draft`);
    const badging = sh(tool('aapt2'), ['dump', 'badging', apk]).toString();
    const [, gotId, shell] = /^package: name='([^']+)' versionCode='(\d+)'/m.exec(badging) || [];
    if (gotId !== id) stop(`${path.basename(apk)} is another app: ${gotId}`);
    if (Number(shell) !== needs) stop(`${path.basename(apk)} has Android part ${shell}, this version needs ${needs}`);
    if (/application-debuggable/.test(badging)) stop(`${path.basename(apk)} is a test build`);
    const certs = [...sh(tool('apksigner'), ['verify', '--print-certs', apk]).toString().matchAll(/certificate SHA-256 digest: ([0-9a-f]+)/g)].map((m) => m[1]);
    if (new Set(certs).size !== 1 || certs[0] !== key) stop(`${path.basename(apk)} is signed with another key`);
    if (sha256(sh('unzip', ['-p', apk, 'assets/bundle.zip'])) !== sha256(fs.readFileSync(source))) stop(`${path.basename(apk)} carries other code than the source zip`);
    if (sh('unzip', ['-p', apk, 'assets/bundle.version']).toString().trim() !== version) stop(`${path.basename(apk)} says another version`);

    const code = path.join(to, `${name}-${version}.zip`); fs.rmSync(code, { force: true });
    sh('zip', ['-q', '-r', '-X', code, 'super-looper', ...LEFT_OUT.flatMap((d) => ['-x', `super-looper/${d}/*`])], { cwd: tmp });
    for (const f of ['package.json', 'package-lock.json', 'build/release-notes.md', 'src/main.js', 'src/renderer/index.html', `${device}/shell.json`]) sh('unzip', ['-t', '-q', code, 'super-looper/' + f]);
    const info = { version, shell: needs, code: describe(code), apk: describe(apk) };
    fs.writeFileSync(path.join(to, `latest-${device}.json`), JSON.stringify(info, null, 2) + '\n');
    console.log(`${device}: ok`, JSON.stringify(info));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

const get = async (url) => { const res = await fetch(url); if (!res.ok) throw new Error(`${res.status} for ${url}`); return Buffer.from(await res.arrayBuffer()); };
// Just after publishing, GitHub may still show the version before for a moment.
async function patiently(f) { for (let i = 0; ; i++) { try { return await f(); } catch (err) { if (i === 9) throw err; await new Promise((r) => setTimeout(r, 15000)); } } }

async function check() {
  const page = (process.env.PAGE || 'https://github.com') + `/${a}/releases`;
  for (const device of Object.keys(DEVICES)) {
    if (without.includes(device)) continue;
    const info = await patiently(async () => {
      const got = JSON.parse(await get(`${page}/latest/download/latest-${device}.json`));
      if (got.version !== version) throw new Error(`latest-${device}.json still says ${got.version}`);
      return got;
    });
    for (const part of [info.code, info.apk]) {
      const data = await get(`${page}/download/v${version}/${part.file}`);
      if (data.length !== part.size || sha256(data) !== part.sha256) stop(`${part.file} on the public page is not what latest-${device}.json says`);
      console.log(`${device}: ${part.file} downloads and is right (${part.size} bytes)`);
    }
  }
}

// The tablet's own updater, from the version before, looks at the public page the way it does on a tablet.
async function update() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'before-'));
  sh('unzip', ['-q', path.resolve(a), '-d', tmp]);
  const top = path.join(tmp, 'super-looper');
  for (const device of Object.keys(DEVICES)) {
    if (without.includes(device)) continue;
    const file = path.join(top, device, 'updater.js');
    if (!fs.existsSync(file)) { console.log(`${device}: the version before had no ${device} part`); continue; }
    fs.mkdirSync(path.join(top, 'node_modules'), { recursive: true });
    const before = JSON.parse(fs.readFileSync(path.join(top, 'package.json'), 'utf8')).version;
    const shell = JSON.parse(fs.readFileSync(path.join(top, device, 'shell.json'), 'utf8')).needs;
    const run = `const { NsisUpdater } = require(${JSON.stringify(file)}); const up = new NsisUpdater(); up.updateConfigPath = ${JSON.stringify(path.join(top, device, 'resources', 'app-update.yml'))};
      up.on('error', () => {}); up.checkForUpdates().then((f) => f && f.downloadPromise).then((i) => { console.log('GOT ' + JSON.stringify(i || null)); process.exit(0); }, (e) => { console.error(e); process.exit(1); });`;
    await patiently(async () => {
      const bundles = fs.mkdtempSync(path.join(os.tmpdir(), 'bundles-'));
      const out = sh(process.execPath, ['-e', run], { env: { ...process.env, LOOPER_BUNDLES: bundles, LOOPER_SHELL: String(shell) } }).toString();
      const got = JSON.parse((/^GOT (.+)$/m.exec(out) || [])[1] || 'null');
      if (!got || got.version !== version || !fs.existsSync(got.downloadedFile)) throw new Error(`${device} ${before} got ${out.trim() || 'nothing'}`);
      console.log(`${device}: ${before} found ${version} by itself and loaded it (${path.basename(got.downloadedFile)})`);
    });
  }
}

Promise.resolve({ make, check, update }[what] ? { make, check, update }[what]() : stop('make, check or update?')).catch((err) => stop(err.stack || err));
