// XTRA STUDY - model proxy.
// The browser never sees a key. It posts {prompt, max_tokens} here and this
// function talks to the model provider:
//   1. the visitor's own Anthropic key, if they set one (x-user-key header)
//   2. ANTHROPIC_API_KEY, if it is set on the project
//   3. GEMINI_API_KEY (Google Gemini free tier), the default otherwise. When its
//      daily allowance on the first model is spent, the same request is quietly
//      asked again on a second model, so a shared free quota shows up as a
//      slower answer rather than a dead end.
// Responses are normalised to the Anthropic message shape the page already
// understands: {content:[{type:'text',text}], stop_reason}.

const { paidAccess } = require('../lib/paid');
const stats = require('../lib/stats');
const people = require('../lib/people');
const auth = require('../lib/auth-core');
const { clientIp } = require('../lib/pi-core');
const model = require('../lib/model');

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
/* a per-minute wall clears by itself, so it is worth one short wait before the
   fallback model spends its own allowance on the same request */

const MAX_OUTPUT_TOKENS = 8000; // hard cap per request, whatever the client asks for
const MAX_PROMPT_CHARS = 200000;
/* a 1600px JPEG at a sensible quality lands near 200–400KB; 4MB of base64 is
   roomy for one page and still far inside the function's body limit */
const MAX_IMAGE_B64 = 4 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 45000; // Vercel kills the function at 60s
/* A real session is a long material in six chunks, its exam in six more, a few
   mentor answers and the essay grades: size the ceiling for that, not for one
   request. Still per instance and per IP, so it is a speed bump, not a wall. */
const PER_MINUTE = 20;
const PER_DAY = 300;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Best-effort, per serverless instance: Vercel may run several instances, so
// these limits are approximate. They stop a casual abuser, not a botnet.
const buckets = new Map();

function rateLimit(ip) {
  const now = Date.now();
  let b = buckets.get(ip);
  if (!b || now - b.dayStart > DAY_MS) {
    b = { minuteStart: now, minuteCount: 0, dayStart: now, dayCount: 0 };
    buckets.set(ip, b);
  }
  if (now - b.minuteStart > MINUTE_MS) {
    b.minuteStart = now;
    b.minuteCount = 0;
  }
  if (b.minuteCount >= PER_MINUTE) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((b.minuteStart + MINUTE_MS - now) / 1000)) };
  }
  if (b.dayCount >= PER_DAY) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((b.dayStart + DAY_MS - now) / 1000)) };
  }
  b.minuteCount += 1;
  b.dayCount += 1;
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) {
      if (now - v.dayStart > DAY_MS) buckets.delete(k);
    }
  }
  return { ok: true };
}

function send(res, status, obj, headers) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  if (headers) for (const k of Object.keys(headers)) res.setHeader(k, headers[k]);
  res.end(JSON.stringify(obj));
}

function normalise(text, stopReason, provider, model) {
  return {
    content: [{ type: 'text', text: text || '' }],
    stop_reason: stopReason,
    provider: provider,
    model: model,
  };
}

async function postJson(url, headers, bodyObj) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(bodyObj),
      signal: controller.signal,
    });
    const d = await r.json().catch(() => null);
    return { status: r.status, data: d, timedOut: false };
  } catch (e) {
    return { status: 0, data: null, timedOut: true };
  } finally {
    clearTimeout(timer);
  }
}

async function callAnthropic(apiKey, prompt, maxTokens, userKey) {
  const out = await postJson(
    ANTHROPIC_URL,
    { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    { model: ANTHROPIC_MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }
  );
  if (out.status === 0) {
    return { status: 504, body: { error: { message: 'الخدمة بطيئة الآن. أعد المحاولة بعد قليل.' } }, retryable: false };
  }
  if (out.status === 401 || out.status === 403) {
    /* a visitor's own key that does not work is their problem to fix, and the
       message says so; the app's key failing is ours */
    return { status: 401, body: { error: { message: userKey
      ? 'مفتاح Anthropic الذي وضعته غير مقبول. راجعه في «إعدادات متقدمة» أو احذفه.'
      : 'مفتاح الخدمة غير مقبول على الخادم.' } }, retryable: false };
  }
  if (out.status === 429 || out.status === 529) {
    return { status: 429, body: { error: { message: 'الخدمة مزدحمة الآن. انتظر نصف دقيقة وأعد المحاولة.' } }, retryable: false };
  }
  if (out.status >= 500) {
    return { status: 503, body: { error: { message: 'الخدمة مشغولة الآن. أعد المحاولة بعد قليل.' } }, retryable: false };
  }
  if (out.status >= 400) {
    /* the provider's own words never reach the page: the student gets a sentence
       we wrote, and the raw text rides along under "التفاصيل" for whoever needs it */
    const raw = (out.data && out.data.error && out.data.error.message) || ('HTTP ' + out.status);
    return { status: 422, body: { error: { message: 'رفضت الخدمة هذا الطلب. مادتك كما هي — أعد المحاولة، وإن تكرر فجرّب مادة أقل.', detail: raw } }, retryable: false };
  }
  /* Anthropic's own reply is {content:[{type:'text',text}],stop_reason}: keep only
     what the page reads, so nothing else from the provider is passed along */
  const d = out.data || {};
  const text = (Array.isArray(d.content) ? d.content : []).map((x) => (x && x.type === 'text' ? x.text || '' : '')).join('');
  return { status: 200, body: normalise(text, d.stop_reason === 'max_tokens' ? 'max_tokens' : 'end_turn', 'anthropic', ANTHROPIC_MODEL), retryable: false };
}

const SOLVE_USER_DAY = 15;
const SOLVE_GUEST_DAY = 5;

async function solveGate(req, body) {
  let id = '';
  try {
    const who = String((body && body.who) || '');
    if (who) {
      const uid = await auth.whoValid(who);
      if (uid) id = 'u:' + String(uid).slice(0, 64);
    }
  } catch (e) { /* an unreadable token is simply not an identity */ }
  if (!id) {
    const dev = String((body && body.dev) || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
    id = dev ? 'd:' + dev : 'ip:' + (function () { try { return clientIp(req); } catch (e) { return 'unknown'; } })();
  }
  const limit = id.slice(0, 2) === 'u:' ? SOLVE_USER_DAY : SOLVE_GUEST_DAY;
  const day = new Date().toISOString().slice(0, 10);
  const key = 'xtra:solve:' + day + ':' + id;
  try {
    const { redisCommand } = require('../lib/pi-core');
    const inc = await redisCommand(['INCR', key]);
    const n = inc && inc.data ? Number(inc.data.result) || 0 : 0;
    if (n === 1) await redisCommand(['EXPIRE', key, String(60 * 60 * 30)]);
    if (n > limit) {
      return {
        ok: false,
        message: 'وصلت لحد الحلول النهاردة (' + limit + ' حل في اليوم). الحد بيتجدّد بكرة، ولو محتاج أكتر سجّل دخول بحسابك.',
      };
    }
  } catch (e) { /* a store hiccup must not stop a student in the middle of a problem */ }
  return { ok: true };
}

module.exports = async function handler(req, res) {
  /* /api/tts is rewritten to this function (see vercel.json): reading aloud is
     audio, not a model call, so it leaves here at once */
  /* /api/card and /s/<id> are rewritten here too: the card link is a small
     public page plus its image, and the plan has no room for another function */
  if (req.query && req.query.__card) {
    return require('../lib/card')(req, res);
  }
  if (req.query && req.query.__tts === '1') {
    return require('../lib/tts')(req, res);
  }
  if (req.method !== 'POST') {
    return send(res, 405, { error: { message: 'Method not allowed' } }, { Allow: 'POST' });
  }

  const ip = clientIp(req);
  const verdict = rateLimit(ip);
  if (!verdict.ok) {
    return send(
      res,
      429,
      { error: { message: 'الطلبات كتير من نفس الجهاز. انتظر قليلًا وأعد المحاولة.' } },
      { 'retry-after': String(verdict.retryAfter) }
    );
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch (e) {
      return send(res, 400, { error: { message: 'طلب غير صالح.' } });
    }
  }
  if (!body || typeof body !== 'object') {
    return send(res, 400, { error: { message: 'طلب غير صالح.' } });
  }

  /* A counter, not a request. The page reports that something happened and gets
     an empty answer back; the body is one word from a fixed list, so no material,
     no name and no device can travel with it. Unknown words are ignored. */
  if (typeof body.event === 'string') {
    /* its own request, and nobody is waiting on the answer, so it may take the
       time a whole-document store needs (the GitHub store runs about a second a
       write); a student's own request never waits this long for a count */
    const took = await stats.bump(body.event, stats.BEACON_BUDGET_MS);
    /* which account did it, for the owner's list of who came in and what they
       used. Read from the signed-in cookie, never from the page's own claim. */
    try {
      if (people.ready()) {
        const sess = await auth.currentSession(req);
        let uid = sess ? String(sess.entUid || sess.uid || '') : '';
        /* inside PiNet's frame the session cookie does not travel, so the page
           carries a signed token naming the account instead */
        if (!uid && body.who) uid = await auth.whoValid(body.who);
        if (uid) await people.act(uid, body.event);
      }
    } catch (e) { /* a list is never worth a failed request */ }
    return send(res, 200, { ok: true, counted: !!took });
  }

  /* الملخص مجاني دايمًا. البوابة بتقفل الامتحان والمرشدين بس: الصفحة بتبعت نوع
     الطلب مع كل نداء، وأي طلب تاني (ملخص، تحويل، كروت) بيعدي زي ما هو. */
  const KIND = String(body.kind || '').toLowerCase();
  if (KIND === 'exam' || KIND === 'mentor') {
    const paid = await paidAccess(req, body);
    if (!paid.ok) return send(res, paid.status, { error: { message: paid.message } });
  }

  let headerKey = typeof req.headers['x-user-key'] === 'string' ? req.headers['x-user-key'].trim() : '';
  if (headerKey && (headerKey.length > 300 || !/^[\x21-\x7e]+$/.test(headerKey))) {
    return send(res, 400, { error: { message: 'صيغة مفتاح Anthropic غير صحيحة. راجعه في «إعدادات متقدمة».' } });
  }
  const anthropicKey = headerKey || process.env.ANTHROPIC_API_KEY || '';
  /* whichever provider the project is configured with: its key is what decides
     whether the app can answer at all */
  const providerKey = model.config().key;
  const geminiKey = process.env.GEMINI_API_KEY || '';

  // voice: a recorded clip comes in as base64 and only needs the transcript back
  if (body.transcribe) {
    const audio = body.audio && typeof body.audio === 'object' ? body.audio : {};
    const rawMime = typeof audio.mime === 'string' ? audio.mime.trim().toLowerCase() : '';
    const mime = rawMime.split(';')[0].trim(); /* audio/webm;codecs=opus -> audio/webm */
    const data = typeof audio.data === 'string' ? audio.data.replace(/\s+/g, '') : '';
    if (!/^audio\/[a-z0-9.+-]+$/.test(mime)) {
      return send(res, 400, { error: { message: 'التسجيل ليس بصيغة صوت معروفة.' } });
    }
    if (!data) {
      return send(res, 400, { error: { message: 'لا صوت في الطلب.' } });
    }
    if (data.length > MAX_AUDIO_B64 || !/^[A-Za-z0-9+/=]+$/.test(data)) {
      return send(res, 413, { error: { message: 'التسجيل طويل جدًا. سجّل أقل من دقيقة وأعد المحاولة.' } });
    }
    if (!geminiKey) {
      return send(res, 500, { error: { message: 'التفريغ محتاج مفتاح Gemini على السيرفر.' } });
    }
    const outVoice = await model.transcribe(mime, data);
    return send(res, outVoice.status, outVoice.body);
  }

  /* A photo of a page: the student's own picture, compressed on his device and
     sent only so the model can read it. It is not written anywhere on our side —
     it lives in this request and nothing else. */
  let image = null;
  if (body.image && typeof body.image === 'object') {
    const mime = String(body.image.mime || '').toLowerCase().split(';')[0].trim();
    const data = typeof body.image.data === 'string' ? body.image.data.replace(/\s+/g, '') : '';
    if (['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].indexOf(mime) < 0) {
      return send(res, 400, { error: { message: 'صيغة الصورة غير مدعومة. جرّب JPG أو PNG.' } });
    }
    if (!data) return send(res, 400, { error: { message: 'الصورة وصلت فاضية. جرّب صورة تانية.' } });
    if (data.length > MAX_IMAGE_B64 || !/^[A-Za-z0-9+/=]+$/.test(data)) {
      return send(res, 413, { error: { message: 'الصورة كبيرة على الإرسال. جرّب صورة أصغر أو أقل دقة.' } });
    }
    image = { mime: mime === 'image/jpg' ? 'image/jpeg' : mime, data: data };
  }

  const prompt = typeof body.prompt === 'string' ? body.prompt : '';
  if (!prompt.trim()) {
    return send(res, 400, { error: { message: 'لا محتوى في الطلب.' } });
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    return send(res, 413, { error: { message: 'المحتوى أطول من الحد المسموح. قسّمه وأعد المحاولة.' } });
  }

  /* A daily cap on solutions, per student. The solve mode sends a whole photo of
     a paper, so it is the most expensive call the app makes; one person must not
     be able to spend the shared free quota. A signed-in Pioneer gets more than a
     guest, and the refusal is a plain sentence, never a silent failure. */
  if (String(body.kind || '') === 'solve') {
    const gate = await solveGate(req, body);
    if (!gate.ok) return send(res, 429, { error: { message: gate.message } });
  }

  const asked = Number(body.max_tokens);
  const maxTokens = Number.isFinite(asked)
    ? Math.min(Math.max(Math.floor(asked), 256), MAX_OUTPUT_TOKENS)
    : MAX_OUTPUT_TOKENS;

  let out;
  if (anthropicKey) {
    out = await callAnthropic(anthropicKey, prompt, maxTokens, !!headerKey);
  } else if (providerKey) {
    /* x-xtra-test-quota: 1 makes the first model answer like a spent free day, so
       the fallback can be checked on the deployed app itself. It changes nothing
       else: the request still goes to the second model for real. */
    const forceQuota = req.headers['x-xtra-test-quota'] === '1';
    out = await model.ask(prompt, maxTokens, { forceQuota: forceQuota, image: image });
  } else {
    return send(res, 500, { error: { message: 'مفتاح الخدمة غير مُهيَّأ على الخادم.' } });
  }
  return send(res, out.status, out.body);
};
