const $ = (id) => document.getElementById(id);
const NAMES = { toggle: 'Show / hide', pin: 'Pin video', quit: 'Quit app', muteGame: 'Mute the game' };
const HELP = '';
const SPECIAL = {
  Space: 'Space', Tab: 'Tab', Enter: 'Enter', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv',
};
let hotkeys = {};
let recording = null;

const say = (text, bad) => { $('msg').textContent = text; $('msg').className = bad ? 'bad' : ''; };

function render() {
  $('rows').replaceChildren(...Object.entries(NAMES).map(([name, label]) => {
    const row = document.createElement('div');
    row.className = 'row';
    const b = document.createElement('button');
    b.textContent = recording === name ? 'Press keys' : hotkeys[name] || 'None';
    b.className = recording === name ? 'rec' : '';
    b.setAttribute('aria-label', `${label}: ${b.textContent}`);
    b.onclick = () => start(name);
    row.append(label, b);
    return row;
  }));
}

async function start(name) {
  if (recording === name) return stop();
  recording = name;
  render();
  say(name === 'toggle' ? 'Esc: cancel' : 'Esc: cancel, Backspace: remove');
  await overlay.record(true);
}

function stop(text = HELP, bad = false) {
  recording = null;
  overlay.record(false);
  render();
  say(text, bad);
}

// keyCode gives the layout-independent Windows key code (works on any keyboard layout).
function keyName(e) {
  const c = e.keyCode;
  if (/^Numpad\d$/.test(e.code) && c >= 96 && c <= 105) return `num${c - 96}`;
  if ((c >= 65 && c <= 90) || (c >= 48 && c <= 57)) return String.fromCharCode(c);
  if (c >= 112 && c <= 135) return `F${c - 111}`;
  return SPECIAL[e.code] || null;
}

addEventListener('keydown', async (e) => {
  if (!recording) { if (e.key === 'Escape' && $('picker').hidden) overlay.send('closeKeys'); return; }
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat || ['Control', 'Alt', 'AltGraph', 'Shift', 'Meta'].includes(e.key)) return;
  const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
  if (e.key === 'Escape' && plain) return stop();
  let combo = '';
  if (!(e.key === 'Backspace' && plain)) {
    const k = keyName(e);
    if (!k) return say('That key isn\'t supported, try another.', true);
    // Keys used for typing can't be assigned alone, or typing would break everywhere.
    if (/^([A-Z0-9]|Space)$/.test(k) && plain) return say('Use letters and numbers together with Ctrl or Alt.', true);
    if (/^(Tab|Enter|Up|Down|Left|Right|Delete)$/.test(k) && plain && !e.shiftKey) return say('Use this key together with Ctrl, Alt or Shift.', true);
    combo = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super', k].filter(Boolean).join('+');
  }
  const name = recording;
  recording = null;
  const error = await overlay.setKey(name, combo);
  render();
  if (error) say(error.used ? `${combo} is already used for "${NAMES[error.used]}".` : error, true);
  else if (e.altKey && !e.ctrlKey) say(`${NAMES[name]}: ${combo}. Note: Alt shortcuts can freeze some games, Ctrl+Shift is safer.`, true);
  else say(combo ? `${NAMES[name]}: ${combo}` : `${NAMES[name]}: removed.`);
}, true);

addEventListener('blur', () => { if (recording) stop(); });
$('close').onclick = () => overlay.send('closeKeys');
$('autostart').onclick = () => overlay.send('autostart');
overlay.onState((s) => $('autostart').classList.toggle('on', !!s.autostart));
$('island').onclick = () => overlay.send('island');
$('trackerOn').onclick = () => overlay.send('trackerOn', !$('trackerOn').classList.contains('on'));
overlay.onState((s) => $('trackerOn').classList.toggle('on', s.tracker?.on !== false));
const setLoc = () => { const v = $('locInput').value.trim(); if (v) { overlay.send('locSearch', v); $('locInput').value = ''; } };
$('locSet').onclick = setLoc;
$('locInput').onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') setLoc(); };
$('locDetect').onclick = () => overlay.send('locDetect');
overlay.onState((s) => { $('island').classList.toggle('on', !!s.island); $('locName').textContent = s.location || ''; });
overlay.onToast((t) => say(t));
$('adblock').onclick = () => overlay.send('adblock');
overlay.onState((s) => $('adblock').classList.toggle('on', !!s.adblock));
// Which feeds the ad blocker works on (shown while it is on). X is off by default: it breaks sign-in.
let adKey = '';
overlay.onState((s) => {
  $('adFeeds').hidden = !s.adblock;
  const key = JSON.stringify([s.platforms?.map((p) => [p.id, p.label]), s.adblockOff]);
  if (!s.platforms || key === adKey) return;
  adKey = key;
  $('adFeeds').replaceChildren(...s.platforms.map((p) => {
    const b = document.createElement('button');
    b.className = 'toggle' + (s.adblockOff?.includes(p.id) ? '' : ' on');
    b.title = p.id === 'x' ? 'X often won\'t sign in or load with the ad blocker' : '';
    const t = document.createElement('span');
    t.textContent = p.label;
    b.append(t, document.createElement('i'));
    b.onclick = () => overlay.send('adblockFeed', p.id);
    return b;
  }));
});
$('chatMedia').onclick = () => overlay.send('chatMedia');
overlay.onState((s) => $('chatMedia').classList.toggle('on', !!s.chat?.media));
$('musicDuck').onclick = () => overlay.send('musicDuck');
overlay.onState((s) => $('musicDuck').classList.toggle('on', !!s.music?.duck));
$('chatSound').onclick = () => overlay.send('chatSound');
overlay.onState((s) => $('chatSound').classList.toggle('on', !!s.chat?.sound));
overlay.onState((s) => { $('lite').classList.toggle('on', !!s.lite); $('updDot').hidden = !s.updates; $('updSeen').classList.toggle('on', !!s.updatesSeen); });
$('updSeen').onclick = () => overlay.send('updatesSeen', !$('updSeen').classList.contains('on'));
$('lite').onclick = () => overlay.send('lite');
$('mouse').onclick = () => overlay.send('mouse');
$('reset').onclick = async () => { recording = null; await overlay.resetKeys(); say('Hotkeys reset to default.'); };
// Tabs. The last one used stays open until the app restarts.
function openTab(name) {
  if (recording) stop();
  for (const b of document.querySelectorAll('nav button')) {
    b.classList.toggle('now', b.dataset.tab === name);
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(b.dataset.tab === name));
  }
  for (const p of document.querySelectorAll('section')) p.hidden = p.id !== name;
  say('');
}
for (const b of document.querySelectorAll('nav button')) b.onclick = () => openTab(b.dataset.tab);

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
});
$('sysCheck').onclick = () => overlay.send('sysCheck');
overlay.onIsland(({ update: u }) => {
  if (!u) return;
  $('vNum').textContent = `v${u.version}`;
  $('vState').className = `st${u.state === 'latest' ? '' : ' warn'}`;
  const busy = Number.isFinite(u.progress);
  $('vState').textContent = u.installing ? 'Installing, Horus restarts…'
    : busy ? `Downloading ${Math.round(u.progress * 100)}%`
    : u.failed ? 'Download failed'
    : { off: '', latest: 'Up to date', available: `v${u.latest} available`, error: 'Check failed' }[u.state] || '';
  $('vGet').hidden = u.state !== 'available' || busy;
  $('vGet').textContent = u.failed ? 'Try again' : u.setup ? 'Update' : 'Get';
  $('vGet').title = u.setup ? 'Downloads and installs it; Horus restarts in the tray' : 'Opens the release page';
});
$('vGet').onclick = () => overlay.send('openUpdate');

// Screen > Bar and island color. The swatch shows the color itself (ui.css [data-theme]).
const THEMES = [['glass', 'Glass'], ['black', 'Black'], ['graphite', 'Graphite'], ['midnight', 'Midnight'], ['aurora', 'Aurora'], ['ember', 'Ember'], ['clear', 'Clear']];
$('themes').replaceChildren(...THEMES.map(([id, name]) => {
  const b = document.createElement('button');
  b.className = 'swatch';
  b.dataset.theme = id;
  b.setAttribute('aria-label', `${name} color`);
  const bar = document.createElement('i');
  b.append(bar, name);
  b.onclick = () => overlay.send('theme', id);
  return b;
}));
overlay.onState(({ theme }) => { for (const b of $('themes').children) b.classList.toggle('now', b.dataset.theme === (theme || 'glass')); });

// Menus: which parts the island panel and the memory menu show.
const MENU_PARTS = [
  ['Island panel (click the island)'],
  ['perf', 'Performance', 'CPU, GPU, temperature and RAM use'],
  ['net', 'Connection', 'Ping to your router and the internet, drops'],
  ['speed', 'Speed test', 'Download and upload speed'],
  ['timer', 'Timer', 'Countdown with an alarm'],
  ['Memory menu (RAM on the bar)'],
  ['ramParts', 'Horus details', "What Horus's own memory goes to"],
  ['speedup', 'Speed up', 'Programs worth closing while you play'],
];
$('menuRows').replaceChildren(...MENU_PARTS.map(([key, name, hint]) => {
  if (!name) { const g = document.createElement('div'); g.className = 'group'; g.textContent = key; return g; }
  const b = document.createElement('button');
  b.className = 'toggle tall';
  b.dataset.show = key;
  const t = document.createElement('span');
  t.textContent = name;
  const small = document.createElement('small');
  small.textContent = hint;
  t.append(small);
  b.append(t, document.createElement('i'));
  b.onclick = () => overlay.send('show', key);
  return b;
}));
overlay.onState(({ show }) => { for (const b of document.querySelectorAll('[data-show]')) b.classList.toggle('on', show?.[b.dataset.show] !== false); });

// Which feeds the mouse wheel switches between.
let wheelKey = '';
overlay.onState(({ platforms }) => {
  const key = JSON.stringify(platforms?.map((p) => [p.id, p.label, p.wheel]));
  if (!platforms || key === wheelKey) return;
  wheelKey = key;
  const g = document.createElement('div');
  g.className = 'group';
  g.textContent = 'Mouse wheel switches between';
  $('wheelRows').replaceChildren(g, ...platforms.map((p) => {
    const b = document.createElement('button');
    b.className = 'toggle' + (p.wheel ? ' on' : '');
    const t = document.createElement('span');
    t.textContent = p.label;
    b.append(t, document.createElement('i'));
    b.onclick = () => overlay.send('wheel', p.id);
    return b;
  }), Object.assign(document.createElement('p'), { className: 'hint', textContent: 'Feeds left out scroll inside themselves; open them from the bar.' }));
});

// App buttons on the bar: up to 3 apps from the Start menu.
const SLOTS_MAX = 3;
let slots = [], pickAt = 0;
overlay.onState((s) => {
  slots = s.slots || [];
  $('slotList').replaceChildren(...slots.map((a, i) => {
    const row = document.createElement('div');
    row.className = 'slotRow';
    const img = document.createElement('img');
    img.alt = '';
    if (a.icon) img.src = a.icon; else img.hidden = true;
    const text = document.createElement('span');
    const b = document.createElement('b');
    b.textContent = a.name;
    const small = document.createElement('small');
    small.textContent = 'On the bar, opens over the overlay';
    text.append(b, small);
    const change = document.createElement('button');
    change.textContent = 'Change';
    change.onclick = () => openPicker(i);
    const remove = document.createElement('button');
    remove.title = 'Remove from the bar';
    remove.setAttribute('aria-label', remove.title);
    remove.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    remove.onclick = () => overlay.send('slotSet', { i, id: null });
    row.append(img, text, change, remove);
    return row;
  }));
  $('slotAdd').hidden = slots.length >= SLOTS_MAX;
  $('slotAdd').textContent = slots.length ? `Add app (${slots.length}/${SLOTS_MAX})` : 'Add app to the bar';
});
$('slotAdd').onclick = () => openPicker(slots.length);
let apps = null;
function renderApps() {
  const q = $('pickSearch').value.trim().toLocaleLowerCase();
  const note = (text) => { const p = document.createElement('p'); p.textContent = text; return p; };
  if (!apps) return $('pickList').replaceChildren(note('Loading apps…'));
  const taken = new Set(slots.filter((_, i) => i !== pickAt).map((a) => a.id)); // already on the bar
  const found = apps.filter((a) => !taken.has(a.id) && a.name.toLocaleLowerCase().includes(q));
  $('pickList').replaceChildren(...(found.length ? found.map((a) => {
    const b = document.createElement('button');
    b.textContent = b.title = a.name;
    b.onclick = () => { overlay.send('slotSet', { i: pickAt, id: a.id }); closePicker(); say(`${a.name} is on the bar.`); };
    return b;
  }) : [note('No app found.')]));
}
const closePicker = () => { $('picker').hidden = true; };
async function openPicker(i) {
  pickAt = i;
  apps = null;
  $('pickSearch').value = '';
  $('picker').hidden = false;
  renderApps();
  $('pickSearch').focus();
  apps = await overlay.listApps();
  if (!apps) { closePicker(); return say('Could not read the app list.', true); }
  renderApps();
}
$('pickClose').onclick = closePicker;
$('pickSearch').oninput = renderApps;
$('picker').onkeydown = (e) => {
  if (e.key === 'Escape') { e.stopPropagation(); closePicker(); }
  if (e.key === 'Enter' && e.target === $('pickSearch')) $('pickList').querySelector('button')?.click();
};

// Screen choice: "both screens" (opens on the screen you're on) or lock to one monitor.
function renderScreens(list, locked) {
  const opt = (id, title, now) => {
    const b = document.createElement('button');
    b.className = 'opt' + (now ? ' now' : '');
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(now));
    const dot = document.createElement('span');
    dot.className = 'radio';
    const text = document.createElement('span');
    text.textContent = title;
    b.append(dot, text);
    b.onclick = () => overlay.send('display', id);
    return b;
  };
  $('screens').replaceChildren(
    opt(null, (list || []).length > 2 ? 'All screens' : (list || []).length === 2 ? 'Both screens' : 'Automatic', !locked),
    ...(list || []).map((d) => opt(d.id, d.name, d.chosen)),
  );
}

overlay.onState((s) => { hotkeys = s.hotkeys; render(); renderScreens(s.displays, s.displayLocked); });
openTab('general');
overlay.send('ready');
