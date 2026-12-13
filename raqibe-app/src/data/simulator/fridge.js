// Raqibe · modèle physique d'une enceinte froide.
// Newton : la température tend vers l'ambiant quand le groupe est arrêté,
// vers la consigne quand il tourne. Le compresseur cycle en hystérésis.
// Tout est déterministe : le bruit vient du générateur à graine.

import { arrondi } from '../../rng.js';

/**
 * @typedef {Object} EtatFroid
 * @property {number} t          - température, °C
 * @property {boolean} marche    - compresseur en marche
 * @property {number} depuisMin  - minutes dans l'état courant du compresseur
 * @property {number} minutesMarche - cumul des minutes de marche
 * @property {number} demarrages - nombre de démarrages du compresseur
 */

/**
 * @typedef {Object} ReglagesFroid
 * @property {number} cible      - consigne visée, °C
 * @property {number} hysteresis - écart de redémarrage, °C
 * @property {number} ambiant    - température du local, °C
 * @property {number} kFroid     - vitesse de descente, °C/min à pleine charge
 * @property {number} kChaud     - vitesse de remontée vers l'ambiant, par min
 * @property {number} usure      - 1 = neuf. 1,3 = compresseur fatigué.
 */

/**
 * Porte ouverte : l'échange avec le local est bien plus rapide, mais une
 * enceinte froide ne se vide pas de son froid en quelques minutes — l'inertie
 * de la masse refroidie freine la remontée. Facteur calé pour qu'une porte
 * ouverte 14 min fasse monter un tank de 3 °C à environ 7 °C, ce qu'on
 * observe sur le terrain.
 */
/**
 * Réglages de base ; chaque métier les ajuste.
 *
 * kChaud porte l'inertie de l'enceinte : un tank de 2000 L de lait se
 * réchauffe lentement, une caisse de camion très vite.
 *
 * kFroid doit suivre kChaud, sinon le bilan thermique part de travers : une
 * enceinte qui encaisse plus de chaleur a aussi un groupe plus puissant.
 * Sans ça le compresseur sature à 100 % de marche et n'atteint jamais sa
 * consigne. `reglages()` s'en charge à partir d'un seul réglage, l'inertie.
 *
 * porteFacteur : combien l'échange s'accélère porte ouverte.
 */
export const REGLAGES_BASE = Object.freeze({
  cible: 3,
  hysteresis: 1.2,
  ambiant: 25,
  kFroid: 0.11,
  kChaud: 0.0045,
  porteFacteur: 9,
  usure: 1
});

/**
 * Compose des réglages cohérents à partir de l'inertie de l'enceinte.
 * @param {Object} opts
 * @param {number} [opts.inertie=1] - < 1 enceinte lourde (tank), > 1 légère (caisse).
 * @param {number} [opts.cible]
 * @param {number} [opts.hysteresis]
 * @param {number} [opts.ambiant]
 * @param {number} [opts.usure]
 * @param {number} [opts.porteFacteur]
 * @param {number} [opts.marge=2.5] - réserve de puissance du groupe. Calée pour
 *   un taux de marche d'environ 35 % à neuf et 46 % à usure 1,3, ce qu'on
 *   mesure sur du matériel correctement dimensionné.
 * @returns {ReglagesFroid & {porteFacteur: number}}
 */
export const reglages = ({ inertie = 1, marge = 2.5, ...reste } = {}) => {
  const kChaud = REGLAGES_BASE.kChaud * inertie;
  return Object.freeze({
    ...REGLAGES_BASE,
    ...reste,
    kChaud,
    kFroid: arrondi(REGLAGES_BASE.kFroid * inertie * marge, 4)
  });
};

/**
 * Crée l'état initial.
 * @param {number} t - température de départ, °C
 * @returns {EtatFroid}
 */
export const etatInitial = (t) => Object.freeze({
  t, marche: false, depuisMin: 0, minutesMarche: 0, demarrages: 0
});

/**
 * Avance la simulation d'une minute. Fonction pure : rend un nouvel état.
 * @param {EtatFroid} etat
 * @param {ReglagesFroid} r
 * @param {Object} [ctx]
 * @param {boolean} [ctx.porte]    - porte ouverte pendant la minute
 * @param {boolean} [ctx.courant]  - courant secteur présent (défaut vrai)
 * @param {number}  [ctx.apport]   - apport thermique externe, °C sur la minute
 * @param {number}  [ctx.bruit]    - bruit de mesure, °C
 * @returns {EtatFroid}
 */
export const pasMinute = (etat, r, ctx = {}) => {
  const porte = ctx.porte === true;
  const courant = ctx.courant !== false;

  // Le compresseur ne peut pas tourner sans courant.
  const veutMarche = courant && decideMarche(etat, r);
  const demarre = veutMarche && !etat.marche;

  // Échange avec le local. Porte ouverte : l'échange est bien plus rapide.
  const kChaud = r.kChaud * (porte ? (r.porteFacteur ?? REGLAGES_BASE.porteFacteur) : 1);
  let t = etat.t + (r.ambiant - etat.t) * kChaud;

  // Refroidissement : puissance constante tant que le groupe tourne.
  // Un compresseur usé extrait moins de chaleur par minute.
  if (veutMarche) t -= r.kFroid / r.usure;

  if (ctx.apport) t += ctx.apport;
  if (ctx.bruit) t += ctx.bruit;

  return Object.freeze({
    t: arrondi(t, 2),
    marche: veutMarche,
    depuisMin: veutMarche === etat.marche ? etat.depuisMin + 1 : 1,
    minutesMarche: etat.minutesMarche + (veutMarche ? 1 : 0),
    demarrages: etat.demarrages + (demarre ? 1 : 0)
  });
};

/**
 * Hystérésis : on démarre au-dessus de cible + hysteresis, on arrête
 * une fois la cible atteinte. Entre les deux, on garde l'état courant.
 * @param {EtatFroid} etat
 * @param {ReglagesFroid} r
 * @returns {boolean}
 */
const decideMarche = (etat, r) => {
  if (etat.t >= r.cible + r.hysteresis) return true;
  if (etat.t <= r.cible) return false;
  return etat.marche;
};

/**
 * Énergie consommée sur une période.
 * @param {number} minutesMarche
 * @param {number} puissanceW
 * @returns {number} kWh, arrondi au centième
 */
export const kwh = (minutesMarche, puissanceW) =>
  arrondi((minutesMarche / 60) * (puissanceW / 1000), 2);

/**
 * Courant tiré par le compresseur. Au démarrage il appelle fort, puis se
 * stabilise ; l'usure augmente les deux.
 * @param {EtatFroid} etat
 * @param {number} nominalA
 * @param {number} [usure=1]
 * @returns {number} ampères
 */
export const courantA = (etat, nominalA, usure = 1) => {
  if (!etat.marche) return 0;
  const pointe = etat.depuisMin <= 1 ? 2.6 : 1;
  return arrondi(nominalA * pointe * usure, 2);
};
