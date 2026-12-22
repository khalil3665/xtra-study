// XTRA STUDY - read-aloud audio.
//
// The page posts one short piece of the summary and gets sound back. Nothing on
// the student's device has to know how to speak Arabic: a phone with no Arabic
// voice installed still hears the material, which is the whole point of this
// route existing at all.
//
// Two ways to make the sound, tried in this order:
//   1. Groq Orpheus Arabic (free tier) when GROQ_API_KEY is set on the project.
//      A natural voice, but a 200-character cap per request and a small daily
//      allowance, so it is asked for one short piece at a time.
//   2. A free public speech endpoint, proxied from here, when Groq is not
//      configured, is out of allowance, or answers with anything but audio.
//      No key, no card, no install step on the device.
// The route that actually served is named in x-tts-route, so a capture can
// prove which one produced the sound instead of assuming.
//
// The browser never sees a key. Text in, audio out.
//
// This lives in lib/ and is reached through /api/messages?__tts=1, because a
// deployment on the free plan has a fixed number of functions and this one is
// small enough to ride along with the model proxy. vercel.json maps /api/tts
// there, so the page still just posts to /api/tts.

const { clientIp } = require('./pi-core');

const MAX_CHARS = 300; // one piece per request; the page sends ~180
const PER_MINUTE = 40;
const PER_DAY = 900;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 20000; // Vercel kills the function at 30s

const GROQ_URL = 'https://api.groq.com/openai/v1/audio/speech';
/* one model per language: the page says which language the piece is in */
const GROQ_MODELS = { ar: 'canopylabs/orpheus-arabic-saudi', en: 'canopylabs/orpheus-v1-english' };
const GROQ_VOICES = { ar: 'abdullah', en: 'troy' };
/* the free public route takes the language as a two-letter code */
const FREE_LANG = { ar: 'ar', en: 'en' };

/* Google Cloud Text-to-Speech, the only route with a male and a female voice.
   It is used when GOOGLE_TTS_API_KEY is set on the project; without the key the
   page never offers the choice and this route is skipped. */
const GOOGLE_TTS = 'https://texttospeech.googleapis.com/v1/text:synthesize';
const GOOGLE_VOICES = 'https://texttospeech.googleapis.com/v1/voices';
/* used only when the voice list itself cannot be read: the documented Standard
   pair. The real genders are read from Google, not remembered here. */
const GOOGLE_FALLBACK = {
  ar: { male: 'ar-XA-Standard-B', female: 'ar-XA-Standard-A' },
  en: { male: 'en-US-Standard-B', female: 'en-US-Standard-A' },
};
const voiceCache = new Map();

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
  if (b.minuteCount >= PER_MINUTE || b.dayCount >= PER_DAY) return false;
  b.minuteCount += 1;
  b.dayCount += 1;
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) if (now - v.dayStart > DAY_MS) buckets.delete(k);
  }
  return true;
}

function send(res, status, obj, headers) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  if (headers) for (const k of Object.keys(headers)) res.setHeader(k, headers[k]);
  res.end(JSON.stringify(obj));
}

/* The text comes from the page, so it is only ever a short clean sentence: no
   control characters, no markup, no endless whitespace. */
function clean(s) {
  return String(s || '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_CHARS);
}

async function timed(url, opts) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    return await fetch(url, Object.assign({}, opts, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

/* Groq: OpenAI-shaped speech endpoint, wav only, 200 characters a request. */
async function groqSpeech(text, key, lang) {
  const r = await timed(GROQ_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model: process.env.GROQ_TTS_MODEL || GROQ_MODELS[lang] || GROQ_MODELS.ar,
      input: text.slice(0, 200),
      voice: process.env.GROQ_TTS_VOICE || GROQ_VOICES[lang] || GROQ_VOICES.ar,
      response_format: 'wav',
    }),
  });
  if (!r.ok) return { ok: false, status: r.status };
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length) return { ok: false, status: 0 };
  return { ok: true, type: 'audio/wav', buf: buf, route: 'groq' };
}

function googleKey() {
  return String(process.env.GOOGLE_TTS_API_KEY || '').trim();
}

/* Which voice to ask for. Google's own voice list is read once per instance and
   kept, so the gender is whatever Google says it is rather than something this
   file assumes. A list that cannot be read falls back to the documented pair. */
async function googleVoice(lang, gender, key) {
  const ck = lang + ':' + gender;
  const hit = voiceCache.get(ck);
  if (hit && Date.now() - hit.at < 24 * 60 * 60 * 1000) return hit.name;
  const code = lang === 'en' ? 'en-US' : 'ar-XA';
  try {
    const r = await timed(GOOGLE_VOICES + '?languageCode=' + encodeURIComponent(code) + '&key=' + encodeURIComponent(key), { method: 'GET' }, 8000);
    if (r.ok) {
      const d = await r.json().catch(function () { return null; });
      const all = d && Array.isArray(d.voices) ? d.voices : [];
      /* only voices of the language being read: a name always starts with it */
      const list = all.filter(function (v) { return String(v.name || '').indexOf(code + '-') === 0; });
      const want = gender === 'male' ? 'MALE' : 'FEMALE';
      const std = list.filter(function (v) { return /-Standard-/.test(String(v.name || '')) && String(v.ssmlGender || '').toUpperCase() === want; });
      const any = list.filter(function (v) { return String(v.ssmlGender || '').toUpperCase() === want; });
      const pick = std[0] || any[0];
      if (pick && pick.name) {
        voiceCache.set(ck, { name: pick.name, at: Date.now() });
        return pick.name;
      }
    }
  } catch (e) {
    /* the documented pair below still gets a voice out */
  }
  return (GOOGLE_FALLBACK[lang] || GOOGLE_FALLBACK.ar)[gender] || GOOGLE_FALLBACK.ar.female;
}

/* One short piece, one request: Google bills per character and takes 5000 bytes
   at most, which every piece here is far under. */
async function googleSpeech(text, lang, gender, key) {
  const name = await googleVoice(lang, gender, key);
  const r = await timed(GOOGLE_TTS + '?key=' + encodeURIComponent(key), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      input: { text: text },
      voice: { languageCode: lang === 'en' ? 'en-US' : 'ar-XA', name: name },
      audioConfig: { audioEncoding: 'MP3', speakingRate: 0.95 },
    }),
  }, 15000);
  if (!r.ok) return { ok: false, status: r.status, voice: name };
  const d = await r.json().catch(function () { return null; });
  const b64 = d && d.audioContent;
  if (!b64) return { ok: false, status: r.status, voice: name };
  const buf = Buffer.from(String(b64), 'base64');
  if (!buf.length) return { ok: false, status: 0, voice: name };
  return { ok: true, type: 'audio/mpeg', buf: buf, route: 'google', voice: name };
}

/* The free public speech endpoint, asked exactly the way a browser asks it. It
   speaks one short sentence per call, which is why the page sends short pieces. */
async function freeSpeech(text, lang) {
  const q = new URLSearchParams({ ie: 'UTF-8', q: text, tl: FREE_LANG[lang] || FREE_LANG.ar, client: 'tw-ob' });
  const hosts = ['https://translate.google.com/translate_tts', 'https://translate.googleapis.com/translate_tts'];
  for (const host of hosts) {
    let r = null;
    try {
      r = await timed(host + '?' + q.toString(), {
        method: 'GET',
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
          accept: '*/*',
        },
      });
    } catch (e) {
      continue;
    }
    if (!r.ok) continue;
    const buf = Buffer.from(await r.arrayBuffer());
    const type = String(r.headers.get('content-type') || '');
    if (!buf.length || type.indexOf('audio') < 0) continue;
    return { ok: true, type: type.split(';')[0] || 'audio/mpeg', buf: buf, route: 'free' };
  }
  return { ok: false, status: 0 };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return send(res, 405, { error: { message: 'Method not allowed' } }, { Allow: 'POST' });
  }

  const ip = clientIp(req);
  if (!rateLimit(ip)) {
    return send(res, 429, { error: { message: 'الطلبات كتير من نفس الجهاز. انتظر دقيقة وأعد المحاولة.' } });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = null; }
  }
  const text = clean(body && body.text);
  if (!text) return send(res, 400, { error: { message: 'النص فاضي.' } });
  /* the page decides the language of each piece it sends, because one summary
     can carry both: an Arabic sentence with an English term, then a whole
     English paragraph */
  const lang = String((body && body.lang) || 'ar').toLowerCase().indexOf('en') === 0 ? 'en' : 'ar';

  /* the page asks for a voice; anything else means the female one */
  const gender = String((body && body.gender) || '').toLowerCase() === 'male' ? 'male' : 'female';
  const gkey = googleKey();
  const key = String(process.env.GROQ_API_KEY || process.env.AI_API_KEY || '').trim();
  let out = null;

  if (gkey) {
    try {
      out = await googleSpeech(text, lang, gender, gkey);
    } catch (e) {
      out = { ok: false, status: 0 };
    }
  }
  if (!out || !out.ok) {
    try {
      out = await groqSpeech(text, key, lang);
    } catch (e) {
      out = { ok: false, status: 0 };
    }
  }
  if (!out || !out.ok) {
    try {
      out = await freeSpeech(text, lang);
    } catch (e) {
      out = { ok: false, status: 0 };
    }
  }

  if (!out || !out.ok) {
    return send(res, 502, { error: { message: 'الصوت مش متاح دلوقتي. جرّب تاني بعد شوية.' } });
  }

  res.statusCode = 200;
  res.setHeader('content-type', out.type);
  res.setHeader('content-length', String(out.buf.length));
  /* the same sentence always makes the same sound, so a device may keep it */
  res.setHeader('cache-control', 'private, max-age=604800');
  res.setHeader('x-tts-route', out.route);
  res.setHeader('x-tts-lang', lang);
  res.setHeader('x-tts-gender', gender);
  if (out.voice) res.setHeader('x-tts-voice', out.voice);
  res.setHeader('x-tts-chars', String(text.length));
  res.end(out.buf);
};
