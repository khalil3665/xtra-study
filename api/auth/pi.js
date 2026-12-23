// Signing in with a Pi account.
// The browser only brings an access token. This handler asks Pi's Platform API
// (/v2/me) who the token belongs to, so the identity is verified server-side and
// the browser's own user object is never trusted for anything but display.
// A Pi account is its own kind of account, keyed on the app-local Pi uid; it is
// not merged into an email account. The entitlement it reads is the same record
// the payment endpoints grant to, so a Pioneer who paid before signing in keeps
// the time they paid for.

const { run, verifyUser, getEntitlement, recordGet, recordCreate, recordSave, send, readBody } = require('../../lib/pi-core');
const auth = require('../../lib/auth-core');
const visits = require('../../lib/visits');
const people = require('../../lib/people');

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!auth.ready()) return send(res, 503, { error: { message: 'تسجيل الدخول غير مُهيَّأ على الخادم بعد.' } });

  const body = readBody(req);
  const token = body && body.accessToken;
  if (!token || typeof token !== 'string') return send(res, 400, { error: { message: 'لا رمز من Pi.' } });

  const user = await verifyUser(token);
  if (!user) return send(res, 401, { error: { message: 'تعذّر التحقق من حساب Pi.' } });

  const id = 'pi_' + user.uid;
  let rec = await recordGet('accounts', id);
  if (!rec) {
    const fresh = {
      id: id,
      kind: 'pi',
      piUid: user.uid,
      entUid: user.uid,
      username: user.username || null,
      created: new Date().toISOString(),
    };
    const out = await recordCreate('accounts', id, fresh);
    if (out === 'error') return send(res, 502, { error: { message: 'مشكلة مؤقتة في فتح الحساب. أعد المحاولة.' } });
    rec = (await recordGet('accounts', id)) || fresh;
  } else {
    /* Keep the record pointing at the Pi uid the entitlement is keyed on, even
       when it was written before that field existed: a session built from a
       record without entUid would read a different entitlement record and a
       Pioneer who paid would look unsubscribed. */
    const changed = rec.kind !== 'pi' || rec.entUid !== user.uid || (user.username && rec.username !== user.username);
    if (changed) {
      rec.kind = 'pi';
      rec.entUid = user.uid;
      if (user.username) rec.username = user.username;
      try { await recordSave('accounts', id, rec); } catch (e) { /* the session does not depend on this */ }
    }
  }

  // Every sign-in is a visit, keyed on the stable uid so the owner page can say
  // who came, when they first came, and how often. A store hiccup here must not
  // cost the Pioneer their session, so the result is not checked.
  try { await visits.recordSignIn(user.uid, user.username || rec.username || null); } catch (e) { /* the dashboard is not the sign-in */ }
  /* the owner's list of who came in: name, time, and what they used — nothing else */
  try { await people.note(user.uid, user.username || rec.username || null); } catch (e) { /* the list is not the sign-in */ }

  const sess = await auth.startSession(rec);
  if (!sess) return send(res, 502, { error: { message: 'مشكلة مؤقتة في فتح الجلسة. أعد المحاولة.' } });
  res.setHeader('set-cookie', auth.cookieHeader(sess.cookie, Math.floor(auth.SESSION_MS / 1000)));

  let ent = { active: false, expiresAt: null, configured: false };
  try { ent = await getEntitlement(user.uid); } catch (e) { /* a missing store must not block sign-in */ }

  return send(res, 200, {
    signedIn: true,
    kind: 'pi',
    uid: user.uid,
    username: user.username || null,
    /* the owner's usage counts need to know whose they are even when the cookie
       cannot travel (the app runs inside PiNet's frame) */
    who: auth.whoToken(user.uid),
    entitlement: { active: !!ent.active, expiresAt: ent.expiresAt || null, storeConfigured: !!ent.configured },
  });
};

/* Anything that throws, including a store that answers with an error, becomes
   one honest answer instead of a wrong one. */
module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
