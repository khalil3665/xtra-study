// XTRA STUDY - Anthropic proxy.
// The API key lives in the Vercel environment (ANTHROPIC_API_KEY) and never
// reaches the browser. A visitor's own key, if they set one, is used instead.

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const DEFAULT_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';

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
  const apiKey = headerKey || process.env.ANTHROPIC_API_KEY || '';
  if (!apiKey) {
    return send(res, 500, { error: { message: 'مفتاح الخدمة مش متظبط على السيرفر.' } });
  }

  const payload = {
    model: DEFAULT_MODEL,
    max_tokens: maxTokens,
    messages: [{ role: 'user', content: prompt }],
  };

  let upstream;
  try {
    upstream = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    return send(res, 502, { error: { message: 'مش قادر أوصل لخدمة الذكاء الاصطناعي. جرّب تاني.' } });
  }

  const data = await upstream.json().catch(() => null);
  if (!upstream.ok) {
    const message =
      (data && data.error && data.error.message) || 'فشل الطلب (' + upstream.status + ')';
    return send(res, upstream.status, { error: { message: message } });
  }
  return send(res, 200, data);
};
