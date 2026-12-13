// Raqibe · modèle de vue : tout ce que les écrans affichent, calculé ici.
//
// RAISON D'ÊTRE : la règle d'or du projet veut qu'aucun chiffre métier ne
// reste écrit dans un gabarit. Ce module est la frontière. Il lit par
// DataService, il fait calculer src/ai/, et il rend des objets déjà prêts à
// afficher. Les vues ne font plus que de la mise en forme.
//
// Ce module ne touche jamais au DOM et n'écrit jamais une température, un
// dirham ni une durée en dur : si un chiffre apparaît ici, c'est un bug.

import { prevoit, confianceMesuree } from '../ai/forecast.js';
import { sante } from '../ai/health.js';
import { faussesAlertes } from '../ai/falseAlerts.js';
import { energie as calculeEnergie, gestes } from '../ai/energy.js';
import { dureeDeVie } from '../ai/shelfLife.js';
import { MATURITE_IA, PRICING } from '../config.js';

/** Produit estimé par métier. Les autres métiers n'ont pas d'estimation. */
const PRODUIT_PAR_METIER = Object.freeze({
  lait: 'lait',
  entrepot: 'fruits'
});

/** Minutes de série à charger pour les calculs courts (prévision). */
const FENETRE_COURTE_MIN = 24 * 60;

/**
 * @typedef {Object} ContexteSite
 * @property {import('../data/types.js').Client} client
 * @property {import('../data/types.js').Site} site
 * @property {import('../data/types.js').Equipment[]} equipements
 * @property {import('../data/types.js').Equipment} equipement - celui mis en avant
 */

/**
 * Charge le contexte d'un client : son site principal et ses équipements.
 * Ne lit jamais les données d'un autre client.
 *
 * @param {object} ds - DataService
 * @param {string} clientId
 * @returns {Promise<ContexteSite|null>}
 */
export const contexteSite = async (ds, clientId) => {
  const client = await ds.client(clientId);
  if (!client) return null;
  const sites = await ds.sites(clientId);
  if (!sites || sites.length === 0) return null;

  const site = sites[0];
  const equipements = await ds.equipments(site.id);
  if (!equipements || equipements.length === 0) return null;

  return Object.freeze({ client, site, equipements, equipement: equipements[0] });
};

/**
 * État courant d'un équipement : dernière mesure, écart à la plage, série
 * courte pour la courbe. Aucune valeur de repli inventée — si le boîtier est
 * muet, la température est nulle et la vue doit le dire.
 *
 * @param {object} ds
 * @param {import('../data/types.js').Equipment} eq
 * @returns {Promise<object>}
 */
export const etatEquipement = async (ds, eq) => {
  const dernier = await ds.dernierReleve(eq.id);
  const serie = await ds.recents(eq.id, FENETRE_COURTE_MIN);
  const device = await ds.device(eq.id);

  const t = dernier?.t1 ?? null;
  const horsPlage = t !== null && (t > eq.plage.max || t < eq.plage.min);

  return Object.freeze({
    equipementId: eq.id,
    nom: eq.nom,
    plage: eq.plage,
    temperatureC: t,
    horsPlage,
    muet: t === null,
    porteOuverte: dernier?.porte === true,
    compresseur: dernier?.compresseur ?? null,
    batteriePct: dernier?.batteriePct ?? null,
    secteur: dernier?.batteriePct === null || dernier?.batteriePct === 100,
    sondeDesaccord: ecartSondes(dernier),
    minutesDepuisReleve: minutesDepuis(dernier?.ts, ds.maintenant()),
    device,
    // Série des températures pour la courbe, sans les trous.
    courbe: serie.filter((r) => r.t1 !== null && r.t1 !== undefined).map((r) => r.t1),
    dernier
  });
};

/** Écart entre les deux sondes, ou null si une seule sonde. */
const ecartSondes = (r) => {
  if (!r || r.t1 === null || r.t2 === null || r.t2 === undefined) return null;
  return Math.round(Math.abs(r.t1 - r.t2) * 10) / 10;
};

/** Minutes écoulées depuis un horodatage, selon l'horloge du service. */
const minutesDepuis = (ts, maintenant) => {
  if (!ts) return null;
  return Math.max(0, Math.round((maintenant - Date.parse(ts)) / 60000));
};

/**
 * Tous les résultats de src/ai/ pour un équipement, calculés sur ses vraies
 * séries. Chaque entrée peut valoir null : il faut assez d'historique pour
 * qu'un calcul ait un sens, et mieux vaut ne rien afficher qu'inventer.
 *
 * @param {object} ds
 * @param {import('../data/types.js').Equipment} eq
 * @param {object} [opts]
 * @param {string} [opts.metier] - pour l'estimation de durée de vie
 * @param {number} [opts.pasMin]
 * @returns {Promise<object>}
 */
export const insights = async (ds, eq, opts = {}) => {
  const pasMin = opts.pasMin ?? 5;
  const readings = await ds.readings(eq.id);
  const journees = await ds.energie(eq.id);
  const voisins = await ds.cohorte(eq.cohorte);
  const site = opts.site ?? null;

  const prevision = prevoit(readings, { plage: eq.plage, pasMin });
  // confianceMesuree rend un objet complet : la confiance, l'erreur médiane
  // qui la justifie et le nombre de rejeux. On garde les trois pour que la
  // vue puisse expliquer d'où sort le chiffre.
  const confiance = prevision ? confianceMesuree(readings, { plage: eq.plage, pasMin }) : null;

  const bilanEnergie = calculeEnergie({
    energie: journees,
    cohorte: voisins,
    readings,
    pasMin
  });

  const produit = PRODUIT_PAR_METIER[opts.metier];

  return Object.freeze({
    prevision: prevision
      ? Object.freeze({
        ...prevision,
        confiancePct: confiance.confiancePct,
        confianceErreurC: confiance.erreurMedianeC,
        confianceRejeux: confiance.n
      })
      : null,
    sante: sante({ energie: journees, readings, plage: eq.plage, pasMin }),
    faussesAlertes: faussesAlertes({
      readings,
      plage: eq.plage,
      creneaux: site?.creneaux ?? [],
      pasMin
    }),
    energie: bilanEnergie,
    gestes: bilanEnergie ? gestes(bilanEnergie) : [],
    dureeDeVie: produit ? dureeDeVie({ readings, produit, pasMin }) : null,
    // Affiché tel quel : le brief interdit de laisser croire à un modèle
    // entraîné qui n'existe pas.
    maturite: MATURITE_IA
  });
};

/**
 * Rapport du mois tel que la vue doit l'afficher : les deux taux de
 * conformité côte à côte, comme décidé avec le client.
 *
 * @param {object} ds
 * @param {string} siteId
 * @returns {Promise<object|null>}
 */
export const rapportMois = async (ds, siteId) => {
  const r = await ds.rapport(siteId);
  if (!r) return null;

  return Object.freeze({
    ...r,
    // Deux chiffres, jamais un seul : le brut est le chiffre principal, le
    // taux hors évènements reconnus est affiché à côté.
    conformitePrincipalePct: r.conformitePct,
    conformiteSecondairePct: r.conformiteHorsEvenementsPct
  });
};

/**
 * Offres commerciales. Toujours marquées comme des hypothèses : le brief
 * l'exige, et un prix annoncé comme ferme serait un engagement.
 *
 * @returns {object}
 */
export const offres = () => Object.freeze({
  hypothese: PRICING.hypothese,
  plans: PRICING.offres,
  poseUnique: PRICING.poseUnique,
  engagementMois: PRICING.engagementMois
});
