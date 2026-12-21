// What students do, counted — and nothing else.
//
// The privacy page says what the app stores and what reaches the server; this
// file exists so that sentence stays true. It keeps numbers: one increment per
// thing that happened, in a bucket for the day it happened. No material, no file
// name, no question, no answer, no account, no device, no address. A number in a
// day's bucket cannot be traced back to a person, and a day is as fine-grained
// as the record gets.
//
// A counter must never cost a student anything. Every write here is bounded and
// wrapped: a slow store, a full store or no store at all answers "not counted"
// and the request that triggered it goes on untouched.

const { recordGet, recordCreate, recordSave } = require('./pi-core');

const EVENTS = ['upload', 'summary', 'exam', 'graded', 'plan', 'mentor'];
const DOC_ID = 'all';
const KEEP_DAYS = 60;      // two months of buckets; older days are dropped on write
const WRITE_BUDGET_MS = 700;   // inside a student's own request: get out of the way
const BEACON_BUDGET_MS = 6000; // its own request: a whole-document store needs the room

function dayKey(when) {
  const t = when || new Date();
  return new Date(t).toISOString().slice(0, 10); // UTC day, the same for every server
}

function blank() {
  return { days: {}, updated: null };
}

function clean(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

async function load() {
  let doc = null;
  try { doc = await recordGet('stats', DOC_ID); } catch (e) { return blank(); }
  if (!doc || typeof doc !== 'object' || !doc.days || typeof doc.days !== 'object') return blank();
  return doc;
}

async function save(doc) {
  doc.updated = new Date().toISOString();
  const made = await recordCreate('stats', DOC_ID, doc);
  if (made === 'created') return true;
  if (made !== 'exists') return false;
  return recordSave('stats', DOC_ID, doc);
}

/* keep the newest KEEP_DAYS buckets, so a document that is rewritten on every
   event never grows without a ceiling */
function prune(doc) {
  const keys = Object.keys(doc.days).sort();
  while (keys.length > KEEP_DAYS) delete doc.days[keys.shift()];
}

function budget(promise, ms) {
  return Promise.race([
    promise.catch(function () { return false; }),
    new Promise(function (r) { setTimeout(function () { r(false); }, ms); }),
  ]);
}

// One event. Resolves true when the store took it, false for anything else —
// never throws, never waits longer than the budget it is given.
//
// The budget is the caller's: a beacon is its own request that no student is
// waiting on, so it can afford the two seconds a whole-document store takes,
// while a counter counted inside a student's own request gets the short one.
async function bump(event, budgetMs) {
  const name = String(event || '');
  if (EVENTS.indexOf(name) < 0) return false;
  const work = (async function () {
    for (let attempt = 0; attempt < 2; attempt++) {
      const doc = await load();
      const day = dayKey();
      const row = doc.days[day] && typeof doc.days[day] === 'object' ? doc.days[day] : {};
      row[name] = clean(row[name]) + 1;
      doc.days[day] = row;
      prune(doc);
      try { if (await save(doc)) return true; } catch (e) { return false; }
    }
    return false;
  })();
  const cap = Number(budgetMs);
  return budget(work, Number.isFinite(cap) && cap > 0 ? cap : WRITE_BUDGET_MS);
}

// What the owner page shows: the newest days first, plus the totals.
async function read(days) {
  const want = Math.max(1, Math.min(KEEP_DAYS, Number(days) || 30));
  const doc = await load();
  const keys = Object.keys(doc.days).sort().reverse().slice(0, want);
  const rows = keys.map(function (d) {
    const row = doc.days[d] || {};
    const out = { day: d };
    EVENTS.forEach(function (e) { out[e] = clean(row[e]); });
    return out;
  });
  const totals = {};
  EVENTS.forEach(function (e) {
    totals[e] = Object.keys(doc.days).reduce(function (n, d) { return n + clean((doc.days[d] || {})[e]); }, 0);
  });
  return { ok: true, today: rows[0] || Object.assign({ day: dayKey() }, {}), days: rows, totals: totals, updated: doc.updated || null };
}

module.exports = { EVENTS, bump, read, dayKey, WRITE_BUDGET_MS, BEACON_BUDGET_MS };
