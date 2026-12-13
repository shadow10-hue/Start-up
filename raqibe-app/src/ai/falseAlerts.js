// Raqibe · fausses alertes évitées.
//
// On rejoue DEUX détecteurs sur la même série :
//   - la règle fixe : « hors plage = alerte », ce que fait un thermostat ;
//   - le filtre de contexte : la même règle, mais qui sait reconnaître un
//     dégivrage, un créneau de collecte, un service, une livraison ou une
//     micro-coupure.
// La différence entre les deux, c'est le nombre d'appels inutiles qu'Raqibe
// n'a pas passés. Chaque ligne porte SA raison, calculée, pas rédigée.

import { arrondi } from '../rng.js';
import { DEGIVRAGE, SEUILS } from '../data/types.js';

/** Durée minimale d'un écart pour qu'un thermostat le signale, en minutes. */
const DUREE_SIGNALEE_MIN = 10;

/** Tolérance autour de l'heure de dégivrage, en minutes. */
const MARGE_DEGIVRAGE_MIN = 25;

/**
 * Limites au-delà desquelles un contexte n'excuse plus un écart.
 *
 * Sans limite, le filtre devenait complaisant : un créneau de service déclaré
 * de 11:00 à 23:00 couvre la moitié de la journée et excusait 191 écarts sur
 * 192, ne laissant qu'une seule alerte en 30 jours. Un filtre qui supprime
 * tout n'est plus un filtre.
 *
 * Mais une limite UNIQUE ne convient pas non plus : une ouverture de frigo de
 * pharmacie fait un écart bref et faible, tandis qu'une collecte de lait tiède
 * monte légitimement à 8 °C pendant 85 min — c'est le procédé normal, pas un
 * incident. Chaque contexte porte donc sa propre tolérance, et `attendu`
 * permet à un créneau déclaré de préciser la sienne.
 */
const TOLERANCES = Object.freeze({
  // Une porte refermée : le froid revient vite.
  porte: Object.freeze({ dureeMin: 45, depassementC: 4 }),
  // Un créneau de travail ordinaire (service, réassort, comptoir).
  creneau: Object.freeze({ dureeMin: 45, depassementC: 4 }),
  // Un créneau d'apport de produit tiède : collecte de lait, lot du champ.
  apport: Object.freeze({ dureeMin: 150, depassementC: 7 })
});

/** Les motifs reconnus, avec leur explication type. */
export const MOTIFS = Object.freeze({
  degivrage: 'Cycle de dégivrage automatique : la température revient seule.',
  creneau: 'Écart pendant un créneau de travail déclaré : activité normale.',
  porte: 'Porte ou couvercle ouvert : le froid revient une fois refermé.',
  microcoupure: 'Coupure trop brève pour réchauffer l\'enceinte.',
  reprise: 'Retour dans la plage avant le délai d\'alerte.'
});

/**
 * @typedef {Object} FausseAlerte
 * @property {string} debut        - horodatage du début de l'écart
 * @property {number} dureeMin
 * @property {number} pic          - température la plus éloignée, °C
 * @property {string} motif        - clé dans MOTIFS
 * @property {string} explication  - phrase construite à partir des mesures
 */

/**
 * @typedef {Object} BilanFaussesAlertes
 * @property {number} regleFixe    - alertes qu'un thermostat aurait levées
 * @property {number} avecContexte - alertes qu'Raqibe lève réellement
 * @property {number} evitees
 * @property {FausseAlerte[]} details
 * @property {string} methode
 */

/**
 * Compare les deux détecteurs sur une série.
 *
 * @param {Object} o
 * @param {import('../data/types.js').Reading[]} o.readings
 * @param {{min: number, max: number}} o.plage
 * @param {import('../data/types.js').Creneau[]} [o.creneaux] - horaires du site
 * @param {number} [o.pasMin=5]
 * @param {number} [o.max=10] - nombre de détails rendus
 * @returns {BilanFaussesAlertes}
 */
export const faussesAlertes = (o) => {
  const pasMin = o.pasMin ?? 5;
  const creneaux = o.creneaux ?? [];
  const ecarts = decoupeEcarts(o.readings, o.plage, pasMin);

  // La règle fixe signale tout écart qui dure assez pour sonner.
  const signales = ecarts.filter((e) => e.dureeMin >= DUREE_SIGNALEE_MIN);

  const juges = signales.map((e) => ({ ...e, ...juge(e, o.readings, creneaux, o.plage) }));
  const evitees = juges.filter((e) => e.motif !== null);

  return Object.freeze({
    regleFixe: signales.length,
    avecContexte: signales.length - evitees.length,
    evitees: evitees.length,
    details: Object.freeze(
      [...evitees]
        .sort((a, b) => Date.parse(b.debut) - Date.parse(a.debut))
        .slice(0, o.max ?? 10)
        .map((e) => Object.freeze({
          debut: e.debut,
          dureeMin: e.dureeMin,
          pic: e.pic,
          motif: e.motif,
          explication: e.explication
        }))
    ),
    methode: 'règle fixe rejouée contre filtre de contexte sur la même série'
  });
};

/**
 * Découpe la série en écarts hors plage consécutifs.
 * @returns {{debut: string, fin: string, pic: number, dureeMin: number, i: number}[]}
 */
const decoupeEcarts = (readings, plage, pasMin) => {
  const out = [];
  let courant = null;

  readings.forEach((r, i) => {
    const mesure = r.t1;
    const hors = mesure !== null && mesure !== undefined && (mesure > plage.max || mesure < plage.min);
    if (hors) {
      if (!courant) courant = { debut: r.ts, fin: r.ts, pic: mesure, n: 1, i };
      else {
        courant.fin = r.ts;
        courant.n++;
        if (ecartA(mesure, plage) > ecartA(courant.pic, plage)) courant.pic = mesure;
      }
      return;
    }
    if (courant) { out.push(ferme(courant, pasMin)); courant = null; }
  });
  if (courant) out.push(ferme(courant, pasMin));
  return out;
};

const ferme = (c, pasMin) => ({
  debut: c.debut, fin: c.fin, pic: arrondi(c.pic, 1), dureeMin: c.n * pasMin, i: c.i
});

const ecartA = (v, plage) => (v > plage.max ? v - plage.max : plage.min - v);

/**
 * Décide si un écart s'explique par un évènement connu.
 * Rend un motif, ou null si l'alerte est légitime.
 *
 * @returns {{motif: string|null, explication: string}}
 */
const juge = (ecart, readings, creneaux, plage) => {
  const r = readings[ecart.i];
  const d = new Date(ecart.debut);
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes();

  // Une coupure franche ou une sonde muette n'est jamais une fausse alerte.
  if (r && r.secteur === false && ecart.dureeMin * 60 > SEUILS.coupureIgnoreeS) {
    return { motif: null, explication: '' };
  }
  if (r && (r.t1 === null || r.t1 === undefined)) {
    return { motif: null, explication: '' };
  }

  // Un écart trop long ou trop violent pour SON contexte n'est pas excusable :
  // le froid aurait dû revenir depuis longtemps.
  const depassement = ecartA(ecart.pic, plage);
  const tenable = (t) => ecart.dureeMin <= t.dureeMin && depassement <= t.depassementC;

  // Dégivrage : autour de l'heure prévue, et de la bonne durée.
  const heureDeg = DEGIVRAGE.heure * 60;
  if (Math.abs(minute - heureDeg) <= MARGE_DEGIVRAGE_MIN
    && ecart.dureeMin <= DEGIVRAGE.dureeMinMax + 15) {
    return {
      motif: 'degivrage',
      explication: `Dégivrage de ${heure(ecart.debut)} : ${fr(ecart.pic)} °C pendant ${ecart.dureeMin} min, ${MOTIFS.degivrage}`
    };
  }

  // Créneau de travail déclaré : collecte, service, tournée, réassort.
  // Testé avant la porte, parce qu'un créneau d'apport tolère davantage et
  // que ses écarts commencent justement par une ouverture.
  const creneau = creneauCouvrant(minute, d.getUTCDay(), creneaux);
  if (creneau) {
    const tol = creneau.apport ? TOLERANCES.apport : TOLERANCES.creneau;
    if (tenable(tol)) {
      const quoi = creneau.apport
        ? `Apport de produit pendant le créneau ${creneau.debut}–${creneau.fin}`
        : `Écart pendant le créneau ${creneau.debut}–${creneau.fin}`;
      return {
        motif: 'creneau',
        explication: `${quoi} : ${fr(ecart.pic)} °C pendant ${ecart.dureeMin} min à partir de ${heure(ecart.debut)}. ${MOTIFS.creneau}`
      };
    }
  }

  // Porte ouverte au départ de l'écart, et écart qui ne s'éternise pas.
  const porteAvant = readings.slice(Math.max(0, ecart.i - 2), ecart.i + 1).some((x) => x.porte);
  if (porteAvant && tenable(TOLERANCES.porte)) {
    return {
      motif: 'porte',
      explication: `Porte ouverte à ${heure(ecart.debut)} : ${fr(ecart.pic)} °C pendant ${ecart.dureeMin} min, ${MOTIFS.porte}`
    };
  }

  return { motif: null, explication: '' };
};

/** Le créneau déclaré qui couvre cette minute, s'il existe. */
const creneauCouvrant = (minute, jour, creneaux) => creneaux.find((c) => {
  if (Array.isArray(c.jours) && c.jours.length > 0 && !c.jours.includes(jour)) return false;
  const debut = enMinutes(c.debut), fin = enMinutes(c.fin);
  return minute >= debut && minute <= fin;
}) ?? null;

const enMinutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Heure lisible, sans les secondes. */
const heure = (ts) => ts.slice(11, 16);

/** Virgule décimale, comme partout dans l'app. */
const fr = (v) => String(v).replace('.', ',');

/**
 * Micro-coupures filtrées : coupures de courant trop brèves pour avoir le
 * moindre effet. Comptées à part, parce qu'elles ne produisent souvent aucun
 * écart de température — donc aucun écart à expliquer.
 *
 * @param {import('../data/types.js').Reading[]} readings
 * @param {number} [pasMin=5]
 * @returns {{nombre: number, details: {debut: string, dureeS: number}[]}}
 */
export const microCoupures = (readings, pasMin = 5) => {
  const details = [];
  let debut = null, n = 0;

  for (const r of readings) {
    if (r.secteur === false) {
      if (debut === null) { debut = r.ts; n = 0; }
      n++;
      continue;
    }
    if (debut !== null) {
      const dureeS = n * pasMin * 60;
      if (dureeS <= SEUILS.coupureIgnoreeS) details.push({ debut, dureeS });
      debut = null;
    }
  }
  return { nombre: details.length, details: Object.freeze(details) };
};
