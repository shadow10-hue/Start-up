// Raqibe · adaptateur de démonstration.
// Rejoue les fixtures de data/fixtures et émet un nouveau relevé toutes les
// N secondes, comme le ferait un vrai boîtier. Les scénarios injectables
// remplacent les anciens boutons de démonstration.

import { REPLAY } from '../../config.js';
import { systemClock, minutes as msMinutes } from '../../clock.js';
import { depack } from '../pack.js';
import { SCENARIOS, appliqueScenario } from './scenarios.js';
import { creeClientComplet } from '../inscription.js';

/** Fichiers d'entités à charger au démarrage. */
const ENTITES = Object.freeze([
  'clients', 'users', 'sites', 'equipments', 'devices',
  'incidents', 'policies', 'energy', 'trips', 'reports'
]);

/**
 * @param {Object} [o]
 * @param {string} [o.base='data/fixtures'] - racine des fixtures
 * @param {(chemin: string) => Promise<string>} [o.lire] - lecteur injectable
 * @param {import('../../clock.js').Clock} [o.clock]
 * @param {object} [o.jeu] - jeu déjà construit, au lieu de lire des fichiers
 * @param {number} [o.secondesParMinute]
 * @returns {import('../DataService.js').Adapter}
 */
export const creeMockAdapter = (o = {}) => {
  const base = o.base ?? 'data/fixtures';
  const clock = o.clock ?? systemClock();
  const lire = o.lire ?? (async (c) => {
    const r = await fetch(c);
    if (!r.ok) throw new Error(`Fixture introuvable : ${c} (HTTP ${r.status})`);
    return r.text();
  });

  /** @type {Record<string, any[]>} */
  const T = {};
  /** Séries de relevés, chargées à la demande. */
  const series = new Map();
  /** Abonnés par site. */
  const abonnes = new Map();
  /** Scénario injecté en cours. */
  let injecte = { scenario: null, equipmentId: null, depuis: null };
  /** Minuterie du flux. */
  let minuterie = null;
  /** Curseur de rejeu : à quel relevé on en est, par équipement. */
  const curseurs = new Map();

  const init = async () => {
    if (o.jeu) {
      T.clients = o.jeu.clients; T.users = o.jeu.users; T.sites = o.jeu.sites;
      T.equipments = o.jeu.equipments; T.devices = o.jeu.devices;
      T.incidents = [...o.jeu.incidents]; T.policies = o.jeu.policies;
      T.energy = o.jeu.energy; T.trips = o.jeu.trips; T.reports = o.jeu.reports;
      T.cohortes = o.jeu.cohortes;
      for (const eq of o.jeu.equipments) {
        series.set(eq.id, o.jeu.readings.filter((r) => r.equipmentId === eq.id));
      }
      return;
    }
    const charges = await Promise.all(ENTITES.map(async (e) => [e, JSON.parse(await lire(`${base}/${e}.json`))]));
    Object.assign(T, Object.fromEntries(charges));
    T.incidents = [...T.incidents];
    T.cohortes = JSON.parse(await lire(`${base}/cohortes.json`));
  };

  /** Charge et déballe une série, une seule fois. */
  const serie = async (equipmentId) => {
    if (series.has(equipmentId)) return series.get(equipmentId);
    const brut = JSON.parse(await lire(`${base}/readings/${equipmentId}.json`));
    const liste = depack(brut);
    series.set(equipmentId, liste);
    return liste;
  };

  /**
   * Relevés d'un équipement, filtrés et éventuellement altérés par le
   * scénario injecté. Le scénario ne touche QUE la fin de la série : le
   * passé reste le passé.
   */
  const readings = async (equipmentId, opts = {}) => {
    const toute = await serie(equipmentId);
    const eq = T.equipments.find((e) => e.id === equipmentId);
    const avecScenario = injecte.scenario && injecte.equipmentId === equipmentId
      ? appliqueScenario(toute, injecte.scenario, eq)
      : toute;

    let liste = avecScenario;
    if (opts.from !== undefined || opts.to !== undefined) {
      const from = opts.from !== undefined ? instant(opts.from) : -Infinity;
      const to = opts.to !== undefined ? instant(opts.to) : Infinity;
      liste = liste.filter((r) => {
        const t = Date.parse(r.ts);
        return t >= from && t <= to;
      });
    }
    if (opts.step && opts.step > 1) liste = liste.filter((_, i) => i % opts.step === 0);
    if (opts.limit) liste = liste.slice(-opts.limit);
    return liste;
  };

  const dernierReleve = async (equipmentId) => {
    const liste = await readings(equipmentId);
    return liste.at(-1) ?? null;
  };

  /** Diffuse un relevé aux abonnés du site concerné. */
  const diffuse = async (equipmentId) => {
    const eq = T.equipments.find((e) => e.id === equipmentId);
    if (!eq) return;
    const liste = abonnes.get(eq.siteId);
    if (!liste || liste.length === 0) return;
    const r = await dernierReleve(equipmentId);
    if (r) for (const cb of [...liste]) cb(r);
  };

  /**
   * Démarre le flux : une minute simulée avance à chaque intervalle réel.
   * Le curseur parcourt la série ; arrivé au bout, il reste sur le dernier
   * relevé plutôt que de reboucler, pour ne pas remonter le temps.
   */
  const demarreFlux = () => {
    if (minuterie) return;
    const periode = (o.secondesParMinute ?? REPLAY.secondesParMinute) * 1000;
    minuterie = setInterval(() => {
      for (const siteId of abonnes.keys()) {
        for (const eq of T.equipments.filter((e) => e.siteId === siteId)) {
          const liste = series.get(eq.id);
          if (!liste) continue;
          const i = curseurs.get(eq.id) ?? liste.length - 1;
          curseurs.set(eq.id, Math.min(liste.length - 1, i + 1));
          diffuse(eq.id);
        }
      }
    }, periode);
    if (typeof minuterie.unref === 'function') minuterie.unref();
  };

  const arreteFlux = () => {
    if (!minuterie) return;
    clearInterval(minuterie);
    minuterie = null;
  };

  return Object.freeze({
    init,

    client: async (clientId) => T.clients.find((c) => c.id === clientId) ?? null,
    sites: async (clientId) => T.sites.filter((s) => s.clientId === clientId),
    equipments: async (siteId) => T.equipments.filter((e) => e.siteId === siteId),
    device: async (equipmentId) => T.devices.find((d) => d.equipmentId === equipmentId) ?? null,
    equipe: async (clientId) => T.users.filter((u) => u.clientId === clientId),
    politique: async (clientId) => T.policies.find((p) => p.clientId === clientId) ?? null,

    readings,
    dernierReleve,

    /**
     * Incidents, filtrables par site, équipement, état ou date.
     * Inclut l'incident ouvert par un scénario injecté.
     */
    incidents: async (filtre = {}) => {
      let liste = [...T.incidents];
      if (filtre.siteId) {
        const ids = new Set(T.equipments.filter((e) => e.siteId === filtre.siteId).map((e) => e.id));
        liste = liste.filter((i) => ids.has(i.equipmentId));
      }
      if (filtre.equipmentId) liste = liste.filter((i) => i.equipmentId === filtre.equipmentId);
      if (filtre.etat) liste = liste.filter((i) => i.etat === filtre.etat);
      if (filtre.from) {
        const from = instant(filtre.from);
        liste = liste.filter((i) => Date.parse(i.debut) >= from);
      }
      return liste.sort((a, b) => Date.parse(b.debut) - Date.parse(a.debut));
    },

    prendEnCharge: async (incidentId, userId) => {
      const i = T.incidents.findIndex((x) => x.id === incidentId);
      if (i === -1) throw new Error(`Incident inconnu : ${incidentId}`);
      const maj = Object.freeze({
        ...T.incidents[i],
        etat: 'pris_en_charge',
        priseEnChargePar: userId,
        priseEnChargeLe: new Date(clock.now()).toISOString()
      });
      T.incidents = T.incidents.map((x, k) => (k === i ? maj : x));
      return maj;
    },

    energie: async (equipmentId) => T.energy.filter((e) => e.equipmentId === equipmentId),
    cohorte: async (nom) => T.cohortes[nom] ?? [],
    tournee: async (equipmentId) => T.trips.find((t) => t.equipmentId === equipmentId) ?? null,
    rapport: async (siteId) => T.reports.find((r) => r.siteId === siteId) ?? null,

    /**
     * Abonnement au flux d'un site. Rend la fonction de désabonnement.
     * @param {string} siteId
     * @param {(r: import('../types.js').Reading) => void} cb
     */
    subscribe: (siteId, cb) => {
      if (typeof cb !== 'function') throw new Error('subscribe attend une fonction.');
      const liste = abonnes.get(siteId) ?? [];
      abonnes.set(siteId, [...liste, cb]);
      demarreFlux();
      return () => {
        const restants = (abonnes.get(siteId) ?? []).filter((f) => f !== cb);
        if (restants.length === 0) abonnes.delete(siteId);
        else abonnes.set(siteId, restants);
        if (abonnes.size === 0) arreteFlux();
      };
    },

    /**
     * Injecte ou retire un scénario.
     * @param {string|null} scenario
     * @param {string} [equipmentId]
     */
    injecte: (scenario, equipmentId) => {
      if (scenario !== null && !SCENARIOS.includes(scenario)) {
        throw new Error(`Scénario inconnu : « ${scenario} ». Connus : ${SCENARIOS.join(', ')}.`);
      }
      injecte = scenario === null
        ? { scenario: null, equipmentId: null, depuis: null }
        : { scenario, equipmentId: equipmentId ?? injecte.equipmentId, depuis: clock.now() };
      if (injecte.equipmentId) diffuse(injecte.equipmentId);
      return injecte;
    },

    /** Scénario actuellement injecté. */
    scenarioCourant: () => ({ ...injecte }),

    /**
     * Cree un client a l'inscription et l'ajoute aux donnees en memoire.
     *
     * Le client ainsi cree est lu par les memes methodes que les clients de
     * demonstration : les ecrans, les calculs de src/ai/ et les tests ne
     * font aucune difference entre les deux. Il arrive avec trente jours
     * d'historique « depuis la pose », produits par le simulateur.
     *
     * @param {object} formulaire
     * @returns {Promise<{clientId: string, siteId: string, equipmentIds: string[]}>}
     */
    creeClient: async (formulaire) => {
      const jeu = creeClientComplet(formulaire, { maintenant: clock.now() });

      // On remplace une inscription precedente du meme etablissement au
      // lieu d'empiler des copies : l'identifiant est derive du nom.
      const sansLui = (liste, champ) => (liste ?? []).filter((x) => x[champ] !== jeu.client.id);
      T.clients = sansLui(T.clients, 'id').concat(jeu.client);
      T.sites = (T.sites ?? []).filter((x) => x.clientId !== jeu.client.id).concat(jeu.sites);
      T.users = sansLui(T.users, 'clientId').concat(jeu.users);
      T.policies = sansLui(T.policies, 'clientId').concat(jeu.policies);

      const eqIds = new Set(jeu.equipments.map((e) => e.id));
      const horsLui = (liste, champ) => (liste ?? []).filter((x) => !eqIds.has(x[champ]));
      T.equipments = (T.equipments ?? []).filter((e) => !eqIds.has(e.id)).concat(jeu.equipments);
      T.devices = horsLui(T.devices, 'equipmentId').concat(jeu.devices);
      T.incidents = horsLui(T.incidents, 'equipmentId').concat(jeu.incidents);
      T.energy = horsLui(T.energy, 'equipmentId').concat(jeu.energy);
      T.reports = (T.reports ?? []).filter((r) => r.siteId !== jeu.sites[0].id).concat(jeu.reports);

      // Les cohortes du nouveau client completent la table sans ecraser
      // celles des clients de demonstration.
      T.cohortes = Object.freeze({ ...(T.cohortes ?? {}), ...jeu.cohortes });

      for (const eq of jeu.equipments) {
        series.set(eq.id, jeu.readings.filter((r) => r.equipmentId === eq.id));
      }

      return Object.freeze({
        clientId: jeu.client.id,
        siteId: jeu.sites[0].id,
        equipmentIds: jeu.equipments.map((e) => e.id)
      });
    },

    /** Réservé aux tests et au démontage : arrête le flux. */
    arrete: arreteFlux
  });
};

/** Accepte un instant en millisecondes, en ISO ou en Date. */
const instant = (v) => {
  if (typeof v === 'number') return v;
  if (v instanceof Date) return v.getTime();
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw new Error(`Instant invalide : ${String(v)}`);
  return t;
};
