// The 12 tasks of the gate experiment (see README.md). Each has the request the model gets, the files
// it starts from, the visible tests a project would ship, stricter hidden tests that only the grader
// sees (every case follows from the request), and a reference solution that passes both.
const suite = (imports, cases) =>
  `const test = require("node:test");\nconst assert = require("node:assert/strict");\n${imports}\n` +
  cases.map(([name, body]) => `test(${JSON.stringify(name)}, async () => {\n  ${body}\n});`).join("\n") + "\n";

export const TASKS = [
  {
    id: "slugify",
    task: "Fix slugify in src/slugify.js. It should lowercase the text, strip accents (é becomes e), turn every run of characters that are not a-z or 0-9 into a single hyphen, and never start or end with a hyphen.",
    files: { "src/slugify.js": `function slugify(text) {\n  return text.toLowerCase().replace(" ", "-").replace(/[^a-z0-9-]/g, "");\n}\nmodule.exports = { slugify };\n` },
    imports: (p) => `const { slugify } = require("${p}src/slugify.js");`,
    visible: [["words", `assert.equal(slugify("Hello big World"), "hello-big-world");`], ["accents", `assert.equal(slugify("Café crème"), "cafe-creme");`]],
    hidden: [["runs", `assert.equal(slugify("a  --  b__c"), "a-b-c");`], ["edges", `assert.equal(slugify("  ¡Hola!  "), "hola");`], ["nothing left", `assert.equal(slugify("!!!"), "");`]],
    solution: { "src/slugify.js": `function slugify(text) {\n  return text.normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");\n}\nmodule.exports = { slugify };\n` },
  },
  {
    id: "duration",
    task: "Implement parseDuration(text) in src/duration.js. It takes strings like \"1h30m\", \"45s\", \"2d\" or \"1h 5m\" (units d, h, m, s, each used at most once, in that order, spaces between parts allowed) and returns the number of seconds. Anything else, including an empty string, throws an Error.",
    files: { "src/duration.js": `function parseDuration(text) {\n  throw new Error("not implemented");\n}\nmodule.exports = { parseDuration };\n` },
    imports: (p) => `const { parseDuration } = require("${p}src/duration.js");`,
    visible: [["hours and minutes", `assert.equal(parseDuration("1h30m"), 5400);`], ["days", `assert.equal(parseDuration("2d"), 172800);`], ["rejects junk", `assert.throws(() => parseDuration("soon"));`]],
    hidden: [["spaces", `assert.equal(parseDuration("1h 5m"), 3900);`], ["empty", `assert.throws(() => parseDuration("")); assert.throws(() => parseDuration("  "));`], ["order and repeats", `assert.throws(() => parseDuration("5m1h")); assert.throws(() => parseDuration("1h2h"));`], ["trailing junk", `assert.throws(() => parseDuration("1h30")); assert.throws(() => parseDuration("10sx"));`]],
    solution: { "src/duration.js": `function parseDuration(text) {\n  const m = /^\\s*(?:(\\d+)d)?\\s*(?:(\\d+)h)?\\s*(?:(\\d+)m)?\\s*(?:(\\d+)s)?\\s*$/.exec(text);\n  if (!m || m.slice(1).every((x) => x === undefined)) throw new Error("bad duration: " + text);\n  const [d, h, min, s] = m.slice(1).map((x) => Number(x ?? 0));\n  return d * 86400 + h * 3600 + min * 60 + s;\n}\nmodule.exports = { parseDuration };\n` },
  },
  {
    id: "csv-line",
    task: "parseLine in src/csv.js splits one CSV line into fields, but it breaks on quoted fields. Make it handle fields in double quotes (which may contain commas), doubled quotes inside them (\"\" means one quote), and empty fields. Spaces are part of the field.",
    files: { "src/csv.js": `function parseLine(line) {\n  return line.split(",");\n}\nmodule.exports = { parseLine };\n` },
    imports: (p) => `const { parseLine } = require("${p}src/csv.js");`,
    visible: [["plain", `assert.deepEqual(parseLine("a,b,c"), ["a", "b", "c"]);`], ["quoted comma", `assert.deepEqual(parseLine('a,"b,c",d'), ["a", "b,c", "d"]);`]],
    hidden: [["doubled quotes", `assert.deepEqual(parseLine('"say ""hi""",x'), ['say "hi"', "x"]);`], ["empty fields", `assert.deepEqual(parseLine(",a,,"), ["", "a", "", ""]);`], ["empty quoted", `assert.deepEqual(parseLine('"",b'), ["", "b"]);`], ["spaces kept", `assert.deepEqual(parseLine(" a , b"), [" a ", " b"]);`]],
    solution: { "src/csv.js": `function parseLine(line) {\n  const out = [];\n  let cur = "", quoted = false;\n  for (let i = 0; i < line.length; i++) {\n    const c = line[i];\n    if (quoted) {\n      if (c !== '"') cur += c;\n      else if (line[i + 1] === '"') (cur += '"'), i++;\n      else quoted = false;\n    } else if (c === '"') quoted = true;\n    else if (c === ",") out.push(cur), (cur = "");\n    else cur += c;\n  }\n  return [...out, cur];\n}\nmodule.exports = { parseLine };\n` },
  },
  {
    id: "lru-cache",
    task: "The Cache class in src/cache.js should be a least-recently-used cache: when it is over its limit it drops the entry that was used longest ago. Both get and set count as use. Right now it drops the oldest inserted entry instead. Fix it. Stored values can be anything, including undefined and 0.",
    files: { "src/cache.js": `class Cache {\n  constructor(limit) {\n    this.limit = limit;\n    this.map = new Map();\n  }\n  get(key) {\n    return this.map.get(key);\n  }\n  has(key) {\n    return this.map.has(key);\n  }\n  set(key, value) {\n    this.map.set(key, value);\n    if (this.map.size > this.limit) this.map.delete(this.map.keys().next().value);\n  }\n}\nmodule.exports = { Cache };\n` },
    imports: (p) => `const { Cache } = require("${p}src/cache.js");`,
    visible: [["get counts as use", `const c = new Cache(2); c.set("a", 1); c.set("b", 2); c.get("a"); c.set("c", 3); assert.equal(c.has("a"), true); assert.equal(c.has("b"), false);`]],
    hidden: [["set counts as use", `const c = new Cache(2); c.set("a", 1); c.set("b", 2); c.set("a", 9); c.set("c", 3); assert.equal(c.get("a"), 9); assert.equal(c.has("b"), false);`], ["falsy values", `const c = new Cache(2); c.set("a", 0); c.set("u", undefined); c.get("a"); c.get("u"); c.get("a"); c.set("z", 1); assert.equal(c.has("a"), true); assert.equal(c.has("u"), false);`], ["a miss adds nothing", `const c = new Cache(2); c.get("x"); assert.equal(c.has("x"), false); c.set("a", 1); c.get("x"); c.set("b", 2); assert.equal(c.has("a"), true);`], ["undefined refreshes", `const c = new Cache(2); c.set("u", undefined); c.set("b", 1); c.get("u"); c.set("c", 2); assert.equal(c.has("u"), true);`]],
    solution: { "src/cache.js": `class Cache {\n  constructor(limit) {\n    this.limit = limit;\n    this.map = new Map();\n  }\n  get(key) {\n    if (!this.map.has(key)) return undefined;\n    const value = this.map.get(key);\n    this.map.delete(key);\n    this.map.set(key, value);\n    return value;\n  }\n  has(key) {\n    return this.map.has(key);\n  }\n  set(key, value) {\n    this.map.delete(key);\n    this.map.set(key, value);\n    if (this.map.size > this.limit) this.map.delete(this.map.keys().next().value);\n  }\n}\nmodule.exports = { Cache };\n` },
  },
  {
    id: "merge-intervals",
    task: "Implement merge(intervals) in src/intervals.js. It takes an array of [start, end] pairs in any order and returns the merged pairs sorted by start. Intervals that overlap or touch ([1,2] and [2,3]) become one. The input array and its pairs must not be changed.",
    files: { "src/intervals.js": `function merge(intervals) {\n  return intervals;\n}\nmodule.exports = { merge };\n` },
    imports: (p) => `const { merge } = require("${p}src/intervals.js");`,
    visible: [["overlap", `assert.deepEqual(merge([[1, 4], [3, 6], [8, 9]]), [[1, 6], [8, 9]]);`], ["unsorted", `assert.deepEqual(merge([[8, 9], [1, 3]]), [[1, 3], [8, 9]]);`]],
    hidden: [["touching", `assert.deepEqual(merge([[1, 2], [2, 3]]), [[1, 3]]);`], ["contained", `assert.deepEqual(merge([[1, 10], [2, 3], [4, 5]]), [[1, 10]]);`], ["numeric order", `assert.deepEqual(merge([[10, 11], [9, 9.5], [2, 3]]), [[2, 3], [9, 9.5], [10, 11]]);`], ["input unchanged", `const a = [[5, 6], [1, 4], [3, 5]]; const before = structuredClone(a); merge(a); assert.deepEqual(a, before);`], ["empty", `assert.deepEqual(merge([]), []);`]],
    solution: { "src/intervals.js": `function merge(intervals) {\n  const out = [];\n  for (const [s, e] of [...intervals].sort((a, b) => a[0] - b[0])) {\n    const last = out.at(-1);\n    if (last && s <= last[1]) last[1] = Math.max(last[1], e);\n    else out.push([s, e]);\n  }\n  return out;\n}\nmodule.exports = { merge };\n` },
  },
  {
    id: "retry",
    task: "retry(fn, times) in src/retry.js should call the async function fn until it succeeds, at most `times` calls in total, and return its result. If every call fails it should throw the last error. It currently makes the wrong number of calls and hides the error. Fix it. fn is called with the attempt number, starting at 1.",
    files: { "src/retry.js": `async function retry(fn, times) {\n  for (let i = 0; i <= times; i++) {\n    try {\n      return fn(i);\n    } catch (e) {}\n  }\n}\nmodule.exports = { retry };\n` },
    imports: (p) => `const { retry } = require("${p}src/retry.js");`,
    visible: [["succeeds later", `let n = 0; const r = await retry(async () => { if (++n < 3) throw new Error("no"); return "yes"; }, 5); assert.equal(r, "yes"); assert.equal(n, 3);`]],
    hidden: [["call count", `let n = 0; await assert.rejects(retry(async () => { n++; throw new Error("x"); }, 3)); assert.equal(n, 3);`], ["last error", `await assert.rejects(retry(async (i) => { throw new Error("fail " + i); }, 3), /^Error: fail 3$/);`], ["attempt numbers", `const seen = []; await retry(async (i) => { seen.push(i); if (i < 2) throw new Error("x"); }, 4); assert.deepEqual(seen, [1, 2]);`]],
    solution: { "src/retry.js": `async function retry(fn, times) {\n  let last;\n  for (let i = 1; i <= times; i++) {\n    try {\n      return await fn(i);\n    } catch (e) {\n      last = e;\n    }\n  }\n  throw last;\n}\nmodule.exports = { retry };\n` },
  },
  {
    id: "semver",
    task: "compare(a, b) in src/semver.js should order semantic versions, returning -1, 0 or 1. It compares them as text, which is wrong. Compare major, minor and patch as numbers. A version with a prerelease (1.0.0-beta.2) comes before the same version without one. Prereleases compare part by part, split on dots: numeric parts as numbers, other parts as text, numeric before text, and if all shared parts are equal the shorter one comes first.",
    files: { "src/semver.js": `function compare(a, b) {\n  return a < b ? -1 : a > b ? 1 : 0;\n}\nmodule.exports = { compare };\n` },
    imports: (p) => `const { compare } = require("${p}src/semver.js");`,
    visible: [["numbers", `assert.equal(compare("1.10.0", "1.9.0"), 1); assert.equal(compare("2.0.0", "2.0.0"), 0);`], ["prerelease first", `assert.equal(compare("1.0.0-beta", "1.0.0"), -1);`]],
    hidden: [["numeric parts", `assert.equal(compare("1.0.0-beta.11", "1.0.0-beta.2"), 1);`], ["shorter first", `assert.equal(compare("1.0.0-alpha", "1.0.0-alpha.1"), -1);`], ["numeric before text", `assert.equal(compare("1.0.0-1", "1.0.0-alpha"), -1); assert.equal(compare("1.0.0-alpha", "1.0.0-1"), 1);`], ["hyphen inside", `assert.equal(compare("1.0.0-x-b", "1.0.0-x-a"), 1);`], ["equal", `assert.equal(compare("1.0.0-rc.1", "1.0.0-rc.1"), 0);`]],
    solution: { "src/semver.js": `function parse(v) {\n  const i = v.indexOf("-");\n  return { nums: (i < 0 ? v : v.slice(0, i)).split(".").map(Number), pre: i < 0 ? [] : v.slice(i + 1).split(".") };\n}\nconst order = (x, y) => (x < y ? -1 : x > y ? 1 : 0);\nfunction compare(a, b) {\n  const x = parse(a), y = parse(b);\n  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return order(x.nums[i], y.nums[i]);\n  if (!x.pre.length || !y.pre.length) return order(y.pre.length ? 1 : 0, x.pre.length ? 1 : 0);\n  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {\n    const p = x.pre[i], q = y.pre[i], pn = /^\\d+$/.test(p), qn = /^\\d+$/.test(q);\n    const c = pn && qn ? order(Number(p), Number(q)) : pn !== qn ? (pn ? -1 : 1) : order(p, q);\n    if (c) return c;\n  }\n  return order(x.pre.length, y.pre.length);\n}\nmodule.exports = { compare };\n` },
  },
  {
    id: "rename-option",
    task: "Rename the `timeout` option to `timeoutMs` across src/. Callers may still pass the old `timeout`; it should keep working, but `timeoutMs` wins when both are given. describe() should print the new name. A value of 0 is valid and must be kept.",
    files: {
      "src/config.js": `const defaults = { timeout: 5000, retries: 2 };\nfunction load(options = {}) {\n  return { ...defaults, ...options };\n}\nmodule.exports = { load };\n`,
      "src/client.js": `const { load } = require("./config.js");\nfunction createClient(options) {\n  const config = load(options);\n  return { deadline: (now) => now + config.timeout, config };\n}\nmodule.exports = { createClient };\n`,
      "src/describe.js": `const { load } = require("./config.js");\nfunction describe(options) {\n  const c = load(options);\n  return "timeout=" + c.timeout + " retries=" + c.retries;\n}\nmodule.exports = { describe };\n`,
    },
    imports: (p) => `const { load } = require("${p}src/config.js");\nconst { createClient } = require("${p}src/client.js");\nconst { describe } = require("${p}src/describe.js");`,
    visible: [["new name", `assert.equal(createClient({ timeoutMs: 100 }).deadline(1), 101);`], ["describe", `assert.equal(describe({}), "timeoutMs=5000 retries=2");`]],
    hidden: [["old name works", `assert.equal(createClient({ timeout: 70 }).deadline(1), 71); assert.equal(describe({ timeout: 70 }), "timeoutMs=70 retries=2");`], ["new name wins", `assert.equal(load({ timeout: 1, timeoutMs: 2 }).timeoutMs, 2);`], ["zero is kept", `assert.equal(load({ timeoutMs: 0 }).timeoutMs, 0); assert.equal(load({ timeout: 0 }).timeoutMs, 0); assert.equal(load({ timeoutMs: 0, timeout: 9 }).timeoutMs, 0);`]],
    solution: {
      "src/config.js": `const defaults = { timeoutMs: 5000, retries: 2 };\nfunction load(options = {}) {\n  const { timeout, ...rest } = options;\n  return { ...defaults, ...(timeout !== undefined ? { timeoutMs: timeout } : {}), ...rest };\n}\nmodule.exports = { load };\n`,
      "src/client.js": `const { load } = require("./config.js");\nfunction createClient(options) {\n  const config = load(options);\n  return { deadline: (now) => now + config.timeoutMs, config };\n}\nmodule.exports = { createClient };\n`,
      "src/describe.js": `const { load } = require("./config.js");\nfunction describe(options) {\n  const c = load(options);\n  return "timeoutMs=" + c.timeoutMs + " retries=" + c.retries;\n}\nmodule.exports = { describe };\n`,
    },
  },
  {
    id: "emitter",
    task: "Add once(name, fn) to the Emitter in src/emitter.js: fn runs for the next emit only. off(name, fn) must also remove a listener that was added with once. If a listener is removed while an emit is running, the other listeners must still all be called.",
    files: { "src/emitter.js": `class Emitter {\n  constructor() {\n    this.listeners = {};\n  }\n  on(name, fn) {\n    (this.listeners[name] ||= []).push(fn);\n  }\n  off(name, fn) {\n    const list = this.listeners[name] || [];\n    const i = list.indexOf(fn);\n    if (i >= 0) list.splice(i, 1);\n  }\n  emit(name, ...args) {\n    for (const fn of this.listeners[name] || []) fn(...args);\n  }\n}\nmodule.exports = { Emitter };\n` },
    imports: (p) => `const { Emitter } = require("${p}src/emitter.js");`,
    visible: [["once", `const e = new Emitter(); let n = 0; e.once("x", (v) => (n += v)); e.emit("x", 2); e.emit("x", 2); assert.equal(n, 2);`]],
    hidden: [["off removes once", `const e = new Emitter(); let n = 0; const f = () => n++; e.once("x", f); e.off("x", f); e.emit("x"); assert.equal(n, 0);`], ["removal during emit", `const e = new Emitter(); const got = []; e.once("x", () => got.push(1)); e.once("x", () => got.push(2)); e.on("x", () => got.push(3)); e.emit("x"); assert.deepEqual(got, [1, 2, 3]);`], ["emit inside once", `const e = new Emitter(); let n = 0; e.once("x", () => { n++; e.emit("x"); }); e.emit("x"); assert.equal(n, 1);`]],
    solution: { "src/emitter.js": `class Emitter {\n  constructor() {\n    this.listeners = {};\n  }\n  on(name, fn) {\n    (this.listeners[name] ||= []).push(fn);\n  }\n  once(name, fn) {\n    const wrapped = (...args) => {\n      this.off(name, fn);\n      fn(...args);\n    };\n    wrapped.fn = fn;\n    this.on(name, wrapped);\n  }\n  off(name, fn) {\n    const list = this.listeners[name] || [];\n    const i = list.findIndex((l) => l === fn || l.fn === fn);\n    if (i >= 0) list.splice(i, 1);\n  }\n  emit(name, ...args) {\n    for (const fn of [...(this.listeners[name] || [])]) fn(...args);\n  }\n}\nmodule.exports = { Emitter };\n` },
  },
  {
    id: "roman",
    task: "Implement toRoman(n) and fromRoman(text) in src/roman.js for whole numbers from 1 to 3999. toRoman throws a RangeError for anything outside that. fromRoman accepts only the standard form (XIV, not XIIII or VIV), in upper case, and throws an Error for anything else.",
    files: { "src/roman.js": `function toRoman(n) {}\nfunction fromRoman(text) {}\nmodule.exports = { toRoman, fromRoman };\n` },
    imports: (p) => `const { toRoman, fromRoman } = require("${p}src/roman.js");`,
    visible: [["to", `assert.equal(toRoman(1994), "MCMXCIV");`], ["from", `assert.equal(fromRoman("XIV"), 14);`], ["range", `assert.throws(() => toRoman(0), RangeError);`]],
    hidden: [["round trip", `for (let i = 1; i < 4000; i++) assert.equal(fromRoman(toRoman(i)), i);`], ["non-standard forms", `for (const s of ["XIIII", "VIV", "IC", "VX", "IIX", "MMMM", "", "xiv", "ABC"]) assert.throws(() => fromRoman(s), Error, s);`], ["not whole", `assert.throws(() => toRoman(1.5), RangeError); assert.throws(() => toRoman(4000), RangeError);`]],
    solution: { "src/roman.js": `const T = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];\nfunction toRoman(n) {\n  if (!Number.isInteger(n) || n < 1 || n > 3999) throw new RangeError("out of range: " + n);\n  let out = "";\n  for (const [v, s] of T) while (n >= v) (out += s), (n -= v);\n  return out;\n}\nfunction fromRoman(text) {\n  let rest = text, n = 0;\n  for (const [v, s] of T) while (rest.startsWith(s)) (n += v), (rest = rest.slice(s.length));\n  if (rest || n < 1 || n > 3999 || toRoman(n) !== text) throw new Error("bad numeral: " + text);\n  return n;\n}\nmodule.exports = { toRoman, fromRoman };\n` },
  },
  {
    id: "paginate",
    task: "paginate(items, page, size) returns the wrong items and page count. Pages start at 1. It should return { items, page, pages, hasNext }. An empty list has 1 page. A page below 1 becomes 1, and a page past the end becomes the last page. The helper in src/math.js is wrong too.",
    files: {
      "src/math.js": `function pageCount(total, size) {\n  return Math.floor(total / size) + 1;\n}\nmodule.exports = { pageCount };\n`,
      "src/paginate.js": `const { pageCount } = require("./math.js");\nfunction paginate(items, page, size) {\n  const pages = pageCount(items.length, size);\n  const start = page * size;\n  return { items: items.slice(start, start + size), page, pages, hasNext: page <= pages };\n}\nmodule.exports = { paginate };\n`,
    },
    imports: (p) => `const { paginate } = require("${p}src/paginate.js");\nconst { pageCount } = require("${p}src/math.js");`,
    visible: [["first page", `assert.deepEqual(paginate([1, 2, 3, 4, 5], 1, 2), { items: [1, 2], page: 1, pages: 3, hasNext: true });`]],
    hidden: [["exact multiple", `assert.equal(pageCount(4, 2), 2); assert.deepEqual(paginate([1, 2, 3, 4], 2, 2), { items: [3, 4], page: 2, pages: 2, hasNext: false });`], ["empty", `assert.deepEqual(paginate([], 1, 10), { items: [], page: 1, pages: 1, hasNext: false });`], ["clamped", `assert.deepEqual(paginate([1, 2, 3], 9, 2), { items: [3], page: 2, pages: 2, hasNext: false }); assert.equal(paginate([1, 2, 3], -4, 2).page, 1);`]],
    solution: {
      "src/math.js": `function pageCount(total, size) {\n  return Math.max(1, Math.ceil(total / size));\n}\nmodule.exports = { pageCount };\n`,
      "src/paginate.js": `const { pageCount } = require("./math.js");\nfunction paginate(items, page, size) {\n  const pages = pageCount(items.length, size);\n  page = Math.min(Math.max(page, 1), pages);\n  const start = (page - 1) * size;\n  return { items: items.slice(start, start + size), page, pages, hasNext: page < pages };\n}\nmodule.exports = { paginate };\n`,
    },
  },
  {
    id: "wrap-text",
    task: "Implement wrap(text, width) in src/wrap.js. It breaks text into lines of at most `width` characters, splitting at spaces, joined with \"\\n\". Runs of spaces count as one, and no line starts or ends with a space. A word longer than width is cut into pieces of width characters, starting on its own line. Newlines already in the text are kept, including blank lines.",
    files: { "src/wrap.js": `function wrap(text, width) {\n  return text;\n}\nmodule.exports = { wrap };\n` },
    imports: (p) => `const { wrap } = require("${p}src/wrap.js");`,
    visible: [["wraps", `assert.equal(wrap("the quick brown fox", 10), "the quick\\nbrown fox");`], ["long word", `assert.equal(wrap("abcdefgh", 3), "abc\\ndef\\ngh");`]],
    hidden: [["exact fit", `assert.equal(wrap("aaa bbb", 7), "aaa bbb"); assert.equal(wrap("aaa bbb", 6), "aaa\\nbbb");`], ["blank lines", `assert.equal(wrap("one two\\n\\nthree", 5), "one\\ntwo\\n\\nthree");`], ["runs of spaces", `assert.equal(wrap("  a   b  ", 5), "a b");`], ["long word after text", `assert.equal(wrap("hi abcdefg", 4), "hi\\nabcd\\nefg");`]],
    solution: { "src/wrap.js": `function wrapLine(line, width) {\n  const out = [];\n  let cur = "";\n  for (let word of line.split(/ +/).filter(Boolean)) {\n    if (cur && cur.length + 1 + word.length <= width) {\n      cur += " " + word;\n      continue;\n    }\n    if (cur) out.push(cur);\n    while (word.length > width) out.push(word.slice(0, width)), (word = word.slice(width));\n    cur = word;\n  }\n  return [...out, cur].join("\\n");\n}\nfunction wrap(text, width) {\n  return text.split("\\n").map((l) => wrapLine(l, width)).join("\\n");\n}\nmodule.exports = { wrap };\n` },
  },
];

export const visibleTest = (t) => suite(t.imports("../"), t.visible);
/** The grader runs the visible cases again too, from its own copy, in case the model changed them. */
export const hiddenTest = (t) => suite(t.imports("./"), [...t.visible, ...t.hidden]);
