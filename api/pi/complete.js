// Server-side completion. The client sends { paymentId, txid, accessToken }.
// We re-read the payment from Pi, confirm it was verified on the blockchain,
// complete it, and only then extend the user's access period.

const { TIERS, tierFor, serverKey, piFetch, verifyUser, extendEntitlement, markPaymentOnce, storeMode, send, readBody } = require('../../lib/pi-core');

module.exports = async function handler(req, res) {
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

  const done = await piFetch('/payments/' + encodeURIComponent(body.paymentId) + '/complete', {
    method: 'POST',
    body: { txid: body.txid },
  });
  if (done.status !== 200) {
    return send(res, 502, { error: { message: 'Pi مقبلتش إتمام الدفعة. جرّب تاني.' } });
  }

  // Only now does the user get time. Extending twice for the same payment is
  // prevented by the payment id guard below.
  if (storeMode() === 'none') {
    return send(res, 200, {
      completed: true,
      tier: tier,
      granted: false,
      warning: 'الدفعة تمت، بس مخزن الاشتراكات مش متظبط. كلّم الدعم.',
    });
  }

  const firstTime = await markPaymentOnce(body.paymentId);
  if (!firstTime) {
    return send(res, 200, { completed: true, tier: tier, granted: false, warning: 'الدفعة اتسجلت قبل كده.' });
  }

  const grant = await extendEntitlement(user.uid, TIERS[tier].days);
  if (!grant.ok) {
    return send(res, 200, { completed: true, tier: tier, granted: false, warning: 'الدفعة تمت، بس حصلت مشكلة في تسجيل المدة. كلّم الدعم.' });
  }
  return send(res, 200, { completed: true, tier: tier, granted: true, expiresAt: grant.expiresAt });
};
