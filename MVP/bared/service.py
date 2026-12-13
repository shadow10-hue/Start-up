"""Cœur du serveur Raqibe, sans HTTP (testable) : ingestion des relevés, journal, alertes, escalade,
comptes et droits, connexion par code, assistant de pose, réglages, rapports.

Les méthodes « internes » (readings, journal, verify, state(None)…) font confiance à l'appelant ;
le serveur HTTP appelle toujours require(user, device) avant, pour le contrôle d'accès.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import messages, protocol
from .rules import CRITICAL, PROFILES, SEUILS, Config, Engine, config_for

MAROC = timezone(timedelta(hours=1))

SCHEMA = """
CREATE TABLE IF NOT EXISTS readings(
  device TEXT NOT NULL, seq INTEGER NOT NULL, ts INTEGER NOT NULL,
  t1 INTEGER NOT NULL, t2 INTEGER NOT NULL, amps INTEGER NOT NULL,
  mains INTEGER NOT NULL, lid INTEGER NOT NULL, batt INTEGER NOT NULL,
  prev TEXT NOT NULL, sig TEXT NOT NULL, hash TEXT NOT NULL, received_at REAL NOT NULL,
  v INTEGER NOT NULL DEFAULT 1, door INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(device, seq));
CREATE TABLE IF NOT EXISTS alerts(
  id INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL, code TEXT NOT NULL,
  severity TEXT NOT NULL, raised_ts INTEGER NOT NULL, level INTEGER NOT NULL,
  status TEXT NOT NULL, ack_ts INTEGER, resolved_ts INTEGER, ack_by TEXT, cause TEXT, closed_by TEXT);
CREATE TABLE IF NOT EXISTS outbox(
  id INTEGER PRIMARY KEY AUTOINCREMENT, alert_id INTEGER NOT NULL, device TEXT NOT NULL,
  ts INTEGER NOT NULL, role TEXT NOT NULL, person TEXT NOT NULL, darija TEXT NOT NULL, fr TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '', lang TEXT NOT NULL DEFAULT 'darija', text TEXT NOT NULL DEFAULT '',
  sent_at REAL NOT NULL DEFAULT 0, reply_ts INTEGER, replied INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS rejects(
  id INTEGER PRIMARY KEY AUTOINCREMENT, received_at REAL NOT NULL, device TEXT NOT NULL,
  seq INTEGER, reason TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS organisations(
  id TEXT PRIMARY KEY, nom TEXT NOT NULL, type TEXT NOT NULL, offre TEXT NOT NULL, payeur TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sites(
  device TEXT PRIMARY KEY, org TEXT NOT NULL, nom TEXT NOT NULL, lieu TEXT NOT NULL, profile TEXT NOT NULL,
  volume_l INTEGER NOT NULL DEFAULT 0, contacts TEXT NOT NULL, urgence TEXT NOT NULL DEFAULT '{}',
  seuils TEXT NOT NULL DEFAULT '{}', statut TEXT NOT NULL, installer TEXT, certificat TEXT, photo TEXT,
  consent_ts REAL, test_started REAL, test_ok REAL, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS users(
  phone TEXT PRIMARY KEY, nom TEXT NOT NULL, role TEXT NOT NULL, org TEXT,
  sites TEXT NOT NULL DEFAULT '[]', langue TEXT NOT NULL DEFAULT 'fr');
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY, phone TEXT NOT NULL, csrf TEXT NOT NULL, expires REAL NOT NULL);
CREATE TABLE IF NOT EXISTS otp(
  phone TEXT PRIMARY KEY, salt TEXT, hash TEXT, expires REAL NOT NULL DEFAULT 0,
  fails INTEGER NOT NULL DEFAULT 0, locked_until REAL NOT NULL DEFAULT 0, sent_at REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL NOT NULL, actor TEXT NOT NULL, device TEXT,
  action TEXT NOT NULL, avant TEXT, apres TEXT);
CREATE TABLE IF NOT EXISTS config_log(
  device TEXT NOT NULL, n INTEGER NOT NULL, rec TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(device, n));
CREATE TABLE IF NOT EXISTS inbox(
  id INTEGER PRIMARY KEY AUTOINCREMENT, received_at REAL NOT NULL, sender TEXT NOT NULL, text TEXT NOT NULL,
  device TEXT, alert_id INTEGER, effect TEXT NOT NULL);
"""
# colonnes ajoutées depuis la première version (migration douce d'une base existante)
MIGRATIONS = {
    "readings": [("v", "INTEGER NOT NULL DEFAULT 1"), ("door", "INTEGER NOT NULL DEFAULT 0")],
    "alerts": [("ack_by", "TEXT"), ("cause", "TEXT"), ("closed_by", "TEXT")],
    "users": [("actif", "INTEGER NOT NULL DEFAULT 1")],
    "outbox": [("phone", "TEXT NOT NULL DEFAULT ''"), ("lang", "TEXT NOT NULL DEFAULT 'darija'"),
               ("text", "TEXT NOT NULL DEFAULT ''"), ("sent_at", "REAL NOT NULL DEFAULT 0"),
               ("reply_ts", "INTEGER"), ("replied", "INTEGER NOT NULL DEFAULT 0")],
}

OPEN = ("ouverte", "acquittée")
ROLES = ("gerant", "laiterie", "installateur", "admin")
ROLE_NAMES = {"gerant": "gérant", "laiterie": "laiterie", "installateur": "installateur", "admin": "admin"}
ORG_TYPES = ("laiterie", "cooperative", "pharmacie", "exportateur", "transporteur")
OFFRES = ("alerte", "prediction", "preuve", "reseau")
CAN = {  # qui peut faire quoi (le droit de VOIR le site est vérifié à part : require())
    "ack": {"gerant", "admin"},
    "contacts": {"gerant", "installateur", "admin"},
    "seuils": {"installateur", "admin"},
    "install": {"installateur", "admin"},
    "close": {"installateur", "admin"},
    "report": {"gerant", "laiterie", "admin"},
    "network": {"laiterie", "admin"},
    "fleet": {"admin"},
    "admin": {"admin"},
}

# Organisation interne de l'équipe Raqibe (identifiant historique « bared », gardé pour la compatibilité).
# Le rôle admin, donc la console d'administration, est réservé à ses membres.
TEAM_ORG = "bared"

PHONE_RE = re.compile(r"^\+212[5-7]\d{8}$")
TEXT_RE = re.compile(r"^[^\x00-\x1f\x7f<>]+$")
ORG_ID_RE = re.compile(r"^[a-z0-9-]{2,32}$")
CERT_RE = re.compile(r"^[A-Za-z0-9/._-]{3,40}$")

OTP_TTL_S = 300          # code valable 5 minutes
OTP_MAX_FAILS = 5        # 5 essais, puis blocage
OTP_LOCK_S = 900         # blocage 15 minutes
OTP_RESEND_S = 30        # un nouveau code au plus toutes les 30 s
SESSION_TTL_S = 12 * 3600
INSTALL_TEST_S = 120     # l'alerte de test doit arriver en moins de 2 minutes
PHOTO_MAX = 2 * 1024 * 1024
SILENT_S = 1800          # boîtier muet après 30 min sans relevé (heure réelle de réception)
CONSENT_TEXT = ("J'accepte que Raqibe enregistre les températures et les événements de ce site pour m'alerter "
                "et produire des preuves. Les données restent au Maroc et ne sont transmises qu'aux destinataires "
                "que je désigne (loi 09-08).")


class ApiError(Exception):
    def __init__(self, status: int, reason: str):
        super().__init__(reason)
        self.status, self.reason = status, reason


Rejected = ApiError  # nom historique (ingestion)


def norm_phone(raw) -> str | None:
    """Numéro marocain → forme +212XXXXXXXXX, ou None."""
    if not isinstance(raw, str) or len(raw) > 25:
        return None
    s = re.sub(r"[\s.\-()]", "", raw)
    if s.startswith("00212"):
        s = "+" + s[2:]
    elif s.startswith("212"):
        s = "+" + s
    elif re.fullmatch(r"0[5-7]\d{8}", s):
        s = "+212" + s[1:]
    return s if PHONE_RE.match(s) else None


def _text(v, field: str, n: int = 60) -> str:
    if not isinstance(v, str) or not v.strip() or len(v.strip()) > n or not TEXT_RE.match(v.strip()):
        raise ApiError(400, f"{field} invalide (1 à {n} caractères, sans balise)")
    return v.strip()


def _sha(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


def month_bounds(month: str) -> tuple[int, int]:
    if not isinstance(month, str) or not re.fullmatch(r"20\d\d-(0[1-9]|1[0-2])", month):
        raise ApiError(400, "mois invalide (AAAA-MM)")
    y, m = int(month[:4]), int(month[5:])
    a = datetime(y, m, 1, tzinfo=MAROC)
    b = datetime(y + (m == 12), m % 12 + 1, 1, tzinfo=MAROC)
    return int(a.timestamp()), int(b.timestamp())


class Bared:
    def __init__(self, db_path: Path | str, devices_path: Path | str, cfg: Config | None = None, clock=time.time):
        self.devices_path = Path(devices_path)
        self.data_dir = self.devices_path.parent
        self.default_cfg = cfg or Config()
        self.clock = clock
        self.lock = threading.RLock()
        self.db = sqlite3.connect(str(db_path), check_same_thread=False, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript(SCHEMA)
        self._migrate()
        self.server_key = self._server_key()
        self.devices: dict[str, dict] = {}
        self._keys: dict = {}
        self.engines: dict[str, Engine] = {}
        self.conds: dict[str, dict] = {}
        self.load_devices()
        self._replay()

    @property
    def cfg(self) -> Config:  # compatibilité
        return self.default_cfg

    # ---------------- démarrage ----------------
    def _migrate(self) -> None:
        for table, cols in MIGRATIONS.items():
            have = {r["name"] for r in self.db.execute(f"PRAGMA table_info({table})")}
            for name, decl in cols:
                if name not in have:
                    self.db.execute(f"ALTER TABLE {table} ADD COLUMN {name} {decl}")

    def _server_key(self):
        """Clé du serveur : signe le journal des réglages (pas les relevés, signés par la puce du boîtier)."""
        p = self.data_dir / "keys" / "server.pem"
        if not p.exists():
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(protocol.private_pem(protocol.new_private_key()))
        return protocol.load_private(p.read_bytes())

    def load_devices(self) -> None:
        data = json.loads(self.devices_path.read_text(encoding="utf-8")) if self.devices_path.exists() else {}
        keys = {}
        for dev_id, info in data.items():
            if not protocol.DEVICE_RE.match(dev_id):
                continue
            keys[dev_id] = protocol.load_public(info["pubkey"])
        self.devices = {k: {kk: vv for kk, vv in v.items() if kk != "pubkey"} | {"id": k}
                        for k, v in data.items() if k in keys}
        self._pub_pem = {k: data[k]["pubkey"] for k in keys}
        self._keys = keys
        for dev, info in self.devices.items():   # ancien format : infos du site dans devices.json
            if info.get("gerant") and self._site(dev) is None:
                self._import_legacy(dev, info)

    def _import_legacy(self, dev: str, info: dict) -> None:
        self.db.execute("INSERT OR IGNORE INTO organisations VALUES('import','Organisation importée','cooperative',"
                        "'alerte','à préciser')")
        contacts = [{"role": "gerant", "nom": info.get("gerant", ""), "tel": "", "langue": "darija"},
                    {"role": "gardien", "nom": info.get("gardien", ""), "tel": "", "langue": "darija"},
                    {"role": "frigoriste", "nom": info.get("frigoriste", ""), "tel": "", "langue": "fr"}]
        self.db.execute("INSERT INTO sites(device, org, nom, lieu, profile, volume_l, contacts, statut, created) "
                        "VALUES(?,?,?,?,?,?,?,?,?)", (dev, "import", info.get("name", dev), info.get("site", ""),
                                                      "lait", 0, json.dumps(contacts), "actif", self.clock()))

    def _replay(self) -> None:
        """Reconstruit l'état des règles depuis le journal (après redémarrage), réglages compris."""
        for dev in self.devices:
            site = self._site(dev)
            entries = self._config_entries(dev)
            eng = Engine(self._entry_cfg(entries[0]) if entries else self._site_cfg(site))
            pending = list(entries[1:]) if entries else []
            conds = {}
            for row in self.db.execute("SELECT * FROM readings WHERE device=? ORDER BY seq", (dev,)):
                while pending and pending[0]["after_seq"] < row["seq"]:
                    eng.cfg = self._entry_cfg(pending.pop(0))
                conds = eng.step(self._row_to_rec(row))
            eng.cfg = self._site_cfg(site)
            self.engines[dev], self.conds[dev] = eng, conds

    @staticmethod
    def _row_to_rec(row) -> dict:
        v = row["v"]
        rec = {k: row[k] for k in protocol.SIGNED_BY_VERSION[v] + ("sig",) if k not in ("mains", "lid", "door")}
        rec.update(mains=bool(row["mains"]), lid=bool(row["lid"]))
        if v >= 2:
            rec["door"] = bool(row["door"])
        return rec

    # ---------------- sites ----------------
    def _site(self, dev: str) -> dict | None:
        with self.lock:   # connexion SQLite partagée entre fils : toute lecture passe par le verrou
            r = self.db.execute("SELECT * FROM sites WHERE device=?", (dev,)).fetchone()
        if r is None:
            return None
        s = dict(r)
        for k in ("contacts", "urgence", "seuils"):
            s[k] = json.loads(s[k])
        return s

    @staticmethod
    def _site_cfg(site: dict | None) -> Config:
        return config_for(site["profile"], site["seuils"]) if site else Config()

    @staticmethod
    def _entry_cfg(entry: dict) -> Config:
        return config_for(entry["profile"], entry["seuils"])

    def _org(self, org_id: str) -> dict | None:
        with self.lock:
            r = self.db.execute("SELECT * FROM organisations WHERE id=?", (org_id,)).fetchone()
        return dict(r) if r else None

    # ---------------- ingestion ----------------
    def ingest(self, body: bytes) -> dict:
        try:
            rec = protocol.parse(body)
        except protocol.ProtocolError as e:
            with self.lock:
                self._reject("?", None, str(e))
            raise ApiError(400, str(e)) from None

        dev = rec["device"]
        with self.lock:
            if dev not in self._keys:
                self.load_devices()           # enrôlement fait pendant que le serveur tourne
            if dev not in self._keys:
                self._reject(dev, rec["seq"], "boîtier inconnu")
                raise ApiError(403, "boîtier inconnu")
            if not protocol.verify_signature(rec, self._keys[dev]):
                self._reject(dev, rec["seq"], "signature invalide")
                raise ApiError(403, "signature invalide")

            last = self.db.execute("SELECT seq, ts, hash FROM readings WHERE device=? ORDER BY seq DESC LIMIT 1",
                                   (dev,)).fetchone()
            last_seq, last_ts, last_hash = (last["seq"], last["ts"], last["hash"]) if last else (0, 0, protocol.GENESIS)
            if rec["seq"] <= last_seq:
                self._reject(dev, rec["seq"], "rejeu ou doublon (numéro déjà reçu)")
                raise ApiError(409, "rejeu ou doublon")
            if rec["seq"] != last_seq + 1:
                self._reject(dev, rec["seq"], f"relevés manquants après n° {last_seq}")
                raise ApiError(409, "relevés manquants")
            if rec["prev"] != last_hash:
                self._reject(dev, rec["seq"], "chaînage rompu")
                raise ApiError(409, "chaînage rompu")
            if rec["ts"] < last_ts:
                self._reject(dev, rec["seq"], "heure qui recule")
                raise ApiError(409, "heure qui recule")

            h = protocol.record_hash(rec)
            self.db.execute("BEGIN")
            try:
                self.db.execute(
                    "INSERT INTO readings(device, seq, ts, t1, t2, amps, mains, lid, batt, prev, sig, hash, "
                    "received_at, v, door) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (dev, rec["seq"], rec["ts"], rec["t1"], rec["t2"], rec["amps"], int(rec["mains"]),
                     int(rec["lid"]), rec["batt"], rec["prev"], rec["sig"], h, self.clock(), rec["v"],
                     int(rec.get("door", False))))
                eng = self.engines.get(dev)
                if eng is None:
                    eng = self.engines[dev] = Engine(self._site_cfg(self._site(dev)))
                conds = eng.step(rec)
                self.conds[dev] = conds
                self._update_alerts(dev, rec["ts"], conds, eng.metrics)
                self.db.execute("COMMIT")
            except Exception:
                self.db.execute("ROLLBACK")
                raise
        return {"ok": True, "seq": rec["seq"], "hash": h, "status": eng.status(conds)}

    def _reject(self, dev: str, seq, reason: str) -> None:
        self.db.execute("INSERT INTO rejects(received_at, device, seq, reason) VALUES(?,?,?,?)",
                        (self.clock(), dev[:32], seq if isinstance(seq, int) else None, reason[:200]))

    # ---------------- alertes et escalade ----------------
    def _send(self, alert_id: int, dev: str, ts: int, code: str, level: int, metrics: dict) -> None:
        site = self._site(dev)
        if site is None:
            return
        cfg = self.engines[dev].cfg if dev in self.engines else self._site_cfg(site)
        role = cfg.escalation[level - 1]
        contact = next((c for c in site["contacts"] if c["role"] == role), None)
        if contact is None:
            return
        first = site["contacts"][0] if site["contacts"] else {}
        ctx = {"r": contact["nom"], "g": first.get("nom", ""), "tel": first.get("tel", ""), "name": site["nom"],
               "lieu": site["lieu"], "profile": site["profile"], "technician": role == "frigoriste",
               "remaining_h": metrics.get("remaining_h"), "fatigue_pct": metrics.get("fatigue_pct"),
               "temp": metrics.get("temp"), "out_min": metrics.get("out_of_range_min"),
               "door_min": metrics.get("door_min"), "lo": cfg.range_min_c, "hi": cfg.range_max_c}
        lang = contact.get("langue", "fr")
        text = messages.build(code, level, lang, ctx)
        fr = text if lang == "fr" else messages.build(code, level, "fr", ctx)
        now = self.clock()
        self.db.execute(
            "INSERT INTO outbox(alert_id, device, ts, role, person, darija, fr, phone, lang, text, sent_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (alert_id, dev, ts, messages.ROLE_LABELS.get(role, role), contact["nom"],
             text if lang == "darija" else "", fr, contact.get("tel", ""), lang, text, now))
        # test réel de la pose : l'alerte de coupure doit arriver au premier contact en moins de 2 minutes
        if (level == 1 and code == "COUPURE" and site["statut"] == "en_attente" and site["test_started"]
                and not site["test_ok"] and now - site["test_started"] <= INSTALL_TEST_S):
            self.db.execute("UPDATE sites SET test_ok=? WHERE device=?", (now, dev))

    def _update_alerts(self, dev: str, now: int, conds: dict, metrics: dict) -> None:
        cfg = self.engines[dev].cfg
        step = cfg.escalate_min * 60
        open_rows = {r["code"]: r for r in self.db.execute(
            "SELECT * FROM alerts WHERE device=? AND status IN (?,?)", (dev, *OPEN))}
        for code, active in conds.items():
            row = open_rows.get(code)
            if active and row is None:
                sev = "agir" if code in CRITICAL else "surveiller"
                cur = self.db.execute(
                    "INSERT INTO alerts(device, code, severity, raised_ts, level, status) VALUES(?,?,?,?,1,'ouverte')",
                    (dev, code, sev, now))
                self._send(cur.lastrowid, dev, now, code, 1, metrics)
            elif active and row["status"] == "ouverte" and code in CRITICAL:  # seules les alertes critiques escaladent
                age = now - row["raised_ts"]
                nxt = row["level"] + 1
                if nxt <= len(cfg.escalation) and age >= (nxt - 1) * step and (
                        cfg.escalation[nxt - 1] != "frigoriste" or code in messages.NEEDS_FRIGORISTE):
                    self.db.execute("UPDATE alerts SET level=? WHERE id=?", (nxt, row["id"]))
                    self._send(row["id"], dev, now, code, nxt, metrics)
            elif not active and row is not None:
                self.db.execute("UPDATE alerts SET status='résolue', resolved_ts=? WHERE id=?", (now, row["id"]))

    def ack(self, alert_id: int, by: str = "tableau de bord", user: dict | None = None) -> bool:
        with self.lock:
            row = self.db.execute("SELECT * FROM alerts WHERE id=?", (alert_id,)).fetchone()
            if row is None:
                if user is not None:
                    raise ApiError(404, "alerte introuvable")
                return False
            if user is not None:
                self.require(user, row["device"], "ack")
            if row["status"] != "ouverte":
                return False
            dev_ts = self.db.execute("SELECT MAX(ts) FROM readings WHERE device=?", (row["device"],)).fetchone()[0]
            self.db.execute("UPDATE alerts SET status='acquittée', ack_ts=?, ack_by=? WHERE id=?",
                            (dev_ts or row["raised_ts"], by[:80], alert_id))
            return True

    def close_alert(self, user: dict, alert_id: int, cause) -> None:
        """L'installateur clôture une intervention en indiquant sa cause."""
        cause = _text(cause, "cause", 200)
        with self.lock:
            row = self.db.execute("SELECT * FROM alerts WHERE id=?", (alert_id,)).fetchone()
            if row is None:
                raise ApiError(404, "alerte introuvable")
            self.require(user, row["device"], "close")
            by = f"{user['nom']} ({ROLE_NAMES[user['role']]})"
            status = "acquittée" if row["status"] == "ouverte" else row["status"]
            self.db.execute("UPDATE alerts SET cause=?, closed_by=?, status=?, ack_by=COALESCE(ack_by, ?) WHERE id=?",
                            (cause, by, status, by, alert_id))
            self._audit(by, row["device"], "intervention clôturée", None, {"alerte": alert_id, "cause": cause})

    # ---------------- réponse « 1 » depuis le téléphone (passerelle WhatsApp/SMS simulée) ----------------
    def inbox(self, user: dict | None, sender, text) -> dict:
        phone = norm_phone(sender)
        text = text.strip()[:200] if isinstance(text, str) else ""
        with self.lock:
            def log(effect, dev=None, alert=None):
                self.db.execute("INSERT INTO inbox(received_at, sender, text, device, alert_id, effect) "
                                "VALUES(?,?,?,?,?,?)", (self.clock(), phone or "?", text, dev, alert, effect))
                return {"effect": effect, "alert_id": alert}

            if phone is None:
                return log("numéro invalide : ignoré")
            devs = self.visible(user) if user is not None else list(self.devices)
            sites = [s for s in (self._site(d) for d in devs) if s and any(c.get("tel") == phone for c in s["contacts"])]
            if not sites:
                return log("numéro inconnu : ignoré")
            ids = [s["device"] for s in sites]
            q = ",".join("?" * len(ids))
            alert = self.db.execute(f"SELECT * FROM alerts WHERE device IN ({q}) AND status='ouverte' "
                                    "ORDER BY raised_ts DESC, id DESC LIMIT 1", ids).fetchone()
            if text != "1":
                return log("texte enregistré, sans effet", alert["device"] if alert else ids[0])
            if alert is None:
                return log("aucune alerte ouverte", ids[0])
            site = next(s for s in sites if s["device"] == alert["device"])
            c = next(c for c in site["contacts"] if c.get("tel") == phone)
            by = f"{c['nom']} ({messages.ROLE_LABELS.get(c['role'], c['role'])}, réponse « 1 »)"
            self.ack(alert["id"], by)
            dev_ts = self.db.execute("SELECT MAX(ts) FROM readings WHERE device=?", (alert["device"],)).fetchone()[0]
            self.db.execute("UPDATE outbox SET reply_ts=?, replied=1 WHERE alert_id=? AND phone=?",
                            (dev_ts, alert["id"], phone))
            return log("alerte acquittée", alert["device"], alert["id"])

    # ---------------- comptes, connexion par code, sessions ----------------
    def get_user(self, phone: str) -> dict | None:
        with self.lock:
            r = self.db.execute("SELECT * FROM users WHERE phone=?", (phone,)).fetchone()
        if r is None:
            return None
        u = dict(r)
        u["sites"] = json.loads(u["sites"])
        return u

    def login_start(self, raw_phone) -> dict:
        """Envoie un code à 6 chiffres. Réponse identique que le numéro existe ou non."""
        phone = norm_phone(raw_phone)
        if phone is None:
            raise ApiError(400, "numéro marocain invalide (ex. 06 12 34 56 78)")
        now = self.clock()
        with self.lock:
            row = self.db.execute("SELECT * FROM otp WHERE phone=?", (phone,)).fetchone()
            if row and row["locked_until"] > now:
                raise ApiError(429, "trop d'essais : numéro bloqué 15 minutes")
            if row and now - row["sent_at"] < OTP_RESEND_S:
                raise ApiError(429, "attendez 30 secondes avant de demander un nouveau code")
            fails = row["fails"] if row and row["locked_until"] == 0 else 0
            user = self.get_user(phone)
            if user is None or not user.get("actif", 1):
                self.db.execute("INSERT OR REPLACE INTO otp(phone, salt, hash, expires, fails, locked_until, sent_at) "
                                "VALUES(?,NULL,NULL,0,?,0,?)", (phone, fails, now))
                return {"phone": phone, "code": None, "user": None}
            code = f"{secrets.randbelow(10 ** 6):06d}"
            salt = secrets.token_hex(16)
            self.db.execute("INSERT OR REPLACE INTO otp(phone, salt, hash, expires, fails, locked_until, sent_at) "
                            "VALUES(?,?,?,?,?,0,?)", (phone, salt, _sha(salt + code), now + OTP_TTL_S, fails, now))
            return {"phone": phone, "code": code, "user": user["nom"]}

    def login_verify(self, raw_phone, code) -> tuple[str, str, dict]:
        """Vérifie le code. Retourne (jeton de session, jeton anti-CSRF, utilisateur)."""
        phone = norm_phone(raw_phone)
        bad = ApiError(401, "code incorrect ou expiré")
        if phone is None:
            raise bad
        now = self.clock()
        with self.lock:
            row = self.db.execute("SELECT * FROM otp WHERE phone=?", (phone,)).fetchone()
            if row is None:
                raise bad
            if row["locked_until"] > now:
                raise ApiError(429, "trop d'essais : numéro bloqué 15 minutes")
            ok = (row["hash"] is not None and now <= row["expires"] and isinstance(code, str)
                  and re.fullmatch(r"\d{6}", code) is not None
                  and hmac.compare_digest(_sha(row["salt"] + code), row["hash"]))
            if not ok:
                fails = row["fails"] + 1
                if fails >= OTP_MAX_FAILS:
                    self.db.execute("UPDATE otp SET fails=0, locked_until=?, hash=NULL WHERE phone=?",
                                    (now + OTP_LOCK_S, phone))
                    raise ApiError(429, "trop d'essais : numéro bloqué 15 minutes")
                self.db.execute("UPDATE otp SET fails=? WHERE phone=?", (fails, phone))
                raise bad
            self.db.execute("DELETE FROM otp WHERE phone=?", (phone,))
            user = self.get_user(phone)
            if user is None or not user.get("actif", 1):
                raise bad
            # TODO (laiterie et admin) : deuxième facteur (clé de sécurité FIDO2 ou application TOTP)
            # exigé avant d'ouvrir la session. Non implémenté dans le MVP.
            token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(24)
            self.db.execute("DELETE FROM sessions WHERE expires < ?", (now,))
            self.db.execute("INSERT INTO sessions VALUES(?,?,?,?)", (_sha(token), phone, csrf, now + SESSION_TTL_S))
            return token, csrf, user

    def session(self, token) -> tuple[dict, str] | None:
        if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{20,80}", token):
            return None
        with self.lock:
            r = self.db.execute("SELECT * FROM sessions WHERE token_hash=?", (_sha(token),)).fetchone()
            if r is None or r["expires"] < self.clock():
                return None
            user = self.get_user(r["phone"])
            return (user, r["csrf"]) if user and user.get("actif", 1) else None

    def logout(self, token) -> None:
        if isinstance(token, str):
            with self.lock:
                self.db.execute("DELETE FROM sessions WHERE token_hash=?", (_sha(token),))

    @staticmethod
    def public_user(u: dict) -> dict:
        return {"phone": u["phone"], "nom": u["nom"], "role": u["role"], "role_nom": ROLE_NAMES[u["role"]],
                "org": u["org"], "langue": u["langue"],
                "second_facteur": "à implémenter" if u["role"] in ("laiterie", "admin") else None}

    # ---------------- contrôle d'accès ----------------
    def visible(self, user: dict) -> list[str]:
        """Sites que l'utilisateur a le droit de voir."""
        rows = self.db.execute("SELECT device, org, installer FROM sites ORDER BY device").fetchall()
        role = user["role"]
        if role == "admin":
            return [r["device"] for r in rows] if user.get("org") == TEAM_ORG else []
        if role == "laiterie":
            return [r["device"] for r in rows if r["org"] == user["org"]]
        if role == "installateur":
            return [r["device"] for r in rows if r["installer"] == user["phone"]]
        return [r["device"] for r in rows if r["device"] in user["sites"]]

    def require(self, user: dict, dev, action: str | None = None) -> dict:
        """404 si le site n'est pas visible (on ne révèle pas son existence), 403 si l'action est interdite."""
        with self.lock:
            if not isinstance(dev, str) or dev not in self.visible(user):
                raise ApiError(404, "site introuvable")
            if action is not None:
                self.allow(user, action)
            return self._site(dev)

    @staticmethod
    def allow(user: dict, action: str) -> None:
        if user["role"] not in CAN[action]:
            raise ApiError(403, "action non autorisée pour ce rôle")
        if user["role"] == "admin" and user.get("org") != TEAM_ORG:
            # défense en profondeur : un compte admin hors de l'équipe (ancienne base, erreur) n'a aucun droit
            raise ApiError(403, "rôle admin réservé à l'équipe Raqibe")

    @staticmethod
    def _check_team_admin(role: str, org) -> None:
        if role == "admin" and org != TEAM_ORG:
            raise ApiError(400, "le rôle admin est réservé aux membres de l'équipe Raqibe")

    # ---------------- journal des réglages (audit + chaîne signée) ----------------
    def _audit(self, actor: str, dev: str | None, action: str, avant, apres) -> None:
        self.db.execute("INSERT INTO audit(ts, actor, device, action, avant, apres) VALUES(?,?,?,?,?,?)",
                        (self.clock(), actor, dev, action,
                         None if avant is None else json.dumps(avant, ensure_ascii=False),
                         None if apres is None else json.dumps(apres, ensure_ascii=False)))

    def _config_entries(self, dev: str) -> list[dict]:
        return [json.loads(r["rec"]) for r in
                self.db.execute("SELECT rec FROM config_log WHERE device=? ORDER BY n", (dev,))]

    def _chain_config(self, dev: str, actor: str, changes: dict) -> dict:
        """Inscrit un changement de configuration, signé par la clé du serveur et ancré dans la chaîne des relevés."""
        site = self._site(dev)
        last = self.db.execute("SELECT seq, hash FROM readings WHERE device=? ORDER BY seq DESC LIMIT 1",
                               (dev,)).fetchone()
        prev = self.db.execute("SELECT n, hash FROM config_log WHERE device=? ORDER BY n DESC LIMIT 1",
                               (dev,)).fetchone()
        rec = {"type": "config", "v": 1, "device": dev, "n": (prev["n"] + 1) if prev else 1,
               "ts": int(self.clock()), "after_seq": last["seq"] if last else 0,
               "anchor": last["hash"] if last else protocol.GENESIS, "actor": actor, "changes": changes,
               "profile": site["profile"], "seuils": site["seuils"],
               "prev": prev["hash"] if prev else protocol.GENESIS}
        rec = protocol.sign_config(rec, self.server_key)
        self.db.execute("INSERT INTO config_log VALUES(?,?,?,?)",
                        (dev, rec["n"], json.dumps(rec, ensure_ascii=False), protocol.config_hash(rec)))
        return rec

    def _actor(self, user: dict) -> str:
        return f"{user['nom']} ({ROLE_NAMES[user['role']]})"

    # ---------------- réglages du site ----------------
    def _check_contacts(self, contacts, escalation: tuple, require_tel: bool = True) -> list[dict]:
        if not isinstance(contacts, list) or len(contacts) != len(escalation):
            raise ApiError(400, f"il faut {len(escalation)} contacts : " + ", ".join(escalation))
        out = []
        for c, role in zip(contacts, escalation):
            if not isinstance(c, dict) or c.get("role") != role:
                raise ApiError(400, f"contact attendu : {role}")
            tel = norm_phone(c.get("tel"))
            if require_tel and tel is None:
                raise ApiError(400, f"numéro du {messages.ROLE_LABELS.get(role, role)} invalide")
            lang = c.get("langue")
            if lang not in messages.LANGS:
                raise ApiError(400, "langue invalide (darija, fr ou en)")
            out.append({"role": role, "nom": _text(c.get("nom"), "nom du contact"), "tel": tel or "", "langue": lang})
        return out

    def set_contacts(self, user: dict, dev, contacts) -> dict:
        with self.lock:
            site = self.require(user, dev, "contacts")
            cfg = self._site_cfg(site)
            new = self._check_contacts(contacts, cfg.escalation)
            self.db.execute("UPDATE sites SET contacts=? WHERE device=?", (json.dumps(new, ensure_ascii=False), dev))
            self._audit(self._actor(user), dev, "contacts", site["contacts"], new)
            self._sync_user_lang(new)
            return {"contacts": new}

    def set_lang(self, user: dict, dev, role, lang) -> dict:
        with self.lock:
            site = self.require(user, dev, "contacts")
            if lang not in messages.LANGS:
                raise ApiError(400, "langue invalide (darija, fr ou en)")
            contacts = [dict(c) for c in site["contacts"]]
            c = next((c for c in contacts if c["role"] == role), None)
            if c is None:
                raise ApiError(400, "contact inconnu")
            before = c["langue"]
            c["langue"] = lang
            self.db.execute("UPDATE sites SET contacts=? WHERE device=?", (json.dumps(contacts, ensure_ascii=False), dev))
            self._audit(self._actor(user), dev, "langue", {"role": role, "langue": before}, {"role": role, "langue": lang})
            self._sync_user_lang(contacts)
            return {"role": role, "langue": lang}

    def _sync_user_lang(self, contacts: list[dict]) -> None:
        for c in contacts:
            if c.get("tel"):
                self.db.execute("UPDATE users SET langue=? WHERE phone=? AND role='gerant'", (c["langue"], c["tel"]))

    def set_seuils(self, user: dict, dev, changes) -> dict:
        """Seuls l'installateur et l'admin modifient les seuils : verrouillés pour garantir la preuve."""
        with self.lock:
            site = self.require(user, dev, "seuils")
            if not isinstance(changes, dict) or not changes:
                raise ApiError(400, "aucun seuil à modifier")
            cur = self._site_cfg(site).seuils()
            new = dict(site["seuils"])
            diff = {}
            for k, v in changes.items():
                if k not in SEUILS:
                    raise ApiError(400, f"seuil inconnu : {str(k)[:40]}")
                if type(v) not in (int, float):
                    raise ApiError(400, f"{k} doit être un nombre")
                lo, hi = SEUILS[k][1:]
                if not lo <= v <= hi:
                    raise ApiError(400, f"{k} hors bornes ({lo} à {hi})")
                if float(v) != cur[k]:
                    new[k] = float(v)
                    diff[k] = [cur[k], float(v)]
            after = config_for(site["profile"], new)
            if after.range_min_c >= after.range_max_c:
                raise ApiError(400, "la plage minimale doit être inférieure à la plage maximale")
            if not diff:
                return {"seuils": cur, "changes": {}}
            self.db.execute("UPDATE sites SET seuils=? WHERE device=?", (json.dumps(new), dev))
            self._audit(self._actor(user), dev, "seuils", {k: d[0] for k, d in diff.items()},
                        {k: d[1] for k, d in diff.items()})
            self._chain_config(dev, self._actor(user), {"seuils": diff})
            if dev in self.engines:
                self.engines[dev].cfg = after
            return {"seuils": after.seuils(), "changes": diff}

    def set_profile(self, user: dict, dev, profile) -> dict:
        with self.lock:
            site = self.require(user, dev, "seuils")
            if profile not in PROFILES or not PROFILES[profile].get("disponible"):
                raise ApiError(400, "profil inconnu ou non disponible")
            if profile == site["profile"]:
                return {"profile": profile}
            self.db.execute("UPDATE sites SET profile=?, seuils='{}' WHERE device=?", (profile, dev))
            self._audit(self._actor(user), dev, "profil", site["profile"], profile)
            self._chain_config(dev, self._actor(user), {"profil": [site["profile"], profile]})
            if dev in self.engines:
                self.engines[dev].cfg = config_for(profile)
            return {"profile": profile}

    def site_detail(self, user: dict, dev) -> dict:
        with self.lock:
            site = self.require(user, dev)
            cfg = self._site_cfg(site)
            prof = PROFILES[site["profile"]]
            org = self._org(site["org"]) or {}
            audit = [dict(r) for r in self.db.execute(
                "SELECT ts, actor, action, avant, apres FROM audit WHERE device=? ORDER BY id DESC LIMIT 20", (dev,))]
            role = user["role"]
            return {
                "device": dev, "nom": site["nom"], "lieu": site["lieu"], "statut": site["statut"],
                "volume_l": site["volume_l"], "organisation": org.get("nom", ""), "offre": org.get("offre", ""),
                "profile": {"id": prof["id"], "nom": prof["nom"], "a_verifier": prof["a_verifier"],
                            "actions": prof["actions"], "regles": prof["regles"], "placement": prof["placement"]},
                "contacts": site["contacts"], "urgence": site["urgence"], "seuils": cfg.seuils(),
                "seuils_modifiables": role in CAN["seuils"],
                "contacts_modifiables": role in CAN["contacts"],
                "escalade": [messages.ROLE_LABELS.get(r, r) for r in cfg.escalation],
                "escalade_min": cfg.escalate_min,
                "audit": audit,
            }

    # ---------------- assistant de pose (installateur) ----------------
    def install_list(self, user: dict) -> dict:
        self.allow(user, "install")
        with self.lock:
            self.load_devices()       # boîtiers enrôlés pendant que le serveur tourne
            sited = {r["device"]: r for r in self.db.execute("SELECT device, statut, installer FROM sites")}
            free = [d for d in self.devices if d not in sited]
            mine = [d for d, r in sited.items() if r["statut"] == "en_attente"
                    and (r["installer"] == user["phone"] or user["role"] == "admin")]
            orgs = [dict(r) for r in self.db.execute("SELECT id, nom, type, offre FROM organisations ORDER BY nom")]
        profiles = [{"id": p["id"], "nom": p["nom"], "disponible": p.get("disponible", False),
                     "escalade": p["escalade"], "placement": p["placement"], "capteurs": p["capteurs"],
                     "a_verifier": p["a_verifier"]} for p in PROFILES.values()]
        return {"libres": sorted(free), "en_attente": sorted(mine), "organisations": orgs, "profils": profiles,
                "consentement": CONSENT_TEXT}

    def _own_pending(self, user: dict, dev) -> dict:
        self.allow(user, "install")
        site = self._site(dev) if isinstance(dev, str) else None
        if site is None or site["statut"] != "en_attente" or (
                site["installer"] != user["phone"] and user["role"] != "admin"):
            raise ApiError(404, "pose introuvable")
        return site

    def install_save(self, user: dict, data) -> dict:
        self.allow(user, "install")
        if not isinstance(data, dict):
            raise ApiError(400, "données invalides")
        dev = data.get("device")
        with self.lock:
            if not isinstance(dev, str) or dev not in self.devices:
                raise ApiError(400, "boîtier non enrôlé")
            existing = self._site(dev)
            if existing is not None:
                self._own_pending(user, dev)
            prof = data.get("profile")
            if prof not in PROFILES or not PROFILES[prof].get("disponible"):
                raise ApiError(400, "profil inconnu ou non disponible")
            org = data.get("organisation")
            if not isinstance(org, str) or self._org(org) is None:
                raise ApiError(400, "organisation inconnue")
            nom = _text(data.get("nom"), "nom du site")
            lieu = _text(data.get("lieu"), "lieu", 80)
            vol = data.get("volume_l")
            if type(vol) is not int or not 1 <= vol <= 50000:
                raise ApiError(400, "volume invalide (1 à 50 000 litres)")
            contacts = self._check_contacts(data.get("contacts"), tuple(PROFILES[prof]["escalade"]))
            urg = data.get("urgence") or {}
            if not isinstance(urg, dict) or type(urg.get("groupe", False)) is not bool \
                    or type(urg.get("secours", False)) is not bool:
                raise ApiError(400, "procédure d'urgence invalide")
            tel_l = urg.get("tel_laiterie") or ""
            if tel_l and norm_phone(tel_l) is None:
                raise ApiError(400, "numéro de la laiterie invalide")
            urgence = {"groupe": urg.get("groupe", False), "secours": urg.get("secours", False),
                       "tel_laiterie": norm_phone(tel_l) if tel_l else ""}
            cert = data.get("certificat") or ""
            if cert and not CERT_RE.match(cert):
                raise ApiError(400, "numéro de certificat invalide")
            consent = data.get("accord") is True
            now = self.clock()
            if existing is None:
                self.db.execute(
                    "INSERT INTO sites(device, org, nom, lieu, profile, volume_l, contacts, urgence, statut, installer, "
                    "certificat, consent_ts, created) VALUES(?,?,?,?,?,?,?,?,'en_attente',?,?,?,?)",
                    (dev, org, nom, lieu, prof, vol, json.dumps(contacts, ensure_ascii=False),
                     json.dumps(urgence), user["phone"], cert or None, now if consent else None, now))
            else:
                self.db.execute(
                    "UPDATE sites SET org=?, nom=?, lieu=?, profile=?, volume_l=?, contacts=?, urgence=?, seuils='{}', "
                    "certificat=?, consent_ts=COALESCE(consent_ts, ?) WHERE device=?",
                    (org, nom, lieu, prof, vol, json.dumps(contacts, ensure_ascii=False), json.dumps(urgence),
                     cert or None, now if consent else None, dev))
                if not consent:
                    self.db.execute("UPDATE sites SET consent_ts=NULL WHERE device=?", (dev,))
            self._audit(self._actor(user), dev, "pose (brouillon)", None,
                        {"profil": prof, "nom": nom, "lieu": lieu, "accord_09_08": consent})
            eng = self.engines.get(dev)
            if eng is not None:
                eng.cfg = config_for(prof)
            return self.install_status(user, dev)

    def install_test(self, user: dict, dev) -> dict:
        with self.lock:
            self._own_pending(user, dev)
            self.db.execute("UPDATE sites SET test_started=?, test_ok=NULL WHERE device=?", (self.clock(), dev))
            return self.install_status(user, dev)

    def install_photo(self, user: dict, dev, ctype: str, data: bytes) -> dict:
        with self.lock:
            self._own_pending(user, dev)
            if len(data) > PHOTO_MAX:
                raise ApiError(413, "photo trop grande (2 Mo maximum)")
            kinds = {"image/jpeg": (b"\xff\xd8\xff", "jpg"), "image/png": (b"\x89PNG\r\n\x1a\n", "png")}
            if ctype not in kinds or not data.startswith(kinds[ctype][0]):
                raise ApiError(415, "photo JPEG ou PNG attendue")
            d = self.data_dir / "photos"
            d.mkdir(parents=True, exist_ok=True)
            name = f"{dev}_{secrets.token_hex(8)}.{kinds[ctype][1]}"
            (d / name).write_bytes(data)
            self.db.execute("UPDATE sites SET photo=? WHERE device=?", (name, dev))
            self._audit(self._actor(user), dev, "photo du scellé", None, {"taille": len(data)})
            return self.install_status(user, dev)

    def install_status(self, user: dict, dev) -> dict:
        site = self._site(dev)
        if site is None:
            raise ApiError(404, "pose introuvable")
        now = self.clock()
        if not site["test_started"]:
            test = "non lancé"
        elif site["test_ok"]:
            test = f"réussi : alerte reçue en {round(site['test_ok'] - site['test_started'])} s"
        elif now - site["test_started"] > INSTALL_TEST_S:
            test = "échoué : pas d'alerte en moins de 2 minutes, relancez le test"
        else:
            test = f"en cours ({round(now - site['test_started'])} s) : coupez le secteur"
        org = self._org(site["org"]) or {}
        missing = []
        if not site["test_ok"]:
            missing.append("test réel réussi")
        if not site["consent_ts"]:
            missing.append("accord du gérant (loi 09-08)")
        if not site["photo"]:
            missing.append("photo du scellé")
        if org.get("offre") == "preuve" and not site["certificat"]:
            missing.append("numéro du certificat d'étalonnage")
        return {"device": dev, "statut": site["statut"], "test": test, "test_ok": bool(site["test_ok"]),
                "photo": bool(site["photo"]), "accord": bool(site["consent_ts"]), "manque": missing}

    def install_validate(self, user: dict, dev) -> dict:
        with self.lock:
            site = self._own_pending(user, dev)
            st = self.install_status(user, dev)
            if st["manque"]:
                raise ApiError(409, "pose en attente : il manque " + ", ".join(st["manque"]))
            self.db.execute("UPDATE sites SET statut='actif' WHERE device=?", (dev,))
            first = site["contacts"][0]
            u = self.get_user(first["tel"])
            if u is None:
                self.db.execute("INSERT INTO users(phone, nom, role, org, sites, langue) VALUES(?,?,?,?,?,?)",
                                (first["tel"], first["nom"], "gerant", site["org"], json.dumps([dev]), first["langue"]))
            elif u["role"] == "gerant" and dev not in u["sites"]:
                self.db.execute("UPDATE users SET sites=? WHERE phone=?", (json.dumps(u["sites"] + [dev]), u["phone"]))
            accord = datetime.fromtimestamp(site["consent_ts"], MAROC).isoformat(timespec="seconds")
            self._audit(self._actor(user), dev, "pose validée", None,
                        {"profil": site["profile"], "accord_09_08": accord})
            self._chain_config(dev, self._actor(user), {"pose": {"profil": site["profile"], "accord_09_08": accord,
                                                                 "certificat": site["certificat"] or ""}})
            return self.install_status(user, dev)

    # ---------------- administration ----------------
    def create_org(self, user: dict, data) -> dict:
        self.allow(user, "admin")
        if not isinstance(data, dict):
            raise ApiError(400, "données invalides")
        oid = data.get("id")
        if not isinstance(oid, str) or not ORG_ID_RE.match(oid):
            raise ApiError(400, "identifiant invalide (a-z, 0-9, tiret)")
        if data.get("type") not in ORG_TYPES or data.get("offre") not in OFFRES:
            raise ApiError(400, "type ou offre invalide")
        org = {"id": oid, "nom": _text(data.get("nom"), "nom"), "type": data["type"], "offre": data["offre"],
               "payeur": _text(data.get("payeur"), "payeur")}
        with self.lock:
            if self._org(oid):
                raise ApiError(409, "organisation déjà créée")
            self.db.execute("INSERT INTO organisations VALUES(:id,:nom,:type,:offre,:payeur)", org)
            self._audit(self._actor(user), None, "organisation créée", None, org)
        return org

    def create_user(self, user: dict, data) -> dict:
        self.allow(user, "admin")
        if not isinstance(data, dict):
            raise ApiError(400, "données invalides")
        phone = norm_phone(data.get("phone"))
        if phone is None:
            raise ApiError(400, "numéro invalide")
        role = data.get("role")
        if role not in ROLES:
            raise ApiError(400, "rôle invalide")
        lang = data.get("langue", "fr")
        if lang not in messages.LANGS:
            raise ApiError(400, "langue invalide")
        org = data.get("org") or None
        with self.lock:
            if org is not None and (not isinstance(org, str) or self._org(org) is None):
                raise ApiError(400, "organisation inconnue")
            if role in ("gerant", "laiterie") and org is None:
                raise ApiError(400, "organisation obligatoire pour ce rôle")
            self._check_team_admin(role, org)
            sites = data.get("sites") or []
            if not isinstance(sites, list) or any(not isinstance(s, str) or self._site(s) is None for s in sites):
                raise ApiError(400, "site inconnu")
            if self.get_user(phone):
                raise ApiError(409, "utilisateur déjà créé")
            u = {"phone": phone, "nom": _text(data.get("nom"), "nom"), "role": role, "org": org,
                 "sites": json.dumps(sites), "langue": lang}
            self.db.execute("INSERT INTO users(phone, nom, role, org, sites, langue) "
                            "VALUES(:phone,:nom,:role,:org,:sites,:langue)", u)
            self._audit(self._actor(user), None, "utilisateur créé", None, {"nom": u["nom"], "role": role})
        return self.public_user(self.get_user(phone))

    def orgs(self) -> list[dict]:
        with self.lock:
            return [dict(r) for r in self.db.execute("SELECT * FROM organisations ORDER BY nom")]

    # ---------------- console d'administration (équipe Raqibe) ----------------
    def _admin_target(self, user: dict, raw_phone) -> dict:
        """Compte visé par une action d'administration (l'appelant doit être admin)."""
        self.allow(user, "admin")
        phone = norm_phone(raw_phone)
        target = self.get_user(phone) if phone else None
        if target is None:
            raise ApiError(404, "utilisateur introuvable")
        return target

    def _active_admins(self) -> int:
        return self.db.execute("SELECT COUNT(*) FROM users WHERE role='admin' AND actif=1").fetchone()[0]

    def _guard_admin(self, user: dict, target: dict, losing_admin: bool) -> None:
        """Jamais d'action sur son propre compte, jamais de plateforme sans admin actif."""
        if target["phone"] == user["phone"]:
            raise ApiError(409, "action impossible sur votre propre compte")
        if losing_admin and target["role"] == "admin" and target.get("actif", 1) and self._active_admins() <= 1:
            raise ApiError(409, "il doit rester au moins un admin actif")

    def update_user(self, user: dict, raw_phone, data) -> dict:
        if not isinstance(data, dict):
            raise ApiError(400, "données invalides")
        with self.lock:
            t = self._admin_target(user, raw_phone)
            role = data.get("role", t["role"])
            if role not in ROLES:
                raise ApiError(400, "rôle invalide")
            if role != t["role"]:
                self._guard_admin(user, t, losing_admin=(t["role"] == "admin"))
            lang = data.get("langue", t["langue"])
            if lang not in messages.LANGS:
                raise ApiError(400, "langue invalide")
            org = data.get("org", t["org"]) or None
            if org is not None and (not isinstance(org, str) or self._org(org) is None):
                raise ApiError(400, "organisation inconnue")
            if role in ("gerant", "laiterie") and org is None:
                raise ApiError(400, "organisation obligatoire pour ce rôle")
            self._check_team_admin(role, org)
            sites = data.get("sites", t["sites"])
            if not isinstance(sites, list) or len(sites) > 200 or any(
                    not isinstance(x, str) or self._site(x) is None for x in sites):
                raise ApiError(400, "site inconnu")
            nom = _text(data.get("nom", t["nom"]), "nom")
            avant = {k: t[k] for k in ("nom", "role", "org", "sites", "langue")}
            apres = {"nom": nom, "role": role, "org": org, "sites": sites, "langue": lang}
            self.db.execute("UPDATE users SET nom=?, role=?, org=?, sites=?, langue=? WHERE phone=?",
                            (nom, role, org, json.dumps(sites), lang, t["phone"]))
            if role != t["role"]:   # nouveaux droits : on oblige à se reconnecter
                self.db.execute("DELETE FROM sessions WHERE phone=?", (t["phone"],))
            self._audit(self._actor(user), None, f"utilisateur modifié : {t['phone']}", avant, apres)
            return self._admin_user(self.get_user(t["phone"]))

    def set_user_active(self, user: dict, raw_phone, actif: bool) -> dict:
        with self.lock:
            t = self._admin_target(user, raw_phone)
            if not actif:
                self._guard_admin(user, t, losing_admin=True)
            self.db.execute("UPDATE users SET actif=? WHERE phone=?", (1 if actif else 0, t["phone"]))
            if not actif:
                self.db.execute("DELETE FROM sessions WHERE phone=?", (t["phone"],))
                self.db.execute("DELETE FROM otp WHERE phone=?", (t["phone"],))
            self._audit(self._actor(user), None, ("compte réactivé : " if actif else "compte suspendu : ") + t["phone"],
                        None, {"nom": t["nom"], "role": t["role"]})
            return self._admin_user(self.get_user(t["phone"]))

    def delete_user(self, user: dict, raw_phone) -> dict:
        """Supprime le compte (pas les contacts d'escalade des sites, ni le journal d'audit)."""
        with self.lock:
            t = self._admin_target(user, raw_phone)
            self._guard_admin(user, t, losing_admin=True)
            for table in ("sessions", "otp", "users"):
                self.db.execute(f"DELETE FROM {table} WHERE phone=?", (t["phone"],))
            self._audit(self._actor(user), None, f"compte supprimé : {t['phone']}",
                        {"nom": t["nom"], "role": t["role"], "org": t["org"]}, None)
            return {"ok": True}

    def revoke_sessions(self, user: dict, raw_phone) -> dict:
        with self.lock:
            t = self._admin_target(user, raw_phone)
            n = self.db.execute("DELETE FROM sessions WHERE phone=?", (t["phone"],)).rowcount
            self._audit(self._actor(user), None, f"sessions fermées : {t['phone']}", None, {"sessions": n})
            return {"sessions_fermees": n}

    def unlock_otp(self, user: dict, raw_phone) -> dict:
        with self.lock:
            t = self._admin_target(user, raw_phone)
            self.db.execute("DELETE FROM otp WHERE phone=?", (t["phone"],))
            self._audit(self._actor(user), None, f"connexion débloquée : {t['phone']}", None, None)
            return self._admin_user(self.get_user(t["phone"]))

    def update_org(self, user: dict, oid, data) -> dict:
        self.allow(user, "admin")
        if not isinstance(data, dict):
            raise ApiError(400, "données invalides")
        with self.lock:
            org = self._org(oid) if isinstance(oid, str) else None
            if org is None:
                raise ApiError(404, "organisation introuvable")
            new = {"id": org["id"], "nom": _text(data.get("nom", org["nom"]), "nom"),
                   "type": data.get("type", org["type"]), "offre": data.get("offre", org["offre"]),
                   "payeur": _text(data.get("payeur", org["payeur"]), "payeur")}
            if new["type"] not in ORG_TYPES or new["offre"] not in OFFRES:
                raise ApiError(400, "type ou offre invalide")
            self.db.execute("UPDATE organisations SET nom=:nom, type=:type, offre=:offre, payeur=:payeur WHERE id=:id",
                            new)
            self._audit(self._actor(user), None, f"organisation modifiée : {org['id']}", dict(org), new)
            return new

    def _admin_user(self, u: dict) -> dict:
        now = self.clock()
        out = self.public_user(u)
        out["actif"] = bool(u.get("actif", 1))
        out["sites"] = u["sites"]
        out["sessions"] = self.db.execute("SELECT COUNT(*) FROM sessions WHERE phone=? AND expires>=?",
                                          (u["phone"], now)).fetchone()[0]
        otp = self.db.execute("SELECT locked_until FROM otp WHERE phone=?", (u["phone"],)).fetchone()
        out["bloque_jusqua"] = otp["locked_until"] if otp and otp["locked_until"] > now else None
        return out

    def admin_users(self, user: dict) -> list[dict]:
        self.allow(user, "admin")
        with self.lock:
            return [self._admin_user(self.get_user(r["phone"]))
                    for r in self.db.execute("SELECT phone FROM users ORDER BY role, nom")]

    def admin_sites(self, user: dict) -> list[dict]:
        self.allow(user, "admin")
        with self.lock:
            out = []
            for r in self.db.execute("SELECT device FROM sites ORDER BY device").fetchall():
                site = self._site(r["device"])
                org = self._org(site["org"]) or {}
                last = self.db.execute("SELECT MAX(received_at) FROM readings WHERE device=?",
                                       (site["device"],)).fetchone()[0]
                eng = self.engines.get(site["device"])
                out.append({"device": site["device"], "nom": site["nom"], "lieu": site["lieu"],
                            "statut": site["statut"], "profile": site["profile"],
                            "profile_nom": PROFILES[site["profile"]]["nom"], "org": site["org"],
                            "organisation": org.get("nom", ""), "offre": org.get("offre", ""),
                            "gerant": site["contacts"][0]["nom"] if site["contacts"] else "",
                            "etat": eng.status(self.conds.get(site["device"], {})) if eng and last else "inconnu",
                            "dernier_releve": last})
            return out

    def admin_overview(self, user: dict) -> dict:
        self.allow(user, "admin")
        now = self.clock()
        with self.lock:
            one = lambda q, *a: self.db.execute(q, a).fetchone()[0]
            roles = {r["role"]: r["n"] for r in self.db.execute("SELECT role, COUNT(*) n FROM users GROUP BY role")}
            fleet = self.fleet(user)
            return {
                "utilisateurs": one("SELECT COUNT(*) FROM users"),
                "suspendus": one("SELECT COUNT(*) FROM users WHERE actif=0"),
                "par_role": {ROLE_NAMES[k]: roles.get(k, 0) for k in ROLES},
                "sessions_actives": one("SELECT COUNT(*) FROM sessions WHERE expires>=?", now),
                "organisations": one("SELECT COUNT(*) FROM organisations"),
                "sites": one("SELECT COUNT(*) FROM sites"),
                "boitiers": len(fleet), "boitiers_muets": sum(1 for b in fleet if b["muet"]),
                "alertes_ouvertes": one("SELECT COUNT(*) FROM alerts WHERE status IN (?,?)", *OPEN),
                "releves": one("SELECT COUNT(*) FROM readings"),
                "releves_refuses_24h": one("SELECT COUNT(*) FROM rejects WHERE received_at>=?", now - 86400),
                "messages_24h": one("SELECT COUNT(*) FROM outbox WHERE sent_at>=?", now - 86400),
                "second_facteur_admin": "à implémenter",
            }

    def audit_log(self, user: dict, limit: int = 200) -> list[dict]:
        self.allow(user, "admin")
        limit = max(1, min(int(limit), 500))
        with self.lock:
            return [dict(r) for r in self.db.execute(
                "SELECT id, ts, actor, device, action, avant, apres FROM audit ORDER BY id DESC LIMIT ?", (limit,))]

    def users(self) -> list[dict]:
        with self.lock:
            phones = [r["phone"] for r in self.db.execute("SELECT phone FROM users ORDER BY role, nom")]
            return [self.public_user(self.get_user(p)) for p in phones]

    # ---------------- lecture ----------------
    def state(self, user: dict | None = None) -> dict:
        with self.lock:
            devs_ids = self.visible(user) if user is not None else [
                r["device"] for r in self.db.execute("SELECT device FROM sites ORDER BY device")]
            devs = []
            for dev in devs_ids:
                site = self._site(dev)
                if site is None:
                    continue
                last = self.db.execute("SELECT * FROM readings WHERE device=? ORDER BY seq DESC LIMIT 1",
                                       (dev,)).fetchone()
                eng = self.engines.get(dev)
                conds = self.conds.get(dev, {})
                cfg = eng.cfg if eng else self._site_cfg(site)
                contacts = site["contacts"]
                devs.append({
                    "id": dev, "name": site["nom"], "site": site["lieu"], "statut": site["statut"],
                    "gerant": contacts[0]["nom"] if contacts else "",
                    "profile": site["profile"], "profile_nom": PROFILES[site["profile"]]["nom"],
                    "contacts": [{"role": c["role"], "role_nom": messages.ROLE_LABELS.get(c["role"], c["role"]),
                                  "nom": c["nom"], "tel": c["tel"], "langue": c["langue"]} for c in contacts],
                    "status": eng.status(conds) if eng and last else "inconnu",
                    "last": None if last is None else {
                        "seq": last["seq"], "ts": last["ts"], "t1": last["t1"] / 10, "t2": last["t2"] / 10,
                        "amps": last["amps"], "mains": bool(last["mains"]), "lid": bool(last["lid"]),
                        "door": bool(last["door"]), "batt": last["batt"], "received_at": last["received_at"]},
                    "metrics": eng.metrics if eng else {},
                    "active": sorted(c for c, v in conds.items() if v),
                    "params": {"target_c": cfg.target_c, "range_min_c": cfg.range_min_c,
                               "range_max_c": cfg.range_max_c, "probes": cfg.probes, "modele": cfg.modele},
                })
            q = ",".join("?" * len(devs_ids)) or "''"
            alerts = [dict(r) for r in self.db.execute(
                f"SELECT * FROM alerts WHERE device IN ({q}) ORDER BY id DESC LIMIT 60", devs_ids)]
            for a in alerts:
                a["title"] = messages.TITLES.get(a["code"], a["code"])
            outbox = [dict(r) for r in self.db.execute(
                f"SELECT * FROM outbox WHERE device IN ({q}) ORDER BY id DESC LIMIT 80", devs_ids)]
            if user is None or user["role"] == "admin":
                rejects = [dict(r) for r in self.db.execute("SELECT * FROM rejects ORDER BY id DESC LIMIT 20")]
            else:
                rejects = [dict(r) for r in self.db.execute(
                    f"SELECT * FROM rejects WHERE device IN ({q}) ORDER BY id DESC LIMIT 20", devs_ids)]
        return {"devices": devs, "alerts": alerts, "outbox": outbox, "rejects": rejects,
                "params": {"budget_log10": self.default_cfg.budget_log10, "target_c": self.default_cfg.target_c}}

    def readings(self, dev: str, limit: int = 400) -> list[dict]:
        if dev not in self.devices:
            raise KeyError(dev)
        limit = max(1, min(int(limit), 2000))
        with self.lock:
            rows = self.db.execute(
                "SELECT seq, ts, t1, t2, amps, mains, lid, door FROM readings WHERE device=? ORDER BY seq DESC LIMIT ?",
                (dev, limit)).fetchall()
        return [{"seq": r["seq"], "ts": r["ts"], "t1": r["t1"] / 10, "t2": r["t2"] / 10, "amps": r["amps"],
                 "mains": bool(r["mains"]), "lid": bool(r["lid"]), "door": bool(r["door"])} for r in reversed(rows)]

    def journal(self, dev: str) -> dict:
        """Journal complet exportable, vérifiable sans faire confiance à Raqibe (verify.py)."""
        if dev not in self.devices:
            raise KeyError(dev)
        with self.lock:
            recs = [self._row_to_rec(r) for r in
                    self.db.execute("SELECT * FROM readings WHERE device=? ORDER BY seq", (dev,))]
            site = self._site(dev)
            config = self._config_entries(dev)
        return {"format": "bared-journal-v1", "device": dev, "site": site["nom"] if site else dev,
                "pubkey": self._pub_pem[dev], "readings": recs,
                "server_pubkey": protocol.public_pem(self.server_key), "config": config}

    def verify(self, dev: str) -> dict:
        with self.lock:
            return self._verify(dev)

    def _verify(self, dev: str) -> dict:
        j = self.journal(dev)
        res = protocol.verify_chain(j["readings"], self._keys[dev])
        if res["ok"] and j["readings"]:
            stored = self.db.execute("SELECT hash FROM readings WHERE device=? ORDER BY seq DESC LIMIT 1",
                                     (dev,)).fetchone()["hash"]
            if stored != protocol.record_hash(j["readings"][-1]):
                res = {"ok": False, "count": len(j["readings"]), "bad_seq": j["readings"][-1]["seq"],
                       "reason": "dernier relevé modifié après réception"}
        cres = protocol.verify_config_chain(j["config"], self.server_key.public_key(), j["readings"])
        res["config_ok"], res["config_count"], res["config_reason"] = cres["ok"], cres["count"], cres["reason"]
        if res["ok"] and not cres["ok"]:
            res = dict(res, ok=False, reason=f"journal des réglages : {cres['reason']}")
        return res

    # ---------------- rapports, vue réseau, parc ----------------
    def _month_of_last(self, dev: str) -> str:
        ts = self.db.execute("SELECT MAX(ts) FROM readings WHERE device=?", (dev,)).fetchone()[0]
        return datetime.fromtimestamp(ts or self.clock(), MAROC).strftime("%Y-%m")

    def _alert_stats(self, dev: str, a: int, b: int) -> dict:
        rows = [dict(r) for r in self.db.execute(
            "SELECT * FROM alerts WHERE device=? AND raised_ts>=? AND raised_ts<? ORDER BY raised_ts", (dev, a, b))]
        delays = [(r["ack_ts"] - r["raised_ts"]) / 60 for r in rows if r["ack_ts"] is not None]
        crit = [r for r in rows if r["severity"] == "agir"]
        return {"rows": rows, "count": len(rows), "incidents": len(crit),
                "delay_min": round(sum(delays) / len(delays)) if delays else None, "acked": len(delays)}

    def report(self, dev: str, month: str | None = None) -> dict:
        """Rapport mensuel de valeur (page imprimable)."""
        with self.lock:
            site = self._site(dev)
            if site is None:
                raise KeyError(dev)
            month = month or self._month_of_last(dev)
            a, b = month_bounds(month)
            st = self._alert_stats(dev, a, b)
            cfg = self._site_cfg(site)
            temp_sql = "MAX(t1, t2)" if cfg.probes >= 2 else "t1"
            agg = self.db.execute(f"SELECT COUNT(*) n, MIN({temp_sql}) lo, MAX({temp_sql}) hi FROM readings "
                                  "WHERE device=? AND ts>=? AND ts<?", (dev, a, b)).fetchone()
            by_code: dict[str, int] = {}
            for r in st["rows"]:
                by_code[messages.TITLES.get(r["code"], r["code"])] = by_code.get(
                    messages.TITLES.get(r["code"], r["code"]), 0) + 1
            responders: dict[str, int] = {}
            for r in st["rows"]:
                if r["ack_by"]:
                    responders[r["ack_by"]] = responders.get(r["ack_by"], 0) + 1
            notified = self.db.execute(
                "SELECT COUNT(*) FROM outbox o JOIN alerts al ON al.id=o.alert_id WHERE al.device=? "
                "AND al.raised_ts>=? AND al.raised_ts<?", (dev, a, b)).fetchone()[0]
            eng = self.engines.get(dev)
            cycles = eng.cycles if eng else []
            comp = None
            if len(cycles) >= 10:
                base, recent = sum(cycles[:5]) / 5, sum(cycles[-5:]) / 5
                comp = {"cycles": len(cycles), "debut_min": round(base, 1), "recent_min": round(recent, 1),
                        "evolution_pct": round((recent / base - 1) * 100) if base else None}
            cool = eng.cool_times if eng else []
            org = self._org(site["org"]) or {}
        chain = self.verify(dev)
        litres = site["volume_l"] * st["incidents"] if site["profile"] == "lait" else None
        return {
            "device": dev, "site": site["nom"], "lieu": site["lieu"], "organisation": org.get("nom", ""),
            "profil": PROFILES[site["profile"]]["nom"], "mois": month, "releves": agg["n"],
            "temp_min": None if agg["lo"] is None else agg["lo"] / 10,
            "temp_max": None if agg["hi"] is None else agg["hi"] / 10,
            "alertes": st["count"], "incidents": st["incidents"], "par_type": by_code,
            "messages_envoyes": notified, "acquittees": st["acked"], "delai_reponse_min": st["delay_min"],
            "repondants": responders,
            "volume_l": site["volume_l"], "litres_concernes_estimation": litres,
            "refroidissement_moyen_h": round(sum(cool) / len(cool), 1) if cool else None,
            "compresseur": comp,
            "preuve": {"ok": chain["ok"], "releves": chain["count"], "reglages": chain.get("config_count", 0),
                       "raison": chain.get("reason")},
        }

    def network(self, user: dict) -> list[dict]:
        self.allow(user, "network")
        out = []
        with self.lock:
            for dev in self.visible(user):
                site = self._site(dev)
                a, b = month_bounds(self._month_of_last(dev))
                st = self._alert_stats(dev, a, b)
                eng = self.engines.get(dev)
                last = self.db.execute("SELECT MAX(ts) FROM readings WHERE device=?", (dev,)).fetchone()[0]
                cool = eng.cool_times if eng else []
                out.append({"device": dev, "nom": site["nom"], "lieu": site["lieu"],
                            "status": eng.status(self.conds.get(dev, {})) if eng and last else "inconnu",
                            "incidents_mois": st["incidents"], "alertes_mois": st["count"],
                            "delai_reponse_min": st["delay_min"],
                            "refroidissement_moyen_h": round(sum(cool) / len(cool), 1) if cool else None,
                            "dernier_releve": last})
        return out

    def fleet(self, user: dict) -> list[dict]:
        self.allow(user, "fleet")
        now = self.clock()
        out = []
        with self.lock:
            for dev in sorted(self.devices):
                site = self._site(dev)
                last = self.db.execute("SELECT * FROM readings WHERE device=? ORDER BY seq DESC LIMIT 1",
                                       (dev,)).fetchone()
                out.append({"device": dev, "site": site["nom"] if site else None,
                            "statut": site["statut"] if site else "non posé",
                            "profil": site["profile"] if site else None,
                            "batterie": last["batt"] if last else None,
                            "dernier_releve": last["received_at"] if last else None,
                            "muet": last is None or now - last["received_at"] > SILENT_S,
                            "version": f"protocole v{last['v']}" if last else "—",
                            "releves": last["seq"] if last else 0})
        return out

    # ---------------- données de démonstration ----------------
    def seed_demo(self, orgs: list[dict], sites: list[dict], users: list[dict]) -> None:
        """Crée (sans écraser ce qui existe) organisations, sites et comptes de démonstration."""
        with self.lock:
            for o in orgs:
                self.db.execute("INSERT OR IGNORE INTO organisations VALUES(:id,:nom,:type,:offre,:payeur)", o)
            for s in sites:
                old = self._site(s["device"])
                if old is not None and old["org"] != "import":
                    continue
                if old is not None:   # site importé de l'ancien format : remplacé par la version complète
                    self.db.execute("DELETE FROM sites WHERE device=?", (s["device"],))
                self.db.execute(
                    "INSERT INTO sites(device, org, nom, lieu, profile, volume_l, contacts, urgence, statut, installer, "
                    "consent_ts, created) VALUES(?,?,?,?,?,?,?,?,'actif',?,?,?)",
                    (s["device"], s["org"], s["nom"], s["lieu"], s["profile"], s["volume_l"],
                     json.dumps(s["contacts"], ensure_ascii=False), json.dumps(s.get("urgence", {})),
                     s.get("installer"), self.clock(), self.clock()))
                self._audit("enrôlement de démonstration", s["device"], "site créé", None, {"profil": s["profile"]})
                self._chain_config(s["device"], "enrôlement de démonstration", {"pose": {"profil": s["profile"]}})
            for u in users:
                self.db.execute("INSERT OR IGNORE INTO users(phone, nom, role, org, sites, langue) VALUES(?,?,?,?,?,?)",
                                (u["phone"], u["nom"], u["role"], u.get("org"), json.dumps(u.get("sites", [])),
                                 u.get("langue", "fr")))
