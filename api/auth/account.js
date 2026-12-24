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
//   qrev      session: reads or saves the questions he missed, so a new phone
//             brings the review with it
//
// There is no email delivery in this app, so the way back into an account is a
// recovery code the student was shown once at signup. Only its hash is stored.

const { run, send, readBody, clientIp, limiterHit, limiterCount, recordSave, recordGet } = require('../../lib/pi-core');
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

async function logout(req, res, body) {
  let ended = false;
  try { ended = await auth.endSession(req); } catch (e) { /* the cookie is cleared below either way */ }
  /* inside PiNet's frame there is no cookie to end, so the signed token the page
     carries is what ends the session: every token minted before now is refused */
  let tokenEnded = false;
  try {
    const who = await auth.accountFrom(req, body);
    if (who && who.via === 'token') tokenEnded = await auth.killTokens(who.acct);
  } catch (e) { /* the page clears its copy either way */ }
  res.setHeader('set-cookie', auth.clearCookieHeader());
  return send(res, 200, { signedIn: false, ended: ended, tokenEnded: tokenEnded });
}

/* One small preference, kept with the account so the choice follows the student
   to another device. Nothing here is private: it is which voice reads to him. */
async function prefs(req, res, body) {
  const who = await auth.accountFrom(req, body);
  if (!who) return send(res, 401, { error: { message: 'لازم تسجل دخول الأول.' } });
  const uid = who.acct;
  if (!uid) return send(res, 400, { error: { message: 'لا يوجد حساب.' } });
  const voice = String((body && body.voice) || '').toLowerCase();
  if (voice !== 'male' && voice !== 'female') return send(res, 400, { error: { message: 'صوت غير معروف.' } });
  const ok = await recordSave('prefs', uid, { voice: voice, at: Date.now() });
  return send(res, 200, { ok: !!ok, voice: voice });
}

/* The mistakes a student is reviewing, kept with the account. Nothing here is
   private beyond the question text he already wrote an exam on. */
function cleanItem(r) {
  if (!r || typeof r !== 'object') return null;
  const s = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').slice(0, n);
  const n = (v) => (Number.isFinite(+v) ? +v : 0);
  const id = s(r.id, 40);
  const q = s(r.q, 1200);
  if (!id || !q) return null;
  return {
    id: id,
    q: q,
    type: ['tf', 'mcq', 'essay'].indexOf(String(r.type)) >= 0 ? String(r.type) : 'mcq',
    opts: Array.isArray(r.opts) ? r.opts.slice(0, 6).map((x) => s(x, 400)) : [],
    right: n(r.right),
    correct: s(r.correct, 1200),
    chosen: s(r.chosen, 600),
    why: s(r.why, 2000),
    subject: s(r.subject, 120),
    section: s(r.section, 120),
    doc: s(r.doc, 40),
    at: n(r.at),
    mod: n(r.mod),
    due: n(r.due),
    step: Math.max(0, Math.min(3, n(r.step))),
    streak: Math.max(0, Math.min(9, n(r.streak))),
    misses: Math.max(0, Math.min(999, n(r.misses))),
    seen: Math.max(0, Math.min(999, n(r.seen))),
    done: r.done ? 1 : 0,
  };
}

async function qrev(req, res, body) {
  const who = await auth.accountFrom(req, body);
  if (!who) return send(res, 401, { error: { message: 'لازم تسجل دخول الأول.' } });
  const uid = who.acct;
  if (!uid) return send(res, 400, { error: { message: 'لا يوجد حساب.' } });
  const rec = await recordGet('qrev', uid).catch(function () { return null; });
  const kept = rec && Array.isArray(rec.items) ? rec.items : [];
  const gone = rec && rec.gone && typeof rec.gone === 'object' ? rec.gone : {};

  /* A write merges: the newest copy of each question wins, so a stale device
     cannot wipe the questions another device added. A deletion is remembered
     here too, so the next device that syncs does not put the question back. */
  if (body && (Array.isArray(body.items) || Array.isArray(body.gone))) {
    const byId = new Map();
    kept.forEach(function (it) {
      const c = cleanItem(it);
      if (c) byId.set(c.id, c);
    });
    const now = Date.now();
    (Array.isArray(body.gone) ? body.gone.slice(0, 300) : []).forEach(function (g) {
      const id = String((g && g.id) || g || '').slice(0, 40);
      if (!id) return;
      const at = Number.isFinite(+(g && g.at)) ? +g.at : now;
      byId.delete(id);
      gone[id] = Math.max(gone[id] || 0, at);
    });
    const stamp = (x) => (Number.isFinite(+(x && (x.mod || x.at))) ? +(x.mod || x.at) : 0);
    (Array.isArray(body.items) ? body.items.slice(0, 300) : []).map(cleanItem).filter(Boolean).forEach(function (it) {
      const tomb = gone[it.id];
      if (tomb && stamp(it) <= tomb) return; /* deleted after this copy was made */
      if (tomb) delete gone[it.id];
      const prev = byId.get(it.id);
      if (!prev || stamp(it) >= stamp(prev)) byId.set(it.id, it);
    });
    const cutoff = now - 30 * 24 * 60 * 60 * 1000;
    Object.keys(gone).forEach(function (k) {
      if (!(gone[k] > cutoff)) delete gone[k];
    });
    const list = Array.from(byId.values()).slice(0, 300);
    const ok = await recordSave('qrev', uid, { items: list, gone: gone, at: now });
    return send(res, 200, { ok: !!ok, count: list.length, gone: Object.keys(gone).length });
  }
  return send(res, 200, {
    items: kept.filter(function (it) { return it && !gone[it.id]; }),
    gone: gone,
  });
}

/* The student's own «احذف حسابي». It needs the session it is deleting and an
   explicit confirm from the page, because there is no undo and no backup. */
async function remove(req, res, body) {
  /* the same door as everything else: the cookie when it travels, the signed
     token when it does not, and an explicit confirm either way */
  const who = await auth.accountFrom(req, body);
  if (!who) return send(res, 401, { error: { message: 'لازم تسجل دخول الأول.' } });
  if (!body || body.confirm !== true) return send(res, 400, { error: { message: 'الحذف محتاج تأكيد.' } });
  const sess = who.sess || { uid: who.uid, entUid: who.uid, kind: 'pi' };
  const out = await auth.deleteAccount(sess);
  if (who.via === 'token') { try { await auth.killTokens(who.acct); } catch (e) { /* records are gone */ } }
  res.setHeader('set-cookie', auth.clearCookieHeader());
  if (!out.ok) {
    return send(res, 502, { error: { message: 'تعذّر إتمام الحذف كاملًا. أعد المحاولة، وإن تكرر راسلنا على بريد الخصوصية.' } });
  }
  return send(res, 200, { deleted: true, removed: out.removed });
}

/* اليوم اللي بيشتغل عليه: خطة واحدة لكل حساب، بتاريخها. لو التاريخ اتغيّر،
   الصفحة بتعمل خطة جديدة. مفيش نص مادة ولا إجابة بيتحفظوا هنا: الخطة نفسها بس. */
async function plan(req, res, body) {
  const who = await auth.accountFrom(req, body);
  if (!who) return send(res, 401, { error: { message: 'لازم تسجل دخول الأول.' } });
  const uid = who.acct;
  if (!uid) return send(res, 400, { error: { message: 'لا يوجد حساب.' } });
  if (body && body.plan && typeof body.plan === 'object') {
    const day = String(body.day || '').slice(0, 10);
    const done = body.done && typeof body.done === 'object' ? body.done : {};
    const plan = { days: Array.isArray(body.plan.days) ? body.plan.days.slice(0, 60) : [],
      tips: Array.isArray(body.plan.tips) ? body.plan.tips.slice(0, 20) : [] };
    const ok = await recordSave('plan', uid, { day: day, plan: plan, done: done, at: Date.now() }, 8 * 24 * 60 * 60);
    return send(res, 200, { ok: !!ok });
  }
  const rec = await recordGet('plan', uid).catch(function () { return null; });
  return send(res, 200, { day: (rec && rec.day) || null, plan: (rec && rec.plan) || null, done: (rec && rec.done) || {} });
}

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  const body = readBody(req);
  const url = String((req && req.url) || '');
  const fromQuery = /[?&](?:action|a)=([a-z]+)/.exec(url);
  const action = String((body && body.action) || (fromQuery ? fromQuery[1] : '')).toLowerCase();

  if (action === 'logout') return logout(req, res, body);
  if (!auth.ready()) return notReady(res);
  if (action === 'recover') return recover(req, res, body);
  if (action === 'password') return password(req, res, body);
  if (action === 'recovery') return recovery(req, res);
  if (action === 'delete') return remove(req, res, body);
  if (action === 'prefs') return prefs(req, res, body);
  if (action === 'qrev') return qrev(req, res, body);
  if (action === 'plan') return plan(req, res, body);
  return send(res, 400, { error: { message: 'إجراء غير معروف.' } });
}

module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
