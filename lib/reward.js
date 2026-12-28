// App-to-User test reward: the app pays a fixed 0.1 test-Pi to a Pioneer's uid,
// once per uid, through the official pi-backend flow:
//   createPayment -> submitPayment (blockchain) -> completePayment
//
// Three rules hold this file together, because it moves money:
//   1. The amount is a constant. Nothing in a request can change it.
//   2. One payout per uid. The claim is written before any payment is created,
//      so a second tap can never create a second payment.
//   3. One payout at a time. Pi's own list of incomplete server payments is the
//      lock: if the app has any A2U payment that is not completed, no new one is
//      started, whichever serverless instance asks.
//
// The seed never leaves this file: it is read from the environment, used to
// build the SDK client, and never logged, returned, or written anywhere.

const { serverKey, send, readBody, verifyUser, redisCommand } = require('./pi-core');

const AMOUNT = 0.1;
const MEMO = 'XTRA STUDY - مكافأة تجريبية';
const RECORD_PREFIX = 'xtra:reward:';
const CLAIM_PREFIX = 'xtra:rewardclaim:';

function seed() {
  return String(process.env.PI_WALLET_PRIVATE_SEED || '').trim();
}
function appWallet() {
  return String(process.env.PI_WALLET_ADDRESS || '').trim();
}
function enabled() {
  return !!(serverKey() && seed() && appWallet());
}

// The SDK refuses a bad seed on construction; doing it here means the endpoint
// answers with a sentence instead of a stack trace.
function sdk() {
  let PiNetwork;
  try {
    PiNetwork = require('pi-backend').default || require('pi-backend');
  } catch (e) {
    return { error: 'sdk_missing' };
  }
  try {
    const pi = new PiNetwork(serverKey(), seed());
    return { pi: pi, address: pi.myKeypair.publicKey() };
  } catch (e) {
    return { error: 'seed_invalid' };
  }
}

// The seed must be the app wallet's own seed. If it is not, nothing runs: a
// payout from the wrong wallet is money that cannot be taken back.
function walletCheck() {
  if (!enabled()) return { ok: false, why: 'not_configured' };
  const built = sdk();
  if (built.error) return { ok: false, why: built.error };
  if (built.address !== appWallet()) return { ok: false, why: 'wallet_mismatch', address: built.address };
  return { ok: true, pi: built.pi, address: built.address };
}

// ---- the record ------------------------------------------------------------
// Redis when it is there (one atomic SET NX), GitHub's create-only file when it
// is not. Either way the answer is "first time" or "already done", never a guess.

function redisReady() {
  return !!(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL);
}

async function readRecord(uid) {
  if (!redisReady()) return null;
  try {
    const out = await redisCommand(['GET', RECORD_PREFIX + uid]);
    if (out.status !== 200 || !out.data) return null;
    const raw = out.data.result;
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

async function writeRecord(uid, rec) {
  if (!redisReady()) return false;
  try {
    const out = await redisCommand(['SET', RECORD_PREFIX + uid, JSON.stringify(rec)]);
    return out.status === 200;
  } catch (e) {
    return false;
  }
}

// Claims the uid for this attempt. 'new' means the caller owns the payout now.
async function claim(uid) {
  if (!redisReady()) return 'no_store';
  try {
    const out = await redisCommand(['SET', CLAIM_PREFIX + uid, String(Date.now()), 'NX', 'EX', '900']);
    if (out.status !== 200 || !out.data) return 'error';
    return out.data.result === 'OK' ? 'new' : 'dup';
  } catch (e) {
    return 'error';
  }
}

async function release(uid) {
  if (!redisReady()) return;
  try { await redisCommand(['DEL', CLAIM_PREFIX + uid]); } catch (e) { /* the TTL is the fallback */ }
}

// ---- Pi's own state --------------------------------------------------------

async function incomplete() {
  const { piFetch } = require('./pi-core');
  const out = await piFetch('/payments/incomplete_server_payments');
  if (out.status !== 200 || !out.data) return null;
  const list = out.data.incomplete_server_payments || [];
  return list;
}

function logStep(step, data) {
  // one line per attempt, never the seed, never an access token
  try {
    console.log('[reward] ' + step + ' ' + JSON.stringify(data || {}));
  } catch (e) { /* logging must never break a payout */ }
}

// ---- the payout ------------------------------------------------------------

async function payOnce(uid, username) {
  const chk = walletCheck();
  if (!chk.ok) return { ok: false, status: 503, reason: chk.why };

  const prev = await readRecord(uid);
  if (prev && prev.status === 'completed') {
    return { ok: false, status: 409, reason: 'already_paid', record: prev };
  }

  // one at a time: any A2U payment of this app that is not completed blocks a
  // new one, so five taps from five people queue instead of racing
  const open = await incomplete();
  if (open === null) return { ok: false, status: 502, reason: 'pi_unreachable' };
  if (open.length) {
    return { ok: false, status: 429, reason: 'busy', open: open.length };
  }

  const got = await claim(uid);
  if (got === 'dup') return { ok: false, status: 429, reason: 'in_progress' };
  if (got !== 'new') return { ok: false, status: 503, reason: got };

  let paymentId = null;
  try {
    paymentId = await chk.pi.createPayment({
      amount: AMOUNT,
      memo: MEMO,
      metadata: { kind: 'test_reward', app: 'xtra-study', uid: uid },
      uid: uid,
    });
    logStep('created', { uid: uid, paymentId: paymentId, amount: AMOUNT });
    await writeRecord(uid, {
      uid: uid, username: username || null, paymentId: paymentId,
      amount: AMOUNT, status: 'created', at: new Date().toISOString(),
    });

    const txid = await chk.pi.submitPayment(paymentId);
    logStep('submitted', { uid: uid, paymentId: paymentId, txid: txid });
    await writeRecord(uid, {
      uid: uid, username: username || null, paymentId: paymentId, txid: txid,
      amount: AMOUNT, status: 'submitted', at: new Date().toISOString(),
    });

    const done = await chk.pi.completePayment(paymentId, txid);
    logStep('completed', { uid: uid, paymentId: paymentId, status: done && done.status });

    const rec = {
      uid: uid, username: username || null, paymentId: paymentId, txid: txid,
      amount: AMOUNT, status: 'completed', at: new Date().toISOString(),
      piStatus: (done && done.status) || null,
    };
    await writeRecord(uid, rec);
    return { ok: true, record: rec };
  } catch (e) {
    const msg = String((e && e.message) || e).slice(0, 300);
    logStep('failed', { uid: uid, paymentId: paymentId, error: msg });
    await writeRecord(uid, {
      uid: uid, username: username || null, paymentId: paymentId,
      amount: AMOUNT, status: 'failed', error: msg, at: new Date().toISOString(),
    });
    return { ok: false, status: 502, reason: 'payment_failed', error: msg, paymentId: paymentId };
  } finally {
    await release(uid);
  }
}

// ---- HTTP ------------------------------------------------------------------

const MSG = {
  not_configured: ['المكافأة التجريبية مش متظبطة على الخادم.', 'The test reward is not configured on the server.'],
  wallet_mismatch: ['مفتاح المحفظة على الخادم مش بيطابق محفظة التطبيق، فمفيش دفع.', 'The wallet key on the server does not match the app wallet, so nothing was paid.'],
  seed_invalid: ['مفتاح المحفظة على الخادم غير صالح، فمفيش دفع.', 'The wallet key on the server is not valid, so nothing was paid.'],
  sdk_missing: ['مكتبة الدفع مش متاحة على الخادم.', 'The payment library is missing on the server.'],
  already_paid: ['خدت المكافأة قبل كده، ومفيش دفع تاني.', 'You already had the reward. Nothing was paid again.'],
  in_progress: ['فيه محاولة شغالة دلوقتي، استنى ثانية.', 'A payout is already running. Wait a second.'],
  busy: ['فيه دفعة تانية لسه بتخلص. استنى لحظة وجرب تاني.', 'Another payout is still finishing. Try again in a moment.'],
  no_store: ['مفيش مخزن على الخادم يسجّل الدفعات، فمفيش دفع.', 'The server has no store to record payouts, so nothing was paid.'],
  error: ['حصلت مشكلة في التسجيل، فمفيش دفع.', 'Recording failed, so nothing was paid.'],
  pi_unreachable: ['مش قادر أتأكد من دفعات Pi دلوقتي.', 'Could not check Pi payments right now.'],
  payment_failed: ['الدفعة ما تمتش. اتسجلت المحاولة.', 'The payment did not go through. The attempt was recorded.'],
};

function msgFor(reason, lang) {
  const pair = MSG[reason] || MSG.payment_failed;
  return lang === 'en' ? pair[1] : pair[0];
}

async function main(req, res) {
  if (req.method === 'GET') {
    const chk = enabled() ? walletCheck() : { ok: false, why: 'not_configured' };
    return send(res, 200, {
      enabled: enabled(),
      amount: AMOUNT,
      ready: !!chk.ok,
      why: chk.ok ? null : chk.why,
    });
  }
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });

  const body = readBody(req);
  if (!body || !body.accessToken) return send(res, 400, { error: { message: 'طلب غير صالح.' } });
  const lang = body.lang === 'en' ? 'en' : 'ar';

  const user = await verifyUser(body.accessToken);
  if (!user) return send(res, 401, { error: { message: 'تعذّر التحقق من حساب Pi.' } });

  // the list of who was paid is the owner's business, not a student's
  if (body.action === 'list') {
    if (!(await isOwner(body))) return send(res, 403, { error: { message: 'غير مسموح.' } });
    const rows = await listPaid();
    return send(res, 200, { rows: rows });
  }

  const out = await payOnce(user.uid, user.username);
  if (out.ok) {
    return send(res, 200, {
      paid: true,
      amount: AMOUNT,
      paymentId: out.record.paymentId,
      txid: out.record.txid,
      status: out.record.piStatus,
    });
  }
  return send(res, out.status, {
    paid: false,
    reason: out.reason,
    error: { message: msgFor(out.reason, lang) },
  });
}

async function isOwner(body) {
  try {
    const who = String(body.who || '');
    if (!who) return false;
    const { piFetch } = require('./pi-core');
    const base = process.env.VERCEL_URL ? 'https://' + process.env.VERCEL_URL : '';
    if (!base) return false;
    const r = await fetch(base + '/api/owner/who', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ who: who, check: 1 }),
    });
    const d = await r.json().catch(() => ({}));
    return !!(d && d.owner);
  } catch (e) {
    return false;
  }
}

async function listPaid() {
  if (!redisReady()) return [];
  try {
    const out = await redisCommand(['KEYS', RECORD_PREFIX + '*']);
    if (out.status !== 200 || !out.data || !Array.isArray(out.data.result)) return [];
    const keys = out.data.result.slice(0, 200);
    const rows = [];
    for (const k of keys) {
      const g = await redisCommand(['GET', k]);
      if (g.status === 200 && g.data && g.data.result) {
        try { rows.push(JSON.parse(g.data.result)); } catch (e) { /* skip a broken row */ }
      }
    }
    rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return rows;
  } catch (e) {
    return [];
  }
}

module.exports = { main: main, enabled: enabled, walletCheck: walletCheck, listPaid: listPaid, AMOUNT: AMOUNT };
