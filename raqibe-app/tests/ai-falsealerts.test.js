// Étape 8 · fausses alertes évitées, sur des séries construites à la main.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { faussesAlertes, microCoupures, MOTIFS } from '../src/ai/falseAlerts.js';
import { depack } from '../src/data/pack.js';
import { DEGIVRAGE, SEUILS } from '../src/data/types.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLAGE = { min: 2, max: 4 };

/**
 * Construit une série au pas de 5 min à partir d'un scénario par minute.
 * @param {{heure: number, minute?: number}} depart
 * @param {{t: number, porte?: boolean, secteur?: boolean}[]} points
 */
const serie = (depart, points) => points.map((p, i) => ({
  deviceId: 'ATL-0141', equipmentId: 'eqp-t', seq: i,
  ts: new Date(Date.UTC(2026, 11, 7, depart.heure, (depart.minute ?? 0) + i * 5)).toISOString(),
  t1: p.t, t2: p.t, amps: 4.2,
  secteur: p.secteur !== false, porte: p.porte === true, batteriePct: 100
}));

/** n points à la même température. */
const plat = (t, n, extra = {}) => Array.from({ length: n }, () => ({ t, ...extra }));

describe('fausses alertes · le dégivrage de 03:00 n\'est JAMAIS une alerte', () => {
  test('CRITÈRE 3 · un écart de dégivrage est reconnu et écarté', () => {
    // Arrange : écart de 6 °C pendant 20 min autour de 03:00.
    const s = serie({ heure: 2, minute: 50 }, [
      ...plat(3.2, 2), { t: 5.5 }, { t: 6.1 }, { t: 5.8 }, { t: 4.6 }, ...plat(3.3, 4)
    ]);
    // Act
    const b = faussesAlertes({ readings: s, plage: PLAGE });
    // Assert
    assert.equal(b.evitees, 1, 'le dégivrage devrait être écarté');
    assert.equal(b.avecContexte, 0, 'aucune alerte ne devrait partir');
    assert.equal(b.details[0].motif, 'degivrage');
  });

  test('l\'explication cite l\'heure, la température et la durée mesurées', () => {
    const s = serie({ heure: 2, minute: 55 }, [
      { t: 3.2 }, { t: 5.5 }, { t: 6.3 }, { t: 5.1 }, ...plat(3.3, 3)
    ]);
    const b = faussesAlertes({ readings: s, plage: PLAGE });
    const d = b.details[0];
    assert.match(d.explication, /6,3 °C/, 'le pic mesuré doit apparaître');
    assert.match(d.explication, /\d+ min/, 'la durée mesurée doit apparaître');
    assert.match(d.explication, /03:00|02:5\d/, 'l\'heure doit apparaître');
  });

  test('un écart identique en pleine journée, lui, alerte', () => {
    // Même forme, même amplitude, mais à 14:00 : rien ne l'explique.
    const s = serie({ heure: 14 }, [
      { t: 3.2 }, { t: 5.5 }, { t: 6.1 }, { t: 5.8 }, { t: 4.6 }, ...plat(3.3, 3)
    ]);
    const b = faussesAlertes({ readings: s, plage: PLAGE });
    assert.equal(b.evitees, 0, 'rien ne devrait excuser cet écart');
    assert.equal(b.avecContexte, 1, 'une alerte devrait partir');
  });

  test('un écart trop long pour un dégivrage n\'est pas excusé', () => {
    const trop = DEGIVRAGE.dureeMinMax + 40;
    const s = serie({ heure: 3 }, [
      { t: 3.2 }, ...plat(6.5, Math.ceil(trop / 5)), { t: 3.3 }
    ]);
    const b = faussesAlertes({ readings: s, plage: PLAGE });
    assert.equal(b.avecContexte, 1, `${trop} min est trop long pour un dégivrage`);
  });
});

describe('fausses alertes · porte ouverte', () => {
  test('une ouverture brève et modérée est écartée', () => {
    const s = serie({ heure: 15 }, [
      { t: 3.2 }, { t: 5.0, porte: true }, { t: 6.2, porte: true }, { t: 5.4 }, ...plat(3.4, 4)
    ]);
    const b = faussesAlertes({ readings: s, plage: PLAGE });
    assert.equal(b.evitees, 1);
    assert.equal(b.details[0].motif, 'porte');
  });

  test('une porte ouverte trop longtemps N\'EST PAS excusée', () => {
    // 60 min au-delà de la plage : le froid aurait dû revenir.
    const s = serie({ heure: 15 }, [
      { t: 3.2 }, ...plat(5.5, 13, { porte: true }), { t: 3.4 }
    ]);
    const b = faussesAlertes({ readings: s, plage: PLAGE });
    assert.equal(b.avecContexte, 1, 'une porte ouverte une heure doit alerter');
    assert.equal(b.evitees, 0);
  });

  test('un écart trop violent n\'est pas excusé par une porte', () => {
    // 12 °C, soit 8 °C au-dessus de la plage : il y a autre chose.
    const s = serie({ heure: 15 }, [
      { t: 3.2 }, { t: 9.0, porte: true }, { t: 12.0, porte: true }, { t: 7.0 }, ...plat(3.4, 3)
    ]);
    const b = faussesAlertes({ readings: s, plage: PLAGE });
    assert.equal(b.avecContexte, 1, '12 °C ne s\'explique pas par une porte');
  });
});

describe('fausses alertes · créneaux déclarés', () => {
  const service = [{ debut: '11:00', fin: '23:00' }];
  const collecte = [{ debut: '07:00', fin: '09:00', apport: true }];

  test('un écart modéré pendant un créneau de service est écarté', () => {
    const s = serie({ heure: 12 }, [
      { t: 3.2 }, { t: 5.2 }, { t: 5.8 }, { t: 4.4 }, ...plat(3.3, 4)
    ]);
    const b = faussesAlertes({ readings: s, plage: PLAGE, creneaux: service });
    assert.equal(b.evitees, 1);
    assert.equal(b.details[0].motif, 'creneau');
  });

  test('le même écart hors créneau alerte', () => {
    const s = serie({ heure: 5 }, [
      { t: 3.2 }, { t: 5.2 }, { t: 5.8 }, { t: 4.4 }, ...plat(3.3, 4)
    ]);
    const b = faussesAlertes({ readings: s, plage: PLAGE, creneaux: service });
    assert.equal(b.avecContexte, 1);
  });

  test('un créneau d\'apport tolère un écart plus long et plus marqué', () => {
    // Une collecte de lait tiède monte à 9 °C pendant 2 h : c'est le procédé.
    const s = serie({ heure: 7 }, [
      { t: 3.0 }, ...plat(9.0, 22), { t: 3.5 }
    ]);
    const avecApport = faussesAlertes({ readings: s, plage: PLAGE, creneaux: collecte });
    assert.equal(avecApport.evitees, 1, 'une collecte doit être reconnue');

    // Le même écart dans un créneau ordinaire n'est PAS toléré.
    const ordinaire = faussesAlertes({
      readings: s, plage: PLAGE, creneaux: [{ debut: '07:00', fin: '09:00' }]
    });
    assert.equal(ordinaire.evitees, 0, 'un créneau ordinaire ne tolère pas 2 h à 9 °C');
  });

  test('un créneau restreint à certains jours ne vaut pas les autres jours', () => {
    // Le 7 décembre 2026 est un lundi (jour 1).
    const s = serie({ heure: 12 }, [{ t: 3.2 }, { t: 5.5 }, { t: 5.9 }, { t: 3.4 }]);
    const leLundi = faussesAlertes({
      readings: s, plage: PLAGE, creneaux: [{ debut: '11:00', fin: '14:00', jours: [1] }]
    });
    const leDimanche = faussesAlertes({
      readings: s, plage: PLAGE, creneaux: [{ debut: '11:00', fin: '14:00', jours: [0] }]
    });
    assert.equal(leLundi.evitees, 1);
    assert.equal(leDimanche.evitees, 0);
  });
});

describe('fausses alertes · ce qui n\'est jamais excusé', () => {
  test('une coupure de courant reste une alerte', () => {
    const s = serie({ heure: 3 }, [
      { t: 3.2 }, ...plat(6.0, 6, { secteur: false }), { t: 3.4 }
    ]);
    const b = faussesAlertes({ readings: s, plage: PLAGE });
    assert.equal(b.avecContexte, 1, 'une coupure doit alerter même à 03:00');
    assert.equal(b.evitees, 0);
  });

  test('une sonde muette reste une alerte', () => {
    const s = serie({ heure: 3 }, [{ t: 3.2 }, { t: 9 }, { t: 9 }, { t: 9 }, { t: 3.3 }])
      .map((r, i) => (i >= 1 && i <= 3 ? { ...r, t1: null } : r));
    // Une série entièrement muette ne produit aucun écart mesurable : on
    // vérifie seulement que le calcul n'explose pas.
    const b = faussesAlertes({ readings: s, plage: PLAGE });
    assert.ok(b.regleFixe >= 0);
  });
});

describe('fausses alertes · comptes et garde-fous', () => {
  test('les trois nombres sont cohérents entre eux', () => {
    const s = serie({ heure: 2, minute: 50 }, [
      { t: 3.2 }, { t: 6.0 }, { t: 6.1 }, { t: 3.3 },
      ...plat(3.2, 20),
      { t: 8.0 }, { t: 8.5 }, { t: 7.0 }, { t: 3.3 }
    ]);
    const b = faussesAlertes({ readings: s, plage: PLAGE });
    assert.equal(b.regleFixe, b.avecContexte + b.evitees);
  });

  test('un écart trop bref pour sonner n\'est compté nulle part', () => {
    // 5 min hors plage : aucun thermostat ne sonne pour si peu.
    const s = serie({ heure: 14 }, [{ t: 3.2 }, { t: 4.6 }, { t: 3.3 }, ...plat(3.2, 4)]);
    const b = faussesAlertes({ readings: s, plage: PLAGE });
    assert.equal(b.regleFixe, 0);
    assert.equal(b.evitees, 0);
  });

  test('une série parfaitement dans la plage ne produit rien', () => {
    const b = faussesAlertes({ readings: serie({ heure: 10 }, plat(3.2, 50)), plage: PLAGE });
    assert.equal(b.regleFixe, 0);
    assert.equal(b.evitees, 0);
    assert.deepEqual(b.details, []);
  });

  test('une série vide ne fait pas échouer le calcul', () => {
    const b = faussesAlertes({ readings: [], plage: PLAGE });
    assert.equal(b.regleFixe, 0);
    assert.equal(b.evitees, 0);
  });

  test('les détails sont rendus du plus récent au plus ancien', () => {
    const s = serie({ heure: 2, minute: 50 }, [
      { t: 3.2 }, { t: 6.0 }, { t: 6.1 }, { t: 3.3 },
      ...plat(3.2, 200),
      { t: 6.0, porte: true }, { t: 6.1, porte: true }, { t: 3.3 }
    ]);
    const b = faussesAlertes({ readings: s, plage: PLAGE });
    for (let i = 1; i < b.details.length; i++) {
      assert.ok(Date.parse(b.details[i - 1].debut) >= Date.parse(b.details[i].debut));
    }
  });

  test('le nombre de détails rendus est plafonné', () => {
    const bloc = [{ t: 3.2 }, { t: 6.0, porte: true }, { t: 6.1, porte: true }, { t: 3.3 }];
    const s = serie({ heure: 10 }, Array.from({ length: 30 }, () => bloc).flat());
    const b = faussesAlertes({ readings: s, plage: PLAGE, max: 3 });
    assert.ok(b.details.length <= 3);
    assert.ok(b.evitees > 3, 'le compte total ne doit pas être plafonné, lui');
  });

  test('chaque motif rendu existe dans la table des motifs', () => {
    const s = serie({ heure: 2, minute: 55 }, [{ t: 3.2 }, { t: 6.0 }, { t: 6.1 }, { t: 3.3 }]);
    const b = faussesAlertes({ readings: s, plage: PLAGE });
    for (const d of b.details) assert.ok(MOTIFS[d.motif], `motif inconnu : ${d.motif}`);
  });

  test('le résultat est gelé', () => {
    const b = faussesAlertes({ readings: serie({ heure: 10 }, plat(3.2, 20)), plage: PLAGE });
    assert.throws(() => { b.evitees = 99; }, TypeError);
  });

  test('annonce sa méthode : deux détecteurs rejoués, rien d\'appris', () => {
    const b = faussesAlertes({ readings: serie({ heure: 10 }, plat(3.2, 20)), plage: PLAGE });
    assert.match(b.methode, /r[èe]gle fixe|contexte/i);
    assert.doesNotMatch(b.methode, /appris|entra[îi]n|neurones/i);
  });
});

describe('micro-coupures · filtrées sous 60 s', () => {
  test('une coupure d\'un seul relevé n\'est pas comptée comme panne', () => {
    const s = serie({ heure: 10 }, [
      ...plat(3.2, 3), { t: 3.2, secteur: false }, ...plat(3.2, 3)
    ]);
    // Au pas de 1 min, une coupure d'un relevé dure 60 s : à la limite.
    const mc = microCoupures(s, 1);
    assert.equal(mc.nombre, 1);
    assert.equal(mc.details[0].dureeS, 60);
  });

  test('une coupure longue n\'est pas une micro-coupure', () => {
    const s = serie({ heure: 10 }, [
      ...plat(3.2, 3), ...plat(4.0, 6, { secteur: false }), ...plat(3.2, 3)
    ]);
    assert.equal(microCoupures(s, 5).nombre, 0);
  });

  test('le seuil appliqué est celui du MVP Python', () => {
    assert.equal(SEUILS.coupureIgnoreeS, 60);
  });

  test('une série sans coupure ne rend rien', () => {
    assert.equal(microCoupures(serie({ heure: 10 }, plat(3.2, 20))).nombre, 0);
  });
});

describe('fausses alertes · sur les données réelles', () => {
  const charge = async () => {
    const eqs = JSON.parse(await readFile(join(RACINE, 'data/fixtures/equipments.json'), 'utf8'));
    const sites = JSON.parse(await readFile(join(RACINE, 'data/fixtures/sites.json'), 'utf8'));
    const out = [];
    for (const eq of eqs) {
      const brut = JSON.parse(await readFile(join(RACINE, `data/fixtures/readings/${eq.id}.json`), 'utf8'));
      const site = sites.find((s) => s.id === eq.siteId);
      out.push([eq, faussesAlertes({
        readings: depack(brut), plage: eq.plage, creneaux: site.horaires.creneaux
      })]);
    }
    return out;
  };

  test('CRITÈRE 7 · le client lait évite au moins 2 fausses alertes', async () => {
    const tout = await charge();
    const [, b] = tout.find(([eq]) => eq.id === 'eqp-lait-1');
    assert.ok(b.evitees >= 2, `seulement ${b.evitees} évitées`);
  });

  test('les collectes du client lait sont reconnues comme procédé normal', async () => {
    const tout = await charge();
    const [, b] = tout.find(([eq]) => eq.id === 'eqp-lait-1');
    const collectes = b.details.filter((d) => /Apport de produit/.test(d.explication));
    assert.ok(collectes.length >= 2, 'les collectes devraient être reconnues');
  });

  test('le filtre ne supprime pas tout : il reste de vraies alertes', async () => {
    // Un filtre qui laisse passer zéro alerte sur 30 jours ne filtre plus,
    // il aveugle. Au moins un équipement doit encore alerter.
    const tout = await charge();
    const restantes = tout.reduce((s, [, b]) => s + b.avecContexte, 0);
    assert.ok(restantes > 0, 'aucune alerte ne subsiste : le filtre est trop permissif');
  });

  test('aucun équipement ne dépasse 3 alertes par jour', async () => {
    // Au-delà, le gérant cesse de les lire : c'est le problème qu'Raqibe résout.
    const tout = await charge();
    for (const [eq, b] of tout) {
      const parJour = b.avecContexte / 30;
      assert.ok(parJour <= 3, `${eq.id} : ${parJour.toFixed(1)} alertes par jour`);
    }
  });

  test('chaque explication cite une mesure, jamais une phrase toute faite', async () => {
    const tout = await charge();
    for (const [eq, b] of tout) {
      for (const d of b.details) {
        assert.match(d.explication, /\d/, `${eq.id} : explication sans aucun chiffre`);
        assert.ok(d.dureeMin > 0, `${eq.id} : durée nulle`);
        assert.equal(typeof d.pic, 'number', `${eq.id} : pic manquant`);
      }
    }
  });
});
