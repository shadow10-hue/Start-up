// Raqibe · santé du compresseur, de 0 à 100.
//
// Détection d'anomalie, pas de prédiction apprise : on compare les 7 derniers
// jours de la machine à ses propres jours 1 à 14, pris comme référence. Trois
// facteurs, chacun avec sa contribution au score.
//
// 100 = se comporte comme à la pose. 0 = tous les signaux au rouge.

import { arrondi } from '../rng.js';

/** Jours servant de référence : le comportement « à neuf » de la machine. */
export const REFERENCE_JOURS = Object.freeze({ debut: 1, fin: 14 });

/** Jours observés : l'état récent. */
export const OBSERVATION_JOURS = 7;

/**
 * Les trois facteurs, avec leur poids et la dérive qui annule leur part.
 * `pireDerive` : au-delà de cette dérive relative, le facteur est à 0.
 *
 * Les seuils sont calés sur la règle métier du brief : une hausse de 30 % des
 * démarrages, à elle seule, doit faire tomber le score sous 60. Un compresseur
 * qui démarre un tiers plus souvent court-cycle, et c'est le signe le plus
 * précoce d'un groupe en fin de vie — d'où un poids élevé et une dérive de
 * référence serrée. Le ratio de fatigue 1,30 de MVP/bared/rules.py dit la
 * même chose.
 */
export const FACTEURS = Object.freeze([
  Object.freeze({ cle: 'demarrages', libelle: 'Démarrages par heure', poids: 0.45, pireDerive: 0.30 }),
  Object.freeze({ cle: 'refroidissement', libelle: 'Temps pour refroidir', poids: 0.35, pireDerive: 0.50 }),
  Object.freeze({ cle: 'courantDemarrage', libelle: 'Courant au démarrage', poids: 0.20, pireDerive: 0.35 })
]);

/** En deçà, on refuse de noter : il n'y a pas de quoi conclure. */
const MIN_JOURS_REFERENCE = 5;

/**
 * Nombre minimal d'évènements observés pour qu'un facteur compte.
 *
 * Sans ce garde-fou, un frigo de pharmacie — plage large, sorties rares —
 * produisait une dérive de +88 % sur 7 descentes de référence contre 8
 * observées, soit une médiane de 20 min contre 37,5 min : du bruit
 * d'échantillonnage, pas une usure. Un facteur qui repose sur une poignée
 * de mesures ne doit pas faire chuter un score.
 */
const MIN_EVENEMENTS = 12;

/**
 * @typedef {Object} Sante
 * @property {number} score                 - 0 à 100
 * @property {'bon'|'surveiller'|'mauvais'} verdict
 * @property {{cle: string, libelle: string, derivePct: number, contributionPct: number, penalisant: boolean}[]} facteurs
 * @property {{min: number, max: number}|null} fenetrePanneSemaines
 * @property {number} joursObserves
 * @property {string} methode
 */

/**
 * Note la santé du compresseur.
 *
 * @param {Object} o
 * @param {import('../data/types.js').EnergyDaily[]} o.energie - agrégats journaliers
 * @param {import('../data/types.js').Reading[]} o.readings    - série complète
 * @param {{min: number, max: number}} o.plage
 * @param {number} [o.pasMin=5]
 * @returns {Sante|null} null si l'historique est trop court
 */
export const sante = (o) => {
  const pasMin = o.pasMin ?? 5;
  const jours = [...o.energie].sort((a, b) => a.jour.localeCompare(b.jour));
  if (jours.length < REFERENCE_JOURS.fin + OBSERVATION_JOURS) return null;

  const ref = jours.slice(REFERENCE_JOURS.debut - 1, REFERENCE_JOURS.fin);
  const obs = jours.slice(-OBSERVATION_JOURS);
  if (ref.length < MIN_JOURS_REFERENCE) return null;

  const descenteRef = tempsDescente(o.readings, ref, o.plage, pasMin);
  const descenteObs = tempsDescente(o.readings, obs, o.plage, pasMin);
  const courantRef = courantDemarrage(o.readings, ref);
  const courantObs = courantDemarrage(o.readings, obs);

  const mesures = {
    // Un démarrage par jour suffit : la mesure est robuste, elle compte des
    // évènements fréquents sur 14 jours puis 7.
    demarrages: {
      ref: moyenne(ref.map(demarragesParHeure)),
      obs: moyenne(obs.map(demarragesParHeure)),
      n: Math.min(ref.length, obs.length) * 2
    },
    refroidissement: {
      ref: descenteRef.mediane, obs: descenteObs.mediane,
      n: Math.min(descenteRef.n, descenteObs.n)
    },
    courantDemarrage: {
      ref: courantRef.mediane, obs: courantObs.mediane,
      n: Math.min(courantRef.n, courantObs.n)
    }
  };

  // Dérive relative de chaque facteur : + signifie « ça se dégrade ».
  const facteurs = FACTEURS.map((f) => {
    const { ref: r, obs: v, n } = mesures[f.cle];
    const mesurable = n >= MIN_EVENEMENTS && r > 0 && v !== null && r !== null;
    const derive = mesurable ? (v - r) / r : 0;
    const part = Math.max(0, Math.min(1, derive / f.pireDerive));
    return {
      cle: f.cle,
      libelle: f.libelle,
      derivePct: arrondi(derive * 100, 0),
      // Part du score perdue à cause de ce facteur, en points sur 100.
      perte: arrondi(part * f.poids * 100, 1),
      penalisant: mesurable && derive > 0.05,
      mesurable,
      echantillons: n
    };
  });

  const score = Math.round(Math.max(0, 100 - facteurs.reduce((s, f) => s + f.perte, 0)));
  const pertesTotales = facteurs.reduce((s, f) => s + f.perte, 0);

  return Object.freeze({
    score,
    verdict: verdictDe(score),
    facteurs: Object.freeze(facteurs.map((f) => Object.freeze({
      cle: f.cle,
      libelle: f.libelle,
      derivePct: f.derivePct,
      // Part de la dégradation imputable à ce facteur, en % du total.
      contributionPct: pertesTotales > 0 ? Math.round(100 * f.perte / pertesTotales) : 0,
      penalisant: f.penalisant,
      // Faux quand l'échantillon est trop maigre : la vue doit alors dire
      // « pas assez de données » plutôt qu'afficher une dérive trompeuse.
      mesurable: f.mesurable,
      echantillons: f.echantillons
    }))),
    fenetrePanneSemaines: fenetrePanne(score),
    joursObserves: obs.length,
    methode: 'comparaison des 7 derniers jours aux jours 1 à 14 de la même machine'
  });
};

/** Démarrages par heure d'une journée. */
const demarragesParHeure = (j) => (j.demarrages ?? 0) / 24;

const moyenne = (v) => (v.length === 0 ? 0 : v.reduce((s, x) => s + x, 0) / v.length);

const mediane = (v) => {
  if (v.length === 0) return null;
  const t = [...v].sort((a, b) => a - b);
  const m = Math.floor(t.length / 2);
  return t.length % 2 ? t[m] : (t[m - 1] + t[m]) / 2;
};

/**
 * Temps médian, en minutes, pour ramener la température du haut de plage
 * jusqu'à la consigne. C'est LA mesure qui trahit un compresseur fatigué.
 *
 * @param {import('../data/types.js').Reading[]} readings
 * @param {import('../data/types.js').EnergyDaily[]} jours
 * @param {{min: number, max: number}} plage
 * @param {number} pasMin
 * @returns {{mediane: number|null, n: number}}
 */
const tempsDescente = (readings, jours, plage, pasMin) => {
  const voulus = new Set(jours.map((j) => j.jour));
  const duPerimetre = readings.filter((r) => voulus.has(r.ts.slice(0, 10)) && r.t1 !== null);
  const cible = (plage.min + plage.max) / 2;

  const durees = [];
  let depart = null;
  for (const r of duPerimetre) {
    if (depart === null) {
      if (r.t1 > plage.max) depart = r;
      continue;
    }
    if (r.t1 <= cible) {
      durees.push((Date.parse(r.ts) - Date.parse(depart.ts)) / 60_000);
      depart = null;
    }
  }
  return { mediane: mediane(durees), n: durees.length };
};

/**
 * Courant médian au démarrage du compresseur. Un moteur qui peine appelle
 * davantage à l'allumage.
 * @param {import('../data/types.js').Reading[]} readings
 * @param {import('../data/types.js').EnergyDaily[]} jours
 * @returns {{mediane: number|null, n: number}}
 */
const courantDemarrage = (readings, jours) => {
  const voulus = new Set(jours.map((j) => j.jour));
  const pointes = [];
  let precedentEnMarche = false;
  for (const r of readings) {
    const enMarche = (r.amps ?? 0) > 0;
    if (enMarche && !precedentEnMarche && voulus.has(r.ts.slice(0, 10))) pointes.push(r.amps);
    precedentEnMarche = enMarche;
  }
  return { mediane: mediane(pointes), n: pointes.length };
};

/** Trois paliers, pour éviter un faux sentiment de précision. */
const verdictDe = (score) => {
  if (score >= 75) return 'bon';
  if (score >= 50) return 'surveiller';
  return 'mauvais';
};

/**
 * Fenêtre de panne probable. Volontairement large : c'est une estimation
 * tirée de l'état courant, pas une date.
 * @param {number} score
 * @returns {{min: number, max: number}|null}
 */
const fenetrePanne = (score) => {
  if (score >= 75) return null;
  if (score >= 60) return { min: 6, max: 12 };
  if (score >= 45) return { min: 3, max: 6 };
  return { min: 1, max: 3 };
};
