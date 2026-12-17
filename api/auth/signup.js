// Creates an email account. The password is hashed here and the plain value is
// never stored, logged or returned.

const { run, send, readBody } = require('../../lib/pi-core');
const auth = require('../../lib/auth-core');

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!auth.ready()) return send(res, 503, { error: { message: 'تسجيل الدخول مش متظبط على السيرفر لسه.' } });

  const body = readBody(req);
  const email = auth.normalizeEmail(body && body.email);
  const password = String((body && body.password) || '');
  if (!auth.validEmail(email)) return send(res, 400, { error: { message: 'اكتب إيميل صحيح.' } });
  if (password.length < auth.MIN_PASSWORD) return send(res, 400, { error: { message: 'كلمة السر لازم ' + auth.MIN_PASSWORD + ' حروف أو أكتر.' } });

  const out = await auth.createAccount(email, password);
  if (out === 'exists') return send(res, 409, { error: { message: 'الإيميل ده معمول له حساب بالفعل. سجّل الدخول بدل ما تعمل حساب جديد.' } });
  if (out !== 'created') return send(res, 502, { error: { message: 'مشكلة مؤقتة في إنشاء الحساب. جرّب تاني.' } });

  const rec = await auth.findAccount(email);
  const sess = rec ? await auth.startSession(rec) : null;
  if (!sess) return send(res, 502, { error: { message: 'الحساب اتعمل، بس الجلسة مش اتفتحت. سجّل الدخول.' } });
  res.setHeader('set-cookie', auth.cookieHeader(sess.cookie, Math.floor(auth.SESSION_MS / 1000)));
  return send(res, 200, { signedIn: true, email: rec.email });
};

/* Anything that throws, including a store that answers with an error, becomes
   one honest answer instead of a wrong one. */
module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
