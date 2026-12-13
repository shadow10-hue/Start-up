// Raqibe · génération des relevés.
// Déroule la simulation minute par minute sur la période demandée, puis
// échantillonne au pas voulu. Entièrement déterministe à graine fixée.

import { arrondi } from '../../rng.js';
import { jours as msJours } from '../../clock.js';
import { DEGIVRAGE } from '../types.js';
import { etatInitial, pasMinute, reglages, courantA } from './fridge.js';

const MIN_MS = 60_000;

/**
 * Construit la table des évènements d'une journée, minute par minute.
 * @param {Date} jour
 * @param {object} profil
 * @param {import('../../rng.js').Rng} r
 * @returns {Map<number, {porte: boolean, apport: number, coupure: boolean, motifs: string[]}>}
 */
const tableJour = (jour, profil, r) => {
  const table = new Map();
  const pose = (minute, maj) => {
    const m = ((minute % 1440) + 1440) % 1440;
    const cur = table.get(m) || { porte: false, apport: 0, coupure: false, motifs: [] };
    table.set(m, {
      porte: cur.porte || maj.porte === true,
      apport: cur.apport + (maj.apport || 0),
      coupure: cur.coupure || maj.coupure === true,
      motifs: maj.motif && !cur.motifs.includes(maj.motif) ? [...cur.motifs, maj.motif] : cur.motifs
    });
  };

  // Dégivrage automatique vers 03:00, commun à tous les métiers.
  const degDuree = r.entier(DEGIVRAGE.dureeMinMin, DEGIVRAGE.dureeMinMax);
  const degHausse = r.entre(DEGIVRAGE.hausseMin, DEGIVRAGE.hausseMax);
  const degDebut = DEGIVRAGE.heure * 60 + r.entier(-8, 8);
  for (let i = 0; i < degDuree; i++) {
    pose(degDebut + i, { apport: degHausse / degDuree, motif: 'Dégivrage automatique' });
  }

  // Évènements propres au métier.
  for (const ev of profil.journee(jour, r)) {
    for (let i = 0; i < ev.dureeMin; i++) {
      pose(ev.debutMin + i, {
        porte: ev.quoi === 'porte',
        apport: ev.quoi === 'apport' ? ev.valeur : 0,
        coupure: ev.quoi === 'coupure',
        motif: ev.motif
      });
    }
  }

  // Micro-coupures du réseau : trop brèves pour réchauffer quoi que ce soit.
  // Elles existent pour que le filtre « coupure < 60 s » ait de quoi filtrer.
  if (r.chance(0.3)) {
    pose(r.entier(0, 1439), { coupure: true, motif: 'Micro-coupure du réseau' });
  }
  return table;
};

/**
 * @typedef {Object} OptionsGeneration
 * @property {string} deviceId
 * @property {string} equipmentId
 * @property {object} profil        - un profil de profiles.js
 * @property {Date} debut           - premier instant simulé
 * @property {number} nbJours
 * @property {number} pasMin        - pas d'échantillonnage en minutes
 * @property {import('../../rng.js').Rng} rng
 * @property {number} [usure=1]     - 1 neuf, 1,3 fatigué
 * @property {number} [usureDepuisJour] - jour à partir duquel l'usure s'installe
 * @property {(ctx: object) => object} [extra] - champs capteurs supplémentaires
 */

/**
 * Déroule la simulation et rend les relevés échantillonnés.
 * @param {OptionsGeneration} o
 * @returns {{readings: import('../types.js').Reading[], parJour: Map<string, object>}}
 */
export const genereReleves = (o) => {
  const { deviceId, equipmentId, profil, debut, nbJours, pasMin, rng: r } = o;
  const usureFinale = o.usure ?? 1;
  const usureDepuis = o.usureDepuisJour ?? 0;

  const readings = [];
  const parJour = new Map();
  let seq = 0;
  let etat = etatInitial(profil.cible + 0.2);
  let prevHash = null;

  for (let j = 0; j < nbJours; j++) {
    const jour = new Date(debut.getTime() + msJours(j));
    const cle = jour.toISOString().slice(0, 10);
    const rJour = r.derive(`jour:${cle}`);
    const table = tableJour(jour, profil, rJour);

    // L'usure s'installe progressivement à partir du jour indiqué.
    const avancement = usureDepuis >= nbJours ? 0
      : Math.max(0, Math.min(1, (j - usureDepuis) / Math.max(1, nbJours - usureDepuis)));
    const usure = 1 + (usureFinale - 1) * avancement;

    const r2 = reglages({
      inertie: profil.inertie,
      cible: profil.cible,
      hysteresis: profil.hysteresis,
      ambiant: profil.ambiant,
      usure
    });

    const debutJour = { minutesMarche: etat.minutesMarche, demarrages: etat.demarrages };
    let ouvertures = 0, minutesPorte = 0, porteAvant = false;

    for (let m = 0; m < 1440; m++) {
      const ctx = table.get(m) || { porte: false, apport: 0, coupure: false, motifs: [] };
      if (ctx.porte) { minutesPorte++; if (!porteAvant) ouvertures++; }
      porteAvant = ctx.porte;

      etat = pasMinute(etat, r2, {
        porte: ctx.porte,
        courant: !ctx.coupure,
        apport: ctx.apport,
        bruit: rJour.normale() * 0.1
      });

      if (m % pasMin !== 0) continue;

      const ts = new Date(jour.getTime() + m * MIN_MS).toISOString();
      const t1 = arrondi(etat.t, 1);
      // L'ordre des champs est volontairement fixe et identique pour tous les
      // métiers : les capteurs optionnels viennent AVANT le chaînage, sinon
      // une série avec capteurs supplémentaires n'aurait pas le même ordre
      // qu'une série sans, et l'aller-retour du compactage ne serait plus
      // exact octet pour octet.
      const reading = {
        deviceId,
        equipmentId,
        seq: seq++,
        ts,
        t1,
        t2: arrondi(etat.t + rJour.normale() * 0.15, 1),
        amps: courantA(etat, profil.equipement.nominalA, usure),
        secteur: !ctx.coupure,
        porte: ctx.porte,
        batteriePct: ctx.coupure ? 98 : 100,
        ...(o.extra ? o.extra({ jour: j, minute: m, etat, rng: rJour }) : {}),
        prev: prevHash,
        sig: null
      };
      prevHash = empreinteCourte(reading);
      readings.push(reading);
    }

    parJour.set(cle, {
      jour: cle,
      minutesMarche: etat.minutesMarche - debutJour.minutesMarche,
      demarrages: etat.demarrages - debutJour.demarrages,
      ouvertures,
      minutesPorteOuverte: minutesPorte,
      motifs: [...table.values()].flatMap((v) => v.motifs)
    });
  }

  return { readings, parJour };
};

/**
 * Empreinte de chaînage. Le vrai chaînage SHA-256 signé vit dans le MVP
 * Python (bared/protocol.py) ; ici on garde un condensé déterministe, sans
 * dépendance ni WebCrypto asynchrone, suffisant pour relier les relevés.
 * @param {object} reading
 * @returns {string} 16 caractères hexadécimaux
 */
export const empreinteCourte = (reading) => {
  const s = `${reading.deviceId}|${reading.seq}|${reading.ts}|${reading.t1}|${reading.amps}`;
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619) >>> 0;
    h2 = Math.imul(h2 + s.charCodeAt(i), 2246822519) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0'));
};
