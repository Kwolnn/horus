// Update check against the GitHub releases of the repository set in package.json "updateRepo"
// ("owner/name"). Checks once at start and then every 12 hours; never downloads anything.
const pkg = require('../package.json');

const newer = (a, b) => {
  const x = String(a).replace(/^v/, '').split('.').map(Number);
  const y = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

async function check() {
  if (!pkg.updateRepo) return { version: pkg.version, state: 'off' };
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await fetch(`https://api.github.com/repos/${pkg.updateRepo}/releases/latest`, { signal: ctl.signal, headers: { accept: 'application/vnd.github+json' } });
    if (r.status === 404) return { version: pkg.version, state: 'latest' }; // no release yet
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    return newer(j.tag_name, pkg.version)
      ? { version: pkg.version, state: 'available', latest: String(j.tag_name).replace(/^v/, ''), url: j.html_url }
      : { version: pkg.version, state: 'latest' };
  } catch {
    return { version: pkg.version, state: 'error' };
  } finally {
    clearTimeout(t);
  }
}

module.exports = { check, newer };
