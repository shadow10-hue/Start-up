// Étape 5 · DataService, MockAdapter et scénarios injectables.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { creeDataService } from '../src/data/DataService.js';
import { creeMockAdapter } from '../src/data/adapters/MockAdapter.js';
import { SCENARIOS, LIBELLES, appliqueScenario } from '../src/data/adapters/scenarios.js';
import { fixedClock, minutes } from '../src/clock.js';
import { SEUILS } from '../src/data/types.js';
import * as E from '../src/escalade.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');
const lire = (c) => readFile(join(RACINE, c), 'utf8');

let A, DS;
before(async () => {
  A = creeMockAdapter({ base: 'data/fixtures', lire });
  await A.init();
  DS = creeDataService({ adapter: A, clock: fixedClock('2026-12-13T00:00:00Z') });
});
after(() => { if (A) A.arrete(); });

describe('DataService · contrat', () => {
  test('expose le mode de données courant', () => {
    assert.ok(['mock', 'api'].includes(DS.mode()));
  });

  test('l\'horloge du service est celle qu\'on lui a donnée', () => {
    assert.equal(DS.maintenant(), Date.parse('2026-12-13T00:00:00Z'));
  });

  test('le service est gelé : une vue ne peut pas le détourner', () => {
    assert.throws(() => { DS.readings = null; }, TypeError);
  });

  test('une méthode absente de l\'adaptateur lève un message clair', async () => {
    const pauvre = creeDataService({ adapter: { init: async () => {} } });
    await assert.rejects(() => pauvre.client('cli-x'), /ne sait pas faire/);
  });

  test('refuse de fonctionner sans adaptateur pour le mode demandé', async () => {
    const sans = creeDataService({});
    await assert.rejects(() => sans.client('cli-x'), /Aucun adaptateur/);
  });

  test('l\'adaptateur n\'est initialisé qu\'une seule fois', async () => {
    let n = 0;
    const svc = creeDataService({
      chargeMock: async () => ({ init: async () => { n++; }, client: async () => ({ id: 'x' }) })
    });
    await svc.client('x'); await svc.client('x'); await svc.client('x');
    assert.equal(n, 1);
  });
});

describe('MockAdapter · lecture des fixtures', () => {
  test('rend un client par son identifiant', async () => {
    const c = await DS.client('cli-lait-demo');
    assert.equal(c.metier, 'lait');
    assert.equal(c.ville, 'Souk Sebt');
  });

  test('rend null pour un client inconnu plutôt que de lever', async () => {
    assert.equal(await DS.client('cli-inexistant'), null);
  });

  test('rend les sites d\'un client, et eux seuls', async () => {
    const sites = await DS.sites('cli-lait-demo');
    assert.ok(sites.length >= 1);
    for (const s of sites) assert.equal(s.clientId, 'cli-lait-demo');
  });

  test('rend les équipements d\'un site', async () => {
    const eqs = await DS.equipments('sit-lait-1');
    assert.equal(eqs.length, 1);
    assert.equal(eqs[0].id, 'eqp-lait-1');
    assert.deepEqual(eqs[0].plage, { min: 2, max: 4 });
  });

  test('rend le boîtier posé sur un équipement', async () => {
    const d = await DS.device('eqp-lait-1');
    assert.match(d.id, /^ATL-\d{4}$/);
    assert.equal(d.equipmentId, 'eqp-lait-1');
  });

  test('rend l\'équipe du client', async () => {
    const eq = await DS.equipe('cli-lait-demo');
    assert.deepEqual(eq.map((u) => u.role), ['gerant', 'gardien', 'frigoriste', 'laiterie']);
  });

  test('rend la politique d\'escalade du client', async () => {
    const p = await DS.politique('cli-lait-demo');
    assert.deepEqual(p.chaine, [...E.CHAIN]);
    assert.equal(p.relanceMin, E.RELANCE_MIN);
    assert.equal(p.porteOuverteMin, 5);
  });

  test('rend les 8 640 relevés d\'une série', async () => {
    const r = await DS.readings('eqp-lait-1');
    assert.equal(r.length, 8640);
  });

  test('ne charge une série qu\'une fois, puis la sert depuis la mémoire', async () => {
    let n = 0;
    const compte = creeMockAdapter({
      base: 'data/fixtures',
      lire: async (c) => { if (c.includes('readings/')) n++; return lire(c); }
    });
    await compte.init();
    await compte.readings('eqp-pharma-1');
    await compte.readings('eqp-pharma-1');
    await compte.readings('eqp-pharma-1');
    compte.arrete();
    assert.equal(n, 1);
  });

  test('filtre les relevés par intervalle', async () => {
    const tout = await DS.readings('eqp-lait-1');
    const from = Date.parse(tout[100].ts), to = Date.parse(tout[200].ts);
    const tranche = await DS.readings('eqp-lait-1', { from, to });
    assert.equal(tranche.length, 101);
    assert.equal(tranche[0].ts, tout[100].ts);
    assert.equal(tranche.at(-1).ts, tout[200].ts);
  });

  test('sous-échantillonne avec step', async () => {
    const r = await DS.readings('eqp-lait-1', { step: 12 });
    assert.equal(r.length, Math.ceil(8640 / 12));
  });

  test('limite aux N derniers avec limit', async () => {
    const r = await DS.readings('eqp-lait-1', { limit: 24 });
    assert.equal(r.length, 24);
    const tout = await DS.readings('eqp-lait-1');
    assert.equal(r.at(-1).ts, tout.at(-1).ts);
  });

  test('refuse un instant invalide', async () => {
    await assert.rejects(() => DS.readings('eqp-lait-1', { from: 'avant-hier' }), /Instant invalide/);
  });

  test('rend le dernier relevé de la série', async () => {
    const d = await DS.dernierReleve('eqp-lait-1');
    const tout = await DS.readings('eqp-lait-1');
    assert.equal(d.ts, tout.at(-1).ts);
  });

  test('rend l\'énergie journalière, 30 jours', async () => {
    const e = await DS.energie('eqp-lait-1');
    assert.equal(e.length, 30);
    for (const j of e) assert.ok(j.kwh > 0, `${j.jour} : kWh nul`);
  });

  test('rend la cohorte de comparaison', async () => {
    const c = await DS.cohorte('tanks-2000L');
    assert.equal(c.length, 12);
  });

  test('rend une cohorte vide plutôt que de lever pour un nom inconnu', async () => {
    assert.deepEqual(await DS.cohorte('cohorte-fantome'), []);
  });

  test('rend la tournée du camion, et rien pour les autres', async () => {
    assert.ok(await DS.tournee('eqp-camion-1'));
    assert.equal(await DS.tournee('eqp-lait-1'), null);
  });

  test('rend le rapport du site, avec les DEUX taux de conformité', async () => {
    const r = await DS.rapport('sit-lait-1');
    assert.equal(typeof r.conformitePct, 'number');
    assert.equal(typeof r.conformiteHorsEvenementsPct, 'number');
    assert.ok(r.conformiteHorsEvenementsPct >= r.conformitePct);
  });
});

describe('MockAdapter · incidents', () => {
  test('filtre par site', async () => {
    const inc = await DS.incidents({ siteId: 'sit-lait-1' });
    assert.ok(inc.length > 0);
    for (const i of inc) assert.equal(i.equipmentId, 'eqp-lait-1');
  });

  test('filtre par équipement', async () => {
    const inc = await DS.incidents({ equipmentId: 'eqp-resto-1' });
    for (const i of inc) assert.equal(i.equipmentId, 'eqp-resto-1');
  });

  test('rend les plus récents en premier', async () => {
    const inc = await DS.incidents({ siteId: 'sit-lait-1' });
    for (let i = 1; i < inc.length; i++) {
      assert.ok(Date.parse(inc[i - 1].debut) >= Date.parse(inc[i].debut));
    }
  });

  test('filtre par date de début', async () => {
    const tous = await DS.incidents({ equipmentId: 'eqp-lait-1' });
    const pivot = tous[Math.floor(tous.length / 2)].debut;
    const recents = await DS.incidents({ equipmentId: 'eqp-lait-1', from: pivot });
    assert.ok(recents.length < tous.length);
    for (const i of recents) assert.ok(Date.parse(i.debut) >= Date.parse(pivot));
  });

  test('la prise en charge horodate avec l\'horloge du service', async () => {
    // Arrange
    const horloge = fixedClock('2026-12-13T08:30:00Z');
    const local = creeMockAdapter({ base: 'data/fixtures', lire, clock: horloge });
    await local.init();
    const svc = creeDataService({ adapter: local, clock: horloge });
    const avant = (await svc.incidents({ equipmentId: 'eqp-lait-1' }))[0];
    // Act
    const apres = await svc.prendEnCharge(avant.id, 'usr-lait-2');
    local.arrete();
    // Assert
    assert.equal(apres.etat, 'pris_en_charge');
    assert.equal(apres.priseEnChargePar, 'usr-lait-2');
    assert.equal(apres.priseEnChargeLe, '2026-12-13T08:30:00.000Z');
  });

  test('la prise en charge ne mute pas l\'incident d\'origine', async () => {
    const local = creeMockAdapter({ base: 'data/fixtures', lire });
    await local.init();
    const avant = (await local.incidents({ equipmentId: 'eqp-resto-1' }))[0];
    const copie = JSON.stringify(avant);
    await local.prendEnCharge(avant.id, 'usr-resto-1');
    local.arrete();
    assert.equal(JSON.stringify(avant), copie, 'l\'objet d\'origine a été modifié');
  });

  test('refuse un incident inconnu', async () => {
    await assert.rejects(() => DS.prendEnCharge('inc-fantome', 'usr-lait-1'), /Incident inconnu/);
  });
});

describe('MockAdapter · flux de relevés', () => {
  test('subscribe rend une fonction de désabonnement', async () => {
    const stop = await DS.subscribe('sit-pharma-1', () => {});
    assert.equal(typeof stop, 'function');
    stop();
  });

  test('refuse un abonné qui n\'est pas une fonction', async () => {
    await assert.rejects(() => DS.subscribe('sit-lait-1', 'pas une fonction'), /attend une fonction/);
  });

  test('émet un relevé à chaque intervalle', async () => {
    // Arrange : 20 ms par minute simulée, pour ne pas ralentir les tests.
    const rapide = creeMockAdapter({ base: 'data/fixtures', lire, secondesParMinute: 0.02 });
    await rapide.init();
    await rapide.readings('eqp-pharma-1');
    const recus = [];
    // Act
    const stop = rapide.subscribe('sit-pharma-1', (r) => recus.push(r));
    await new Promise((r) => setTimeout(r, 120));
    stop();
    rapide.arrete();
    // Assert
    assert.ok(recus.length >= 2, `seulement ${recus.length} relevés reçus`);
    for (const r of recus) assert.equal(r.equipmentId, 'eqp-pharma-1');
  });

  test('le désabonnement arrête vraiment les envois', async () => {
    const rapide = creeMockAdapter({ base: 'data/fixtures', lire, secondesParMinute: 0.02 });
    await rapide.init();
    await rapide.readings('eqp-pharma-1');
    let n = 0;
    const stop = rapide.subscribe('sit-pharma-1', () => { n++; });
    await new Promise((r) => setTimeout(r, 80));
    stop();
    const apresArret = n;
    await new Promise((r) => setTimeout(r, 80));
    rapide.arrete();
    assert.equal(n, apresArret, 'des relevés sont arrivés après le désabonnement');
  });

  test('plusieurs abonnés reçoivent le même flux', async () => {
    const rapide = creeMockAdapter({ base: 'data/fixtures', lire, secondesParMinute: 0.02 });
    await rapide.init();
    await rapide.readings('eqp-pharma-1');
    let a = 0, b = 0;
    const s1 = rapide.subscribe('sit-pharma-1', () => { a++; });
    const s2 = rapide.subscribe('sit-pharma-1', () => { b++; });
    await new Promise((r) => setTimeout(r, 100));
    s1(); s2(); rapide.arrete();
    assert.ok(a > 0 && b > 0);
    assert.equal(a, b);
  });
});

describe('scénarios · remplacent les valeurs de démonstration en dur', () => {
  test('les six scénarios du brief existent, et eux seuls', () => {
    assert.deepEqual([...SCENARIOS].sort(), ['cool', 'door', 'mute', 'power', 'probe', 'temp']);
  });

  test('chaque scénario a un libellé lisible', () => {
    for (const s of SCENARIOS) assert.ok(LIBELLES[s], `libellé manquant pour ${s}`);
  });

  test('refuse un scénario inconnu, avec la liste des scénarios connus', async () => {
    await assert.rejects(() => DS.injecte('explosion', 'eqp-lait-1'), /Scénario inconnu/);
  });

  test('« température haute » fait monter la courbe hors plage', async () => {
    await DS.injecte('temp', 'eqp-lait-1');
    const r = await DS.dernierReleve('eqp-lait-1');
    await DS.injecte(null);
    assert.ok(r.t1 > 4, `${r.t1} °C devrait dépasser la plage`);
    assert.ok(r.t1 < 15, `${r.t1} °C est invraisemblable`);
  });

  test('« refroidit mal » monte alors que le compresseur tourne', async () => {
    await DS.injecte('cool', 'eqp-lait-1');
    const liste = await DS.readings('eqp-lait-1');
    await DS.injecte(null);
    const fin = liste.slice(-6);
    assert.ok(fin.at(-1).t1 > 8, `${fin.at(-1).t1} °C`);
    assert.ok(fin.some((r) => r.amps > 0), 'le compresseur devrait tourner');
  });

  test('« coupure » coupe le secteur et arrête le compresseur', async () => {
    await DS.injecte('power', 'eqp-lait-1');
    const liste = await DS.readings('eqp-lait-1');
    await DS.injecte(null);
    const fin = liste.slice(-6);
    for (const r of fin) {
      assert.equal(r.secteur, false);
      assert.equal(r.amps, 0);
    }
    assert.ok(fin.at(-1).batteriePct < 100, 'la batterie devrait se vider');
  });

  test('« boîtier muet » ne rend plus aucune mesure', async () => {
    await DS.injecte('mute', 'eqp-lait-1');
    const r = await DS.dernierReleve('eqp-lait-1');
    await DS.injecte(null);
    assert.equal(r.t1, null);
    assert.equal(r.amps, null);
  });

  test('« sondes en désaccord » dépasse le seuil d\'écart du MVP', async () => {
    await DS.injecte('probe', 'eqp-lait-1');
    const r = await DS.dernierReleve('eqp-lait-1');
    await DS.injecte(null);
    const ecart = Math.abs(r.t2 - r.t1);
    assert.ok(ecart > SEUILS.ecartSondesC, `écart de ${ecart} °C, seuil ${SEUILS.ecartSondesC}`);
  });

  test('« porte ouverte » lève le drapeau porte et fait monter la température', async () => {
    await DS.injecte('door', 'eqp-lait-1');
    const liste = await DS.readings('eqp-lait-1');
    await DS.injecte(null);
    const ajout = liste.slice(-12);
    assert.ok(ajout.some((r) => r.porte === true), 'aucun relevé porte ouverte');
    assert.ok(Math.max(...ajout.map((r) => r.t1)) > 6, 'la température devrait monter');
  });

  test('retirer le scénario rend la série réelle', async () => {
    const avant = await DS.dernierReleve('eqp-lait-1');
    await DS.injecte('temp', 'eqp-lait-1');
    const pendant = await DS.dernierReleve('eqp-lait-1');
    await DS.injecte(null);
    const apres = await DS.dernierReleve('eqp-lait-1');
    assert.notEqual(pendant.t1, avant.t1);
    assert.equal(apres.t1, avant.t1);
    assert.equal(apres.ts, avant.ts);
  });

  test('un scénario ne touche jamais le passé de la série', async () => {
    const avant = await DS.readings('eqp-lait-1');
    const debutAvant = JSON.stringify(avant.slice(0, 50));
    await DS.injecte('power', 'eqp-lait-1');
    const pendant = await DS.readings('eqp-lait-1');
    await DS.injecte(null);
    assert.equal(JSON.stringify(pendant.slice(0, 50)), debutAvant);
    assert.ok(pendant.length > avant.length, 'le scénario doit prolonger la série');
  });

  test('un scénario ne touche qu\'un seul équipement', async () => {
    const autre = await DS.dernierReleve('eqp-resto-1');
    await DS.injecte('power', 'eqp-lait-1');
    const toujours = await DS.dernierReleve('eqp-resto-1');
    await DS.injecte(null);
    assert.equal(toujours.t1, autre.t1);
    assert.equal(toujours.secteur, true);
  });

  test('appliqueScenario ne modifie pas la série qu\'on lui donne', () => {
    const serie = [{
      deviceId: 'ATL-0141', equipmentId: 'eqp-lait-1', seq: 0,
      ts: '2026-12-12T23:55:00.000Z', t1: 3.4, t2: 3.4, amps: 4.2,
      secteur: true, porte: false, batteriePct: 100, prev: null, sig: null
    }];
    const copie = JSON.stringify(serie);
    appliqueScenario(serie, 'temp', { plage: { min: 2, max: 4 } });
    assert.equal(JSON.stringify(serie), copie);
  });

  test('les relevés ajoutés restent chaînés et numérotés', async () => {
    await DS.injecte('temp', 'eqp-lait-1');
    const liste = await DS.readings('eqp-lait-1');
    await DS.injecte(null);
    const ajout = liste.slice(-12);
    for (let i = 1; i < ajout.length; i++) {
      assert.equal(ajout[i].seq, ajout[i - 1].seq + 1, 'séquence rompue');
      assert.ok(Date.parse(ajout[i].ts) > Date.parse(ajout[i - 1].ts), 'horodatage non croissant');
    }
  });
});

describe('escalade · se branche sur les données sans être modifiée', () => {
  test('la chaîne et les délais du service sont ceux du moteur d\'escalade', async () => {
    const p = await DS.politique('cli-lait-demo');
    assert.deepEqual(p.chaine, [...E.CHAIN]);
    assert.equal(p.relanceMin, E.RELANCE_MIN);
    assert.equal(p.suiviMin, E.SUIVI_MIN);
  });

  test('un incident ouvert par un scénario alimente le moteur tel quel', async () => {
    // Arrange : le moteur d'escalade travaille en minutes depuis le début.
    await DS.injecte('temp', 'eqp-lait-1');
    const r = await DS.dernierReleve('eqp-lait-1');
    await DS.injecte(null);

    // Act : on ouvre un incident dans le moteur, sans le modifier.
    let S = E.startInc(E.fresh(), 'temp', 0);
    // Assert
    assert.equal(E.isOpen(S), true);
    assert.equal(E.pendingFor(S, 'gerant'), true, 'le gérant doit être appelé en premier');
    assert.ok(r.t1 > 4, 'le scénario a bien produit un écart');

    // Sans réponse, l'escalade passe au gardien au bout de RELANCE_MIN.
    S = E.plus10(S);
    assert.equal(E.pendingFor(S, 'gardien'), true);
  });

  test('la règle « porte ouverte plus de 5 min » vit dans la politique, pas dans une vue', async () => {
    const p = await DS.politique('cli-resto-demo');
    assert.equal(p.porteOuverteMin, 5);
    await DS.injecte('door', 'eqp-lait-1');
    const liste = await DS.readings('eqp-lait-1');
    await DS.injecte(null);
    const ouvertes = liste.slice(-12).filter((r) => r.porte).length * 5;
    assert.ok(ouvertes > p.porteOuverteMin, `${ouvertes} min devrait dépasser ${p.porteOuverteMin} min`);
  });
});
