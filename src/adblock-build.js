// Runs in a short-lived helper process: downloads the ad lists, builds the blocker and saves it
// to the file given as argument. Building takes ~150 MB, which goes away with this process;
// the app itself only reads the finished file (~8 MB in memory).
const fs = require('node:fs');
const { FiltersEngine } = require('@ghostery/adblocker');

const file = process.argv[2];
FiltersEngine.fromPrebuiltAdsAndTracking(fetch)
  .then((engine) => {
    fs.writeFileSync(`${file}.tmp`, engine.serialize());
    fs.renameSync(`${file}.tmp`, file); // never leave a half-written file behind
    process.exit(0);
  })
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
