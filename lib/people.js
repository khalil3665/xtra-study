// Who came in, and what they used — for the owner's page only.
//
// This is the one place the app keeps something tied to a person, and it is kept
// as small as the question allows: the account's own name (the Pi username, or
// the email of an email account), the last time we saw it, and how many summaries,
// exams, plans and mentor answers that account produced. Never the material, never
// a question, never an answer, never a device, never an address.
//
// Redis only. If Redis is not configured this file does nothing at all and the
// owner page shows nothing, which is the honest answer rather than a slow,
// half-written list on the shared GitHub store.

const { redisCommand, storeMode } = require('./pi-core');

const LIST = 'xtra:pl';          // sorted set: score = last seen (ms), member = uid
const ROW = 'xtra:p:';           // one hash per account
const TTL_SEC = 60 * 24 * 60 * 60;
const MAX_ROWS = 200;            // a useful list, not a log

function ready() { return storeMode() === 'redis'; }

function clean(v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').slice(0, n).trim(); }

async function cmd(c) {
  const out = await redisCommand(c);
  return out && out.status === 200 ? out.data && out.data.result : null;
}

/* An account was seen: its row carries the name we know and the time, and the
   list keeps the newest few hundred accounts, nothing older. */
async function note(uid, name) {
  const id = clean(uid, 64);
  if (!id || !ready()) return false;
  const now = Date.now();
  try {
    await cmd(['ZADD', LIST, String(now), id]);
    const sets = [['HSET', ROW + id, 't', String(now)]];
    const nm = clean(name, 64);
    if (nm) sets.push(['HSET', ROW + id, 'u', nm]);
    for (const c of sets) await cmd(c);
    await cmd(['EXPIRE', ROW + id, String(TTL_SEC)]);
    await cmd(['ZREMRANGEBYRANK', LIST, '0', String(-(MAX_ROWS + 1))]);
    return true;
  } catch (e) { return false; }
}

const KINDS = ['upload', 'summary', 'exam', 'graded', 'plan', 'mentor'];

/* One thing that account did, counted on that account's own row: the upload, the
   summary, the exam, the correction, the plan and the mentor answer. */
async function act(uid, event) {
  const id = clean(uid, 64);
  if (!id || !ready()) return false;
  if (KINDS.indexOf(String(event)) < 0) return false;
  try {
    const now = Date.now();
    await cmd(['HINCRBY', ROW + id, 'a:' + String(event), '1']);
    await cmd(['HSET', ROW + id, 't', String(now)]);
    /* using something moves you back to the top of the list: it reads newest
       first, and "newest" means the last time the account did anything */
    await cmd(['ZADD', LIST, String(now), id]);
    await cmd(['EXPIRE', ROW + id, String(TTL_SEC)]);
    return true;
  } catch (e) { return false; }
}

async function list(n) {
  const want = Math.max(1, Math.min(MAX_ROWS, Number(n) || 20));
  if (!ready()) return { ok: true, people: [], configured: false };
  let ids = [];
  try {
    const raw = await cmd(['ZREVRANGE', LIST, '0', String(want - 1), 'WITHSCORES']);
    if (Array.isArray(raw)) {
      for (let i = 0; i < raw.length; i += 2) ids.push({ uid: String(raw[i]), at: Number(raw[i + 1]) || 0 });
    }
  } catch (e) { return { ok: true, people: [], configured: true }; }
  const people = [];
  for (const row of ids) {
    let h = null;
    try { h = await cmd(['HGETALL', ROW + row.uid]); } catch (e) { h = null; }
    const map = {};
    if (Array.isArray(h)) for (let i = 0; i < h.length; i += 2) map[String(h[i])] = h[i + 1];
    people.push({
      uid: row.uid,
      name: clean(map.u, 64) || null,
      at: Number(map.t) || row.at,
      upload: Number(map['a:upload']) || 0,
      summary: Number(map['a:summary']) || 0,
      exam: Number(map['a:exam']) || 0,
      graded: Number(map['a:graded']) || 0,
      plan: Number(map['a:plan']) || 0,
      mentor: Number(map['a:mentor']) || 0,
    });
  }
  return { ok: true, people: people, configured: true };
}

/* The account is gone: its row and its place in the list go with it, so the
   owner's page cannot keep showing someone who asked to be deleted. */
async function forget(uid) {
  const id = clean(uid, 64);
  if (!id || !ready()) return false;
  try {
    await cmd(['ZREM', LIST, id]);
    await cmd(['DEL', ROW + id]);
    return true;
  } catch (e) { return false; }
}

module.exports = { note, act, list, forget, ready };
