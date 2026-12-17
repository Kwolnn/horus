// Connection monitor: one tiny ping per second to your router and to the internet, so you can
// tell a Wi-Fi / cable problem (router fails too) from a provider problem (only internet fails).
// Uses Windows' own ICMP functions on a worker thread; no ping.exe, no admin rights.
// The speed test runs only when asked (it downloads ~25 MB and uploads ~8 MB).
let koffi;
try { koffi = require('koffi'); } catch {}

const INTERNET = '1.1.1.1';
const WINDOW = 60; // seconds of history used for loss / jitter

let api = null;
function load() {
  if (api !== null) return api;
  try {
    const ip = koffi.load('iphlpapi.dll');
    api = {
      create: ip.func('intptr_t __stdcall IcmpCreateFile()'),
      echo: ip.func('uint32_t __stdcall IcmpSendEcho(intptr_t h, uint32_t dest, void *req, uint16_t size, void *opts, void *reply, uint32_t replySize, uint32_t timeout)'),
      route: ip.func('uint32_t __stdcall GetBestRoute(uint32_t dest, uint32_t src, void *row)'),
      bestIf: ip.func('uint32_t __stdcall GetBestInterface(uint32_t dest, _Out_ uint32_t *idx)'),
      ifEntry: ip.func('uint32_t __stdcall GetIfEntry2(void *row)'),
    };
  } catch (e) {
    console.error('Network monitor unavailable:', e.message);
    api = false;
  }
  return api;
}

const toAddr = (s) => s.split('.').reduce((n, p, i) => n + (Number(p) << (8 * i)) >>> 0, 0);
const fromAddr = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255].join('.');

// Default gateway (your router) for traffic to the internet.
function gateway() {
  if (!load()) return null;
  const row = Buffer.alloc(56);
  if (api.route(toAddr(INTERNET), 0, row) !== 0) return null;
  const hop = row.readUInt32LE(12);
  return hop ? fromAddr(hop) : null;
}

// The network adapter used for the internet: name, Wi-Fi or cable, link speed, byte counters.
// MIB_IF_ROW2 offsets: Alias 28, Type 1128, ReceiveLinkSpeed 1200, InOctets 1208, OutOctets 1280.
function adapter() {
  const idx = [0];
  if (api.bestIf(toAddr(INTERNET), idx) !== 0) return null;
  const row = Buffer.alloc(1352);
  row.writeUInt32LE(idx[0], 8);
  if (api.ifEntry(row) !== 0) return null;
  const type = row.readUInt32LE(1128);
  return {
    name: row.toString('utf16le', 28, 542).replace(/\0[\s\S]*$/, ''),
    kind: type === 71 ? 'wifi' : type === 6 ? 'cable' : 'other',
    linkMbps: Math.round(Number(row.readBigUInt64LE(1200)) / 1e6),
    rx: row.readBigUInt64LE(1208),
    tx: row.readBigUInt64LE(1280),
  };
}

function pinger(host) {
  const handle = api.create();
  const req = Buffer.alloc(32, 0x61);
  const reply = Buffer.alloc(256);
  return () => new Promise((resolve) => {
    api.echo.async(handle, toAddr(host), req, req.length, null, reply, reply.length, 1000, (err, n) => {
      // ICMP_ECHO_REPLY: Address, Status (0 = success), RoundTripTime
      if (err || !n || reply.readUInt32LE(4) !== 0) return resolve(null);
      resolve(reply.readUInt32LE(8));
    });
  });
}

function stats(list) {
  const got = list.filter((v) => v !== null);
  const loss = list.length ? Math.round(((list.length - got.length) / list.length) * 100) : 0;
  const last = list.length ? list[list.length - 1] : null;
  const avg = got.length ? Math.round(got.reduce((a, b) => a + b, 0) / got.length) : null;
  let jitter = 0;
  for (let i = 1; i < got.length; i++) jitter += Math.abs(got[i] - got[i - 1]);
  jitter = got.length > 1 ? Math.round(jitter / (got.length - 1)) : 0;
  return { last, avg, loss, jitter };
}

// onUpdate(state) every second; onEvent(text) when the connection drops or comes back.
function start(onUpdate, onEvent) {
  if (!load()) return () => {};
  let gw = gateway();
  let pingGw = gw && pinger(gw);
  const pingNet = pinger(INTERNET);
  const hist = { router: [], internet: [] };
  let down = null; // { since, routerOk }
  let routerSeen = false; // some routers never answer ping; then the router is 'unknown'
  let lastDrop = null;
  let tick = 0;
  let busy = false;
  let prev = null;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      // Live traffic of the whole PC on that adapter (bytes per second).
      let link = null;
      try {
        const a = adapter();
        if (a) {
          const now = Date.now();
          const same = prev && prev.name === a.name;
          const dt = same ? (now - prev.at) / 1000 : 0;
          link = { name: a.name, kind: a.kind, linkMbps: a.linkMbps, down: dt > 0 ? Math.max(0, Number(a.rx - prev.rx) / dt) : 0, up: dt > 0 ? Math.max(0, Number(a.tx - prev.tx) / dt) : 0 };
          prev = { name: a.name, rx: a.rx, tx: a.tx, at: now };
        }
      } catch {}
      if (++tick % 30 === 0) { const g = gateway(); if (g !== gw) { gw = g; pingGw = gw && pinger(gw); } }
      const [r, n] = await Promise.all([pingGw ? pingGw() : null, pingNet()]);
      for (const [k, v] of [['router', r], ['internet', n]]) { hist[k].push(v); if (hist[k].length > WINDOW) hist[k].shift(); }
      if (n === null && !down) down = { since: Date.now(), routerOk: r !== null || !routerSeen };
      if (n !== null && down) {
        const secs = Math.round((Date.now() - down.since) / 1000);
        if (secs >= 2) {
          lastDrop = { at: down.since, secs, where: down.routerOk ? 'internet' : 'router' };
          onEvent(`Connection dropped for ${secs}s (${down.routerOk ? 'router OK: provider / internet side' : 'router unreachable too: Wi-Fi / cable side'})`);
        }
        down = null;
      }
      if (r !== null) routerSeen = true;
      const router = stats(hist.router);
      const internet = stats(hist.internet);
      const state = n === null ? 'down' : internet.loss >= 5 || internet.jitter >= 40 || (routerSeen && router.loss >= 5) ? 'unstable' : 'good';
      onUpdate({ gateway: gw, router: gw && routerSeen ? router : null, internet, state, lastDrop, link, history: hist.internet.slice(-40) });
    } finally {
      busy = false;
    }
  }, 1000);
  return () => clearInterval(timer);
}

// Download / upload speed in Mbit/s against Cloudflare's public speed test.
// progress({ running, down, pct }): down is live while downloading, then the final number.
async function speedTest(progress = () => {}) {
  const mbps = (bytes, ms) => Math.round(((bytes * 8) / (ms / 1000) / 1e6) * 10) / 10;
  const size = 25e6;
  progress({ running: 'download' });
  let t = Date.now();
  const res = await fetch(`https://speed.cloudflare.com/__down?bytes=${size}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`); // e.g. too many tests in a row
  let got = 0, shown = t;
  for await (const chunk of res.body) {
    got += chunk.length;
    const now = Date.now();
    if (now - shown < 150) continue;
    shown = now;
    progress({ running: 'download', down: mbps(got, now - t), pct: Math.round((got / size) * 100) });
  }
  const down = mbps(got, Date.now() - t);
  progress({ running: 'upload', down });
  const body = Buffer.alloc(8e6, 0x61);
  t = Date.now();
  const sent = await fetch('https://speed.cloudflare.com/__up', { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } });
  if (!sent.ok) throw new Error(`HTTP ${sent.status}`);
  const up = mbps(body.length, Date.now() - t);
  return { down, up };
}

module.exports = { start, speedTest };
