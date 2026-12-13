// Raqibe · types des entités et configuration métier.
// Les plages de température et les libellés de métier sont de la
// CONFIGURATION, pas des données : ils décrivent ce qu'Raqibe sait surveiller.
// Les mesures, elles, viennent du DataService.

/**
 * @typedef {'lait'|'resto'|'pharma'|'commerce'|'entrepot'|'camion'} Metier
 * @typedef {'gerant'|'gardien'|'frigoriste'|'laiterie'|'installateur'|'admin'} Role
 * @typedef {'tank'|'chambre'|'frigo'|'congelateur'|'vitrine'|'caisse'} TypeEquipement
 * @typedef {'temp'|'cool'|'power'|'mute'|'probe'|'door'} TypeIncident
 * @typedef {'ar'|'lat'|'fr'|'en'} Langue
 */

/**
 * @typedef {Object} Client
 * @property {string} id @property {string} nom @property {Metier} metier
 * @property {string} ville @property {string} [ice] @property {string} offre
 * @property {string} depuis
 */

/**
 * @typedef {Object} User
 * @property {string} id @property {string} clientId @property {string} prenom
 * @property {Role} role @property {string} tel @property {Langue} langue
 * @property {string} [fonction]
 */

/**
 * @typedef {Object} Creneau
 * @property {string} debut @property {string} fin @property {number[]} [jours]
 */

/**
 * @typedef {Object} Site
 * @property {string} id @property {string} clientId @property {string} nom
 * @property {string} ville @property {string} [adresse]
 * @property {{libelle: string, creneaux: Creneau[]}} horaires
 */

/**
 * @typedef {Object} Equipment
 * @property {string} id @property {string} siteId @property {TypeEquipement} type
 * @property {string} nom @property {number} [volumeL]
 * @property {{min: number, max: number}} plage
 * @property {number} puissanceW @property {string} installeLe @property {string} [cohorte]
 */

/**
 * @typedef {Object} Device
 * @property {string} id @property {string|null} equipmentId @property {string} firmware
 * @property {number|null} batteriePct @property {boolean} secteur
 * @property {number|null} gsmBarres @property {string|null} vuLe @property {string} [clePublique]
 */

/**
 * @typedef {Object} Reading
 * @property {string} deviceId @property {string} equipmentId @property {number} seq
 * @property {string} ts @property {number|null} t1 @property {number|null} [t2]
 * @property {number|null} amps @property {boolean} secteur @property {boolean} porte
 * @property {number|null} [batteriePct] @property {number|null} [humiditePct]
 * @property {number|null} [ethylenePpm] @property {number|null} [co2Pct]
 * @property {string|null} [prev] @property {string|null} [sig]
 */

/**
 * @typedef {Object} Incident
 * @property {string} id @property {string} equipmentId @property {TypeIncident} type
 * @property {string} debut @property {string|null} [fin] @property {number|null} valeurDeclenchante
 * @property {'ouvert'|'pris_en_charge'|'resolu'|'ferme'} etat
 * @property {string|null} [priseEnChargePar] @property {string|null} [priseEnChargeLe]
 * @property {string|null} [cause] @property {{ts: string, quoi: string, chaud?: boolean}[]} [chronologie]
 * @property {{litres?: number, dh?: number}} [perte]
 */

/**
 * @typedef {Object} EscalationPolicy
 * @property {string} id @property {string} clientId @property {Role[]} chaine
 * @property {number} relanceMin @property {number} suiviMin @property {number} porteOuverteMin
 */

/**
 * @typedef {Object} EnergyDaily
 * @property {string} equipmentId @property {string} jour @property {number} kwh
 * @property {number} minutesMarche @property {number} ouvertures
 * @property {number} [demarrages] @property {number} [minutesPorteOuverte]
 */

/**
 * @typedef {Object} Trip
 * @property {string} id @property {string} equipmentId @property {string} depart
 * @property {string|null} [arrivee]
 * @property {{nom: string, ville: string, arriveeLe: string|null, porteOuverteMin?: number|null, etat: string}[]} arrets
 */

/**
 * @typedef {Object} Report
 * @property {string} id @property {string} siteId @property {string} du @property {string} au
 * @property {number} conformitePct @property {number} incidents
 * @property {number|null} [reactionMedianeMin] @property {string} empreinte @property {string} [document]
 */

/** Plages de température par défaut, par métier. Configuration métier. */
export const PLAGES_PAR_METIER = Object.freeze({
  lait: Object.freeze({ min: 2, max: 4 }),
  resto: Object.freeze({ min: 0, max: 4 }),
  pharma: Object.freeze({ min: 2, max: 8 }),
  commerce: Object.freeze({ min: 0, max: 4 }),
  entrepot: Object.freeze({ min: 0, max: 8 }),
  camion: Object.freeze({ min: 0, max: 4 })
});

/** Réglages par défaut de l'escalade. Mêmes valeurs que src/escalade.js. */
export const ESCALADE_DEFAUT = Object.freeze({
  chaine: Object.freeze(['gerant', 'gardien', 'frigoriste', 'laiterie']),
  relanceMin: 10,
  suiviMin: 30,
  porteOuverteMin: 5
});

/** Paramètres physiques du dégivrage automatique, communs à tous les métiers. */
export const DEGIVRAGE = Object.freeze({
  heure: 3,
  dureeMinMin: 10,
  dureeMinMax: 15,
  hausseMin: 3,
  hausseMax: 6
});

/**
 * Seuils de détection. Alignés sur MVP/bared/rules.py pour que l'app mobile
 * et le MVP Python ne racontent pas deux histoires différentes.
 */
export const SEUILS = Object.freeze({
  fatigueRatio: 1.30,
  ecartSondesC: 2.0,
  compresseurArretMin: 10.0,
  trouMin: 15.0,
  coupureIgnoreeS: 60,
  refroidissementLimiteH: 4.0
});
