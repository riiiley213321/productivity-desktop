"use strict";

/**
 * History module tests.
 *
 * Runs history/history-store.js against a fake window (localStorage +
 * DashboardBridge) with an injectable clock, and simulates the Dashboard's own
 * mutations exactly the way script.js does — through the same hooks.
 *
 * Covers: day initialisation, live sync, subtask complete-vs-delete, Goals
 * rules, cross-day rollover, Clear Day, clock rollback, multi-window writes,
 * dot colours, search, reorder, export/import validation + merge + rollback.
 */

const fs = require("fs");
const path = require("path");

const STORE_SRC = fs.readFileSync(path.join(__dirname, "history", "history-store.js"), "utf8");

let pass = 0;
let fail = 0;

function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log("  PASS " + name);
  } else {
    fail++;
    console.log("  FAIL " + name + (extra ? "  → " + extra : ""));
  }
}

function section(title) {
  console.log("\n=== " + title + " ===");
}

/* ==========================================================================
   Harness: a fresh fake browser per scenario
   ========================================================================== */

function makeStorage(opts) {
  const map = new Map();
  return {
    map,
    failWrites: !!(opts && opts.failWrites),
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (this.failWrites) throw new Error("QuotaExceededError (simulated)");
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    raw(k) {
      return map.has(k) ? map.get(k) : null;
    },
    poke(k, v) {
      map.set(k, v);
    },
  };
}

let idSeq = 0;

function makeEnv(opts) {
  const storage = makeStorage(opts);
  const env = {
    storage,
    now: Date.UTC(2026, 9, 9, 12, 0, 0), // 2026-10-09 local-ish; set below
  };
  // Use a local-time base so dateString() lines up with the fake clock.
  const base = new Date(2026, 9, 9, 12, 0, 0);
  env.now = base.getTime();

  const dash = {
    data: { today: [], daily: [], ongoing: [] },
    saveType() {},
    renderSection() {},
    renderAll() {},
    refresh() {},
    todayString() {
      const d = new Date(env.now);
      const p = (n) => (n < 10 ? "0" : "") + n;
      return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
    },
    genId() {
      idSeq += 1;
      return "id" + idSeq;
    },
  };
  env.dash = dash;

  const win = {
    localStorage: storage,
    DashboardBridge: dash,
  };
  new Function("window", STORE_SRC)(win);
  env.store = win.HistoryStore;
  env.store.setClock(() => env.now);
  env.win = win;

  // The store bootstraps on load (as it does in the real app, where script.js has
  // already populated `data`). Tests build their dashboard state afterwards, so
  // start from a clean store and let each scenario call bootstrap() itself.
  storage.map.clear();

  return env;
}

/** Move the fake clock to a local date/time. */
function setDay(env, y, m, d, hour, minute) {
  env.now = new Date(y, m - 1, d, hour == null ? 12 : hour, minute == null ? 0 : minute, 0).getTime();
}

/* --- Dashboard mutation simulations (mirror script.js) --- */

function dashAdd(env, type, text) {
  const t = {
    id: env.dash.genId(),
    text,
    completed: false,
    createdAt: env.now,
    type,
    subtasks: [],
  };
  env.dash.data[type].push(t);
  env.store.Hooks.onTaskAdded(type, t);
  return t;
}

function dashToggle(env, type, task, completed) {
  task.completed = completed;
  env.store.Hooks.onTaskChanged(type, task);
}

function dashAddSub(env, type, task, text) {
  const sub = { id: env.dash.genId(), text };
  if (!Array.isArray(task.subtasks)) task.subtasks = [];
  task.subtasks.push(sub);
  env.store.Hooks.onSubtaskAdded(type, task, sub);
  return sub;
}

function dashCompleteSub(env, type, task, sub) {
  task.subtasks = task.subtasks.filter((s) => s.id !== sub.id);
  env.store.Hooks.onSubtaskCompleted(type, task, sub);
}

function dashDeleteSub(env, type, task, sub) {
  task.subtasks = task.subtasks.filter((s) => s.id !== sub.id);
  env.store.Hooks.onSubtaskDeleted(type, task, sub);
}

function dashDelete(env, type, task) {
  env.dash.data[type] = env.dash.data[type].filter((t) => t.id !== task.id);
  env.store.Hooks.onTaskDeleted(type, task.id);
}

/** script.js checkNewDay(), then the History rollover hook (same order). */
function crossDay(env, y, m, d) {
  const prev = env.store.todayString();
  setDay(env, y, m, d);

  // 1. daily: keep tasks, reset completion
  env.dash.data.daily.forEach((t) => {
    t.completed = false;
  });
  // 2. today: completed vanish, the rest carry over
  env.dash.data.today = env.dash.data.today.filter((t) => !t.completed);
  env.dash.data.today.forEach((t) => {
    t.date = env.store.todayString();
  });
  // 3. History initialises the new day
  env.store.Hooks.onDayRollover(prev, env.store.todayString());
  return prev;
}

function dayOf(env, date) {
  return env.store.getDay(date);
}

/** Id of the most recently added task — store ops return state, not the record. */
function lastId(env, date, type) {
  const d = dayOf(env, date);
  const list = (d && d[type]) || [];
  return list.length ? list[list.length - 1].id : null;
}

function lastSubId(env, date, type, taskId) {
  const d = dayOf(env, date);
  const t = ((d && d[type]) || []).find((x) => x.id === taskId);
  const subs = (t && t.subtasks) || [];
  return subs.length ? subs[subs.length - 1].id : null;
}

function textOf(list) {
  return (list || []).map((t) => t.text + (t.completed ? "✓" : ""));
}

/* ==========================================================================
   1. First enable
   ========================================================================== */

section("first enable");
{
  const env = makeEnv();
  setDay(env, 2026, 10, 9);

  env.dash.data.today.push(
    { id: "a1", text: "Alpha", completed: false, createdAt: env.now, subtasks: [{ id: "a1s", text: "step" }] },
    { id: "a2", text: "Beta", completed: true, createdAt: env.now, subtasks: [] }
  );
  env.dash.data.daily.push({ id: "b1", text: "Gamma", completed: false, createdAt: env.now, subtasks: [] });
  env.dash.data.ongoing.push({ id: "c1", text: "Goal one", completed: false, createdAt: env.now, subtasks: [] });

  env.store.bootstrap();
  const day = dayOf(env, "2026-10-09");

  ok("first enable records Today's tasks",
    JSON.stringify(textOf(day.today)) === JSON.stringify(["Alpha", "Beta✓"]), JSON.stringify(textOf(day.today)));
  ok("first enable records This Month tasks",
    JSON.stringify(textOf(day.daily)) === JSON.stringify(["Gamma"]));
  ok("Goals are NOT auto-imported on first enable", (day.ongoing || []).length === 0,
    JSON.stringify(textOf(day.ongoing)));
  ok("subtasks are imported as incomplete",
    day.today[0].subtasks.length === 1 && day.today[0].subtasks[0].completed === false);
  ok("a task completed before History existed gets no fabricated time",
    day.today[1].completed === true && day.today[1].completedAt === undefined);

  const before = JSON.stringify(dayOf(env, "2026-10-09"));
  env.store.bootstrap();
  ok("bootstrap is idempotent (no duplication)", JSON.stringify(dayOf(env, "2026-10-09")) === before);

  // a second window bootstrapping the same day must not duplicate anything either
  const win2 = { localStorage: env.storage, DashboardBridge: env.dash };
  new Function("window", STORE_SRC)(win2);
  ok("a second window's bootstrap leaves the day untouched",
    JSON.stringify(win2.HistoryStore.load().days["2026-10-09"]) === before);
}

/* ==========================================================================
   2. Live sync from the Dashboard
   ========================================================================== */

section("live sync (Today / This Month)");
{
  const env = makeEnv();
  setDay(env, 2026, 10, 9);
  env.store.bootstrap();

  const t = dashAdd(env, "today", "First task");
  ok("adding a task appears in today's History", dayOf(env, "2026-10-09").today.some((x) => x.id === t.id));

  dashToggle(env, "today", t, true);
  let rec = dayOf(env, "2026-10-09").today.find((x) => x.id === t.id);
  ok("completing a task syncs to History", rec.completed === true);
  ok("completing records a completion timestamp", typeof rec.completedAt === "number");

  const stamp = rec.completedAt;
  dashToggle(env, "today", t, false);
  rec = dayOf(env, "2026-10-09").today.find((x) => x.id === t.id);
  ok("un-completing clears the timestamp", rec.completed === false && rec.completedAt === undefined, String(rec.completedAt));

  const d = dashAdd(env, "daily", "Monthly thing");
  ok("adding to This Month appears in today's History", dayOf(env, "2026-10-09").daily.some((x) => x.id === d.id));

  dashDelete(env, "daily", d);
  ok("deleting in the Dashboard removes it from History (no tombstone)",
    !dayOf(env, "2026-10-09").daily.some((x) => x.id === d.id));

  // subtle: a completed-then-deleted task is gone too
  const q = dashAdd(env, "today", "Temporary");
  dashToggle(env, "today", q, true);
  dashDelete(env, "today", q);
  ok("a completed task deleted in the Dashboard is gone from History",
    !dayOf(env, "2026-10-09").today.some((x) => x.id === q.id));

  // no duplicate ids
  env.store.syncDashTask("today", t);
  env.store.syncDashTask("today", t);
  const ids = dayOf(env, "2026-10-09").today.map((x) => x.id);
  ok("syncing repeatedly never duplicates a task id", ids.length === new Set(ids).size);
  void stamp;
}

/* ==========================================================================
   3. Subtasks: complete vs delete
   ========================================================================== */

section("subtasks: complete vs delete");
{
  const env = makeEnv();
  setDay(env, 2026, 10, 9);
  env.store.bootstrap();

  const task = dashAdd(env, "today", "Parent");
  const s1 = dashAddSub(env, "today", task, "step one");
  const s2 = dashAddSub(env, "today", task, "step two");

  ok("adding a subtask records it", dayOf(env, "2026-10-09").today[0].subtasks.length === 2);

  dashCompleteSub(env, "today", task, s1);
  let rec = dayOf(env, "2026-10-09").today.find((x) => x.id === task.id);
  const completedSub = rec.subtasks.find((s) => s.id === s1.id);
  ok("a completed subtask is KEPT in History", !!completedSub);
  ok("a completed subtask is marked completed (strikethrough)", completedSub.completed === true);
  ok("a completed subtask keeps its parent relationship",
    dayOf(env, "2026-10-09").today.filter((x) => x.subtasks.some((s) => s.id === s1.id)).length === 1);
  ok("a completed subtask records a completion time", typeof completedSub.completedAt === "number");
  ok("the Dashboard no longer has it", !task.subtasks.some((s) => s.id === s1.id));

  dashDeleteSub(env, "today", task, s2);
  rec = dayOf(env, "2026-10-09").today.find((x) => x.id === task.id);
  ok("a deleted subtask is removed from History", !rec.subtasks.some((s) => s.id === s2.id));
  ok("the completed subtask survives later syncs", rec.subtasks.some((s) => s.id === s1.id && s.completed));

  // a task-level change must not clobber the completed subtask
  dashToggle(env, "today", task, true);
  rec = dayOf(env, "2026-10-09").today.find((x) => x.id === task.id);
  ok("a task-level sync preserves completed subtasks", rec.subtasks.some((s) => s.id === s1.id && s.completed));

  // deleting the parent removes it and its subtasks
  dashDelete(env, "today", task);
  ok("deleting the parent removes it from History",
    !dayOf(env, "2026-10-09").today.some((x) => x.id === task.id));
}

/* ==========================================================================
   4. Goals
   ========================================================================== */

section("Goals (recorded only on activity)");
{
  const env = makeEnv();
  setDay(env, 2026, 10, 9);
  env.dash.data.ongoing.push(
    { id: "g1", text: "Old goal", completed: false, createdAt: env.now, subtasks: [] },
    { id: "g2", text: "Another old goal", completed: false, createdAt: env.now, subtasks: [] }
  );
  env.store.bootstrap();
  ok("Goals are not imported by day initialisation", (dayOf(env, "2026-10-09").ongoing || []).length === 0);

  const g3 = dashAdd(env, "ongoing", "New goal");
  ok("a newly added Goal is recorded", dayOf(env, "2026-10-09").ongoing.some((x) => x.id === g3.id));
  ok("only the changed Goal is recorded", dayOf(env, "2026-10-09").ongoing.length === 1,
    JSON.stringify(textOf(dayOf(env, "2026-10-09").ongoing)));

  const sub = dashAddSub(env, "ongoing", g3, "goal step");
  ok("a Goal subtask operation records the Goal with its subtasks",
    dayOf(env, "2026-10-09").ongoing[0].subtasks.some((s) => s.id === sub.id));
  ok("untouched Goals stay out of History",
    !dayOf(env, "2026-10-09").ongoing.some((x) => x.id === "g1" || x.id === "g2"));
}

/* ==========================================================================
   5. Dot colours
   ========================================================================== */

section("dot colours");
{
  const env = makeEnv();
  setDay(env, 2026, 10, 9);
  env.store.bootstrap();

  ok("a day with no records is grey", env.store.dotColor("2026-10-09") === "grey");
  ok("a day with no day record at all is grey", env.store.dotColor("2020-01-01") === "grey");

  const a = dashAdd(env, "today", "open one");
  ok("an open Today task makes the dot pink", env.store.dotColor("2026-10-09") === "pink");

  dashToggle(env, "today", a, true);
  ok("all Today tasks complete makes the dot green", env.store.dotColor("2026-10-09") === "green");

  const d = dashAdd(env, "daily", "open month task");
  ok("an open This Month task makes it pink again", env.store.dotColor("2026-10-09") === "pink");
  dashToggle(env, "daily", d, true);
  ok("all Today + This Month complete is green", env.store.dotColor("2026-10-09") === "green");

  // Goals do not participate
  const env2 = makeEnv();
  setDay(env2, 2026, 10, 9);
  env2.store.bootstrap();
  dashAdd(env2, "ongoing", "Only a goal");
  ok("a day with only Goals activity stays grey", env2.store.dotColor("2026-10-09") === "grey");

  // subtasks do not participate
  const env3 = makeEnv();
  setDay(env3, 2026, 10, 9);
  env3.store.bootstrap();
  env3.store.addManualTask("2026-10-09", "today", "with sub");
  env3.store.addSubtask("2026-10-09", "today", dayOf(env3, "2026-10-09").today[0].id, "child");
  env3.store.setTaskCompleted("2026-10-09", "today", dayOf(env3, "2026-10-09").today[0].id, true);
  const subOpen = dayOf(env3, "2026-10-09").today[0].subtasks[0].completed;
  ok("subtasks are ignored by the dot rule (parent complete → green)",
    env3.store.dotColor("2026-10-09") === "green" && subOpen === false);
}

/* ==========================================================================
   6. Cross-day rollover
   ========================================================================== */

section("cross-day rollover");
{
  const env = makeEnv();
  setDay(env, 2026, 10, 9);
  env.store.bootstrap();

  const todayOpen = dashAdd(env, "today", "carries over");
  const todayDone = dashAdd(env, "today", "finished today");
  dashToggle(env, "today", todayDone, true);

  const daily = dashAdd(env, "daily", "resets each day");
  dashToggle(env, "daily", daily, true);

  const parent = dashAdd(env, "today", "parent with sub");
  const sub = dashAddSub(env, "today", parent, "finished sub");
  dashCompleteSub(env, "today", parent, sub);
  dashToggle(env, "today", parent, true); // parent completed → will vanish

  crossDay(env, 2026, 10, 10);

  const y = dayOf(env, "2026-10-09");
  ok("yesterday still has its completed Today task", y.today.some((t) => t.id === todayDone.id && t.completed));
  ok("yesterday still has its open Today task", y.today.some((t) => t.id === todayOpen.id));
  ok("yesterday still marks its daily task completed (not overwritten by today's reset)",
    y.daily.find((t) => t.id === daily.id).completed === true);
  ok("yesterday keeps the completed subtask that vanished from the Dashboard",
    y.today.find((t) => t.id === parent.id).subtasks.some((s) => s.id === sub.id && s.completed));

  const t = dayOf(env, "2026-10-10");
  ok("the new day is initialised", !!t);
  ok("the new day records the carried-over open task", t.today.some((x) => x.id === todayOpen.id));
  ok("the new day does not re-add yesterday's finished task", !t.today.some((x) => x.id === todayDone.id));
  ok("the new day records the daily task as incomplete again",
    t.daily.find((x) => x.id === daily.id).completed === false);
  ok("no task id appears twice in the new day",
    t.today.length === new Set(t.today.map((x) => x.id)).size);
  ok("subtasks are not duplicated across the rollover",
    (dayOf(env, "2026-10-09").today.find((x) => x.id === parent.id).subtasks || []).length === 1);
  ok("Goals are not imported by the rollover", (t.ongoing || []).length === 0);

  // second rollover must not overwrite either
  const snapshot9 = JSON.stringify(dayOf(env, "2026-10-09"));
  crossDay(env, 2026, 10, 11);
  ok("a further rollover leaves 10-09 untouched", JSON.stringify(dayOf(env, "2026-10-09")) === snapshot9);
  ok("the new day 10-11 exists", !!dayOf(env, "2026-10-11"));
  ok("skipped days are not invented", !dayOf(env, "2026-10-12"));
}

/* ==========================================================================
   7. Clear Day
   ========================================================================== */

section("Clear Day");
{
  const env = makeEnv();
  setDay(env, 2026, 10, 9);
  env.store.bootstrap();

  const a = dashAdd(env, "today", "keep me in dashboard");
  dashAdd(env, "daily", "month task");
  const parent = dashAdd(env, "today", "parent");
  dashAddSub(env, "today", parent, "child");

  const res = env.store.clearDay("2026-10-09");
  ok("Clear Day reports success", res !== null);
  const day = dayOf(env, "2026-10-09");
  ok("Clear Day empties all three categories",
    day.today.length === 0 && day.daily.length === 0 && day.ongoing.length === 0);
  ok("Clear Day does NOT touch the Dashboard", env.dash.data.today.length === 2 && env.dash.data.daily.length === 1);
  ok("after clearing, the dot is grey", env.store.dotColor("2026-10-09") === "grey");
  ok("the Dashboard task is still there", env.dash.data.today.some((t) => t.id === a.id));

  // the crucial one: nothing may be resurrected
  env.store.bootstrap();
  ok("bootstrap after Clear Day does not restore anything", dayOf(env, "2026-10-09").today.length === 0);
  env.store.initDay("2026-10-09", { today: env.dash.data.today, daily: env.dash.data.daily });
  ok("a re-init of the cleared day is refused", dayOf(env, "2026-10-09").today.length === 0);

  // but NEW dashboard activity is recorded from now on
  const fresh = dashAdd(env, "today", "after clearing");
  ok("new Dashboard activity IS recorded after Clear Day",
    dayOf(env, "2026-10-09").today.length === 1 && dayOf(env, "2026-10-09").today[0].id === fresh.id);
  ok("the cleared tasks did not come back",
    !dayOf(env, "2026-10-09").today.some((t) => t.id === a.id));

  // clearing a past day does not affect others
  const env2 = makeEnv();
  setDay(env2, 2026, 10, 9);
  env2.store.bootstrap();
  env2.store.addManualTask("2026-10-01", "today", "past one");
  env2.store.addManualTask("2026-10-02", "today", "past two");
  env2.store.clearDay("2026-10-01");
  ok("clearing a past day leaves other days alone",
    dayOf(env2, "2026-10-01").today.length === 0 && dayOf(env2, "2026-10-02").today.length === 1);
}

/* ==========================================================================
   8. Clock rollback
   ========================================================================== */

section("clock rollback / persistence protection");
{
  const env = makeEnv();
  setDay(env, 2026, 10, 9);
  env.store.bootstrap();
  env.store.addManualTask("2026-10-09", "today", "manual edit");
  const snapshot = JSON.stringify(dayOf(env, "2026-10-09"));

  // the system clock goes back to the same date
  setDay(env, 2026, 10, 9, 8);
  env.store.bootstrap();
  ok("a clock rollback keeps the existing day record", JSON.stringify(dayOf(env, "2026-10-09")) === snapshot);
  ok("manual edits are not overwritten by a re-snapshot",
    dayOf(env, "2026-10-09").today.some((t) => t.text === "manual edit"));

  // corrupt stored history must never be silently rewritten
  const env2 = makeEnv();
  setDay(env2, 2026, 10, 9);
  env2.store.bootstrap();
  env2.storage.poke("todo.history", "{not json");
  ok("corrupt history is reported as unreadable", env2.store.load() === null);
  ok("a mutation against corrupt history is refused", env2.store.clearDay("2026-10-09") === null);
  ok("the corrupt payload is left untouched", env2.storage.raw("todo.history") === "{not json");
}

/* ==========================================================================
   9. Failed writes
   ========================================================================== */

section("failed persistence");
{
  const env = makeEnv();
  setDay(env, 2026, 10, 9);
  env.store.bootstrap();
  env.store.addManualTask("2026-10-09", "today", "saved fine");
  const before = env.storage.raw("todo.history");

  env.storage.failWrites = true;
  const res = env.store.addManualTask("2026-10-09", "today", "will fail");
  ok("a failed write reports failure (null)", res === null);
  ok("the stored history is unchanged after a failed write", env.storage.raw("todo.history") === before);
  ok("in-memory reads still show the pre-edit data",
    dayOf(env, "2026-10-09").today.length === 1 &&
    dayOf(env, "2026-10-09").today[0].text === "saved fine");

  env.storage.failWrites = false;
  ok("writes work again once storage recovers", env.store.addManualTask("2026-10-09", "today", "ok now") !== null);
}

/* ==========================================================================
   10. Multi-window
   ========================================================================== */

section("multi-window concurrent edits");
{
  const env = makeEnv();
  setDay(env, 2026, 10, 9);
  env.store.bootstrap();

  // a second "window" sharing the same localStorage
  const win2 = { localStorage: env.storage, DashboardBridge: env.dash };
  new Function("window", STORE_SRC)(win2);
  const store2 = win2.HistoryStore;
  store2.setClock(() => env.now);

  env.store.addManualTask("2026-10-09", "today", "from window A");
  store2.addManualTask("2026-10-09", "today", "from window B");

  const texts = dayOf(env, "2026-10-09").today.map((t) => t.text);
  ok("both windows' writes survive (read-modify-write)", texts.length === 2, JSON.stringify(texts));
  ok("window A sees window B's task", store2.load().days["2026-10-09"].today.length === 2);

  // a third writer built on stale state must still not clobber
  store2.addManualTask("2026-10-09", "daily", "B daily");
  env.store.addManualTask("2026-10-09", "today", "A again");
  const d = dayOf(env, "2026-10-09");
  ok("no writes were lost across three interleaved operations",
    d.today.length === 3 && d.daily.length === 1,
    "today=" + d.today.length + " daily=" + d.daily.length);
}

/* ==========================================================================
   11. Editing, ordering, search
   ========================================================================== */

section("editing / order / search");
{
  const env = makeEnv();
  setDay(env, 2026, 10, 9);
  env.store.bootstrap();

  env.store.addManualTask("2026-10-05", "today", "alpha");
  env.store.addManualTask("2026-10-05", "today", "beta");
  env.store.addManualTask("2026-10-05", "today", "gamma");
  const ids = dayOf(env, "2026-10-05").today.map((t) => t.id);
  const a = ids[0];
  const b = ids[1];
  const c = ids[2];
  ok("manual tasks are added in order",
    JSON.stringify(textOf(dayOf(env, "2026-10-05").today)) === JSON.stringify(["alpha", "beta", "gamma"]));

  ok("rename works", env.store.renameTask("2026-10-05", "today", b, "beta renamed") !== null);
  ok("rename is visible", dayOf(env, "2026-10-05").today[1].text === "beta renamed",
    dayOf(env, "2026-10-05").today[1].text);
  ok("an empty rename is rejected", env.store.renameTask("2026-10-05", "today", b, "   ") === null);

  ok("reorder works", env.store.reorder("2026-10-05", "today", [c, a, b]) !== null);
  ok("reorder applied the new order",
    JSON.stringify(textOf(dayOf(env, "2026-10-05").today)) === JSON.stringify(["gamma", "alpha", "beta renamed"]),
    JSON.stringify(textOf(dayOf(env, "2026-10-05").today)));
  env.store.reorder("2026-10-05", "today", ["nope", c, a, b]);
  ok("reorder ignores unknown ids but keeps every task",
    dayOf(env, "2026-10-05").today.length === 3);

  env.store.addSubtask("2026-10-05", "today", a, "s1");
  env.store.addSubtask("2026-10-05", "today", a, "s2");
  const sub1 = lastSubId(env, "2026-10-05", "today", a);
  const s1 = dayOf(env, "2026-10-05").today.find((t) => t.id === a).subtasks;
  const subA = s1[0].id;
  ok("subtasks can be added", s1.length === 2, String(s1.length));
  ok("subtask reorder works",
    env.store.reorderSubtasks("2026-10-05", "today", a, [sub1, subA]) !== null);
  ok("subtask reorder applied",
    dayOf(env, "2026-10-05").today.find((t) => t.id === a).subtasks[0].text === "s2",
    dayOf(env, "2026-10-05").today.find((t) => t.id === a).subtasks[0].text);

  ok("completing a subtask on a past day records the date (no invented clock time)",
    env.store.setSubtaskCompleted("2026-10-05", "today", a, subA, true) !== null &&
    (() => {
      const s = dayOf(env, "2026-10-05").today.find((t) => t.id === a).subtasks.find((x) => x.id === subA);
      return s.completed === true && s.completedDate === "2026-10-05" && s.completedAt === undefined;
    })());

  // past-date edits must not touch the Dashboard
  ok("editing a past date does not touch the Dashboard",
    env.dash.data.today.length === 0 && env.dash.data.daily.length === 0);

  // search basics (aggregated behaviour is covered in its own section below)
  const hits = env.store.search("beta");
  ok("search finds a task in a past day", hits.length === 1 && hits[0].lastDate === "2026-10-05",
    JSON.stringify(hits.map((h) => [h.text, h.lastDate])));
  ok("search reports the category", hits[0].category === "Today" && hits[0].type === "today");
  const subHit = env.store.search("s2");
  ok("search finds subtasks", subHit.length === 1 && subHit[0].kind === "subtask");
  ok("search reports the parent task for a subtask hit", subHit[0].parentText === "alpha");
  ok("search is case-insensitive", env.store.search("GAMMA").length === 1);
  ok("search across categories works after a goal edit",
    (env.store.syncDashTask("ongoing", { id: "gX", text: "Needle goal", completed: false, createdAt: env.now, subtasks: [] }),
      env.store.search("needle").length === 1 &&
      env.store.search("needle")[0].category === "Goals \uD83C\uDF43"));
  ok("an empty query returns nothing", env.store.search("   ").length === 0);
}

/* ==========================================================================
   12. Search: aggregated by stable id, with start / completion times
   ========================================================================== */

section("search: aggregation, times and status");
{
  const env = makeEnv();
  setDay(env, 2026, 9, 1, 9);
  env.store.bootstrap();

  /* ---- a repeating This Month task, completed on two separate days ---- */
  const monthly = dashAdd(env, "daily", "Monthly report");
  const monthlyCreated = env.now; // real first-creation timestamp
  dashToggle(env, "daily", monthly, true); // completed on Sep 1
  crossDay(env, 2026, 9, 2);
  dashToggle(env, "daily", monthly, true); // completed again on Sep 2
  crossDay(env, 2026, 9, 3); // the Dashboard resets daily → open again

  const mh = env.store.search("Monthly report");
  ok("a task spanning several days is merged into ONE result", mh.length === 1, String(mh.length));
  ok("the merged result counts its occurrences", mh[0].occurrences === 3, String(mh[0].occurrences));
  ok("Started keeps the task's real first-creation time", mh[0].startedAt === monthlyCreated,
    String(mh[0].startedAt) + " vs " + String(monthlyCreated));
  ok("Started renders as the creation date",
    env.store.formatDate(mh[0].startedAt, mh[0].startedDate) === "Sep 1, 2026",
    env.store.formatDate(mh[0].startedAt, mh[0].startedDate));
  ok("one day's tick of a repeating task is NOT reported as its final completion",
    mh[0].status === "In Progress", mh[0].status);
  ok("jump date is the most recent occurrence", mh[0].jumpDate === "2026-09-03", mh[0].jumpDate);

  dashToggle(env, "daily", monthly, true);
  const mh2 = env.store.search("Monthly report")[0];
  ok("completing it today reports Completed", mh2.status === "Completed");
  ok("the completion uses a real timestamp",
    typeof mh2.completedAt === "number" && mh2.completedDate === null);

  /* ---- same name, different ids → separate results ---- */
  env.store.addManualTask("2026-09-05", "today", "Duplicate name");
  env.store.addManualTask("2026-09-05", "today", "Duplicate name");
  ok("different ids with the same name are listed separately",
    env.store.search("Duplicate name").length === 2, String(env.store.search("Duplicate name").length));

  /* ---- no reliable timestamp → Unknown, never the day it first appears ---- */
  const legacy = { id: "legacy1", text: "Legacy task", completed: false, subtasks: [] };
  env.store.Hooks.onTaskAdded("today", legacy);
  const lh = env.store.search("Legacy task")[0];
  ok("a task with no creation time has no start date at all",
    lh.startedAt === null && lh.startedDate === null,
    JSON.stringify([lh.startedAt, lh.startedDate]));
  ok("the day it first appears in History is NOT used as its creation date",
    lh.startedDate !== lh.firstDate && lh.firstDate === env.store.todayString(),
    "firstDate=" + lh.firstDate + " startedDate=" + lh.startedDate);
  ok("formatDate yields nothing for an unknown time, so the UI can say Unknown",
    env.store.formatDate(lh.startedAt, lh.startedDate) === "");

  /* ---- back-filling a past day records the DATE only, never a clock time ---- */
  env.store.addManualTask("2026-09-07", "today", "Backfilled task");
  const bf = env.store.search("Backfilled task")[0];
  ok("a back-filled task starts on the day it was added", bf.startedDate === "2026-09-07");
  ok("a back-filled task invents no clock timestamp", bf.startedAt === null);
  ok("a back-filled start renders as its own date",
    env.store.formatDate(bf.startedAt, bf.startedDate) === "Sep 7, 2026");

  const bfId = lastId(env, "2026-09-07", "today");
  env.store.setTaskCompleted("2026-09-07", "today", bfId, true);
  const bf2 = env.store.search("Backfilled task")[0];
  ok("completing a past day's task reports Completed", bf2.status === "Completed");
  ok("a past completion records the date, not a fabricated time",
    bf2.completedDate === "2026-09-07" && bf2.completedAt === null,
    JSON.stringify([bf2.completedDate, bf2.completedAt]));

  /* ---- today's operations use real timestamps ---- */
  setDay(env, 2026, 9, 10, 14, 35);
  env.store.addManualTask("2026-09-10", "today", "Today thing");
  const tid = lastId(env, "2026-09-10", "today");
  env.store.setTaskCompleted("2026-09-10", "today", tid, true);
  let th = env.store.search("Today thing")[0];
  ok("completing today records a real timestamp",
    typeof th.completedAt === "number" && th.completedDate === null);
  ok("the timestamp renders as the local time",
    env.store.formatTime(th.completedAt) === "14:35", env.store.formatTime(th.completedAt));
  ok("the start of a today-added task is a real timestamp", typeof th.startedAt === "number");

  env.store.setTaskCompleted("2026-09-10", "today", tid, false);
  th = env.store.search("Today thing")[0];
  ok("un-completing clears the completion time",
    th.status === "In Progress" && th.completedAt === null && th.completedDate === null);

  setDay(env, 2026, 9, 10, 16, 20);
  env.store.setTaskCompleted("2026-09-10", "today", tid, true);
  th = env.store.search("Today thing")[0];
  ok("re-completing updates the timestamp",
    env.store.formatTime(th.completedAt) === "16:20", env.store.formatTime(th.completedAt));

  /* ---- subtasks ---- */
  const goal = dashAdd(env, "ongoing", "Big Goal");
  const goalCreated = goal.createdAt;
  const gsub = dashAddSub(env, "ongoing", goal, "Goal step");
  dashCompleteSub(env, "ongoing", goal, gsub); // vanishes from the Dashboard

  const sh = env.store.search("Goal step")[0];
  ok("a completed subtask that left the Dashboard is still searchable", !!sh);
  ok("a subtask result is categorised as Subtask", sh.category === "Subtask", sh.category);
  ok("a subtask result names its parent task", sh.parentText === "Big Goal", sh.parentText);
  ok("a subtask result carries the stable parent id", sh.parentId === goal.id);
  ok("a subtask result carries its own id", sh.subtaskId === gsub.id);
  ok("a completed subtask reports Completed", sh.status === "Completed", sh.status);
  ok("a completed subtask has a real completion timestamp", typeof sh.completedAt === "number");

  const gh = env.store.search("Big Goal")[0];
  ok("a Goal reports its real creation time", gh.startedAt === goalCreated);
  ok("a Goal is categorised as Goals with the leaf", gh.category === "Goals \uD83C\uDF43", gh.category);

  /* ---- createdAt survives edits and day rollovers ---- */
  const startBefore = env.store.search("Monthly report")[0].startedAt;
  crossDay(env, 2026, 9, 11);
  const startAfter = env.store.search("Monthly report")[0].startedAt;
  ok("a day rollover does not move the start date", startAfter === startBefore,
    String(startBefore) + " -> " + String(startAfter));

  // renaming a past day's record leaves that record's own start time alone
  const sep1Before = env.store.getDay("2026-09-01").daily.find((x) => x.id === monthly.id).createdAt;
  env.store.renameTask("2026-09-01", "daily", monthly.id, "Renamed in the past");
  const sep1After = env.store.getDay("2026-09-01").daily.find((x) => x.id === monthly.id);
  ok("renaming a past record does not touch its createdAt",
    sep1After.createdAt === sep1Before && sep1After.text === "Renamed in the past");
  ok("the merged result still reports the original start date",
    env.store.search("Monthly report")[0].startedAt === startBefore);

  /* ---- date formatting ---- */
  const stamp = new Date(2026, 8, 15, 10, 0, 0).getTime();
  ok("dates render as 'Sep 15, 2026'", env.store.formatDate(stamp, null) === "Sep 15, 2026",
    env.store.formatDate(stamp, null));
  ok("date-only values render the same way", env.store.formatDate(null, "2026-09-15") === "Sep 15, 2026");
  ok("an unparseable value renders as empty", env.store.formatDate(null, "nope") === "");
}

/* ==========================================================================
   13. Time fields survive export / import
   ========================================================================== */

section("time fields in export / import");
{
  const env = makeEnv();
  setDay(env, 2026, 9, 1, 9);
  env.store.bootstrap();

  const t = dashAdd(env, "today", "Exported thing");
  dashToggle(env, "today", t, true);
  const parent = dashAdd(env, "today", "Parent thing");
  const sub = dashAddSub(env, "today", parent, "Child thing");
  dashCompleteSub(env, "today", parent, sub);
  env.store.addManualTask("2026-08-30", "today", "Old backfill");
  const bfId = lastId(env, "2026-08-30", "today");
  env.store.setTaskCompleted("2026-08-30", "today", bfId, true);

  const dump = env.store.buildExport();
  const exported = dump.days["2026-09-01"].today.find((x) => x.id === t.id);
  ok("export includes createdAt", typeof exported.createdAt === "number");
  ok("export includes completedAt", typeof exported.completedAt === "number");
  ok("export includes taskType", exported.taskType === "today", String(exported.taskType));
  const exportedSub = dump.days["2026-09-01"].today.find((x) => x.id === parent.id).subtasks[0];
  ok("export includes the subtask parentId", exportedSub.parentId === parent.id);
  ok("export includes the subtask taskType", exportedSub.taskType === "today");
  ok("export includes a back-filled completedDate",
    dump.days["2026-08-30"].today[0].completedDate === "2026-08-30");

  ok("a malformed createdDate is rejected on import",
    !env.store.validateImport({
      format: "productivity-history", version: 1,
      days: { "2026-09-01": { today: [{ id: "x", text: "a", createdDate: "2026-9-1" }] } },
    }).ok);
  ok("a non-numeric createdAt is rejected on import",
    !env.store.validateImport({
      format: "productivity-history", version: 1,
      days: { "2026-09-01": { today: [{ id: "x", text: "a", createdAt: "yesterday" }] } },
    }).ok);

  const target = makeEnv();
  setDay(target, 2026, 10, 5);
  const merged = target.store.mergeImport(dump);
  ok("the exported file imports cleanly", merged.ok);
  const reimported = target.store.getDay("2026-09-01").today.find((x) => x.id === t.id);
  ok("createdAt survives the round trip", reimported.createdAt === exported.createdAt);
  ok("completedAt survives the round trip", reimported.completedAt === exported.completedAt);
  ok("taskType survives the round trip", reimported.taskType === "today");
  ok("the subtask parentId survives the round trip",
    target.store.getDay("2026-09-01").today.find((x) => x.id === parent.id).subtasks[0].parentId === parent.id);
  ok("a back-filled completedDate survives the round trip",
    target.store.getDay("2026-08-30").today[0].completedDate === "2026-08-30");

  const hit = target.store.search("Exported thing")[0];
  ok("the imported record still searches with its times",
    hit.status === "Completed" && hit.startedAt === exported.createdAt);

  target.store.mergeImport({
    format: "productivity-history", version: 1,
    days: { "2026-07-01": { today: [{ id: "notime", text: "Imported legacy", completed: false }] } },
  });
  const noTime = target.store.search("Imported legacy")[0];
  ok("an imported record with no time keeps showing no start date",
    noTime.startedAt === null && noTime.startedDate === null);
}

/* ==========================================================================
   14. Export / import
   ========================================================================== */

section("export / import");
{
  const env = makeEnv();
  setDay(env, 2026, 10, 9);
  env.store.bootstrap();
  env.store.addManualTask("2026-10-01", "today", "exported task");
  const localId = lastId(env, "2026-10-01", "today");
  env.store.addManualTask("2026-10-02", "daily", "with child");
  const parent = lastId(env, "2026-10-02", "daily");
  env.store.addSubtask("2026-10-02", "daily", parent, "child task");
  const child = lastSubId(env, "2026-10-02", "daily", parent);
  env.store.setSubtaskCompleted("2026-10-02", "daily", parent, child, true);
  env.store.setTaskCompleted("2026-10-02", "daily", parent, true);

  const dump = env.store.buildExport();
  ok("export has the expected envelope",
    dump.format === "productivity-history" && dump.version === 1 && typeof dump.exportedAt === "string");
  ok("export contains only history days", Object.keys(dump).sort().join(",") === "categories,days,exportedAt,format,version",
    Object.keys(dump).sort().join(","));
  ok("export includes completion state and subtasks",
    dump.days["2026-10-02"].daily[0].completed === true &&
    dump.days["2026-10-02"].daily[0].subtasks[0].completed === true);
  ok("a past-day completion exports its date and no invented clock time",
    dump.days["2026-10-02"].daily[0].completedDate === "2026-10-02" &&
    dump.days["2026-10-02"].daily[0].completedAt === undefined,
    JSON.stringify([dump.days["2026-10-02"].daily[0].completedDate, dump.days["2026-10-02"].daily[0].completedAt]));
  ok("a past-day subtask completion exports its date too",
    dump.days["2026-10-02"].daily[0].subtasks[0].completedDate === "2026-10-02");
  ok("export includes day order (array order)",
    dump.days["2026-10-02"].daily[0].id === parent);

  /* ---- validation ---- */
  ok("a valid file passes validation", env.store.validateImport(dump).ok);
  ok("a non-object is rejected", !env.store.validateImport("nope").ok);
  ok("a foreign format is rejected", !env.store.validateImport({ format: "x", version: 1, days: {} }).ok);
  ok("a too-new version is rejected",
    !env.store.validateImport({ format: "productivity-history", version: 99, days: {} }).ok);
  ok("a missing days object is rejected",
    !env.store.validateImport({ format: "productivity-history", version: 1 }).ok);
  ok("an invalid date key is rejected",
    !env.store.validateImport({ format: "productivity-history", version: 1, days: { "2026-13-40": {} } }).ok);
  ok("a task without an id is rejected",
    !env.store.validateImport({
      format: "productivity-history", version: 1,
      days: { "2026-10-01": { today: [{ text: "no id" }] } },
    }).ok);
  ok("a duplicate task id is rejected",
    !env.store.validateImport({
      format: "productivity-history", version: 1,
      days: { "2026-10-01": { today: [{ id: "x", text: "a" }, { id: "x", text: "b" }] } },
    }).ok);
  ok("a non-array subtasks field is rejected",
    !env.store.validateImport({
      format: "productivity-history", version: 1,
      days: { "2026-10-01": { today: [{ id: "x", text: "a", subtasks: "no" }] } },
    }).ok);

  /* ---- preview + merge ---- */
  const incoming = {
    format: "productivity-history",
    version: 1,
    exportedAt: "2026-10-09T00:00:00.000Z",
    days: {
      // brand-new day
      "2026-09-20": { today: [{ id: "n1", text: "new day task", completed: false }], subtasks: [] },
      // existing day: one colliding id (must be skipped) + one genuinely new task
      "2026-10-01": {
        today: [
          { id: localId, text: "DUPLICATE FROM FILE", completed: true },
          { id: "n2", text: "extra task", completed: false, subtasks: [{ id: "n2s", text: "extra sub" }] },
        ],
      },
    },
  };
  const preview = env.store.previewImport(incoming);
  ok("preview is ok for a valid file", preview.ok);
  ok("preview counts new days", preview.newDays.length === 1 && preview.newDays[0] === "2026-09-20",
    JSON.stringify(preview.newDays));
  ok("preview counts new tasks/subtasks", preview.newTasks === 2 && preview.newSubtasks === 1,
    preview.newTasks + "/" + preview.newSubtasks);
  ok("preview counts skipped duplicates", preview.skippedTasks === 1, String(preview.skippedTasks));
  ok("preview lists dates that gain tasks", preview.existingDays.length === 1 &&
    preview.existingDays[0].date === "2026-10-01" && preview.existingDays[0].addedTasks === 1);

  const beforeMerge = JSON.stringify(env.store.load().days);
  const merged = env.store.mergeImport(incoming);
  ok("merge reports success", merged.ok);
  ok("merge added the new day", !!dayOf(env, "2026-09-20"));
  ok("merge added the missing task to an existing day",
    dayOf(env, "2026-10-01").today.some((t) => t.id === "n2"));
  ok("merge added the missing subtask",
    dayOf(env, "2026-10-01").today.find((t) => t.id === "n2").subtasks.length === 1);
  ok("merge has no duplicate ids on the existing day",
    (() => { const ids = dayOf(env, "2026-10-01").today.map((t) => t.id); return ids.length === new Set(ids).size; })());
  ok("merge did NOT overwrite the local task (local text wins)",
    (() => {
      const t = dayOf(env, "2026-10-01").today.find((x) => x.id === localId);
      return t && t.text === "exported task" && t.completed === false;
    })(), JSON.stringify(dayOf(env, "2026-10-01").today.find((x) => x.id === localId)));
  ok("local records were not deleted by the merge",
    JSON.parse(beforeMerge)["2026-10-01"].today.length <= dayOf(env, "2026-10-01").today.length);

  // local edits must survive an import that carries the same id with different text
  const conflict = {
    format: "productivity-history", version: 1,
    days: { "2026-10-01": { today: [{ id: localId, text: "IMPORTED TEXT", completed: true }] } },
  };
  const conflicted = env.store.previewImport(conflict);
  ok("a conflicting-only file previews as adding nothing",
    conflicted.ok && conflicted.newTasks === 0 && conflicted.skippedTasks === 1,
    JSON.stringify({ n: conflicted.newTasks, s: conflicted.skippedTasks }));
  env.store.mergeImport(conflict);
  const local = dayOf(env, "2026-10-01").today.find((t) => t.id === localId);
  ok("a conflicting id keeps the local record untouched",
    local && local.text === "exported task" && local.completed === false, JSON.stringify(local));

  /* ---- rollback on failure ---- */
  const before = env.storage.raw("todo.history");
  env.storage.failWrites = true;
  const failed = env.store.mergeImport({
    format: "productivity-history", version: 1,
    days: { "2026-08-08": { today: [{ id: "z1", text: "never saved", completed: false }] } },
  });
  ok("a merge that cannot be persisted reports failure", failed.ok === false);
  ok("the stored history is byte-identical after a failed import", env.storage.raw("todo.history") === before);
  env.storage.failWrites = false;
  ok("the rejected import left no partial day behind", !dayOf(env, "2026-08-08"));

  /* ---- invalid import changes nothing ---- */
  const beforeBad = env.storage.raw("todo.history");
  const badResult = env.store.mergeImport({ format: "nope", version: 1, days: {} });
  ok("an invalid import is refused", badResult.ok === false);
  ok("an invalid import changes nothing", env.storage.raw("todo.history") === beforeBad);
}

/* ==========================================================================
   13. Storage compatibility
   ========================================================================== */

section("storage compatibility");
{
  const env = makeEnv();
  setDay(env, 2026, 10, 9);
  env.store.bootstrap();

  ok("history uses its own key", env.store.KEY === "todo.history");
  ok("no existing todo.* key was touched", !env.storage.raw("todo.today") && !env.storage.raw("todo.daily"));
  ok("history JSON is well formed", (() => {
    try { JSON.parse(env.storage.raw("todo.history")); return true; } catch (e) { return false; }
  })());

  // legacy/corrupt day entries are ignored on read
  env.storage.poke("todo.history", JSON.stringify({
    version: 1, createdAt: 0, lastSeenDate: "2026-10-09",
    days: {
      "2026-10-09": { today: [{ id: "ok", text: "fine" }], daily: [] },
      "not-a-date": { today: [{ id: "bad", text: "ignored" }] },
    },
  }));
  const st = env.store.load();
  ok("an invalid date key is dropped on read", !st.days["not-a-date"]);
  ok("valid days still load", st.days["2026-10-09"].today[0].text === "fine");

  // an old-schema record (no completed/subtasks fields) still loads
  env.storage.poke("todo.history", JSON.stringify({
    version: 1, createdAt: 0, lastSeenDate: "2026-10-09",
    days: { "2026-10-09": { today: [{ id: "old", text: "legacy" }] } },
  }));
  const st2 = env.store.load();
  ok("a minimal legacy record normalises cleanly",
    st2.days["2026-10-09"].today[0].completed === false &&
    Array.isArray(st2.days["2026-10-09"].today[0].subtasks));
  ok("missing daily/ongoing arrays become empty arrays",
    Array.isArray(st2.days["2026-10-09"].daily) && Array.isArray(st2.days["2026-10-09"].ongoing));

  // time formatting
  const t = new Date(2026, 9, 9, 14, 35, 0).getTime();
  ok("completion times render as local HH:MM", env.store.formatTime(t) === "14:35", env.store.formatTime(t));
  ok("an absent completion time renders as empty", env.store.formatTime(undefined) === "");
}

/* ========================================================================== */

console.log("\n" + (fail === 0 ? "ALL HISTORY TESTS PASSED" : fail + " TEST(S) FAILED") +
  "  (" + pass + " passed)");
process.exit(fail === 0 ? 0 : 1);
