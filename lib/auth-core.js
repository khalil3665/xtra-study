// Email accounts and sessions for XTRA STUDY.
// Passwords are hashed with scrypt and a per-account salt; the plain password is
// never stored, never logged, and never sent back anywhere. Sessions are random
// ids kept in the same store as everything else, so signing out can delete one
// on the server rather than only asking the browser to forget it.

const crypto = require('crypto');
const {
  storeMode, getEntitlement, ensureEntitlement,
  recordGet, recordCreate, recordSave, recordDelete,
} = require('./pi-core');

const COOKIE = 'xs_session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_FAILS = 8;
const LOCK_MS = 10 * 60 * 1000;
const MIN_PASSWORD = 8;

function secret() {
  return process.env.SESSION_SECRET || '';
}

function ready() {
  return !!secret() && storeMode() !== 'none';
}

function normalizeEmail(v) {
  return String(v == null ? '' : v).trim().toLowerCase().slice(0, 254);
}

function validEmail(v) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
}

// The record id is a hash of the email, so the address itself is not a file name.
function accountId(email) {
  return crypto.createHash('sha256').update('xtra:' + normalizeEmail(email)).digest('hex').slice(0, 32);
}

function accountUid(id) {
  return 'em_' + id;
}

function newSalt() {
  return crypto.randomBytes(16).toString('hex');
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}

function checkPassword(password, rec) {
  if (!rec || !rec.salt || !rec.hash) return false;
  let got;
  try {
    got = Buffer.from(hashPassword(password, rec.salt), 'hex');
  } catch (e) {
    return false;
  }
  const want = Buffer.from(String(rec.hash), 'hex');
  if (got.length !== want.length) return false;
  return crypto.timingSafeEqual(got, want);
}

// ---- accounts -------------------------------------------------------------

async function createAccount(email, password) {
  const mail = normalizeEmail(email);
  const id = accountId(mail);
  const salt = newSalt();
  const rec = {
    id: id,
    kind: 'email',
    entUid: accountUid(id),
    email: mail,
    salt: salt,
    hash: hashPassword(password, salt),
    fails: 0,
    created: new Date().toISOString(),
  };
  const out = await recordCreate('accounts', id, rec);
  if (out === 'created') await ensureEntitlement(accountUid(id));
  return out;
}

async function findAccount(email) {
  return recordGet('accounts', accountId(email));
}

// Failure counting lives in the account record itself, so both stores behave the same.
function locked(rec) {
  return !!(rec && rec.fails >= MAX_FAILS && rec.lastFail && Date.now() - rec.lastFail < LOCK_MS);
}

async function noteFailure(rec) {
  if (!rec) return;
  const next = Object.assign({}, rec, { fails: (Number(rec.fails) || 0) + 1, lastFail: Date.now() });
  await recordSave('accounts', rec.id, next);
}

async function clearFailures(rec) {
  if (!rec || !rec.fails) return;
  const next = Object.assign({}, rec, { fails: 0, lastFail: 0 });
  await recordSave('accounts', rec.id, next);
}

// ---- sessions -------------------------------------------------------------

function newSessionId() {
  return crypto.randomBytes(18).toString('hex');
}

function sign(value) {
  return crypto.createHmac('sha256', secret()).update(value).digest('hex');
}

// A session remembers which kind of account it belongs to (email or Pi) and which
// entitlement record answers for it, so one /me endpoint serves both.
async function startSession(rec) {
  const sid = newSessionId();
  const exp = Date.now() + SESSION_MS;
  const row = {
    id: sid,
    uid: rec.id,
    kind: rec.kind || 'email',
    email: rec.email || '',
    username: rec.username || null,
    entUid: rec.entUid || accountUid(rec.id),
    exp: exp,
  };
  const ok = await recordCreate('sessions', sid, row);
  if (ok !== 'created') return null;
  return { cookie: cookieValue(sid), exp: exp };
}

function cookieValue(sid) {
  return sid + '.' + sign(sid);
}

function cookieHeader(value, maxAgeSec) {
  const bits = [COOKIE + '=' + value, 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=' + maxAgeSec];
  return bits.join('; ');
}

function clearCookieHeader() {
  return COOKIE + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
}

function readCookie(req) {
  const raw = req && req.headers ? req.headers.cookie : '';
  if (!raw) return '';
  const parts = String(raw).split(';');
  for (const part of parts) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return '';
}

// Returns the session record only when the signature checks out and the stored
// session still exists and has not expired.
async function currentSession(req) {
  const raw = readCookie(req);
  if (!raw) return null;
  const dot = raw.lastIndexOf('.');
  if (dot < 1) return null;
  const sid = raw.slice(0, dot);
  const mac = raw.slice(dot + 1);
  const want = sign(sid);
  const a = Buffer.from(mac, 'utf8');
  const b = Buffer.from(want, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const rec = await recordGet('sessions', sid);
  if (!rec || !rec.exp || rec.exp < Date.now()) return null;
  return rec;
}

async function endSession(req) {
  const rec = await currentSession(req);
  if (!rec) return false;
  await recordDelete('sessions', rec.id);
  return true;
}

// The entitlement that answers for a session: the Pi uid for a Pi account, the
// account id for an email account.
async function sessionEntitlement(sess) {
  try {
    const uid = (sess && sess.entUid) || accountUid(sess && sess.uid);
    return await getEntitlement(uid);
  } catch (e) {
    return { configured: false, active: false, expiresAt: null };
  }
}

async function accountEntitlement(id) {
  try {
    return await getEntitlement(accountUid(id));
  } catch (e) {
    return { configured: false, active: false, expiresAt: null };
  }
}

module.exports = {
  COOKIE, SESSION_MS, MIN_PASSWORD, MAX_FAILS, LOCK_MS,
  ready, secret, normalizeEmail, validEmail, accountId, accountUid,
  hashPassword, checkPassword,
  createAccount, findAccount, locked, noteFailure, clearFailures,
  startSession, cookieHeader, clearCookieHeader, currentSession, endSession,
  accountEntitlement, sessionEntitlement,
};
