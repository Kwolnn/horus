// Memory popup: what uses RAM, a button to close each part, and Lite mode.
const $ = (id) => document.getElementById(id);
// Other programs need a second click; the rows are rebuilt every 3 s, so it's remembered here.
let sureId = '', sureTimer = null;
const closing = new Set();
overlay.onRam((r) => {
  for (const id of closing) if (!r.parts.some((p) => p.id === id)) closing.delete(id);
  $('total').textContent = r.text;
  const max = Math.max(...r.parts.map((p) => p.mb), 1);
  $('list').replaceChildren(...r.parts.flatMap((p) => {
    const row = document.createElement('div');
    row.className = 'item';
    row.dataset.p = p.id;
    const dot = document.createElement('span');
    dot.className = 'dot';
    const name = document.createElement('span');
    name.textContent = p.name;
    const mb = document.createElement('span');
    mb.className = 'mb';
    mb.textContent = p.text;
    row.append(dot, name, mb);
    if (p.kill) {
      const b = document.createElement('button');
      b.title = `Close ${p.name}`;
      const look = () => {
        b.className = sureId === p.id ? 'sure' : '';
        b.disabled = closing.has(p.id);
        if (b.disabled) b.textContent = '…';
        else if (sureId === p.id) b.textContent = 'Sure?';
        else b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      };
      look();
      b.onclick = () => {
        clearTimeout(sureTimer);
        if (p.confirm && sureId !== p.id) {
          sureId = p.id;
          sureTimer = setTimeout(() => { sureId = ''; document.querySelector('#list button.sure')?.reset(); }, 3000);
          return look();
        }
        sureId = '';
        if (p.confirm) { closing.add(p.id); setTimeout(() => closing.delete(p.id), 6000); }
        look();
        overlay.send('kill', p.id);
      };
      b.reset = look;
      row.append(b);
    } else {
      const s = document.createElement('span');
      s.className = 'spacer';
      row.append(s);
    }
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.dataset.p = p.id;
    const fill = document.createElement('i');
    fill.style.width = `${Math.round((p.mb / max) * 100)}%`;
    bar.append(fill);
    if (p.color) for (const el of [row, bar]) { el.style.setProperty('--c', p.color); el.style.setProperty('--g', p.color); }
    return [row, bar];
  }));
  overlay.send('tasksFit', Math.ceil(document.body.scrollHeight));
});
overlay.onState((s) => $('lite').classList.toggle('on', !!s.lite));
$('lite').onclick = () => overlay.send('lite');
addEventListener('keydown', (e) => { if (e.key === 'Escape') overlay.send('tasks'); });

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
    $('nHint').textContent = routerBad ? 'Your router is dropping packets too: likely Wi-Fi or cable. Try a cable or move closer to the router.'
      : n.state !== 'good' ? 'Router is fine but the internet is unstable: likely your provider or line.' : '';
  }
  const sp = d.speed;
  $('speed').disabled = !!sp?.running;
  $('nSpeed').textContent = !sp ? '' : sp.running ? `testing ${sp.running}…` : sp.error ? 'failed' : `↓ ${sp.down}  ↑ ${sp.up} Mbit/s`;
  overlay.send('tasksFit', Math.ceil(document.body.scrollHeight));
});
$('speed').onclick = () => overlay.send('speedTest');

// Speed up: background apps that are usually not needed, and the heaviest apps.
// Close needs two clicks (Close -> Sure?).
let lastScan = 0;
function appRow(g) {
  const row = document.createElement('div');
  row.className = 'app';
  const info = document.createElement('span');
  info.className = 'info';
  const name = document.createElement('b');
  name.textContent = g.name;
  info.append(name);
  if (g.why) { const w = document.createElement('small'); w.textContent = g.why; info.append(w); }
  const use = document.createElement('span');
  use.className = 'use';
  use.textContent = `${g.mb >= 1000 ? `${(g.mb / 1024).toFixed(1)} GB` : `${g.mb} MB`}${g.cpu >= 1 ? ` · ${g.cpu}%` : ''}`;
  const b = document.createElement('button');
  b.textContent = 'Close';
  b.title = `Close ${g.name}`;
  b.onclick = () => {
    if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = 'Sure?'; setTimeout(() => { b.classList.remove('sure'); b.textContent = 'Close'; }, 3000); return; }
    b.disabled = true; b.textContent = '…';
    overlay.send('closeApp', g.name);
  };
  row.append(info, use, b);
  return row;
}
function tag(text) { const t = document.createElement('div'); t.className = 'tag'; t.textContent = text; return t; }
function hint(text) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = text; return p; }
overlay.onIsland((d) => {
  $('rescan').disabled = !!d.scanning;
  const sc = d.scan;
  if (d.scanning && !sc) $('apps').replaceChildren(hint('Scanning…'));
  if (sc && sc.at !== lastScan) {
    lastScan = sc.at;
    const out = [];
    if (sc.unneeded.length) out.push(tag('Usually not needed while gaming'), ...sc.unneeded.map(appRow));
    else out.push(hint('No unneeded background apps found.'));
    if (sc.heavy.length) out.push(tag('Heaviest apps'), ...sc.heavy.map(appRow));
    $('apps').replaceChildren(...out);
  }
  const u = d.update;
  if (u) {
    $('vNum').textContent = `v${u.version}`;
    $('vState').className = `nval ${u.state}`;
    $('vState').textContent = { off: '', latest: 'Up to date', available: `v${u.latest} available`, error: 'Check failed' }[u.state] || '';
  }
  overlay.send('tasksFit', Math.ceil(document.body.scrollHeight));
});
$('rescan').onclick = () => overlay.send('scan');

// Updates: Windows Update, graphics drivers, CPU / BIOS.
let lastSys = 0;
function urow(title, sub, state, warn, btn, action, arg) {
  const row = document.createElement('div');
  row.className = 'urow';
  const info = document.createElement('span');
  info.className = 'info';
  const b = document.createElement('b');
  b.textContent = title;
  info.append(b);
  if (sub) { const s = document.createElement('small'); s.textContent = sub; s.title = sub; info.append(s); }
  row.append(info);
  if (state) { const st = document.createElement('span'); st.className = `st${warn ? ' warn' : ''}`; st.textContent = state; row.append(st); }
  if (btn) { const x = document.createElement('button'); x.textContent = btn; x.onclick = () => overlay.send(action, arg); row.append(x); }
  return row;
}
const yearOf = (d) => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '');
overlay.onIsland((d) => {
  $('sysCheck').disabled = !!d.sysChecking;
  $('sysCheck').textContent = d.sysChecking ? 'Checking…' : 'Check now';
  const s = d.system;
  if (!s || s.at === lastSys) return;
  lastSys = s.at;
  const rows = [];
  const w = s.windows;
  if (!w.ok) rows.push(urow('Windows Update', 'Could not check', 'Error', true, 'Open', 'openWU'));
  else if (w.updates.length) rows.push(urow('Windows Update', w.updates.map((u) => u.title).join(', '), `${w.updates.length} ${w.updates.length === 1 ? 'update' : 'updates'}`, true, 'Open', 'openWU'));
  else rows.push(urow('Windows Update', w.reboot ? 'Restart to finish installing' : '', w.reboot ? 'Restart' : 'Up to date', w.reboot));
  for (const g of s.gpus) {
    const name = g.name.replace(/\((R|TM)\)/g, '').replace(/^NVIDIA /, '');
    const sub = `Driver ${g.version}${g.date ? ` · ${yearOf(g.date)}` : ''}`;
    if (g.state === 'update') rows.push(urow(name, sub, `${g.latest} available`, true, 'Get', 'openDriver', g.name));
    else if (g.state === 'old') rows.push(urow(name, sub, 'May be outdated', true, 'Check', 'openDriver', g.name));
    else rows.push(urow(name, sub, 'Up to date'));
  }
  if (s.cpu) rows.push(urow(s.cpu.replace(/\((R|TM)\)/g, ''), `BIOS ${s.bios.version || '?'}${s.bios.date ? ` · ${yearOf(s.bios.date)}` : ''} · updates via Windows Update / ${(s.bios.maker || 'PC maker').split(/[ ,]/)[0]}`));
  $('sys').replaceChildren(...rows);
  overlay.send('tasksFit', Math.ceil(document.body.scrollHeight));
});
$('sysCheck').onclick = () => overlay.send('sysCheck');
$('vState').onclick = () => { if ($('vState').classList.contains('available')) overlay.send('openUpdate'); };
overlay.onToast?.((t) => { $('apps').prepend(hint(t)); });
overlay.send('ready');
