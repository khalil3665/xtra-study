// Public config for the page: which tiers exist, whether the paywall is on,
// and whether payments are wired up at all. No secrets here.

const { TIERS, serverKey, storeMode, send } = require('../../lib/pi-core');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed' } });
  const tiers = Object.keys(TIERS).map((k) => ({
    key: k,
    amount: TIERS[k].amount,
    days: TIERS[k].days,
    memo: TIERS[k].memo,
  }));
  return send(res, 200, {
    tiers: tiers,
    paywall: process.env.PAYWALL_ENABLED === 'true',
    paymentsReady: !!serverKey(),
    storeReady: storeMode() !== 'none',
    storeMode: storeMode(),
    sandbox: process.env.PI_SANDBOX === 'true',
  });
};
