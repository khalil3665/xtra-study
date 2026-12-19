// Makes a new recovery code for the account that is signed in, and returns it
// once. Used by accounts made before recovery codes existed, and by anyone who
// wants to replace a code someone else may have seen.

const { run, send } = require('../../lib/pi-core');
const auth = require('../../lib/auth-core');

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!auth.ready()) return send(res, 503, { error: { message: 'تسجيل الدخول مش متظبط على السيرفر لسه.' } });

  const sess = await auth.currentSession(req);
  if (!sess) return send(res, 401, { error: { message: 'لازم تسجل دخول الأول.' } });
  if ((sess.kind || 'email') !== 'email') {
    return send(res, 400, { error: { message: 'حساب Pi بيرجع من Pi نفسه، مش بكود.' } });
  }

  const rec = await auth.findAccount(sess.email || '');
  if (!rec) return send(res, 401, { error: { message: 'الحساب مش موجود.' } });
  const code = await auth.issueRecovery(rec);
  if (!code) return send(res, 502, { error: { message: 'مشكلة مؤقتة. جرّب تاني.' } });
  return send(res, 200, { recovery: code });
}

module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
