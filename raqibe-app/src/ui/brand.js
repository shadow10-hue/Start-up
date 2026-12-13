// Raqibe · marque et graphiques vectoriels.
//
// Dessin pur : on passe les valeurs, le module rend du SVG. Il n'interroge
// ni l'etat de l'ecran ni les donnees, pour que les memes fonctions servent
// a l'app, aux tests et plus tard a un rapport imprime.
//
// La jauge et la courbe recoivent desormais leur plage et leur serie en
// parametres : aucune temperature n'est ecrite ici.

import { ic } from './dom.js';

export const emblem = (dark, cls) => '<svg class="emb ' + (cls || '') + '" viewBox="0 0 64 64" aria-hidden="true"><path d="M59 29C50 23 18 31 5 46" fill="none" stroke="#E63C0D" stroke-opacity=".45" stroke-width="2.4" stroke-linecap="round"/><text x="32" y="47" text-anchor="middle" font-family="\'Reem Kufi\', \'Segoe UI\', sans-serif" font-size="46" font-weight="700" fill="' + (dark ? '#fff' : '#142950') + '">R</text><path d="M4 51C18 59 44 51 60 32" fill="none" stroke="#E63C0D" stroke-width="3.6" stroke-linecap="round"/><g stroke="#E63C0D" stroke-width="2.3" stroke-linecap="round" transform="translate(52 11)"><path d="M0-7V7M-6.1-3.5 6.1 3.5M-6.1 3.5 6.1-3.5"/></g></svg>';
export const wordmark = (cls) => '<svg class="wm ' + (cls || '') + '" viewBox="0 0 208 46" role="img" aria-label="RAQIBE"><text x="0" y="36" textLength="190" lengthAdjust="spacingAndGlyphs" font-family="\'Reem Kufi\', \'Segoe UI\', sans-serif" font-size="40" font-weight="600" letter-spacing="1" fill="currentColor">RAQIBE</text><path d="M198 10l2.2 5.3 5.3 2.2-5.3 2.2-2.2 5.3-2.2-5.3-5.3-2.2 5.3-2.2z" fill="#E63C0D"/></svg>';

export const polar = (cx, cy, r, a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
export const arc = (cx, cy, r, a0, a1) => { const p0 = polar(cx, cy, r, a0), p1 = polar(cx, cy, r, a1); return 'M' + p0[0].toFixed(1) + ' ' + p0[1].toFixed(1) + 'A' + r + ' ' + r + ' 0 ' + (a1 - a0 > Math.PI ? 1 : 0) + ' 1 ' + p1[0].toFixed(1) + ' ' + p1[1].toFixed(1); };
export const gauge = (v, bad, plage) => {
  const PL = plage || { min: 2, max: 4 }; const A0 = Math.PI * .75, SW = Math.PI * 1.5, mn = -2, mx = 12, ang = (x) => A0 + SW * (Math.max(mn, Math.min(mx, x)) - mn) / (mx - mn);
  const cx = 110, cy = 108, r = 88;
  let g = '<svg class="gauge" viewBox="0 0 220 200" aria-hidden="true"><path d="' + arc(cx, cy, r, A0, A0 + SW) + '" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="14" stroke-linecap="round"/>'
    + '<path d="' + arc(cx, cy, r, ang(PL.min), ang(PL.max)) + '" fill="none" stroke="#B9BEC8" stroke-width="14"/>';
  if (v !== null) { g += '<path d="' + arc(cx, cy, r, A0, ang(v)) + '" fill="none" stroke="' + (bad ? '#E63C0D' : '#fff') + '" stroke-width="5" stroke-linecap="round"/>'; const k = polar(cx, cy, r, ang(v)); g += '<circle cx="' + k[0].toFixed(1) + '" cy="' + k[1].toFixed(1) + '" r="9" fill="' + (bad ? '#E63C0D' : '#fff') + '" stroke="#142950" stroke-width="3"/>'; }
  [PL.min, PL.max].forEach((t) => { const p = polar(cx, cy, r + 15, ang(t)); g += '<text x="' + p[0].toFixed(1) + '" y="' + (p[1] + 4).toFixed(1) + '" text-anchor="middle" font-size="11" font-weight="600" fill="#B9BEC8">' + t + '°</text>'; });
  return g + '</svg>'; };
export const spark = (serie, plage) => {
  const pts = serie.slice(), PL = plage || { min: 2, max: 4 };
  const bad = pts.some((v) => v > PL.max || v < PL.min);
  const W = 320, H = 54, mn = 0, mx = 12, X = (i) => i / (pts.length - 1) * W, Y = (v) => H - (v - mn) / (mx - mn) * H;
  const d = pts.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join('');
  return '<svg class="spark" viewBox="0 0 320 54" preserveAspectRatio="none" aria-hidden="true"><rect x="0" y="' + Y(PL.max).toFixed(1) + '" width="320" height="' + (Y(PL.min) - Y(PL.max)).toFixed(1) + '" fill="rgba(185,190,200,.18)"/>'
    + '<path d="' + d + '" fill="none" stroke="#fff" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>'
    + (bad ? rouge(pts, PL, X, Y) : '')
    + '<circle cx="' + X(pts.length - 1).toFixed(1) + '" cy="' + Y(pts.at(-1)).toFixed(1) + '" r="3.5" fill="' + (bad ? '#E63C0D' : '#fff') + '"/></svg>'; };
export const mcard = (icn, l, v, bad) => '<div class="mcard' + (bad ? ' bad' : '') + '"><span class="mi">' + ic(icn, 'ic-s') + '</span><div><div class="ml">' + l + '</div><div class="mv">' + v + '</div></div></div>';

/**
 * Trace en vermillon le dernier passage hors plage de la courbe.
 * Cherche ou commence l'ecart au lieu de supposer un index fixe : la serie
 * peut venir de n'importe quel equipement.
 */
const rouge = (pts, PL, X, Y) => {
  let debut = pts.length - 1;
  while (debut > 0 && (pts[debut] > PL.max || pts[debut] < PL.min)) debut -= 1;
  if (debut >= pts.length - 1) return '';
  const d = pts.slice(debut).map((v, i) => (i ? 'L' : 'M') + X(debut + i).toFixed(1) + ' ' + Y(v).toFixed(1)).join('');
  return '<path d="' + d + '" fill="none" stroke="#E63C0D" stroke-width="3" vector-effect="non-scaling-stroke"/>';
};
