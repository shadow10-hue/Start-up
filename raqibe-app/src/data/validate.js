// Raqibe · validateur JSON Schema minimal, sans dépendance.
// Ne couvre que les mots-clés réellement utilisés par data/schema/*.json.
// Un mot-clé inconnu fait échouer la validation plutôt que d'être ignoré :
// mieux vaut un test rouge qu'une contrainte silencieusement sans effet.

const CONNUS = new Set([
  '$schema', '$id', 'title', 'description',
  'type', 'enum', 'required', 'additionalProperties', 'properties', 'items',
  'minLength', 'maxLength', 'pattern', 'format',
  'minimum', 'maximum', 'minItems'
]);

const EST_TYPE = {
  object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
  array: Array.isArray,
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === 'boolean',
  null: (v) => v === null
};

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Valide une valeur contre un schéma.
 * @param {object} schema
 * @param {unknown} valeur
 * @param {string} [chemin='$'] - position dans le document, pour les messages.
 * @returns {string[]} la liste des erreurs ; vide si tout va bien.
 */
export const valide = (schema, valeur, chemin = '$') => {
  const err = [];
  for (const cle of Object.keys(schema)) {
    if (!CONNUS.has(cle)) {
      err.push(`${chemin} · mot-clé de schéma non géré par ce validateur : "${cle}"`);
    }
  }
  verifieType(schema, valeur, chemin, err);
  if (err.length > 0) return err;

  if (schema.enum && !schema.enum.includes(valeur)) {
    err.push(`${chemin} · valeur "${String(valeur)}" absente de enum [${schema.enum.join(', ')}]`);
  }
  if (typeof valeur === 'string') verifieChaine(schema, valeur, chemin, err);
  if (typeof valeur === 'number') verifieNombre(schema, valeur, chemin, err);
  if (Array.isArray(valeur)) verifieTableau(schema, valeur, chemin, err);
  else if (EST_TYPE.object(valeur)) verifieObjet(schema, valeur, chemin, err);
  return err;
};

/**
 * Valide et lève si le document est invalide.
 * @param {object} schema
 * @param {unknown} valeur
 * @param {string} [quoi='document']
 * @returns {unknown} la valeur, inchangée.
 */
export const valideOuLeve = (schema, valeur, quoi = 'document') => {
  const err = valide(schema, valeur);
  if (err.length > 0) {
    throw new Error(`${quoi} invalide (${schema.$id || 'schéma'}) :\n  - ${err.join('\n  - ')}`);
  }
  return valeur;
};

function verifieType(schema, valeur, chemin, err) {
  if (!schema.type) return;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const inconnu = types.find((t) => !EST_TYPE[t]);
  if (inconnu) { err.push(`${chemin} · type de schéma inconnu : "${inconnu}"`); return; }
  if (!types.some((t) => EST_TYPE[t](valeur))) {
    err.push(`${chemin} · attendu ${types.join(' ou ')}, reçu ${nomDe(valeur)}`);
  }
}

function verifieChaine(schema, valeur, chemin, err) {
  if (schema.minLength !== undefined && valeur.length < schema.minLength) {
    err.push(`${chemin} · ${valeur.length} caractères, minimum ${schema.minLength}`);
  }
  if (schema.maxLength !== undefined && valeur.length > schema.maxLength) {
    err.push(`${chemin} · ${valeur.length} caractères, maximum ${schema.maxLength}`);
  }
  if (schema.pattern && !new RegExp(schema.pattern).test(valeur)) {
    err.push(`${chemin} · "${valeur}" ne correspond pas à ${schema.pattern}`);
  }
  if (schema.format === 'date-time' && !ISO_DATE_TIME.test(valeur)) {
    err.push(`${chemin} · "${valeur}" n'est pas une date-heure ISO 8601`);
  }
}

function verifieNombre(schema, valeur, chemin, err) {
  if (schema.minimum !== undefined && valeur < schema.minimum) {
    err.push(`${chemin} · ${valeur} sous le minimum ${schema.minimum}`);
  }
  if (schema.maximum !== undefined && valeur > schema.maximum) {
    err.push(`${chemin} · ${valeur} au-dessus du maximum ${schema.maximum}`);
  }
}

function verifieTableau(schema, valeur, chemin, err) {
  if (schema.minItems !== undefined && valeur.length < schema.minItems) {
    err.push(`${chemin} · ${valeur.length} éléments, minimum ${schema.minItems}`);
  }
  if (!schema.items) return;
  valeur.forEach((v, i) => err.push(...valide(schema.items, v, `${chemin}[${i}]`)));
}

function verifieObjet(schema, valeur, chemin, err) {
  for (const cle of schema.required || []) {
    if (!(cle in valeur)) err.push(`${chemin} · propriété obligatoire absente : "${cle}"`);
  }
  const props = schema.properties || {};
  if (schema.additionalProperties === false) {
    for (const cle of Object.keys(valeur)) {
      if (!(cle in props)) err.push(`${chemin} · propriété inattendue : "${cle}"`);
    }
  }
  for (const [cle, sous] of Object.entries(props)) {
    if (cle in valeur) err.push(...valide(sous, valeur[cle], `${chemin}.${cle}`));
  }
}

function nomDe(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}
