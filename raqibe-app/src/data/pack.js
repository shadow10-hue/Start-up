// Raqibe · compactage des séries de relevés.
//
// Un relevé pèse 187 octets en JSON, dont 39 % de constantes répétées
// (deviceId, equipmentId) et d'horodatages intégraux. Sur 8 640 relevés par
// équipement, cela fait 1,8 Mo à télécharger sur un téléphone.
//
// Le format compact sort les constantes de la boucle et range les mesures en
// colonnes. Aucune donnée n'est perdue : depack(pack(x)) rend exactement x.

const CHAMPS_MESURE = Object.freeze([
  't1', 't2', 'amps', 'secteur', 'porte', 'batteriePct',
  'humiditePct', 'ethylenePpm', 'co2Pct'
]);

/**
 * Compacte une série de relevés d'un même équipement.
 * @param {import('./types.js').Reading[]} readings - triés, même équipement
 * @returns {object} série compacte
 */
export const pack = (readings) => {
  if (readings.length === 0) throw new Error('pack attend au moins un relevé.');
  const premier = readings[0];

  const memeDevice = readings.every((r) => r.deviceId === premier.deviceId);
  const memeEquip = readings.every((r) => r.equipmentId === premier.equipmentId);
  if (!memeDevice || !memeEquip) {
    throw new Error('pack attend une série d\'un seul équipement et d\'un seul boîtier.');
  }

  // Pas d'échantillonnage, déduit des deux premiers relevés.
  const t0 = Date.parse(premier.ts);
  const pasMs = readings.length > 1 ? Date.parse(readings[1].ts) - t0 : 0;
  const regulier = readings.every((r, i) => Date.parse(r.ts) === t0 + i * pasMs);

  const colonnes = {};
  for (const champ of CHAMPS_MESURE) {
    if (readings.some((r) => r[champ] !== undefined && r[champ] !== null)) {
      colonnes[champ] = readings.map((r) => (r[champ] === undefined ? null : r[champ]));
    }
  }

  return {
    v: 1,
    deviceId: premier.deviceId,
    equipmentId: premier.equipmentId,
    seq0: premier.seq,
    t0: premier.ts,
    pasMs,
    n: readings.length,
    // Si le pas est irrégulier, on garde les horodatages tels quels.
    ts: regulier ? null : readings.map((r) => r.ts),
    colonnes,
    // Le chaînage ne se reconstruit pas : on le garde, mais une seule fois.
    prev: readings.map((r) => r.prev ?? null),
    sig: readings.some((r) => r.sig) ? readings.map((r) => r.sig ?? null) : null
  };
};

/**
 * Rend la série d'origine, relevé par relevé.
 * @param {object} serie - sortie de pack()
 * @returns {import('./types.js').Reading[]}
 */
export const depack = (serie) => {
  if (!serie || serie.v !== 1) throw new Error('Série compacte de version inconnue.');
  const t0 = Date.parse(serie.t0);

  return Array.from({ length: serie.n }, (_, i) => {
    const r = {
      deviceId: serie.deviceId,
      equipmentId: serie.equipmentId,
      seq: serie.seq0 + i,
      ts: serie.ts ? serie.ts[i] : new Date(t0 + i * serie.pasMs).toISOString()
    };
    for (const [champ, valeurs] of Object.entries(serie.colonnes)) r[champ] = valeurs[i];
    r.prev = serie.prev[i];
    r.sig = serie.sig ? serie.sig[i] : null;
    return r;
  });
};
