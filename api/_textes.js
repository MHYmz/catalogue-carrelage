// Génère la description courte et la description longue (modèle en 5 blocs) à partir des fiches d'une série.
const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = v => Number(v).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
const nb = (v, d = 2) => Number(v).toLocaleString('fr-FR', { maximumFractionDigits: d });
const m2f = v => Number(v).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
const lisible = f => String(f).replace(/\s*x\s*/i, ' x ');            // « 60x60 cm » → « 60 x 60 cm »
const sansCm = f => lisible(f).replace(/\s*cm$/, '');
const pluriel = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;
const liste = a => a.length < 2 ? (a[0] || '') : a.slice(0, -1).join(', ') + ' et ' + a[a.length - 1];
const uniques = a => [...new Set(a.filter(Boolean))];

const S = {
  eyebrow: 'margin: 0; font-size: 12px; font-weight: 600; letter-spacing: .12em; text-transform: uppercase; color: #5a5a5a;',
  h3: 'margin: 0; font-size: 24px;',
  muted: 'margin: 0; font-size: 13px; color: #5a5a5a;',
  col: g => `display: flex; flex-direction: column; gap: ${g}px;`,
  th: 'text-align: left; padding: 10px 10px; white-space: nowrap;',
  td: 'padding: 10px 10px; white-space: nowrap;',
  card: 'border: 1px solid #E6E3DE; border-radius: 10px; padding: 16px; display: flex; flex-direction: column; gap: 4px;',
  cardT: 'margin: 0; font-size: 12px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: #5a5a5a;',
};

// « Ivory | #E4DDD0 | Blanc cassé » ou « Ocean | https://…jpg | Bleu profond »
function teintes(texte) {
  return String(texte || '').split('\n').map(l => l.split('|').map(x => x.trim())).filter(p => p[0])
    .map(([nom, visuel = '', libelle = '']) => ({ nom, visuel, libelle }));
}

function swatch(t) {
  if (/^https:\/\//.test(t.visuel)) return `<img style="width: 100%; aspect-ratio: 2/1; object-fit: cover; border-radius: 6px; display: block;" src="${h(t.visuel)}" alt="${h(t.nom)}" />`;
  const hex = /^#[0-9a-f]{3,8}$/i.test(t.visuel) ? t.visuel : '#E6E3DE';
  return `<div style="width: 100%; aspect-ratio: 2/1; border-radius: 6px; background: ${hex}; border: 1px solid #E0DCD5;"></div>`;
}

// lignes : [{ f, format, finition, m2TTC, boiteTTC }] ; info : champs de la série saisis dans le logiciel
function generer(serie, lignes, info) {
  const formats = uniques(lignes.map(l => l.format));
  const fins = uniques(lignes.map(l => l.finition || ''));
  const finsAff = info.fins && info.fins.length ? info.fins : fins.filter(Boolean);
  const minM2 = Math.min(...lignes.map(l => l.m2TTC));
  const cats = info.categories || [];
  const T = teintes(info.teintes);

  // ---------- Description courte ----------
  const puces = [
    `${pluriel(formats.length, 'format')} : ${liste(formats.map(sansCm))} cm`,
    `À partir de ${eur(minM2)} TTC le m²`,
    'Vendu à la boîte : calculez votre surface ci-dessous',
  ];
  const courte = (info.accroche ? `<p><strong>${h(info.accroche)}</strong></p>` : '') + `<ul>${puces.map(p => `<li>${h(p)}</li>`).join('')}</ul>`;

  // ---------- Description longue ----------
  const blocs = [];
  blocs.push(`<div style="${S.col(12)} max-width: 760px;">`
    + (info.typeEffet ? `<p style="${S.eyebrow}">${h(info.typeEffet)}</p>` : '')
    + `<h3 style="margin: 0; font-size: 30px; line-height: 1.15;">${h(info.titre || serie)}</h3>`
    + (info.intro ? `<p style="margin: 0; font-size: 16px; line-height: 1.65; color: #2a2a2a;">${h(info.intro)}</p>` : '')
    + '</div>');

  if (T.length) {
    const eb = `${T.length} coloris` + (fins.length > 1 ? ` · ${pluriel(fins.length, 'finition')}` : '');
    blocs.push(`<div style="${S.col(16)}"><p style="${S.eyebrow}">${eb}</p><h3 style="${S.h3}">Les coloris</h3>`
      + '<div style="display: grid; grid-template-columns: repeat(auto-fill,minmax(min(150px,100%),1fr)); gap: 16px;">'
      + T.map(t => `<div style="${S.col(6)}">${swatch(t)}<strong>${h(t.nom)}</strong>${t.libelle ? `<p style="${S.muted}">${h(t.libelle)}</p>` : ''}</div>`).join('')
      + '</div></div>');
  }

  const ebF = pluriel(formats.length, 'format') + (fins.length > 1 ? ` · ${pluriel(fins.length, 'finition')}` : '');
  blocs.push(`<div style="${S.col(16)}"><p style="${S.eyebrow}">${ebF}</p><h3 style="${S.h3}">Formats et prix</h3>`
    + '<div style="overflow-x: auto;"><table style="width: 100%; border-collapse: collapse; font-size: 15px;">'
    + `<thead><tr style="background: #F5F4F2;">${['Format', 'Prix au m²', 'Par boîte', 'Prix de la boîte'].map(t => `<th style="${S.th}">${t}</th>`).join('')}</tr></thead><tbody>`
    + lignes.map(l => `<tr style="border-bottom: 1px solid #E6E3DE;"><td style="${S.td}"><strong>${h(lisible(l.format))}${l.finition ? ' · ' + h(l.finition) : ''}</strong></td>`
      + `<td style="${S.td}">${eur(l.m2TTC)}</td><td style="${S.td}">${m2f(l.f.m2)} m²</td><td style="${S.td}"><strong>${eur(l.boiteTTC)}</strong></td></tr>`).join('')
    + '</tbody></table></div>'
    + `<p style="${S.muted}">Prix TTC. Vente à la boîte complète. Prévoyez 10 % de plus pour les coupes.</p></div>`);

  // En bref
  const usage = cats.includes('sol') && cats.includes('mur') ? 'Sol et mur' : cats.includes('sol') ? 'Sol' : cats.includes('mur') ? 'Mur' : (lignes[0].f.usage || '').split(/[,;]/)[0];
  const lieu = cats.includes('ext') ? 'Intérieur et extérieur' : 'Intérieur';
  const m2s = uniques(lignes.map(l => m2f(l.f.m2)));
  const pp = lignes.filter(l => l.f.pieces);
  const pieces = pp.length === 1 ? `${pp[0].f.pieces} pièce${pp[0].f.pieces > 1 ? 's' : ''} par boîte` : pp.map((l, i) => `${l.f.pieces}${i ? '' : ' dalles'} en ${sansCm(l.format)}`).join(', ');
  const glissance = uniques(lignes.map(l => l.f.glissance)).join(' ; ');
  const ep = uniques(lignes.map(l => l.f.epaisseur).filter(Boolean).map(e => nb(e, 1)));
  const aspect = (info.typeEffet || '').split('·').pop().trim();
  const cartes = [
    usage && ['Usage', usage, lieu],
    ['Finition' + (finsAff.length > 1 ? 's' : ''), finsAff.join(' et ') || 'Mate', glissance ? `Antidérapant ${glissance}` : ''],
    ['Conditionnement', m2s.length === 1 ? `${m2s[0]} m²` : `${m2s[0]} à ${m2s[m2s.length - 1]} m²`, pieces || 'par boîte'],
    (aspect || ep.length) && ['Aspect', aspect || 'Grès cérame', ep.length ? `${ep.join(' ou ')} mm d'épaisseur` : ''],
  ].filter(Boolean);
  blocs.push(`<div style="${S.col(16)}"><p style="${S.eyebrow}">Caractéristiques</p><h3 style="${S.h3}">En bref</h3>`
    + '<div style="display: grid; grid-template-columns: repeat(auto-fill,minmax(min(140px,100%),1fr)); gap: 12px;">'
    + cartes.map(([t, v, d]) => `<div style="${S.card}"><p style="${S.cardT}">${h(t)}</p><strong style="font-size: 18px;">${h(v)}</strong>${d ? `<p style="${S.muted}">${h(d)}</p>` : ''}</div>`).join('')
    + '</div></div>');

  return { courte, description: `<div style="${S.col(48)}">${blocs.join('')}</div>` };
}

module.exports = { generer, teintes };
