// Étape 9 · excès d'énergie en dirhams, sur des séries construites à la main.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { energie, gestes, compteJoursSansDegivrage, CAUSES, FENETRE_JOURS } from '../src/ai/energy.js';
import { cohorteDe } from '../data/seed.js';
import { PRICING } from '../src/config.js';
import { depack } from '../src/data/pack.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Agrégats journaliers.
 * @param {number} n
 * @param {(i: number) => object} forme
 */
const jours = (n, forme) => Array.from({ length: n }, (_, i) => ({
  equipmentId: 'eqp-t',
  jour: new Date(Date.UTC(2026, 10, 13 + i)).toISOString().slice(0, 10),
  kwh: 10, minutesMarche: 600, ouvertures: 10, demarrages: 24,
  ...forme(i)
}));

/**
 * Cohorte de 12 équipements dont la médiane vaut EXACTEMENT `centre`.
 * Avec un nombre pair d'éléments la médiane est la moyenne des deux valeurs
 * centrales : il faut donc les placer symétriquement autour du centre.
 */
const cohorte = (centre) => Array.from({ length: 12 }, (_, i) => {
  const rang = i - 5.5; // -5,5 … +5,5 : symétrique, sans valeur au centre
  return centre + rang * 0.1;
});

describe('énergie · excès mesuré contre la médiane de la cohorte', () => {
  test('aucun excès quand on consomme comme les autres', () => {
    // Arrange
    const b = energie({ energie: jours(30, () => ({ kwh: 10 })), cohorte: cohorte(10) });
    // Assert
    assert.equal(b.excesDhMois, 0);
    assert.ok(Math.abs(b.excesPct) <= 1, `excès : ${b.excesPct} %`);
  });

  test('un excès de 20 % est bien chiffré', () => {
    const b = energie({ energie: jours(30, () => ({ kwh: 12 })), cohorte: cohorte(10) });
    assert.equal(b.excesPct, 20);
    assert.equal(b.excesKwhMois, 60, '2 kWh/j sur 30 jours');
    assert.equal(b.excesDhMois, Math.round(60 * PRICING.kwhDh));
  });

  test('consommer MOINS que la cohorte ne donne jamais un excès négatif en DH', () => {
    const b = energie({ energie: jours(30, () => ({ kwh: 8 })), cohorte: cohorte(10) });
    assert.equal(b.excesDhMois, 0);
    assert.ok(b.excesPct < 0, 'le pourcentage, lui, peut être négatif');
    assert.deepEqual(b.causes, [], 'pas d\'excès, pas de cause à chercher');
  });

  test('seuls les 7 derniers jours comptent pour la consommation courante', () => {
    // 23 jours à 10 kWh puis 7 jours à 14 : c'est 14 qu'on doit voir.
    const b = energie({
      energie: jours(30, (i) => ({ kwh: i >= 23 ? 14 : 10 })),
      cohorte: cohorte(10)
    });
    assert.equal(b.kwhJour, 14);
    assert.equal(FENETRE_JOURS, 7);
  });

  test('le prix du kWh est une hypothèse, et le bilan le dit', () => {
    const b = energie({ energie: jours(30, () => ({ kwh: 12 })), cohorte: cohorte(10) });
    assert.equal(b.hypothese, true);
    assert.equal(b.prixKwhDh, PRICING.kwhDh);
  });

  test('un autre prix du kWh change le montant, pas le pourcentage', () => {
    const base = { energie: jours(30, () => ({ kwh: 12 })), cohorte: cohorte(10) };
    const a = energie({ ...base, prixKwhDh: 1.2 });
    const b = energie({ ...base, prixKwhDh: 2.4 });
    assert.equal(a.excesPct, b.excesPct);
    assert.equal(b.excesDhMois, a.excesDhMois * 2);
  });

  test('la taille de la cohorte est rendue, pour pouvoir l\'afficher', () => {
    const b = energie({ energie: jours(30, () => ({ kwh: 12 })), cohorte: cohorte(10) });
    assert.equal(b.tailleCohorte, 12);
    assert.match(b.methode, /12 équipements semblables/);
  });

  test('refuse de conclure sans cohorte de comparaison', () => {
    assert.equal(energie({ energie: jours(30, () => ({})), cohorte: [] }), null);
    assert.equal(energie({ energie: jours(30, () => ({})), cohorte: [5, 6] }), null);
  });

  test('refuse de conclure sans historique', () => {
    assert.equal(energie({ energie: [], cohorte: cohorte(10) }), null);
  });

  test('le résultat est gelé', () => {
    const b = energie({ energie: jours(30, () => ({ kwh: 12 })), cohorte: cohorte(10) });
    assert.throws(() => { b.excesDhMois = 0; }, TypeError);
  });
});

describe('énergie · cohortes comparables', () => {
  test('le type seul ne suffit pas : la capacité entre dans la cohorte', () => {
    // Une chambre de restaurant et une chambre d'entrepôt ne se comparent pas.
    assert.notEqual(cohorteDe('chambre', 6000), cohorteDe('chambre', 24000));
  });

  test('deux équipements de même type et taille partagent leur cohorte', () => {
    assert.equal(cohorteDe('vitrine', 900), cohorteDe('vitrine', 950));
  });

  test('les tranches séparent petit, moyen et grand', () => {
    assert.match(cohorteDe('frigo', 300), /petit$/);
    assert.match(cohorteDe('chambre', 6000), /moyen$/);
    assert.match(cohorteDe('chambre', 24000), /grand$/);
  });
});

describe('énergie · cause probable, scorée sur des signaux mesurés', () => {
  test('les trois causes du brief sont prévues', () => {
    assert.deepEqual(CAUSES.map((c) => c.cle), ['joint', 'ouvertures', 'degivrage']);
  });

  test('un compresseur qui tourne plus sans plus d\'ouvertures accuse le joint', () => {
    // Arrange : marche +25 %, ouvertures stables. C'est une fuite permanente.
    const b = energie({
      energie: jours(30, (i) => (i >= 23
        ? { kwh: 13, minutesMarche: 750, ouvertures: 10 }
        : { kwh: 10, minutesMarche: 600, ouvertures: 10 })),
      cohorte: cohorte(10)
    });
    // Assert
    assert.equal(b.causes[0].cle, 'joint');
    assert.ok(b.causes[0].partPct >= 50, `part : ${b.causes[0].partPct} %`);
  });

  test('beaucoup plus d\'ouvertures accuse les ouvertures', () => {
    const b = energie({
      energie: jours(30, (i) => (i >= 23
        ? { kwh: 13, minutesMarche: 700, ouvertures: 20 }
        : { kwh: 10, minutesMarche: 600, ouvertures: 10 })),
      cohorte: cohorte(10)
    });
    const ouv = b.causes.find((c) => c.cle === 'ouvertures');
    assert.ok(ouv, 'la cause « ouvertures » devrait apparaître');
    assert.ok(ouv.partPct > 0);
  });

  test('chaque cause cite la mesure qui la désigne', () => {
    const b = energie({
      energie: jours(30, (i) => (i >= 23
        ? { kwh: 13, minutesMarche: 750, ouvertures: 18 }
        : { kwh: 10, minutesMarche: 600, ouvertures: 10 })),
      cohorte: cohorte(10)
    });
    for (const c of b.causes) {
      assert.ok(c.mesure, `${c.cle} : aucune mesure citée`);
      assert.match(c.mesure, /\d/, `${c.cle} : mesure sans chiffre`);
    }
  });

  test('les parts des causes font 100 %', () => {
    const b = energie({
      energie: jours(30, (i) => (i >= 23
        ? { kwh: 13, minutesMarche: 750, ouvertures: 18 }
        : { kwh: 10, minutesMarche: 600, ouvertures: 10 })),
      cohorte: cohorte(10)
    });
    const total = b.causes.reduce((s, c) => s + c.partPct, 0);
    assert.ok(Math.abs(total - 100) <= 2, `somme des parts : ${total} %`);
  });

  test('sans aucun signal, la cause est honnêtement dite inconnue', () => {
    // Consommation au-dessus de la médiane, mais rien n'a bougé : c'est le
    // dimensionnement de la machine, pas une dégradation.
    const b = energie({
      energie: jours(30, () => ({ kwh: 12, minutesMarche: 600, ouvertures: 10 })),
      cohorte: cohorte(10)
    });
    assert.equal(b.causes[0].cle, 'inconnue');
    assert.match(b.causes[0].aide, /sans qu'un signal/i);
  });

  test('les causes sont rendues de la plus probable à la moins probable', () => {
    const b = energie({
      energie: jours(30, (i) => (i >= 23
        ? { kwh: 13, minutesMarche: 750, ouvertures: 14 }
        : { kwh: 10, minutesMarche: 600, ouvertures: 10 })),
      cohorte: cohorte(10)
    });
    for (let i = 1; i < b.causes.length; i++) {
      assert.ok(b.causes[i - 1].partPct >= b.causes[i].partPct);
    }
  });
});

describe('énergie · dégivrage en retard', () => {
  test('un dégivrage récent est détecté', () => {
    // Une remontée de 0,5 °C à 03:00 compresseur arrêté, le dernier jour.
    const readings = [];
    for (let j = 0; j < 3; j++) {
      const jour = `2026-12-${String(10 + j).padStart(2, '0')}`;
      readings.push({ ts: `${jour}T02:55:00.000Z`, t1: 3.0, amps: 0 });
      readings.push({ ts: `${jour}T03:00:00.000Z`, t1: 3.8, amps: 0 });
      readings.push({ ts: `${jour}T10:00:00.000Z`, t1: 3.1, amps: 4.2 });
    }
    assert.equal(compteJoursSansDegivrage(readings), 0);
  });

  test('aucun dégivrage détecté rend une valeur qui le signale', () => {
    const readings = [
      { ts: '2026-12-10T03:00:00.000Z', t1: 3.0, amps: 4.2 },
      { ts: '2026-12-11T03:00:00.000Z', t1: 3.0, amps: 4.2 }
    ];
    assert.ok(compteJoursSansDegivrage(readings) > 100, 'doit signaler l\'absence');
  });

  test('ne confond pas un refroidissement avec un dégivrage', () => {
    const readings = [
      { ts: '2026-12-10T02:55:00.000Z', t1: 5.0, amps: 4.2 },
      { ts: '2026-12-10T03:00:00.000Z', t1: 4.0, amps: 4.2 }
    ];
    assert.ok(compteJoursSansDegivrage(readings) > 100, 'une descente n\'est pas un dégivrage');
  });

  test('une série vide ne fait pas échouer le calcul', () => {
    assert.equal(compteJoursSansDegivrage([]), 0);
  });
});

describe('énergie · gestes et gains', () => {
  test('chaque cause donne un geste chiffré', () => {
    const b = energie({
      energie: jours(30, (i) => (i >= 23
        ? { kwh: 13, minutesMarche: 750, ouvertures: 10 }
        : { kwh: 10, minutesMarche: 600, ouvertures: 10 })),
      cohorte: cohorte(10)
    });
    const g = gestes(b);
    assert.ok(g.length > 0);
    for (const x of g) {
      assert.ok(x.geste, 'geste manquant');
      assert.ok(x.gainDhMois >= 0, 'gain négatif');
    }
  });

  test('la somme des gains ne dépasse pas l\'excès constaté', () => {
    const b = energie({
      energie: jours(30, (i) => (i >= 23
        ? { kwh: 13, minutesMarche: 750, ouvertures: 15 }
        : { kwh: 10, minutesMarche: 600, ouvertures: 10 })),
      cohorte: cohorte(10)
    });
    const total = gestes(b).reduce((s, x) => s + x.gainDhMois, 0);
    assert.ok(total <= b.excesDhMois + 2, `${total} DH pour un excès de ${b.excesDhMois} DH`);
  });

  test('aucun geste proposé quand il n\'y a pas d\'excès', () => {
    const b = energie({ energie: jours(30, () => ({ kwh: 8 })), cohorte: cohorte(10) });
    assert.deepEqual(gestes(b), []);
  });

  test('gestes supporte un bilan absent', () => {
    assert.deepEqual(gestes(null), []);
  });
});

describe('énergie · sur les données réelles', () => {
  const charge = async () => {
    const en = JSON.parse(await readFile(join(RACINE, 'data/fixtures/energy.json'), 'utf8'));
    const co = JSON.parse(await readFile(join(RACINE, 'data/fixtures/cohortes.json'), 'utf8'));
    const eqs = JSON.parse(await readFile(join(RACINE, 'data/fixtures/equipments.json'), 'utf8'));
    const out = [];
    for (const eq of eqs) {
      const brut = JSON.parse(await readFile(join(RACINE, `data/fixtures/readings/${eq.id}.json`), 'utf8'));
      out.push([eq, energie({
        energie: en.filter((e) => e.equipmentId === eq.id),
        cohorte: co[eq.cohorte], readings: depack(brut)
      })]);
    }
    return out;
  };

  test('CRITÈRE 7 · le client lait a un excès d\'énergie strictement positif', async () => {
    const tout = await charge();
    const [, b] = tout.find(([eq]) => eq.id === 'eqp-lait-1');
    assert.ok(b.excesDhMois > 0, `excès : ${b.excesDhMois} DH`);
  });

  test('l\'excès du client lait est attribué au joint, signal à l\'appui', async () => {
    const tout = await charge();
    const [, b] = tout.find(([eq]) => eq.id === 'eqp-lait-1');
    assert.equal(b.causes[0].cle, 'joint');
    assert.match(b.causes[0].mesure, /compresseur en marche \d+ min/);
  });

  test('la vitrine au rideau oublié consomme plus que sa voisine', async () => {
    const tout = await charge();
    const [, oubliee] = tout.find(([eq]) => eq.id === 'eqp-commerce-1');
    const [, temoin] = tout.find(([eq]) => eq.id === 'eqp-commerce-2');
    assert.ok(oubliee.excesPct > temoin.excesPct,
      `${oubliee.excesPct} % contre ${temoin.excesPct} %`);
    assert.ok(oubliee.excesDhMois > 0);
    assert.equal(temoin.excesDhMois, 0, 'la vitrine correcte ne doit rien coûter en trop');
  });

  test('aucun équipement sain n\'affiche un excès aberrant', async () => {
    // L'entrepôt affichait +178 % tant qu'il était comparé aux chambres de
    // restaurant : deux fois le mot « chambre » ne fait pas deux équipements
    // comparables.
    const tout = await charge();
    for (const [eq, b] of tout) {
      assert.ok(b.excesPct < 60, `${eq.id} : excès de ${b.excesPct} %`);
    }
  });

  test('le calcul aboutit sur les 7 équipements', async () => {
    const tout = await charge();
    assert.equal(tout.length, 7);
    for (const [eq, b] of tout) {
      assert.ok(b, `${eq.id} : aucun bilan`);
      assert.ok(Number.isFinite(b.excesDhMois), `${eq.id} : montant non fini`);
    }
  });
});
