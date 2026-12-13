// Raqibe · tests des briques de rendu.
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
  test('deux emblemes sur une page ne se marchent pas dessus', () => {
    // L'ancien embleme numerotait un clipPath : deux emblemes et le second
    // masque ecrasait le premier. Il n'y a plus de masque du tout, donc
    // deux rendus identiques sont le comportement correct.
    assert.equal(emblem(false), emblem(false));
    assert.ok(!emblem(false).includes('clipPath'));
  });

  test('l\'embleme porte la lettre de la marque, pas l\'ancienne', () => {
    // Il dessinait un « A » en montagne : c'etait le A d'Atlas.
    const e = emblem(true);
    assert.ok(e.includes('>R<'), 'la lettre doit etre un R');
    assert.match(e, /Reem Kufi/);
  });

  test('l\'embleme garde les orbites vermillon de la marque', () => {
    assert.ok((emblem(true).match(/#E63C0D/g) || []).length >= 2);
  });

  test('la version sombre et la version claire different', () => {
    assert.notEqual(emblem(true), emblem(false));
  });

  test('le logotype porte son nom pour les lecteurs d\'ecran', () => {
    assert.match(wordmark(), /aria-label="RAQIBE"/);
  });

  test('ce qui est lu a voix haute est ce qui est dessine', () => {
    // Apres le renommage, l'aria-label disait RAQIBE alors que les traces
    // dessinaient encore ATLAS. Le logotype utilise maintenant du vrai
    // texte : les deux ne peuvent plus diverger.
    const w = wordmark();
    assert.ok(w.includes('>RAQIBE<'), 'le nom doit etre du texte, pas un trace');
    assert.match(w, /aria-label="RAQIBE"/);
  });

  test('utilise la police de marque, avec une solution de repli', () => {
    const w = wordmark();
    assert.match(w, /Reem Kufi/);
    assert.match(w, /sans-serif/);
  });

  test('fige sa chasse pour ne pas faire sauter la mise en page', () => {
    // Avant que la police distante soit chargee, le logo doit garder sa
    // largeur.
    assert.match(wordmark(), /textLength="\d+"/);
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

describe('store · migration du renommage', () => {
  /** Faux localStorage, pour tester sans navigateur. */
  const faitStockage = (initial = {}) => {
    const d = { ...initial };
    return {
      getItem: (k) => (k in d ? d[k] : null),
      setItem: (k, v) => { d[k] = String(v); },
      removeItem: (k) => { delete d[k]; },
      _contenu: () => d
    };
  };

  test('recupere une valeur ecrite sous l\'ancien prefixe', async () => {
    // Arrange : une personne qui avait installe le prototype « Atlas ».
    globalThis.localStorage = faitStockage({ 'atlas-lang': '"fr"' });
    const { store } = await import('../src/ui/dom.js?migration1');

    // Act
    const lang = store.get('lang', 'ar');

    // Assert : sans cela, elle perdrait sa langue au renommage.
    assert.equal(lang, 'fr');
  });

  test('recopie sous le nouveau prefixe et oublie l\'ancien', async () => {
    // Arrange
    const s = faitStockage({ 'atlas-logged': 'true' });
    globalThis.localStorage = s;
    const { store } = await import('../src/ui/dom.js?migration2');

    // Act
    store.get('logged', false);

    // Assert
    assert.equal(s._contenu()['raqibe-logged'], 'true');
    assert.equal(s._contenu()['atlas-logged'], undefined);
  });

  test('prefere la valeur courante a l\'ancienne', async () => {
    // Arrange : les deux existent, la nouvelle fait foi.
    globalThis.localStorage = faitStockage({
      'atlas-lang': '"fr"',
      'raqibe-lang': '"ar"'
    });
    const { store } = await import('../src/ui/dom.js?migration3');

    // Act & Assert
    assert.equal(store.get('lang', 'en'), 'ar');
  });

  test('rend la valeur par defaut quand rien n\'est stocke', async () => {
    globalThis.localStorage = faitStockage();
    const { store } = await import('../src/ui/dom.js?migration4');
    assert.equal(store.get('lang', 'ar'), 'ar');
  });

  test('ne plante pas si le stockage est refuse', async () => {
    // Arrange : navigation privee, quota plein.
    globalThis.localStorage = {
      getItem: () => { throw new Error('refuse'); },
      setItem: () => { throw new Error('refuse'); },
      removeItem: () => {}
    };
    const { store } = await import('../src/ui/dom.js?migration5');

    // Act & Assert : l'app doit continuer avec ses valeurs par defaut.
    assert.equal(store.get('lang', 'ar'), 'ar');
    assert.doesNotThrow(() => store.set('lang', 'fr'));
  });

  test('ne plante pas sur une valeur stockee illisible', async () => {
    globalThis.localStorage = faitStockage({ 'raqibe-done': 'pas du json{' });
    const { store } = await import('../src/ui/dom.js?migration6');
    assert.deepEqual(store.get('done', { inc: 0 }), { inc: 0 });
  });
});

describe('store · chaine des renommages', () => {
  const faitStockage = (initial = {}) => {
    const d = { ...initial };
    return {
      getItem: (k) => (k in d ? d[k] : null),
      setItem: (k, v) => { d[k] = String(v); },
      removeItem: (k) => { delete d[k]; },
      _contenu: () => d
    };
  };

  test('recupere une valeur laissee par la version Raqib', async () => {
    // Arrange : la marque a change deux fois. Quelqu'un installe pendant la
    // periode « Raqib » ne doit pas reperdre son compte.
    globalThis.localStorage = faitStockage({ 'raqib-lang': '"fr"' });
    const { store } = await import('../src/ui/dom.js?chaine1');

    // Act & Assert
    assert.equal(store.get('lang', 'ar'), 'fr');
  });

  test('recupere encore une valeur de la toute premiere version', async () => {
    globalThis.localStorage = faitStockage({ 'atlas-lang': '"en"' });
    const { store } = await import('../src/ui/dom.js?chaine2');
    assert.equal(store.get('lang', 'ar'), 'en');
  });

  test('prefere le prefixe le plus recent quand plusieurs existent', async () => {
    // Arrange : les trois generations coexistent.
    globalThis.localStorage = faitStockage({
      'atlas-lang': '"en"',
      'raqib-lang': '"fr"'
    });
    const { store } = await import('../src/ui/dom.js?chaine3');

    // Act & Assert : raqib- est plus recent qu'atlas-.
    assert.equal(store.get('lang', 'ar'), 'fr');
  });

  test('efface l\'ancienne cle apres l\'avoir recopiee', async () => {
    // Arrange
    const s = faitStockage({ 'raqib-logged': 'true' });
    globalThis.localStorage = s;
    const { store } = await import('../src/ui/dom.js?chaine4');

    // Act
    store.get('logged', false);

    // Assert
    assert.equal(s._contenu()['raqibe-logged'], 'true');
    assert.equal(s._contenu()['raqib-logged'], undefined);
  });
});
