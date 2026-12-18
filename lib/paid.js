// Is this request allowed to spend model time?
//
// The page hides the exam and the mentors behind a subscription, but a page can
// be edited, so the check that counts happens here: a signed-in session with live
// time on it. With the paywall off there is no store read at all, and everything
// behaves exactly as it did before.

const auth = require('./auth-core');
const { getEntitlement } = require('./pi-core');

function paywallOn() {
  return process.env.PAYWALL_ENABLED === 'true';
}

async function paidAccess(req) {
  if (!paywallOn()) return { ok: true };
  if (!auth.ready()) return { ok: false, status: 503, message: 'الاشتراك مش متظبط على السيرفر لسه.' };
  let sess = null;
  try {
    sess = await auth.currentSession(req);
  } catch (e) {
    return { ok: false, status: 503, message: 'مشكلة مؤقتة عندنا. جرّب تاني بعد شوية.' };
  }
  if (!sess) return { ok: false, status: 403, message: 'محتاج تسجيل دخول واشتراك نشط عشان تستخدم المذاكرة.' };
  try {
    const uid = sess.entUid || auth.accountUid(sess.uid);
    const ent = await getEntitlement(uid);
    if (ent && ent.active) return { ok: true };
    if (ent && ent.configured === false) return { ok: false, status: 503, message: 'مخزن الاشتراكات مش متظبط.' };
    return { ok: false, status: 403, message: 'محتاج اشتراك نشط عشان تستخدم المذاكرة.' };
  } catch (e) {
    return { ok: false, status: 503, message: 'مشكلة مؤقتة عندنا. جرّب تاني بعد شوية.' };
  }
}

module.exports = { paywallOn, paidAccess };
