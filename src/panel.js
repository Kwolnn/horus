const $ = (id) => document.getElementById(id);
document.body.dataset.p = overlay.id; // accent color (ui.css)
let base = '';
overlay.onState((s) => {
  document.body.classList.toggle('pinned', !!s.pinned);
  if (overlay.id === 'music') {
    $('name').textContent = 'YouTube Music';
    return;
  }
  if (overlay.id === 'tracker') {
    const t = s.tracker || {};
    $('name').textContent = 'Tracker';
    $('note').textContent = t.match ? 'LoL match' : '';
    document.querySelectorAll('#games button').forEach((b) => b.classList.toggle('on', b.dataset.v === t.tab));
    $('sides').hidden = !(t.match && t.tab === 'lol');
    document.querySelectorAll('#sides button').forEach((b) => b.classList.toggle('on', b.dataset.v === t.side));
    return;
  }
  if (overlay.id === 'whatsapp') {
    $('name').textContent = 'WhatsApp';
    $('note').textContent = s.chat?.unread ? `${s.chat.unread} unread` : '';
    return;
  }
  const p = s.platforms.find((x) => x.id === overlay.id);
  if (!p) return;
  $('name').textContent = p.label;
  if (overlay.id === 'x') $('xScroll').textContent = s.xScroll === 'free' ? 'Smooth' : 'Snap';
  base = p.login ? 'sign in' : '';
  $('note').textContent = base;
});
document.querySelectorAll('[data-a]').forEach((b) => { b.onclick = () => overlay.send(b.dataset.a, b.dataset.v || overlay.id); });

let t;
overlay.onToast((text) => {
  $('note').textContent = text;
  clearTimeout(t);
  t = setTimeout(() => { $('note').textContent = base; }, 2000);
});

// Transparent windows can't be resized from their edges on Windows, so do it by hand.
for (const [el, axis] of [[$('grip'), 'y'], [$('corner'), 'xy']]) {
  el.onpointerdown = (e) => {
    el.setPointerCapture(e.pointerId);
    const x = e.screenX, y = e.screenY, w = innerWidth, h = innerHeight;
    el.onpointermove = (m) => overlay.send('resize', { id: overlay.id, width: axis === 'xy' ? w + m.screenX - x : w, height: h + m.screenY - y });
    el.onpointerup = () => { el.onpointermove = el.onpointerup = null; overlay.send('resized', overlay.id); };
  };
}
overlay.send('ready');
