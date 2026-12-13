"""Protocole Raqibe v1/v2 : format d'un relevé, validation stricte, signature ECDSA P-256, chaînage SHA-256.

Un relevé (tous les champs sont des entiers ou booléens, pour une forme canonique identique
sur l'ESP32 et sur le serveur) :

    v       version du protocole (1)
    device  identifiant du boîtier, ex. "CF-2"
    seq     compteur monotone (1, 2, 3, ...)
    ts      heure du relevé (secondes Unix ; sur le vrai boîtier : heure réseau GSM)
    t1, t2  température des deux sondes en dixièmes de °C (41 = 4,1 °C)
    amps    courant du compresseur en milliampères
    mains   secteur présent
    lid     boîtier ouvert (contact d'ouverture)
    door    (v2 seulement) porte du frigo ou de la chambre froide ouverte
    batt    batterie en %
    prev    empreinte SHA-256 du relevé précédent ("0"*64 pour le premier)
    sig     signature ECDSA P-256 / SHA-256 (DER, base64) de la forme canonique
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import re

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

VERSION = 1          # version par défaut (boîtier lait) ; la v2 ajoute le capteur de porte
VERSIONS = (1, 2)
GENESIS = "0" * 64
SIGNED_FIELDS = ("v", "device", "seq", "ts", "t1", "t2", "amps", "mains", "lid", "batt", "prev")
SIGNED_BY_VERSION = {1: SIGNED_FIELDS, 2: SIGNED_FIELDS + ("door",)}
ALL_FIELDS = SIGNED_FIELDS + ("sig",)
MAX_BODY = 4096

DEVICE_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")

# bornes (min, max) des champs entiers
INT_BOUNDS = {
    "v": (1, 2),
    "seq": (1, 1_000_000_000),
    "ts": (1_600_000_000, 4_000_000_000),
    "t1": (-400, 800),
    "t2": (-400, 800),
    "amps": (0, 50_000),
    "batt": (0, 100),
}


class ProtocolError(ValueError):
    """Relevé refusé ; le message est sûr à afficher (pas de donnée secrète)."""


def signed_fields(rec: dict) -> tuple:
    return SIGNED_BY_VERSION.get(rec.get("v"), SIGNED_FIELDS)


def canonical(rec: dict) -> bytes:
    """Forme canonique signée : JSON trié, sans espaces, ASCII."""
    return json.dumps({k: rec[k] for k in signed_fields(rec)}, sort_keys=True,
                      separators=(",", ":"), ensure_ascii=True).encode("ascii")


def record_hash(rec: dict) -> str:
    """Empreinte du relevé complet (contenu signé + signature) : maillon de la chaîne."""
    return hashlib.sha256(canonical(rec) + b"|" + rec["sig"].encode("ascii")).hexdigest()


def validate_shape(rec: object) -> dict:
    """Validation stricte du format. Lève ProtocolError sinon."""
    if not isinstance(rec, dict):
        raise ProtocolError("le relevé doit être un objet JSON")
    keys = set(rec)
    if type(rec.get("v")) is not int or rec.get("v") not in VERSIONS:
        raise ProtocolError("version du protocole inconnue")
    expected = set(signed_fields(rec)) | {"sig"}
    missing = expected - keys
    extra = keys - expected
    if missing:
        raise ProtocolError("champs manquants : " + ", ".join(sorted(missing)))
    if extra:
        raise ProtocolError("champs inconnus refusés")
    for k, (lo, hi) in INT_BOUNDS.items():
        val = rec[k]
        if type(val) is not int:  # refuse bool, float, str
            raise ProtocolError(f"{k} doit être un entier")
        if not lo <= val <= hi:
            raise ProtocolError(f"{k} hors bornes")
    for k in ("mains", "lid") + (("door",) if rec["v"] >= 2 else ()):
        if type(rec[k]) is not bool:
            raise ProtocolError(f"{k} doit être un booléen")
    if not isinstance(rec["device"], str) or not DEVICE_RE.match(rec["device"]):
        raise ProtocolError("identifiant de boîtier invalide")
    if not isinstance(rec["prev"], str) or not HEX64_RE.match(rec["prev"]):
        raise ProtocolError("prev doit être une empreinte hexadécimale de 64 caractères")
    sig = rec["sig"]
    if not isinstance(sig, str) or not 8 <= len(sig) <= 200:
        raise ProtocolError("signature absente ou de taille invalide")
    try:
        base64.b64decode(sig, validate=True)
    except (binascii.Error, ValueError):
        raise ProtocolError("signature mal encodée") from None
    return rec


def parse(body: bytes) -> dict:
    if len(body) > MAX_BODY:
        raise ProtocolError("relevé trop volumineux")
    try:
        rec = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ProtocolError("JSON invalide") from None
    return validate_shape(rec)


# ---------- clés ----------

def new_private_key() -> ec.EllipticCurvePrivateKey:
    return ec.generate_private_key(ec.SECP256R1())


def private_pem(key: ec.EllipticCurvePrivateKey) -> bytes:
    return key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                             serialization.NoEncryption())


def public_pem(key) -> str:
    pub = key.public_key() if hasattr(key, "public_key") else key
    return pub.public_bytes(serialization.Encoding.PEM,
                            serialization.PublicFormat.SubjectPublicKeyInfo).decode("ascii")


def load_private(pem: bytes) -> ec.EllipticCurvePrivateKey:
    key = serialization.load_pem_private_key(pem, password=None)
    if not isinstance(key, ec.EllipticCurvePrivateKey) or key.curve.name != "secp256r1":
        raise ValueError("clé privée P-256 attendue")
    return key


def load_public(pem: str) -> ec.EllipticCurvePublicKey:
    key = serialization.load_pem_public_key(pem.encode("ascii"))
    if not isinstance(key, ec.EllipticCurvePublicKey) or key.curve.name != "secp256r1":
        raise ValueError("clé publique P-256 attendue")
    return key


def sign(rec: dict, key: ec.EllipticCurvePrivateKey) -> dict:
    out = {k: rec[k] for k in signed_fields(rec)}
    out["sig"] = base64.b64encode(key.sign(canonical(out), ec.ECDSA(hashes.SHA256()))).decode("ascii")
    return out


def verify_signature(rec: dict, pub: ec.EllipticCurvePublicKey) -> bool:
    try:
        pub.verify(base64.b64decode(rec["sig"], validate=True), canonical(rec), ec.ECDSA(hashes.SHA256()))
        return True
    except (InvalidSignature, binascii.Error, ValueError):
        return False


def verify_chain(records: list[dict], pub: ec.EllipticCurvePublicKey) -> dict:
    """Vérifie toute une chaîne. Retourne {ok, count, bad_seq, reason}."""
    prev, last_seq, last_ts = GENESIS, 0, 0
    for i, rec in enumerate(records):
        try:
            validate_shape(rec)
        except ProtocolError as e:
            return {"ok": False, "count": i, "bad_seq": rec.get("seq") if isinstance(rec, dict) else None,
                    "reason": f"format : {e}"}
        if rec["seq"] != last_seq + 1:
            return {"ok": False, "count": i, "bad_seq": rec["seq"], "reason": "numéro manquant ou en double"}
        if rec["prev"] != prev:
            return {"ok": False, "count": i, "bad_seq": rec["seq"], "reason": "chaînage rompu (relevé précédent modifié ou supprimé)"}
        if rec["ts"] < last_ts:
            return {"ok": False, "count": i, "bad_seq": rec["seq"], "reason": "heure qui recule"}
        if not verify_signature(rec, pub):
            return {"ok": False, "count": i, "bad_seq": rec["seq"], "reason": "signature invalide (relevé modifié)"}
        prev, last_seq, last_ts = record_hash(rec), rec["seq"], rec["ts"]
    return {"ok": True, "count": len(records), "bad_seq": None, "reason": None}


# ---------- journal des réglages (signé par la clé du SERVEUR, ancré dans la chaîne des relevés) ----------

def config_canonical(rec: dict) -> bytes:
    return json.dumps({k: v for k, v in rec.items() if k != "sig"}, sort_keys=True,
                      separators=(",", ":"), ensure_ascii=True).encode("ascii")


def config_hash(rec: dict) -> str:
    return hashlib.sha256(config_canonical(rec) + b"|" + rec["sig"].encode("ascii")).hexdigest()


def sign_config(rec: dict, key: ec.EllipticCurvePrivateKey) -> dict:
    out = {k: v for k, v in rec.items() if k != "sig"}
    out["sig"] = base64.b64encode(key.sign(config_canonical(out), ec.ECDSA(hashes.SHA256()))).decode("ascii")
    return out


def verify_config_chain(entries: list[dict], pub: ec.EllipticCurvePublicKey, readings: list[dict]) -> dict:
    """Vérifie le journal des réglages : signatures, chaînage, et ancrage sur le bon relevé."""
    hashes_by_seq = {0: GENESIS}
    for r in readings:
        hashes_by_seq[r["seq"]] = record_hash(r)
    prev = GENESIS
    for i, e in enumerate(entries):
        n = e.get("n") if isinstance(e, dict) else None
        if not isinstance(e, dict) or e.get("type") != "config" or not isinstance(e.get("sig"), str):
            return {"ok": False, "count": i, "bad_n": n, "reason": "format"}
        if n != i + 1:
            return {"ok": False, "count": i, "bad_n": n, "reason": "réglage manquant ou en double"}
        if e.get("prev") != prev:
            return {"ok": False, "count": i, "bad_n": n, "reason": "chaînage des réglages rompu"}
        if hashes_by_seq.get(e.get("after_seq")) != e.get("anchor"):
            return {"ok": False, "count": i, "bad_n": n, "reason": "ancrage sur un relevé inexistant ou modifié"}
        try:
            pub.verify(base64.b64decode(e["sig"], validate=True), config_canonical(e), ec.ECDSA(hashes.SHA256()))
        except (InvalidSignature, binascii.Error, ValueError):
            return {"ok": False, "count": i, "bad_n": n, "reason": "signature du réglage invalide (modifié)"}
        prev = config_hash(e)
    return {"ok": True, "count": len(entries), "bad_n": None, "reason": None}
