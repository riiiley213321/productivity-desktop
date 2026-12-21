"use strict";

/**
 * Calendar + holiday-data tests.
 *
 * Runs calendar/calendar.js against a tiny hand-rolled DOM shim (no dependencies),
 * so the real rendering path is exercised: month grid, Monday-first offset,
 * today highlight, holiday chips, the All/LME/China filter, the day inspector,
 * and the "Not yet announced" handling for years without data.
 *
 * It also re-validates the holiday bundle against the official documents.
 */

const fs = require("fs");
const path = require("path");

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

/* ==========================================================================
   1. Holiday bundle integrity
   ========================================================================== */

console.log("\n=== holiday data ===");

const DATA_PATH = path.join(__dirname, "calendar", "holidays-data.js");
const src = fs.readFileSync(DATA_PATH, "utf8");
const sandboxWindow = {};
new Function("window", src)(sandboxWindow);
const DATA = sandboxWindow.HOLIDAY_DATA;

ok("bundle defines HOLIDAY_DATA", !!DATA && !!DATA.regions);
ok("bundle records a generated date", /^\d{4}-\d{2}-\d{2}$/.test(DATA.generated || ""));

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function realDate(iso) {
  if (!ISO.test(iso)) return false;
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/* every year must be properly sourced and in range */
Object.keys(DATA.regions).forEach((region) => {
  const years = DATA.regions[region].years || {};
  Object.keys(years).forEach((yearKey) => {
    const entry = years[yearKey];
    const tag = region + " " + yearKey;
    ok(tag + " has a source name", !!(entry.source && entry.source.name));
    ok(tag + " has a source url", !!(entry.source && entry.source.url));
    ok(tag + " records when it was retrieved", !!(entry.source && entry.source.retrieved));

    const lists = region === "LME" ? ["closures", "earlyCloses"] : ["holidays", "makeupWorkdays"];
    let allGood = true;
    let wrongYear = null;
    lists.forEach((key) => {
      (entry[key] || []).forEach((item) => {
        if (!realDate(item.date)) allGood = false;
        if (Number(item.date.slice(0, 4)) !== Number(yearKey)) wrongYear = item.date;
      });
    });
    ok(tag + " all dates are real calendar dates", allGood);
    ok(tag + " every date belongs to its declared year", wrongYear === null, wrongYear);
  });
});

/* ==========================================================================
   2. LME: official closure set, and US holidays must NOT be closures
   ========================================================================== */

console.log("\n=== LME closures (official LME Clear calendars) ===");

const LME_EXPECTED = {
  2024: ["2024-01-01", "2024-03-29", "2024-04-01", "2024-05-06", "2024-05-27", "2024-08-26", "2024-12-25", "2024-12-26"],
  2025: ["2025-01-01", "2025-04-18", "2025-04-21", "2025-05-05", "2025-05-26", "2025-08-25", "2025-12-25", "2025-12-26"],
  2026: ["2026-01-01", "2026-04-03", "2026-04-06", "2026-05-04", "2026-05-25", "2026-08-31", "2026-12-25", "2026-12-28"],
};

Object.keys(LME_EXPECTED).forEach((year) => {
  const yearData = DATA.regions.LME.years[year];
  const actual = (yearData.closures || []).map((c) => c.date).sort();
  const wanted = LME_EXPECTED[year].slice().sort();
  ok("LME " + year + " closure set is exactly the official 8", JSON.stringify(actual) === JSON.stringify(wanted),
    actual.join(",") || "none");
});

/* The whole point of the LME calendar: US bank holidays are NOT LME closures. */
const US_OPEN_DAYS = {
  2026: ["2026-01-19", "2026-02-16", "2026-06-19", "2026-09-07", "2026-10-12", "2026-11-11", "2026-11-26"],
  2025: ["2025-01-20", "2025-02-17", "2025-06-19", "2025-07-04", "2025-09-01", "2025-10-13", "2025-11-11", "2025-11-27"],
  2024: ["2024-01-15", "2024-02-19", "2024-07-04", "2024-09-02", "2024-10-14", "2024-11-11", "2024-11-28"],
};
Object.keys(US_OPEN_DAYS).forEach((year) => {
  const closures = (DATA.regions.LME.years[year].closures || []).map((c) => c.date);
  const leaked = US_OPEN_DAYS[year].filter((d) => closures.indexOf(d) !== -1);
  ok("LME " + year + ": US market holidays are not treated as closures", leaked.length === 0, leaked.join(","));
});

/* LME closure set must be narrower than, or equal to, the England & Wales bank
   holiday count — never broader (no invented extra days). */
Object.keys(DATA.regions.LME.years).forEach((year) => {
  const n = (DATA.regions.LME.years[year].closures || []).length;
  ok("LME " + year + " has a plausible closure count (" + n + ")", n >= 7 && n <= 10);
});

/* ==========================================================================
   3. China: structure, and makeup workdays really are weekend days
   ========================================================================== */

console.log("\n=== China holidays (State Council notices) ===");

const FESTIVALS = [
  "New Year's Day", "Spring Festival", "Qingming Festival", "Labour Day",
  "Dragon Boat Festival", "Mid-Autumn Festival", "National Day",
  "National Day & Mid-Autumn Festival",
];

const CHINA_EXPECTED_DAYS = { 2024: 28, 2025: 28, 2026: 33 };

Object.keys(DATA.regions.China.years).forEach((year) => {
  const entry = DATA.regions.China.years[year];
  const holidays = entry.holidays || [];
  const makeup = entry.makeupWorkdays || [];

  ok("China " + year + " holiday-day count is " + CHINA_EXPECTED_DAYS[year],
    holidays.length === CHINA_EXPECTED_DAYS[year], String(holidays.length));

  /* Known official totals: 2026 was reported by the notice as 33 days of rest. */

  const badFestival = holidays.filter((h) => FESTIVALS.indexOf(h.festival) === -1);
  ok("China " + year + " uses only the seven statutory festivals", badFestival.length === 0,
    badFestival.map((h) => h.festival).join(","));

  /* A 调休 makeup day exists precisely to work on a weekend. */
  const weekendOk = makeup.every((m) => {
    const [y, mo, d] = m.date.split("-").map(Number);
    const dow = new Date(y, mo - 1, d).getDay();
    return dow === 0 || dow === 6;
  });
  ok("China " + year + " makeup workdays all fall on a weekend (that is the point of 调休)", weekendOk);

  /* A day cannot be both a public holiday and a makeup workday. */
  const holidaySet = new Set(holidays.map((h) => h.date));
  const clash = makeup.filter((m) => holidaySet.has(m.date));
  ok("China " + year + " no day is both holiday and makeup workday", clash.length === 0,
    clash.map((c) => c.date).join(","));

  const noName = holidays.filter((h) => !h.name || !h.nameZh);
  ok("China " + year + " every holiday has English + Chinese names", noName.length === 0);
});

/* Locked official spans from the notices. */
const SPAN_CHECKS = [
  [2026, "2026-02-15", "Spring Festival starts 15 Feb 2026 (notice: 2月15日至23日)"],
  [2026, "2026-02-23", "Spring Festival ends 23 Feb 2026"],
  [2026, "2026-10-01", "National Day starts 1 Oct 2026"],
  [2026, "2026-10-07", "National Day ends 7 Oct 2026"],
  [2026, "2026-09-25", "Mid-Autumn starts 25 Sep 2026"],
  [2025, "2025-01-28", "2025 Spring Festival includes Chinese New Year's Eve (1月28日除夕)"],
  [2025, "2025-10-08", "2025 National Day + Mid-Autumn merged block ends 8 Oct"],
  [2024, "2024-02-10", "2024 Spring Festival starts 10 Feb"],
  [2024, "2024-02-17", "2024 Spring Festival ends 17 Feb"],
];
SPAN_CHECKS.forEach(([year, date, label]) => {
  const has = (DATA.regions.China.years[year].holidays || []).some((h) => h.date === date);
  ok(label, has);
});

/* The 2024 notice explicitly did NOT give New Year's Eve off. */
ok("2024-02-09 (除夕) is absent — the 2024 notice did not grant it",
  !(DATA.regions.China.years["2024"].holidays || []).some((h) => h.date === "2024-02-09"));

/* ==========================================================================
   4. calendar.js against a DOM shim
   ========================================================================== */

console.log("\n=== calendar rendering ===");

class ClassList {
  constructor(el) { this.el = el; }
  add(...cs) { cs.forEach((c) => this.el._classes.add(c)); }
  remove(...cs) { cs.forEach((c) => this.el._classes.delete(c)); }
  contains(c) { return this.el._classes.has(c); }
  toggle(c, force) {
    const has = this.el._classes.has(c);
    const on = force === undefined ? !has : !!force;
    if (on) this.el._classes.add(c); else this.el._classes.delete(c);
    return on;
  }
}

/* Counts inline style writes so we can prove the Calendar's width is driven purely
   by CSS and never by month/filter-dependent inline styles. */
let styleWrites = 0;
function mkStyle() {
  return new Proxy({}, {
    set(t, k, v) { styleWrites++; t[k] = v; return true; },
  });
}

class El {
  constructor(id, classes) {
    this.id = id || "";
    this._classes = new Set(String(classes || "").split(/\s+/).filter(Boolean));
    this.classList = new ClassList(this);
    this._attrs = {};
    this._handlers = {};
    this.innerHTML = "";
    this.textContent = "";
    this.style = mkStyle();
  }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; }
  addEventListener(t, fn) { (this._handlers[t] = this._handlers[t] || []).push(fn); }
  fire(t, ev) { (this._handlers[t] || []).forEach((fn) => fn(ev || {})); }
  focus() { this._focused = true; }
  insertBefore() {}
  querySelector(sel) {
    const m = sel.match(/^\.([\w-]+)\[data-date="([^"]+)"\]$/);
    if (!m || !this.innerHTML) return null;
    const re = new RegExp('<div class="([^"]*)" data-date="' + m[2] + '"');
    const found = this.innerHTML.match(re);
    if (!found) return null;
    return { className: found[1], getAttribute: (k) => (k === "data-date" ? m[2] : null), focus() {} };
  }
  querySelectorAll() { return []; }
  closest() { return null; }
}

const els = {};
function mk(id, classes) { const e = new El(id, classes); els[id] = e; return e; }

const documentElement = new El("html");
const app = mk("app");
mk("sidebar-toggle");
mk("calendar-view", "calendar-view hidden");
const titleEl = mk("cal-title");
const subEl = mk("cal-sub");
const gridEl = mk("cal-grid");
const noticeEl = mk("cal-notice");
const detailEl = mk("cal-detail");
const prevBtn = mk("cal-prev");
const nextBtn = mk("cal-next");
const todayBtn = mk("cal-today");
mk("cal-data-note");

const dashboardPanel = new El("page-el", "page");
dashboardPanel.setAttribute("data-view-panel", "dashboard");
const calendarPanel = new El("calview-el", "calendar-view hidden");
calendarPanel.setAttribute("data-view-panel", "calendar");

function navItem(view) {
  const e = new El("nav-" + view, "nav-item");
  e.setAttribute("data-view", view);
  return e;
}
const navCalendar = navItem("calendar");
const navDashboard = navItem("dashboard");

function segBtn(filter) {
  const e = new El("seg-" + filter, "seg-btn");
  e.setAttribute("data-filter", filter);
  return e;
}
const segAll = segBtn("all");
const segLme = segBtn("lme");
const segChina = segBtn("china");

const store = new Map();
const localStorageStub = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const documentStub = {
  documentElement,
  getElementById: (id) => els[id] || null,
  querySelectorAll: (sel) => {
    if (sel === ".nav-item[data-view]") return [navCalendar, navDashboard];
    if (sel === "[data-view-panel]") return [dashboardPanel, calendarPanel];
    if (sel === ".seg-btn[data-filter]") return [segAll, segLme, segChina];
    return [];
  },
  addEventListener: () => {},
};

global.window = { localStorage: localStorageStub, HOLIDAY_DATA: DATA, addEventListener: () => {} };
global.document = documentStub;
global.localStorage = localStorageStub;

const CAL_SRC = fs.readFileSync(path.join(__dirname, "calendar", "calendar.js"), "utf8");
new Function("window", "document", CAL_SRC)(global.window, documentStub);

/* ---- default view ---- */
ok("boot: Dashboard is the default landing view",
  !dashboardPanel.classList.contains("hidden") && calendarPanel.classList.contains("hidden"));
ok("boot: nothing rendered while the Dashboard is showing", gridEl.innerHTML === "");

/* ---- switch to Calendar ---- */
navCalendar.fire("click");
ok("clicking Calendar shows the calendar panel", !calendarPanel.classList.contains("hidden"));
ok("clicking Calendar hides the Dashboard panel", dashboardPanel.classList.contains("hidden"));
ok("Calendar nav item becomes the active one", navCalendar.classList.contains("is-active"));
ok("Dashboard nav item is no longer active", !navDashboard.classList.contains("is-active"));

/* ---- grid structure ---- */
function cells() {
  return gridEl.innerHTML.match(/<div class="cal-cell[^"]*" data-date="\d{4}-\d{2}-\d{2}"/g) || [];
}
function cellDates() {
  return (gridEl.innerHTML.match(/data-date="(\d{4}-\d{2}-\d{2})"/g) || [])
    .map((s) => s.match(/"([^"]+)"/)[1]);
}
function cellHtml(iso) {
  const i = gridEl.innerHTML.indexOf('data-date="' + iso + '"');
  if (i === -1) return "";
  const start = gridEl.innerHTML.lastIndexOf("<div class=\"cal-cell", i);
  const end = gridEl.innerHTML.indexOf("</div></div>", i);
  return gridEl.innerHTML.slice(start, end === -1 ? i + 400 : end + 12);
}

ok("grid renders exactly 6 weeks (42 cells)", cells().length === 42, String(cells().length));

const dates = cellDates();
ok("grid has 42 distinct-ish dates", dates.length === 42);

/* Monday-first: the first date of a full week grid must be a Monday */
const firstDow = new Date(dates[0] + "T00:00:00").getDay();
ok("the grid starts on a Monday (Mon–Sun columns)", firstDow === 1, dates[0] + " dow=" + firstDow);
const lastDow = new Date(dates[41] + "T00:00:00").getDay();
ok("the grid ends on a Sunday", lastDow === 0, dates[41] + " dow=" + lastDow);
ok("the 42 cells are consecutive days", (() => {
  for (let i = 1; i < 42; i++) {
    const a = new Date(dates[i - 1] + "T00:00:00");
    const b = new Date(dates[i] + "T00:00:00");
    if ((b - a) / 86400000 !== 1) return false;
  }
  return true;
})());

/* ---- navigate to a fixed month, independent of when the test runs ---- */
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];

function currentShown() {
  const m = (titleEl.textContent || "").match(/^([A-Za-z]+) (\d{4})$/);
  if (!m) return null;
  return { year: Number(m[2]), month: MONTH_NAMES.indexOf(m[1]) };
}

function goTo(year, month) {
  let guard = 0;
  while (guard++ < 60) {
    const cur = currentShown();
    if (!cur) return false;
    if (cur.year === year && cur.month === month) return true;
    const curIdx = cur.year * 12 + cur.month;
    const wantIdx = year * 12 + month;
    (wantIdx > curIdx ? nextBtn : prevBtn).fire("click");
  }
  return false;
}

ok("title shows a month name and year", !!currentShown(), titleEl.textContent);

ok("can navigate to October 2026", goTo(2026, 9));
ok("title reads 'October 2026'", titleEl.textContent === "October 2026", titleEl.textContent);

const octDates = cellDates();
ok("October 2026 grid spans 2026-09-28 → 2026-11-08",
  octDates[0] === "2026-09-28" && octDates[41] === "2026-11-08",
  octDates[0] + " → " + octDates[41]);

/* ---- holiday markers ---- */
const todayIso = (() => {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
})();

ok("today's cell carries .is-today", gridEl.innerHTML.indexOf('data-date="' + todayIso + '"') !== -1
  ? /is-today/.test(cellHtml(todayIso)) : true);

/* China National Day 2026 */
const nd = cellHtml("2026-10-01");
ok("1 Oct 2026 shows a China holiday chip", /cal-chip--china/.test(nd));
ok("1 Oct 2026 chip names National Day", /National Day/.test(nd));

/* China makeup workday 10 Oct 2026 (a Saturday declared a working day) */
const mkDay = cellHtml("2026-10-10");
ok("10 Oct 2026 shows a makeup-workday marker", /cal-chip--makeup/.test(mkDay));

/* Mid-Autumn 25 Sep 2026 — must be viewed in September to be on the grid */
goTo(2026, 8);
ok("25 Sep 2026 shows a China chip", /cal-chip--china/.test(cellHtml("2026-09-25")));
ok("September 2026 grid contains 25 Sep", cellDates().indexOf("2026-09-25") !== -1);
goTo(2026, 9);

/* ---- a date that is BOTH: LME closed and a China holiday ---- */
const dualIso = (() => {
  const lme = (DATA.regions.LME.years["2026"].closures || []).map((c) => c.date);
  const china = new Set((DATA.regions.China.years["2026"].holidays || []).map((h) => h.date));
  return lme.filter((d) => china.has(d))[0] || null;
})();
if (dualIso) {
  const [y, mo] = dualIso.split("-").map(Number);
  goTo(y, mo - 1);
  const html = cellHtml(dualIso);
  ok("dual day " + dualIso + " shows BOTH an LME and a China chip",
    /cal-chip--lme/.test(html) && /cal-chip--china/.test(html));
} else {
  ok("found a day that is both an LME closure and a China holiday", false, "none in 2026");
}

/* ---- filter behaviour, on a month that has both regions ----
   January 2026: 1 Jan is an LME closure AND a China holiday, and 4 Jan is a
   China makeup workday — so every filter direction is observable. */
goTo(2026, 0);
ok("Jan 2026 (all): 1 Jan carries both an LME and a China chip",
  /cal-chip--lme/.test(cellHtml("2026-01-01")) && /cal-chip--china/.test(cellHtml("2026-01-01")));
ok("Jan 2026 (all): 4 Jan shows the makeup marker", /cal-chip--makeup/.test(cellHtml("2026-01-04")));

segLme.fire("click");
ok("LME filter keeps the LME chip", /cal-chip--lme/.test(cellHtml("2026-01-01")));
ok("LME filter removes the China chip", !/cal-chip--china/.test(cellHtml("2026-01-01")));
ok("LME filter removes the makeup marker", !/cal-chip--makeup/.test(cellHtml("2026-01-04")));
ok("LME filter button is highlighted", segLme.classList.contains("is-active") && !segAll.classList.contains("is-active"));

segChina.fire("click");
ok("China filter shows the China chip", /cal-chip--china/.test(cellHtml("2026-01-01")));
ok("China filter hides the LME chip", !/cal-chip--lme/.test(cellHtml("2026-01-01")));
ok("China filter keeps the makeup marker", /cal-chip--makeup/.test(cellHtml("2026-01-04")));

/* an LME-only closure must disappear under the China filter */
segAll.fire("click");
goTo(2026, 4);
ok("May 2026 has an LME-only closure on 25 May", /cal-chip--lme/.test(cellHtml("2026-05-25")));
ok("25 May 2026 is not a China holiday", !/cal-chip--china/.test(cellHtml("2026-05-25")));
segChina.fire("click");
ok("China filter hides that LME-only day", !/cal-chip--lme/.test(cellHtml("2026-05-25")));

segAll.fire("click");
goTo(2026, 0);
ok("All filter restores both chips", /cal-chip--lme/.test(cellHtml("2026-01-01"))
  && /cal-chip--china/.test(cellHtml("2026-01-01")));
ok("All filter restores the makeup marker", /cal-chip--makeup/.test(cellHtml("2026-01-04")));
ok("filter choice is persisted", store.get("ui.calendarFilter") === "all", String(store.get("ui.calendarFilter")));

/* ---- day detail inspector ---- */
ok("detail panel describes the selected day",
  /detail-weekday/.test(detailEl.innerHTML) && /detail-month/.test(detailEl.innerHTML));
ok("detail panel has an LME section", /LME Holidays/.test(detailEl.innerHTML));
ok("detail panel has a China section", /China Holidays/.test(detailEl.innerHTML));

/* select 1 Oct 2026 via a simulated cell click */
(function () {
  const target = { closest: () => ({ getAttribute: () => "2026-10-01" }) };
  gridEl.fire("click", { target });
})();
ok("selecting 1 Oct 2026 updates the inspector", /Public holiday/.test(detailEl.innerHTML));
ok("inspector names the China festival", /National Day/.test(detailEl.innerHTML));

(function () {
  const target = { closest: () => ({ getAttribute: () => "2026-10-10" }) };
  gridEl.fire("click", { target });
})();
ok("inspector reports the makeup workday", /Makeup workday/.test(detailEl.innerHTML));

(function () {
  const target = { closest: () => ({ getAttribute: () => "2026-10-09" }) };
  gridEl.fire("click", { target });
})();
ok("a plain day reports normal trading + normal day",
  /normal trading day/.test(detailEl.innerHTML) && /Normal day/.test(detailEl.innerHTML));

/* ---- source block removed from the Calendar page (explicit product decision) ----
   Checked on several different days, including a holiday, a makeup workday and a
   plain day, and across years with and without bundled data. It must be absent from
   the generated DOM entirely — not merely hidden by CSS. */
function sourceFreeState(label) {
  const h = detailEl.innerHTML;
  ok(label + ": no source block element", !/detail-source/.test(h));
  ok(label + ": no source description text",
    !/Member Circular|State Council|verbatim full notice|Reference|official notice/i.test(h));
  ok(label + ": no retrieved date", !/retrieved/i.test(h));
  ok(label + ": no external link", !/<a\b/i.test(h));
  ok(label + ": no source URL", !/lme\.com|gov\.cn|http/i.test(h));
  ok(label + ": no per-year heading such as 'LME 2026'", !/<b>\s*(LME|China)\s+\d{4}\s*<\/b>/.test(h));
}

sourceFreeState("holiday day 2026-10-01");
(function () {
  const target = { closest: () => ({ getAttribute: () => "2026-10-10" }) };
  gridEl.fire("click", { target });
})();
sourceFreeState("makeup workday 2026-10-10");
(function () {
  const target = { closest: () => ({ getAttribute: () => "2026-10-09" }) };
  gridEl.fire("click", { target });
})();
sourceFreeState("plain day 2026-10-09");

/* a year with no data must still explain itself, but without a source block */
goTo(2027, 0);
sourceFreeState("future year 2027");
ok("2027 still reports 'Not yet announced' in the grid notice",
  /Not yet announced/.test(noticeEl.innerHTML || ""), noticeEl.innerHTML);
goTo(2019, 0);
sourceFreeState("past year 2019 without data");
ok("2019 still explains the missing data in the grid notice",
  /No verified/.test(noticeEl.innerHTML || ""), noticeEl.innerHTML);
goTo(2026, 9);
(function () {
  const target = { closest: () => ({ getAttribute: () => "2026-10-09" }) };
  gridEl.fire("click", { target });
})();

/* the data itself must be untouched by the UI change */
ok("holiday data still carries its internal source record",
  ["LME", "China"].every((region) =>
    Object.keys(DATA.regions[region].years).every((y) => {
      const s = DATA.regions[region].years[y].source;
      return !!(s && s.name && s.url && s.retrieved);
    })));

/* ---- month summary ---- */
goTo(2026, 9);
ok("October 2026 summary counts the China holidays", /China holidays?/.test(subEl.textContent), subEl.textContent);

/* ---- years without data ---- */
goTo(2027, 0);
ok("a future year reports 'Not yet announced'", /Not yet announced/.test((noticeEl.innerHTML || "") + detailEl.innerHTML));
ok("2027 grid still renders", cells().length === 42);

goTo(2019, 0);
ok("a past year without bundled data says so instead of guessing",
  /No verified/.test(noticeEl.innerHTML || ""), noticeEl.innerHTML);

goTo(2026, 9);
ok("returning to 2026 clears the notice", (noticeEl.innerHTML || "") === "");

/* ---- Today button ---- */
goTo(2020, 0);
todayBtn.fire("click");
const t = currentShown();
ok("Today button returns to the current month",
  t && t.year === new Date().getFullYear() && t.month === new Date().getMonth());

/* ---- cross-year browsing ---- */
goTo(2026, 11);
nextBtn.fire("click");
ok("December 2026 → January 2027 crosses the year boundary", titleEl.textContent === "January 2027",
  titleEl.textContent);
prevBtn.fire("click");
ok("January 2027 → December 2026 crosses back", titleEl.textContent === "December 2026", titleEl.textContent);

/* ---- sidebar collapse ---- */
const toggler = els["sidebar-toggle"];
ok("sidebar starts expanded", !app.classList.contains("sidebar-collapsed"));
toggler.fire("click");
ok("toggle collapses the sidebar to icons only", app.classList.contains("sidebar-collapsed"));
ok("collapse is persisted", store.get("ui.sidebarCollapsed") === "1", String(store.get("ui.sidebarCollapsed")));
toggler.fire("click");
ok("toggle expands it again", !app.classList.contains("sidebar-collapsed"));
ok("aria-expanded reflects the state", toggler.getAttribute("aria-expanded") === "true");

/* ---- view persistence ---- */
ok("the chosen view is persisted", store.get("ui.activeView") === "calendar", String(store.get("ui.activeView")));
navDashboard.fire("click");
ok("switching back to Dashboard works", !dashboardPanel.classList.contains("hidden"));
ok("Dashboard selection is persisted", store.get("ui.activeView") === "dashboard");

/* ---- data note ---- */
ok("footer note lists the covered years", /2024–2026/.test(els["cal-data-note"].textContent || ""),
  els["cal-data-note"].textContent);

/* ==========================================================================
   5. The Desktop Widget Panel must be completely unaffected
   ========================================================================== */

console.log("\n=== desktop panel isolation ===");

/* (a) calendar.js must bail out immediately in widget mode */
const widgetDocumentElement = new El("html", "widget-mode");
const widgetCalls = { getElementById: 0, querySelectorAll: 0, addEventListener: 0 };
const widgetDocument = {
  documentElement: widgetDocumentElement,
  getElementById: () => { widgetCalls.getElementById++; return null; },
  querySelectorAll: () => { widgetCalls.querySelectorAll++; return []; },
  addEventListener: () => { widgetCalls.addEventListener++; },
};
const widgetWindow = { localStorage: localStorageStub, HOLIDAY_DATA: DATA, addEventListener: () => {} };

let widgetThrew = null;
try {
  new Function("window", "document", CAL_SRC)(widgetWindow, widgetDocument);
} catch (err) {
  widgetThrew = err;
}
ok("calendar.js does not throw in widget mode", widgetThrew === null, widgetThrew && widgetThrew.message);
ok("calendar.js reads no elements in widget mode", widgetCalls.getElementById === 0,
  "getElementById called " + widgetCalls.getElementById + "x");
ok("calendar.js binds no handlers in widget mode",
  widgetCalls.querySelectorAll === 0 && widgetCalls.addEventListener === 0);
ok("widget-mode html keeps its class untouched", widgetDocumentElement.classList.contains("widget-mode"));

/* (b) the stylesheet must hide the new shell and restore the panel layout */
const CSS = fs.readFileSync(path.join(__dirname, "style.css"), "utf8");

const widgetSectionAt = CSS.indexOf("Desktop Widget mode (Electron transparent panel)");
const calSectionAt = CSS.indexOf("App shell: Sidebar + main content");
ok("style.css has the app-shell/sidebar section", calSectionAt !== -1);
ok("the widget-mode section comes after it (so it wins)", widgetSectionAt > calSectionAt,
  "widget@" + widgetSectionAt + " shell@" + calSectionAt);

function ruleFor(selector) {
  const i = CSS.indexOf(selector);
  if (i === -1) return "";
  return CSS.slice(i, CSS.indexOf("}", i) + 1);
}

ok("widget mode hides the sidebar",
  /display:\s*none\s*!important/.test(ruleFor("html.widget-mode .sidebar,")));
ok("widget mode hides the calendar view",
  /display:\s*none\s*!important/.test(ruleFor("html.widget-mode .calendar-view")));
ok("widget mode flattens the .app wrapper back to a block",
  /\.app\s*\{[^}]*display:\s*block/.test(ruleFor("html.widget-mode .app")));
ok("widget mode flattens the .app-main wrapper",
  /\.app-main\s*\{[^}]*display:\s*block/.test(ruleFor("html.widget-mode .app-main")));

/* (c) the panel still measures .page, and .page is still the panel root */
ok("style.css still pins the panel width on .page",
  /html\.widget-mode \.page\s*\{[^}]*width:\s*var\(--panel-width/.test(CSS));
ok("style.css still zeroes the widget .page margin",
  /html\.widget-mode \.page\s*\{[^}]*margin:\s*0/.test(CSS));

/* (d) index.html structure: sidebar + calendar live inside .app, and .page is intact */
const HTML = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
ok("index.html has the .app shell", /<div class="app" id="app">/.test(HTML));
ok("index.html has the sidebar", /<aside class="sidebar" id="sidebar"/.test(HTML));
ok("index.html has a Calendar nav item", /data-view="calendar"/.test(HTML));
ok("index.html has a Dashboard nav item", /data-view="dashboard"/.test(HTML));
ok("Calendar is the first nav item",
  HTML.indexOf('data-view="calendar"') < HTML.indexOf('data-view="dashboard"'));
ok("no extra decoration-only nav items",
  (HTML.match(/class="nav-item[\s"]/g) || []).length === 3,
  String((HTML.match(/class="nav-item[\s"]/g) || []).length));
ok("the three nav items are Calendar, Dashboard and History",
  ["calendar", "dashboard", "history"].every((v) => HTML.indexOf('data-view="' + v + '"') !== -1));
ok("the five widgets are all still present",
  ["today", "date", "stats", "goals", "daily"].every((w) => HTML.indexOf('data-widget="' + w + '"') !== -1));
ok("the calendar module and data bundle are loaded",
  /calendar\/holidays-data\.js/.test(HTML) && /calendar\/calendar\.js/.test(HTML));
ok("the widget-mode detection script is unchanged",
  /mode=widget/.test(HTML) && /classList\.add\("widget-mode"\)/.test(HTML));
ok("the panel bridge is still loaded last",
  HTML.indexOf("electron/widget-bridge.js") > HTML.indexOf("calendar/calendar.js"));

/* (e) index.html must actually provide every hook calendar.js looks up */
const REQUIRED_IDS = [
  "app", "sidebar-toggle", "calendar-view",
  "cal-title", "cal-sub", "cal-grid", "cal-notice", "cal-detail",
  "cal-prev", "cal-next", "cal-today", "cal-data-note",
];
const missingIds = REQUIRED_IDS.filter((id) => HTML.indexOf('id="' + id + '"') === -1);
ok("index.html provides every id calendar.js looks up", missingIds.length === 0, missingIds.join(","));
ok("index.html provides 3 nav items with data-view",
  (HTML.match(/class="nav-item[^"]*" data-view=/g) || []).length === 3,
  String((HTML.match(/class="nav-item[^"]*" data-view=/g) || []).length));
ok("index.html provides 3 view panels",
  (HTML.match(/data-view-panel=/g) || []).length === 3,
  String((HTML.match(/data-view-panel=/g) || []).length));
ok("every nav item has a matching view panel", (() => {
  const navs = (HTML.match(/data-view="([a-z]+)"/g) || []).map((s) => s.match(/"([a-z]+)"/)[1]);
  const panels = (HTML.match(/data-view-panel="([a-z]+)"/g) || []).map((s) => s.match(/"([a-z]+)"/)[1]);
  return navs.length === 3 && navs.every((v) => panels.indexOf(v) !== -1);
})());
ok("the History store and UI are loaded, store first",
  HTML.indexOf("history/history-store.js") > HTML.indexOf("script.js") &&
  HTML.indexOf("history/history.js") > HTML.indexOf("history/history-store.js"));
ok("index.html provides 3 filter buttons",
  (HTML.match(/class="seg-btn[^"]*" data-filter=/g) || []).length === 3);
ok("index.html has the 7 weekday headers (Mon–Sun)",
  ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].every((d) => HTML.indexOf(">" + d + "<") !== -1));

/* tag balance sanity for the shell we added */
const opens = (HTML.match(/<div\b/g) || []).length;
const closes = (HTML.match(/<\/div>/g) || []).length;
ok("index.html <div> tags balance", opens === closes, opens + " open / " + closes + " close");
const aOpens = (HTML.match(/<aside\b/g) || []).length;
const aCloses = (HTML.match(/<\/aside>/g) || []).length;
ok("index.html <aside> tags balance", aOpens === aCloses, aOpens + "/" + aCloses);
const sOpens = (HTML.match(/<section\b/g) || []).length;
const sCloses = (HTML.match(/<\/section>/g) || []).length;
ok("index.html <section> tags balance", sOpens === sCloses, sOpens + "/" + sCloses);

/* ==========================================================================
   6. Calendar width consistency (regression: July 2026 came out narrow)
   ========================================================================== */

console.log("\n=== calendar width consistency ===");

/* (a) the render path must never write an inline width, whatever month/filter */
ok("no inline style is ever written while switching months/years/filters",
  styleWrites === 0, styleWrites + " inline style write(s)");

/* (b) every month must lay out through the same CSS — no per-month rules */
const MONTH_WORDS = ["january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december"];
const calCssStart = CSS.indexOf("Calendar view (Apple Calendar style month grid)");
const calCssEnd = CSS.indexOf("Desktop Widget mode (Electron transparent panel)");
const CAL_CSS = CSS.slice(calCssStart, calCssEnd).replace(/\/\*[\s\S]*?\*\//g, " ");
ok("calendar CSS section was located", calCssStart !== -1 && calCssEnd > calCssStart);
ok("no CSS rule is scoped to a specific month name",
  !MONTH_WORDS.some((m) => CAL_CSS.toLowerCase().indexOf(m) !== -1));

/* the removed source block must not linger as dead/placeholder styling either */
ok("the .detail-source styling is gone from the stylesheet",
  CSS.indexOf("detail-source") === -1);

/* (c) the container must be explicitly full-width and content-independent */
const monthsRule = ruleFor(".cal-month {");
ok(".cal-month sets width: 100%", /width:\s*100%/.test(monthsRule), monthsRule);
ok(".cal-month cannot be content-sized (no auto/fit-content width)",
  !/width:\s*(auto|fit-content|max-content|min-content)/.test(monthsRule), monthsRule);
ok(".cal-month keeps min-width: 0 so it may shrink below its content",
  /min-width:\s*0/.test(monthsRule));
ok(".cal-month keeps max-width: 100%", /max-width:\s*100%/.test(monthsRule));

/* (d) both flex directions must produce a full-width .cal-month */
const bodyRule = ruleFor(".cal-body {");
ok(".cal-body is a flex container", /display:\s*flex/.test(bodyRule), bodyRule);

const mq1120 = CSS.slice(CSS.indexOf("@media (max-width: 1120px)"));
const mq1120Block = mq1120.slice(0, mq1120.indexOf("\n}\n") + 3);
ok("the column-mode breakpoint sets align-items: stretch on .cal-body",
  /\.cal-body\s*\{[^}]*align-items:\s*stretch/.test(mq1120Block), mq1120Block.slice(0, 200));
ok("the column-mode breakpoint re-asserts width: 100% on .cal-month",
  /\.cal-month\s*\{[^}]*width:\s*100%/.test(mq1120Block));
ok("the column-mode breakpoint keeps .cal-detail full width",
  /\.cal-detail\s*\{[^}]*width:\s*100%/.test(mq1120Block));
ok("the row-mode default still stops the inspector stretching vertically",
  /align-items:\s*flex-start/.test(bodyRule), bodyRule);

/* (e) 7 equal columns, never shrunk to content */
const weekdaysRule = ruleFor(".cal-weekdays {");
const gridRule = ruleFor(".cal-grid {");
ok("weekday header uses 7 tracks of minmax(0,1fr)",
  /repeat\(7,\s*minmax\(0,\s*1fr\)\)/.test(weekdaysRule), weekdaysRule);
ok("day grid uses 7 tracks of minmax(0,1fr)",
  /repeat\(7,\s*minmax\(0,\s*1fr\)\)/.test(gridRule), gridRule);
ok("no bare repeat(7, 1fr) remains (min-content could widen a column)",
  !/repeat\(7,\s*1fr\)/.test(CSS));
ok("the day grid is explicitly full width", /width:\s*100%/.test(gridRule), gridRule);
ok("cells keep min-width: 0", /min-width:\s*0/.test(ruleFor(".cal-cell {")));

/* (f) long holiday chips must not be able to force or break the layout */
const chipRule = ruleFor(".cal-chip {");
ok("chips clip with an ellipsis instead of overflowing",
  /text-overflow:\s*ellipsis/.test(chipRule) && /overflow:\s*hidden/.test(chipRule),
  chipRule);
ok(".cal-month clips any residual overflow", /overflow:\s*hidden/.test(monthsRule));

/* (g) the same width must hold for a holiday-free month, a holiday-heavy month,
       and under every filter — the DOM output is identical in structure */
goTo(2026, 6); // July 2026 — no holidays at all
const julyCells = cells().length;
const julyChips = (gridEl.innerHTML.match(/cal-chip/g) || []).length;
goTo(2026, 7); // August 2026 — has the Summer Bank Holiday
const augCells = cells().length;
const augChips = (gridEl.innerHTML.match(/cal-chip/g) || []).length;
goTo(2026, 8); // September 2026 — Mid-Autumn
const sepCells = cells().length;

ok("July 2026 renders the same 42-cell grid as August 2026", julyCells === 42 && augCells === 42);
ok("September 2026 renders the same 42-cell grid too", sepCells === 42);

/* Structural proof that width cannot depend on content: the grid markup carries no
   per-month sizing at all — only the same 42 class/data-date cells. */
ok("July 2026 (holiday-free) still emits 42 identical cell wrappers",
  (gridEl.innerHTML.match(/<div class="cal-cell/g) || []).length === 42);

goTo(2026, 6);
const julyAll = (gridEl.innerHTML.match(/cal-chip/g) || []).length;
segLme.fire("click");
const julyLme = (gridEl.innerHTML.match(/cal-chip/g) || []).length;
segChina.fire("click");
const julyChina = (gridEl.innerHTML.match(/cal-chip/g) || []).length;
segAll.fire("click");
ok("filtering changes only chips, never the cell count or grid structure",
  (gridEl.innerHTML.match(/<div class="cal-cell/g) || []).length === 42);
ok("July 2026 genuinely has no holidays (the case that used to collapse)",
  julyAll === 0 && julyLme === 0 && julyChina === 0, "chips=" + julyAll);

ok("still no inline style writes after all the month/filter switching", styleWrites === 0,
  styleWrites + " write(s)");

goTo(2026, 9);

/* ========================================================================== */

console.log("\n" + (fail === 0 ? "ALL CALENDAR TESTS PASSED" : fail + " TEST(S) FAILED") +
  "  (" + pass + " passed)");
process.exit(fail === 0 ? 0 : 1);
