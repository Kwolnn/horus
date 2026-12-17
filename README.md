# Horus

An overlay that sits on top of your game, like the Steam overlay: Shorts, TikTok, Reels, X, YouTube Music, WhatsApp, game stats, connection and update checks. Windows only.

## Install

Download `Horus-Setup-<version>.exe` from [Releases](https://github.com/Kwolnn/horus/releases/latest) and run it. Windows may say "Windows protected your PC" because the app isn't code-signed: click **More info > Run anyway**. The app lives in the tray (bottom-right, under the ^ arrow).

From source: install [Node.js](https://nodejs.org) and double-click `start.bat`. Build the installer with `npm run dist` (output in `dist/`).

## Keys

- **Ctrl+Shift+X** show / hide
- **Ctrl+Shift+P** pin / unpin the video (while the overlay is open)
- **Ctrl+Shift+End** quit

Change them and pick a screen in Settings (gear on the bar).

## Tips

- Run games in **borderless** mode.
- Right-click a feed on the bar to turn it off. All off = music only.
- Pin (on the bar, or Ctrl+Shift+P) keeps the video on screen while you play; clicks go to the game.
- YouTube sign-in: click "Sign in" on YouTube, or tray > "Sign in to YouTube". If Google refuses, tray > "Import YouTube cookies" (export them from a Firefox private window).
- Click the island at the top: performance (CPU, graphics card load / temperature / memory, RAM), connection details (router vs internet) and speed test.
- Click the RAM number on the bar: what uses memory, and Speed up (close background apps you don't need).
- Updates (Horus, Windows, graphics drivers): Settings > Updates. A yellow dot on the gear means something is waiting.
- Volume mixer (sliders icon on the bar): the Windows volume and the volume of each app, so you can turn the game down or Discord up without leaving the game.
- Your own app on the bar: Settings > App > **Add app**, pick anything from your Start menu (Discord, MSI Center, a browser...). Its window opens over the overlay and is minimized when the overlay closes; close it fully from the RAM menu. Apps running as administrator can't be shown this way.
- Tracker (bar chart icon): op.gg / tracker.gg / csstats in one panel. In a LoL match it opens the enemy team's op.gg stats by itself.
- Logs: `%APPDATA%\Horus\log.txt`

## Disclaimer

Horus is not affiliated with YouTube, TikTok, Instagram, X, WhatsApp, Riot Games or any other service it opens. MIT licensed.
