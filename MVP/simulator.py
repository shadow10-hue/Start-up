"""Simulateur de boîtier Raqibe : physique simple du tank + signature des relevés.

La clé privée de chaque boîtier (data/keys/<id>.pem) joue le rôle de la puce sécurisée ATECC608
du vrai boîtier : le serveur ne la connaît pas, il n'a que la clé publique (data/devices.json).

    python simulator.py enroll                  # boîtiers, organisations, sites et comptes de démonstration
    python simulator.py soir                    # Ahmed : coupure à 21 h, groupe démarré à 21 h 40
    python simulator.py soir --sans-reaction    # personne ne réagit : lot perdu
    python simulator.py soir --centre CF-1      # la même soirée chez Hassan (CF-1)
    python simulator.py fraude                  # boîtier ouvert, sonde mise dans la glace
    python simulator.py compresseur             # 4 jours : le compresseur se fatigue
    python simulator.py pharmacie               # PH-1 : porte restée ouverte, puis panne le week-end
    python simulator.py demo                    # lait : les trois scénarios en même temps
    python simulator.py test NEW-1              # test réel de la pose : coupure du secteur
    python simulator.py reset                   # efface le journal et l'état des boîtiers
"""
from __future__ import annotations

import argparse
import json
import math
import random
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

from bared import protocol

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
KEYS = DATA / "keys"
MAROC = timezone(timedelta(hours=1))

# Données de démonstration : personnes et numéros FICTIFS (aucun message n'est réellement envoyé).
BOXES = ["CF-1", "CF-2", "CF-3", "PH-1", "NEW-1", "NEW-2"]   # NEW-x : enrôlés, pas encore posés
INSTALLER = "+212600000021"
ORGS = [
    {"id": "laiterie-tadla", "nom": "Laiterie du Tadla (démo)", "type": "laiterie", "offre": "reseau",
     "payeur": "la laiterie"},
    {"id": "pharmacie-amal", "nom": "Pharmacie Al Amal (démo)", "type": "pharmacie", "offre": "preuve",
     "payeur": "la pharmacie"},
    {"id": "bared", "nom": "Raqibe", "type": "cooperative", "offre": "alerte", "payeur": "—"},
]


def _c(role, nom, tel, langue):
    return {"role": role, "nom": nom, "tel": tel, "langue": langue}


DEMO_SITES = [
    {"device": "CF-1", "org": "laiterie-tadla", "nom": "Centre de collecte n° 1", "lieu": "Ouled Ayad",
     "profile": "lait", "volume_l": 2000, "installer": INSTALLER,
     "contacts": [_c("gerant", "Hassan", "+212600000011", "fr"), _c("gardien", "Driss", "+212600000031", "darija"),
                  _c("frigoriste", "Froid Tadla", "+212600000041", "fr")]},
    {"device": "CF-2", "org": "laiterie-tadla", "nom": "Centre de collecte n° 2", "lieu": "Souk Sebt",
     "profile": "lait", "volume_l": 2000, "installer": INSTALLER,
     "contacts": [_c("gerant", "Ahmed", "+212600000012", "darija"), _c("gardien", "Brahim", "+212600000032", "darija"),
                  _c("frigoriste", "Froid Tadla", "+212600000041", "fr")]},
    {"device": "CF-3", "org": "laiterie-tadla", "nom": "Centre de collecte n° 3", "lieu": "Kasba Tadla",
     "profile": "lait", "volume_l": 3000, "installer": INSTALLER,
     "contacts": [_c("gerant", "Fatima", "+212600000013", "darija"), _c("gardien", "Mustapha", "+212600000033", "darija"),
                  _c("frigoriste", "Raqibe Froid", "+212600000042", "fr")]},
    {"device": "PH-1", "org": "pharmacie-amal", "nom": "Pharmacie Al Amal", "lieu": "Fquih Ben Salah",
     "profile": "pharmacie", "volume_l": 150, "installer": INSTALLER,
     "contacts": [_c("pharmacien", "Dr Salma", "+212600000014", "fr"), _c("adjoint", "Youssra", "+212600000034", "fr"),
                  _c("frigoriste", "Froid Tadla", "+212600000041", "fr")]},
]
DEMO_USERS = [
    {"phone": "+212600000001", "nom": "Admin Raqibe", "role": "admin", "org": "bared", "langue": "fr"},
    {"phone": "+212600000002", "nom": "Laiterie du Tadla", "role": "laiterie", "org": "laiterie-tadla", "langue": "fr"},
    {"phone": "+212600000011", "nom": "Hassan", "role": "gerant", "org": "laiterie-tadla", "sites": ["CF-1"],
     "langue": "fr"},
    {"phone": "+212600000012", "nom": "Ahmed", "role": "gerant", "org": "laiterie-tadla", "sites": ["CF-2"],
     "langue": "darija"},
    {"phone": "+212600000013", "nom": "Fatima", "role": "gerant", "org": "laiterie-tadla", "sites": ["CF-3"],
     "langue": "darija"},
    {"phone": "+212600000014", "nom": "Dr Salma", "role": "gerant", "org": "pharmacie-amal", "sites": ["PH-1"],
     "langue": "fr"},
    {"phone": INSTALLER, "nom": "Karim", "role": "installateur", "org": "bared", "langue": "fr"},
    # Comptes admin des 5 membres de l'équipe. Numéros FICTIFS de démonstration (+2126000000xx) :
    # à remplacer par les vrais numéros, depuis la console, avant tout usage hors démo.
    {"phone": "+212600000061", "nom": "Youssef AIT KARROUM", "role": "admin", "org": "bared", "langue": "fr"},  # CEO
    {"phone": "+212600000062", "nom": "Zine-Elabidine CHOUALI", "role": "admin", "org": "bared", "langue": "fr"},  # CTO
    {"phone": "+212600000063", "nom": "Chafiq BOOULGHALLAT", "role": "admin", "org": "bared", "langue": "fr"},  # RSSI
    {"phone": "+212600000064", "nom": "Saad eddine El JARIDA", "role": "admin", "org": "bared", "langue": "fr"},  # CMO
    {"phone": "+212600000065", "nom": "Ali AMAGOUN", "role": "admin", "org": "bared", "langue": "fr"},  # CFO
]
print_lock = threading.Lock()


def say(*a):
    with print_lock:
        print(*a, flush=True)


# ---------------------------------------------------------------- boîtier
class Box:
    def __init__(self, dev: str, url: str):
        self.dev, self.url = dev, url.rstrip("/")
        self.version = 1 if dev.startswith("CF-") else 2     # v2 : capteur de porte (frigo)
        self.key = protocol.load_private((KEYS / f"{dev}.pem").read_bytes())
        self.state_path = KEYS / f"{dev}.state.json"
        st = json.loads(self.state_path.read_text()) if self.state_path.exists() else {}
        self.seq = st.get("seq", 0)
        self.prev = st.get("prev", protocol.GENESIS)
        self.last_ts = st.get("last_ts", 0)
        self.last_rec = st.get("last_rec")

    def send(self, ts, t1, t2, amps, mains, lid, batt, door=False) -> dict:
        r = {"v": self.version, "device": self.dev, "seq": self.seq + 1, "ts": int(ts),
             "t1": int(round(t1 * 10)), "t2": int(round(t2 * 10)), "amps": int(amps),
             "mains": bool(mains), "lid": bool(lid), "batt": int(batt), "prev": self.prev}
        if self.version >= 2:
            r["door"] = bool(door)
        rec = protocol.sign(r, self.key)
        status, body = post(self.url + "/api/readings", rec)
        if status != 201:
            say(f"[{self.dev}] relevé n° {rec['seq']} refusé ({status}) : {body.get('error')}")
            if status == 409:
                say("   → le journal du serveur et celui du boîtier ne correspondent plus : "
                    "lancez « python simulator.py reset » puis relancez le serveur.")
            raise SystemExit(1)
        self.seq, self.prev, self.last_ts, self.last_rec = rec["seq"], protocol.record_hash(rec), rec["ts"], rec
        self.state_path.write_text(json.dumps({"seq": self.seq, "prev": self.prev, "last_ts": self.last_ts,
                                               "last_rec": rec}))
        return body


def post(url: str, obj: dict, timeout: float = 5.0):
    data = json.dumps(obj).encode()
    req = urllib.request.Request(url, data=data, method="POST", headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")
    except urllib.error.URLError:
        say("Serveur injoignable : lancez d'abord « python server.py ».")
        raise SystemExit(1)


# ---------------------------------------------------------------- physique du tank
class Tank:
    """Lait dans un tank isolé. Compresseur avec thermostat 3,0–3,8 °C."""

    def __init__(self, temp: float, k_cool: float = 0.5, k_warm: float = 0.06, ambient: float = 22.0):
        self.temp, self.k_cool, self.k_warm, self.ambient = temp, k_cool, k_warm, ambient
        self.comp = False

    def step(self, minutes: float, powered: bool) -> bool:
        if powered:
            if self.temp > 3.8:
                self.comp = True
            elif self.temp < 3.0:
                self.comp = False
        else:
            self.comp = False
        h = minutes / 60
        if self.comp:
            self.temp -= self.k_cool * (self.temp + 2.0) * h   # évaporateur vers -2 °C
        else:
            self.temp += self.k_warm * (self.ambient - self.temp) * h
        return self.comp


def noise(rng, s=0.08):
    return rng.uniform(-s, s)


def start_ts(box: Box, scenario_start: datetime) -> int:
    """Décale le scénario d'un nombre entier de jours pour que l'heure ne recule jamais."""
    ts = int(scenario_start.timestamp())
    if box.last_ts >= ts:
        ts += 86400 * (math.floor((box.last_ts - ts) / 86400) + 1)
    return ts


def fmt(ts: int) -> str:
    return datetime.fromtimestamp(ts, MAROC).strftime("%d/%m %H:%M")


# ---------------------------------------------------------------- scénarios
def scenario_soir(url, pause, react=True, dev="CF-2", stop=None):
    """Ahmed : lait du soir à 28 °C à 19 h, coupure à 21 h, groupe électrogène à 21 h 40."""
    box, rng = Box(dev, url), random.Random(2)
    t0 = start_ts(box, datetime(2026, 12, 14, 18, 30, tzinfo=MAROC))
    tank, batt = Tank(4.0), 100
    say(f"[{dev}] scénario « soir » à partir du {fmt(t0)} ({'avec' if react else 'sans'} réaction)")
    for i in range(0, 12 * 60 + 35, 5):           # 18:30 → 07:05
        ts = t0 + i * 60
        minute = i + 18 * 60 + 30
        if stop is not None and minute > stop:
            say(f"[{dev}] arrêt demandé à {fmt(ts - 300)}")
            return
        if minute == 19 * 60:
            tank.temp = 28.0
            say(f"[{dev}] {fmt(ts)} arrivée du lait du soir (2 000 L à 28 °C)")
        cut = 21 * 60 <= minute < (21 * 60 + 40 if react else 10 ** 9)
        if minute == 21 * 60:
            say(f"[{dev}] {fmt(ts)} coupure de courant")
        if react and minute == 21 * 60 + 40:
            say(f"[{dev}] {fmt(ts)} le groupe électrogène est démarré")
        comp = tank.step(5, powered=not cut)
        batt = max(5, batt - (1 if cut else -2))
        batt = min(100, batt)
        r = box.send(ts, tank.temp + noise(rng), tank.temp + noise(rng), 4200 + rng.randint(-150, 150) if comp else 0,
                     not cut, False, batt)
        if r.get("status") != "frais" and i % 30 == 0:
            say(f"[{dev}] {fmt(ts)} {tank.temp:5.1f} °C · état : {r['status']}")
        time.sleep(pause)
    say(f"[{dev}] fin du scénario « soir »")


def scenario_fraude(url, pause, dev="CF-3"):
    """Nuit stable, coupure à 23 h ; on ouvre le boîtier et on met la sonde A dans la glace."""
    box, rng = Box(dev, url), random.Random(3)
    t0 = start_ts(box, datetime(2026, 12, 14, 22, 0, tzinfo=MAROC))
    tank = Tank(3.4)
    say(f"[{dev}] scénario « fraude » à partir du {fmt(t0)}")
    for i in range(0, 4 * 60 + 5, 5):               # 22:00 → 02:00
        ts = t0 + i * 60
        minute = 22 * 60 + i
        cut = minute >= 23 * 60
        lid = minute == 23 * 60 + 30
        ice = minute >= 23 * 60 + 35
        if minute == 23 * 60:
            say(f"[{dev}] {fmt(ts)} coupure de courant (le gérant ne veut pas que ça se voie)")
        if lid:
            say(f"[{dev}] {fmt(ts)} le boîtier est ouvert")
        if minute == 23 * 60 + 35:
            say(f"[{dev}] {fmt(ts)} la sonde A est mise dans un seau de glace")
        comp = tank.step(5, powered=not cut)
        t1 = 0.4 + noise(rng, .05) if ice else tank.temp + noise(rng)
        box.send(ts, t1, tank.temp + noise(rng), 4200 if comp else 0, not cut, lid, 100)
        time.sleep(pause)
    say(f"[{dev}] fin du scénario « fraude »")


def scenario_compresseur(url, pause, days=4, dev="CF-1"):
    """Quatre jours de cycles de thermostat ; le compresseur perd de la puissance."""
    box, rng = Box(dev, url), random.Random(1)
    t0 = start_ts(box, datetime(2026, 12, 10, 0, 0, tzinfo=MAROC))
    tank = Tank(3.4)
    steps = days * 24 * 30                         # un relevé toutes les 2 min
    say(f"[{dev}] scénario « compresseur » : {days} jours à partir du {fmt(t0)}")
    for i in range(steps):
        ts = t0 + i * 120
        tank.k_cool = 0.5 - 0.22 * i / steps       # usure progressive
        comp = tank.step(2, powered=True)
        r = box.send(ts, tank.temp + noise(rng, .04), tank.temp + noise(rng, .04),
                     4200 + rng.randint(-100, 100) if comp else 0, True, False, 100)
        if i % (24 * 30) == 0:
            say(f"[{dev}] {fmt(ts)} jour {i // (24 * 30) + 1} · état : {r['status']}")
        time.sleep(pause)
    say(f"[{dev}] fin du scénario « compresseur »")


class Fridge:
    """Réfrigérateur de pharmacie : thermostat 4–6 °C ; porte ouverte = réchauffement rapide."""

    def __init__(self, temp: float = 5.0, ambient: float = 24.0):
        self.temp, self.ambient, self.comp = temp, ambient, False

    def step(self, minutes: float, powered: bool, door: bool) -> bool:
        if powered:
            if self.temp > 6.0:
                self.comp = True
            elif self.temp < 4.0:
                self.comp = False
        else:
            self.comp = False
        h = minutes / 60
        k_warm = 0.9 if door else 0.12
        if self.comp:
            self.temp -= 0.8 * (self.temp + 2.0) * h
        self.temp += k_warm * (self.ambient - self.temp) * h
        return self.comp


def scenario_pharmacie(url, pause, dev="PH-1"):
    """Samedi : porte restée ouverte 9 min à 10 h. Panne de 20 h au dimanche 10 h, personne sur place."""
    box, rng = Box(dev, url), random.Random(4)
    t0 = start_ts(box, datetime(2026, 12, 19, 8, 0, tzinfo=MAROC))
    fr = Fridge()
    say(f"[{dev}] scénario « pharmacie » à partir du {fmt(t0)}")
    for i in range(0, 26 * 60 + 3, 3):               # samedi 08:00 → dimanche 10:00, un relevé toutes les 3 min
        ts = t0 + i * 60
        minute = 8 * 60 + i
        door = 10 * 60 <= minute < 10 * 60 + 9
        cut = 20 * 60 <= minute < 34 * 60
        if minute == 10 * 60:
            say(f"[{dev}] {fmt(ts)} la porte du réfrigérateur reste ouverte")
        if minute == 20 * 60:
            say(f"[{dev}] {fmt(ts)} panne de courant, pharmacie fermée")
        if minute == 34 * 60:
            say(f"[{dev}] {fmt(ts)} le courant revient")
        fr.step(3, powered=not cut, door=door)
        t = fr.temp + noise(rng, .05)
        box.send(ts, t, t, 0, not cut, False, 100 if not cut else max(20, 100 - i // 20), door)
        time.sleep(pause)
    say(f"[{dev}] fin du scénario « pharmacie »")


def scenario_test(url, dev):
    """Test réel de la pose : le boîtier envoie un relevé normal, puis secteur coupé, puis secteur revenu."""
    box = Box(dev, url)
    now = max(int(time.time()), box.last_ts + 60)
    say(f"[{dev}] test de pose : relevé normal")
    box.send(now, 5.0, 5.0, 0, True, False, 100)
    time.sleep(1)
    say(f"[{dev}] test de pose : l'installateur coupe le secteur")
    r = box.send(now + 60, 5.1, 5.1, 0, False, False, 99)
    say(f"[{dev}] état côté serveur : {r.get('status')}")
    time.sleep(2)
    box.send(now + 120, 5.1, 5.1, 0, True, False, 99)
    say(f"[{dev}] secteur rebranché. Regardez l'écran « Pose » : le test doit être « réussi ».")


# ---------------------------------------------------------------- commandes
def enroll():
    KEYS.mkdir(parents=True, exist_ok=True)
    reg_path = DATA / "devices.json"
    reg = json.loads(reg_path.read_text(encoding="utf-8")) if reg_path.exists() else {}
    for dev in BOXES:
        kp = KEYS / f"{dev}.pem"
        if not kp.exists():
            kp.write_bytes(protocol.private_pem(protocol.new_private_key()))
        key = protocol.load_private(kp.read_bytes())
        reg[dev] = {"pubkey": protocol.public_pem(key)}
    reg_path.write_text(json.dumps(reg, ensure_ascii=False, indent=2), encoding="utf-8")
    from bared.service import Bared
    app = Bared(DATA / "bared.db", reg_path)
    app.seed_demo(ORGS, DEMO_SITES, DEMO_USERS)
    app.db.close()
    for s in DEMO_SITES:
        say(f"{s['device']} enrôlé et posé : {s['nom']} · {s['lieu']} (profil {s['profile']})")
    say("NEW-1, NEW-2 enrôlés, pas encore posés (pour l'assistant de pose).")
    say("Comptes de démonstration (numéros fictifs) :")
    for u in DEMO_USERS:
        say(f"   {u['phone']}  {u['nom']:<18} {u['role']}")
    say("Clés privées : data/keys/ (côté boîtier). Clés publiques : data/devices.json (côté serveur).")


def reset():
    for p in [DATA / "bared.db", DATA / "bared.db-wal", DATA / "bared.db-shm", *KEYS.glob("*.state.json")]:
        if p.exists():
            p.unlink()
    say("Journal et états effacés (les clés sont conservées). Relancez le serveur.")


def main():
    ap = argparse.ArgumentParser(description="Simulateur de boîtiers Raqibe")
    ap.add_argument("cmd", choices=["enroll", "reset", "soir", "fraude", "compresseur", "pharmacie", "demo", "test"])
    ap.add_argument("device", nargs="?", help="test : boîtier à tester (ex. NEW-1)")
    ap.add_argument("--url", default="http://127.0.0.1:8765")
    ap.add_argument("--pause", type=float, default=None, help="secondes réelles entre deux relevés")
    ap.add_argument("--sans-reaction", action="store_true")
    ap.add_argument("--jusqua", help="soir : s'arrêter à cette heure (ex. 21:20), pour commenter en direct")
    ap.add_argument("--centre", default="CF-2", help="soir : centre concerné (CF-1, CF-2 ou CF-3)")
    a = ap.parse_args()

    if a.cmd == "enroll":
        return enroll()
    if a.cmd == "reset":
        return reset()
    if not (KEYS / "CF-1.pem").exists():
        say("Aucun boîtier enrôlé : lancez d'abord « python simulator.py enroll ».")
        sys.exit(1)
    if a.cmd == "soir":
        stop = None
        if a.jusqua:
            h, m = (int(x) for x in a.jusqua.split(":"))
            stop = h * 60 + m + (24 * 60 if h < 12 else 0)
        scenario_soir(a.url, 0.3 if a.pause is None else a.pause, react=not a.sans_reaction, dev=a.centre, stop=stop)
    elif a.cmd == "fraude":
        scenario_fraude(a.url, 0.3 if a.pause is None else a.pause)
    elif a.cmd == "pharmacie":
        scenario_pharmacie(a.url, 0.05 if a.pause is None else a.pause)
    elif a.cmd == "test":
        if not a.device or not (KEYS / f"{a.device}.pem").exists():
            say("Indiquez un boîtier enrôlé, ex. : python simulator.py test NEW-1")
            sys.exit(1)
        scenario_test(a.url, a.device)
    elif a.cmd == "compresseur":
        scenario_compresseur(a.url, 0.01 if a.pause is None else a.pause)
    else:
        p = a.pause
        th = [threading.Thread(target=scenario_compresseur, args=(a.url, 0.005 if p is None else p / 30)),
              threading.Thread(target=scenario_fraude, args=(a.url, 0.4 if p is None else p)),
              threading.Thread(target=scenario_soir, args=(a.url, 0.3 if p is None else p, not a.sans_reaction))]
        for t in th:
            t.start()
        for t in th:
            t.join()


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
