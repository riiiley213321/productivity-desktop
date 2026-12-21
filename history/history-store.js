"use strict";

/* ==========================================================================
 * History — storage + recording engine (no UI).
 *
 * Loaded in BOTH windows (desktop widget panel and Dashboard) so that every
 * task mutation is recorded no matter which window made it. The History *UI*
 * lives in history/history.js and only runs in the full Dashboard.
 *
 * Storage: localStorage key "todo.history" (existing todo.* keys are untouched).
 *
 * Day record
 * ----------
 *   days["YYYY-MM-DD"] = {
 *     date, today[], daily[], ongoing[], initialized, updatedAt, clearedAt?
 *   }
 *
 * Task record (a deep copy — never a reference to the live Dashboard task)
 *   { id, text, completed, completedAt?, createdAt, subtasks[] }
 * Subtask record
 *   { id, text, completed, completedAt? }
 *
 * Categories are the existing Dashboard task types so nothing has to be
 * translated: today → "Today", daily → "This Month", ongoing → "Goals".
 * ========================================================================== */

(function (global) {
  var KEY = "todo.history";
  var IMPORT_FORMAT = "productivity-history";
  var VERSION = 1;

  var CATEGORIES = ["today", "daily", "ongoing"];
  var CATEGORY_LABELS = { today: "Today", daily: "This Month", ongoing: "Goals" };

  var ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

  /* ------------------------------------------------------------ utilities */

  var clock = null; // injectable for tests
  function nowMs() {
    return clock ? clock() : Date.now();
  }

  function pad2(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function dateString(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function todayString() {
    return dateString(new Date(nowMs()));
  }

  function isRealDate(iso) {
    if (!ISO_DATE.test(iso)) return false;
    var p = iso.split("-").map(Number);
    var d = new Date(p[0], p[1] - 1, p[2]);
    return d.getFullYear() === p[0] && d.getMonth() === p[1] - 1 && d.getDate() === p[2];
  }

  function categoryLabel(type) {
    return CATEGORY_LABELS[type] || type;
  }

  /** "14:35" in the user's local time — the only time format History shows. */
  function formatTime(ms) {
    if (typeof ms !== "number" || !isFinite(ms)) return "";
    var d = new Date(ms);
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  var MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  /**
   * "Sep 15, 2026" from either shape of time value — a real epoch timestamp or a
   * date-only back-filled string. Returns "" when nothing reliable is known, so
   * the caller can show its own placeholder instead of a made-up date.
   */
  function formatDate(at, date) {
    var d = null;
    if (typeof at === "number" && isFinite(at)) {
      d = new Date(at);
    } else if (isDateOnly(date)) {
      var p = date.split("-").map(Number);
      d = new Date(p[0], p[1] - 1, p[2]);
    }
    if (!d || isNaN(d.getTime())) return "";
    return MONTH_ABBR[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear();
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function genId() {
    var b = bridge();
    if (b && typeof b.genId === "function") return b.genId();
    return nowMs().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function bridge() {
    return global.DashboardBridge || null;
  }

  function storage() {
    try {
      return global.localStorage || null;
    } catch (e) {
      return null;
    }
  }

  /* --------------------------------------------------------- state load/save */

  function emptyState() {
    return { version: VERSION, createdAt: nowMs(), lastSeenDate: null, days: {} };
  }

  function normalizeState(raw) {
    if (!raw || typeof raw !== "object") return null;
    var st = {
      version: VERSION,
      createdAt: typeof raw.createdAt === "number" ? raw.createdAt : nowMs(),
      lastSeenDate: typeof raw.lastSeenDate === "string" ? raw.lastSeenDate : null,
      days: {},
    };
    var days = raw.days && typeof raw.days === "object" ? raw.days : {};
    Object.keys(days).forEach(function (date) {
      if (!isRealDate(date)) return; // ignore corrupt keys, never delete storage
      var d = normalizeDay(days[date], date);
      if (d) st.days[date] = d;
    });
    return st;
  }

  function normalizeDay(raw, date) {
    if (!raw || typeof raw !== "object") return null;
    var day = {
      date: date,
      today: normalizeList(raw.today),
      daily: normalizeList(raw.daily),
      ongoing: normalizeList(raw.ongoing),
      initialized: raw.initialized !== false,
      updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : nowMs(),
    };
    if (typeof raw.clearedAt === "number") day.clearedAt = raw.clearedAt;
    return day;
  }

  function isDateOnly(v) {
    return typeof v === "string" && isRealDate(v);
  }

  /**
   * Copy the optional time fields across verbatim.
   *
   * Two shapes are allowed and they are NOT interchangeable:
   *   createdAt / completedAt   — a real epoch-ms timestamp (we know the moment)
   *   createdDate / completedDate — "YYYY-MM-DD" only (the user back-filled a
   *                                 past day, so only the date is genuinely known)
   *
   * Nothing is ever invented here. A record with no time field at all stays
   * without one and the UI reports "Unknown" — the day it first appears in
   * History is never used as a substitute creation time.
   */
  function copyTimes(rec, src) {
    if (typeof src.createdAt === "number" && isFinite(src.createdAt)) rec.createdAt = src.createdAt;
    if (isDateOnly(src.createdDate)) rec.createdDate = src.createdDate;
    if (rec.completed) {
      if (typeof src.completedAt === "number" && isFinite(src.completedAt)) rec.completedAt = src.completedAt;
      if (isDateOnly(src.completedDate)) rec.completedDate = src.completedDate;
    }
    return rec;
  }

  function normalizeList(list) {
    if (!Array.isArray(list)) return [];
    var seen = {};
    var out = [];
    list.forEach(function (t) {
      if (!t || typeof t !== "object") return;
      if (typeof t.id !== "string" || !t.id) return;
      if (typeof t.text !== "string") return;
      if (seen[t.id]) return; // one record per id per category
      seen[t.id] = true;
      var rec = copyTimes(
        {
          id: t.id,
          text: t.text,
          completed: !!t.completed,
          subtasks: normalizeSubtasks(t.subtasks),
        },
        t
      );
      if (CATEGORIES.indexOf(t.taskType) !== -1) rec.taskType = t.taskType;
      out.push(rec);
    });
    return out;
  }

  function normalizeSubtasks(list) {
    if (!Array.isArray(list)) return [];
    var seen = {};
    var out = [];
    list.forEach(function (s) {
      if (!s || typeof s !== "object") return;
      if (typeof s.id !== "string" || !s.id) return;
      if (typeof s.text !== "string") return;
      if (seen[s.id]) return;
      seen[s.id] = true;
      var rec = copyTimes({ id: s.id, text: s.text, completed: !!s.completed }, s);
      // stable parent link: kept when present, otherwise implied by nesting
      if (typeof s.parentId === "string" && s.parentId) rec.parentId = s.parentId;
      if (CATEGORIES.indexOf(s.taskType) !== -1) rec.taskType = s.taskType;
      out.push(rec);
    });
    return out;
  }

  /** Returns the state, or null when the stored value exists but is corrupt. */
  function load() {
    var s = storage();
    if (!s) return emptyState();
    var raw;
    try {
      raw = s.getItem(KEY);
    } catch (e) {
      return emptyState();
    }
    if (raw == null || raw === "") return emptyState();
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      console.warn("[history] stored history is not valid JSON — refusing to overwrite it");
      return null;
    }
    var st = normalizeState(parsed);
    if (!st) {
      console.warn("[history] stored history has an unexpected shape — refusing to overwrite it");
      return null;
    }
    return st;
  }

  /** Persists and verifies the write. Only a verified write counts as success. */
  function persist(state) {
    var s = storage();
    if (!s) return false;
    var str;
    try {
      str = JSON.stringify(state);
    } catch (e) {
      return false;
    }
    try {
      s.setItem(KEY, str);
      return s.getItem(KEY) === str; // read-back verification
    } catch (e) {
      console.warn("[history] save failed", e);
      return false;
    }
  }

  /**
   * Read-modify-write. Always re-reads the newest persisted state first, so two
   * windows editing concurrently build on each other instead of clobbering.
   * Returns the new state, or null on failure — in which case nothing was
   * written and the previous data is still intact.
   */
  function mutate(fn) {
    var st = load();
    if (!st) return null;
    var result = fn(st);
    if (result === false) return st; // intentional no-op
    if (!persist(st)) return null;
    return st;
  }

  /* -------------------------------------------------------------- accessors */

  function ensureDay(state, date) {
    if (!state.days[date]) {
      state.days[date] = {
        date: date,
        today: [],
        daily: [],
        ongoing: [],
        initialized: true,
        updatedAt: nowMs(),
      };
    }
    return state.days[date];
  }

  function getDay(date) {
    var st = load();
    if (!st) return null;
    return st.days[date] || null;
  }

  function findTask(day, type, id) {
    var list = day[type] || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function findSubtask(day, type, taskId, subId) {
    var t = findTask(day, type, taskId);
    if (!t) return null;
    var subs = t.subtasks || [];
    for (var i = 0; i < subs.length; i++) if (subs[i].id === subId) return subs[i];
    return null;
  }

  function touch(day) {
    day.updatedAt = nowMs();
  }

  /**
   * Stamp a creation/completion on a record.
   *
   *   today     → a real epoch timestamp, because the moment is being witnessed
   *   past date → that date only. The user is back-filling a day, so the clock
   *               time is genuinely unknown and is NOT invented; the search
   *               result then shows just the date.
   *
   * This is how "allow setting the actual start/completion date" works without
   * any extra UI: you add the task to the day it started and tick it on the day
   * it was finished.
   */
  function stampCreation(rec, date) {
    delete rec.createdAt;
    delete rec.createdDate;
    if (date === todayString()) rec.createdAt = nowMs();
    else rec.createdDate = date;
  }

  function stampCompletion(rec, date) {
    delete rec.completedAt;
    delete rec.completedDate;
    if (rec.completed) {
      if (date === todayString()) rec.completedAt = nowMs();
      else rec.completedDate = date;
    }
  }

  /* --------------------------------------------------- dashboard → history */

  /** New history record copied from a live Dashboard task (never fabricated). */
  function recordFromDashTask(task, type) {
    var rec = {
      id: task.id,
      text: task.text,
      completed: !!task.completed,
      taskType: type,
      subtasks: (Array.isArray(task.subtasks) ? task.subtasks : []).map(function (s) {
        return { id: s.id, text: s.text, completed: false, parentId: task.id, taskType: type };
      }),
    };
    // Only a real timestamp is carried over. If the Dashboard task has no
    // created time we leave it unknown rather than stamping "now" (which would
    // silently claim the task was created at upgrade time).
    if (typeof task.createdAt === "number" && isFinite(task.createdAt)) rec.createdAt = task.createdAt;
    return rec;
  }

  /**
   * Merge a live Dashboard task into an existing history record.
   *
   * `createdAt` is the task's own first-creation time and is never touched by an
   * edit or by a day rollover — that is what makes a repeating This Month task
   * keep its original start date on every day it appears.
   *
   * Subtasks are matched by id: completion state already recorded in History is
   * preserved, and subtasks that were completed (and therefore vanished from the
   * Dashboard) stay in History instead of being resurrected.
   */
  function mergeDashTask(rec, task, type) {
    rec.text = task.text;
    if (typeof task.createdAt === "number" && isFinite(task.createdAt)) rec.createdAt = task.createdAt;
    if (type) rec.taskType = type;

    var wasCompleted = rec.completed;
    rec.completed = !!task.completed;
    if (!rec.completed) {
      // un-completing clears the completion time (both shapes)
      delete rec.completedAt;
      delete rec.completedDate;
    } else if (!wasCompleted && typeof rec.completedAt !== "number" && !rec.completedDate) {
      rec.completedAt = nowMs(); // a real completion happening now
    }

    var subs = Array.isArray(rec.subtasks) ? rec.subtasks : [];
    var byId = {};
    subs.forEach(function (s) {
      byId[s.id] = s;
    });
    (Array.isArray(task.subtasks) ? task.subtasks : []).forEach(function (ds) {
      var existing = byId[ds.id];
      if (existing) {
        existing.text = ds.text;
        existing.parentId = rec.id;
        if (type) existing.taskType = type;
      } else {
        subs.push({ id: ds.id, text: ds.text, completed: false, parentId: rec.id, taskType: type });
      }
    });
    rec.subtasks = subs;
    return rec;
  }

  function upsertDashTask(day, type, task) {
    var rec = findTask(day, type, task.id);
    if (rec) return mergeDashTask(rec, task, type);
    rec = recordFromDashTask(task, type);
    day[type].push(rec);
    return rec;
  }

  /** Everything the Dashboard currently holds, for day initialisation. */
  function dashSnapshot() {
    var b = bridge();
    if (!b || !b.data) return { today: [], daily: [], ongoing: [] };
    return {
      today: Array.isArray(b.data.today) ? b.data.today : [],
      daily: Array.isArray(b.data.daily) ? b.data.daily : [],
      ongoing: Array.isArray(b.data.ongoing) ? b.data.ongoing : [],
    };
  }

  /* --------------------------------------------------------------- public ops */

  /**
   * Snapshot a day for the first time. Existing days are never re-snapshotted,
   * so a cleared day stays cleared and a date the clock rolled back onto keeps
   * its manual edits. Goals are deliberately NOT imported.
   */
  function initDay(date, snapshot) {
    return mutate(function (st) {
      if (st.days[date]) {
        st.lastSeenDate = todayString();
        return false; // already initialised — event-driven updates only
      }
      var snap = snapshot || dashSnapshot();
      var day = ensureDay(st, date);
      (snap.today || []).forEach(function (t) {
        day.today.push(recordFromDashTask(t, "today"));
      });
      (snap.daily || []).forEach(function (t) {
        day.daily.push(recordFromDashTask(t, "daily"));
      });
      touch(day);
      st.lastSeenDate = todayString();
    });
  }

  /** Record/refresh a Dashboard task into today's history. */
  function syncDashTask(type, task) {
    if (CATEGORIES.indexOf(type) === -1 || !task || typeof task.id !== "string") return null;
    var date = todayString();
    return mutate(function (st) {
      var day = ensureDay(st, date);
      upsertDashTask(day, type, task);
      touch(day);
    });
  }

  function removeDashTask(type, id) {
    if (CATEGORIES.indexOf(type) === -1) return null;
    var date = todayString();
    return mutate(function (st) {
      var day = st.days[date];
      if (!day) return false;
      var before = day[type].length;
      day[type] = day[type].filter(function (t) {
        return t.id !== id;
      });
      if (day[type].length === before) return false;
      touch(day);
    });
  }

  /** Subtask completed in the Dashboard: History keeps it, with a strikethrough. */
  function completeDashSubtask(type, task, sub) {
    var date = todayString();
    return mutate(function (st) {
      var day = ensureDay(st, date);
      var rec = upsertDashTask(day, type, task);
      var existing = null;
      (rec.subtasks || []).forEach(function (s) {
        if (s.id === sub.id) existing = s;
      });
      if (!existing) {
        existing = { id: sub.id, text: sub.text, completed: false };
        rec.subtasks.push(existing);
      }
      existing.completed = true;
      existing.completedAt = nowMs();
      touch(day);
    });
  }

  /** Subtask deleted in the Dashboard: drop it from History (no tombstone). */
  function removeDashSubtask(type, task, sub) {
    var date = todayString();
    return mutate(function (st) {
      var day = ensureDay(st, date);
      var rec = upsertDashTask(day, type, task);
      var before = rec.subtasks.length;
      rec.subtasks = rec.subtasks.filter(function (s) {
        return s.id !== sub.id;
      });
      if (rec.subtasks.length === before) return false;
      touch(day);
    });
  }

  /* ------------------------------------------------------- explicit editing */

  function setTaskCompleted(date, type, id, completed) {
    return mutate(function (st) {
      var day = ensureDay(st, date);
      var rec = findTask(day, type, id);
      if (!rec) return false;
      rec.completed = !!completed;
      stampCompletion(rec, date);
      touch(day);
    });
  }

  function renameTask(date, type, id, text) {
    var clean = String(text == null ? "" : text).trim();
    if (!clean) return null;
    return mutate(function (st) {
      var day = ensureDay(st, date);
      var rec = findTask(day, type, id);
      if (!rec || rec.text === clean) return false;
      rec.text = clean;
      touch(day);
    });
  }

  function addManualTask(date, type, text) {
    var clean = String(text == null ? "" : text).trim();
    if (!clean) return null;
    return mutate(function (st) {
      var day = ensureDay(st, date);
      var rec = {
        id: genId(),
        text: clean,
        completed: false,
        taskType: type,
        subtasks: [],
      };
      stampCreation(rec, date);
      day[type].push(rec);
      touch(day);
    });
  }

  function removeTask(date, type, id) {
    return mutate(function (st) {
      var day = st.days[date];
      if (!day) return false;
      var before = day[type].length;
      day[type] = day[type].filter(function (t) {
        return t.id !== id;
      });
      if (day[type].length === before) return false;
      touch(day);
    });
  }

  function addSubtask(date, type, parentId, text) {
    var clean = String(text == null ? "" : text).trim();
    if (!clean) return null;
    return mutate(function (st) {
      var day = ensureDay(st, date);
      var rec = findTask(day, type, parentId);
      if (!rec) return false;
      var sub = { id: genId(), text: clean, completed: false, parentId: rec.id, taskType: type };
      stampCreation(sub, date);
      rec.subtasks.push(sub);
      touch(day);
    });
  }

  function setSubtaskCompleted(date, type, parentId, subId, completed) {
    return mutate(function (st) {
      var day = ensureDay(st, date);
      var s = findSubtask(day, type, parentId, subId);
      if (!s) return false;
      s.completed = !!completed;
      stampCompletion(s, date);
      touch(day);
    });
  }

  function renameSubtask(date, type, parentId, subId, text) {
    var clean = String(text == null ? "" : text).trim();
    if (!clean) return null;
    return mutate(function (st) {
      var day = ensureDay(st, date);
      var s = findSubtask(day, type, parentId, subId);
      if (!s || s.text === clean) return false;
      s.text = clean;
      touch(day);
    });
  }

  function removeSubtask(date, type, parentId, subId) {
    return mutate(function (st) {
      var day = st.days[date];
      if (!day) return false;
      var rec = findTask(day, type, parentId);
      if (!rec) return false;
      var before = rec.subtasks.length;
      rec.subtasks = rec.subtasks.filter(function (s) {
        return s.id !== subId;
      });
      if (rec.subtasks.length === before) return false;
      touch(day);
    });
  }

  /** Reorder one category of one date. Ids that are unknown are ignored. */
  function reorder(date, type, orderedIds) {
    return mutate(function (st) {
      var day = st.days[date];
      if (!day) return false;
      var list = day[type] || [];
      var byId = {};
      list.forEach(function (t) {
        byId[t.id] = t;
      });
      var out = [];
      (orderedIds || []).forEach(function (id) {
        if (byId[id]) {
          out.push(byId[id]);
          delete byId[id];
        }
      });
      list.forEach(function (t) {
        if (byId[t.id]) out.push(t); // anything the DOM did not mention keeps its place
      });
      if (out.length !== list.length) return false;
      var changed = out.some(function (t, i) {
        return t.id !== list[i].id;
      });
      if (!changed) return false;
      day[type] = out;
      touch(day);
    });
  }

  function reorderSubtasks(date, type, parentId, orderedIds) {
    return mutate(function (st) {
      var day = st.days[date];
      if (!day) return false;
      var rec = findTask(day, type, parentId);
      if (!rec) return false;
      var byId = {};
      rec.subtasks.forEach(function (s) {
        byId[s.id] = s;
      });
      var out = [];
      (orderedIds || []).forEach(function (id) {
        if (byId[id]) {
          out.push(byId[id]);
          delete byId[id];
        }
      });
      rec.subtasks.forEach(function (s) {
        if (byId[s.id]) out.push(s);
      });
      if (out.length !== rec.subtasks.length) return false;
      var changed = out.some(function (s, i) {
        return s.id !== rec.subtasks[i].id;
      });
      if (!changed) return false;
      rec.subtasks = out;
      touch(day);
    });
  }

  /**
   * Clear Day. The day is marked initialised so the next dashboard sync cannot
   * resurrect what was just cleared.
   */
  function clearDay(date) {
    return mutate(function (st) {
      st.days[date] = {
        date: date,
        today: [],
        daily: [],
        ongoing: [],
        initialized: true,
        clearedAt: nowMs(),
        updatedAt: nowMs(),
      };
    });
  }

  /* ------------------------------------------------------------ dot colours */

  function dotColorFor(day) {
    if (!day) return "grey";
    var relevant = (day.today || []).concat(day.daily || []);
    if (!relevant.length) return "grey"; // Goals and subtasks never count
    var anyOpen = relevant.some(function (t) {
      return !t.completed;
    });
    return anyOpen ? "pink" : "green";
  }

  function dotColor(date) {
    return dotColorFor(getDay(date));
  }

  /* ---------------------------------------------------------------- search */

  var SEARCH_LABELS = { today: "Today", daily: "This Month", ongoing: "Goals \uD83C\uDF43" };

  function searchCategoryLabel(type) {
    return SEARCH_LABELS[type] || categoryLabel(type);
  }

  /** Earliest known creation time: a real timestamp wins over a back-filled date. */
  function earliestStart(bucket) {
    var best = null;
    bucket.forEach(function (b) {
      var candidate = null;
      if (typeof b.rec.createdAt === "number") candidate = { at: b.rec.createdAt, date: null };
      else if (isDateOnly(b.rec.createdDate)) candidate = { at: null, date: b.rec.createdDate };
      if (!candidate) return;
      if (!best) {
        best = candidate;
        return;
      }
      if (candidate.at != null && best.at != null) {
        if (candidate.at < best.at) best = candidate;
      } else if (candidate.at != null && best.at == null) {
        best = candidate; // a real time outranks a date-only value
      } else if (candidate.at == null && best.at == null && candidate.date < best.date) {
        best = candidate;
      }
    });
    return best;
  }

  /** Most recent completion across every day the record appears on. */
  function latestCompletion(bucket) {
    var best = null;
    bucket.forEach(function (b) {
      if (!b.rec.completed) return;
      var candidate = null;
      if (typeof b.rec.completedAt === "number") candidate = { at: b.rec.completedAt, date: null };
      else if (isDateOnly(b.rec.completedDate)) candidate = { at: null, date: b.rec.completedDate };
      else candidate = { at: null, date: null }; // completed, but no reliable time
      if (!best) {
        best = candidate;
        return;
      }
      if (candidate.at != null && best.at != null) {
        if (candidate.at > best.at) best = candidate;
      } else if (candidate.at != null && best.at == null) {
        best = candidate;
      } else if (candidate.at == null && best.at == null) {
        if (candidate.date && (!best.date || candidate.date > best.date)) best = candidate;
      }
    });
    return best;
  }

  /**
   * Search every task and subtask across all recorded days.
   *
   * Records are grouped by their **stable id** (subtasks by parentId/id), so a
   * task that appears on many days yields ONE result with its first start date
   * and its latest completion — while two different tasks that happen to share
   * a name stay separate.
   *
   * Status is decided against the live Dashboard when the task still exists
   * there, which is what stops a repeating This Month task from being reported
   * as permanently finished just because one day's instance was ticked.
   */
  function search(query, limit) {
    var q = String(query == null ? "" : query).trim().toLowerCase();
    if (!q) return [];
    var st = load();
    if (!st) return [];

    var buckets = {};
    var order = [];

    function bucket(key, seed) {
      if (!buckets[key]) {
        buckets[key] = { seed: seed, days: [], latest: null };
        order.push(key);
      }
      return buckets[key];
    }

    Object.keys(st.days)
      .sort()
      .forEach(function (date) {
        var day = st.days[date];
        CATEGORIES.forEach(function (type) {
          (day[type] || []).forEach(function (t) {
            var tb = bucket("t:" + type + ":" + t.id, {
              kind: "task",
              text: t.text,
              type: type,
              taskId: t.id,
            });
            tb.days.push({ date: date, rec: t });
            tb.latest = { text: t.text, parentText: null }; // newest name wins

            (t.subtasks || []).forEach(function (s) {
              var sb = bucket("s:" + (s.parentId || t.id) + ":" + s.id, {
                kind: "subtask",
                text: s.text,
                type: type,
                taskId: t.id,
                subtaskId: s.id,
                parentId: s.parentId || t.id,
                parentText: t.text,
              });
              sb.days.push({ date: date, rec: s });
              sb.latest = { text: s.text, parentText: t.text };
            });
          });
        });
      });

    var live = liveTasks();

    var hits = order
      .map(function (key) {
        var b = buckets[key];
        return buildHit(b, live);
      })
      .filter(function (hit) {
        return hit.text.toLowerCase().indexOf(q) !== -1;
      });

    // most recently active first, then alphabetical for a stable order
    hits.sort(function (a, b) {
      if (a.jumpDate !== b.jumpDate) return a.jumpDate < b.jumpDate ? 1 : -1;
      return a.text.localeCompare(b.text);
    });

    return hits.slice(0, limit || 60);
  }

  /** Today's live Dashboard tasks, keyed for status lookups. */
  function liveTasks() {
    var b = bridge();
    if (!b || !b.data) return null;
    var out = { tasks: {}, subtasks: {} };
    CATEGORIES.forEach(function (type) {
      (b.data[type] || []).forEach(function (t) {
        if (t && typeof t.id === "string") out.tasks[type + ":" + t.id] = t;
        (Array.isArray(t && t.subtasks) ? t.subtasks : []).forEach(function (s) {
          if (s && typeof s.id === "string") out.subtasks[t.id + ":" + s.id] = s;
        });
      });
    });
    return out;
  }

  function buildHit(b, live) {
    var seed = b.seed;
    // The newest recorded name is the task's current name and is what gets
    // displayed and matched, so a rename shows up here and an old name does not
    // resurrect itself from an older day's record.
    var latest = b.latest || {};
    var text = latest.text != null ? latest.text : seed.text;
    var parentText = latest.parentText != null ? latest.parentText : seed.parentText;
    var days = b.days.map(function (d) {
      return d.date;
    });
    var start = earliestStart(b.days);

    var status = "In Progress";
    var completed = null;

    if (seed.kind === "task") {
      var liveTask = live ? live.tasks[seed.type + ":" + seed.taskId] : null;
      if (liveTask) {
        // the task still exists → its current state is the truth, so one day's
        // tick of a repeating task is never mistaken for the final completion
        if (liveTask.completed) {
          status = "Completed";
          completed = latestCompletion(b.days);
        }
      } else {
        completed = latestCompletion(b.days);
        if (completed) status = "Completed";
      }
    } else {
      var liveSub = live ? live.subtasks[seed.taskId + ":" + seed.subtaskId] : null;
      if (liveSub) {
        if (liveSub.completed) {
          status = "Completed";
          completed = latestCompletion(b.days);
        }
      } else {
        completed = latestCompletion(b.days);
        if (completed) status = "Completed";
      }
    }

    return {
      kind: seed.kind,
      text: text,
      type: seed.type,
      category: seed.kind === "subtask" ? "Subtask" : searchCategoryLabel(seed.type),
      taskId: seed.taskId,
      subtaskId: seed.subtaskId,
      parentId: seed.parentId,
      parentText: parentText,
      // Started / Completed are { at, date } pairs; null means "no reliable time"
      startedAt: start ? start.at : null,
      startedDate: start ? start.date : null,
      completedAt: completed ? completed.at : null,
      completedDate: completed ? completed.date : null,
      status: status,
      firstDate: days[0] || null,
      lastDate: days[days.length - 1] || null,
      jumpDate: days[days.length - 1] || null,
      occurrences: days.length,
    };
  }

  /* --------------------------------------------------------- export/import */

  function buildExport() {
    var st = load();
    if (!st) return null;
    return {
      format: IMPORT_FORMAT,
      version: VERSION,
      exportedAt: new Date(nowMs()).toISOString(),
      categories: CATEGORY_LABELS,
      days: clone(st.days),
    };
  }

  /**
   * Structural validation. Collects every problem so the user sees exactly what
   * is wrong; an import only proceeds when this returns no errors.
   */
  function validateImport(obj) {
    var errors = [];
    var warnings = [];

    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      return { ok: false, errors: ["The file does not contain a JSON object."], warnings: [] };
    }
    if (obj.format !== IMPORT_FORMAT) {
      errors.push('Not a Productivity history file (expected format "' + IMPORT_FORMAT + '").');
    }
    if (typeof obj.version !== "number" || obj.version > VERSION) {
      errors.push("Unsupported history version: " + JSON.stringify(obj.version) + ".");
    }
    if (!obj.days || typeof obj.days !== "object" || Array.isArray(obj.days)) {
      errors.push('Missing or invalid "days" object.');
      return { ok: false, errors: errors, warnings: warnings };
    }

    var dates = Object.keys(obj.days);
    if (!dates.length) warnings.push("The file contains no days.");

    /** Time fields are optional, but a present one must be well formed. */
    function checkTimes(label, rec, reported) {
      if (rec.createdAt != null && (typeof rec.createdAt !== "number" || !isFinite(rec.createdAt))) {
        errors.push(label + ": createdAt must be a finite number.");
      }
      if (rec.completedAt != null && (typeof rec.completedAt !== "number" || !isFinite(rec.completedAt))) {
        errors.push(label + ": completedAt must be a finite number.");
      }
      ["createdDate", "completedDate"].forEach(function (key) {
        if (rec[key] != null && !isDateOnly(rec[key])) {
          errors.push(label + ": " + key + ' must be "YYYY-MM-DD".');
          if (!reported) reported.push(key);
        }
      });
      if (rec.completed === false && (rec.completedAt != null || rec.completedDate != null)) {
        warnings.push(label + ": completion time on a task that is not completed.");
      }
    }

    dates.forEach(function (date) {
      if (!isRealDate(date)) {
        errors.push("Invalid date key: " + date);
        return;
      }
      var day = obj.days[date];
      if (!day || typeof day !== "object") {
        errors.push(date + ": day value is not an object.");
        return;
      }
      CATEGORIES.forEach(function (type) {
        var list = day[type];
        if (list == null) return;
        if (!Array.isArray(list)) {
          errors.push(date + ": " + type + " is not an array.");
          return;
        }
        var seen = {};
        list.forEach(function (t, i) {
          if (!t || typeof t !== "object") {
            errors.push(date + ": " + type + "[" + i + "] is not an object.");
            return;
          }
          if (typeof t.id !== "string" || !t.id) {
            errors.push(date + ": " + type + "[" + i + "] has no string id.");
            return;
          }
          if (typeof t.text !== "string") {
            errors.push(date + ": " + type + "[" + i + "] has no string text.");
          }
          if (seen[t.id]) errors.push(date + ": duplicate " + type + " id " + t.id + ".");
          seen[t.id] = true;
          checkTimes(date + ": " + type + "[" + i + "]", t, []);

          if (t.subtasks == null) return;
          if (!Array.isArray(t.subtasks)) {
            errors.push(date + ": " + type + "[" + i + "].subtasks is not an array.");
            return;
          }
          var seenSub = {};
          t.subtasks.forEach(function (s, j) {
            if (!s || typeof s !== "object" || typeof s.id !== "string" || !s.id) {
              errors.push(date + ": " + type + "[" + i + "].subtasks[" + j + "] is invalid.");
              return;
            }
            if (typeof s.text !== "string") {
              errors.push(date + ": subtask " + s.id + " has no string text.");
            }
            if (seenSub[s.id]) errors.push(date + ": duplicate subtask id " + s.id + ".");
            seenSub[s.id] = true;
            checkTimes(date + ": subtask " + s.id, s, []);
          });
        });
      });
    });

    return { ok: errors.length === 0, errors: errors, warnings: warnings };
  }

  /** What a merge would change — shown to the user before anything is written. */
  function previewImport(obj) {
    var check = validateImport(obj);
    if (!check.ok) return { ok: false, errors: check.errors, warnings: check.warnings };

    var st = load();
    if (!st) {
      return {
        ok: false,
        errors: ["Local history could not be read, so importing is unsafe right now."],
        warnings: [],
      };
    }

    var preview = {
      ok: true,
      errors: [],
      warnings: check.warnings.slice(),
      newDays: [],
      existingDays: [],
      newTasks: 0,
      newSubtasks: 0,
      skippedTasks: 0,
      skippedSubtasks: 0,
      totalDaysInFile: 0,
    };

    Object.keys(obj.days).forEach(function (date) {
      if (!isRealDate(date)) return;
      preview.totalDaysInFile++;
      var incoming = normalizeDay(obj.days[date], date);
      if (!incoming) return;
      var local = st.days[date];

      if (!local) {
        preview.newDays.push(date);
        CATEGORIES.forEach(function (type) {
          (incoming[type] || []).forEach(function (t) {
            preview.newTasks++;
            preview.newSubtasks += (t.subtasks || []).length;
          });
        });
        return;
      }

      var added = 0;
      CATEGORIES.forEach(function (type) {
        var localIds = {};
        (local[type] || []).forEach(function (t) {
          localIds[t.id] = t;
        });
        (incoming[type] || []).forEach(function (t) {
          var existing = localIds[t.id];
          if (existing) {
            preview.skippedTasks++; // local edits always win
            preview.skippedSubtasks += (t.subtasks || []).length;
            return;
          }
          added++;
          preview.newTasks++;
          preview.newSubtasks += (t.subtasks || []).length;
        });
      });
      if (added) preview.existingDays.push({ date: date, addedTasks: added });
    });

    preview.newDays.sort();
    preview.existingDays.sort(function (a, b) {
      return a.date < b.date ? -1 : 1;
    });
    return preview;
  }

  /**
   * Smart merge. Local records are always kept; only missing days/tasks are
   * added (deduplicated by stable id). The whole merge is built first and
   * written once, so a failed save leaves the original data untouched.
   */
  function mergeImport(obj) {
    var preview = previewImport(obj);
    if (!preview.ok) return { ok: false, errors: preview.errors, preview: preview };

    var applied = { newDays: 0, newTasks: 0, newSubtasks: 0, skippedTasks: 0 };
    var st = mutate(function (state) {
      Object.keys(obj.days).forEach(function (date) {
        if (!isRealDate(date)) return;
        var incoming = normalizeDay(obj.days[date], date);
        if (!incoming) return;

        if (!state.days[date]) {
          state.days[date] = incoming;
          applied.newDays++;
          CATEGORIES.forEach(function (type) {
            (incoming[type] || []).forEach(function (t) {
              applied.newTasks++;
              applied.newSubtasks += (t.subtasks || []).length;
            });
          });
          return;
        }

        var local = state.days[date];
        CATEGORIES.forEach(function (type) {
          var localIds = {};
          (local[type] || []).forEach(function (t) {
            localIds[t.id] = true;
          });
          (incoming[type] || []).forEach(function (t) {
            if (localIds[t.id]) {
              applied.skippedTasks++;
              return;
            }
            local[type].push(t);
            applied.newTasks++;
            applied.newSubtasks += (t.subtasks || []).length;
          });
        });
        touch(local);
      });
    });

    if (!st) return { ok: false, errors: ["Could not save the merged history."], preview: preview };
    return { ok: true, applied: applied, preview: preview };
  }

  /* ------------------------------------------------------------------ hooks */

  /**
   * Runs on every page load in both windows.
   *
   * First enable  → records today's Today + This Month tasks (Goals are never
   *                 auto-imported).
   * A new day     → records that day from the Dashboard's post-rollover state.
   *
   * It never re-snapshots a day that already exists, so a Clear Day stays
   * cleared and a clock rollback onto a known date keeps its manual edits.
   * Idempotent, so the widget panel and the Dashboard can both call it.
   */
  function bootstrap() {
    var st = load();
    if (!st) return false;
    var today = todayString();
    if (st.lastSeenDate === today) return false;
    if (!st.days[today]) return initDay(today, null) !== null;
    return mutate(function (s) {
      s.lastSeenDate = today;
    }) !== null;
  }

  var Hooks = {
    onTaskAdded: function (type, task) {
      return syncDashTask(type, task);
    },
    onTaskChanged: function (type, task) {
      return syncDashTask(type, task);
    },
    onTaskDeleted: function (type, id) {
      return removeDashTask(type, id);
    },
    onSubtaskAdded: function (type, task /* , sub */) {
      return syncDashTask(type, task);
    },
    onSubtaskChanged: function (type, task /* , sub */) {
      // A rename keeps the id, the parent link and the completion state; only the
      // text is merged into today's record.
      return syncDashTask(type, task);
    },
    onSubtaskCompleted: function (type, task, sub) {
      return completeDashSubtask(type, task, sub);
    },
    onSubtaskDeleted: function (type, task, sub) {
      return removeDashSubtask(type, task, sub);
    },
    onDayRollover: function (fromDate, toDate) {
      // Yesterday is already recorded live and is never rewritten. Initialise
      // the new day from the Dashboard's post-rollover state.
      initDay(toDate || todayString(), null);
      return true;
    },
  };

  global.HistoryStore = {
    KEY: KEY,
    IMPORT_FORMAT: IMPORT_FORMAT,
    VERSION: VERSION,
    CATEGORIES: CATEGORIES,
    CATEGORY_LABELS: CATEGORY_LABELS,
    Hooks: Hooks,

    // clock injection (tests)
    setClock: function (fn) {
      clock = typeof fn === "function" ? fn : null;
    },

    // helpers
    todayString: todayString,
    dateString: dateString,
    isRealDate: isRealDate,
    categoryLabel: categoryLabel,
    searchCategoryLabel: searchCategoryLabel,
    formatTime: formatTime,
    formatDate: formatDate,

    // state
    load: load,
    persist: persist,
    mutate: mutate,
    getDay: getDay,
    emptyState: emptyState,

    // recording
    initDay: initDay,
    bootstrap: bootstrap,
    syncDashTask: syncDashTask,
    removeDashTask: removeDashTask,
    completeDashSubtask: completeDashSubtask,
    removeDashSubtask: removeDashSubtask,

    // editing
    setTaskCompleted: setTaskCompleted,
    renameTask: renameTask,
    addManualTask: addManualTask,
    removeTask: removeTask,
    addSubtask: addSubtask,
    setSubtaskCompleted: setSubtaskCompleted,
    renameSubtask: renameSubtask,
    removeSubtask: removeSubtask,
    reorder: reorder,
    reorderSubtasks: reorderSubtasks,
    clearDay: clearDay,

    // queries
    dotColorFor: dotColorFor,
    dotColor: dotColor,
    search: search,

    // backup
    buildExport: buildExport,
    validateImport: validateImport,
    previewImport: previewImport,
    mergeImport: mergeImport,
  };

  // Record today on first enable / first load of a new day. Runs in BOTH
  // windows — the widget panel never loads the History UI, but its task
  // changes must still be recorded. Idempotent.
  try {
    bootstrap();
  } catch (e) {
    console.warn("[history] bootstrap failed", e);
  }
})(typeof window !== "undefined" ? window : globalThis);
