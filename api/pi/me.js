// Tells the page who the Pioneer is and whether their access is still running.

const { verifyUser, getEntitlement, send, readBody } = require('../../lib/pi-core');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  const body = readBody(req);
  if (!body) return send(res, 400, { error: { message: 'طلب غير صالح.' } });

  const user = await verifyUser(body.accessToken);
  if (!user) return send(res, 401, { error: { message: 'مش قادر أتحقق من حساب Pi.' } });

  const ent = await getEntitlement(user.uid);
  return send(res, 200, {
    uid: user.uid,
    username: user.username,
    entitlement: {
      active: ent.active,
      expiresAt: ent.expiresAt,
      storeConfigured: ent.configured,
    },
  });
};
