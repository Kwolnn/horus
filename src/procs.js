// "Speed up": reads which programs run in your Windows session and how much RAM / CPU they use,
// and flags background apps that are usually safe to close. Read-only until you press Close.
// Windows system processes, services (session 0), anti-cheat and the game are never offered.
const { execFile } = require('child_process');
let koffi;
try { koffi = require('koffi'); } catch {}

// Background apps that are usually not needed while gaming: exe name (lowercase) -> [name, why]
const KNOWN = {
  lghub: ['Logitech G HUB', 'Mouse software; OpenMouse can do this'],
  lghub_agent: ['Logitech G HUB', 'Mouse software; OpenMouse can do this'],
  lghub_updater: ['Logitech G HUB', 'Mouse software; OpenMouse can do this'],
  lghub_system_tray: ['Logitech G HUB', 'Mouse software; OpenMouse can do this'],
  onedrive: ['OneDrive', 'Syncs files in the background'],
  'ms-teams': ['Microsoft Teams', 'Runs in the background'],
  teams: ['Microsoft Teams', 'Runs in the background'],
  skype: ['Skype', 'Runs in the background'],
  epicgameslauncher: ['Epic Games Launcher', 'Only needed for Epic games'],
  epicwebhelper: ['Epic Games Launcher', 'Only needed for Epic games'],
  'battle.net': ['Battle.net', 'Only needed for Blizzard games'],
  overwolf: ['Overwolf', 'Game add-ons, uses RAM and CPU'],
  'creative cloud': ['Adobe Creative Cloud', 'Adobe background services'],
  ccxprocess: ['Adobe Creative Cloud', 'Adobe background services'],
  adobeipcbroker: ['Adobe Creative Cloud', 'Adobe background services'],
  coresync: ['Adobe Creative Cloud', 'Adobe background services'],
  adobecollabsync: ['Adobe Acrobat', 'Adobe background services'],
  adobenotificationclient: ['Adobe Creative Cloud', 'Adobe background services'],
  googledrivefs: ['Google Drive', 'Syncs files in the background'],
  dropbox: ['Dropbox', 'Syncs files in the background'],
  phoneexperiencehost: ['Phone Link', 'Phone sync in the background'],
  widgets: ['Windows Widgets', 'News and weather board'],
  widgetservice: ['Windows Widgets', 'News and weather board'],
  gamebar: ['Xbox Game Bar', 'Not needed if you don\'t use it'],
  gamebarftserver: ['Xbox Game Bar', 'Not needed if you don\'t use it'],
  armourycrate: ['Armoury Crate', 'Close if you don\'t need RGB / fan control'],
  icue: ['Corsair iCUE', 'Close if you don\'t need RGB control'],
  spotify: ['Spotify', 'You can use YouTube Music here'],
  'nvidia overlay': ['NVIDIA Overlay', 'NVIDIA in-game overlay (Alt+Z); close if unused'],
};

// Never offered: Windows itself, security, anti-cheat, audio / input, shells and this app.
const PROTECTED = new Set(`system registry idle smss csrss wininit winlogon services lsass lsaiso svchost fontdrvhost dwm explorer
sihost taskhostw ctfmon runtimebroker searchhost searchindexer startmenuexperiencehost shellexperiencehost textinputhost
applicationframehost systemsettings securityhealthservice securityhealthsystray msmpeng nissrv smartscreen audiodg conhost
dllhost wmiprvse spoolsv lockapp useroobebroker taskmgr cmd powershell pwsh windowsterminal openconsole electron node claude msedgewebview2 crashpad_handler
vgc vgtray vgk easyanticheat easyanticheat_eos beservice battleye eaanticheat.gameservice faceit faceitclient
riotclientservices riotclientux leagueclient leagueclientux "league of legends" steam steamwebhelper eadesktop eabackgroundservice
nvcontainer nvdisplay.container rtkauduservice64 igfxem amdrsserv`.split(/\s+/).map((s) => s.replace(/"/g, '')));

let k = null;
function load() {
  if (k !== null) return k;
  try {
    const kernel = koffi.load('kernel32.dll');
    const ENTRY = koffi.struct('FO_PROCESSENTRY32W', {
      dwSize: 'uint32', cntUsage: 'uint32', pid: 'uint32', heap: 'uintptr_t', module: 'uint32',
      threads: 'uint32', parent: 'uint32', prio: 'int32', flags: 'uint32', exe: koffi.array('uint16', 260),
    });
    const MEM = koffi.struct('FO_PROCESS_MEMORY_COUNTERS_EX', {
      cb: 'uint32', faults: 'uint32', peakWs: 'size_t', ws: 'size_t', qpp: 'size_t', qp: 'size_t',
      qpnp: 'size_t', qnp: 'size_t', pagefile: 'size_t', peakPagefile: 'size_t', priv: 'size_t',
    });
    k = {
      ENTRY, MEM,
      snapshot: kernel.func('intptr_t __stdcall CreateToolhelp32Snapshot(uint32_t flags, uint32_t pid)'),
      first: kernel.func('int __stdcall Process32FirstW(intptr_t h, _Inout_ FO_PROCESSENTRY32W *e)'),
      next: kernel.func('int __stdcall Process32NextW(intptr_t h, _Inout_ FO_PROCESSENTRY32W *e)'),
      open: kernel.func('intptr_t __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)'),
      close: kernel.func('int __stdcall CloseHandle(intptr_t h)'),
      mem: kernel.func('int __stdcall K32GetProcessMemoryInfo(intptr_t h, _Out_ FO_PROCESS_MEMORY_COUNTERS_EX *m, uint32_t cb)'),
      times: kernel.func('int __stdcall GetProcessTimes(intptr_t h, _Out_ uint64_t *c, _Out_ uint64_t *e, _Out_ uint64_t *k, _Out_ uint64_t *u)'),
      session: kernel.func('int __stdcall ProcessIdToSessionId(uint32_t pid, _Out_ uint32_t *s)'),
      imagePath: kernel.func('int __stdcall QueryFullProcessImageNameW(intptr_t h, uint32_t flags, void *buf, _Inout_ uint32_t *size)'),
    };
  } catch (e) {
    console.error('Process scanner unavailable:', e.message);
    k = false;
  }
  return k;
}

// Full path of a process's exe, '' if it can't be read.
function imagePath(pid) {
  if (!load()) return '';
  const h = k.open(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
  if (!h) return '';
  try {
    const buf = Buffer.alloc(2048);
    const n = [1024];
    return k.imagePath(h, 0, buf, n) ? buf.toString('utf16le', 0, n[0] * 2) : '';
  } finally {
    k.close(h);
  }
}

// Readable product name from the exe's version info ("OMEN Gaming Hub" instead of OmApSvcBroker).
let ver = null;
function describeFile(file) {
  if (!file) return '';
  try {
    if (!ver) {
      const v = koffi.load('version.dll');
      ver = {
        size: v.func('uint32_t __stdcall GetFileVersionInfoSizeW(str16 file, void *zero)'),
        info: v.func('int __stdcall GetFileVersionInfoW(str16 file, uint32_t zero, uint32_t len, void *data)'),
        query: v.func('int __stdcall VerQueryValueW(void *block, str16 sub, _Out_ void **out, _Out_ uint32_t *len)'),
      };
    }
    const size = ver.size(file, null);
    if (!size) return '';
    const data = Buffer.alloc(size);
    if (!ver.info(file, 0, size, data)) return '';
    const ptr = [null], len = [0];
    if (!ver.query(data, '\\VarFileInfo\\Translation', ptr, len) || len[0] < 4) return '';
    const t = koffi.decode(ptr[0], 'uint16_t', 2);
    const lang = t[0].toString(16).padStart(4, '0') + t[1].toString(16).padStart(4, '0');
    for (const field of ['FileDescription', 'ProductName']) {
      if (ver.query(data, `\\StringFileInfo\\${lang}\\${field}`, ptr, len) && len[0] > 1) {
        const s = koffi.decode(ptr[0], 'char16_t', len[0] - 1).trim();
        if (s && s.length <= 40) return s;
      }
    }
  } catch {}
  return '';
}

const exeName = (arr) => String.fromCharCode(...arr.slice(0, arr.indexOf(0) < 0 ? arr.length : arr.indexOf(0)));

// One pass: every process in my session with private RAM and total CPU time.
function sample() {
  const mySession = [0];
  k.session(process.pid, mySession);
  const snap = k.snapshot(0x2, 0); // TH32CS_SNAPPROCESS
  const out = [];
  try {
    const e = { dwSize: koffi.sizeof(k.ENTRY), exe: new Array(260).fill(0) };
    for (let ok = k.first(snap, e); ok; ok = k.next(snap, e)) {
      const s = [0];
      if (!k.session(e.pid, s) || s[0] !== mySession[0]) continue;
      const h = k.open(0x1000, 0, e.pid); // PROCESS_QUERY_LIMITED_INFORMATION
      if (!h) continue;
      try {
        const m = {};
        const c = [0], x = [0], kt = [0], ut = [0];
        const mb = k.mem(h, m, koffi.sizeof(k.MEM)) ? Number(m.priv) / 1048576 : 0;
        const cpu = k.times(h, c, x, kt, ut) ? Number(kt[0]) + Number(ut[0]) : 0;
        out.push({ pid: e.pid, exe: exeName(e.exe), mb, cpu });
      } finally {
        k.close(h);
      }
    }
  } finally {
    k.close(snap);
  }
  return out;
}

// Processes in my session whose exe path passes `match` (gets it in lowercase): { pids, mb }
function usage(match) {
  if (!load()) return { pids: [], mb: 0 };
  const own = sample().filter((p) => match(imagePath(p.pid).toLowerCase()));
  return { pids: own.map((p) => p.pid), mb: Math.round(own.reduce((sum, p) => sum + p.mb, 0)) };
}

// skip: pids that must never be offered (this app, the foreground game)
async function scan(skip = new Set()) {
  if (!load()) return null;
  const a = sample();
  const t0 = Date.now();
  await new Promise((r) => setTimeout(r, 1000));
  const b = sample();
  const secs = (Date.now() - t0) / 1000;
  const cores = require('os').cpus().length;
  const before = new Map(a.map((p) => [p.pid, p.cpu]));
  const apps = new Map(); // grouped by exe name
  for (const p of b) {
    const base = p.exe.replace(/\.exe$/i, '');
    const key = base.toLowerCase();
    if (PROTECTED.has(key)) continue;
    const g = apps.get(key) || { key, name: KNOWN[key]?.[0] || base, why: KNOWN[key]?.[1] || '', pids: [], mb: 0, cpu: 0, game: false };
    if (skip.has(p.pid)) g.game = true;
    g.pids.push(p.pid);
    g.mb += p.mb;
    const was = before.get(p.pid);
    if (was !== undefined) g.cpu += ((p.cpu - was) / 1e7 / secs / cores) * 100;
    apps.set(key, g);
  }
  // Several exe names can belong to one product (G HUB, Adobe): merge by display name.
  const merged = new Map();
  for (const g of apps.values()) {
    if (g.game) continue;
    const m = merged.get(g.name);
    if (m) { m.pids.push(...g.pids); m.mb += g.mb; m.cpu += g.cpu; m.keys.push(g.key); } else merged.set(g.name, { ...g, keys: [g.key] });
  }
  const list = [...merged.values()].map((g) => ({ ...g, mb: Math.round(g.mb), cpu: Math.round(g.cpu * 10) / 10, known: !!g.why }));
  const unneeded = list.filter((g) => g.known).sort((x, y) => y.mb - x.mb);
  const heavy = list.filter((g) => !g.known && (g.mb >= 150 || g.cpu >= 2)).sort((x, y) => y.mb + y.cpu * 50 - (x.mb + x.cpu * 50)).slice(0, 6);
  for (const g of heavy) { const d = describeFile(imagePath(g.pids[0])); if (d) g.name = d; }
  return { unneeded, heavy, at: Date.now() };
}

// Close politely first (like clicking X), then force whatever is still running after 3 s.
function closeApp(pids) {
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  return new Promise((resolve) => {
    execFile('taskkill', pids.flatMap((p) => ['/PID', String(p)]), { windowsHide: true }, () => {
      setTimeout(() => {
        let failed = 0;
        for (const pid of pids) {
          if (!alive(pid)) continue;
          try { process.kill(pid); } catch { failed++; }
        }
        setTimeout(() => resolve({ left: pids.filter(alive).length, failed }), 500);
      }, 3000);
    });
  });
}

module.exports = { scan, closeApp, usage, imagePath, describeFile };
