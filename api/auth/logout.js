// Ends the session on the server (the session record is deleted) and clears the cookie.

const { run, send } = require('../../lib/pi-core');
const auth = require('../../lib/auth-core');

async function main(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  const ended = await auth.endSession(req);
  res.setHeader('set-cookie', auth.clearCookieHeader());
  return send(res, 200, { signedIn: false, ended: ended });
};

/* Anything that throws, including a store that answers with an error, becomes
   one honest answer instead of a wrong one. */
module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
