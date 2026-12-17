// The app button on the bar: one app picked by the user from the Start menu list, whose own window
// is laid over the overlay. Only the window is moved, raised and minimized (user32); the app
// itself is never touched. All sizes are physical pixels.
const { execFile } = require('node:child_process');
const procs = require('./procs');
const { guid, raw } = require('./com');

const TOPMOST = -1, NOTOPMOST = -2;
const NOSIZE = 1, NOMOVE = 2, NOACTIVATE = 0x10, ASYNC = 0x4000; // async: a hung app can't hang us
const WS_EX_TOPMOST = 0x8, WS_EX_TOOLWINDOW = 0x80;
// Taskbar, desktop, Start / Search, Alt+Tab: never taken for the app's window.
const SHELL = /^(Progman|WorkerW|Shell_\w+|Windows\.UI\.Core\.CoreWindow|XamlExplorerHostIslandWindow|MultitaskingViewFrame|ForegroundStaging|NotifyIconOverflowWindow|TaskManagerWindow)$/;

let koffi, api = null;
try {
  koffi = require('koffi');
  const u = koffi.load('user32.dll');
  koffi.struct('HS_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
  api = {
    next: u.func('intptr_t __stdcall FindWindowExW(intptr_t parent, intptr_t after, void *cls, void *title)'),
    pid: u.func('uint32 __stdcall GetWindowThreadProcessId(intptr_t h, _Out_ uint32 *pid)'),
    visible: u.func('int __stdcall IsWindowVisible(intptr_t h)'),
    minimized: u.func('int __stdcall IsIconic(intptr_t h)'),
    maximized: u.func('int __stdcall IsZoomed(intptr_t h)'),
    titleLength: u.func('int __stdcall GetWindowTextLengthW(intptr_t h)'),
    className: u.func('int __stdcall GetClassNameW(intptr_t h, void *buf, int n)'),
    related: u.func('intptr_t __stdcall GetWindow(intptr_t h, uint32 cmd)'),
    style: u.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t h, int i)'),
    rect: u.func('int __stdcall GetWindowRect(intptr_t h, _Out_ HS_RECT *r)'),
    pos: u.func('int __stdcall SetWindowPos(intptr_t h, intptr_t after, int x, int y, int cx, int cy, uint32 flags)'),
    show: u.func('int __stdcall ShowWindowAsync(intptr_t h, int cmd)'),
    front: u.func('intptr_t __stdcall GetForegroundWindow()'),
    setFront: u.func('int __stdcall SetForegroundWindow(intptr_t h)'),
    attribute: koffi.load('dwmapi.dll').func('int32 __stdcall DwmGetWindowAttribute(intptr_t h, uint32 a, _Out_ uint32 *v, uint32 n)'),
  };
} catch (e) { console.error('App button unavailable:', e.message); }

const pidOf = (h) => { const p = [0]; api.pid(h, p); return p[0]; };
const exStyle = (h) => Number(api.style(h, -20));
const cloaked = (h) => { const v = [0]; return api.attribute(h, 14, v, 4) === 0 && v[0] !== 0; }; // suspended Store apps
// A normal app window: titled, not a tool window, not a dialog of another window.
function isMain(h) {
  if (!api.visible(h) || !api.titleLength(h) || api.related(h, 4) || (exStyle(h) & WS_EX_TOOLWINDOW) || cloaked(h)) return false;
  const buf = Buffer.alloc(512);
  if (SHELL.test(buf.toString('utf16le', 0, api.className(h, buf, 256) * 2))) return false;
  if (api.minimized(h)) return true;
  const r = {};
  return !!api.rect(h, r) && r.right - r.left > 150 && r.bottom - r.top > 100;
}
// Does this exe belong to the app: inside its Store package ("Name_hash!App"), the same file, or
// the same file name further down (Discord\Discord.exe starts Discord\app-1.2\Discord.exe).
function owner(slot) {
  const m = /^(.+)_([a-z0-9]{13})!/i.exec(slot.id);
  if (m) {
    const name = `\\windowsapps\\${m[1]}_`.toLowerCase(), hash = `__${m[2]}\\`.toLowerCase();
    return (file) => file.includes(name) && file.includes(hash);
  }
  const exe = (slot.exe || '').toLowerCase();
  const cut = exe.lastIndexOf('\\');
  return (file) => !!exe && (file === exe || (file.startsWith(exe.slice(0, cut + 1)) && file.endsWith(exe.slice(cut))));
}

const onScreen = (h) => !!h && !!api.visible(h) && !api.minimized(h);

// The app's window: one on screen if there is any, else a minimized one, else 0.
function find(slot) {
  if (!api) return 0;
  const mine = owner(slot);
  let minimized = 0;
  for (let h = 0; (h = api.next(0, h, null, null));) {
    if (!isMain(h) || !mine(procs.imagePath(pidOf(h)).toLowerCase())) continue;
    if (onScreen(h)) return h;
    minimized ||= h;
  }
  return minimized;
}

// ---------- app list and icons ----------

const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$f = (New-Object -ComObject Shell.Application).NameSpace('shell:AppsFolder')
ConvertTo-Json -Compress @($f.Items() | ForEach-Object { @{ name = "$($_.Name)"; id = "$($_.Path)"; exe = "$($_.ExtendedProperty('System.Link.TargetParsingPath'))" } })
`;
// Everything in the Start menu that is a program: [{ name, id, exe }]. exe is '' for Store apps.
function list() {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
      { windowsHide: true, timeout: 30000, maxBuffer: 4 * 1024 * 1024 },
      (err, out) => {
        if (err) return reject(err);
        try { resolve(clean(JSON.parse(String(out).trim()))); } catch (e) { reject(e); }
      });
  });
}
function clean(items) {
  const apps = items.filter((a) => a.name && a.id !== 'com.horus.app' && (/![^\\]+$/.test(a.id) || /\.exe$/i.test(a.exe)) && !/\bunins|\\unins/i.test(`${a.name} ${a.exe}`));
  // Several entries on one exe (Chrome web apps): the exe doesn't tell them apart.
  const uses = new Map();
  for (const a of apps) { const k = a.exe.toLowerCase(); uses.set(k, (uses.get(k) || 0) + 1); }
  return apps.map((a) => ({ name: a.name, id: a.id, exe: uses.get(a.exe.toLowerCase()) > 1 ? '' : a.exe })).sort((a, b) => a.name.localeCompare(b.name));
}

// The app's own icon as raw BGRA pixels { data, width, height }, null if there is none.
let shell = null;
function icon(slot, size = 48) {
  try {
    if (!shell) {
      const sh = koffi.load('shell32.dll'), gdi = koffi.load('gdi32.dll'), u = koffi.load('user32.dll');
      shell = {
        parse: sh.func('int32_t __stdcall SHCreateItemFromParsingName(str16 name, void *ctx, void *iid, _Out_ void **out)'),
        image: koffi.proto('int32_t __stdcall HS_GetImage(void *self, int64_t size, int32_t flags, _Out_ intptr_t *bmp)'),
        release: koffi.proto('uint32_t __stdcall HS_Release(void *self)'),
        bits: gdi.func('int __stdcall GetDIBits(intptr_t dc, intptr_t bmp, uint32 from, uint32 n, void *out, void *info, uint32 use)'),
        free: gdi.func('int __stdcall DeleteObject(intptr_t o)'),
        dc: u.func('intptr_t __stdcall GetDC(intptr_t h)'),
        releaseDc: u.func('int __stdcall ReleaseDC(intptr_t h, intptr_t dc)'),
      };
    }
    const item = [null];
    if (shell.parse(`shell:AppsFolder\\${slot.id}`, null, guid('BCC18B79-BA16-442F-80C4-8A59C30C463B'), item) < 0) return null; // IShellItemImageFactory
    const bmp = [0];
    const hr = raw(item[0], 3, shell.image, BigInt(size) * 0x100000001n, 4, bmp); // SIZE by value, SIIGBF_ICONONLY
    raw(item[0], 2, shell.release);
    if (hr < 0 || !bmp[0]) return null;
    const dc = shell.dc(0);
    try {
      const info = Buffer.alloc(64);
      info.writeUInt32LE(40, 0);
      info.writeInt32LE(size, 4);
      info.writeInt32LE(-size, 8); // top-down
      info.writeUInt16LE(1, 12);
      info.writeUInt16LE(32, 14);
      const data = Buffer.alloc(size * size * 4);
      return shell.bits(dc, bmp[0], 0, size, data, info, 0) ? { data, width: size, height: size } : null;
    } finally {
      shell.releaseDc(0, dc);
      shell.free(bmp[0]);
    }
  } catch (e) {
    console.error('App icon failed:', e.message);
    return null;
  }
}

// The icon's main color, light enough for the dark menus: the strongest hue among its colorful
// pixels. Violet for black-and-white icons.
function mainColor({ data }) {
  const hues = new Array(12).fill(0).map(() => ({ weight: 0, x: 0, y: 0 }));
  let total = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [b, g, r] = [data[i], data[i + 1], data[i + 2]];
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    if (d < 40) continue; // gray or transparent
    const h = (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
    const bin = hues[Math.round(h / 30) % 12];
    bin.weight += d;
    bin.x += Math.cos((h * Math.PI) / 180) * d;
    bin.y += Math.sin((h * Math.PI) / 180) * d;
    total += d;
  }
  if (total < data.length / 4 * 5) return 'hsl(265 85% 72%)';
  const top = hues.reduce((a, b) => (b.weight > a.weight ? b : a));
  return `hsl(${Math.round((Math.atan2(top.y, top.x) * 180) / Math.PI + 360) % 360} 85% 66%)`;
}

module.exports = {
  list, icon, mainColor, find, onScreen,
  usage: (slot) => procs.usage(owner(slot)),
  available: () => !!api,
  front: () => (api ? api.front() : 0),
  frontPid: () => { const h = api ? api.front() : 0; return h ? pidOf(h) : -1; },
  focused: (h) => !!h && api.front() === h,
  minimized: (h) => !!h && !!api.visible(h) && !!api.minimized(h),
  // After a launch, a new window in front is the app's even if its exe is a different file than
  // the shortcut's (launchers like Discord, calculator-style Store apps). `not`: process ids to skip.
  isNewFront: (h, before, not) => !!h && h !== before && onScreen(h) && isMain(h) && !not.includes(pidOf(h)),
  // Starts the app, or asks the running one to show itself. explorer's exit code means nothing.
  launch: (slot) => execFile('explorer.exe', [`shell:AppsFolder\\${slot.id}`], () => {}),
  restore: (h) => api.show(h, 4), // SW_SHOWNOACTIVATE
  focus: (h) => api.setFront(h),
  raise: (h) => api.pos(h, TOPMOST, 0, 0, 0, 0, NOSIZE | NOMOVE | NOACTIVATE | ASYNC),
  raised: (h) => (exStyle(h) & WS_EX_TOPMOST) !== 0,
  // Brings it to the overlay's screen, centered. On that screen already: stays where the user put it.
  place(h, area) {
    const r = {};
    if (!api.rect(h, r)) return;
    const w = Math.min(r.right - r.left, area.width), t = Math.min(r.bottom - r.top, area.height);
    const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
    if (cx > area.x && cx < area.x + area.width && cy > area.y && cy < area.y + area.height) return;
    if (api.maximized(h)) api.show(h, 4);
    api.pos(h, TOPMOST, Math.round(area.x + (area.width - w) / 2), Math.round(area.y + (area.height - t) / 2), w, t, NOACTIVATE | ASYNC);
  },
  // Back to a normal window, so it doesn't stay on top of everything on the desktop.
  release(h) {
    api.show(h, 7); // SW_SHOWMINNOACTIVE
    api.pos(h, NOTOPMOST, 0, 0, 0, 0, NOSIZE | NOMOVE | NOACTIVATE | ASYNC);
  },
};
