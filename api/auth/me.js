// Who is signed in, if anyone. The email is returned; nothing secret is.

const { send } = require('../../lib/pi-core');
const auth = require('../../lib/auth-core');
const visits = require('../../lib/visits');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!auth.ready()) return send(res, 200, { signedIn: false, configured: false });
  const sess = await auth.currentSession(req);
  if (!sess) return send(res, 200, { signedIn: false, configured: true });
  // A Pi session that came back on its own keeps "last seen" honest without
  // counting as a new sign-in. Never blocks the answer.
  if ((sess.kind || 'email') === 'pi') {
    try { await visits.touchSeen(sess.entUid || '', sess.username || null); } catch (e) { /* best effort */ }
  }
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
