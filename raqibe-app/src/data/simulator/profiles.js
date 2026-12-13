// Raqibe · profils par métier.
// Chaque profil décrit l'enceinte et les évènements de la journée. C'est ici,
// et nulle part ailleurs, que vivent les particularités métier : créneaux de
// collecte, heures de service, réassort, tournées.

import { PLAGES_PAR_METIER } from '../types.js';

/**
 * @typedef {Object} Evenement
 * @property {'porte'|'apport'|'coupure'|'degivrage'} quoi
 * @property {number} debutMin  - minute dans la journée (0 = minuit)
 * @property {number} dureeMin
 * @property {number} [valeur]  - °C par minute pour un apport
 * @property {string} motif     - pourquoi, pour expliquer les fausses alertes
 */

/** Minute du jour à partir de 'HH:MM'. */
export const minuteDuJour = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/**
 * Les 6 profils. `inertie` et `marge` nourrissent reglages() ; `journee`
 * construit les évènements d'un jour donné.
 */
export const PROFILS = Object.freeze({
  lait: {
    equipement: { type: 'tank', nom: 'Tank à lait n° 2', volumeL: 2000, puissanceW: 1100, nominalA: 4.2 },
    inertie: 0.55,
    // Consigne centrée dans la plage 2-4 °C : un tank réglé à 3,8 °C
    // sortirait de la plage au moindre à-coup.
    cible: 2.8,
    hysteresis: 1.0,
    ambiant: 24,
    plage: PLAGES_PAR_METIER.lait,
    /** Collecte matin et soir : du lait tiède arrive, puis le tank redescend. */
    journee: (jour, r) => {
      const ev = [];
      for (const [debut, duree] of [['07:00', 45], ['17:30', 50]]) {
        const d = minuteDuJour(debut);
        ev.push({ quoi: 'porte', debutMin: d, dureeMin: 8, motif: 'Couvercle ouvert pendant le versement' });
        // Le lait arrive à 8-10 °C et se mélange à ce qui est déjà froid.
        ev.push({
          quoi: 'apport', debutMin: d, dureeMin: duree,
          valeur: r.entre(0.10, 0.16),
          motif: 'Lait tiède de la collecte'
        });
      }
      return ev;
    }
  },

  resto: {
    equipement: { type: 'chambre', nom: 'Chambre froide', volumeL: 6000, puissanceW: 750, nominalA: 3.1 },
    inertie: 1.0,
    cible: 2,
    hysteresis: 1.4,
    ambiant: 27,
    plage: PLAGES_PAR_METIER.resto,
    /** Ouvertures fréquentes aux heures de service, livraison le matin. */
    journee: (jour, r) => {
      const ev = [];
      for (const [debut, fin, n] of [['11:30', '14:30', 9], ['19:00', '22:30', 12]]) {
        const a = minuteDuJour(debut), b = minuteDuJour(fin);
        for (let i = 0; i < n; i++) {
          ev.push({
            quoi: 'porte', debutMin: r.entier(a, b), dureeMin: r.entier(1, 4),
            motif: 'Ouverture pendant le service'
          });
        }
      }
      if (jour.getDay() === 2) {
        ev.push({ quoi: 'porte', debutMin: minuteDuJour('09:15'), dureeMin: 15, motif: 'Livraison du poissonnier' });
      }
      return ev;
    }
  },

  pharma: {
    equipement: { type: 'frigo', nom: 'Réfrigérateur à médicaments', volumeL: 300, puissanceW: 180, nominalA: 1.1 },
    inertie: 1.3,
    cible: 5,
    // Un frigo domestique régule deux fois moins finement qu'un frigo médical.
    hysteresis: 2.2,
    ambiant: 24,
    plage: PLAGES_PAR_METIER.pharma,
    /** Réassort du grossiste vers 10 h, ouvertures de comptoir dans la journée. */
    journee: (jour, r) => {
      const ev = [{ quoi: 'porte', debutMin: minuteDuJour('10:00'), dureeMin: 3, motif: 'Réassort du grossiste' }];
      for (let i = 0; i < r.entier(4, 8); i++) {
        ev.push({
          quoi: 'porte', debutMin: r.entier(minuteDuJour('09:00'), minuteDuJour('20:00')), dureeMin: 1,
          motif: 'Ouverture au comptoir'
        });
      }
      return ev;
    }
  },

  commerce: {
    equipement: { type: 'vitrine', nom: 'Vitrine réfrigérée n° 2', volumeL: 900, puissanceW: 620, nominalA: 2.8 },
    inertie: 1.8,
    cible: 2,
    hysteresis: 1.5,
    ambiant: 26,
    plage: PLAGES_PAR_METIER.commerce,
    /** Réassort à 06:30, affluence le samedi. */
    journee: (jour, r) => {
      const ev = [{ quoi: 'porte', debutMin: minuteDuJour('06:30'), dureeMin: 12, motif: 'Réapprovisionnement de la vitrine' }];
      const samedi = jour.getDay() === 6;
      const n = samedi ? r.entier(18, 26) : r.entier(8, 14);
      for (let i = 0; i < n; i++) {
        ev.push({
          quoi: 'porte', debutMin: r.entier(minuteDuJour('08:00'), minuteDuJour('22:00')), dureeMin: r.entier(1, 3),
          motif: samedi ? 'Forte affluence du samedi' : 'Service client'
        });
      }
      return ev;
    }
  },

  entrepot: {
    equipement: { type: 'chambre', nom: 'Chambre froide n° 2', volumeL: 24000, puissanceW: 2200, nominalA: 7.4 },
    inertie: 0.8,
    cible: 2,
    hysteresis: 1.3,
    ambiant: 28,
    plage: PLAGES_PAR_METIER.entrepot,
    /** Chargement des camions au quai, entrée de lots chauds du champ. */
    journee: (jour, r) => {
      const ev = [{ quoi: 'porte', debutMin: minuteDuJour('07:00'), dureeMin: 9, motif: 'Chargement d\'un camion au quai' }];
      if (r.chance(0.45)) {
        const d = r.entier(minuteDuJour('14:00'), minuteDuJour('17:00'));
        ev.push({ quoi: 'porte', debutMin: d, dureeMin: 11, motif: 'Entrée d\'un lot chaud du champ' });
        ev.push({ quoi: 'apport', debutMin: d, dureeMin: 90, valeur: r.entre(0.05, 0.09), motif: 'Pré-refroidissement d\'un lot' });
      }
      return ev;
    }
  },

  camion: {
    equipement: { type: 'caisse', nom: 'Caisse frigorifique', volumeL: 12000, puissanceW: 900, nominalA: 3.6 },
    inertie: 2.2,
    cible: 2,
    hysteresis: 1.4,
    ambiant: 30,
    plage: PLAGES_PAR_METIER.camion,
    /** Tournée du matin : chargement au dépôt puis livraisons. */
    journee: (jour, r) => {
      const ev = [{ quoi: 'porte', debutMin: minuteDuJour('05:10'), dureeMin: 10, motif: 'Chargement au dépôt' }];
      const livraisons = [['06:40', 5], ['08:05', 4], ['09:50', 6]];
      for (const [h, d] of livraisons) {
        ev.push({ quoi: 'porte', debutMin: minuteDuJour(h), dureeMin: d, motif: 'Livraison chez un client' });
      }
      return ev;
    }
  }
});

/** Les 6 métiers, dans l'ordre. */
export const METIERS = Object.freeze(Object.keys(PROFILS));
