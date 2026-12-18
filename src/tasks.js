// Memory popup: what uses RAM, with a button to close each part, and apps worth closing.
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
      b.title = p.restart ? 'Restart Horus (frees its memory, back in the tray)' : `Close ${p.name}`;
      const look = () => {
        b.className = sureId === p.id ? 'sure' : '';
        b.disabled = closing.has(p.id);
        if (b.disabled) b.textContent = '…';
        else if (sureId === p.id) b.textContent = 'Sure?';
        else b.innerHTML = p.restart ? '<svg viewBox="0 0 24 24"><path d="M19 12a7 7 0 1 1-2.05-4.95M19 4v4h-4"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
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
    // Horus split by what each of its processes does.
    const inner = (p.inner || []).map((x) => {
      const sub = document.createElement('div');
      sub.className = `sub${x.id === 'camera' ? ' warn' : ''}`;
      sub.title = x.why;
      const n = document.createElement('span');
      n.textContent = x.name;
      const v = document.createElement('span');
      v.className = 'mb';
      v.textContent = x.text;
      const meter = document.createElement('i');
      meter.style.setProperty('--v', Math.round((x.mb / Math.max(p.mb, 1)) * 100));
      sub.append(n, v, meter);
      return sub;
    });
    return [row, bar, ...inner];
  }));
  overlay.send('tasksFit', Math.ceil(document.body.scrollHeight));
});
addEventListener('keydown', (e) => { if (e.key === 'Escape') overlay.send('tasks'); });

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
  overlay.send('tasksFit', Math.ceil(document.body.scrollHeight));
});
$('rescan').onclick = () => overlay.send('scan');
overlay.onState(({ show }) => {
  if (!show || $('speedup').hidden === (show.speedup === false)) return;
  $('speedup').hidden = show.speedup === false;
  overlay.send('tasksFit', Math.ceil(document.body.scrollHeight));
});

overlay.onToast?.((t) => { $('apps').prepend(hint(t)); });
overlay.send('ready');
