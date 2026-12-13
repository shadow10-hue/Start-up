"""Cœur du serveur Raqibe : ingestion des relevés, journal, alertes, escalade. Sans HTTP (testable)."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path

from . import messages, protocol
from .rules import CRITICAL, Config, Engine

SCHEMA = """
CREATE TABLE IF NOT EXISTS readings(
  device TEXT NOT NULL, seq INTEGER NOT NULL, ts INTEGER NOT NULL,
  t1 INTEGER NOT NULL, t2 INTEGER NOT NULL, amps INTEGER NOT NULL,
  mains INTEGER NOT NULL, lid INTEGER NOT NULL, batt INTEGER NOT NULL,
  prev TEXT NOT NULL, sig TEXT NOT NULL, hash TEXT NOT NULL, received_at REAL NOT NULL,
  PRIMARY KEY(device, seq));
CREATE TABLE IF NOT EXISTS alerts(
  id INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL, code TEXT NOT NULL,
  severity TEXT NOT NULL, raised_ts INTEGER NOT NULL, level INTEGER NOT NULL,
  status TEXT NOT NULL, ack_ts INTEGER, resolved_ts INTEGER);
CREATE TABLE IF NOT EXISTS outbox(
  id INTEGER PRIMARY KEY AUTOINCREMENT, alert_id INTEGER NOT NULL, device TEXT NOT NULL,
  ts INTEGER NOT NULL, role TEXT NOT NULL, person TEXT NOT NULL, darija TEXT NOT NULL, fr TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rejects(
  id INTEGER PRIMARY KEY AUTOINCREMENT, received_at REAL NOT NULL, device TEXT NOT NULL,
  seq INTEGER, reason TEXT NOT NULL);
"""

OPEN = ("ouverte", "acquittée")
ESCALATE_AFTER_S = 600  # 10 min sans réponse → niveau suivant


class Rejected(Exception):
    def __init__(self, status: int, reason: str):
        super().__init__(reason)
        self.status, self.reason = status, reason


class Bared:
    def __init__(self, db_path: Path | str, devices_path: Path | str, cfg: Config | None = None):
        self.devices_path = Path(devices_path)
        self.cfg = cfg or Config()
        self.lock = threading.Lock()
        self.db = sqlite3.connect(str(db_path), check_same_thread=False, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript(SCHEMA)
        self.devices: dict[str, dict] = {}
        self._keys: dict = {}
        self.engines: dict[str, Engine] = {}
        self.conds: dict[str, dict] = {}
        self.load_devices()
        self._replay()

    # ---------------- registre des boîtiers ----------------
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

    def _replay(self) -> None:
        """Reconstruit l'état des règles depuis le journal (après redémarrage)."""
        for dev in self.devices:
            eng = Engine(self.cfg)
            conds = {}
            for row in self.db.execute("SELECT * FROM readings WHERE device=? ORDER BY seq", (dev,)):
                conds = eng.step(self._row_to_rec(row))
            self.engines[dev], self.conds[dev] = eng, conds

    @staticmethod
    def _row_to_rec(row) -> dict:
        rec = {k: row[k] for k in protocol.ALL_FIELDS if k not in ("v", "mains", "lid")}
        rec.update(v=protocol.VERSION, mains=bool(row["mains"]), lid=bool(row["lid"]))
        return rec

    # ---------------- ingestion ----------------
    def ingest(self, body: bytes) -> dict:
        try:
            rec = protocol.parse(body)
        except protocol.ProtocolError as e:
            with self.lock:
                self._reject("?", None, str(e))
            raise Rejected(400, str(e)) from None

        dev = rec["device"]
        with self.lock:
            if dev not in self._keys:
                self.load_devices()           # enrôlement fait pendant que le serveur tourne
            if dev not in self._keys:
                self._reject(dev, rec["seq"], "boîtier inconnu")
                raise Rejected(403, "boîtier inconnu")
            if not protocol.verify_signature(rec, self._keys[dev]):
                self._reject(dev, rec["seq"], "signature invalide")
                raise Rejected(403, "signature invalide")

            last = self.db.execute("SELECT seq, ts, hash FROM readings WHERE device=? ORDER BY seq DESC LIMIT 1",
                                   (dev,)).fetchone()
            last_seq, last_ts, last_hash = (last["seq"], last["ts"], last["hash"]) if last else (0, 0, protocol.GENESIS)
            if rec["seq"] <= last_seq:
                self._reject(dev, rec["seq"], "rejeu ou doublon (numéro déjà reçu)")
                raise Rejected(409, "rejeu ou doublon")
            if rec["seq"] != last_seq + 1:
                self._reject(dev, rec["seq"], f"relevés manquants après n° {last_seq}")
                raise Rejected(409, "relevés manquants")
            if rec["prev"] != last_hash:
                self._reject(dev, rec["seq"], "chaînage rompu")
                raise Rejected(409, "chaînage rompu")
            if rec["ts"] < last_ts:
                self._reject(dev, rec["seq"], "heure qui recule")
                raise Rejected(409, "heure qui recule")

            h = protocol.record_hash(rec)
            self.db.execute("BEGIN")
            try:
                self.db.execute(
                    "INSERT INTO readings VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (dev, rec["seq"], rec["ts"], rec["t1"], rec["t2"], rec["amps"], int(rec["mains"]),
                     int(rec["lid"]), rec["batt"], rec["prev"], rec["sig"], h, time.time()))
                eng = self.engines.setdefault(dev, Engine(self.cfg))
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
                        (time.time(), dev[:32], seq if isinstance(seq, int) else None, reason[:200]))

    # ---------------- alertes et escalade ----------------
    def _send(self, alert_id: int, dev: str, ts: int, code: str, level: int, metrics: dict) -> None:
        site = self.devices[dev]
        role = messages.ROLE_BY_LEVEL[level]
        person = site.get({"gérant": "gerant", "gardien": "gardien", "frigoriste": "frigoriste"}[role], role)
        dar, fr = messages.build(code, level, site, metrics)
        self.db.execute("INSERT INTO outbox(alert_id, device, ts, role, person, darija, fr) VALUES(?,?,?,?,?,?,?)",
                        (alert_id, dev, ts, role, person, dar, fr))

    def _update_alerts(self, dev: str, now: int, conds: dict, metrics: dict) -> None:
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
                if nxt == 2 and age >= ESCALATE_AFTER_S or (
                        nxt == 3 and age >= 2 * ESCALATE_AFTER_S and code in messages.NEEDS_FRIGORISTE):
                    self.db.execute("UPDATE alerts SET level=? WHERE id=?", (nxt, row["id"]))
                    self._send(row["id"], dev, now, code, nxt, metrics)
            elif not active and row is not None:
                self.db.execute("UPDATE alerts SET status='résolue', resolved_ts=? WHERE id=?", (now, row["id"]))

    def ack(self, alert_id: int) -> bool:
        with self.lock:
            row = self.db.execute("SELECT * FROM alerts WHERE id=?", (alert_id,)).fetchone()
            if row is None or row["status"] != "ouverte":
                return False
            dev_ts = self.db.execute("SELECT MAX(ts) FROM readings WHERE device=?", (row["device"],)).fetchone()[0]
            self.db.execute("UPDATE alerts SET status='acquittée', ack_ts=? WHERE id=?",
                            (dev_ts or row["raised_ts"], alert_id))
            return True

    # ---------------- lecture ----------------
    def state(self) -> dict:
        with self.lock:
            devs = []
            for dev, info in self.devices.items():
                last = self.db.execute("SELECT * FROM readings WHERE device=? ORDER BY seq DESC LIMIT 1",
                                       (dev,)).fetchone()
                eng = self.engines.get(dev)
                conds = self.conds.get(dev, {})
                devs.append({
                    "id": dev, "name": info.get("name", dev), "site": info.get("site", ""),
                    "gerant": info.get("gerant", ""),
                    "status": eng.status(conds) if eng and last else "inconnu",
                    "last": None if last is None else {
                        "seq": last["seq"], "ts": last["ts"], "t1": last["t1"] / 10, "t2": last["t2"] / 10,
                        "amps": last["amps"], "mains": bool(last["mains"]), "lid": bool(last["lid"]),
                        "batt": last["batt"], "received_at": last["received_at"]},
                    "metrics": eng.metrics if eng else {},
                    "active": sorted(c for c, v in conds.items() if v),
                })
            alerts = [dict(r) for r in self.db.execute("SELECT * FROM alerts ORDER BY id DESC LIMIT 30")]
            for a in alerts:
                a["title"] = messages.TITLES.get(a["code"], a["code"])
            outbox = [dict(r) for r in self.db.execute("SELECT * FROM outbox ORDER BY id DESC LIMIT 30")]
            rejects = [dict(r) for r in self.db.execute("SELECT * FROM rejects ORDER BY id DESC LIMIT 20")]
        return {"devices": devs, "alerts": alerts, "outbox": outbox, "rejects": rejects,
                "params": {"budget_log10": self.cfg.budget_log10, "target_c": self.cfg.target_c}}

    def readings(self, dev: str, limit: int = 400) -> list[dict]:
        if dev not in self.devices:
            raise KeyError(dev)
        limit = max(1, min(int(limit), 2000))
        with self.lock:
            rows = self.db.execute(
                "SELECT seq, ts, t1, t2, amps, mains, lid FROM readings WHERE device=? ORDER BY seq DESC LIMIT ?",
                (dev, limit)).fetchall()
        return [{"seq": r["seq"], "ts": r["ts"], "t1": r["t1"] / 10, "t2": r["t2"] / 10, "amps": r["amps"],
                 "mains": bool(r["mains"]), "lid": bool(r["lid"])} for r in reversed(rows)]

    def journal(self, dev: str) -> dict:
        """Journal complet exportable, vérifiable sans faire confiance à Raqibe (verify.py)."""
        if dev not in self.devices:
            raise KeyError(dev)
        with self.lock:
            recs = [self._row_to_rec(r) for r in
                    self.db.execute("SELECT * FROM readings WHERE device=? ORDER BY seq", (dev,))]
        return {"format": "bared-journal-v1", "device": dev, "site": self.devices[dev].get("name", dev),
                "pubkey": self._pub_pem[dev], "readings": recs}

    def verify(self, dev: str) -> dict:
        j = self.journal(dev)
        res = protocol.verify_chain(j["readings"], self._keys[dev])
        if res["ok"] and j["readings"]:
            stored = self.db.execute("SELECT hash FROM readings WHERE device=? ORDER BY seq DESC LIMIT 1",
                                     (dev,)).fetchone()["hash"]
            if stored != protocol.record_hash(j["readings"][-1]):
                res = {"ok": False, "count": len(j["readings"]), "bad_seq": j["readings"][-1]["seq"],
                       "reason": "dernier relevé modifié après réception"}
        return res
