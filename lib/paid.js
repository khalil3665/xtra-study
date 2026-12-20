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
  if (!auth.ready()) return { ok: false, status: 503, message: 'الاشتراك غير مُهيَّأ على الخادم بعد.' };
  let sess = null;
  try {
    sess = await auth.currentSession(req);
  } catch (e) {
    return { ok: false, status: 503, message: 'مشكلة مؤقتة لدينا. أعد المحاولة بعد قليل.' };
  }
  if (!sess) return { ok: false, status: 403, message: 'تحتاج تسجيل الدخول واشتراكًا نشطًا لاستخدام المذاكرة.' };
  try {
    const uid = sess.entUid || auth.accountUid(sess.uid);
    const ent = await getEntitlement(uid);
    if (ent && ent.active) return { ok: true };
    if (ent && ent.configured === false) return { ok: false, status: 503, message: 'مخزن الاشتراكات غير مُهيَّأ.' };
    return { ok: false, status: 403, message: 'تحتاج اشتراكًا نشطًا لاستخدام المذاكرة.' };
  } catch (e) {
    return { ok: false, status: 503, message: 'مشكلة مؤقتة لدينا. أعد المحاولة بعد قليل.' };
  }
}

module.exports = { paywallOn, paidAccess };
