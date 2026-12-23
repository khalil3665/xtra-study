// Creates an email account. The password is hashed here and the plain value is
// never stored, logged or returned.

const { run, send, readBody, clientIp, limiterHit } = require('../../lib/pi-core');
const auth = require('../../lib/auth-core');
const people = require('../../lib/people');

// Creating an account writes two records to the store, so the door is rate
// limited per IP: six new accounts an hour is far more than a person needs and
// far less than it takes to fill the store.
const SIGNUPS_PER_HOUR = 6;
const HOUR_MS = 60 * 60 * 1000;

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!auth.ready()) return send(res, 503, { error: { message: 'تسجيل الدخول غير مُهيَّأ على الخادم بعد.' } });

  const ip = clientIp(req);
  const used = limiterHit('signup', ip, HOUR_MS);
  if (used > SIGNUPS_PER_HOUR) {
    return send(res, 429, { error: { message: 'محاولات كتير من نفس الجهاز. انتظر قليلًا وأعد المحاولة.' } }, { 'retry-after': '900' });
  }

  const body = readBody(req);
  const email = auth.normalizeEmail(body && body.email);
  const password = String((body && body.password) || '');
  if (!auth.validEmail(email)) return send(res, 400, { error: { message: 'اكتب إيميل صحيح.' } });
  if (password.length < auth.MIN_PASSWORD) return send(res, 400, { error: { message: 'كلمة السر لازم ' + auth.MIN_PASSWORD + ' حروف أو أكتر.' } });

  const made = await auth.createAccount(email, password);
  const out = made && made.out;
  if (out === 'exists') return send(res, 409, { error: { message: 'هذا البريد له حساب بالفعل. سجّل الدخول بدل إنشاء حساب جديد.' } });
  if (out !== 'created') return send(res, 502, { error: { message: 'مشكلة مؤقتة في إنشاء الحساب. أعد المحاولة.' } });

  const rec = await auth.findAccount(email);
  const sess = rec ? await auth.startSession(rec) : null;
  /* the owner's list of who came in: the account name and the time, nothing more */
  try { if (rec && sess) await people.note(rec.entUid || auth.accountUid(rec.id), rec.email); } catch (e) { /* the list is not the sign-up */ }
  if (!sess) return send(res, 502, { error: { message: 'أُنشئ الحساب، لكن الجلسة لم تُفتح. سجّل الدخول.' } });
  res.setHeader('set-cookie', auth.cookieHeader(sess.cookie, Math.floor(auth.SESSION_MS / 1000)));
  /* the recovery code is shown once, here, and never again: the app tells the
     student to keep it, because without an email there is no other way back */
  return send(res, 200, { signedIn: true,
    who: auth.whoToken(rec.entUid || auth.accountUid(rec.id)), email: rec.email, recovery: made.code || null });
};

/* Anything that throws, including a store that answers with an error, becomes
   one honest answer instead of a wrong one. */
module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
