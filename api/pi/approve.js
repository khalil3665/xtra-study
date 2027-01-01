// Server-side approval. The client sends { paymentId, accessToken }.
// We read the payment from Pi, check it is really the tier the client claims,
// then approve it. A tampered client cannot buy a month for 0.5 Pi.

const { run, TIERS, tierFor, offerOpen, serverKey, piFetch, verifyUser, send, readBody } = require('../../lib/pi-core');

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!serverKey()) return send(res, 503, { error: { message: 'الدفع غير مُهيَّأ على الخادم بعد.' } });

  const body = readBody(req);
  if (!body || !body.paymentId) return send(res, 400, { error: { message: 'طلب غير صالح.' } });

  const user = await verifyUser(body.accessToken);
  if (!user) return send(res, 401, { error: { message: 'تعذّر التحقق من حساب Pi.' } });

  const got = await piFetch('/payments/' + encodeURIComponent(body.paymentId));
  if (got.status !== 200 || !got.data) {
    return send(res, 502, { error: { message: 'تعذّرت قراءة بيانات الدفعة من Pi.' } });
  }
  const p = got.data;
  if (p.user_uid !== user.uid) {
    return send(res, 403, { error: { message: 'هذه الدفعة ليست لحسابك.' } });
  }
  const claimed = p.metadata && p.metadata.tier;
  const tier = tierFor(p.amount, claimed);
  if (!tier) {
    return send(res, 400, { error: { message: 'قيمة الدفعة لا تطابق أي باقة.' } });
  }
  if (claimed && claimed !== tier) {
    return send(res, 400, { error: { message: 'الباقة في الطلب لا تطابق المبلغ.' } });
  }
  /* عرض الإطلاق بيتقبل بس لو لسه فيه مكان والحساب ده أول اشتراك ليه */
  if (TIERS[tier].offer) {
    const open = await offerOpen(user.uid);
    if (!open.ok) return send(res, 400, { error: { message: open.message } });
  }

  const approved = await piFetch('/payments/' + encodeURIComponent(body.paymentId) + '/approve', {
    method: 'POST',
  });
  if (approved.status !== 200) {
    return send(res, 502, { error: { message: 'رفض Pi الموافقة على الدفعة. أعد المحاولة.' } });
  }
  return send(res, 200, { approved: true, tier: tier, amount: TIERS[tier].amount });
};

/* Anything that throws, including a store that answers with an error, becomes
   one honest answer instead of a wrong one. */
module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
