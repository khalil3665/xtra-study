// Who is signed in, if anyone. The email is returned; nothing secret is.

const { run, send, recordGet } = require('../../lib/pi-core');
const auth = require('../../lib/auth-core');
const visits = require('../../lib/visits');

async function main(req, res) {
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
  /* the reading voice he chose, if he chose one on any device */
  let voice = null;
  try {
    const uid = String((sess.entUid || (sess.uid ? auth.accountUid(sess.uid) : '')) || '');
    if (uid) {
      const pref = await recordGet('prefs', uid);
      if (pref && (pref.voice === 'male' || pref.voice === 'female')) voice = pref.voice;
    }
  } catch (e) {
    /* a missing preference is not a failed sign-in */
  }
  return send(res, 200, {
    who: auth.whoToken(String((sess && (sess.entUid || sess.uid)) || '')),
    signedIn: true,
    configured: true,
    kind: sess.kind || 'email',
    email: sess.email || '',
    username: sess.username || null,
    /* whether this account has a recovery code, so the app can offer to make one
       instead of promising a way back that does not exist */
    hasRecovery: !!sess.rec,
    voice: voice,
    entitlement: { active: !!ent.active, expiresAt: ent.expiresAt || null },
  });
};

/* Anything that throws, including a store that answers with an error, becomes
   one honest answer instead of a wrong one. */
module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
