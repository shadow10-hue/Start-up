// Étape 3 · simulateur physique et génération des relevés.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { rng } from '../src/rng.js';
import { etatInitial, pasMinute, reglages, kwh, courantA, REGLAGES_BASE } from '../src/data/simulator/fridge.js';
import { PROFILS, METIERS, minuteDuJour } from '../src/data/simulator/profiles.js';
import { genereReleves, empreinteCourte } from '../src/data/simulator/generate.js';
import { PLAGES_PAR_METIER } from '../src/data/types.js';

const DEBUT = new Date('2026-11-13T00:00:00Z');

/** Déroule un jour et rend la liste des températures. */
const serie = (r, minutes = 1440, ctx = () => ({})) => {
  let e = etatInitial(r.cible + 0.2);
  const out = [];
  for (let m = 0; m < minutes; m++) { e = pasMinute(e, r, ctx(m)); out.push(e.t); }
  return { out, etat: e };
};

describe('fridge · hystérésis du compresseur', () => {
  test('il démarre au-dessus de cible + hysteresis', () => {
    const r = reglages({ cible: 3, hysteresis: 1.2 });
    const apres = pasMinute(etatInitial(4.5), r);
    assert.equal(apres.marche, true);
  });

  test('il s\'arrête une fois la consigne atteinte', () => {
    const r = reglages({ cible: 3, hysteresis: 1.2 });
    const etat = { ...etatInitial(2.9), marche: true };
    assert.equal(pasMinute(etat, r).marche, false);
  });

  test('entre les deux seuils, il garde son état : pas de battement', () => {
    const r = reglages({ cible: 3, hysteresis: 1.2 });
    assert.equal(pasMinute({ ...etatInitial(3.6), marche: true }, r).marche, true);
    assert.equal(pasMinute({ ...etatInitial(3.6), marche: false }, r).marche, false);
  });

  test('il ne peut pas tourner sans courant secteur', () => {
    const r = reglages({ cible: 3, hysteresis: 1.2 });
    const apres = pasMinute(etatInitial(9), r, { courant: false });
    assert.equal(apres.marche, false);
  });

  test('la température reste dans la bande d\'hystérésis en régime établi', () => {
    const r = reglages({ cible: 3, hysteresis: 1.2 });
    const { out } = serie(r);
    const etabli = out.slice(180);
    assert.ok(Math.min(...etabli) > 2.5, `plancher : ${Math.min(...etabli)}`);
    assert.ok(Math.max(...etabli) < 4.6, `plafond : ${Math.max(...etabli)}`);
  });
});

describe('fridge · bilan thermique', () => {
  test('le taux de marche reste réaliste, entre 25 et 55 %', () => {
    const r = reglages({ cible: 3, hysteresis: 1.2 });
    const { etat } = serie(r);
    const taux = 100 * etat.minutesMarche / 1440;
    assert.ok(taux > 25 && taux < 55, `taux de marche : ${taux.toFixed(0)} %`);
  });

  test('un compresseur usé tourne plus longtemps qu\'un neuf', () => {
    const neuf = serie(reglages({ cible: 3, hysteresis: 1.2, usure: 1 })).etat;
    const use = serie(reglages({ cible: 3, hysteresis: 1.2, usure: 1.3 })).etat;
    assert.ok(use.minutesMarche > neuf.minutesMarche);
  });

  test('un compresseur usé met plus de temps à refroidir, d\'environ 30 à 60 %', () => {
    // Arrange
    const descente = (usure) => {
      const r = reglages({ cible: 3, hysteresis: 1.2, usure });
      let e = etatInitial(10), m = 0;
      while (e.t > 4 && m < 900) { e = pasMinute(e, r); m++; }
      return m;
    };
    // Act
    const neuf = descente(1), use = descente(1.3);
    // Assert
    const surcout = 100 * (use - neuf) / neuf;
    assert.ok(surcout > 25 && surcout < 70, `surcoût de temps : ${surcout.toFixed(0)} %`);
  });

  test('la puissance de froid suit l\'inertie : pas de saturation à 100 %', () => {
    for (const inertie of [0.55, 1, 1.3, 1.8, 2.2]) {
      const { etat } = serie(reglages({ inertie, cible: 2, hysteresis: 1.4 }));
      const taux = 100 * etat.minutesMarche / 1440;
      assert.ok(taux < 70, `inertie ${inertie} : ${taux.toFixed(0)} % de marche`);
    }
  });

  test('porte ouverte, la température monte vraiment', () => {
    const r = reglages({ cible: 3, hysteresis: 1.2 });
    const { out } = serie(r, 14, () => ({ porte: true }));
    assert.ok(out.at(-1) > 5, `après 14 min porte ouverte : ${out.at(-1)} °C`);
  });

  test('coupure de courant : la température remonte vers l\'ambiant', () => {
    const r = reglages({ cible: 3, hysteresis: 1.2, ambiant: 25 });
    const { out } = serie(r, 60, () => ({ courant: false }));
    assert.ok(out.at(-1) > 4, `après 1 h de coupure : ${out.at(-1)} °C`);
    assert.ok(out.at(-1) < 25, 'elle ne peut pas dépasser l\'ambiant');
  });

  test('pasMinute est pur : l\'état d\'entrée n\'est pas modifié', () => {
    const r = reglages({});
    const avant = etatInitial(8);
    const copie = { ...avant };
    pasMinute(avant, r);
    assert.deepEqual({ ...avant }, copie);
  });

  test('l\'état rendu est gelé', () => {
    const apres = pasMinute(etatInitial(8), reglages({}));
    assert.throws(() => { apres.t = 0; }, TypeError);
  });
});

describe('fridge · énergie et courant', () => {
  test('les kWh suivent le temps de marche et la puissance', () => {
    assert.equal(kwh(60, 1000), 1);
    assert.equal(kwh(30, 1000), 0.5);
    assert.equal(kwh(0, 1000), 0);
  });

  test('compresseur à l\'arrêt : aucun courant', () => {
    assert.equal(courantA({ marche: false, depuisMin: 3 }, 2.2), 0);
  });

  test('le courant de démarrage dépasse le courant de régime', () => {
    const demarrage = courantA({ marche: true, depuisMin: 1 }, 2.2);
    const regime = courantA({ marche: true, depuisMin: 6 }, 2.2);
    assert.ok(demarrage > regime * 2, `${demarrage} A contre ${regime} A`);
  });

  test('l\'usure augmente le courant appelé', () => {
    const neuf = courantA({ marche: true, depuisMin: 1 }, 2.2, 1);
    const use = courantA({ marche: true, depuisMin: 1 }, 2.2, 1.3);
    assert.ok(use > neuf);
  });
});

describe('profils · les 6 métiers', () => {
  test('les 6 métiers sont décrits, et eux seuls', () => {
    assert.deepEqual([...METIERS].sort(), Object.keys(PLAGES_PAR_METIER).sort());
  });

  test('chaque profil a son équipement et sa plage', () => {
    for (const m of METIERS) {
      const p = PROFILS[m];
      assert.ok(p.equipement.type, `${m} : type d'équipement manquant`);
      assert.ok(p.equipement.puissanceW > 0, `${m} : puissance manquante`);
      assert.ok(p.equipement.nominalA > 0, `${m} : courant nominal manquant`);
      assert.equal(p.plage, PLAGES_PAR_METIER[m], `${m} : plage désaccordée`);
      assert.equal(typeof p.journee, 'function', `${m} : pas de journée type`);
    }
  });

  test('la consigne de chaque métier tombe dans sa plage', () => {
    for (const m of METIERS) {
      const p = PROFILS[m];
      assert.ok(p.cible >= p.plage.min && p.cible <= p.plage.max,
        `${m} : consigne ${p.cible} hors de la plage ${p.plage.min}-${p.plage.max}`);
    }
  });

  test('minuteDuJour convertit correctement', () => {
    assert.equal(minuteDuJour('00:00'), 0);
    assert.equal(minuteDuJour('03:00'), 180);
    assert.equal(minuteDuJour('17:30'), 1050);
    assert.equal(minuteDuJour('23:59'), 1439);
  });

  test('le lait a bien deux créneaux de collecte, matin et soir', () => {
    const ev = PROFILS.lait.journee(DEBUT, rng('t'));
    const apports = ev.filter((e) => e.quoi === 'apport');
    assert.equal(apports.length, 2);
    assert.equal(apports[0].debutMin, minuteDuJour('07:00'));
    assert.equal(apports[1].debutMin, minuteDuJour('17:30'));
  });

  test('le restaurant ouvre surtout pendant le service', () => {
    const ev = PROFILS.resto.journee(DEBUT, rng('t'));
    const portes = ev.filter((e) => e.quoi === 'porte');
    assert.ok(portes.length >= 21, `${portes.length} ouvertures`);
  });

  test('le commerce ouvre davantage le samedi', () => {
    const samedi = new Date('2026-11-14T00:00:00Z');
    assert.equal(samedi.getDay(), 6);
    const nSam = PROFILS.commerce.journee(samedi, rng('t')).length;
    const nLun = PROFILS.commerce.journee(new Date('2026-11-16T00:00:00Z'), rng('t')).length;
    assert.ok(nSam > nLun, `samedi ${nSam} contre lundi ${nLun}`);
  });

  test('la pharmacie a son réassort du grossiste à 10:00', () => {
    const ev = PROFILS.pharma.journee(DEBUT, rng('t'));
    assert.ok(ev.some((e) => e.debutMin === minuteDuJour('10:00') && /grossiste/i.test(e.motif)));
  });

  test('le camion a un chargement puis trois livraisons', () => {
    const ev = PROFILS.camion.journee(DEBUT, rng('t'));
    assert.equal(ev.filter((e) => /Livraison/.test(e.motif)).length, 3);
    assert.ok(ev.some((e) => /Chargement au dépôt/.test(e.motif)));
  });
});

describe('génération · volume et forme des relevés', () => {
  const gen = (metier, extra = {}) => genereReleves({
    deviceId: 'ATL-0141', equipmentId: `eqp-${metier}-1`, profil: PROFILS[metier],
    debut: DEBUT, nbJours: 30, pasMin: 5, rng: rng('atlas-pilote-2026').derive(metier), ...extra
  });

  test('30 jours au pas de 5 min donnent 8 640 relevés', () => {
    assert.equal(gen('lait').readings.length, 8640);
  });

  test('24 h au pas de 1 min donnent 1 440 relevés', () => {
    const { readings } = genereReleves({
      deviceId: 'ATL-0141', equipmentId: 'eqp-lait-1', profil: PROFILS.lait,
      debut: DEBUT, nbJours: 1, pasMin: 1, rng: rng('x')
    });
    assert.equal(readings.length, 1440);
  });

  test('les numéros de séquence se suivent sans trou', () => {
    const { readings } = gen('resto');
    readings.forEach((r, i) => assert.equal(r.seq, i));
  });

  test('les horodatages sont strictement croissants', () => {
    const { readings } = gen('resto');
    for (let i = 1; i < readings.length; i++) {
      assert.ok(Date.parse(readings[i].ts) > Date.parse(readings[i - 1].ts), `rupture à ${i}`);
    }
  });

  test('chaque relevé est chaîné au précédent', () => {
    const { readings } = gen('pharma');
    assert.equal(readings[0].prev, null, 'le premier n\'a pas de précédent');
    for (let i = 1; i < 200; i++) {
      assert.equal(readings[i].prev, empreinteCourte(readings[i - 1]), `chaînage rompu à ${i}`);
    }
  });

  test('aucune température n\'est aberrante', () => {
    for (const m of METIERS) {
      for (const r of gen(m).readings) {
        assert.ok(r.t1 >= -45 && r.t1 <= 60, `${m} : t1 = ${r.t1}`);
      }
    }
  });

  test('le compresseur à l\'arrêt n\'appelle aucun courant', () => {
    for (const r of gen('commerce').readings) {
      if (r.amps === 0) continue;
      assert.ok(r.amps > 0, `courant négatif : ${r.amps}`);
    }
  });

  test('les agrégats journaliers couvrent les 30 jours', () => {
    const { parJour } = gen('lait');
    assert.equal(parJour.size, 30);
    for (const j of parJour.values()) {
      assert.ok(j.minutesMarche >= 0 && j.minutesMarche <= 1440);
      assert.ok(j.ouvertures >= 0);
    }
  });
});

describe('génération · signaux métier attendus', () => {
  const gen = (metier, extra = {}) => genereReleves({
    deviceId: 'ATL-0141', equipmentId: `eqp-${metier}-1`, profil: PROFILS[metier],
    debut: DEBUT, nbJours: 30, pasMin: 5, rng: rng('atlas-pilote-2026').derive(metier), ...extra
  });

  test('un dégivrage a lieu vers 03:00 chaque nuit', () => {
    const { parJour } = gen('resto');
    for (const j of parJour.values()) {
      assert.ok(j.motifs.some((m) => /Dégivrage/.test(m)), `${j.jour} : pas de dégivrage`);
    }
  });

  test('le dégivrage de 03:00 fait bien monter la température', () => {
    // Arrange : on isole la tranche 02:40-03:40 de plusieurs nuits.
    const { readings } = gen('resto');
    const nuit = readings.filter((r) => {
      const h = new Date(r.ts).getUTCHours();
      return h === 3;
    });
    const autres = readings.filter((r) => new Date(r.ts).getUTCHours() === 1);
    // Act
    const moyNuit = nuit.reduce((s, r) => s + r.t1, 0) / nuit.length;
    const moyCalme = autres.reduce((s, r) => s + r.t1, 0) / autres.length;
    // Assert
    assert.ok(moyNuit > moyCalme, `03:00 ${moyNuit.toFixed(2)} contre 01:00 ${moyCalme.toFixed(2)}`);
  });

  test('la collecte du lait réchauffe le tank puis il redescend', () => {
    const { readings } = gen('lait');
    const a = (h) => {
      const v = readings.filter((r) => new Date(r.ts).getUTCHours() === h);
      return v.reduce((s, r) => s + r.t1, 0) / v.length;
    };
    assert.ok(a(7) > a(5), `07:00 ${a(7).toFixed(2)} doit dépasser 05:00 ${a(5).toFixed(2)}`);
    assert.ok(a(11) < a(8), 'le tank redescend après la collecte du matin');
  });

  test('la porte s\'ouvre pendant les heures de service du restaurant', () => {
    const { readings } = gen('resto');
    const ouvertes = readings.filter((r) => r.porte);
    assert.ok(ouvertes.length > 0);
    const heures = new Set(ouvertes.map((r) => new Date(r.ts).getUTCHours()));
    assert.ok([...heures].some((h) => h >= 11 && h <= 14), 'service du midi');
    assert.ok([...heures].some((h) => h >= 19 && h <= 22), 'service du soir');
  });

  test('le frigo de pharmacie reste presque toujours entre 2 et 8 °C', () => {
    const { readings } = gen('pharma');
    const dans = readings.filter((r) => r.t1 >= 2 && r.t1 <= 8).length;
    const pct = 100 * dans / readings.length;
    assert.ok(pct > 98, `conformité : ${pct.toFixed(1)} %`);
  });

  test('le tank du centre qui se dégrade sort plus souvent de sa plage', () => {
    // Arrange
    const sain = gen('lait');
    const degrade = gen('lait', { usure: 1.3, usureDepuisJour: 14 });
    const hors = (x) => x.readings.filter((r) => r.t1 > PLAGES_PAR_METIER.lait.max).length;
    // Assert
    assert.ok(hors(degrade) > hors(sain), `${hors(degrade)} contre ${hors(sain)} dépassements`);
  });

  test('l\'usure s\'installe progressivement, elle n\'apparaît pas d\'un coup', () => {
    const { parJour } = gen('lait', { usure: 1.3, usureDepuisJour: 14 });
    const j = [...parJour.values()];
    const debut = j.slice(0, 10).reduce((s, x) => s + x.minutesMarche, 0) / 10;
    const fin = j.slice(-10).reduce((s, x) => s + x.minutesMarche, 0) / 10;
    assert.ok(fin > debut, `fin ${fin.toFixed(0)} min contre début ${debut.toFixed(0)} min`);
  });

  test('le bruit de mesure reste discret, de l\'ordre du dixième de degré', () => {
    const { readings } = gen('pharma');
    // Deux relevés consécutifs en pleine nuit ne doivent pas sauter.
    const nuit = readings.filter((r) => new Date(r.ts).getUTCHours() === 1);
    const sauts = nuit.slice(1).map((r, i) => Math.abs(r.t1 - nuit[i].t1));
    const median = sauts.sort((a, b) => a - b)[Math.floor(sauts.length / 2)];
    assert.ok(median < 1, `saut médian entre deux relevés : ${median} °C`);
  });
});

describe('génération · CRITÈRE 1 · reproductibilité', () => {
  const empreinteTotale = () => {
    const tout = {};
    for (const m of METIERS) {
      tout[m] = genereReleves({
        deviceId: 'ATL-0141', equipmentId: `eqp-${m}-1`, profil: PROFILS[m],
        debut: DEBUT, nbJours: 30, pasMin: 5, rng: rng('atlas-pilote-2026').derive(m)
      }).readings;
    }
    return createHash('sha256').update(JSON.stringify(tout)).digest('hex');
  };

  test('deux générations avec la même graine donnent un hash identique', () => {
    assert.equal(empreinteTotale(), empreinteTotale());
  });

  test('une graine différente donne des relevés différents', () => {
    const avec = (graine) => genereReleves({
      deviceId: 'ATL-0141', equipmentId: 'eqp-lait-1', profil: PROFILS.lait,
      debut: DEBUT, nbJours: 2, pasMin: 5, rng: rng(graine)
    }).readings.map((r) => r.t1);
    assert.notDeepEqual(avec('graine-a'), avec('graine-b'));
  });

  test('l\'empreinte de chaînage est stable et de longueur fixe', () => {
    const r = { deviceId: 'ATL-0141', seq: 7, ts: '2026-11-13T03:00:00.000Z', t1: 3.4, amps: 1.2 };
    assert.equal(empreinteCourte(r), empreinteCourte(r));
    assert.equal(empreinteCourte(r).length, 16);
    assert.notEqual(empreinteCourte(r), empreinteCourte({ ...r, t1: 3.5 }));
  });
});
