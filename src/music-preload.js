// Runs inside the YouTube Music page: reads the current song, does play/pause/skip with the
// page's own buttons and pins the volume to the overlay's setting.
const { ipcRenderer, contextBridge } = require('electron');

// ---------- volume: our level whatever the page says (same approach as feed-preload.js) ----------

let volume = 0.7;
const level = () => volume * volume;
const media = () => [...document.querySelectorAll('video, audio')];
const shareLevel = () => document.documentElement?.setAttribute('data-ovl-vol', String(level()));
function applyVolume(m) {
  if (Math.abs(m.volume - level()) > 0.005) m.volume = level();
}
if (contextBridge.executeInMainWorld) {
  try {
    contextBridge.executeInMainWorld({
      func: () => {
        const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume');
        if (!d?.set) return;
        Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
          configurable: true, enumerable: d.enumerable, get: d.get,
          set(v) {
            const root = document.documentElement;
            d.set.call(this, root?.hasAttribute('data-ovl-vol') ? Number(root.getAttribute('data-ovl-vol')) : v);
          },
        });
      },
    });
  } catch (e) {
    console.error('volume control setup failed', e);
  }
}
document.addEventListener('DOMContentLoaded', shareLevel);
for (const ev of ['loadstart', 'loadedmetadata', 'play', 'playing', 'volumechange']) {
  document.addEventListener(ev, (e) => { if (e.target instanceof HTMLMediaElement) { applyVolume(e.target); push(); } }, true);
}
document.addEventListener('pause', push, true);

// ---------- current song ----------

const bar = () => document.querySelector('ytmusic-player-bar');
const text = (sel) => bar()?.querySelector(sel)?.textContent.trim() || '';

function biggestArt(list) {
  let best = '';
  let size = 0;
  for (const a of list || []) {
    const n = Number(String(a.sizes || '').split('x')[0]) || 1;
    if (n >= size) { size = n; best = a.src; }
  }
  return best;
}

function read() {
  const meta = navigator.mediaSession?.metadata;
  const title = meta?.title || text('.title');
  const artist = meta?.artist || text('.byline').split('•')[0].trim();
  let art = biggestArt(meta?.artwork) || bar()?.querySelector('img')?.src || '';
  if (!/^https:\/\//.test(art)) art = '';
  const playing = media().some((m) => !m.paused && !m.ended && m.readyState > 2);
  return { has: !!title, title, artist, art, playing };
}

let last = '';
function push() {
  const s = read();
  const key = JSON.stringify(s);
  if (key === last) return;
  last = key;
  ipcRenderer.send('music:state', s);
}
setInterval(push, 1000);

// ---------- commands ----------

function click(sel) {
  const b = bar()?.querySelector(sel);
  if (!b) return false;
  b.click();
  return true;
}
const isPlaying = () => read().playing;

const COMMANDS = {
  toggle: () => click('#play-pause-button') || media().forEach((m) => (m.paused ? m.play().catch(() => {}) : m.pause())),
  play: () => { if (!isPlaying() && !click('#play-pause-button')) media()[0]?.play().catch(() => {}); },
  pause: () => { if (isPlaying() && !click('#play-pause-button')) media().forEach((m) => m.pause()); },
  next: () => click('.next-button'),
  prev: () => click('.previous-button'),
};
ipcRenderer.on('music:cmd', (_e, cmd) => {
  try { COMMANDS[cmd]?.(); } catch {}
  setTimeout(push, 300);
});
ipcRenderer.on('music:volume', (_e, v) => {
  volume = Math.min(1, Math.max(0, Number(v) || 0));
  shareLevel();
  media().forEach(applyVolume);
});
