// Raqibe · interdiction des chiffres metier en dur dans l'interface.
//
// Critere d'acceptation n° 4. La regle d'or du projet : aucune valeur metier
// ne doit rester ecrite dans un gabarit. Les temperatures, les dirhams, les
// pourcentages et les durees doivent venir de DataService ou de src/ai/.
//
// Ce test echoue tant que le rebranding n'est pas fini. C'est voulu : il
// mesure le travail restant au lieu de le declarer fait.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath, pas .pathname : sous Windows le chemin contient un espace
// (« START UP ») encode en %20, et readdirSync ne le retrouvait pas.
const RACINE = fileURLToPath(new URL('..', import.meta.url));

/** Fichiers d'interface a surveiller. Le reste du code a le droit de calculer. */
const SURVEILLES = ['src/ui', 'src/views', 'index.html'];

/**
 * Motifs d'un chiffre metier ecrit a la main.
 * Chacun vise une unite que le client lit a l'ecran et qui doit etre mesuree.
 */
const MOTIFS = Object.freeze([
  { cle: 'temperature', re: /(?<![\w.])-?\d+([.,]\d+)?\s*°\s*C/g, quoi: 'une temperature' },
  { cle: 'dirhams', re: /(?<![\w.])\d[\d  ]*\s*DH/g, quoi: 'un montant en dirhams' },
  { cle: 'pourcentage', re: /(?<![\w.])\d+([.,]\d+)?\s*%/g, quoi: 'un pourcentage' },
  { cle: 'duree', re: /(?<![\w.])\d+\s*(min|h)\s*\d*(?![\w-])/g, quoi: 'une duree' },
  { cle: 'litres', re: /(?<![\w.])\d[\d  ]*\s*L(?![\w])/g, quoi: 'un volume en litres' },
  { cle: 'score', re: /\b\d{1,3}\s*(sur|\/)\s*100\b/g, quoi: 'un score sur 100' }
]);

/**
 * Liste blanche explicite, demandee par le brief : les libelles et les unites
 * nues ne sont pas des chiffres metier. Chaque entree doit etre justifiable
 * a l'oral devant un jury, sinon elle n'a rien a faire ici.
 */
const LISTE_BLANCHE = Object.freeze([
  // Unites seules, sans valeur : ce sont des etiquettes.
  /^°\s*C$/,
  /^DH$/,
  /^%$/,
  // Hypotheses de prix, affichees comme telles (brief : « les prix restent
  // des hypotheses »). Elles vivent dans src/config.js, pas dans un gabarit.
  /PRICING\./,
  /config\.js/,
  // Geometrie SVG : coordonnees, rayons, epaisseurs de trait. Ce ne sont pas
  // des chiffres metier, ce sont des pixels.
  /viewBox|stroke-width|font-size|r="|cx="|cy="|width="|height="|d="M/,
  // Mise en page : un pourcentage CSS est une largeur, pas un resultat. Un
  // `%` metier s'affiche dans du texte, pas dans une declaration de style.
  /(width|height|top|left|right|bottom|inset|flex|translate|transform|background|gradient|stop-color|offset|opacity|size|basis|margin|padding|radius)\s*[:(]/i,
  /\d+(\.\d+)?%\s*[,)]/,
  // Unites CSS de temps : une transition de 180ms n'est pas une duree metier.
  /\d+m?s\b.*(transition|animation|ease|cubic-bezier|steps)/i,
  /(transition|animation)[^;]*\d/i
]);

/** Parcourt un dossier et rend les fichiers d'interface. */
const fichiers = (chemin) => {
  const abs = join(RACINE, chemin);
  let st;
  try { st = statSync(abs); } catch { return []; }
  if (st.isFile()) return [chemin];
  return readdirSync(abs).flatMap((n) => fichiers(join(chemin, n).replace(/\\/g, '/')))
    .filter((f) => /\.(js|html)$/.test(f));
};

/** Vrai si la ligne est couverte par la liste blanche. */
const blanchie = (ligne) => LISTE_BLANCHE.some((re) => re.test(ligne));

/**
 * Releve les chiffres metier en dur d'un fichier.
 * @returns {{fichier: string, ligne: number, quoi: string, extrait: string}[]}
 */
export const releve = (fichier) => {
  const texte = readFileSync(join(RACINE, fichier), 'utf8');
  const trouves = [];
  texte.split('\n').forEach((ligne, i) => {
    if (blanchie(ligne)) return;
    for (const m of MOTIFS) {
      const hits = ligne.match(new RegExp(m.re.source, 'g'));
      if (!hits) continue;
      for (const hit of hits) {
        if (blanchie(hit)) continue;
        trouves.push({ fichier, ligne: i + 1, quoi: m.quoi, extrait: hit.trim() });
      }
    }
  });
  return trouves;
};

describe('aucun chiffre metier en dur dans l\'interface', () => {
  const cibles = SURVEILLES.flatMap(fichiers);

  test('il y a bien des fichiers d\'interface a surveiller', () => {
    // Un test qui ne regarde rien passe toujours : on verifie qu'il regarde.
    assert.ok(cibles.length > 0, 'aucun fichier d\'interface trouve');
  });

  test('les briques de rendu ne contiennent aucun chiffre metier', () => {
    // Arrange : src/ui/ est deja rebrande, il doit etre propre.
    const fautes = cibles.filter((f) => f.startsWith('src/ui')).flatMap(releve);

    // Assert
    assert.deepEqual(
      fautes,
      [],
      'chiffres metier en dur :\n' + fautes.map((f) => `  ${f.fichier}:${f.ligne} — ${f.quoi} « ${f.extrait} »`).join('\n')
    );
  });

  test('les vues ne contiennent aucun chiffre metier', () => {
    // Arrange : src/views/ se remplit vue par vue, deja rebrandee.
    const fautes = cibles.filter((f) => f.startsWith('src/views')).flatMap(releve);

    // Assert
    assert.deepEqual(
      fautes,
      [],
      'chiffres metier en dur :\n' + fautes.map((f) => `  ${f.fichier}:${f.ligne} — ${f.quoi} « ${f.extrait} »`).join('\n')
    );
  });

  // Le gros du rebranding reste a faire dans index.html. Plutot que de
  // desactiver le test — ce qui reviendrait a ne rien mesurer — on fige le
  // reste a faire : il ne doit que diminuer. Toute nouvelle valeur en dur
  // fait echouer la suite immediatement.
  test('le reste a faire dans index.html ne remonte jamais', () => {
    // Arrange : le plafond descend a chaque etape, jamais l'inverse.
    //   186 — apres extraction du CSS, des icones et du logo
    //   176 — apres le passage de l'assistant a DataService
    const PLAFOND = 176;

    // Act
    const fautes = cibles.filter((f) => f === 'index.html').flatMap(releve);

    // Assert
    assert.ok(
      fautes.length <= PLAFOND,
      `${fautes.length} chiffres metier en dur, plafond ${PLAFOND}. `
      + 'Une valeur a ete ajoutee a la main au lieu d\'etre calculee.'
    );
  });
});

describe('le detecteur lui-meme', () => {
  test('la liste blanche ne laisse pas passer une valeur chiffree', () => {
    // Arrange : l'unite nue est blanchie, la valeur ne doit pas l'etre.
    assert.ok(blanchie('°C'), 'l\'unite seule est un libelle');
    assert.ok(!blanchie('il fait 8,6 °C'), 'une valeur chiffree doit etre vue');
  });

  test('reconnait chaque unite surveillee', () => {
    // Arrange
    const cas = [
      ['la plage est 2 a 4 °C', 'une temperature'],
      ['vous perdez 81 DH par mois', 'un montant en dirhams'],
      ['18 % d\'electricite en trop', 'un pourcentage'],
      ['retour en 45 min', 'une duree'],
      ['1800 L sauves', 'un volume en litres'],
      ['sante 62 sur 100', 'un score sur 100']
    ];

    // Act & Assert
    for (const [ligne, attendu] of cas) {
      const vus = MOTIFS.filter((m) => new RegExp(m.re.source, 'g').test(ligne)).map((m) => m.quoi);
      assert.ok(vus.includes(attendu), `« ${ligne} » devrait signaler ${attendu}, vu : ${vus.join(', ') || 'rien'}`);
    }
  });

  test('ne signale pas la geometrie des SVG', () => {
    assert.ok(blanchie('<circle cx="110" cy="108" r="88"/>'));
    assert.ok(blanchie('stroke-width="14"'));
  });
});
