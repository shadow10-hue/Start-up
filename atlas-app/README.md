# Atlas · application du gérant (prototype)

Prototype mobile (PWA) de la surveillance de la chaîne du froid.
Sans dépendance : aucun `npm install` n'est nécessaire pour lancer l'application.

## Lancer

L'application utilise un module ES (`type="module"`), qui est bloqué par le
protocole `file://`. Il faut donc la **servir**, pas l'ouvrir directement :

```bash
python -m http.server 8000
# puis http://localhost:8000
```

Ou la publier sur GitHub Pages.
Sur téléphone : menu du navigateur → « Ajouter à l'écran d'accueil ».

## Tester

```bash
npm test     # node --test, 22 tests, aucune dépendance (Node 18+)
```

- `tests/escalade.test.js` : ordre des appels, absence de réponse,
  relances, prise en charge, fermeture signée, non-mutation de l'état.
- `tests/echappement.test.js` : une charge utile HTML injectée dans
  l'interface doit ressortir inerte.

## Structure

| Fichier | Rôle |
|---|---|
| `index.html` | Interface complète (HTML, CSS, vues) |
| `src/escalade.js` | Machine d'escalade : fonctions pures, testables |
| `tests/escalade.test.js` | Tests de la machine d'escalade |
| `tests/echappement.test.js` | Tests d'échappement HTML (anti-XSS) |
| `sw.js` | Service worker : l'app s'ouvre hors ligne |
| `manifest.webmanifest` | Installation sur l'écran d'accueil |
| `icons/` | Icônes générées (192, 512, maskable, Apple) |
| `logo/`, `captures/` | Logos source et captures d'écran |

## Contenu

- Inscription en 7 étapes (téléphone ou email + code).
- Accueil avec jauge, alertes en darija, en français ou en anglais.
- **Onglet Solutions : 9 modules** (surveiller, prévenir, agir, prouver),
  classés selon le métier du client.
- **Multi-métiers** : centre de collecte de lait, restaurant, pharmacie,
  entrepôt, transport frigorifique, supermarché / boucherie / poissonnerie.
- Escalade : gérant → gardien → frigoriste → laiterie.
- Fermeture de l'incident avec sa cause, rapport, réglages.
- Mode démo : appui long sur le logo, ou Réglages → Mode démo.

## Couleurs

Deep Indigo `#142950` · Stone Grey `#B9BEC8` · Vermilion `#E63C0D`

## Sécurité

L'interface est construite par concaténation de chaînes puis `innerHTML`.
Toute valeur venant de l'extérieur (saisie du client, demain réponse du
serveur) **doit** passer par `esc()` avant d'être insérée. C'est vérifié
par `tests/echappement.test.js`.

## Limites

Prototype : pas de serveur, pas de vrais appels ni SMS. Les données restent
sur le téléphone. Prix en hypothèse. La darija est à faire relire.

Le service worker met la coquille en cache : il faut incrémenter `VERSION`
dans `sw.js` à chaque livraison, sinon les anciens fichiers restent servis.

Les icônes de `icons/` sont générées depuis `logo/atlas_emblem_transparent.png`,
dont le traitement (bleu glacier) diffère de l'emblème vectoriel dessiné dans
`index.html` (vermillon). À harmoniser avant la mise en production.
