// Raqibe · horloge injectable.
// Aucun Date.now() ne doit traîner ailleurs dans le code métier : tout passe
// par une horloge, pour que les tests puissent figer le temps.

/**
 * @typedef {Object} Clock
 * @property {() => number} now        - millisecondes depuis l'époque.
 * @property {() => Date}   date       - la même chose en Date.
 */

/**
 * Horloge réelle, branchée sur le système.
 * @returns {Clock}
 */
export const systemClock = () => Object.freeze({
  now: () => Date.now(),
  date: () => new Date()
});

/**
 * Horloge figée puis avancée à la main. Sert aux tests et au rejeu.
 * @param {number|string|Date} depart - instant initial.
 * @returns {Clock & {avance: (ms: number) => void, cale: (t: number|string|Date) => void}}
 */
export const fixedClock = (depart) => {
  let t = toMs(depart);
  return Object.freeze({
    now: () => t,
    date: () => new Date(t),
    /** Avance l'horloge de `ms` millisecondes. */
    avance: (ms) => {
      if (!Number.isFinite(ms)) throw new Error('avance attend un nombre de millisecondes.');
      t += ms;
    },
    /** Repositionne l'horloge sur un instant précis. */
    cale: (instant) => { t = toMs(instant); }
  });
};

/** Minutes converties en millisecondes, pour éviter les 60 * 1000 partout. */
export const minutes = (n) => n * 60_000;

/** Heures converties en millisecondes. */
export const heures = (n) => n * 3_600_000;

/** Jours convertis en millisecondes. */
export const jours = (n) => n * 86_400_000;

/**
 * @param {number|string|Date} v
 * @returns {number}
 */
function toMs(v) {
  const ms = v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(v);
  if (!Number.isFinite(ms)) throw new Error(`Instant invalide : ${String(v)}`);
  return ms;
}
