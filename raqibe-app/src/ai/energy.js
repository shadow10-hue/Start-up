// Raqibe · excès de consommation, en dirhams.
//
// L'excès se mesure contre la MÉDIANE d'équipements semblables, pas contre un
// chiffre choisi. La cause probable est scorée à partir de trois signaux
// mesurés : les ouvertures de porte, le délai depuis le dernier dégivrage et
// la durée des cycles du compresseur.
//
// Le prix du kWh est une HYPOTHÈSE de pilote, pas un tarif : toute vue qui
// affiche un montant doit le dire.

import { arrondi } from '../rng.js';
import { PRICING } from '../config.js';

/** Jours observés pour la consommation courante. */
export const FENETRE_JOURS = 7;

/**
 * Causes possibles d'un excès, avec le signal qui les trahit.
 * `pire` : valeur du signal au-delà de laquelle la cause est pleinement
 * retenue. En deçà, sa part est proportionnelle.
 */
export const CAUSES = Object.freeze([
  Object.freeze({
    cle: 'joint', libelle: 'Joint de porte usé',
    aide: 'Le froid fuit en continu, même porte fermée.'
  }),
  Object.freeze({
    cle: 'ouvertures', libelle: 'Trop d\'ouvertures',
    aide: 'Chaque ouverture fait entrer de l\'air chaud.'
  }),
  Object.freeze({
    cle: 'degivrage', libelle: 'Dégivrage en retard',
    aide: 'La glace isole l\'évaporateur : le groupe travaille pour rien.'
  })
]);

/**
 * @typedef {Object} BilanEnergie
 * @property {number} kwhJour         - consommation moyenne observée
 * @property {number} medianeCohorte  - médiane des équipements semblables
 * @property {number} excesPct        - écart à la médiane, en %
 * @property {number} excesKwhMois
 * @property {number} excesDhMois     - HYPOTHÈSE au prix du kWh configuré
 * @property {number} prixKwhDh
 * @property {boolean} hypothese      - toujours vrai : ce sont des hypothèses
 * @property {number} tailleCohorte
 * @property {{cle: string, libelle: string, partPct: number, aide: string, mesure: string}[]} causes
 * @property {string} methode
 */

/**
 * Chiffre l'excès de consommation et en cherche la cause.
 *
 * @param {Object} o
 * @param {import('../data/types.js').EnergyDaily[]} o.energie - jours de CET équipement
 * @param {number[]} o.cohorte            - kWh/jour d'équipements semblables
 * @param {import('../data/types.js').Reading[]} [o.readings] - pour les signaux
 * @param {number} [o.prixKwhDh]
 * @param {number} [o.pasMin=5]
 * @returns {BilanEnergie|null} null si l'on n'a pas de quoi comparer
 */
export const energie = (o) => {
  const prixKwhDh = o.prixKwhDh ?? PRICING.kwhDh;
  const jours = [...o.energie].sort((a, b) => a.jour.localeCompare(b.jour));
  if (jours.length === 0 || !o.cohorte || o.cohorte.length < 3) return null;

  const recents = jours.slice(-FENETRE_JOURS);
  const kwhJour = moyenne(recents.map((j) => j.kwh));
  const medianeCohorte = mediane(o.cohorte);
  if (!medianeCohorte || medianeCohorte <= 0) return null;

  const excesKwhJour = Math.max(0, kwhJour - medianeCohorte);
  const excesPct = arrondi(100 * (kwhJour / medianeCohorte - 1), 0);
  const excesKwhMois = arrondi(excesKwhJour * 30, 1);

  return Object.freeze({
    kwhJour: arrondi(kwhJour, 2),
    medianeCohorte: arrondi(medianeCohorte, 2),
    excesPct,
    excesKwhMois,
    excesDhMois: Math.round(excesKwhMois * prixKwhDh),
    prixKwhDh,
    hypothese: true,
    tailleCohorte: o.cohorte.length,
    causes: excesKwhJour > 0
      ? chercheCauses(recents, jours, o.readings ?? [], o.pasMin ?? 5)
      : Object.freeze([]),
    methode: `écart à la médiane de ${o.cohorte.length} équipements semblables`
  });
};

/**
 * Répartit l'excès entre les causes possibles, d'après des signaux mesurés.
 * Les parts sont normalisées à 100 % pour pouvoir être affichées côte à côte.
 *
 * @returns {object[]}
 */
const chercheCauses = (recents, tousJours, readings, pasMin) => {
  const reference = tousJours.slice(0, Math.max(1, tousJours.length - FENETRE_JOURS));

  // Signal 1 · ouvertures : combien de plus qu'avant ?
  const ouvRecent = moyenne(recents.map((j) => j.ouvertures ?? 0));
  const ouvRef = moyenne(reference.map((j) => j.ouvertures ?? 0));
  const deriveOuv = ouvRef > 0 ? (ouvRecent - ouvRef) / ouvRef : 0;

  // Signal 2 · dégivrage : depuis combien de jours n'a-t-il pas eu lieu ?
  const joursSansDegivrage = compteJoursSansDegivrage(readings, pasMin);

  // Signal 3 · joint usé : le groupe tourne plus alors que les ouvertures
  // n'ont pas bougé. C'est la signature d'une fuite permanente.
  const marcheRecent = moyenne(recents.map((j) => j.minutesMarche ?? 0));
  const marcheRef = moyenne(reference.map((j) => j.minutesMarche ?? 0));
  const deriveMarche = marcheRef > 0 ? (marcheRecent - marcheRef) / marcheRef : 0;
  const fuite = Math.max(0, deriveMarche - Math.max(0, deriveOuv));

  const bruts = {
    ouvertures: Math.max(0, deriveOuv),
    degivrage: joursSansDegivrage > SEUIL_DEGIVRAGE_JOURS
      ? (joursSansDegivrage - SEUIL_DEGIVRAGE_JOURS) / SEUIL_DEGIVRAGE_JOURS
      : 0,
    joint: fuite
  };

  const total = Object.values(bruts).reduce((s, v) => s + v, 0);

  // Aucun signal ne ressort : on le dit plutôt que de désigner un coupable.
  if (total <= 0) {
    return Object.freeze([Object.freeze({
      cle: 'inconnue',
      libelle: 'Cause non identifiée',
      partPct: 100,
      aide: 'La consommation dépasse la médiane sans qu\'un signal explique pourquoi.',
      mesure: 'aucun signal au-dessus du bruit'
    })]);
  }

  const mesures = {
    ouvertures: `${arrondi(ouvRecent, 0)} ouvertures par jour contre ${arrondi(ouvRef, 0)} auparavant`,
    degivrage: `dernier dégivrage il y a ${joursSansDegivrage} jour(s)`,
    joint: `compresseur en marche ${arrondi(marcheRecent, 0)} min par jour contre ${arrondi(marcheRef, 0)} auparavant`
  };

  return Object.freeze(CAUSES
    .map((c) => Object.freeze({
      cle: c.cle,
      libelle: c.libelle,
      partPct: Math.round(100 * bruts[c.cle] / total),
      aide: c.aide,
      mesure: mesures[c.cle]
    }))
    .filter((c) => c.partPct > 0)
    .sort((a, b) => b.partPct - a.partPct));
};

/** Au-delà, un dégivrage est considéré en retard. */
const SEUIL_DEGIVRAGE_JOURS = 7;

/**
 * Nombre de jours depuis le dernier dégivrage détecté. Un dégivrage se
 * reconnaît à une remontée de température alors que le compresseur est
 * arrêté, en pleine nuit.
 *
 * @param {import('../data/types.js').Reading[]} readings
 * @param {number} pasMin
 * @returns {number}
 */
export const compteJoursSansDegivrage = (readings, pasMin = 5) => {
  if (readings.length === 0) return 0;
  const parJour = new Map();

  readings.forEach((r, i) => {
    const h = new Date(r.ts).getUTCHours();
    if (h !== 2 && h !== 3) return;
    const precedent = readings[i - 1];
    if (!precedent || precedent.t1 === null || r.t1 === null) return;
    // Remontée nette alors que le groupe ne tourne pas.
    if (r.t1 - precedent.t1 >= 0.4 && (r.amps ?? 0) === 0) {
      parJour.set(r.ts.slice(0, 10), true);
    }
  });

  const dernierJour = readings.at(-1).ts.slice(0, 10);
  const jours = [...parJour.keys()].sort();
  if (jours.length === 0) return 999;

  const ecartMs = Date.parse(dernierJour) - Date.parse(jours.at(-1));
  return Math.round(ecartMs / 86_400_000);
};

/**
 * Gains possibles, en dirhams par mois, pour chaque geste proposé.
 * La part de l'excès attribuée à une cause devient le gain de son geste :
 * aucun montant n'est écrit à la main.
 *
 * @param {BilanEnergie} bilan
 * @returns {{cle: string, geste: string, gainDhMois: number}[]}
 */
export const gestes = (bilan) => {
  if (!bilan || bilan.excesDhMois <= 0) return Object.freeze([]);
  const GESTE = {
    joint: 'Faire remplacer le joint de porte',
    ouvertures: 'Limiter et raccourcir les ouvertures',
    degivrage: 'Lancer un dégivrage complet',
    inconnue: 'Faire vérifier l\'installation par le frigoriste'
  };
  return Object.freeze(bilan.causes.map((c) => Object.freeze({
    cle: c.cle,
    geste: GESTE[c.cle] ?? 'Faire vérifier l\'installation',
    gainDhMois: Math.round(bilan.excesDhMois * c.partPct / 100)
  })));
};

const moyenne = (v) => (v.length === 0 ? 0 : v.reduce((s, x) => s + x, 0) / v.length);

const mediane = (v) => {
  if (!v || v.length === 0) return null;
  const t = [...v].sort((a, b) => a - b);
  const m = Math.floor(t.length / 2);
  return t.length % 2 ? t[m] : (t[m - 1] + t[m]) / 2;
};
