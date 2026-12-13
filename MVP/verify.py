"""Vérificateur indépendant d'un journal Raqibe (le futur outil open source).

Une laiterie, un assureur ou l'ONSSA peut vérifier un journal exporté SANS faire confiance à Raqibe :
il suffit de ce fichier, de la bibliothèque « cryptography » et de la clé publique du boîtier
(gravée dans la puce, et remise au client à l'installation).

Le journal contient aussi les CHANGEMENTS DE RÉGLAGE (seuils, profil, pose) : ils sont signés par
la clé du serveur Raqibe, chaînés entre eux et ancrés sur le relevé qui les précède. On voit donc
qui a changé quoi, et quand, et un réglage effacé ou modifié après coup se voit.

    python verify.py journal_CF-2.json
    python verify.py journal_CF-2.json --pubkey cle_CF-2.pem   # clé obtenue par un autre canal

Code de sortie : 0 si le journal est intact, 1 sinon.
"""
import argparse
import base64
import hashlib
import json
import sys
from datetime import datetime, timedelta, timezone

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

SIGNED = {1: ("v", "device", "seq", "ts", "t1", "t2", "amps", "mains", "lid", "batt", "prev")}
SIGNED[2] = SIGNED[1] + ("door",)
GENESIS = "0" * 64
MAROC = timezone(timedelta(hours=1))


def canonical(r, fields):
    return json.dumps({k: r[k] for k in fields}, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()


def config_canonical(e):
    return json.dumps({k: v for k, v in e.items() if k != "sig"}, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=True).encode()


def load_pub(pem):
    pub = serialization.load_pem_public_key(pem.encode("ascii"))
    if not isinstance(pub, ec.EllipticCurvePublicKey) or pub.curve.name != "secp256r1":
        sys.exit("clé publique P-256 attendue")
    return pub


def check_sig(pub, sig, data):
    try:
        pub.verify(base64.b64decode(sig, validate=True), data, ec.ECDSA(hashes.SHA256()))
        return True
    except (InvalidSignature, ValueError):
        return False


def main():
    ap = argparse.ArgumentParser(description="Vérifie un journal Raqibe exporté")
    ap.add_argument("journal")
    ap.add_argument("--pubkey", help="clé publique PEM du boîtier (sinon celle du fichier)")
    ap.add_argument("--server-pubkey", help="clé publique PEM du serveur Raqibe (sinon celle du fichier)")
    a = ap.parse_args()

    with open(a.journal, encoding="utf-8") as f:
        j = json.load(f)
    if j.get("format") != "bared-journal-v1":
        sys.exit("format de journal inconnu")
    pub = load_pub(open(a.pubkey, encoding="ascii").read() if a.pubkey else j["pubkey"])
    if not a.pubkey:
        print("Note : clé publique lue dans le fichier. Pour une vraie preuve, comparez-la à celle "
              "remise à l'installation (--pubkey).")

    # ---- relevés (signés par la puce du boîtier) ----
    prev, seq, ts = GENESIS, 0, 0
    temps, hashes_by_seq = [], {0: GENESIS}
    for r in j["readings"]:
        n = r.get("seq")
        fields = SIGNED.get(r.get("v"))
        if fields is None or set(r) != set(fields) | {"sig"}:
            return fail(n, "champs inattendus")
        if r["device"] != j["device"]:
            return fail(n, "relevé d'un autre boîtier")
        if n != seq + 1:
            return fail(n, f"numéro attendu {seq + 1} : relevé supprimé, ajouté ou en double")
        if r["prev"] != prev:
            return fail(n, "chaînage rompu : le relevé précédent a été modifié ou supprimé")
        if r["ts"] < ts:
            return fail(n, "l'heure recule")
        if not check_sig(pub, r["sig"], canonical(r, fields)):
            return fail(n, "signature invalide : le contenu de ce relevé a été modifié")
        prev = hashlib.sha256(canonical(r, fields) + b"|" + r["sig"].encode()).hexdigest()
        hashes_by_seq[n] = prev
        seq, ts = n, r["ts"]
        temps.append(max(r["t1"], r["t2"]) / 10)

    print(f"✓ Journal intact : {seq} relevés du boîtier {j['device']} ({j.get('site', '')}).")
    if temps:
        print(f"  Température max. {max(temps):.1f} °C, min. {min(temps):.1f} °C.")
    print(f"  Empreinte finale : {prev}")

    # ---- changements de réglage (signés par le serveur, ancrés dans la chaîne des relevés) ----
    entries = j.get("config", [])
    if not entries:
        print("  Aucun changement de réglage enregistré.")
        return 0
    spub = load_pub(open(a.server_pubkey, encoding="ascii").read() if a.server_pubkey else j["server_pubkey"])
    cprev = GENESIS
    print(f"\nChangements de configuration ({len(entries)}) :")
    for i, e in enumerate(entries):
        n = e.get("n")
        if e.get("type") != "config" or n != i + 1:
            return fail_cfg(n, "réglage manquant, ajouté ou en double")
        if e.get("prev") != cprev:
            return fail_cfg(n, "chaînage des réglages rompu")
        if hashes_by_seq.get(e.get("after_seq")) != e.get("anchor"):
            return fail_cfg(n, "ancré sur un relevé inexistant ou modifié")
        if not check_sig(spub, e["sig"], config_canonical(e)):
            return fail_cfg(n, "signature invalide : ce réglage a été modifié")
        cprev = hashlib.sha256(config_canonical(e) + b"|" + e["sig"].encode()).hexdigest()
        when = datetime.fromtimestamp(e["ts"], MAROC).strftime("%d/%m/%Y %H:%M")
        print(f"  n° {n} · {when} · après le relevé n° {e['after_seq']} · par {e['actor']}")
        for k, v in e["changes"].items():
            if isinstance(v, list) and len(v) == 2:
                print(f"       {k} : {v[0]} → {v[1]}")
            elif isinstance(v, dict):
                for kk, vv in v.items():
                    if isinstance(vv, list) and len(vv) == 2:
                        print(f"       {kk} : {vv[0]} → {vv[1]}")
                    else:
                        print(f"       {k} · {kk} : {vv}")
            else:
                print(f"       {k} : {v}")
    print("✓ Journal des réglages intact (signatures, chaînage et ancrage).")
    return 0


def fail(seq, why):
    print(f"✗ Journal NON intègre au relevé n° {seq} : {why}.")
    return 1


def fail_cfg(n, why):
    print(f"✗ Journal des réglages NON intègre au réglage n° {n} : {why}.")
    return 1


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
