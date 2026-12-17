// YouTube session: Google doesn't allow signing in from an embedded browser. The user signs
// in in their own browser and exports cookies to a file, which is read here.
// Cookie values are never written or sent anywhere; the file is deleted after import.
const fs = require('node:fs');
const { dialog } = require('electron');

const DOMAIN = /(^|\.)(youtube\.com|google\.com)$/;
const AUTH = ['SAPISID', '__Secure-3PAPISID', 'LOGIN_INFO'];
const MONTH = 30 * 864e5;

const HELP = [
  'Google doesn\'t allow signing in from inside this app. Instead, bring over a session from your browser:',
  '',
  '1. Open a private/incognito window in Chrome or Edge and sign in to YouTube.',
  '2. Install the "Get cookies.txt LOCALLY" extension (allow it in incognito).',
  '3. On the youtube.com tab, click the extension and press "Export".',
  '4. Close the private window without signing out.',
  '5. Click "Choose file" here.',
  '',
  'That file is the key to your account: don\'t share it. The app deletes it after importing.',
  'You can watch Shorts without signing in.',
].join('\n');

// Netscape cookies.txt (most extensions) or JSON (Cookie-Editor etc.).
function parse(text) {
  const t = text.trim();
  if (t.startsWith('[') || t.startsWith('{')) {
    const data = JSON.parse(t);
    const list = Array.isArray(data) ? data : data.cookies || [];
    return list.map((c) => ({
      domain: String(c.domain || ''), hostOnly: !!c.hostOnly || !String(c.domain || '').startsWith('.'),
      path: c.path || '/', secure: !!c.secure, httpOnly: !!c.httpOnly,
      expires: Number(c.expirationDate || c.expires || 0), name: String(c.name || ''), value: String(c.value ?? ''),
      sameSite: c.sameSite,
    }));
  }
  const out = [];
  for (let line of t.split(/\r?\n/)) {
    let httpOnly = false;
    if (line.startsWith('#HttpOnly_')) { httpOnly = true; line = line.slice(10); } else if (line.startsWith('#') || !line.trim()) continue;
    const f = line.split('\t');
    if (f.length < 7) continue;
    out.push({
      domain: f[0], hostOnly: f[1] !== 'TRUE', path: f[2] || '/', secure: f[3] === 'TRUE', httpOnly,
      expires: Number(f[4]) || 0, name: f[5], value: f.slice(6).join('\t'),
    });
  }
  return out;
}

const SAME_SITE = { no_restriction: 'no_restriction', none: 'no_restriction', lax: 'lax', strict: 'strict', unspecified: 'unspecified' };

async function importFile(ses, file) {
  const cookies = parse(fs.readFileSync(file, 'utf8')).filter((c) => c.name && DOMAIN.test(c.domain.replace(/^\./, '')));
  let ok = 0;
  for (const c of cookies) {
    const host = c.domain.replace(/^\./, '');
    const hostPrefix = c.name.startsWith('__Host-');
    const details = {
      url: `https://${host}${c.path.startsWith('/') ? c.path : '/'}`,
      name: c.name, value: c.value, path: hostPrefix ? '/' : c.path,
      secure: c.secure || hostPrefix || c.name.startsWith('__Secure-'), httpOnly: c.httpOnly,
      // Keep session cookies across restarts; store them for a month.
      expirationDate: c.expires > Date.now() / 1000 ? c.expires : (Date.now() + MONTH) / 1000,
    };
    details.sameSite = SAME_SITE[String(c.sameSite || '').toLowerCase()] || (details.secure ? 'no_restriction' : 'lax');
    if (details.sameSite === 'no_restriction' && !details.secure) details.sameSite = 'lax';
    if (!c.hostOnly && !hostPrefix) details.domain = '.' + host;
    try { await ses.cookies.set(details); ok++; } catch {}
  }
  await ses.cookies.flushStore();
  return ok;
}

async function isLoggedIn(ses) {
  const list = await ses.cookies.get({ url: 'https://www.youtube.com' });
  return list.some((c) => AUTH.includes(c.name));
}

async function logout(ses) {
  for (const c of await ses.cookies.get({})) {
    const host = c.domain.replace(/^\./, '');
    if (DOMAIN.test(host)) await ses.cookies.remove(`https://${host}${c.path || '/'}`, c.name).catch(() => {});
  }
  await ses.cookies.flushStore();
}

// Result: 'imported' | 'later' | 'never' | 'failed'
async function ask(ses, { allowNever = false } = {}) {
  const buttons = ['Choose file', 'Not now', ...(allowNever ? ['Don\'t ask again'] : [])];
  const { response } = await dialog.showMessageBox({ type: 'question', title: 'YouTube sign-in', message: 'Sign in to YouTube?', detail: HELP, buttons, defaultId: 0, cancelId: 1, noLink: true });
  if (response === 2) return 'never';
  if (response !== 0) return 'later';
  const pick = await dialog.showOpenDialog({ title: 'Choose the cookie file', properties: ['openFile'], filters: [{ name: 'Cookie file', extensions: ['txt', 'json'] }, { name: 'All files', extensions: ['*'] }] });
  if (pick.canceled || !pick.filePaths[0]) return 'later';
  const file = pick.filePaths[0];
  let count = 0;
  try { count = await importFile(ses, file); } catch (e) { console.error('Could not read cookie file:', e.message); }
  if (count && (await isLoggedIn(ses))) {
    try { fs.unlinkSync(file); } catch {}
    await dialog.showMessageBox({ type: 'info', title: 'YouTube sign-in', message: 'Signed in.', detail: 'The cookie file was deleted.', buttons: ['OK'] });
    return 'imported';
  }
  await dialog.showMessageBox({ type: 'warning', title: 'YouTube sign-in', message: 'No YouTube session found in this file.', detail: 'Make sure you were signed in to YouTube and exported the file from a youtube.com tab. The file was not deleted.', buttons: ['OK'] });
  return 'failed';
}

module.exports = { ask, logout, isLoggedIn, parse };
