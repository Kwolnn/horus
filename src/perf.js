// Performance numbers for the island panel: CPU, graphics card and memory. Read-only, no admin
// rights, and only sampled while the panel is open (asking a laptop's graphics card for its
// state keeps it awake).
// NVIDIA: the driver's own nvml.dll (load, temperature, memory). Other cards: Windows' "GPU
// Engine" counters (load only). CPU temperature needs a kernel driver, so it isn't shown.
const os = require('node:os');
let koffi;
try { koffi = require('koffi'); } catch {}

// ---------- CPU ----------
let lastCpu = null;
function cpuTimes() {
  let idle = 0, total = 0;
  for (const { times } of os.cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}
// Load since the previous sample, null for the first one.
function cpuLoad() {
  const now = cpuTimes(), was = lastCpu;
  lastCpu = now;
  if (!was || now.total <= was.total) return null;
  return Math.round(Math.min(1, Math.max(0, 1 - (now.idle - was.idle) / (now.total - was.total))) * 100);
}

// ---------- NVIDIA ----------
let nv = null; // loaded functions, false if there is no NVIDIA driver
function nvidia() {
  if (nv === null) {
    try {
      const l = koffi.load('nvml.dll');
      koffi.struct('HN_UTIL', { gpu: 'uint32', memory: 'uint32' });
      koffi.struct('HN_MEM', { total: 'uint64', free: 'uint64', used: 'uint64' });
      nv = {
        init: l.func('int nvmlInit_v2()'),
        shutdown: l.func('int nvmlShutdown()'),
        device: l.func('int nvmlDeviceGetHandleByIndex_v2(uint32 i, _Out_ void **dev)'),
        name: l.func('int nvmlDeviceGetName(void *dev, void *buf, uint32 n)'),
        util: l.func('int nvmlDeviceGetUtilizationRates(void *dev, _Out_ HN_UTIL *u)'),
        temp: l.func('int nvmlDeviceGetTemperature(void *dev, int sensor, _Out_ uint32 *t)'),
        mem: l.func('int nvmlDeviceGetMemoryInfo(void *dev, _Out_ HN_MEM *m)'),
        dev: null,
      };
    } catch { nv = false; }
  }
  if (!nv) return null;
  if (!nv.dev) {
    const d = [null];
    if (nv.init() !== 0) return null;
    if (nv.device(0, d) !== 0) { nv.shutdown(); return null; }
    nv.dev = d[0];
    const b = Buffer.alloc(96);
    nv.title = nv.name(nv.dev, b, 96) === 0 ? b.toString('latin1').replace(/\0[\s\S]*$/, '') : 'NVIDIA';
  }
  const u = {}, t = [0], m = {};
  if (nv.util(nv.dev, u) !== 0) return null;
  return {
    name: nv.title,
    load: u.gpu,
    temp: nv.temp(nv.dev, 0, t) === 0 ? t[0] : null,
    mem: nv.mem(nv.dev, m) === 0 ? { used: Number(m.used), total: Number(m.total) } : null,
  };
}

// ---------- other graphics cards ----------
let pdh = null;
// Opening the counters can take a second, so it runs on a worker thread.
function openCounters() {
  if (pdh.opening) return;
  pdh.opening = true;
  const q = [0], c = [0];
  const done = (ok) => {
    pdh.opening = false;
    if (ok && pdh.wanted) { pdh.query = q[0]; pdh.counter = c[0]; } else if (q[0]) pdh.close(q[0]);
  };
  pdh.open.async(null, 0, q, (e1, r1) => {
    if (e1 || r1 !== 0) return done(false);
    pdh.add.async(q[0], '\\GPU Engine(*)\\Utilization Percentage', 0, c, (e2, r2) => {
      if (e2 || r2 !== 0) return done(false);
      pdh.collect.async(q[0], (e3, r3) => done(!e3 && r3 === 0)); // a rate needs two samples: this is the first
    });
  });
}
function counters() {
  if (pdh === null) {
    try {
      const l = koffi.load('pdh.dll');
      pdh = {
        open: l.func('int32 __stdcall PdhOpenQueryW(void *src, uintptr_t user, _Out_ intptr_t *q)'),
        add: l.func('int32 __stdcall PdhAddEnglishCounterW(intptr_t q, str16 path, uintptr_t user, _Out_ intptr_t *c)'),
        collect: l.func('int32 __stdcall PdhCollectQueryData(intptr_t q)'),
        read: l.func('int32 __stdcall PdhGetFormattedCounterArrayW(intptr_t c, uint32 fmt, _Inout_ uint32 *size, _Out_ uint32 *n, void *buf)'),
        close: l.func('int32 __stdcall PdhCloseQuery(intptr_t q)'),
        query: 0, opening: false, wanted: false,
      };
    } catch { pdh = false; }
  }
  if (!pdh) return null;
  pdh.wanted = true;
  if (!pdh.query) { openCounters(); return null; }
  if (pdh.collect(pdh.query) !== 0) return null;
  const size = [0], n = [0];
  pdh.read(pdh.counter, 0x200, size, n, null); // PDH_FMT_DOUBLE; asks for the size
  if (!size[0]) return null;
  const buf = Buffer.alloc(size[0]);
  if (pdh.read(pdh.counter, 0x200, size, n, buf) !== 0) return null;
  // Items of 24 bytes: name pointer (into buf), status, value. Like Task Manager: add up the
  // processes per engine, show the busiest engine.
  const start = BigInt(koffi.address(buf));
  const engines = new Map();
  for (let i = 0; i < n[0]; i++) {
    if (buf.readUInt32LE(i * 24 + 8) > 1) continue; // no valid data
    const from = Number(buf.readBigUInt64LE(i * 24) - start);
    const engine = buf.toString('utf16le', from, from + 300).replace(/\0[\s\S]*$/, '').replace(/^pid_\d+_/, '');
    engines.set(engine, (engines.get(engine) || 0) + buf.readDoubleLE(i * 24 + 16));
  }
  return { name: '', load: Math.round(Math.min(100, Math.max(0, ...engines.values()))), temp: null, mem: null };
}

// { cpu: { name, load }, ram: { used, total }, gpu: { name, load, temp, mem } | null }
function sample() {
  const total = os.totalmem();
  let gpu = null;
  try { gpu = nvidia() || counters(); } catch (e) { console.error('Graphics card load failed:', e.message); }
  return { cpu: { name: (os.cpus()[0]?.model || '').trim(), load: cpuLoad() }, ram: { used: total - os.freemem(), total }, gpu };
}
// Panel closed: let go of the graphics card.
function stop() {
  lastCpu = null;
  if (nv && nv.dev) { nv.shutdown(); nv.dev = null; }
  if (pdh) {
    pdh.wanted = false;
    if (pdh.query) { pdh.close(pdh.query); pdh.query = 0; }
  }
}

module.exports = { sample, stop, counters };
