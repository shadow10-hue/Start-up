# Raqibe · application du gérant (prototype)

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

**Servie par le serveur MVP.** Le serveur Raqibe (`../MVP`) sert aussi l'app,
avec une CSP stricte :

```bash
cd ../MVP
python server.py --demo        # puis http://127.0.0.1:8765/raqibe/
```

L'écran principal fonctionne aujourd'hui sur la couche de données simulées
(`src/data/`). Il n'est **pas encore branché** sur l'API du serveur : les
modules `src/serveur.js` (lecture de `/api/state`) et `src/regles.js` (règles
par métier) sont prêts et testés, le branchement est à refaire sur
`DataService` / `ApiAdapter`.

Sur téléphone : menu du navigateur → « Ajouter à l'écran d'accueil ».

## Tester

```bash
npm test     # node --test, 40 tests, aucune dépendance (Node 18+)
```

- `tests/escalade.test.js` : ordre des appels, absence de réponse,
  relances, prise en charge, fermeture signée, non-mutation de l'état.
- `tests/regles.test.js` : porte ouverte, temps hors plage cumulé sur
  24 h, seuils et règles par métier.
- `tests/serveur.test.js` : lecture de `/api/state`, droits
  d'acquittement, heure du Maroc, format du code.
- `tests/echappement.test.js` : une charge utile HTML injectée dans
  l'interface (saisie ou réponse du serveur) doit ressortir inerte ; la
  laiterie ne voit pas le bouton d'acquittement ; chaque écran simulé
  porte le bandeau « Valeurs simulées ».

## Structure

| Fichier | Rôle |
|---|---|
| `index.html` | Interface complète (HTML, CSS, vues) |
| `src/escalade.js` | Machine d'escalade : fonctions pures, testables |
| `src/regles.js` | Seuils et règles par métier (porte, hors plage) |
| `src/serveur.js` | Lecture de l'état du serveur Raqibe (prêt, pas encore branché sur l'écran) |
| `tests/*.test.js` | Tests (escalade, règles, serveur, échappement) |
| `sw.js` | Service worker : l'app s'ouvre hors ligne |
| `manifest.webmanifest` | Installation sur l'écran d'accueil |
| `icons/` | Icônes générées depuis l'emblème vectoriel (indigo et vermillon) |
| `logo/`, `captures/` | Logos source et captures d'écran |

## Contenu

Cinq onglets : **Accueil, Alertes, IA, Assistant, Rapport**.

- Inscription en 7 étapes (téléphone ou email + code).
- Accueil avec jauge, alertes en darija, en français ou en anglais.
- **IA** : prévision à 60 min (courbe en pointillés, alerte anticipée),
  santé du compresseur expliquée, fausses alertes évitées, excès
  d'électricité et sa cause, analyse selon le métier.
- **Assistant** : répond avec les données du client. Sur claude.ai, les
  réponses sont générées par Claude ; ouvert en local, ce sont des
  réponses de démonstration (badge « démo »).
- Alertes, messages et plages propres à chaque métier (`src/regles.js`) :
  porte ouverte au-delà de 2 min (lait, pharmacie), 5 min (restaurant,
  commerce, camion) ou 10 min (entrepôt) ; temps hors plage cumulé sur
  24 h. Seuils à confirmer avec chaque client.
- Écrans IA, Solutions, assistant, laiterie, installateur et parc : valeurs
  simulées, signalées par un bandeau.
- Métiers : collecte de lait, restaurant, pharmacie, entrepôt, transport
  frigorifique, supermarché / boucherie / poissonnerie.
- Escalade : gérant → gardien → frigoriste → laiterie.
- Réglages → Autres espaces : laiterie (réseau), installateur (pose),
  admin (parc).
- Mode démo : appui long sur le logo, ou Réglages → Mode démo.

## Couleurs

Deep Indigo `#142950` · Cyan glacier `#A5F2F3` · Stone Grey `#B9BEC8` · Vermilion `#E63C0D` (alertes)

## Sécurité

L'interface est construite par concaténation de chaînes puis `innerHTML`.
Toute valeur venant de l'extérieur (saisie du client, réponse de
l'assistant, demain réponse du serveur) **doit** passer par `esc()` avant
d'être insérée. C'est vérifié par `tests/echappement.test.js`.

Servie par le serveur MVP : CSP stricte (le script inline
n'est autorisé que par son empreinte SHA-256), cookie de session HttpOnly,
jeton anti-CSRF gardé en mémoire seulement, et le service worker ne met
jamais en cache les réponses de `/api/`. Le serveur recalcule l'empreinte du
script et du style inline d'`index.html` à chaque envoi de la page : ne pas
ajouter de gestionnaire `onclick=` ni de second `<script>` inline.

L'assistant n'embarque **aucune clé d'API** : il détecte `window.claude`,
disponible seulement sur claude.ai, et retombe sinon sur des réponses de
démonstration locales. Aucun appel réseau sortant.

## Limites

Prototype : boîtier simulé, pas de vrais appels ni SMS (les messages sont
rédigés et journalisés par le serveur, pas envoyés). En mode démo, les données
restent sur le téléphone. Rapport signé en PDF : prévu. Prix en hypothèse. La darija est à faire relire.

Le service worker met la coquille en cache : il faut incrémenter `VERSION`
dans `sw.js` à chaque livraison, sinon les anciens fichiers restent servis.

Les fichiers de `logo/` ne sont utilisés nulle part dans l'application :
les icônes et le logotype affichés sont rendus à partir de
`src/ui/brand.js`. Ils ont été remis aux lettres RAQIBE (branche de
rebranding fusionnée dans `main`), mais restent des fichiers
d'illustration séparés du rendu réel de l'app.

Le logotype de l'application, lui, est du vrai texte en Reem Kufi
(`wordmark()` dans `src/ui/brand.js`) : ce qu'un lecteur d'écran annonce ne
peut plus diverger de ce qui est dessiné.
