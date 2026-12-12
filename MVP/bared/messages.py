"""Textes des alertes (darija en écriture latine + traduction française).

ATTENTION : les phrases en darija sont des propositions à faire relire par un locuteur natif
du Tadla avant toute démonstration à un client. Dans le MVP, aucun message n'est réellement
envoyé : ils sont écrits dans la « boîte d'envoi » et affichés dans le tableau de bord.
"""
from __future__ import annotations

TITLES = {
    "COUPURE": "Coupure de courant",
    "COMPRESSEUR_ARRET": "Compresseur arrêté",
    "REFUS_PROBABLE": "Lot à risque de refus",
    "SONDES_DESACCORD": "Sondes en désaccord",
    "OUVERTURE": "Boîtier ouvert",
    "REFROIDISSEMENT_LENT": "Refroidissement trop lent",
    "COMPRESSEUR_FATIGUE": "Compresseur fatigué",
    "TROU": "Trou dans le journal",
}

# Escalade : qui est prévenu à chaque niveau (niveau 3 = frigoriste, seulement si utile)
NEEDS_FRIGORISTE = {"COUPURE", "COMPRESSEUR_ARRET", "REFROIDISSEMENT_LENT", "COMPRESSEUR_FATIGUE"}
ROLE_BY_LEVEL = {1: "gérant", 2: "gardien", 3: "frigoriste"}


def _hours(h: float | None) -> str:
    if h is None:
        return ""
    if h >= 24:
        return "plus de 24"
    return str(max(1, round(h)))


def build(code: str, level: int, site: dict, metrics: dict) -> tuple[str, str]:
    """Retourne (texte darija, texte français) pour un code d'alerte et un niveau d'escalade."""
    g = site.get("gerant", "")
    h = _hours(metrics.get("remaining_h"))
    pct = metrics.get("fatigue_pct")
    temp = metrics.get("temp")
    temp = f"{temp:.1f}".replace(".", ",") if isinstance(temp, (int, float)) else "?"
    name = site.get("name", site.get("id", ""))

    if level == 3:
        return ("", f"Intervention demandée à {name} : {TITLES.get(code, code).lower()}. "
                    f"Température {temp} °C. Merci de rappeler le gérant {g}.")

    if code == "COUPURE":
        dar = f"Salam Si {g}, d-dow mqtou3 w l-7lib ma bqach kaybred."
        fr = "Le courant est coupé, le lait ne refroidit plus."
        if h:
            dar += f" Bqa lik {h} swaye3 qbel ma yterfed."
            fr += f" Il reste environ {h} h avant qu'il soit refusé."
        dar += " Ch3el l-groupe daba."
        fr += " Démarre le groupe électrogène maintenant."
    elif code == "COMPRESSEUR_ARRET":
        dar = f"Salam Si {g}, l-compresseur 7bes w d-dow kayn. Chouf d-disjoncteur."
        fr = "Le compresseur est arrêté alors que le courant est là. Vérifie le disjoncteur."
    elif code == "REFUS_PROBABLE":
        dar = f"Salam Si {g}, l-7lib ymken yterfed. 3iyet l-laiterie bach tjme3 bkri."
        fr = "Le lait risque d'être refusé. Appelle la laiterie pour une collecte anticipée."
    elif code == "SONDES_DESACCORD":
        dar = f"Salam Si {g}, j-jouj sondes ma mtafqinch. Chi wa7da ymken khrjat mn l-7lib. Chouf-ha daba."
        fr = "Les deux sondes ne sont pas d'accord : l'une est peut-être sortie du lait. Vérifie-les maintenant."
    elif code == "OUVERTURE":
        dar = f"Salam Si {g}, l-boîtier t7el. Chouf chkoun 7llo."
        fr = "Le boîtier a été ouvert. Vérifie qui l'a ouvert ; l'événement est inscrit au journal."
    elif code == "REFROIDISSEMENT_LENT":
        dar = f"Salam Si {g}, l-7lib kaybred b chwiya. Ma tzidch l-7lib s-skhoun f had t-tank."
        fr = "Le lait refroidit trop lentement. N'ajoute plus de lait chaud dans ce tank."
    elif code == "COMPRESSEUR_FATIGUE":
        dar = f"Salam Si {g}, l-compresseur 3ya. Khlli l-frigoriste ychoufo had l-ayyam."
        fr = (f"Les cycles du compresseur sont {pct} % plus longs qu'au début. "
              "Fais-le voir par le frigoriste en journée.")
    elif code == "TROU":
        dar = ""
        fr = "Le boîtier n'a rien envoyé pendant plus de 15 minutes : vérifier le réseau et la batterie."
    else:
        dar, fr = "", TITLES.get(code, code)

    if level == 2:
        dar = (f"Salam, Si {g} ma jawbch. " + dar) if dar else ""
        fr = f"{g} n'a pas répondu. " + fr
    return dar, fr
