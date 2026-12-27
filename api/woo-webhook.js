// Webhook WooCommerce : à chaque produit créé, modifié, mis à la corbeille ou supprimé sur le site,
// le catalogue met à jour tout seul le lien (wooId) et le statut « En ligne » des fiches concernées.
const crypto = require('crypto');
const { redis, pairs, configured, H, LOG } = require('./_redis.js');

const SECRET = process.env.WC_WEBHOOK_SECRET;
const norm = s => String(s ?? '').replace(/[×✕✖*]/g, 'x').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '');

// Corps brut indispensable pour vérifier la signature : on lit le flux avant tout accès à req.body.
async function corpsBrut(req) {
  const chunks = [];
  try { for await (const c of req) chunks.push(Buffer.from(c)); } catch (e) {}
  if (chunks.length) return Buffer.concat(chunks).toString('utf8');
  const b = req.body;
  if (Buffer.isBuffer(b)) return b.toString('utf8');
  if (typeof b === 'string') return b;
  return b ? JSON.stringify(b) : '';
}
const signatureOk = (brut, sig) => {
  const attendu = crypto.createHmac('sha256', SECRET).update(brut, 'utf8').digest('base64');
  const a = Buffer.from(attendu), b = Buffer.from(String(sig || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

module.exports = async (req, res) => {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false }); }
  // Ping de WooCommerce à l'enregistrement du crochet : pas d'en-tête de sujet. On répond OK sans rien faire.
  if (!req.headers['x-wc-webhook-topic']) return res.json({ ok: true, ping: true });
  if (!configured || !SECRET) return res.status(500).json({ ok: false, error: 'config', detail: 'WC_WEBHOOK_SECRET manquant dans Vercel.' });

  const brut = await corpsBrut(req);
  if (!signatureOk(brut, req.headers['x-wc-webhook-signature'])) return res.status(401).json({ ok: false, error: 'signature' });

  let p; try { p = JSON.parse(brut); } catch (e) { return res.status(400).json({ ok: false, error: 'json' }); }
  const topic = String(req.headers['x-wc-webhook-topic'] || '');
  if (!p || !p.id || p.type === 'variation' || p.parent_id) return res.json({ ok: true, ignore: true });

  try { return res.json(await traiter(p, topic)); }
  catch (e) { return res.status(500).json({ ok: false, error: 'serveur', detail: String(e.message || e) }); }
};

async function traiter(p, topic) {
  const [items] = await redis([['HGETALL', H]]);
  const all = pairs(items);
  const supprime = topic === 'product.deleted' || p.status === 'trash';
  const lies = all.filter(f => f.wooId === p.id);
  // Produit pas encore relié : on le rattache aux fiches de même nom de série (évite les doublons).
  const cibles = lies.length || supprime || !p.name ? lies : all.filter(f => f.serie && norm(f.serie) === norm(p.name) && !f.wooId);

  const now = new Date().toISOString(), cmds = [];
  for (const f of cibles) {
    const avant = JSON.stringify([f.wooId, f.enLigne, f.wooStatut]);
    if (supprime) Object.assign(f, { wooId: null, wooVarId: null, wooStatut: null, enLigne: false });
    else Object.assign(f, { wooId: p.id, wooStatut: p.status, enLigne: p.status === 'publish' });
    if (JSON.stringify([f.wooId, f.enLigne, f.wooStatut]) === avant) continue;
    Object.assign(f, { majPar: 'Site internet (auto)', majLe: now });
    cmds.push(['HSET', H, f.id, JSON.stringify(f)]);
  }
  if (cmds.length) {
    cmds.push(['LPUSH', LOG, JSON.stringify({ t: now, op: 'webhook', id: p.id, par: topic + ' ' + (p.status || '') })], ['LTRIM', LOG, 0, 1999]);
    await redis(cmds);
  }
  return { ok: true, fiches: cmds.length ? cibles.length : 0 };
}
