// Volume mixer popup: the Windows volume and one row per app that has sound.
const $ = (id) => document.getElementById(id);
const SPEAKER = '<path d="M4 9v6h4l5 4V5L8 9z"/>';
const WAVE = '<path d="M17 9a4 4 0 010 6"/>';
const CROSS = '<path d="M17 9l5 6M22 9l-5 6"/>';
const svg = (inner) => `<svg viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
const SEND_MS = 50; // while dragging, send at most one volume per 50 ms

const rows = new Map(); // key -> row; rows are kept between updates so a drag is never interrupted
function createRow(key) {
  const el = document.createElement('div');
  el.className = 'row';
  el.innerHTML = `${svg(SPEAKER + WAVE)}<div class="mid"><div class="top"><span class="name"></span><span class="pct"></span></div><input type="range" min="0" max="100"></div><button></button>`;
  const [slider, name, pct, button] = ['input', '.name', '.pct', 'button'].map((s) => el.querySelector(s));
  const row = { el, timer: null, muted: null, icon: '' };
  const paint = () => { slider.style.setProperty('--v', slider.value); pct.textContent = `${slider.value}%`; };
  const setMuted = (on) => {
    if (row.muted === on) return;
    row.muted = on;
    el.classList.toggle('muted', on);
    button.innerHTML = svg(SPEAKER + (on ? CROSS : WAVE));
    button.setAttribute('aria-pressed', String(on));
  };
  slider.oninput = () => {
    paint();
    if (Number(slider.value) > 0) setMuted(false); // turning it up also unmutes
    row.timer ??= setTimeout(() => { row.timer = null; overlay.send('mixerSet', { key, volume: slider.value / 100 }); }, SEND_MS);
  };
  button.onclick = () => { setMuted(!row.muted); overlay.send('mixerSet', { key, muted: row.muted }); };
  row.update = (a) => {
    name.textContent = name.title = a.name;
    slider.setAttribute('aria-label', `${a.name} volume`);
    button.title = `Mute / unmute ${a.name}`;
    button.setAttribute('aria-label', button.title);
    if (a.icon && a.icon !== row.icon) {
      row.icon = a.icon;
      const img = document.createElement('img');
      img.alt = '';
      img.src = a.icon;
      el.firstElementChild.replaceWith(img);
    }
    if (row.timer || slider.matches(':active')) return; // being dragged right now
    slider.value = Math.round(a.volume * 100);
    paint();
    setMuted(a.muted);
  };
  rows.set(key, row);
  return row;
}

overlay.onMixer((m) => {
  const apps = m?.apps || [];
  const main = m?.master ? [{ ...m.master, key: 'master', name: 'Windows volume' }] : [];
  const keep = new Set([...main, ...apps].map((a) => a.key));
  for (const [key, row] of rows) if (!keep.has(key)) { clearTimeout(row.timer); row.el.remove(); rows.delete(key); }
  for (const [box, list] of [[$('master'), main], [$('apps'), apps]]) {
    list.forEach((a, i) => {
      const row = rows.get(a.key) || createRow(a.key);
      row.update(a);
      if (box.children[i] !== row.el) box.insertBefore(row.el, box.children[i] || null);
    });
  }
  $('hint').hidden = apps.length > 0;
  $('hint').textContent = !m ? 'Windows audio is not available.' : !m.master ? 'No sound output found.' : 'No app is using sound right now.';
  overlay.send('mixerFit', Math.ceil(document.body.scrollHeight));
});
$('close').onclick = () => overlay.send('mixer');
addEventListener('keydown', (e) => { if (e.key === 'Escape') overlay.send('mixer'); });
