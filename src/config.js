// Written to the user folder as overlay.json on first run, then read from there.
const fs = require('node:fs');
const path = require('node:path');

// No Alt shortcuts: when we swallow the X, the game receives a lone Alt, Windows treats it
// as "open the window menu" and the game freezes in that invisible menu. Ctrl+Shift doesn't.
const DEFAULTS = {
  keysVersion: 3,
  hotkeys: {
    toggle: 'Ctrl+Shift+X', // show / hide
    pin: 'Ctrl+Shift+P',    // pin / unpin the video over the game (only while the overlay is open)
    quit: 'Ctrl+Shift+End', // quit the app (Ctrl+Shift+Q is taken by Lightshot)
    muteGame: '',           // mute / unmute the game in front (works in game too); set in Settings
  },
  order: ['youtube', 'tiktok', 'instagram', 'x'],
  disabled: [],
  muteMem: { x: false, igStories: false }, // the site's mute button was last used to mute (X, Instagram stories): new videos start muted
  wheelSkip: ['x'],        // feeds the mouse wheel doesn't switch to (Settings > Menus); their wheel scrolls inside
  xScroll: 'snap',         // X wheel: snap = one post per notch, free = fine scrolling
  muted: false,
  youtubeAsk: true,        // on start, offer cookie import if not signed in to YouTube
  volume: 0.7,             // 0 - 1, for all feeds
  musicVolume: 0.6,        // YouTube Music's own volume
  musicBounds: null,
  vignette: 0.7,           // 0 = off, 1 = darkest
  opacity: 0.95,
  pinOpacity: 0.85,
  lite: false,
  island: true,            // clock / weather / connection at the top of the screen
  location: null,          // weather location { name, lat, lon }; null = Istanbul             // Lite mode: only the watched feed stays loaded, faster unloads        // panel opacity while pinned over the game           // overall panel opacity
  unloadAfterMinutes: 10,  // unload pages after the overlay is hidden this many minutes (0 = never)
  adblock: false,           // network ad blocker (it broke X sign-in and Shorts); our own ad skipping is separate
  adblockOff: ['x'],       // feeds the ad blocker leaves alone (Settings > General); X sign-in and pages break with it
  // Ad labels as the sites show them, so this needs every site language in use (here English and Turkish).
  adWords: ['Sponsored', 'Sponsorlu', 'Reklam', 'Ad', 'Promoted', 'Promotional content', 'Tanıtım içeriği'],
  display: null,
  chatOn: false,           // WhatsApp was open: load it again on start so messages arrive
  chatBounds: null,
  chatSound: true,
  musicDuck: false,   // pause music while a video has sound (off: both play, user sets the two volumes)
  chatMedia: false,        // allow WhatsApp to use the microphone / camera         // quiet sound on new WhatsApp messages           // null: whichever screen you're on; { id, key }: locked to one screen
  singleBounds: null,
  slots: [],                 // apps on the bar (up to 3), picked in Settings: { name, id (Start menu id), exe }
  theme: 'glass',          // bar and island color: glass, black, graphite, midnight, aurora, ember, clear
  show: {},                // Settings > Menus: sections turned off are false (perf, net, speed, timer, ramParts, speedup)
  timerLast: 15 * 60,       // the timer's last duration in seconds (shown when it opens)
  updatesQuiet: false,     // Settings > Updates: no dot or island badge for updates (stays until turned off)
  tracker: true,           // Tracker button on the bar and LoL match detection
};

function load(file) {
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      try { fs.copyFileSync(file, file + '.broken'); } catch {}
      console.error('Could not read overlay.json, using defaults:', err.message);
    }
  }
  // An older version kept two toggle keys (Shift+Tab and toggleAnywhere).
  if (user.hotkeys?.toggleAnywhere) {
    user.hotkeys.toggle = user.hotkeys.toggleAnywhere;
    delete user.hotkeys.toggleAnywhere;
  }
  // Old Alt defaults are migrated; keys the user picked themselves are kept.
  if ((user.keysVersion || 1) < 3 && user.hotkeys) {
    const OLD = { toggle: ['Alt+X'], copy: ['Alt+C'], quit: ['Alt+Q', 'Ctrl+Shift+Q'] };
    for (const [name, keys] of Object.entries(OLD)) if (keys.includes(user.hotkeys[name])) user.hotkeys[name] = DEFAULTS.hotkeys[name];
    user.keysVersion = 3;
  }
  // Removed settings (view modes, split layout positions).
  delete user.mode;
  delete user.panelBounds;
  // One app on the bar became up to three.
  if (user.slot && !Array.isArray(user.slots)) user.slots = [user.slot];
  delete user.slot;
  // "Mark as read" was forgotten whenever the update list changed; it is now a setting that stays.
  if (user.updatesSeen) user.updatesQuiet = true;
  delete user.updatesSeen;
  if (user.xMuted !== undefined) user.muteMem = { ...DEFAULTS.muteMem, ...user.muteMem, x: !!user.xMuted };
  delete user.xMuted;
  // The network ad blocker was retired; turn it off once if an old config still has it on.
  if (!user.adblockRemoved) { user.adblock = false; user.adblockRemoved = true; }
  // The blocker can now be picked per feed: the old default (all but YouTube) becomes all but X.
  if (!user.adblockPerFeed) { if (JSON.stringify(user.adblockOff) === '["youtube"]') user.adblockOff = ['x']; user.adblockPerFeed = true; }
  // If a newly added key's default clashes with a key the user assigned, leave it empty.
  const hotkeys = { ...DEFAULTS.hotkeys };
  const mine = { ...user.hotkeys };
  const taken = new Set(Object.values(mine).filter(Boolean));
  for (const name of Object.keys(hotkeys)) {
    if (Object.hasOwn(mine, name)) hotkeys[name] = mine[name];
    else if (taken.has(hotkeys[name])) hotkeys[name] = '';
  }
  return { ...DEFAULTS, ...user, hotkeys };
}

function save(file, cfg) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
}

module.exports = { load, save, DEFAULT_HOTKEYS: DEFAULTS.hotkeys };
