// Signs in with email and password. Wrong passwords get one generic answer and
// count towards a short lock, so the endpoint cannot be used to grind a password.

const { run, send, readBody, clientIp, limiterCount, limiterHit } = require('../../lib/pi-core');
const auth = require('../../lib/auth-core');

// A wrong password is counted per IP as well as per account: the account lock
// stops one address being ground down, and this stops one machine grinding
// through many addresses. Only failures count, so a shared connection with
// several students signing in normally never meets it.
const FAILS_PER_IP = 40;
const IP_WINDOW_MS = 10 * 60 * 1000;

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  if (!auth.ready()) return send(res, 503, { error: { message: 'تسجيل الدخول مش متظبط على السيرفر لسه.' } });

  const ip = clientIp(req);
  if (limiterCount('login', ip, IP_WINDOW_MS) >= FAILS_PER_IP) {
    return send(res, 429, { error: { message: 'محاولات كتير غلط. استنى عشر دقايق وجرّب تاني.' } }, { 'retry-after': '600' });
  }

  const body = readBody(req);
  const email = auth.normalizeEmail(body && body.email);
  const password = String((body && body.password) || '');
  if (!auth.validEmail(email) || !password) return send(res, 400, { error: { message: 'اكتب الإيميل وكلمة السر.' } });

  const rec = await auth.findAccount(email);
  const wrong = { error: { message: 'الإيميل أو كلمة السر مش صح.' } };
  if (!rec) { auth.dummyCheck(password); limiterHit('login', ip, IP_WINDOW_MS); return send(res, 401, wrong); }
  if (auth.locked(rec)) return send(res, 429, { error: { message: 'محاولات كتير غلط. استنى عشر دقايق وجرّب تاني.' } });
  if (!auth.checkPassword(password, rec)) {
    limiterHit('login', ip, IP_WINDOW_MS);
    await auth.noteFailure(rec);
    return send(res, 401, wrong);
  }

  await auth.clearFailures(rec);
  const sess = await auth.startSession(rec);
  if (!sess) return send(res, 502, { error: { message: 'مشكلة مؤقتة في فتح الجلسة. جرّب تاني.' } });
  res.setHeader('set-cookie', auth.cookieHeader(sess.cookie, Math.floor(auth.SESSION_MS / 1000)));
  return send(res, 200, { signedIn: true, email: rec.email });
};

/* Anything that throws, including a store that answers with an error, becomes
   one honest answer instead of a wrong one. */
module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
