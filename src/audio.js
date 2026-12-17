// Audio for the volume mixer: the Windows volume and the volume of every app that has sound, through the
// Core Audio API (what Windows' own volume mixer uses). Never touches the apps themselves.
// Nothing is kept between calls, so plugging in a headset or closing an app can't leave stale objects.
const path = require('node:path');
const procs = require('./procs');
let koffi;
try { koffi = require('koffi'); } catch {}

function guid(s) {
  const h = s.replace(/-/g, '');
  const b = Buffer.from(h, 'hex');
  b.subarray(0, 4).reverse();
  b.subarray(4, 6).reverse();
  b.subarray(6, 8).reverse();
  return b;
}
const CLSID_ENUMERATOR = guid('BCDE0395-E52F-467C-8E3D-C4579291692E');
const IID_ENUMERATOR = guid('A95664D2-9614-4F35-A746-DE8DB63617E6');
const IID_SESSIONS = guid('77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F'); // IAudioSessionManager2
const IID_CONTROL2 = guid('BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D'); // IAudioSessionControl2
const IID_APP_VOLUME = guid('87CE5498-68D6-44E5-9215-6DA47EF883D8'); // ISimpleAudioVolume
const IID_MASTER = guid('5CDF2C82-841E-4546-9722-0CF74078229A'); // IAudioEndpointVolume
const CLSCTX_ALL = 23;

let k = null;
function load() {
  if (k !== null) return k;
  try {
    const ole = koffi.load('ole32.dll');
    const m = (name, args) => koffi.proto(`int32_t __stdcall HM_${name}(void *self${args ? `, ${args}` : ''})`);
    k = {
      create: ole.func('int32_t __stdcall CoCreateInstance(void *clsid, void *outer, uint32_t ctx, void *iid, _Out_ void **out)'),
      free: ole.func('void __stdcall CoTaskMemFree(void *p)'),
      none: m('none'),
      query: m('query', 'void *iid, _Out_ void **out'),
      out: m('out', '_Out_ void **out'),
      devices: m('devices', 'int32_t flow, uint32_t mask, _Out_ void **out'),
      device: m('device', 'int32_t flow, int32_t role, _Out_ void **out'),
      activate: m('activate', 'void *iid, uint32_t ctx, void *params, _Out_ void **out'),
      item: m('item', 'uint32_t i, _Out_ void **out'),
      int: m('int', '_Out_ int32_t *v'),
      float: m('float', '_Out_ float *v'),
      setFloat: m('setFloat', 'float v, void *ctx'),
      setInt: m('setInt', 'int32_t v, void *ctx'),
    };
    ole.func('int32_t __stdcall CoInitializeEx(void *r, uint32_t flags)')(null, 2); // already done inside Electron: harmless
  } catch (e) {
    console.error('Volume mixer unavailable:', e.message);
    k = false;
  }
  return k;
}

// Calls method number `i` of a COM object.
function raw(obj, i, proto, ...args) {
  const table = koffi.decode(obj, 'void *');
  return koffi.call(koffi.decode(table, i * 8, 'void *'), proto, obj, ...args);
}
function call(obj, i, proto, ...args) {
  const hr = raw(obj, i, proto, ...args);
  if (hr < 0) throw new Error(`audio call ${i} failed: 0x${(hr >>> 0).toString(16)}`);
  return hr;
}

// Runs fn and releases every COM object it got through `own`.
function scope(fn) {
  const objs = [];
  const own = (get) => { const o = [null]; get(o); objs.push(o[0]); return o[0]; };
  try {
    const en = own((o) => {
      const hr = k.create(CLSID_ENUMERATOR, null, CLSCTX_ALL, IID_ENUMERATOR, o);
      if (hr < 0) throw new Error(`no audio service: 0x${(hr >>> 0).toString(16)}`);
    });
    return fn(en, own);
  } finally {
    for (const o of objs.reverse()) if (o) raw(o, 2, k.none);
  }
}
const readInt = (obj, i) => { const v = [0]; call(obj, i, k.int, v); return v[0]; };
const readFloat = (obj, i) => { const v = [0]; call(obj, i, k.float, v); return v[0]; };

// The default output's own volume. Throws when there is no output device.
function master(en, own) {
  const dev = own((o) => call(en, 4, k.device, 0, 1, o)); // eRender, eMultimedia
  return own((o) => call(dev, 3, k.activate, IID_MASTER, CLSCTX_ALL, null, o));
}

// exe name out of a session identifier ("...\game.exe%b{...}"), for processes that can't be opened.
function exeFromId(ctl) {
  const p = [null];
  if (raw(ctl, 12, k.out, p) < 0 || !p[0]) return '';
  try { return /([^\\|]+\.exe)%b/i.exec(koffi.decode(p[0], 'char16_t', -1))?.[1] || ''; } finally { k.free(p[0]); }
}

// Every app sound session on every active output, like Windows' mixer.
function eachSession(en, own, fn) {
  const list = own((o) => call(en, 3, k.devices, 0, 1, o)); // eRender, DEVICE_STATE_ACTIVE
  for (let d = 0, n = readInt(list, 3); d < n; d++) {
    try {
      const dev = own((o) => call(list, 4, k.item, d, o));
      const mgr = own((o) => call(dev, 3, k.activate, IID_SESSIONS, CLSCTX_ALL, null, o));
      const all = own((o) => call(mgr, 5, k.out, o));
      for (let i = 0, c = readInt(all, 3); i < c; i++) {
        const base = own((o) => call(all, 4, k.item, i, o));
        const ctl = own((o) => call(base, 0, k.query, IID_CONTROL2, o));
        const state = readInt(ctl, 3); // 0 inactive, 1 active, 2 expired
        if (state === 2) continue;
        const system = raw(ctl, 15, k.none) === 0;
        const pid = [0];
        raw(ctl, 14, k.int, pid); // a success code other than 0 just means several processes share it
        const file = system ? '' : procs.imagePath(pid[0]);
        const exe = file ? path.basename(file) : system ? '' : exeFromId(ctl);
        const key = system ? 'system' : exe ? exe.toLowerCase() : `pid:${pid[0]}`;
        fn({ key, file, exe, system, active: state === 1, vol: own((o) => call(base, 0, k.query, IID_APP_VOLUME, o)) });
      }
    } catch (e) { lastError = e.message; } // one broken output doesn't hide the others
  }
}
let lastError = '';

const names = new Map(); // exe path -> readable name
function nameOf(s) {
  if (s.system) return 'System sounds';
  if (s.file && s.file.toLowerCase() === process.execPath.toLowerCase()) return 'Horus';
  if (s.file && !names.has(s.file)) names.set(s.file, procs.describeFile(s.file));
  return names.get(s.file) || s.exe.replace(/\.exe$/i, '') || 'Unknown app';
}

// { master: { volume, muted } | null, apps: [{ key, name, file, volume, muted, active }] }, null if unavailable
function list() {
  if (!load()) return null;
  return scope((en, own) => {
    let main = null;
    try { const m = master(en, own); main = { volume: readFloat(m, 9), muted: !!readInt(m, 15) }; } catch {}
    const apps = new Map();
    eachSession(en, own, (s) => {
      const volume = readFloat(s.vol, 4), muted = !!readInt(s.vol, 6);
      const a = apps.get(s.key);
      if (!a) { apps.set(s.key, { key: s.key, name: nameOf(s), file: s.file, volume, muted, active: s.active }); return; }
      // One app can have several sessions: show the one that is playing.
      if (s.active && !a.active) Object.assign(a, { volume, active: true });
      a.muted = a.muted && muted;
    });
    return { master: main, apps: [...apps.values()].sort((a, b) => (a.key === 'system') - (b.key === 'system') || a.name.localeCompare(b.name)) };
  });
}

// key: 'master' or an app's key from list(). change: { volume: 0-1 } and / or { muted }
function set(key, { volume, muted }) {
  if (!load()) return;
  scope((en, own) => {
    if (key === 'master') {
      const m = master(en, own);
      if (volume !== undefined) call(m, 7, k.setFloat, volume, null);
      if (muted !== undefined) call(m, 14, k.setInt, muted ? 1 : 0, null);
      return;
    }
    eachSession(en, own, (s) => {
      if (s.key !== key) return;
      if (volume !== undefined) call(s.vol, 3, k.setFloat, volume, null);
      if (muted !== undefined) call(s.vol, 5, k.setInt, muted ? 1 : 0, null);
    });
  });
}

module.exports = { list, set, lastError: () => lastError };
