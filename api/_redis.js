// Accès Upstash Redis partagé par les fonctions de l'API.
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(cmds) {
  const r = await fetch(URL_ + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds),
  });
  if (!r.ok) throw new Error('redis ' + r.status);
  const out = await r.json();
  return out.map(x => { if (x.error) throw new Error(x.error); return x.result; });
}
const pairs = arr => { const o = []; for (let i = 0; i < (arr || []).length; i += 2) { try { o.push(JSON.parse(arr[i + 1])); } catch (e) {} } return o; };

module.exports = { redis, pairs, configured: !!(URL_ && TOKEN), H: 'cs:produits', T: 'cs:corbeille', INIT: 'cs:init', LOG: 'cs:journal' };
