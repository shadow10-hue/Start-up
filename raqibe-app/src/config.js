// Raqibe · configuration unique de l'application.
// Une seule ligne décide d'où viennent les données : RAQIBE_DATA.
// Priorité : ?data= dans l'URL > window.RAQIBE_DATA > valeur par défaut.

/** Modes de source de données acceptés. */
export const DATA_MODES = Object.freeze(['mock', 'api']);

const DEFAULT_MODE = 'mock';

/**
 * Lit le mode de données demandé.
 * @param {{search?: string, override?: string}} [env] - injectable pour les tests.
 * @returns {'mock'|'api'}
 */
export const dataMode = (env = {}) => {
  const search = env.search !== undefined
    ? env.search
    : (typeof location !== 'undefined' ? location.search : '');
  const fromUrl = new URLSearchParams(search || '').get('data');
  const override = env.override !== undefined
    ? env.override
    : (typeof globalThis !== 'undefined' ? globalThis.RAQIBE_DATA : undefined);
  const wanted = fromUrl || override || DEFAULT_MODE;
  if (!DATA_MODES.includes(wanted)) {
    throw new Error(`RAQIBE_DATA invalide : "${wanted}". Attendu : ${DATA_MODES.join(' ou ')}.`);
  }
  return wanted;
};

/** Base des routes REST, utilisée seulement en mode api. */
export const API_BASE = '/api';

/**
 * Hypothèses tarifaires du pilote. Ce ne sont PAS des prix fermes :
 * toute vue qui les affiche doit le dire explicitement.
 */
export const PRICING = Object.freeze({
  hypothese: true,
  devise: 'DH',
  offres: Object.freeze([
    Object.freeze({ id: 'alerte', nom: 'Alerte', parMois: 99 }),
    Object.freeze({ id: 'prediction', nom: 'Prédiction', parMois: 149 }),
    Object.freeze({ id: 'preuve', nom: 'Preuve', parMois: 199 })
  ]),
  poseUnique: 300,
  engagementMois: 24,
  kwhDh: 1.2,
  visitePreventiveDh: 400,
  panneAvecPertesDh: 6000
});

/** Rythme du rejeu en mode mock : 1 seconde réelle = 1 minute simulée. */
export const REPLAY = Object.freeze({
  secondesParMinute: 1,
  pasReleveMin: 5
});

/** Graine du générateur. Même graine = mêmes fixtures, toujours. */
export const SEED = 'atlas-pilote-2026';

/**
 * Maturité réelle de la brique « IA ». Affichée telle quelle dans l'app :
 * pas de modèle entraîné aujourd'hui, et on ne prétend pas le contraire.
 */
export const MATURITE_IA = Object.freeze({
  trl: '4-5',
  aujourdhui: 'règles métier et détection d\'anomalies sur les relevés',
  plusTard: 'prédiction apprise après 6 à 12 mois de pilote',
  modeleEntraine: false
});
