// Raqibe · ce que l'assistant a le droit de savoir.
//
// Deux regles, qui viennent du brief et qu'on ne negocie pas :
//
//  1. Le contexte est construit a partir de DataService, pour le client
//     connecte et lui seul. Jamais les donnees d'un autre client.
//  2. L'assistant n'invente aucun chiffre. Quand une donnee manque, le
//     contexte le dit — il ne met pas une valeur plausible a la place.
//
// Avant, ce contexte etait ecrit a la main dans index.html : taux de
// conformite, score de sante et exces en dirhams y etaient figes, et ne
// correspondaient a aucun calcul. Un assistant nourri de valeurs inventees
// repond avec assurance a cote de la realite du client.

import { contexteSite, etatEquipement, insights, rapportMois, offres } from './viewModel.js';
import { MATURITE_IA } from '../config.js';

/** Dit quand une donnee n'est pas disponible, au lieu d'en inventer une. */
export const INCONNU = 'donnée non disponible';

/**
 * Formate une valeur, ou dit qu'elle manque.
 * @param {number|null|undefined} v
 * @param {string} unite
 * @param {number} [dec]
 */
const ou = (v, unite, dec = 1) =>
  v === null || v === undefined || Number.isNaN(v)
    ? INCONNU
    : `${Number(v).toFixed(dec).replace(/\.0$/, '').replace('.', ',')} ${unite}`;

/**
 * Horaires en une phrase. Le site les stocke en objet ; un objet brut dans
 * un contexte d'assistant donne des reponses du genre « [object Object] ».
 * @param {import('../data/types.js').Site} site
 * @returns {string}
 */
const horairesLisibles = (site) => {
  const h = site?.horaires;
  if (!h) return INCONNU;
  if (typeof h === 'string') return h;
  const plages = (h.creneaux ?? []).map((c) => `${c.debut}–${c.fin}`).join(', ');
  if (!plages) return h.libelle ?? INCONNU;
  return `${h.libelle ?? 'Horaires'} : ${plages}`;
};

/**
 * Construit le contexte de l'assistant pour un client.
 *
 * @param {object} ds - DataService
 * @param {string} clientId - le client CONNECTE, jamais un autre
 * @param {object} [opts]
 * @param {string} [opts.metier]
 * @returns {Promise<object|null>}
 */
export const contexteAssistant = async (ds, clientId, opts = {}) => {
  const ctx = await contexteSite(ds, clientId);
  if (!ctx) return null;

  const eq = ctx.equipement;
  const metier = opts.metier ?? ctx.client.metier;
  const etat = await etatEquipement(ds, eq);
  const ia = await insights(ds, eq, { metier, site: ctx.site });
  const rapport = await rapportMois(ds, ctx.site.id);
  const equipe = await ds.equipe(clientId);
  const politique = await ds.politique(clientId);
  const incidents = await ds.incidents({ siteId: ctx.site.id });
  const prix = offres();

  return Object.freeze({
    // Garde-fou lisible dans le contexte lui-meme : si un jour une reponse
    // cite un autre client, la trace est ici.
    _clientId: clientId,
    _regle: 'Ne jamais citer de chiffre absent de ce contexte. Dire que la donnée manque.',

    client: Object.freeze({
      entreprise: ctx.client.nom,
      ville: ctx.client.ville,
      metier,
      site: ctx.site.nom,
      equipements: ctx.equipements.map((e) => `${e.nom} (${ou(e.volumeL, 'L', 0)})`),
      plageSurveillee: `${eq.plage.min} à ${eq.plage.max} °C`,
      horaires: horairesLisibles(ctx.site)
    }),

    maintenant: Object.freeze({
      temperature: ou(etat.temperatureC, '°C'),
      dansLaPlage: etat.muet ? INCONNU : !etat.horsPlage,
      boitierMuet: etat.muet,
      porteOuverte: etat.porteOuverte,
      dernierReleveIlYaMin: etat.minutesDepuisReleve ?? INCONNU,
      surBatterie: etat.secteur === false
    }),

    equipe: Object.freeze({
      // On ne donne que prenom et role : l'assistant n'a pas besoin des
      // numeros pour repondre, et ils n'ont rien a faire dans un prompt.
      ordreDAppel: (politique?.chaine ?? []).map((r) => {
        const u = equipe.find((x) => x.role === r);
        return u ? `${u.prenom} (${r})` : r;
      }),
      relanceMin: politique?.relanceMin ?? INCONNU,
      suiviMin: politique?.suiviMin ?? INCONNU
    }),

    ia: Object.freeze({
      prevision: ia.prevision
        ? `${ou(ia.prevision.futur?.at(-1)?.t, '°C')} dans ${ia.prevision.horizonMin ?? 60} min, `
          + `confiance ${ou(ia.prevision.confiancePct, '%', 0)}`
        : INCONNU,
      santeCompresseur: ia.sante
        ? `${ia.sante.score}/100 (${ia.sante.verdict})`
        : `${INCONNU} — pas assez d'historique`,
      facteursSante: ia.sante
        ? ia.sante.facteurs.filter((f) => f.mesurable).map((f) => `${f.libelle} ${f.derivePct > 0 ? '+' : ''}${f.derivePct} %`)
        : [],
      faussesAlertesEvitees: ia.faussesAlertes?.evitees ?? INCONNU,
      motifsEvitees: (ia.faussesAlertes?.details ?? []).slice(0, 5).map((d) => d.motif),
      energie: ia.energie
        ? `${ia.energie.excesPct > 0 ? '+' : ''}${ia.energie.excesPct} % par rapport à `
          + `${ia.energie.tailleCohorte} équipements semblables, `
          + `${ia.energie.excesDhMois} DH/mois (prix du kWh : hypothèse ${ia.energie.prixKwhDh} DH)`
        : INCONNU,
      causesEnergie: (ia.energie?.causes ?? []).map((c) => `${c.libelle} ${c.partPct} %`),
      dureeDeVie: ia.dureeDeVie
        ? `${ia.dureeDeVie.consommePct} % du budget consommé sur ${ia.dureeDeVie.fenetreH} h — ${ia.dureeDeVie.avertissement}`
        : 'pas d\'estimation pour ce métier',
      maturite: `${MATURITE_IA.aujourdhui} (TRL ${MATURITE_IA.trl}) ; `
        + (MATURITE_IA.modeleEntraine ? 'modèle appris en service' : `pas de modèle entraîné, ${MATURITE_IA.plusTard}`)
    }),

    historique: Object.freeze({
      incidentsSurLaPeriode: incidents.length,
      // Les deux taux, comme decide : le brut en principal, le taux hors
      // evenements reconnus a cote.
      conformiteBrutePct: rapport?.conformitePrincipalePct ?? INCONNU,
      conformiteHorsEvenementsPct: rapport?.conformiteSecondairePct ?? INCONNU,
      reactionMedianeMin: rapport?.reactionMedianeMin ?? INCONNU
    }),

    offre: Object.freeze({
      // Marques comme des hypotheses, le brief l'exige.
      hypothese: prix.hypothese,
      plans: prix.plans.map((p) => `${p.nom} ${p.parMois} DH/mois`),
      poseUnique: `${prix.poseUnique} DH`,
      engagement: `${prix.engagementMois} mois`
    })
  });
};

/**
 * Verifie qu'un contexte ne contient aucune donnee d'un autre client.
 * Sert de garde-fou dans les tests et en developpement.
 *
 * @param {object} contexte
 * @param {string} clientId
 * @returns {boolean}
 */
export const neConcerneQue = (contexte, clientId) =>
  contexte !== null && contexte._clientId === clientId;
