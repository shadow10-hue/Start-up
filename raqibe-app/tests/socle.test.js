// Étape 1 · le socle : configuration, horloge injectable, générateur à graine.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { dataMode, DATA_MODES, PRICING, MATURITE_IA, SEED } from '../src/config.js';
import { systemClock, fixedClock, minutes, heures, jours } from '../src/clock.js';
import { rng, arrondi } from '../src/rng.js';

describe('config · mode de source de données', () => {
  test('vaut mock par défaut, sans URL ni surcharge', () => {
    // Arrange / Act
    const mode = dataMode({ search: '', override: null });
    // Assert
    assert.equal(mode, 'mock');
  });

  test('lit ?data=api dans l\'URL', () => {
    assert.equal(dataMode({ search: '?data=api', override: null }), 'api');
  });

  test('lit la surcharge globale RAQIBE_DATA', () => {
    assert.equal(dataMode({ search: '', override: 'api' }), 'api');
  });

  test('l\'URL l\'emporte sur la surcharge globale', () => {
    assert.equal(dataMode({ search: '?data=mock', override: 'api' }), 'mock');
  });

  test('refuse un mode inconnu avec un message explicite', () => {
    assert.throws(
      () => dataMode({ search: '?data=postgres', override: null }),
      /RAQIBE_DATA invalide/
    );
  });

  test('n\'accepte que deux modes', () => {
    assert.deepEqual([...DATA_MODES], ['mock', 'api']);
  });
});

describe('config · les prix restent des hypothèses', () => {
  test('le drapeau hypothese est vrai, pour que les vues le disent', () => {
    assert.equal(PRICING.hypothese, true);
  });

  test('les trois offres du pilote sont 99, 149 et 199 DH', () => {
    assert.deepEqual(PRICING.offres.map((o) => o.parMois), [99, 149, 199]);
  });

  test('pose 300 DH et engagement 24 mois', () => {
    assert.equal(PRICING.poseUnique, 300);
    assert.equal(PRICING.engagementMois, 24);
  });

  test('la configuration est gelée : personne ne la modifie à l\'exécution', () => {
    assert.throws(() => { PRICING.kwhDh = 99; }, TypeError);
  });
});

describe('config · maturité annoncée honnêtement', () => {
  test('aucun modèle entraîné n\'est revendiqué', () => {
    assert.equal(MATURITE_IA.modeleEntraine, false);
  });

  test('la graine est fixe, donc les fixtures sont reproductibles', () => {
    assert.equal(typeof SEED, 'string');
    assert.ok(SEED.length > 0);
  });
});

describe('clock · horloge injectable', () => {
  test('l\'horloge figée rend toujours le même instant', () => {
    // Arrange
    const c = fixedClock('2026-12-01T21:00:00Z');
    // Act
    const a = c.now(), b = c.now();
    // Assert
    assert.equal(a, b);
    assert.equal(c.date().toISOString(), '2026-12-01T21:00:00.000Z');
  });

  test('avance déplace le temps de la durée demandée', () => {
    const c = fixedClock('2026-12-01T21:00:00Z');
    const depart = c.now();
    c.avance(minutes(25));
    assert.equal(c.now() - depart, 1_500_000);
  });

  test('cale repositionne sur un instant précis', () => {
    const c = fixedClock('2026-12-01T21:00:00Z');
    c.cale('2026-12-02T03:00:00Z');
    assert.equal(c.date().toISOString(), '2026-12-02T03:00:00.000Z');
  });

  test('refuse un instant invalide', () => {
    assert.throws(() => fixedClock('pas une date'), /Instant invalide/);
  });

  test('refuse une avance qui n\'est pas un nombre', () => {
    const c = fixedClock(0);
    assert.throws(() => c.avance('10 min'), /millisecondes/);
  });

  test('l\'horloge système avance réellement', () => {
    const c = systemClock();
    assert.ok(Math.abs(c.now() - Date.now()) < 1000);
  });

  test('les conversions de durée sont justes', () => {
    assert.equal(minutes(1), 60_000);
    assert.equal(heures(1), 3_600_000);
    assert.equal(jours(1), 86_400_000);
    assert.equal(jours(30), 2_592_000_000);
  });
});

describe('rng · générateur déterministe', () => {
  test('CRITÈRE 1 · deux générateurs de même graine donnent la même suite', () => {
    // Arrange
    const a = rng('raqibe-test'), b = rng('raqibe-test');
    // Act
    const suiteA = Array.from({ length: 500 }, () => a.next());
    const suiteB = Array.from({ length: 500 }, () => b.next());
    // Assert
    assert.deepEqual(suiteA, suiteB);
  });

  test('deux graines différentes donnent des suites différentes', () => {
    const a = rng('graine-a'), b = rng('graine-b');
    const suiteA = Array.from({ length: 50 }, () => a.next());
    const suiteB = Array.from({ length: 50 }, () => b.next());
    assert.notDeepEqual(suiteA, suiteB);
  });

  test('les tirages restent dans [0, 1[', () => {
    const r = rng('bornes');
    for (let i = 0; i < 10_000; i++) {
      const v = r.next();
      assert.ok(v >= 0 && v < 1, `tirage hors bornes : ${v}`);
    }
  });

  test('entier respecte ses bornes incluses', () => {
    const r = rng('entiers');
    const vus = new Set();
    for (let i = 0; i < 5000; i++) {
      const v = r.entier(2, 8);
      assert.ok(Number.isInteger(v) && v >= 2 && v <= 8, `hors bornes : ${v}`);
      vus.add(v);
    }
    assert.equal(vus.size, 7, 'les 7 valeurs doivent toutes sortir');
  });

  test('entre respecte ses bornes', () => {
    const r = rng('flottants');
    for (let i = 0; i < 1000; i++) {
      const v = r.entre(-0.1, 0.1);
      assert.ok(v >= -0.1 && v < 0.1);
    }
  });

  test('choix ne rend que des éléments de la liste', () => {
    const r = rng('choix');
    const liste = ['lait', 'resto', 'pharma'];
    for (let i = 0; i < 300; i++) assert.ok(liste.includes(r.choix(liste)));
  });

  test('choix refuse une liste vide', () => {
    assert.throws(() => rng('x').choix([]), /liste non vide/);
  });

  test('chance suit à peu près la probabilité demandée', () => {
    const r = rng('chance');
    let n = 0;
    for (let i = 0; i < 20_000; i++) if (r.chance(0.25)) n++;
    assert.ok(Math.abs(n / 20_000 - 0.25) < 0.02, `proportion obtenue : ${n / 20_000}`);
  });

  test('normale est centrée et d\'écart-type proche de 1', () => {
    const r = rng('normale');
    const n = 20_000;
    const vals = Array.from({ length: n }, () => r.normale());
    const moy = vals.reduce((s, v) => s + v, 0) / n;
    const ec = Math.sqrt(vals.reduce((s, v) => s + (v - moy) ** 2, 0) / n);
    assert.ok(Math.abs(moy) < 0.05, `moyenne : ${moy}`);
    assert.ok(Math.abs(ec - 1) < 0.05, `écart-type : ${ec}`);
  });

  test('derive donne un sous-générateur reproductible et distinct', () => {
    // Arrange
    const parentA = rng('socle'), parentB = rng('socle');
    // Act
    const filsA = parentA.derive('lait').next();
    const filsB = parentB.derive('lait').next();
    const autre = rng('socle').derive('resto').next();
    // Assert
    assert.equal(filsA, filsB, 'même graine, même dérivation, même résultat');
    assert.notEqual(filsA, autre, 'deux dérivations différentes divergent');
  });

  test('derive n\'altère pas la suite du parent', () => {
    const p = rng('independance');
    const avant = p.next();
    const temoin = rng('independance');
    temoin.derive('bruit').next();
    assert.equal(avant, temoin.next());
  });

  test('refuse une graine vide', () => {
    assert.throws(() => rng(''), /chaîne non vide/);
    assert.throws(() => rng(42), /chaîne non vide/);
  });

  test('le générateur est gelé', () => {
    assert.throws(() => { rng('gel').next = null; }, TypeError);
  });
});

describe('rng · arrondi stable', () => {
  test('arrondit au nombre de décimales demandé', () => {
    assert.equal(arrondi(3.456789, 2), 3.46);
    assert.equal(arrondi(3.456789, 1), 3.5);
    assert.equal(arrondi(8.649, 1), 8.6);
  });

  test('deux décimales par défaut', () => {
    assert.equal(arrondi(1.23456), 1.23);
  });

  test('neutralise la dérive des flottants', () => {
    assert.equal(arrondi(0.1 + 0.2, 2), 0.3);
  });
});
