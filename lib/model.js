// One door to the model, whatever is behind it.
//
// The app talks to exactly one provider at a time, and which one is a setting,
// not a rewrite: AI_PROVIDER picks a provider, AI_API_KEY / AI_BASE_URL /
// AI_MODEL / AI_FALLBACK_MODEL override it, and the older GEMINI_* and
// ANTHROPIC_* names keep working so nothing changes for the app today.
//
// Two wire formats cover almost everyone: 'gemini' is Google's generateContent,
// and 'openai' is the chat-completions shape that OpenAI, Groq, Mistral, Together
// and Cloudflare all speak. 'anthropic' is kept for a visitor's own key.
//
// The free-quota fallback lives here too, unchanged: a per-minute wall gets one
// short wait on the same model, a spent day moves to the fallback model, and a
// refusal about the material is handed back as itself.

const PROVIDERS = {
  gemini: {
    kind: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    keyEnv: 'GEMINI_API_KEY',
    model: 'gemini-3.5-flash-lite',
    fallback: 'gemini-3.1-flash-lite',
  },
  groq: {
    kind: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyEnv: 'GROQ_API_KEY',
    model: '',
    fallback: '',
  },
  openai: {
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    keyEnv: 'OPENAI_API_KEY',
    model: '',
    fallback: '',
  },
  anthropic: {
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    keyEnv: 'ANTHROPIC_API_KEY',
    model: 'claude-sonnet-5-5',
    fallback: '',
  },
};

const MINUTE_WAIT_MS = 2500;
const BUSY_BODY = { error: { message: 'الخدمة مشغولة الآن. أعد المحاولة بعد دقائق، ولو تكرر فجرّب مادة أقصر.' } };

function providerName() {
  const asked = String(process.env.AI_PROVIDER || 'gemini').toLowerCase();
  return PROVIDERS[asked] ? asked : 'gemini';
}

function config() {
  const name = providerName();
  const p = PROVIDERS[name];
  const legacyModel = name === 'gemini'
    ? (process.env.GEMINI_MODEL || '')
    : (name === 'anthropic' ? (process.env.ANTHROPIC_MODEL || '') : '');
  const legacyFallback = name === 'gemini' ? (process.env.GEMINI_FALLBACK_MODEL || '') : '';
  return {
    name: name,
    kind: p.kind,
    baseUrl: String(process.env.AI_BASE_URL || p.baseUrl).replace(/\/+$/, ''),
    key: String(process.env.AI_API_KEY || process.env[p.keyEnv] || ''),
    model: String(process.env.AI_MODEL || legacyModel || p.model || ''),
    fallbackModel: String(process.env.AI_FALLBACK_MODEL || legacyFallback || p.fallback || ''),
  };
}

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function postJson(url, headers, bodyObj, ms) {
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, ms || 45000);
  try {
    const r = await fetch(url, { method: 'POST', headers: headers, body: JSON.stringify(bodyObj), signal: controller.signal });
    const d = await r.json().catch(function () { return null; });
    return { status: r.status, data: d };
  } catch (e) {
    return { status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

/* Google's 429 carries a QuotaFailure detail whose quotaId says which wall was
   hit: ...PerMinute... clears in a minute, PerDay does not until midnight
   Pacific. Other providers answer 429 without that detail, so their walls are
   treated as short: one wait, then the fallback model. */
function quotaOf(data) {
  const err = (data && data.error) || {};
  const details = Array.isArray(err.details) ? err.details : [];
  let quotaId = '';
  details.forEach(function (d) {
    const vs = d && Array.isArray(d.violations) ? d.violations : [];
    vs.forEach(function (v) { if (v && v.quotaId) quotaId = String(v.quotaId); });
  });
  return { quotaId: quotaId, perDay: /PerDay|Daily/i.test(quotaId) };
}

// ---- one call, in the provider's own wire format ---------------------------

async function askGemini(cfg, model, prompt, maxTokens, timeoutMs, image) {
  const url = cfg.baseUrl + '/models/' + encodeURIComponent(model) + ':generateContent';
  const headers = { 'content-type': 'application/json', 'x-goog-api-key': cfg.key };
  const body = function (thinkingOff) {
    const generationConfig = { maxOutputTokens: maxTokens, temperature: 0.4 };
    /* 128, not 0: the 3.5 models reject a zero budget with INVALID_ARGUMENT,
       while 128 still leaves the output budget to the answer itself */
    if (thinkingOff) generationConfig.thinkingConfig = { thinkingBudget: 128 };
    /* a photo of a page travels as image data beside the instruction, so the
       model reads the page itself — print or handwriting — instead of depending
       on an OCR pass that cannot follow a pen */
    const parts = image && image.data
      ? [{ inlineData: { mimeType: image.mime || 'image/jpeg', data: image.data } }, { text: prompt }]
      : [{ text: prompt }];
    return { contents: [{ role: 'user', parts: parts }], generationConfig: generationConfig };
  };
  let thinkingOff = true;
  let out = await postJson(url, headers, body(thinkingOff), timeoutMs);
  if (out.status === 400) {
    const m = (out.data && out.data.error && out.data.error.message) || '';
    const authIssue = /API[_ ]key|API_KEY_INVALID|permission|unauthor/i.test(m);
    if (!authIssue) { thinkingOff = false; out = await postJson(url, headers, body(thinkingOff), timeoutMs); }
  }
  if (out.status === 0 || out.status >= 500) out = await postJson(url, headers, body(thinkingOff), timeoutMs);
  if (out.status === 0) return { status: 504, body: { error: { message: 'الخدمة بطيئة الآن. أعد المحاولة بعد قليل.' } }, retryable: true };
  const data = out.data || {};
  if (out.status === 429) return { status: 429, body: BUSY_BODY, retryable: false, quota: quotaOf(data) };
  if (out.status === 401 || out.status === 403) return { status: 500, body: { error: { message: 'مفتاح الخدمة غير مقبول على الخادم.' } }, retryable: false };
  if (out.status === 400 && /API[_ ]key not valid|API_KEY_INVALID/i.test((data.error && data.error.message) || '')) {
    return { status: 500, body: { error: { message: 'مفتاح الخدمة غير مقبول على الخادم.' } }, retryable: false };
  }
  if (out.status >= 500) return { status: 503, body: { error: { message: 'الخدمة مشغولة الآن. أعد المحاولة بعد قليل.' } }, retryable: true };
  if (out.status >= 400) {
    const raw = (data.error && data.error.message) || ('HTTP ' + out.status);
    return { status: 422, body: { error: { message: 'رفضت الخدمة هذا الطلب. مادتك كما هي — أعد المحاولة، وإن تكرر فجرّب مادة أقل.', detail: raw } }, retryable: false };
  }
  const cand = data.candidates && data.candidates[0];
  if (!cand) {
    const blocked = data.promptFeedback && data.promptFeedback.blockReason;
    return { status: 400, body: { error: { message: blocked ? 'رفض النموذج المحتوى. جرّب نصًا آخر أو قسّمه.' : 'لا رد من النموذج. أعد المحاولة.' } }, retryable: false };
  }
  const text = (cand.content && cand.content.parts ? cand.content.parts : []).map(function (p) { return p.text || ''; }).join('');
  const stopReason = cand.finishReason === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn';
  return { status: 200, body: normalise(text, stopReason, cfg.name, model), retryable: false };
}

async function askOpenai(cfg, model, prompt, maxTokens, timeoutMs) {
  const url = cfg.baseUrl + '/chat/completions';
  const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + cfg.key };
  const body = { model: model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens, temperature: 0.4 };
  let out = await postJson(url, headers, body, timeoutMs);
  if (out.status === 0 || out.status >= 500) out = await postJson(url, headers, body, timeoutMs);
  if (out.status === 0) return { status: 504, body: { error: { message: 'الخدمة بطيئة الآن. أعد المحاولة بعد قليل.' } }, retryable: true };
  const data = out.data || {};
  if (out.status === 429) return { status: 429, body: BUSY_BODY, retryable: false, quota: quotaOf(data) };
  if (out.status === 401 || out.status === 403) return { status: 500, body: { error: { message: 'مفتاح الخدمة غير مقبول على الخادم.' } }, retryable: false };
  if (out.status >= 500) return { status: 503, body: { error: { message: 'الخدمة مشغولة الآن. أعد المحاولة بعد قليل.' } }, retryable: true };
  if (out.status >= 400) {
    const raw = (data.error && (data.error.message || data.error.code)) || ('HTTP ' + out.status);
    return { status: 422, body: { error: { message: 'رفضت الخدمة هذا الطلب. مادتك كما هي — أعد المحاولة، وإن تكرر فجرّب مادة أقل.', detail: String(raw) } }, retryable: false };
  }
  const choice = data.choices && data.choices[0];
  if (!choice) return { status: 400, body: { error: { message: 'لا رد من النموذج. أعد المحاولة.' } }, retryable: false };
  const text = (choice.message && choice.message.content) || '';
  const stopReason = choice.finish_reason === 'length' ? 'max_tokens' : 'end_turn';
  return { status: 200, body: normalise(text, stopReason, cfg.name, model), retryable: false };
}

async function askAnthropic(cfg, model, prompt, maxTokens, timeoutMs) {
  const url = cfg.baseUrl + '/messages';
  const headers = { 'content-type': 'application/json', 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01' };
  const body = { model: model, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] };
  let out = await postJson(url, headers, body, timeoutMs);
  if (out.status === 0 || out.status >= 500) out = await postJson(url, headers, body, timeoutMs);
  if (out.status === 0) return { status: 504, body: { error: { message: 'الخدمة بطيئة الآن. أعد المحاولة بعد قليل.' } }, retryable: true };
  const data = out.data || {};
  if (out.status === 429 || out.status === 529) return { status: 429, body: BUSY_BODY, retryable: false, quota: { quotaId: '', perDay: false } };
  if (out.status === 401 || out.status === 403) return { status: 401, body: { error: { message: 'مفتاح الخدمة غير مقبول على الخادم.' } }, retryable: false };
  if (out.status >= 500) return { status: 503, body: { error: { message: 'الخدمة مشغولة الآن. أعد المحاولة بعد قليل.' } }, retryable: true };
  if (out.status >= 400) {
    const raw = (data.error && data.error.message) || ('HTTP ' + out.status);
    return { status: 422, body: { error: { message: 'رفضت الخدمة هذا الطلب. مادتك كما هي — أعد المحاولة، وإن تكرر فجرّب مادة أقل.', detail: raw } }, retryable: false };
  }
  const text = (Array.isArray(data.content) ? data.content : []).map(function (x) { return x && x.type === 'text' ? x.text || '' : ''; }).join('');
  return { status: 200, body: normalise(text, data.stop_reason === 'max_tokens' ? 'max_tokens' : 'end_turn', cfg.name, model), retryable: false };
}

function normalise(text, stopReason, provider, model) {
  return { content: [{ type: 'text', text: text || '' }], stop_reason: stopReason, provider: provider, model: model };
}

function askOnce(cfg, model, prompt, maxTokens, timeoutMs, image) {
  if (cfg.kind === 'openai') return askOpenai(cfg, model, prompt, maxTokens, timeoutMs);
  if (cfg.kind === 'anthropic') return askAnthropic(cfg, model, prompt, maxTokens, timeoutMs);
  return askGemini(cfg, model, prompt, maxTokens, timeoutMs, image);
}

function chainOf(cfg) {
  const chain = [];
  [cfg.model, cfg.fallbackModel].forEach(function (m) { if (m && chain.indexOf(m) < 0) chain.push(m); });
  return chain;
}

/* One request, tried quietly on the fallback model when the first model's
   allowance is spent. Nothing here reaches the page unless every route is out. */
async function ask(prompt, maxTokens, opts) {
  const o = opts || {};
  const cfg = o.config || config();
  if (!cfg.key) return { status: 500, body: { error: { message: 'مفتاح الخدمة غير مُهيَّأ على الخادم.' } }, retryable: false };
  const chain = chainOf(cfg);
  let last = null;
  for (let i = 0; i < chain.length; i++) {
    const model = chain[i];
    let out = o.forceQuota && i === 0
      ? { status: 429, body: BUSY_BODY, retryable: false, quota: { quotaId: 'ForcedPerDay', perDay: true } }
      : await askOnce(cfg, model, prompt, maxTokens, o.timeoutMs, o.image);
    if (out.status === 200) return out;
    last = out;
    if (!(out.quota || out.retryable)) return out;
    if (out.quota && !out.quota.perDay) {
      await sleep(MINUTE_WAIT_MS);
      out = await askOnce(cfg, model, prompt, maxTokens, o.timeoutMs, o.image);
      if (out.status === 200) return out;
      last = out;
      if (!(out.quota || out.retryable)) return out;
    }
  }
  return last || { status: 503, body: BUSY_BODY, retryable: false };
}

// The text of one answer, or null — for the places that only want words back.
async function askText(prompt, maxTokens, opts) {
  const out = await ask(prompt, maxTokens, opts);
  if (out.status !== 200) return null;
  const c = out.body && out.body.content;
  if (!Array.isArray(c)) return null;
  return c.map(function (x) { return x && x.text ? x.text : ''; }).join('');
}

// ---- voice: transcription stays on Gemini, which takes audio directly ------
async function transcribe(mime, data, timeoutMs) {
  const cfg = config();
  const geminiKey = String(process.env.GEMINI_API_KEY || '');
  const key = cfg.kind === 'gemini' ? cfg.key : geminiKey;
  if (!key) return { status: 500, body: { error: { message: 'التفريغ محتاج مفتاح Gemini على السيرفر.' } } };
  const models = [];
  [process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite', process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.1-flash-lite'].forEach(function (m) {
    if (m && models.indexOf(m) < 0) models.push(m);
  });
  const base = 'https://generativelanguage.googleapis.com/v1beta';
  const prompt = 'فرّغ الكلام اللي في التسجيل ده نصًا زي ما اتقال، بنفس لغته، من غير ترجمة ومن غير أي تعليق أو شرح أو ترقيم زايد. ' +
    'لو فيه جزء مش مفهوم سيب مكانه. لو مفيش كلام مفهوم خالص، رجّع رد فاضي.';
  let last = null;
  for (const model of models) {
    const url = base + '/models/' + encodeURIComponent(model) + ':generateContent';
    const headers = { 'content-type': 'application/json', 'x-goog-api-key': key };
    const body = function (thinkingOff) {
      const generationConfig = { maxOutputTokens: 1500, temperature: 0 };
      if (thinkingOff) generationConfig.thinkingConfig = { thinkingBudget: 128 };
      return { contents: [{ role: 'user', parts: [{ inlineData: { mimeType: mime, data: data } }, { text: prompt }] }], generationConfig: generationConfig };
    };
    let thinkingOff = true;
    let out = await postJson(url, headers, body(thinkingOff), timeoutMs);
    if (out.status === 400) {
      const m = (out.data && out.data.error && out.data.error.message) || '';
      if (!/API[_ ]key|API_KEY_INVALID|permission|unauthor/i.test(m)) { thinkingOff = false; out = await postJson(url, headers, body(thinkingOff), timeoutMs); }
    }
    if (out.status === 0 || out.status >= 500) out = await postJson(url, headers, body(thinkingOff), timeoutMs);
    if (out.status === 0) return { status: 504, body: { error: { message: 'استغرق التفريغ وقتًا أطول من المسموح. جرّب تسجيلًا أقصر.' } } };
    const d = out.data || {};
    if (out.status === 429) { last = { status: 429, body: { error: { message: 'الخدمة مشغولة الآن. أعد المحاولة بعد دقائق، أو اكتب سؤالك بدل التسجيل.' } }, quota: true }; continue; }
    if (out.status === 401 || out.status === 403) return { status: 500, body: { error: { message: 'مفتاح الخدمة غير مقبول على الخادم.' } } };
    if (out.status >= 400 && out.status < 500) return { status: 200, body: { text: '' } };
    if (out.status >= 500) return { status: 502, body: { error: { message: 'تعذّر تفريغ التسجيل. جرّب تسجيل أقصر أو اكتب سؤالك.' } } };
    const cand = d.candidates && d.candidates[0];
    if (!cand) return { status: 200, body: { text: '' } };
    const text = (cand.content && cand.content.parts ? cand.content.parts : []).map(function (p) { return p.text || ''; }).join('').trim();
    return { status: 200, body: { text: text } };
  }
  return last || { status: 502, body: { error: { message: 'تعذّر تفريغ التسجيل. جرّب تسجيل أقصر أو اكتب سؤالك.' } } };
}

module.exports = { config, ask, askText, transcribe, PROVIDERS, providerName };
