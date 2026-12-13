// Raqibe · adaptateur REST.
//
// Même contrat que MockAdapter, servi par un vrai serveur. Passer de l'un à
// l'autre ne doit rien changer à l'affichage : c'est le critère
// d'acceptation n° 6, et c'est tout l'intérêt d'avoir une seule porte
// d'entrée.
//
// Les routes sont stables et documentées dans docs/API.md. Elles ne
// dépendent ni du simulateur ni des fixtures : un vrai backend peut les
// servir sans que l'app change d'une ligne.

import { API_BASE } from '../../config.js';
import { systemClock } from '../../clock.js';

/** Routes exposées. Écrites une fois ici, jamais recomposées ailleurs. */
export const ROUTES = Object.freeze({
  client: (id) => `/clients/${encode(id)}`,
  sites: (clientId) => `/clients/${encode(clientId)}/sites`,
  site: (id) => `/sites/${encode(id)}`,
  equipments: (siteId) => `/sites/${encode(siteId)}/equipment`,
  device: (eqId) => `/equipment/${encode(eqId)}/device`,
  readings: (eqId) => `/equipment/${encode(eqId)}/readings`,
  incidents: () => '/incidents',
  ack: (incId) => `/incidents/${encode(incId)}/ack`,
  equipe: (clientId) => `/clients/${encode(clientId)}/team`,
  politique: (clientId) => `/clients/${encode(clientId)}/escalation`,
  energie: (eqId) => `/equipment/${encode(eqId)}/energy`,
  cohorte: (nom) => `/cohorts/${encode(nom)}`,
  tournee: (eqId) => `/equipment/${encode(eqId)}/trip`,
  rapport: (siteId) => `/sites/${encode(siteId)}/report`,
  insights: (eqId) => `/ai/${encode(eqId)}/insights`,
  stream: (siteId) => `/stream/${encode(siteId)}`
});

/** Encode un identifiant pour l'URL. Jamais de concaténation nue. */
const encode = (v) => encodeURIComponent(String(v ?? ''));

/**
 * Crée l'adaptateur REST.
 *
 * @param {Object} [o]
 * @param {string} [o.base] - préfixe des routes, par défaut API_BASE
 * @param {typeof fetch} [o.fetch] - injecté par les tests
 * @param {import('../../clock.js').Clock} [o.clock]
 * @param {typeof EventSource} [o.EventSource] - injecté par les tests
 * @returns {object} l'adaptateur
 */
export const creeApiAdapter = (o = {}) => {
  const base = o.base ?? API_BASE;
  const clock = o.clock ?? systemClock();
  const http = o.fetch ?? ((...a) => fetch(...a));
  const SourceEvenements = o.EventSource
    ?? (typeof EventSource !== 'undefined' ? EventSource : null);

  /** Flux SSE ouverts, par site. */
  const flux = new Map();

  /**
   * Appelle une route et rend le JSON.
   * Un 404 n'est pas une erreur : il veut dire « cette chose n'existe pas »,
   * et l'interface sait afficher null. Tout le reste lève.
   */
  const lit = async (route, params) => {
    const url = construitUrl(base, route, params);
    let r;
    try {
      r = await http(url, { headers: { accept: 'application/json' } });
    } catch (e) {
      throw new Error(`Serveur injoignable sur ${url} : ${e.message}`);
    }
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`${url} a répondu ${r.status}.`);
    try {
      return await r.json();
    } catch (e) {
      throw new Error(`${url} n'a pas renvoyé du JSON : ${e.message}`);
    }
  };

  /** Appelle une route en écriture. */
  const ecrit = async (route, corps) => {
    const url = base + route;
    const r = await http(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(corps ?? {})
    });
    if (!r.ok) throw new Error(`${url} a répondu ${r.status}.`);
    return r.json();
  };

  return Object.freeze({
    /** Rien à préparer : le serveur est déjà là, ou il ne l'est pas. */
    init: async () => {},

    client: (clientId) => lit(ROUTES.client(clientId)),
    sites: async (clientId) => (await lit(ROUTES.sites(clientId))) ?? [],
    equipments: async (siteId) => (await lit(ROUTES.equipments(siteId))) ?? [],
    device: (equipmentId) => lit(ROUTES.device(equipmentId)),
    equipe: async (clientId) => (await lit(ROUTES.equipe(clientId))) ?? [],
    politique: (clientId) => lit(ROUTES.politique(clientId)),

    /**
     * Relevés d'un équipement. from, to et step passent en paramètres de
     * requête : c'est au serveur de filtrer, pas au navigateur de tout
     * télécharger pour jeter 99 % des points.
     */
    readings: async (equipmentId, opts = {}) => {
      const params = {};
      if (opts.from !== undefined) params.from = instant(opts.from);
      if (opts.to !== undefined) params.to = instant(opts.to);
      if (opts.step !== undefined) params.step = opts.step;
      if (opts.limit !== undefined) params.limit = opts.limit;
      return (await lit(ROUTES.readings(equipmentId), params)) ?? [];
    },

    dernierReleve: async (equipmentId) => {
      const serie = await lit(ROUTES.readings(equipmentId), { limit: 1, ordre: 'desc' });
      return serie && serie.length > 0 ? serie[0] : null;
    },

    incidents: async (filtre = {}) => {
      const params = {};
      if (filtre.siteId) params.siteId = filtre.siteId;
      if (filtre.equipmentId) params.equipmentId = filtre.equipmentId;
      if (filtre.from !== undefined) params.from = instant(filtre.from);
      if (filtre.statut) params.statut = filtre.statut;
      return (await lit(ROUTES.incidents(), params)) ?? [];
    },

    prendEnCharge: (incidentId, userId) => ecrit(ROUTES.ack(incidentId), { userId }),

    energie: async (equipmentId) => (await lit(ROUTES.energie(equipmentId))) ?? [],
    cohorte: async (nom) => (await lit(ROUTES.cohorte(nom))) ?? [],
    tournee: (equipmentId) => lit(ROUTES.tournee(equipmentId)),
    rapport: (siteId) => lit(ROUTES.rapport(siteId)),

    /**
     * Flux de relevés par SSE. Un seul flux par site, partagé entre les
     * abonnés : ouvrir une connexion par écran saturerait le serveur.
     *
     * @param {string} siteId
     * @param {(reading: object) => void} cb
     * @returns {() => void} désabonnement
     */
    subscribe: (siteId, cb) => {
      if (!SourceEvenements) {
        throw new Error('Ce navigateur ne sait pas lire un flux SSE.');
      }
      let f = flux.get(siteId);
      if (!f) {
        const source = new SourceEvenements(base + ROUTES.stream(siteId));
        f = { source, abonnes: new Set() };
        source.onmessage = (ev) => {
          let reading;
          try {
            reading = JSON.parse(ev.data);
          } catch {
            // Un message illisible ne doit pas tuer le flux.
            return;
          }
          for (const a of f.abonnes) a(reading);
        };
        flux.set(siteId, f);
      }
      f.abonnes.add(cb);

      return () => {
        f.abonnes.delete(cb);
        if (f.abonnes.size === 0) {
          f.source.close();
          flux.delete(siteId);
        }
      };
    },

    /** Ferme tous les flux. À appeler en quittant l'app ou dans les tests. */
    arrete: () => {
      for (const f of flux.values()) f.source.close();
      flux.clear();
    },

    /** Horloge, pour que le service n'appelle jamais Date.now() lui-même. */
    maintenant: () => clock.now()
  });
};

/** Normalise un instant en ISO, qu'on reçoive un nombre ou une chaîne. */
const instant = (v) => {
  const t = typeof v === 'number' ? v : Date.parse(v);
  if (!Number.isFinite(t)) throw new Error(`Instant invalide : ${v}`);
  return new Date(t).toISOString();
};

/** Construit l'URL avec ses paramètres, sans en laisser traîner de vides. */
const construitUrl = (base, route, params) => {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  const q = qs.toString();
  return base + route + (q ? `?${q}` : '');
};
