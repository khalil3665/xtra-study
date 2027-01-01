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

async function paidAccess(req, body) {
  if (!paywallOn()) return { ok: true };
  if (!auth.ready()) return { ok: false, status: 503, message: 'الاشتراك غير مُهيَّأ على الخادم بعد.' };
  let sess = null;
  try {
    sess = await auth.currentSession(req);
  } catch (e) {
    return { ok: false, status: 503, message: 'مشكلة مؤقتة لدينا. أعد المحاولة بعد قليل.' };
  }
  /* the session cookie does not travel inside PiNet's frame, so the page carries
     a signed token naming the same account; the token is verified here, and the
     subscription is still read from the store — nothing is loosened */
  const tokenUid = sess ? '' : await auth.whoValid((body && body.who) || (req.query && req.query.who) || '');
  if (!sess && !tokenUid) return { ok: false, status: 403, message: 'تحتاج تسجيل الدخول واشتراكًا نشطًا لاستخدام المذاكرة.' };
  try {
    /* الدفعة بتتسجل على uid بتاع Pi. الجلسة اللي جوه متصفح Pi ممكن تكون جلسة
       حساب تاني مربوط بنفس الشخص (em_…)، وكان الشيك بيسأل على واحد بس من
       الاتنين: اللي دفع كان بيتقال له «مش مشترك» وهو مشترك. بنسأل على كل
       الاحتمالات اللي بتخص الجلسة دي، وأول اشتراك ساري بيفتح. */
    const cands = [];
    const push = (v) => { const x = String(v || ''); if (x && cands.indexOf(x) < 0) cands.push(x); };
    if (sess) {
      push(sess.entUid); push(sess.uid); if (sess.uid) push(auth.accountUid(sess.uid));
    } else {
      push(tokenUid);
    }
    for (let i = 0; i < cands.length; i++) {
      const ent = await getEntitlement(cands[i]);
      if (ent && ent.active) return { ok: true };
      if (ent && ent.configured === false) return { ok: false, status: 503, message: 'مخزن الاشتراكات غير مُهيَّأ.' };
    }
    return { ok: false, status: 403, message: 'تحتاج اشتراكًا نشطًا لاستخدام المذاكرة.' };
  } catch (e) {
    return { ok: false, status: 503, message: 'مشكلة مؤقتة لدينا. أعد المحاولة بعد قليل.' };
  }
}

module.exports = { paywallOn, paidAccess };
