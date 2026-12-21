// Temporary: verify the subtask data layer + separator logic.
"use strict";
const fs = require("fs");
const vm = require("vm");

// ---------- minimal DOM stub (as used by test-rollover.js) ----------
class FakeEl {
  constructor() {
    this.children = [];
    this.dataset = {};
    this.listeners = {};
    this.style = {};
    this._html = "";
    this.textContent = "";
    this.classList = {
      _set: new Set(),
      toggle(c, f) { const has = this._set.has(c); const want = f === undefined ? !has : f; if (want) this._set.add(c); else this._set.delete(c); return want; },
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    };
  }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  appendChild(el) { this.children.push(el); return el; }
  append(...els) { this.children.push(...els); }
  querySelector() { return new FakeEl(); }
  querySelectorAll() { return []; }
  focus() {}
  setAttribute() {}
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = v; this.children = []; }
  get offsetWidth() { return 100; }
}

const store = {};
const byId = {};
function boot() {
  const documentStub = {
    documentElement: { classList: { _s: new Set(), contains: () => false, add() {}, remove() {}, toggle() {} } },
    getElementById: (id) => (byId[id] = byId[id] || new FakeEl()),
    querySelector: () => new FakeEl(),
    querySelectorAll: () => [new FakeEl()],
    createElement: () => new FakeEl(),
    addEventListener() {},
    visibilityState: "visible",
  };
  const context = {
    document: documentStub,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    window: { addEventListener() {} },
    console,
    setInterval: () => 0,
    setTimeout: () => 0,
    clearTimeout: () => {},
    Date, Math, JSON, String, Number, Boolean, Array, Object, Error,
  };
  vm.createContext(context);
  vm.runInContext(code, context);
  return context;
}

const code = fs.readFileSync("script.js", "utf8");
let failed = 0;
const ok = (cond, msg) => { if (cond) console.log("  PASS", msg); else { console.error("  FAIL", msg); failed++; } };

/* ================= A. normalizeSubtasks ================= */
console.log("== A. normalizeSubtasks ==");
store["todo.lastDate"] = null;
let ctx = boot();
const norm = (v) => vm.runInContext(`normalizeSubtasks(${JSON.stringify(v)})`, ctx);

ok(Array.isArray(norm(undefined)) && norm(undefined).length === 0, "undefined -> []");
ok(norm(null).length === 0, "null -> []");
ok(norm("nope").length === 0, "string -> []");
ok(norm([{ text: "" }]).length === 0, "empty text dropped");
ok(norm([null, 1, { text: "ok" }]).length === 1, "invalid entries dropped");
const kept = norm([{ id: "keep-me", text: "  Step A  " }]);
ok(kept.length === 1 && kept[0].id === "keep-me" && kept[0].text === "Step A", "valid subtask kept + trimmed");
ok(typeof norm([{ text: "no id" }])[0].id === "string", "missing id generated");

/* ================= B. backward compatibility ================= */
console.log("\n== B. old data without subtasks ==");
for (const k of Object.keys(store)) delete store[k];
store["todo.today"] = JSON.stringify([
  { id: "t1", text: "Old task", completed: false, createdAt: 1 },
]);
store["todo.lastDate"] = null;
ctx = boot();
const loaded = JSON.parse(vm.runInContext("JSON.stringify(data.today)", ctx));
ok(loaded.length === 1, "old task still loads");
ok(Array.isArray(loaded[0].subtasks) && loaded[0].subtasks.length === 0, "missing subtasks -> []");
ok(loaded[0].text === "Old task", "old task text preserved");

/* ================= C. round-trip with subtasks ================= */
console.log("\n== C. subtask persistence round-trip ==");
store["todo.today"] = JSON.stringify([
  {
    id: "t1",
    text: "Main Task",
    completed: false,
    createdAt: 1,
    subtasks: [
      { id: "s1", text: "Step A" },
      { id: "s2", text: "Step B" },
      { text: "Step C (no id)" },
    ],
  },
]);
ctx = boot();
const rt = JSON.parse(vm.runInContext("JSON.stringify(data.today)", ctx));
ok(rt[0].subtasks.length === 3, "all subtasks survived load");
ok(rt[0].subtasks[0].text === "Step A" && rt[0].subtasks[1].text === "Step B", "subtask text preserved");
ok(rt[0].subtasks[2].id && rt[0].subtasks[2].text === "Step C (no id)", "subtask without id gets one");
vm.runInContext('saveType("today")', ctx);
const saved = JSON.parse(store["todo.today"]);
ok(saved[0].subtasks.length === 3, "saveType writes subtasks back");
ok(saved[0].text === "Main Task" && saved[0].id === "t1", "parent task untouched");

/* ================= D. complete-and-remove semantics ================= */
console.log("\n== D. complete-and-remove (data level) ==");
const removed = JSON.parse(
  vm.runInContext(
    `(() => {
       const t = data.today[0];
       t.subtasks = t.subtasks.filter(s => s.id !== "s1");   // exactly what the checkbox does
       saveType("today");
       return JSON.stringify({ left: t.subtasks.map(s => s.text), parentCompleted: t.completed });
     })()`,
    ctx
  )
);
ok(removed.left.length === 2 && removed.left[0] === "Step B", "subtask removed (no completed flag kept)");
ok(removed.parentCompleted === false, "parent completion untouched by subtask action");
ok(!JSON.stringify(JSON.parse(store["todo.today"])).includes('"completed":true'), "no completed subtask entry persisted");

/* ================= E. parent delete cascades ================= */
console.log("\n== E. deleting the parent removes its subtasks ==");
vm.runInContext('data.today = data.today.filter(t => t.id !== "t1"); saveType("today");', ctx);
const afterDelete = JSON.parse(store["todo.today"]);
ok(afterDelete.length === 0, "parent removed");
ok(!JSON.stringify(afterDelete).includes("Step B"), "no orphan subtasks left");

/* ================= F. separator logic ================= */
console.log("\n== F. has-next separators with sibling subtask rows ==");
const sep = vm.runInContext(
  `(() => {
     const mk = (cls) => {
       const set = new Set(cls.split(" "));
       return {
         _cls: set,
         classList: {
           contains: (c) => set.has(c),
           toggle: (c, f) => { const has = set.has(c); const want = f === undefined ? !has : f; if (want) set.add(c); else set.delete(c); return want; },
           add: (c) => set.add(c),
           remove: (c) => set.delete(c),
         },
       };
     };
     const list = { children: [] };
     // task A, its subtasks, then task B (last)
     list.children.push(mk("todo-item"));      // A
     list.children.push(mk("subtask-item"));
     list.children.push(mk("subtask-item"));
     list.children.push(mk("subtask-add"));
     list.children.push(mk("todo-item"));      // B (last)
     list.children.push(mk("subtask-add"));
     applySeparators(list);
     return JSON.stringify(list.children.map(c => Array.from(c._cls).join("|")));
   })()`,
  ctx
);
const classes = JSON.parse(sep);
ok(classes[0].includes("has-next"), "task A (subtasks below) gets the dashed separator");
ok(!classes[4].includes("has-next"), "last task B gets NO separator");
ok(!classes[1].includes("has-next") && !classes[2].includes("has-next"), "subtask rows never get a separator");

console.log(failed === 0 ? "\nALL SUBTASK TESTS PASSED" : `\n${failed} FAILED`);
process.exit(failed ? 1 : 0);
