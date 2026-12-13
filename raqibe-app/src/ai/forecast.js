// Raqibe · prévision de température à 60 minutes.
//
// Ce n'est PAS un modèle appris. C'est un lissage de Holt (tendance
// exponentielle) sur les 90 dernières minutes, avec une bande d'incertitude
// tirée de l'erreur résiduelle. Honnête sur ce qu'il sait faire : prolonger
// une tendance, pas deviner un évènement.
//
// La confiance affichée vient de l'erreur de prévision mesurée sur les 7
// derniers jours de la même série, pas d'un chiffre choisi.

import { arrondi } from '../rng.js';

/** Fenêtre d'observation, en minutes. */
export const FENETRE_MIN = 90;

/** Horizon de prévision, en minutes. */
export const HORIZON_MIN = 60;

/** Lissage du niveau et de la tendance. Holt classique. */
const ALPHA = 0.35;
const BETA = 0.12;

/** Au-dessous de ce nombre de points, on ne prévoit rien. */
const MIN_POINTS = 6;

/** Multiplicateur de la bande d'incertitude (environ 1 écart-type). */
const BANDE = 1.0;

/**
 * Marge sous le bas de plage où la prévision de refroidissement s'arrête.
 * Un thermostat réglé dans la plage ne laisse pas la température plonger
 * bien au-dessous ; sans cette borne, prolonger une pente de descente
 * annoncerait des valeurs négatives dans un frigo réglé à 3 °C.
 */
const MARGE_PLANCHER = 0.5;

/**
 * @typedef {Object} Prevision
 * @property {{ts: string, t: number}[]} passe    - les points observés
 * @property {{ts: string, t: number, bas: number, haut: number}[]} futur
 * @property {string|null} franchissementTs - quand la plage sera dépassée
 * @property {number|null} franchissementMin - dans combien de minutes
 * @property {number} confiancePct           - 0 à 100, mesurée
 * @property {number} penteParHeure          - °C par heure
 * @property {boolean} sort                  - sortira de la plage sous l'horizon
 * @property {string} methode
 */

/**
 * Prévoit la température des prochaines minutes.
 *
 * @param {import('../data/types.js').Reading[]} readings - série triée
 * @param {Object} o
 * @param {{min: number, max: number}} o.plage
 * @param {number} [o.horizonMin]
 * @param {number} [o.confiancePct] - mesurée par confianceMesuree()
 * @param {number} [o.pasMin=5]
 * @returns {Prevision|null} null si la série est trop maigre
 */
export const prevoit = (readings, o) => {
  const pasMin = o.pasMin ?? 5;
  const horizon = o.horizonMin ?? HORIZON_MIN;
  const nbPoints = Math.ceil(FENETRE_MIN / pasMin);

  const mesures = readings.filter((r) => r.t1 !== null && r.t1 !== undefined).slice(-nbPoints);
  if (mesures.length < MIN_POINTS) return null;

  const { niveau, tendance, residus } = holt(mesures.map((r) => r.t1));

  // Écart-type des résidus : l'incertitude du modèle sur cette série.
  const sigma = ecartType(residus);
  const dernierTs = Date.parse(mesures.at(-1).ts);
  const pentePourPas = tendance;

  // En refroidissement, la courbe ne descend pas indéfiniment : le groupe
  // s'arrête à sa consigne. Prolonger la pente sans borne annoncerait des
  // températures négatives dans un frigo réglé à 3 °C. On plafonne donc la
  // descente au bas de la plage, que le thermostat ne laisse pas franchir.
  const plancher = o.plage.min - MARGE_PLANCHER;

  const futur = [];
  for (let k = 1; k * pasMin <= horizon; k++) {
    const brut = niveau + pentePourPas * k;
    const t = pentePourPas < 0 ? Math.max(brut, plancher) : brut;
    // L'incertitude grandit avec l'horizon : racine du nombre de pas.
    const marge = BANDE * sigma * Math.sqrt(k);
    futur.push(Object.freeze({
      ts: new Date(dernierTs + k * pasMin * 60_000).toISOString(),
      t: arrondi(t, 1),
      bas: arrondi(t - marge, 1),
      haut: arrondi(t + marge, 1)
    }));
  }

  const franchi = premierFranchissement(futur, o.plage);

  return Object.freeze({
    passe: mesures.map((r) => Object.freeze({ ts: r.ts, t: r.t1 })),
    futur: Object.freeze(futur),
    franchissementTs: franchi ? franchi.ts : null,
    franchissementMin: franchi ? franchi.minutes : null,
    confiancePct: o.confiancePct ?? 0,
    penteParHeure: arrondi(pentePourPas * (60 / pasMin), 2),
    sort: franchi !== null,
    methode: 'lissage de tendance (Holt) sur 90 min'
  });
};

/**
 * Lissage de Holt : niveau et tendance, sans saisonnalité.
 * @param {number[]} y
 * @returns {{niveau: number, tendance: number, residus: number[]}}
 */
const holt = (y) => {
  let niveau = y[0];
  let tendance = y[1] - y[0];
  const residus = [];

  for (let i = 1; i < y.length; i++) {
    const prevu = niveau + tendance;
    residus.push(y[i] - prevu);
    const nouveauNiveau = ALPHA * y[i] + (1 - ALPHA) * prevu;
    tendance = BETA * (nouveauNiveau - niveau) + (1 - BETA) * tendance;
    niveau = nouveauNiveau;
  }
  return { niveau, tendance, residus };
};

/** Écart-type d'une liste. */
const ecartType = (v) => {
  if (v.length < 2) return 0.2;
  const m = v.reduce((s, x) => s + x, 0) / v.length;
  const varr = v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1);
  return Math.max(0.1, Math.sqrt(varr));
};

/**
 * Premier point de la prévision qui sort de la plage.
 * On utilise la valeur centrale, pas la borne haute : annoncer un
 * franchissement dès que la bande l'effleure donnerait trop d'alertes.
 */
const premierFranchissement = (futur, plage) => {
  for (let i = 0; i < futur.length; i++) {
    const p = futur[i];
    if (p.t > plage.max || p.t < plage.min) {
      return { ts: p.ts, minutes: (i + 1) * 5 };
    }
  }
  return null;
};

/**
 * Confiance de la prévision, MESURÉE sur l'historique : on rejoue la
 * prévision sur les 7 derniers jours et on regarde de combien elle s'est
 * trompée. Une erreur médiane faible donne une confiance élevée.
 *
 * @param {import('../data/types.js').Reading[]} readings - au moins 7 jours
 * @param {Object} [o]
 * @param {number} [o.pasMin=5]
 * @param {number} [o.horizonMin=60]
 * @param {number} [o.echantillons=40] - nombre de rejeux
 * @returns {{confiancePct: number, erreurMedianeC: number, n: number}}
 */
export const confianceMesuree = (readings, o = {}) => {
  const pasMin = o.pasMin ?? 5;
  const horizon = o.horizonMin ?? HORIZON_MIN;
  const echantillons = o.echantillons ?? 40;

  const mesures = readings.filter((r) => r.t1 !== null && r.t1 !== undefined);
  const parJour = Math.round((24 * 60) / pasMin);
  const fenetre = mesures.slice(-7 * parJour);
  const pasHorizon = Math.round(horizon / pasMin);
  const nbPoints = Math.ceil(FENETRE_MIN / pasMin);

  if (fenetre.length < nbPoints + pasHorizon + 1) {
    return { confiancePct: 0, erreurMedianeC: 0, n: 0 };
  }

  // Points de départ régulièrement espacés dans la fenêtre.
  const premier = nbPoints;
  const dernier = fenetre.length - pasHorizon - 1;
  const pas = Math.max(1, Math.floor((dernier - premier) / echantillons));

  const erreurs = [];
  for (let i = premier; i <= dernier; i += pas) {
    const p = prevoit(fenetre.slice(0, i), { plage: { min: -99, max: 99 }, pasMin, horizonMin: horizon });
    if (!p || p.futur.length === 0) continue;
    const attendu = fenetre[i + pasHorizon - 1];
    if (!attendu) continue;
    erreurs.push(Math.abs(p.futur.at(-1).t - attendu.t1));
  }
  if (erreurs.length === 0) return { confiancePct: 0, erreurMedianeC: 0, n: 0 };

  erreurs.sort((a, b) => a - b);
  const mediane = erreurs[Math.floor(erreurs.length / 2)];

  return {
    confiancePct: confianceDepuisErreur(mediane),
    erreurMedianeC: arrondi(mediane, 2),
    n: erreurs.length
  };
};

/**
 * Traduit une erreur médiane en confiance affichable.
 * 0,5 °C d'erreur -> environ 90 % ; 2 °C -> environ 50 % ; au-delà de 4 °C
 * la prévision ne vaut rien et on le dit.
 * @param {number} erreurC
 * @returns {number} 0 à 100
 */
export const confianceDepuisErreur = (erreurC) => {
  const ERREUR_NULLE = 0.25;
  const ERREUR_INUTILE = 4;
  if (erreurC <= ERREUR_NULLE) return 95;
  if (erreurC >= ERREUR_INUTILE) return 10;
  const part = (erreurC - ERREUR_NULLE) / (ERREUR_INUTILE - ERREUR_NULLE);
  return Math.round(95 - part * 85);
};
