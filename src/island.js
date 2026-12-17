// Clickable layer over the island: a click opens the performance and connection panel under it.
const $ = (id) => document.getElementById(id);
const fit = () => { if (!$('panel').hidden) overlay.send('islandFit', Math.ceil($('panel').getBoundingClientRect().bottom)); };
$('hit').onclick = () => overlay.send('islandToggle');
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('panel').hidden) overlay.send('islandToggle'); });
overlay.onState(({ islandDrop: d }) => {
  $('panel').hidden = !d.open;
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
overlay.send('ready');
