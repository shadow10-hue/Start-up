// Raqibe · tests du modèle de vue.
//
// C'est ici que le critère d'acceptation n° 7 se vérifie vraiment : les
// chiffres de l'onglet IA du client « lait » doivent sortir du calcul sur ses
// vraies séries, pas d'une constante recopiée.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { creeDataService } from '../src/data/DataService.js';
import { creeMockAdapter } from '../src/data/adapters/MockAdapter.js';
import { fixedClock } from '../src/clock.js';
import { contexteSite, etatEquipement, insights, rapportMois, offres } from '../src/views/viewModel.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');
const lire = (c) => readFile(join(RACINE, c), 'utf8');

let A, DS;
before(async () => {
  A = creeMockAdapter({ base: 'data/fixtures', lire });
  await A.init();
  // Horloge calée sur la fin du jeu de données, sinon « il y a N minutes »
  // compterait les jours écoulés depuis la génération.
  DS = creeDataService({ adapter: A, clock: fixedClock('2026-12-13T00:00:00Z') });
});
after(() => { if (A) A.arrete(); });

describe('contexteSite', () => {
  test('charge le client, son site et ses équipements', async () => {
    // Act
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Assert
    assert.equal(c.client.id, 'cli-lait-demo');
    assert.ok(c.site.id.startsWith('sit-lait'));
    assert.ok(c.equipements.length > 0);
    assert.equal(c.equipement, c.equipements[0]);
  });

  test('ne mélange jamais deux clients', async () => {
    // Arrange & Act
    const lait = await contexteSite(DS, 'cli-lait-demo');
    const pharma = await contexteSite(DS, 'cli-pharma-demo');

    // Assert : chaque équipement appartient bien au site de son client.
    for (const eq of lait.equipements) assert.equal(eq.siteId, lait.site.id);
    for (const eq of pharma.equipements) assert.equal(eq.siteId, pharma.site.id);
    assert.notEqual(lait.site.id, pharma.site.id);
  });

  test('rend null pour un client inconnu plutôt qu\'un site par défaut', async () => {
    assert.equal(await contexteSite(DS, 'cli-inexistant'), null);
  });
});

describe('etatEquipement', () => {
  test('lit la température du dernier relevé, sans valeur de repli', async () => {
    // Arrange
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const e = await etatEquipement(DS, c.equipement);

    // Assert
    assert.equal(typeof e.temperatureC, 'number');
    assert.equal(e.muet, false);
    assert.deepEqual(e.plage, c.equipement.plage);
  });

  test('la plage vient de l\'équipement, pas d\'une constante', async () => {
    // Arrange : la pharmacie travaille en 2 à 8 °C, le restaurant en 0 à 4.
    const pharma = await contexteSite(DS, 'cli-pharma-demo');
    const resto = await contexteSite(DS, 'cli-resto-demo');

    // Act
    const ep = await etatEquipement(DS, pharma.equipement);
    const er = await etatEquipement(DS, resto.equipement);

    // Assert
    assert.notDeepEqual(ep.plage, er.plage);
    assert.equal(ep.plage.max, pharma.equipement.plage.max);
  });

  test('signale un dépassement en comparant à la plage de l\'équipement', async () => {
    // Arrange
    const c = await contexteSite(DS, 'cli-lait-demo');
    const e = await etatEquipement(DS, c.equipement);

    // Assert : la cohérence du drapeau, pas une valeur attendue.
    const attendu = e.temperatureC !== null
      && (e.temperatureC > e.plage.max || e.temperatureC < e.plage.min);
    assert.equal(e.horsPlage, attendu);
  });

  test('rend la série pour la courbe, sans les trous', async () => {
    // Arrange
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const e = await etatEquipement(DS, c.equipement);

    // Assert
    assert.ok(e.courbe.length > 0);
    assert.ok(e.courbe.every((v) => typeof v === 'number'));
  });

  test('compte les minutes depuis le relevé avec l\'horloge du service', async () => {
    // Arrange : l'horloge est figée, donc le résultat est déterministe.
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const e = await etatEquipement(DS, c.equipement);

    // Assert
    assert.equal(typeof e.minutesDepuisReleve, 'number');
    assert.ok(e.minutesDepuisReleve >= 0);
  });

  test('mesure l\'écart entre les deux sondes quand il y en a deux', async () => {
    // Arrange
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const e = await etatEquipement(DS, c.equipement);

    // Assert : soit un nombre, soit null si l'équipement n'a qu'une sonde.
    assert.ok(e.sondeDesaccord === null || typeof e.sondeDesaccord === 'number');
  });
});

describe('insights · calculés, jamais recopiés', () => {
  test('rend les cinq calculs de src/ai/ pour le lait', async () => {
    // Arrange
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const i = await insights(DS, c.equipement, { metier: 'lait', site: c.site });

    // Assert
    assert.ok(i.prevision, 'prévision absente');
    assert.ok(i.sante, 'santé absente');
    assert.ok(i.faussesAlertes, 'fausses alertes absentes');
    assert.ok(i.energie, 'bilan énergie absent');
    assert.ok(i.dureeDeVie, 'estimation de durée de vie absente');
  });

  test('n\'estime pas la durée de vie d\'un métier sans produit suivi', async () => {
    // Arrange : une pharmacie stocke des médicaments, pas du lait cru.
    const c = await contexteSite(DS, 'cli-pharma-demo');

    // Act
    const i = await insights(DS, c.equipement, { metier: 'pharma', site: c.site });

    // Assert : mieux vaut rien afficher qu'une estimation hors sujet.
    assert.equal(i.dureeDeVie, null);
  });

  test('affiche la maturité réelle de l\'IA, sans modèle entraîné', async () => {
    // Arrange
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const i = await insights(DS, c.equipement, { metier: 'lait', site: c.site });

    // Assert : le brief interdit de prétendre à un modèle appris.
    assert.equal(i.maturite.modeleEntraine, false);
    assert.equal(i.maturite.trl, '4-5');
  });

  test('CRITÈRE 7 · la santé du compresseur du lait est entre 55 et 70', async () => {
    // Arrange : graine figée, vraies séries du centre de collecte usé.
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const i = await insights(DS, c.equipement, { metier: 'lait', site: c.site });

    // Assert
    assert.ok(
      i.sante.score >= 55 && i.sante.score <= 70,
      `santé ${i.sante.score}, attendu entre 55 et 70`
    );
  });

  test('CRITÈRE 7 · au moins 2 fausses alertes évitées', async () => {
    // Arrange
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const i = await insights(DS, c.equipement, { metier: 'lait', site: c.site });

    // Assert
    assert.ok(i.faussesAlertes.evitees >= 2, `${i.faussesAlertes.evitees} évitées`);
  });

  test('CRITÈRE 7 · l\'excès d\'énergie est strictement positif', async () => {
    // Arrange
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const i = await insights(DS, c.equipement, { metier: 'lait', site: c.site });

    // Assert
    assert.ok(i.energie.excesDhMois > 0, `${i.energie.excesDhMois} DH`);
  });

  test('les chiffres diffèrent d\'un métier à l\'autre : ils sont calculés', async () => {
    // Arrange : si les valeurs étaient en dur, elles seraient identiques.
    const lait = await contexteSite(DS, 'cli-lait-demo');
    const pharma = await contexteSite(DS, 'cli-pharma-demo');

    // Act
    const iLait = await insights(DS, lait.equipement, { metier: 'lait', site: lait.site });
    const iPharma = await insights(DS, pharma.equipement, { metier: 'pharma', site: pharma.site });

    // Assert
    assert.notEqual(iLait.sante.score, iPharma.sante.score);
  });

  test('le prix du kWh vient de la configuration, marqué comme hypothèse', async () => {
    // Arrange
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const i = await insights(DS, c.equipement, { metier: 'lait', site: c.site });

    // Assert
    assert.equal(i.energie.hypothese, true);
    assert.equal(typeof i.energie.prixKwhDh, 'number');
  });

  test('la prévision porte sa confiance, mesurée sur l\'historique', async () => {
    // Arrange
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const i = await insights(DS, c.equipement, { metier: 'lait', site: c.site });

    // Assert : la confiance et l'erreur qui la justifie.
    assert.ok(i.prevision.confiancePct > 0 && i.prevision.confiancePct <= 100,
      `confiance ${i.prevision.confiancePct} %`);
    assert.equal(typeof i.prevision.confianceErreurC, 'number');
    assert.ok(i.prevision.confianceRejeux > 0, 'la confiance doit venir de rejeux réels');
  });

  test('propose des gestes quand il y a un excès à corriger', async () => {
    // Arrange
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const i = await insights(DS, c.equipement, { metier: 'lait', site: c.site });

    // Assert
    assert.ok(Array.isArray(i.gestes));
  });
});

describe('rapportMois', () => {
  test('rend les deux taux de conformité, jamais un seul', async () => {
    // Arrange : décision produit — le brut en principal, le taux hors
    // évènements reconnus affiché à côté.
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const r = await rapportMois(DS, c.site.id);

    // Assert
    assert.equal(typeof r.conformitePrincipalePct, 'number');
    assert.equal(typeof r.conformiteSecondairePct, 'number');
  });

  test('le taux hors évènements est au moins égal au taux brut', async () => {
    // Arrange
    const c = await contexteSite(DS, 'cli-lait-demo');

    // Act
    const r = await rapportMois(DS, c.site.id);

    // Assert : écarter des évènements reconnus ne peut pas dégrader le taux.
    assert.ok(r.conformiteSecondairePct >= r.conformitePrincipalePct);
  });

  test('rend null pour un site inconnu', async () => {
    assert.equal(await rapportMois(DS, 'sit-inexistant'), null);
  });
});

describe('offres', () => {
  test('les prix sont marqués comme des hypothèses', () => {
    // Act
    const o = offres();

    // Assert : le brief l'exige, un prix annoncé ferme serait un engagement.
    assert.equal(o.hypothese, true);
  });

  test('les montants viennent de la configuration, pas du gabarit', () => {
    // Act
    const o = offres();

    // Assert
    assert.equal(o.plans.length, 3);
    assert.ok(o.plans.every((p) => typeof p.parMois === 'number'));
    assert.equal(typeof o.poseUnique, 'number');
    assert.equal(typeof o.engagementMois, 'number');
  });
});
