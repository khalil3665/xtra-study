// The way back into an account when the password is gone.
// There is no email delivery in this app, so the reset is a recovery code the
// student was shown once at signup. A right code sets a new password, replaces
// the code with a fresh one, and signs the account in on this device.
// A wrong email and a wrong code answer the same thing, so the endpoint cannot
// be used to find out which addresses have accounts.

const { run, send, readBody, clientIp, limiterHit, limiterCount } = require('../../lib/pi-core');
const auth = require('../../lib/auth-core');

const TRIES_PER_IP = 20;
const WINDOW_MS = 60 * 60 * 1000;

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!auth.ready()) return send(res, 503, { error: { message: 'تسجيل الدخول مش متظبط على السيرفر لسه.' } });

  const ip = clientIp(req);
  if (limiterCount('recover', ip, WINDOW_MS) >= TRIES_PER_IP) {
    return send(res, 429, { error: { message: 'محاولات كتير. استنى شوية وجرّب تاني.' } }, { 'retry-after': '900' });
  }

  const body = readBody(req);
  const email = auth.normalizeEmail(body && body.email);
  const code = String((body && body.code) || '');
  const password = String((body && body.password) || '');
  if (!auth.validEmail(email)) return send(res, 400, { error: { message: 'اكتب إيميل صحيح.' } });
  if (auth.normalizeCode(code).length < 8) return send(res, 400, { error: { message: 'اكتب كود الاسترجاع كامل.' } });
  if (password.length < auth.MIN_PASSWORD) {
    return send(res, 400, { error: { message: 'كلمة السر الجديدة لازم ' + auth.MIN_PASSWORD + ' حروف أو أكتر.' } });
  }

  const rec = await auth.findAccount(email);
  const wrong = { error: { message: 'الإيميل أو كود الاسترجاع مش صح.' } };
  if (!rec) {
    limiterHit('recover', ip, WINDOW_MS);
    return send(res, 401, wrong);
  }
  if (auth.locked(rec)) return send(res, 429, { error: { message: 'محاولات كتير غلط. استنى عشر دقايق وجرّب تاني.' } });
  if (!rec.recHash) {
    /* an account made before recovery codes existed: say so plainly instead of
       pretending the code was wrong */
    return send(res, 409, { error: { message: 'الحساب ده اتعمل قبل ما كودات الاسترجاع توجد. ادخل بكلمة السر بتاعتك، وبعدها اعمل كود من الإعدادات.' } });
  }
  if (!auth.checkRecovery(code, rec)) {
    limiterHit('recover', ip, WINDOW_MS);
    await auth.noteFailure(rec);
    return send(res, 401, wrong);
  }

  const saved = await auth.setPassword(rec, password);
  if (!saved) return send(res, 502, { error: { message: 'مشكلة مؤقتة. جرّب تاني.' } });
  const fresh = await auth.issueRecovery(saved);

  const sess = await auth.startSession(saved);
  if (!sess) return send(res, 502, { error: { message: 'كلمة السر اتغيرت، بس الجلسة مش اتفتحت. سجّل الدخول.' } });
  res.setHeader('set-cookie', auth.cookieHeader(sess.cookie, Math.floor(auth.SESSION_MS / 1000)));
  return send(res, 200, { signedIn: true, email: saved.email, recovery: fresh || null });
}

module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
