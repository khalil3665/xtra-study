// Who is signed in, if anyone. The email is returned; nothing secret is.

const { send } = require('../../lib/pi-core');
const auth = require('../../lib/auth-core');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!auth.ready()) return send(res, 200, { signedIn: false, configured: false });
  const sess = await auth.currentSession(req);
  if (!sess) return send(res, 200, { signedIn: false, configured: true });
  const ent = await auth.sessionEntitlement(sess);
  return send(res, 200, {
    signedIn: true,
    configured: true,
    kind: sess.kind || 'email',
    email: sess.email || '',
    username: sess.username || null,
    entitlement: { active: !!ent.active, expiresAt: ent.expiresAt || null },
  });
};
