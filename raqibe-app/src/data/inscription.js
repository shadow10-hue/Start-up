// Raqibe · creation d'un client a l'inscription.
//
// Quand quelqu'un termine l'inscription, on ne pose pas un profil decoratif
// dans localStorage : on fabrique un vrai Client, son Site, ses Equipment,
// ses Device, ses User et sa EscalationPolicy, avec trente jours de relevés
// « depuis la pose ». Les memes ecrans, les memes calculs et les memes
// tests fonctionnent ensuite sans savoir que ce client vient d'un
// formulaire plutot que des fixtures.
//
// Tout passe par le simulateur : aucun chiffre n'est fabrique ici.

import { genereReleves } from './simulator/generate.js';
import { PROFILS } from './simulator/profiles.js';
import { cohorteDe } from '../../data/seed.js';
import { construitCohortes } from './simulator/build.js';
import { kwh } from './simulator/fridge.js';
import { DOCUMENTS } from './simulator/build.js';
import { construitIncidents, conformite, reactionMediane } from './simulator/incidents.js';
import { rng } from '../rng.js';
import { ESCALADE_DEFAUT } from './types.js';

/** Duree d'historique fabriquee a l'inscription, en jours. */
export const JOURS_HISTORIQUE = 30;

/** Pas de releve, en minutes. */
export const PAS_MIN = 5;

/**
 * Numero factice, au format impose par le brief.
 * On ne stocke jamais un vrai numero dans un prototype.
 * @param {number} n
 */
export const telFactice = (n) => `+212 6 00 00 00 ${String(n % 100).padStart(2, '0')}`;

/**
 * Identifiant stable tire du nom, pour que deux inscriptions successives
 * du meme etablissement ne creent pas deux clients.
 * @param {string} prefixe
 * @param {string} graine
 */
const identifiant = (prefixe, graine) => {
  let h = 2166136261;
  for (let i = 0; i < graine.length; i += 1) {
    h ^= graine.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${prefixe}-${(h >>> 0).toString(36)}`;
};

/**
 * @typedef {Object} Formulaire
 * @property {string} metier     - lait, resto, pharma, commerce, entrepot, camion
 * @property {string} company
 * @property {string} site
 * @property {string} city
 * @property {string} first
 * @property {string} last
 * @property {Array<{type: string, n: number, vol: string|number}>} equip
 * @property {Array<{name: string, tel: string, lang: string, who: string}>} contacts
 * @property {string} plan
 * @property {string} [boxId]
 */

/**
 * Fabrique un client complet et son historique.
 *
 * @param {Formulaire} f
 * @param {Object} [o]
 * @param {number} [o.maintenant] - instant de reference, pour les tests
 * @param {number} [o.nbJours]
 * @returns {{client: object, sites: object[], equipments: object[], devices: object[],
 *   users: object[], policies: object[], readings: object[], incidents: object[],
 *   energy: object[], reports: object[]}}
 */
export const creeClientComplet = (f, o = {}) => {
  const metier = f.metier;
  const profil = PROFILS[metier];
  if (!profil) {
    throw new Error(`Métier inconnu : « ${metier} ». Connus : ${Object.keys(PROFILS).join(', ')}.`);
  }

  // Le nom de l'etablissement et celui du site forment l'identifiant. Sans
  // eux, deux inscriptions differentes produiraient le meme client : on
  // refuse tout de suite plutot que d'ecraser des donnees en silence.
  for (const champ of ['company', 'site']) {
    if (typeof f[champ] !== 'string' || f[champ].trim() === '') {
      throw new Error(`Champ « ${champ} » manquant ou vide dans le formulaire d'inscription.`);
    }
  }

  const nbJours = o.nbJours ?? JOURS_HISTORIQUE;
  const fin = o.maintenant ?? Date.now();
  const clientId = identifiant('cli', `${f.company.trim()}|${f.site.trim()}|${metier}`);
  const r = rng(clientId);

  const client = Object.freeze({
    id: clientId,
    nom: f.company.trim(),
    metier,
    ville: f.city || '',
    // Le schema impose 15 chiffres : un ICE vide est invalide. On en pose
    // un fictif, comme pour les clients de demonstration.
    ice: /^[0-9]{15}$/.test(f.ice || '') ? f.ice : iceFactice(clientId),
    offre: f.plan || 'alerte',
    depuis: new Date(fin - nbJours * 86400000).toISOString()
  });

  const siteId = identifiant('sit', clientId);
  const site = Object.freeze({
    id: siteId,
    clientId,
    nom: f.site,
    ville: f.city || '',
    horaires: horairesDe(f, metier)
  });

  // Un equipement par ligne du formulaire, en respectant les quantites.
  const lignes = (f.equip ?? []).filter((e) => e && e.type);
  const demandes = lignes.length > 0 ? lignes : [{ type: profil.equipement.nom, n: 1, vol: profil.equipement.volumeL }];

  const equipments = [];
  const devices = [];
  let nBoitier = 1;
  for (const [iLigne, ligne] of demandes.entries()) {
    const combien = Math.max(1, Number(ligne.n) || 1);
    for (let k = 0; k < combien; k += 1) {
      const eqId = `${identifiant('eqp', `${siteId}|${iLigne}|${k}`)}`;
      const volumeL = Number(ligne.vol) || profil.equipement.volumeL;
      equipments.push(Object.freeze({
        id: eqId,
        siteId,
        type: profil.equipement.type,
        nom: combien > 1 ? `${ligne.type} n° ${k + 1}` : ligne.type,
        volumeL,
        plage: { ...profil.plage },
        puissanceW: profil.equipement.puissanceW,
        installeLe: client.depuis,
        // On rattache le nouvel equipement a la cohorte deja existante de son
        // type et de sa taille, et non a une cohorte « inscription » qui ne
        // contiendrait que lui : la comparaison d'energie a besoin d'au moins
        // trois voisins pour avoir un sens (voir src/ai/energy.js).
        cohorte: cohorteDe(profil.equipement.type, volumeL)
      }));
      devices.push(Object.freeze({
        id: `ATL-${String(900 + nBoitier).padStart(4, '0')}`,
        equipmentId: eqId,
        firmware: 'v1.3',
        batteriePct: 100,
        secteur: true,
        gsmBarres: r.entier(3, 5),
        vuLe: new Date(fin).toISOString()
      }));
      nBoitier += 1;
    }
  }

  // L'equipe : la personne qui s'inscrit, puis ses contacts.
  const users = [Object.freeze({
    id: identifiant('usr', `${clientId}|0`),
    clientId,
    prenom: f.first || 'Gérant',
    role: 'gerant',
    tel: telFactice(1),
    langue: f.lang || 'fr'
  })];
  (f.contacts ?? []).filter((c) => c && c.name).forEach((c, i) => {
    users.push(Object.freeze({
      id: identifiant('usr', `${clientId}|${i + 1}`),
      clientId,
      prenom: c.name,
      // Le role vient de la chaine du metier, pas d'une saisie libre.
      role: ESCALADE_DEFAUT.chaine[Math.min(i + 1, ESCALADE_DEFAUT.chaine.length - 1)],
      tel: telFactice(i + 2),
      langue: c.lang || 'fr'
    }));
  });

  const policy = Object.freeze({
    id: identifiant('esc', clientId),
    clientId,
    chaine: [...ESCALADE_DEFAUT.chaine],
    relanceMin: ESCALADE_DEFAUT.relanceMin,
    suiviMin: ESCALADE_DEFAUT.suiviMin,
    porteOuverteMin: ESCALADE_DEFAUT.porteOuverteMin
  });

  // L'historique : le meme simulateur que pour les clients de demonstration.
  const readings = [];
  const incidents = [];
  const energy = [];
  const debut = new Date(fin - nbJours * 86400000);
  for (const [i, eq] of equipments.entries()) {
    const rEq = rng(`${clientId}|${eq.id}`);
    const genere = genereReleves({
      deviceId: devices[i].id,
      equipmentId: eq.id,
      profil,
      debut,
      nbJours,
      pasMin: PAS_MIN,
      rng: rEq.derive('releves')
    });
    readings.push(...genere.readings);

    incidents.push(...construitIncidents({
      readings: genere.readings,
      plage: eq.plage,
      pasMin: PAS_MIN,
      equipmentId: eq.id,
      prefixe: `inc-${metier}`,
      rng: rEq.derive('incidents'),
      equipe: users
    }));

    // L'energie vient du temps de marche mesure par le simulateur.
    for (const j of genere.parJour.values()) {
      energy.push(Object.freeze({
        equipmentId: eq.id,
        jour: j.jour,
        kwh: kwh(j.minutesMarche, eq.puissanceW),
        minutesMarche: j.minutesMarche,
        ouvertures: j.ouvertures,
        demarrages: j.demarrages,
        minutesPorteOuverte: j.minutesPorteOuverte
      }));
    }
  }

  const taux = conformite(readings, equipments[0].plage, PAS_MIN);
  const report = Object.freeze({
    id: identifiant('rap', siteId),
    siteId,
    du: client.depuis,
    au: new Date(fin).toISOString(),
    conformitePct: taux.brut,
    conformiteHorsEvenementsPct: taux.horsEvenements,
    incidents: incidents.length,
    reactionMedianeMin: reactionMediane(incidents) ?? 0,
    empreinte: empreinte(`${siteId}|${readings.length}`),
    document: DOCUMENTS[metier]
  });

  // Cohortes de comparaison pour la tranche de capacite du nouveau client.
  // Les fixtures de demonstration ne couvrent que les tranches des clients
  // deja presents ; sans cela, src/ai/energy.js renverrait null faute de
  // voisins, et l'ecran n'afficherait aucune comparaison.
  const cohortes = construitCohortes({ equipments, energy }, r.derive('cohortes'));

  return Object.freeze({
    client,
    sites: [site],
    equipments,
    devices,
    users,
    policies: [policy],
    readings,
    incidents,
    energy,
    reports: [report],
    cohortes
  });
};

/** ICE fictif a 15 chiffres, derive de l'identifiant du client. */
const iceFactice = (clientId) => {
  let h = 2166136261;
  for (let i = 0; i < clientId.length; i += 1) {
    h ^= clientId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ('001234' + String(h >>> 0).padStart(9, '0')).slice(0, 15);
};

/** Horaires du site, depuis le formulaire ou le profil du metier. */
const horairesDe = (f, metier) => {
  const brut = (f.hours || '').trim();
  const creneaux = brut
    .split(',')
    .map((p) => p.trim().match(/(\d{1,2}[:h]\d{2})\s*[–-]\s*(\d{1,2}[:h]\d{2})/))
    .filter(Boolean)
    .map((m) => ({ debut: m[1].replace('h', ':'), fin: m[2].replace('h', ':') }));

  return {
    libelle: f.hl || 'Heures d\'ouverture',
    creneaux: creneaux.length > 0 ? creneaux : [{ debut: '08:00', fin: '20:00' }]
  };
};

/** Empreinte courte et deterministe, pour le rapport. */
const empreinte = (s) => {
  let h1 = 0x811c9dc5;
  let out = '';
  for (let bloc = 0; bloc < 8; bloc += 1) {
    for (let i = 0; i < s.length; i += 1) {
      h1 ^= s.charCodeAt(i) + bloc;
      h1 = Math.imul(h1, 16777619);
    }
    out += (h1 >>> 0).toString(16).padStart(8, '0');
  }
  return out.slice(0, 64);
};
