// Tells the page who the Pioneer is and whether their access is still running.

const { run, verifyUser, getEntitlement, send, readBody } = require('../../lib/pi-core');

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  const body = readBody(req);
  if (!body) return send(res, 400, { error: { message: 'طلب غير صالح.' } });

  const user = await verifyUser(body.accessToken);
  if (!user) return send(res, 401, { error: { message: 'تعذّر التحقق من حساب Pi.' } });

  const ent = await getEntitlement(user.uid);
  return send(res, 200, {
    uid: user.uid,
    username: user.username,
    who: require('../../lib/auth-core').whoToken(user.uid),
    entitlement: {
      active: ent.active,
      expiresAt: ent.expiresAt,
      storeConfigured: ent.configured,
    },
  });
};

/* Anything that throws, including a store that answers with an error, becomes
   one honest answer instead of a wrong one. */
module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
