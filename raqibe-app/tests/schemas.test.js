// Étape 2 · schémas des 11 entités et validateur maison.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { valide, valideOuLeve } from '../src/data/validate.js';
import { ENTITES, chargeTousSchemas, chargeSchema, videCache } from '../src/data/schemas.js';
import { PLAGES_PAR_METIER, ESCALADE_DEFAUT, SEUILS } from '../src/data/types.js';
import { CHAIN, RELANCE_MIN, SUIVI_MIN } from '../src/escalade.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');
const lire = (chemin) => readFile(join(RACINE, chemin), 'utf8');

/** @type {Record<string, object>} */
let S;
before(async () => { videCache(); S = await chargeTousSchemas(lire); });

describe('validateur · types', () => {
  test('accepte la bonne forme', () => {
    assert.deepEqual(valide({ type: 'string' }, 'bonjour'), []);
    assert.deepEqual(valide({ type: 'number' }, 3.4), []);
    assert.deepEqual(valide({ type: 'integer' }, 7), []);
    assert.deepEqual(valide({ type: 'boolean' }, false), []);
    assert.deepEqual(valide({ type: 'null' }, null), []);
  });

  test('refuse la mauvaise forme avec un message lisible', () => {
    const err = valide({ type: 'number' }, '3.4');
    assert.equal(err.length, 1);
    assert.match(err[0], /attendu number, reçu string/);
  });

  test('un entier n\'est pas un flottant', () => {
    assert.equal(valide({ type: 'integer' }, 3.5).length, 1);
  });

  test('NaN et Infinity ne sont pas des nombres valides', () => {
    assert.equal(valide({ type: 'number' }, NaN).length, 1);
    assert.equal(valide({ type: 'number' }, Infinity).length, 1);
  });

  test('accepte une union de types, comme number ou null', () => {
    assert.deepEqual(valide({ type: ['number', 'null'] }, null), []);
    assert.deepEqual(valide({ type: ['number', 'null'] }, 3.4), []);
    assert.equal(valide({ type: ['number', 'null'] }, 'x').length, 1);
  });
});

describe('validateur · contraintes', () => {
  test('applique minimum et maximum', () => {
    assert.equal(valide({ type: 'number', minimum: 0, maximum: 100 }, 101).length, 1);
    assert.equal(valide({ type: 'number', minimum: 0, maximum: 100 }, -1).length, 1);
    assert.deepEqual(valide({ type: 'number', minimum: 0, maximum: 100 }, 100), []);
  });

  test('applique pattern', () => {
    const s = { type: 'string', pattern: '^ATL-[0-9]{4}$' };
    assert.deepEqual(valide(s, 'ATL-0141'), []);
    assert.equal(valide(s, 'ATL-141').length, 1);
  });

  test('applique enum', () => {
    const s = { enum: ['ouvert', 'ferme'] };
    assert.deepEqual(valide(s, 'ouvert'), []);
    assert.match(valide(s, 'parti')[0], /absente de enum/);
  });

  test('applique le format date-time', () => {
    const s = { type: 'string', format: 'date-time' };
    assert.deepEqual(valide(s, '2026-12-01T21:00:00Z'), []);
    assert.deepEqual(valide(s, '2026-12-01T21:00:00.000Z'), []);
    assert.equal(valide(s, '01/12/2026').length, 1);
  });

  test('applique minLength, maxLength et minItems', () => {
    assert.equal(valide({ type: 'string', minLength: 2 }, 'a').length, 1);
    assert.equal(valide({ type: 'string', maxLength: 3 }, 'abcd').length, 1);
    assert.equal(valide({ type: 'array', minItems: 1 }, []).length, 1);
  });
});

describe('validateur · objets et tableaux', () => {
  const schema = {
    type: 'object',
    required: ['id'],
    additionalProperties: false,
    properties: { id: { type: 'string' }, n: { type: 'number', minimum: 0 } }
  };

  test('signale une propriété obligatoire absente', () => {
    assert.match(valide(schema, { n: 1 })[0], /obligatoire absente : "id"/);
  });

  test('signale une propriété inattendue', () => {
    assert.match(valide(schema, { id: 'a', zzz: 1 })[0], /inattendue : "zzz"/);
  });

  test('valide en profondeur et nomme le chemin fautif', () => {
    const err = valide(schema, { id: 'a', n: -5 });
    assert.match(err[0], /\$\.n · -5 sous le minimum 0/);
  });

  test('valide chaque élément d\'un tableau, avec son indice', () => {
    const s = { type: 'array', items: { type: 'number' } };
    assert.match(valide(s, [1, 'deux', 3])[0], /\$\[1\]/);
  });

  test('cumule toutes les erreurs au lieu de s\'arrêter à la première', () => {
    assert.ok(valide(schema, { zzz: 1, n: -5 }).length >= 2);
  });
});

describe('validateur · garde-fous', () => {
  test('refuse un mot-clé de schéma qu\'il ne sait pas appliquer', () => {
    const err = valide({ type: 'number', multipleOf: 3 }, 9);
    assert.match(err[0], /non géré par ce validateur : "multipleOf"/);
  });

  test('valideOuLeve passe en silence quand c\'est bon', () => {
    assert.equal(valideOuLeve({ type: 'string' }, 'ok'), 'ok');
  });

  test('valideOuLeve lève un message qui nomme le schéma', () => {
    assert.throws(
      () => valideOuLeve({ $id: 'raqibe/reading', type: 'number' }, 'x', 'relevé'),
      /relevé invalide \(raqibe\/reading\)/
    );
  });
});

describe('schémas · les 11 entités', () => {
  test('les 11 schémas se chargent', () => {
    assert.equal(ENTITES.length, 11);
    assert.equal(Object.keys(S).length, 11);
  });

  test('chaque schéma porte un $id, un titre et un type objet', () => {
    for (const [nom, s] of Object.entries(S)) {
      assert.match(s.$id, /^raqibe\//, `${nom} : $id manquant`);
      assert.ok(s.title, `${nom} : titre manquant`);
      assert.equal(s.type, 'object', `${nom} : doit décrire un objet`);
      assert.ok(Array.isArray(s.required) && s.required.length > 0, `${nom} : rien d'obligatoire`);
    }
  });

  test('chaque schéma ferme la porte aux propriétés inattendues', () => {
    for (const [nom, s] of Object.entries(S)) {
      assert.equal(s.additionalProperties, false, `${nom} : additionalProperties doit être false`);
    }
  });

  test('tout ce qui est obligatoire est décrit dans properties', () => {
    for (const [nom, s] of Object.entries(S)) {
      for (const cle of s.required) {
        assert.ok(cle in s.properties, `${nom} : "${cle}" obligatoire mais non décrite`);
      }
    }
  });

  test('les schémas n\'utilisent que des mots-clés que le validateur applique', () => {
    // Un schéma est lui-même un document : on le passe au validateur en le
    // traitant comme une donnée, pour débusquer tout mot-clé sans effet.
    for (const [nom, s] of Object.entries(S)) {
      const err = valide(s, {});
      const nonGeres = err.filter((e) => /non géré par ce validateur/.test(e));
      assert.deepEqual(nonGeres, [], `${nom} : ${nonGeres.join(', ')}`);
    }
  });

  test('refuse une entité inconnue', async () => {
    await assert.rejects(() => chargeSchema('facture', lire), /Entité inconnue/);
  });
});

describe('schémas · règles du brief inscrites dans les contraintes', () => {
  test('les téléphones suivent le format factice imposé', () => {
    const tel = S.user.properties.tel;
    assert.deepEqual(valide(tel, '+212 6 00 00 00 12'), []);
    assert.equal(valide(tel, '+212 6 61 23 45 67').length, 1, 'un vrai numéro doit être refusé');
  });

  test('les identifiants de boîtier gardent le format ATL-0000', () => {
    assert.deepEqual(valide(S.device.properties.id, 'ATL-0141'), []);
    assert.equal(valide(S.device.properties.id, 'ATL-141').length, 1);
  });

  test('les 6 métiers, et eux seuls, sont acceptés', () => {
    assert.deepEqual(
      [...S.client.properties.metier.enum].sort(),
      Object.keys(PLAGES_PAR_METIER).sort()
    );
  });

  test('les 6 types d\'incident correspondent aux 6 scénarios injectables', () => {
    assert.deepEqual(
      [...S.incident.properties.type.enum].sort(),
      ['cool', 'door', 'mute', 'power', 'probe', 'temp']
    );
  });

  test('l\'empreinte de rapport est bien un SHA-256', () => {
    const e = S.report.properties.empreinte;
    assert.deepEqual(valide(e, 'a'.repeat(64)), []);
    assert.equal(valide(e, 'a'.repeat(63)).length, 1);
  });

  test('un relevé accepte une sonde muette mais pas une température absurde', () => {
    const t1 = S.reading.properties.t1;
    assert.deepEqual(valide(t1, null), [], 'sonde muette : null doit passer');
    assert.deepEqual(valide(t1, 8.6), []);
    assert.equal(valide(t1, 200).length, 1);
  });
});

describe('types · la configuration métier reste cohérente avec l\'existant', () => {
  test('les plages par métier reprennent celles de l\'app', () => {
    assert.deepEqual(PLAGES_PAR_METIER.lait, { min: 2, max: 4 });
    assert.deepEqual(PLAGES_PAR_METIER.pharma, { min: 2, max: 8 });
    assert.deepEqual(PLAGES_PAR_METIER.entrepot, { min: 0, max: 8 });
  });

  test('toute plage a un minimum sous son maximum', () => {
    for (const [m, p] of Object.entries(PLAGES_PAR_METIER)) {
      assert.ok(p.min < p.max, `${m} : plage incohérente`);
    }
  });

  test('l\'escalade par défaut est EXACTEMENT celle de src/escalade.js', () => {
    assert.deepEqual([...ESCALADE_DEFAUT.chaine], [...CHAIN]);
    assert.equal(ESCALADE_DEFAUT.relanceMin, RELANCE_MIN);
    assert.equal(ESCALADE_DEFAUT.suiviMin, SUIVI_MIN);
  });

  test('la règle « porte ouverte plus de 5 min » est conservée', () => {
    assert.equal(ESCALADE_DEFAUT.porteOuverteMin, 5);
  });

  test('les seuils reprennent ceux du MVP Python', () => {
    assert.equal(SEUILS.fatigueRatio, 1.30, 'fatigue_ratio de bared/rules.py');
    assert.equal(SEUILS.ecartSondesC, 2.0, 'probe_gap_c');
    assert.equal(SEUILS.compresseurArretMin, 10.0, 'comp_stop_min');
    assert.equal(SEUILS.trouMin, 15.0, 'gap_min');
  });

  test('une coupure de moins de 60 s n\'est pas une alerte', () => {
    assert.equal(SEUILS.coupureIgnoreeS, 60);
  });
});
