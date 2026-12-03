// Ninjink leaderboard API (Cloudflare Worker + D1 binding DB). No accounts: a username is claimed once and the
// browser keeps a secret key for it. Deployed by tools/api_deploy.py. FLOORS (optional JSON var) maps a level
// fingerprint to the fastest believable time in ms; anything faster is rejected.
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
const newKey = () => [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
async function userByKey(env, key) {
  if (typeof key !== 'string' || key.length < 32 || key.length > 64) return null;
  return env.DB.prepare('SELECT id, name FROM users WHERE key_hash = ?').bind(await sha256(key)).first();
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
    const ip = req.headers.get('cf-connecting-ip') || '?', day = new Date().toISOString().slice(0, 10);
    const rc = await env.DB.prepare('SELECT n FROM reg_count WHERE ip = ? AND day = ?').bind(ip, day).first();
    if (rc && rc.n >= 20) return J({ error: 'Too many new names today. Try again tomorrow' }, 429);
    if (await env.DB.prepare('SELECT 1 FROM users WHERE name_lc = ?').bind(name.toLowerCase()).first())
      return J({ error: 'That name is taken' }, 409);
    const k = newKey();
    try {
      await env.DB.prepare('INSERT INTO users (name, name_lc, key_hash) VALUES (?, ?, ?)').bind(name, name.toLowerCase(), await sha256(k)).run();
    } catch { return J({ error: 'That name is taken' }, 409) }
    await env.DB.prepare('INSERT INTO reg_count (ip, day, n) VALUES (?, ?, 1) ON CONFLICT(ip, day) DO UPDATE SET n = n + 1').bind(ip, day).run();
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

  if (path === '/' || path === '/v1') return J({ ok: true, service: 'ninjink-api' });
  return J({ error: 'Not found' }, 404);
}

export default {
  async fetch(req, env) {
    try { return await handle(req, env) } catch (e) { return J({ error: 'Server error' }, 500) }
  }
};
