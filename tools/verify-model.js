#!/usr/bin/env node
/* One check to run after any model, environment or proxy change.
 *
 * The app reaches the model through two different files with their own call
 * sites, their own model read and their own error handling: api/messages.js for
 * summaries, exams and mentors, and api/exam.js for essay grading. A change that
 * is exercised through one of them can leave the other silently broken, which is
 * exactly how a model switch once turned every essay into a zero without a word.
 *
 * This runs both, against the real provider with the real key, and prints what a
 * student would get. It does not touch the deployment and it does not need Vercel.
 *
 *   GEMINI_API_KEY=... node tools/verify-model.js
 *   GEMINI_API_KEY=... GEMINI_MODEL=gemini-3.5-flash-lite node tools/verify-model.js
 *
 * Exit code 0 means both paths answered properly. Anything else prints what broke.
 */
const path = require('path');

const KEY = process.env.GEMINI_API_KEY || '';
const MODEL = process.env.GEMINI_MODEL || '';

if (!KEY) {
  console.error('GEMINI_API_KEY is not set: this check talks to the real provider.');
  process.exit(2);
}

function fakeRes() {
  const res = {
    statusCode: 0,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(o) { this.body = o; return this; },
    send(o) { this.body = o; return this; },
    end(s) { if (s !== undefined) this.body = s; return this; },
    writeHead(c) { this.statusCode = c; return this; },
  };
  return res;
}

function bodyOf(res) {
  if (typeof res.body === 'string') return res.body;
  try { return JSON.stringify(res.body); } catch (_) { return String(res.body); }
}

function parseJSONish(text) {
  const t = String(text || '').replace(/^```(json)?/i, '').replace(/```$/, '').trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch (_) { return null; }
}

async function askSummaryOnce(handler, prompt) {
  const res = fakeRes();
  await handler({ method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.9' }, body: { prompt: prompt, max_tokens: 4000 }, socket: { remoteAddress: '127.0.0.9' } }, res);
  return res;
}

async function checkSummary() {
  const handler = require(path.join(__dirname, '..', 'api', 'messages.js'));
  const material = [
    '1.1 الخلية العصبية',
    'تتكون الخلية العصبية من جسم ونواة وتشعبات ومحور. التشعبات تستقبل الإشارة والمحور ينقلها.',
    '1.2 جهد الراحة وجهد الفعل',
    'جهد الراحة يقارب سبعين مِلي فولت سالبة. عند التنبيه تفتح قنوات الصوديوم فيدخل الصوديوم ويحدث زوال الاستقطاب ثم جهد الفعل.',
    '1.3 المشبك',
    'ينتقل السيال عبر المشبك بالناقلات الكيميائية إلى الخلية التالية.',
  ].join('\n');
  const prompt = 'أنت مدرس خبير. لخّص المادة الدراسية التالية بشكل مفصل مع أمثلة توضيحية، وبنفس لغة المادة (العربية تفضيلًا إن كانت مختلطة).'
    + ' أعد JSON فقط بدون أي نص آخر بالشكل: {"title":"","overview":"فقرة قصيرة","sections":[{"heading":"","points":["",""]}],"terms":[{"term":"","def":"","chapter":""}],"tips":["نصائح للمذاكرة"]}\n\nالمادة:\n' + material;
  /* the model occasionally wraps the reply in a fence or stops mid-JSON; the app
     asks once more in that case, so the check does the same, and only calls it a
     failure when the second answer is not JSON either */
  let payload = null, text = '', j = null, attempts = 0;
  while (attempts < 2 && !j) {
    attempts++;
    const res = await askSummaryOnce(handler, prompt);
    const body = bodyOf(res);
    if (res.statusCode !== 200) return { ok: false, detail: 'status ' + res.statusCode + ': ' + body.slice(0, 240) };
    payload = typeof res.body === 'string' ? parseJSONish(res.body) : res.body;
    text = payload && payload.content ? payload.content.map(function (x) { return x.text || ''; }).join('') : '';
    j = parseJSONish(text);
    if (!j && attempts < 2) console.log('      first reply was not JSON (' + text.length + ' chars, stop ' + (payload && payload.stop_reason) + '), asking once more');
  }
  if (!j) return { ok: false, detail: 'two replies were not JSON; last was ' + text.length + ' chars: ' + text.slice(0, 160) };
  const sections = Array.isArray(j.sections) ? j.sections : [];
  const terms = Array.isArray(j.terms) ? j.terms : [];
  const numbered = sections.filter(function (s) { return /^\s*\d+[\.\-]\s*/.test(String(s.heading || '')); }).length;
  return {
    ok: sections.length > 0 && terms.length > 0,
    model: payload && payload.model,
    detail: 'sections ' + sections.length + ' (' + numbered + ' keep their number), terms ' + terms.length,
    sample: sections.length ? String(sections[0].heading || '') : '',
  };
}

async function checkGrading() {
  const exam = require(path.join(__dirname, '..', 'api', 'exam.js'));
  if (typeof exam.gradeEssay !== 'function') return { ok: false, detail: 'gradeEssay is not exported from api/exam.js' };
  const question = { q: 'اشرح كيف ينتقل السيال العصبي.', model: 'ينتقل عبر المحور ثم يعبر المشبك بالناقلات الكيميائية إلى الخلية التالية.' };
  const answer = 'ينتقل السيال عبر المحور ثم يعبر المشبك بالناقلات الكيميائية إلى الخلية التالية.';
  const score = await exam.gradeEssay(KEY, question, answer);
  if (score === null || score === undefined) {
    return { ok: false, detail: 'grading returned nothing (null): the page would show this essay as a zero' };
  }
  return { ok: Number.isFinite(Number(score)), detail: 'score ' + score + ' / 10 for a correct answer' };
}

(async function () {
  const label = MODEL || '(whatever the code defaults to)';
  console.log('model under test:', label);
  let bad = 0;

  const summary = await checkSummary();
  console.log(summary.ok ? 'PASS  summary' : 'FAIL  summary', '|', summary.detail, summary.sample ? '| first heading: ' + summary.sample : '');
  if (summary.model) console.log('      the function reports model:', summary.model);
  if (!summary.ok) bad++;

  const grading = await checkGrading();
  console.log(grading.ok ? 'PASS  essay grading' : 'FAIL  essay grading', '|', grading.detail);
  if (!grading.ok) bad++;

  if (bad) {
    console.log('\n' + bad + ' path(s) failed. Do not call a model change done until both pass.');
    process.exit(1);
  }
  console.log('\nBoth paths answered. A model change that passes this is safe to keep.');
})();
