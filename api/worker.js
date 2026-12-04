// Ninjink leaderboard API (Cloudflare Worker + D1 binding DB). Deployed by tools/api_deploy.py.
// Stage 1: a username is claimed once and the browser keeps a secret key for it.
// Stage 2: the name can be kept with an email address (a 6-digit code, sent through Resend) or a Google account,
// and then signed in to on another device (each device gets its own key). Emails and Google ids are stored only
// as an HMAC with the PEPPER secret, so the database never holds the address itself.
// Settings: FLOORS (JSON: level fingerprint → fastest believable ms), GOOGLE_CLIENT_ID (var), PEPPER and
// RESEND_API_KEY (secrets), MAIL_FROM (var, optional).
const J = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: {
  'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store' } });
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'content-type,x-ninjink-key', 'access-control-max-age': '86400' };

const NAME_RE = /^[A-Za-z0-9_א-ת]{3,16}$/;
const LEVEL_RE = /^[0-9a-f]{8}$/;
const RESERVED = ['admin', 'moderator', 'ninjink', 'official', 'support'];
// Always rude, wherever they appear in the name (digits mapped to letters, _ removed, repeats squeezed).
const BLOCK = ['fuck', 'shit', 'cunt', 'bitch', 'nigg', 'faggot', 'nazi', 'hitler', 'porn', 'penis', 'vagin',
  'whore', 'slut', 'kike', 'retard', 'pussy', 'jizz', 'wank', 'dildo', 'sexy',
  'זונה', 'שרמוט', 'כוסאמ', 'מניאק', 'נאצי', 'היטלר'];
// Rude only as a word of their own ("Big_Dick", "dick1"), so "Dickens", "Hancock", "Grape" and "Sussex" pass.
// Words are split at _, digits and lower→Upper case changes.
const WORDS = ['dick', 'cock', 'sex', 'anus', 'rape', 'boob', 'boobs', 'fag', 'tits', 'ass', 'kkk', 'כוס', 'זין'];
const leet = s => s.toLowerCase().replace(/_/g, '').replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e')
  .replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't').replace(/8/g, 'b').replace(/(.)\1+/g, '$1');
const words = s => s.split(/_+|[0-9]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean).map(w => w.toLowerCase());
export function nameProblem(name) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return 'Use 3–16 letters, numbers or _';
  const lc = name.toLowerCase(), l = leet(name);
  if (RESERVED.some(r => lc.includes(r))) return 'That name is reserved';
  if (BLOCK.some(b => l.includes(b) || lc.includes(b))) return 'Please pick a different name';
  if (words(name).some(w => WORDS.includes(w) || WORDS.includes(leet(w))) || WORDS.includes(l))
    return 'Please pick a different name';
  return null;
}

async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const newKey = () => hex(crypto.getRandomValues(new Uint8Array(24)));
async function userByKey(env, key) {
  if (typeof key !== 'string' || key.length < 32 || key.length > 64) return null;
  return env.DB.prepare('SELECT u.id, u.name FROM keys k JOIN users u ON u.id = k.user_id WHERE k.key_hash = ?')
    .bind(await sha256(key)).first();
}
async function addKey(env, uid) {
  const k = newKey();
  await env.DB.prepare('INSERT INTO keys (key_hash, user_id) VALUES (?, ?)').bind(await sha256(k), uid).run();
  return k;
}
// A login's reference: HMAC-SHA256(PEPPER, "email:<address>" or "google:<sub>"). Without PEPPER there are no logins.
async function loginRef(env, kind, value) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.PEPPER), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(kind + ':' + value)));
}
const isLocal = url => url.hostname === '127.0.0.1' || url.hostname === 'localhost';
const today = () => new Date().toISOString().slice(0, 10);
// Daily counters (table reg_count; its "ip" column holds a counter name). IP addresses go in only as a hash
// that changes every day, and rows older than yesterday are deleted.
async function underLimit(env, name, max) {
  const day = today();
  const r = await env.DB.prepare('SELECT n FROM reg_count WHERE ip = ? AND day = ?').bind(name, day).first();
  if (r && r.n >= max) return false;
  await env.DB.prepare('INSERT INTO reg_count (ip, day, n) VALUES (?, ?, 1) ON CONFLICT(ip, day) DO UPDATE SET n = n + 1').bind(name, day).run();
  return true;
}
async function ipTag(req) { return (await sha256('ip:' + (req.headers.get('cf-connecting-ip') || '?') + ':' + today())).slice(0, 20) }
async function tidy(env) {
  await env.DB.prepare("DELETE FROM reg_count WHERE day < date('now', '-1 day')").run();
  await env.DB.prepare('DELETE FROM email_codes WHERE expires < ?').bind(Date.now()).run();
}
// Everything a signed-in device needs back: the name and the player's best times (to restore progress).
async function mine(env, u) {
  const rows = (await env.DB.prepare('SELECT level, board, ms FROM scores WHERE user_id = ?').bind(u.id).all()).results;
  const best = {};
  for (const r of rows) (best[r.level] = best[r.level] || {})[r.board ? 'g' : 'f'] = r.ms;
  const logins = (await env.DB.prepare('SELECT kind FROM logins WHERE user_id = ?').bind(u.id).all()).results.map(r => r.kind);
  return { name: u.name, best, logins };
}

const EMAIL_RE = /^[^\s@<>",;]{1,64}@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/;
const cleanEmail = e => typeof e === 'string' && e.length <= 254 && EMAIL_RE.test(e.trim()) ? e.trim().toLowerCase() : null;
async function sendCode(env, email, code) {
  const text = `Your Ninjink code is ${code}\n\nType it in the game within 10 minutes. If you didn't ask for it, ignore this email.\n\nninjink.com`;
  const html = `<div style="font-family:sans-serif;font-size:16px;color:#141414"><p>Your Ninjink code is</p>
<p style="font-size:32px;font-weight:bold;letter-spacing:6px">${code}</p>
<p>Type it in the game within 10 minutes. If you didn't ask for it, ignore this email.</p>
<p style="color:#777">ninjink.com</p></div>`;
  const r = await fetch('https://api.resend.com/emails', { method: 'POST',
    headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM || 'Ninjink <hello@ninjink.com>', to: [email],
      subject: `Your Ninjink code: ${code}`, text, html }) });
  return r.ok;
}

// Google's "Sign in with Google" ID token (a JWT signed by Google): checked against Google's public keys,
// our client id, the issuer and the expiry. Returns the account's stable id ("sub") or null.
const b64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
async function googleSub(env, url, token) {
  if (!env.GOOGLE_CLIENT_ID || typeof token !== 'string' || token.length > 4096) return null;
  const [h, p, sig] = token.split('.');
  if (!sig) return null;
  let head, pay;
  try { head = JSON.parse(new TextDecoder().decode(b64u(h))); pay = JSON.parse(new TextDecoder().decode(b64u(p))) } catch { return null }
  if (head.alg !== 'RS256' || pay.aud !== env.GOOGLE_CLIENT_ID || !['accounts.google.com', 'https://accounts.google.com'].includes(pay.iss)
      || !(pay.exp * 1000 > Date.now()) || typeof pay.sub !== 'string') return null;
  const certs = (isLocal(url) && env.GOOGLE_CERTS_URL) || 'https://www.googleapis.com/oauth2/v3/certs';
  const jwks = await (await fetch(certs, { cf: { cacheTtl: 3600, cacheEverything: true } })).json();
  const jwk = (jwks.keys || []).find(k => k.kid === head.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(sig), new TextEncoder().encode(h + '.' + p));
  return ok ? pay.sub : null;
}

// Keep a name with a login (purpose "keep", needs the device's key) or sign in to the name a login keeps ("signin").
async function useLogin(env, kind, ref, purpose, u) {
  const owner = await env.DB.prepare('SELECT u.id, u.name FROM logins l JOIN users u ON u.id = l.user_id WHERE l.kind = ? AND l.ref = ?').bind(kind, ref).first();
  const what = kind === 'email' ? 'email' : 'Google account';
  if (purpose === 'keep') {
    if (!u) return J({ error: 'Unknown player' }, 401);
    if (owner && owner.id !== u.id) return J({ error: `That ${what} already keeps another name. Use "Sign in" instead.` }, 409);
    await env.DB.prepare('DELETE FROM logins WHERE user_id = ? AND kind = ?').bind(u.id, kind).run();
    await env.DB.prepare('INSERT INTO logins (kind, ref, user_id) VALUES (?, ?, ?)').bind(kind, ref, u.id).run();
    return J(await mine(env, u));
  }
  if (!owner) return J({ error: `No name is kept with this ${what} yet` }, 404);
  return J({ ...(await mine(env, owner)), key: await addKey(env, owner.id) });
}
function floors(env) { try { return JSON.parse(env.FLOORS || '{}') } catch { return {} } }

async function board(env, level, b, uid) {
  const top = (await env.DB.prepare(
    'SELECT u.name, s.ms FROM scores s JOIN users u ON u.id = s.user_id WHERE s.level = ? AND s.board = ? ORDER BY s.ms, s.at LIMIT 10'
  ).bind(level, b).all()).results;
  const count = (await env.DB.prepare('SELECT COUNT(*) n FROM scores WHERE level = ? AND board = ?').bind(level, b).first()).n;
  let me = null;
  if (uid) {
    const mine = await env.DB.prepare('SELECT ms FROM scores WHERE user_id = ? AND level = ? AND board = ?').bind(uid, level, b).first();
    if (mine) me = { ms: mine.ms, rank: (await env.DB.prepare(
      'SELECT COUNT(*) + 1 r FROM scores WHERE level = ? AND board = ? AND ms < ?').bind(level, b, mine.ms).first()).r };
  }
  return { top, count, me };
}

async function handle(req, env) {
  const url = new URL(req.url), path = url.pathname;
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const key = req.headers.get('x-ninjink-key');
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};

  if (path === '/v1/register' && req.method === 'POST') {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const why = nameProblem(name);
    if (why) return J({ error: why }, 400);
    if (await env.DB.prepare('SELECT 1 FROM users WHERE name_lc = ?').bind(name.toLowerCase()).first())
      return J({ error: 'That name is taken' }, 409);
    await tidy(env);
    if (!(await underLimit(env, 'reg:' + await ipTag(req), 20))) return J({ error: 'Too many new names today. Try again tomorrow' }, 429);
    const k = newKey(), kh = await sha256(k);
    try {
      const r = await env.DB.prepare('INSERT INTO users (name, name_lc, key_hash) VALUES (?, ?, ?) RETURNING id').bind(name, name.toLowerCase(), kh).first();
      await env.DB.prepare('INSERT INTO keys (key_hash, user_id) VALUES (?, ?)').bind(kh, r.id).run();
    } catch { return J({ error: 'That name is taken' }, 409) }
    return J({ name, key: k });
  }

  if (path === '/v1/score' && req.method === 'POST') {
    const u = await userByKey(env, key);
    if (!u) return J({ error: 'Unknown player' }, 401);
    const { level, ms, allGold } = body;
    if (!LEVEL_RE.test(level || '') || !Number.isInteger(ms) || ms < 1 || ms > 3600000) return J({ error: 'Bad score' }, 400);
    const floor = Math.max(500, floors(env)[level] || 0);
    if (ms < floor) return J({ error: 'Time not accepted' }, 422);
    const boards = allGold ? [0, 1] : [0];
    for (const b of boards) await env.DB.prepare(
      `INSERT INTO scores (user_id, level, board, ms) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, level, board) DO UPDATE SET ms = excluded.ms, at = datetime('now') WHERE excluded.ms < scores.ms`
    ).bind(u.id, level, b, ms).run();
    return J({ name: u.name, fast: await board(env, level, 0, u.id), gold: await board(env, level, 1, u.id) });
  }

  let m = path.match(/^\/v1\/level\/([0-9a-f]{8})$/);
  if (m && req.method === 'GET') {
    const u = await userByKey(env, key);
    return J({ name: u ? u.name : null, fast: await board(env, m[1], 0, u && u.id), gold: await board(env, m[1], 1, u && u.id) });
  }

  if (path === '/v1/me' && req.method === 'GET') {
    const u = await userByKey(env, key);
    if (!u) return J({ error: 'Unknown player' }, 401);
    return J(await mine(env, u));
  }

  if (path === '/v1/email/send' && req.method === 'POST') {
    if (!env.PEPPER || !env.RESEND_API_KEY) return J({ error: "Email isn't switched on yet" }, 503);
    const email = cleanEmail(body.email), purpose = body.purpose === 'keep' ? 'keep' : 'signin';
    if (!email) return J({ error: "That doesn't look like an email address" }, 400);
    const ref = await loginRef(env, 'email', email);
    if (purpose === 'keep') {
      const u = await userByKey(env, key);
      if (!u) return J({ error: 'Unknown player' }, 401);
      const owner = await env.DB.prepare("SELECT user_id FROM logins WHERE kind = 'email' AND ref = ?").bind(ref).first();
      if (owner && owner.user_id !== u.id) return J({ error: 'That email already keeps another name. Use "Sign in" instead.' }, 409);
    }
    if (purpose === 'signin' && !(await env.DB.prepare("SELECT 1 FROM logins WHERE kind = 'email' AND ref = ?").bind(ref).first()))
      return J({ error: 'No name is kept with this email yet' }, 404);
    await tidy(env);
    if (!(await underLimit(env, 'mail:' + await ipTag(req), 20)) || !(await underLimit(env, 'to:' + ref.slice(0, 20), 5)))
      return J({ error: 'Too many codes today. Try again tomorrow' }, 429);
    const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
    await env.DB.prepare('INSERT OR REPLACE INTO email_codes (ref, code_hash, expires, tries) VALUES (?, ?, ?, 0)')
      .bind(ref, await sha256(ref + ':' + code), Date.now() + 10 * 60 * 1000).run();
    if (isLocal(url) && env.EMAIL_TEST === '1') return J({ sent: true, testCode: code });
    if (!(await sendCode(env, email, code))) return J({ error: "Couldn't send the email. Try again in a minute" }, 502);
    return J({ sent: true });
  }

  if (path === '/v1/email/verify' && req.method === 'POST') {
    if (!env.PEPPER) return J({ error: "Email isn't switched on yet" }, 503);
    const email = cleanEmail(body.email), code = String(body.code || '').replace(/\D/g, '');
    if (!email || code.length !== 6) return J({ error: 'Type the 6-digit code from the email' }, 400);
    if (!(await underLimit(env, 'try:' + await ipTag(req), 60))) return J({ error: 'Too many tries today. Try again tomorrow' }, 429);
    const ref = await loginRef(env, 'email', email);
    const row = await env.DB.prepare('SELECT code_hash, expires, tries FROM email_codes WHERE ref = ?').bind(ref).first();
    if (!row || row.expires < Date.now() || row.tries >= 5) return J({ error: 'That code has run out. Ask for a new one' }, 410);
    if (row.code_hash !== await sha256(ref + ':' + code)) {
      await env.DB.prepare('UPDATE email_codes SET tries = tries + 1 WHERE ref = ?').bind(ref).run();
      return J({ error: "That code isn't right" }, 400);
    }
    await env.DB.prepare('DELETE FROM email_codes WHERE ref = ?').bind(ref).run();
    return useLogin(env, 'email', ref, body.purpose === 'keep' ? 'keep' : 'signin', await userByKey(env, key));
  }

  if (path === '/v1/google' && req.method === 'POST') {
    if (!env.PEPPER || !env.GOOGLE_CLIENT_ID) return J({ error: "Google sign-in isn't switched on yet" }, 503);
    const sub = await googleSub(env, url, body.credential);
    if (!sub) return J({ error: "Google sign-in didn't work. Try again" }, 400);
    return useLogin(env, 'google', await loginRef(env, 'google', sub), body.purpose === 'keep' ? 'keep' : 'signin', await userByKey(env, key));
  }

  if (path === '/v1/unlink' && req.method === 'POST') {
    const u = await userByKey(env, key);
    if (!u) return J({ error: 'Unknown player' }, 401);
    if (!['email', 'google'].includes(body.kind)) return J({ error: 'Bad request' }, 400);
    await env.DB.prepare('DELETE FROM logins WHERE user_id = ? AND kind = ?').bind(u.id, body.kind).run();
    return J(await mine(env, u));
  }

  // This device stops using the name (the name, its times and other devices stay).
  if (path === '/v1/signout' && req.method === 'POST') {
    const u = await userByKey(env, key);
    if (!u) return J({ ok: true });
    const kh = await sha256(key);
    await env.DB.batch([env.DB.prepare('DELETE FROM keys WHERE key_hash = ?').bind(kh),
      // users.key_hash is the name's first key; replace it so schema.sql's copy into keys can't bring it back
      env.DB.prepare('UPDATE users SET key_hash = ? WHERE key_hash = ?').bind(await sha256(newKey()), kh)]);
    return J({ ok: true });
  }

  // Delete the name, every time posted under it, its logins and every device's key. Cannot be undone.
  if (path === '/v1/forget' && req.method === 'POST') {
    const u = await userByKey(env, key);
    if (!u) return J({ error: 'Unknown player' }, 401);
    await env.DB.batch(['scores', 'logins', 'keys'].map(t => env.DB.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(u.id))
      .concat(env.DB.prepare('DELETE FROM users WHERE id = ?').bind(u.id)));
    return J({ ok: true });
  }

  if (path === '/v1/overall' && req.method === 'GET') {
    // Players with a time on every listed level, ranked by the sum of their fastest times.
    const levels = (url.searchParams.get('levels') || '').split(',').filter(l => LEVEL_RE.test(l)).slice(0, 90);
    if (!levels.length) return J({ error: 'No levels' }, 400);
    const u = await userByKey(env, key), qs = levels.map(() => '?').join(',');
    const rows = (await env.DB.prepare(
      `SELECT u.name, s.user_id uid, SUM(s.ms) ms, COUNT(*) n FROM scores s JOIN users u ON u.id = s.user_id
       WHERE s.board = 0 AND s.level IN (${qs}) GROUP BY s.user_id HAVING n = ? ORDER BY ms`
    ).bind(...levels, levels.length).all()).results;
    const top = rows.slice(0, 10).map(r => ({ name: r.name, ms: r.ms }));
    let me = null;
    if (u) {
      const i = rows.findIndex(r => r.uid === u.id);
      if (i >= 0) me = { rank: i + 1, ms: rows[i].ms };
      else me = { done: (await env.DB.prepare(
        `SELECT COUNT(*) n FROM scores WHERE user_id = ? AND board = 0 AND level IN (${qs})`).bind(u.id, ...levels).first()).n, of: levels.length };
    }
    return J({ top, count: rows.length, me, name: u ? u.name : null });
  }

  if (path === '/' || path === '/v1') return J({ ok: true, service: 'ninjink-api',
    email: !!(env.PEPPER && env.RESEND_API_KEY), google: env.PEPPER && env.GOOGLE_CLIENT_ID || null });
  return J({ error: 'Not found' }, 404);
}

export default {
  async fetch(req, env) {
    try { return await handle(req, env) } catch (e) { return J({ error: 'Server error' }, 500) }
  }
};
