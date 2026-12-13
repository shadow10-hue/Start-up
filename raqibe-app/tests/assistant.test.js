// Raqibe · contexte de l'assistant.
//
// Etape 12 du brief. Deux exigences, testees ici :
//   - le contexte ne contient que les donnees du client connecte ;
//   - il n'invente aucun chiffre, et dit quand une donnee manque.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { creeDataService } from '../src/data/DataService.js';
import { creeMockAdapter } from '../src/data/adapters/MockAdapter.js';
import { fixedClock } from '../src/clock.js';
import { contexteAssistant, neConcerneQue, INCONNU } from '../src/views/assistantContext.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');
const lire = (c) => readFile(join(RACINE, c), 'utf8');

let A, DS;
before(async () => {
  A = creeMockAdapter({ base: 'data/fixtures', lire });
  await A.init();
  DS = creeDataService({ adapter: A, clock: fixedClock('2026-12-13T00:00:00Z') });
});
after(() => { if (A) A.arrete(); });

/** Tout le texte du contexte, pour y chercher une fuite. */
const aplati = (o) => JSON.stringify(o);

describe('cloisonnement entre clients', () => {
  test('le contexte ne contient que le client demande', async () => {
    // Act
    const c = await contexteAssistant(DS, 'cli-lait-demo', { metier: 'lait' });

    // Assert
    assert.ok(neConcerneQue(c, 'cli-lait-demo'));
  });

  test('aucune donnee d\'un autre client ne fuit dedans', async () => {
    // Arrange : les noms des cinq autres clients de demonstration.
    const clients = JSON.parse(await lire('data/fixtures/clients.json'));
    const cible = 'cli-lait-demo';
    const autres = clients.filter((x) => x.id !== cible);

    // Act
    const texte = aplati(await contexteAssistant(DS, cible, { metier: 'lait' }));

    // Assert
    for (const a of autres) {
      assert.ok(!texte.includes(a.nom), `nom d'un autre client present : ${a.nom}`);
      assert.ok(!texte.includes(a.id), `identifiant d'un autre client present : ${a.id}`);
    }
  });

  test('deux clients donnent deux contextes differents', async () => {
    // Arrange & Act
    const lait = await contexteAssistant(DS, 'cli-lait-demo', { metier: 'lait' });
    const pharma = await contexteAssistant(DS, 'cli-pharma-demo', { metier: 'pharma' });

    // Assert
    assert.notEqual(lait.client.entreprise, pharma.client.entreprise);
    assert.notEqual(lait.client.plageSurveillee, pharma.client.plageSurveillee);
    assert.notEqual(lait.ia.santeCompresseur, pharma.ia.santeCompresseur);
  });

  test('rend null pour un client inconnu, sans contexte par defaut', async () => {
    // Un contexte de repli ferait repondre l'assistant sur les donnees de
    // quelqu'un d'autre.
    assert.equal(await contexteAssistant(DS, 'cli-inexistant'), null);
  });

  test('ne met aucun numero de telephone dans le contexte', async () => {
    // L'assistant n'en a pas besoin pour repondre.
    const texte = aplati(await contexteAssistant(DS, 'cli-lait-demo', { metier: 'lait' }));
    assert.ok(!/\+212/.test(texte), 'un numero de telephone est present');
  });
});

describe('aucun chiffre invente', () => {
  test('porte la regle en toutes lettres', async () => {
    const c = await contexteAssistant(DS, 'cli-lait-demo', { metier: 'lait' });
    assert.match(c._regle, /Ne jamais citer de chiffre absent/);
  });

  test('les chiffres sont ceux que src/ai calcule', async () => {
    // Arrange
    const { insights, contexteSite } = await import('../src/views/viewModel.js');
    const ctx = await contexteSite(DS, 'cli-lait-demo');
    const ia = await insights(DS, ctx.equipement, { metier: 'lait', site: ctx.site });

    // Act
    const c = await contexteAssistant(DS, 'cli-lait-demo', { metier: 'lait' });

    // Assert
    assert.ok(c.ia.santeCompresseur.startsWith(String(ia.sante.score)));
    assert.equal(c.ia.faussesAlertesEvitees, ia.faussesAlertes.evitees);
    assert.ok(c.ia.energie.includes(String(ia.energie.excesDhMois)));
  });

  test('dit que la donnee manque au lieu d\'en inventer une', async () => {
    // Arrange : un adaptateur qui ne sait presque rien.
    const pauvre = creeDataService({
      clock: fixedClock('2026-12-13T00:00:00Z'),
      adapter: {
        init: async () => {},
        client: async () => ({ id: 'c1', nom: 'Client test', ville: 'Ville', metier: 'lait' }),
        sites: async () => [{ id: 's1', clientId: 'c1', nom: 'Site test' }],
        equipments: async () => [{ id: 'e1', siteId: 's1', nom: 'Équipement', plage: { min: 2, max: 4 }, cohorte: 'x' }],
        dernierReleve: async () => null,
        readings: async () => [],
        device: async () => null,
        energie: async () => [],
        cohorte: async () => [],
        incidents: async () => [],
        equipe: async () => [],
        politique: async () => null,
        rapport: async () => null
      }
    });

    // Act
    const c = await contexteAssistant(pauvre, 'c1', { metier: 'lait' });

    // Assert : aucune valeur plausible fabriquee.
    assert.equal(c.maintenant.temperature, INCONNU);
    assert.equal(c.maintenant.dansLaPlage, INCONNU);
    assert.equal(c.historique.conformiteBrutePct, INCONNU);
    assert.match(c.ia.santeCompresseur, /pas assez d'historique/);
  });

  test('ne contient plus le 99,6 % invente d\'avant', async () => {
    // Ce chiffre figurait en dur dans l'ancien contexte et ne venait
    // d'aucun calcul.
    const texte = aplati(await contexteAssistant(DS, 'cli-lait-demo', { metier: 'lait' }));
    assert.ok(!texte.includes('99,6'), 'le chiffre invente est revenu');
  });

  test('la conformite affiche bien les deux taux', async () => {
    const c = await contexteAssistant(DS, 'cli-lait-demo', { metier: 'lait' });
    assert.equal(typeof c.historique.conformiteBrutePct, 'number');
    assert.equal(typeof c.historique.conformiteHorsEvenementsPct, 'number');
  });
});

describe('honnetete du contexte', () => {
  test('les prix sont presentes comme des hypotheses', async () => {
    const c = await contexteAssistant(DS, 'cli-lait-demo', { metier: 'lait' });
    assert.equal(c.offre.hypothese, true);
  });

  test('la maturite dit qu\'aucun modele n\'est entraine', async () => {
    const c = await contexteAssistant(DS, 'cli-lait-demo', { metier: 'lait' });
    assert.match(c.ia.maturite, /pas de modèle entraîné/);
    assert.match(c.ia.maturite, /TRL 4-5/);
  });

  test('l\'estimation de duree de vie porte son avertissement', async () => {
    const c = await contexteAssistant(DS, 'cli-lait-demo', { metier: 'lait' });
    assert.match(c.ia.dureeDeVie, /ne mesure pas le produit/);
  });

  test('un metier sans produit suivi le dit, sans estimer quand meme', async () => {
    const c = await contexteAssistant(DS, 'cli-pharma-demo', { metier: 'pharma' });
    assert.match(c.ia.dureeDeVie, /pas d'estimation pour ce métier/);
  });

  test('le prix du kWh est annonce comme une hypothese', async () => {
    const c = await contexteAssistant(DS, 'cli-lait-demo', { metier: 'lait' });
    assert.match(c.ia.energie, /hypothèse/);
  });
});

describe('lisibilite', () => {
  test('les horaires sont une phrase, pas un objet', async () => {
    // Un objet brut donnerait « [object Object] » dans une reponse.
    for (const [id, m] of [['cli-lait-demo', 'lait'], ['cli-commerce-demo', 'commerce']]) {
      const c = await contexteAssistant(DS, id, { metier: m });
      assert.equal(typeof c.client.horaires, 'string');
      assert.ok(!c.client.horaires.includes('object'), c.client.horaires);
    }
  });

  test('les causes d\'exces portent leur part en pourcentage', async () => {
    const c = await contexteAssistant(DS, 'cli-lait-demo', { metier: 'lait' });
    for (const cause of c.ia.causesEnergie) {
      assert.doesNotMatch(cause, /undefined/, `cause mal formatee : ${cause}`);
      assert.match(cause, /\d+ %$/);
    }
  });

  test('l\'ordre d\'appel nomme les personnes, sans leurs numeros', async () => {
    const c = await contexteAssistant(DS, 'cli-lait-demo', { metier: 'lait' });
    assert.ok(c.equipe.ordreDAppel.length > 0);
    assert.ok(!aplati(c.equipe).includes('+212'));
  });
});
