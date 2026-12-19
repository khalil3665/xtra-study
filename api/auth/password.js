// Changes the password of the account that is signed in right now.
// The current password is asked for even though the session is valid: a phone
// left open on a desk should not hand over the account.
// The recovery code stays as it is, so a change never loses the way back.

const { run, send, readBody } = require('../../lib/pi-core');
const auth = require('../../lib/auth-core');

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!auth.ready()) return send(res, 503, { error: { message: 'تسجيل الدخول مش متظبط على السيرفر لسه.' } });

  const sess = await auth.currentSession(req);
  if (!sess) return send(res, 401, { error: { message: 'لازم تسجل دخول الأول.' } });
  if ((sess.kind || 'email') !== 'email') {
    return send(res, 400, { error: { message: 'حساب Pi مالوش كلمة سر هنا. الدخول بيتم من Pi.' } });
  }

  const body = readBody(req);
  const current = String((body && body.current) || '');
  const next = String((body && body.next) || '');
  if (!current) return send(res, 400, { error: { message: 'اكتب كلمة السر الحالية.' } });
  if (next.length < auth.MIN_PASSWORD) {
    return send(res, 400, { error: { message: 'كلمة السر الجديدة لازم ' + auth.MIN_PASSWORD + ' حروف أو أكتر.' } });
  }

  const rec = await auth.findAccount(sess.email || '');
  if (!rec) return send(res, 401, { error: { message: 'الحساب مش موجود.' } });
  if (auth.locked(rec)) return send(res, 429, { error: { message: 'محاولات كتير غلط. استنى عشر دقايق وجرّب تاني.' } });
  if (!auth.checkPassword(current, rec)) {
    await auth.noteFailure(rec);
    return send(res, 401, { error: { message: 'كلمة السر الحالية مش صح.' } });
  }

  const saved = await auth.setPassword(rec, next);
  if (!saved) return send(res, 502, { error: { message: 'مشكلة مؤقتة. جرّب تاني.' } });
  return send(res, 200, { ok: true });
}

module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
