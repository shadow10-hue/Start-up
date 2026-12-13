// Raqibe · ce que l'application a le droit de pretendre.
//
// Etape 17 du brief, et une regle qui vaut au-dela : « ne jamais annoncer
// un modele d'apprentissage profond entraine s'il n'y en a pas ».
//
// Ces tests ne verifient pas du code : ils verifient des promesses. Un
// texte marketing ajoute dans six mois doit les faire echouer.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MATURITE_IA, PRICING } from '../src/config.js';
import { AVERTISSEMENT, dureeDeVie } from '../src/ai/shelfLife.js';

const RACINE = fileURLToPath(new URL('..', import.meta.url));

/** Fichiers ou un texte visible par le client peut apparaitre. */
const VISIBLES = ['index.html', 'src/ui', 'src/views', 'manifest.webmanifest'];

const fichiers = (c) => {
  const abs = join(RACINE, c);
  let st;
  try { st = statSync(abs); } catch { return []; }
  if (st.isFile()) return [c];
  return readdirSync(abs).flatMap((n) => fichiers(`${c}/${n}`)).filter((f) => /\.(js|html|webmanifest)$/.test(f));
};

const texteVisible = () =>
  VISIBLES.flatMap(fichiers).map((f) => [f, readFileSync(join(RACINE, f), 'utf8')]);

describe('maturite de l\'IA', () => {
  test('la configuration dit qu\'aucun modele n\'est entraine', () => {
    // Si cela change un jour, ce doit etre un choix explicite, pas un
    // glissement de vocabulaire.
    assert.equal(MATURITE_IA.modeleEntraine, false);
    assert.equal(MATURITE_IA.trl, '4-5');
  });

  test('aucun texte visible ne promet un apprentissage profond', () => {
    // Arrange
    const interdits = [
      /deep learning/i,
      /apprentissage profond/i,
      /réseau de neurones/i,
      /reseau de neurones/i,
      // La negation est justement ce qu'on veut lire : on ne signale que
      // l'affirmation. « pas de modèle entraîné » doit passer.
      /(?<!pas de )(?<!aucun )modèle entraîné/i,
      /intelligence artificielle générale/i
    ];

    // Act
    const fautes = [];
    for (const [f, t] of texteVisible()) {
      for (const re of interdits) {
        const m = t.match(re);
        if (m) fautes.push(`${f} : « ${m[0]} »`);
      }
    }

    // Assert
    assert.deepEqual(fautes, [], 'promesse non tenable :\n  ' + fautes.join('\n  '));
  });

  test('le garde-fou distingue la promesse de la negation', () => {
    // Un test qui laisserait tout passer ne protegerait rien : on verifie
    // qu'il attrape une vraie promesse et laisse passer un dementi.
    const re = /(?<!pas de )(?<!aucun )modèle entraîné/i;

    assert.ok(!re.test('pas de modèle entraîné, prédiction après 6 mois'));
    assert.ok(!re.test('aucun modèle entraîné à ce jour'));
    assert.ok(re.test('notre modèle entraîné sur 10 ans de données'));
    assert.ok(re.test('Raqibe utilise un modèle entraîné'));
  });

  test('l\'ecran IA affiche le niveau de maturite', () => {
    // Arrange
    const html = readFileSync(join(RACINE, 'index.html'), 'utf8');

    // Assert : le bandeau existe et lit la configuration.
    assert.match(html, /bandeauMaturite/);
    assert.match(html, /MATURITE_IA/);
  });

  test('le bandeau n\'ecrit pas le TRL en dur', () => {
    // Arrange : un texte recopie finirait par mentir.
    const html = readFileSync(join(RACINE, 'index.html'), 'utf8');
    const bandeau = html.slice(html.indexOf('const bandeauMaturite'), html.indexOf('V.ia = () =>'));

    // Assert
    assert.ok(bandeau.includes('MATURITE_IA.trl'));
    assert.ok(!/TRL 4-5/.test(bandeau), 'le TRL doit venir de la configuration');
  });
});

describe('prix', () => {
  test('les offres sont marquees comme des hypotheses', () => {
    // Le brief : « les prix restent des hypotheses ». Un prix annonce ferme
    // serait un engagement commercial.
    assert.equal(PRICING.hypothese, true);
  });

  test('aucun texte visible ne presente un prix comme definitif', () => {
    // Arrange
    const interdits = [/prix (ferme|définitif|garanti)/i, /tarif garanti/i, /sans engagement/i];

    // Act
    const fautes = [];
    for (const [f, t] of texteVisible()) {
      for (const re of interdits) {
        const m = t.match(re);
        if (m) fautes.push(`${f} : « ${m[0]} »`);
      }
    }

    // Assert
    assert.deepEqual(fautes, []);
  });
});

describe('estimation de duree de vie', () => {
  test('tout resultat porte son avertissement', () => {
    // Arrange
    const serie = Array.from({ length: 60 }, (_, i) => ({
      equipmentId: 'eqp-x',
      ts: new Date(Date.parse('2026-11-01T00:00:00Z') + i * 300000).toISOString(),
      t1: 4
    }));

    // Act
    const r = dureeDeVie({ readings: serie });

    // Assert
    assert.equal(r.estimation, true);
    assert.equal(r.avertissement, AVERTISSEMENT);
  });

  test('l\'avertissement dit ce que l\'estimation ne fait pas', () => {
    assert.match(AVERTISSEMENT, /ne mesure pas/);
    assert.match(AVERTISSEMENT, /ne remplace ni une analyse/);
    assert.match(AVERTISSEMENT, /péremption/);
  });
});

describe('donnees personnelles', () => {
  test('les numeros de telephone sont factices', () => {
    // Arrange : le brief impose +212 6 00 00 00 xx.
    const users = JSON.parse(readFileSync(join(RACINE, 'data/fixtures/users.json'), 'utf8'));

    // Act & Assert
    for (const u of users) {
      assert.match(u.tel, /^\+212 6 00 00 00 \d{2}$/, `numero non factice : ${u.tel}`);
    }
  });

  test('aucun client de demonstration ne porte le nom du produit', () => {
    // Un client nomme d'apres son fournisseur ne ressemble a rien.
    const clients = JSON.parse(readFileSync(join(RACINE, 'data/fixtures/clients.json'), 'utf8'));
    for (const c of clients) {
      assert.doesNotMatch(c.nom, /raqibe?/i, `client nomme comme le produit : ${c.nom}`);
    }
  });
});

describe('darija', () => {
  test('reste marquee a faire relire', () => {
    // Le brief l'exige tant qu'un locuteur ne l'a pas validee.
    const readme = readFileSync(join(RACINE, 'README.md'), 'utf8');
    assert.match(readme, /relire|relecture/i);
  });
});
