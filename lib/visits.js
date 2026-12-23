// Who has signed in with a Pi account, and when.
//
// One small document holds every Pioneer we have seen, keyed on the stable
// app-local Pi uid (never on the access token, which rotates). Each row keeps
// the username, the first time we saw it, the last time, and how many times it
// has signed in. The owner page reads this and nothing else does.
//
// The store only offers whole-document reads and writes, so two sign-ins that
// land in the same instant can lose one increment. That is a count on a private
// dashboard, not money, so a retry loop is enough and a lost tick is harmless.

const { recordGet, recordCreate, recordSave } = require('./pi-core');

const DOC_ID = 'all';
const SEEN_MS = 60 * 60 * 1000; // a returning visit refreshes "last seen" at most hourly
const MAX_ROWS = 20000;

function blank() {
  return { users: {}, updated: null };
}

function clean(v, n) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, '').slice(0, n);
}

async function load() {
  const doc = await recordGet('visits', DOC_ID);
  if (!doc || typeof doc !== 'object' || !doc.users || typeof doc.users !== 'object') return blank();
  return doc;
}

async function save(doc) {
  doc.updated = new Date().toISOString();
  const made = await recordCreate('visits', DOC_ID, doc);
  if (made === 'created') return true;
  if (made !== 'exists') return false;
  return recordSave('visits', DOC_ID, doc);
}

function rowFor(doc, uid, username, now) {
  const existing = doc.users[uid];
  const row = existing || { uid: uid, username: null, first: null, firstMs: 0, last: null, lastMs: 0, count: 0 };
  if (username) row.username = clean(username, 64);
  row.last = new Date(now).toISOString();
  row.lastMs = now;
  if (!row.first) {
    row.first = row.last;
    row.firstMs = now;
  }
  return row;
}

// One row per sign-in. Returns the row, or null when the store refused.
async function recordSignIn(uid, username) {
  const id = clean(uid, 64);
  if (!id) return null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const doc = await load();
    if (!doc.users[id] && Object.keys(doc.users).length >= MAX_ROWS) return null;
    const now = Date.now();
    const row = rowFor(doc, id, username, now);
    row.count = (Number(row.count) || 0) + 1;
    doc.users[id] = row;
    if (await save(doc)) return row;
  }
  return null;
}

// A session that came back on its own is still a visit, but it does not add to
// the sign-in count; it only keeps "last seen" honest. Throttled to one write an
// hour per Pioneer so opening the app twice does not hammer the store.
async function touchSeen(uid, username) {
  const id = clean(uid, 64);
  if (!id) return null;
  const doc = await load();
  const row = doc.users[id];
  const now = Date.now();
  if (!row) return recordSignIn(id, username);
  if (now - (Number(row.lastMs) || 0) < SEEN_MS && (!username || row.username === username)) return row;
  const next = rowFor(doc, id, username, now);
  doc.users[id] = next;
  await save(doc);
  return next;
}

async function listVisits() {
  const doc = await load();
  const rows = Object.keys(doc.users)
    .map(function (k) {
      const r = doc.users[k] || {};
      return {
        uid: clean(r.uid || k, 64),
        username: r.username ? clean(r.username, 64) : null,
        first: r.first || null,
        last: r.last || null,
        count: Number(r.count) || 0,
        lastMs: Number(r.lastMs) || 0,
      };
    })
    .sort(function (a, b) { return b.lastMs - a.lastMs; });
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  let visits = 0;
  let today = 0;
  let week = 0;
  rows.forEach(function (r) {
    visits += r.count;
    if (r.lastMs >= dayAgo) today++;
    if (r.lastMs >= weekAgo) week++;
  });
  return {
    users: rows.map(function (r) {
      return { uid: r.uid, username: r.username, first: r.first, last: r.last, count: r.count };
    }),
    totals: { users: rows.length, visits: visits, last24h: today, last7d: week, updated: doc.updated || null },
  };
}

/* A deleted account leaves nothing behind here either: the row that names it is
   removed with the account it describes. */
async function forget(uid) {
  const id = clean(uid, 64);
  if (!id) return false;
  const doc = await load();
  if (!doc.users[id]) return false;
  delete doc.users[id];
  return save(doc);
}

module.exports = { recordSignIn, touchSeen, listVisits, forget };
