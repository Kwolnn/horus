// Weather for the island, from Open-Meteo (free, no account or key).
// The location is never looked up by itself: it's the saved city (default Istanbul), a city
// the user typed, or a one-time lookup from the IP address when the user presses "Detect".

const DEFAULT = { name: 'Istanbul', lat: 41.01, lon: 28.98 };

// WMO weather codes -> icon kind + word (the island draws the icon)
function describe(code) {
  if (code === 0) return ['clear', 'Clear'];
  if (code <= 2) return ['partly', 'Partly cloudy'];
  if (code === 3) return ['cloudy', 'Cloudy'];
  if (code <= 48) return ['fog', 'Fog'];
  if (code <= 57) return ['drizzle', 'Drizzle'];
  if (code <= 67) return ['rain', 'Rain'];
  if (code <= 77) return ['snow', 'Snow'];
  if (code <= 82) return ['rain', 'Showers'];
  if (code <= 86) return ['snow', 'Snow showers'];
  return ['storm', 'Thunderstorm'];
}

async function getJson(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 10000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

async function current(loc = DEFAULT) {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&current=temperature_2m,weather_code,is_day&timezone=auto`;
  const j = await getJson(u);
  const [kind, text] = describe(j.current.weather_code);
  return { temp: Math.round(j.current.temperature_2m), kind, night: j.current.is_day === 0, text, city: loc.name };
}

// City name typed by the user -> location
async function search(name) {
  const j = await getJson(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=${encodeURIComponent(name)}`);
  const r = j.results?.[0];
  if (!r) return null;
  return { name: r.name, lat: Math.round(r.latitude * 100) / 100, lon: Math.round(r.longitude * 100) / 100 };
}

// One-time approximate location from the IP address (city level), only when asked.
async function detect() {
  const j = await getJson('https://get.geojs.io/v1/ip/geo.json');
  if (!j.latitude) return null;
  return { name: j.city || j.region || 'Here', lat: Math.round(Number(j.latitude) * 100) / 100, lon: Math.round(Number(j.longitude) * 100) / 100 };
}

module.exports = { DEFAULT, current, search, detect };
