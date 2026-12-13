# Raqibe · contrat de l'API

Written for: the engineer who will build the real Raqibe backend, and whoever
flashes the first ESP32 boards.

Ce document décrit ce que l'application attend d'un serveur. Il ne décrit pas
une implémentation : `mock-server/server.py` sert les fixtures sur ces routes
pour prouver que le contrat tient, mais le vrai backend peut être écrit dans
n'importe quel langage.

**Règle qui gouverne tout le reste :** l'application ne connaît que
`DataService`. Passer de `RAQIBE_DATA=mock` à `RAQIBE_DATA=api` ne doit rien
changer à l'affichage. Un test le vérifie
(`tests/api-adapter.test.js`, « CRITÈRE 6 »).

---

## 1. Routes REST

Préfixe : `/api`. Toutes les réponses sont du JSON en UTF-8.

| Méthode | Route | Rend |
|---|---|---|
| GET | `/clients/:id` | un `Client`, ou 404 |
| GET | `/clients/:id/sites` | `Site[]` |
| GET | `/clients/:id/team` | `User[]` |
| GET | `/clients/:id/escalation` | une `EscalationPolicy`, ou 404 |
| GET | `/sites/:id` | un `Site`, ou 404 |
| GET | `/sites/:id/equipment` | `Equipment[]` |
| GET | `/sites/:id/report` | un `Report`, ou 404 |
| GET | `/equipment/:id/device` | un `Device`, ou 404 |
| GET | `/equipment/:id/readings` | `Reading[]` — voir filtres |
| GET | `/equipment/:id/energy` | `EnergyDaily[]` |
| GET | `/equipment/:id/trip` | un `Trip`, ou 404 |
| GET | `/cohorts/:nom` | `number[]` — kWh/jour des équipements comparables |
| GET | `/incidents` | `Incident[]` — voir filtres |
| POST | `/incidents/:id/ack` | l'`Incident` mis à jour |
| GET | `/ai/:equipmentId/insights` | résultats des calculs — *optionnel*, voir §4 |
| GET | `/stream/:siteId` | flux SSE de `Reading` |

### Filtres de `/equipment/:id/readings`

| Paramètre | Type | Effet |
|---|---|---|
| `from` | ISO 8601 | ne rend que les relevés à partir de cet instant |
| `to` | ISO 8601 | ne rend que les relevés jusqu'à cet instant |
| `step` | entier | ne garde qu'un relevé sur `step` |
| `limit` | entier | au plus `limit` relevés |
| `ordre` | `desc` | rend les plus récents d'abord — sert à demander le dernier relevé sans tirer 8 640 points |

Le filtrage se fait **côté serveur**. L'application ne doit jamais
télécharger un mois de relevés pour en jeter 99 %.

### Filtres de `/incidents`

`siteId`, `equipmentId`, `from` (ISO 8601), `statut`.

### Codes de réponse

| Code | Sens | Ce que fait l'application |
|---|---|---|
| 200 | trouvé | affiche |
| 404 | n'existe pas | affiche l'absence — ce n'est **pas** une erreur |
| autre | problème serveur | lève et affiche un message, sans inventer de valeur |

`404` et « liste vide » sont deux choses différentes : une liste vide rend
`[]` avec un 200.

---

## 2. Entités

Les schémas font foi : `data/schema/*.schema.json`, onze entités
(`client`, `user`, `site`, `equipment`, `device`, `reading`, `incident`,
`escalation-policy`, `energy-daily`, `trip`, `report`). Tous les schémas
posent `additionalProperties: false` — un champ en trop est un bug, pas une
extension.

Les fixtures sont validées contre les schémas à chaque génération
(`node scripts/generate.mjs` refuse d'écrire si un seul objet est invalide).

### `Reading` — la seule entité que le matériel produit

```json
{
  "deviceId": "ATL-0141",
  "equipmentId": "eqp-lait-1",
  "seq": 8639,
  "ts": "2026-12-12T23:55:00.000Z",
  "t1": 3.6,
  "t2": 3.8,
  "amps": 5.78,
  "secteur": true,
  "porte": false,
  "batteriePct": 100,
  "prev": "8d1e7820dffed724",
  "sig": null
}
```

| Champ | Sens | Absent / nul veut dire |
|---|---|---|
| `seq` | compteur du boîtier, strictement croissant | — (obligatoire) |
| `t1` | sonde principale, °C | sonde muette ou débranchée |
| `t2` | sonde de contrôle, °C | un seul capteur sur cet équipement |
| `amps` | courant du compresseur, A | pas de pince ampèremétrique |
| `secteur` | alimenté par le réseau | sur batterie |
| `porte` | porte ouverte | capteur absent ou porte fermée |
| `prev` | empreinte du relevé précédent | premier relevé de la série |
| `sig` | signature du relevé | non signé (voir §3) |

`prev` chaîne les relevés : un trou dans la chaîne se voit, ce qui rend la
suppression d'un relevé détectable.

**Un champ nul n'est jamais remplacé par une valeur de repli.** Si `t1` est
nul, l'écran dit « boîtier muet », il n'affiche pas la dernière température
connue comme si elle était à jour.

---

## 3. Boîtier ESP32 · format MQTT

### Topic

```
raqibe/{deviceId}/reading
```

`deviceId` suit `ATL-0000` (`^ATL-[0-9]{4}$`). Un boîtier ne publie que sur
son propre topic, et le courtier doit le lui imposer : un boîtier compromis
ne doit pas pouvoir écrire les relevés d'un autre.

### Charge utile

Exactement l'entité `Reading` ci-dessus, en JSON, un objet par message. Pas
d'enveloppe, pas de tableau : le serveur valide la charge contre
`data/schema/reading.schema.json` et rejette tout ce qui n'y entre pas.

QoS 1, `retain: false`. Le boîtier garde en mémoire les relevés non remis et
les republie à la reconnexion, dans l'ordre de `seq`.

### Signature

> **Attention — divergence avec le brief.** Le brief demandait une signature
> HMAC. Le MVP Python existant (`MVP/bared/protocol.py`) signe en **ECDSA
> P-256**, pas en HMAC. Ce document décrit l'ECDSA, pour que le matériel
> parle au MVP déjà écrit plutôt qu'à une spécification qui n'existe nulle
> part. Changer pour HMAC voudrait dire réécrire `protocol.py` et
> abandonner une propriété utile (voir ci-dessous).

Le schéma exact est celui que `MVP/bared/protocol.py` implémente déjà
(vérifié dans le code, pas supposé) :

```
sig = base64( DER( ECDSA-P256-SHA256( clé_privée_boîtier , canonique ) ) )
```

La forme canonique est un JSON **trié par clé, sans espace, en ASCII**, ne
contenant que les champs signés :

```python
# MVP/bared/protocol.py
SIGNED_FIELDS = ("v", "device", "seq", "ts", "t1", "t2",
                 "amps", "mains", "lid", "batt", "prev")
json.dumps({k: rec[k] for k in SIGNED_FIELDS},
           sort_keys=True, separators=(",", ":"), ensure_ascii=True)
```

Les deux côtés doivent sérialiser **exactement** pareil — un espace de
différence et plus aucune signature ne vérifie.

Le maillon de chaîne couvre le contenu signé **et** la signature :

```python
prev_suivant = sha256( canonique + b"|" + sig )   # 64 caractères hexadécimaux
```

#### Noms de champs : deux vocabulaires à réconcilier

Le protocole du MVP et l'entité `Reading` de l'application ne nomment pas les
champs pareil. Ce n'est pas un détail : une passerelle qui se trompe de nom
produit des signatures invalides.

| Protocole MVP (signé) | `Reading` de l'app |
|---|---|
| `device` | `deviceId` |
| `mains` | `secteur` |
| `lid` | `porte` |
| `batt` | `batteriePct` |
| `v` | *(absent — version portée par l'enveloppe)* |

**Décision à prendre avant de flasher le premier boîtier :** soit le boîtier
publie le vocabulaire du MVP et la passerelle traduit vers `Reading` après
avoir vérifié la signature, soit on renomme les champs dans `protocol.py` et
on resigne. La première option est la moins risquée — elle ne touche pas au
code qui signe — et c'est celle que ce document décrit. Tant que la décision
n'est pas prise, aucun boîtier ne doit être provisionné.

Pourquoi ECDSA plutôt que HMAC : un HMAC se vérifie avec la même clé qui le
produit. Pour qu'une laiterie, un assureur ou l'ONSSA vérifient un rapport,
il faudrait leur donner la clé — avec laquelle ils pourraient fabriquer de
faux relevés. Une signature ECDSA se vérifie avec la clé **publique** seule.
C'est ce qui fait du rapport une preuve opposable, pas juste un contrôle
d'intégrité interne.

### Clés

La clé privée est générée **sur le boîtier**, à la première mise sous
tension, et n'en sort jamais. Le boîtier publie sa clé publique une fois, à
l'appairage. Aucune clé ne figure dans ce dépôt, ni dans le firmware.

### Horodatage

Le boîtier horodate lui-même (`ts`), synchronisé par NTP. Si l'horloge n'est
pas sûre, il publie quand même et pose un drapeau : un relevé mal horodaté
vaut mieux qu'un relevé perdu, à condition que le serveur le sache.

---

## 4. Route `/ai/:equipmentId/insights`

**Optionnelle.** Aujourd'hui les calculs tournent dans le navigateur
(`src/ai/`), sur les séries que `DataService` a livrées. Les deux modes
donnent donc les mêmes chiffres sans que le serveur calcule quoi que ce soit.

Un backend qui veut décharger le navigateur peut servir cette route. Elle
doit rendre la même structure que `src/views/viewModel.js` → `insights()`,
et elle doit porter les mêmes garde-fous :

- `maturite.modeleEntraine` reste `false` tant qu'aucun modèle n'est
  entraîné ;
- toute durée de vie porte `estimation: true` et son avertissement ;
- tout chiffre en dirhams porte `hypothese: true`.

Un serveur qui rendrait un score sans pouvoir dire d'où il sort serait pire
qu'un serveur qui ne rend rien.

---

## 5. Lancer le serveur de développement

```bash
# 1. générer les fixtures (déterministe, même graine = mêmes octets)
node scripts/generate.mjs

# 2. servir l'API
python mock-server/server.py --port 8787

# 3. servir l'app (un module ES ne se charge pas en file://)
python -m http.server 8080
```

Puis ouvrir `http://localhost:8080/?data=api`.

Sans le paramètre, l'app démarre en mode `mock` et lit les fixtures
directement. Les deux doivent afficher la même chose — c'est le point.
