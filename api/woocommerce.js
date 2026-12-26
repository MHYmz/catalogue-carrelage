// Publication d'une série du catalogue sur WooCommerce (carrelageselection.fr).
// Une série (marque + série) = un produit variable ; chaque fiche = une variation (format, finition).
// Les clés WooCommerce restent dans les variables d'environnement Vercel : WC_URL, WC_KEY, WC_SECRET.
const { redis, pairs, configured, H, LOG } = require('./_redis.js');

const CODE = process.env.TEAM_CODE;
const SITE = (process.env.WC_URL || '').replace(/\/+$/, '');
const KEY = process.env.WC_KEY, SECRET = process.env.WC_SECRET;

// ---------- Règles métier ----------
const r2 = x => Math.round((x + Number.EPSILON) * 100) / 100;
const norm = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '');
const slug = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const fr = (v, d = 2) => Number(v).toLocaleString('fr-FR', { maximumFractionDigits: d });

// Même calcul que le site : m² TTC arrondi au centime, boîte TTC arrondie, HT = TTC / 1,2 (4 décimales).
function prix(f) {
  const m2TTC = r2(f.prixM2HT * 1.2), boiteTTC = r2(m2TTC * f.m2);
  return { m2TTC, boiteTTC, boiteHT: String(+(boiteTTC / 1.2).toFixed(4)) };
}
function formatLabel(f) {
  const s = String(f || '').trim();
  const dims = [...s.matchAll(/(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)/gi)];
  if (dims.length !== 1) return s.split('(')[0].trim() || s;
  return `${dims[0][1].replace('.', ',')}x${dims[0][2].replace('.', ',')} cm`;
}
// Finition courte du site (Mat, Poli, Antidérapant…) : le premier mot-clé cité l'emporte.
function finitionLabel(f) {
  const s = String(f || '');
  const regles = [[/pulido|poli/i, 'Poli'], [/natural|\bmat\b/i, 'Mat'], [/anti-?slip|antid/i, 'Antidérapant'], [/satin/i, 'Satiné']];
  const hit = regles.map(([re, v]) => [s.search(re), v]).filter(([i]) => i >= 0).sort((a, b) => a[0] - b[0])[0];
  if (hit) return hit[1];
  const mot = s.split(/[,;(]/)[0].trim();
  return /rectifi|bord|naturel/i.test(mot) ? '' : mot;
}
function couleurs(list) {
  const out = new Map();
  for (const c of list || []) for (let part of String(c).split(';')) {
    part = part.replace(/^[^:]*:/, '').replace(/\(.*?\)/g, '').split('+')[0].replace(/à confirmer/i, '').trim();
    if (part && !out.has(norm(part))) out.set(norm(part), part);
  }
  return [...out.values()];
}
function categoriesVoulues(fiches) {
  const u = norm(fiches.map(f => f.usage).join(' '));
  const want = [];
  if (/sol|polyvalent/.test(u)) want.push('sol');
  if (/mur|faience|polyvalent/.test(u)) want.push('mur');
  if (/ext|outdoor/.test(u) && !/version(outdoor|ext)/.test(u)) want.push('ext');
  return want;
}
function incomplet(f) {
  const manque = [];
  if (!(f.prixM2HT > 0)) manque.push('prix au m²');
  if (!(f.m2 > 0)) manque.push('m² par boîte');
  if (!(f.kg > 0)) manque.push('poids');
  return manque;
}

// ---------- Client WooCommerce ----------
async function wc(method, path, body, query = {}) {
  const u = new URL(SITE + '/wp-json/wc/v3/' + path);
  u.searchParams.set('consumer_key', KEY);
  u.searchParams.set('consumer_secret', SECRET);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  const r = await fetch(u, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text();
  let d; try { d = JSON.parse(txt); } catch (e) { d = null; }
  if (!r.ok || d === null) {
    const e = new Error((d && d.message) || `WooCommerce a répondu ${r.status}`);
    e.status = r.status; e.wc = d && d.code; throw e;
  }
  return d;
}
async function tout(path, query = {}) {
  const out = [];
  for (let page = 1; page < 50; page++) {
    const d = await wc('GET', path, null, { ...query, per_page: 100, page });
    out.push(...d);
    if (d.length < 100) break;
  }
  return out;
}

// Attribut global (couleur, format, finition) : trouvé par son nom, créé s'il manque.
async function attribut(liste, nom) {
  let a = liste.find(x => norm(x.name) === norm(nom) || norm(x.slug) === 'pa' + norm(nom));
  if (!a) { a = await wc('POST', 'products/attributes', { name: nom, slug: slug(nom), has_archives: false }); liste.push(a); }
  a.terms = a.terms || await tout(`products/attributes/${a.id}/terms`, { hide_empty: false });
  return a;
}
// Valeur d'attribut : réutilise le terme existant (« 80x80cm » = « 80x80 cm »), sinon le crée.
async function terme(a, nom) {
  const t = a.terms.find(x => norm(x.name) === norm(nom));
  if (t) return t.name;
  const n = await wc('POST', `products/attributes/${a.id}/terms`, { name: nom });
  a.terms.push(n); return n.name;
}

async function marque(nom, avertir) {
  try {
    const found = await wc('GET', 'products/brands', null, { search: nom, per_page: 100 });
    const b = found.find(x => norm(x.name) === norm(nom)) || await wc('POST', 'products/brands', { name: nom });
    return [{ id: b.id }];
  } catch (e) {
    avertir.push(`Marque « ${nom} » non ajoutée (${e.message}). À choisir à la main.`);
    return null;
  }
}

async function trouverProduit(fiches, sku, permalien) {
  const id = fiches.map(f => f.wooId).find(Boolean);
  const vivant = p => p && p.status !== 'trash';
  if (id) { try { const p = await wc('GET', `products/${id}`); if (vivant(p)) return p; } catch (e) { if (e.status !== 404) throw e; } }
  const parSku = (await wc('GET', 'products', null, { sku })).filter(vivant);
  if (parSku[0]) return parSku[0];
  const parSlug = (await wc('GET', 'products', null, { slug: permalien })).filter(vivant);
  if (parSlug[0]) return parSlug[0];
  const nom = norm(fiches[0].serie);
  const parNom = (await wc('GET', 'products', null, { search: fiches[0].serie, per_page: 100 })).filter(p => vivant(p) && norm(p.name) === nom);
  return parNom.find(p => p.type === 'variable') || parNom[0] || null;
}

// ---------- Publication d'une série ----------
async function publier(fiches, { publierEnLigne }) {
  const avertir = [];
  const ref = fiches[0];
  const sku = 'CS-' + slug(`${ref.serie}-${ref.marque}`).toUpperCase();
  const permalien = slug(`${ref.serie} ${ref.marque}`);

  const attrs = await wc('GET', 'products/attributes');
  const [aCouleur, aFormat, aFinition] = await Promise.all(['Couleur', 'Format', 'Finition'].map(n => attribut(attrs, n)));

  // Variations voulues
  const fins = [...new Set(fiches.map(f => finitionLabel(f.finition)).filter(Boolean))];
  const finVar = fins.length > 1;
  const lignes = [];
  for (const f of fiches) {
    const format = await terme(aFormat, formatLabel(f.format));
    const finition = finVar ? await terme(aFinition, finitionLabel(f.finition)) : null;
    lignes.push({ f, format, finition, cle: norm(format) + '|' + norm(finition), ...prix(f) });
  }
  const cols = [];
  for (const c of couleurs(fiches.flatMap(f => f.coloris))) cols.push(await terme(aCouleur, c));
  const finFixe = !finVar && fins[0] ? await terme(aFinition, fins[0]) : null;

  const voulus = [
    cols.length && { id: aCouleur.id, visible: true, variation: true, options: cols },
    { id: aFormat.id, visible: true, variation: true, options: [...new Set(lignes.map(l => l.format))] },
    finVar && { id: aFinition.id, visible: true, variation: true, options: [...new Set(lignes.map(l => l.finition))] },
    finFixe && { id: aFinition.id, visible: true, variation: false, options: [finFixe] },
  ].filter(Boolean);
  const surfaceMin = String(Math.min(...fiches.map(f => f.m2)));

  // Produit : création ou mise à jour (sans toucher au nom, aux textes ni aux photos d'un produit existant)
  let produit = await trouverProduit(fiches, sku, permalien);
  const cree = !produit;
  // Ancien brouillon en produit simple (import de départ) : on le reprend en produit variable.
  const reprise = produit && produit.type !== 'variable';
  if (reprise && produit.status === 'publish') throw Object.assign(new Error(`Le produit « ${produit.name} » est en ligne en produit simple. Passez-le en « Produit variable » dans WooCommerce, puis relancez.`), { status: 409 });

  const cats = await tout('products/categories', { hide_empty: false });
  const voulues = categoriesVoulues(fiches).map(k => cats.find(c => norm(c.name).includes(k) || norm(c.slug).includes(k))).filter(Boolean);
  const sansCategorie = p => !p || !p.categories.length || p.categories.every(c => /^(uncategorized|non-classe)$/.test(c.slug));

  if (cree) {
    const data = {
      name: ref.serie, slug: permalien, sku, type: 'variable', status: publierEnLigne ? 'publish' : 'draft',
      attributes: voulus, meta_data: [{ key: '_area_per_box', value: surfaceMin }],
    };
    if (voulues.length) data.categories = voulues.map(c => ({ id: c.id }));
    const b = ref.marque && await marque(ref.marque, avertir); if (b) data.brands = b;
    produit = await wc('POST', 'products', data);
  } else {
    // Fusion des attributs : on garde l'existant, on ajoute les valeurs manquantes.
    const attributes = produit.attributes.map(a => ({ id: a.id, name: a.name, position: a.position, visible: a.visible, variation: a.variation, options: a.options }));
    for (const v of voulus) {
      const ex = attributes.find(a => a.id === v.id);
      // Sur un produit existant, on n'ajoute que les attributs nécessaires aux variations (format, finition).
      if (!ex) { if (v.variation && v.id !== aCouleur.id) attributes.push(v); }
      else { ex.options = [...new Set([...ex.options, ...v.options])]; ex.variation = ex.variation || v.variation; }
    }
    const data = { attributes, meta_data: [{ key: '_area_per_box', value: surfaceMin }] };
    if (reprise) {
      Object.assign(data, { type: 'variable', name: ref.serie, slug: permalien, sku, regular_price: '', sale_price: '', tags: [] });
      data.attributes = voulus;
      if (voulues.length) data.categories = voulues.map(c => ({ id: c.id }));
      const b = ref.marque && await marque(ref.marque, avertir); if (b) data.brands = b;
    }
    if (!produit.sku) data.sku = sku;
    if (sansCategorie(produit) && voulues.length) data.categories = voulues.map(c => ({ id: c.id }));
    if (publierEnLigne && produit.status !== 'publish') data.status = 'publish';
    try { produit = await wc('PUT', `products/${produit.id}`, data); }
    catch (e) {
      if (!data.sku || reprise) throw e;
      delete data.sku; produit = await wc('PUT', `products/${produit.id}`, data);
    }
  }

  // Variations : rapprochement par référence (id de la fiche), sinon par format + finition.
  const existantes = cree ? [] : await tout(`products/${produit.id}/variations`);
  const cleDe = v => {
    const g = id => (v.attributes.find(a => a.id === id) || {}).option;
    return norm(g(aFormat.id)) + '|' + (finVar ? norm(g(aFinition.id)) : '');
  };
  const create = [], update = [], lien = [];
  for (const l of lignes) {
    const desc = `${l.format}${l.finition ? ' • ' + l.finition : ''} • Conditionnement : ${fr(l.f.m2, 3)} m² par boîte${l.f.pieces ? ` (${l.f.pieces} pièces)` : ''}`;
    const data = {
      regular_price: l.boiteHT, weight: String(l.f.kg), description: desc, status: 'publish',
      attributes: [{ id: aFormat.id, option: l.format }, ...(l.finition ? [{ id: aFinition.id, option: l.finition }] : [])],
      meta_data: [{ key: '_area_per_box', value: String(l.f.m2) }],
    };
    const v = existantes.find(x => x.sku === l.f.id) || existantes.find(x => cleDe(x) === l.cle);
    if (v) { update.push({ id: v.id, ...data, ...(v.sku ? {} : { sku: l.f.id }) }); lien.push([l, v.id]); }
    else { create.push({ ...data, sku: l.f.id }); lien.push([l, null]); }
  }
  const res = (create.length || update.length) ? await wc('POST', `products/${produit.id}/variations/batch`, { create, update }) : { create: [], update: [] };
  const erreurs = [...(res.create || []), ...(res.update || [])].filter(x => x.error).map(x => x.error.message);

  // Une référence déjà prise ailleurs : on renvoie la variation sans référence plutôt que d'échouer.
  if (erreurs.length && erreurs.every(m => /sku|référence|reference/i.test(m))) {
    const retry = { create: create.map(({ sku: _, ...d }) => d), update: update.map(({ sku: _, ...d }) => d) };
    const r2_ = await wc('POST', `products/${produit.id}/variations/batch`, retry);
    erreurs.length = 0; erreurs.push(...[...(r2_.create || []), ...(r2_.update || [])].filter(x => x.error).map(x => x.error.message));
    res.create = r2_.create; res.update = r2_.update;
  }
  let ic = 0;
  for (const pair of lien) if (pair[1] === null) { const c = (res.create || [])[ic++]; pair[1] = c && !c.error ? c.id : null; }

  const enTrop = existantes.filter(v => !lien.some(([, id]) => id === v.id));
  if (enTrop.length) avertir.push(`${enTrop.length} variation${enTrop.length > 1 ? 's' : ''} du site sans fiche dans le logiciel (laissée${enTrop.length > 1 ? 's' : ''} telle${enTrop.length > 1 ? 's' : ''} quelle${enTrop.length > 1 ? 's' : ''}).`);
  if (cree && !voulues.length) avertir.push('Catégorie (sols, mur, extérieur) à choisir à la main.');
  if (cree) avertir.push('Photos, description et description courte à ajouter dans WooCommerce.');
  if (reprise) avertir.push('Ancien brouillon repris : vérifiez la description courte et la description, qui n\'ont pas été modifiées.');

  return {
    produit: { id: produit.id, nom: produit.name, statut: produit.status, lien: produit.permalink, admin: `${SITE}/wp-admin/post.php?post=${produit.id}&action=edit` },
    cree, reprise, crees: create.length, majs: update.length, erreurs, avertir,
    variations: lien.map(([l, id]) => ({ fiche: l.f.id, id, format: l.format, finition: l.finition, boiteHT: l.boiteHT, boiteTTC: l.boiteTTC, m2TTC: l.m2TTC })),
  };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!configured || !CODE) return res.status(500).json({ ok: false, error: 'config', detail: 'Base de données ou TEAM_CODE manquant dans Vercel.' });
  if ((req.headers['x-team-code'] || '') !== CODE) return res.status(401).json({ ok: false, error: 'code' });
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false, error: 'method' }); }
  if (!SITE || !KEY || !SECRET) return res.status(500).json({ ok: false, error: 'wc-config', detail: 'Ajoutez WC_URL, WC_KEY et WC_SECRET dans les variables d\'environnement Vercel.' });

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const [items] = await redis([['HGETALL', H]]);
    const all = pairs(items);
    const pivot = all.find(p => p.id === body.id);
    if (!pivot) return res.status(404).json({ ok: false, error: 'fiche', detail: 'Fiche introuvable. Attendez la synchronisation puis réessayez.' });
    const fiches = all.filter(p => norm(p.marque) === norm(pivot.marque) && norm(p.serie) === norm(pivot.serie)).sort((a, b) => (a.ordre || 0) - (b.ordre || 0));

    const bloquees = fiches.map(f => [f, incomplet(f)]).filter(([, m]) => m.length);
    if (bloquees.length) return res.status(422).json({ ok: false, error: 'incomplet', detail: 'Fiches à compléter avant publication : ' + bloquees.map(([f, m]) => `${f.format || f.id} (${m.join(', ')})`).join(' ; ') + '.' });

    const out = await publier(fiches, { publierEnLigne: !!body.publier });

    // Le logiciel garde le lien avec WooCommerce et suit le statut du produit.
    const now = new Date().toISOString();
    const cmds = [];
    for (const v of out.variations) {
      const f = fiches.find(x => x.id === v.fiche);
      Object.assign(f, { wooId: out.produit.id, wooVarId: v.id || f.wooVarId || null, enLigne: out.produit.statut === 'publish', majPar: 'WooCommerce', majLe: now });
      cmds.push(['HSET', H, f.id, JSON.stringify(f)]);
    }
    cmds.push(['LPUSH', LOG, JSON.stringify({ t: now, op: 'woocommerce', id: pivot.id, par: body.par || '' })], ['LTRIM', LOG, 0, 1999]);
    await redis(cmds);

    return res.json({ ok: true, ...out });
  } catch (e) {
    const auth = e.status === 401 || e.status === 403 || /consumer|signature|authentif/i.test(e.wc || '');
    return res.status(auth ? 502 : (e.status === 409 ? 409 : 500)).json({
      ok: false, error: auth ? 'wc-auth' : 'wc',
      detail: auth ? 'WooCommerce refuse la connexion : vérifiez WC_KEY / WC_SECRET (droits Lecture/Écriture) dans Vercel.' : String(e.message || e),
    });
  }
};

module.exports._test = { prix, formatLabel, finitionLabel, couleurs, categoriesVoulues, incomplet, slug };
