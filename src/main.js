const { app, BrowserWindow, WebContentsView, utilityProcess, globalShortcut, ipcMain, session, clipboard, shell, screen, Tray, Menu, nativeImage, Notification } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const config = require('./config');
const PLATFORMS = require('./platforms');
const foreground = require('./foreground');
const youtube = require('./youtube-login');
const netmon = require('./net');
const weather = require('./weather');
const procs = require('./procs');
const audio = require('./audio');
const perf = require('./perf');
const appslot = require('./appslot');
const updates = require('./updates');
const sysupdates = require('./sysupdates');
const gameStats = require('./tracker');

// One data folder for the installed .exe and the dev build (settings, sign-ins, WhatsApp).
// The app used to be called Feed Overlay: its folder moves over once, nothing is lost.
function dataDir() {
  if (process.env.HORUS_DATA) return process.env.HORUS_DATA;
  const dir = path.join(app.getPath('appData'), 'Horus');
  const legacy = path.join(app.getPath('appData'), 'feed-overlay');
  if (!fs.existsSync(dir) && fs.existsSync(legacy)) {
    try { fs.renameSync(legacy, dir); } catch { return legacy; } // still in use: keep using it
  }
  return dir;
}
app.setPath('userData', dataDir());
app.setAppUserModelId('com.horus.app');
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

// Plain Chrome user agent so sites don't treat Electron differently. The Google sign-in
// window keeps the real one (see googleSignIn).
const ELECTRON_UA = app.userAgentFallback;
app.userAgentFallback = app.userAgentFallback.replace(/ (Electron|horus|Horus|feed-overlay)\/\S+/g, '');
// Stop Windows from treating stacked windows as hidden and freezing the video.
// SpareRendererForSitePerProcess: Chromium keeps an empty page process ready for the next
// tab (~25 MB); this app never opens tabs.
// HardwareMediaKeyHandling: Chromium would route media keys to whichever page played last (often a
// muted feed); Horus sends them to the music itself.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,SpareRendererForSitePerProcess,HardwareMediaKeyHandling');
// With hardware video overlays, a transparent window can get stuck on the old frame after
// moving to the next video (audio keeps going). Draw video normally.
app.commandLine.appendSwitch('disable-direct-composition-video-overlays');

const HEAD = 36;      // panel header
const FOOT = 10;      // panel bottom grip
const PAGE_WIDTH = 520; // sites look right at this width; narrower panels zoom the page out
const BAR = { width: 1256, height: 64 };
const KEYS = { width: 600, height: 460 };
const PARK_MS = 4000;

const cfgFile = path.join(app.getPath('userData'), 'overlay.json');

// Errors also go to log.txt (the previous run's log is log-previous.txt).
// Cookies and account details are never written.
const logFile = path.join(app.getPath('userData'), 'log.txt');
try { fs.renameSync(logFile, path.join(app.getPath('userData'), 'log-previous.txt')); } catch {}
function log(...parts) {
  const line = `${new Date().toLocaleTimeString('en-GB')} ${parts.map((p) => (p instanceof Error ? p.stack || p.message : String(p))).join(' ')}`;
  try { fs.appendFileSync(logFile, line + '\n'); } catch {}
}
for (const level of ['error', 'warn']) {
  const orig = console[level].bind(console);
  console[level] = (...a) => { log(...a); orig(...a); };
}
process.on('uncaughtException', (e) => console.error('Error:', e));
// Scripts injected by the ad blocker sometimes throw inside the page; harmless.
process.on('unhandledRejection', (e) => { if (!/Script failed to execute/.test(e?.message)) console.error('Error:', e); });
log('Horus started', app.getVersion());
const cfg = config.load(cfgFile);
cfg.order = cfg.order.filter((id) => PLATFORMS[id]);
if (!cfg.order.length) cfg.order = Object.keys(PLATFORMS);
// Apps on the bar (Settings > Apps).
if (!Array.isArray(cfg.slots)) cfg.slots = [];
const SLOTS_MAX = 3;
const SLOT_WIDTH = 42; // room on the bar for each app button
BAR.width += SLOT_WIDTH * cfg.slots.length;
const TRACKER_WIDTH = 42; // the Tracker button and its gap, left out when the Tracker is off
if (cfg.tracker === false) BAR.width -= TRACKER_WIDTH;

let ses, bar, dim, drop, keys, tasks, mixer, tray;
let open = false;
let playing = false;  // true: keyboard and mouse belong to the game, panels don't steal focus
let gameMode = false; // an exclusive fullscreen game was in front: never take focus so it doesn't minimize
let current = null;
let quitting = false;
const panels = new Map(); // id -> { win, view, park }
const stats = { ads: 0 };

const saveCfg = () => { try { config.save(cfgFile, cfg); } catch (e) { console.error(e); } };
const enabled = () => cfg.order.filter((id) => !cfg.disabled.includes(id));
const feed = (id) => panels.get(id)?.view.webContents;
const feedId = (wc) => [...panels].find(([, p]) => p.view.webContents === wc)?.[0];
const needsLogin = (id) => PLATFORMS[id].login.test(feed(id)?.getURL() || '');
const windows = () => [drop, bar, keys, tasks, mixer, music.win, chat.win, tracker.win, ...[...panels.values()].map((p) => p.win)].filter((w) => w && !w.isDestroyed());
const toast = (text, id) => (id && panels.has(id) ? panels.get(id).win : bar).webContents.send('ui:toast', text);

// Settings > Menus: which parts of the island panel and the memory menu are shown.
// Colors for the bar and the island (ui.css [data-theme]).
const THEMES = ['glass', 'black', 'graphite', 'midnight', 'aurora', 'ember', 'clear'];
const SECTIONS = ['perf', 'net', 'speed', 'timer', 'ramParts', 'speedup'];
const shown = (k) => cfg.show?.[k] !== false;
function sendState() {
  const s = {
    platforms: cfg.order.map((id) => ({ id, label: PLATFORMS[id].label, on: !cfg.disabled.includes(id), wheel: !cfg.wheelSkip?.includes(id), login: panels.has(id) && needsLogin(id) })),
    mixer: !!mixer?.isVisible(), slots: cfg.slots.map((a, i) => ({ name: a.name, id: a.id, icon: slot.icons[i]?.icon || '', shown: slot.idx === i && !!slot.win })),
    current, pinned, autostart: autostartOn(), lite: !!cfg.lite, adblock: !!cfg.adblock, adblockOff: cfg.adblockOff || [], island: cfg.island !== false, islandDrop: { open: islandDrop.open, width: islandDrop.rect?.width || 0, max: dropMax() }, show: Object.fromEntries(SECTIONS.map((k) => [k, shown(k)])), theme: THEMES.includes(cfg.theme) ? cfg.theme : 'glass', updates: updatesPending(), updatesAny: anyUpdates(), updatesSeen: updatesSeen(), location: (cfg.location || weather.DEFAULT).name,xScroll: cfg.xScroll, muted: cfg.muted, volume: cfg.volume, vignette: cfg.vignette, playing, gameMode, hotkeys: cfg.hotkeys,
    displays: screen.getAllDisplays().map((d, i) => ({ id: d.id, name: displayName(d, i), chosen: chosenDisplay()?.id === d.id })),
    displayLocked: !!chosenDisplay(),
    tracker: { on: cfg.tracker !== false, loaded: !!tracker.view, shown: !!tracker.win?.isVisible(), tab: tracker.tab, side: tracker.side, match: tracker.match ? { allies: tracker.match.allies, enemies: tracker.match.enemies } : null },
    chat: { loaded: !!chat.view, shown: !!chat.win?.isVisible(), unread: chat.unread, sound: cfg.chatSound, media: !!cfg.chatMedia },
    music: { loaded: !!music.view, shown: !!music.win?.isVisible(), owns: music.owns, duck: !!cfg.musicDuck, volume: cfg.musicVolume, ...music.info },
  };
  for (const w of windows()) w.webContents.send('ui:state', s);
  if (dim && !dim.isDestroyed()) dim.webContents.send('ui:state', s);
}

// ---------- layout ----------

// The overlay opens on the game's screen (the window in front before opening), else the mouse's.
// In games the cursor can be hidden on another screen, so the window is checked first.
// If a screen is locked in Settings, always open there. Display ids can change after a
// reboot, so position and size are stored too.
const displayKey = (d) => `${d.bounds.x},${d.bounds.y},${d.bounds.width}x${d.bounds.height}`;
function chosenDisplay() {
  if (!cfg.display) return null;
  const all = screen.getAllDisplays();
  return all.find((d) => d.id === cfg.display.id) || all.find((d) => displayKey(d) === cfg.display.key) || null;
}
// Screen name: the monitor's Windows name + resolution.
// Windows' internal numbers (like DISPLAY5) don't match the ones in Settings, so they're not used.
const monitorNames = new Map();
function displayName(d) {
  if (!monitorNames.has(d.id)) {
    const c = { x: d.bounds.x + d.bounds.width / 2, y: d.bounds.y + d.bounds.height / 2 };
    const p = process.platform === 'win32' ? screen.dipToScreenPoint(c) : c;
    monitorNames.set(d.id, foreground.monitorName(p.x, p.y) || d.label || (d.internal ? 'Built-in display' : 'Monitor'));
  }
  const px = `${Math.round(d.size.width * d.scaleFactor)}×${Math.round(d.size.height * d.scaleFactor)}`;
  return `${monitorNames.get(d.id)} · ${px}`;
}
function setDisplay(d) {
  cfg.display = d ? { id: d.id, key: displayKey(d) } : null;
  saveCfg();
  buildTray();
  sendState();
  if (!open) return;
  display = pickDisplay();
  placeFullscreen();
  for (const p of panels.values()) { p.win.setBounds(singleBounds()); fitView(p); }
  applyVignette();
  refresh();
}

let display = null;
function pickDisplay() {
  const chosen = chosenDisplay();
  if (chosen) return chosen;
  const r = foreground.savedRect();
  if (r) {
    try { return screen.getDisplayMatching(process.platform === 'win32' ? screen.screenToDipRect(null, r) : r); } catch {}
  }
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}
const here = () => (display && screen.getAllDisplays().some((d) => d.id === display.id) ? display : pickDisplay());
const area = () => here().workArea;
// Use a saved panel position if it's on the overlay's screen, otherwise lay it out again there.
const onSomeScreen = (b) => { const d = area(); return b && b.x < d.x + d.width - 60 && b.x + b.width > d.x + 60 && b.y >= d.y - 10 && b.y < d.y + d.height - 60; };

function singleBounds() {
  if (onSomeScreen(cfg.singleBounds)) return cfg.singleBounds;
  const a = area();
  const height = Math.min(a.height - 120, 860);
  const width = Math.round(Math.min(480, height * 0.56));
  return { x: a.x + a.width - width - 24, y: a.y + Math.round((a.height - height) / 2), width, height };
}

function fitView(p) {
  const { width, height } = p.win.getContentBounds();
  p.view.setBounds({ x: 0, y: HEAD, width, height: Math.max(0, height - HEAD - FOOT) });
  p.view.webContents.setZoomFactor(Math.min(1, Math.max(0.5, width / PAGE_WIDTH)));
}

function rememberBounds(id) {
  const b = panels.get(id)?.win.getBounds();
  if (!b) return;
  cfg.singleBounds = b;
  saveCfg();
}

// ---------- windows ----------

const overlayWindow = (extra) => new BrowserWindow({
  frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, show: false,
  skipTaskbar: true, alwaysOnTop: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
  ...extra,
  webPreferences: { preload: path.join(__dirname, 'ui-preload.js'), sandbox: true, backgroundThrottling: false, spellcheck: false, ...extra.webPreferences },
});

function lock(win) {
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); hideOverlay(); } });
  win.on('blur', onBlur);
  win.on('unresponsive', () => log('Window not responding:', path.basename(win.webContents.getURL())));
  win.on('focus', () => { if (open && playing) setPlaying(false, { focus: false }); });
}

function createPanel(id) {
  const win = overlayWindow({ ...singleBounds(), webPreferences: { additionalArguments: [`--panel=${id}`] } });
  lock(win);
  if (playing) { win.setFocusable(false); win.setSkipTaskbar(true); }
  win.loadFile(path.join(__dirname, 'panel.html'));

  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      preload: path.join(__dirname, 'feed-preload.js'),
      additionalArguments: [`--feed-platform=${id}`, `--feed-adwords=${encodeURIComponent(JSON.stringify(cfg.adWords))}`],
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required',
    },
  });
  view.setBackgroundColor('#00000000');
  const p = { win, view, park: null };
  panels.set(id, p);
  const wc = view.webContents;
  wc.setMaxListeners(50); // the ad blocker's scripts pile up listeners while a page loads
  wc.setAudioMuted(true);
  wc.on('unresponsive', () => log(`${id} page not responding`));
  wc.on('preload-error', (_e, file, err) => log(`${id} page script failed:`, path.basename(file), err?.stack || err));
  wc.on('responsive', () => log(`${id} page responding again`));

  // "Sign in" on YouTube goes to Google, which blocks it there; offer cookie import instead.
  // Only when the main page itself navigates to sign-in; YouTube refreshes the session through
  // hidden frames redirecting to Google in the background, and those are left alone.
  if (id === 'youtube') {
    wc.on('will-navigate', (e, url) => {
      if (e.isMainFrame === false || !isGoogleSignIn(e.url || url)) return;
      e.preventDefault();
      youtubeLogin({ url: e.url || url });
    });
  }

  wc.setWindowOpenHandler(({ url }) => {
    let u;
    try { u = new URL(url); } catch { return { action: 'deny' }; }
    if (id === 'youtube' && isGoogleSignIn(url)) { youtubeLogin({ url }); return { action: 'deny' }; }
    // Sign-in popups open inside the app, everything else in the normal browser.
    if (u.href === 'about:blank' || (u.protocol === 'https:' && /(^|\.)(accounts\.google\.com|facebook\.com|appleid\.apple\.com|tiktok\.com|x\.com|instagram\.com)$/.test(u.hostname))) {
      setPlaying(false);
      return { action: 'allow', overrideBrowserWindowOptions: { width: 480, height: 680, alwaysOnTop: true, frame: true, transparent: false, skipTaskbar: false, focusable: true, autoHideMenuBar: true, webPreferences: { preload: undefined, sandbox: true } } };
    }
    if (u.protocol === 'https:') shell.openExternal(u.href);
    return { action: 'deny' };
  });
  wc.on('did-create-window', (w) => w.setAlwaysOnTop(true, 'screen-saver'));
  wc.on('dom-ready', () => {
    const { css, clean } = PLATFORMS[id];
    wc.insertCSS(css + '::-webkit-scrollbar{display:none!important}');
    // Menus stay while signed out, or the sign-in button would be hidden.
    if (clean) wc.insertCSS(clean.replace(/(^|\})([^{}]+)\{/g, (_m, a, sel) => a + sel.split(',').map((s) => (s.trim() === 'html' ? 'html[data-ovl-clean]' : `html[data-ovl-clean] ${s}`)).join(',') + '{'));
    fitView(p);
    wc.send('feed:mixed', mixing(id));
    wc.send('feed:xscroll', cfg.xScroll);
    wc.send('feed:mutemem', cfg.muteMem);
    wc.send('feed:volume', cfg.volume);
    wc.send('feed:active', shouldPlay(id));
  });
  wc.on('did-navigate', sendState);
  wc.on('did-navigate-in-page', sendState);
  wc.on('render-process-gone', (_e, d) => { log(`${id} page crashed: ${d.reason}`); if (!quitting && d.reason !== 'clean-exit') wc.reload(); });

  win.contentView.addChildView(view);
  win.on('resize', () => fitView(p));
  win.on('moved', () => rememberBounds(id));
  fitView(p);
  wc.loadURL(PLATFORMS[id].url).catch((e) => console.error(id, e.message));
}

const noDevices = (s) => s.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'no-devices.js') });

// Leave background session-refresh redirects (passive=true) alone.
const isGoogleSignIn = (url) => /^https:\/\/accounts\.google\.com\//.test(url || '') && !/[?&]passive=/.test(url);

let asking = false;
// ---------- mouse settings (OpenMouse) ----------
// OpenMouse configures gaming mice (DPI, polling, buttons) from the web through WebHID, so
// there's no G Hub running in the background. It gets its own window and session, only that
// site may talk to HID devices, and the window is destroyed on close so it uses no memory.
const OPENMOUSE = 'https://control.openmouse.app';
// Electron passes origins with or without a trailing slash; compare the bare origin.
const originOf = (u) => { try { return new URL(u).origin; } catch { return ''; } };
let mouseWin = null;
function openMouse() {
  if (mouseWin && !mouseWin.isDestroyed()) { mouseWin.show(); mouseWin.focus(); return; }
  const ms = session.fromPartition('persist:openmouse');
  if (!ms.__hidReady) {
    ms.__hidReady = true;
    ms.setPermissionCheckHandler((_wc, perm, origin) => perm === 'hid' && originOf(origin) === OPENMOUSE);
    ms.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ms.setDevicePermissionHandler((d) => d.deviceType === 'hid' && originOf(d.origin) === OPENMOUSE);
    // No device picker in Electron: take the first device the site asked for.
    ms.on('select-hid-device', (e, d, cb) => { e.preventDefault(); cb(d.deviceList[0]?.deviceId); });
  }
  const area = (display || screen.getPrimaryDisplay()).workArea;
  mouseWin = new BrowserWindow({
    width: Math.min(1100, area.width - 80), height: Math.min(760, area.height - 80), title: 'Mouse settings', autoHideMenuBar: true,
    alwaysOnTop: open, backgroundColor: '#111114', webPreferences: { session: ms, sandbox: true, contextIsolation: true },
  });
  if (open) mouseWin.setAlwaysOnTop(true, 'screen-saver');
  mouseWin.center();
  mouseWin.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith('https://')) shell.openExternal(url); return { action: 'deny' }; });
  mouseWin.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(OPENMOUSE)) { e.preventDefault(); if (url.startsWith('https://')) shell.openExternal(url); } });
  mouseWin.on('closed', () => { mouseWin = null; });
  mouseWin.loadURL(OPENMOUSE + '/').catch((e) => log('OpenMouse failed to load:', e.message));
  if (open) setPlaying(false, { focus: false });
}

// ---------- app buttons ----------
// Up to 3 apps of the user's choice (Settings > Apps). The open one's window is laid over the
// overlay like a panel: kept on top while the overlay is open, minimized when it closes. One at
// a time: opening another puts the first one away.
const SLOT_WAIT = 20000; // starting an app can take a while
const slot = { idx: -1, win: 0, timer: null, started: 0, before: 0, at: 0, seen: false, icons: [] };
const slotApp = () => cfg.slots[slot.idx];
function loadSlotIcons() {
  slot.icons = cfg.slots.map((a) => {
    const i = appslot.icon(a);
    return i ? { icon: nativeImage.createFromBitmap(i.data, { width: i.width, height: i.height }).toDataURL(), color: appslot.mainColor(i) } : { icon: '', color: '' };
  });
}
// Puts app a in place i (i = count adds one), or removes place i when a is null.
function setSlot(i, a) {
  hideSlot();
  const before = cfg.slots.length;
  if (a) cfg.slots[i] = { name: a.name, id: a.id, exe: a.exe };
  else cfg.slots.splice(i, 1);
  BAR.width += (cfg.slots.length - before) * SLOT_WIDTH;
  saveCfg();
  loadSlotIcons();
  if (open) placeFullscreen();
  sendState();
}
function showSlot(i) {
  if (!open || !cfg.slots[i] || !appslot.available()) return;
  if (slot.timer) hideSlot();
  const a = cfg.slots[i];
  Object.assign(slot, { idx: i, win: 0, started: Date.now(), before: appslot.front(), seen: false });
  const h = appslot.find(a);
  if (appslot.minimized(h)) appslot.restore(h);
  else if (!h) { appslot.launch(a); toast(`Opening ${a.name}…`); }
  slot.timer = setInterval(tickSlot, 200);
  sendState();
}
function tickSlot() {
  if (!slotApp()) return hideSlot();
  // The game was clicked (the app's own dialogs don't count).
  if (!playing && !BrowserWindow.getFocusedWindow() && !appslot.focused(slot.win) && appslot.frontPid() === foreground.savedPid()) setPlaying(true);
  if (slot.win) return watchSlot();
  let h = appslot.find(slotApp());
  if (!appslot.onScreen(h)) {
    h = appslot.front();
    if (!appslot.isNewFront(h, slot.before, [process.pid, foreground.savedIsFullscreen() ? foreground.savedPid() : 0])) h = 0; // never the game
  }
  if (h) {
    Object.assign(slot, { win: h, at: Date.now(), seen: true });
    const a = area();
    appslot.place(h, process.platform === 'win32' ? screen.dipToScreenRect(null, a) : a);
    appslot.raise(h);
    if (!playing) appslot.focus(h);
    bar.moveTop();
    sendState();
  } else if (Date.now() - slot.started > SLOT_WAIT) {
    const { seen } = slot;
    const { name } = slotApp();
    hideSlot();
    if (!seen) toast(`${name} did not open`);
  }
}
function watchSlot() {
  const h = slot.win;
  if (!appslot.onScreen(h)) {
    // A splash screen went away: keep looking for the real window.
    if (!appslot.minimized(h) && Date.now() - slot.started < SLOT_WAIT) { slot.win = 0; return; }
    hideSlot(); // closed or minimized with its own buttons
    if (!playing && !BrowserWindow.getFocusedWindow()) (panels.get(current)?.win || bar).focus();
  } else if (!appslot.raised(h) && Date.now() - slot.at > 1500) {
    const { name } = slotApp();
    hideSlot(); // Windows doesn't let us raise windows of apps running as administrator
    toast(`${name} can't stay over the overlay (running as administrator?)`);
  }
}
function hideSlot() {
  clearInterval(slot.timer);
  slot.timer = null;
  const had = slot.idx >= 0;
  slot.idx = -1;
  if (!slot.win) { if (had) sendState(); return; }
  appslot.release(slot.win);
  slot.win = 0;
  sendState();
}
let slotApps = []; // the last list shown in Settings; only these can be picked
ipcMain.handle('slot:list', async (e) => {
  if (e.sender !== keys?.webContents) return [];
  try { slotApps = await appslot.list(); } catch (err) { log('App list failed:', err.message); return null; }
  return slotApps.map(({ name, id }) => ({ name, id }));
});

// Real Google sign-in in its own window. The window presents the app as what it really is
// (Electron's own user agent, matching its client hints) instead of the Chrome look the
// feeds use. If Google refuses the app, we fall back to cookie import.
// Result: 'signed-in' | 'rejected' | 'closed'
const YT_SIGNIN = 'https://accounts.google.com/ServiceLogin?service=youtube&continue=' + encodeURIComponent('https://www.youtube.com/signin?action_handle_signin=true&next=%2F');
let signInWin = null;
function googleSignIn(url = YT_SIGNIN) {
  return new Promise((resolve) => {
    const a = (display || pickDisplay()).workArea;
    const win = new BrowserWindow({
      width: 480, height: 720, x: Math.round(a.x + (a.width - 480) / 2), y: Math.round(a.y + (a.height - 720) / 2),
      title: 'Sign in to YouTube', autoHideMenuBar: true, alwaysOnTop: true,
      webPreferences: { session: ses, sandbox: true, contextIsolation: true },
    });
    signInWin = win;
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.setUserAgent(ELECTRON_UA);
    let done = false;
    const finish = async (result) => {
      if (done) return;
      done = true;
      if (result === 'signed-in') await ses.cookies.flushStore().catch(() => {}); // write the new session to disk now
      signInWin = null;
      resolve(result);
      if (!win.isDestroyed()) win.close();
    };
    const check = async (_e, to) => {
      let u;
      try { u = new URL(to); } catch { return; }
      if (u.hostname === 'accounts.google.com' && /\/rejected|disallowed|deniedsigninrejected/i.test(u.pathname)) {
        log('Google sign-in: refused by Google');
        setTimeout(() => finish('rejected'), 2500); // let the user see Google's message
      } else if (/^(www|m)\.youtube\.com$/.test(u.hostname)) {
        // Google hands the session to YouTube through accounts.youtube.com/SetSID redirects;
        // only stop once YouTube itself has loaded and its sign-in cookies exist.
        for (let i = 0; i < 10 && !done; i++) {
          if (await youtube.isLoggedIn(ses)) return finish('signed-in');
          await new Promise((r) => setTimeout(r, 500));
        }
      }
    };
    win.webContents.on('did-navigate', check);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => { signInWin = null; finish('closed'); });
    win.loadURL(url).catch(() => {});
  });
}

async function youtubeLogin({ allowNever = false, cookies = false, url } = {}) {
  if (asking) return;
  asking = true;
  const wasOpen = open;
  if (open) hideOverlay(); // our windows are always on top; keep the dialog from hiding behind them
  log('YouTube sign-in prompt opened');
  try {
    if (!cookies) {
      const r = await googleSignIn(url && isGoogleSignIn(url) ? url : undefined);
      log('Google sign-in result:', r);
      if (r === 'signed-in' || (r === 'closed' && (await youtube.isLoggedIn(ses)))) {
        feed('youtube')?.loadURL(PLATFORMS.youtube.url).catch(() => {});
        music.win?.webContents.reload();
        return;
      }
      if (r === 'closed') {
        // Closing the first-run window means "not now": don't open it again on every start.
        if (allowNever) { cfg.youtubeAsk = false; saveCfg(); }
        return;
      }
    }
    const result = await youtube.ask(ses, { allowNever });
    log('YouTube sign-in result:', result);
    if (result === 'never') { cfg.youtubeAsk = false; saveCfg(); }
    if (result === 'imported') { await ses.cookies.flushStore().catch(() => {}); feed('youtube')?.loadURL(PLATFORMS.youtube.url).catch(() => {}); }
  } finally {
    asking = false;
    if (wasOpen) showOverlay();
  }
}

async function youtubeLogout() {
  await youtube.logout(ses);
  feed('youtube')?.loadURL(PLATFORMS.youtube.url).catch(() => {});
  toast('Signed out of YouTube');
}

// ---------- YouTube Music ----------
// Outside the feed rotation: loads only when the user opens it and keeps playing after the
// overlay hides. Its page is only shown while picking songs; the rest is the mini player.
// Sound rule: if a video is playing with sound while the overlay is open, music pauses and
// resumes when the overlay hides. If the user starts music while open, videos are muted (owns).
const MUSIC_URL = 'https://music.youtube.com/';
const music = { win: null, view: null, info: { has: false, title: '', artist: '', art: '', playing: false }, autoPaused: false, owns: false, idle: null };
const musicWc = () => music.view?.webContents;
const musicCmd = (cmd) => musicWc()?.send('music:cmd', cmd);

// ---------- WhatsApp ----------
// WhatsApp Web in its own window and session. Unlike music it is never unloaded by itself,
// or messages would stop arriving; the power button closes it. If it was on when the app
// quit, it loads again (hidden) on the next start.
const CHAT_URL = 'https://web.whatsapp.com/';
const chat = { win: null, view: null, unread: 0 };
function chatBounds() {
  if (onSomeScreen(cfg.chatBounds)) return cfg.chatBounds;
  const a = area();
  const width = Math.min(960, Math.round(a.width * 0.55));
  const height = Math.min(a.height - 140, 760);
  return { x: a.x + Math.round((a.width - width) / 2), y: a.y + Math.round((a.height - height) / 2) - 30, width, height };
}
function fitChat() {
  if (!chat.win) return;
  const { width, height } = chat.win.getContentBounds();
  chat.view.setBounds({ x: 0, y: HEAD, width, height: Math.max(0, height - HEAD - FOOT) });
  chat.view.webContents.setZoomFactor(Math.min(1, Math.max(0.6, width / 900)));
}
function createChat() {
  if (chat.view) return;
  const cs = session.fromPartition('persist:whatsapp');
  if (!cs.__ready) {
    cs.__ready = true;
    // 'notifications' is allowed so WhatsApp reports new messages, but chat-preload.js
    // replaces the notification itself: no Windows toast, just an optional sound.
    const ok = new Set(['notifications', 'clipboard-sanitized-write', 'fullscreen']);
    // Microphone / camera (voice messages, photos) only if turned on in Settings.
    const allowed = (perm) => ok.has(perm) || (perm === 'media' && !!cfg.chatMedia);
    cs.setPermissionRequestHandler((wc, perm, cb) => cb(allowed(perm) && wc.getURL().startsWith(CHAT_URL)));
    cs.setPermissionCheckHandler((_wc, perm, origin) => allowed(perm) && originOf(origin) === 'https://web.whatsapp.com');
  }
  const win = overlayWindow({ ...chatBounds(), webPreferences: { additionalArguments: ['--panel=whatsapp'] } });
  lock(win);
  if (playing) { win.setFocusable(false); win.setSkipTaskbar(true); }
  win.loadFile(path.join(__dirname, 'panel.html'));
  const view = new WebContentsView({ webPreferences: { session: cs, preload: path.join(__dirname, 'chat-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  view.setBackgroundColor('#111b21');
  Object.assign(chat, { win, view, unread: 0 });
  const wc = view.webContents;
  wc.on('page-title-updated', (_e, title) => {
    const n = Number((/^\((\d+)\)/.exec(title) || [])[1] || 0);
    if (n > chat.unread) chatDing();
    if (n !== chat.unread) { chat.unread = n; sendState(); }
  });
  wc.on('render-process-gone', (_e, d) => { log('WhatsApp page crashed:', d.reason); if (!quitting && d.reason !== 'clean-exit') wc.reload(); });
  wc.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.contentView.addChildView(view);
  win.on('resize', fitChat);
  win.on('moved', () => { cfg.chatBounds = win.getBounds(); saveCfg(); });
  fitChat();
  wc.loadURL(CHAT_URL).catch((e) => log('WhatsApp failed to load:', e.message));
  if (!cfg.chatOn) { cfg.chatOn = true; saveCfg(); }
  sendState();
}
// Short quiet sound for a new message, unless turned off or WhatsApp is open in front of you.
let lastDing = 0;
function chatDing() {
  if (!cfg.chatSound || (open && chat.win?.isVisible()) || Date.now() - lastDing < 1500) return;
  lastDing = Date.now();
  bar?.webContents.send('ui:ding');
}
ipcMain.on('chat:message', (e) => { if (chat.view && e.sender === chat.view.webContents) chatDing(); });

function showChat(on) {
  if (on && !chat.view) createChat();
  if (!chat.win) return;
  if (on && open) {
    chat.win.setBounds(chatBounds());
    chat.win.setOpacity(cfg.opacity);
    chat.win.showInactive();
    chat.win.setAlwaysOnTop(true, 'screen-saver');
    chat.win.moveTop();
    bar.moveTop();
    needKeyboard(null, chat.win); // keyboard for typing messages
  } else chat.win.hide();
  sendState();
}
function destroyChat() {
  if (!chat.view) return;
  chat.view.webContents.close();
  chat.win.destroy();
  Object.assign(chat, { win: null, view: null, unread: 0 });
  cfg.chatOn = false;
  saveCfg();
  sendState();
}

// ---------- tracker (game stats) ----------
// A stats panel (op.gg / tracker.gg / csstats) in its own session. Loaded only while open; the
// power button frees it. In a LoL match it opens on the other team's op.gg multi-search.
const tracker = { win: null, view: null, tab: 'lol', side: 'enemies', match: null, fresh: false, misses: 0 };
function trackerBounds() {
  if (onSomeScreen(cfg.trackerBounds)) return cfg.trackerBounds;
  const a = area();
  const width = Math.min(1100, Math.round(a.width * 0.62));
  const height = Math.min(a.height - 140, 780);
  return { x: a.x + Math.round((a.width - width) / 2), y: a.y + Math.round((a.height - height) / 2) - 30, width, height };
}
function trackerUrl() {
  if (tracker.tab === 'lol' && tracker.match) return gameStats.multisearch(tracker.match[tracker.side]);
  return cfg.trackerUrls?.[tracker.tab] || gameStats.SITES[tracker.tab]();
}
function fitTracker() {
  if (!tracker.win) return;
  const { width, height } = tracker.win.getContentBounds();
  tracker.view.setBounds({ x: 0, y: HEAD, width, height: Math.max(0, height - HEAD - FOOT) });
  tracker.view.webContents.setZoomFactor(Math.min(1, Math.max(0.6, width / 1100)));
}
function createTracker() {
  if (tracker.view) return;
  const ts = session.fromPartition('persist:tracker');
  if (!ts.__ready) {
    ts.__ready = true;
    ts.setPermissionRequestHandler((_wc, _perm, cb) => cb(false)); // stats sites need no permissions
    ts.setPermissionCheckHandler(() => false);
    noDevices(ts);
  }
  const win = overlayWindow({ ...trackerBounds(), webPreferences: { additionalArguments: ['--panel=tracker'] } });
  lock(win);
  if (playing) { win.setFocusable(false); win.setSkipTaskbar(true); }
  win.loadFile(path.join(__dirname, 'panel.html'));
  const view = new WebContentsView({ webPreferences: { session: ts, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  view.setBackgroundColor('#16161c');
  Object.assign(tracker, { win, view });
  const wc = view.webContents;
  wc.setUserAgent(ses.getUserAgent());
  wc.on('render-process-gone', (_e, d) => { if (!quitting && d.reason !== 'clean-exit') wc.reload(); });
  const allowed = (u) => { try { return gameStats.HOSTS.test(new URL(u).hostname); } catch { return false; } };
  wc.on('will-navigate', (e, u) => { if (!allowed(e.url || u)) { e.preventDefault(); if (/^https:\/\//.test(e.url || u)) shell.openExternal(e.url || u); } });
  wc.setWindowOpenHandler(({ url }) => { if (allowed(url)) wc.loadURL(url).catch(() => {}); else if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  // Remember the page you were on per game (your profile), except LoL match searches.
  wc.on('did-navigate', (_e, u) => {
    if (tracker.tab === 'lol' && /\/multisearch\//.test(u)) return;
    cfg.trackerUrls = { ...cfg.trackerUrls, [tracker.tab]: u };
    saveCfg();
  });
  win.contentView.addChildView(view);
  win.on('resize', fitTracker);
  win.on('moved', () => { cfg.trackerBounds = win.getBounds(); saveCfg(); });
  fitTracker();
  // Wait (at most 6 s) for the ad lists so the first page already loads without ads.
  Promise.race([adblockTracker(ts), new Promise((r) => setTimeout(r, 6000))]).finally(() => {
    if (tracker.view === view) wc.loadURL(trackerUrl()).catch((e) => log('Tracker failed to load:', e.message));
  });
  sendState();
}
function showTracker(on) {
  if (on && cfg.tracker === false) return;
  if (on && !tracker.view) createTracker();
  if (!tracker.win) return;
  if (on && open) {
    tracker.win.setBounds(trackerBounds());
    tracker.win.setOpacity(cfg.opacity);
    tracker.win.showInactive();
    tracker.win.setAlwaysOnTop(true, 'screen-saver');
    tracker.win.moveTop();
    bar.moveTop();
    needKeyboard(null, tracker.win); // typing a name in the search box
  } else tracker.win.hide();
  sendState();
}
function trackerGo(tab, side) {
  if (cfg.tracker === false) return;
  if (tab) tracker.tab = tab;
  if (side) tracker.side = side;
  if (!tracker.view) return showTracker(true);
  tracker.view.webContents.loadURL(trackerUrl()).catch(() => {});
  if (!tracker.win.isVisible()) showTracker(true);
  sendState();
}
function destroyTracker() {
  if (!tracker.view) return;
  tracker.view.webContents.close();
  tracker.win.destroy();
  Object.assign(tracker, { win: null, view: null });
  sendState();
}
// Settings > General: the Tracker off hides its button and stops looking for LoL matches.
function setTrackerOn(on) {
  if ((cfg.tracker !== false) === on) return;
  cfg.tracker = on;
  saveCfg();
  if (!on) { destroyTracker(); Object.assign(tracker, { match: null, fresh: false, misses: 0 }); }
  BAR.width += on ? TRACKER_WIDTH : -TRACKER_WIDTH;
  if (open) placeFullscreen();
  log(`Tracker ${on ? 'on' : 'off'}`);
  sendState();
}
// Is a LoL match running? Asks the game's own local API every 5 s (a refused connection when
// LoL isn't running costs nothing).
async function pollLol() {
  if (cfg.tracker === false) return;
  let m = null;
  try { m = await gameStats.lolMatch(); } catch {}
  if (!m) {
    if (tracker.match && ++tracker.misses >= 3) { tracker.match = null; tracker.fresh = false; sendState(); }
    return;
  }
  tracker.misses = 0;
  if (tracker.match?.key === m.key) return;
  tracker.match = m;
  tracker.fresh = true; // open the enemy stats the next time the overlay opens
  tracker.side = 'enemies';
  log(`LoL match found: ${m.allies.length} vs ${m.enemies.length}, region ${gameStats.lolRegion()}`);
  if (open && !pinned) { tracker.fresh = false; trackerGo('lol', 'enemies'); }
  sendState();
}

function musicBounds() {
  if (onSomeScreen(cfg.musicBounds)) return cfg.musicBounds;
  const a = area();
  const height = Math.min(a.height - 140, 760);
  const width = Math.min(560, Math.round(a.width / 3));
  return { x: a.x + Math.round((a.width - width) / 2), y: a.y + Math.round((a.height - height) / 2) - 30, width, height };
}

function createMusic() {
  if (music.view) return;
  const win = overlayWindow({ ...musicBounds(), webPreferences: { additionalArguments: ['--panel=music'] } });
  lock(win);
  if (playing) { win.setFocusable(false); win.setSkipTaskbar(true); }
  win.loadFile(path.join(__dirname, 'panel.html'));
  const view = new WebContentsView({
    webPreferences: {
      session: ses, preload: path.join(__dirname, 'music-preload.js'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  view.setBackgroundColor('#0b0b0f');
  Object.assign(music, { win, view, info: { has: false, title: '', artist: '', art: '', playing: false } });
  const wc = view.webContents;
  wc.setMaxListeners(50);
  wc.on('preload-error', (_e, file, err) => log('music page script failed:', path.basename(file), err?.stack || err));
  wc.on('render-process-gone', (_e, d) => { log('music page crashed:', d.reason); if (!quitting && d.reason !== 'clean-exit') wc.reload(); });
  wc.on('dom-ready', () => wc.send('music:volume', cfg.musicVolume));
  wc.on('will-navigate', (e, url) => {
    if (e.isMainFrame === false || !isGoogleSignIn(e.url || url)) return;
    e.preventDefault();
    youtubeLogin({ url: e.url || url });
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (isGoogleSignIn(url)) youtubeLogin({ url });
    else if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.contentView.addChildView(view);
  win.on('resize', () => fitView(music));
  win.on('moved', () => { cfg.musicBounds = win.getBounds(); saveCfg(); });
  fitView(music);
  wc.loadURL(MUSIC_URL).catch((e) => console.error('music', e.message));
  applyKeys();
  sendState();
}

function destroyMusic() {
  if (!music.view) return;
  clearTimeout(music.idle);
  music.view.webContents.close();
  music.win.destroy();
  Object.assign(music, { win: null, view: null, autoPaused: false, owns: false, info: { has: false, title: '', artist: '', art: '', playing: false } });
  applyKeys();
  refresh();
}

function showMusic(on) {
  if (on && !music.view) createMusic();
  if (!music.win) return;
  if (on) {
    music.win.setBounds(musicBounds());
    music.win.setOpacity(cfg.opacity);
    music.win.showInactive();
    music.win.setAlwaysOnTop(true, 'screen-saver');
    music.win.moveTop();
    bar.moveTop();
    needKeyboard(null, music.win); // keyboard for searching songs
  } else music.win.hide();
  sendState();
}

// Is video sound audible right now (overlay open, a feed playing, not muted).
const feedAudible = () => open && !!current && panels.has(current) && !cfg.muted && cfg.volume > 0 && !music.owns;

function duck() {
  if (cfg.musicDuck && music.info.playing && feedAudible()) {
    music.autoPaused = true;
    musicCmd('pause');
  }
}

// When the user starts music, record the intent first: mute videos right away so the
// "video has sound, pause music" rule doesn't pause the music that was just started.
let ownsCheck = null;
function musicAction(cmd) {
  if (!music.view) return;
  music.autoPaused = false;
  if (cfg.musicDuck && open && (cmd !== 'toggle' || !music.info.playing)) {
    music.owns = true;
    refresh();
    clearTimeout(ownsCheck);
    ownsCheck = setTimeout(() => { if (music.owns && !music.info.playing) { music.owns = false; refresh(); } }, 4000);
  }
  musicCmd(cmd);
}

// Media keys go to the music while it's loaded (otherwise Windows sends them to the playing video).
const MEDIA_KEYS = { MediaPlayPause: 'toggle', MediaNextTrack: 'next', MediaPreviousTrack: 'prev' };
// Games that read raw input block these too, so the key state is also polled (see the hotkey
// poll); a press seen by both paths counts once.
const MEDIA_VK = { toggle: 0xB3, next: 0xB0, prev: 0xB1 };
const mediaAt = {};
function mediaKey(cmd, via) {
  if (Date.now() - (mediaAt[cmd] || 0) < 400) return;
  mediaAt[cmd] = Date.now();
  log(`Media key ${cmd} (${via})`);
  musicAction(cmd);
}

ipcMain.on('music:state', (e, s) => {
  if (!music.view || e.sender !== musicWc() || !s || typeof s !== 'object') return;
  const wasPlaying = music.info.playing;
  music.info = { has: !!s.has, title: String(s.title || '').slice(0, 200), artist: String(s.artist || '').slice(0, 200), art: /^https:\/\//.test(s.art || '') ? String(s.art).slice(0, 1000) : '', playing: !!s.playing };
  // Unload it if it stays paused for long (and its page is hidden).
  clearTimeout(music.idle);
  if (!music.info.playing && !music.autoPaused) {
    music.idle = setTimeout(() => { if (!music.info.playing && !music.win?.isVisible() && !music.autoPaused) { destroyMusic(); log('Music paused for a long time, unloaded from memory'); } }, (cfg.lite ? 2 : Number(cfg.unloadAfterMinutes) || 10) * 60 * 1000);
  }
  // Music started while the overlay is open (from the player or a media key) is the user's choice:
  // mute the videos. When music stops, sound goes back to the videos.
  if (cfg.musicDuck && music.info.playing && !wasPlaying && open) { music.owns = true; music.autoPaused = false; refresh(); }
  if (!music.info.playing && wasPlaying && music.owns) { music.owns = false; refresh(); }
  sendState();
});

function destroyPanel(id) {
  const p = panels.get(id);
  if (!p) return;
  clearTimeout(p.park);
  clearTimeout(p.drop);
  panels.delete(id);
  p.view.webContents.close();
  p.win.destroy();
}

// ---------- which panel is visible, which plays, who has sound ----------

// No mode picker: the wheel rotates between the feeds left on (right-click toggles them).
// With a single feed the wheel scrolls inside that app. With no feeds it's music only.
// The wheel moves between the feeds in its rotation (Settings > Menus; X is left out by default).
// A feed outside it scrolls inside itself; it is opened from the bar.
const rotation = () => enabled().filter((id) => !cfg.wheelSkip?.includes(id));
const mixing = (id) => rotation().length > 1 && rotation().includes(id);
const shouldPlay = (id) => open && id === current;

function reveal(p) {
  clearTimeout(p.park);
  p.win.setIgnoreMouseEvents(pinned);
  p.win.setOpacity(pinned ? cfg.pinOpacity : cfg.opacity);
  if (!p.win.isVisible()) p.win.showInactive();
  p.win.setAlwaysOnTop(true, 'screen-saver');
  p.win.moveTop();
}

// A hidden panel keeps rendering invisibly for a moment so it can load the next video,
// then hides completely so the GPU isn't doing useless work.
function stash(id) {
  const p = panels.get(id);
  if (!p || (open && shouldPlay(id))) return;
  clearTimeout(p.park);
  if (!open) { p.win.hide(); return; }
  p.win.setOpacity(0);
  p.win.setIgnoreMouseEvents(true);
  p.park = setTimeout(() => { if (!shouldPlay(id)) p.win.hide(); }, PARK_MS);
}

// ---------- memory: only the pages that are needed stay loaded ----------
// The current and the next feed (the next one preloads so switching doesn't wait).
const KEEP_MS = 30 * 1000; // don't drop an unneeded page right away, so quick back-and-forth doesn't reload
let idleTimer = null;

function wanted() {
  const list = enabled();
  if (!open || !list.length) return new Set();
  const cur = list.includes(current) ? current : list[0];
  const want = new Set([cur]);
  // The next feed in the wheel's rotation is loaded ahead so the switch is instant.
  const ring = rotation();
  if (ring.length > 1 && !cfg.lite) want.add(ring[(Math.max(0, ring.indexOf(cur)) + (ring.includes(cur) ? 1 : 0)) % ring.length]);
  return want;
}

function ensure(id) {
  if (panels.has(id) || !enabled().includes(id)) return false;
  createPanel(id);
  return true;
}

function trim() {
  const want = wanted();
  for (const id of want) ensure(id);
  for (const [id, p] of panels) {
    if (want.has(id)) { clearTimeout(p.drop); p.drop = null; continue; }
    if (!open || p.drop) continue;
    p.drop = setTimeout(() => { p.drop = null; if (open && !wanted().has(id)) destroyPanel(id); }, cfg.lite ? 3000 : KEEP_MS);
  }
}

// After videos, Chromium's GPU process keeps ~80-100 MB of caches it never gives back. While
// nothing is on screen it can be restarted (Chromium brings it back by itself, fresh), which
// nobody sees. At most once an hour: Chromium turns off graphics acceleration if it crashes often.
// (Restarting it 3 times in a row makes Chromium switch to software drawing for good: tested.)
const GPU_FREE_MB = 160;
let gpuFreedAt = 0, gpuTimer = null, hiddenAt = 0;
function freeGpuSoon(ms = 60 * 1000) {
  clearTimeout(gpuTimer);
  gpuTimer = setTimeout(freeGpu, ms);
}
function freeGpu() {
  if (open || pinned || music.info.playing || panels.size || Date.now() - hiddenAt < 30e3 || Date.now() - gpuFreedAt < 3600e3) return;
  if (app.getGPUFeatureStatus().gpu_compositing !== 'enabled') return;
  const gpu = app.getAppMetrics().find((m) => m.type === 'GPU');
  const mb = Math.round((gpu?.memory.privateBytes || 0) / 1024);
  if (!gpu || mb < GPU_FREE_MB) return;
  gpuFreedAt = Date.now();
  try { process.kill(gpu.pid); log(`Graphics memory freed (${mb} MB)`); } catch {}
}

// When the overlay stays hidden for long (while gaming) everything is unloaded; it reloads on open.
function scheduleIdleUnload() {
  clearTimeout(idleTimer);
  const min = cfg.lite ? 1 : Number(cfg.unloadAfterMinutes);
  if (!(min > 0)) return;
  idleTimer = setTimeout(() => {
    if (open) return;
    for (const id of [...panels.keys()]) destroyPanel(id);
    log('Overlay closed for a while, pages unloaded from memory');
    freeGpuSoon(5000);
  }, min * 60 * 1000);
}

function refresh() {
  if (!enabled().includes(current)) current = enabled()[0] || null;
  if (open) trim();
  const hadFocus = [...panels.values()].some((p) => p.win.isFocused());
  const order = [...panels.keys()].sort((a, b) => (b === current) - (a === current)); // show the new one first
  for (const id of order) {
    const p = panels.get(id);
    const on = shouldPlay(id);
    p.view.webContents.setAudioMuted(cfg.muted || !open || id !== current || music.owns);
    p.view.webContents.send('feed:mixed', mixing(id));
    p.view.webContents.send('feed:volume', cfg.volume);
    if (on) reveal(p);
    p.view.webContents.send('feed:active', on);
    if (!on) stash(id);
  }
  if (open && !playing && hadFocus) panels.get(current)?.win.focus();
  if (open && music.win?.isVisible()) music.win.moveTop(); // keep the video panel from covering the music page
  if (open && slot.win) appslot.raise(slot.win);
  if (open && islandDrop.open) drop.moveTop();
  if (open && mixer?.isVisible()) mixer.moveTop();
  if (open && !pinned) bar.moveTop();
  duck();
  sendState();
}

function show(id) {
  if (!enabled().includes(id)) return;
  ensure(id);
  if (id !== current) panels.get(id).win.setBounds(singleBounds());
  current = id;
  refresh();
}

function setEnabled(id, on) {
  if (!cfg.order.includes(id) || on === !cfg.disabled.includes(id)) return;
  if (on) {
    cfg.disabled = cfg.disabled.filter((x) => x !== id);
    ensure(id);
    current = id;
  } else {
    cfg.disabled.push(id);
    if (current === id) current = null;
    destroyPanel(id); // fully closed, nothing keeps running
  }
  saveCfg();
  refresh();
}

// ---------- switching feeds ----------


function step(dir) {
  if (!open || !current) return;
  const list = rotation().filter((id) => !needsLogin(id));
  if (list.length < 2 || !list.includes(current)) return feed(current)?.send('feed:advance', dir);
  const i = list.indexOf(current);
  if (dir > 0) {
    const from = current;
    show(list[(i + 1) % list.length]);
    if (i >= 0) feed(from)?.send('feed:advance', 1); // moves to its next item in the background and waits
  } else {
    const to = list[(i - 1 + list.length) % list.length];
    const fresh = !panels.has(to); // a freshly loaded page is already at the start of its feed
    show(to);
    if (!fresh) feed(to).send('feed:advance', -1);
  }
}

// ---------- show / hide / back to game ----------

function placeFullscreen() {
  const d = here();
  dim.setBounds(d.bounds);
  // Small or highly scaled screens (e.g. 1366x768, or 1920x1080 at 175%) are narrower than the
  // bar: shrink the bar to fit instead of cutting it off.
  const z = Math.min(1, (d.bounds.width - 24) / BAR.width);
  const w = Math.floor(BAR.width * z), h = Math.ceil(BAR.height * z);
  bar.webContents.setZoomFactor(z);
  bar.setResizable(true); // a non-resizable window ignores size changes on Windows
  bar.setBounds({ x: Math.round(d.bounds.x + (d.bounds.width - w) / 2), y: d.bounds.y + d.bounds.height - h - Math.round(28 * z), width: w, height: h });
  bar.setResizable(false);
}

// The full-screen layer holds the vignette and the island. It stays up while pinned (island
// only) and is hidden when there's nothing to show.
function applyVignette() {
  const vig = !pinned && cfg.vignette > 0;
  if (open && (vig || cfg.island !== false)) {
    dim.setOpacity(1);
    if (!dim.isVisible()) dim.showInactive();
    dim.setAlwaysOnTop(true, 'screen-saver');
    restack(); // keep the vignette under the panels
    sendState();
    sendIsland();
    refreshWeather();
  } else dim.hide();
  placeDrop();
}

// ---------- start with Windows ----------
// The installed app starts itself; the dev build needs electron.exe plus the app folder.
const loginArgs = () => (app.isPackaged ? ['--autostart'] : [path.resolve(__dirname, '..'), '--autostart']);
const autostartOn = () => { try { return app.getLoginItemSettings({ path: process.execPath, args: loginArgs() }).openAtLogin; } catch { return false; } };
function setAutostart(on) {
  try {
    app.setLoginItemSettings({ openAtLogin: on, path: process.execPath, args: loginArgs() });
    log(`Start with Windows ${on ? 'on' : 'off'}`);
  } catch (e) { log('Start with Windows failed:', e.message); }
}

// ---------- island: weather + connection ----------
const island = { weather: null, net: null, weatherAt: 0 };
// Scan only when the System menu is opened or Rescan is pressed.
async function scanApps() {
  if (island.scanning) return;
  island.scanning = true;
  sendIsland();
  try {
    const skip = new Set(app.getAppMetrics().map((m) => m.pid));
    const game = foreground.savedPid();
    if (game) skip.add(game);
    island.scan = await procs.scan(skip);
  } catch (e) { log('Scan failed:', e.message); }
  island.scanning = false;
  sendIsland();
}
function sendIsland() {
  island.timerLast = cfg.timerLast;
  island.updatesSeen = updatesSeen();
  if (open && dim?.isVisible()) dim.webContents.send('ui:island', island);
  for (const w of [drop, tasks, keys]) if (w?.isVisible()) w.webContents.send('ui:island', island);
}
// Something to install, or a restart to finish installing: dot on the Settings button.
// "Hide update alerts" in Settings > Updates turns the dot and the island badge off until it is turned back on.
const anyUpdates = () => island.update?.state === 'available' || !!island.system?.pending || !!island.system?.windows.reboot;
const updatesSeen = () => !!cfg.updatesQuiet;
const updatesPending = () => anyUpdates() && !updatesSeen();

// The vignette window lets every click through, so a small window lies over the island to take
// clicks. Closed it has the island's size; open it grows down to show the performance
// and connection panel.
const DROP_WIDTH = 340;
const islandDrop = { open: false, rect: null, height: 200 };
let perfTimer = null;
function samplePerf() {
  island.perf = perf.sample();
  if (drop.isVisible()) drop.webContents.send('ui:island', island);
}
// Reads performance numbers only while the panel is open.
function watchPerf(on) {
  if (on === !!perfTimer) return;
  clearInterval(perfTimer);
  perfTimer = null;
  if (!on) { perf.stop(); return; }
  samplePerf();
  perfTimer = setInterval(samplePerf, 1000);
}
// Tallest the island panel may get: down to a little above the bar (it scrolls if it needs more).
function dropMax() {
  const h = dim && !dim.isDestroyed() ? dim.getBounds().height : 800;
  return Math.max(240, h - (islandDrop.rect?.y || 14) - 120);
}
function placeDrop() {
  if (!drop) return;
  const r = islandDrop.rect;
  if (!open || pinned || cfg.island === false || !r) { islandDrop.open = false; watchPerf(false); drop.hide(); return; }
  const b = dim.getBounds();
  const width = Math.ceil(islandDrop.open ? Math.max(r.width, DROP_WIDTH) : r.width);
  const to = { x: Math.round(b.x + r.x + (r.width - width) / 2), y: Math.round(b.y + r.y), width, height: Math.ceil(islandDrop.open ? islandDrop.height : r.height) };
  const now = drop.getBounds();
  if (Object.keys(to).some((k) => to[k] !== now[k])) drop.setBounds(to);
  if (!drop.isVisible()) { drop.showInactive(); restack(); }
  watchPerf(islandDrop.open && shown('perf')); // no sampling if the user hid it
}
// Closed, it belongs under the panels like the island itself.
function restack() {
  for (const w of windows()) if (w.isVisible()) w.moveTop();
  if (slot.win) { appslot.raise(slot.win); bar.moveTop(); }
  if (islandDrop.open) drop.moveTop();
}
function toggleDrop(on = !islandDrop.open) {
  islandDrop.open = on;
  placeDrop();
  if (open) restack();
  sendState();
  sendIsland();
}
// Weather only while the island is on screen, at most every 30 minutes.
async function refreshWeather(force = false) {
  if (cfg.island === false || (!force && Date.now() - island.weatherAt < 30 * 60 * 1000)) return;
  island.weatherAt = Date.now();
  try { island.weather = await weather.current(cfg.location || weather.DEFAULT); } catch (e) { island.weatherAt = 0; log('Weather failed:', e.message); }
  sendIsland();
}
function startNetMonitor() {
  netmon.start((s) => { island.net = s; sendIsland(); }, (text) => log(text));
}

function setFocusable(on) {
  for (const w of windows()) {
    w.setFocusable(on);
    w.setSkipTaskbar(true); // setFocusable can reset these two
    w.setAlwaysOnTop(true, 'screen-saver');
  }
}

// With playing=true panels stay open and clickable but the keyboard stays with the game.
function setPlaying(on, { focus = true } = {}) {
  playing = on;
  if (on) {
    const had = windows().find((w) => w.isFocused());
    setFocusable(false);
    if (had && !foreground.restore()) had.blur();
  } else {
    setFocusable(true);
    if (focus) (panels.get(current)?.win || bar).focus();
  }
  sendState();
}

// Clicking the game takes focus away from us: hand control to the game.
function onBlur() {
  setTimeout(() => {
    if (open && !playing && !BrowserWindow.getFocusedWindow() && !slot.timer) setPlaying(true); // tickSlot watches while the app is open
  }, 120);
}

// Exclusive fullscreen games minimize when they lose focus. Over such a game the overlay opens
// without taking focus: panels are visible, mouse and wheel work, keyboard stays with the game.
function showOverlay() {
  clearTimeout(idleTimer);
  foreground.remember();
  // Focus is skipped only in exclusive fullscreen (so the game doesn't minimize). In borderless we
  // take focus: otherwise the game keeps the mouse locked and clicks never reach the overlay.
  const fullscreen = foreground.savedIsFullscreen();
  gameMode = fullscreen && foreground.isExclusiveFullscreen();
  if (fullscreen) log(`Overlay opened over a game: ${gameMode ? 'exclusive fullscreen, focus not taken' : 'borderless, focus taken'}`);
  display = pickDisplay();
  open = true;
  playing = gameMode;
  placeFullscreen();
  for (const p of panels.values()) { p.win.setBounds(singleBounds()); fitView(p); }
  setFocusable(!gameMode);
  applyVignette();
  bar.showInactive();
  applyKeys();
  refresh();
  updateRam();
  if (tracker.fresh) { tracker.fresh = false; trackerGo('lol', 'enemies'); }
  if (!gameMode) {
    const w = panels.get(current)?.win || bar;
    w.focus();
    setTimeout(() => takeFront(w), 80);
  }
}

// Makes sure the overlay really got focus over a borderless game, and frees the mouse if the
// game locked it to its window. Otherwise the game keeps the mouse and clicks never arrive.
function takeFront(w) {
  if (!open || playing || !w || w.isDestroyed()) return;
  if (foreground.frontPid() !== process.pid) {
    const h = w.getNativeWindowHandle();
    const ok = foreground.forceFront(h.length >= 8 ? Number(h.readBigInt64LE(0)) : h.readInt32LE(0));
    log(ok ? 'Focus taken from the game' : 'Could not take focus from the game');
  }
  if (foreground.frontPid() === process.pid && foreground.freeCursor()) log('Mouse freed from the game');
}

function hideOverlay() {
  if (!open) return;
  if (pinned) { pinned = false; for (const p of panels.values()) p.win.setIgnoreMouseEvents(false); }
  const had = windows().some((w) => w.isFocused()) || appslot.focused(slot.win);
  open = false;
  recording = false;
  keys?.hide();
  tasks?.hide();
  hideMixer();
  applyKeys();
  if (had) foreground.restore();
  hideSlot(); // after the game has focus again, or Windows picks another window
  refresh();
  bar.hide();
  dim.hide();
  placeDrop();
  music.win?.hide();
  chat.win?.hide();
  tracker.win?.hide();
  // Resume music that was paused for a video.
  if (music.autoPaused) { music.autoPaused = false; musicCmd('play'); }
  music.owns = false;
  scheduleIdleUnload();
  hiddenAt = Date.now(); // the RAM log's minute tick frees graphics memory after 30 s hidden
}

// ---------- pin ----------
// Like pinning a window in the Steam overlay: the video stays on screen while you play.
// The bar, vignette and other windows go away, the panel lets every click through to the
// game, and the show/hide key brings the full overlay back.
let pinned = false;
function pin() {
  if (!open || !current) { log(`Pin ignored (open: ${open}, feed: ${current})`); return; }
  pinned = true;
  keys?.hide();
  tasks?.hide();
  hideMixer();
  if (appslot.focused(slot.win)) foreground.restore();
  hideSlot();
  bar.hide();
  music.win?.hide();
  chat.win?.hide();
  tracker.win?.hide();
  applyVignette();
  setPlaying(true);
  refresh();
  log('Pinned');
}
function unpin() {
  pinned = false;
  for (const p of panels.values()) p.win.setIgnoreMouseEvents(false);
  log('Unpinned');
  showOverlay(); // the same path as opening the overlay, so focus comes back the same way
}

// While the YouTube sign-in window is open the hotkey brings it forward instead of covering it.
const toggle = () => {
  if (signInWin && !signInWin.isDestroyed()) { signInWin.show(); signInWin.moveTop(); signInWin.focus(); return; }
  return pinned ? unpin() : open ? hideOverlay() : showOverlay();
};
// Save sign-in cookies to disk before leaving (they're otherwise written every few seconds).
const quit = async () => {
  quitting = true;
  await Promise.race([Promise.all([ses, session.fromPartition('persist:whatsapp')].map((s) => s?.cookies.flushStore().catch(() => {}))), new Promise((r) => setTimeout(r, 1500))]);
  app.quit();
};

function setVolume(v) {
  cfg.volume = Math.round(Math.min(1, Math.max(0, Number(v) || 0)) * 100) / 100;
  if (cfg.volume > 0) cfg.muted = false;
  saveCfg();
  refresh();
}

// In game mode, moving the keyboard to a panel minimizes the game; only the user asks for that.
function needKeyboard(id, target) {
  if (gameMode && playing) {
    toast('To type, click "Control in game" on the bar (the game may minimize)', id);
    return;
  }
  if (!target) return setPlaying(false);
  setPlaying(false, { focus: false });
  target.focus();
}

// ---------- hotkeys ----------

const KEY_ACTIONS = {
  toggle,
  pin: () => (pinned ? unpin() : pin()),
  quit,
  muteGame,
};
// These work with the overlay closed too (in game); the others only while it is open.
const ALWAYS = new Set(['toggle', 'muteGame']);

// Mutes or unmutes the game: the window in front, or the one the overlay opened over.
// Its sound is found by exe name, or by any app in the same folder (games that play sound
// from a helper process).
const SHELL_EXE = /\\(explorer|SearchHost|StartMenuExperienceHost|ShellExperienceHost|TextInputHost)\.exe$/i;
function muteGame() {
  const pid = open ? foreground.savedPid() : appslot.frontPid();
  const file = pid > 0 ? procs.imagePath(pid) : '';
  const say = (t) => { log(t); if (open) toast(t); };
  if (!file || file.toLowerCase() === process.execPath.toLowerCase() || SHELL_EXE.test(file)) return say('No game in front to mute');
  const exe = path.basename(file).toLowerCase(), dir = path.dirname(file).toLowerCase();
  const hits = (audio.list()?.apps || []).filter((a) => a.key === exe || (a.file && path.dirname(a.file).toLowerCase() === dir));
  if (!hits.length) return say(`${path.basename(file, path.extname(file))} has no sound right now`);
  const mute = !hits.every((a) => a.muted);
  for (const a of hits) audio.set(a.key, { muted: mute });
  say(`${hits[0].name} ${mute ? 'muted' : 'unmuted'}`);
}
let recording = false;

// A held key auto-repeats on Windows; don't let the overlay flicker open-closed-open.
// After a hotkey fires it won't fire again until its key is released.
const held = new Set();
function once(name, fn, via = 'hotkey') {
  return () => {
    if (held.has(name)) return;
    held.add(name);
    log(`Key ${name} (${via})`);
    fn();
    const started = Date.now();
    const t = setInterval(() => {
      const down = foreground.isHeld(cfg.hotkeys[name]);
      // If key state can't be read wait 600 ms; at most 10 s so it never gets stuck.
      if (down === false || (down === null && Date.now() - started > 600) || Date.now() - started > 10000) {
        clearInterval(t);
        held.delete(name);
      }
    }, 40);
  };
}

function tryRegister(key, fn) {
  try { return globalShortcut.register(key, fn); } catch { return false; }
}

// The toggle key is always registered; the others only while the overlay is open, so they
// don't clash with game keys. While recording a key all are released so it reaches Settings.
function applyKeys() {
  globalShortcut.unregisterAll();
  if (recording) return;
  const bad = [];
  for (const [name, fn] of Object.entries(KEY_ACTIONS)) {
    const key = cfg.hotkeys[name];
    if (key && (ALWAYS.has(name) || open) && !tryRegister(key, once(name, fn))) bad.push(key);
  }
  if (music.view) for (const [key, cmd] of Object.entries(MEDIA_KEYS)) tryRegister(key, () => mediaKey(cmd, 'hotkey'));
  if (bad.length) toast(`${bad.join(', ')} is taken by another app, change it in Settings`);
}

// Some games (League of Legends and others) read the keyboard as raw input with system
// hotkeys turned off, so Windows never delivers our shortcut while they're focused. As a
// backup, read the key state every 40 ms (read-only, the same way push-to-talk apps do).
// once() makes sure a press fires only once whichever path sees it first.
const polled = {};
setInterval(() => {
  if (recording) return;
  for (const [name, fn] of Object.entries(KEY_ACTIONS)) {
    const key = cfg.hotkeys[name];
    if (!key || !(ALWAYS.has(name) || open)) continue;
    const down = foreground.comboDown(key);
    if (down && !polled[name]) once(name, fn, 'poll')();
    polled[name] = down;
  }
  for (const [cmd, vk] of Object.entries(MEDIA_VK)) {
    const down = !!music.view && foreground.vkDown(vk);
    if (down && !polled[`media:${cmd}`]) mediaKey(cmd, 'poll');
    polled[`media:${cmd}`] = down;
  }
}, 40);

// Returns an error message or null.
function setKey(name, key) {
  if (!Object.hasOwn(KEY_ACTIONS, name) || typeof key !== 'string') return 'Invalid key';
  if (!key && name === 'toggle') return 'Show / hide needs a key';
  if (key) {
    const other = Object.keys(KEY_ACTIONS).find((n) => n !== name && cfg.hotkeys[n] === key);
    if (other) return { used: other };
    globalShortcut.unregisterAll();
    if (!tryRegister(key, () => {})) return `${key} is used by another app`;
    globalShortcut.unregister(key);
  }
  cfg.hotkeys[name] = key;
  saveCfg();
  buildTray();
  return null;
}

function closeKeys() {
  recording = false;
  applyKeys();
  keys?.hide();
  if (open && !playing) (panels.get(current)?.win || bar).focus();
}

async function openKeys() {
  hideMixer();
  await popup('keys');
  tasks?.hide();
  const b = bar.getBounds();
  const [w] = keys.getSize();
  const h = Math.min(KEYS.height, b.y - here().workArea.y - 20); // pages scroll on small screens
  keys.setBounds({ x: Math.round(b.x + (b.width - w) / 2), y: b.y - h - 12, width: w, height: h });
  setPlaying(false);
  keys.show();
  keys.moveTop();
  keys.focus();
  sendIsland();
}

// ---------- sharing ----------

function ask(id, request, reply, ms) {
  const wc = feed(id);
  return new Promise((resolve) => {
    const done = (v) => { clearTimeout(t); ipcMain.off(reply, on); resolve(v); };
    const on = (e, v) => { if (e.sender === wc) done(v); };
    const t = setTimeout(() => done(null), ms);
    ipcMain.on(reply, on);
    wc.send(request);
  });
}

// Opens the app's own send screen: the friend list and message are there.
async function share(id) {
  if (!panels.has(id)) return;
  if (id !== current) show(id);
  needKeyboard(id); // move the keyboard to the panel so a friend's name can be typed
  if (!(await ask(id, 'feed:share', 'feed:shared', 5000))) toast('Couldn\'t find the share button', id);
}

async function copyLink(id) {
  if (!panels.has(id)) return;
  const link = await ask(id, 'feed:get-link', 'feed:link', 1500);
  if (typeof link !== 'string' || !link.startsWith('https://')) return toast('No link found', id);
  clipboard.writeText(link);
  toast('Link copied', id);
}

// ---------- ipc ----------

ipcMain.handle('feed:key', (e, key) => {
  if (!feedId(e.sender) || !['Up', 'Down'].includes(key)) return;
  e.sender.sendInputEvent({ type: 'keyDown', keyCode: key });
  e.sender.sendInputEvent({ type: 'keyUp', keyCode: key });
});
ipcMain.on('feed:mutemem', (e, k, v) => {
  const site = { x: 'x', igStories: 'instagram' }[k];
  if (!site || feedId(e.sender) !== site || !!v === !!cfg.muteMem?.[k]) return;
  cfg.muteMem = { ...cfg.muteMem, [k]: !!v };
  saveCfg();
  log(`${k === 'x' ? 'X videos' : 'Instagram stories'} now start ${v ? 'muted' : 'with sound'}`);
});
ipcMain.on('feed:wheel', (e, dir) => { if (feedId(e.sender) === current) step(dir > 0 ? 1 : -1); });
ipcMain.on('feed:advanced', (e) => { const id = feedId(e.sender); if (id) stash(id); });
ipcMain.on('feed:ad-skipped', () => { stats.ads++; });
ipcMain.on('feed:typing', (e) => { const id = feedId(e.sender); if (id && playing) { current = id; needKeyboard(id); } });

ipcMain.on('ui:action', (e, action, v) => {
  if (e.sender === dim?.webContents) {
    if (action === 'islandRect' && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(v?.[k]))) { islandDrop.rect = v; placeDrop(); sendState(); }
    return;
  }
  if (!windows().some((w) => w.webContents === e.sender)) return;
  const actions = {
    ready: sendState,
    select: () => show(v),
    on: () => setEnabled(v, true),
    off: () => setEnabled(v, false),
    mute: () => { cfg.muted = !cfg.muted; saveCfg(); refresh(); },
    volume: () => setVolume(v),
    vignette: () => { cfg.vignette = Math.min(1, Math.max(0, Number(v) || 0)); applyVignette(); saveCfg(); },
    pin,
    tasks: () => toggleTasks(v),
    mixer: () => toggleMixer(v),
    mixerSet: () => setMixer(v),
    mixerFit: () => fitPopup(mixer, v, 620),
    scan: () => scanApps(),
    sysCheck: () => checkSystem(true),
    openWU: () => shell.openExternal('ms-settings:windowsupdate'),
    openDriver: () => { const g = island.system?.gpus.find((x) => x.name === v); if (g?.page) shell.openExternal(g.page); },
    openUpdate: () => installUpdate(),
    timer: () => timerAction(v),
    theme: () => { if (THEMES.includes(v)) { cfg.theme = v; saveCfg(); sendState(); } },
    wheel: () => {
      if (!PLATFORMS[v]) return;
      const skip = new Set(cfg.wheelSkip || []);
      if (skip.has(v)) skip.delete(v); else skip.add(v);
      cfg.wheelSkip = [...skip];
      saveCfg();
      refresh();
      sendState();
    },
    show: () => {
      if (!SECTIONS.includes(v)) return;
      cfg.show = { ...cfg.show, [v]: !shown(v) };
      saveCfg();
      if (v === 'perf') placeDrop();
      if (v === 'speedup' && shown(v) && tasks?.isVisible()) scanApps();
      sendState();
      updateRam();
    },
    closeApp: async () => {
      const g = island.scan?.unneeded.concat(island.scan.heavy).find((x) => x.name === v);
      if (!g) return;
      const r = await procs.closeApp(g.pids);
      log(`Closed ${g.name}: ${g.pids.length - r.left}/${g.pids.length} processes`);
      if (r.left) tasks?.webContents.send('ui:toast', `${g.name} needs admin rights to close`);
      scanApps();
    },
    tasksFit: () => fitPopup(tasks, v, 860, 60), // short when Speed up and the details are turned off
    islandToggle: () => toggleDrop(),
    islandFit: () => { if (islandDrop.open && Number.isFinite(v)) { islandDrop.height = Math.min(dropMax(), Math.max(60, v)); placeDrop(); } },
    kill: () => kill(v),
    updatesSeen: () => {
      cfg.updatesQuiet = !!v;
      saveCfg();
      sendState();
      sendIsland();
    },
    lite: () => { cfg.lite = !cfg.lite; saveCfg(); log(`Lite mode ${cfg.lite ? 'on' : 'off'}`); trim(); scheduleIdleUnload(); sendState(); setTimeout(updateRam, 3500); },
    hide: hideOverlay,
    keys: () => (keys?.isVisible() ? closeKeys() : openKeys()),
    mouse: () => openMouse(),
    slot: () => { const i = Number(v) || 0; return slot.timer && slot.idx === i ? hideSlot() : showSlot(i); },
    slotSet: () => {
      const i = Number(v?.i), a = slotApps.find((x) => x.id === v?.id);
      if (!Number.isInteger(i) || i < 0 || i >= SLOTS_MAX || i > cfg.slots.length) return;
      if (a && !cfg.slots.some((s, j) => j !== i && s.id === a.id)) setSlot(i, a);
      else if (v?.id === null && i < cfg.slots.length) setSlot(i, null);
    },
    closeKeys,
    share: () => share(v),
    copy: () => copyLink(v),
    menus: () => feed(v)?.send('feed:menus'),
    home: () => (v === 'tracker' ? trackerGo() : v === 'whatsapp' ? chat.view?.webContents.reload() : v === 'music' ? musicWc()?.loadURL(MUSIC_URL).catch(() => {}) : feed(v)?.loadURL(PLATFORMS[v].url).catch(() => {})),
    music: () => showMusic(!music.win?.isVisible()),
    musicHide: () => showMusic(false),
    chat: () => showChat(!chat.win?.isVisible()),
    tracker: () => showTracker(!tracker.win?.isVisible()),
    trackerTab: () => { if (gameStats.SITES[v]) trackerGo(v); else if (v === 'enemies' || v === 'allies') trackerGo('lol', v); },
    trackerClose: destroyTracker,
    trackerOn: () => setTrackerOn(!!v),
    chatHide: () => showChat(false),
    chatClose: destroyChat,
    adblock: async () => {
      cfg.adblock = !cfg.adblock;
      saveCfg();
      sendState();
      log(`Ad blocker ${cfg.adblock ? 'on' : 'off'}`);
      if (!cfg.adblock) { disableAdblock(); toast('Ad blocker off'); return; }
      toast('Loading ad lists…');
      const ok = await setupAdblock();
      toast(ok ? 'Ad blocker on. Pages pick it up as they load.' : 'Ad list failed to download, try again later');
      if (!ok) { cfg.adblock = false; saveCfg(); sendState(); }
    },
    adblockFeed: () => {
      if (!PLATFORMS[v]) return;
      const off = new Set(cfg.adblockOff || []);
      if (off.has(v)) off.delete(v); else off.add(v);
      cfg.adblockOff = [...off];
      saveCfg();
      log(`Ad blocker ${off.has(v) ? 'off' : 'on'} for ${v}`);
      feed(v)?.reload(); // already loaded: load it again with the new setting
      sendState();
    },
    island: () => { cfg.island = cfg.island === false; saveCfg(); applyVignette(); sendState(); },
    locSearch: async () => {
      const name = String(v || '').trim().slice(0, 80);
      if (!name) return;
      try {
        const loc = await weather.search(name);
        if (!loc) return keys?.webContents.send('ui:toast', `No place called "${name}"`);
        cfg.location = loc; saveCfg(); sendState(); refreshWeather(true);
        keys?.webContents.send('ui:toast', `Location: ${loc.name}`);
      } catch { keys?.webContents.send('ui:toast', 'Search failed, check the connection'); }
    },
    locDetect: async () => {
      try {
        const loc = await weather.detect();
        if (!loc) return keys?.webContents.send('ui:toast', 'Could not detect the location');
        cfg.location = loc; saveCfg(); sendState(); refreshWeather(true);
        keys?.webContents.send('ui:toast', `Location: ${loc.name}`);
      } catch { keys?.webContents.send('ui:toast', 'Detection failed, check the connection'); }
    },
    speedTest: async () => {
      if (island.speed?.running) return;
      island.speed = { running: 'download' };
      sendIsland();
      try {
        const r = await netmon.speedTest((step) => { island.speed = step; sendIsland(); });
        island.speed = { ...r, at: Date.now() };
        log(`Speed test: ${r.down} Mbit/s down, ${r.up} Mbit/s up`);
      } catch (e) { island.speed = { error: true }; log('Speed test failed:', e.message); }
      sendIsland();
    },
    autostart: () => { setAutostart(!autostartOn()); sendState(); },
    chatMedia: () => {
      cfg.chatMedia = !cfg.chatMedia; saveCfg(); sendState();
      chat.view?.webContents.reload(); // WhatsApp remembers a refusal until the page reloads
      log(`WhatsApp microphone/camera ${cfg.chatMedia ? 'allowed' : 'blocked'}`);
    },
    musicDuck: () => {
      cfg.musicDuck = !cfg.musicDuck;
      saveCfg();
      if (!cfg.musicDuck) { music.owns = false; if (music.autoPaused) { music.autoPaused = false; musicCmd('play'); } }
      refresh();
      sendState();
    },
    chatSound: () => { cfg.chatSound = !cfg.chatSound; saveCfg(); sendState(); if (cfg.chatSound) bar.webContents.send('ui:ding'); },
    musicClose: destroyMusic,
    musicToggle: () => musicAction('toggle'),
    musicNext: () => musicAction('next'),
    musicPrev: () => musicAction('prev'),
    xScroll: () => { cfg.xScroll = cfg.xScroll === 'free' ? 'snap' : 'free'; saveCfg(); feed('x')?.send('feed:xscroll', cfg.xScroll); toast(cfg.xScroll === 'free' ? 'X: smooth scrolling' : 'X: snap, one post at a time', 'x'); sendState(); },
    display: () => { const d = v == null ? null : screen.getAllDisplays().find((x) => x.id === v); if (v == null || d) setDisplay(d || null); },
    musicVolume: () => { cfg.musicVolume = Math.round(Math.min(1, Math.max(0, Number(v) || 0)) * 100) / 100; musicWc()?.send('music:volume', cfg.musicVolume); saveCfg(); sendState(); },
    resize: () => {
      const p = v?.id === 'music' ? music : v?.id === 'whatsapp' ? chat : v?.id === 'tracker' ? tracker : panels.get(v?.id);
      if (p?.win && Number.isFinite(v.width) && Number.isFinite(v.height)) p.win.setBounds({ ...p.win.getBounds(), width: Math.round(Math.min(v.id === 'whatsapp' || v.id === 'tracker' ? 1600 : 900, Math.max(260, v.width))), height: Math.round(Math.min(2000, Math.max(320, v.height))) });
    },
    resized: () => { if (v === 'tracker') { if (tracker.win) { cfg.trackerBounds = tracker.win.getBounds(); saveCfg(); } } else if (v === 'whatsapp') { if (chat.win) { cfg.chatBounds = chat.win.getBounds(); saveCfg(); } } else if (v === 'music') { if (music.win) { cfg.musicBounds = music.win.getBounds(); saveCfg(); } } else rememberBounds(v); },
  };
  if (Object.hasOwn(actions, action)) actions[action]();
});

const fromKeys = (e) => !!keys && e.sender === keys.webContents;
ipcMain.handle('keys:record', (e, on) => { if (fromKeys(e)) { recording = !!on; applyKeys(); } });
ipcMain.handle('keys:set', (e, name, key) => {
  if (!fromKeys(e)) return null;
  const error = setKey(name, key);
  recording = false;
  applyKeys();
  sendState();
  return error;
});
ipcMain.handle('keys:reset', (e) => {
  if (!fromKeys(e)) return;
  Object.assign(cfg.hotkeys, config.DEFAULT_HOTKEYS);
  saveCfg();
  buildTray();
  applyKeys();
  sendState();
});

// ---------- startup ----------

// ---------- memory usage, shown on the bar and the tray tooltip ----------
// Private memory of every process the app runs (Windows' "Memory" column in Task Manager),
// so shared memory isn't counted twice.
let ramText = '';
// Horus's own processes, by what they do (shown under "Horus" in the memory menu).
const OWN = {
  gpu: ['Graphics', 'Draws the windows, videos and music (Chromium\'s GPU process)'],
  core: ['Core', 'Runs the app: windows, hotkeys, ad lists, monitors'],
  ui: ['Bar and island', 'The bar, the island and the dimmed background'],
  menus: ['Menus', 'Settings, memory menu, mixer (closed 30 s after use)'],
  net: ['Network', 'Loads pages and runs the connection checks'],
  audio: ['Sound', 'Plays the sound of videos and music'],
  camera: ['Camera service', 'Started by a page that listed cameras'],
  other: ['Other', 'Sign-in, mouse settings and helper processes'],
};
const NAMES = { app: 'Horus', music: 'YouTube Music', whatsapp: 'WhatsApp', tracker: 'Tracker' };
function memoryUsage() {
  const byPid = new Map();
  const add = (wc, id) => { try { if (wc && !wc.isDestroyed()) byPid.set(wc.getOSProcessId(), id); } catch {} };
  for (const [id, p] of panels) add(p.view.webContents, id);
  add(music.view?.webContents, 'music');
  add(chat.view?.webContents, 'whatsapp');
  add(tracker.view?.webContents, 'tracker');
  for (const w of [bar, dim, drop]) add(w?.webContents, 'ui');
  for (const w of [keys, tasks, mixer]) add(w?.webContents, 'menus');
  const parts = new Map(), inner = new Map();
  let total = 0;
  for (const m of app.getAppMetrics()) {
    const kb = m.memory.privateBytes || m.memory.workingSetSize || 0;
    total += kb;
    let id = byPid.get(m.pid);
    if (!id || id === 'ui' || id === 'menus') {
      const s = m.serviceName || '';
      const kind = id || (m.type === 'GPU' ? 'gpu' : m.type === 'Browser' ? 'core' : /network/i.test(s) ? 'net' : /audio/i.test(s) ? 'audio' : /video_capture/i.test(s) ? 'camera' : 'other');
      inner.set(kind, (inner.get(kind) || 0) + kb);
      id = 'app';
    }
    parts.set(id, (parts.get(id) || 0) + kb);
  }
  const mb = (kb) => Math.round(kb / 1024);
  const items = [...inner].map(([k, kb]) => ({ id: k, name: OWN[k][0], why: OWN[k][1], mb: mb(kb) })).filter((x) => x.mb > 0).sort((x, y) => y.mb - x.mb);
  return {
    total: mb(total),
    parts: [...parts].map(([id, kb]) => ({ id, name: PLATFORMS[id]?.label || NAMES[id] || id, mb: mb(kb), kill: true, ...(id === 'app' ? { inner: items, confirm: true, restart: true } : {}) })).sort((a, b) => b.mb - a.mb),
  };
}
const fmtMB = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);
// RAM log (ram-log.txt next to log.txt): once a minute, Horus's memory, what it went to and what
// was open, to see over real use what makes it grow.
let ramLogAt = 0;
function logRam(r) {
  const now = new Date();
  const own = r.parts.find((p) => p.id === 'app')?.inner || [];
  const pages = r.parts.filter((p) => p.id !== 'app').map((p) => `${p.name} ${p.mb}${p.id === 'music' && music.info.playing ? ' (playing)' : ''}`);
  const state = open ? (playing ? 'open, playing' : 'open') : pinned ? 'pinned' : 'closed';
  const line = `${now.toLocaleDateString('sv-SE')} ${now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}  ${String(r.total).padStart(4)} MB  ${state.padEnd(13)} | ${own.map((x) => `${x.name} ${x.mb}`).join(' · ')} | ${pages.join(' · ') || 'no pages'}\n`;
  const file = path.join(app.getPath('userData'), 'ram-log.txt');
  try {
    if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, path.join(app.getPath('userData'), 'ram-log-previous.txt'));
  } catch {}
  fs.appendFile(file, line, () => {});
}
function updateRam() {
  const r = memoryUsage();
  if (Date.now() - ramLogAt >= 60e3) { ramLogAt = Date.now(); logRam(r); freeGpu(); }
  ramText = fmtMB(r.total);
  if (!shown('ramParts')) for (const p of r.parts) delete p.inner;
  tray?.setToolTip(`Horus (${cfg.hotkeys.toggle}) · RAM ${ramText}`);
  const msg = { text: ramText, parts: r.parts.map((p) => ({ ...p, text: fmtMB(p.mb), inner: p.inner?.map((x) => ({ ...x, text: fmtMB(x.mb) })) })) };
  if (open && bar && !bar.isDestroyed()) bar.webContents.send('ui:ram', msg);
  if (!tasks?.isVisible()) return;
  // The app button's app isn't part of Horus, so it's listed but not in the total.
  cfg.slots.forEach((a, i) => {
    const s = appslot.usage(a);
    if (s.pids.length) msg.parts.push({ id: `slot:${i}`, name: a.name, mb: s.mb, text: fmtMB(s.mb), color: slot.icons[i]?.color, kill: true, confirm: true });
  });
  tasks.webContents.send('ui:ram', msg);
}

// Settings, the memory menu and the mixer are made when opened and thrown away a while after
// closing (each window is its own ~25 MB process).
const POPUPS = { keys: { file: 'keys.html', size: KEYS }, tasks: { file: 'tasks.html', size: { width: 300, height: 330 } }, mixer: { file: 'mixer.html', size: { width: 300, height: 330 } } };
const POPUP_KEEP_MS = 30 * 1000;
const making = {};
function popup(name) {
  const get = () => ({ keys, tasks, mixer })[name];
  if (get()) return Promise.resolve(get());
  making[name] ||= (async () => {
    const { file, size } = POPUPS[name];
    const win = overlayWindow({ ...size });
    lock(win);
    win.setAlwaysOnTop(true, 'screen-saver'); // same layer as the rest, or it opens behind the dimmed background
    if (playing) { win.setFocusable(false); win.setSkipTaskbar(true); }
    let drop = null;
    win.on('hide', () => { clearTimeout(drop); drop = setTimeout(() => { if (!win.isDestroyed() && !win.isVisible()) win.destroy(); }, POPUP_KEEP_MS); });
    win.on('show', () => clearTimeout(drop));
    win.on('closed', () => {
      clearTimeout(drop);
      if (name === 'keys') { keys = null; if (recording) { recording = false; applyKeys(); } }
      else if (name === 'tasks') tasks = null;
      else mixer = null;
    });
    if (name === 'keys') keys = win; else if (name === 'tasks') tasks = win; else mixer = win;
    await win.loadFile(path.join(__dirname, file));
    delete making[name];
    return win;
  })();
  return making[name];
}

// Small windows above a button on the bar. x: the button's center, in the bar's own (zoomed) pixels.
function showPopup(win, x) {
  const b = bar.getBounds();
  const [w, h] = win.getSize();
  const cx = Number.isFinite(x) ? b.x + x * bar.webContents.getZoomFactor() : b.x + b.width - 200;
  win.setBounds({ x: Math.round(Math.min(b.x + b.width - w, Math.max(b.x, cx - w / 2))), y: b.y - h - 10, width: w, height: h });
  win.showInactive();
  win.moveTop();
}
// Grow / shrink a popup to its content, keeping its bottom edge above the bar.
function fitPopup(win, height, max, min = 160) {
  const h = Math.round(Math.min(max, Math.max(min, Number(height) || 0)));
  const b = win.getBounds();
  if (h !== b.height) win.setBounds({ x: b.x, y: b.y + b.height - h, width: b.width, height: h });
}

// ---------- volume mixer ----------
// Windows' audio is read only while the mixer is open.
let mixerTimer = null;
const appIcons = new Map(); // exe path -> data URL ('' while loading or if it has none)
function appIcon(file) {
  if (file && !appIcons.has(file)) {
    appIcons.set(file, '');
    app.getFileIcon(file, { size: 'normal' }).then((i) => { if (!i.isEmpty()) { appIcons.set(file, i.toDataURL()); sendMixer(); } }).catch(() => {});
  }
  return appIcons.get(file) || '';
}
let mixerError = '';
function mixerFailed(e) {
  if (e.message !== mixerError) log('Volume mixer:', e.message); // the same error repeats every second
  mixerError = e.message;
}
function sendMixer() {
  if (!mixer?.isVisible()) return;
  let m = null;
  try {
    m = audio.list();
    if (m) m.apps = m.apps.map(({ file, ...a }) => ({ ...a, icon: appIcon(file) }));
  } catch (e) { mixerFailed(e); }
  mixer.webContents.send('ui:mixer', m);
}
function setMixer(v) {
  if (typeof v?.key !== 'string') return;
  const change = {};
  if (Number.isFinite(v.volume)) {
    change.volume = Math.min(1, Math.max(0, v.volume));
    if (change.volume > 0) change.muted = false;
  } else if (typeof v.muted === 'boolean') change.muted = v.muted;
  else return;
  try { audio.set(v.key, change); } catch (e) { mixerFailed(e); }
}
function hideMixer() {
  clearInterval(mixerTimer);
  if (!mixer?.isVisible()) return;
  mixer.hide();
  sendState();
}
async function toggleMixer(x) {
  if (mixer?.isVisible() || !open) return hideMixer();
  tasks?.hide();
  if (keys?.isVisible()) closeKeys();
  await popup('mixer');
  if (!open) return;
  showPopup(mixer, x);
  sendMixer();
  clearInterval(mixerTimer);
  mixerTimer = setInterval(sendMixer, 1000);
  sendState();
}

// Memory popup above the RAM chip on the bar.
async function toggleTasks(x) {
  if (tasks?.isVisible() || !open) return tasks?.hide();
  hideMixer();
  await popup('tasks');
  if (!open) return;
  showPopup(tasks, x);
  updateRam();
  sendIsland();
  if (shown('speedup')) scanApps();
}

// Windows Update + graphics drivers: 2 min after start, then every 6 h. Never while a
// fullscreen game is in front (Windows Update's search costs some CPU); then it waits.
async function checkSystem(force = false) {
  if (island.sysChecking) return;
  if (!force && foreground.fullscreenBusy()) { setTimeout(checkSystem, 20 * 60 * 1000); return; }
  island.sysChecking = true;
  sendIsland();
  try {
    island.system = await sysupdates.check();
    log(`System check: ${island.system.windows.updates.length} Windows updates, GPUs ${island.system.gpus.map((g) => `${g.name} ${g.version} ${g.state}`).join(', ')}`);
  } catch (e) { log('System check failed:', e.message); }
  island.sysChecking = false;
  sendIsland();
  sendState();
}

async function checkUpdates() {
  island.update = await updates.check();
  if (island.update.state === 'available') log(`Update available: ${island.update.latest}`);
  sendIsland();
  sendState();
}
async function closeSlotApp(i) {
  const a = cfg.slots[i];
  if (!a) return;
  const { name } = a;
  const { pids } = appslot.usage(a);
  if (slot.idx === i) hideSlot();
  const r = await procs.closeApp(pids);
  log(`Closed ${name}: ${pids.length - r.left}/${pids.length} processes`);
  if (r.left) tasks?.webContents.send('ui:toast', `${name} needs admin rights to close`);
  updateRam();
}
// ---------- timer ----------
// Island panel > Timer: hours / minutes / seconds set by the user. The island shows the countdown;
// at the end an alarm (not the WhatsApp chime) plays and a Windows notification appears, both
// also while the overlay is closed and the game is in front.
const TIMER_MAX = 24 * 3600 - 1;
const timer = { end: 0, total: 0, left: 0, t: null }; // left: remaining ms while paused
const fmtSecs = (s) => [Math.floor(s / 3600) && `${Math.floor(s / 3600)} h`, Math.floor((s % 3600) / 60) && `${Math.floor((s % 3600) / 60)} min`, s % 60 && `${s % 60} s`].filter(Boolean).join(' ');
// The island stays up while pinned, so it gets the timer then too.
function sendTimer() {
  island.timer = timer.total ? { end: timer.end, left: timer.left, total: timer.total, done: timer.done || 0 } : null;
  sendIsland();
  if (!open && pinned && dim?.isVisible()) dim.webContents.send('ui:island', island);
}
function runTimer(ms) {
  clearTimeout(timer.t);
  Object.assign(timer, { end: Date.now() + ms, left: 0, done: 0 });
  timer.t = setTimeout(timerDone, ms);
}
function timerAction(v) {
  const op = v?.op;
  if (op === 'start') {
    const secs = Math.round(Number(v.secs));
    if (!(secs > 0)) return;
    timer.total = Math.min(secs, TIMER_MAX);
    cfg.timerLast = timer.total;
    saveCfg();
    runTimer(timer.total * 1000);
    log(`Timer: ${fmtSecs(timer.total)}`);
  } else if (op === 'pause' && timer.end) {
    clearTimeout(timer.t);
    Object.assign(timer, { left: Math.max(0, timer.end - Date.now()), end: 0 });
  } else if (op === 'resume' && timer.left) {
    runTimer(timer.left);
  } else if (op === 'add' && (timer.end || timer.left)) {
    const ms = Math.round(Number(v.secs)) * 1000;
    if (!(ms > 0)) return;
    timer.total = Math.min(timer.total + ms / 1000, TIMER_MAX);
    if (timer.end) runTimer(timer.end - Date.now() + ms); else timer.left += ms;
  } else if (op === 'stop') {
    clearTimeout(timer.t);
    if (timer.end || timer.left) log('Timer stopped');
    Object.assign(timer, { end: 0, left: 0, total: 0, done: 0, t: null });
  } else return;
  sendTimer();
}
function timerDone() {
  Object.assign(timer, { end: 0, left: 0, done: Date.now() });
  log(`Timer done (${fmtSecs(timer.total)})`);
  bar?.webContents.send('ui:alarm');
  if (Notification.isSupported()) new Notification({ title: 'Horus timer', body: `${fmtSecs(timer.total)} is up.`, silent: true }).show();
  sendTimer();
  timer.t = setTimeout(() => timerAction({ op: 'stop' }), 2 * 60e3); // "Time's up" stays on the island for 2 minutes
}

// Settings > Updates > Update: download the installer, then quit; it installs silently and
// starts the new version in the tray. Without an installer on the release (or in a dev copy)
// the release page opens instead.
let updating = false;
async function installUpdate() {
  const u = island.update;
  if (updating || u?.state !== 'available') return;
  if (!u.setup || !app.isPackaged) { if (u.url?.startsWith('https://github.com/')) shell.openExternal(u.url); return; }
  updating = true;
  const progress = (p) => { island.update = { ...u, progress: p }; sendIsland(); };
  try {
    progress(0);
    log(`Downloading update ${u.latest}`);
    const file = await updates.download(u.setup, progress);
    log(`Installing update ${u.latest}`);
    island.update = { ...u, progress: 1, installing: true };
    sendIsland();
    if (!(await updates.install(file))) throw new Error('could not start the installer');
    quit();
  } catch (e) {
    updating = false;
    log('Update download failed:', e.message);
    island.update = { ...u, failed: true };
    sendIsland();
  }
}
// Memory menu > Horus: start fresh (back in the tray, the game keeps focus).
async function restartApp() {
  log(`Restarted from memory menu (${ramText})`);
  app.relaunch({ args: [...process.argv.slice(1).filter((a) => a !== '--autostart'), '--autostart'] });
  await quit();
}
function kill(id) {
  if (id === 'app') return restartApp();
  if (String(id).startsWith('slot:')) return closeSlotApp(Number(String(id).slice(5)));
  if (id === 'music') destroyMusic();
  else if (id === 'whatsapp') destroyChat();
  else if (id === 'tracker') destroyTracker();
  else if (PLATFORMS[id]) setEnabled(id, false);
  log(`Closed from memory menu: ${id}`);
  setTimeout(updateRam, 600);
}

function buildTray() {
  tray.setToolTip(`Horus (${cfg.hotkeys.toggle})${ramText ? ` · RAM ${ramText}` : ''}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Show / hide (${cfg.hotkeys.toggle})`, click: toggle },
    { label: 'Mouse settings', click: () => openMouse() },
    { label: 'Settings', click: () => { if (!open) showOverlay(); openKeys(); } },
    {
      label: 'Screen',
      submenu: [
        { label: 'Automatic (screen with the game)', type: 'radio', checked: !chosenDisplay(), click: () => setDisplay(null) },
        { type: 'separator' },
        ...screen.getAllDisplays().map((d, i) => ({ label: displayName(d, i), type: 'radio', checked: chosenDisplay()?.id === d.id, click: () => setDisplay(d) })),
      ],
    },
    { label: 'Reset panel positions', click: () => { cfg.singleBounds = null; for (const p of panels.values()) { p.win.setBounds(singleBounds()); fitView(p); } } },
    { label: 'Sign in to YouTube', click: () => youtubeLogin() },
    { label: 'Import YouTube cookies', click: () => youtubeLogin({ cookies: true }) },
    { label: 'Sign out of YouTube', click: youtubeLogout },
    { type: 'separator' },
    { label: 'More settings (overlay.json)', click: () => { saveCfg(); shell.openPath(cfgFile); } },
    { label: 'Restart', click: () => { app.relaunch(); quit(); } },
    { type: 'separator' },
    { label: `Quit${cfg.hotkeys.quit ? ` (${cfg.hotkeys.quit})` : ''}`, click: quit },
  ]));
}


let blocker = null;
// One copy of the ad lists, shared by the feeds (Settings toggle) and the tracker (always on).
const COSMETIC = '@ghostery/adblocker/inject-cosmetic-filters';
const MUTATION = '@ghostery/adblocker/is-mutation-observer-enabled';
let engine = null, engineLoad = null;
// Builds a fresh adblock.bin in a helper process. Resolves true if it worked.
function buildList(file) {
  return new Promise((resolve) => {
    const child = utilityProcess.fork(path.join(__dirname, 'adblock-build.js'), [file], { serviceName: 'Horus ad lists', stdio: 'pipe' });
    let error = '';
    child.stderr?.on('data', (d) => { error += d; });
    const timer = setTimeout(() => child.kill(), 60000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) log('Ad list download failed:', error.trim() || `exit ${code}`);
      resolve(code === 0);
    });
  });
}
function loadEngine() {
  if (engine) return Promise.resolve(engine);
  if (!engineLoad) {
    engineLoad = (async () => {
      const { ElectronBlocker } = require('@ghostery/adblocker-electron');
      const cache = path.join(app.getPath('userData'), 'adblock.bin');
      let age = Infinity;
      try { age = Date.now() - fs.statSync(cache).mtimeMs; } catch {}
      // Lists older than 2 days are renewed; if that fails the old ones are used.
      if (age > 2 * 864e5 && !(await buildList(cache)) && age === Infinity) throw new Error('no ad list');
      try {
        engine = ElectronBlocker.deserialize(await fs.promises.readFile(cache));
      } catch {
        // Unreadable (e.g. made by an older version of the blocker): build it again once.
        if (!(await buildList(cache))) throw new Error('no ad list');
        engine = ElectronBlocker.deserialize(await fs.promises.readFile(cache));
      }
      return engine;
    })().catch((e) => { engineLoad = null; throw e; });
  }
  return engineLoad;
}
// The blocker is off on sign-in pages: sites like X refuse sign-in with "something went wrong"
// when a tracking script is blocked.
const LOGIN_PAGE = /^https:\/\/((www\.)?x\.com\/(i\/flow\/|login|i\/jf\/|account\/)|(www\.)?twitter\.com\/(i\/flow\/|login)|www\.instagram\.com\/(accounts|challenge)\/|www\.tiktok\.com\/login|accounts\.google\.com\/|(www\.)?facebook\.com\/|appleid\.apple\.com\/)/;
const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
// overlay.json > adblockOff: feeds the blocker leaves alone (Settings > General). X by default:
// its pages and sign-in break when its scripts are blocked.
function feedLeft(url) {
  const h = hostOf(url);
  const off = (cfg.adblockOff || []).filter((id) => PLATFORMS[id]).map((id) => new URL(PLATFORMS[id].url).hostname.replace(/^www\./, ''));
  return LOGIN_PAGE.test(url) || off.some((d) => h === d || h.endsWith('.' + d));
}
// The blocker registers its own cosmetic-filter handler per session; ours decides per page.
function cosmeticHandler() {
  ipcMain.removeHandler(COSMETIC);
  ipcMain.removeHandler(MUTATION);
  ipcMain.handle(MUTATION, () => !!engine?.config.enableMutationObserver);
  ipcMain.handle(COSMETIC, (e, url, msg) => {
    if (!engine) return undefined;
    let page = '';
    try { page = e.sender.getURL(); } catch {}
    if (e.sender.session === ses && (!blocker || feedLeft(url || '') || feedLeft(page))) return undefined;
    return engine.onInjectCosmeticFilters(e, url, msg);
  });
}
function enableIn(s) {
  // enableBlockingInSession registers both handlers itself and throws if they already exist
  ipcMain.removeHandler(COSMETIC);
  ipcMain.removeHandler(MUTATION);
  engine.enableBlockingInSession(s);
  cosmeticHandler();
}

function disableAdblock() {
  if (!blocker) return;
  try { blocker.disableBlockingInSession(ses); } catch {}
  ses.webRequest.onBeforeRequest(null);
  blocker = null;
  cosmeticHandler();
}
async function setupAdblock() {
  if (!cfg.adblock || blocker) return null;
  try {
    blocker = await loadEngine();
    enableIn(ses);
    const pageOf = (d) => { try { return d.webContents?.getURL() || ''; } catch { return ''; } };
    ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => {
      if (!blocker || feedLeft(pageOf(d)) || (d.resourceType === 'mainFrame' && feedLeft(d.url))) return cb({});
      blocker.onBeforeRequest(d, cb);
    });
    return true;
  } catch (e) {
    blocker = null;
    console.error('Ad list failed to load:', e.message);
    return false;
  }
}
// Stats sites are full of ads and have no sign-in pages to break: always blocked there.
async function adblockTracker(ts) {
  if (ts.__blocked) return;
  try {
    await loadEngine();
    if (ts.__blocked) return;
    ts.__blocked = true;
    enableIn(ts);
  } catch (e) { log('Tracker ad lists failed to load:', e.message); }
}

app.whenReady().then(async () => {
  ses = session.fromPartition('persist:feeds');
  noDevices(ses);
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  // So the cause of X's "something went wrong" can be seen, X's error responses are logged
  // (path and status only; never query strings, cookies or content).
  ses.webRequest.onCompleted({ urls: ['https://x.com/*', 'https://api.x.com/*', 'https://twitter.com/*', 'https://api.twitter.com/*'] }, (d) => {
    if (d.statusCode >= 400) { try { const u = new URL(d.url); log(`X ${d.statusCode} ${d.method} ${u.host}${u.pathname}`); } catch {} }
  });
  ses.webRequest.onErrorOccurred({ urls: ['https://x.com/*', 'https://api.x.com/*', 'https://abs.twimg.com/*'] }, (d) => {
    if (d.error !== 'net::ERR_ABORTED') { try { const u = new URL(d.url); log(`X error ${d.error} ${u.host}${u.pathname}`); } catch {} }
  });

  dim = overlayWindow({ focusable: false });
  dim.setIgnoreMouseEvents(true);
  dim.loadFile(path.join(__dirname, 'vignette.html'));
  loadSlotIcons();
  bar = overlayWindow({ ...BAR });
  lock(bar);
  await bar.loadFile(path.join(__dirname, 'bar.html'));

  drop = overlayWindow({ width: 300, height: 36 });
  lock(drop);
  await drop.loadFile(path.join(__dirname, 'island.html'));

  const ads = await setupAdblock(); // must be ready before the pages load
  // Pages load when the overlay opens, only the ones needed (refresh > trim).

  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'tray.png')));
  buildTray();
  tray.on('click', toggle);
  updateRam();
  setInterval(updateRam, 3000);
  startNetMonitor();
  checkUpdates();
  setInterval(checkUpdates, 12 * 3600 * 1000);
  setTimeout(checkSystem, 2 * 60 * 1000);
  setInterval(pollLol, 5000);
  setInterval(checkSystem, 6 * 3600 * 1000);
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, () => { monitorNames.clear(); buildTray(); sendState(); });

  saveCfg();
  if (cfg.chatOn) createChat();
  // Started with Windows, or by the installer after an update: stay quietly in the tray until the hotkey.
  const updated = process.argv.includes('--updated');
  const quiet = updated || process.argv.includes('--autostart');
  if (updated) {
    log(`Updated to ${app.getVersion()}`);
    setTimeout(() => updates.cleanup(), 30000);
    try { new Notification({ title: 'Horus updated', body: `Version ${app.getVersion()} is ready. ${cfg.hotkeys.toggle} opens it.`, silent: true }).show(); } catch {}
  }
  // On first run, let the user choose whether to sign in to YouTube.
  if (!quiet && enabled().includes('youtube') && cfg.youtubeAsk && !(await youtube.isLoggedIn(ses))) await youtubeLogin({ allowNever: true });
  if (!quiet && !open) showOverlay();
  if (ads === false) toast('Ad list failed to download, will retry on restart');
  if (!app.isPackaged && process.env.FEED_TEST_SCRIPT) require(process.env.FEED_TEST_SCRIPT)({ panels, cfg, step, toggle, setEnabled, setPlaying, share, ask, stats, youtubeLogin, ses, getSignIn: () => signInWin, bar, dim, get keys() { return keys; }, openKeys, showChat, chat, get: () => ({ current, open, playing }) });
});

app.on('second-instance', () => { if (bar && !open) showOverlay(); });
app.on('before-quit', () => { quitting = true; hideSlot(); });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => {});
