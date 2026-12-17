// The student's exam score, kept with the account.
//
// The browser computes the score from the exam it already holds and posts the
// summary here; this endpoint only stores and returns it. One record per
// account (the same uid the entitlement uses, so an email account and a Pi
// account each keep their own), holding the last result, the best one and how
// many exams have been scored.
//
// Nothing here grades anything: the questions carry their own answers and the
// page does the comparison.

const { send, readBody, recordGet, recordCreate, recordSave } = require('../lib/pi-core');
const auth = require('../lib/auth-core');

const MAX_TOTAL = 200;

function uidOf(sess) {
  return String((sess && (sess.entUid || sess.uid)) || '').slice(0, 64);
}

function shape(body) {
  const score10 = Math.max(0, Math.min(10, Math.round((Number(body && body.score10) || 0) * 10) / 10));
  const pct = Math.max(0, Math.min(100, Math.round(Number(body && body.pct) || 0)));
  const total = Math.max(0, Math.min(MAX_TOTAL, Math.round(Number(body && body.total) || 0)));
  const answered = Math.max(0, Math.min(MAX_TOTAL, Math.round(Number(body && body.answered) || 0)));
  const unanswered = Math.max(0, Math.min(MAX_TOTAL, Math.round(Number(body && body.unanswered) || 0)));
  return { score10: score10, pct: pct, total: total, answered: answered, unanswered: unanswered };
}

module.exports = async function handler(req, res) {
  if (!auth.ready()) return send(res, 503, { error: { message: 'الحساب مش متظبط على السيرفر لسه.' } });

  const sess = await auth.currentSession(req);
  if (!sess) return send(res, 401, { error: { message: 'محتاج تسجيل دخول عشان النتيجة تتحفظ مع حسابك.' } });
  const id = uidOf(sess);
  if (!id) return send(res, 401, { error: { message: 'محتاج تسجيل دخول.' } });

  if (req.method === 'GET') {
    const rec = await recordGet('exams', id);
    return send(res, 200, {
      result: (rec && rec.last) || null,
      best: (rec && rec.best) || null,
      count: Number(rec && rec.count) || 0,
    });
  }

  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });

  const got = shape(readBody(req));
  if (!got.total) return send(res, 400, { error: { message: 'مفيش نتيجة تتحفظ.' } });
  const last = Object.assign({}, got, { at: new Date().toISOString() });

  const rec = await recordGet('exams', id);
  if (!rec) {
    const made = await recordCreate('exams', id, { uid: id, last: last, best: last, count: 1, updatedAt: last.at });
    if (made === 'error') return send(res, 502, { error: { message: 'مش قادر أحفظ النتيجة دلوقتي.' } });
    return send(res, 200, { ok: true, result: last, best: last, count: 1 });
  }

  const count = (Number(rec.count) || 0) + 1;
  const best = (!rec.best || last.score10 > Number(rec.best.score10 || 0)) ? last : rec.best;
  const next = Object.assign({}, rec, { last: last, best: best, count: count, updatedAt: last.at });
  const ok = await recordSave('exams', id, next);
  if (!ok) return send(res, 502, { error: { message: 'مش قادر أحفظ النتيجة دلوقتي.' } });
  return send(res, 200, { ok: true, result: last, best: best, count: count });
};
