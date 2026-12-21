# History — per-day record of every task

A new Sidebar module (`Sidebar → History`) beside `Calendar` and `Dashboard`. It shows what was
actually recorded on each past day, and lets you add and edit records for any day.

Everything is additive: the Dashboard, the five Widget cards, the Calendar, the desktop Widget
Panel, Panel Size/Width, Desktop Visibility Mode and the existing task lifecycle are untouched.

```
┌──────────────┬──────────────────────────────────────────────────────────────┐
│  ▣  Calendar  │  History      [Search History]   October ▾ 2026 ▾  Export …  │
│  ▦  Dashboard │ ┌──────────────────────┬───────────────────────────────────┐ │
│  ◷  History   │ │ Mon Tue Wed … Sun    │ Saturday, October 10, 2026    ⋯   │ │
│              │ │  1   2   3   4   5   │ TODAY                             │ │
│              │ │      •   •   •       │  ☐ Alpha open                     │ │
│              │ │  6   7   8   9  10   │  ☐   child step                   │ │
│              │ │              •(today)│  ☑ Beta done        Completed at … │ │
│              │ │        • = status    │ THIS MONTH / GOALS 🍃             │ │
│              │ └──────────────────────┴───────────────────────────────────┘ │
└──────────────┴──────────────────────────────────────────────────────────────┘
   40 % calendar, fixed        60 % day detail, scrolls on its own
```

---

## Layout

* **Wide windows (≥ 1121 px)** — month calendar on the left at exactly **40 %**, day detail on
  the right at **60 %**. The calendar is `position: sticky` (stays put) and the task list has its
  own `max-height` + `overflow-y` so **only the right column scrolls**.
* **Narrow windows (≤ 1120 px)** — the two stack (calendar above, detail below) with natural page
  scrolling, so there is never a nested scrollbar.
* No completion rate, no counts, no stat cards, no progress bar, and no LME/China holidays.
* Month and year are two jump selectors — there are no prev/next month arrows.
* `?mode=widget` hides the whole module and `history/history.js` returns immediately, so the
  desktop panel is unaffected.

## Status dot

One small dot under each date:

| Colour | Meaning |
| --- | --- |
| green `#80BEA5` | Today and/or This Month has tasks **and all of them are complete** |
| pink `#E5A6AF` | Today or This Month has at least one **open** task |
| grey `#D2D2D2` | neither Today nor This Month has any task — **including days with only Goals activity** |

Goals and subtasks never influence the dot. Dots are recomputed from the store on every render,
so adding / completing / renaming / deleting updates them immediately.

## Day detail

Sections in the original widget order — **Today**, **This Month**, **Goals 🍃** — with subtasks
nested under their parent (one level only).

* Tasks keep their original order; completed tasks and completed subtasks **stay in place with a
  strikethrough** — nothing disappears and there is no Completed block.
* Rows are deliberately minimal: checkbox, name, and the `+` / delete buttons.
* A day with no records still shows all three sections and their `Add` entries, so past days can
  be filled in by hand.
* **Future dates are browsable but read-only**: checkboxes, `+`, delete, `Add` and the `···` menu
  are all disabled.

## Editing

| Action | Interaction |
| --- | --- |
| Add task | `Add` per section; `Enter` saves, `Esc` cancels |
| Rename | click the task / subtask text; `Enter` saves, `Esc` cancels, **clicking elsewhere discards** the draft (no drafts are ever kept) |
| Toggle complete | checkbox |
| Delete task / parent | `···`-free trash button → **confirmation dialog** (subtasks go with it) |
| Delete subtask | trash button, **no confirmation** |
| Add subtask | the `+` on the parent; `Enter` saves and keeps the field open, `Esc` cancels |
| Reorder | press and hold (~160 ms) then drag — a plain click still edits the text |

Drag is restricted by construction: each category is its own Sortable list, and **each parent's
subtask list is a separate Sortable group**, so cross-category and cross-parent drops are
impossible. Order is stored per date, so every day keeps its own arrangement.

For **today**, the ordering is written back to the Dashboard as well (the Dashboard sorts by
`createdAt`, so that field is re-stamped in the new order). That satisfies "today's order matches
the Dashboard" while past days stay independent.

No extra keyboard shortcuts and no Undo, as specified.

## Start and completion times

Every task and subtask carries `createdAt` (its first creation) and `completedAt` (its last
completion). Both are **real epoch timestamps**, converted to local time only for display.

* `createdAt` is set once and then **never changes** — not on a rename, not on a re-order, not
  when the day rolls over. That is what lets a repeating *This Month* task keep its original
  start date on every day it appears.
* `completedAt` is written when the task is completed, **cleared** when it is un-completed, and
  **updated** when it is completed again.
* Stable ids are kept: every record has its `id`, every subtask also has `parentId`, and records
  carry `taskType` (`today` / `daily` / `ongoing`).

### Two shapes of time — and why

| Shape | Written when | Rendered as |
| --- | --- | --- |
| `createdAt` / `completedAt` (epoch ms) | the moment is happening now — you are looking at the day it occurred | the full date, plus `Completed at 14:35` on hover |
| `createdDate` / `completedDate` (`YYYY-MM-DD`) | you are **back-filling a past day** | just the date |

Back-filling has no clock time to record, so none is invented. "Allow setting the actual
start / completion date" needs no extra UI: **you add the task to the day it started, and tick it
on the day it finished** — that day is recorded as the real date.

If a record has no time in either shape, the search result shows **`Unknown`**. The day a record
first appears in History is *never* used as a substitute creation date, and neither is the day
this feature was added.

---

## Where the data lives

`localStorage["todo.history"]` — a **new key**. The existing `todo.ongoing` / `todo.daily` /
`todo.today` / `todo.lastDate` keys, task ids and task types are untouched, so existing data keeps
working and nothing is migrated.

```jsonc
{
  "version": 1,
  "createdAt": 1760000000000,
  "lastSeenDate": "2026-10-10",
  "days": {
    "2026-10-10": {
      "date": "2026-10-10",
      "today":   [ { "id": "…", "text": "…", "completed": false, "taskType": "today",
                     "createdAt": 1760000000000,          // real time (or createdDate)
                     "completedAt": 1760000000000,        // real time (or completedDate)
                     "subtasks": [ { "id": "…", "text": "…", "completed": true,
                                     "parentId": "…", "taskType": "today",
                                     "completedAt": 1760000000000 } ] } ],
      "daily":   [],
      "ongoing": [],
      "initialized": true,
      "updatedAt": 1760000000000
    }
  }
}
```

History records are **deep copies** — never references to the live Dashboard tasks — so editing
History can never mutate the Dashboard, and vice versa.

### Persistence rules

* Every mutation is a **read-modify-write**: the store re-reads the newest value from storage,
  applies the change, writes it, and **reads it back to verify**. Two windows editing at the same
  time therefore build on each other instead of clobbering.
* Only a verified write counts as success. On failure the previous data is still intact (it was
  never overwritten), the UI re-reads and reverts, and you get the toast
  `Couldn't save changes. Please try again.`
* When a History write for *today* fails, the Dashboard change that accompanied it is rolled back
  too, so the two never drift apart.
* If `todo.history` exists but cannot be parsed, the store **refuses to write at all** rather than
  risk destroying it — the existing payload is left byte-for-byte untouched.

---

## What gets recorded

History starts on the day it is first enabled. It never invents the past.

**First enable** — today's complete Today list and complete This Month list are recorded.
**Goals are not imported.**

**Afterwards**

* *Today / This Month* — every add, complete, rename and delete is synced to today's record in
  real time, including tasks that are still open.
* *Goals* — a Goal is recorded to today **only when something happens to it** (added, renamed,
  completed, or a subtask changes). Other Goals that were not touched that day are not recorded.
* *Subtasks* — completing one still removes it from the Dashboard (existing behaviour), but
  **History is written first**: the completion time and the complete record are persisted and
  verified *before* the subtask is taken out of the Dashboard, so the record can never be lost.
  It is then kept, marked completed, under its parent. This works because completion and deletion
  are reported on **separate hooks** — the store never has to guess which one happened.
* *Deleting* a task in the Dashboard removes the matching record from today's History. There is no
  "deleted" tombstone.

## Cross-day

The app uses the local Windows date and rolls over at `00:00`. It also rolls over while running
(the Dashboard's existing 60-second / visibility check triggers it).

Order of operations on rollover:

1. Yesterday's record is already saved live and is **never rewritten**.
2. Completed-and-vanished subtasks stay in yesterday's record.
3. The existing Dashboard cross-day logic runs unchanged.
4. History initialises the new day from the Dashboard's post-rollover state.

Guarantees: a day is only ever snapshotted **once** (a cleared day stays cleared, and a day the
clock rolled back onto keeps its manual edits), yesterdays are never overwritten, ids are never
duplicated, and completion state is not inherited across the boundary (yesterday keeps its
completed tasks, today starts from the reset state).

## Clear Day

`···` in the top-right of the day panel → `Clear Day`, with a confirmation dialog. It empties all
three categories and their subtasks for the selected date only.

* It never touches the Dashboard — clearing today leaves your current tasks alone.
* The cleared day is marked initialised, so the next sync **cannot resurrect** what was cleared.
  New Dashboard activity after the clear is recorded normally.
* No Undo.

## Search

`Search History` is a case-insensitive keyword search over **every** task and subtask in History —
Today, This Month, Goals 🍃 and all subtasks, including subtasks that were completed and therefore
disappeared from the Dashboard.

Results are **grouped by stable id**, so a task that appears on many days is one row, not many.
Two different tasks that happen to share a name stay separate. A subtask row also names its parent.

```
┌──────────────────────────────────────────────────────────────┐
│  Monthly report                              [ Completed ]   │
│  This Month                                                  │
│  Started Sep 1, 2026   Completed Sep 2, 2026                 │
├──────────────────────────────────────────────────────────────┤
│  Goal step                                   [ Completed ]   │
│  Subtask · in Monthly report                                 │
│  Started Unknown       Completed Sep 3, 2026                 │
└──────────────────────────────────────────────────────────────┘
```

| Field | Value |
| --- | --- |
| Task Name | the **newest** recorded name, so a rename shows up and an old name does not come back from an older day |
| Category | `Today` · `This Month` · `Goals 🍃` · `Subtask` |
| Parent Task | subtasks only |
| Started | the earliest known `createdAt` / `createdDate`, else **`Unknown`** |
| Completed | the latest real completion date, else `In Progress` |
| Status | `Completed` / `In Progress` |

**Status is decided against the live Dashboard** whenever the task still exists there. That is what
stops a repeating *This Month* task from being reported as permanently finished just because one
day's instance was ticked: if it is open today, it reads `In Progress` no matter how many times it
was completed before. A task that has left the Dashboard (a Today task finished earlier, a
completed subtask) is reported from its History records.

Clicking a result closes the panel, jumps the calendar to that month/year, selects the date and
renders its full record. The jump goes to the **most recent** day the task appears on.

Matching is against the displayed (newest) name only, so what you see is what matched. No
statistics, charts or timelines.

## Export / Import

**Export History** downloads `productivity-history-YYYY-MM-DD.json` containing only History —
never current Dashboard tasks, widget layout or settings.

```jsonc
{ "format": "productivity-history", "version": 1, "exportedAt": "…", "days": { … } }
```

**Import History** is a smart merge, never a replace:

1. The file is validated first (format, version, every date key, task/subtask ids, duplicate ids,
   text types). Problems are listed and nothing is written.
2. A preview reports how many days / tasks / subtasks would be added and how many duplicates
   would be skipped.
3. Only after you confirm does it merge: missing days are added whole, missing tasks are appended,
   and anything whose id already exists locally is **skipped** so local edits always win.
4. The merged result is built in memory and written in a single verified write — a failed save
   leaves the original data completely unchanged. The local store is never overwritten wholesale.

---

## Files

| File | Purpose |
| --- | --- |
| `history/history-store.js` | Data layer + recording engine. **Loaded in both windows** (the widget panel records too, even though it shows no History UI). Also self-bootstraps today's record. |
| `history/history.js` | The UI: sidebar view, month calendar + dots, day detail, editing, drag, search, export/import. No-ops in the desktop panel. |
| `test-history.js` | 189 assertions: day init, live sync, subtask complete-vs-delete, Goals rules, dots, cross-day, Clear Day, clock rollback, failed writes, multi-window writes, reorder, search aggregation + start/completion times + status rules, export/import validation + merge + rollback. |

Changes to existing files are deliberately minimal:

* `script.js` — a `historyHook()` funnel plus 7 one-line calls at the existing mutation points
  (daily checkbox, today checkbox, subtask complete, subtask delete, subtask add, addTask,
  confirmDelete) and one on cross-day; `addTask` now returns the created task; a
  `window.DashboardBridge` exposing references the History UI needs. All hooks no-op when History
  is absent, so behaviour is unchanged.
* `calendar/calendar.js` — `setView`/`readView` now resolve the target from the panels actually
  present instead of hardcoding two views. Nothing about the Calendar itself changed.
* `index.html` — one Sidebar item, one view panel, one dialog, two script tags.
* `style.css` — a `History view` section reusing the existing tokens and the
  `.todo-item` / `.subtask-*` / `.add-*` components, plus one widget-mode guard.

## Running

```powershell
cd /d D:\DSH
npm start          # Sidebar → History
npm test           # rollover + subtasks + calendar + history
```

The page also works when `index.html` is opened directly in a browser (its own storage, no
Electron sync — same as the rest of the app).
