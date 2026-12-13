// Raqibe · durée de vie restante du produit.
//
// ESTIMATION, et rien d'autre. Le calcul reprend le modèle de Ratkowsky déjà
// implémenté dans MVP/bared/rules.py : la vitesse de croissance bactérienne
// suit racine(mu) = b × (T - Tmin). On cumule la croissance subie à chaque
// relevé et on la compare à un budget.
//
// Ce que ce calcul NE FAIT PAS : il ne mesure pas le produit. Il ne remplace
// ni une analyse de laboratoire, ni une date de péremption. Toute vue qui
// l'affiche doit le dire — le résultat porte le drapeau `estimation`.

import { arrondi } from '../rng.js';

/**
 * Paramètres du modèle, repris de MVP/bared/rules.py (classe Config).
 * Les garder identiques évite que l'app mobile et le MVP Python racontent
 * deux histoires différentes sur le même lait.
 */
export const RATKOWSKY = Object.freeze({
  // Coefficient de croissance, racine(1/h) par °C.
  b: 0.045,
  // Température minimale de croissance, °C.
  tminC: 2.0,
  // Budget de croissance admissible, en log10 d'UFC.
  budgetLog10: 0.6
});

/**
 * Produits couverts, avec leur budget propre et la durée pendant laquelle un
 * lot reste dans l'enceinte.
 *
 * `fenetreH` est indispensable : sans elle, cumuler 30 jours de relevés
 * reviendrait à traiter un mois entier comme un seul lot, et le calcul
 * annonçait « 1 202 % du budget consommé ». Un centre de collecte vide son
 * tank à chaque enlèvement ; un entrepôt d'export garde ses palettes
 * plusieurs jours.
 */
export const PRODUITS = Object.freeze({
  lait: Object.freeze({
    libelle: 'Lait cru',
    budgetLog10: 0.6,
    fenetreH: 24,
    reference: 'seuil de refus de la laiterie'
  }),
  fruits: Object.freeze({
    libelle: 'Fruits et légumes à l\'export',
    budgetLog10: 0.9,
    fenetreH: 72,
    reference: 'tolérance du client à l\'export'
  })
});

/**
 * @typedef {Object} DureeDeVie
 * @property {boolean} estimation      - toujours vrai, à afficher tel quel
 * @property {number} consommePct      - part du budget déjà consommée
 * @property {number|null} restantH    - heures restantes au rythme actuel
 * @property {number} croissanceLog10  - croissance cumulée observée
 * @property {number} budgetLog10
 * @property {number} tMoyenneC
 * @property {string} produit
 * @property {string} reference
 * @property {'ok'|'attention'|'depasse'} verdict
 * @property {string} methode
 * @property {string} avertissement
 */

/**
 * Estime ce qu'il reste de durée de vie au produit.
 *
 * @param {Object} o
 * @param {import('../data/types.js').Reading[]} o.readings - série de l'équipement
 * @param {'lait'|'fruits'} [o.produit='lait']
 * @param {number} [o.pasMin=5]
 * @param {number} [o.fenetreH] - durée du lot ; par défaut celle du produit
 * @returns {DureeDeVie|null} null si aucune mesure exploitable
 */
export const dureeDeVie = (o) => {
  const pasMin = o.pasMin ?? 5;
  const cle = o.produit ?? 'lait';
  const produit = PRODUITS[cle];
  if (!produit) throw new Error(`Produit inconnu : « ${cle} ». Connus : ${Object.keys(PRODUITS).join(', ')}.`);

  // On ne regarde que le lot en cours, pas tout l'historique de la machine.
  const fenetreH = o.fenetreH ?? produit.fenetreH;
  const nbPoints = Math.ceil((fenetreH * 60) / pasMin);
  const mesures = o.readings
    .filter((r) => r.t1 !== null && r.t1 !== undefined)
    .slice(-nbPoints);
  if (mesures.length === 0) return null;

  // Croissance cumulée : somme de mu × durée sur chaque intervalle.
  const heuresParPas = pasMin / 60;
  let croissance = 0;
  for (const r of mesures) croissance += muParHeure(r.t1) * heuresParPas;

  const consomme = croissance / produit.budgetLog10;
  const tMoyenne = mesures.reduce((s, r) => s + r.t1, 0) / mesures.length;

  // Rythme actuel : la vitesse des dernières heures, pas la moyenne du lot.
  const recents = mesures.slice(-Math.ceil(120 / pasMin));
  const tRecente = recents.reduce((s, r) => s + r.t1, 0) / recents.length;
  const muCourant = muParHeure(tRecente);
  const reste = produit.budgetLog10 - croissance;
  // Au froid, mu tend vers zéro et « il reste 48 jours » serait faux : le lot
  // part bien avant. On plafonne à la fenêtre du lot et on le dit.
  const brut = reste > 0 && muCourant > 0 ? reste / muCourant : null;
  const plafonne = brut !== null && brut > fenetreH;

  return Object.freeze({
    estimation: true,
    consommePct: arrondi(100 * consomme, 0),
    restantH: reste <= 0 ? 0 : (brut === null ? null : arrondi(Math.min(brut, fenetreH), 1)),
    // Vrai quand la température est si basse que le budget ne serait pas
    // atteint avant la fin de la fenêtre : la valeur est bornée, pas mesurée.
    restantPlafonne: reste > 0 && (brut === null || plafonne),
    croissanceLog10: arrondi(croissance, 3),
    budgetLog10: produit.budgetLog10,
    tMoyenneC: arrondi(tMoyenne, 1),
    produit: produit.libelle,
    reference: produit.reference,
    // Durée du lot prise en compte, pour que la vue puisse dire sur quoi
    // porte l'estimation plutôt que de laisser croire qu'elle couvre tout.
    fenetreH,
    heuresObservees: arrondi(mesures.length * pasMin / 60, 1),
    verdict: verdictDe(consomme),
    methode: 'modèle de croissance de Ratkowsky, mêmes paramètres que le MVP',
    avertissement: AVERTISSEMENT
  });
};

/** Texte à afficher avec toute estimation. Jamais paraphrasé ailleurs. */
export const AVERTISSEMENT =
  'Estimation calculée à partir des températures relevées. Elle ne mesure pas '
  + 'le produit lui-même et ne remplace ni une analyse, ni une date de péremption.';

/**
 * Vitesse de croissance, en log10 par heure, à une température donnée.
 * Sous Tmin, la croissance est considérée nulle.
 * @param {number} tC
 * @returns {number}
 */
export const muParHeure = (tC) => {
  if (tC <= RATKOWSKY.tminC) return 0;
  const racine = RATKOWSKY.b * (tC - RATKOWSKY.tminC);
  return racine * racine;
};

const verdictDe = (consomme) => {
  if (consomme >= 1) return 'depasse';
  if (consomme >= 0.7) return 'attention';
  return 'ok';
};

/**
 * Compare deux conduites du froid : ce que le lot a réellement subi contre ce
 * qu'il aurait subi en restant à la consigne. Sert à montrer ce que coûte un
 * écart, sans inventer de chiffre.
 *
 * @param {Object} o
 * @param {import('../data/types.js').Reading[]} o.readings
 * @param {number} o.cibleC
 * @param {'lait'|'fruits'} [o.produit='lait']
 * @param {number} [o.pasMin=5]
 * @returns {{reelLog10: number, idealLog10: number, heuresObservees: number, ecartPct: number|null, sens: string, estimation: boolean}|null}
 */
export const comparaisonIdeale = (o) => {
  const reel = dureeDeVie(o);
  if (!reel) return null;
  // Même durée observée des deux côtés, sinon les deux chiffres ne se
  // comparent pas.
  const ideal = muParHeure(o.cibleC) * reel.heuresObservees;

  const ecartPct = ideal > 0 ? arrondi(100 * (reel.croissanceLog10 / ideal - 1), 0) : null;

  return Object.freeze({
    reelLog10: reel.croissanceLog10,
    idealLog10: arrondi(ideal, 3),
    heuresObservees: reel.heuresObservees,
    // Écart signé, pas un « surcoût » : quand l'enceinte tourne plus froid que
    // la consigne, l'écart est négatif et le produit s'en porte mieux.
    ecartPct,
    sens: ecartPct === null ? 'indetermine' : (ecartPct > 0 ? 'defavorable' : 'favorable'),
    estimation: true
  });
};
