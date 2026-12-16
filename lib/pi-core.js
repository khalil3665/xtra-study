// Shared Pi helpers for XTRA STUDY.
// Tiers are the single source of truth for what a payment must look like.

const PI_API = 'https://api.minepi.com/v2';

// price in Pi, period in days
const TIERS = {
  day: { amount: 0.5, days: 1, memo: 'XTRA STUDY - يوم واحد' },
  week: { amount: 2, days: 7, memo: 'XTRA STUDY - أسبوع' },
  month: { amount: 5, days: 30, memo: 'XTRA STUDY - شهر' },
};

function tierFor(amount) {
  const n = Number(amount);
  for (const key of Object.keys(TIERS)) {
    if (Math.abs(TIERS[key].amount - n) < 1e-9) return key;
  }
  return null;
}

function serverKey() {
  return process.env.PI_NETWORK_API_KEY || '';
}

async function piFetch(path, options) {
  const opts = options || {};
  const headers = { Authorization: 'Key ' + serverKey() };
  if (opts.body) headers['content-type'] = 'application/json';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const r = await fetch(PI_API + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: controller.signal,
    });
    const data = await r.json().catch(() => null);
    return { status: r.status, data: data };
  } catch (e) {
    return { status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

// Verify a Pioneer's access token and get their app-specific uid.
async function verifyUser(accessToken) {
  if (!accessToken || typeof accessToken !== 'string') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const r = await fetch(PI_API + '/me', {
      headers: { Authorization: 'Bearer ' + accessToken },
      signal: controller.signal,
    });
    if (!r.ok) return null;
    const u = await r.json().catch(() => null);
    if (!u || !u.uid) return null;
    return { uid: u.uid, username: u.username || null };
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ---- storage ---------------------------------------------------------------
// Upstash Redis over REST. Vercel KV injects KV_REST_API_URL / KV_REST_API_TOKEN;
// a direct Upstash database injects UPSTASH_REDIS_REST_URL / _TOKEN.

function storeConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
  return { url: url, token: token, ready: !!(url && token) };
}

async function storeCommand(command) {
  const cfg = storeConfig();
  if (!cfg.ready) return { status: 0, data: null, unconfigured: true };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const r = await fetch(cfg.url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + cfg.token, 'content-type': 'application/json' },
      body: JSON.stringify(command),
      signal: controller.signal,
    });
    const d = await r.json().catch(() => null);
    return { status: r.status, data: d };
  } catch (e) {
    return { status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

function entKey(uid) {
  return 'xtra:ent:' + uid;
}

async function getEntitlement(uid) {
  const out = await storeCommand(['GET', entKey(uid)]);
  if (out.unconfigured) return { configured: false, active: false, expiresAt: null };
  const raw = out.data && out.data.result;
  const expiresAt = raw ? Number(raw) : 0;
  return {
    configured: true,
    active: !!expiresAt && expiresAt > Date.now(),
    expiresAt: expiresAt || null,
  };
}

// Extends from now, or from the current expiry when it is still in the future.
async function extendEntitlement(uid, days) {
  const current = await getEntitlement(uid);
  const base = current.active && current.expiresAt ? current.expiresAt : Date.now();
  const expiresAt = base + days * 24 * 60 * 60 * 1000;
  const out = await storeCommand(['SET', entKey(uid), String(expiresAt)]);
  if (out.unconfigured) return { ok: false, reason: 'store_not_configured' };
  if (out.status !== 200) return { ok: false, reason: 'store_error' };
  return { ok: true, expiresAt: expiresAt };
}

// Marks a payment id as consumed. Returns true the first time only, so a
// repeated completion call cannot hand out a second period.
async function markPaymentOnce(paymentId) {
  const out = await storeCommand(['SET', 'xtra:paid:' + paymentId, '1', 'NX']);
  if (out.unconfigured || out.status !== 200) return false;
  return out.data && out.data.result === 'OK';
}

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  let b = req.body;
  if (typeof b === 'string') {
    try {
      b = JSON.parse(b);
    } catch (e) {
      return null;
    }
  }
  return b && typeof b === 'object' ? b : null;
}

module.exports = {
  TIERS,
  tierFor,
  serverKey,
  piFetch,
  verifyUser,
  storeConfig,
  getEntitlement,
  extendEntitlement,
  markPaymentOnce,
  send,
  readBody,
};
