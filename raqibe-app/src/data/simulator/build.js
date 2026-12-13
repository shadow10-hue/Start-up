// Raqibe · assemblage du jeu de données complet.
// Part des descriptions de data/seed.js et rend les 11 entités remplies,
// relevés et incidents compris. Déterministe à graine fixée.

import { rng as creeRng, arrondi } from '../../rng.js';
import { jours as msJours } from '../../clock.js';
import { ESCALADE_DEFAUT } from '../types.js';
import { PROFILS } from './profiles.js';
import { genereReleves } from './generate.js';
import { construitIncidents, conformite, reactionMediane } from './incidents.js';
import { kwh } from './fridge.js';
import { CLIENTS_DEMO, cohorteDe, TAILLE_COHORTE, PREMIER_BOITIER } from '../../../data/seed.js';

/** Capteurs supplémentaires selon le métier. */
const capteursExtra = (metier) => {
  if (metier === 'entrepot') {
    return ({ jour, rng }) => ({
      humiditePct: arrondi(90 + rng.normale() * 2, 0),
      // L'éthylène monte à mesure que les fruits mûrissent.
      ethylenePpm: arrondi(0.2 + jour * 0.008 + Math.abs(rng.normale()) * 0.03, 2),
      co2Pct: arrondi(0.5 + rng.normale() * 0.08, 2)
    });
  }
  return undefined;
};

/**
 * Construit un jeu de données complet.
 * @param {Object} [o]
 * @param {string} [o.graine]
 * @param {Date}   [o.fin]      - dernier instant simulé (par défaut : maintenant)
 * @param {number} [o.nbJours=30]
 * @param {number} [o.pasMin=5]
 * @returns {{clients: object[], users: object[], sites: object[], equipments: object[],
 *   devices: object[], readings: object[], incidents: object[], policies: object[],
 *   energy: object[], trips: object[], reports: object[], cohortes: object}}
 */
export const construitJeu = (o = {}) => {
  const graine = o.graine ?? 'atlas-pilote-2026';
  const nbJours = o.nbJours ?? 30;
  const pasMin = o.pasMin ?? 5;
  const fin = o.fin ?? new Date('2026-12-13T00:00:00Z');
  const debut = new Date(fin.getTime() - msJours(nbJours));
  const r = creeRng(graine);

  const out = {
    clients: [], users: [], sites: [], equipments: [], devices: [],
    readings: [], incidents: [], policies: [], energy: [], trips: [], reports: []
  };
  let boitier = PREMIER_BOITIER;

  CLIENTS_DEMO.forEach((d, iClient) => {
    const rc = r.derive(d.id);
    const profil = PROFILS[d.metier];

    out.clients.push(Object.freeze({
      id: d.id, nom: d.nom, metier: d.metier, ville: d.ville,
      ice: d.ice, offre: d.offre, depuis: debut.toISOString()
    }));

    // Équipe.
    const equipe = d.equipe.map((u, i) => Object.freeze({
      id: `usr-${d.metier}-${i + 1}`, clientId: d.id, prenom: u.prenom,
      role: u.role, tel: u.tel, langue: u.langue, fonction: u.fonction
    }));
    out.users.push(...equipe);

    // Politique d'escalade : exactement les règles en vigueur.
    out.policies.push(Object.freeze({
      id: `esc-${d.metier}`, clientId: d.id,
      chaine: [...ESCALADE_DEFAUT.chaine],
      relanceMin: ESCALADE_DEFAUT.relanceMin,
      suiviMin: ESCALADE_DEFAUT.suiviMin,
      porteOuverteMin: ESCALADE_DEFAUT.porteOuverteMin
    }));

    // Site principal.
    const siteId = `sit-${d.metier}-1`;
    out.sites.push(Object.freeze({
      id: siteId, clientId: d.id, nom: d.site.nom, ville: d.site.ville,
      horaires: Object.freeze({
        libelle: LIBELLE_HORAIRES[d.metier],
        creneaux: CRENEAUX[d.metier].map((c) => Object.freeze({ ...c }))
      })
    }));

    // Équipement principal.
    const eqId = `eqp-${d.metier}-1`;
    const deviceId = `ATL-${String(boitier++).padStart(4, '0')}`;
    out.equipments.push(Object.freeze({
      id: eqId, siteId, type: profil.equipement.type, nom: profil.equipement.nom,
      volumeL: profil.equipement.volumeL,
      plage: Object.freeze({ ...profil.plage }),
      puissanceW: profil.equipement.puissanceW,
      installeLe: debut.toISOString(),
      cohorte: cohorteDe(profil.equipement.type, profil.equipement.volumeL)
    }));

    // Relevés : 30 jours au pas demandé.
    const { readings, parJour } = genereReleves({
      deviceId, equipmentId: eqId, profil, debut, nbJours, pasMin,
      rng: rc.derive('releves'),
      usure: d.usure ?? 1,
      usureDepuisJour: d.usureDepuisJour ?? nbJours,
      extra: capteursExtra(d.metier)
    });
    out.readings.push(...readings);

    const dernier = readings.at(-1);
    out.devices.push(Object.freeze({
      id: deviceId, equipmentId: eqId, firmware: 'v1.3',
      batteriePct: dernier.batteriePct, secteur: dernier.secteur,
      gsmBarres: 4, vuLe: dernier.ts
    }));

    // Incidents : dérivés des vraies excursions.
    const incidents = construitIncidents({
      readings, plage: profil.plage, pasMin, equipmentId: eqId,
      prefixe: `inc-${d.metier}`, rng: rc.derive('incidents'), equipe
    });
    out.incidents.push(...incidents);

    // Énergie journalière : calculée depuis le temps de marche.
    for (const j of parJour.values()) {
      out.energy.push(Object.freeze({
        equipmentId: eqId, jour: j.jour,
        kwh: kwh(j.minutesMarche, profil.equipement.puissanceW),
        minutesMarche: j.minutesMarche,
        ouvertures: j.ouvertures,
        demarrages: j.demarrages,
        minutesPorteOuverte: j.minutesPorteOuverte
      }));
    }

    // Rapport du mois : conformité calculée, les deux chiffres.
    const c = conformite(readings, profil.plage, pasMin);
    out.reports.push(Object.freeze({
      id: `rap-${d.metier}-1`, siteId,
      du: debut.toISOString(), au: fin.toISOString(),
      conformitePct: c.brut,
      conformiteHorsEvenementsPct: c.horsEvenements,
      incidents: incidents.length,
      reactionMedianeMin: reactionMediane(incidents),
      empreinte: empreinteRapport(readings),
      document: DOCUMENTS[d.metier]
    }));

    // Tournée, pour le transport seulement.
    if (d.tournee) out.trips.push(construitTournee(d, eqId, readings, pasMin));

    // Vitrine n° 1 du commerce, pour avoir un point de comparaison interne.
    if (d.rideauOublie) ajouteVitrineTemoin(out, d, siteId, profil, debut, nbJours, pasMin, rc, boitier++);
  });

  out.cohortes = construitCohortes(out, r);
  return out;
};

/** Libellés d'horaires par métier. */
const LIBELLE_HORAIRES = Object.freeze({
  lait: 'Créneaux de collecte', resto: 'Heures d\'ouverture',
  pharma: 'Heures d\'ouverture', commerce: 'Heures d\'ouverture',
  entrepot: 'Heures d\'activité', camion: 'Horaires des tournées'
});

/**
 * Créneaux de travail par métier.
 * `apport: true` signale un créneau qui fait entrer du produit tiède : le
 * froid met alors légitimement plus longtemps à revenir, et l'écart constaté
 * est le procédé normal, pas un incident.
 */
const CRENEAUX = Object.freeze({
  lait: [
    { debut: '07:00', fin: '09:00', apport: true },
    { debut: '17:30', fin: '19:00', apport: true }
  ],
  resto: [{ debut: '11:00', fin: '23:00' }],
  pharma: [{ debut: '09:00', fin: '20:00' }],
  commerce: [{ debut: '08:00', fin: '22:00' }],
  entrepot: [{ debut: '06:00', fin: '18:00' }],
  // Les livraisons ouvrent la caisse en plein air : très légère, elle monte
  // vite et haut (près de 11 °C) alors que l'ouverture est planifiée. C'est
  // bien un apport de chaleur subi, au même titre qu'une collecte.
  camion: [{ debut: '05:00', fin: '14:00', apport: true }]
});

/** Document attendu par chaque métier. */
export const DOCUMENTS = Object.freeze({
  lait: 'Rapport laiterie / ONSSA',
  resto: 'Registre HACCP des températures',
  pharma: 'Relevé 2–8 °C pour l\'inspection',
  commerce: 'Registre ONSSA de la chaîne du froid',
  entrepot: 'Certificat de température export',
  camion: 'Bon de livraison avec courbe'
});

/**
 * Empreinte du rapport : condensé de la chaîne des relevés. Le vrai SHA-256
 * signé est produit par le MVP Python ; ici on garde un condensé déterministe
 * de 64 caractères hexadécimaux, conforme au schéma.
 */
const empreinteRapport = (readings) => {
  let h = 0x811c9dc5;
  const s = `${readings.length}|${readings[0]?.ts}|${readings.at(-1)?.ts}|${readings.at(-1)?.prev}`;
  const blocs = [];
  for (let b = 0; b < 8; b++) {
    for (let i = 0; i < s.length; i++) {
      h = Math.imul(h ^ s.charCodeAt(i) ^ (b + 1), 16777619) >>> 0;
    }
    blocs.push(h.toString(16).padStart(8, '0'));
  }
  return blocs.join('');
};

/** Heures théoriques des arrêts de la tournée, alignées sur le profil camion. */
const HEURES_TOURNEE = Object.freeze(['05:10', '06:40', '08:05', '09:50']);

/**
 * Tournée du camion, construite depuis les ouvertures de porte RÉELLES du
 * dernier jour relevé. Le jour est déduit des relevés eux-mêmes : la période
 * s'arrête la veille de `fin`, pas le jour de `fin`.
 */
const construitTournee = (d, eqId, readings, pasMin) => {
  const dernierJour = readings.at(-1).ts.slice(0, 10);
  const duJour = readings.filter((r) => r.ts.slice(0, 10) === dernierJour);

  const arrets = d.tournee.map((a, i) => {
    const h = HEURES_TOURNEE[i];
    // Le relevé le plus proche de l'heure d'arrêt, au pas d'échantillonnage près.
    const cible = duJour.find((r) => r.ts.slice(11, 16) >= h) || null;
    // Minutes porte ouverte dans l'heure qui suit l'arrivée.
    const fenetre = duJour.filter((r) => r.ts.slice(11, 16) >= h
      && r.ts.slice(11, 16) <= decale(h, 60));
    const minutes = fenetre.filter((r) => r.porte).length * pasMin;
    return Object.freeze({
      nom: a.nom, ville: a.ville,
      arriveeLe: cible ? cible.ts : null,
      porteOuverteMin: minutes > 0 ? minutes : null,
      etat: i < d.tournee.length - 1 ? 'fait' : 'en_route'
    });
  });

  return Object.freeze({
    id: 'trp-camion-1', equipmentId: eqId,
    depart: arrets[0].arriveeLe, arrivee: null, arrets
  });
};

const decale = (hhmm, min) => {
  const [h, m] = hhmm.split(':').map(Number);
  const t = h * 60 + m + min;
  return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

/**
 * Vitrine témoin du commerce : même type, rideau de nuit correctement baissé.
 * Sans elle, « la vitrine n° 2 consomme plus que la n° 1 » n'aurait rien à
 * quoi se comparer.
 */
const ajouteVitrineTemoin = (out, d, siteId, profil, debut, nbJours, pasMin, rc, numBoitier) => {
  const eqId = 'eqp-commerce-2';
  const deviceId = `ATL-${String(numBoitier).padStart(4, '0')}`;
  out.equipments.push(Object.freeze({
    id: eqId, siteId, type: 'vitrine', nom: 'Vitrine réfrigérée n° 1',
    volumeL: profil.equipement.volumeL,
    plage: Object.freeze({ ...profil.plage }),
    puissanceW: profil.equipement.puissanceW,
    installeLe: debut.toISOString(), cohorte: cohorteDe('vitrine', profil.equipement.volumeL)
  }));

  // Rideau baissé la nuit : moins d'apport, donc moins de marche.
  const temoin = { ...profil, ambiant: profil.ambiant - 4 };
  const { readings, parJour } = genereReleves({
    deviceId, equipmentId: eqId, profil: temoin, debut, nbJours, pasMin,
    rng: rc.derive('vitrine-temoin')
  });
  out.readings.push(...readings);
  out.devices.push(Object.freeze({
    id: deviceId, equipmentId: eqId, firmware: 'v1.3',
    batteriePct: 100, secteur: true, gsmBarres: 4, vuLe: readings.at(-1).ts
  }));
  for (const j of parJour.values()) {
    out.energy.push(Object.freeze({
      equipmentId: eqId, jour: j.jour,
      kwh: kwh(j.minutesMarche, profil.equipement.puissanceW),
      minutesMarche: j.minutesMarche, ouvertures: j.ouvertures,
      demarrages: j.demarrages, minutesPorteOuverte: j.minutesPorteOuverte
    }));
  }
};

/**
 * Cohortes de comparaison : pour chaque type d'équipement, la consommation
 * journalière de TAILLE_COHORTE équipements semblables du pilote. C'est la
 * base de la médiane qui sert à chiffrer l'excès d'énergie.
 */
export const construitCohortes = (out, r) => {
  const parType = new Map();
  for (const eq of out.equipments) {
    const jours = out.energy.filter((e) => e.equipmentId === eq.id);
    if (jours.length === 0) continue;
    const moyenne = jours.reduce((s, e) => s + e.kwh, 0) / jours.length;
    const liste = parType.get(eq.cohorte) || [];
    // Les autres membres de la cohorte gravitent autour de cette moyenne.
    const rc = r.derive(`cohorte:${eq.cohorte}`);
    const membres = Array.from({ length: TAILLE_COHORTE }, (_, i) =>
      arrondi(moyenne * (0.82 + rc.next() * 0.26), 2));
    parType.set(eq.cohorte, [...liste, ...membres]);
  }
  return Object.freeze(Object.fromEntries(
    [...parType].map(([k, v]) => [k, Object.freeze(v.slice(0, TAILLE_COHORTE))])
  ));
};
