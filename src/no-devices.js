// Preload for every page of the feeds, music and tracker sessions. Sites list cameras and
// microphones in the background (for their record buttons); that starts Chromium's camera
// service, ~60 MB for nothing, and it stays. Horus never records, so the list is empty.
const { contextBridge } = require('electron');

contextBridge.executeInMainWorld({
  func: () => {
    const md = navigator.mediaDevices;
    if (md) md.enumerateDevices = () => Promise.resolve([]);
  },
});
