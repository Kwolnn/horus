const $ = (id) => document.getElementById(id);
// Simplified app marks for the bar (title shows the name).
const ICONS = {
  youtube: '<path fill="#ff0033" d="M17.8 9.6l-1.7-.9 1.4-.8a3.9 3.9 0 00-3.8-6.8L6.6 5.4a3.9 3.9 0 00.1 6.9l1.7.9-1.4.8a3.9 3.9 0 003.8 6.8l7.1-4.3a3.9 3.9 0 00-.1-6.9z"/><path fill="#fff" d="M10 15V9l5 3z"/>',
  tiktok: ['#25f4ee', '#fe2c55', '#fff'].map((c, i) => `<path fill="${c}" transform="translate(${[-0.7, 0.7, 0][i]} ${[-0.5, 0.5, 0][i]})" d="M16.2 3c.4 2.1 1.7 3.6 3.9 3.8v3a7 7 0 01-3.9-1.2v6.1a5.6 5.6 0 11-5.6-5.6l.9.1v3.1a2.6 2.6 0 102 2.5V3z"/>`).join(''),
  instagram: '<defs><radialGradient id="ig" cx="30%" cy="107%" r="150%"><stop offset="0" stop-color="#fdf497"/><stop offset=".05" stop-color="#fdf497"/><stop offset=".45" stop-color="#fd5949"/><stop offset=".6" stop-color="#d6249f"/><stop offset=".9" stop-color="#285aeb"/></radialGradient></defs><rect x="2" y="2" width="20" height="20" rx="6" fill="url(#ig)"/><rect x="5.6" y="5.6" width="12.8" height="12.8" rx="3.8" fill="none" stroke="#fff" stroke-width="1.7"/><circle cx="12" cy="12" r="3.1" fill="none" stroke="#fff" stroke-width="1.7"/><circle cx="16.1" cy="7.9" r="1" fill="#fff"/>',
  x: '<path fill="#f4f4f7" d="M17.8 3h3.1l-6.8 7.7L22 21h-6.2l-4.9-6.4L5.3 21H2.2l7.2-8.3L1.8 3h6.4l4.4 5.8zm-1.1 16.2h1.7L7.4 4.7H5.6z"/>',
  music: '<circle cx="12" cy="12" r="10" fill="#ff0033"/><circle cx="12" cy="12" r="5.6" fill="none" stroke="#fff" stroke-width="1.3"/><path fill="#fff" d="M10.4 9.6v4.8l4-2.4z"/>',
};
const icon = (id) => `<svg class="brand" viewBox="0 0 24 24" aria-hidden="true">${ICONS[id] || ''}</svg>`;
const PLAY = 'M8 5l11 7-11 7z';
const PAUSE = 'M7 5h4v14H7zM13 5h4v14h-4z';

// Filled part of a slider (ui.css --v)
const paint = (el) => el.style.setProperty('--v', el.value);
const setSlider = (el, v) => { if (document.activeElement !== el) el.value = v; paint(el); };

overlay.onState((s) => {
  const c = s.chat || {};
  const tr = s.tracker || {};
  $('trackerBtn').hidden = tr.on === false;
  $('trackerBtn').classList.toggle('loaded', !!tr.loaded);
  $('trackerBtn').classList.toggle('shown', !!tr.shown);
  $('trackerDot').hidden = !tr.match;
  $('trackerBtn').title = tr.match ? 'Tracker: LoL match, enemy stats ready' : 'Tracker: game stats';
  slotButtons(s.slots || []);
  $('keysBtn').classList.toggle('has-update', !!s.updates);
  $('keysBtn').title = s.updates ? 'Settings: updates available' : 'Settings';
  $('mixerBtn').classList.toggle('shown', !!s.mixer);
  $('chatBtn').classList.toggle('loaded', !!c.loaded);
  $('chatBtn').classList.toggle('shown', !!c.shown);
  $('chatBadge').hidden = !c.unread;
  $('chatBadge').textContent = c.unread > 99 ? '99+' : String(c.unread || '');
  $('chatBtn').title = c.unread ? `WhatsApp: ${c.unread} unread` : 'WhatsApp';
  $('apps').replaceChildren(...s.platforms.map((p) => {
    const b = document.createElement('button');
    b.className = ['app', p.id === s.current && 'now', !p.on && 'off'].filter(Boolean).join(' ');
    b.dataset.p = p.id;
    b.innerHTML = icon(p.id);
    b.setAttribute('aria-label', p.label);
    b.title = p.on ? `${p.label} · Click: show · Right-click: turn off` : `${p.label} (off) · Click or right-click: turn on`;
    b.onclick = () => overlay.send(p.on ? 'select' : 'on', p.id);
    b.oncontextmenu = () => overlay.send(p.on ? 'off' : 'on', p.id);
    return b;
  }));
  document.body.classList.toggle('musiconly', !s.platforms.some((p) => p.on));
  $('wave').setAttribute('d', s.muted ? 'M17 9l5 6M22 9l-5 6' : 'M17 9a4 4 0 010 6');
  setSlider($('vig'), s.vignette * 100);
  setSlider($('vol'), s.muted ? 0 : s.volume * 100);
  $('vol').title = `Video volume ${Math.round(s.volume * 100)}%`;
  music(s.music || {});
});

// The apps the user put on the bar (their icon, or the first letter if there's none).
function slotButtons(list) {
  const box = $('slots');
  while (box.children.length > list.length) box.lastChild.remove();
  list.forEach((a, i) => {
    let b = box.children[i];
    if (!b) {
      b = document.createElement('button');
      b.className = 'slotBtn';
      b.onclick = () => overlay.send('slot', i);
      box.append(b);
    }
    slotButton(b, a);
  });
}
function slotButton(b, a) {
  b.classList.toggle('shown', a.shown);
  b.title = `${a.name}: show / hide`;
  b.setAttribute('aria-label', a.name);
  const look = a.icon || a.name[0].toUpperCase();
  if (b.dataset.look === look) return;
  b.dataset.look = look;
  if (a.icon) { const i = new Image(); i.alt = ''; i.src = a.icon; b.replaceChildren(i); } else b.textContent = look;
}

function music(m) {
  const p = $('player');
  p.classList.toggle('empty', !m.loaded);
  p.classList.toggle('playing', !!m.playing);
  p.classList.toggle('shown', !!m.shown);
  p.classList.toggle('owns', !!m.owns);
  $('title').textContent = m.has ? m.title : 'Pick a song';
  $('artist').textContent = m.has ? m.artist : 'Click here to choose';
  $('title').title = m.has ? `${m.title} · ${m.artist}` : '';
  const art = m.art || '';
  if ($('art').dataset.src !== art) {
    $('art').dataset.src = art;
    if (art) $('art').src = art; else $('art').removeAttribute('src');
    $('glow').style.backgroundImage = art ? `url("${art.replace(/["\\]/g, '')}")` : 'none';
  }
  $('mIcon').setAttribute('d', m.playing ? PAUSE : PLAY);
  $('mPlay').title = m.playing ? 'Pause' : 'Play';
  setSlider($('mVol'), (m.volume ?? 0.6) * 100);
  $('mVol').title = `Music volume ${Math.round((m.volume ?? 0.6) * 100)}%`;
}

document.querySelectorAll('[data-a]').forEach((b) => { b.onclick = () => overlay.send(b.dataset.a); });
$('vig').oninput = (e) => { paint(e.target); overlay.send('vignette', e.target.value / 100); };
$('vol').oninput = (e) => { paint(e.target); overlay.send('volume', e.target.value / 100); };
$('mVol').oninput = (e) => { paint(e.target); overlay.send('musicVolume', e.target.value / 100); };
$('art').onerror = () => $('art').removeAttribute('src');
// Clicking the cover or song title shows / hides the Music page (to pick songs).
$('open').onclick = () => overlay.send('music');
$('open').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); overlay.send('music'); } };

let t;
overlay.onToast((text) => {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(t);
  t = setTimeout(() => $('toast').classList.remove('show'), 1800);
});
overlay.send('ready');

// Memory used by the app; hover for a per-feed breakdown.
overlay.onRam((r) => { $('ramVal').textContent = r.text; });
// Popups open above the button that was clicked.
for (const [id, action] of [['ram', 'tasks'], ['mixerBtn', 'mixer']]) $(id).onclick = () => { const r = $(id).getBoundingClientRect(); overlay.send(action, r.x + r.width / 2); };

// Laptop battery. Hidden on PCs without one.
(async () => {
  if (!navigator.getBattery) return;
  const b = await navigator.getBattery();
  const show = () => {
    const pct = Math.round(b.level * 100);
    const none = b.charging && b.level === 1 && b.chargingTime === 0 && b.dischargingTime === Infinity && !window.__hadBattery;
    $('bat').hidden = none;
    if (none) return;
    window.__hadBattery = true;
    $('batVal').textContent = `${pct}%`;
    $('batFill').setAttribute('width', String(Math.max(1, 13 * b.level)));
    $('batBolt').hidden = !b.charging;
    $('bat').classList.toggle('charging', b.charging);
    $('bat').classList.toggle('low', !b.charging && pct <= 20);
    $('bat').title = b.charging ? `Battery ${pct}%, charging` : `Battery ${pct}%`;
  };
  for (const ev of ['levelchange', 'chargingchange', 'chargingtimechange', 'dischargingtimechange']) b.addEventListener(ev, show);
  show();
})();

// New WhatsApp message: a soft two-note chime, generated here so no sound file is needed.
let audio;
overlay.onDing(() => {
  audio ||= new AudioContext();
  const t = audio.currentTime;
  for (const [i, f] of [[0, 880], [1, 1320]]) {
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.type = 'sine';
    o.frequency.value = f;
    g.gain.setValueAtTime(0, t + i * 0.09);
    g.gain.linearRampToValueAtTime(0.06, t + i * 0.09 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.25);
    o.connect(g).connect(audio.destination);
    o.start(t + i * 0.09);
    o.stop(t + i * 0.09 + 0.3);
  }
});

// Timer alarm: a soft three-note bell, played three times (unlike the short WhatsApp chime).
overlay.onAlarm(() => {
  audio ||= new AudioContext();
  const t0 = audio.currentTime + 0.05;
  for (let r = 0; r < 3; r++) {
    [523.25, 659.25, 783.99].forEach((f, i) => {
      const t = t0 + r * 1.1 + i * 0.16;
      for (const [mult, vol] of [[1, 0.09], [2, 0.025], [3, 0.01]]) { // a few overtones sound like a bell
        const o = audio.createOscillator();
        const g = audio.createGain();
        o.type = 'sine';
        o.frequency.value = f * mult;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(vol, t + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
        o.connect(g).connect(audio.destination);
        o.start(t);
        o.stop(t + 0.95);
      }
    });
  }
});

$('musicStart').innerHTML = icon('music');
// Settings > Screen > Bar and island color.
overlay.onState(({ theme }) => { if (theme) document.documentElement.dataset.theme = theme; });
