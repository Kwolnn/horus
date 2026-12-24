// Runs inside every feed page: next/previous video, play/pause,
// ad skipping and finding links. Site-specific parts live in SITES.
const { ipcRenderer, contextBridge } = require('electron');

const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').slice(name.length + 3);
const platform = arg('feed-platform');
const adWords = new Set(JSON.parse(decodeURIComponent(arg('feed-adwords') || '%5B%5D')).map((w) => w.toLowerCase()));

let active = false;
let mixed = true;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SITES = {
  youtube: {
    next: ['#navigation-button-down button'],
    prev: ['#navigation-button-up button'],
    // If an ad card covers the middle of the screen, the current video is an ad.
    isAd: () => [...document.querySelectorAll('ytd-shorts ytd-ad-slot-renderer')].some((e) => {
      const r = e.getBoundingClientRect();
      return r.height > 0 && r.top < innerHeight / 2 && r.bottom > innerHeight / 2;
    }),
    loggedOut: () => !!document.querySelector('#masthead-container a[href*="ServiceLogin"]'),
    share: async () => click(labelled('ytd-shorts button[aria-label]')),
    link: () => (/\/shorts\/[\w-]+/.test(location.pathname) ? location.origin + location.pathname : null),
  },
  tiktok: {
    // TikTok keeps captions and labels outside the video card, in a shared layer.
    labels: '[data-e2e="anchoring-chrome-host"], [data-e2e="anchoring-description-layer"]',
    next: ['button[data-e2e="feed-navigation-next"]', 'button[data-e2e="arrow-right"]'],
    prev: ['button[data-e2e="feed-navigation-prev"]', 'button[data-e2e="arrow-left"]'],
    loggedOut: () => !!document.querySelector('[data-e2e="top-login-button"]'),
    share: async () => {
      if (!click(onScreen('[data-e2e="share-icon"]'))) return false;
      const send = await waitFor(() => document.querySelector('[data-e2e="share-message"]'), 2000);
      if (send) (send.querySelector('button, [role="button"], a') || send).click();
      return true;
    },
    link: (item) => {
      if (/\/video\/\d+/.test(location.pathname)) return location.origin + location.pathname;
      const direct = item?.querySelector('a[href*="/video/"]');
      if (direct) return direct.href.split('?')[0];
      const id = item?.querySelector('[id^="xgwrapper-"]')?.id.match(/(\d{15,})$/)?.[1];
      const user = (item?.querySelector('a[href*="/@"]') || onScreen('a[data-e2e="video-author-avatar"]'))?.getAttribute('href').match(/@[\w.]+/)?.[0];
      return id ? `https://www.tiktok.com/${user || '@_'}/video/${id}` : null;
    },
  },
  instagram: {
    // Labels in Turkish and English site languages.
    next: ['[role="button"][aria-label^="Sonraki Reels"]', '[role="button"][aria-label^="Navigate to next"]'],
    prev: ['[role="button"][aria-label^="Önceki Reels"]', '[role="button"][aria-label^="Navigate to previous"]'],
    loggedOut: () => !!document.querySelector('a[href*="/accounts/login"]'),
    share: async () => click(labelled('svg[aria-label]')?.closest('[role="button"], button')),
    link: (item) => {
      const here = location.pathname.match(/\/reels?\/([\w-]{5,})/);
      const id = here?.[1] || item?.querySelector('a[href*="/reel/"]')?.getAttribute('href').match(/\/reel\/([\w-]+)/)?.[1];
      return id ? `https://www.instagram.com/reel/${id}/` : null;
    },
  },
  x: {
    share: async () => {
      const menus = currentPost()?.querySelectorAll('[role="group"] button[aria-haspopup="menu"]:not([data-testid*="retweet"])');
      if (!menus?.length || !click(menus[menus.length - 1])) return false;
      const item = await waitFor(() => [...document.querySelectorAll('[role="menuitem"]')].find((m) => /direct|direkt|chat|sohbet|mesaj/i.test(m.innerText)), 1500);
      item?.click();
      return true;
    },
    link: () => {
      const a = currentPost()?.querySelector('a[href*="/status/"]');
      const m = a?.getAttribute('href').match(/\/[^/]+\/status\/\d+/);
      return m ? `https://x.com${m[0]}` : null;
    },
  },
};
const site = SITES[platform];

// ---------- the site's own share screen ----------

// Matches the site's own label, in English and Turkish site languages.
const SHARE = /^(paylaş|share)/i;
const click = (el) => { if (!el) return false; el.click(); return true; };
function onScreen(sel, test = () => true) {
  return [...document.querySelectorAll(sel)].find((e) => {
    const r = e.getBoundingClientRect();
    return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 1 && test(e);
  });
}
const labelled = (sel) => onScreen(sel, (e) => SHARE.test(e.getAttribute('aria-label').trim()));
async function waitFor(fn, ms) {
  const end = performance.now() + ms;
  for (;;) {
    const v = fn();
    if (v || performance.now() > end) return v || null;
    await sleep(80);
  }
}

// Don't advance the feed by itself while a share dialog or text box is open.
function dialogOpen() {
  return [...document.querySelectorAll('[role="dialog"], [aria-modal="true"], tp-yt-paper-dialog')].some((e) => visibleArea(e) > innerWidth * innerHeight * 0.08);
}

// ---------- the video currently on screen ----------

function visibleArea(el) {
  const r = el.getBoundingClientRect();
  const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
  const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
  return w > 0 && h > 0 ? w * h : 0;
}

function currentVideo() {
  let best = null;
  let bestArea = 0;
  for (const v of document.querySelectorAll('video')) {
    const a = visibleArea(v);
    if (a > bestArea) { best = v; bestArea = a; }
  }
  return best;
}

// The card around a video: the highest ancestor that doesn't contain another video.
function currentItem(video = currentVideo()) {
  if (!video) return null;
  let el = video;
  while (el.parentElement && el.parentElement !== document.body) {
    const p = el.parentElement;
    if (p.querySelectorAll('video').length > 1) break;
    if (p.getBoundingClientRect().height > innerHeight * 1.5 || p.scrollHeight > innerHeight * 2) break;
    el = p;
  }
  return el;
}

const ids = new WeakMap();
let idSeq = 0;
function signature() {
  const v = currentVideo();
  if (!v) return 'none|' + location.pathname;
  if (!ids.has(v)) ids.set(v, ++idSeq);
  return `${ids.get(v)}|${v.currentSrc}|${platform === 'youtube' ? location.pathname : ''}`;
}

async function changedFrom(sig, ms) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    await sleep(60);
    const now = signature();
    if (now !== sig && !now.startsWith('none')) { await settled(); return signature() !== sig; }
  }
  return false;
}

// Let the scroll animation finish; a new command mid-animation makes the site snap back.
async function settled() {
  let last = NaN;
  for (let i = 0, same = 0; i < 25 && same < 2; i++) {
    await sleep(50);
    const top = currentVideo()?.getBoundingClientRect().top;
    same = top === last ? same + 1 : 0;
    last = top;
  }
}

// ---------- play / pause ----------

document.addEventListener('play', (e) => {
  if (!(e.target instanceof HTMLMediaElement)) return;
  if (!active) e.target.pause();
  else unmute(e.target);
}, true);

// The overlay sets the volume. Squared because loudness isn't heard linearly:
// 50% on the slider should actually sound like half.
let volume = 0.7;
const level = () => volume * volume;
function applyVolume(m) {
  if (Math.abs(m.volume - level()) > 0.005) m.volume = level();
}
// When the site's own script sets the volume (like jumping back to 100% on a new video), use
// our level instead, or there's a loud burst. The level is passed via <html data-ovl-vol>.
const shareLevel = () => document.documentElement?.setAttribute('data-ovl-vol', String(level()));
if (contextBridge.executeInMainWorld) {
  // (Camera / microphone listing is blocked for the whole session by no-devices.js.)
  contextBridge.executeInMainWorld({
    func: () => {
      const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume');
      if (!d?.set) return;
      Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
        configurable: true, enumerable: d.enumerable, get: d.get,
        set(v) {
          const ours = Number(document.documentElement?.getAttribute('data-ovl-vol'));
          d.set.call(this, Number.isFinite(ours) && document.documentElement.hasAttribute('data-ovl-vol') ? ours : v);
        },
      });
    },
  });
}
document.addEventListener('DOMContentLoaded', shareLevel);
// Sites reset their own volume on each new video; reapply on every load.
for (const ev of ['loadstart', 'loadedmetadata', 'play', 'playing', 'volumechange']) {
  document.addEventListener(ev, (e) => { if (e.target instanceof HTMLMediaElement) applyVolume(e.target); }, true);
}
setInterval(() => { if (active) for (const m of document.querySelectorAll('video, audio')) applyVolume(m); }, 500);
ipcRenderer.on('feed:volume', (_e, v) => {
  volume = Math.min(1, Math.max(0, Number(v) || 0));
  shareLevel();
  for (const m of document.querySelectorAll('video, audio')) applyVolume(m);
});

// Sites start muted; the overlay manages sound, so unmute the site. On X and in Instagram stories
// the site's own mute button is remembered instead: muted once, every next video starts muted,
// until unmuted. (Stories reuse one video element, so it is set again for each new video.)
const muteMem = { x: false, igStories: false };
ipcRenderer.on('feed:mutemem', (_e, m) => { for (const k of Object.keys(muteMem)) muteMem[k] = !!m?.[k]; });
const memKey = () => (platform === 'x' ? 'x' : platform === 'instagram' && location.pathname.startsWith('/stories/') ? 'igStories' : '');
const setUp = new WeakMap(); // video -> the source its sound was set for
function unmute(v) {
  applyVolume(v);
  const k = memKey();
  const src = k ? v.currentSrc || v.src : '';
  if (setUp.has(v) && setUp.get(v) === src) return;
  setUp.set(v, src);
  v.muted = k ? muteMem[k] : false;
}
// Only a mute change right after a click or key press is the user's (the site mutes videos itself too).
let userAt = -1e9;
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => { userAt = performance.now(); }, true);
document.addEventListener('volumechange', (e) => {
  const v = e.target, k = memKey();
  if (!k || !(v instanceof HTMLMediaElement) || !setUp.has(v) || v.muted === muteMem[k]) return;
  if (performance.now() - userAt > 1500) return;
  muteMem[k] = v.muted;
  ipcRenderer.send('feed:mutemem', k, v.muted);
}, true);

// When a video moves to a new card it sometimes sticks on the old frame; force a repaint.
function repaint(v) {
  if (!v) return;
  v.style.setProperty('transform', 'translateZ(0)');
  requestAnimationFrame(() => requestAnimationFrame(() => v.style.removeProperty('transform')));
}

function pauseAll() {
  for (const m of document.querySelectorAll('video, audio')) m.pause();
}

function playCurrent() {
  const v = currentVideo();
  if (v) unmute(v);
  if (v && v.paused) v.play().catch(() => {});
}

// ---------- navigation ----------

function scrollerOf(el) {
  for (let p = el?.parentElement; p && p !== document.documentElement; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight + 50 && p.clientHeight > innerHeight * 0.5) return p;
  }
  return document.scrollingElement;
}

async function stepVideo(dir) {
  const before = signature();
  const v = currentVideo();

  // 1) The site's own arrow button
  for (const sel of dir > 0 ? site.next : site.prev) {
    const b = document.querySelector(sel);
    if (b && !b.disabled) {
      b.click();
      if (await changedFrom(before, 1200)) return true;
    }
  }
  // 2) Scroll the feed by one screen
  const s = scrollerOf(v);
  if (s) {
    const top = s.scrollTop;
    s.scrollBy({ top: dir * s.clientHeight, behavior: 'instant' });
    if (Math.abs(s.scrollTop - top) > 20) return changedFrom(before, 1500);
  }
  // 3) Keyboard
  await ipcRenderer.invoke('feed:key', dir > 0 ? 'Down' : 'Up');
  return changedFrom(before, 1200);
}

function currentPost() {
  const top = xHeader();
  let best = null;
  for (const a of document.querySelectorAll('article')) {
    if (a.getBoundingClientRect().height && a.getBoundingClientRect().bottom > top + 40) {
      if (!best || a.getBoundingClientRect().top < best.getBoundingClientRect().top) best = a;
    }
  }
  return best;
}

function xHeader() {
  const h = document.querySelector('[data-testid="primaryColumn"] [role="tablist"], [data-testid="primaryColumn"] h2');
  return h ? Math.max(0, h.getBoundingClientRect().bottom) : 0;
}

async function stepPost(dir) {
  const cur = currentPost();
  if (!cur) return false;
  const top = xHeader();
  const list = [...document.querySelectorAll('article')]
    .filter((a) => a.getBoundingClientRect().height)
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
  const target = list[list.indexOf(cur) + dir];
  if (!target) {
    scrollBy({ top: dir * innerHeight * 0.8, behavior: 'instant' });
    return true;
  }
  scrollBy({ top: target.getBoundingClientRect().top - top - 4, behavior: 'instant' });
  await sleep(100);
  return true;
}

// ---------- ads ----------

function isAd(item) {
  if (!item) return false;
  if (site.isAd?.(item)) return true;
  if (!adWords.size) return false;
  return [item, ...document.querySelectorAll(site.labels || 'none')].some((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const t = n.data.trim();
      if (t.length > 1 && t.length < 30 && adWords.has(t.toLowerCase()) && n.parentElement.getClientRects().length) return true;
    }
    return false;
  });
}

async function skipAds(dir) {
  if (platform === 'x') return; // on X, ads are hidden with CSS
  for (let i = 0; i < 5; i++) {
    if (!isAd(currentItem())) return;
    ipcRenderer.send('feed:ad-skipped');
    if (!(await stepVideo(dir))) return;
    await sleep(250); // the label can show up a bit after the video
  }
}

// ---------- commands from the main process ----------

let busy = false;
let queue = Promise.resolve();
const advance = (dir) => (queue = queue.then(() => run(dir)).catch(() => {}));
async function run(dir) {
  while (busy) await sleep(50);
  busy = true;
  try {
    if (platform === 'x') await stepPost(dir);
    else {
      await stepVideo(dir);
      await sleep(250);
      await skipAds(dir);
    }
    if (active) playCurrent(); else pauseAll();
    repaint(currentVideo());
  } finally {
    busy = false;
  }
}

ipcRenderer.on('feed:advance', async (_e, dir) => {
  await advance(dir);
  ipcRenderer.send('feed:advanced');
});
ipcRenderer.on('feed:active', (_e, on) => {
  active = on;
  if (on) playCurrent(); else pauseAll();
});
ipcRenderer.on('feed:mixed', (_e, on) => { mixed = on; });
ipcRenderer.on('feed:share', async () => {
  let ok = false;
  try { ok = await site.share(); } catch {}
  ipcRenderer.send('feed:shared', !!ok);
});
ipcRenderer.on('feed:menus', () => { menusForced = !menusForced; applyLook(); });
ipcRenderer.on('feed:get-link', () => {
  let link = null;
  try { link = site.link(currentItem()); } catch {}
  ipcRenderer.send('feed:link', link);
});

// ---------- wheel: with several feeds on, moves to the next feed ----------

// Don't break normal scrolling in inner lists like comments.
function inSidePanel(el) {
  const feed = scrollerOf(currentVideo());
  for (let p = el; p && p !== document.body; p = p.parentElement) {
    if (p === feed) return false;
    if (p.getAttribute('role') === 'dialog') return true;
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight + 20) return true;
  }
  return false;
}

let lastWheel = 0;
let wheelSum = 0;
// Wheel when X isn't in the wheel's rotation (or is the only feed): 'snap' turns each notch into the next post,
// 'free' scrolls smoothly, a little slower than the site's own scrolling.
let xScroll = 'snap';
ipcRenderer.on('feed:xscroll', (_e, v) => { xScroll = v === 'free' ? 'free' : 'snap'; });
function xWheel(e) {
  if (!currentPost() || dialogOpen() || inSidePanel(e.target)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (xScroll === 'free') { scrollBy({ top: e.deltaY * 0.9, behavior: 'instant' }); return; }
  const now = performance.now();
  if (now - lastWheel < 350) return;
  wheelSum += e.deltaY;
  if (Math.abs(wheelSum) < 40) return;
  lastWheel = now;
  const dir = wheelSum > 0 ? 1 : -1;
  wheelSum = 0;
  advance(dir);
}

window.addEventListener('wheel', (e) => {
  if (platform === 'x' && !mixed && !e.ctrlKey && !e.shiftKey) return xWheel(e);
  if (!mixed || !active || e.ctrlKey || e.shiftKey) return;
  if (!(platform === 'x' ? currentPost() : currentVideo())) return; // sign-in page etc.
  if (dialogOpen() || inSidePanel(e.target)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const now = performance.now();
  if (now - lastWheel < 450) return;
  wheelSum += e.deltaY;
  if (Math.abs(wheelSum) < 40) return;
  lastWheel = now;
  ipcRenderer.send('feed:wheel', wheelSum > 0 ? 1 : -1);
  wheelSum = 0;
}, { capture: true, passive: false });

// ---------- late ad labels ----------

setInterval(async () => {
  if (!active || busy) return;
  if (platform !== 'x' && isAd(currentItem())) {
    busy = true;
    try { await skipAds(1); playCurrent(); } finally { busy = false; }
  }
}, 700);

// ---------- look: transparent background, hidden menus ----------

let menusForced = false;
function applyLook() {
  const root = document.documentElement;
  if (!root) return;
  root.toggleAttribute('data-ovl-clean', !menusForced && !site.loggedOut?.());
  if (platform === 'x') return;
  // Class names keep changing; find the big opaque boxes around the video by measuring.
  for (let p = currentVideo()?.parentElement; p && p !== root; p = p.parentElement) {
    if (p.offsetHeight >= innerHeight * 0.8 && p.offsetWidth >= innerWidth * 0.6 && getComputedStyle(p).backgroundColor !== 'rgba(0, 0, 0, 0)') {
      p.style.setProperty('background-color', 'transparent', 'important');
    }
  }
}
setInterval(applyLook, 1000);

// ---------- typing: take the keyboard from the game only when needed ----------

const typable = (el) => el instanceof HTMLElement && (el.isContentEditable || el.matches('textarea, input:not([type=button]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=submit])'));
document.addEventListener('pointerdown', (e) => {
  const el = e.target instanceof Element && e.target.closest('input, textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]');
  if (el && typable(el)) ipcRenderer.send('feed:typing');
}, true);
