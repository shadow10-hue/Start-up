// Raqibe · l'inscription cree un vrai client, pas un profil decoratif.
//
// Ce qui est verifie ici : un client cree a l'inscription est indiscernable
// d'un client de demonstration. Il passe les memes schemas, il est lu par les
// memes methodes de DataService, et les calculs de src/ai/ lui repondent.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { creeClientComplet, JOURS_HISTORIQUE, PAS_MIN, telFactice } from '../src/data/inscription.js';
import { PROFILS } from '../src/data/simulator/profiles.js';
import { valide } from '../src/data/validate.js';
import { creeDataService } from '../src/data/DataService.js';
import { creeMockAdapter } from '../src/data/adapters/MockAdapter.js';
import { fixedClock } from '../src/clock.js';

const ICI = dirname(fileURLToPath(import.meta.url));
const RACINE = join(ICI, '..');
const MAINTENANT = Date.parse('2026-12-13T09:00:00Z');

const FORMULAIRE = Object.freeze({
  metier: 'lait',
  company: 'Crèmerie Essaouira',
  site: 'Dépôt centre',
  city: 'Essaouira',
  phone: '+212 6 00 00 00 11',
  equip: [{ type: 'Tank à lait', n: 2, vol: 800 }]
});

const cree = (f = FORMULAIRE) => creeClientComplet(f, { maintenant: MAINTENANT });

/** Un service en mode mock, adossé aux vraies fixtures et à une horloge figée. */
const creeService = async () => {
  const a = creeMockAdapter({
    base: 'data/fixtures',
    lire: (c) => readFile(join(RACINE, c), 'utf8')
  });
  await a.init();
  const svc = creeDataService({ adapter: a, clock: fixedClock('2026-12-13T09:00:00Z') });
  return { svc, arrete: () => a.arrete() };
};

const schemas = () => {
  const dir = join(RACINE, 'data', 'schema');
  const out = {};
  for (const nom of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    out[nom.replace(/\.json$/, '')] = JSON.parse(readFileSync(join(dir, nom), 'utf8'));
  }
  return out;
};

test('cree un client, un site, des equipements et des boitiers', () => {
  // Arrange / Act
  const jeu = cree();

  // Assert
  assert.equal(jeu.sites.length, 1);
  assert.equal(jeu.equipments.length, 2, 'deux tanks demandes, deux equipements');
  assert.equal(jeu.devices.length, 2, 'un boitier par equipement');
  assert.equal(jeu.policies.length, 1);
  assert.ok(jeu.users.length >= 1);
  assert.equal(jeu.reports.length, 1);
});

test('respecte les quantites de chaque ligne du formulaire', () => {
  // Arrange
  const f = { ...FORMULAIRE, equip: [{ type: 'Tank A', n: 1, vol: 500 }, { type: 'Tank B', n: 3, vol: 500 }] };

  // Act
  const jeu = cree(f);

  // Assert
  assert.equal(jeu.equipments.length, 4);
});

test('les equipements portent le site et le site porte le client', () => {
  const jeu = cree();
  assert.equal(jeu.sites[0].clientId, jeu.client.id);
  for (const eq of jeu.equipments) assert.equal(eq.siteId, jeu.sites[0].id);
  for (const d of jeu.devices) {
    assert.ok(jeu.equipments.some((e) => e.id === d.equipmentId), 'boitier rattache a un equipement');
  }
});

test('produit trente jours de releves au pas annonce', () => {
  // Arrange
  const jeu = cree();
  const attendu = (JOURS_HISTORIQUE * 24 * 60) / PAS_MIN;

  // Act
  const parEquipement = jeu.equipments.map((e) => jeu.readings.filter((r) => r.equipmentId === e.id).length);

  // Assert
  for (const n of parEquipement) assert.equal(n, attendu);
});

test('les releves commencent a la pose et finissent a maintenant', () => {
  const jeu = cree();
  const ts = jeu.readings.map((r) => Date.parse(r.ts));
  const debut = Math.min(...ts);
  const fin = Math.max(...ts);
  assert.ok(fin <= MAINTENANT, 'aucun releve dans le futur');
  const joursCouverts = (fin - debut) / 86400000;
  assert.ok(joursCouverts > JOURS_HISTORIQUE - 1.1, `couvre ${joursCouverts} jours`);
});

test('deux inscriptions identiques donnent exactement le meme jeu', () => {
  // Arrange / Act
  const a = cree();
  const b = cree();

  // Assert
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('deux etablissements differents ont des identifiants differents', () => {
  const a = cree();
  const b = cree({ ...FORMULAIRE, company: 'Crèmerie Safi' });
  assert.notEqual(a.client.id, b.client.id);
  assert.notEqual(a.sites[0].id, b.sites[0].id);
});

test('le meme etablissement garde le meme identifiant', () => {
  const a = cree();
  const b = cree({ ...FORMULAIRE, city: 'Autre ville', phone: '+212 6 00 00 00 99' });
  assert.equal(a.client.id, b.client.id, 'identifiant derive du nom, pas des details');
});

test('un metier inconnu est refuse avec un message clair', () => {
  assert.throws(() => cree({ ...FORMULAIRE, metier: 'poissonnerie' }), /Métier inconnu/);
});

test('un formulaire sans nom d etablissement est refuse', () => {
  // Arrange : sans nom, deux inscriptions differentes auraient le meme id.
  assert.throws(() => cree({ ...FORMULAIRE, company: '' }), /company/);
  assert.throws(() => cree({ ...FORMULAIRE, company: '   ' }), /company/);
  assert.throws(() => cree({ ...FORMULAIRE, site: undefined }), /site/);
});

test('les espaces autour du nom ne creent pas un second client', () => {
  const a = cree();
  const b = cree({ ...FORMULAIRE, company: `  ${FORMULAIRE.company}  ` });
  assert.equal(a.client.id, b.client.id);
});

test('aucune donnee personnelle reelle : telephones factices', () => {
  // Arrange
  const jeu = cree();

  // Assert
  for (const u of jeu.users) {
    assert.match(u.tel, /^\+212 6 00 00 00 \d{2}$/, `tel factice attendu, recu ${u.tel}`);
  }
});

test('telFactice respecte le format convenu', () => {
  for (let i = 0; i < 40; i += 1) {
    assert.match(telFactice(i), /^\+212 6 00 00 00 \d{2}$/);
  }
});

test('ICE fictif a quinze chiffres', () => {
  const jeu = cree();
  assert.match(jeu.client.ice, /^\d{15}$/);
});

test('les six metiers produisent un jeu complet et valide', () => {
  // Arrange
  const S = schemas();
  const paires = [
    ['client', 'clients'], ['site', 'sites'], ['equipment', 'equipments'],
    ['device', 'devices'], ['user', 'users'], ['escalation-policy', 'policies'],
    ['incident', 'incidents'], ['energy-day', 'energy'], ['report', 'reports']
  ];

  // Act / Assert
  for (const metier of Object.keys(PROFILS)) {
    const jeu = cree({ ...FORMULAIRE, metier, company: `Client ${metier}` });
    for (const [schema, champ] of paires) {
      if (!S[schema]) continue;
      for (const objet of [].concat(jeu[champ] ?? [])) {
        const erreurs = valide(S[schema], objet);
        assert.deepEqual(erreurs, [], `${metier}/${schema}: ${JSON.stringify(erreurs)}`);
      }
    }
  }
});

test('les releves valident le schema', () => {
  const S = schemas();
  if (!S.reading) return;
  const jeu = cree();
  // Un echantillon suffit : les releves sortent tous du meme generateur.
  for (const r of jeu.readings.slice(0, 200)) {
    assert.deepEqual(valide(S.reading, r), []);
  }
});

test('le nouvel equipement rejoint une cohorte d au moins trois voisins', () => {
  // Arrange : src/ai/energy.js refuse de comparer en dessous de trois.
  const jeu = cree();

  // Assert
  for (const eq of jeu.equipments) {
    const voisins = jeu.cohortes[eq.cohorte];
    assert.ok(Array.isArray(voisins), `cohorte ${eq.cohorte} absente`);
    assert.ok(voisins.length >= 3, `cohorte ${eq.cohorte} trop petite`);
  }
});

test('DataService lit le client inscrit comme les autres', async () => {
  // Arrange
  const { svc: ds, arrete } = await creeService();

  // Act
  const { clientId, siteId, equipmentIds } = await ds.creeClient(FORMULAIRE);

  // Assert
  const sites = await ds.sites(clientId);
  const site = sites.find((x) => x.id === siteId);
  assert.ok(site, 'site relu');
  assert.equal(site.clientId, clientId);
  const eqs = await ds.equipments(siteId);
  assert.equal(eqs.length, equipmentIds.length);
  const releves = await ds.readings(equipmentIds[0], {});
  assert.ok(releves.length > 0, 'releves relus');
  const energie = await ds.energie(equipmentIds[0]);
  assert.equal(energie.length, JOURS_HISTORIQUE);
  arrete();
});

test('deux inscriptions du meme etablissement ne creent pas de doublon', async () => {
  // Arrange
  const { svc: ds, arrete } = await creeService();

  // Act
  const a = await ds.creeClient(FORMULAIRE);
  const b = await ds.creeClient(FORMULAIRE);

  // Assert
  assert.equal(a.clientId, b.clientId);
  const eqs = await ds.equipments(b.siteId);
  assert.equal(eqs.length, 2, 'pas de quatre equipements apres deux inscriptions');
  arrete();
});

test('l inscription ne detruit pas les clients de demonstration', async () => {
  // Arrange
  const { svc: ds, arrete } = await creeService();
  const avant = await ds.sites();

  // Act
  await ds.creeClient(FORMULAIRE);
  const apres = await ds.sites();

  // Assert
  for (const s of avant) {
    assert.ok(apres.some((x) => x.id === s.id), `site de demo ${s.id} disparu`);
  }
  arrete();
});
