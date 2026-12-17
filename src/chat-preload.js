// Runs inside WhatsApp Web. Instead of Windows notifications, a new message only tells the
// app (which plays a short, quiet sound if enabled). Message text is never read or sent.
const { ipcRenderer, contextBridge } = require('electron');

try {
  contextBridge.executeInMainWorld({
    func: () => {
      class Silent extends EventTarget {
        static get permission() { return 'granted'; }
        static requestPermission(cb) { if (typeof cb === 'function') cb('granted'); return Promise.resolve('granted'); }
        constructor() { super(); document.dispatchEvent(new CustomEvent('ovl-message')); }
        close() {}
      }
      Object.defineProperty(window, 'Notification', { value: Silent, configurable: true, writable: true });
    },
  });
} catch (e) {
  console.error('notification hook failed', e);
}
document.addEventListener('ovl-message', () => ipcRenderer.send('chat:message'));
