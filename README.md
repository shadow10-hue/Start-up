# Raqibe · رقيب

Le gardien du froid. Le nom s’écrit aussi **ra9ibe**.

Projet de startup réalisé pour l'atelier « Imaginez votre startup », cours Recherche et Innovation, Ing. IA & Cybersécurité, 5ᵉ année.

Raqibe surveille la chaîne du froid des petits acteurs. Le projet commence par les centres de collecte de lait du Tadla. Le système surveille, prédit, agit et prouve :
- **surveiller** : boîtier IoT avec deux sondes, batterie et GSM ;
- **prédire** : IA en 3 étapes, qui calcule notamment le temps avant refus du lait ;
- **agir** : alerte vocale en darija, puis escalade jusqu'au frigoriste ;
- **prouver** : relevés signés et chaînés, où toute modification se voit.

## Équipe

| Rôle | Fondateur |
|---|---|
| CEO | Youssef AIT KARROUM |
| CTO | Zine-Elabidine CHOUALI |
| RSSI | Chafiq BOOULGHALLAT |
| CMO | Saad eddine El JARIDA |
| CFO | Ali AMAGOUN |

## Contenu

| Dossier | Contenu |
|---|---|
| `Livrables/Raqibe_Dossier_6_livrables.pdf` | Le dossier complet : problème, évaluation, MVP, modèle, protection, présentation |
| `Livrables/Raqibe_Presentation.pdf` | Les 13 diapositives |
| [Présentation Raqibe](Livrables/src/presentation.html) | Version HTML interactive en 13 diapositives |
| `Livrables/Raqibe_Fiche_appels.pdf` | La fiche d'appels terrain |
| `Livrables/src/` | Sources HTML des livrables, rendues en PDF avec Microsoft Edge |
| `raqibe-app/` | L'application mobile du gérant (prototype PWA) : inscription, alertes, onglets IA et Assistant, multi-métiers. Voir [raqibe-app/README.md](raqibe-app/README.md) |
| `MVP/` | Le MVP logiciel : boîtier simulé, serveur, règles, tableau de bord, vérificateur, tests. Voir [MVP/README.md](MVP/README.md) |
| `A1 · Accueil — mosaïque des lots-html.zip` | Référence de design (zellige, bleu Majorelle) |

## Lancer le MVP

Ouvrez PowerShell dans le dossier `MVP`, puis lancez :

```powershell
python -m pip install -r requirements.txt
python simulator.py enroll
python server.py
```

Ouvrez ensuite http://127.0.0.1:8765. Dans un second terminal, lancez :

```powershell
python simulator.py demo
```

`enroll` crée des clés de démonstration dans `MVP/data/`. Ce dossier n'est pas publié.
