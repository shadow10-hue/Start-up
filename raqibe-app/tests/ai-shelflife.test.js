// Raqibe · tests de l'estimation de durée de vie.
//
// Le but n'est pas de vérifier qu'un chiffre précis sort du modèle — ce serait
// figer une estimation. Le but est de vérifier que le modèle est bien celui du
// MVP, qu'il réagit dans le bon sens, et qu'il ne se présente jamais comme
// autre chose qu'une estimation.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  dureeDeVie,
  comparaisonIdeale,
  muParHeure,
  RATKOWSKY,
  PRODUITS,
  AVERTISSEMENT
} from '../src/ai/shelfLife.js';

/**
 * Fabrique une série plate à température constante.
 * @param {number} tC
 * @param {number} heures
 * @param {number} pasMin
 */
const serie = (tC, heures, pasMin = 5) => {
  const n = Math.round((heures * 60) / pasMin);
  const depart = Date.parse('2026-11-01T00:00:00.000Z');
  return Array.from({ length: n }, (_, i) => ({
    equipmentId: 'eqp-test',
    ts: new Date(depart + i * pasMin * 60_000).toISOString(),
    t1: tC,
    t2: null,
    porte: false,
    compresseur: true,
    courantA: 3,
    batteriePct: 100,
    rssi: -70
  }));
};

describe('paramètres du modèle', () => {
  test('les coefficients sont ceux de MVP/bared/rules.py', () => {
    // Arrange : les valeurs lues dans le fichier Python au moment de l'écriture.
    const attendu = { b: 0.045, tminC: 2.0, budgetLog10: 0.6 };

    // Act & Assert : si quelqu'un change l'un des deux côtés sans l'autre,
    // l'app et le MVP raconteraient deux histoires sur le même lait.
    assert.deepEqual({ ...RATKOWSKY }, attendu);
  });

  test('le fichier Python du MVP porte toujours les mêmes valeurs', () => {
    // Arrange
    let python;
    try {
      python = readFileSync(new URL('../../MVP/bared/rules.py', import.meta.url), 'utf8');
    } catch {
      // Le MVP n'est pas toujours présent (copie partielle du dépôt).
      return;
    }

    // Act & Assert
    assert.match(python, /0\.045/, 'coefficient b absent du MVP');
    assert.match(python, /2\.0/, 'Tmin absent du MVP');
  });
});

describe('muParHeure', () => {
  test('la croissance est nulle à la température minimale', () => {
    assert.equal(muParHeure(RATKOWSKY.tminC), 0);
  });

  test('la croissance est nulle sous la température minimale', () => {
    assert.equal(muParHeure(-2), 0);
  });

  test('la croissance suit bien racine(mu) = b × (T - Tmin)', () => {
    // Arrange
    const t = 8;

    // Act
    const mu = muParHeure(t);

    // Assert
    assert.equal(
      Math.round(Math.sqrt(mu) * 1e6),
      Math.round(RATKOWSKY.b * (t - RATKOWSKY.tminC) * 1e6)
    );
  });

  test('plus il fait chaud, plus ça pousse vite', () => {
    assert.ok(muParHeure(10) > muParHeure(6));
    assert.ok(muParHeure(6) > muParHeure(4));
  });
});

describe('dureeDeVie', () => {
  test('rend null quand aucune mesure n\'est exploitable', () => {
    // Arrange
    const sansTemp = serie(4, 2).map((r) => ({ ...r, t1: null }));

    // Act & Assert
    assert.equal(dureeDeVie({ readings: sansTemp }), null);
    assert.equal(dureeDeVie({ readings: [] }), null);
  });

  test('refuse un produit inconnu plutôt que d\'estimer au hasard', () => {
    assert.throws(
      () => dureeDeVie({ readings: serie(4, 2), produit: 'poisson' }),
      /Produit inconnu/
    );
  });

  test('porte toujours le drapeau estimation et l\'avertissement', () => {
    // Act
    const r = dureeDeVie({ readings: serie(4, 12) });

    // Assert
    assert.equal(r.estimation, true);
    assert.equal(r.avertissement, AVERTISSEMENT);
    assert.match(r.avertissement, /ne mesure pas/);
    assert.match(r.avertissement, /ne remplace ni une analyse/);
  });

  test('ne consomme rien du budget à la température minimale', () => {
    // Arrange : à 2 °C, le modèle de Ratkowsky donne une croissance nulle.
    const froid = serie(RATKOWSKY.tminC, 24);

    // Act
    const r = dureeDeVie({ readings: froid });

    // Assert
    assert.equal(r.croissanceLog10, 0);
    assert.equal(r.consommePct, 0);
    assert.equal(r.verdict, 'ok');
  });

  test('épuise le budget du lait en environ 8 h à 8 °C', () => {
    // Arrange : mu(8 °C) = 0,0729 log10/h, budget 0,6 → ~8,2 h.
    const chaud = serie(8, 24);

    // Act
    const r = dureeDeVie({ readings: chaud });

    // Assert : au bout de 24 h le budget est largement dépassé.
    assert.equal(r.verdict, 'depasse');
    assert.ok(r.consommePct > 100, `consommé ${r.consommePct} %`);
    assert.equal(r.restantH, 0);
  });

  test('ne cumule que la fenêtre du lot, pas tout l\'historique', () => {
    // Arrange : un mois de relevés, alors qu'un tank se vide chaque jour.
    const mois = serie(4, 24 * 30);

    // Act
    const r = dureeDeVie({ readings: mois, produit: 'lait' });

    // Assert : 24 h retenues, pas 720 — sinon on annonçait 1 202 %.
    assert.equal(r.fenetreH, 24);
    assert.equal(r.heuresObservees, 24);
    assert.ok(r.consommePct < 100, `consommé ${r.consommePct} %`);
  });

  test('la fenêtre peut être forcée par l\'appelant', () => {
    // Act
    const r = dureeDeVie({ readings: serie(4, 24 * 10), fenetreH: 48 });

    // Assert
    assert.equal(r.fenetreH, 48);
    assert.equal(r.heuresObservees, 48);
  });

  test('les fruits à l\'export ont une fenêtre et un budget plus larges', () => {
    // Arrange & Act
    const lait = dureeDeVie({ readings: serie(5, 24 * 5), produit: 'lait' });
    const fruits = dureeDeVie({ readings: serie(5, 24 * 5), produit: 'fruits' });

    // Assert
    assert.equal(fruits.budgetLog10, PRODUITS.fruits.budgetLog10);
    assert.ok(fruits.budgetLog10 > lait.budgetLog10);
    assert.ok(fruits.fenetreH > lait.fenetreH);
  });

  test('le verdict passe par ok, attention puis dépassé', () => {
    // Arrange : trois conduites du froid de plus en plus mauvaises, même durée.
    const verdicts = [3, 5.2, 9].map(
      (t) => dureeDeVie({ readings: serie(t, 24) }).verdict
    );

    // Assert
    assert.deepEqual(verdicts, ['ok', 'attention', 'depasse']);
  });

  test('borne les heures restantes à la fenêtre du lot', () => {
    // Arrange : presque au minimum, la croissance est si lente que le calcul
    // brut annoncerait plusieurs semaines.
    const presqueFroid = serie(2.2, 24);

    // Act
    const r = dureeDeVie({ readings: presqueFroid });

    // Assert
    assert.ok(r.restantH <= r.fenetreH, `restant ${r.restantH} h`);
    assert.equal(r.restantPlafonne, true);
  });

  test('ne plafonne pas quand le budget part réellement vite', () => {
    // Act
    const r = dureeDeVie({ readings: serie(7, 6) });

    // Assert
    assert.equal(r.restantPlafonne, false);
    assert.ok(r.restantH > 0 && r.restantH < r.fenetreH);
  });

  test('la température moyenne rendue est bien celle de la fenêtre', () => {
    // Act
    const r = dureeDeVie({ readings: serie(4.5, 24) });

    // Assert
    assert.equal(r.tMoyenneC, 4.5);
  });

  test('le résultat est gelé : une vue ne peut pas le retoucher', () => {
    // Act
    const r = dureeDeVie({ readings: serie(4, 12) });

    // Assert
    assert.ok(Object.isFrozen(r));
    assert.throws(() => { r.consommePct = 0; }, TypeError);
  });

  test('nomme sa méthode plutôt que de laisser croire à un modèle appris', () => {
    // Act
    const r = dureeDeVie({ readings: serie(4, 12) });

    // Assert
    assert.match(r.methode, /Ratkowsky/);
    assert.doesNotMatch(r.methode, /apprentissage|réseau de neurones|entraîné/i);
  });
});

describe('comparaisonIdeale', () => {
  test('rend null sans mesure exploitable', () => {
    assert.equal(comparaisonIdeale({ readings: [], cibleC: 3 }), null);
  });

  test('compare sur la même durée des deux côtés', () => {
    // Arrange
    const s = serie(6, 24 * 4);

    // Act
    const c = comparaisonIdeale({ readings: s, cibleC: 3, produit: 'lait' });

    // Assert
    assert.equal(c.heuresObservees, PRODUITS.lait.fenetreH);
  });

  test('marque défavorable une enceinte plus chaude que la consigne', () => {
    // Act
    const c = comparaisonIdeale({ readings: serie(6, 24), cibleC: 3 });

    // Assert
    assert.equal(c.sens, 'defavorable');
    assert.ok(c.ecartPct > 0);
    assert.ok(c.reelLog10 > c.idealLog10);
  });

  test('marque favorable une enceinte plus froide que la consigne', () => {
    // Act
    const c = comparaisonIdeale({ readings: serie(2.5, 24), cibleC: 4 });

    // Assert
    assert.equal(c.sens, 'favorable');
    assert.ok(c.ecartPct < 0);
  });

  test('ne divise pas par zéro quand la consigne est sous Tmin', () => {
    // Act
    const c = comparaisonIdeale({ readings: serie(5, 24), cibleC: 1 });

    // Assert
    assert.equal(c.ecartPct, null);
    assert.equal(c.sens, 'indetermine');
  });

  test('porte aussi le drapeau estimation', () => {
    const c = comparaisonIdeale({ readings: serie(5, 24), cibleC: 3 });
    assert.equal(c.estimation, true);
    assert.ok(Object.isFrozen(c));
  });
});

describe('sur les vraies séries du jeu de données', () => {
  const base = new URL('../data/fixtures/', import.meta.url);
  const lis = (f) => JSON.parse(readFileSync(new URL(f, base), 'utf8'));

  test('le tank à lait reste sous les 100 % du budget sur 24 h', async () => {
    // Arrange
    const { depack } = await import('../src/data/pack.js');
    const readings = depack(lis('readings/eqp-lait-1.json'));

    // Act
    const r = dureeDeVie({ readings, produit: 'lait', pasMin: 5 });

    // Assert : le tank chauffe à chaque collecte, donc il consomme du budget,
    // mais il ne doit pas le dépasser sur une seule journée.
    assert.ok(r.consommePct > 0, 'le lait ne consomme rien, le modèle est muet');
    assert.ok(r.consommePct < 100, `consommé ${r.consommePct} %`);
    assert.equal(r.heuresObservees, 24);
  });

  test('l\'entrepôt d\'export tient sa fenêtre de 72 h', async () => {
    // Arrange
    const { depack } = await import('../src/data/pack.js');
    const readings = depack(lis('readings/eqp-entrepot-1.json'));

    // Act
    const r = dureeDeVie({ readings, produit: 'fruits', pasMin: 5 });

    // Assert
    assert.equal(r.heuresObservees, 72);
    assert.notEqual(r.verdict, 'depasse');
  });
});
