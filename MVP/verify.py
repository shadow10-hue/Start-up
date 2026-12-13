"""Vérificateur indépendant d'un journal Raqibe (le futur outil open source).

Une laiterie, un assureur ou l'ONSSA peut vérifier un journal exporté SANS faire confiance à Raqibe :
il suffit de ce fichier, de la bibliothèque « cryptography » et de la clé publique du boîtier
(gravée dans la puce, et remise au client à l'installation).

    python verify.py journal_CF-2.json
    python verify.py journal_CF-2.json --pubkey cle_CF-2.pem   # clé obtenue par un autre canal

Code de sortie : 0 si le journal est intact, 1 sinon.
"""
import argparse
import base64
import hashlib
import json
import sys

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

SIGNED = ("v", "device", "seq", "ts", "t1", "t2", "amps", "mains", "lid", "batt", "prev")
GENESIS = "0" * 64


def canonical(r):
    return json.dumps({k: r[k] for k in SIGNED}, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()


def main():
    ap = argparse.ArgumentParser(description="Vérifie un journal Raqibe exporté")
    ap.add_argument("journal")
    ap.add_argument("--pubkey", help="clé publique PEM du boîtier (sinon celle du fichier)")
    a = ap.parse_args()

    with open(a.journal, encoding="utf-8") as f:
        j = json.load(f)
    if j.get("format") != "bared-journal-v1":
        sys.exit("format de journal inconnu")
    pem = open(a.pubkey, encoding="ascii").read() if a.pubkey else j["pubkey"]
    pub = serialization.load_pem_public_key(pem.encode("ascii"))
    if not isinstance(pub, ec.EllipticCurvePublicKey) or pub.curve.name != "secp256r1":
        sys.exit("clé publique P-256 attendue")
    if not a.pubkey:
        print("Note : clé publique lue dans le fichier. Pour une vraie preuve, comparez-la à celle "
              "remise à l'installation (--pubkey).")

    prev, seq, ts = GENESIS, 0, 0
    temps = []
    for r in j["readings"]:
        n = r.get("seq")
        if set(r) != set(SIGNED) | {"sig"}:
            return fail(n, "champs inattendus")
        if r["device"] != j["device"]:
            return fail(n, "relevé d'un autre boîtier")
        if n != seq + 1:
            return fail(n, f"numéro attendu {seq + 1} : relevé supprimé, ajouté ou en double")
        if r["prev"] != prev:
            return fail(n, "chaînage rompu : le relevé précédent a été modifié ou supprimé")
        if r["ts"] < ts:
            return fail(n, "l'heure recule")
        try:
            pub.verify(base64.b64decode(r["sig"], validate=True), canonical(r), ec.ECDSA(hashes.SHA256()))
        except (InvalidSignature, ValueError):
            return fail(n, "signature invalide : le contenu de ce relevé a été modifié")
        prev = hashlib.sha256(canonical(r) + b"|" + r["sig"].encode()).hexdigest()
        seq, ts = n, r["ts"]
        temps.append(max(r["t1"], r["t2"]) / 10)

    print(f"✓ Journal intact : {seq} relevés du boîtier {j['device']} ({j.get('site', '')}).")
    if temps:
        print(f"  Température max. {max(temps):.1f} °C, min. {min(temps):.1f} °C.")
    print(f"  Empreinte finale : {prev}")
    return 0


def fail(seq, why):
    print(f"✗ Journal NON intègre au relevé n° {seq} : {why}.")
    return 1


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
