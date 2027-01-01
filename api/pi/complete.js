// Server-side completion (and cancelling of a stuck payment).
// { paymentId, txid, accessToken }          -> verify, grant time, complete.
// { paymentId, cancel:true, accessToken }   -> cancel an approved payment that never got a transaction.

const { run, TIERS, tierFor, offerOpen, offerClaim, serverKey, piFetch, verifyUser, extendEntitlement, markPaymentOnce, unmarkPayment, storeMode, send, readBody } = require('../../lib/pi-core');
const pays = require('../../lib/pays');
const visits = require('../../lib/visits');
const people = require('../../lib/people');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const readPayment = (id) => piFetch('/payments/' + encodeURIComponent(id));

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!serverKey()) return send(res, 503, { error: { message: 'الدفع غير مُهيَّأ على الخادم بعد.' } });

  const body = readBody(req);
  if (!body || !body.paymentId) return send(res, 400, { error: { message: 'طلب غير صالح.' } });

  const user = await verifyUser(body.accessToken);
  if (!user) return send(res, 401, { error: { message: 'تعذّر التحقق من حساب Pi.' } });

  let got = await readPayment(body.paymentId);
  if (got.status !== 200 || !got.data) return send(res, 502, { error: { message: 'تعذّرت قراءة بيانات الدفعة من Pi.' } });
  let p = got.data;
  if (p.user_uid !== user.uid) return send(res, 403, { error: { message: 'هذه الدفعة ليست لحسابك.' } });

  if (body.cancel) {
    const s = p.status || {};
    if (s.developer_completed || (p.transaction && p.transaction.txid)) {
      return send(res, 400, { error: { message: 'لهذه الدفعة عملية على الشبكة، ولا يمكن إلغاؤها.' } });
    }
    const c = await piFetch('/payments/' + encodeURIComponent(body.paymentId) + '/cancel', { method: 'POST' });
    if (c.status !== 200) return send(res, 502, { error: { message: 'تعذّر إلغاء الدفعة العالقة. أعد المحاولة.' } });
    return send(res, 200, { cancelled: true });
  }

  if (!body.txid) return send(res, 400, { error: { message: 'طلب غير صالح.' } });
  const claimedTier = p.metadata && p.metadata.tier;
  const tier = tierFor(p.amount, claimedTier);
  if (!tier) return send(res, 400, { error: { message: 'قيمة الدفعة لا تطابق أي باقة.' } });
  if (TIERS[tier].offer) {
    const open = await offerOpen(user.uid);
    if (!open.ok) return send(res, 400, { error: { message: open.message } });
  }

  // Pi can take a moment to mark the transaction verified: look a few times before refusing.
  for (let i = 0; i < 4; i++) {
    const s = p.status || {};
    if (s.transaction_verified || s.developer_completed) break;
    await wait(1500);
    const again = await readPayment(body.paymentId);
    if (again.status === 200 && again.data) p = again.data;
  }
  const st = p.status || {};
  if (p.transaction && p.transaction.txid && p.transaction.txid !== body.txid) {
    return send(res, 400, { error: { message: 'رقم العملية غير مطابق.' } });
  }
  if (!st.transaction_verified || st.cancelled || st.user_cancelled || !p.transaction || p.transaction.txid !== body.txid) {
    return send(res, 400, { error: { message: 'لم تتأكد العملية على شبكة Pi بعد. أعد المحاولة بعد قليل.' } });
  }
  if (storeMode() === 'none') return send(res, 503, { error: { message: 'مخزن الاشتراكات غير مُهيَّأ. تواصل مع الدعم.' } });

  // Grant first, then tell Pi. The payment id lives inside the grant record, so
  // calling extendEntitlement again for the same payment returns the grant that is
  // already there instead of adding a second period. That is why a repeated call
  // ("dup") must still go through it: if the first call died after the mark but
  // before the grant (a timeout, a lost connection), the Pioneer paid and got
  // nothing, and only this retry can repair that.
  const mark = await markPaymentOnce(body.paymentId);
  if (mark === 'error') return send(res, 502, { error: { message: 'مشكلة مؤقتة في تسجيل الاشتراك. حدّث الصفحة.' } });
  const grant = await extendEntitlement(user.uid, TIERS[tier].days, body.paymentId);
  if (!grant.ok) {
    if (mark === 'new') await unmarkPayment(body.paymentId);
    return send(res, 502, { error: { message: 'مشكلة مؤقتة في تسجيل المدة. حدّث الصفحة.' } });
  }
  const expiresAt = grant.expiresAt;
  /* العرض بيتحسب بعد ما المدة اتسجّلت فعلًا، ومرة واحدة لكل دفعة */
  if (TIERS[tier].offer && mark === 'new' && !grant.replay) { try { await offerClaim(user.uid) } catch (e) { /* الاشتراك أهم */ } }

  /* The money moved, so the dashboard has to know: the payment as an event, and
     the Pioneer as someone who came in even if they never pressed «دخول». Both
     are best-effort on purpose — a store hiccup must never undo a paid grant. */
  try { await pays.note(user.uid, body.paymentId, { tier: tier, amount: p.amount, until: expiresAt, src: 'live' }) } catch (e) { /* the grant is what he paid for */ }
  try { await visits.touchSeen(user.uid, user.username) } catch (e) { /* the dashboard is not the payment */ }
  try { await people.note(user.uid, user.username) } catch (e) { /* same */ }

  // Already completed on Pi's side (an incomplete payment found after a lost response): nothing left to tell Pi.
  if (st.developer_completed) return send(res, 200, { completed: true, tier: tier, granted: true, expiresAt: expiresAt });

  const done = await piFetch('/payments/' + encodeURIComponent(body.paymentId) + '/complete', {
    method: 'POST',
    body: { txid: body.txid },
  });
  if (done.status !== 200) return send(res, 502, { error: { message: 'Pi مقبلتش إتمام الدفعة. حدّث الصفحة.' } });
  return send(res, 200, { completed: true, tier: tier, granted: true, expiresAt: expiresAt });
};

/* Anything that throws, including a store that answers with an error, becomes
   one honest answer instead of a wrong one. */
module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
