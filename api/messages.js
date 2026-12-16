// XTRA STUDY - model proxy.
// The browser never sees a key. It posts {prompt, max_tokens} here and this
// function talks to the model provider:
//   1. the visitor's own Anthropic key, if they set one (x-user-key header)
//   2. ANTHROPIC_API_KEY, if it is set on the project
//   3. GEMINI_API_KEY (Google Gemini free tier), the default otherwise
// Responses are normalised to the Anthropic message shape the page already
// understands: {content:[{type:'text',text}], stop_reason}.

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

const MAX_OUTPUT_TOKENS = 8000; // hard cap per request, whatever the client asks for
const MAX_PROMPT_CHARS = 200000;
const PER_MINUTE = 10;
const PER_DAY = 60;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Best-effort, per serverless instance: Vercel may run several instances, so
// these limits are approximate. They stop a casual abuser, not a botnet.
const buckets = new Map();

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

async function callAnthropic(apiKey, prompt, maxTokens) {
  let upstream;
  try {
    upstream = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
  } catch (e) {
    return { status: 502, body: { error: { message: 'مش قادر أوصل لخدمة الذكاء الاصطناعي. جرّب تاني.' } } };
  }
  const data = await upstream.json().catch(() => null);
  if (!upstream.ok) {
    const message = (data && data.error && data.error.message) || 'فشل الطلب (' + upstream.status + ')';
    return { status: upstream.status, body: { error: { message: message } } };
  }
  return { status: 200, body: data };
}

function geminiBody(prompt, maxTokens, withThinkingOff) {
  const generationConfig = { maxOutputTokens: maxTokens, temperature: 0.4 };
  if (withThinkingOff) generationConfig.thinkingConfig = { thinkingBudget: 0 };
  return JSON.stringify({
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: generationConfig,
  });
}

async function callGemini(apiKey, prompt, maxTokens) {
  const url = GEMINI_BASE + '/' + encodeURIComponent(GEMINI_MODEL) + ':generateContent';
  const headers = { 'content-type': 'application/json', 'x-goog-api-key': apiKey };

  const post = async (withThinkingOff) => {
    try {
      const r = await fetch(url, { method: 'POST', headers: headers, body: geminiBody(prompt, maxTokens, withThinkingOff) });
      const d = await r.json().catch(() => null);
      return { r: r, d: d };
    } catch (e) {
      return { r: null, d: null };
    }
  };

  // 2.5-class models think by default and that can eat the output budget; turn
  // it off when the model allows it, and retry plainly when it does not.
  let out = await post(true);
  if (out.r && out.r.status === 400) {
    const m = (out.d && out.d.error && out.d.error.message) || '';
    if (/thinking/i.test(m)) out = await post(false);
  }
  if (!out.r) {
    return { status: 502, body: { error: { message: 'مش قادر أوصل لخدمة الذكاء الاصطناعي. جرّب تاني.' } } };
  }

  const status = out.r.status;
  const data = out.d || {};

  if (status === 429) {
    return {
      status: 429,
      body: { error: { message: 'الخدمة مزدحمة دلوقتي (حد مجاني محدود). استنى نص دقيقة وجرّب تاني.' } },
    };
  }
  if (status === 401 || status === 403) {
    return { status: 500, body: { error: { message: 'مفتاح الخدمة مش مقبول على السيرفر.' } } };
  }
  if (status === 400 && /API[_ ]key not valid|API_KEY_INVALID/i.test((data.error && data.error.message) || '')) {
    return { status: 500, body: { error: { message: 'مفتاح الخدمة مش مقبول على السيرفر.' } } };
  }
  if (status >= 400) {
    const m = (data.error && data.error.message) || 'فشل الطلب (' + status + ')';
    return { status: status, body: { error: { message: m } } };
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
    };
  }
  const text = (cand.content && cand.content.parts ? cand.content.parts : [])
    .map((p) => p.text || '')
    .join('');
  const finish = cand.finishReason;
  const stopReason = finish === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn';
  return { status: 200, body: normalise(text, stopReason, 'gemini', GEMINI_MODEL) };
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

  const headerKey = typeof req.headers['x-user-key'] === 'string' ? req.headers['x-user-key'].trim() : '';
  const anthropicKey = headerKey || process.env.ANTHROPIC_API_KEY || '';
  const geminiKey = process.env.GEMINI_API_KEY || '';

  let out;
  if (anthropicKey) {
    out = await callAnthropic(anthropicKey, prompt, maxTokens);
  } else if (geminiKey) {
    out = await callGemini(geminiKey, prompt, maxTokens);
  } else {
    return send(res, 500, { error: { message: 'مفتاح الخدمة مش متظبط على السيرفر.' } });
  }
  return send(res, out.status, out.body);
};
