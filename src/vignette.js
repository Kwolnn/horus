// Full-screen layer under the panels: the vignette, and the island at the top.
const $ = (id) => document.getElementById(id);
const clock = () => { $('time').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); };
clock();
setInterval(clock, 1000);

// Weather icons, drawn here (colored, crisp at any size).
const CLOUD = (fill) => `<path fill="${fill}" d="M7.5 19h9.2a4.3 4.3 0 00.6-8.56A6 6 0 005.8 11.3 3.9 3.9 0 007.5 19z"/>`;
const SUN = (cx, cy, r) => `<g fill="#ffcf4a" stroke="#ffcf4a" stroke-width="1.6" stroke-linecap="round"><circle cx="${cx}" cy="${cy}" r="${r}" stroke="none"/>${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => { const t = (a * Math.PI) / 180; const p = (k) => [cx + Math.cos(t) * r * k, cy + Math.sin(t) * r * k].map((n) => n.toFixed(1)); const [x1, y1] = p(1.45); const [x2, y2] = p(1.9); return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`; }).join('')}</g>`;
const MOON = (cx, cy, r) => `<path fill="#e7e5ff" d="M${cx + r * 0.35} ${cy - r}a${r} ${r} 0 1 0 ${r * 0.65} ${r * 1.55}A${r * 0.8} ${r * 0.8} 0 0 1 ${cx + r * 0.35} ${cy - r}z"/>`;
const drops = (c, n) => [6.5, 11, 15.5].slice(0, n).map((x) => `<line x1="${x}" y1="20.5" x2="${x - 1.2}" y2="23" stroke="${c}" stroke-width="1.7" stroke-linecap="round"/>`).join('');
const WX = {
  clear: (night) => (night ? MOON(12, 12, 7) : SUN(12, 12, 4.6)),
  partly: (night) => (night ? MOON(9, 8, 5) : SUN(9, 8, 3.4)) + CLOUD('#dfe5ef'),
  cloudy: () => `<g transform="translate(3 -3) scale(.7)">${CLOUD('#9aa3b2')}</g>` + CLOUD('#dfe5ef'),
  fog: () => CLOUD('#c7ceda') + '<g stroke="#9aa3b2" stroke-width="1.6" stroke-linecap="round"><line x1="4" y1="21.5" x2="16" y2="21.5"/><line x1="8" y1="23.5" x2="20" y2="23.5"/></g>',
  drizzle: () => `<g transform="translate(0 -2)">${CLOUD('#dfe5ef')}</g>` + drops('#7cc4ff', 2),
  rain: () => `<g transform="translate(0 -2)">${CLOUD('#c9d1de')}</g>` + drops('#4ea8ff', 3),
  snow: () => `<g transform="translate(0 -2)">${CLOUD('#e9eef6')}</g>` + '<g fill="#ffffff"><circle cx="7" cy="21.5" r="1.2"/><circle cx="12" cy="23" r="1.2"/><circle cx="17" cy="21.5" r="1.2"/></g>',
  storm: () => `<g transform="translate(0 -2)">${CLOUD('#8f98a8')}</g>` + '<path fill="#ffcf4a" d="M12.5 15.5l-3 5h2.6l-1.3 3.5 4.2-5.4h-2.6l1.6-3.1z"/>',
};

const ICON_WIFI = '<svg viewBox="0 0 24 24"><path d="M2 9a15 15 0 0120 0M5 12.5a10 10 0 0114 0M8.5 16a5 5 0 017 0"/><circle cx="12" cy="19.5" r="1" fill="currentColor"/></svg>';
const ICON_CABLE = '<svg viewBox="0 0 24 24"><rect x="5" y="3" width="14" height="10" rx="2"/><path d="M9 13v4h6v-4M12 17v4M9 7h.01M12 7h.01M15 7h.01"/></svg>';
const rate = (b) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB/s` : b >= 1e3 ? `${Math.round(b / 1e3)} KB/s` : `${Math.round(b)} B/s`);

overlay.onState((s) => {
  $('vig').style.opacity = s.pinned ? 0 : s.vignette;
  $('island').hidden = !s.island;
  $('more').setAttribute('class', s.islandDrop.open ? 'open' : '');
  $('more').style.display = s.pinned ? 'none' : '';
  const n = s.chat?.loaded ? s.chat.unread : 0;
  $('chat').hidden = !n;
  $('chatN').textContent = n > 99 ? '99+' : String(n);
});

overlay.onIsland((d) => {
  if (d.weather) {
    $('weather').hidden = false;
    $('weather').innerHTML = '';
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('class', 'wx');
    icon.innerHTML = (WX[d.weather.kind] || WX.cloudy)(d.weather.night);
    const tip = document.createElement('title');
    tip.textContent = d.weather.text;
    icon.prepend(tip);
    const temp = document.createElement('b');
    temp.textContent = `${d.weather.temp}°`;
    const city = document.createElement('span');
    city.className = 'muted';
    city.textContent = d.weather.city;
    $('weather').append(icon, temp, city);
  }
  const n = d.net;
  if (n) {
    $('net').hidden = false;
    $('ndot').className = `ndot ${n.state}`;
    $('nlink').innerHTML = n.link?.kind === 'cable' ? ICON_CABLE : n.link?.kind === 'wifi' ? ICON_WIFI : '';
    if (n.state === 'down') {
      $('nping').textContent = n.router && n.router.last !== null ? 'No internet' : 'No connection';
      $('nq').textContent = n.router && n.router.last !== null ? 'router OK' : '';
    } else {
      $('nping').textContent = `${n.internet.last} ms`;
      $('nq').textContent = `±${n.internet.jitter} · ${n.internet.loss}% loss`;
    }
    // Ping graph of the last 40 seconds (gaps = lost packets drawn at the top).
    const h = n.history || [];
    const max = Math.max(40, ...h.filter((v) => v !== null));
    $('sparkLine').setAttribute('points', h.map((v, i) => `${((i / Math.max(1, h.length - 1)) * 80).toFixed(1)},${v === null ? 1 : (17 - (v / max) * 15).toFixed(1)}`).join(' '));
    $('spark').setAttribute('class', n.state);
    $('nrate').textContent = n.link ? `↓ ${rate(n.link.down)}  ↑ ${rate(n.link.up)}` : '';
  }
});
// Timer countdown next to the clock.
let tm = null;
const left = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(x).padStart(2, '0')}`; };
function drawTimer() {
  $('timer').hidden = !tm;
  if (!tm) return;
  $('timer').className = tm.done ? 'done' : tm.left ? 'paused' : '';
  $('timerT').textContent = tm.done ? "Time's up" : left(tm.end ? tm.end - Date.now() : tm.left);
}
overlay.onIsland((d) => { tm = d.timer || null; drawTimer(); });
setInterval(() => { if (tm?.end) drawTimer(); }, 1000);
// Updates badge: app update + Windows updates + GPU drivers. Tick when all is current.
overlay.onIsland((d) => {
  const app = d.update?.state === 'available' ? 1 : 0;
  const sys = d.system;
  const known = sys || d.update?.state === 'latest' || app;
  $('upd').hidden = !known;
  if (!known) return;
  const n = d.updatesSeen ? 0 : app + (sys ? sys.pending : 0);
  const restart = !d.updatesSeen && !!sys?.windows.reboot;
  $('upd').className = n || restart ? 'available' : 'latest';
  $('upd').innerHTML = n || restart
    ? '<svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>'
    : '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  if (n) $('upd').append(String(n));
  else if (restart) $('upd').append('Restart');
});
// The clickable layer follows the island's size.
new ResizeObserver(() => {
  const r = $('island').getBoundingClientRect();
  if (r.width) overlay.send('islandRect', { x: r.x, y: r.y, width: r.width, height: r.height });
}).observe($('island'));
// Settings > Screen > Bar and island color.
overlay.onState(({ theme }) => { if (theme) document.documentElement.dataset.theme = theme; });
