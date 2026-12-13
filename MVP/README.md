# Raqibe · MVP logiciel

Prototype fonctionnel de la chaîne Raqibe : **boîtier → serveur → règles → alerte en darija → escalade → preuve vérifiable**.
Le boîtier ESP32 est **simulé** (même protocole que le futur firmware). Le simulateur reproduit la physique d'un tank de lait.

| Brique du dossier | Ce que fait le MVP | Fichier |
|---|---|---|
| Boîtier (S1–S2) | Relevés signés ECDSA P-256 et chaînés. La clé privée tient lieu de puce ATECC608. Deux sondes, courant du compresseur, secteur, ouverture, batterie. | `simulator.py`, `bared/protocol.py` |
| Plateforme (S3–S4) | Réception, contrôle de signature, compteur, chaînage et heure. Journal SQLite. | `server.py`, `bared/service.py` |
| IA étape 1 : règles (S5) | Temps avant refus (modèle de Ratkowsky), coupure, compresseur arrêté, refroidissement lent, sondes en désaccord, ouverture, trou dans le journal. | `bared/rules.py` |
| Début de l'IA étape 2 | Compresseur fatigué : cycles plus longs que la référence. | `bared/rules.py` |
| Agir (S5–S6) | Message en darija et en français au gérant. Sans réponse 10 min : gardien. Après 20 min : frigoriste. Bouton « J'agis ». | `bared/messages.py` |
| Prouver | Vérification de la chaîne, export du journal, **vérificateur indépendant** (le futur outil open source). | `verify.py` |
| Tableau de bord | Design A1 : mosaïque des centres, étoile, courbe, alertes, téléphone, preuve. | `static/` |
| RSSI | 8 attaques démontrées, 18 tests automatiques. | `attaques.py`, `tests/` |

## Installation (une fois)

Python 3.10 ou plus.

```powershell
cd "MVP"
python -m pip install -r requirements.txt
python simulator.py enroll
```

`enroll` crée trois centres de collecte fictifs : CF-1 Ouled Ayad, CF-2 Souk Sebt (Ahmed), CF-3 Kasba Tadla.
Il crée aussi leurs clés :
- les clés privées vont dans `data/keys/`, côté boîtier ;
- les clés publiques vont dans `data/devices.json`, côté serveur.

## Lancer la démo

Terminal 1 :
```powershell
python server.py
```
Ouvrir http://127.0.0.1:8765.

Terminal 2 :
```powershell
python simulator.py demo
```

Les trois scénarios tournent en même temps, pendant environ une minute :

| Centre | Scénario | Ce qu'on voit |
|---|---|---|
| CF-2 · Ahmed | Lait du soir à 28 °C à 19 h, coupure à 21 h, groupe électrogène à 21 h 40 | Alerte « il reste ≈ 3 h », escalade, lot sauvé (croissance 77 % du budget) |
| CF-3 · Fatima | Coupure à 23 h, boîtier ouvert, sonde A mise dans la glace | Alertes « boîtier ouvert » et « sondes en désaccord » : la fraude se voit |
| CF-1 · Hassan | 4 jours, le compresseur s'use | « Compresseur fatigué » au jour 3, cycles environ 30 % plus longs, avant la panne |

Autres commandes :
```powershell
python simulator.py soir --jusqua 21:25
```
Arrête la nuit d'Ahmed pendant la coupure, pour commenter l'écran en direct (c'est l'état de la capture du dossier).

```powershell
python simulator.py soir --sans-reaction
```
Personne n'agit : « lot à risque de refus » vers minuit et demi.

```powershell
python attaques.py
```
Rejeu, falsification, faux boîtier, boîtier inconnu, relevé supprimé, injection, journal falsifié.

```powershell
python attaques.py --base
```
Fait la même chose, puis modifie un relevé directement dans la base. Lancez ensuite un `reset`.

```powershell
python verify.py data\journal_CF-2.json
```
Vérificateur indépendant. Le fichier est produit par `attaques.py` ou par le bouton « Exporter le journal ».

```powershell
python simulator.py reset
```
Efface le journal. Les clés sont conservées. Relancez ensuite le serveur.

```powershell
python -m unittest discover -s tests -v
```
Lance les 18 tests automatiques.

## Console d'administration (équipe Raqibe)

`http://127.0.0.1:8765/admin/`, réservée aux **membres de la start-up** : seul un compte de l'organisation
interne de l'équipe peut avoir le rôle admin (compte démo : +212600000001). Le serveur refuse de donner ce
rôle à un client (laiterie, pharmacie…) et retire tout droit à un admin qui serait hors de l'équipe. Les
clients et les installateurs utilisent l'application, pas la console.

| Section | Ce qu'on peut faire |
|---|---|
| Vue d'ensemble | comptes, sessions, sites, boîtiers muets, alertes en cours, relevés refusés, messages |
| Utilisateurs | créer, modifier (nom, rôle, organisation, sites, langue), suspendre ou réactiver, fermer les sessions, débloquer après 5 codes faux, supprimer |
| Organisations | créer, modifier (nom, type, offre, payeur) |
| Sites | changer le profil métier, régler les seuils, voir les contacts, vérifier la chaîne, exporter le journal, rapport du mois |
| Alertes | prendre en charge, clôturer avec une cause |
| Boîtiers, messages | parc, SMS simulés, relevés refusés |
| Journal d'audit | chaque action admin, avec l'avant et l'après |

Garde-fous : contrôle du rôle côté serveur pour chaque route, jeton anti-CSRF, aucun HTML inséré
(`textContent`), aucune action possible sur son propre compte, au moins un admin actif. Un compte
suspendu perd ses sessions tout de suite et ne reçoit plus de code. Deuxième facteur pour les admins :
**à implémenter** (FIDO2 ou TOTP).

## Déroulé conseillé devant le jury (2 minutes)

1. **CTO** : lancer `python simulator.py demo` et montrer CF-2.
   - La courbe descend de 28 °C.
   - À 21 h, la zone terracotta montre la coupure.
   - Le téléphone reçoit : « Bqa lik 3 swaye3 qbel ma yterfed. Ch3el l-groupe daba. »
   - À 21 h 40, le froid repart et le lot est sauvé.
2. **CTO** : cliquer sur CF-3 (l'étoile fissurée). La sonde A tombe à 0,4 °C pendant que la sonde B monte : la fraude est visible.
3. **RSSI** : lancer `python attaques.py`. Les 8 attaques sont refusées ou détectées, et le journal falsifié est rejeté par `verify.py`.
4. **CEO** : cliquer sur « Vérifier la chaîne », puis rappeler que tout le reste du dossier est construit autour de ce MVP.

## Limites (à dire honnêtement)

- **Paramètres du modèle illustratifs** :
  - modèle de Ratkowsky avec b = 0,045 et Tmin = 2 °C ;
  - budget de 0,6 log₁₀, réchauffement de 0,8 °C/h, délai de refroidissement de 4 h.

  Ils sont réglés pour que le scénario d'Ahmed soit plausible. **Ils doivent être calibrés** avec les tests de réception d'une laiterie avant tout usage réel.
- **Darija à faire relire** : les phrases sont dans `bared/messages.py`. Seule la phrase de la diapo 5 était déjà dans le dossier, et elle est elle aussi à vérifier.
- **Aucun message réellement envoyé** : pas de WhatsApp, SMS ni appel vocal. Les messages sont écrits dans la boîte d'envoi affichée. L'étape suivante est une passerelle WhatsApp Business ou SMS et la synthèse vocale.
- **Pas de comptes utilisateurs** : un seul opérateur. Le bouton « J'agis » est protégé par un jeton de session et un contrôle d'origine. Il faudra des comptes par coopérative, avec isolation des données, avant un pilote.
- **Pas de TLS** : le serveur écoute seulement sur 127.0.0.1. `--host` sert uniquement au réseau local de démonstration.
- **Boîtier simulé** : le vrai firmware ESP32 avec ATECC608, GSM, sondes DS18B20 et pince de courant doit produire exactement le même format de relevé (`bared/protocol.py`).
- **Heure** : dans le MVP, c'est le simulateur qui la donne. Le vrai boîtier utilisera l'heure du réseau GSM. Le serveur refuse une heure qui recule et garde l'heure de réception.
- **Clés privées de démo** : `data/keys/*.pem` sont des clés de démonstration. Ne les publiez pas. Pour repartir de zéro, supprimez le dossier `data/` puis relancez `enroll`.
