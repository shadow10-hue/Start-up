// Étape 4 · jeu de données complet : les 6 clients, incidents dérivés des
// vraies excursions, conformité calculée.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { valide } from '../src/data/validate.js';
import { chargeTousSchemas, videCache } from '../src/data/schemas.js';
import { construitJeu } from '../src/data/simulator/build.js';
import { CLIENTS_DEMO, telFactice, TAILLE_COHORTE } from '../data/seed.js';
import { PLAGES_PAR_METIER, ESCALADE_DEFAUT } from '../src/data/types.js';
import {
  excursions, qualifie, conformite, reactionMediane,
  retourHabituelMin, referenceInitiale
} from '../src/data/simulator/incidents.js';
import { PROFILS } from '../src/data/simulator/profiles.js';
import { genereReleves } from '../src/data/simulator/generate.js';
import { rng } from '../src/rng.js';
import { pack, depack } from '../src/data/pack.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');
const lire = (c) => readFile(join(RACINE, c), 'utf8');

/** Correspondance collection du jeu -> nom d'entité. */
const ENTITE_DE = Object.freeze({
  clients: 'client', users: 'user', sites: 'site', equipments: 'equipment',
  devices: 'device', readings: 'reading', incidents: 'incident',
  policies: 'escalation-policy', energy: 'energy-daily', trips: 'trip', reports: 'report'
});

let S, J;
before(async () => {
  videCache();
  S = await chargeTousSchemas(lire);
  J = construitJeu();
});

describe('seed · aucune donnée personnelle réelle', () => {
  test('les 6 clients couvrent les 6 métiers, un chacun', () => {
    const metiers = CLIENTS_DEMO.map((c) => c.metier);
    assert.equal(metiers.length, 6);
    assert.equal(new Set(metiers).size, 6);
    assert.deepEqual([...metiers].sort(), Object.keys(PLAGES_PAR_METIER).sort());
  });

  test('tous les téléphones suivent le format factice imposé', () => {
    for (const u of J.users) {
      assert.match(u.tel, /^\+212 6 00 00 00 \d{2}$/, `${u.prenom} : ${u.tel}`);
    }
  });

  test('telFactice produit bien le format du cahier des charges', () => {
    assert.equal(telFactice(7), '+212 6 00 00 00 07');
    assert.equal(telFactice(42), '+212 6 00 00 00 42');
  });

  test('aucun ICE n\'est partagé entre deux clients', () => {
    const ices = J.clients.map((c) => c.ice);
    assert.equal(new Set(ices).size, ices.length);
  });
});

describe('jeu · CRITÈRE 2 · toutes les fixtures valident leur schéma', () => {
  test('chaque entité produite respecte son schéma JSON', () => {
    let total = 0;
    for (const [cle, entite] of Object.entries(ENTITE_DE)) {
      for (const o of J[cle]) {
        total++;
        const err = valide(S[entite], o);
        assert.deepEqual(err, [], `${cle} ${o.id ?? o.seq} : ${err.join(' ; ')}`);
      }
    }
    assert.ok(total > 60_000, `seulement ${total} objets produits`);
  });
});

describe('jeu · volumétrie et liens', () => {
  test('30 jours au pas de 5 min par équipement', () => {
    for (const eq of J.equipments) {
      const n = J.readings.filter((r) => r.equipmentId === eq.id).length;
      assert.equal(n, 8640, `${eq.id} : ${n} relevés`);
    }
  });

  test('chaque site appartient à un client existant', () => {
    const ids = new Set(J.clients.map((c) => c.id));
    for (const s of J.sites) assert.ok(ids.has(s.clientId), `${s.id} orphelin`);
  });

  test('chaque équipement appartient à un site existant', () => {
    const ids = new Set(J.sites.map((s) => s.id));
    for (const e of J.equipments) assert.ok(ids.has(e.siteId), `${e.id} orphelin`);
  });

  test('chaque relevé pointe un équipement existant', () => {
    const ids = new Set(J.equipments.map((e) => e.id));
    for (const r of J.readings) assert.ok(ids.has(r.equipmentId), `relevé orphelin : ${r.equipmentId}`);
  });

  test('chaque boîtier porte un identifiant unique au format ATL-0000', () => {
    const ids = J.devices.map((d) => d.id);
    assert.equal(new Set(ids).size, ids.length, 'identifiants en double');
    for (const id of ids) assert.match(id, /^ATL-\d{4}$/);
  });

  test('chaque client a sa politique d\'escalade, identique aux règles en vigueur', () => {
    assert.equal(J.policies.length, J.clients.length);
    for (const p of J.policies) {
      assert.deepEqual(p.chaine, [...ESCALADE_DEFAUT.chaine]);
      assert.equal(p.relanceMin, ESCALADE_DEFAUT.relanceMin);
      assert.equal(p.suiviMin, ESCALADE_DEFAUT.suiviMin);
      assert.equal(p.porteOuverteMin, 5);
    }
  });

  test('chaque équipement a un jour d\'énergie par jour simulé', () => {
    for (const eq of J.equipments) {
      assert.equal(J.energy.filter((e) => e.equipmentId === eq.id).length, 30, eq.id);
    }
  });

  test('les cohortes de comparaison comptent bien 12 équipements semblables', () => {
    for (const [nom, membres] of Object.entries(J.cohortes)) {
      assert.equal(membres.length, TAILLE_COHORTE, nom);
      for (const v of membres) assert.ok(v > 0, `${nom} : kWh nul`);
    }
  });
});

describe('incidents · dérivés de vraies excursions, jamais écrits à la main', () => {
  test('chaque incident tombe sur un moment réellement hors plage', () => {
    for (const inc of J.incidents) {
      const eq = J.equipments.find((e) => e.id === inc.equipmentId);
      const r = J.readings.find((x) => x.equipmentId === inc.equipmentId && x.ts === inc.debut);
      assert.ok(r, `${inc.id} : aucun relevé à ${inc.debut}`);
      assert.ok(r.t1 > eq.plage.max || r.t1 < eq.plage.min,
        `${inc.id} : ${r.t1} °C est pourtant dans la plage ${eq.plage.min}-${eq.plage.max}`);
    }
  });

  test('la valeur déclenchante est une vraie mesure de la courbe', () => {
    for (const inc of J.incidents) {
      const fenetre = J.readings.filter((x) => x.equipmentId === inc.equipmentId
        && x.ts >= inc.debut && x.ts <= inc.fin);
      assert.ok(fenetre.some((x) => x.t1 === inc.valeurDeclenchante),
        `${inc.id} : ${inc.valeurDeclenchante} °C introuvable dans la courbe`);
    }
  });

  test('chaque incident finit après son début', () => {
    for (const inc of J.incidents) {
      assert.ok(Date.parse(inc.fin) > Date.parse(inc.debut), inc.id);
    }
  });

  test('la prise en charge arrive après le début et reste plausible', () => {
    for (const inc of J.incidents) {
      const delai = (Date.parse(inc.priseEnChargeLe) - Date.parse(inc.debut)) / 60_000;
      assert.ok(delai > 0 && delai <= 10, `${inc.id} : ${delai} min`);
    }
  });

  test('la personne qui prend en charge appartient bien au client concerné', () => {
    for (const inc of J.incidents) {
      const eq = J.equipments.find((e) => e.id === inc.equipmentId);
      const site = J.sites.find((s) => s.id === eq.siteId);
      const u = J.users.find((x) => x.id === inc.priseEnChargePar);
      assert.ok(u, `${inc.id} : utilisateur inconnu`);
      assert.equal(u.clientId, site.clientId, `${inc.id} : prise en charge par un autre client`);
    }
  });

  test('la chronologie est ordonnée dans le temps', () => {
    for (const inc of J.incidents) {
      for (let i = 1; i < inc.chronologie.length; i++) {
        assert.ok(Date.parse(inc.chronologie[i].ts) >= Date.parse(inc.chronologie[i - 1].ts),
          `${inc.id} : chronologie désordonnée`);
      }
    }
  });

  test('un dégivrage de 03:00 ne produit JAMAIS d\'incident', () => {
    for (const inc of J.incidents) {
      const h = new Date(inc.debut).getUTCHours();
      assert.notEqual(h, 3, `${inc.id} démarre à 03:00 : c'est un dégivrage`);
    }
  });
});

describe('incidents · le tank qui se dégrade est reconnu comme tel', () => {
  const serie = (usure) => genereReleves({
    deviceId: 'ATL-0141', equipmentId: 'eqp-lait-1', profil: PROFILS.lait,
    debut: new Date('2026-11-13T00:00:00Z'), nbJours: 30, pasMin: 5,
    rng: rng('atlas-pilote-2026').derive('cli-lait-demo').derive('releves'),
    usure, usureDepuisJour: 14
  }).readings;

  test('le temps de retour habituel se mesure sur la période saine', () => {
    const r = serie(1.3);
    const exc = excursions(r, PLAGES_PAR_METIER.lait, 5);
    const ref = retourHabituelMin(referenceInitiale(exc));
    assert.ok(ref > 0, 'aucune référence calculée');
    // La référence vient de la première moitié, pas de la fin dégradée.
    const fin = retourHabituelMin(exc.slice(-10));
    assert.ok(fin > ref, `fin ${fin} min doit dépasser la référence ${ref} min`);
  });

  test('le compresseur usé déclenche des écarts « le groupe ne suit pas »', () => {
    // Arrange
    const r = serie(1.3);
    const exc = excursions(r, PLAGES_PAR_METIER.lait, 5);
    const ref = retourHabituelMin(referenceInitiale(exc));
    // Act
    const cool = exc.filter((e) => qualifie(e, r, e.indexDebut, ref).type === 'cool');
    // Assert
    assert.ok(cool.length >= 5, `seulement ${cool.length} écarts de refroidissement`);
  });

  test('un tank sain en déclenche nettement moins', () => {
    const compte = (usure) => {
      const r = serie(usure);
      const exc = excursions(r, PLAGES_PAR_METIER.lait, 5);
      const ref = retourHabituelMin(referenceInitiale(exc));
      return exc.filter((e) => qualifie(e, r, e.indexDebut, ref).type === 'cool').length;
    };
    const use = compte(1.3), sain = compte(1);
    assert.ok(use > sain, `usé ${use} contre sain ${sain}`);
  });

  test('sans référence, le test du refroidissement lent reste muet', () => {
    // Un équipement neuf, sans historique, ne doit pas être accusé.
    const exc = { debut: '2026-11-20T18:00:00.000Z', dureeMin: 600 };
    const faux = [{ t1: 9, amps: 2, secteur: true, porte: false }];
    assert.notEqual(qualifie(exc, faux, 0, null).type, 'cool');
  });
});

describe('rapports · les DEUX taux de conformité', () => {
  test('chaque rapport porte le taux brut ET le taux hors évènements', () => {
    for (const r of J.reports) {
      assert.equal(typeof r.conformitePct, 'number', r.id);
      assert.equal(typeof r.conformiteHorsEvenementsPct, 'number', r.id);
    }
  });

  test('le taux hors évènements est toujours supérieur ou égal au brut', () => {
    for (const r of J.reports) {
      assert.ok(r.conformiteHorsEvenementsPct >= r.conformitePct,
        `${r.id} : ${r.conformiteHorsEvenementsPct} < ${r.conformitePct}`);
    }
  });

  test('aucun taux ne dépasse 100 %', () => {
    for (const r of J.reports) {
      assert.ok(r.conformitePct <= 100 && r.conformiteHorsEvenementsPct <= 100, r.id);
    }
  });

  test('la conformité est bien CALCULÉE : elle diffère d\'un métier à l\'autre', () => {
    const taux = J.reports.map((r) => r.conformitePct);
    assert.ok(new Set(taux).size >= 4, `taux trop uniformes : ${taux.join(', ')}`);
  });

  test('la pharmacie, peu sollicitée, est la plus conforme', () => {
    const parSite = Object.fromEntries(J.reports.map((r) => [r.siteId, r.conformitePct]));
    assert.ok(parSite['sit-pharma-1'] > parSite['sit-lait-1'],
      'le frigo de pharmacie doit battre le tank de collecte');
  });

  test('conformite() rend deux chiffres cohérents sur une série construite', () => {
    // Arrange : série parfaitement dans la plage.
    const readings = Array.from({ length: 100 }, (_, i) => ({
      ts: new Date(Date.UTC(2026, 10, 13, 0, i * 5)).toISOString(),
      t1: 3, amps: 1, secteur: true, porte: false
    }));
    // Act
    const c = conformite(readings, { min: 2, max: 4 }, 5);
    // Assert
    assert.equal(c.brut, 100);
    assert.equal(c.horsEvenements, 100);
  });

  test('le délai médian de réaction est calculé, pas écrit', () => {
    const avec = J.reports.filter((r) => r.reactionMedianeMin !== null);
    assert.ok(avec.length >= 3, 'trop peu de rapports avec un délai');
    for (const r of avec) assert.ok(r.reactionMedianeMin > 0 && r.reactionMedianeMin <= 10, r.id);
  });

  test('reactionMediane rend null quand il n\'y a aucun incident', () => {
    assert.equal(reactionMediane([]), null);
  });

  test('reactionMediane prend bien la médiane', () => {
    const inc = (debut, prise) => ({ debut, priseEnChargeLe: prise });
    const r = reactionMediane([
      inc('2026-11-13T10:00:00Z', '2026-11-13T10:02:00Z'),
      inc('2026-11-13T11:00:00Z', '2026-11-13T11:09:00Z'),
      inc('2026-11-13T12:00:00Z', '2026-11-13T12:05:00Z')
    ]);
    assert.equal(r, 5);
  });
});

describe('jeu · signaux métier exigés par le brief', () => {
  test('la vitrine au rideau oublié consomme plus que sa voisine', () => {
    const moyenne = (id) => {
      const e = J.energy.filter((x) => x.equipmentId === id);
      return e.reduce((s, x) => s + x.kwh, 0) / e.length;
    };
    const oubliee = moyenne('eqp-commerce-1');
    const temoin = moyenne('eqp-commerce-2');
    assert.ok(oubliee > temoin, `${oubliee.toFixed(2)} contre ${temoin.toFixed(2)} kWh/j`);
    const exces = 100 * (oubliee / temoin - 1);
    assert.ok(exces > 10, `excès de seulement ${exces.toFixed(0)} %`);
  });

  test('l\'éthylène monte à mesure que les fruits mûrissent', () => {
    const e = J.readings.filter((r) => r.equipmentId === 'eqp-entrepot-1' && r.ethylenePpm != null);
    assert.ok(e.length > 1000, 'pas de mesure d\'éthylène');
    assert.ok(e.at(-1).ethylenePpm > e[0].ethylenePpm,
      `${e[0].ethylenePpm} -> ${e.at(-1).ethylenePpm} ppm`);
  });

  test('seul l\'entrepôt porte les capteurs humidité, éthylène et CO₂', () => {
    const avec = new Set(J.readings.filter((r) => r.ethylenePpm != null).map((r) => r.equipmentId));
    assert.deepEqual([...avec], ['eqp-entrepot-1']);
  });

  test('la tournée du camion lit de vraies minutes de porte ouverte', () => {
    const t = J.trips[0];
    assert.equal(t.arrets.length, 4);
    for (const a of t.arrets) assert.ok(a.arriveeLe, `${a.nom} sans heure d'arrivée`);
    assert.ok(t.arrets.some((a) => a.porteOuverteMin > 0), 'aucune ouverture relevée');
    assert.equal(t.arrets.at(-1).etat, 'en_route');
  });

  test('le réseau laitier compte plusieurs centres', () => {
    const lait = CLIENTS_DEMO.find((c) => c.metier === 'lait');
    assert.ok(lait.autresSites.length >= 4, 'le réseau doit avoir d\'autres centres');
  });
});

describe('jeu · CRITÈRE 1 · reproductibilité du jeu complet', () => {
  const hash = (j) => createHash('sha256').update(JSON.stringify({
    clients: j.clients, users: j.users, sites: j.sites, equipments: j.equipments,
    devices: j.devices, incidents: j.incidents, policies: j.policies,
    energy: j.energy, trips: j.trips, reports: j.reports,
    readings: j.readings.length, premier: j.readings[0], dernier: j.readings.at(-1)
  })).digest('hex');

  test('deux constructions à graine égale donnent un hash identique', () => {
    assert.equal(hash(construitJeu()), hash(construitJeu()));
  });

  test('une graine différente change le jeu', () => {
    assert.notEqual(hash(construitJeu()), hash(construitJeu({ graine: 'autre-graine' })));
  });

  test('les entités produites sont gelées : rien ne peut les modifier après coup', () => {
    assert.throws(() => { J.clients[0].nom = 'X'; }, TypeError);
    assert.throws(() => { J.incidents[0].etat = 'ouvert'; }, TypeError);
  });
});

describe('pack · compactage des séries, sans perte', () => {
  test('depack(pack(x)) rend exactement x, champ pour champ et dans l\'ordre', () => {
    for (const eq of J.equipments) {
      const serie = J.readings.filter((r) => r.equipmentId === eq.id);
      assert.equal(JSON.stringify(depack(pack(serie))), JSON.stringify(serie), eq.id);
    }
  });

  test('le compactage divise la taille par plus de trois', () => {
    const serie = J.readings.filter((r) => r.equipmentId === 'eqp-lait-1');
    const avant = JSON.stringify(serie).length;
    const apres = JSON.stringify(pack(serie)).length;
    assert.ok(apres * 3 < avant, `${avant} -> ${apres} octets`);
  });

  test('les horodatages réguliers sont reconstruits, pas stockés', () => {
    const p = pack(J.readings.filter((r) => r.equipmentId === 'eqp-lait-1'));
    assert.equal(p.ts, null, 'une série à pas régulier ne doit pas stocker ses dates');
    assert.equal(p.pasMs, 300_000, 'pas de 5 min attendu');
  });

  test('une série à pas irrégulier garde ses horodatages', () => {
    // Arrange : des écarts vraiment inégaux, comme après un trou de réseau.
    const base = J.readings.filter((r) => r.equipmentId === 'eqp-lait-1').slice(0, 5);
    const ecarts = [0, 5, 40, 45, 50];
    const irregulier = base.map((r, i) => ({
      ...r, ts: new Date(Date.parse(base[0].ts) + ecarts[i] * 60_000).toISOString()
    }));
    // Act
    const p = pack(irregulier);
    // Assert
    assert.ok(Array.isArray(p.ts), 'les dates doivent être conservées');
    assert.equal(JSON.stringify(depack(p)), JSON.stringify(irregulier));
  });

  test('les capteurs présents seulement chez l\'entrepôt sont conservés', () => {
    const serie = J.readings.filter((r) => r.equipmentId === 'eqp-entrepot-1');
    const p = pack(serie);
    for (const c of ['humiditePct', 'ethylenePpm', 'co2Pct']) {
      assert.ok(c in p.colonnes, `colonne ${c} absente`);
    }
    assert.equal(JSON.stringify(depack(p)), JSON.stringify(serie));
  });

  test('les colonnes absentes ne sont pas stockées pour rien', () => {
    const p = pack(J.readings.filter((r) => r.equipmentId === 'eqp-lait-1'));
    assert.ok(!('ethylenePpm' in p.colonnes), 'un tank à lait n\'a pas de capteur d\'éthylène');
  });

  test('refuse de mélanger deux équipements dans une même série', () => {
    const melange = [J.readings[0], J.readings.find((r) => r.equipmentId !== J.readings[0].equipmentId)];
    assert.throws(() => pack(melange), /un seul équipement/);
  });

  test('refuse une série vide', () => {
    assert.throws(() => pack([]), /au moins un relevé/);
  });

  test('refuse une version de format inconnue', () => {
    assert.throws(() => depack({ v: 99 }), /version inconnue/);
  });
});
