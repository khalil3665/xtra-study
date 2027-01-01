// Email accounts and sessions for XTRA STUDY.
// Passwords are hashed with scrypt and a per-account salt; the plain password is
// never stored, never logged, and never sent back anywhere. Sessions are random
// ids kept in the same store as everything else, so signing out can delete one
// on the server rather than only asking the browser to forget it.

const crypto = require('crypto');
const {
  storeMode, getEntitlement, ensureEntitlement,
  recordGet, recordCreate, recordSave, recordDelete, recordList, redisCommand,
} = require('./pi-core');
const people = require('./people');
const visits = require('./visits');

const COOKIE = 'xs_session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_FAILS = 8;
const LOCK_MS = 10 * 60 * 1000;
const MIN_PASSWORD = 8;
const MAX_SESSIONS = 10;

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

// Unknown emails used to answer faster than known ones (no scrypt to run), which
// let anyone test which addresses have an account. This burns the same work.
const DUMMY = { salt: '00000000000000000000000000000000', hash: crypto.randomBytes(32).toString('hex') };
function dummyCheck(password) {
  try { checkPassword(password, DUMMY); } catch (e) { /* only the time matters */ }
  return false;
}

// A recovery code is the way back into an account when the password is gone.
// There is no email delivery in this app, so the only honest reset is a code the
// student is shown once, at signup, and keeps. Only its hash is stored.
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE_GROUPS = 4;
const CODE_GROUP_LEN = 4;

function newRecoveryCode() {
  const buf = crypto.randomBytes(CODE_GROUPS * CODE_GROUP_LEN);
  let out = '';
  for (let i = 0; i < buf.length; i++) out += CODE_ALPHABET[buf[i] % CODE_ALPHABET.length];
  const parts = [];
  for (let i = 0; i < CODE_GROUPS; i++) parts.push(out.slice(i * CODE_GROUP_LEN, (i + 1) * CODE_GROUP_LEN));
  return parts.join('-');
}

function normalizeCode(v) {
  return String(v == null ? '' : v).toUpperCase().replace(/[^0-9A-Z]/g, '');
}

function hashCode(code, salt) {
  return crypto.scryptSync(normalizeCode(code), salt, 32).toString('hex');
}

function checkRecovery(code, rec) {
  if (!rec || !rec.recSalt || !rec.recHash) return false;
  const given = normalizeCode(code);
  if (given.length < 8) return false;
  let got;
  try {
    got = Buffer.from(hashCode(given, rec.recSalt), 'hex');
  } catch (e) {
    return false;
  }
  const want = Buffer.from(String(rec.recHash), 'hex');
  if (got.length !== want.length) return false;
  return crypto.timingSafeEqual(got, want);
}

// ---- accounts -------------------------------------------------------------

async function createAccount(email, password) {
  const mail = normalizeEmail(email);
  const id = accountId(mail);
  const salt = newSalt();
  const code = newRecoveryCode();
  const recSalt = newSalt();
  const rec = {
    id: id,
    kind: 'email',
    entUid: accountUid(id),
    email: mail,
    salt: salt,
    hash: hashPassword(password, salt),
    recSalt: recSalt,
    recHash: hashCode(code, recSalt),
    fails: 0,
    created: new Date().toISOString(),
  };
  const out = await recordCreate('accounts', id, rec);
  if (out === 'created') await ensureEntitlement(accountUid(id));
  return { out: out, code: out === 'created' ? code : null };
}

// Sets a new password on an account record and returns the saved record.
async function setPassword(rec, password) {
  const salt = newSalt();
  const next = Object.assign({}, rec, {
    salt: salt,
    hash: hashPassword(password, salt),
    fails: 0,
    lastFail: 0,
    passwordChanged: new Date().toISOString(),
  });
  const ok = await recordSave('accounts', rec.id, next);
  return ok ? next : null;
}

// A fresh recovery code for an account that is still signed in: the old one is
// replaced, so a code that leaked stops working the moment a new one is made.
async function issueRecovery(rec) {
  const code = newRecoveryCode();
  const recSalt = newSalt();
  const next = Object.assign({}, rec, { recSalt: recSalt, recHash: hashCode(code, recSalt) });
  const ok = await recordSave('accounts', rec.id, next);
  return ok ? code : null;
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
/* The attribution token. Not a session and not a login: it names the account for
   the one thing that needs a name outside a cookie — the owner's usage counts —
   and it is signed with the same server secret, so it cannot be made up. */
function whoToken(uid, ms) {
  const id = String(uid || '').slice(0, 64);
  if (!id || !secret()) return '';
  const now = Date.now();
  const exp = now + (ms || 30 * 24 * 60 * 60 * 1000);
  const body = Buffer.from(id + '|' + exp + '|' + now, 'utf8').toString('base64url');
  const mac = crypto.createHmac('sha256', secret()).update('who:' + body).digest('base64url');
  return body + '.' + mac;
}

function whoInfo(token) {
  try {
    const raw = String(token || '');
    const dot = raw.lastIndexOf('.');
    if (dot < 1) return null;
    const body = raw.slice(0, dot);
    const mac = raw.slice(dot + 1);
    const want = crypto.createHmac('sha256', secret()).update('who:' + body).digest('base64url');
    const a = Buffer.from(mac, 'utf8');
    const b = Buffer.from(want, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const text = Buffer.from(body, 'base64url').toString('utf8');
    const bits = text.split('|');
    const uid = bits[0] || '';
    const exp = Number(bits[1]);
    const iat = Number(bits[2]) || 0;
    if (!uid || !exp || exp < Date.now()) return null;
    return { uid: uid, exp: exp, iat: iat };
  } catch (e) {
    return null;
  }
}
function whoRead(token) {
  const info = whoInfo(token);
  return info ? info.uid : '';
}

/* Signing out has to end the token too, or a token copied off the device would
   outlive the session it belongs to. One small key per account holds the moment
   of the last sign-out; a token minted before it is refused. It lives as long as
   the longest token could. */
function killKey(uid) {
  return 'xtra:whokill:' + String(uid || '').slice(0, 64);
}
async function killTokens(uid) {
  if (!uid || storeMode() !== 'redis') return false;
  try {
    const out = await redisCommand(['SET', killKey(uid), String(Date.now()), 'EX', String(31 * 24 * 60 * 60)]);
    return !!out && out.status === 200;
  } catch (e) {
    return false;
  }
}
async function whoKilled(uid, iat) {
  if (!uid || storeMode() !== 'redis') return false;
  try {
    const out = await redisCommand(['GET', killKey(uid)]);
    const at = Number(out && out.data && out.data.result) || 0;
    return at > 0 && Number(iat || 0) < at;
  } catch (e) {
    /* a store that will not answer is not proof of a sign-out */
    return false;
  }
}
/* The token, verified and not signed out. Empty means nobody. */
async function whoValid(token) {
  const info = whoInfo(token);
  if (!info) return '';
  if (await whoKilled(info.uid, info.iat)) return '';
  return info.uid;
}

/* Whose request is this? The cookie answers it when the cookie travels; inside
   PiNet's frame it does not, so the page carries the signed token instead. The
   token is verified here, on the server, on every call — a forged or expired one
   resolves to nobody, exactly like no cookie at all. */
async function accountFrom(req, body) {
  try {
    const sess = await currentSession(req);
    if (sess) {
      const uid = String(sess.entUid || sess.uid || '');
      /* acct is the key the account's own records are stored under; uid is the
         identifier exam records have always used */
      const acct = String(sess.entUid || (sess.uid ? accountUid(sess.uid) : ''));
      if (uid) return { uid: uid, acct: acct, sess: sess, via: 'cookie' };
    }
  } catch (e) { /* fall through to the token */ }
  const raw = body && typeof body === 'object' ? body.who : '';
  const uid = await whoValid(raw);
  /* the token is minted from the account's record key, so it already is one */
  if (uid) return { uid: uid, acct: uid, sess: null, via: 'token' };
  return null;
}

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
    rec: rec.recHash ? 1 : 0,
    exp: exp,
  };
  /* the store forgets the session by itself when it expires (Redis), so signed-out
     and abandoned sessions never pile up */
  const ok = await recordCreate('sessions', sid, row, Math.ceil(SESSION_MS / 1000));
  if (ok !== 'created') return null;
  if ((rec.kind || 'email') === 'email') {
    try { await trackSession(rec.id, sid, exp); } catch (e) { /* the session itself is already valid */ }
  }
  return { cookie: cookieValue(sid), exp: exp, sid: sid };
}

// An email account remembers its live sessions (newest last, at most MAX_SESSIONS),
// so a password change can end the others and an account cannot hold unlimited
// sessions open. The account is re-read here: the record handed in by a caller can
// be a step behind, and saving it whole would undo a change made a moment ago.
async function trackSession(accountId, sid, exp) {
  const fresh = await recordGet('accounts', accountId);
  if (!fresh) return;
  const now = Date.now();
  let list = (Array.isArray(fresh.sids) ? fresh.sids : []).filter(function (x) { return x && x.id && x.exp > now; });
  list.push({ id: sid, exp: exp });
  const drop = list.length > MAX_SESSIONS ? list.slice(0, list.length - MAX_SESSIONS) : [];
  list = list.slice(-MAX_SESSIONS);
  await recordSave('accounts', accountId, Object.assign({}, fresh, { sids: list }));
  for (const d of drop) { try { await recordDelete('sessions', d.id); } catch (e) { /* it expires on its own */ } }
}

/* Deletes an account and everything the app holds about it: its sessions, its
   subscription record, its saved exam scores, the account record itself, and its
   row in the owner's list. It then reads the two records back, so the answer to
   the student is the truth rather than an intention. */
async function deleteAccount(sess) {
  const uid = String((sess && (sess.entUid || sess.uid)) || '');
  let id = String((sess && sess.uid) || '');
  const removed = { sessions: 0, account: 0, subscription: 0, scores: 0, list: 0 };
  let rec = null;
  if (id) { try { rec = await recordGet('accounts', id); } catch (e) { rec = null; } }
  /* A session names the account record directly. A signed token names the record
     key instead (em_<id> for an email account, the Pi uid for a Pi account), so
     the record it points at has to be found before anything can be deleted. */
  if (!rec && uid) {
    const tries = [];
    if (uid.indexOf('em_') === 0) tries.push(uid.slice(3));
    tries.push('pi_' + uid);
    for (const cand of tries) {
      let got = null;
      try { got = await recordGet('accounts', cand); } catch (e) { got = null; }
      if (got) { rec = got; id = cand; break; }
    }
  }
  const sids = {};
  if (sess && sess.id) sids[String(sess.id)] = 1;
  if (rec && Array.isArray(rec.sids)) rec.sids.forEach(function (x) { if (x && x.id) sids[String(x.id)] = 1; });
  for (const sid of Object.keys(sids)) {
    try { await recordDelete('sessions', sid); removed.sessions++; } catch (e) { /* it expires on its own */ }
  }
  if (uid) {
    try { await recordDelete('ent', uid); removed.subscription++; } catch (e) { /* nothing stored */ }
    try { await recordDelete('exams', uid); removed.scores++; } catch (e) { /* nothing stored */ }
    try { await recordDelete('prefs', uid); } catch (e) { /* nothing stored */ }
    try { await recordDelete('qrev', uid); } catch (e) { /* nothing stored */ }
  }
  /* the temporary grading sheet holds the questions taken from his own material,
     so it goes with the account rather than waiting out its seven days */
  if (uid) {
    try {
      const ids = await recordList('papers', 200);
      let gone = 0;
      for (const pid of ids) {
        let paper = null;
        try { paper = await recordGet('papers', pid); } catch (e) { continue; }
        if (!paper || String(paper.uid) !== String(uid)) continue;
        try { await recordDelete('papers', pid); gone++; } catch (e) { /* the sweep drops it later */ }
      }
      removed.papers = gone;
    } catch (e) { /* the sweep drops expired sheets anyway */ }
  }
  if (id) { try { await recordDelete('accounts', id); removed.account++; } catch (e) { /* below */ } }
  try { if (await people.forget(uid)) removed.list = 1; } catch (e) { /* the list is best effort */ }
  /* the owner's sign-in list names him, so his row leaves with the account */
  try { if (await visits.forget(uid)) removed.visit = 1; } catch (e) { /* it is best effort too */ }

  const leftAccount = id ? await recordGet('accounts', id).catch(function () { return null; }) : null;
  const leftSub = uid ? await recordGet('ent', uid).catch(function () { return null; }) : null;
  return { ok: !leftAccount && !leftSub, removed: removed };
}

// Ends every session of an account except keepSid (the one making the change).
async function revokeSessions(accountId, keepSid) {
  const fresh = await recordGet('accounts', accountId);
  if (!fresh) return 0;
  const list = Array.isArray(fresh.sids) ? fresh.sids : [];
  let ended = 0;
  const kept = [];
  for (const x of list) {
    if (!x || !x.id) continue;
    if (keepSid && x.id === keepSid) { kept.push(x); continue; }
    try { await recordDelete('sessions', x.id); ended++; } catch (e) { kept.push(x); }
  }
  await recordSave('accounts', accountId, Object.assign({}, fresh, { sids: kept }));
  return ended;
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
    /* جلسة الحساب وجلسة Pi ممكن يكونوا لنفس الشخص بمعرّفين مختلفين، والدفعة
       بتتسجل على معرّف Pi. الأول كان بيتسأل على معرّف واحد بس، فاللي دفع كان
       بيتقال له إن مفيش اشتراك. بنسأل على الاتنين وناخد الساري (أو الأبعد). */
    const ids = [];
    const push = (v) => { const x = String(v || ''); if (x && ids.indexOf(x) < 0) ids.push(x); };
    push(sess && sess.entUid);
    if (sess && sess.uid) { push(accountUid(sess.uid)); push(sess.uid); }
    let best = null;
    for (let i = 0; i < ids.length; i++) {
      const ent = await getEntitlement(ids[i]);
      if (ent && ent.configured === false) return ent;
      if (ent && ent.active) {
        if (!best || (Number(ent.expiresAt) || 0) > (Number(best.expiresAt) || 0)) best = ent;
      } else if (!best) best = ent;
    }
    return best || { configured: false, active: false, expiresAt: null };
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
  whoToken, whoRead, whoInfo, whoValid, killTokens, accountFrom,
  COOKIE, SESSION_MS, MIN_PASSWORD, MAX_FAILS, LOCK_MS,
  ready, secret, normalizeEmail, validEmail, accountId, accountUid,
  hashPassword, checkPassword,
  newRecoveryCode, normalizeCode, hashCode, checkRecovery, issueRecovery, setPassword,
  createAccount, findAccount, locked, noteFailure, clearFailures,
  startSession, revokeSessions, dummyCheck, MAX_SESSIONS, cookieHeader, clearCookieHeader, currentSession, endSession, deleteAccount,
  accountEntitlement, sessionEntitlement,
};
