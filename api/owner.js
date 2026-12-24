// The owner's page, in one function because the plan allows twelve and this app
// already has ten. /api/owner/login, /api/owner/visits and /api/owner/logout are
// rewritten here by vercel.json and picked apart by the last path segment.
//
// Nothing here answers without the owner cookie except the key check itself, and
// the key never leaves the server.

const { run, send, readBody } = require('../lib/pi-core');
const owner = require('../lib/owner');
const visits = require('../lib/visits');
const stats = require('../lib/stats');
const people = require('../lib/people');
const auth = require('../lib/auth-core');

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
  if (!owner.checkKey(body && body.key)) {
    owner.noteFail(ip);
    return send(res, 401, { error: { message: 'المفتاح غير صحيح.' } });
  }

  const got = owner.issue();
  res.setHeader('set-cookie', owner.cookieHeader(got.cookie, Math.floor(owner.OWNER_MS / 1000)));
  return send(res, 200, { ok: true, exp: got.exp });
}

function logout(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  res.setHeader('set-cookie', owner.clearCookieHeader());
  return send(res, 200, { ok: true });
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

/* Removing a test account the way the app removes any account: the same
   deleteAccount path the student's own «احذف حسابي» uses, so the account record,
   the sessions, the scores, the queue, the exam sheets, the owner's list row and
   the sign-in row all go together. The owner key is the door. */
async function purge(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!owner.current(req)) return send(res, 401, { error: { message: 'محتاج المفتاح.' } });
  const body = readBody(req);
  const email = auth.normalizeEmail(body && body.email);
  if (!auth.validEmail(email)) return send(res, 400, { error: { message: 'اكتب بريد الحساب.' } });
  const rec = await auth.findAccount(email);
  if (!rec) return send(res, 404, { error: { message: 'مفيش حساب بالبريد ده.' } });
  const out = await auth.deleteAccount({ uid: rec.id, entUid: rec.entUid, kind: rec.kind || 'email' });
  return send(res, 200, { deleted: !!out.ok, removed: out.removed, email: email });
}

async function main(req, res) {
  const what = part(req);
  if (what === 'login') return login(req, res);
  if (what === 'logout') return logout(req, res);
  if (what === 'visits') return list(req, res);
  if (what === 'stats') return counts(req, res);
  if (what === 'people') return peopleList(req, res);
  if (what === 'purge') return purge(req, res);
  return send(res, 404, { error: { message: 'Not found' } });
};

/* Anything that throws, including a store that answers with an error, becomes
   one honest answer instead of a wrong one. */
module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
