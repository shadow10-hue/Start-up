// Étape 7 · santé du compresseur, sur des séries construites à la main.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { sante, FACTEURS, REFERENCE_JOURS, OBSERVATION_JOURS } from '../src/ai/health.js';
import { depack } from '../src/data/pack.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLAGE = { min: 2, max: 4 };

/**
 * Agrégats journaliers sur n jours.
 * @param {number} n
 * @param {number|((i: number) => number)} demarrages
 */
const energie = (n, demarrages) => Array.from({ length: n }, (_, i) => ({
  equipmentId: 'eqp-t',
  jour: new Date(Date.UTC(2026, 10, 13 + i)).toISOString().slice(0, 10),
  kwh: 5, minutesMarche: 400, ouvertures: 10,
  demarrages: typeof demarrages === 'function' ? demarrages(i) : demarrages
}));

/**
 * Relevés qui contiennent, chaque jour, 4 descentes du haut de plage vers la
 * consigne. `facteurDescente` allonge ces descentes, `courant` règle la
 * pointe de démarrage.
 */
const releves = (jours, facteurDescente = 1, courant = 4.2) => {
  const out = [];
  let seq = 0;
  for (const j of jours) {
    for (let k = 0; k < 4; k++) {
      const base = Date.parse(`${j.jour}T0${k + 1}:00:00.000Z`);
      const pas = Math.round(4 * facteurDescente);
      out.push({ ts: new Date(base).toISOString(), t1: 9, amps: 0, seq: seq++ });
      for (let m = 1; m <= pas; m++) {
        out.push({
          ts: new Date(base + m * 5 * 60_000).toISOString(),
          t1: 9 - (6 * m / pas),
          amps: m === 1 ? courant * 2.6 : courant,
          seq: seq++
        });
      }
    }
  }
  return out;
};

/** Note une machine décrite par ses seuls agrégats et relevés. */
const note = (en, rd) => sante({ energie: en, readings: rd, plage: PLAGE });

describe('santé · CRITÈRE 3 · seuils imposés par le brief', () => {
  test('une série stable donne un score d\'au moins 85', () => {
    // Arrange
    const en = energie(21, 24);
    // Act
    const s = note(en, releves(en));
    // Assert
    assert.ok(s.score >= 85, `score obtenu : ${s.score}`);
    assert.equal(s.verdict, 'bon');
  });

  test('des démarrages en hausse de 30 % font tomber le score sous 60', () => {
    // Arrange : 14 jours de référence à 24 démarrages, 7 jours à 31.
    const en = energie(21, (i) => (i >= 14 ? 31 : 24));
    // Act
    const s = note(en, releves(en));
    // Assert
    assert.ok(s.score < 60, `score obtenu : ${s.score}`);
    assert.ok(s.facteurs[0].derivePct >= 25, `dérive : ${s.facteurs[0].derivePct} %`);
    assert.equal(s.facteurs[0].penalisant, true);
  });

  test('une hausse modérée des démarrages pénalise moins', () => {
    const douce = note(energie(21, (i) => (i >= 14 ? 28 : 24)), releves(energie(21, 24)));
    const forte = note(energie(21, (i) => (i >= 14 ? 31 : 24)), releves(energie(21, 24)));
    assert.ok(douce.score > forte.score, `${douce.score} devrait dépasser ${forte.score}`);
  });
});

describe('santé · les trois facteurs', () => {
  test('les trois facteurs du brief sont présents, et eux seuls', () => {
    assert.deepEqual(FACTEURS.map((f) => f.cle),
      ['demarrages', 'refroidissement', 'courantDemarrage']);
  });

  test('les poids font exactement 1', () => {
    const total = FACTEURS.reduce((s, f) => s + f.poids, 0);
    assert.ok(Math.abs(total - 1) < 1e-9, `somme des poids : ${total}`);
  });

  test('un refroidissement qui s\'allonge est détecté', () => {
    // Arrange : descentes 40 % plus longues sur les 7 derniers jours.
    const en = energie(21, 24);
    const rd = [...releves(en.slice(0, 14)), ...releves(en.slice(14), 1.4)];
    // Act
    const s = note(en, rd);
    // Assert
    const f = s.facteurs.find((x) => x.cle === 'refroidissement');
    assert.ok(f.derivePct > 20, `dérive : ${f.derivePct} %`);
    assert.equal(f.penalisant, true);
  });

  test('un courant de démarrage qui grimpe est détecté', () => {
    const en = energie(21, 24);
    const rd = [...releves(en.slice(0, 14), 1, 4.2), ...releves(en.slice(14), 1, 5.3)];
    const s = note(en, rd);
    const f = s.facteurs.find((x) => x.cle === 'courantDemarrage');
    assert.ok(f.derivePct > 15, `dérive : ${f.derivePct} %`);
  });

  test('une amélioration ne pénalise jamais le score', () => {
    // Moins de démarrages qu'avant : c'est une bonne nouvelle.
    const en = energie(21, (i) => (i >= 14 ? 18 : 24));
    const s = note(en, releves(en));
    assert.equal(s.score, 100);
    assert.ok(s.facteurs[0].derivePct < 0);
    assert.equal(s.facteurs[0].penalisant, false);
  });

  test('les contributions des facteurs pénalisants font 100 %', () => {
    const en = energie(21, (i) => (i >= 14 ? 31 : 24));
    const rd = [...releves(en.slice(0, 14)), ...releves(en.slice(14), 1.4, 5.3)];
    const s = note(en, rd);
    const total = s.facteurs.reduce((x, f) => x + f.contributionPct, 0);
    assert.ok(Math.abs(total - 100) <= 1, `somme des contributions : ${total} %`);
  });

  test('aucune contribution quand rien ne se dégrade', () => {
    const en = energie(21, 24);
    const s = note(en, releves(en));
    for (const f of s.facteurs) assert.equal(f.contributionPct, 0);
  });
});

describe('santé · refus de conclure sur trop peu de données', () => {
  test('rend null si l\'historique est plus court que référence + observation', () => {
    const court = energie(REFERENCE_JOURS.fin + OBSERVATION_JOURS - 1, 24);
    assert.equal(note(court, releves(court)), null);
  });

  test('un facteur sans assez d\'évènements est marqué non mesurable', () => {
    // Arrange : aucune descente dans les relevés, donc rien à mesurer.
    const en = energie(21, 24);
    const sansDescente = en.flatMap((j) => [
      { ts: `${j.jour}T01:00:00.000Z`, t1: 3, amps: 4.2, seq: 0 },
      { ts: `${j.jour}T02:00:00.000Z`, t1: 3, amps: 4.2, seq: 1 }
    ]);
    // Act
    const s = note(en, sansDescente);
    // Assert
    const f = s.facteurs.find((x) => x.cle === 'refroidissement');
    assert.equal(f.mesurable, false);
    assert.equal(f.derivePct, 0, 'un facteur non mesurable ne doit afficher aucune dérive');
  });

  test('un facteur non mesurable ne fait PAS chuter le score', () => {
    // C'est le faux positif qu'on a débusqué sur le frigo de pharmacie :
    // 7 descentes de référence contre 8 observées donnaient +88 % de dérive,
    // soit du bruit d'échantillonnage pris pour une usure.
    const en = energie(21, 24);
    const rare = en.flatMap((j, i) => (i % 7 === 0
      ? [{ ts: `${j.jour}T01:00:00.000Z`, t1: 9, amps: 0, seq: 0 },
        { ts: `${j.jour}T03:00:00.000Z`, t1: 3, amps: 4.2, seq: 1 }]
      : [{ ts: `${j.jour}T01:00:00.000Z`, t1: 3, amps: 4.2, seq: 0 }]));
    const s = note(en, rare);
    const f = s.facteurs.find((x) => x.cle === 'refroidissement');
    assert.equal(f.mesurable, false, `n = ${f.echantillons}`);
    assert.ok(s.score >= 85, `score abaissé à tort : ${s.score}`);
  });

  test('chaque facteur dit sur combien d\'évènements il repose', () => {
    const en = energie(21, 24);
    const s = note(en, releves(en));
    for (const f of s.facteurs) {
      assert.equal(typeof f.echantillons, 'number', f.cle);
      assert.ok(f.echantillons >= 0, f.cle);
    }
  });
});

describe('santé · verdict et fenêtre de panne', () => {
  test('les trois paliers de verdict se suivent', () => {
    const bon = note(energie(21, 24), releves(energie(21, 24)));
    assert.equal(bon.verdict, 'bon');
    const mauvais = note(energie(21, (i) => (i >= 14 ? 40 : 20)), releves(energie(21, 24), 1));
    assert.ok(['surveiller', 'mauvais'].includes(mauvais.verdict), mauvais.verdict);
  });

  test('aucune fenêtre de panne annoncée quand la machine va bien', () => {
    const s = note(energie(21, 24), releves(energie(21, 24)));
    assert.equal(s.fenetrePanneSemaines, null);
  });

  test('une fenêtre large est annoncée quand le score baisse', () => {
    const en = energie(21, (i) => (i >= 14 ? 31 : 24));
    const s = note(en, releves(en));
    assert.ok(s.fenetrePanneSemaines, 'une fenêtre devrait être annoncée');
    assert.ok(s.fenetrePanneSemaines.min < s.fenetrePanneSemaines.max);
  });

  test('plus le score est bas, plus la panne est proche', () => {
    const moyen = note(energie(21, (i) => (i >= 14 ? 28 : 24)), releves(energie(21, 24)));
    const grave = note(energie(21, (i) => (i >= 14 ? 45 : 20)), releves(energie(21, 24)));
    if (moyen.fenetrePanneSemaines && grave.fenetrePanneSemaines) {
      assert.ok(grave.fenetrePanneSemaines.max <= moyen.fenetrePanneSemaines.max);
    }
  });

  test('le score reste borné entre 0 et 100', () => {
    const catastrophe = energie(21, (i) => (i >= 14 ? 200 : 10));
    const s = note(catastrophe, [...releves(catastrophe.slice(0, 14)), ...releves(catastrophe.slice(14), 3, 12)]);
    assert.ok(s.score >= 0 && s.score <= 100, `score : ${s.score}`);
  });

  test('annonce sa méthode, sans prétendre à un modèle appris', () => {
    const s = note(energie(21, 24), releves(energie(21, 24)));
    assert.match(s.methode, /comparaison/i);
    assert.doesNotMatch(s.methode, /appris|entra[îi]n|neurones|deep/i);
  });

  test('le résultat est gelé', () => {
    const s = note(energie(21, 24), releves(energie(21, 24)));
    assert.throws(() => { s.score = 100; }, TypeError);
  });
});

describe('santé · sur les données réelles', () => {
  const charge = async () => {
    const energy = JSON.parse(await readFile(join(RACINE, 'data/fixtures/energy.json'), 'utf8'));
    const eqs = JSON.parse(await readFile(join(RACINE, 'data/fixtures/equipments.json'), 'utf8'));
    const out = [];
    for (const eq of eqs) {
      const brut = JSON.parse(await readFile(join(RACINE, `data/fixtures/readings/${eq.id}.json`), 'utf8'));
      out.push([eq, sante({
        energie: energy.filter((e) => e.equipmentId === eq.id),
        readings: depack(brut), plage: eq.plage
      })]);
    }
    return out;
  };

  test('CRITÈRE 7 · le tank du centre qui se dégrade note entre 55 et 70', async () => {
    const tout = await charge();
    const [, s] = tout.find(([eq]) => eq.id === 'eqp-lait-1');
    assert.ok(s.score >= 55 && s.score <= 70, `score du tank : ${s.score}`);
    assert.equal(s.verdict, 'surveiller');
  });

  test('ce sont bien le refroidissement et le courant qui le pénalisent', async () => {
    const tout = await charge();
    const [, s] = tout.find(([eq]) => eq.id === 'eqp-lait-1');
    const penalisants = s.facteurs.filter((f) => f.penalisant).map((f) => f.cle);
    assert.ok(penalisants.includes('refroidissement'), 'le refroidissement devrait pénaliser');
    assert.ok(penalisants.includes('courantDemarrage'), 'le courant devrait pénaliser');
  });

  test('le tank dégradé est le plus mal noté des 7 équipements', async () => {
    const tout = await charge();
    const pire = tout.reduce((a, b) => (a[1].score <= b[1].score ? a : b));
    assert.equal(pire[0].id, 'eqp-lait-1', `le plus mal noté est ${pire[0].id}`);
  });

  test('aucun équipement sain n\'est accusé à tort', async () => {
    const tout = await charge();
    for (const [eq, s] of tout) {
      if (eq.id === 'eqp-lait-1') continue;
      assert.ok(s.score >= 85, `${eq.id} noté ${s.score} sans raison`);
    }
  });

  test('la note aboutit sur les 7 équipements', async () => {
    const tout = await charge();
    assert.equal(tout.length, 7);
    for (const [eq, s] of tout) assert.ok(s, `${eq.id} : aucune note`);
  });
});
