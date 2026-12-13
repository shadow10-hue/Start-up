// Atlas · tests des briques de rendu.
//
// Deux choses comptent ici : que l'echappement HTML tienne (c'est la defense
// contre l'injection), et que la jauge et la courbe prennent bien leur plage
// et leur serie en parametres plutot que de les avoir en dur.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { esc, ic, P } from '../src/ui/dom.js';
import { gauge, spark, emblem, wordmark, mcard, polar, arc } from '../src/ui/brand.js';

describe('esc', () => {
  test('neutralise les caracteres qui ouvrent une balise', () => {
    // Arrange
    const charge = '<script>alert(1)</script>';

    // Act
    const sortie = esc(charge);

    // Assert
    assert.equal(sortie, '&lt;script&gt;alert(1)&lt;/script&gt;');
    assert.ok(!sortie.includes('<'));
  });

  test('neutralise les guillemets qui cassent un attribut', () => {
    assert.equal(esc('" onerror="x'), '&quot; onerror=&quot;x');
    assert.equal(esc("' onload='x"), '&#39; onload=&#39;x');
  });

  test('echappe l\'esperluette en premier, sans double echappement visible', () => {
    // Arrange & Act
    const sortie = esc('&lt;');

    // Assert : une valeur deja echappee reste lisible, pas interpretee.
    assert.equal(sortie, '&amp;lt;');
  });

  test('rend une chaine vide pour null et undefined', () => {
    assert.equal(esc(null), '');
    assert.equal(esc(undefined), '');
  });

  test('accepte les nombres sans planter', () => {
    assert.equal(esc(3.4), '3.4');
    assert.equal(esc(0), '0');
  });
});

describe('ic', () => {
  test('rend une icone connue et la marque invisible aux lecteurs d\'ecran', () => {
    // Act
    const svg = ic('thermo');

    // Assert
    assert.match(svg, /^<svg class="ic /);
    assert.match(svg, /aria-hidden="true"/);
    assert.ok(svg.includes(P.thermo));
  });

  test('ajoute la classe demandee', () => {
    assert.match(ic('bolt', 'ic-s'), /class="ic ic-s"/);
  });
});

describe('gauge', () => {
  test('prend sa plage en parametre au lieu de la coder en dur', () => {
    // Arrange : une pharmacie travaille en 2 a 8 °C, pas en 2 a 4.
    const pharma = gauge(5, false, { min: 2, max: 8 });

    // Assert
    assert.ok(pharma.includes('>8°<'), 'la borne haute de la plage doit etre affichee');
    assert.ok(pharma.includes('>2°<'));
  });

  test('affiche une plage differente pour un autre metier', () => {
    // Act
    const resto = gauge(3, false, { min: 0, max: 4 });

    // Assert
    assert.ok(resto.includes('>0°<'));
    assert.ok(!resto.includes('>8°<'));
  });

  test('survit a une valeur absente : le boitier peut etre muet', () => {
    // Act
    const muet = gauge(null, false, { min: 2, max: 4 });

    // Assert : pas d'aiguille, mais un cadran quand meme.
    assert.match(muet, /^<svg class="gauge"/);
    assert.ok(!muet.includes('<circle'), 'pas de point de mesure sans mesure');
  });

  test('colore l\'aiguille en vermillon quand c\'est mauvais', () => {
    assert.ok(gauge(9, true, { min: 2, max: 4 }).includes('#E63C0D'));
  });
});

describe('spark', () => {
  const plage = { min: 2, max: 4 };

  test('prend sa serie en parametre au lieu d\'une courbe figee', () => {
    // Arrange : deux series differentes.
    const a = spark([3, 3.1, 3.2], plage);
    const b = spark([3, 3.1, 3.9], plage);

    // Assert
    assert.notEqual(a, b, 'deux series differentes doivent donner deux courbes');
  });

  test('ne trace aucun segment d\'ecart sur une serie dans la plage', () => {
    // Act
    const sain = spark([3.1, 3.0, 3.2, 3.4, 3.3], plage);

    // Assert
    assert.ok(!sain.includes('#E63C0D'));
  });

  test('trace le segment d\'ecart quand la serie sort de la plage', () => {
    // Act
    const chaud = spark([3.1, 3.0, 3.2, 4.6, 6.8, 8.2], plage);

    // Assert
    assert.ok(chaud.includes('#E63C0D'));
  });

  test('trouve le debut de l\'ecart au lieu de supposer un index fixe', () => {
    // Arrange : l'ecart commence tot, pas a l'avant-dernier point.
    const tot = spark([3.0, 5.5, 6.0, 6.5, 7.0, 7.5], plage);
    const tard = spark([3.0, 3.1, 3.2, 3.3, 3.4, 7.5], plage);

    // Assert : les deux reperent un ecart, mais pas au meme endroit.
    assert.ok(tot.includes('#E63C0D'));
    assert.ok(tard.includes('#E63C0D'));
    assert.notEqual(tot, tard);
  });

  test('detecte aussi un ecart vers le bas, pas seulement vers le haut', () => {
    // Arrange : un produit gele est aussi un incident.
    const gele = spark([3.0, 2.5, 1.0, 0.2], plage);

    // Assert
    assert.ok(gele.includes('#E63C0D'));
  });

  test('place le dernier point de la serie, quelle que soit sa longueur', () => {
    // Act : trois longueurs differentes doivent toutes rendre un SVG valide.
    for (const n of [2, 5, 24, 100]) {
      const serie = Array.from({ length: n }, (_, i) => 3 + (i % 3) * 0.1);

      // Assert
      assert.match(spark(serie, plage), /<\/svg>$/, `serie de ${n} points`);
    }
  });
});

describe('emblem et wordmark', () => {
  test('chaque embleme a un identifiant de masque unique', () => {
    // Arrange & Act : deux emblemes sur la meme page.
    const a = emblem(false);
    const b = emblem(false);

    // Assert : sinon le second masque ecrase le premier.
    const idDe = (s) => s.match(/clipPath id="(ac\d+)"/)[1];
    assert.notEqual(idDe(a), idDe(b));
  });

  test('la version sombre et la version claire different', () => {
    assert.notEqual(emblem(true), emblem(false));
  });

  test('le logotype porte son nom pour les lecteurs d\'ecran', () => {
    assert.match(wordmark(), /aria-label="ATLAS"/);
  });
});

describe('mcard', () => {
  test('echappe le libelle et la valeur recus', () => {
    // Act
    const carte = mcard('bolt', esc('<b>x'), esc('"y'), false);

    // Assert
    assert.ok(!carte.includes('<b>x'));
    assert.ok(carte.includes('&lt;b&gt;x'));
  });

  test('marque la carte en defaut quand on le demande', () => {
    assert.match(mcard('bolt', 'a', 'b', true), /class="mcard bad"/);
    assert.match(mcard('bolt', 'a', 'b', false), /class="mcard"/);
  });
});

describe('polar et arc', () => {
  test('polar place un point sur le cercle au bon rayon', () => {
    // Act
    const [x, y] = polar(0, 0, 10, 0);

    // Assert
    assert.equal(Math.round(x), 10);
    assert.equal(Math.round(y), 0);
  });

  test('arc bascule le drapeau grand-arc au-dela d\'un demi-tour', () => {
    // Arrange & Act
    const petit = arc(0, 0, 10, 0, Math.PI / 2);
    const grand = arc(0, 0, 10, 0, Math.PI * 1.5);

    // Assert
    assert.match(petit, / 0 1 /);
    assert.match(grand, / 1 1 /);
  });
});
