// XTRA STUDY - model proxy.
// The browser never sees a key. It posts {prompt, max_tokens} here and this
// function talks to the model provider:
//   1. the visitor's own Anthropic key, if they set one (x-user-key header)
//   2. ANTHROPIC_API_KEY, if it is set on the project
//   3. GEMINI_API_KEY (Google Gemini free tier), the default otherwise
// Responses are normalised to the Anthropic message shape the page already
// understands: {content:[{type:'text',text}], stop_reason}.

const auth = require('../lib/auth-core');
const { getEntitlement } = require('../lib/pi-core');

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite';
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

// The page hides the exam and the mentors behind a subscription, but a page can
// be edited. When the paywall is on, this is where it actually holds: no model
// call happens without a signed-in session that has live time on it. With the
// paywall off there is no store read at all.
const PAYWALL = process.env.PAYWALL_ENABLED === 'true';

async function paidAccess(req) {
  if (!PAYWALL) return { ok: true };
  if (!auth.ready()) return { ok: false, status: 503, message: 'الاشتراك مش متظبط على السيرفر لسه.' };
  let sess = null;
  try {
    sess = await auth.currentSession(req);
  } catch (e) {
    return { ok: false, status: 503, message: 'مشكلة مؤقتة عندنا. جرّب تاني بعد شوية.' };
  }
  if (!sess) return { ok: false, status: 403, message: 'محتاج تسجيل دخول واشتراك نشط عشان تستخدم المذاكرة.' };
  try {
    const uid = sess.entUid || auth.accountUid(sess.uid);
    const ent = await getEntitlement(uid);
    if (ent && ent.active) return { ok: true };
    if (ent && ent.configured === false) return { ok: false, status: 503, message: 'مخزن الاشتراكات مش متظبط.' };
    return { ok: false, status: 403, message: 'محتاج اشتراك نشط عشان تستخدم المذاكرة.' };
  } catch (e) {
    return { ok: false, status: 503, message: 'مشكلة مؤقتة عندنا. جرّب تاني بعد شوية.' };
  }
}

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim();
  if (Array.isArray(fwd) && fwd.length) return String(fwd[0]).split(',')[0].trim();
  const real = req.headers['x-real-ip'];
  if (typeof real === 'string' && real.length) return real;
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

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

async function callAnthropic(apiKey, prompt, maxTokens) {
  const out = await postJson(
    ANTHROPIC_URL,
    { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    { model: ANTHROPIC_MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }
  );
  if (out.status === 0) {
    return { status: 504, body: { error: { message: 'الخدمة بطيئة دلوقتي. جرّب تاني بعد شوية.' } }, retryable: false };
  }
  if (out.status >= 400) {
    const message = (out.data && out.data.error && out.data.error.message) || 'فشل الطلب (' + out.status + ')';
    return { status: out.status, body: { error: { message: message } }, retryable: out.status >= 500 };
  }
  return { status: 200, body: out.data, retryable: false };
}

async function callGemini(apiKey, model, prompt, maxTokens) {
  const url = GEMINI_BASE + '/' + encodeURIComponent(model) + ':generateContent';
  const headers = { 'content-type': 'application/json', 'x-goog-api-key': apiKey };
  const body = (thinkingOff) => {
    const generationConfig = { maxOutputTokens: maxTokens, temperature: 0.4 };
    if (thinkingOff) generationConfig.thinkingConfig = { thinkingBudget: 0 };
    return { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: generationConfig };
  };

  // 2.5/3.x models think by default and that can eat the output budget; turn it
  // off when the model allows it, and retry plainly when it does not.
  let out = await postJson(url, headers, body(true));
  if (out.status === 400) {
    const m = (out.data && out.data.error && out.data.error.message) || '';
    if (/thinking/i.test(m)) out = await postJson(url, headers, body(false));
  }
  // one bounded retry on a transport failure or a 5xx; nothing else will improve
  if (out.status === 0 || out.status >= 500) out = await postJson(url, headers, body(false));

  if (out.status === 0) {
    return { status: 504, body: { error: { message: 'الخدمة بطيئة دلوقتي. جرّب تاني بعد شوية.' } }, retryable: true };
  }
  const data = out.data || {};

  if (out.status === 429) {
    return {
      status: 429,
      body: { error: { message: 'الخدمة مزدحمة دلوقتي (حد مجاني محدود). استنى نص دقيقة وجرّب تاني.' } },
      retryable: false,
    };
  }
  if (out.status === 401 || out.status === 403) {
    return { status: 500, body: { error: { message: 'مفتاح الخدمة مش مقبول على السيرفر.' } }, retryable: false };
  }
  if (out.status === 400 && /API[_ ]key not valid|API_KEY_INVALID/i.test((data.error && data.error.message) || '')) {
    return { status: 500, body: { error: { message: 'مفتاح الخدمة مش مقبول على السيرفر.' } }, retryable: false };
  }
  if (out.status >= 500) {
    return {
      status: 503,
      body: { error: { message: 'الخدمة مشغولة دلوقتي. جرّب تاني بعد شوية.' } },
      retryable: true,
    };
  }
  if (out.status >= 400) {
    const m = (data.error && data.error.message) || 'فشل الطلب (' + out.status + ')';
    return { status: out.status, body: { error: { message: m } }, retryable: false };
  }

  const cand = data.candidates && data.candidates[0];
  if (!cand) {
    const blocked = data.promptFeedback && data.promptFeedback.blockReason;
    return {
      status: 400,
      body: {
        error: {
          message: blocked
            ? 'المحتوى اترفض من الموديل. جرّب نص تاني أو قسّمه.'
            : 'مفيش رد من الموديل. جرّب تاني.',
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
    if (thinkingOff) generationConfig.thinkingConfig = { thinkingBudget: 0 };
    return {
      contents: [
        { role: 'user', parts: [{ inlineData: { mimeType: mime, data: data } }, { text: TRANSCRIBE_PROMPT }] },
      ],
      generationConfig: generationConfig,
    };
  };
  let out = await postJson(url, headers, body(true));
  if (out.status === 400) {
    const m = (out.data && out.data.error && out.data.error.message) || '';
    if (/thinking/i.test(m)) out = await postJson(url, headers, body(false));
  }
  // one bounded retry on a transport failure or a 5xx
  if (out.status === 0 || out.status >= 500) out = await postJson(url, headers, body(false));
  if (out.status === 0) {
    return { status: 504, body: { error: { message: 'التفريغ خد وقت أطول من المسموح. جرّب تسجيل أقصر.' } } };
  }
  const d = out.data || {};
  if (out.status === 429) {
    return {
      status: 429,
      body: { error: { message: 'الخدمة مزدحمة دلوقتي (حد مجاني محدود). استنى نص دقيقة وجرّب تاني.' } },
    };
  }
  if (out.status === 401 || out.status === 403) {
    return { status: 500, body: { error: { message: 'مفتاح الخدمة مش مقبول على السيرفر.' } } };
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
      { error: { message: 'الطلبات كتير من نفس الجهاز. استنى شوية وجرّب تاني.' } },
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

  const headerKey = typeof req.headers['x-user-key'] === 'string' ? req.headers['x-user-key'].trim() : '';
  const anthropicKey = headerKey || process.env.ANTHROPIC_API_KEY || '';
  const geminiKey = process.env.GEMINI_API_KEY || '';

  // voice: a recorded clip comes in as base64 and only needs the transcript back
  if (body.transcribe) {
    const audio = body.audio && typeof body.audio === 'object' ? body.audio : {};
    const rawMime = typeof audio.mime === 'string' ? audio.mime.trim().toLowerCase() : '';
    const mime = rawMime.split(';')[0].trim(); /* audio/webm;codecs=opus -> audio/webm */
    const data = typeof audio.data === 'string' ? audio.data.replace(/\s+/g, '') : '';
    if (!/^audio\/[a-z0-9.+-]+$/.test(mime)) {
      return send(res, 400, { error: { message: 'التسجيل مش بصيغة صوت معروفة.' } });
    }
    if (!data) {
      return send(res, 400, { error: { message: 'مفيش صوت في الطلب.' } });
    }
    if (data.length > MAX_AUDIO_B64 || !/^[A-Za-z0-9+/=]+$/.test(data)) {
      return send(res, 413, { error: { message: 'التسجيل طويل أوي. سجّل أقل من دقيقة وجرّب تاني.' } });
    }
    if (!geminiKey) {
      return send(res, 500, { error: { message: 'التفريغ محتاج مفتاح Gemini على السيرفر.' } });
    }
    const outVoice = await transcribeAudio(geminiKey, mime, data);
    return send(res, outVoice.status, outVoice.body);
  }

  const prompt = typeof body.prompt === 'string' ? body.prompt : '';
  if (!prompt.trim()) {
    return send(res, 400, { error: { message: 'مفيش محتوى في الطلب.' } });
  }
  if (prompt.length > MAX_PROMPT_CHARS) {
    return send(res, 413, { error: { message: 'المحتوى أطول من الحد المسموح. قسّمه وجرّب تاني.' } });
  }

  const asked = Number(body.max_tokens);
  const maxTokens = Number.isFinite(asked)
    ? Math.min(Math.max(Math.floor(asked), 256), MAX_OUTPUT_TOKENS)
    : MAX_OUTPUT_TOKENS;

  let out;
  if (anthropicKey) {
    out = await callAnthropic(anthropicKey, prompt, maxTokens);
  } else if (geminiKey) {
    out = await callGemini(geminiKey, GEMINI_MODEL, prompt, maxTokens);
    if (out.retryable && GEMINI_FALLBACK_MODEL && GEMINI_FALLBACK_MODEL !== GEMINI_MODEL) {
      out = await callGemini(geminiKey, GEMINI_FALLBACK_MODEL, prompt, maxTokens);
    }
  } else {
    return send(res, 500, { error: { message: 'مفتاح الخدمة مش متظبط على السيرفر.' } });
  }
  return send(res, out.status, out.body);
};
