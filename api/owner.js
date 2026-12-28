// The owner's page, in one function because the plan allows twelve and this app
// already has ten. /api/owner/login, /api/owner/visits and /api/owner/logout are
// rewritten here by vercel.json and picked apart by the last path segment.
//
// Nothing here answers without the owner cookie except the key check itself, and
// the key never leaves the server.

const { run, send, readBody, recordGet, recordSave, verifyUser } = require('../lib/pi-core');
const owner = require('../lib/owner');
const auth = require('../lib/auth-core');
const visits = require('../lib/visits');
const stats = require('../lib/stats');
const people = require('../lib/people');
const pays = require('../lib/pays');
const reward = require('../lib/reward');

function part(req) {
  const q = req.query && req.query.p;
  if (q) return String(q).toLowerCase().replace(/\/+$/, '');
  const url = String((req && req.url) || '').split('?')[0];
  const bits = url.split('/').filter(Boolean);
  return (bits[bits.length - 1] || '').toLowerCase();
}

async function login(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!owner.ready()) return send(res, 503, { error: { message: 'هذه الصفحة غير مُهيَّأة على الخادم بعد.' } });

  const ip = owner.clientIp(req);
  if (owner.locked(ip)) return send(res, 429, { error: { message: 'محاولات كتير غلط. استنى عشر دقايق.' } });

  const body = readBody(req);
  if (!(await owner.checkKeyAny(body && body.key))) {
    owner.noteFail(ip);
    return send(res, 401, { error: { message: 'المفتاح غير صحيح.' } });
  }

  const got = owner.issue();
  res.setHeader('set-cookie', owner.cookieHeader(got.cookie, Math.floor(owner.OWNER_MS / 1000)));
  return send(res, 200, { ok: true, exp: got.exp, token: got.value });
}

/* ---- الباب التاني: حساب المالك نفسه ----
   الحساب المسجّل بيفتح الصفحة من غير مفتاح لو الـuid اللي السيرفر بيتحققه من
   التوكن الموقّع هو نفس uid المالك. مفيش اسم مستخدم بيكتبه زائر بيوصل لده:
   الاسم اللي في التطبيق جاي من Pi نفسها، والتوكن موقّع هنا، والمقارنة على الـuid.
   ولو المالك مش متسجّل على السيرفر، أو التوكن ناقص أو مغشوش، الرد «لأ» والمفتاح
   بيفضل مطلوب زي ما هو. */
/* Which of the three credentials this browser can actually carry.
   1. the signed token the app hands over in the address (the frame case);
   2. the session cookie, which travels when the page is opened as a page;
   3. a Pi access token the page itself asked Pi Browser for.
   Each one is verified here before it counts as anybody, and the uid it resolves
   to is compared with the owner's. A forged, expired or foreign one is nobody. */
async function whoIs(req, body, tok, want) {
  if (tok) {
    const uid = await auth.whoValid(tok);
    if (uid) return uid;
  }
  try {
    const sess = await auth.currentSession(req);
    if (sess) {
      const ent = String(sess.entUid || '');
      const own = String(sess.uid || '');
      if (ent && ent === want) return ent;
      if (own && own === want) return own;
    }
  } catch (e) { /* no session is not an error */ }
  const at = String((body && body.accessToken) || '');
  if (at) {
    try {
      const u = await verifyUser(at);
      if (u && u.uid) return u.uid;
    } catch (e) { /* a refused token is nobody */ }
  }
  return '';
}

async function who(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  const body = readBody(req);
  const tok = String((body && body.who) || '');
  const checkOnly = String((body && body.check) || '') === '1';
  const want = await owner.ownerUid();
  const uid = want ? await whoIs(req, body, tok, want) : '';
  const isOwner = !!(want && uid && uid === want);
  if (checkOnly) return send(res, 200, { owner: isOwner, configured: !!want });
  if (!isOwner) return send(res, 200, { owner: false, configured: !!want });
  if (!owner.ready()) return send(res, 503, { error: { message: 'هذه الصفحة غير مُهيَّأة على الخادم بعد.' } });
  const got = owner.issue();
  res.setHeader('set-cookie', owner.cookieHeader(got.cookie, Math.floor(owner.OWNER_MS / 1000)));
  return send(res, 200, { owner: true, exp: got.exp, token: got.value });
}

function logout(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  res.setHeader('set-cookie', owner.clearCookieHeader());
  return send(res, 200, { ok: true });
}

/* ---- what changed since he last looked ----
   The page keeps a small snapshot of the list it showed him last time. The next
   time he opens it, the difference is the answer to «مين دخل التطبيق؟» — and the
   window it covers is written on the page, so it is never a mystery. The snapshot
   moves only when the page asks for it as a view (?view=1), never when the list is
   read by anything else. */
const SNAP_KIND = 'ownerview';
const SNAP_ID = 'main';

function snapOf(rows) {
  const out = {};
  (rows || []).forEach(function (r) {
    if (!r || !r.uid) return;
    out[r.uid] = { u: r.name || null, t: Number(r.at) || 0,
      up: Number(r.upload) || 0, su: Number(r.summary) || 0, ex: Number(r.exam) || 0 };
  });
  return out;
}

/* the diff, kept pure so it can be tested without a store or a key */
function sinceRows(prev, rows, sinceMs) {
  const before = (prev && prev.rows) || {};
  const since = Number(sinceMs) || 0;
  const out = { since: since, firstVisit: !(since > 0), first: [], back: [], did: [] };
  /* with no previous visit there is no window to describe, so nothing is listed
     as "new" — the page says it is the first visit instead of inventing a before */
  if (out.firstVisit) return out;
  (rows || []).forEach(function (r) {
    if (!r || !r.uid) return;
    const b = before[r.uid];
    const name = r.name || '—';
    if (!b) { out.first.push({ name: name, at: Number(r.at) || 0 }); return; }
    if ((Number(r.at) || 0) > out.since) out.back.push({ name: name, at: Number(r.at) || 0 });
    const up = Math.max(0, (Number(r.upload) || 0) - (Number(b.up) || 0));
    const su = Math.max(0, (Number(r.summary) || 0) - (Number(b.su) || 0));
    const ex = Math.max(0, (Number(r.exam) || 0) - (Number(b.ex) || 0));
    if (up || su || ex) out.did.push({ name: name, uploads: up, summaries: su, exams: ex });
  });
  return out;
}

async function list(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!owner.current(req)) return send(res, 401, { error: { message: 'محتاج المفتاح.' } });
  let out;
  try {
    out = await visits.listVisits();
  } catch (e) {
    return send(res, 502, { error: { message: 'تعذّرت قراءة الزيارات الآن.' } });
  }
  /* what was actually paid, and by which account */
  try {
    out.payments = await pays.list(30);
  } catch (e) {
    out.payments = { total: 0, rows: [], updated: null, error: true };
  }
  /* the window only exists when the page itself is looking */
  if (String((req.query && req.query.view) || '') === '1') {
    try {
      const rows = (await people.list(200)).people || [];
      let prev = null;
      try { prev = await recordGet(SNAP_KIND, SNAP_ID); } catch (e) { prev = null; }
      out.since = sinceRows(prev, rows, prev && prev.at ? prev.at : 0);
      try { await recordSave(SNAP_KIND, SNAP_ID, { at: Date.now(), rows: snapOf(rows) }); } catch (e) { /* the next look simply uses the older window */ }
    } catch (e) {
      out.since = null;
    }
  }
  return send(res, 200, out);
}

/* What students actually did, as numbers: the same door as the visits page, and
   nothing behind it that a person could be read out of. */
async function counts(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!owner.current(req)) return send(res, 401, { error: { message: 'محتاج المفتاح.' } });
  let out;
  try {
    out = await stats.read(30);
  } catch (e) {
    return send(res, 502, { error: { message: 'تعذّرت قراءة الأعداد الآن.' } });
  }
  return send(res, 200, out);
}

/* The last people who came in: name, time, and what they used. Newest first,
   and only the newest few hundred are kept at all. */
async function peopleList(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!owner.current(req)) return send(res, 401, { error: { message: 'محتاج المفتاح.' } });
  let out;
  try {
    out = await people.list(20);
  } catch (e) {
    return send(res, 502, { error: { message: 'تعذّرت قراءة القائمة الآن.' } });
  }
  return send(res, 200, out);
}

/* who has been paid the test reward, with each payment's own status */
async function rewardsList(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!owner.current(req)) return send(res, 401, { error: { message: 'محتاج المفتاح.' } });
  let rows = [];
  try {
    rows = await reward.listPaid();
  } catch (e) {
    return send(res, 502, { error: { message: 'تعذّرت قراءة المكافآت الآن.' } });
  }
  return send(res, 200, { rows: rows, enabled: reward.enabled() });
}

async function main(req, res) {
  const what = part(req);
  if (what === 'login') return login(req, res);
  if (what === 'who') return who(req, res);
  if (what === 'logout') return logout(req, res);
  if (what === 'visits') return list(req, res);
  if (what === 'stats') return counts(req, res);
  if (what === 'people') return peopleList(req, res);
  if (what === 'rewards') return rewardsList(req, res);
  return send(res, 404, { error: { message: 'Not found' } });
};

/* Anything that throws, including a store that answers with an error, becomes
   one honest answer instead of a wrong one. */
module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
