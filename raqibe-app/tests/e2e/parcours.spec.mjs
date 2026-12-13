// Raqibe · parcours de bout en bout, les six metiers.
//
// Critere d'acceptation n° 5 : cliquer chaque bouton de chaque ecran, pour
// les six metiers, sans une seule erreur de console.
//
// Ce test ne verifie pas que l'interface est jolie. Il verifie qu'aucun
// chemin ne casse — y compris ceux qu'on ne regarde jamais a la main.
//
// Lancement :
//   python -m http.server 8099     (depuis raqibe-app/)
//   node --test tests/e2e/parcours.spec.mjs

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const BASE = process.env.RAQIBE_E2E_URL ?? 'http://127.0.0.1:8099/index.html';

/** Les six metiers du jeu de donnees. */
const METIERS = ['lait', 'resto', 'pharma', 'commerce', 'entrepot', 'camion'];

/** Ecrans accessibles une fois connecte. */
const ECRANS = ['home', 'alert', 'ia', 'chat', 'report', 'settings', 'sol', 'parc'];

/**
 * Erreurs de console tolerees : celles qui ne viennent pas du code de
 * l'app. La liste doit rester courte et justifiee, sinon le test ne
 * prouve plus rien.
 */
const TOLEREES = [
  /favicon/i,                       // icone absente en developpement
  /manifest/i,                      // le manifeste PWA n'est pas servi en test
  /fonts\.(googleapis|gstatic)/i    // polices distantes, hors ligne en CI
];

const estToleree = (texte) => TOLEREES.some((re) => re.test(texte));

let navigateur;
before(async () => { navigateur = await chromium.launch(); });
after(async () => { if (navigateur) await navigateur.close(); });

/**
 * Ouvre une page neuve, deja connectee sur un metier, et collecte les
 * erreurs de console.
 */
const ouvre = async (metier) => {
  const ctx = await navigateur.newContext();
  const page = await ctx.newPage();
  const erreurs = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !estToleree(m.text())) erreurs.push(m.text());
  });
  page.on('pageerror', (e) => {
    if (!estToleree(e.message)) erreurs.push('pageerror: ' + e.message);
  });

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  // Connexion directe : le parcours d'inscription est teste a part.
  await page.evaluate((m) => {
    localStorage.setItem('raqibe-logged', 'true');
    localStorage.setItem('raqibe-profile', JSON.stringify({ cat: m }));
  }, metier);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  return { ctx, page, erreurs };
};

/** Clique tous les boutons visibles de l'ecran courant, un par un. */
const cliqueTout = async (page, erreurs) => {
  const actions = await page.$$eval('[data-a]', (els) =>
    [...new Set(els.map((e) => e.getAttribute('data-a')))]);

  for (const a of actions) {
    // On evite ce qui sort de l'app ou efface tout : ce sont des actions
    // destructrices, testees separement et volontairement.
    if (/^(wipe|logout|reset|share)/.test(a)) continue;
    const cible = await page.$(`[data-a="${a.replace(/"/g, '\\"')}"]`);
    if (!cible) continue;
    try {
      await cible.click({ timeout: 1500, force: true });
      await page.waitForTimeout(40);
    } catch {
      // Un bouton devenu invisible apres un rendu n'est pas une erreur :
      // ce qui compte, c'est qu'aucune erreur de console ne soit apparue.
    }
  }
  return actions.length;
};

describe('CRITÈRE 5 · tous les ecrans, les six metiers', () => {
  for (const metier of METIERS) {
    test(`${metier} · chaque ecran s'affiche sans erreur de console`, async () => {
      // Arrange
      const { ctx, page, erreurs } = await ouvre(metier);

      try {
        // Act : on passe par chaque ecran.
        for (const ecran of ECRANS) {
          await page.evaluate((e) => window.__raqibeTest.act('go:' + e), ecran);
          await page.waitForTimeout(80);
          const contenu = await page.$eval('#app', (el) => el.innerHTML.length);

          // Assert : l'ecran rend quelque chose.
          assert.ok(contenu > 50, `l'ecran « ${ecran} » est vide pour ${metier}`);
        }

        // Assert
        assert.deepEqual(erreurs, [], `erreurs console pour ${metier}`);
      } finally {
        await ctx.close();
      }
    });

    test(`${metier} · tous les boutons cliquables, sans erreur`, async () => {
      // Arrange
      const { ctx, page, erreurs } = await ouvre(metier);

      try {
        let total = 0;
        // Act
        for (const ecran of ECRANS) {
          await page.evaluate((e) => window.__raqibeTest.act('go:' + e), ecran);
          await page.waitForTimeout(60);
          total += await cliqueTout(page, erreurs);
        }

        // Assert
        assert.ok(total > 20, `seulement ${total} boutons vus pour ${metier}`);
        assert.deepEqual(erreurs, [], `erreurs console pour ${metier}`);
      } finally {
        await ctx.close();
      }
    });
  }
});

describe('parcours d\'inscription', () => {
  test('les sept etapes s\'enchainent sans erreur', async () => {
    // Arrange
    const ctx = await navigateur.newContext();
    const page = await ctx.newPage();
    const erreurs = [];
    page.on('console', (m) => {
      if (m.type() === 'error' && !estToleree(m.text())) erreurs.push(m.text());
    });
    page.on('pageerror', (e) => {
      if (!estToleree(e.message)) erreurs.push('pageerror: ' + e.message);
    });

    try {
      await page.goto(BASE, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(300);

      // Act
      await page.click('[data-a="obstart"]');
      await page.waitForTimeout(150);
      for (let i = 0; i < 7; i += 1) {
        await cliqueTout(page, erreurs);
        await page.waitForTimeout(60);
      }

      // Assert
      assert.deepEqual(erreurs, []);
    } finally {
      await ctx.close();
    }
  });

  test('les six metiers sont proposes a l\'inscription', async () => {
    // Arrange : commerce manquait au catalogue alors que les donnees le
    // connaissaient — une superette ne pouvait pas creer de compte.
    const ctx = await navigateur.newContext();
    const page = await ctx.newPage();

    try {
      await page.goto(BASE, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(300);

      // Act
      const cats = await page.evaluate(() => window.__raqibeTest?.CAT ?? []);

      // Assert : si le point d'observation n'existe pas, on verifie par les
      // boutons de changement de metier dans les reglages.
      if (cats.length > 0) {
        assert.deepEqual(cats.sort(), [...METIERS].sort());
      } else {
        await page.evaluate(() => {
          localStorage.setItem('raqibe-logged', 'true');
          localStorage.setItem('raqibe-profile', JSON.stringify({ cat: 'lait' }));
        });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.evaluate(() => window.__raqibeTest.act('go:settings'));
        await page.waitForTimeout(150);
        const vus = await page.$$eval('[data-a^="sector:"]', (els) =>
          els.map((e) => e.getAttribute('data-a').split(':')[1]));
        assert.deepEqual(vus.sort(), [...METIERS].sort());
      }
    } finally {
      await ctx.close();
    }
  });
});
