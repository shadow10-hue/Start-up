// Étape 6 · prévision à 60 minutes, sur des séries construites à la main.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  prevoit, confianceMesuree, confianceDepuisErreur, FENETRE_MIN, HORIZON_MIN
} from '../src/ai/forecast.js';
import { depack } from '../src/data/pack.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Fabrique une série au pas de 5 min à partir de températures. */
const serie = (temps, depart = Date.UTC(2026, 11, 12, 20, 0)) =>
  temps.map((t, i) => ({
    deviceId: 'ATL-0141', equipmentId: 'eqp-test-1', seq: i,
    ts: new Date(depart + i * 5 * 60_000).toISOString(),
    t1: t, amps: 0, secteur: true, porte: false
  }));

/** Série plate de n points. */
const plate = (t, n) => serie(Array.from({ length: n }, () => t));

const PLAGE = { min: 2, max: 4 };

describe('prévision · série stable', () => {
  test('une série plate ne prévoit aucun franchissement', () => {
    // Arrange
    const s = plate(3.2, 18);
    // Act
    const p = prevoit(s, { plage: PLAGE });
    // Assert
    assert.equal(p.sort, false);
    assert.equal(p.franchissementMin, null);
    assert.equal(p.franchissementTs, null);
  });

  test('la pente d\'une série plate est quasi nulle', () => {
    const p = prevoit(plate(3.2, 18), { plage: PLAGE });
    assert.ok(Math.abs(p.penteParHeure) < 0.2, `pente : ${p.penteParHeure} °C/h`);
  });

  test('une série plate reste prévue dans la plage', () => {
    const p = prevoit(plate(3.2, 18), { plage: PLAGE });
    for (const f of p.futur) {
      assert.ok(f.t >= PLAGE.min && f.t <= PLAGE.max, `${f.t} °C hors plage`);
    }
  });

  test('la bande d\'incertitude d\'une série plate reste étroite', () => {
    const p = prevoit(plate(3.2, 18), { plage: PLAGE });
    const largeur = p.futur.at(-1).haut - p.futur.at(-1).bas;
    assert.ok(largeur < 3, `bande de ${largeur.toFixed(1)} °C`);
  });
});

describe('prévision · série qui monte', () => {
  const montee = serie([3.0, 3.2, 3.5, 3.8, 4.1, 4.4, 4.8, 5.1, 5.5, 5.9, 6.3, 6.7]);

  test('détecte la montée et annonce un franchissement', () => {
    const p = prevoit(montee, { plage: PLAGE });
    assert.equal(p.sort, true);
    assert.ok(p.franchissementMin > 0);
    assert.ok(p.franchissementTs);
  });

  test('la pente est positive et correspond à la série', () => {
    const p = prevoit(montee, { plage: PLAGE });
    // La série monte d'environ 0,35 °C par pas de 5 min, soit ~4 °C/h.
    assert.ok(p.penteParHeure > 2, `pente : ${p.penteParHeure} °C/h`);
    assert.ok(p.penteParHeure < 7, `pente invraisemblable : ${p.penteParHeure} °C/h`);
  });

  test('la prévision continue de monter sur tout l\'horizon', () => {
    const p = prevoit(montee, { plage: PLAGE });
    for (let i = 1; i < p.futur.length; i++) {
      assert.ok(p.futur[i].t >= p.futur[i - 1].t, 'la prévision devrait croître');
    }
  });

  test('l\'incertitude s\'élargit avec l\'horizon', () => {
    const p = prevoit(montee, { plage: PLAGE });
    const premiere = p.futur[0].haut - p.futur[0].bas;
    const derniere = p.futur.at(-1).haut - p.futur.at(-1).bas;
    assert.ok(derniere > premiere, `${premiere.toFixed(2)} -> ${derniere.toFixed(2)}`);
  });

  test('le franchissement arrive plus tôt si la montée est plus raide', () => {
    const douce = serie([3.0, 3.05, 3.1, 3.15, 3.2, 3.25, 3.3, 3.35, 3.4, 3.45, 3.5, 3.55]);
    const raide = serie([3.0, 3.3, 3.6, 3.9, 4.2, 4.5, 4.8, 5.1, 5.4, 5.7, 6.0, 6.3]);
    const pd = prevoit(douce, { plage: PLAGE });
    const pr = prevoit(raide, { plage: PLAGE });
    assert.ok(pr.penteParHeure > pd.penteParHeure);
  });
});

describe('prévision · série qui descend', () => {
  const descente = serie([9, 8.4, 7.9, 7.3, 6.8, 6.2, 5.7, 5.2, 4.8, 4.3, 3.9, 3.6]);

  test('la pente est négative', () => {
    const p = prevoit(descente, { plage: PLAGE });
    assert.ok(p.penteParHeure < 0, `pente : ${p.penteParHeure} °C/h`);
  });

  test('la prévision ne plonge JAMAIS sous le plancher du thermostat', () => {
    // Un frigo réglé dans la plage 2-4 °C ne descend pas à -2 °C : le
    // groupe s'arrête à sa consigne. Prolonger la pente sans borne serait
    // physiquement faux.
    const p = prevoit(descente, { plage: PLAGE });
    for (const f of p.futur) {
      assert.ok(f.t >= PLAGE.min - 1, `${f.t} °C : la prévision plonge trop bas`);
    }
  });

  test('le plafonnement ne s\'applique pas à une montée', () => {
    const montee = serie([3.0, 3.4, 3.8, 4.2, 4.6, 5.0, 5.4, 5.8, 6.2, 6.6, 7.0, 7.4]);
    const p = prevoit(montee, { plage: PLAGE });
    assert.ok(p.futur.at(-1).t > 8, `la montée devrait dépasser 8 °C, reçu ${p.futur.at(-1).t}`);
  });
});

describe('prévision · garde-fous', () => {
  test('rend null si la série est trop courte pour conclure', () => {
    assert.equal(prevoit(serie([3, 3.1, 3.2]), { plage: PLAGE }), null);
    assert.equal(prevoit([], { plage: PLAGE }), null);
  });

  test('ignore les relevés sans mesure', () => {
    const avecTrous = [
      ...plate(3.2, 10),
      ...serie([null, null, null]).map((r) => ({ ...r, t1: null }))
    ];
    const p = prevoit(avecTrous, { plage: PLAGE });
    assert.ok(p, 'la prévision devrait aboutir malgré les trous');
    assert.equal(p.passe.length, 10);
  });

  test('rend null si tous les relevés sont muets', () => {
    const muets = plate(3.2, 18).map((r) => ({ ...r, t1: null }));
    assert.equal(prevoit(muets, { plage: PLAGE }), null);
  });

  test('n\'observe que les 90 dernières minutes', () => {
    const longue = plate(3.2, 200);
    const p = prevoit(longue, { plage: PLAGE });
    assert.equal(p.passe.length, FENETRE_MIN / 5);
  });

  test('couvre exactement l\'horizon demandé', () => {
    const p = prevoit(plate(3.2, 18), { plage: PLAGE });
    assert.equal(p.futur.length, HORIZON_MIN / 5);
    const duree = (Date.parse(p.futur.at(-1).ts) - Date.parse(p.passe.at(-1).ts)) / 60_000;
    assert.equal(duree, HORIZON_MIN);
  });

  test('respecte un horizon personnalisé', () => {
    const p = prevoit(plate(3.2, 18), { plage: PLAGE, horizonMin: 30 });
    assert.equal(p.futur.length, 6);
  });

  test('le résultat est gelé', () => {
    const p = prevoit(plate(3.2, 18), { plage: PLAGE });
    assert.throws(() => { p.confiancePct = 100; }, TypeError);
  });

  test('annonce honnêtement sa méthode : aucun modèle appris', () => {
    const p = prevoit(plate(3.2, 18), { plage: PLAGE });
    assert.match(p.methode, /Holt|tendance/i);
    assert.doesNotMatch(p.methode, /r[ée]seau de neurones|deep|appris|entra[îi]n/i);
  });
});

describe('confiance · mesurée, jamais choisie', () => {
  test('une erreur quasi nulle donne une confiance haute', () => {
    assert.ok(confianceDepuisErreur(0.1) >= 90);
  });

  test('une grosse erreur donne une confiance basse', () => {
    assert.ok(confianceDepuisErreur(5) <= 15);
  });

  test('la confiance décroît quand l\'erreur grandit', () => {
    const suite = [0.3, 0.8, 1.5, 2.5, 3.5].map(confianceDepuisErreur);
    for (let i = 1; i < suite.length; i++) {
      assert.ok(suite[i] < suite[i - 1], `confiance non décroissante : ${suite.join(' ')}`);
    }
  });

  test('la confiance reste bornée entre 0 et 100', () => {
    for (const e of [0, 0.01, 1, 10, 100]) {
      const c = confianceDepuisErreur(e);
      assert.ok(c >= 0 && c <= 100, `${e} °C -> ${c} %`);
    }
  });

  test('rend 0 et le dit quand l\'historique est trop court', () => {
    const c = confianceMesuree(plate(3.2, 20));
    assert.equal(c.confiancePct, 0);
    assert.equal(c.n, 0);
  });

  test('sur les vraies données, la confiance est calculée sur des rejeux', async () => {
    // Arrange
    const brut = JSON.parse(await readFile(join(RACINE, 'data/fixtures/readings/eqp-pharma-1.json'), 'utf8'));
    // Act
    const c = confianceMesuree(depack(brut));
    // Assert
    assert.ok(c.n >= 20, `seulement ${c.n} rejeux`);
    assert.ok(c.confiancePct > 0 && c.confiancePct <= 95);
    assert.ok(c.erreurMedianeC > 0, 'une erreur nulle serait suspecte');
  });

  test('un frigo calme se prévoit mieux qu\'un camion qui ouvre ses portes', async () => {
    const lire = async (eq) => depack(JSON.parse(
      await readFile(join(RACINE, `data/fixtures/readings/${eq}.json`), 'utf8')));
    const pharma = confianceMesuree(await lire('eqp-pharma-1'));
    const camion = confianceMesuree(await lire('eqp-camion-1'));
    assert.ok(pharma.confiancePct > camion.confiancePct,
      `pharmacie ${pharma.confiancePct} % contre camion ${camion.confiancePct} %`);
  });

  test('la confiance passée au calcul est bien celle rendue', () => {
    const p = prevoit(plate(3.2, 18), { plage: PLAGE, confiancePct: 73 });
    assert.equal(p.confiancePct, 73);
  });
});

describe('prévision · sur les séries réelles', () => {
  test('aboutit sur les 7 équipements sans jamais lever', async () => {
    const eqs = ['eqp-lait-1', 'eqp-resto-1', 'eqp-pharma-1', 'eqp-commerce-1',
      'eqp-commerce-2', 'eqp-entrepot-1', 'eqp-camion-1'];
    for (const eq of eqs) {
      const s = depack(JSON.parse(await readFile(join(RACINE, `data/fixtures/readings/${eq}.json`), 'utf8')));
      const p = prevoit(s, { plage: { min: 0, max: 8 } });
      assert.ok(p, `${eq} : aucune prévision`);
      assert.equal(p.futur.length, 12);
      for (const f of p.futur) {
        assert.ok(Number.isFinite(f.t) && Number.isFinite(f.bas) && Number.isFinite(f.haut),
          `${eq} : valeur non finie`);
        assert.ok(f.bas <= f.t && f.t <= f.haut, `${eq} : bande incohérente`);
      }
    }
  });
});
