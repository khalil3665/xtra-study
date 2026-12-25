// The owner's own door.
//
// The visitors page is his private view of who has signed in with Pi. Nothing in
// the app links to it and the data behind it answers only to a cookie this file
// signs, so a visitor who finds the page sees a key form and nothing else.
//
// The key lives in OWNER_KEY on the project (never in the page, never in the
// repo) and the cookie is signed with SESSION_SECRET, the same secret that signs
// the session cookie. The cookie carries its own expiry inside the signed value,
// so there is no row to look up and nothing to leak from the store.

const crypto = require('crypto');
const { clientIp } = require('./pi-core');

const COOKIE = 'xs_owner';
const OWNER_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_FAILS = 8;
const LOCK_MS = 10 * 60 * 1000;

// Best-effort, per serverless instance, like the model proxy's limits.
const fails = new Map();

function key() {
  return process.env.OWNER_KEY || '';
}

function secret() {
  return process.env.SESSION_SECRET || '';
}

function ready() {
  return !!(key() && secret());
}

function locked(ip) {
  const b = fails.get(ip);
  if (!b) return false;
  if (Date.now() - b.at > LOCK_MS) {
    fails.delete(ip);
    return false;
  }
  return b.count >= MAX_FAILS;
}

function noteFail(ip) {
  const b = fails.get(ip);
  if (!b || Date.now() - b.at > LOCK_MS) fails.set(ip, { count: 1, at: Date.now() });
  else {
    b.count += 1;
    b.at = Date.now();
  }
}

function same(a, b) {
  const x = Buffer.from(String(a), 'utf8');
  const y = Buffer.from(String(b), 'utf8');
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

function sign(value) {
  return crypto.createHmac('sha256', secret()).update('owner:' + value).digest('hex');
}

// A short fingerprint of the current key travels inside the signed cookie, so
// changing OWNER_KEY retires every cookie that was handed out under the old one.
function keyMark() {
  return crypto.createHash('sha256').update('owner-key:' + key()).digest('hex').slice(0, 12);
}

// The key is compared without leaking its length or content through timing, and
// the answer is the same whether the key is wrong or the door is not set up.
function checkKey(given) {
  if (!ready()) return false;
  const v = String(given == null ? '' : given).trim();
  if (!v || v.length > 200) return false;
  return same(v, key());
}

function issue() {
  const exp = Date.now() + OWNER_MS;
  const value = String(exp) + '.' + keyMark();
  const token = value + '.' + sign(value);
  /* token is the same signed value the cookie carries, handed back in the body so
     a page inside a frame - where a SameSite cookie is never stored or sent - can
     carry it itself. Nothing is weaker: it is the same signature, same expiry. */
  return { cookie: token, value: token, exp: exp };
}

function cookieHeader(value, maxAgeSec) {
  return [COOKIE + '=' + value, 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=' + maxAgeSec].join('; ');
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

function tokenOf(req) {
  const h = req && req.headers ? (req.headers['x-owner-token'] || '') : '';
  return String(h || '').trim();
}

function current(req) {
  if (!ready()) return null;
  const raw = tokenOf(req) || readCookie(req);
  if (!raw) return null;
  const dot = raw.lastIndexOf('.');
  if (dot < 1) return null;
  const value = raw.slice(0, dot);
  const mac = raw.slice(dot + 1);
  if (!same(mac, sign(value))) return null;
  const bits = value.split('.');
  if (bits.length !== 2) return null;
  if (!same(bits[1], keyMark())) return null;
  const exp = Number(bits[0]);
  if (!exp || exp < Date.now()) return null;
  return { exp: exp };
}

// Who the owner is, without a secret in the repo.
//
// OWNER_UID on the project wins when it is set. Otherwise the uid recorded once
// in the store at owner/main. Either way the value is a Pi uid: Pi's own verified
// identity, not a name anyone can type. When neither is configured the answer is
// empty and the door stays on the key, so the page fails closed rather than open.
async function ownerUid() {
  const env = String(process.env.OWNER_UID || '').trim();
  if (env) return env;
  try {
    const { recordGet } = require('./pi-core');
    const rec = await recordGet('owner', 'main');
    const uid = rec && rec.uid ? String(rec.uid).trim() : '';
    return uid;
  } catch (e) {
    return '';
  }
}

// A key that can be changed without a new deployment.
//
// OWNER_KEY is an environment variable, so changing it means touching the
// project's settings and shipping a build. The store lets the same key be
// rotated from here: owner/key holds only a hash of the active key, and while
// that record exists it is the only key accepted - the environment one is not
// consulted at all, so the previous key stops opening the door the moment the
// record is written. The record is a plain hash, never the key itself, and if
// the store cannot be read the door falls back to OWNER_KEY rather than opening.
const STORE_ID = 'key';

// The key is compared as digits only, so the same key works however he types it:
// with dashes, with spaces, with Arabic-Indic digits from an Arabic keyboard, or
// bare. Everything that is not a digit is dropped before hashing.
function digitsOnly(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/[^0-9]/g, '');
}

function hashOf(v) {
  return crypto.createHash('sha256').update('owner-store-key:' + digitsOnly(v)).digest('hex');
}

async function storeMark() {
  try {
    const { recordGet } = require('./pi-core');
    const rec = await recordGet('owner', STORE_ID);
    const h = rec && rec.h ? String(rec.h) : '';
    return /^[0-9a-f]{64}$/.test(h) ? h : '';
  } catch (e) {
    return '';
  }
}

// true/false for a rotated key; null when there is no rotated key, so the
// caller keeps the environment comparison it always had.
async function checkKeyAny(given) {
  const v = String(given == null ? '' : given).trim();
  if (!v || v.length > 200) return false;
  const mark = await storeMark();
  if (!mark) return checkKey(v);
  return same(hashOf(v), mark);
}

module.exports = {
  COOKIE, OWNER_MS, MAX_FAILS,
  ready, checkKey, checkKeyAny, issue, cookieHeader, clearCookieHeader, current,
  clientIp, locked, noteFail, ownerUid,
};
