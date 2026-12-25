// Payments, as events the owner page can show.
//
// Until now a completed payment left one trace: an entry inside the account's
// entitlement record (payment id -> the moment the granted time runs out). That
// record is what the app reads to decide who is subscribed, and it was never
// meant to be a ledger — the owner page does not read it, so a Pioneer could pay
// and the dashboard showed nothing at all.
//
// This is the ledger: one small document, newest last, capped, written when a
// payment is granted. It holds the payment id, the Pi uid, the tier and amount
// when the app knows them, and the time. Nothing else, no material, no address.

const { recordGet, recordCreate, recordSave } = require('./pi-core');

const DOC_ID = 'all';
const MAX_ROWS = 500;

function blank() {
  return { rows: [], updated: null };
}

function clean(v, n) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, '').slice(0, n);
}

async function load() {
  const doc = await recordGet('pays', DOC_ID);
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.rows)) return blank();
  return doc;
}

async function save(doc) {
  doc.updated = new Date().toISOString();
  const made = await recordCreate('pays', DOC_ID, doc);
  if (made === 'created') return true;
  if (made !== 'exists') return false;
  return recordSave('pays', DOC_ID, doc);
}

// The same payment id must never be counted twice: a retried completion, a lost
// response, a Pioneer pressing the button again — all one payment.
async function note(uid, pid, extra) {
  const id = clean(pid, 80);
  const who = clean(uid, 64);
  if (!id || !who) return false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const doc = await load();
    if (doc.rows.some((r) => r && r.pid === id)) return true;
    const row = { pid: id, uid: who, at: Date.now() };
    if (extra && extra.tier) row.tier = clean(extra.tier, 16);
    if (extra && extra.amount != null) row.amount = Number(extra.amount) || 0;
    if (extra && extra.until) row.until = Number(extra.until) || 0;
    if (extra && extra.src) row.src = clean(extra.src, 16);
    doc.rows.push(row);
    if (doc.rows.length > MAX_ROWS) doc.rows = doc.rows.slice(-MAX_ROWS);
    if (await save(doc)) return true;
  }
  return false;
}

async function list(limit) {
  const doc = await load();
  const rows = doc.rows
    .filter((r) => r && r.pid && r.uid)
    .map((r) => ({
      pid: String(r.pid),
      uid: String(r.uid),
      at: Number(r.at) || 0,
      tier: r.tier ? String(r.tier) : null,
      amount: r.amount == null ? null : Number(r.amount),
      until: r.until == null ? null : Number(r.until),
      src: r.src ? String(r.src) : 'live',
    }))
    .sort((a, b) => b.at - a.at);
  const n = Math.max(1, Math.min(200, Number(limit) || 30));
  return { total: rows.length, rows: rows.slice(0, n), updated: doc.updated || null };
}

module.exports = { note, list };
