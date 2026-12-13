// Raqibe · générateur pseudo-aléatoire à graine.
// Math.random() est interdit dans la génération des données : sans graine,
// deux exécutions donneraient des fixtures différentes et le test de hash
// du critère d'acceptation n° 1 ne pourrait pas passer.

/**
 * Hachage de chaîne vers 4 entiers 32 bits, pour amorcer le générateur.
 * (cyrb128, domaine public)
 * @param {string} str
 * @returns {[number, number, number, number]}
 */
const cyrb128 = (str) => {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
};

/**
 * @typedef {Object} Rng
 * @property {() => number} next      - flottant dans [0, 1[.
 * @property {(min: number, max: number) => number} entre  - flottant dans [min, max[.
 * @property {(min: number, max: number) => number} entier - entier dans [min, max].
 * @property {<T>(liste: readonly T[]) => T} choix         - un élément de la liste.
 * @property {(p: number) => boolean} chance               - vrai avec la probabilité p.
 * @property {() => number} normale    - loi normale centrée réduite (Box-Muller).
 * @property {(suffixe: string) => Rng} derive - sous-générateur indépendant et reproductible.
 */

/**
 * Crée un générateur déterministe à partir d'une graine textuelle.
 * Algorithme sfc32 : rapide, bonne distribution, état de 128 bits.
 * @param {string} graine
 * @returns {Rng}
 */
export const rng = (graine) => {
  if (typeof graine !== 'string' || graine.length === 0) {
    throw new Error('La graine doit être une chaîne non vide.');
  }
  let [a, b, c, d] = cyrb128(graine);

  const next = () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };

  const self = {
    next,
    entre: (min, max) => min + next() * (max - min),
    entier: (min, max) => Math.floor(min + next() * (max - min + 1)),
    choix: (liste) => {
      if (!Array.isArray(liste) || liste.length === 0) {
        throw new Error('choix attend une liste non vide.');
      }
      return liste[Math.floor(next() * liste.length)];
    },
    chance: (p) => next() < p,
    normale: () => {
      // Box-Muller. On écarte 0 pour éviter log(0).
      let u = 0;
      while (u === 0) u = next();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
    },
    derive: (suffixe) => rng(`${graine}::${suffixe}`)
  };
  return Object.freeze(self);
};

/**
 * Arrondi stable à n décimales. Les données générées passent toutes par là :
 * sans cela, les flottants bruts feraient varier le hash des fixtures selon
 * la plateforme.
 * @param {number} v
 * @param {number} [dec=2]
 * @returns {number}
 */
export const arrondi = (v, dec = 2) => {
  const f = 10 ** dec;
  return Math.round(v * f) / f;
};
