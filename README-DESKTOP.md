# Productivity — Windows Desktop Widget Panel

The existing web Dashboard is unchanged (`index.html` / `style.css` / `script.js`, still
openable directly via `file:///D:/DSH/index.html`). On top of it this folder now contains a
thin **Electron** shell that puts the *same* five cards on the Windows desktop as **one**
transparent, frameless panel.

```
Desktop
┌───────────────────────────────────────────┐
│  ┌─ Today ───────────┐  ┌─ Date ────────┐ │
│  │                   │  └───────────────┘ │
│  │                   │  ┌─ Overview ────┐ │
│  │                   │  └───────────────┘ │
│  └───────────────────┘                    │
│  ┌─ This Month ──────┐  ┌─ Goals 🍃 ────┐ │
│  └───────────────────┘  └───────────────┘ │
└───────────────────────────────────────────┘   ← one window, desktop shows through
```

* **One** `BrowserWindow` for the whole panel — never five windows.
* Panel outside the cards is fully transparent (wallpaper visible).
* No title bar, no frame, no page background, no "Today / Personal productivity
  dashboard" header, no `Edit Widgets` / `PRODUCTIVITY` chip.
* Not always-on-top, and it does not appear in the taskbar.
* The panel is dragged as a whole by its **blank areas** (the gaps/padding between cards);
  the cards keep the existing per-card drag-to-reorder from the web version.

---

## Files

| File | Purpose |
| --- | --- |
| `electron/main.js` | Main process: transparent panel window, Dashboard window, **Panel Size settings window**, tray, scale (zoom + window resize), **Desktop Visibility Mode state machine**, position/autostart persistence, IPC. |
| `electron/desktop-layer.js` | **Strict Desktop-Only detection** via `koffi`/`user32`/`dwmapi`/`kernel32`. Gathers the Windows facts **and** holds the policy as pure functions (`classifyWindow`, `decideDesktopVisibility`, `stepVisibility`) so the whole rule set is unit-tested. No re-parenting, no raising, no focus stealing. |
| `electron/preload.js` | Safe `window.desktop` bridge (`setSize`, `getSettings`, `setScale`, `setWidth`, `openSettings`, `openDashboard`, `resetPosition`, `quit`, autostart). |
| `electron/settings.html` | The **Panel Size** window: continuous 25–100% slider (1% step), `−` / `+` buttons, live percentage. |
| `electron/widget-bridge.js` | Loaded by `index.html`; keeps the panel window sized to its content. No-op in a browser. |
| `electron/icon.ico` | **App icon**, multi-size PNG-compressed ICO (16/24/32/48/64/128/256) — exe resources, shortcuts, taskbar, installer. |
| `electron/icon.png` | 512 px app icon — `BrowserWindow` icon (taskbar / Alt+Tab / window switcher). |
| `electron/tray-icon.png` | 32 px tray icon (falls back to `tray.png` if absent). |
| `electron/tray.png` | Legacy placeholder icon, kept only as the tray/taskbar fallback. |
| `scripts/make-app-icon.ps1` | Turns **your reference image** into all three icons (`npm run icon`). Decodes any format via System.Drawing. |
| `scripts/make-app-icon.js` | The dependency-free image pipeline (background removal, trim, square crop, resize, PNG + ICO encoding). |
| `scripts/make-icons.js` | Regenerates the original placeholder icons (`npm run icons`) — no longer used for the app icon. |
| `scripts/create-desktop-shortcut.ps1` | Creates the **Productivity** desktop shortcut → full Dashboard. |
| `scripts/ensure-wincodesign-cache.ps1` | Repairs electron-builder's `winCodeSign` cache so the icon can be stamped into the exe (`npm run fix-wincodesign`). |
| `calendar/` | **Web Dashboard only**: collapsible Sidebar + Apple-Calendar-style month view with verified LME / China holidays. See `calendar/README.md`. Completely hidden and inert in the Desktop Widget Panel. |
| `history/` | **Sidebar → History**: per-day task records with a status-dot calendar, day editing, search and JSON export/import. The store is loaded in both windows so panel edits are recorded too. See `history/README.md`. |
| `index.html` / `style.css` / `script.js` | The app itself. Added: `?mode=widget` detection + `html.widget-mode` styles + cross-window sync. |

---

## How the web files were touched (all additive)

* `index.html`
  * a tiny inline script adds `widget-mode` to `<html>` **only** when the URL contains
    `?mode=widget`;
  * `<script src="electron/widget-bridge.js">` (no-op outside Electron).
  * The normal `file:///D:/DSH/index.html` dashboard is byte-for-byte the same UI.
* `style.css` — one appended `html.widget-mode …` section (transparent background, hides the
  page header/footer/manage panel, pins the panel width, keeps two equal columns, and marks
  blank areas as the window-drag region while cards/inputs are `no-drag`).
* `script.js` — one appended `storage` listener so the panel and the Dashboard window stay
  in sync live.

---

## Sidebar + Calendar (web Dashboard only)

The full Dashboard now has a macOS-style **Sidebar** on the left with two items —
`Calendar` (first, with a calendar icon) and the existing `Dashboard`. The selected item is
highlighted with a light grey background, and the sidebar **collapses to icons only** via the
toggle at its top (state remembered in `localStorage`).

Selecting `Calendar` shows a **month view** in the main content area: Monday→Sunday, always six
weeks, prev / next / **Today**, unlimited cross-year browsing, the current day highlighted with
the app accent, and a day inspector that lists holiday names, region, and whether the market is
closed / the day is a public holiday / a makeup workday — together with the source document for
that year. An `All` / `LME` / `China` segmented filter switches which regions are shown.

* **LME holidays** — soft blue · **China holidays** — soft red · a day that is both shows
  **both** markers · **makeup workdays** (调休补班) get their own small dashed marker.
* Holiday data lives in `calendar/data/*.json` (one file per region per year), with the source
  recorded per file, and is bundled offline by `npm run holidays`. Years that have not been
  announced show **`Not yet announced`** — nothing is ever predicted.
* **Full details, sources and coverage years: `calendar/README.md`.**

### It cannot affect the desktop panel

`calendar/calendar.js` returns immediately when `<html>` has `widget-mode`, so in the panel it
reads no elements and binds no handlers. The stylesheet's widget-mode section (which comes
*after* the new sidebar/calendar rules, so it wins) hides the sidebar and the calendar view and
flattens the new `.app` / `.app-main` wrappers back to plain blocks — `.page` remains the single
panel root that `widget-bridge.js` measures, so the panel's size, Masonry layout, dragging,
scaling and Desktop Visibility Mode are all exactly as before. `test-calendar.js` asserts each of
these points explicitly.

---

## Sidebar + History (web Dashboard only)

A third Sidebar item, `History`, shows what was actually recorded on each day and lets you add and
edit records for any date.

* **Layout** — wide windows: month calendar **40 %** on the left (sticky, stays put) and the day
  detail **60 %** on the right, scrolling on its own. Narrow windows: stacked, natural page
  scroll, no nested scrollbars. Month and year are two jump selectors (no prev/next arrows).
* **Status dot** under each date — green `#80BEA5` (all Today/This Month tasks complete),
  pink `#E5A6AF` (something still open), grey `#D2D2D2` (no Today/This Month tasks at all). Goals
  and subtasks never affect it.
* **Day detail** — Today, This Month, Goals 🍃 in that order, subtasks nested under their parent.
  Completed tasks and subtasks stay in place with a strikethrough (no Completed block, nothing
  auto-disappears). Empty days still show all three sections with their `Add` entries. Future
  dates are browsable but read-only. No stats, no progress, no holiday information.
* **Editing** — click a name to rename (`Enter` saves, `Esc` cancels, clicking away discards),
  checkbox to complete, `+` for a subtask, trash to delete (confirmation for tasks and parents
  only), press-and-hold to reorder within a category or within one parent's subtasks.
* **Recording** — starts on the day it is first enabled (Today + This Month only; Goals are never
  auto-imported). Afterwards every Dashboard add / complete / rename / delete syncs live, Goals are
  recorded only when something happens to them, and a subtask completed in the Dashboard is kept
  in History (with its parent) even though it vanishes from the Dashboard.
* **Cross-day** — yesterdays are never rewritten, a day is snapshotted only once, and the new day
  is initialised from the Dashboard's post-rollover state.
* **Clear Day** (`···` in the day panel, confirmed) empties one date's History and never touches
  the Dashboard; cleared records cannot be resurrected by the next sync.
* **Search History** finds tasks and subtasks across all dates and jumps to them. Results are
  grouped by stable id (a task spanning many days is one row), and each row shows the task name,
  its category (`Today` / `This Month` / `Goals 🍃` / `Subtask`), the parent task for subtasks,
  `Started` and `Completed` dates in `Sep 15, 2026` form, and a `Completed` / `In Progress`
  status. A repeating This Month task is never reported as permanently finished because one day
  was ticked. Records with no reliable creation time show `Unknown` — never a substituted date.
* **Export / Import History** are JSON, History-only, and Import is a validated smart merge with a
  preview (local records always win, ids deduplicated) that writes nothing on failure.
* Completion time is recorded but only shown on hover as `Completed at 14:35`; a record with no
  real completion time shows none — nothing is fabricated.

Storage is a **new** `localStorage` key, `todo.history`; no existing key, task id or task type
changes. **Full details: `history/README.md`.**

### It cannot affect the desktop panel

`history/history.js` returns immediately when `<html>` has `widget-mode`, and the widget-mode
stylesheet section hides the History view, so the panel keeps its five cards. The *store*
(`history/history-store.js`) does load in the panel on purpose — task changes made from the
desktop panel must still be recorded — but it touches only `todo.history` and never the panel's
layout. `test-history.js` and `test-calendar.js` assert the isolation.

---

## Dependencies

* `electron` + `electron-builder` (dev) — the app shell and the Windows packager.
* **`koffi`** (runtime, ~1 file + prebuilt binary) — maintained FFI used *only* to read
  window state: `GetForegroundWindow / GetShellWindow / GetDesktopWindow / EnumWindows /
  IsWindowVisible / IsIconic / IsZoomed / GetWindowRect / GetClassName / GetWindowText /
  GetSystemMetrics` from `user32.dll`. Node-API based, so
  no `node-gyp` rebuild for Electron is needed. It is unpacked from the asar
  (`asarUnpack: **/node_modules/koffi/**`) in packaged builds.
  Everything else works without it — the panel simply stays a normal window.

## Install & run (development)

```powershell
cd D:\DSH
npm install          # Electron + koffi — needs internet
npm start            # desktop panel + Dashboard window
npm run widget       # desktop panel only (this is what auto-start uses)
npm run dashboard    # panel + Dashboard
```

## Build the Windows artefacts

```powershell
npm run release      # what you send to other people  →  D:\DSH\release
npm run dist         # same installers               →  D:\DSH\dist
npm run pack         # unpacked build only (faster)  →  D:\DSH\dist\win-unpacked
```

All of them run `npm run fix-wincodesign` first (see below) and then `electron-builder`; `release`
differs only in writing to `release\` so shareable artefacts stay separate from the dev build.

| Output | What it is |
| --- | --- |
| `release\Productivity-Setup-1.0.0.exe` | NSIS installer — per-user, no admin prompt, folder chooser, Desktop + Start Menu shortcuts |
| `release\Productivity-Portable-1.0.0.exe` | Single-file portable build — run it from anywhere, no install |
| `release\win-unpacked\Productivity.exe` | Raw unpacked app (dev/debug only) |

Nothing needs Node.js, Electron or any dev tooling on the receiving machine: the Electron runtime
is inside the `.exe`. `koffi` is bundled and unpacked outside the asar
(`resources\app.asar.unpacked\node_modules\koffi`), with only the Windows binaries shipped, so
Desktop Visibility Mode works in the packaged build — `test-package.js` proves the packaged copy
actually loads and calls `user32`.

### Sharing the build

Send **one** file: `release\Productivity-Setup-1.0.0.exe` (~76 MB) for a normal install, or
`release\Productivity-Portable-1.0.0.exe` (~76 MB) if they cannot install software. Both are
self-contained and unsigned, so SmartScreen may show "Windows protected your PC" →
*More info* → *Run anyway*. Recipients do **not** need Node.js, Electron or this source tree.

### Where user data lives

Everything is per-user and outside the install folder, so two people (or two Windows accounts)
never share data and an upgrade never loses it:

* `%APPDATA%\Productivity\Local Storage\` — tasks, History, widget layout (`localStorage`)
* `%APPDATA%\Productivity\panel-window.json` — panel position, Panel Size/Width, Pin-to-Desktop,
  the autostart choice
* `%APPDATA%\Productivity\desktop-layer-debug.txt` — only when you ask for the debug dump

A fresh install starts with **empty** tasks and History: nothing is seeded, and no developer data
is packaged (`test-package.js` asserts the asar contains no tasks, History, config, debug dumps or
backups). Upgrading and uninstalling both keep `%APPDATA%\Productivity`
(`deleteAppDataOnUninstall: false`).

### `npm run fix-wincodesign` — why packaging can fail on Windows

electron-builder stamps the icon/version info into `Productivity.exe` through
`app-builder.exe`'s internal `rcedit` command, which first downloads the **winCodeSign**
package into:

```
%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0
```

That archive contains two **macOS-only symbolic links**
(`darwin\10.12\lib\libcrypto.dylib`, `libssl.dylib`). Creating a symbolic link on Windows
needs administrator rights or Developer Mode, so 7-Zip aborts:

```
ERROR: Cannot create symbolic link : 客户端没有所需的特权
```

electron-builder retries the download 4 times and then fails — **no exe is produced at all**.
Because `darwin/` is only used when signing on macOS, it can simply be skipped.
`scripts/ensure-wincodesign-cache.ps1` extracts the same archive with `-x!darwin` into the
exact directory `app-builder.exe` looks for, and is wired into `pack`/`dist` so the fix is
automatic. Run it on its own with `npm run fix-wincodesign` (add `-Force` to redo it).

## App icon

The icon is produced from **the reference image**, never hand-drawn:

```powershell
# 1. save the reference image as D:\DSH\icon-source.png  (png / jpg / bmp / webp all work)
# 2. generate every size
npm run icon
```

Outputs: `electron/icon.ico` (16/24/32/48/64/128/256 px, PNG-compressed entries),
`electron/icon.png` (512 px) and `electron/tray-icon.png` (32 px). To use a file elsewhere:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\make-app-icon.ps1 -Source "C:\path\to\art.png"
```

The pipeline is dependency-free: it decodes the source via System.Drawing, removes a flat
background with a border flood fill (with a leak guard), trims to the artwork, crops to a
square with a 4 % margin, and does premultiplied area-average downscaling — so 16 px stays
legible.

Where the icon is applied:

| Surface | Source |
| --- | --- |
| Shortcut (desktop / Start menu) | `electron/icon.ico` (`IconLocation`) |
| Exe file in Explorer, taskbar pin, installer | `electron/icon.ico` via `build.win.icon` + rcedit |
| Running window / Alt+Tab / taskbar button | `electron/icon.png` (`BrowserWindow` `icon:`) — plus `app.setAppUserModelId()` so Windows groups the taskbar button correctly |
| Tray | `electron/tray-icon.png` |
| Dev runtime (`npm start`) | `electron/icon.png`, same code path |

After changing the icon, re-run `npm run pack` so the exe gets the new art, then
`npm run shortcut` if the shortcut needs recreating.

## Desktop shortcut "Productivity" → full Dashboard

The installer already creates a desktop shortcut, so double-clicking it opens the Dashboard
(it starts the panel too). To (re)create it manually:

```powershell
# packaged build
powershell -ExecutionPolicy Bypass -File scripts\create-desktop-shortcut.ps1 -ExePath "D:\DSH\dist\win-unpacked\Productivity.exe"

# development
powershell -ExecutionPolicy Bypass -File scripts\create-desktop-shortcut.ps1
```

## Auto-start at login — opt-in

**Off by default.** A fresh install never registers itself at login; nothing is added to Windows
startup until the user asks for it.

To turn it on: **tray → `Panel Settings…` → `Startup` → “Start with Windows”** (the same option is
available programmatically as `window.desktop.setAutostart(true)`). When enabled, the login item
passes `--widget-only`, so Windows starts **only** the desktop panel — not the Dashboard.

The choice is stored in `panel-window.json` and re-applied on every launch, so an explicit on/off
survives reinstalling and upgrading. It can also be removed from *Windows → Settings → Apps →
Startup* at any time.

## Panel Size — unified continuous scaling (25 % – 100 %)

The five cards scale **as one unit**. Range **25 %–100 %**, step **1 %**, default **80 %**.
Everything scales together: cards, fonts, icons, checkboxes, headers, gaps, padding,
margins, radii, shadows and the dashed separators. The two-column layout, the relative
positions and the size ratios never change.

Open it from the **tray icon → `Panel Settings…`** (the tray label shows both current
values). The widget surface itself stays clean — no permanent control on the cards.

```
Panel Size
−  ──────────●──────────  +
25%                     100%
           63%

Panel Width
−  ────────●────────  +
70%                 100%
          82%
```

* Drag either slider → the panel updates **live**
* `−` / `+` → exactly 1 % per click (clamped to the slider's range)
* Arrow keys also nudge by 1 %
* Both values are written to disk immediately, so a restart restores e.g. `63 % / 82 %`

### How it scales (not a CSS transform)

* The page zoom factor is set (`webPreferences.zoomFactor` / `webContents.setZoomFactor`),
  so the whole panel is re-laid-out at the new scale with correct hit-testing.
* The **BrowserWindow is resized to match** the reported size × zoom: `width = panelCssWidth
  × scale`, `height = panelCssHeight × scale` — at 100 % size ≈ the full width, at 50 %
  ≈ half, at 25 % ≈ a quarter. No large transparent leftovers, no clipping, and
  clicks/drags/Add/Checkbox/Delete stay accurate.
* Auto-height keeps working at every scale: content changes are measured in CSS px, then
  multiplied by the current scale.
* If a change would push the panel off the current display, its position is automatically
  corrected so it cannot run fully off-screen (also re-checked when displays are
  added/removed).
* The **Dashboard is never scaled** — the setting only affects the Desktop Widget Panel.

## Panel Width (70 % – 100 %, default 82 %)

An **independent** setting (tray → `Panel Settings…` → *Panel Width*) that changes the
panel's logical width / aspect ratio — it does **not** scale fonts, icons or checkboxes.

* 100 % = the base width `832 px`; 70 % ≈ `582 px`; 82 % ≈ `682 px` (the default)
* Both columns always stay exactly equal width (`flex: 1 1 0`)
* Cards re-flow internally, heights follow their content, nothing overflows
* Persisted separately from Panel Size and restored on restart

## Layout — two independent Masonry columns

In desktop mode the panel is **not** a shared-row grid any more. Each column stacks
independently, so a tall card never pushes the other column around:

```
LEFT              RIGHT
Today             Date
  ↓ 18px            ↓ 18px
This Month        Goals 🍃
                    ↓ 18px
                  Overview
```

* Column gap **20 px**, same-column vertical gap **18 px**
* Every card hugs the previous one in its own column — no meaningless empty blocks
* Panel height = the taller column's height; the window follows automatically
* Defaults: left = `today, daily`, right = `date, goals, stats`

## Dragging

Two independent gestures, no conflict:

**A. Whole panel** — press and drag any **blank/transparent** area: the 10 px invisible
strip at the very top of the panel, the padding ring, the 20 px gap between the two
columns, and the 18 px gaps between cards inside a column. Implemented with explicit
pointer events (not `-webkit-app-region`, which is unreliable on fully transparent
windows). The new position is saved on release and restored on restart.

**B. A single card** — grab that card's header (`Today` / `Date` / `Daily` bar, or the
`Goals 🍃` title) to drag it inside its column, or into the other column. Other cards make
way, the masonry re-flows, and the arrangement is saved (`todo.widgetColumns`).

Cards, checkboxes, tasks, `Add`, menus and inputs never start a panel move.

## Subtasks

Every normal task row (Today, This Month, Goals 🍃) has a small **`+`** next to its delete
button — same minimal style, revealed on hover, no colour, no confirmation.

```
□  Main Task                    +   ✕
     □  Step A                       ✕
     □  Step B                       ✕
```

* Clicking `+` opens a small inline input **directly under that task** and focuses it.
  `Enter` saves, `Esc` cancels, empty input creates nothing. After `Enter` the field stays
  open so several subtasks can be typed in a row.
* Subtasks are indented so their checkbox lines up with the parent's text; they use the same
  font stack and weight, **1–2 px smaller**, black `#111111`, a smaller checkbox, tighter
  line spacing — no card, no background, no new accent colour.
* Not offered on `Date`, `Overview`, or on already-completed tasks.

**Completion is complete-and-remove:** ticking a subtask's checkbox deletes it from the
parent's `subtasks` array, persists immediately and re-renders — it never shows a
strikethrough and never enters `Completed`.

**Deleting a subtask** is immediate and needs no confirmation (only *parent* deletion uses
the existing confirm dialog). **Deleting a parent** removes its subtasks with it, in the one
existing confirmation.

**Data model** — subtasks belong to the parent task, they are not top-level tasks:

```json
{ "id": "…", "text": "Main Task", "completed": false, "createdAt": 1,
  "subtasks": [ { "id": "…", "text": "Step A" } ] }
```

Old saved tasks have no `subtasks` field; it is normalised to `[]` on load, so **no existing
data is broken**. `saveType()` persists the parent (and therefore its subtasks), and the
cross-window `storage` listener keeps the web Dashboard and the desktop panel in sync.

A completed **parent** keeps its subtasks in the data but does not display them; unticking
the parent brings the remaining ones back. Parent completion never auto-completes subtasks.

Adding / completing / deleting a subtask changes the card height, so the masonry column
re-flows, the next card in the column moves up or down, and the panel window follows (the
web bridge measures the panel and the Electron panel resizes itself).

`node test-subtasks.js` covers the data layer: normalisation, backward compatibility,
persistence round-trip, complete-and-remove, parent-delete cascade and the dashed-separator
logic.

## Renaming — click a task name

**Click any task name to rename it in place.** The text becomes an input exactly where it was —
no dialog, no edit button, no extra chrome.

* Works for every task in **Today**, **This Month** and **Goals 🍃**, for **parent tasks,
  subtasks and completed tasks** alike.
* The caret lands **where you clicked**, so a small correction can be typed straight away.
* `Enter` saves · `Esc` restores the original name · **clicking anywhere else discards** the edit
  (drafts are never saved). Blank or whitespace-only names are refused.
* The input **keeps the original element's class**, so the font, size, weight, colour, line-height,
  indent, flex sizing and the dashed separator are all identical — measured in a real browser, the
  editor occupies the *same box* as the text (no layout shift), at every Panel Size.
* Clicking the **checkbox**, the **`+`** button, the **delete** button or a card's **drag handle**
  never starts an edit — only the task name itself is clickable.
* Renaming persists immediately and keeps the task's **id, `createdAt`, completion state,
  `completedAt` and subtasks** untouched. A failed save rolls the name back and shows the toast
  `Couldn't save changes. Please try again.`
* **Today's History** record follows the new name (including subtasks); **past days keep their own
  snapshot** and are never rewritten. Renaming a Goal records it in today's History, exactly like
  any other Goal change.
* Desktop Panel and Dashboard stay in sync, and **renaming in History is unchanged**.

`node test-inline-rename.js` drives a **real browser** (headless Edge/Chrome) with genuine click,
key, blur and storage events: 142 assertions covering the in-place swap, identical typography and
box, caret position, Enter / Esc / click-away, blank rejection, the checkbox / `+` / delete
non-triggers, all four task types plus completed tasks, id/`createdAt`/completion preservation,
today-vs-past History, the failed-save rollback and toast, cross-window sync, and zoom 1 / 0.5 /
0.25 (the 25 % panel end) — run twice, once as the Dashboard and once as the Desktop Widget Panel.

## Desktop Visibility Mode — the panel never floats over other apps

**Behaviour (strict Desktop-Only):** the panel is shown **only while the Windows desktop really is
in the foreground**. The moment any ordinary application window takes the foreground — Edge,
Chrome, Word, WeChat, CMD, Explorer, or a maximised/full-screen app — the panel hides. `Win+D` (or
minimising everything) brings it straight back. It is never `alwaysOnTop` and never appears above
another app.

The policy is **conservative**: if the desktop state cannot be positively confirmed, the panel
hides. Hiding a widget is always preferable to letting it float over somebody's application.

### Why not WorkerW/SetParent

The previous approach re-parented the panel HWND into the Windows desktop layer. Measured on
a real machine it was unreliable:

* `SetParent()` is a **silent no-op on `WS_POPUP` windows** (Electron `frame:false`), so the
  reparent never actually happened.
* `SHELLDLL_DefView`'s parent is usually **`Progman`**, whose children render *behind* the
  wallpaper layer — i.e. invisible.

That code is **removed**: there is no `SetParent`, no WorkerW/Progman lookup, no `WS_CHILD`
switching, no desktop-parent coordinate calibration, no Explorer rebinding watchdog.

### How it works now

The panel stays an ordinary top-level window
(`frame:false`, `transparent:true`, `alwaysOnTop:false`, `skipTaskbar:true`,
`showInactive()` so it never steals focus). It is never re-parented, never raised and never
given focus.

`electron/desktop-layer.js` answers **"is the desktop in front?"** from several Windows signals,
never from one raw HWND and no longer from an area-ratio heuristic:

1. **`GetForegroundWindow()` is classified** — never trusted as a bare handle:
   * **the desktop** — `GetShellWindow()`, `GetDesktopWindow()`, or a window whose class (or
     parent/owner chain) is `Progman` / `WorkerW` / `SHELLDLL_DefView` / `SysListView32`.
     *This is what makes `Win+D` work:* minimising everything really does give the desktop
     the foreground.
   * **our own windows** — the panel, the Dashboard, the settings window (matched by HWND and by
     the whole parent chain, so renderer children count too).
   * **shell chrome** — `Shell_TrayWnd`, `Shell_SecondaryTrayWnd`, `Windows.UI.Core.CoreWindow`,
     `XamlExplorerHostIslandWindow`, `ForegroundStaging`, … (also hides the panel).
   * **an application** — anything else with a class.
   * **unknown** — no class / no HWND → hide.
2. **The top-level z-order is walked from the top down to the panel.** Any real application window
   *in front of* the panel (or the Dashboard in front of it) is a hard blocker, whatever the
   foreground says. This is the "never float over an application" guarantee, and it replaced the
   old overlap-ratio test.
3. `Win32` facts are enriched with **DWM cloaking** (other virtual desktop / suspended UWP),
   `IsWindowVisible`, `IsIconic`, owner and `WS_EX_TOOLWINDOW` / `WS_EX_NOACTIVATE`, so tooltips,
   tray icons, menus, owned popups and helper windows can never be mistaken for an application.

| Situation | Action |
| --- | --- |
| the desktop is in the foreground | **show** (`showInactive()`) |
| any application, shell chrome, or unknown state is in the foreground | **hide** |
| the Dashboard window is in the foreground | **hide** |
| the panel-settings window is in the foreground | **show** (keeps the Panel Size/Width preview live) |
| the panel itself has focus (checkbox / Add / Delete / typing / dragging) | **keep** — neither shows nor hides |
| any real window sits in front of the panel (z-order) | **hide** |
| detection unavailable, or a state that cannot be read | **hide** (conservative fallback) |

**Timing.** The poll runs every **150 ms**. A **hide is applied on the first tick** so the panel can
never linger over an application; a **show waits for two identical readings** (~300 ms) so a focus
hiccup cannot make it flicker. `showInactive()` / `hide()` are only ever called when the committed
state actually changes, so there are no repeated calls and no focus stealing. Switching away from
the panel — even mid-drag, or while a settings slider is being dragged — always hides it.

**Deliberately not used:** `SetParent` / WorkerW re-parenting, `alwaysOnTop`, `moveTop()`,
`focus()`, and `window blur → hide` (which breaks clicking the panel's own widgets).

### Special cases handled

* **Dashboard window** — counted as an application: it is a blocker when it is in front of the
  panel, and its being focused hides the panel. Minimise/close it and the panel comes back.
* **Settings window** — its own window, deliberately *not* a blocker, and focusing it **shows** the
  panel so the size/width sliders can be judged live. (Opening it from the tray therefore brings
  the panel back, even though clicking the tray itself hides it.)
* **Dragging the panel** — the renderer still signals `panel:drag-start` / `panel:drag-end` for the
  debug report, but dragging **no longer suspends detection**: switching to another app mid-drag
  hides the panel immediately.
* **At login** — the panel is **created hidden** and the first evaluation decides.
* **If `koffi` is unavailable** (or a Win32 call fails) — the panel is **kept hidden** rather than
  shown, and the debug dump records the exact load error. Turn the tray's *Pin to Desktop* toggle
  OFF to use the panel as a normal window in that case.

### Tray toggle

*Pin to Desktop (hide while apps are in front)* — **ON** = strict Desktop-Only visibility,
**OFF** = stop the automatic show/hide and go back to plain Electron window behaviour
(the panel simply stays where you put it).

### Diagnostics — `Desktop Layer Debug`

Tray → **Desktop Layer Debug** writes a report to `D:\DSH\desktop-layer-debug.txt`
(falls back to `%APPDATA%\Productivity\`) and shows the path. It takes a **fresh reading** first, so
the dump always describes the live state. It contains:

* **Desktop Mode / detection availability** — ON/OFF, and the load error when native detection is
  unavailable (which now means "the panel is kept hidden")
* **PANEL** — HWND, visible/hidden, rect, tracked DIP position, z-order walk depth
* **CURRENT DECISION** — the action (`SHOW` / `HIDE` / `KEEP`), the machine-readable code
  (`desktop-foreground`, `app-foreground`, `dashboard-foreground`, `window-in-front`,
  `panel-focused`, `unknown-foreground`, `detection-unavailable`, …) and a plain-English reason
* **last switch** — timestamp and reason of the most recent real visibility change
* **FOREGROUND WINDOW** — HWND, class, title, **process name and pid**, rect, visible/minimized/
  maximized/cloaked/owner, the parent chain, and **which kind it was classified as**
* **WINDOWS IN FRONT OF THE PANEL** — every hard blocker with HWND, class, title, kind, rect,
  overlap area and maximized state
* **OWN WINDOWS** — panel, Dashboard and settings HWNDs with their visibility
* **STATE MACHINE** — committed state, poll interval, show-confirmation ticks, hide latency,
  drag/settings flags
* **POLICY** — the full show/keep/hide rule set, and the list of banned techniques

## Headers

`Today` and `Date` headers use **exactly the same typography class** (`card-title`):
same font-family, size, weight (600), line-height, header height, vertical centering.
Only the text and the header background colour differ
(`Today` `#E8E7F8`, `Date` `#F7D9DC`).

## Quitting / managing

The panel has no title bar (by design). Use the **tray icon**:

* **Panel Size: NN% · Width: NN%** — shows the current values
* **Panel Settings…** — opens the slider window
* **Open Dashboard** (or double-click the tray icon)
* **Reset Panel Position** — re-snaps the panel to the top-right of the screen
* **Quit**

## Data sharing

The desktop panel and the Dashboard window are two windows of the *same* Electron app and
therefore share **one** `localStorage`: tasks, completion state, widget order, hidden
widgets and every other setting stay in sync instantly (the added `storage` listener
re-renders the other window).

> The standalone **browser** dashboard (`file:///D:/DSH/index.html` opened in Chrome/Edge)
> keeps its own browser-profile storage, so it is a separate copy of the data. Everything
> inside the desktop app is shared.

## Saved state

`%APPDATA%\Productivity\panel-window.json`

* `panel`: `{ x, y }` — the **whole panel** desktop position only (never per-card
  coordinates; width/height are derived from the settings).
* `scale`: number, e.g. `0.63` for 63 % Panel Size.
* `width`: number, e.g. `0.82` for 82 % Panel Width.
* `pinToDesktop`: boolean — keep the panel bound to the Windows desktop layer.
* `autostart`: boolean.

`localStorage` keys:

* `todo.widgetOrder` / `todo.hiddenWidgets` — used by the web Dashboard, exactly as before.
* `todo.widgetColumns` — **desktop panel only**: `{ left: [...ids], right: [...ids] }`, the
  two-column masonry arrangement. The desktop panel never rewrites `todo.widgetOrder`, so
  the web Dashboard's own order is untouched.

---

## Verification status

Verified on this machine:

* `node --check` on `script.js` and every file in `electron/`, plus balanced CSS braces.
* `node test-rollover.js` (18 assertions, cross-day reset) and `node test-subtasks.js`
  (22 assertions) — both pass.
* `npm run release` / `npm run pack` / `npm run dist` — **all succeed**.
  `release\Productivity-Setup-1.0.0.exe` (76.3 MB, NSIS installer),
  `release\Productivity-Portable-1.0.0.exe` (76.0 MB, portable) and
  `release\win-unpacked\Productivity.exe` (263 MB unpacked, `ProductName: Productivity`).
  The installer, the portable exe and the app exe all carry the **same** app icon
  (verified by extracting it back out), and `resources\app.asar` holds `index.html` /
  `style.css` / `script.js` / `electron/**` / `calendar/**` / `history/**`.
* `node test-package.js` — **77 checks** on the built artefacts: required assets present, the native
  dependency unpacked *and actually loadable from the package* (a real `user32` call), only Windows
  native binaries shipped, **no developer data** (tasks / History / config / debug dumps / backups /
  dev tooling / `.lnk`), no `D:\DSH` / `localhost` / user paths in any shipped file, user data in
  the per-user directory, autostart opt-in, and the NSIS/shortcut/uninstall settings.
* The desktop shortcut `Productivity.lnk` exists on the Desktop, points at the packaged
  `dist\win-unpacked\Productivity.exe` with **no arguments** (⇒ panel **and** full Dashboard),
  working directory `dist\win-unpacked`, icon `electron\icon.ico`.
* The app icon is genuinely embedded in all three artifacts — extracting it back out with
  `Icon.ExtractAssociatedIcon()` returns the supplied artwork (identical hash for the unpacked
  exe, the installer and the portable exe) rather than the stock Electron icon.

`electron/desktop-layer.js` is **unit-tested exhaustively and smoke-tested against the live
Windows session**:

* `node test-desktop-visibility.js` — **112 assertions**. The policy
  (`classifyWindow` / `decideDesktopVisibility` / `stepVisibility`) is pure, so every acceptance
  scenario is exercised for real: desktop foreground → show; Edge/Chrome/Word/WeChat/CMD/Explorer
  foreground → hide; maximised app → hide; Alt+Tab → hide; back to the desktop → show; panel focus
  (checkbox / Add / Delete / drag) → keep; switching app mid-drag → hide; Dashboard focus → hide;
  detection unavailable → hide; and 20 desktop⇄app cycles with **zero** ticks where the panel was
  left visible over an application. It also asserts the window flags and that `SetParent` /
  `alwaysOnTop` / `moveTop` / the old area-ratio heuristic are absent from the source.
* The **live** half of that suite runs real Win32 calls on this machine: it enumerated **508
  top-level windows**, confirmed the shell window and all six real `WorkerW` hosts classify as the
  desktop, confirmed **no ordinary application is ever misclassified as the desktop**, confirmed 9
  real helper/tray windows (`tooltips_class32`, `SystemTray_Main`, `ForegroundStaging`, …) are never
  treated as blockers, resolved the live foreground process (`msedge.exe`) and walked the real
  z-order.

Use tray → **Desktop Layer Debug** to dump the live decision if anything looks off, or turn off
*tray → Pin to Desktop* to compare.

**Not verifiable from here:** the Electron GUI cannot be launched in this environment (Chromium
aborts with `FATAL:platform_channel.cc(83) Check failed: 拒绝访问` because the sandbox blocks named
pipes). So the actual **panel show/hide behaviour inside Electron was NOT tested end-to-end** —
what is verified is the decision policy (unit tests) and the Win32 fact-gathering (live). The
acceptance list (Win+D, Edge, Alt+Tab, 20× switching) still has to be confirmed by hand on the
desktop; the debug dump makes that quick. The rendered panel, scaling sliders, dragging and tray
menu were likewise not visually confirmed. Launch with `npm start` and check.

**Icon source:** the app icon is generated from `icon-source.png` (the reference artwork,
1296×1214) which is kept in the project root so `npm run icon` can be re-run at any time. The
pipeline removed 44.8 % of the canvas as background, found 976×984 of artwork at (158,153) and
cropped to a 1062 px square. The reference has a near-white background *and* a soft drop
shadow, so the removal threshold was verified not to leak into the (also near-white) tile, and
the shadow is deliberately kept — it is part of the supplied artwork. All four small sizes
(16/24/32/48 px) were inspected at 8× magnification and stay legible: the blue/purple/grey
checkbox dots and the green leaf are still distinguishable at 16 px, and that entry is 89.1 %
opaque, i.e. the transparent corners survive to the smallest size.

To swap in different artwork, replace `icon-source.png` and re-run `npm run icon` then
`npm run pack` / `npm run dist`. To reset to the original generated placeholders instead, run
`npm run icons`.
