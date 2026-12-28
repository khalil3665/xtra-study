// The Pi domain-verification key, served per host from this one deployment.
//
// Pi asks every app domain to answer /validation-key.txt with that app's own
// key. Both XTRA STUDY apps are built from this one repo, so the answer can no
// longer be a single static file: the Testnet app (xtra-study.vercel.app) must
// keep the key it was already verified with, while the Mainnet app
// (xtra-study-mainnet.vercel.app) has to serve its own. Every other host,
// preview deployments included, gets the Testnet key, so nothing that is
// already verified changes.
//
// The keys are public by design: the Pi portal fetches them from the site
// root. PI_VALIDATION_KEY_TESTNET and PI_VALIDATION_KEY_MAINNET override the
// values below without a code change, and PI_MAINNET_HOSTS (comma separated)
// adds hosts that should serve the Mainnet key, for a future custom domain.

const TESTNET_KEY =
  'b2174649798eb08aef01e5ff622d5c505cfa45033952269afa2a1bafc57e5b19888e4e4fabc82f774b289fdeae98a2b3e1556d341ef6d6fde7c343de6214bddc';
const MAINNET_KEY =
  '366bc75c78c72d7de81f8718967a2503f2e1f450c8b35e6adac50a5f573ab8f5b3e015ba183654cbe8319c5ac604ef076dc1f6d6302e2eaf6c485dbb4e70a5b1';

function hostOf(req) {
  const raw = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '');
  return raw.split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
}

function isMainnetHost(host) {
  const extra = String(process.env.PI_MAINNET_HOSTS || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (extra.indexOf(host) !== -1) return true;
  // The Mainnet project and its own preview deployments.
  return host === 'xtra-study-mainnet.vercel.app'
    || host.indexOf('xtra-study-mainnet-') === 0
    || host.indexOf('xtra-study-mainnet.') === 0;
}

module.exports = function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('Allow', 'GET, HEAD');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.end('Method not allowed\n');
  }
  const mainnet = isMainnetHost(hostOf(req));
  const override = mainnet ? process.env.PI_VALIDATION_KEY_MAINNET : process.env.PI_VALIDATION_KEY_TESTNET;
  const key = String(override || '').trim() || (mainnet ? MAINNET_KEY : TESTNET_KEY);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  // The trailing newline is part of the format Pi expects.
  res.end(key + '\n');
};
