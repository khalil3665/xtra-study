// Ends the session on the server (the session record is deleted) and clears the cookie.

const { send } = require('../../lib/pi-core');
const auth = require('../../lib/auth-core');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  const ended = await auth.endSession(req);
  res.setHeader('set-cookie', auth.clearCookieHeader());
  return send(res, 200, { signedIn: false, ended: ended });
};
