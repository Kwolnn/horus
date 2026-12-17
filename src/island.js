// Clickable layer over the island: a click opens the connection panel under it.
const $ = (id) => document.getElementById(id);
const fit = () => { if (!$('panel').hidden) overlay.send('islandFit', Math.ceil($('panel').getBoundingClientRect().bottom)); };
$('hit').onclick = () => overlay.send('islandToggle');
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('panel').hidden) overlay.send('islandToggle'); });
overlay.onState(({ islandDrop: d }) => {
  $('panel').hidden = !d.open;
  $('hit').style.width = d.width ? `${d.width}px` : '';
  $('hit').setAttribute('aria-expanded', String(d.open));
  fit();
});

// Network: router vs internet tells a Wi-Fi / cable problem from a provider problem.
const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
const line = (x) => (x ? (x.last === null ? 'no reply' : `${x.last} ms${x.loss ? ` · ${x.loss}% loss` : ''}${x.jitter >= 15 ? ` · jitter ${x.jitter}` : ''}`) : 'unknown');
overlay.onIsland((d) => {
  const n = d.net;
  if (n) {
    $('nRouter').textContent = line(n.router);
    $('nRouter').className = `nval ${n.router ? (n.router.last === null || n.router.loss >= 5 ? 'down' : 'good') : ''}`;
    $('nNet').textContent = line(n.internet);
    $('nNet').className = `nval ${n.state}`;
    $('nDrop').textContent = n.lastDrop ? `${ago(n.lastDrop.at)}, ${n.lastDrop.secs}s (${n.lastDrop.where === 'router' ? 'Wi-Fi / cable' : 'provider'})` : 'none';
    const routerBad = n.router && (n.router.last === null || n.router.loss >= 5);
    $('nHint').textContent = routerBad ? 'Your router is dropping packets too: likely Wi-Fi or cable. Try a cable or move closer to the router.'
      : n.state !== 'good' ? 'Router is fine but the internet is unstable: likely your provider or line.' : '';
  }
  const sp = d.speed;
  $('speed').disabled = !!sp?.running;
  $('nSpeed').textContent = !sp ? '' : sp.running ? `testing ${sp.running}…` : sp.error ? 'failed' : `↓ ${sp.down}  ↑ ${sp.up} Mbit/s`;
  fit();
});
$('speed').onclick = () => overlay.send('speedTest');
overlay.send('ready');
