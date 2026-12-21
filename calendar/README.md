# Calendar — Sidebar + month view with verified LME / China holidays

Part of the same Electron app as the productivity Dashboard. Everything here is additive:
the five Dashboard widgets, the Desktop Widget Panel, Panel Size/Width, Desktop Visibility
Mode and all task data are untouched.

```
┌──────────────┬──────────────────────────────────────────────┐
│  ▣  Calendar  │  October 2026        [All│LME│China]  ‹ Today ›│
│  ▦  Dashboard │ ┌───────────────────────────────┬──────────┐ │
│              │ │ Mon Tue Wed Thu Fri Sat Sun   │  Fri     │ │
│              │ │ …                             │   9      │ │
│              │ │       1   2   3   4           │ October  │ │
│              │ │       🇨🇳 National Day        │ 9, 2026  │ │
│              │ └───────────────────────────────┴──────────┘ │
└──────────────┴──────────────────────────────────────────────┘
   collapsible            month grid + day inspector
```

* **Sidebar** — fixed-width, light grey, hairline separator, rounded selection, macOS-style.
  Two items only (`Calendar`, `Dashboard`); the selected one gets a light grey background.
  The toggle collapses it to **icons only** (with tooltips) and the state is remembered.
* **Calendar** — Apple-Calendar-style month grid, **Monday → Sunday**, always six weeks so the
  height does not jump. Prev / next / **Today**, unlimited cross-year browsing, the current
  day highlighted with the app accent, adjacent-month days dimmed.
* **Day inspector** — click any day for its holiday names, region, and whether the market is
  closed / the day is a public holiday / a makeup workday — plus the exact source of that
  year's data.
* **Filter** — `All` / `LME` / `China`, remembered across restarts.

Nothing in the Calendar reads `todo.*` keys, and the Dashboard never reads `ui.*` keys, so the
two never interfere.

---

## Data: files, sources and coverage

The source of truth is one JSON file **per region per year**:

```
calendar/data/lme-2024.json     calendar/data/china-2024.json
calendar/data/lme-2025.json     calendar/data/china-2025.json
calendar/data/lme-2026.json     calendar/data/china-2026.json
```

`npm run holidays` validates them and generates the bundled `calendar/holidays-data.js`
(see *Why generated* below).

| Region | Year | What is covered | Official source |
| --- | --- | --- | --- |
| **LME** | 2024 | 8 market closures + 2 early closes (24 & 31 Dec) | LME Clear Member Circular **23-044** *"LME Clear Calendar 2024-2025"*; early closes from LME Notice **24/249** *"LME Non-Business Days for the remainder of 2024 and for 2025"* |
| **LME** | 2025 | 8 market closures | Circular **24-038** *"LME Clear Calendar 2025-2026"*, confirmed identically by Circular **23-044** and by Notice **24/249** (three official documents agreeing) |
| **LME** | 2026 | 8 market closures | Circular **24-038** *"LME Clear Calendar 2025-2026"* (28 Nov 2024) |
| **China** | 2024 | 28 holiday days + 8 makeup workdays | 国务院办公厅关于2024年部分节假日安排的通知 (25 Oct 2023) |
| **China** | 2025 | 28 holiday days + 5 makeup workdays | 国务院办公厅关于2025年部分节假日安排的通知 (12 Nov 2024) |
| **China** | 2026 | 33 holiday days + 6 makeup workdays | 国务院办公厅关于2026年部分节假日安排的通知 (4 Nov 2025) |

Each JSON file records `source.name`, `source.url`, `source.publisher` and
`source.retrieved`, and the UI shows them in the day inspector — so any date can be traced
back to the document it came from.

### How the LME dates were derived (important)

The LME Clear calendars code every non-standard day:

| Code | Meaning | Treated as a holiday? |
| --- | --- | --- |
| `X` | "LME Clear and LME are closed" | **yes** |
| `Y` | "UK Bank Holiday. LME Closed" | **yes** |
| `O` | US bank holiday — LME **is open** (non-LME Prompt Day only) | **no** |

So the LME holiday list is **not** a copy of the UK bank holiday list, and it is not a copy of
the US one either: Martin Luther King Day, Presidents' Day, Juneteenth, US Independence Day,
US Labour Day, Columbus Day, Veterans Day and Thanksgiving are all `O` days on which the LME
trades, and they are deliberately excluded. `test-calendar.js` asserts this explicitly for all
three years.

(For 2024 the resulting LME closure set happens to coincide with the England & Wales bank
holidays — but that is what the official document says, not something inferred from it. The
two lists do not coincide in every year.)

### What is deliberately *not* in the data

Nothing here is extrapolated. The following are absent on purpose:

* **LME early closes for 2025 and 2026.** LME publishes these in its annual "Non-Business
  Days" notice. The 2024/2025 notice was retrieved and its early closes are included; the
  2026/2027 notice returns HTTP 403 to non-browser clients, so no 2026 early-close dates are
  asserted. The Calendar simply shows no early-close marker for 2026.
* **Any year from 2027 onwards.** No notice has been published, so the UI prints
  **`Not yet announced`** and shows no markers. It never predicts.
* **Chinese regional/ethnic holidays** (广西三月三, 新疆古尔邦节, 云南泼水节, …). These are not
  part of the State Council's national notice.
* **2025 Mid-Autumn as a separate entry.** The 2025 notice merged National Day and Mid-Autumn
  into a single 1–8 October block and never states Mid-Autumn's own Gregorian date, so it is
  recorded as the merged block rather than split apart.

Years with no data file behave correctly: a past year says *"No verified … data is bundled for
&lt;year&gt;"*, a future year says *"Not yet announced"*, and either way the grid still renders
and the app still works.

---

## Updating the data

```powershell
# 1. add or edit the annual file(s)
#    calendar/data/lme-2027.json   /   calendar/data/china-2027.json
# 2. validate + regenerate the bundle
npm run holidays          # or: npm run holidays:check   (validate only, writes nothing)
# 3. reload the Dashboard
```

The validator refuses to build on bad input: unknown region, a `year` that disagrees with the
filename, a missing `source`, an impossible date (`2026-02-30`), or a date that belongs to a
different year. It warns about missing `source.url` / `source.retrieved` and duplicate dates.

JSON shape:

```jsonc
// calendar/data/lme-YYYY.json
{
  "region": "LME", "regionLabel": "LME Holidays", "year": 2026, "verified": true,
  "source": { "name": "…", "url": "…", "publisher": "…", "retrieved": "YYYY-MM-DD", "notes": "…" },
  "closures":    [ { "date": "2026-01-01", "name": "New Year's Day", "code": "X" } ],
  "earlyCloses": [ { "date": "2026-12-24", "name": "Christmas Eve", "note": "…" } ]
}

// calendar/data/china-YYYY.json
{
  "region": "China", "regionLabel": "China Holidays", "year": 2026, "verified": true,
  "source": { "name": "…", "url": "…", "publisher": "…", "retrieved": "YYYY-MM-DD", "notes": "…" },
  "holidays":        [ { "date": "2026-10-01", "name": "National Day", "nameZh": "国庆节", "festival": "National Day" } ],
  "makeupWorkdays":  [ { "date": "2026-10-10", "for": "National Day" } ]
}
```

### Why `holidays-data.js` is generated instead of loading the JSON

The Dashboard also runs straight from disk (`file:///D:/DSH/index.html`). Under `file://` a
`fetch()` of a local `.json` is blocked by the browser (opaque origin), so the Calendar would
silently come up empty. A plain `<script>` that assigns a global works from `file://`, from a
local web server and from inside the packaged Electron asar — and needs no network.

**The Calendar performs no network request at all**, so it cannot fail to open because of a
network problem, and it works fully offline.

---

## Files

| File | Purpose |
| --- | --- |
| `calendar/calendar.js` | Sidebar navigation + month grid + day inspector. No-ops in the Desktop Widget Panel. |
| `calendar/holidays-data.js` | **Generated** bundle (`npm run holidays`). |
| `calendar/data/*.json` | Hand-maintained per-year data with full provenance. |
| `scripts/build-holiday-data.js` | Validator + bundle generator. |
| `test-calendar.js` | 154 assertions: data integrity, locked official date sets, render path (via a dependency-free DOM shim), filter behaviour, and Desktop Panel isolation. |

## Running it

```powershell
cd /d D:\DSH
npm start              # Electron: Dashboard + desktop panel; click "Calendar" in the sidebar
```

Or simply open `index.html` in a browser — the sidebar and Calendar work there too.

Tests: `npm test` (rollover + subtasks + calendar).
