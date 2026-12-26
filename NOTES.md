# Horus (formerly Feed Overlay): development notes (17 December 2026)

To continue in a new chat, attach this file and a zip of the project and say "let's continue from here".

## What it is

A transparent Windows overlay that opens over games like the Steam overlay, with YouTube Shorts, TikTok, Instagram Reels, X and YouTube Music. Being prepared for a public release, so the UI and docs are in English.

## Stack

Electron 45, `koffi` (user32 / shell32 calls), `@ghostery/adblocker-electron` (off by default).

- `src/main.js`: windows, layout, focus, hotkeys, memory management, music, tray
- `src/feed-preload.js`: runs inside the feed sites (navigation, ad skipping, sharing, volume). Site-specific selectors live in `SITES`
- `src/music-preload.js`: runs inside YouTube Music (current song, controls, volume)
- `src/foreground.js`: foreground window, fullscreen / exclusive fullscreen detection, monitor names, key state
- `src/youtube-login.js`: cookie-file import for YouTube (fallback)
- YouTube sign-in: `googleSignIn()` in main.js opens a window with Electron's real user agent. Google rejects the app's Chrome-look UA (/v3/signin/rejected) but accepted the real Electron UA in a test (Electron 45.7). Cookies exported from Chrome die quickly because of Chrome's device-bound sessions (DBSC).
- `src/platforms.js`: site URLs and cleanup CSS
- `src/config.js`: defaults and migrations for `overlay.json`
- `src/bar.*` bottom bar, `src/panel.*` panels, `src/keys.*` Settings window, `src/vignette.html`, `src/ui.css` shared theme

## How it behaves

- Hotkeys: Ctrl+Shift+X show/hide, Ctrl+Shift+C copy link, Ctrl+Shift+End quit. A hotkey fires once per key press (held keys don't repeat).
- No modes: right-click a feed on the bar to turn it on/off; the wheel rotates between feeds that are on. All off = just the bar (music opens only when you click it).
- Memory: only the current and next feed are loaded; everything is unloaded after 10 minutes hidden. Music loads on demand and unloads after 10 minutes paused.
- Focus: the overlay takes focus over borderless games; over exclusive fullscreen games (SHQueryUserNotificationState = 3) it doesn't, so the game doesn't minimize.
- Screen: Settings > Screen locks the overlay to one monitor, shown by its Windows name and resolution, or "Both screens".
- Volume is squared (slider 50% = 0.25) and pinned with a main-world setter so sites can't jump back to 100%.
- Never injects into the game (anti-cheat).

## Tested / not tested

- Tested: settings, display lock, music page toggling, page scripts and volume in isolated Electron runs; fullscreen and borderless detection against EA FC 27.
- Not fully tested: X sign-in (X reported "something went wrong" with the ad blocker on; the blocker is now off), how long an imported YouTube session lasts, media keys over a game.

## Before publishing

- Package as an installer (e.g. electron-builder) so users don't need Node.js.
- Add a license and screenshots.
- The app is unofficial and not affiliated with YouTube, TikTok, Instagram or X; say so in the README.

## System menu / island (added)
- `src/net.js`: 1 ping/s to router + 1.1.1.1 (ICMP via iphlpapi), adapter byte counters, on-demand Cloudflare speed test.
- `src/weather.js`: Open-Meteo; location = saved city (default Istanbul), typed city, or one-time IP lookup (geojs) on "Detect".
- `src/procs.js`: "Speed up" scan (only when the System menu opens): known background apps + heaviest apps in the user's session; never system, session-0, anti-cheat, the game or this app. Close = taskkill, then force after 3 s, two clicks.
- `src/audio.js` + `src/mixer.*`: volume mixer, its own button on the bar. Core Audio COM calls through koffi (vtable index + prototype); sessions of all active outputs grouped by exe, polled every second only while the popup is open (about 25 ms per read). Windows remembers app volumes by itself, so nothing is saved in `overlay.json`.
- `src/appslot.js`: the app button (`slot` in `overlay.json`). List = shell:AppsFolder through one PowerShell run; start = `explorer.exe shell:AppsFolder\<id>`; window found by exe / Store package, else the first new foreground window after the launch (launchers, ApplicationFrameHost apps). The window is made topmost with SetWindowPos while shown, never embedded. `src/com.js`: COM helpers shared with `audio.js`.
- `src/perf.js`: CPU (os.cpus deltas), RAM, GPU through nvml.dll (load, temperature, memory) or the "GPU Engine" PDH counters on other cards (load only). Sampled every second only while the island panel is open, then NVML is shut down so a laptop GPU can sleep. No CPU temperature: that needs a kernel driver.
- Memory: Settings, the memory menu and the mixer are created when opened and destroyed 30 s after closing (`popup()` in main.js); each window is its own ~25 MB process. The ad lists are downloaded and built in a helper process (`src/adblock-build.js` via utilityProcess) because building leaves ~150 MB of V8 heap the main process never gives back; the app only deserializes `adblock.bin` (~8 MB). Idle with no feeds: ~270 MB.
- Where things live: island dropdown (`src/island.*`) = performance and connection; memory popup (`src/tasks.*`) = RAM and Speed up; Settings (`src/keys.*`) = tabs General, Screen, Apps, Sound, Hotkeys, Updates. The island itself is drawn by the click-through vignette window, which reports its rectangle (`islandRect`); `island.html` is a separate window laid exactly over it to take clicks, growing down when open.
- `src/updates.js`: set `"updateRepo": "owner/name"` in package.json once on GitHub; checks releases every 12 h, island shows a tick / arrow.
- `src/sysupdates.js`: one hidden PowerShell run (no admin): Windows Update search (software + drivers, reboot pending), PCI GPUs with driver version/date, CPU, BIOS. NVIDIA: latest driver from NVIDIA's public lookup (product list TypeID=3 -> DriverManualLookup), Windows driver 32.0.16.2147 = NVIDIA 621.47. AMD / Intel have no public lookup: flagged if the driver is over 12 months old. Runs 2 min after start, every 6 h, skipped while a fullscreen app is in front.
- `src/tracker.js` + tracker panel: LoL match detection by polling Riot's Live Client Data API (https://127.0.0.1:2999, official, local, no key) every 5 s; region from `Riot Games\League of Legends\Config\LeagueClientSettings.yaml`; opens `https://op.gg/lol/multisearch/<region>?summoners=Name#Tag,...` for enemy / my team. Valorant / R6 / CS2: tracker.gg, r6.tracker.network, csstats.gg pages (last page per game remembered in `trackerUrls`). No official way to list match players for those games; reading Valorant's hidden client data is against Riot's rules, so not done.
- Installer: `npm run dist` (electron-builder, NSIS one-click, per-user, unsigned) -> `dist/Horus-Setup-<version>.exe`. Data folder is `%APPDATA%\Horus` (an old `%APPDATA%\feed-overlay` is renamed once; override with env HORUS_DATA, used for testing). The FEED_TEST_SCRIPT test hook only works unpackaged.
- Icons: sources in `assets/icon.svg` (app / installer, dark rounded square) and `assets/tray.svg` (tray, no background, taller eye). PNGs in `src/` (icon.png 256, tray.png 16 + @1.25x/@1.5x/@2x).
- Memory, more: `src/no-devices.js` (preload registered on the feeds and tracker sessions) makes `enumerateDevices()` return nothing, so Chromium never starts its camera/mic service (~20 MB); WhatsApp has its own session and keeps the camera. The RAM menu splits Horus into parts (graphics, core, UI, menus, network, audio, camera) from `app.getAppMetrics`. `freeGpu()` kills the GPU process once it is over 160 MB while the overlay has been hidden 30 s with nothing playing, at most once an hour (Chromium drops to software rendering after 3 GPU crashes in a row). `ram-log.txt` gets one line a minute, rotated at 1 MB.
- App slots: `slots` in `overlay.json` (max 3, the old single `slot` is migrated). Each widens the bar; only one app window is shown at a time.
- One-click update: `updates.js` finds the `Horus-Setup-<version>.exe` release asset, downloads it to temp, then starts a hidden PowerShell through WMI (so it survives Horus quitting) that runs the setup with /S and starts Horus with --autostart. Only works from the version after the one that ships it.
- Timer: main process keeps `{end,total,left}`; on finish the bar plays a WebAudio bell and a Notification is shown. Settings > Menus (`show` in `overlay.json`) hides island / memory sections; hidden perf is not sampled. `theme` in `overlay.json` sets `data-theme` on bar, island and vignette (CSS vars in `ui.css`).
- Mute the game (`muteGame` hotkey, registered even while closed like `toggle`): target = the window in front (closed) or the one the overlay opened over; its Core Audio sessions are matched by exe name or same folder and muted together. Never Horus or the shell. `tracker: false` hides the bar button (bar 42 px narrower) and stops the LoL poll. `updatesQuiet` replaced `updatesSeen`, which reset whenever the Windows update list changed.
- Raw-input games (R6, LoL) block hotkeys, so a key seen only by polling gives Horus no right to take the foreground: `takeFront()` checks after showing and uses `foreground.forceFront()` (AttachThreadInput with the front window's thread, then SetForegroundWindow), then `freeCursor()` lifts a ClipCursor lock. Media keys are polled too (VK 0xB3/0xB0/0xB1, deduped with the globalShortcut path), and Chromium's HardwareMediaKeyHandling is off so keys don't go to a muted feed.
- Updates now start the installer itself through WMI (`/S --force-run --updated`): no console window; electron-builder's NSIS closes the running Horus and starts the new one with `--updated` (quiet start, "Horus updated" notification, old installers removed from temp). Wheel rotation: `wheelSkip` (default `['x']`) leaves feeds out of the wheel's switching; they scroll inside and are opened from the bar. X smooth scrolling moves 0.9 x the wheel delta.
- Mute memory: `muteMem` in `overlay.json` (`x`, `igStories`; the old `xMuted` is migrated). Stories reuse one video element, so the state is set again for each new source. A mute change on an X video within 1.5 s of a click or key press is the user's; new X videos start with that state. Changes without user input (the site's own) are ignored.
- Ad blocker per feed: Settings > General shows a switch per feed while the blocker is on (`adblockOff`, default `['x']`; the old default `['youtube']` is migrated once via `adblockPerFeed`). Changing a feed reloads it. The blocker itself stays off by default.
