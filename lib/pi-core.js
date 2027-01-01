// Shared Pi helpers for XTRA STUDY.
// Tiers are the single source of truth for what a payment must look like.

const PI_API = 'https://api.minepi.com/v2';

// price in Pi, period in days
// الأسعار اللي أستاذ خليل وافق عليها ١ يناير ٢٠٢٧: يومي ٠.٢، أسبوعي ١، شهري ٢.
// الملخص مجاني دايمًا؛ الاشتراك بيفتح الامتحان والمرشدين.
const TIERS = {
  day: { amount: 0.2, days: 1, memo: 'XTRA STUDY - يوم واحد' },
  week: { amount: 1, days: 7, memo: 'XTRA STUDY - أسبوع' },
  month: { amount: 2, days: 30, memo: 'XTRA STUDY - شهر' },
  /* عرض الإطلاق: أول شهر بـ ١ π لأول ١٠٠ طالب. سعره نفس سعر الأسبوع، فالباقة
     بتتحدد من metadata الدفعة (اللي الصفحة كتبتها) مش من المبلغ لوحده. */
  launch: { amount: 1, days: 30, memo: 'XTRA STUDY - أول شهر (عرض الإطلاق)', offer: true },
};

/* الأسعار القديمة (٠.٥ / ٢ / ٥). دفعة كانت معلّقة وقت ما السعر اتغيّر لازم تكمل
   بنفس الباقة اللي صاحبها دفع عشانها، بدل ما تتوه أو تتحسب باقة غلط. */
const LEGACY_PRICES = { day: 0.5, week: 2, month: 5 };

/* الباقة اللي الدفعة نفسها بتقول عليها بتتقبل لو المبلغ يطابق سعرها الحالي أو
   القديم؛ لو مفيش، المبلغ لوحده هو اللي يحددها. */
function tierFor(amount, claimed) {
  const n = Number(amount);
  const eq = (a) => Math.abs(Number(a) - n) < 1e-9;
  const key = claimed ? String(claimed) : '';
  if (key && TIERS[key] && (eq(TIERS[key].amount) || eq(LEGACY_PRICES[key]))) return key;
  for (const k of Object.keys(TIERS)) {
    if (eq(TIERS[k].amount)) return k;
  }
  for (const k of Object.keys(LEGACY_PRICES)) {
    if (eq(LEGACY_PRICES[k])) return k;
  }
  return null;
}

/* ---- عرض الإطلاق: أول ١٠٠ طالب ----
   عدّاد واحد في المخزن، ومفيش أي بيانات شخصية فيه غير معرّفات الحساب اللي أخد
   العرض (زي أي سجل اشتراك). لو المخزن وقع، العرض بيتقفل بدل ما يتفتح غلط. */
const OFFER_LIMIT = 100;

async function offerDoc() {
  try {
    const doc = await recordGet('offer', 'launch');
    if (doc && typeof doc === 'object') return doc;
  } catch (e) {
    throw new StoreError('offer read', 0);
  }
  return { n: 0, ids: [] };
}

async function offerLeft() {
  const doc = await offerDoc();
  const n = Number(doc.n) || 0;
  return Math.max(0, OFFER_LIMIT - n);
}

/* العرض مفتوح لو فيه مكان، ولو الحساب ده ما دفعش قبل كده: أول اشتراك بس. */
async function offerOpen(uid) {
  let left;
  try {
    left = await offerLeft();
  } catch (e) {
    return { ok: false, left: 0, message: 'تعذّر التحقق من العرض الآن. الباقات العادية تحت زي ما هي.' };
  }
  if (left <= 0) return { ok: false, left: 0, message: 'عرض الإطلاق خلص: أول ١٠٠ طالب أخدوه. الباقات العادية تحت زي ما هي.' };
  try {
    const got = await entRead(uid);
    if (got && got.rec && got.rec.payments && Object.keys(got.rec.payments).length) {
      return { ok: false, left: left, message: 'عرض الإطلاق لأول اشتراك فقط — اشتراكك الحالي باقي زي ما هو.' };
    }
  } catch (e) {
    /* المخزن مشغول: السعر العادي هو الآمن */
    return { ok: false, left: left, message: 'تعذّر التحقق من العرض الآن. الباقات العادية تحت زي ما هي.' };
  }
  return { ok: true, left: left };
}

/* بعد ما المدة تتسجّل فعليًا: العدّاد يزيد واحد. مش خطر لو زاد مرتين في حالة
   نادرة جدًا (طلبان في نفس اللحظة) — الفرق طالب واحد من ١٠٠. */
async function offerClaim(uid) {
  try {
    const doc = await offerDoc();
    doc.n = (Number(doc.n) || 0) + 1;
    doc.ids = (Array.isArray(doc.ids) ? doc.ids : []).concat([String(uid)]).slice(-200);
    doc.updatedAt = new Date().toISOString();
    const made = await recordCreate('offer', 'launch', doc);
    if (made === 'exists') await recordSave('offer', 'launch', doc);
  } catch (e) {
    /* العدّاد مش أهم من الاشتراك اللي اتدفع */
  }
}

function serverKey() {
  return process.env.PI_NETWORK_API_KEY || '';
}

async function timedFetch(url, options, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms || 20000);
  try {
    const r = await fetch(url, Object.assign({}, options, { signal: controller.signal }));
    const text = await r.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (e) {
      data = { raw: text };
    }
    return { status: r.status, data: data };
  } catch (e) {
    return { status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

async function piFetch(path, options) {
  const opts = options || {};
  const headers = { Authorization: 'Key ' + serverKey() };
  if (opts.body) headers['content-type'] = 'application/json';
  return timedFetch(
    PI_API + path,
    {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    },
    20000
  );
}

// Verify a Pioneer's access token and get their app-specific uid.
async function verifyUser(accessToken) {
  if (!accessToken || typeof accessToken !== 'string') return null;
  const out = await timedFetch(PI_API + '/me', {
    headers: { Authorization: 'Bearer ' + accessToken },
  }, 20000);
  if (out.status !== 200 || !out.data || !out.data.uid) return null;
  return { uid: out.data.uid, username: out.data.username || null };
}

// ---- storage ---------------------------------------------------------------
// Two backends, and either one can carry the app on its own:
//   1. Redis over REST (Upstash, installed from the Vercel Marketplace or
//      standalone). It reads KV_REST_API_* and UPSTASH_REDIS_REST_*, so
//      whichever pair the dashboard writes is enough.
//   2. A private GitHub repo of JSON files (GH_DATA_TOKEN + GH_DATA_REPO).
//      Free, no extra account, and good enough for a handful of Pioneers.
//
// Redis is asked first because it is faster, but it is never the only answer:
// if it errors, the same operation runs on GitHub instead, so an Upstash outage
// signs nobody out and loses nothing. A record that exists only on GitHub
// (written before Redis was set up) is read from there and copied into Redis on
// the way out, so nothing written earlier disappears behind the switch. A
// delete leaves a short-lived tombstone in Redis, so a record deleted from
// Redis cannot come back from an old GitHub copy.

const TOMB_SEC = 30 * 24 * 60 * 60;

function redisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
  return { url: url, token: token, ready: !!(url && token) };
}

function githubConfig() {
  const token = process.env.GH_DATA_TOKEN || '';
  const repo = process.env.GH_DATA_REPO || '';
  return { token: token, repo: repo, ready: !!(token && repo) };
}

/* Every configured backend, best first. Nothing else in this file asks which
   one is in use: each operation walks this list. */
function backends() {
  const list = [];
  if (redisConfig().ready) list.push('redis');
  if (githubConfig().ready) list.push('github');
  return list;
}

function storeMode() {
  const list = backends();
  return list.length ? list[0] : 'none';
}

function storeReady() {
  return backends().length > 0;
}

async function redisCommand(command) {
  const cfg = redisConfig();
  const out = await timedFetch(
    cfg.url,
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + cfg.token, 'content-type': 'application/json' },
      body: JSON.stringify(command),
    },
    10000
  );
  return out;
}

function ghPath(name) {
  return 'https://api.github.com/repos/' + githubConfig().repo + '/contents/' + name;
}

function ghHeaders() {
  return {
    Authorization: 'Bearer ' + githubConfig().token,
    Accept: 'application/vnd.github+json',
    'content-type': 'application/json',
    'user-agent': 'xtra-study',
  };
}

async function ghGet(name) {
  const out = await timedFetch(ghPath(name), { headers: ghHeaders() }, 12000);
  if (out.status === 404) return null;
  if (out.status === 0) throw new StoreError('github unreachable', 0);
  if (out.status !== 200 || !out.data) throw new StoreError('github ' + out.status, out.status);
  const raw = Buffer.from(String(out.data.content || ''), 'base64').toString('utf8');
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    parsed = null;
  }
  return { sha: out.data.sha, data: parsed };
}

// Returns { ok, existed }. Without a sha, GitHub rejects the write when the
// file already exists, which is exactly the "first time only" we need.
async function ghPut(name, obj, sha, message) {
  const body = {
    message: message || 'update ' + name,
    content: Buffer.from(JSON.stringify(obj)).toString('base64'),
  };
  if (sha) body.sha = sha;
  const out = await timedFetch(ghPath(name), { method: 'PUT', headers: ghHeaders(), body: JSON.stringify(body) }, 15000);
  if (out.status === 200 || out.status === 201) return { ok: true, existed: false };
  if (out.status === 422 || out.status === 409) return { ok: false, existed: true };
  throw new StoreError('github put ' + out.status, out.status);
}

async function ghDelete(name, sha, message) {
  const out = await timedFetch(ghPath(name), {
    method: 'DELETE',
    headers: ghHeaders(),
    body: JSON.stringify({ message: message || 'delete ' + name, sha: sha }),
  }, 15000);
  return out.status === 200 || out.status === 204;
}

function fileId(id) {
  return String(id).replace(/[^A-Za-z0-9_-]/g, '_');
}

function entName(uid) {
  return 'entitlements/' + String(uid).replace(/[^A-Za-z0-9_-]/g, '_') + '.json';
}

function paidName(paymentId) {
  return 'payments/' + String(paymentId).replace(/[^A-Za-z0-9_-]/g, '_') + '.json';
}

/* ---- one backend at a time ------------------------------------------------- */

async function redisGet(kind, id) {
  const out = await redisCommand(['GET', 'xtra:' + kind + ':' + id]);
  if (out.status !== 200 || !out.data) throw new StoreError('redis ' + out.status, out.status);
  const raw = out.data.result;
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

async function redisSet(kind, id, obj, ttlSec, onlyIfAbsent) {
  const cmd = ['SET', 'xtra:' + kind + ':' + id, JSON.stringify(obj)];
  if (onlyIfAbsent) cmd.push('NX');
  if (ttlSec && ttlSec > 0) cmd.push('EX', String(Math.ceil(ttlSec)));
  const out = await redisCommand(cmd);
  if (out.status !== 200 || !out.data) throw new StoreError('redis ' + out.status, out.status);
  return out.data.result === 'OK';
}

async function redisDel(kind, id) {
  const out = await redisCommand(['DEL', 'xtra:' + kind + ':' + id]);
  if (out.status !== 200 || !out.data) throw new StoreError('redis ' + out.status, out.status);
  return true;
}

async function githubGet(kind, id) {
  const got = await ghGet(kind + '/' + fileId(id) + '.json');
  return got && got.data ? got.data : null;
}

async function githubSet(kind, id, obj, message) {
  const name = kind + '/' + fileId(id) + '.json';
  const got = await ghGet(name);
  if (!got) return false;
  const put = await ghPut(name, obj, got.sha, message);
  return put.ok;
}

async function githubCreate(kind, id, obj) {
  const put = await ghPut(kind + '/' + fileId(id) + '.json', obj, undefined, kind + ' ' + id);
  return put.ok ? 'created' : put.existed ? 'exists' : 'error';
}

async function githubDel(kind, id) {
  const name = kind + '/' + fileId(id) + '.json';
  const got = await ghGet(name);
  if (!got) return true;
  return ghDelete(name, got.sha, 'delete ' + kind + ' ' + id);
}

/* ---- tombstones: a delete that the fallback cannot undo -------------------- */

async function markGone(kind, id) {
  try {
    await redisCommand(['SET', 'xtra:gone:' + kind + ':' + id, '1', 'EX', String(TOMB_SEC)]);
  } catch (e) {
    /* the delete itself still runs on both stores */
  }
}

async function isGone(kind, id) {
  try {
    const out = await redisCommand(['GET', 'xtra:gone:' + kind + ':' + id]);
    return !!(out && out.status === 200 && out.data && out.data.result);
  } catch (e) {
    return false;
  }
}

async function clearGone(kind, id) {
  try {
    await redisCommand(['DEL', 'xtra:gone:' + kind + ':' + id]);
  } catch (e) {
    /* it expires on its own */
  }
}

/* ---- generic JSON records, on whichever store answers --------------------- */

async function recordGet(kind, id) {
  const list = backends();
  if (!list.length) return null;
  let lastErr = null;
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    try {
      const v = b === 'redis' ? await redisGet(kind, id) : await githubGet(kind, id);
      if (v) {
        /* written before Redis existed: keep it and put a copy where the next
           read will find it fast */
        if (b === 'github' && list[0] === 'redis') {
          try { await redisSet(kind, id, v); } catch (e) { /* the copy is a bonus */ }
        }
        return v;
      }
      if (b === 'redis' && list.length > 1 && (await isGone(kind, id))) return null;
      if (i === list.length - 1) return null;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new StoreError('store unavailable', 0);
}

// Creates only when absent: 'created' | 'exists' | 'error'
// ttlSec (Redis only) lets the store itself forget the record, so sessions and
// exam sheets do not pile up forever when nobody sweeps them.
async function recordCreate(kind, id, obj, ttlSec) {
  const list = backends();
  if (!list.length) return 'error';
  let lastErr = null;
  for (const b of list) {
    try {
      let out;
      if (b === 'redis') {
        const made = await redisSet(kind, id, obj, ttlSec, true);
        if (made) await clearGone(kind, id);
        out = made ? 'created' : 'exists';
      } else {
        out = await githubCreate(kind, id, obj);
      }
      if (out === 'created' && b === 'github' && list[0] === 'redis') {
        try { await redisSet(kind, id, obj, ttlSec, true); } catch (e) { /* the copy is a bonus */ }
      }
      return out;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new StoreError('store unavailable', 0);
}

async function recordSave(kind, id, obj, ttlSec) {
  const list = backends();
  if (!list.length) return false;
  let lastErr = null;
  for (const b of list) {
    try {
      const ok = b === 'redis'
        ? await redisSet(kind, id, obj, ttlSec, false)
        : await githubSet(kind, id, obj, kind + ' ' + id);
      if (ok) return true;
      if (b === list[list.length - 1]) return false;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new StoreError('store unavailable', 0);
}

async function recordDelete(kind, id) {
  const list = backends();
  if (!list.length) return false;
  await markGone(kind, id);
  let ok = false;
  let lastErr = null;
  for (const b of list) {
    try {
      const done = b === 'redis' ? await redisDel(kind, id) : await githubDel(kind, id);
      ok = ok || done;
    } catch (e) {
      lastErr = e;
    }
  }
  if (!ok && lastErr) throw lastErr;
  return ok;
}

// Lists the ids stored under a kind. Only cleanup uses it, so it is deliberately
// small: one page, newest first is not guaranteed, and the caller caps the work.
async function recordList(kind, limit) {
  const max = Math.max(1, Math.min(200, limit || 100));
  const list = backends();
  let lastErr = null;
  for (const b of list) {
    try {
      if (b === 'github') {
        const out = await timedFetch(ghPath(kind) + '?per_page=' + max, { headers: ghHeaders() }, 12000);
        if (out.status === 404) return [];
        if (out.status === 0) throw new StoreError('github unreachable', 0);
        if (out.status !== 200 || !Array.isArray(out.data)) throw new StoreError('github ' + out.status, out.status);
        return out.data
          .filter(function (f) { return f && f.type === 'file' && /\.json$/.test(f.name || ''); })
          .map(function (f) { return String(f.name).replace(/\.json$/, ''); })
          .slice(0, max);
      }
      const ids = [];
      let cursor = '0';
      for (let i = 0; i < 5; i++) {
        const out = await redisCommand(['SCAN', cursor, 'MATCH', 'xtra:' + kind + ':*', 'COUNT', '100']);
        if (out.status !== 200 || !out.data) throw new StoreError('redis ' + out.status, out.status);
        const res = Array.isArray(out.data.result) ? out.data.result : [];
        cursor = String(res[0] || '0');
        (res[1] || []).forEach(function (k) {
          const id = String(k).replace('xtra:' + kind + ':', '');
          if (id && id.indexOf('gone:') !== 0) ids.push(id);
        });
        if (cursor === '0' || ids.length >= max) break;
      }
      return ids.slice(0, max);
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) throw lastErr;
  return [];
}

// An entitlement record is { expiresAt, payments: { <paymentId>: expiresAt } }.
// The older shape was a bare expiry number, so both are read.
function parseEntRecord(raw) {
  let o = raw;
  if (typeof raw === 'string') {
    const t = raw.trim();
    if (!t) return { expiresAt: 0, payments: {} };
    if (t.charAt(0) === '{') { try { o = JSON.parse(t); } catch (e) { o = null; } }
    else return { expiresAt: Number(t) || 0, payments: {} };
  }
  if (!o || typeof o !== 'object') return { expiresAt: 0, payments: {} };
  const payments = o.payments && typeof o.payments === 'object' ? o.payments : {};
  return { expiresAt: Number(o.expiresAt) || 0, payments: payments };
}

/* A subscription is the one record that must survive anything, so it is read
   from whichever store answers and written to both when both are configured. */
async function entRead(uid) {
  const list = backends();
  let lastErr = null;
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    try {
      let raw = null;
      if (b === 'redis') {
        const out = await redisCommand(['GET', 'xtra:ent:' + uid]);
        if (out.status !== 200 || !out.data) throw new StoreError('redis ' + out.status, out.status);
        raw = out.data.result;
      } else {
        const got = await ghGet(entName(uid));
        raw = got && got.data ? JSON.stringify(got.data) : null;
      }
      if (raw) {
        if (b === 'github' && list[0] === 'redis') {
          try { await redisCommand(['SET', 'xtra:ent:' + uid, String(raw)]); } catch (e) { /* bonus */ }
        }
        return { rec: parseEntRecord(raw), from: b };
      }
      if (i === list.length - 1) return { rec: parseEntRecord(null), from: b };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new StoreError('store unavailable', 0);
}

async function entWrite(uid, rec) {
  const list = backends();
  if (!list.length) return false;
  const body = { expiresAt: rec.expiresAt, payments: rec.payments, uid: uid, updatedAt: new Date().toISOString() };
  let lastErr = null;
  let ok = false;
  for (const b of list) {
    try {
      if (b === 'redis') {
        const out = await redisCommand(['SET', 'xtra:ent:' + uid, JSON.stringify({ expiresAt: body.expiresAt, payments: body.payments })]);
        if (out.status !== 200) throw new StoreError('redis ' + out.status, out.status);
        ok = true;
      } else {
        const got = await ghGet(entName(uid));
        const put = await ghPut(entName(uid), body, got ? got.sha : undefined, 'grant ' + uid);
        ok = ok || put.ok;
      }
    } catch (e) {
      lastErr = e;
    }
  }
  if (!ok && lastErr) throw lastErr;
  return ok;
}

async function getEntitlement(uid) {
  if (!backends().length) return { configured: false, mode: 'none', active: false, expiresAt: null };
  const got = await entRead(uid);
  const expiresAt = got.rec.expiresAt;
  return {
    configured: true,
    mode: storeMode(),
    active: !!expiresAt && expiresAt > Date.now(),
    expiresAt: expiresAt || null,
  };
}

// Extends from now, or from the current expiry when it is still in the future.
// The payment id is written into the same record as the expiry, so a retry after a
// lost response finds the grant already recorded and returns that expiry instead of
// adding a second period. The payment mark only stops two live requests racing.
async function extendEntitlement(uid, days, paymentId) {
  const pid = paymentId ? String(paymentId) : '';
  const ms = days * 24 * 60 * 60 * 1000;
  if (!backends().length) return { ok: false, reason: 'store_not_configured' };
  let got;
  try {
    got = await entRead(uid);
  } catch (e) {
    return { ok: false, reason: 'store_error' };
  }
  const rec = got.rec;
  if (pid && rec.payments[pid]) return { ok: true, expiresAt: Number(rec.payments[pid]), replay: true, mode: storeMode() };
  const base = rec.expiresAt > Date.now() ? rec.expiresAt : Date.now();
  const expiresAt = base + ms;
  if (pid) rec.payments[pid] = expiresAt;
  let written = false;
  try {
    written = await entWrite(uid, { expiresAt: expiresAt, payments: rec.payments });
  } catch (e) {
    return { ok: false, reason: 'store_error' };
  }
  if (!written) return { ok: false, reason: 'store_error' };
  return { ok: true, expiresAt: expiresAt, mode: storeMode() };
}

// Gives an account an entitlement record of its own, empty until something grants it.
async function ensureEntitlement(uid) {
  if (!backends().length) return getEntitlement(uid);
  const blank = { expiresAt: 0, payments: {} };
  try {
    const out = await redisCommand(['SET', 'xtra:ent:' + uid, JSON.stringify(blank), 'NX']);
    if (out.status !== 200) throw new StoreError('redis ' + out.status, out.status);
  } catch (e) {
    try {
      const got = await ghGet(entName(uid));
      if (!got) await ghPut(entName(uid), { expiresAt: 0, payments: {}, uid: uid, updatedAt: new Date().toISOString() }, undefined, 'init ' + uid);
    } catch (e2) {
      /* the record appears when something grants it */
    }
  }
  return getEntitlement(uid);
}

// Marks a payment id as consumed. True the first time only, so a repeated
// completion call cannot hand out a second period.
async function markPaymentOnce(paymentId) {
  const list = backends();
  if (!list.length) return 'error';
  let lastErr = null;
  for (const b of list) {
    try {
      let out;
      if (b === 'redis') {
        const res = await redisCommand(['SET', 'xtra:paid:' + paymentId, '1', 'NX']);
        if (res.status !== 200 || !res.data) throw new StoreError('redis ' + res.status, res.status);
        out = res.data.result === 'OK' ? 'new' : 'dup';
      } else {
        const put = await ghPut(paidName(paymentId), { paymentId: paymentId, at: new Date().toISOString() }, undefined, 'payment ' + paymentId);
        out = put.ok ? 'new' : put.existed ? 'dup' : 'error';
      }
      if (out === 'new' && b === 'redis' && list.indexOf('github') >= 0) {
        try { await ghPut(paidName(paymentId), { paymentId: paymentId, at: new Date().toISOString() }, undefined, 'payment ' + paymentId); } catch (e) { /* the mirror is a bonus */ }
      }
      return out;
    } catch (e) {
      lastErr = e;
    }
  }
  return lastErr ? 'error' : 'error';
}

// Releases the mark when granting the time failed, so a retry can grant it.
async function unmarkPayment(paymentId) {
  const list = backends();
  for (const b of list) {
    try {
      if (b === 'redis') {
        await redisCommand(['DEL', 'xtra:paid:' + paymentId]);
      } else {
        const got = await ghGet(paidName(paymentId));
        if (got) await ghDelete(paidName(paymentId), got.sha, 'release ' + paymentId);
      }
    } catch (e) {
      /* the mark expires with the record it protects */
    }
  }
}

// A store that answers with an error is not the same as a store with no record.
// Everything below throws StoreError in that case, and every handler runs inside
// run(), so the visitor is told the truth: something broke, try again, rather
// than "wrong email or password".
class StoreError extends Error {
  constructor(message, status) {
    super(message || 'store error');
    this.name = 'StoreError';
    this.status = status || 0;
  }
}

async function run(res, fn) {
  try {
    return await fn();
  } catch (e) {
    if (!res.headersSent) {
      send(res, 503, { error: { message: 'مشكلة مؤقتة لدينا. أعد المحاولة بعد قليل.' } });
    }
    return null;
  }
}

function send(res, status, obj, headers) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  if (headers) for (const k of Object.keys(headers)) res.setHeader(k, headers[k]);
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

// ---- who is asking, and how often ------------------------------------------
// The sign-in endpoints write to the store on every call, so they need the same
// kind of speed bump the model proxy has. Per serverless instance and per IP,
// like the proxy's buckets: enough to stop somebody filling the store with
// accounts, and small enough that a real student never meets it.
const attempts = new Map();

function clientIp(req) {
  const h = (req && req.headers) || {};
  const first = function (v) {
    if (Array.isArray(v)) v = v[0];
    return typeof v === 'string' && v.length ? v.split(',')[0].trim() : '';
  };
  /* x-vercel-forwarded-for is set by the platform and cannot be supplied by the
     visitor; x-forwarded-for is only trusted after it, and only its first hop */
  return first(h['x-vercel-forwarded-for']) || first(h['x-real-ip']) || first(h['x-forwarded-for']) ||
    (req && req.socket && req.socket.remoteAddress) || 'unknown';
}

function bucketFor(name, key, windowMs) {
  const id = name + ':' + key;
  const now = Date.now();
  let b = attempts.get(id);
  if (!b || now - b.start > windowMs) {
    b = { start: now, count: 0 };
    attempts.set(id, b);
  }
  if (attempts.size > 5000) {
    for (const [k, v] of attempts) if (now - v.start > windowMs) attempts.delete(k);
  }
  return b;
}

// How many attempts are recorded in the window, without recording one.
function limiterCount(name, key, windowMs) {
  return bucketFor(name, key, windowMs).count;
}

// Record one attempt and return the running count for the window.
function limiterHit(name, key, windowMs) {
  const b = bucketFor(name, key, windowMs);
  b.count += 1;
  return b.count;
}

module.exports = {
  StoreError,
  run,
  clientIp,
  limiterCount,
  limiterHit,
  TIERS,
  LEGACY_PRICES,
  OFFER_LIMIT,
  tierFor,
  offerLeft,
  offerOpen,
  offerClaim,
  serverKey,
  piFetch,
  verifyUser,
  storeMode,
  redisCommand,
  getEntitlement,
  extendEntitlement,
  markPaymentOnce,
  unmarkPayment,
  ensureEntitlement,
  recordGet,
  recordCreate,
  recordSave,
  recordDelete,
  recordList,
  send,
  readBody,
};


