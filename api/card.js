// بطاقة الملخص كرابط قصير.
//
// الرابط بيعيش ٢٤ ساعة في نفس الـRedis اللي التطبيق شغال عليه، وبينتهي لوحده:
// المفتاح بيتكتب بـTTL، فمفيش أي مهمة تنضيف ومفيش صف بيفضل بعد وقته. اللي
// بيتخزن هو الصورة بس — مفيش اسم، ولا حساب، ولا IP، ولا عنوان. عنوان الصفحة
// نفسه عام ومكتوب في الكود، فمفيش أي نص من ملخص الطالب بيتخزن على السيرفر.
//
// الحدود: أقصى حجم للصورة ٦٠٠ كيلوبايت، و١٢ لينك في الساعة من نفس الجهاز.
// أي طلب فوق الحد بيرجع رفضًا بالعربي، مش خطأ.

const crypto = require('crypto');
const { run, send, readBody, clientIp, limiterHit, recordGet, recordSave } = require('../lib/pi-core');

const MAX_BYTES = 600 * 1024;
const PER_HOUR = 12;
const HOUR_MS = 60 * 60 * 1000;
const TTL_SEC = 24 * 60 * 60;
const BASE = 'https://xtra-study.vercel.app';

const TITLE_AR = 'ملخص من XTRA STUDY';
const TITLE_EN = 'A summary from XTRA STUDY';
const DESC_AR = 'لخّص منهجك وامتحن نفسك — XTRA STUDY';
const DESC_EN = 'Summarise your syllabus, test yourself — XTRA STUDY';

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* الصورة بتوصل data URL من الصفحة؛ بنفصل النوع عن البيانات ونتأكد إنها صورة */
function parseDataUrl(v) {
  const s = String(v || '');
  const m = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(s);
  if (!m) return null;
  const b64 = m[2].replace(/\s+/g, '');
  const bytes = Math.floor(b64.length * 3 / 4);
  if (!b64 || bytes > MAX_BYTES) return null;
  return { ct: m[1] === 'image/jpg' ? 'image/jpeg' : m[1], b64: b64, bytes: bytes };
}

async function create(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: { message: 'Method not allowed' } });
  const ip = clientIp(req);
  const used = limiterHit('card', ip, HOUR_MS);
  if (used > PER_HOUR) {
    return send(res, 429, { error: { message: 'عملت لينكات كتير من الجهاز ده في ساعة. استنى شوية وجرّب تاني — أو خد سكرين شوت للكارت.' } });
  }
  const body = readBody(req);
  const img = parseDataUrl(body && body.img);
  if (!img) {
    return send(res, 400, { error: { message: 'الصورة كبيرة أو مش صورة. أقصى حجم ٦٠٠ كيلوبايت — جرّب تاني، أو خد سكرين شوت.' } });
  }
  const id = crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, '').slice(0, 10);
  const okSave = await recordSave('card', id, { ct: img.ct, b64: img.b64, at: Date.now() }, TTL_SEC);
  if (!okSave) return send(res, 502, { error: { message: 'مش قادر أحفظ اللينك دلوقتي. جرّب تاني، أو خد سكرين شوت.' } });
  return send(res, 200, { id: id, url: BASE + '/s/' + id, expiresIn: TTL_SEC });
}

async function image(req, res, id) {
  const rec = await recordGet('card', id);
  if (!rec || !rec.b64) return send(res, 404, { error: { message: 'اللينك ده انتهى أو مش موجود.' } });
  let buf;
  try { buf = Buffer.from(String(rec.b64), 'base64'); } catch (e) { return send(res, 500, { error: { message: 'مش قادر أقرأ الصورة.' } }); }
  res.setHeader('content-type', rec.ct || 'image/jpeg');
  res.setHeader('cache-control', 'public, max-age=3600');
  res.setHeader('content-length', String(buf.length));
  res.statusCode = 200;
  res.end(buf);
}

async function page(req, res, id) {
  const rec = await recordGet('card', id);
  const ar = !/^(en)\b/i.test(String((req.headers && req.headers['accept-language']) || 'ar'));
  const title = ar ? TITLE_AR : TITLE_EN;
  const desc = ar ? DESC_AR : DESC_EN;
  const imgUrl = BASE + '/s/' + esc(id) + '.jpg';
  const live = !!(rec && rec.b64);
  const html = '<!doctype html><html lang="' + (ar ? 'ar' : 'en') + '" dir="' + (ar ? 'rtl' : 'ltr') + '"><head>' +
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
    '<meta name="robots" content="noindex,nofollow,noarchive">' +
    '<title>' + esc(title) + '</title>' +
    '<meta name="description" content="' + esc(desc) + '">' +
    '<meta property="og:type" content="website">' +
    '<meta property="og:site_name" content="XTRA STUDY">' +
    '<meta property="og:title" content="' + esc(title) + '">' +
    '<meta property="og:description" content="' + esc(desc) + '">' +
    '<meta property="og:url" content="' + BASE + '/s/' + esc(id) + '">' +
    (live ? '<meta property="og:image" content="' + imgUrl + '">' +
      '<meta property="og:image:type" content="image/jpeg">' +
      '<meta property="og:image:width" content="1080">' +
      '<meta property="og:image:height" content="1350">' +
      '<meta name="twitter:card" content="summary_large_image">' +
      '<meta name="twitter:image" content="' + imgUrl + '">' : '') +
    '<link href="/vendor/fonts/cairo.css" rel="stylesheet">' +
    '<style>body{margin:0;background:#0b0916;color:#fff;font-family:Cairo,system-ui,sans-serif;min-height:100vh;padding:16px 14px 28px}'
    + '.wrap{max-width:760px;margin:0 auto}.brand{font-weight:800;direction:ltr;font-size:15px;margin-bottom:10px}'
    + '.brand b{color:#ffd66b}img{width:100%;height:auto;border-radius:16px;display:block;background:#1a1636}'
    + '.note{font-size:13px;line-height:1.8;opacity:.9;margin:12px 0}.row{display:flex;gap:10px;flex-wrap:wrap}'
    + '.btn{flex:1 1 150px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:14px;padding:13px 16px;'
    + 'font:inherit;font-weight:800;font-size:15px;text-decoration:none;background:#fff;color:#2b1c8f}'
    + '.btn.ghost{background:rgba(255,255,255,.14);color:#fff;border:1px solid rgba(255,255,255,.35)}'
    + '.gone{background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.3);border-radius:16px;padding:16px;font-size:14px;line-height:1.8}</style>' +
    '</head><body><div class="wrap"><div class="brand">XTRA <b>STUDY</b></div>' +
    (live
      ? '<img src="' + imgUrl + '" alt="' + esc(title) + '">' +
        '<p class="note">' + (ar ? 'اللينك ده مؤقت: الصورة محفوظة ٢٤ ساعة وبعدها بتتمسح لوحدها.' : 'This link is temporary: the image is kept for 24 hours and then deleted automatically.') + '</p>' +
        '<div class="row"><a class="btn" href="' + imgUrl + '" download="xtra-study-summary.jpg">' + (ar ? 'حفظ الصورة' : 'Save the image') + '</a>' +
        '<a class="btn ghost" href="/">' + (ar ? 'افتح التطبيق' : 'Open the app') + '</a></div>'
      : '<div class="gone">' + (ar ? 'اللينك ده انتهى أو مش موجود. اللينكات بتعيش ٢٤ ساعة بس — اعمل لينك جديد من التطبيق.' : 'This link has expired or does not exist. Links live for 24 hours only — make a new one from the app.') + '</div>') +
    '</div></body></html>';
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.statusCode = 200;
  res.end(html);
}

async function main(req, res) {
  const q = (req.query && typeof req.query === 'object') ? req.query : {};
  const id = String((q && (q.id || q.page)) || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
  if (req.method === 'POST') return create(req, res);
  if (q && q.id) return image(req, res, id);
  if (q && q.page) return page(req, res, id);
  return send(res, 404, { error: { message: 'Not found' } });
}

module.exports = function handler(req, res) { return run(res, () => main(req, res)); };
