// Raqibe · scénarios de démonstration.
//
// Remplacent la table VALS = { temp: 8.6, cool: 11, power: 6.2, ... } de
// l'ancienne version. Un scénario ne pose plus un chiffre : il PROLONGE la
// série réelle avec une physique cohérente, et la valeur affichée est celle
// qui en sort.

import { arrondi } from '../../rng.js';
import { etatInitial, pasMinute, reglages, courantA } from '../simulator/fridge.js';
import { empreinteCourte } from '../simulator/generate.js';

/** Les six scénarios injectables, mêmes clés que les types d'incident. */
export const SCENARIOS = Object.freeze(['temp', 'cool', 'power', 'mute', 'probe', 'door']);

/** Libellé lisible, pour les boutons de démonstration. */
export const LIBELLES = Object.freeze({
  temp: 'Température qui monte',
  cool: 'Refroidissement trop lent',
  power: 'Coupure de courant',
  mute: 'Boîtier muet',
  probe: 'Sondes en désaccord',
  door: 'Porte restée ouverte'
});

/** Durée simulée ajoutée par un scénario, en minutes. */
const DUREE_MIN = 60;

/** Pas d'échantillonnage des relevés ajoutés. */
const PAS_MIN = 5;

/**
 * Prolonge une série avec le scénario demandé.
 * La série d'origine n'est jamais modifiée : on rend une nouvelle liste.
 *
 * @param {import('../types.js').Reading[]} serie - série réelle, triée
 * @param {string} scenario
 * @param {import('../types.js').Equipment} equipement
 * @returns {import('../types.js').Reading[]}
 */
export const appliqueScenario = (serie, scenario, equipement) => {
  if (!SCENARIOS.includes(scenario)) throw new Error(`Scénario inconnu : ${scenario}`);
  if (serie.length === 0) return serie;

  const dernier = serie.at(-1);
  const plage = equipement?.plage ?? { min: 2, max: 4 };
  const cible = (plage.min + plage.max) / 2;

  // Un relevé muet n'a aucune mesure : inutile de simuler une physique.
  if (scenario === 'mute') return [...serie, ...relevesMuets(dernier)];

  const r = reglages({
    cible,
    hysteresis: Math.max(0.8, (plage.max - plage.min) * 0.5),
    ambiant: 26,
    // Le compresseur fatigué du scénario « refroidit mal ».
    usure: scenario === 'cool' ? 1.6 : 1
  });

  let etat = { ...etatInitial(dernier.t1 ?? cible), marche: (dernier.amps ?? 0) > 0 };
  const ajout = [];
  let prev = dernier.prev;
  let seq = dernier.seq;
  const t0 = Date.parse(dernier.ts);
  const nominalA = estimeNominal(serie);

  for (let m = 1; m <= DUREE_MIN; m++) {
    const ctx = contexte(scenario, m);
    etat = pasMinute(etat, r, ctx);

    if (m % PAS_MIN !== 0) continue;
    seq += 1;
    const t1 = arrondi(etat.t, 1);
    const reading = {
      deviceId: dernier.deviceId,
      equipmentId: dernier.equipmentId,
      seq,
      ts: new Date(t0 + m * 60_000).toISOString(),
      t1,
      // Scénario « sondes en désaccord » : la seconde sonde diverge.
      t2: scenario === 'probe' ? arrondi(t1 + 3.4, 1) : t1,
      amps: ctx.courant === false ? 0 : courantA(etat, nominalA, r.usure),
      secteur: ctx.courant !== false,
      porte: ctx.porte === true,
      batteriePct: ctx.courant === false ? arrondi(100 - m * 0.2, 0) : 100,
      prev,
      sig: null
    };
    prev = empreinteCourte(reading);
    ajout.push(Object.freeze(reading));
  }
  return [...serie, ...ajout];
};

/**
 * Conditions imposées minute par minute selon le scénario.
 * @param {string} scenario
 * @param {number} minute
 * @returns {{porte?: boolean, courant?: boolean, apport?: number}}
 */
const contexte = (scenario, minute) => {
  switch (scenario) {
    // La porte reste ouverte. Au-delà de PORTE_MIN on la referme : une porte
    // ouverte une heure entière n'arrive pas, et la courbe deviendrait
    // caricaturale (près de 18 °C).
    case 'door': return { porte: minute <= PORTE_MIN };
    // Coupure franche du secteur : le groupe s'arrête.
    case 'power': return { courant: false };
    // Apport continu, comme un versement de lait tiède qui n'en finit pas.
    // 0,25 °C/min amène vers 8 °C en une heure, l'ordre de grandeur d'une
    // vraie alerte de température haute.
    case 'temp': return { apport: APPORT_TEMP };
    // Le groupe tourne mais ne suit pas. C'est l'usure (1,6) qui fait le
    // travail : le compresseur est sollicité en permanence et perd du terrain.
    case 'cool': return { apport: APPORT_COOL };
    default: return {};
  }
};

/** Apport thermique du scénario « température haute », en °C par minute. */
const APPORT_TEMP = 0.25;

/** Apport du scénario « refroidit mal » : plus faible, mais le groupe fatigue. */
const APPORT_COOL = 0.2;

/** Durée réaliste d'une porte oubliée, en minutes. */
const PORTE_MIN = 20;

/** Relevés sans aucune mesure : le boîtier ne répond plus. */
const relevesMuets = (dernier) => {
  const t0 = Date.parse(dernier.ts);
  const out = [];
  for (let m = PAS_MIN; m <= DUREE_MIN; m += PAS_MIN) {
    out.push(Object.freeze({
      deviceId: dernier.deviceId,
      equipmentId: dernier.equipmentId,
      seq: dernier.seq + m / PAS_MIN,
      ts: new Date(t0 + m * 60_000).toISOString(),
      t1: null, t2: null, amps: null,
      secteur: false, porte: false, batteriePct: null,
      prev: dernier.prev, sig: null
    }));
  }
  return out;
};

/**
 * Courant nominal du compresseur, déduit de la série réelle plutôt que
 * d'un chiffre écrit en dur.
 * @param {import('../types.js').Reading[]} serie
 * @returns {number}
 */
const estimeNominal = (serie) => {
  const enMarche = serie.filter((x) => x.amps > 0).map((x) => x.amps).sort((a, b) => a - b);
  if (enMarche.length === 0) return 2;
  return enMarche[Math.floor(enMarche.length / 2)];
};
