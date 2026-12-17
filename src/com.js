// Small helpers for calling Windows COM objects through koffi.
let koffi;
try { koffi = require('koffi'); } catch {}

// "BCDE0395-E52F-..." -> the 16 bytes Windows expects
function guid(s) {
  const b = Buffer.from(s.replace(/-/g, ''), 'hex');
  b.subarray(0, 4).reverse();
  b.subarray(4, 6).reverse();
  b.subarray(6, 8).reverse();
  return b;
}
// Calls method number `i` of a COM object, returns its HRESULT.
function raw(obj, i, proto, ...args) {
  const table = koffi.decode(obj, 'void *');
  return koffi.call(koffi.decode(table, i * 8, 'void *'), proto, obj, ...args);
}

module.exports = { guid, raw };
