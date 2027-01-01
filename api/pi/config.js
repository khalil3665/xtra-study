// Public config for the page: which tiers exist, whether the paywall is on,
// and whether payments are wired up at all. No secrets here.
// The network defaults to TESTNET. Mainnet needs PI_SANDBOX=false, written out.

const { run, TIERS, OFFER_LIMIT, offerLeft, serverKey, storeMode, send } = require('../../lib/pi-core');
const validationKey = require('../../lib/validation-key');
/* the A2U test reward rides inside this handler: the project is at Vercel's
   12-function ceiling, so /api/pi/reward is a rewrite to here, the same way
   /api/tts and /api/card ride inside /api/messages. */
const reward = require('../../lib/reward');

async function main(req, res) {
  /* Pi's domain verification: /validation-key.txt is rewritten here with
     __domain_key, because this deployment plan allows only 12 functions and
     they are all in use. The key served depends on the host. */
  if (req.query && req.query.__domain_key) return validationKey.send(req, res);
  if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed' } });
  const tiers = Object.keys(TIERS).filter((k) => !TIERS[k].offer).map((k) => ({
    key: k,
    amount: TIERS[k].amount,
    days: TIERS[k].days,
    memo: TIERS[k].memo,
  }));
  /* عرض الإطلاق بيتقال للأبلكيشن بالعدد الباقي، وبيتقفل لوحده عند ١٠٠ */
  let left = 0;
  try { left = await offerLeft(); } catch (e) { left = 0; }
  const paywall = process.env.PAYWALL_ENABLED === 'true';
  // The network is reported as it is, so nothing in the app or the page can
  // suggest real Pi is being taken while the app is on the test network.
  const sandbox = process.env.PI_SANDBOX !== 'false';
  return send(res, 200, {
    tiers: tiers,
    paywall: paywall,
    launch: {
      key: 'launch',
      amount: TIERS.launch.amount,
      days: TIERS.launch.days,
      limit: OFFER_LIMIT,
      left: left,
      available: paywall && left > 0,
    },
    paymentsReady: !!serverKey(),
    storeReady: storeMode() !== 'none',
    storeMode: storeMode(),
    sandbox: sandbox,
    network: sandbox ? 'testnet' : 'mainnet',
    /* the male/female choice exists only when the Google voice key is on the
       project; without it the page must not offer a choice it cannot keep */
    tts: { google: !!String(process.env.GOOGLE_TTS_API_KEY || '').trim(), voices: ['male', 'female'] },
    /* the test reward exists only where its wallet key is configured. The page
       shows the button only when this says true, so the Mainnet build, which has
       no seed, never shows it at all. */
    reward: { enabled: reward.enabled(), amount: reward.AMOUNT },
  });
};

/* Anything that throws, including a store that answers with an error, becomes
   one honest answer instead of a wrong one. */
module.exports = function handler(req, res) {
  if (req.query && req.query.__reward) return run(res, () => reward.main(req, res));
  return run(res, () => main(req, res));
};
