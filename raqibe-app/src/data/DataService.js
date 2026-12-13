// Raqibe · la seule porte d'entrée de l'interface vers les données.
//
// RÈGLE D'OR : aucune vue n'importe un adaptateur, un fixture ou le
// simulateur. Tout passe par ici. Changer RAQIBE_DATA de « mock » à « api »
// doit suffire à parler à un vrai serveur, sans toucher une seule vue.
//
// Le service ne calcule rien : il lit, il écrit, il notifie. Les calculs
// métier vivent dans src/ai/.

import { dataMode } from '../config.js';
import { systemClock } from '../clock.js';

/**
 * @typedef {Object} Adapter
 * @property {() => Promise<void>} init
 * @property {(clientId: string) => Promise<import('./types.js').Client>} client
 * @property {(clientId: string) => Promise<import('./types.js').Site[]>} sites
 * @property {(siteId: string) => Promise<import('./types.js').Equipment[]>} equipments
 * @property {(equipmentId: string) => Promise<import('./types.js').Device|null>} device
 * @property {(equipmentId: string, opts?: object) => Promise<import('./types.js').Reading[]>} readings
 * @property {(equipmentId: string) => Promise<import('./types.js').Reading|null>} dernierReleve
 * @property {(filtre: object) => Promise<import('./types.js').Incident[]>} incidents
 * @property {(incidentId: string, userId: string) => Promise<import('./types.js').Incident>} prendEnCharge
 * @property {(clientId: string) => Promise<import('./types.js').User[]>} equipe
 * @property {(clientId: string) => Promise<import('./types.js').EscalationPolicy>} politique
 * @property {(equipmentId: string) => Promise<import('./types.js').EnergyDaily[]>} energie
 * @property {(cohorte: string) => Promise<number[]>} cohorte
 * @property {(equipmentId: string) => Promise<import('./types.js').Trip|null>} tournee
 * @property {(siteId: string) => Promise<import('./types.js').Report|null>} rapport
 * @property {(siteId: string, cb: Function) => () => void} subscribe
 * @property {(scenario: string|null, equipmentId?: string) => void} [injecte]
 * @property {(donnees: object) => Promise<object>} [creeClient]
 */

/**
 * Crée le service de données.
 * @param {Object} [o]
 * @param {Adapter} [o.adapter]   - imposé par les tests ; sinon choisi selon RAQIBE_DATA.
 * @param {import('../clock.js').Clock} [o.clock]
 * @param {() => Promise<Adapter>} [o.chargeMock] - fabrique l'adaptateur mock.
 * @param {() => Promise<Adapter>} [o.chargeApi]  - fabrique l'adaptateur api.
 * @returns {object} le service
 */
export const creeDataService = (o = {}) => {
  const clock = o.clock ?? systemClock();
  let adapter = o.adapter ?? null;
  let pret = null;

  /** Charge l'adaptateur correspondant au mode, une seule fois. */
  const assure = async () => {
    if (adapter) return adapter;
    if (pret) return pret;
    pret = (async () => {
      const mode = dataMode();
      const fabrique = mode === 'api' ? o.chargeApi : o.chargeMock;
      if (!fabrique) throw new Error(`Aucun adaptateur fourni pour le mode « ${mode} ».`);
      adapter = await fabrique();
      await adapter.init();
      return adapter;
    })();
    return pret;
  };

  /** Appelle une méthode de l'adaptateur en vérifiant qu'elle existe. */
  const via = async (nom, ...args) => {
    const a = await assure();
    if (typeof a[nom] !== 'function') {
      throw new Error(`L'adaptateur ne sait pas faire « ${nom} ».`);
    }
    return a[nom](...args);
  };

  return Object.freeze({
    /** Mode effectif : 'mock' ou 'api'. */
    mode: () => dataMode(),

    /** Horloge du service. Les vues ne doivent jamais appeler Date.now(). */
    maintenant: () => clock.now(),

    client: (clientId) => via('client', clientId),
    sites: (clientId) => via('sites', clientId),
    equipments: (siteId) => via('equipments', siteId),
    device: (equipmentId) => via('device', equipmentId),
    equipe: (clientId) => via('equipe', clientId),
    politique: (clientId) => via('politique', clientId),

    /**
     * Relevés d'un équipement.
     * @param {string} equipmentId
     * @param {{from?: string|number, to?: string|number, step?: number}} [opts]
     */
    readings: (equipmentId, opts = {}) => via('readings', equipmentId, opts),
    dernierReleve: (equipmentId) => via('dernierReleve', equipmentId),

    /** Relevés des N dernières minutes, mesurées sur l'horloge du service. */
    recents: async (equipmentId, minutes) => {
      const to = clock.now();
      return via('readings', equipmentId, { from: to - minutes * 60_000, to });
    },

    incidents: (filtre = {}) => via('incidents', filtre),
    prendEnCharge: (incidentId, userId) => via('prendEnCharge', incidentId, userId),

    energie: (equipmentId) => via('energie', equipmentId),
    cohorte: (nom) => via('cohorte', nom),
    tournee: (equipmentId) => via('tournee', equipmentId),
    rapport: (siteId) => via('rapport', siteId),

    /**
     * S'abonne au flux de relevés d'un site.
     * @param {string} siteId
     * @param {(reading: import('./types.js').Reading) => void} cb
     * @returns {Promise<() => void>} fonction de désabonnement
     */
    subscribe: async (siteId, cb) => {
      const a = await assure();
      return a.subscribe(siteId, cb);
    },

    /**
     * Injecte un scénario de démonstration. Remplace les anciens boutons de
     * démo : plus aucune vue ne fabrique une valeur de toutes pièces.
     * @param {'temp'|'cool'|'power'|'mute'|'probe'|'door'|null} scenario
     * @param {string} [equipmentId]
     */
    injecte: async (scenario, equipmentId) => {
      const a = await assure();
      if (typeof a.injecte !== 'function') {
        throw new Error('Ce mode de données n\'accepte pas de scénario injecté.');
      }
      return a.injecte(scenario, equipmentId);
    },

    /** Crée un client complet à l'inscription. Mode mock seulement. */
    creeClient: (donnees) => via('creeClient', donnees),

    /** Réservé aux tests : remplace l'adaptateur. */
    _remplaceAdapter: (a) => { adapter = a; pret = null; }
  });
};
