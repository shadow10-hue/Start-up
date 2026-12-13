/**
 * Raqibe · regles de detection par metier.
 *
 * Fonctions pures, sans DOM : elles lisent une suite de releves et disent
 * quelle alerte se declenche. Les seuils reprennent ceux des profils metier
 * du serveur (MVP/bared/profiles/*.json) ; ce sont des seuils reperes, a
 * confirmer avec le client (pharmacien responsable, laiterie...).
 *
 * Un releve : { t: minute, temp: °C ou null, door: booleen (facultatif) }.
 * Les releves sont tries par t croissant. Un releve vaut jusqu'au suivant
 * (ou jusqu'a "now" pour le dernier).
 */

/** Seuils par categorie de l'application (cle CAT de index.html). */
export const SEUILS = {
  lait:     { lo: 0, hi: 4, horsPlageMax: 30, porteMax: 2,  regles: ['temp', 'cool', 'power', 'mute', 'probe'] },
  pharma:   { lo: 2, hi: 8, horsPlageMax: 30, porteMax: 2,  regles: ['temp', 'oor', 'door', 'power', 'mute', 'probe'] },
  resto:    { lo: 0, hi: 4, horsPlageMax: 30, porteMax: 5,  regles: ['temp', 'oor', 'door', 'power', 'mute', 'probe'] },
  commerce: { lo: 0, hi: 4, horsPlageMax: 30, porteMax: 5,  regles: ['temp', 'oor', 'door', 'power', 'mute', 'probe'] },
  entrepot: { lo: 0, hi: 4, horsPlageMax: 60, porteMax: 10, regles: ['temp', 'oor', 'door', 'power', 'mute', 'probe'] },
  camion:   { lo: 0, hi: 6, horsPlageMax: 20, porteMax: 5,  regles: ['temp', 'oor', 'door', 'mute', 'probe'] }
};

/** Fenetre de la regle "hors plage cumulee" : 24 h glissantes. */
export const FENETRE_MIN = 24 * 60;

export const seuilsDe = (cat) => SEUILS[cat] || SEUILS.lait;

/** Minutes pendant lesquelles la porte est restee ouverte SANS interruption, jusqu'a now. */
export const porteOuverteMin = (releves, now) => {
  let debut = null;
  for (const r of releves) {
    if (r.t > now) break;
    if (r.door) { if (debut === null) debut = r.t; } else debut = null;
  }
  return debut === null ? 0 : Math.max(0, now - debut);
};

/** Minutes cumulees hors de [lo, hi] sur la fenetre glissante qui se termine a now. */
export const horsPlageMin = (releves, lo, hi, now, fenetre = FENETRE_MIN) => {
  const debut = now - fenetre;
  let total = 0;
  releves.forEach((r, i) => {
    if (r.t > now || r.temp === null || r.temp === undefined) return;
    const fin = Math.min(now, i + 1 < releves.length ? releves[i + 1].t : now);
    const a = Math.max(r.t, debut);
    if (fin > a && (r.temp < lo || r.temp > hi)) total += fin - a;
  });
  return total;
};

/**
 * Regles declenchees a l'instant now pour une categorie.
 * Renvoie une liste de { cle, valeur } : 'door' (minutes porte ouverte),
 * 'oor' (minutes hors plage sur 24 h), 'temp' (derniere temperature hors plage).
 */
export const evaluer = (cat, releves, now) => {
  const s = seuilsDe(cat), out = [];
  const passes = releves.filter((r) => r.t <= now);
  const dernier = passes[passes.length - 1];
  if (s.regles.includes('door')) {
    const m = porteOuverteMin(passes, now);
    if (m >= s.porteMax) out.push({ cle: 'door', valeur: m });
  }
  if (s.regles.includes('oor')) {
    const m = horsPlageMin(passes, s.lo, s.hi, now);
    if (m >= s.horsPlageMax) out.push({ cle: 'oor', valeur: m });
  }
  if (dernier && typeof dernier.temp === 'number' && (dernier.temp < s.lo || dernier.temp > s.hi)) {
    out.push({ cle: 'temp', valeur: dernier.temp });
  }
  return out;
};
