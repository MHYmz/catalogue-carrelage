// API du catalogue partagé : toutes les fiches sont stockées dans Upstash Redis.
const SEED = require('./_seed.js');

const { redis, pairs, configured, H, T, INIT, LOG } = require('./_redis.js');
const CODE = process.env.TEAM_CODE;

async function lire() {
  let [items, corbeille] = await redis([['HGETALL', H], ['HGETALL', T]]);
  items = pairs(items);
  if (!items.length) {
    const [premier] = await redis([['SET', INIT, new Date().toISOString(), 'NX']]);
    if (premier === 'OK') {
      const cmd = ['HSET', H];
      SEED.forEach(p => cmd.push(p.id, JSON.stringify(p)));
      await redis([cmd]);
      items = SEED;
    }
  }
  return { items, corbeille: pairs(corbeille) };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!configured || !CODE) return res.status(500).json({ ok: false, error: 'config', detail: 'Base de données ou TEAM_CODE manquant dans Vercel.' });
  if ((req.headers['x-team-code'] || '') !== CODE) return res.status(401).json({ ok: false, error: 'code' });
  try {
    if (req.method === 'GET') return res.json({ ok: true, ...(await lire()) });
    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
      const ops = Array.isArray(body.ops) ? body.ops.slice(0, 500) : [];
      const cmds = [];
      for (const op of ops) {
        if (op.op === 'save' && op.item && op.item.id) {
          cmds.push(['HSET', H, String(op.item.id), JSON.stringify(op.item)]);
        } else if (op.op === 'delete' && op.id) {
          // Suppression douce : la fiche part dans la corbeille, on peut la restaurer.
          const [v] = await redis([['HGET', H, String(op.id)]]);
          if (v) {
            const p = JSON.parse(v); p.supprimeLe = new Date().toISOString(); p.supprimePar = op.par || '';
            cmds.push(['HSET', T, String(op.id), JSON.stringify(p)], ['HDEL', H, String(op.id)]);
          }
        } else if (op.op === 'purge' && op.id) {
          // Suppression définitive depuis la corbeille (le site internet n'est pas touché).
          cmds.push(['HDEL', T, String(op.id)]);
        } else if (op.op === 'restore' && op.id) {
          const [v] = await redis([['HGET', T, String(op.id)]]);
          if (v) {
            const p = JSON.parse(v); delete p.supprimeLe; delete p.supprimePar;
            cmds.push(['HSET', H, String(op.id), JSON.stringify(p)], ['HDEL', T, String(op.id)]);
          }
        }
        cmds.push(['LPUSH', LOG, JSON.stringify({ t: new Date().toISOString(), op: op.op, id: op.id || (op.item && op.item.id), par: op.par || (op.item && op.item.majPar) || '' })]);
      }
      if (cmds.length) { cmds.push(['LTRIM', LOG, 0, 1999]); await redis(cmds); }
      return res.json({ ok: true });
    }
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ ok: false, error: 'method' });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'server', detail: String(e.message || e) });
  }
};
