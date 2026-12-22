// Everything an email account can do to itself, in one function.
// A Hobby deployment may hold twelve serverless functions and the app already
// had twelve, so the account actions share this one: the body carries an
// "action" field and the code below answers that action only.
//
//   recover   no session: email + recovery code + new password -> signs in
//   password  session: current password + new password
//   recovery  session: makes a fresh recovery code and returns it once
//   logout    session: ends it
//   delete    session + confirm: deletes the account and everything held about it
//   prefs     session: remembers a small preference (the reading voice)
//
// There is no email delivery in this app, so the way back into an account is a
// recovery code the student was shown once at signup. Only its hash is stored.

const { run, send, readBody, clientIp, limiterHit, limiterCount, recordSave } = require('../../lib/pi-core');
const auth = require('../../lib/auth-core');

const TRIES_PER_IP = 20;
const WINDOW_MS = 60 * 60 * 1000;

function notReady(res) {
  return send(res, 503, { error: { message: 'تسجيل الدخول غير مُهيَّأ على الخادم بعد.' } });
}

async function recover(req, res, body) {
  const ip = clientIp(req);
  if (limiterCount('recover', ip, WINDOW_MS) >= TRIES_PER_IP) {
    return send(res, 429, { error: { message: 'محاولات كتير. انتظر قليلًا وأعد المحاولة.' } }, { 'retry-after': '900' });
  }

  const email = auth.normalizeEmail(body && body.email);
  const code = String((body && body.code) || '');
  const password = String((body && body.password) || '');
  if (!auth.validEmail(email)) return send(res, 400, { error: { message: 'اكتب إيميل صحيح.' } });
  if (auth.normalizeCode(code).length < 8) return send(res, 400, { error: { message: 'اكتب كود الاسترجاع كامل.' } });
  if (password.length < auth.MIN_PASSWORD) {
    return send(res, 400, { error: { message: 'كلمة السر الجديدة لازم ' + auth.MIN_PASSWORD + ' حروف أو أكتر.' } });
  }

  const rec = await auth.findAccount(email);
  const wrong = { error: { message: 'البريد أو رمز الاسترجاع غير صحيح.' } };
  if (!rec) {
    auth.dummyCheck(code);
    limiterHit('recover', ip, WINDOW_MS);
    return send(res, 401, wrong);
  }
  if (auth.locked(rec)) return send(res, 429, { error: { message: 'محاولات خاطئة كثيرة. انتظر عشر دقائق وأعد المحاولة.' } });
  if (!rec.recHash) {
    return send(res, 409, { error: { message: 'أُنشئ هذا الحساب قبل وجود رموز الاسترجاع. سجّل الدخول بكلمة السر، ثم أنشئ رمزًا من الإعدادات.' } });
  }
  if (!auth.checkRecovery(code, rec)) {
    limiterHit('recover', ip, WINDOW_MS);
    await auth.noteFailure(rec);
    return send(res, 401, wrong);
  }

  const saved = await auth.setPassword(rec, password);
  if (!saved) return send(res, 502, { error: { message: 'مشكلة مؤقتة. أعد المحاولة.' } });
  const fresh = await auth.issueRecovery(saved);
  /* whoever held the old password (or an old session) is signed out now */
  try { await auth.revokeSessions(saved.id, null); } catch (e) { /* best effort: the new password already works */ }

  const sess = await auth.startSession(saved);
  if (!sess) return send(res, 502, { error: { message: 'تغيّرت كلمة السر، لكن الجلسة لم تُفتح. سجّل الدخول.' } });
  res.setHeader('set-cookie', auth.cookieHeader(sess.cookie, Math.floor(auth.SESSION_MS / 1000)));
  return send(res, 200, { signedIn: true, email: saved.email, recovery: fresh || null });
}

async function password(req, res, body) {
  const sess = await auth.currentSession(req);
  if (!sess) return send(res, 401, { error: { message: 'لازم تسجل دخول الأول.' } });
  if ((sess.kind || 'email') !== 'email') {
    return send(res, 400, { error: { message: 'حساب Pi مالوش كلمة سر هنا. الدخول بيتم من Pi.' } });
  }

  const current = String((body && body.current) || '');
  const next = String((body && body.next) || '');
  if (!current) return send(res, 400, { error: { message: 'اكتب كلمة السر الحالية.' } });
  if (next.length < auth.MIN_PASSWORD) {
    return send(res, 400, { error: { message: 'كلمة السر الجديدة لازم ' + auth.MIN_PASSWORD + ' حروف أو أكتر.' } });
  }

  const rec = await auth.findAccount(sess.email || '');
  if (!rec) return send(res, 401, { error: { message: 'الحساب غير موجود.' } });
  if (auth.locked(rec)) return send(res, 429, { error: { message: 'محاولات خاطئة كثيرة. انتظر عشر دقائق وأعد المحاولة.' } });
  if (!auth.checkPassword(current, rec)) {
    await auth.noteFailure(rec);
    return send(res, 401, { error: { message: 'كلمة السر الحالية غير صحيحة.' } });
  }

  const saved = await auth.setPassword(rec, next);
  if (!saved) return send(res, 502, { error: { message: 'مشكلة مؤقتة. أعد المحاولة.' } });
  /* every other device is signed out; this one stays */
  let others = 0;
  try { others = await auth.revokeSessions(saved.id, sess.id); } catch (e) { /* best effort */ }
  return send(res, 200, { ok: true, signedOutElsewhere: others });
}

async function recovery(req, res) {
  const sess = await auth.currentSession(req);
  if (!sess) return send(res, 401, { error: { message: 'لازم تسجل دخول الأول.' } });
  if ((sess.kind || 'email') !== 'email') {
    return send(res, 400, { error: { message: 'حساب Pi يُستعاد من Pi نفسه، لا برمز.' } });
  }
  const rec = await auth.findAccount(sess.email || '');
  if (!rec) return send(res, 401, { error: { message: 'الحساب غير موجود.' } });
  const code = await auth.issueRecovery(rec);
  if (!code) return send(res, 502, { error: { message: 'مشكلة مؤقتة. أعد المحاولة.' } });
  return send(res, 200, { recovery: code });
}

async function logout(req, res) {
  let ended = false;
  try { ended = await auth.endSession(req); } catch (e) { /* the cookie is cleared below either way */ }
  res.setHeader('set-cookie', auth.clearCookieHeader());
  return send(res, 200, { signedIn: false, ended: ended });
}

/* One small preference, kept with the account so the choice follows the student
   to another device. Nothing here is private: it is which voice reads to him. */
async function prefs(req, res, body) {
  const sess = await auth.currentSession(req);
  if (!sess) return send(res, 401, { error: { message: 'لازم تسجل دخول الأول.' } });
  const uid = String((sess.entUid || (sess.uid ? auth.accountUid(sess.uid) : '')) || '');
  if (!uid) return send(res, 400, { error: { message: 'لا يوجد حساب.' } });
  const voice = String((body && body.voice) || '').toLowerCase();
  if (voice !== 'male' && voice !== 'female') return send(res, 400, { error: { message: 'صوت غير معروف.' } });
  const ok = await recordSave('prefs', uid, { voice: voice, at: Date.now() });
  return send(res, 200, { ok: !!ok, voice: voice });
}

/* The student's own «احذف حسابي». It needs the session it is deleting and an
   explicit confirm from the page, because there is no undo and no backup. */
async function remove(req, res, body) {
  const sess = await auth.currentSession(req);
  if (!sess) return send(res, 401, { error: { message: 'لازم تسجل دخول الأول.' } });
  if (!body || body.confirm !== true) return send(res, 400, { error: { message: 'الحذف محتاج تأكيد.' } });
  const out = await auth.deleteAccount(sess);
  res.setHeader('set-cookie', auth.clearCookieHeader());
  if (!out.ok) {
    return send(res, 502, { error: { message: 'تعذّر إتمام الحذف كاملًا. أعد المحاولة، وإن تكرر راسلنا على بريد الخصوصية.' } });
  }
  return send(res, 200, { deleted: true, removed: out.removed });
}

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  const body = readBody(req);
  const url = String((req && req.url) || '');
  const fromQuery = /[?&](?:action|a)=([a-z]+)/.exec(url);
  const action = String((body && body.action) || (fromQuery ? fromQuery[1] : '')).toLowerCase();

  if (action === 'logout') return logout(req, res);
  if (!auth.ready()) return notReady(res);
  if (action === 'recover') return recover(req, res, body);
  if (action === 'password') return password(req, res, body);
  if (action === 'recovery') return recovery(req, res);
  if (action === 'delete') return remove(req, res, body);
  if (action === 'prefs') return prefs(req, res, body);
  return send(res, 400, { error: { message: 'إجراء غير معروف.' } });
}

module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
