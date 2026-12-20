// The student's exam score, worked out and kept on the server.
//
// The questions are generated in the browser (the model proxy never sees which
// ones came back), so the page hands them over once, at the start: this endpoint
// stores them under a random id bound to the account. When the student leaves the
// exam, the page sends only the answers. The score is computed here from the
// stored questions, so a tampered page cannot record a result it did not earn.
//
// Essays are graded by the model on this side too, for the same reason: the page
// shows its own feedback, but the number that gets saved is the one the server
// worked out from the essay text.

const crypto = require('crypto');
const { run, send, readBody, recordGet, recordCreate, recordSave, recordDelete, recordList } = require('../lib/pi-core');
const auth = require('../lib/auth-core');
const { paywallOn, paidAccess } = require('../lib/paid');

const MAX_QUESTIONS = 60;
const MAX_Q_CHARS = 2000;
const MAX_OPT_CHARS = 600;
const MAX_ANSWER_CHARS = 4000;
const PAPER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_GRADED_ESSAYS = 10; // one model call each: a request cannot ask for more than the page offers
const SWEEP_MAX = 60;      // how many sheets one cleanup pass will look at
const SWEEP_ON_START = 12; // and how many an exam start will look at, to stay quick

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const GRADE_TIMEOUT_MS = 18000;

function uidOf(sess) {
  return String((sess && (sess.entUid || sess.uid)) || '').slice(0, 64);
}

function str(v, n) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').slice(0, n).trim();
}

function cleanQuestion(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = raw.type === 'mcq' || raw.type === 'tf' || raw.type === 'essay' ? raw.type : null;
  if (!type) return null;
  const q = str(raw.q, MAX_Q_CHARS);
  if (!q) return null;
  if (type === 'tf') {
    const right = Number(raw.right);
    if (!Number.isInteger(right) || (right !== 0 && right !== 1)) return null;
    return { type: type, q: q, right: right };
  }
  if (type === 'mcq') {
    const options = (Array.isArray(raw.options) ? raw.options : [])
      .slice(0, 8).map(function (o) { return str(o, MAX_OPT_CHARS); }).filter(Boolean);
    if (options.length < 2) return null;
    const right = Number(raw.right);
    if (!Number.isInteger(right) || right < 0 || right >= options.length) return null;
    return { type: type, q: q, options: options, right: right };
  }
  return { type: 'essay', q: q, model: str(raw.answer, MAX_ANSWER_CHARS) };
}

// ---- cleanup ---------------------------------------------------------------
// A grading sheet is a working copy of the exam, not a record the student keeps.
// Seven days after the exam started it is deleted, not just refused: the daily
// cron does the full pass, and starting an exam sweeps whatever is close by so a
// quiet week cannot leave old sheets behind.
async function sweepExpiredPapers(max) {
  const cap = Math.max(1, Math.min(SWEEP_MAX, max || SWEEP_MAX));
  let ids = [];
  try { ids = await recordList('papers', cap); } catch (e) { return { scanned: 0, deleted: 0 }; }
  let scanned = 0;
  let deleted = 0;
  for (const id of ids) {
    scanned++;
    let rec = null;
    try { rec = await recordGet('papers', id); } catch (e) { continue; }
    if (!rec) continue;
    const at = Date.parse(rec.at || '');
    if (!at || Date.now() - at > PAPER_TTL_MS) {
      try { await recordDelete('papers', id); deleted++; } catch (e) { /* next pass */ }
    }
  }
  return { scanned: scanned, deleted: deleted };
}

// ---- essay grading, server side -------------------------------------------
async function postJson(url, headers, bodyObj, ms) {
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, ms);
  try {
    const r = await fetch(url, {
      method: 'POST', headers: headers, body: JSON.stringify(bodyObj), signal: controller.signal,
    });
    const d = await r.json().catch(function () { return null; });
    return { status: r.status, data: d };
  } catch (e) {
    return { status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

function gradePrompt(q, text) {
  return 'أنت مصحح امتحانات. صحّح إجابة الطالب مقارنة بالإجابة النموذجية، وأعد JSON فقط بالشكل: ' +
    '{"score":0,"feedback":"ملاحظات قصيرة"} حيث score رقم من 0 إلى 10.\n' +
    'السؤال: ' + q.q + '\n' +
    'الإجابة النموذجية: ' + (q.model || '') + '\n' +
    'إجابة الطالب: ' + text;
}

// One grade out of ten, or null when the model could not be asked. Null means
// "not graded", which the page already explains as zero in the score.
async function gradeEssay(key, q, text) {
  if (!key) return null;
  const url = GEMINI_BASE + '/' + encodeURIComponent(GEMINI_MODEL) + ':generateContent';
  const headers = { 'content-type': 'application/json', 'x-goog-api-key': key };
  const body = {
    contents: [{ role: 'user', parts: [{ text: gradePrompt(q, text) }] }],
    /* 128, not 0: the 3.5 models reject a zero thinking budget outright, and a
       rejected grade comes back as not-graded, which the page shows as a zero */
    generationConfig: { maxOutputTokens: 300, temperature: 0, thinkingConfig: { thinkingBudget: 128 } },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    let out = await postJson(url, headers, body, GRADE_TIMEOUT_MS);
    /* a model that will not take the thinking switch answers 400 with a generic
       message: ask once more without it rather than scoring the essay as a zero */
    if (out.status === 400) {
      const plain = { contents: body.contents, generationConfig: { maxOutputTokens: 300, temperature: 0 } };
      out = await postJson(url, headers, plain, GRADE_TIMEOUT_MS);
    }
    if (out.status === 0 || out.status >= 500) continue;
    if (out.status !== 200) return null;
    const cand = out.data && out.data.candidates && out.data.candidates[0];
    const parts = cand && cand.content && cand.content.parts ? cand.content.parts : [];
    const raw = parts.map(function (p) { return p.text || ''; }).join('').replace(/```json|```/g, '');
    const a = raw.indexOf('{');
    const b = raw.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try {
      const parsed = JSON.parse(raw.slice(a, b + 1));
      const n = Number(parsed && parsed.score);
      if (!Number.isFinite(n)) return null;
      return Math.max(0, Math.min(10, Math.round(n)));
    } catch (e) {
      return null;
    }
  }
  return null;
}

// ---- scoring ---------------------------------------------------------------
function computeResult(questions, answers, essayGrades) {
  let earned = 0;
  let answered = 0;
  let unanswered = 0;
  let ungraded = 0;
  questions.forEach(function (q, i) {
    const a = answers[i] || answers[String(i)] || null;
    if (q.type === 'essay') {
      const text = str(a && a.text, MAX_ANSWER_CHARS);
      if (!text) { unanswered++; return; }
      const g = essayGrades[i];
      if (g == null) { ungraded++; return; }
      answered++;
      earned += Math.max(0, Math.min(10, Number(g))) / 10;
      return;
    }
    const picked = a && a.choice != null ? Number(a.choice) : null;
    if (picked == null || !Number.isInteger(picked)) { unanswered++; return; }
    answered++;
    if (picked === q.right) earned += 1;
  });
  const n = questions.length || 1;
  return {
    score10: Math.round(earned / n * 100) / 10,
    pct: Math.round(earned / n * 100),
    total: questions.length,
    answered: answered,
    unanswered: unanswered,
    ungraded: ungraded,
    earned: earned,
  };
}

// ---- handlers --------------------------------------------------------------
async function startPaper(req, res, uid, body) {
  try { await sweepExpiredPapers(SWEEP_ON_START); } catch (e) { /* the cron covers it */ }
  const list = Array.isArray(body.questions) ? body.questions.slice(0, MAX_QUESTIONS) : [];
  const questions = list.map(cleanQuestion).filter(Boolean);
  if (!questions.length) return send(res, 400, { error: { message: 'مفيش أسئلة تتحفظ.' } });
  const id = crypto.randomBytes(12).toString('hex');
  const made = await recordCreate('papers', id, {
    uid: uid, at: new Date().toISOString(), questions: questions,
  });
  if (made !== 'created') return send(res, 502, { error: { message: 'مش قادر أفتح ورقة الامتحان دلوقتي. جرّب تاني.' } });
  return send(res, 200, { examId: id, count: questions.length });
}

async function finishPaper(req, res, uid, body) {
  const examId = str(body.examId, 64);
  if (!/^[a-f0-9]{24}$/.test(examId)) return send(res, 400, { error: { message: 'الورقة دي مش معروفة. اعمل امتحان جديد.' } });

  const paper = await recordGet('papers', examId);
  if (!paper || !Array.isArray(paper.questions) || !paper.questions.length) {
    return send(res, 404, { error: { message: 'الورقة دي مش معروفة. اعمل امتحان جديد.' } });
  }
  if (String(paper.uid) !== String(uid)) return send(res, 403, { error: { message: 'الورقة دي مش بتاعة الحساب ده.' } });
  if (paper.at && Date.now() - Date.parse(paper.at) > PAPER_TTL_MS) {
    return send(res, 410, { error: { message: 'الورقة دي قديمة. اعمل امتحان جديد.' } });
  }

  const answers = body.answers && typeof body.answers === 'object' ? body.answers : {};
  const key = process.env.GEMINI_API_KEY || '';
  const essays = paper.questions
    .map(function (q, i) { return q.type === 'essay' ? { i: i, q: q, text: str((answers[i] || answers[String(i)] || {}).text, MAX_ANSWER_CHARS) } : null; })
    .filter(function (x) { return x && x.text; })
    /* Each essay is a model call, and the page asks for ten at most. A request
       that carries more than that is not a student sitting an exam, so the rest
       are simply left ungraded rather than spending the quota. */
    .slice(0, MAX_GRADED_ESSAYS);
  const essayGrades = {};
  if (essays.length) {
    // Grading an essay costs a model call, so it is paid work too: with the
    // paywall on, only a subscriber's essay is sent to the model. Anyone else
    // keeps their objective score and the essay counts as not graded.
    let allowed = true;
    if (paywallOn()) {
      const paid = await paidAccess(req);
      allowed = !!paid.ok;
    }
    if (allowed) {
      const got = await Promise.all(essays.map(function (e) { return gradeEssay(key, e.q, e.text); }));
      essays.forEach(function (e, k) { if (got[k] != null) essayGrades[e.i] = got[k]; });
    }
  }

  const got = computeResult(paper.questions, answers, essayGrades);
  const last = Object.assign({}, got, { at: new Date().toISOString() });

  const rec = await recordGet('exams', uid);
  if (!rec) {
    const made = await recordCreate('exams', uid, { uid: uid, last: last, best: last, count: 1, updatedAt: last.at });
    if (made === 'error') return send(res, 502, { error: { message: 'مش قادر أحفظ النتيجة دلوقتي.' } });
    return send(res, 200, { ok: true, result: last, best: last, count: 1 });
  }
  const count = (Number(rec.count) || 0) + 1;
  const best = (!rec.best || last.score10 > Number(rec.best.score10 || 0)) ? last : rec.best;
  const next = Object.assign({}, rec, { last: last, best: best, count: count, updatedAt: last.at });
  const ok = await recordSave('exams', uid, next);
  if (!ok) return send(res, 502, { error: { message: 'مش قادر أحفظ النتيجة دلوقتي.' } });
  return send(res, 200, { ok: true, result: last, best: best, count: count });
}

// Called by the daily cron with the secret Vercel sends. Without the secret it
// answers nothing, so it cannot be used to hammer the store from outside.
async function cleanup(req, res) {
  const secret = process.env.CRON_SECRET || '';
  const given = String((req.headers && req.headers.authorization) || '');
  if (!secret) return send(res, 503, { error: { message: 'التنظيف مش متظبط على السيرفر.' } });
  if (given !== 'Bearer ' + secret) return send(res, 401, { error: { message: 'مش مسموح.' } });
  const out = await sweepExpiredPapers(SWEEP_MAX);
  return send(res, 200, { ok: true, scanned: out.scanned, deleted: out.deleted });
}

function wantsCleanup(req) {
  const url = String((req && req.url) || '');
  return /[?&]cleanup=1(?:&|$)/.test(url) || /\/cleanup(?:[?/]|$)/.test(url);
}

async function main(req, res) {
  if (wantsCleanup(req)) return cleanup(req, res);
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

  const body = readBody(req);
  if (!body) return send(res, 400, { error: { message: 'طلب غير صالح.' } });
  if (body.action === 'start') return startPaper(req, res, id, body);
  if (body.examId) return finishPaper(req, res, id, body);

  // The old shape (a score the browser worked out) is not accepted any more: a
  // page that sends one is out of date, and taking it would defeat the point.
  return send(res, 400, { error: { message: 'حدّث الصفحة وجرّب تاني.' } });
}

module.exports = function handler(req, res) { return run(res, () => main(req, res)); };

/* Exposed so tools/verify-model.js can grade one real essay after a model or
   environment change: the grading path has its own call site, its own model read
   and its own error handling, so a summary alone does not prove it works. */
module.exports.gradeEssay = gradeEssay;
