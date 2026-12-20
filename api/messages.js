// XTRA STUDY - model proxy.
// The browser never sees a key. It posts {prompt, max_tokens} here and this
// function talks to the model provider:
//   1. the visitor's own Anthropic key, if they set one (x-user-key header)
//   2. ANTHROPIC_API_KEY, if it is set on the project
//   3. GEMINI_API_KEY (Google Gemini free tier), the default otherwise
// Responses are normalised to the Anthropic message shape the page already
// understands: {content:[{type:'text',text}], stop_reason}.

const { paidAccess } = require('../lib/paid');
const { clientIp } = require('../lib/pi-core');

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const GEMINI_FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || '';

const MAX_OUTPUT_TOKENS = 8000; // hard cap per request, whatever the client asks for
const MAX_PROMPT_CHARS = 200000;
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

async function callGemini(apiKey, model, prompt, maxTokens) {
  const url = GEMINI_BASE + '/' + encodeURIComponent(model) + ':generateContent';
  const headers = { 'content-type': 'application/json', 'x-goog-api-key': apiKey };
  const body = (thinkingOff) => {
    const generationConfig = { maxOutputTokens: maxTokens, temperature: 0.4 };
    /* 128, not 0: the 3.5 models reject a zero budget with INVALID_ARGUMENT,
       while 128 still leaves the output budget to the answer itself */
    if (thinkingOff) generationConfig.thinkingConfig = { thinkingBudget: 128 };
    return { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: generationConfig };
  };

  // 2.5/3.x models think by default and that can eat the output budget; turn it
  // off when the model allows it, and retry plainly when it does not.
  let thinkingOff = true;
  let out = await postJson(url, headers, body(thinkingOff));
  if (out.status === 400) {
    const m = (out.data && out.data.error && out.data.error.message) || '';
    /* a model that will not take the thinking switch at all answers 400 with a
       generic "invalid argument", so the retry cannot depend on the word thinking */
    const authIssue = /API[_ ]key|API_KEY_INVALID|permission|unauthor/i.test(m);
    if (!authIssue) { thinkingOff = false; out = await postJson(url, headers, body(thinkingOff)); }
  }
  // one bounded retry on a transport failure or a 5xx, with the same body that
  // was accepted a moment ago: a retry that turns thinking back on can spend the
  // whole output budget on reasoning and come back with nothing
  if (out.status === 0 || out.status >= 500) out = await postJson(url, headers, body(thinkingOff));

  if (out.status === 0) {
    return { status: 504, body: { error: { message: 'الخدمة بطيئة الآن. أعد المحاولة بعد قليل.' } }, retryable: true };
  }
  const data = out.data || {};

  if (out.status === 429) {
    return {
      status: 429,
      body: { error: { message: 'الخدمة مزدحمة الآن (حد مجاني محدود). انتظر نصف دقيقة وأعد المحاولة.' } },
      retryable: false,
    };
  }
  if (out.status === 401 || out.status === 403) {
    return { status: 500, body: { error: { message: 'مفتاح الخدمة غير مقبول على الخادم.' } }, retryable: false };
  }
  if (out.status === 400 && /API[_ ]key not valid|API_KEY_INVALID/i.test((data.error && data.error.message) || '')) {
    return { status: 500, body: { error: { message: 'مفتاح الخدمة غير مقبول على الخادم.' } }, retryable: false };
  }
  if (out.status >= 500) {
    return {
      status: 503,
      body: { error: { message: 'الخدمة مشغولة الآن. أعد المحاولة بعد قليل.' } },
      retryable: true,
    };
  }
  if (out.status >= 400) {
    const raw = (data.error && data.error.message) || ('HTTP ' + out.status);
    return { status: 422, body: { error: { message: 'رفضت الخدمة هذا الطلب. مادتك كما هي — أعد المحاولة، وإن تكرر فجرّب مادة أقل.', detail: raw } }, retryable: false };
  }

  const cand = data.candidates && data.candidates[0];
  if (!cand) {
    const blocked = data.promptFeedback && data.promptFeedback.blockReason;
    return {
      status: 400,
      body: {
        error: {
          message: blocked
            ? 'رفض النموذج المحتوى. جرّب نصًا آخر أو قسّمه.'
            : 'لا رد من النموذج. أعد المحاولة.',
        },
      },
      retryable: false,
    };
  }
  const text = (cand.content && cand.content.parts ? cand.content.parts : [])
    .map((p) => p.text || '')
    .join('');
  const stopReason = cand.finishReason === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn';
  return { status: 200, body: normalise(text, stopReason, 'gemini', model), retryable: false };
}

// ---------- voice: transcription ----------
// The mic in the mentor chat records a short clip and posts it here as base64.
// Gemini reads the audio directly, so this rides the endpoint that already
// exists: no new serverless function, no second provider.
const MAX_AUDIO_B64 = 2600000; // about 1.9 MB of audio, roughly a minute of speech
const TRANSCRIBE_PROMPT =
  'فرّغ الكلام اللي في التسجيل ده نصًا زي ما اتقال، بنفس لغته، من غير ترجمة ومن غير أي تعليق أو شرح أو ترقيم زايد. ' +
  'لو فيه جزء مش مفهوم سيب مكانه. لو مفيش كلام مفهوم خالص، رجّع رد فاضي.';

async function transcribeAudio(apiKey, mime, data) {
  const url = GEMINI_BASE + '/' + encodeURIComponent(GEMINI_MODEL) + ':generateContent';
  const headers = { 'content-type': 'application/json', 'x-goog-api-key': apiKey };
  const body = (thinkingOff) => {
    const generationConfig = { maxOutputTokens: 1500, temperature: 0 };
    /* 128, not 0: the 3.5 models reject a zero budget with INVALID_ARGUMENT,
       while 128 still leaves the output budget to the answer itself */
    if (thinkingOff) generationConfig.thinkingConfig = { thinkingBudget: 128 };
    return {
      contents: [
        { role: 'user', parts: [{ inlineData: { mimeType: mime, data: data } }, { text: TRANSCRIBE_PROMPT }] },
      ],
      generationConfig: generationConfig,
    };
  };
  let thinkingOff = true;
  let out = await postJson(url, headers, body(thinkingOff));
  if (out.status === 400) {
    const m = (out.data && out.data.error && out.data.error.message) || '';
    /* a model that will not take the thinking switch at all answers 400 with a
       generic "invalid argument", so the retry cannot depend on the word thinking */
    const authIssue = /API[_ ]key|API_KEY_INVALID|permission|unauthor/i.test(m);
    if (!authIssue) { thinkingOff = false; out = await postJson(url, headers, body(thinkingOff)); }
  }
  // one bounded retry on a transport failure or a 5xx, same body as the first try
  if (out.status === 0 || out.status >= 500) out = await postJson(url, headers, body(thinkingOff));
  if (out.status === 0) {
    return { status: 504, body: { error: { message: 'استغرق التفريغ وقتًا أطول من المسموح. جرّب تسجيلًا أقصر.' } } };
  }
  const d = out.data || {};
  if (out.status === 429) {
    return {
      status: 429,
      body: { error: { message: 'الخدمة مزدحمة الآن (حد مجاني محدود). انتظر نصف دقيقة وأعد المحاولة.' } },
    };
  }
  if (out.status === 401 || out.status === 403) {
    return { status: 500, body: { error: { message: 'مفتاح الخدمة غير مقبول على الخادم.' } } };
  }
  if (out.status >= 400 && out.status < 500) {
    /* Gemini could not use the clip at all (silence, or a recording with no
       audio frames): that is "nothing heard", not a server failure. */
    return { status: 200, body: { text: '' } };
  }
  if (out.status >= 500) {
    return {
      status: 502,
      body: { error: { message: 'تعذّر تفريغ التسجيل. جرّب تسجيل أقصر أو اكتب سؤالك.' } },
    };
  }
  const cand = d.candidates && d.candidates[0];
  if (!cand) return { status: 200, body: { text: '' } };
  const text = (cand.content && cand.content.parts ? cand.content.parts : [])
    .map((p) => p.text || '')
    .join('')
    .trim();
  return { status: 200, body: { text: text } };
}

module.exports = async function handler(req, res) {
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

  const paid = await paidAccess(req);
  if (!paid.ok) return send(res, paid.status, { error: { message: paid.message } });

  let headerKey = typeof req.headers['x-user-key'] === 'string' ? req.headers['x-user-key'].trim() : '';
  if (headerKey && (headerKey.length > 300 || !/^[\x21-\x7e]+$/.test(headerKey))) {
    return send(res, 400, { error: { message: 'صيغة مفتاح Anthropic غير صحيحة. راجعه في «إعدادات متقدمة».' } });
  }
  const anthropicKey = headerKey || process.env.ANTHROPIC_API_KEY || '';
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
    const outVoice = await transcribeAudio(geminiKey, mime, data);
    return send(res, outVoice.status, outVoice.body);
  }

  const prompt = typeof body.prompt === 'string' ? body.prompt : '';
  if (!prompt.trim()) {
    return send(res, 400, { error: { message: 'لا محتوى في الطلب.' } });
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    return send(res, 413, { error: { message: 'المحتوى أطول من الحد المسموح. قسّمه وأعد المحاولة.' } });
  }

  const asked = Number(body.max_tokens);
  const maxTokens = Number.isFinite(asked)
    ? Math.min(Math.max(Math.floor(asked), 256), MAX_OUTPUT_TOKENS)
    : MAX_OUTPUT_TOKENS;

  let out;
  if (anthropicKey) {
    out = await callAnthropic(anthropicKey, prompt, maxTokens, !!headerKey);
  } else if (geminiKey) {
    out = await callGemini(geminiKey, GEMINI_MODEL, prompt, maxTokens);
    if (out.retryable && GEMINI_FALLBACK_MODEL && GEMINI_FALLBACK_MODEL !== GEMINI_MODEL) {
      out = await callGemini(geminiKey, GEMINI_FALLBACK_MODEL, prompt, maxTokens);
    }
  } else {
    return send(res, 500, { error: { message: 'مفتاح الخدمة غير مُهيَّأ على الخادم.' } });
  }
  return send(res, out.status, out.body);
};
