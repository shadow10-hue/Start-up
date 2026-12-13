// Raqibe · les 11 schémas, chargés une fois et accessibles par nom d'entité.
// Les fichiers JSON restent la source de vérité (data/schema/) ; ce module
// les expose au code et aux tests sans dépendre d'un import JSON, qui n'est
// pas portable entre le navigateur et Node sans drapeau.

/** Noms des entités, dans l'ordre du brief. */
export const ENTITES = Object.freeze([
  'client', 'user', 'site', 'equipment', 'device',
  'reading', 'incident', 'escalation-policy', 'energy-daily', 'trip', 'report'
]);

const cache = new Map();

/**
 * Charge un schéma par nom d'entité.
 * @param {string} entite - par exemple 'reading'.
 * @param {(chemin: string) => Promise<string>} lire - lecteur de fichier injecté.
 * @returns {Promise<object>}
 */
export const chargeSchema = async (entite, lire) => {
  if (!ENTITES.includes(entite)) {
    throw new Error(`Entité inconnue : "${entite}". Connues : ${ENTITES.join(', ')}.`);
  }
  if (cache.has(entite)) return cache.get(entite);
  const brut = await lire(`data/schema/${entite}.schema.json`);
  let schema;
  try {
    schema = JSON.parse(brut);
  } catch (e) {
    throw new Error(`Schéma "${entite}" illisible : ${e.message}`);
  }
  cache.set(entite, schema);
  return schema;
};

/**
 * Charge les 11 schémas d'un coup.
 * @param {(chemin: string) => Promise<string>} lire
 * @returns {Promise<Record<string, object>>}
 */
export const chargeTousSchemas = async (lire) => {
  const paires = await Promise.all(
    ENTITES.map(async (e) => [e, await chargeSchema(e, lire)])
  );
  return Object.fromEntries(paires);
};

/** Lecteur pour le navigateur. */
export const lecteurFetch = async (chemin) => {
  const r = await fetch(chemin);
  if (!r.ok) throw new Error(`Chargement de ${chemin} : HTTP ${r.status}`);
  return r.text();
};

/** Vide le cache. Réservé aux tests. */
export const videCache = () => cache.clear();
