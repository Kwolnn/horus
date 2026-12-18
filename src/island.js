// Clickable layer over the island: a click opens the performance and connection panel under it.
const $ = (id) => document.getElementById(id);
const fit = () => { if (!$('panel').hidden) overlay.send('islandFit', Math.ceil($('panel').getBoundingClientRect().bottom)); };
$('hit').onclick = () => overlay.send('islandToggle');
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('panel').hidden) overlay.send('islandToggle'); });
overlay.onState(({ islandDrop: d, show }) => {
  $('panel').hidden = !d.open;
  if (show) {
    for (const el of document.querySelectorAll('section[data-s]')) el.hidden = show[el.dataset.s] === false;
    $('none').hidden = [...document.querySelectorAll('section[data-s]')].some((el) => !el.hidden);
  }
  if (d.max) $('panel').style.maxHeight = `${d.max - 44}px`; // 44: the island above it
  $('hit').style.width = d.width ? `${d.width}px` : '';
  $('hit').setAttribute('aria-expanded', String(d.open));
  fit();
});

// Performance, sampled once a second while the panel is open.
const gb = (b) => (b / 2 ** 30).toFixed(1);
const shortName = (n) => n.replace(/\((R|TM)\)/g, '').replace(/^\d+th Gen /, '').replace(/^(NVIDIA )?(GeForce )?|^Intel Core /, '').replace(/ Laptop GPU$| CPU @.*$| \d+-Core Processor$/, '').trim();
function meter(id, pct, text, name) {
  const el = $(id);
  el.hidden = false;
  el.style.setProperty('--v', pct ?? 0);
  el.querySelector('span').replaceChildren(...[].concat(text));
  if (name !== undefined) el.querySelector('small').textContent = shortName(name);
}
overlay.onIsland(({ perf: p }) => {
  if (!p) return;
  meter('mCpu', p.cpu.load, p.cpu.load === null ? '…' : `${p.cpu.load}%`, p.cpu.name);
  meter('mRam', (p.ram.used / p.ram.total) * 100, `${gb(p.ram.used)} / ${gb(p.ram.total)} GB`);
  $('mGpu').hidden = !p.gpu;
  $('mVram').hidden = !p.gpu?.mem;
  if (p.gpu) {
    const text = [`${p.gpu.load}%`];
    if (p.gpu.temp !== null) {
      const t = document.createElement('em');
      t.textContent = `${p.gpu.temp}°C`;
      t.className = p.gpu.temp >= 90 ? 'max' : p.gpu.temp >= 85 ? 'hot' : '';
      text.push(' · ', t);
    }
    meter('mGpu', p.gpu.load, text, p.gpu.name);
  }
  if (p.gpu?.mem) meter('mVram', (p.gpu.mem.used / p.gpu.mem.total) * 100, `${gb(p.gpu.mem.used)} / ${gb(p.gpu.mem.total)} GB`);
  fit();
});

// One speed test result. Games and Steam show MB/s, so that's given too.
function tile(id, mbit, running, pct) {
  const el = $(id);
  const known = Number.isFinite(mbit);
  el.classList.toggle('empty', !known);
  el.classList.toggle('run', !!running);
  el.classList.toggle('wait', !!running && pct === undefined);
  el.style.setProperty('--v', pct ?? 0);
  el.querySelector('b').textContent = known ? (mbit >= 100 ? Math.round(mbit) : mbit) : '–';
  el.querySelector('small').textContent = known ? `${(mbit / 8).toFixed(1)} MB/s` : '';
}

// Network: router vs internet tells a Wi-Fi / cable problem from a provider problem.
const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
const line = (x) => (x ? (x.last === null ? 'no reply' : `${x.last} ms${x.loss ? ` · ${x.loss}% loss` : ''}${x.jitter >= 15 ? ` · jitter ${x.jitter}` : ''}`) : 'unknown');
overlay.onIsland((d) => {
  const n = d.net;
  if (n) {
    $('nRouter').textContent = line(n.router);
    $('nRouter').className = `nval ${n.router ? (n.router.last === null || n.router.loss >= 5 ? 'down' : 'good') : ''}`;
    $('nNet').textContent = line(n.internet);
    $('nNet').className = `nval ${n.state}`;
    $('nDrop').textContent = n.lastDrop ? `${ago(n.lastDrop.at)}, ${n.lastDrop.secs}s (${n.lastDrop.where === 'router' ? 'Wi-Fi / cable' : 'provider'})` : 'none';
    const routerBad = n.router && (n.router.last === null || n.router.loss >= 5);
    // The test fills the line, which disturbs the ping for the 60 s the numbers cover.
    const tested = d.speed?.running || Date.now() - (d.speed?.at || 0) < 60000;
    $('nHint').textContent = tested ? (n.state === 'good' ? '' : 'Ping is unsteady because of the speed test, it settles in a minute.')
      : routerBad ? 'Your router is dropping packets too: likely Wi-Fi or cable. Try a cable or move closer to the router.'
      : n.state !== 'good' ? 'Router is fine but the internet is unstable: likely your provider or line.' : '';
  }
  const sp = d.speed;
  $('speed').disabled = !!sp?.running;
  $('speed').textContent = !sp ? 'Start' : sp.running ? 'Testing…' : sp.error ? 'Failed, try again' : 'Test again';
  tile('tDown', sp?.down, sp?.running === 'download', sp?.pct);
  tile('tUp', sp?.up, sp?.running === 'upload');
  fit();
});
$('speed').onclick = () => overlay.send('speedTest');

// Timer: hours / minutes / seconds typed in, or changed with the arrows or the mouse wheel.
// While it runs the same digits count down; Pause, +1 min and Stop sit under them.
const LIMITS = { tH: 23, tM: 59, tS: 59 };
let tm = null, picked = null; // picked: what the user set, in seconds (null: last used)
const two = (n) => String(n).padStart(2, '0');
const parts = (secs) => [Math.floor(secs / 3600), Math.floor((secs % 3600) / 60), secs % 60];
const setDigits = (secs) => parts(Math.max(0, secs)).forEach((v, i) => { const el = $(['tH', 'tM', 'tS'][i]); if (document.activeElement !== el) el.value = two(v); });
const readDigits = () => ['tH', 'tM', 'tS'].reduce((sum, id, i) => sum + Math.min(LIMITS[id], Number($(id).value) || 0) * [3600, 60, 1][i], 0);
const busy = () => !!(tm?.end || tm?.left);
function step(id, d) {
  if (busy()) return;
  const max = LIMITS[id];
  $(id).value = two(((Number($(id).value) || 0) + d + max + 1) % (max + 1));
  picked = readDigits();
  drawTimer();
}
for (const b of document.querySelectorAll('[data-step]')) {
  const [id, d] = b.dataset.step.split(':');
  b.onclick = () => step(id, Number(d));
}
for (const id of Object.keys(LIMITS)) {
  const el = $(id);
  el.onwheel = (e) => { e.preventDefault(); step(id, e.deltaY < 0 ? 1 : -1); };
  el.onfocus = () => el.select();
  el.oninput = () => { el.value = el.value.replace(/\D/g, '').slice(0, 2); picked = readDigits(); drawTimer(); };
  el.onblur = () => { el.value = two(Math.min(LIMITS[id], Number(el.value) || 0)); picked = readDigits(); drawTimer(); };
  el.onkeydown = (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(id, e.key === 'ArrowUp' ? 1 : -1); el.select(); }
    if (e.key === 'Enter') { el.blur(); $('tMain').click(); }
  };
}
$('tMain').onclick = () => {
  if (tm?.end) return overlay.send('timer', { op: 'pause' });
  if (tm?.left) return overlay.send('timer', { op: 'resume' });
  const secs = tm?.done ? tm.total : readDigits(); // Start again: the same length
  if (secs > 0) overlay.send('timer', { op: 'start', secs });
};
$('tAdd').onclick = () => overlay.send('timer', { op: 'add', secs: 60 });
$('tStop').onclick = () => { picked = null; overlay.send('timer', { op: 'stop' }); };
let last = 0;
function drawTimer() {
  const run = busy(), done = !!tm?.done;
  const leftMs = tm?.end ? tm.end - Date.now() : tm?.left || 0;
  if (run) setDigits(Math.ceil(leftMs / 1000));
  else if (done) setDigits(0);
  else if (picked === null) setDigits(last);
  $('timerBox').className = [run && 'run', tm?.left && 'paused', done && 'done'].filter(Boolean).join(' ');
  $('tProg').querySelector('i').style.setProperty('--v', run && tm.total ? (100 * leftMs) / (tm.total * 1000) : 0);
  $('tMain').textContent = tm?.end ? 'Pause' : tm?.left ? 'Resume' : done ? 'Start again' : 'Start';
  $('tMain').disabled = !run && !done && readDigits() === 0;
  $('tAdd').hidden = !run;
  $('tStop').hidden = !run && !done;
  $('tStop').textContent = done ? 'OK' : 'Stop';
}
overlay.onIsland((d) => {
  tm = d.timer || null;
  if (d.timerLast) last = d.timerLast;
  drawTimer();
});
setInterval(() => { if (tm?.end && !$('panel').hidden) drawTimer(); }, 1000);
// Settings > Screen > Bar and island color.
overlay.onState(({ theme }) => { if (theme) document.documentElement.dataset.theme = theme; });
