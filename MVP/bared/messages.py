"""Textes des alertes en trois langues : darija (écriture latine), français, anglais.

Chaque destinataire reçoit le message dans SA langue (réglée à la pose, modifiable par le gérant).
ATTENTION : les phrases en darija sont des propositions à faire relire par un locuteur natif
du Tadla avant toute démonstration à un client. Dans le MVP, aucun message n'est réellement
envoyé : ils sont écrits dans la « boîte d'envoi » et affichés dans le faux téléphone.
"""
from __future__ import annotations

LANGS = ("darija", "fr", "en")
LANG_NAMES = {"darija": "darija", "fr": "français", "en": "anglais"}

TITLES = {
    "COUPURE": "Coupure de courant",
    "COMPRESSEUR_ARRET": "Compresseur arrêté",
    "REFUS_PROBABLE": "Lot à risque de refus",
    "SONDES_DESACCORD": "Sondes en désaccord",
    "OUVERTURE": "Boîtier ouvert",
    "REFROIDISSEMENT_LENT": "Refroidissement trop lent",
    "COMPRESSEUR_FATIGUE": "Compresseur fatigué",
    "TROU": "Trou dans le journal",
    "HORS_PLAGE_CUMULEE": "Trop longtemps hors plage",
    "PORTE_OUVERTE": "Porte restée ouverte",
}
TITLES_L = {
    "darija": {
        "COUPURE": "d-dow mqtou3", "COMPRESSEUR_ARRET": "l-compresseur 7bes", "REFUS_PROBABLE": "l-7lib ymken yterfed",
        "SONDES_DESACCORD": "s-sondes ma mtafqinch", "OUVERTURE": "l-boîtier t7el",
        "REFROIDISSEMENT_LENT": "t-tbrid b chwiya", "COMPRESSEUR_FATIGUE": "l-compresseur 3ya",
        "TROU": "l-boîtier ma sifet walou", "HORS_PLAGE_CUMULEE": "l-frigo khrej mn l-7rara l-mzyana",
        "PORTE_OUVERTE": "l-bab b9a m7loul"},
    "fr": {k: v.lower() for k, v in TITLES.items()},
    "en": {
        "COUPURE": "power cut", "COMPRESSEUR_ARRET": "compressor stopped", "REFUS_PROBABLE": "batch at risk of rejection",
        "SONDES_DESACCORD": "probes disagree", "OUVERTURE": "box opened", "REFROIDISSEMENT_LENT": "cooling too slow",
        "COMPRESSEUR_FATIGUE": "compressor wearing out", "TROU": "gap in the log",
        "HORS_PLAGE_CUMULEE": "too long out of range", "PORTE_OUVERTE": "door left open"},
}

ROLE_LABELS = {"gerant": "gérant", "gardien": "gardien", "frigoriste": "frigoriste", "pharmacien": "pharmacien",
               "adjoint": "adjoint", "chef_entrepot": "chef d'entrepôt", "chauffeur": "chauffeur",
               "transporteur": "transporteur"}

# Le technicien (dernier niveau) n'est appelé que si son intervention peut aider
NEEDS_FRIGORISTE = {"COUPURE", "COMPRESSEUR_ARRET", "REFROIDISSEMENT_LENT", "COMPRESSEUR_FATIGUE",
                    "HORS_PLAGE_CUMULEE"}

# invite de réponse ajoutée à chaque message (darija à faire relire)
REPLY = {"darija": "Jawb b 1 ila ghadi tdir chi 7aja.", "fr": "Réponds 1 si tu t'en occupes.",
         "en": "Reply 1 if you are handling it."}
GREET = {"darija": "Salam {r}, ", "fr": "Bonjour {r}, ", "en": "Hello {r}, "}
NO_ANSWER = {"darija": "{g} ma jawbch. ", "fr": "{g} n'a pas répondu. ", "en": "{g} has not answered. "}

# Corps des messages : TEMPLATES[code][langue], ou TEMPLATES["code@profil"] pour une variante métier.
TEMPLATES = {
    "COUPURE": {
        "darija": "d-dow mqtou3 w l-7lib ma bqach kaybred.{h} Ch3el l-groupe daba.",
        "fr": "le courant est coupé, le lait ne refroidit plus.{h} Démarre le groupe électrogène maintenant.",
        "en": "the power is off and the milk is no longer cooling.{h} Start the generator now."},
    "COUPURE@pharmacie": {
        "darija": "d-dow mqtou3 w l-frigo ma bqach kaybred. 7ett d-dwa f frigo akhor ila kayn, "
                  "w ma tbi3ouch 7tta ychouf l-pharmacien.",
        "fr": "le courant est coupé, le réfrigérateur ne refroidit plus. Mets les produits dans un autre frigo "
              "si possible et ne les délivre pas avant avis.",
        "en": "the power is off and the fridge is no longer cooling. Move the products to another fridge if you "
              "can and do not dispense them until checked."},
    "COMPRESSEUR_ARRET": {
        "darija": "l-compresseur 7bes w d-dow kayn. Chouf d-disjoncteur.",
        "fr": "le compresseur est arrêté alors que le courant est là. Vérifie le disjoncteur.",
        "en": "the compressor has stopped although there is power. Check the circuit breaker."},
    "REFUS_PROBABLE": {
        "darija": "l-7lib ymken yterfed. 3iyet l-laiterie bach tjme3 bkri.",
        "fr": "le lait risque d'être refusé. Appelle la laiterie pour une collecte anticipée.",
        "en": "the milk may be rejected. Call the dairy for an early collection."},
    "SONDES_DESACCORD": {
        "darija": "j-jouj sondes ma mtafqinch. Chi wa7da ymken khrjat mn l-7lib. Chouf-hom daba.",
        "fr": "les deux sondes ne sont pas d'accord : l'une est peut-être sortie du lait. Vérifie-les maintenant.",
        "en": "the two probes disagree: one may be out of the milk. Check them now."},
    "OUVERTURE": {
        "darija": "l-boîtier t7el. Chouf chkoun 7llo.",
        "fr": "le boîtier a été ouvert. Vérifie qui l'a ouvert ; l'événement est inscrit au journal.",
        "en": "the box has been opened. Check who opened it; the event is recorded in the log."},
    "REFROIDISSEMENT_LENT": {
        "darija": "l-7lib kaybred b chwiya. Ma tzidch l-7lib s-skhoun f had t-tank.",
        "fr": "le lait refroidit trop lentement. N'ajoute plus de lait chaud dans ce tank.",
        "en": "the milk is cooling too slowly. Do not add warm milk to this tank."},
    "COMPRESSEUR_FATIGUE": {
        "darija": "l-compresseur 3ya. Khlli l-frigoriste ychoufo had l-ayyam.",
        "fr": "les cycles du compresseur sont {pct} % plus longs qu'au début. Fais-le voir par le frigoriste en journée.",
        "en": "compressor cycles are {pct}% longer than at the start. Have the technician check it during the day."},
    "TROU": {
        "darija": "l-boîtier ma sifet walou kter mn 15 d9i9a. Chouf r-réseau w l-batterie.",
        "fr": "le boîtier n'a rien envoyé pendant plus de 15 minutes : vérifie le réseau et la batterie.",
        "en": "the box has sent nothing for more than 15 minutes: check the network and the battery."},
    "HORS_PLAGE_CUMULEE": {
        "darija": "l-frigo b9a {min} d9i9a bra {lo}–{hi} daraja. Ma tbi3ch had s-sel3a 7tta ychoufha l-mas2oul.",
        "fr": "le froid est resté {min} min hors de la plage {lo}–{hi} °C. Ne délivre pas ces produits avant avis.",
        "en": "it has been outside {lo}–{hi} °C for {min} min. Do not dispense these products until checked."},
    "PORTE_OUVERTE": {
        "darija": "l-bab m7loul mn {pmin} d9i9a. Sedd-o daba.",
        "fr": "la porte est ouverte depuis {pmin} min. Ferme-la maintenant.",
        "en": "the door has been open for {pmin} min. Close it now."},
}
HOURS_LEFT = {"darija": " Bqa lik {h} swaye3 qbel ma yterfed.",
              "fr": " Il reste environ {h} h avant qu'il soit refusé.",
              "en": " About {h} h left before it is rejected."}
TECH = {
    "darija": "khassna intervention f {name} ({lieu}) : {title}. L-7rara {temp} daraja. 3iyet l {g} f {tel}.",
    "fr": "intervention demandée à {name} ({lieu}) : {title}. Température {temp} °C. Merci de rappeler {g} au {tel}.",
    "en": "intervention needed at {name} ({lieu}): {title}. Temperature {temp} °C. Please call {g} on {tel}.",
}


def _hours(h: float | None) -> str:
    if h is None:
        return ""
    if h >= 24:
        return "24+"
    return str(max(1, round(h)))


def _num(x) -> str:
    if not isinstance(x, (int, float)):
        return "?"
    return (f"{x:.1f}" if x != int(x) else str(int(x))).replace(".", ",")


def template(code: str, lang: str, profile: str = "lait") -> str | None:
    t = TEMPLATES.get(f"{code}@{profile}") or TEMPLATES.get(code)
    return None if t is None else t.get(lang)


def build(code: str, level: int, lang: str, ctx: dict) -> str:
    """Message d'alerte pour UN destinataire, dans sa langue.

    ctx : r (destinataire), g (premier contact), tel (son numéro), name, lieu, profile, technician (bool),
          remaining_h, fatigue_pct, temp, out_min, lo, hi, door_min.
    """
    if lang not in LANGS:
        lang = "fr"
    temp = ctx.get("temp")
    temp = f"{temp:.1f}".replace(".", ",") if isinstance(temp, (int, float)) else "?"
    f = {"r": ctx.get("r", ""), "g": ctx.get("g", ""), "tel": ctx.get("tel", ""), "name": ctx.get("name", ""),
         "lieu": ctx.get("lieu", ""), "temp": temp, "pct": ctx.get("fatigue_pct"),
         "min": ctx.get("out_min", "?"), "lo": _num(ctx.get("lo")), "hi": _num(ctx.get("hi")),
         "pmin": ctx.get("door_min", "?"), "title": TITLES_L[lang].get(code, code)}
    head = GREET[lang].format(**f)
    if ctx.get("technician"):
        body = TECH[lang].format(**f)
    else:
        body = template(code, lang, ctx.get("profile", "lait")) or TITLES_L[lang].get(code, code)
        h = _hours(ctx.get("remaining_h"))
        body = body.replace("{h}", HOURS_LEFT[lang].format(h=h) if h and code == "COUPURE" else "")
        body = body.format(**f)
        if level >= 2:
            body = NO_ANSWER[lang].format(**f) + body[:1].upper() + body[1:]
    return f"{head}{body} {REPLY[lang]}"
