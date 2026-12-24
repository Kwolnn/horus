// Finds the foreground window and gives focus back to the game. Uses only user32 window
// functions; never touches the game's process or memory.
let api = null;
if (process.platform === 'win32') {
  try {
    const koffi = require('koffi');
    const u = koffi.load('user32.dll');
    const RECT = koffi.struct('RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
    koffi.struct('MONITORINFO', { cbSize: 'uint32', rcMonitor: RECT, rcWork: RECT, dwFlags: 'uint32' });
    koffi.struct('POINT', { x: 'int32', y: 'int32' });
    const wstr = (n) => koffi.array('char16_t', n, 'String');
    koffi.struct('DISPLAY_DEVICEW', { cb: 'uint32', DeviceName: wstr(32), DeviceString: wstr(128), StateFlags: 'uint32', DeviceID: wstr(128), DeviceKey: wstr(128) });
    api = {
      get: u.func('intptr_t __stdcall GetForegroundWindow()'),
      set: u.func('bool __stdcall SetForegroundWindow(intptr_t h)'),
      alive: u.func('bool __stdcall IsWindow(intptr_t h)'),
      rect: u.func('bool __stdcall GetWindowRect(intptr_t h, _Out_ RECT *r)'),
      monitor: u.func('intptr_t __stdcall MonitorFromWindow(intptr_t h, uint32 flags)'),
      monitorInfo: u.func('bool __stdcall GetMonitorInfoW(intptr_t m, _Inout_ MONITORINFO *mi)'),
      className: u.func('int __stdcall GetClassNameW(intptr_t h, void *buf, int n)'),
      keyState: u.func('int16 __stdcall GetAsyncKeyState(int vk)'),
      style: u.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t h, int i)'),
      monitorAt: u.func('intptr_t __stdcall MonitorFromPoint(POINT pt, uint32 flags)'),
      monitorInfoRaw: u.func('bool __stdcall GetMonitorInfoW(intptr_t m, void *buf)'),
      threadPid: u.func('uint32 __stdcall GetWindowThreadProcessId(intptr_t h, _Out_ uint32 *pid)'),
      displayDevice: u.func('bool __stdcall EnumDisplayDevicesW(str16 dev, uint32 i, _Inout_ DISPLAY_DEVICEW *d, uint32 flags)'),
      attach: u.func('bool __stdcall AttachThreadInput(uint32 a, uint32 b, bool on)'),
      toTop: u.func('bool __stdcall BringWindowToTop(intptr_t h)'),
      clip: u.func('bool __stdcall ClipCursor(void *r)'),
      clipRect: u.func('bool __stdcall GetClipCursor(_Out_ RECT *r)'),
      metric: u.func('int __stdcall GetSystemMetrics(int i)'),
      thread: koffi.load('kernel32.dll').func('uint32 __stdcall GetCurrentThreadId()'),
    };
    try {
      const sh = koffi.load('shell32.dll');
      api.notifyState = sh.func('int32 __stdcall SHQueryUserNotificationState(_Out_ int32 *st)');
    } catch {}
  } catch (e) {
    console.error('Could not load user32, focus will not return to the game automatically:', e.message);
  }
}

// The desktop and taskbar also cover the screen but aren't games.
const SHELL = /^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd)$/;

function className(h) {
  const buf = Buffer.alloc(512);
  const n = api.className(h, buf, 256);
  return buf.toString('utf16le', 0, Math.max(0, n) * 2);
}

// Last part of an accelerator (X, F5, Down, num1...) -> Windows virtual-key code.
const VK = { Space: 32, PageUp: 33, PageDown: 34, End: 35, Home: 36, Left: 37, Up: 38, Right: 39, Down: 40, Insert: 45, Delete: 46, Tab: 9, Enter: 13, nummult: 106, numadd: 107, numsub: 109, numdiv: 111 };
function vkOf(accel) {
  const k = String(accel || '').split('+').pop();
  if (/^[A-Z0-9]$/.test(k)) return k.charCodeAt(0);
  if (/^F\d{1,2}$/.test(k)) return 111 + Number(k.slice(1));
  if (/^num\d$/.test(k)) return 96 + Number(k.slice(3));
  return VK[k] || 0;
}

let saved = 0;
module.exports = {
  // Is the whole combination (modifiers + key) held right now. Read-only.
  comboDown(accel) {
    const vk = vkOf(accel);
    if (!api || !vk) return false;
    try {
      const down = (k) => (api.keyState(k) & 0x8000) !== 0;
      const parts = String(accel).split('+').slice(0, -1).map((m) => m.toLowerCase());
      const need = {
        ctrl: parts.some((m) => /^(ctrl|control|commandorcontrol|cmdorctrl)$/.test(m)),
        shift: parts.includes('shift'),
        alt: parts.includes('alt'),
      };
      return down(vk) && down(0x11) === need.ctrl && down(0x10) === need.shift && down(0x12) === need.alt;
    } catch {
      return false;
    }
  },
  // Is the accelerator's main key held right now. Read-only. null if unknown.
  isHeld(accel) {
    const vk = vkOf(accel);
    if (!api || !vk) return null;
    try { return (api.keyState(vk) & 0x8000) !== 0; } catch { return null; }
  },
  // Is a virtual key (e.g. a media key) held right now. Read-only.
  vkDown(vk) { try { return !!api && (api.keyState(vk) & 0x8000) !== 0; } catch { return false; } },
  // Process id of the window in front now, 0 if unknown.
  frontPid() { try { const p = [0]; const h = api?.get(); if (h) api.threadPid(h, p); return p[0]; } catch { return 0; } },
  // Brings our window h to the front. Windows refuses SetForegroundWindow when the key press
  // never reached us (games that read raw input block hotkeys; the key was seen by polling),
  // so then our thread's input is briefly joined with the front window's, which Windows allows.
  forceFront(h) {
    try {
      if (!api || !h) return false;
      if (api.set(h) && api.get() === h) return true;
      const fg = api.get();
      const other = fg ? api.threadPid(fg, [0]) : 0, me = api.thread();
      if (!other || other === me) return false;
      api.attach(me, other, true);
      try { api.toTop(h); api.set(h); } finally { api.attach(me, other, false); }
      return api.get() === h;
    } catch { return false; }
  },
  // A game can keep the mouse locked to its window (ClipCursor). Once our window is in front,
  // free it so the mouse can reach the overlay. The game locks it again when it gets focus back.
  freeCursor() {
    try {
      const r = {};
      if (!api || !api.clipRect(r)) return false;
      const w = api.metric(78), hgt = api.metric(79); // SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN
      if (r.right - r.left >= w && r.bottom - r.top >= hgt) return false;
      return api.clip(null);
    } catch { return false; }
  },
  remember() { try { if (api) saved = api.get(); } catch {} },
  // Process id of the window that was in front (the game), 0 if unknown.
  savedPid() { try { const p = [0]; if (api && saved && api.alive(saved)) api.threadPid(saved, p); return p[0]; } catch { return 0; } },
  restore() {
    try { return !!(api && saved && api.alive(saved) && api.set(saved)); } catch { return false; }
  },
  // Windows name of the monitor at a point (physical pixels), e.g. "ASUS VG249Q5A".
  // Empty for meaningless names like "Generic PnP Monitor".
  monitorName(x, y) {
    try {
      if (!api) return '';
      const m = api.monitorAt({ x: Math.round(x), y: Math.round(y) }, 2);
      const buf = Buffer.alloc(104);
      buf.writeUInt32LE(104, 0);
      if (!api.monitorInfoRaw(m, buf)) return '';
      const dev = buf.toString('utf16le', 40, 104).replace(/\0[\s\S]*$/, '');
      const d = { cb: 840, DeviceName: '', DeviceString: '', StateFlags: 0, DeviceID: '', DeviceKey: '' };
      if (!api.displayDevice(dev, 0, d, 0)) return '';
      const name = String(d.DeviceString || '').trim();
      // "genel" and "varsay" are the Turkish Windows names for generic / default.
      return /generic|genel|pnp|default monitor|varsay/i.test(name) ? '' : name;
    } catch {
      return '';
    }
  },
  // Is an exclusive fullscreen Direct3D game running right now. false for borderless games.
  // In exclusive fullscreen the game minimizes when it loses focus; borderless doesn't.
  // A fullscreen app or game is in front (borderless or exclusive). Read-only.
  fullscreenBusy() {
    try {
      const st = [0];
      if (!api?.notifyState || api.notifyState(st) !== 0) return false;
      return st[0] === 2 || st[0] === 3; // QUNS_BUSY, QUNS_RUNNING_D3D_FULL_SCREEN
    } catch {
      return false;
    }
  },
  isExclusiveFullscreen() {
    try {
      if (!api?.notifyState) return true; // unknown: be careful
      const st = [0];
      if (api.notifyState(st) !== 0) return true;
      return st[0] === 3; // QUNS_RUNNING_D3D_FULL_SCREEN
    } catch {
      return true;
    }
  },
  // Rect of the remembered window (physical pixels), or null.
  savedRect() {
    try {
      if (!api || !saved || !api.alive(saved) || SHELL.test(className(saved))) return null;
      const r = {};
      if (!api.rect(saved, r) || r.right <= r.left || r.bottom <= r.top) return null;
      return { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top };
    } catch {
      return null;
    }
  },
  // Does the remembered window cover its whole screen (fullscreen / borderless game).
  savedIsFullscreen() {
    try {
      if (!api || !saved || !api.alive(saved) || SHELL.test(className(saved))) return false;
      // A window with a title bar (a browser maximized to fill the screen etc.) isn't a game;
      // fullscreen and borderless games have no title bar.
      const WS_CAPTION = 0x00C00000;
      if ((Number(api.style(saved, -16)) & WS_CAPTION) === WS_CAPTION) return false;
      const r = {};
      if (!api.rect(saved, r)) return false;
      const mi = { cbSize: 40, rcMonitor: { left: 0, top: 0, right: 0, bottom: 0 }, rcWork: { left: 0, top: 0, right: 0, bottom: 0 }, dwFlags: 0 };
      if (!api.monitorInfo(api.monitor(saved, 2), mi)) return false;
      const m = mi.rcMonitor;
      return r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom;
    } catch {
      return false;
    }
  },
};
