// Raqibe · dérivation des incidents à partir des relevés.
// Règle du brief : « les incidents passés doivent correspondre à de vraies
// excursions de la courbe ». Aucun incident n'est écrit à la main : on relit
// les relevés et on en extrait les excursions, comme le ferait le serveur.

import { arrondi } from '../../rng.js';
import { SEUILS } from '../types.js';

/** Durée minimale d'une excursion pour mériter un incident, en minutes. */
const DUREE_MIN_EXCURSION = 15;

/**
 * Au-delà de cette durée, une excursion n'est plus imputable à une simple
 * ouverture de porte : le froid aurait dû revenir. Calée sur la règle métier
 * « porte ouverte plus de 5 min » plus le temps de reprise de l'enceinte.
 */
const PORTE_TOLEREE_MIN = 90;

/** Fenêtre sur laquelle on regarde si le compresseur était sollicité. */
const COOL_FENETRE_MIN = 60;

/**
 * Un écart dure « trop longtemps » quand il dépasse de ce facteur le temps de
 * retour habituel du MÊME équipement.
 *
 * Un seuil absolu ne marche pas : un tank sain revient dans sa plage en 70 à
 * 85 min après la collecte, un tank au compresseur fatigué en 105 à 125 min.
 * Aucun des deux ne franchit un seuil fixe de 2 h 30, alors que l'écart entre
 * les deux est précisément ce qu'il faut détecter. C'est aussi ainsi qu'un
 * frigoriste juge : par rapport à l'habitude de la machine.
 */
const COOL_FACTEUR = 1.35;

/** En deçà, l'échantillon de référence est trop maigre pour conclure. */
const COOL_MIN_REFERENCE = 5;

/**
 * Temps de retour habituel d'un équipement : médiane de la durée de ses
 * excursions. Sert de référence au test « le compresseur ne suit pas ».
 * @param {{dureeMin: number}[]} exc
 * @returns {number|null}
 */
/**
 * Part des excursions qui sert de référence : la première moitié de la
 * période. Une machine qui se dégrade ne doit pas être comparée à
 * elle-même dégradée, sinon la dérive devient sa propre normale.
 * @param {{debut: string}[]} exc
 * @returns {{debut: string}[]}
 */
export const referenceInitiale = (exc) => {
  if (exc.length === 0) return [];
  const tries = [...exc].sort((a, b) => Date.parse(a.debut) - Date.parse(b.debut));
  return tries.slice(0, Math.max(COOL_MIN_REFERENCE, Math.floor(tries.length / 2)));
};

export const retourHabituelMin = (exc) => {
  if (exc.length < COOL_MIN_REFERENCE) return null;
  const d = exc.map((e) => e.dureeMin).sort((a, b) => a - b);
  const m = Math.floor(d.length / 2);
  return d.length % 2 ? d[m] : (d[m - 1] + d[m]) / 2;
};

/**
 * Repère les excursions hors plage dans une série de relevés.
 * @param {import('../types.js').Reading[]} readings - triés par ts croissant
 * @param {{min: number, max: number}} plage
 * @param {number} pasMin - minutes entre deux relevés
 * @returns {{debut: string, fin: string, pic: number, dureeMin: number, indexDebut: number}[]}
 */
export const excursions = (readings, plage, pasMin) => {
  const out = [];
  let courante = null;

  readings.forEach((r, i) => {
    const hors = r.t1 !== null && (r.t1 > plage.max || r.t1 < plage.min);
    if (hors) {
      if (!courante) courante = { debut: r.ts, fin: r.ts, pic: r.t1, indexDebut: i, n: 1 };
      else {
        courante.fin = r.ts;
        courante.n++;
        if (Math.abs(r.t1 - plage.max) > Math.abs(courante.pic - plage.max)) courante.pic = r.t1;
      }
      return;
    }
    if (courante) { out.push(cloture(courante, pasMin)); courante = null; }
  });
  if (courante) out.push(cloture(courante, pasMin));

  return out.filter((e) => e.dureeMin >= DUREE_MIN_EXCURSION);
};

const cloture = (c, pasMin) => Object.freeze({
  debut: c.debut,
  fin: c.fin,
  pic: arrondi(c.pic, 1),
  dureeMin: c.n * pasMin,
  indexDebut: c.indexDebut
});

/**
 * Qualifie une excursion : est-elle explicable par un évènement connu ?
 * C'est le même raisonnement que le filtre des fausses alertes évitées.
 * @param {{debut: string, dureeMin: number}} exc
 * @param {import('../types.js').Reading[]} readings
 * @param {number} indexDebut
 * @param {number|null} [retourHabituel] - temps de retour habituel de cet
 *   équipement, en minutes. Sans lui, le test du refroidissement lent est
 *   désactivé plutôt que calé sur une valeur arbitraire.
 * @returns {{reconnu: boolean, motif: string|null, type: string}}
 */
export const qualifie = (exc, readings, indexDebut, retourHabituel = null) => {
  const r = readings[indexDebut];
  const h = new Date(exc.debut).getUTCHours();

  // Une panne franche se reconnaît avant tout le reste : même survenue
  // pendant un créneau connu, une coupure ou une sonde muette est un incident.
  if (r && r.secteur === false) {
    return { reconnu: false, motif: 'Coupure de courant', type: 'power' };
  }
  if (r && r.t1 === null) {
    return { reconnu: false, motif: 'Sonde muette', type: 'probe' };
  }

  // Refroidissement anormalement lent : le groupe tourne, mais ça ne descend
  // pas assez vite. Testé AVANT la porte, parce qu'un écart qui démarre à
  // l'ouverture de la collecte mais s'éternise n'est plus imputable à
  // l'ouverture — le lait aurait dû être redescendu. C'est la signature du
  // centre dont le compresseur se dégrade.
  const fenetre = readings.slice(indexDebut, indexDebut + Math.ceil(COOL_FENETRE_MIN / 5));
  const tourne = fenetre.filter((x) => x.amps > 0).length;
  const sollicite = fenetre.length > 0 && tourne / fenetre.length >= 0.5;
  if (retourHabituel && exc.dureeMin > retourHabituel * COOL_FACTEUR && sollicite) {
    return { reconnu: false, motif: 'Le compresseur ne suit pas', type: 'cool' };
  }

  // Dégivrage automatique : toujours autour de 03:00 et court.
  if (h === 2 || h === 3) {
    return { reconnu: true, motif: 'Dégivrage automatique de la nuit', type: 'temp' };
  }

  // Porte ouverte juste avant le départ de l'écart, et écart qui reste bref :
  // le froid revient de lui-même une fois la porte refermée.
  const porteAvant = readings.slice(Math.max(0, indexDebut - 2), indexDebut + 1).some((x) => x.porte);
  if (porteAvant && exc.dureeMin <= PORTE_TOLEREE_MIN) {
    return { reconnu: true, motif: 'Porte ou couvercle ouvert', type: 'door' };
  }
  if (porteAvant) {
    return { reconnu: false, motif: 'Porte ouverte trop longtemps', type: 'door' };
  }
  return { reconnu: false, motif: null, type: 'temp' };
};

/**
 * Construit les incidents d'un équipement à partir de ses relevés.
 * Seules les excursions NON reconnues deviennent des incidents : une
 * ouverture de collecte ou un dégivrage n'en est pas un.
 *
 * @param {Object} o
 * @param {import('../types.js').Reading[]} o.readings
 * @param {{min: number, max: number}} o.plage
 * @param {number} o.pasMin
 * @param {string} o.equipmentId
 * @param {string} o.prefixe        - pour construire des identifiants lisibles
 * @param {import('../../rng.js').Rng} o.rng
 * @param {import('../types.js').User[]} o.equipe - qui peut prendre en charge
 * @param {number} [o.max=6]        - nombre d'incidents conservés
 * @returns {import('../types.js').Incident[]}
 */
export const construitIncidents = (o) => {
  const { readings, plage, pasMin, equipmentId, prefixe, rng: r, equipe } = o;
  const max = o.max ?? 6;

  const toutes = excursions(readings, plage, pasMin);
  const reference = retourHabituelMin(referenceInitiale(toutes));

  const candidats = toutes
    .map((e) => ({ exc: e, q: qualifie(e, readings, e.indexDebut, reference) }))
    .filter((c) => !c.q.reconnu);

  // On garde les plus marquantes : les pics les plus éloignés de la plage.
  const retenues = [...candidats]
    .sort((a, b) => ecart(b.exc.pic, plage) - ecart(a.exc.pic, plage))
    .slice(0, max)
    .sort((a, b) => Date.parse(a.exc.debut) - Date.parse(b.exc.debut));

  return retenues.map((c, i) => incidentDe(c, i, { equipmentId, prefixe, rng: r, equipe, plage }));
};

const ecart = (v, plage) => v > plage.max ? v - plage.max : plage.min - v;

/**
 * Fabrique un incident à partir d'une excursion retenue.
 * Les délais de prise en charge sont tirés au sort de façon reproductible,
 * dans des bornes plausibles : un gérant répond en quelques minutes.
 */
const incidentDe = ({ exc, q }, i, ctx) => {
  const { equipmentId, prefixe, rng: r, equipe, plage } = ctx;
  const debutMs = Date.parse(exc.debut);
  const priseMs = debutMs + r.entier(2, 9) * 60_000;
  const qui = r.choix(equipe.filter((u) => u.role !== 'admin' && u.role !== 'installateur'));

  const cause = { power: 'coupure', door: 'porte', cool: 'compresseur', probe: 'sonde' }[q.type] || 'porte';

  const chronologie = [
    { ts: exc.debut, quoi: `Écart détecté · ${fr(exc.pic)} °C (plage ${plage.min} à ${plage.max} °C)`, chaud: true },
    { ts: new Date(debutMs + 60_000).toISOString(), quoi: `Appel et SMS à ${qui.prenom}` },
    { ts: new Date(priseMs).toISOString(), quoi: `${qui.prenom} tape 1 : « j'y vais »` },
    { ts: exc.fin, quoi: 'Température revenue dans la plage' },
    { ts: new Date(Date.parse(exc.fin) + 4 * 60_000).toISOString(), quoi: `Fermé · cause : ${LIBELLE_CAUSE[cause]}` }
  ];

  return Object.freeze({
    id: `${prefixe}-${String(i + 1).padStart(2, '0')}`,
    equipmentId,
    type: q.type,
    debut: exc.debut,
    fin: exc.fin,
    valeurDeclenchante: exc.pic,
    etat: 'ferme',
    priseEnChargePar: qui.id,
    priseEnChargeLe: new Date(priseMs).toISOString(),
    cause,
    chronologie
  });
};

const LIBELLE_CAUSE = Object.freeze({
  coupure: 'coupure de courant',
  porte: 'porte mal fermée',
  compresseur: 'compresseur',
  produit_chaud: 'produit trop chaud',
  sonde: 'sonde',
  fausse_alerte: 'fausse alerte'
});

/** Virgule décimale, comme partout dans l'app. */
const fr = (v) => String(v).replace('.', ',');

/**
 * Délai médian de prise en charge, en minutes. Calculé, pas écrit.
 * @param {import('../types.js').Incident[]} incidents
 * @returns {number|null}
 */
export const reactionMediane = (incidents) => {
  const delais = incidents
    .filter((i) => i.priseEnChargeLe)
    .map((i) => (Date.parse(i.priseEnChargeLe) - Date.parse(i.debut)) / 60_000)
    .sort((a, b) => a - b);
  if (delais.length === 0) return null;
  const m = Math.floor(delais.length / 2);
  return arrondi(delais.length % 2 ? delais[m] : (delais[m - 1] + delais[m]) / 2, 1);
};

/**
 * Taux de conformité. Rend DEUX chiffres, par décision produit :
 *  - brut : part du temps dans la plage, tous écarts comptés ;
 *  - horsEvenements : les excursions explicables par un évènement reconnu
 *    (dégivrage, ouverture de service ou de collecte) sont exclues.
 * Afficher les deux, le brut en premier.
 *
 * @param {import('../types.js').Reading[]} readings
 * @param {{min: number, max: number}} plage
 * @param {number} pasMin
 * @returns {{brut: number, horsEvenements: number}}
 */
export const conformite = (readings, plage, pasMin) => {
  const mesures = readings.filter((r) => r.t1 !== null);
  if (mesures.length === 0) return { brut: 0, horsEvenements: 0 };

  const dans = mesures.filter((r) => r.t1 >= plage.min && r.t1 <= plage.max).length;
  const brut = arrondi(100 * dans / mesures.length, 1);

  // Minutes d'excursion attribuables à un évènement reconnu.
  const toutes = excursions(readings, plage, pasMin);
  const reference = retourHabituelMin(referenceInitiale(toutes));
  const reconnues = toutes
    .filter((e) => qualifie(e, readings, e.indexDebut, reference).reconnu)
    .reduce((s, e) => s + e.dureeMin / pasMin, 0);

  const horsEvenements = arrondi(
    100 * Math.min(mesures.length, dans + reconnues) / mesures.length, 1
  );
  return { brut, horsEvenements };
};
