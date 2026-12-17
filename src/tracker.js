// Game stats tracker.
// LoL: Riot's official Live Client Data API (https://127.0.0.1:2999, served by the game itself
// on this PC, no key needed) gives the 10 players and champions once a match loads. We open
// op.gg's multi-search with those names. Valorant / R6 / CS2 have no official way to list the
// players in a match, so for them the panel is just their stats sites (your own profile, search).
const https = require('https');
const fs = require('fs');
const path = require('path');

// The game's local API uses Riot's self-signed certificate; this agent is used for 127.0.0.1:2999 only.
const local = new https.Agent({ rejectUnauthorized: false });
function get(p) {
  return new Promise((resolve, reject) => {
    const r = https.get({ host: '127.0.0.1', port: 2999, path: p, agent: local, timeout: 1500 }, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', reject);
  });
}

const idOf = (p) => p.riotId || (p.riotIdGameName ? `${p.riotIdGameName}#${p.riotIdTagLine}` : p.summonerName || '');

// null when no LoL match is running
async function lolMatch() {
  const [list, me] = await Promise.all([get('/liveclientdata/playerlist'), get('/liveclientdata/activeplayername').catch(() => '')]);
  if (!Array.isArray(list) || !list.length) return null;
  const players = list.map((p) => ({ id: idOf(p), champ: p.championName || '', team: p.team, bot: !!p.isBot }));
  const name = String(me || '');
  const mine = players.find((p) => p.id === name) || players.find((p) => p.id.split('#')[0] === name.split('#')[0]);
  const myTeam = mine ? mine.team : 'ORDER';
  return {
    key: players.map((p) => p.id).sort().join('|'),
    allies: players.filter((p) => p.team === myTeam),
    enemies: players.filter((p) => p.team !== myTeam),
  };
}

// LoL server from the client's own settings file (read-only), e.g. region: "TR".
const OPGG = { TR: 'tr', EUW: 'euw', EUNE: 'eune', NA: 'na', KR: 'kr', BR: 'br', LAN: 'lan', LA1: 'lan', LAS: 'las', LA2: 'las', OCE: 'oce', OC1: 'oce', JP: 'jp', RU: 'ru', ME: 'me', SG: 'sg', PH: 'ph', TH: 'th', TW: 'tw', VN: 'vn' };
let region = null;
function lolRegion() {
  if (region) return region;
  const files = [];
  for (const d of 'CDEFGH') files.push(`${d}:\\Riot Games\\League of Legends\\Config\\LeagueClientSettings.yaml`);
  for (const f of files) {
    try {
      const m = /^\s*region:\s*"?([A-Z0-9]+)"?/m.exec(fs.readFileSync(f, 'utf8'));
      if (m && OPGG[m[1]]) return (region = OPGG[m[1]]);
    } catch {}
  }
  return 'tr';
}

const multisearch = (players) => `https://op.gg/lol/multisearch/${lolRegion()}?summoners=${encodeURIComponent(players.filter((p) => !p.bot && p.id).map((p) => p.id).join(','))}`;

const SITES = {
  lol: () => `https://op.gg/lol`,
  valorant: () => 'https://tracker.gg/valorant',
  r6: () => 'https://r6.tracker.network/',
  cs2: () => 'https://csstats.gg/',
};
// Hosts each tab may stay on (anything else opens in the browser).
const HOSTS = /(^|\.)(op\.gg|tracker\.gg|tracker\.network|csstats\.gg|leetify\.com|steamcommunity\.com)$/;

module.exports = { lolMatch, lolRegion, multisearch, SITES, HOSTS };
