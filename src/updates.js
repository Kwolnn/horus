// Update check against the GitHub releases of the repository set in package.json "updateRepo"
// ("owner/name"). Checks once at start and then every 12 hours. Downloading the installer only
// happens when the user clicks Update in Settings (download()).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const pkg = require('../package.json');

const newer = (a, b) => {
  const x = String(a).replace(/^v/, '').split('.').map(Number);
  const y = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

async function check() {
  if (!pkg.updateRepo) return { version: pkg.version, state: 'off' };
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await fetch(`https://api.github.com/repos/${pkg.updateRepo}/releases/latest`, { signal: ctl.signal, headers: { accept: 'application/vnd.github+json' } });
    if (r.status === 404) return { version: pkg.version, state: 'latest' }; // no release yet
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    if (!newer(j.tag_name, pkg.version)) return { version: pkg.version, state: 'latest' };
    // The installer attached to the release, only from this repository's own downloads.
    const a = (j.assets || []).find((x) => /^Horus-Setup-[\d.]+\.exe$/.test(x.name) && String(x.browser_download_url).startsWith(`https://github.com/${pkg.updateRepo}/releases/download/`));
    return {
      version: pkg.version, state: 'available', latest: String(j.tag_name).replace(/^v/, ''), url: j.html_url,
      setup: a ? { url: a.browser_download_url, size: a.size, name: a.name } : null,
    };
  } catch {
    return { version: pkg.version, state: 'error' };
  } finally {
    clearTimeout(t);
  }
}

// Downloads the installer to the temp folder; onProgress(0..1). Resolves to the file's path.
async function download(setup, onProgress) {
  const file = path.join(os.tmpdir(), setup.name);
  const ctl = new AbortController();
  let timer = setTimeout(() => ctl.abort(), 30000);
  const out = fs.createWriteStream(`${file}.part`);
  try {
    const r = await fetch(setup.url, { signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    let got = 0;
    for await (const chunk of r.body) {
      clearTimeout(timer);
      timer = setTimeout(() => ctl.abort(), 30000); // stalled for 30 s: give up
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((res) => out.once('drain', res));
      onProgress?.(setup.size ? Math.min(1, got / setup.size) : 0);
    }
    await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
    if (setup.size && got !== setup.size) throw new Error('incomplete download');
    fs.renameSync(`${file}.part`, file);
    return file;
  } catch (e) {
    out.destroy();
    try { fs.unlinkSync(`${file}.part`); } catch {}
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// Runs the installer silently once this app has quit, then starts the new version in the tray.
// Started through WMI so it isn't a child of this app: a child would be ended with it if the app
// runs inside a job object (some launchers and terminals do that).
// The installer itself is started (no console window): /S installs silently and closes the running
// Horus, --force-run starts the new version afterwards with --updated (it stays in the tray).
function install(file) {
  const q = (x) => `'${String(x).replace(/'/g, "''")}'`;
  const outer = `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${q(`"${file}" /S --force-run --updated`)} } | Out-Null`;
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', outer], { stdio: 'ignore', windowsHide: true });
    p.on('exit', (code) => resolve(code === 0));
    p.on('error', () => resolve(false));
  });
}

// Deletes installers left in the temp folder by earlier updates.
function cleanup() {
  try {
    for (const f of fs.readdirSync(os.tmpdir())) if (/^Horus-Setup-[\d.]+\.exe(\.part)?$/.test(f)) fs.rmSync(path.join(os.tmpdir(), f), { force: true });
  } catch {}
}

module.exports = { check, newer, download, install, cleanup };
