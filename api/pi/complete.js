// Server-side completion. The client sends { paymentId, txid, accessToken }.
// We re-read the payment from Pi, confirm it was verified on the blockchain,
// complete it, and only then extend the user's access period.

const { run, TIERS, tierFor, serverKey, piFetch, verifyUser, getEntitlement, extendEntitlement, markPaymentOnce, unmarkPayment, storeMode, send, readBody } = require('../../lib/pi-core');

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!serverKey()) return send(res, 503, { error: { message: 'الدفع مش متظبط على السيرفر لسه.' } });

  const body = readBody(req);
  if (!body || !body.paymentId || !body.txid) return send(res, 400, { error: { message: 'طلب غير صالح.' } });

  const user = await verifyUser(body.accessToken);
  if (!user) return send(res, 401, { error: { message: 'مش قادر أتحقق من حساب Pi.' } });

  const got = await piFetch('/payments/' + encodeURIComponent(body.paymentId));
  if (got.status !== 200 || !got.data) {
    return send(res, 502, { error: { message: 'مش قادر أقرأ بيانات الدفعة من Pi.' } });
  }
  const p = got.data;
  if (p.user_uid !== user.uid) {
    return send(res, 403, { error: { message: 'الدفعة دي مش بتاعة الحساب ده.' } });
  }
  const tier = tierFor(p.amount);
  if (!tier) return send(res, 400, { error: { message: 'قيمة الدفعة مش مطابقة لأي باقة.' } });
  if (p.transaction && p.transaction.txid && p.transaction.txid !== body.txid) {
    return send(res, 400, { error: { message: 'رقم العملية مش مطابق.' } });
  }

  const st = p.status || {};
  if (!st.transaction_verified || st.cancelled || st.user_cancelled || !p.transaction || p.transaction.txid !== body.txid) {
    return send(res, 400, { error: { message: 'العملية لسه ما اتأكدتش على شبكة Pi.' } });
  }
  if (storeMode() === 'none') {
    return send(res, 503, { error: { message: 'مخزن الاشتراكات مش متظبط. كلّم الدعم.' } });
  }

  // Grant first, then tell Pi. If anything fails, the payment stays incomplete and is retried.
  const mark = await markPaymentOnce(body.paymentId);
  if (mark === 'error') {
    return send(res, 502, { error: { message: 'مشكلة مؤقتة في تسجيل الاشتراك. حدّث الصفحة.' } });
  }
  let expiresAt = null;
  if (mark === 'new') {
    // The payment id goes into the grant itself, so a retry that follows a lost
    // response returns the recorded expiry instead of adding a second period.
    const grant = await extendEntitlement(user.uid, TIERS[tier].days, body.paymentId);
    if (!grant.ok) {
      await unmarkPayment(body.paymentId);
      return send(res, 502, { error: { message: 'مشكلة مؤقتة في تسجيل المدة. حدّث الصفحة.' } });
    }
    expiresAt = grant.expiresAt;
  } else {
    try {
      const ent = await getEntitlement(user.uid);
      expiresAt = ent.expiresAt || null;
    } catch (e) { expiresAt = null; }
  }

  const done = await piFetch('/payments/' + encodeURIComponent(body.paymentId) + '/complete', {
    method: 'POST',
    body: { txid: body.txid },
  });
  if (done.status !== 200) {
    return send(res, 502, { error: { message: 'Pi مقبلتش إتمام الدفعة. حدّث الصفحة.' } });
  }
  return send(res, 200, { completed: true, tier: tier, granted: true, expiresAt: expiresAt });
};

/* Anything that throws, including a store that answers with an error, becomes
   one honest answer instead of a wrong one. */
module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
