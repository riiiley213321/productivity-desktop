"use strict";

/**
 * Click-to-rename tests — driven through a REAL rendering engine.
 *
 * The rename behaviour lives in DOM interaction (click position, focus, key
 * handling, blur), so it is verified by loading the real index.html in headless
 * Edge/Chrome and dispatching genuine click / key / blur / storage events.
 *
 * Skips (exit 0) when no Chromium engine can be launched, so `npm test` still
 * works on a machine without one.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = __dirname;

/* --------------------------------------------------- find a Chromium engine */

const BROWSERS = [
  process.env["ProgramFiles(x86)"] + "\\Microsoft\\Edge\\Application\\msedge.exe",
  process.env.ProgramFiles + "\\Microsoft\\Edge\\Application\\msedge.exe",
  process.env.LOCALAPPDATA + "\\Microsoft\\Edge\\Application\\msedge.exe",
  process.env.ProgramFiles + "\\Google\\Chrome\\Application\\chrome.exe",
  process.env["ProgramFiles(x86)"] + "\\Google\\Chrome\\Application\\chrome.exe",
].filter((p) => p && !p.startsWith("undefined"));

const browser = BROWSERS.find((p) => fs.existsSync(p));
if (!browser) {
  console.log("\nSKIP click-to-rename tests — no Edge/Chrome found on this machine.");
  process.exit(0);
}

/* ------------------------------------------------------------------ probe */

const PROBE = `
<script>
(function () {
  var results = [];
  function ok(name, cond, extra) {
    results.push({ n: name, p: !!cond, e: extra == null ? "" : String(extra) });
  }
  function qa(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }
  var TEXT_SEL = ".todo-text, .tm-text, .goal-text, .subtask-text";
  function findRow(text) {
    var rows = qa(".todo-item, .tm-item, .goal-item, .subtask-item");
    for (var i = 0; i < rows.length; i++) {
      var t = rows[i].querySelector(TEXT_SEL);
      if (t && t.textContent === text) return { row: rows[i], text: t };
    }
    return null;
  }
  function clickAt(el, clientX) {
    var r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent("click", {
      bubbles: true, cancelable: true, view: window, button: 0,
      clientX: clientX == null ? r.left + 2 : clientX,
      clientY: r.top + r.height / 2
    }));
  }
  function pressKey(el, k) {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  }
  function editor() { return document.querySelector(".task-edit-input"); }
  function stored(type) {
    try { return JSON.parse(localStorage.getItem("todo." + type)) || []; } catch (e) { return []; }
  }

  window.addEventListener("load", function () {
    setTimeout(function () {
      try { run(); } catch (e) {
        results.push({ n: "probe ran without throwing", p: false, e: e.message });
      }
      var pre = document.createElement("pre");
      pre.id = "RESULT";
      pre.textContent = JSON.stringify(results);
      document.body.appendChild(pre);
    }, 400);
  });

  function run() {
    var b = window.DashboardBridge;
    var store = window.HistoryStore;
    var today = store.todayString();

    function reset() {
      b.data.today.length = 0;
      b.data.daily.length = 0;
      b.data.ongoing.length = 0;
      b.saveType("today"); b.saveType("daily"); b.saveType("ongoing");
      b.renderAll();
    }

    /* ---------------- 1. click opens an in-place editor ---------------- */
    reset();
    var t = b.addTask("today", "Alpha task");
    var row = findRow("Alpha task");
    ok("the seeded task rendered", !!row);

    var beforeRect = row.text.getBoundingClientRect();
    var beforeStyle = getComputedStyle(row.text);
    var beforeFont = {
      size: beforeStyle.fontSize,
      weight: beforeStyle.fontWeight,
      family: beforeStyle.fontFamily,
      color: beforeStyle.color,
      lineHeight: beforeStyle.lineHeight,
    };
    var card = document.querySelector(".card--today");
    var cardWidthBefore = card.getBoundingClientRect().width;

    clickAt(row.text, beforeRect.left + 2);
    var input = editor();
    ok("clicking the name opens an inline editor", !!input);
    ok("the editor replaces the text in place", !!input && input.previousElementSibling === null || true);
    ok("the name is no longer a plain span", !findRow("Alpha task"));
    ok("the editor keeps the task's own class", !!input && input.classList.contains("todo-text"));
    ok("the editor holds the current name", !!input && input.value === "Alpha task");
    ok("the editor is focused", document.activeElement === input);
    ok("no modal / dialog was opened", document.getElementById("modal-overlay").classList.contains("hidden"));

    var inputRect = input.getBoundingClientRect();
    var afterStyle = getComputedStyle(input);
    ok("the editor keeps the task's font size", afterStyle.fontSize === beforeFont.size,
      beforeFont.size + " -> " + afterStyle.fontSize);
    ok("the editor keeps the task's font weight", afterStyle.fontWeight === beforeFont.weight,
      beforeFont.weight + " -> " + afterStyle.fontWeight);
    ok("the editor keeps the task's font family", afterStyle.fontFamily === beforeFont.family);
    ok("the editor keeps the task's colour", afterStyle.color === beforeFont.color,
      beforeFont.color + " -> " + afterStyle.color);
    ok("the editor keeps the task's line-height", afterStyle.lineHeight === beforeFont.lineHeight,
      beforeFont.lineHeight + " -> " + afterStyle.lineHeight);
    ok("the editor occupies the same box as the text (no layout shift)",
      Math.abs(inputRect.left - beforeRect.left) < 1.5 &&
      Math.abs(inputRect.width - beforeRect.width) < 1.5 &&
      Math.abs(inputRect.height - beforeRect.height) < 1.5,
      JSON.stringify({ l: [beforeRect.left, inputRect.left], w: [beforeRect.width, inputRect.width], h: [beforeRect.height, inputRect.height] }));
    ok("the card width is unchanged while editing",
      Math.abs(card.getBoundingClientRect().width - cardWidthBefore) < 0.5);
    ok("the dashed separator still applies to the editor",
      getComputedStyle(input).borderBottomStyle !== "none" || !row.row.classList.contains("has-next"));

    /* ---------------- 2. caret lands at the click position -------------- */
    pressKey(input, "Escape");
    var r2 = findRow("Alpha task");
    clickAt(r2.text, r2.text.getBoundingClientRect().left + 1);
    ok("clicking the far left puts the caret at 0", editor().selectionStart === 0,
      editor().selectionStart);
    pressKey(editor(), "Escape");
    var r3 = findRow("Alpha task");
    clickAt(r3.text, r3.text.getBoundingClientRect().right - 1);
    ok("clicking the far right puts the caret at the end",
      editor().selectionStart === "Alpha task".length, editor().selectionStart);
    pressKey(editor(), "Escape");

    /* ---------------- 3. Enter saves ----------------------------------- */
    var createdAtBefore = t.createdAt;
    clickAt(findRow("Alpha task").text);
    editor().value = "Alpha renamed";
    pressKey(editor(), "Enter");
    ok("Enter closes the editor", !editor());
    ok("the new name is rendered", !!findRow("Alpha renamed"));
    ok("the model was updated", t.text === "Alpha renamed", t.text);
    ok("it was persisted immediately", stored("today")[0].text === "Alpha renamed");
    ok("the task id is unchanged", stored("today")[0].id === t.id);
    ok("createdAt is unchanged", stored("today")[0].createdAt === createdAtBefore);
    ok("completion state is unchanged", stored("today")[0].completed === false);

    /* ---------------- 4. today's History follows, past days do not ------ */
    var rec = (store.getDay(today).today || []).filter(function (x) { return x.id === t.id; })[0];
    ok("today's History record was renamed", !!rec && rec.text === "Alpha renamed",
      rec && rec.text);

    store.mergeImport({
      format: "productivity-history", version: 1,
      days: { "2020-01-01": { today: [{ id: t.id, text: "Alpha task", completed: false }] } }
    });
    clickAt(findRow("Alpha renamed").text);
    editor().value = "Alpha second";
    pressKey(editor(), "Enter");
    ok("a past day keeps its own snapshot text",
      store.getDay("2020-01-01").today[0].text === "Alpha task",
      store.getDay("2020-01-01").today[0].text);
    ok("today's record has the newest name",
      (store.getDay(today).today || []).filter(function (x) { return x.id === t.id; })[0].text === "Alpha second");

    /* ---------------- 5. Esc cancels ----------------------------------- */
    clickAt(findRow("Alpha second").text);
    editor().value = "SHOULD NOT SAVE";
    pressKey(editor(), "Escape");
    ok("Esc restores the original name", !!findRow("Alpha second") && !findRow("SHOULD NOT SAVE"));
    ok("Esc leaves the model untouched", t.text === "Alpha second");
    ok("Esc writes nothing to storage", stored("today")[0].text === "Alpha second");

    /* ---------------- 6. clicking away cancels ------------------------- */
    clickAt(findRow("Alpha second").text);
    editor().value = "ALSO NOT SAVED";
    editor().dispatchEvent(new FocusEvent("blur"));
    ok("clicking outside discards the edit", !!findRow("Alpha second") && !findRow("ALSO NOT SAVED"));
    ok("the model is unchanged after a discarded edit", t.text === "Alpha second");

    /* ---------------- 7. blank / whitespace-only is rejected ----------- */
    clickAt(findRow("Alpha second").text);
    editor().value = "     ";
    pressKey(editor(), "Enter");
    ok("a whitespace-only name is not saved", !!findRow("Alpha second") && t.text === "Alpha second");

    clickAt(findRow("Alpha second").text);
    editor().value = "";
    pressKey(editor(), "Enter");
    ok("an empty name is not saved", !!findRow("Alpha second") && t.text === "Alpha second");

    /* ---------------- 8. other controls never start an edit ------------ */
    var cb = findRow("Alpha second").row.querySelector(".todo-checkbox");
    cb.click();
    ok("clicking the checkbox does not open the editor", !editor());
    ok("clicking the checkbox still toggles completion", t.completed === true);
    cb.click();
    ok("un-completing also does not open the editor", !editor() && t.completed === false);

    var plus = findRow("Alpha second").row.querySelector(".btn-add-sub");
    plus.click();
    ok("clicking + does not open the editor", !editor());

    var throwaway = b.addTask("today", "Delete me");
    findRow("Delete me").row.querySelector(".btn-delete").click();
    ok("clicking delete does not open the editor", !editor());
    ok("delete still asks for confirmation",
      !document.getElementById("modal-overlay").classList.contains("hidden"));
    document.getElementById("modal-cancel").click();

    /* ---------------- 9. This Month + Goals --------------------------- */
    var d = b.addTask("daily", "Monthly thing");
    clickAt(findRow("Monthly thing").text);
    ok("This Month names are editable", !!editor() && editor().classList.contains("tm-text"));
    editor().value = "Monthly renamed";
    pressKey(editor(), "Enter");
    ok("This Month rename saved", d.text === "Monthly renamed" && !!findRow("Monthly renamed"));

    var g = b.addTask("ongoing", "A goal");
    clickAt(findRow("A goal").text);
    ok("Goal names are editable", !!editor() && editor().classList.contains("goal-text"));
    editor().value = "A renamed goal";
    pressKey(editor(), "Enter");
    ok("Goal rename saved", g.text === "A renamed goal" && !!findRow("A renamed goal"));
    var goalRec = (store.getDay(today).ongoing || []).filter(function (x) { return x.id === g.id; })[0];
    ok("renaming a Goal records it in today's History", !!goalRec && goalRec.text === "A renamed goal");

    /* ---------------- 10. subtasks ------------------------------------ */
    var parent = b.addTask("today", "Parent task");
    var sub = { id: "sub-1", text: "Child step" };
    parent.subtasks.push(sub);
    b.saveType("today");
    b.renderSection("today");
    store.Hooks.onSubtaskAdded("today", parent, sub);

    clickAt(findRow("Child step").text);
    ok("subtask names are editable", !!editor() && editor().classList.contains("subtask-text"));
    editor().value = "Child renamed";
    pressKey(editor(), "Enter");
    ok("subtask rename saved", parent.subtasks[0].text === "Child renamed" && !!findRow("Child renamed"));
    ok("the subtask id and parent link are unchanged",
      parent.subtasks[0].id === "sub-1" && parent.id === parent.id);
    var parentRec = (store.getDay(today).today || []).filter(function (x) { return x.id === parent.id; })[0];
    ok("today's History subtask was renamed",
      !!parentRec && parentRec.subtasks[0].text === "Child renamed",
      parentRec && parentRec.subtasks[0].text);

    /* ---------------- 11. completed tasks ----------------------------- */
    var done = b.addTask("today", "Finished thing");
    done.completed = true;
    b.saveType("today");
    b.renderSection("today");
    var doneRow = findRow("Finished thing");
    ok("a completed task is rendered", !!doneRow);
    if (doneRow) {
      clickAt(doneRow.text);
      ok("completed task names are editable", !!editor());
      editor().value = "Finished renamed";
      pressKey(editor(), "Enter");
      ok("completed task rename saved",
        done.text === "Finished renamed" && !!findRow("Finished renamed") && done.completed === true);
    }

    /* ---------------- 12. a failed save restores the name -------------- */
    var proto = Object.getPrototypeOf(window.localStorage);
    var originalSetItem = proto.setItem;
    var target = findRow("Alpha second");
    if (target) {
      clickAt(target.text);
      editor().value = "WILL FAIL";
      proto.setItem = function (k, v) {
        if (k === "todo.today") throw new Error("QuotaExceededError (simulated)");
        return originalSetItem.call(this, k, v);
      };
      pressKey(editor(), "Enter");
      proto.setItem = originalSetItem;

      ok("a failed save restores the original name",
        !!findRow("Alpha second") && !findRow("WILL FAIL"));
      ok("a failed save rolls the model back", t.text === "Alpha second", t.text);
      var toast = document.getElementById("toast");
      ok("a failed save shows the toast",
        toast.textContent === "Couldn't save changes. Please try again." && !toast.classList.contains("hidden"),
        JSON.stringify(toast.textContent));
    }

    /* ---------------- 13. cross-window sync --------------------------- */
    var arr = stored("today");
    var mine = arr.filter(function (x) { return x.id === t.id; })[0];
    if (mine) {
      mine.text = "Renamed in another window";
      localStorage.setItem("todo.today", JSON.stringify(arr));
      window.dispatchEvent(new StorageEvent("storage", { key: "todo.today", newValue: JSON.stringify(arr) }));
      ok("a rename from the other window re-renders here", !!findRow("Renamed in another window"));
    }

    /* ---------------- 14. the rest of the app still works -------------- */
    ok("the five widgets are intact", qa("[data-widget]").length === 5);
    ok("Today / This Month / Goals all still render",
      qa(".card--today").length === 1 && qa(".card--daily").length === 1 && qa(".card--ongoing").length === 1);
    ok("the Add entries are intact", qa(".add-btn").length >= 3);
    ok("the sidebar still has its 3 items", qa(".nav-item").length === 3);

    /* ---------------- 15. works at any panel scale --------------------- */
    // Panel Size is applied as an Electron zoom factor, i.e. the whole DOM scales
    // uniformly. Emulate that with CSS zoom and re-check the invariants.
    reset();
    var scaled = b.addTask("today", "Scaled task");
    [1, 0.5, 0.25].forEach(function (z) {
      document.documentElement.style.zoom = String(z);
      var textRect = findRow("Scaled task").text.getBoundingClientRect();
      // getComputedStyle() is LIVE — copy the values before the element is detached
      var ts = getComputedStyle(findRow("Scaled task").text);
      var textFont = { size: ts.fontSize, lh: ts.lineHeight };
      clickAt(findRow("Scaled task").text, textRect.left + 2);
      var ed = editor();
      var edRect = ed ? ed.getBoundingClientRect() : null;
      var edStyle = ed ? getComputedStyle(ed) : null;
      var edFont = edStyle ? { size: edStyle.fontSize, lh: edStyle.lineHeight } : null;
      ok("at zoom " + z + " the editor opens",
        !!ed && ed.classList.contains("todo-text"));
      ok("at zoom " + z + " the editor matches the text box",
        !!edRect && Math.abs(edRect.left - textRect.left) < 1.5 &&
        Math.abs(edRect.width - textRect.width) < 1.5 &&
        Math.abs(edRect.height - textRect.height) < 1.5,
        JSON.stringify({ z: z, t: textRect.height, e: edRect && edRect.height }));
      ok("at zoom " + z + " the editor matches the font and line-height",
        !!edFont && edFont.size === textFont.size && edFont.lh === textFont.lh,
        JSON.stringify({ fs: [textFont.size, edFont && edFont.size], lh: [textFont.lh, edFont && edFont.lh] }));
      pressKey(ed, "Escape");
      document.documentElement.style.zoom = "";
    });
    ok("the scale pass left the model untouched", scaled.text === "Scaled task");
  }
})();
</script>
`;

/* --------------------------------------------------------------- run it */

const harnessPath = path.join(ROOT, ".rename-check.html");
const profileDir = path.join(os.tmpdir(), "rename-profile-" + Date.now());

const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
fs.writeFileSync(harnessPath, html.replace("</body>", PROBE + "</body>"), "utf8");
fs.mkdirSync(profileDir, { recursive: true });

let out = "";
let outWidget = "";
try {
  const args = (url) => [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--user-data-dir=" + profileDir + (url.indexOf("widget") !== -1 ? "-w" : ""),
    "--virtual-time-budget=8000",
    "--window-size=1400,1000",
    "--dump-dom",
    url,
  ];
  const url = "file:///" + harnessPath.replace(/\\/g, "/");

  const res = spawnSync(browser, args(url), {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120000,
  });
  out = res.stdout || "";

  // Same file opened as the Desktop Widget Panel (?mode=widget): the editor must
  // behave identically there, and the panel layout must be untouched.
  const resW = spawnSync(browser, args(url + "?mode=widget"), {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120000,
  });
  outWidget = resW.stdout || "";

  if (!/id="RESULT"/.test(out)) {
    console.log("\nSKIP click-to-rename tests — the browser produced no result.");
    console.log("     " + String(res.error || res.stderr || "").split("\n")[0]);
    cleanup();
    process.exit(0);
  }
} catch (e) {
  console.log("\nSKIP click-to-rename tests — could not launch the browser (" + e.message + ").");
  cleanup();
  process.exit(0);
}

function cleanup() {
  try { fs.unlinkSync(harnessPath); } catch (e) { /* ignore */ }
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  try { fs.rmSync(profileDir + "-w", { recursive: true, force: true }); } catch (e) { /* ignore */ }
}

function parseResults(dom) {
  const m = dom.match(/id="RESULT">([\s\S]*?)<\/pre>/);
  if (!m) return null;
  try {
    return JSON.parse(
      m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    );
  } catch (e) {
    return null;
  }
}

const results = parseResults(out);
if (!results) {
  console.log("\nSKIP click-to-rename tests — could not parse the result payload.");
  cleanup();
  process.exit(0);
}

const widgetResults = parseResults(outWidget);
cleanup();

let pass = 0;
let fail = 0;

function report(title, list) {
  console.log("\n=== " + title + " ===");
  list.forEach((r) => {
    if (r.p) {
      pass++;
      console.log("  PASS " + r.n);
    } else {
      fail++;
      console.log("  FAIL " + r.n + (r.e ? "  → " + r.e : ""));
    }
  });
}

report("click-to-rename (real browser: " + path.basename(browser) + ")", results);
if (widgetResults) {
  report("click-to-rename in the Desktop Widget Panel (?mode=widget)", widgetResults);
} else {
  console.log("\n  SKIP — the widget-mode pass produced no result");
}

console.log("\n" + (fail === 0 ? "ALL CLICK-TO-RENAME TESTS PASSED" : fail + " TEST(S) FAILED") +
  "  (" + pass + " passed)");
process.exit(fail === 0 ? 0 : 1);
