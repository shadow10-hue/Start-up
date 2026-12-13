"""Tests du MVP Raqibe :  python -m unittest discover -s tests -v"""
import http.client
import json
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from bared import messages, protocol  # noqa: E402
from bared.rules import CODES, PROFILES, Config, Engine, config_for  # noqa: E402
from bared.service import ApiError, Bared, Rejected  # noqa: E402
from simulator import DEMO_SITES, DEMO_USERS, ORGS, Tank  # noqa: E402

T0 = 1_797_000_000


class Device:
    def __init__(self, dev="CF-T", v=1):
        self.dev, self.key, self.v = dev, protocol.new_private_key(), v
        self.seq, self.prev, self.ts = 0, protocol.GENESIS, T0

    def rec(self, t=4.0, amps=0, mains=True, lid=False, t2=None, dt=300, door=False, **over):
        self.ts += dt
        r = {"v": self.v, "device": self.dev, "seq": self.seq + 1, "ts": self.ts, "t1": round(t * 10),
             "t2": round((t if t2 is None else t2) * 10), "amps": amps, "mains": mains, "lid": lid, "batt": 100,
             "prev": self.prev}
        if self.v >= 2:
            r["door"] = door
        r.update(over)
        return protocol.sign(r, self.key)

    def accept(self, r):
        self.seq, self.prev = r["seq"], protocol.record_hash(r)


def make_app(tmp: Path, devs):
    reg = {d.dev: {"name": "Centre test", "site": "Test", "gerant": "Ahmed", "gardien": "Brahim",
                   "frigoriste": "Froid", "pubkey": protocol.public_pem(d.key)} for d in devs}
    (tmp / "devices.json").write_text(json.dumps(reg), encoding="utf-8")
    return Bared(tmp / "bared.db", tmp / "devices.json")


def send(app, dev, r):
    out = app.ingest(json.dumps(r).encode())
    dev.accept(r)
    return out


def run_soir(react: bool):
    """Scénario d'Ahmed directement sur le moteur de règles."""
    tank, eng, log = Tank(4.0), Engine(), {}
    for i in range(0, 12 * 60 + 35, 5):
        m = i + 18 * 60 + 30
        if m == 19 * 60:
            tank.temp = 28.0
        cut = 21 * 60 <= m < (21 * 60 + 40 if react else 10 ** 9)
        comp = tank.step(5, not cut)
        c = eng.step({"ts": T0 + i * 60, "t1": round(tank.temp * 10), "t2": round(tank.temp * 10),
                      "amps": 4200 if comp else 0, "mains": not cut, "lid": False, "batt": 100})
        log[f"{m // 60 % 24:02d}:{m % 60:02d}"] = (dict(eng.metrics), {k for k, v in c.items() if v})
    return log


# ------------------------------------------------------------------ protocole
class ProtocolTests(unittest.TestCase):
    def test_sign_verify_and_tamper(self):
        d = Device()
        r = d.rec(4.1)
        self.assertTrue(protocol.verify_signature(r, d.key.public_key()))
        self.assertFalse(protocol.verify_signature(dict(r, t1=99), d.key.public_key()))
        self.assertFalse(protocol.verify_signature(r, protocol.new_private_key().public_key()))

    def test_shape_rejections(self):
        d = Device()
        good = d.rec()
        cases = [dict(good, extra=1), {k: v for k, v in good.items() if k != "sig"}, dict(good, seq=True),
                 dict(good, t1=4.1), dict(good, t1=9999), dict(good, device="../etc"), dict(good, prev="xyz"),
                 dict(good, mains=1), dict(good, sig="!!!not-base64!!!"), dict(good, v=2), [], "x"]
        for c in cases:
            with self.assertRaises(protocol.ProtocolError):
                protocol.validate_shape(c)
        with self.assertRaises(protocol.ProtocolError):
            protocol.parse(b"{" * 5000)
        with self.assertRaises(protocol.ProtocolError):
            protocol.parse(b"\xff\xfe")

    def test_chain(self):
        d = Device()
        recs = []
        for i in range(5):
            r = d.rec(4.0 + i / 10)
            d.accept(r)
            recs.append(r)
        pub = d.key.public_key()
        self.assertTrue(protocol.verify_chain(recs, pub)["ok"])
        self.assertEqual(protocol.verify_chain(recs[:2] + recs[3:], pub)["bad_seq"], 4)  # suppression
        bad = [dict(r) for r in recs]
        bad[2]["t1"] = 10
        self.assertEqual(protocol.verify_chain(bad, pub)["bad_seq"], 3)                # modification


# ------------------------------------------------------------------ règles
class RulesTests(unittest.TestCase):
    def test_ahmed_with_reaction(self):
        log = run_soir(True)
        m, active = log["21:00"]
        self.assertIn("COUPURE", active)
        self.assertTrue(2.5 <= m["remaining_h"] <= 4.0, m["remaining_h"])   # « il te reste ≈ 3 h »
        m, active = log["07:00"]
        self.assertFalse(active)                                            # lot sauvé
        self.assertLess(m["growth_used"], m["budget"])

    def test_ahmed_without_reaction(self):
        log = run_soir(False)
        self.assertIn("REFUS_PROBABLE", log["07:00"][1])
        self.assertNotIn("REFUS_PROBABLE", log["22:00"][1])

    def test_no_countdown_while_cooling(self):
        log = run_soir(True)
        self.assertIsNone(log["20:00"][0]["remaining_h"])
        self.assertIsNone(log["03:00"][0]["remaining_h"])

    def test_probe_disagreement_and_lid(self):
        eng = Engine()
        self.assertTrue(eng.step({"ts": T0, "t1": 4, "t2": 124, "amps": 0, "mains": True, "lid": True,
                                  "batt": 100})["SONDES_DESACCORD"])
        self.assertTrue(eng.step({"ts": T0 + 60, "t1": 40, "t2": 40, "amps": 0, "mains": True, "lid": True,
                                  "batt": 100})["OUVERTURE"])

    def test_compressor_fatigue(self):
        tank, eng, seen = Tank(3.4), Engine(), None
        steps = 4 * 24 * 30
        for i in range(steps):
            tank.k_cool = 0.5 - 0.22 * i / steps
            comp = tank.step(2, True)
            c = eng.step({"ts": T0 + i * 120, "t1": round(tank.temp * 10), "t2": round(tank.temp * 10),
                          "amps": 4200 if comp else 0, "mains": True, "lid": False, "batt": 100})
            if c["COMPRESSEUR_FATIGUE"] and seen is None:
                seen = i
            self.assertFalse(c["COMPRESSEUR_ARRET"] or c["REFUS_PROBABLE"])
        self.assertIsNotNone(seen)
        self.assertGreater(seen, steps // 4)          # pas d'alerte le premier jour

    def test_gap(self):
        eng = Engine()
        eng.step({"ts": T0, "t1": 40, "t2": 40, "amps": 0, "mains": True, "lid": False, "batt": 100})
        self.assertTrue(eng.step({"ts": T0 + 3600, "t1": 40, "t2": 40, "amps": 0, "mains": True, "lid": False,
                                  "batt": 100})["TROU"])


# ------------------------------------------------------------------ service
class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.d = Device()
        self.app = make_app(self.tmp, [self.d])

    def tearDown(self):
        self.app.db.close()

    def test_ingest_replay_gap_and_forgery(self):
        r1 = self.d.rec(4.0)
        send(self.app, self.d, r1)
        with self.assertRaises(Rejected) as e:
            self.app.ingest(json.dumps(r1).encode())                      # rejeu
        self.assertEqual(e.exception.status, 409)
        r3 = self.d.rec(4.0, seq=self.d.seq + 2)
        with self.assertRaises(Rejected):
            self.app.ingest(json.dumps(r3).encode())                      # trou
        r2 = self.d.rec(4.0)
        with self.assertRaises(Rejected) as e:
            self.app.ingest(json.dumps(dict(r2, t1=30)).encode())         # falsifié
        self.assertEqual(e.exception.status, 403)
        other = Device("CF-T")
        other.seq, other.prev = self.d.seq, self.d.prev
        with self.assertRaises(Rejected):
            self.app.ingest(json.dumps(other.rec(4.0)).encode())          # mauvaise clé
        back = self.d.rec(4.0, ts=T0)                                     # heure qui recule
        with self.assertRaises(Rejected):
            self.app.ingest(json.dumps(back).encode())
        self.assertEqual(len(self.app.state()["rejects"]), 5)
        self.assertTrue(self.app.verify("CF-T")["ok"])

    def test_alert_escalation_ack_and_resolution(self):
        send(self.app, self.d, self.d.rec(9.0, amps=4200))
        send(self.app, self.d, self.d.rec(9.0, mains=False))              # coupure → gérant
        for _ in range(4):                                                # 20 min sans réponse
            send(self.app, self.d, self.d.rec(9.5, mains=False))
        st = self.app.state()
        cut = [a for a in st["alerts"] if a["code"] == "COUPURE"][0]
        self.assertEqual(cut["level"], 3)                                 # gérant → gardien → frigoriste
        roles = [m["role"] for m in st["outbox"] if m["alert_id"] == cut["id"]]
        self.assertEqual(sorted(roles), ["frigoriste", "gardien", "gérant"])
        first = [m for m in st["outbox"] if m["role"] == "gérant"][0]
        self.assertIn("Ch3el l-groupe daba", first["darija"])
        self.assertTrue(self.app.ack(cut["id"]))
        self.assertFalse(self.app.ack(cut["id"]))                          # déjà acquittée
        self.assertFalse(self.app.ack(999999))
        send(self.app, self.d, self.d.rec(9.0, amps=4200))                # courant revenu
        cut = [a for a in self.app.state()["alerts"] if a["code"] == "COUPURE"][0]
        self.assertEqual(cut["status"], "résolue")

    def test_restart_rebuilds_state_and_detects_db_tamper(self):
        for t in (28, 20, 15):
            send(self.app, self.d, self.d.rec(t, amps=4200))
        used = self.app.engines["CF-T"].used
        self.app.db.close()
        app2 = make_app(self.tmp, [self.d])
        self.assertAlmostEqual(app2.engines["CF-T"].used, used)
        app2.db.execute("UPDATE readings SET t1=30 WHERE seq=2")
        v = app2.verify("CF-T")
        self.assertFalse(v["ok"])
        self.assertEqual(v["bad_seq"], 2)
        app2.db.close()
        self.app = make_app(self.tmp, [self.d])

    def test_unknown_device_queries(self):
        for fn in (self.app.readings, self.app.journal, self.app.verify):
            with self.assertRaises(KeyError):
                fn("nope")


# ------------------------------------------------------------------ HTTP
# ------------------------------------------------------------------ monde de démonstration (comptes, sites)
class Clock:
    def __init__(self):
        self.t = 1_800_000_000.0

    def __call__(self):
        return self.t


def make_world(tmp: Path):
    """Les boîtiers et comptes de démonstration de « simulator.py enroll », avec des clés de test."""
    devs = {d: Device(d, v=1 if d.startswith("CF-") else 2) for d in ("CF-1", "CF-2", "CF-3", "PH-1", "NEW-1")}
    reg = {d: {"pubkey": protocol.public_pem(x.key)} for d, x in devs.items()}
    (tmp / "devices.json").write_text(json.dumps(reg), encoding="utf-8")
    clock = Clock()
    app = Bared(tmp / "bared.db", tmp / "devices.json", clock=clock)
    app.seed_demo(ORGS, DEMO_SITES, DEMO_USERS)
    return app, devs, clock


AHMED, HASSAN, LAITERIE, KARIM, ADMIN, SALMA = ("+212600000012", "+212600000011", "+212600000002",
                                               "+212600000021", "+212600000001", "+212600000014")
BRAHIM = "+212600000032"
FATIMA = "+212600000013"
TEAM = ["+212600000061", "+212600000062", "+212600000063", "+212600000064", "+212600000065"]


def user(app, phone):
    return app.get_user(phone)


def cut_power(app, d, n=1):
    """Froid normal, puis n relevés sans secteur (5 min chacun)."""
    send(app, d, d.rec(3.5, amps=4200))
    for _ in range(n):
        send(app, d, d.rec(6.0, mains=False))


class WorldCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.app, self.devs, self.clock = make_world(self.tmp)

    def tearDown(self):
        self.app.db.close()


# ------------------------------------------------------------------ profils métier
class ProfileTests(unittest.TestCase):
    def test_lait_profile_gives_same_config(self):
        self.assertEqual(config_for("lait"), Config())

    def test_every_profile_is_flagged_and_complete(self):
        for pid, p in PROFILES.items():
            self.assertIn("a_verifier", p, pid)
            self.assertTrue(set(p["regles"]) <= set(CODES), pid)
            Config.from_profile(p)

    def test_messages_exist_in_three_languages(self):
        codes = {c for p in PROFILES.values() for c in p["regles"]}
        ctx = {"r": "X", "g": "Y", "tel": "+212600000000", "name": "S", "lieu": "L", "temp": 9.0,
               "remaining_h": 3, "fatigue_pct": 40, "out_min": 35, "lo": 2.0, "hi": 8.0, "door_min": 3}
        for pid in PROFILES:
            for code in codes:
                for lang in messages.LANGS:
                    self.assertIsNotNone(messages.template(code, lang, pid), (pid, code, lang))
                    for level, tech in ((1, False), (2, False), (3, True)):
                        txt = messages.build(code, level, lang, dict(ctx, profile=pid, technician=tech))
                        self.assertTrue(txt.endswith(messages.REPLY[lang]), (code, lang))
                        self.assertNotIn("{", txt)
                self.assertIn(code, messages.TITLES)

    def test_pharmacie_cumulative_out_of_range(self):
        eng = Engine(config_for("pharmacie"))
        seen = None
        for i in range(20):                       # 3 min par relevé, 10,0 °C : hors plage 2–8 °C
            c = eng.step({"ts": T0 + i * 180, "t1": 100, "t2": 100, "amps": 0, "mains": True, "lid": False,
                          "batt": 100, "door": False})
            self.assertNotIn("REFUS_PROBABLE", c)  # pas de modèle de lait pour un frigo
            if c["HORS_PLAGE_CUMULEE"] and seen is None:
                seen = i
        self.assertEqual(seen, 10)                # 30 min cumulées
        self.assertIsNone(eng.metrics["remaining_h"])

    def test_door_left_open(self):
        eng = Engine(config_for("pharmacie"))
        rows = [False, True, True, False]
        out = [eng.step({"ts": T0 + i * 60, "t1": 50, "t2": 50, "amps": 0, "mains": True, "lid": False,
                         "batt": 100, "door": d})["PORTE_OUVERTE"] for i, d in enumerate(rows)]
        self.assertEqual(out, [False, False, False, False])   # 1 min seulement
        eng2 = Engine(config_for("pharmacie"))
        out = [eng2.step({"ts": T0 + i * 60, "t1": 50, "t2": 50, "amps": 0, "mains": True, "lid": False,
                          "batt": 100, "door": d})["PORTE_OUVERTE"] for i, d in enumerate([True, True, True, False])]
        self.assertEqual(out, [False, False, True, False])     # 2 min, puis porte fermée

    def test_protocol_v2_door_field(self):
        d = Device("PH-T", v=2)
        r = d.rec(5.0, door=True)
        protocol.validate_shape(r)
        self.assertTrue(protocol.verify_signature(r, d.key.public_key()))
        self.assertFalse(protocol.verify_signature(dict(r, door=False), d.key.public_key()))
        with self.assertRaises(protocol.ProtocolError):
            protocol.validate_shape({k: v for k, v in r.items() if k != "door"})
        with self.assertRaises(protocol.ProtocolError):
            protocol.validate_shape(dict(Device().rec(), door=True))    # v1 : pas de porte
        with self.assertRaises(protocol.ProtocolError):
            protocol.validate_shape(dict(r, door=1))


# ------------------------------------------------------------------ connexion par code
class LoginTests(WorldCase):
    def test_otp_login_creates_session(self):
        res = self.app.login_start("06 00 00 00 12")       # format local accepté
        self.assertEqual(res["phone"], AHMED)
        tok, csrf, u = self.app.login_verify(AHMED, res["code"])
        self.assertEqual(u["nom"], "Ahmed")
        self.assertEqual(self.app.session(tok)[0]["phone"], AHMED)
        stored = self.app.db.execute("SELECT * FROM sessions").fetchone()
        self.assertNotEqual(stored["token_hash"], tok)      # jeton stocké haché
        with self.assertRaises(ApiError):                   # code à usage unique
            self.app.login_verify(AHMED, res["code"])
        self.clock.t += 13 * 3600                           # session de 12 h
        self.assertIsNone(self.app.session(tok))

    def test_code_is_stored_hashed(self):
        code = self.app.login_start(AHMED)["code"]
        row = self.app.db.execute("SELECT * FROM otp WHERE phone=?", (AHMED,)).fetchone()
        self.assertNotIn(code, json.dumps(dict(row)))

    def test_five_wrong_codes_lock_the_number(self):
        code = self.app.login_start(AHMED)["code"]
        wrong = f"{(int(code) + 1) % 10 ** 6:06d}"
        for i in range(4):
            with self.assertRaises(ApiError) as e:
                self.app.login_verify(AHMED, wrong)
            self.assertEqual(e.exception.status, 401)
        with self.assertRaises(ApiError) as e:
            self.app.login_verify(AHMED, wrong)
        self.assertEqual(e.exception.status, 429)
        with self.assertRaises(ApiError) as e:              # même le bon code est refusé pendant 15 min
            self.app.login_verify(AHMED, code)
        self.assertEqual(e.exception.status, 429)
        with self.assertRaises(ApiError):                   # et pas de nouveau code
            self.app.login_start(AHMED)
        self.clock.t += 16 * 60
        code = self.app.login_start(AHMED)["code"]
        self.assertTrue(self.app.login_verify(AHMED, code)[0])

    def test_expired_code_refused(self):
        code = self.app.login_start(AHMED)["code"]
        self.clock.t += 5 * 60 + 1
        with self.assertRaises(ApiError) as e:
            self.app.login_verify(AHMED, code)
        self.assertEqual(e.exception.status, 401)

    def test_unknown_number_gets_no_code(self):
        self.assertIsNone(self.app.login_start("+212699999999")["code"])
        with self.assertRaises(ApiError):
            self.app.login_start("12345")


# ------------------------------------------------------------------ droits d'accès
class AccessTests(WorldCase):
    def test_gerant_sees_only_his_site(self):
        ahmed = user(self.app, AHMED)
        self.assertEqual(self.app.visible(ahmed), ["CF-2"])
        self.assertEqual([d["id"] for d in self.app.state(ahmed)["devices"]], ["CF-2"])
        with self.assertRaises(ApiError) as e:
            self.app.require(ahmed, "CF-1")
        self.assertEqual(e.exception.status, 404)          # 404 et pas 403 : on ne révèle rien

    def test_laiterie_sees_her_three_sites(self):
        lait = user(self.app, LAITERIE)
        self.assertEqual(self.app.visible(lait), ["CF-1", "CF-2", "CF-3"])
        self.assertEqual(len(self.app.network(lait)), 3)
        with self.assertRaises(ApiError):
            self.app.require(lait, "PH-1")                 # autre organisation
        with self.assertRaises(ApiError) as e:
            self.app.fleet(lait)
        self.assertEqual(e.exception.status, 403)

    def test_alerts_and_messages_are_filtered(self):
        cut_power(self.app, self.devs["CF-1"])
        cut_power(self.app, self.devs["CF-2"])
        st = self.app.state(user(self.app, AHMED))
        self.assertEqual({a["device"] for a in st["alerts"]}, {"CF-2"})
        self.assertEqual({m["device"] for m in st["outbox"]}, {"CF-2"})
        with self.assertRaises(ApiError):                  # Ahmed ne peut pas acquitter une alerte de CF-1
            cf1 = [a for a in self.app.state()["alerts"] if a["device"] == "CF-1"][0]
            self.app.ack(cf1["id"], "x", user=user(self.app, AHMED))


# ------------------------------------------------------------------ langues et réponse « 1 »
class ReplyTests(WorldCase):
    def open_alert(self, dev="CF-2"):
        return [a for a in self.app.state()["alerts"] if a["device"] == dev and a["status"] == "ouverte"][0]

    def test_alert_in_recipient_language(self):
        cut_power(self.app, self.devs["CF-2"])
        cut_power(self.app, self.devs["CF-1"])
        out = {m["device"]: m for m in self.app.state()["outbox"] if m["role"] == "gérant"}
        self.assertEqual(out["CF-2"]["lang"], "darija")
        self.assertIn("Ch3el l-groupe daba", out["CF-2"]["text"])
        self.assertIn("Jawb b 1", out["CF-2"]["text"])
        self.assertEqual(out["CF-1"]["lang"], "fr")
        self.assertIn("Réponds 1 si tu t'en occupes.", out["CF-1"]["text"])

    def test_language_switch_applies_to_next_alert(self):
        hassan = user(self.app, HASSAN)
        self.app.set_lang(hassan, "CF-1", "gerant", "en")
        self.assertEqual(user(self.app, HASSAN)["langue"], "en")
        cut_power(self.app, self.devs["CF-1"])
        msg = [m for m in self.app.state()["outbox"] if m["device"] == "CF-1"][0]
        self.assertEqual(msg["lang"], "en")
        self.assertIn("Start the generator now", msg["text"])
        self.assertIn("Reply 1", msg["text"])
        audit = self.app.db.execute("SELECT * FROM audit WHERE action='langue'").fetchone()
        self.assertEqual(audit["actor"], "Hassan (gérant)")

    def test_unknown_number_acknowledges_nothing(self):
        cut_power(self.app, self.devs["CF-2"])
        res = self.app.inbox(None, "+212699999999", "1")
        self.assertIn("inconnu", res["effect"])
        self.assertEqual(self.open_alert()["status"], "ouverte")

    def test_reply_2_has_no_effect(self):
        cut_power(self.app, self.devs["CF-2"])
        res = self.app.inbox(None, AHMED, "2")
        self.assertIn("sans effet", res["effect"])
        self.assertEqual(self.open_alert()["status"], "ouverte")
        self.assertEqual(self.app.db.execute("SELECT COUNT(*) FROM inbox").fetchone()[0], 1)

    def test_gardien_reply_after_escalation_stops_it(self):
        d = self.devs["CF-2"]
        cut_power(self.app, d, n=3)                         # 10 min : le gardien est prévenu
        a = self.open_alert()
        self.assertEqual(a["level"], 2)
        res = self.app.inbox(None, BRAHIM, " 1 ")
        self.assertEqual(res["effect"], "alerte acquittée")
        a = [x for x in self.app.state()["alerts"] if x["id"] == a["id"]][0]
        self.assertEqual(a["status"], "acquittée")
        self.assertIn("Brahim (gardien", a["ack_by"])
        for _ in range(4):                                  # 20 min de plus : plus d'escalade
            send(self.app, d, d.rec(7.0, mains=False))
        a = [x for x in self.app.state()["alerts"] if x["id"] == a["id"]][0]
        self.assertEqual(a["level"], 2)
        replied = self.app.db.execute("SELECT replied, reply_ts FROM outbox WHERE phone=?", (BRAHIM,)).fetchone()
        self.assertEqual(replied["replied"], 1)
        self.assertIsNotNone(replied["reply_ts"])

    def test_reply_only_counts_for_visible_sites(self):
        cut_power(self.app, self.devs["CF-2"])
        res = self.app.inbox(user(self.app, HASSAN), AHMED, "1")   # Hassan ne voit pas CF-2
        self.assertIn("inconnu", res["effect"])
        self.assertEqual(self.open_alert()["status"], "ouverte")


# ------------------------------------------------------------------ seuils verrouillés et journal des réglages
class SettingsTests(WorldCase):
    def test_gerant_cannot_change_threshold(self):
        ahmed = user(self.app, AHMED)
        before = self.app.site_detail(ahmed, "CF-2")["seuils"]
        with self.assertRaises(ApiError) as e:
            self.app.set_seuils(ahmed, "CF-2", {"consigne_c": 6.0})
        self.assertEqual(e.exception.status, 403)
        self.assertEqual(self.app.site_detail(ahmed, "CF-2")["seuils"], before)
        self.assertFalse(self.app.site_detail(ahmed, "CF-2")["seuils_modifiables"])
        with self.assertRaises(ApiError) as e:              # ni le profil
            self.app.set_profile(ahmed, "CF-2", "pharmacie")
        self.assertEqual(e.exception.status, 403)

    def test_installer_change_is_in_verified_journal(self):
        d = self.devs["CF-2"]
        for _ in range(3):
            send(self.app, d, d.rec(3.5))
        karim = user(self.app, KARIM)
        res = self.app.set_seuils(karim, "CF-2", {"consigne_c": 4.5})
        self.assertEqual(res["changes"], {"consigne_c": [4.0, 4.5]})
        self.assertEqual(self.app.engines["CF-2"].cfg.target_c, 4.5)
        send(self.app, d, d.rec(3.5))
        v = self.app.verify("CF-2")
        self.assertTrue(v["ok"], v)
        self.assertEqual(v["config_count"], 2)              # pose + changement
        path = self.tmp / "j.json"
        path.write_text(json.dumps(self.app.journal("CF-2")), encoding="utf-8")
        out = subprocess.run([sys.executable, str(ROOT / "verify.py"), str(path)], capture_output=True,
                             text=True, encoding="utf-8")
        self.assertEqual(out.returncode, 0, out.stdout)
        self.assertIn("consigne_c : 4.0 → 4.5", out.stdout)
        self.assertIn("Karim (installateur)", out.stdout)
        self.assertIn("après le relevé n° 3", out.stdout)
        audit = self.app.db.execute("SELECT * FROM audit WHERE action='seuils'").fetchone()
        self.assertEqual(json.loads(audit["avant"]), {"consigne_c": 4.0})

    def test_tampered_setting_is_detected(self):
        self.app.set_seuils(user(self.app, KARIM), "CF-2", {"consigne_c": 4.5})
        j = self.app.journal("CF-2")
        j["config"][1]["changes"]["seuils"]["consigne_c"][1] = 9.0
        path = self.tmp / "j.json"
        path.write_text(json.dumps(j), encoding="utf-8")
        out = subprocess.run([sys.executable, str(ROOT / "verify.py"), str(path)], capture_output=True,
                             text=True, encoding="utf-8")
        self.assertEqual(out.returncode, 1)
        self.assertIn("réglage n° 2", out.stdout)
        self.app.db.execute("DELETE FROM config_log WHERE n=1")      # effacement par un initié
        self.assertFalse(self.app.verify("CF-2")["ok"])

    def test_threshold_validation(self):
        karim = user(self.app, KARIM)
        for bad in ({"consigne_c": "4"}, {"consigne_c": True}, {"consigne_c": 99}, {"inconnu": 1},
                    {"plage_min_c": 5.0}, {}):
            with self.assertRaises(ApiError, msg=bad):
                self.app.set_seuils(karim, "CF-2", bad)

    def test_contacts_validation_and_audit(self):
        ahmed = user(self.app, AHMED)
        c = self.app.site_detail(ahmed, "CF-2")["contacts"]
        with self.assertRaises(ApiError):
            self.app.set_contacts(ahmed, "CF-2", [dict(c[0], tel="123")] + c[1:])
        with self.assertRaises(ApiError):
            self.app.set_contacts(ahmed, "CF-2", [dict(c[0], langue="es")] + c[1:])
        with self.assertRaises(ApiError):
            self.app.set_contacts(ahmed, "CF-2", [dict(c[0], nom="<script>")] + c[1:])
        new = self.app.set_contacts(ahmed, "CF-2", c[:1] + [dict(c[1], nom="Said", tel="0611223344")] + c[2:])
        self.assertEqual(new["contacts"][1]["tel"], "+212611223344")
        self.assertEqual(self.app.db.execute("SELECT COUNT(*) FROM audit WHERE action='contacts'").fetchone()[0], 1)


# ------------------------------------------------------------------ assistant de pose
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


class InstallTests(WorldCase):
    def form(self, **over):
        f = {"device": "NEW-1", "profile": "pharmacie", "organisation": "pharmacie-amal", "nom": "Pharmacie Atlas",
             "lieu": "Beni Mellal", "volume_l": 120, "accord": True, "certificat": "ETA-2026/114",
             "urgence": {"groupe": False, "secours": True, "tel_laiterie": ""},
             "contacts": [{"role": "pharmacien", "nom": "Dr Nadia", "tel": "0600000051", "langue": "fr"},
                          {"role": "adjoint", "nom": "Omar", "tel": "0600000052", "langue": "darija"},
                          {"role": "frigoriste", "nom": "Froid Tadla", "tel": "0600000041", "langue": "en"}]}
        f.update(over)
        return f

    def test_pose_without_successful_test_stays_pending(self):
        karim = user(self.app, KARIM)
        self.assertIn("NEW-1", self.app.install_list(karim)["libres"])
        st = self.app.install_save(karim, self.form())
        self.assertEqual(st["statut"], "en_attente")
        self.app.install_photo(karim, "NEW-1", "image/png", PNG)
        with self.assertRaises(ApiError) as e:
            self.app.install_validate(karim, "NEW-1")
        self.assertEqual(e.exception.status, 409)
        self.assertIn("test réel", e.exception.reason)
        self.app.install_test(karim, "NEW-1")
        self.clock.t += 121                                  # alerte trop tardive
        cut_power(self.app, self.devs["NEW-1"])
        self.assertIn("échoué", self.app.install_status(karim, "NEW-1")["test"])
        with self.assertRaises(ApiError):
            self.app.install_validate(karim, "NEW-1")
        self.assertEqual(self.app._site("NEW-1")["statut"], "en_attente")

    def test_valid_pose_creates_site_profile_and_contacts(self):
        karim = user(self.app, KARIM)
        self.app.install_save(karim, self.form())
        self.app.install_photo(karim, "NEW-1", "image/png", PNG)
        self.app.install_test(karim, "NEW-1")
        self.clock.t += 40
        cut_power(self.app, self.devs["NEW-1"])
        st = self.app.install_status(karim, "NEW-1")
        self.assertTrue(st["test_ok"], st)
        msg = [m for m in self.app.state()["outbox"] if m["device"] == "NEW-1"][0]
        self.assertEqual((msg["role"], msg["lang"]), ("pharmacien", "fr"))
        self.assertIn("réfrigérateur", msg["text"])              # texte du profil pharmacie
        st = self.app.install_validate(karim, "NEW-1")
        self.assertEqual(st["statut"], "actif")
        site = self.app._site("NEW-1")
        self.assertEqual(site["profile"], "pharmacie")
        self.assertEqual([c["role"] for c in site["contacts"]], ["pharmacien", "adjoint", "frigoriste"])
        nadia = user(self.app, "+212600000051")                # le responsable du site a un compte
        self.assertEqual((nadia["role"], nadia["sites"]), ("gerant", ["NEW-1"]))
        entries = self.app._config_entries("NEW-1")
        self.assertIn("accord_09_08", entries[-1]["changes"]["pose"])
        self.assertTrue(self.app.verify("NEW-1")["ok"])

    def test_pose_field_validation(self):
        karim = user(self.app, KARIM)
        bad = [self.form(device="CF-9"), self.form(profile="camion"), self.form(organisation="x"),
               self.form(volume_l=0), self.form(volume_l="100"), self.form(nom=""), self.form(nom="a" * 61),
               self.form(certificat="<x>"), self.form(contacts=self.form()["contacts"][:2]),
               self.form(urgence={"groupe": "oui"}),
               self.form(contacts=[dict(self.form()["contacts"][0], tel="+33612345678")]
                         + self.form()["contacts"][1:])]
        for f in bad:
            with self.assertRaises(ApiError):
                self.app.install_save(karim, f)
        with self.assertRaises(ApiError) as e:                 # un gérant n'a pas accès à la pose
            self.app.install_save(user(self.app, AHMED), self.form())
        self.assertEqual(e.exception.status, 403)
        with self.assertRaises(ApiError):                      # site déjà posé
            self.app.install_save(karim, self.form(device="CF-1"))

    def test_seal_photo_checks(self):
        karim = user(self.app, KARIM)
        self.app.install_save(karim, self.form())
        for ctype, data in (("image/png", b"GIF89a" + b"0" * 20), ("text/html", PNG),
                            ("image/jpeg", PNG), ("image/png", b"\x89PNG\r\n\x1a\n" + b"0" * (2 * 1024 * 1024))):
            with self.assertRaises(ApiError):
                self.app.install_photo(karim, "NEW-1", ctype, data)
        self.assertTrue(self.app.install_photo(karim, "NEW-1", "image/png", PNG)["photo"])


# ------------------------------------------------------------------ rapports, vue réseau, parc
class ReportTests(WorldCase):
    def test_monthly_report_network_and_fleet(self):
        d = self.devs["CF-2"]
        cut_power(self.app, d, n=2)
        a = [x for x in self.app.state()["alerts"] if x["device"] == "CF-2"][0]
        self.app.inbox(None, AHMED, "1")
        send(self.app, d, d.rec(3.5, amps=4200))
        r = self.app.report("CF-2")
        self.assertEqual(r["incidents"], 1)
        self.assertEqual(r["litres_concernes_estimation"], 2000)
        self.assertEqual(r["delai_reponse_min"], 5)
        self.assertTrue(r["preuve"]["ok"])
        self.assertIn("Ahmed", " ".join(r["repondants"]))
        self.assertIsNotNone(a)
        net = {x["device"]: x for x in self.app.network(user(self.app, LAITERIE))}
        self.assertEqual(net["CF-2"]["incidents_mois"], 1)
        fleet = {x["device"]: x for x in self.app.fleet(user(self.app, ADMIN))}
        self.assertEqual(fleet["NEW-1"]["statut"], "non posé")
        self.assertTrue(fleet["CF-3"]["muet"])
        self.assertFalse(fleet["CF-2"]["muet"])
        with self.assertRaises(ApiError):
            self.app.report("CF-2", "2026-13")

    def test_admin_creates_org_and_user(self):
        admin = user(self.app, ADMIN)
        self.app.create_org(admin, {"id": "coop-sebt", "nom": "Coopérative Sebt", "type": "cooperative",
                                    "offre": "alerte", "payeur": "la coopérative"})
        u = self.app.create_user(admin, {"phone": "0700000099", "nom": "Laila", "role": "laiterie",
                                         "org": "coop-sebt"})
        self.assertEqual(u["phone"], "+212700000099")
        with self.assertRaises(ApiError):
            self.app.create_user(admin, {"phone": "0700000098", "nom": "X", "role": "root"})
        with self.assertRaises(ApiError) as e:
            self.app.create_org(user(self.app, LAITERIE), {"id": "zz"})
        self.assertEqual(e.exception.status, 403)


# ------------------------------------------------------------------ HTTP
class AdminTests(WorldCase):
    """Console d'administration de l'équipe : réservée au rôle admin, tracée, sans auto-blocage."""

    def admin(self):
        return user(self.app, ADMIN)

    def test_admin_functions_refused_to_other_roles(self):
        for who in (AHMED, LAITERIE, KARIM):
            u = user(self.app, who)
            for call in (lambda: self.app.admin_overview(u), lambda: self.app.admin_users(u),
                         lambda: self.app.admin_sites(u), lambda: self.app.audit_log(u),
                         lambda: self.app.set_user_active(u, HASSAN, False),
                         lambda: self.app.update_user(u, HASSAN, {"role": "admin"}),
                         lambda: self.app.delete_user(u, HASSAN), lambda: self.app.revoke_sessions(u, HASSAN),
                         lambda: self.app.unlock_otp(u, HASSAN),
                         lambda: self.app.update_org(u, "laiterie-tadla", {"offre": "preuve"})):
                with self.assertRaises(ApiError) as e:
                    call()
                self.assertEqual(e.exception.status, 403)

    def test_suspended_account_loses_sessions_and_cannot_log_in(self):
        tok, _, _ = self.app.login_verify(AHMED, self.app.login_start(AHMED)["code"])
        self.assertIsNotNone(self.app.session(tok))
        out = self.app.set_user_active(self.admin(), AHMED, False)
        self.assertFalse(out["actif"])
        self.assertIsNone(self.app.session(tok))                         # effet immédiat
        self.clock.t += 31
        self.assertIsNone(self.app.login_start(AHMED)["code"])           # même réponse qu'un numéro inconnu
        self.app.set_user_active(self.admin(), AHMED, True)
        self.clock.t += 31
        self.assertIsNotNone(self.app.login_start(AHMED)["code"])

    def test_admin_cannot_act_on_own_account(self):
        a = self.admin()
        for call in (lambda: self.app.set_user_active(a, ADMIN, False), lambda: self.app.delete_user(a, ADMIN),
                     lambda: self.app.update_user(a, ADMIN, {"role": "gerant"})):
            with self.assertRaises(ApiError) as e:
                call()
            self.assertEqual(e.exception.status, 409)
        self.assertEqual(self.app._active_admins(), 1 + len(TEAM))

    def test_team_members_are_admins(self):
        for p in TEAM:
            u = self.app.get_user(p)
            self.assertEqual((u["role"], u["org"]), ("admin", "bared"))
        self.assertEqual(len(self.app.admin_users(user(self.app, TEAM[0]))), len(self.app.users()))

    def test_last_active_admin_is_protected(self):
        a = self.admin()
        others = [u["phone"] for u in self.app.users() if u["role"] == "admin" and u["phone"] != ADMIN]
        self.assertTrue(others)
        for p in others:                                                 # tant qu'il en reste un autre : autorisé
            self.app.set_user_active(a, p, False)
        self.assertEqual(self.app._active_admins(), 1)
        other = user(self.app, others[0]) | {"actif": 1}
        with self.assertRaises(ApiError) as e:                           # garde défensive
            self.app._guard_admin(other, a, losing_admin=True)
        self.assertEqual(e.exception.status, 409)

    def test_update_user_validates_and_role_change_closes_sessions(self):
        tok, _, _ = self.app.login_verify(HASSAN, self.app.login_start(HASSAN)["code"])
        a = self.admin()
        for bad in ({"role": "root"}, {"org": "inconnue"}, {"sites": ["XX-9"]}, {"langue": "de"},
                    {"nom": "<script>"}, {"role": "gerant", "org": None}):
            with self.assertRaises(ApiError, msg=bad):
                self.app.update_user(a, HASSAN, bad)
        out = self.app.update_user(a, HASSAN, {"role": "installateur", "nom": "Hassan B."})
        self.assertEqual((out["role"], out["nom"]), ("installateur", "Hassan B."))
        self.assertIsNone(self.app.session(tok))
        last = self.app.audit_log(a, 1)[0]
        self.assertIn(HASSAN, last["action"])
        self.assertIn("gerant", last["avant"])

    def test_delete_user_keeps_audit(self):
        a = self.admin()
        self.app.delete_user(a, AHMED)
        self.assertIsNone(self.app.get_user(AHMED))
        self.assertTrue(any("compte supprimé" in x["action"] for x in self.app.audit_log(a)))
        with self.assertRaises(ApiError) as e:
            self.app.delete_user(a, AHMED)
        self.assertEqual(e.exception.status, 404)

    def test_unlock_after_five_wrong_codes(self):
        code = self.app.login_start(AHMED)["code"]
        wrong = f"{(int(code) + 1) % 10 ** 6:06d}"
        for _ in range(5):
            with self.assertRaises(ApiError):
                self.app.login_verify(AHMED, wrong)
        a = self.admin()
        self.assertIsNotNone([u for u in self.app.admin_users(a) if u["phone"] == AHMED][0]["bloque_jusqua"])
        self.app.unlock_otp(a, AHMED)
        self.assertIsNotNone(self.app.login_start(AHMED)["code"])

    def test_revoke_sessions(self):
        tok, _, _ = self.app.login_verify(AHMED, self.app.login_start(AHMED)["code"])
        self.assertEqual(self.app.revoke_sessions(self.admin(), AHMED)["sessions_fermees"], 1)
        self.assertIsNone(self.app.session(tok))

    def test_concurrent_admin_reads_do_not_collide(self):
        """La console charge plusieurs listes en parallèle sur la même connexion SQLite."""
        a, errs = self.admin(), []

        def run(f):
            for _ in range(60):
                try:
                    f()
                except Exception as e:  # noqa: BLE001 - on compte toute collision
                    errs.append(repr(e))
        calls = (lambda: self.app.admin_sites(a), lambda: (self.app.orgs(), self.app.users()),
                 lambda: self.app.admin_users(a), lambda: self.app.verify("CF-1"))
        ts = [threading.Thread(target=run, args=(f,)) for f in calls]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        self.assertEqual(errs, [])

    def test_admin_role_reserved_to_team(self):
        a = self.admin()
        for data in ({"phone": "+212600000098", "nom": "X", "role": "admin"},
                     {"phone": "+212600000098", "nom": "X", "role": "admin", "org": "laiterie-tadla"}):
            with self.assertRaises(ApiError) as e:
                self.app.create_user(a, data)
            self.assertEqual(e.exception.status, 400)
        with self.assertRaises(ApiError):                                # un client ne devient pas admin
            self.app.update_user(a, LAITERIE, {"role": "admin"})
        self.assertEqual(self.app.get_user(LAITERIE)["role"], "laiterie")
        self.app.create_user(a, {"phone": "+212600000097", "nom": "Membre", "role": "admin", "org": "bared"})
        with self.assertRaises(ApiError):                                # un admin ne quitte pas l'équipe
            self.app.update_user(a, "+212600000097", {"org": "laiterie-tadla"})
        self.app.update_user(a, KARIM, {"role": "admin"})               # membre de l'équipe : autorisé
        self.assertEqual(self.app.get_user(KARIM)["role"], "admin")

    def test_admin_outside_team_has_no_rights(self):
        self.app.db.execute("INSERT INTO users(phone, nom, role, org, sites, langue) VALUES(?,?,?,?,?,?)",
                            ("+212600000096", "Intrus", "admin", "laiterie-tadla", "[]", "fr"))
        intrus = user(self.app, "+212600000096")
        for call in (lambda: self.app.admin_overview(intrus), lambda: self.app.admin_users(intrus),
                     lambda: self.app.set_user_active(intrus, HASSAN, False)):
            with self.assertRaises(ApiError) as e:
                call()
            self.assertEqual(e.exception.status, 403)
        self.assertEqual(self.app.visible(intrus), [])

    def test_update_org_and_overview(self):
        a = self.admin()
        with self.assertRaises(ApiError):
            self.app.update_org(a, "laiterie-tadla", {"offre": "gratuit"})
        with self.assertRaises(ApiError) as e:
            self.app.update_org(a, "inexistante", {})
        self.assertEqual(e.exception.status, 404)
        self.assertEqual(self.app.update_org(a, "laiterie-tadla", {"offre": "preuve"})["offre"], "preuve")
        o = self.app.admin_overview(a)
        self.assertEqual(o["utilisateurs"], len(self.app.users()))
        self.assertEqual(o["par_role"]["admin"], 1 + len(TEAM))
        self.assertEqual(o["sites"], len(self.app.admin_sites(a)))


class HttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import server
        cls.tmp = Path(tempfile.mkdtemp())
        cls.app, cls.devs, cls.clock = make_world(cls.tmp)
        cls.d = cls.devs["CF-2"]
        cls.token = "jeton-de-test"
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), server.make_handler(cls.app, cls.token, set()))
        cls.port = cls.srv.server_address[1]
        cls.host = f"127.0.0.1:{cls.port}"
        cls.srv.RequestHandlerClass = server.make_handler(cls.app, cls.token, {cls.host}, demo=True)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.app.db.close()

    def req(self, method, path, body=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        h = {"Host": self.host} | (headers or {})
        c.request(method, path, body=body, headers=h)
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, dict(r.getheaders()), data

    def login(self, phone):
        """Connexion complète par HTTP. Retourne les en-têtes à joindre ensuite (cookie + jeton)."""
        self.clock.t += 31                                   # délai minimal entre deux codes
        h = {"X-Bared-Token": self.token, "Origin": f"http://{self.host}"}
        s, _, b = self.req("POST", "/api/login/start", json.dumps({"phone": phone}), h)
        self.assertEqual(s, 200, b)
        code = json.loads(b)["demo_sms"].split("code est ")[1][:6]
        s, hh, b = self.req("POST", "/api/login/verify", json.dumps({"phone": phone, "code": code}), h)
        self.assertEqual(s, 200, b)
        cookie = hh["Set-Cookie"]
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Strict", cookie)
        return {"Cookie": cookie.split(";")[0], "X-Bared-Token": json.loads(b)["token"],
                "Origin": f"http://{self.host}"}

    def test_static_and_headers(self):
        s, h, body = self.req("GET", "/")
        self.assertEqual(s, 200)
        self.assertIn("default-src 'self'", h["Content-Security-Policy"])
        self.assertEqual(h["X-Content-Type-Options"], "nosniff")
        self.assertNotIn("Access-Control-Allow-Origin", h)
        for p in ("/../server.py", "/static/../server.py", "/data/devices.json", "/%2e%2e/server.py"):
            self.assertIn(self.req("GET", p)[0], (401, 404), p)

    def test_atlas_app_served_with_strict_csp(self):
        import base64
        import hashlib
        import server
        if not (server.ATLAS / "index.html").is_file():
            self.skipTest("dossier raqibe-app absent")
        s, h, body = self.req("GET", "/raqibe/")
        self.assertEqual(s, 200)
        csp = h["Content-Security-Policy"]
        script = body.decode("utf-8").replace("\r\n", "\n").split('<script type="module">')[1].split("</script>")[0]
        want = "'sha256-" + base64.b64encode(hashlib.sha256(script.encode("utf-8")).digest()).decode() + "'"
        script_src = csp.split("script-src")[1].split(";")[0]
        self.assertIn(want, script_src)                       # seul ce script exact peut s'exécuter
        self.assertNotIn("unsafe-inline", script_src)
        self.assertNotIn("unsafe-eval", csp)
        self.assertIn("frame-ancestors 'none'", csp)
        self.assertEqual(h["X-Frame-Options"], "DENY")
        # la CSP des pages Bared n'est pas touchée
        self.assertNotIn("style-src-attr", self.req("GET", "/")[1]["Content-Security-Policy"])
        for p in ("/raqibe/src/escalade.js", "/raqibe/src/ui/dom.js", "/raqibe/styles/app.css", "/raqibe/sw.js",
                  "/raqibe/data/seed.js", "/raqibe/data/fixtures/manifest.json", "/raqibe/icons/icon-192.png"):
            self.assertEqual(self.req("GET", p)[0], 200, p)
        self.assertEqual(self.req("GET", "/raqibe")[1].get("Location"), "/raqibe/")
        for p in ("/raqibe/../server.py", "/raqibe/src/../../MVP/server.py", "/raqibe/package.json",
                  "/raqibe/tests/regles.test.js", "/raqibe/%2e%2e/MVP/server.py", "/raqibe/src/",
                  "/raqibe/mock-server/server.py", "/raqibe/scripts/generate.mjs", "/raqibe/src/.hidden.js",
                  "/raqibe/src/..%2f..%2fMVP/server.py", "/raqibe/data/.gitattributes", "/raqibe/README.md",
                  "/raqibe/src//escalade.js", "/raqibe/src/data/../../../MVP/server.py"):
            self.assertIn(self.req("GET", p)[0], (401, 404), p)

    def test_host_header_rebinding(self):
        self.assertEqual(self.req("GET", "/api/state", headers={"Host": "evil.example:80"})[0], 421)

    def test_ingest_over_http(self):
        r = self.d.rec(4.0)
        s, _, b = self.req("POST", "/api/readings", json.dumps(r))
        self.assertEqual(s, 201, b)
        self.d.accept(r)
        self.assertEqual(self.req("POST", "/api/readings", json.dumps(r))[0], 409)
        self.assertEqual(self.req("POST", "/api/readings", "x" * 5000)[0], 413)
        self.assertEqual(self.req("POST", "/api/readings", "{bad json")[0], 400)

    def test_api_requires_session(self):
        for p in ("/api/state", "/api/readings?device=CF-2", "/api/export?device=CF-2", "/api/verify?device=CF-2"):
            self.assertEqual(self.req("GET", p)[0], 401, p)
        s, _, b = self.req("GET", "/api/session")
        self.assertIsNone(json.loads(b)["user"])
        self.assertEqual(self.req("POST", "/api/alerts/1/ack", "{}", {"X-Bared-Token": self.token})[0], 401)

    def test_gerant_over_http(self):
        h = self.login(AHMED)
        s, _, b = self.req("GET", "/api/state", headers=h)
        self.assertEqual([d["id"] for d in json.loads(b)["devices"]], ["CF-2"])
        self.assertEqual(self.req("GET", "/api/readings?device=CF-1", headers=h)[0], 404)
        self.assertEqual(self.req("GET", "/api/readings?device=CF-2&limit=abc", headers=h)[0], 400)
        s, hh, _ = self.req("GET", "/api/export?device=CF-2", headers=h)
        self.assertEqual(s, 200)
        self.assertIn('filename="journal_CF-2.json"', hh["Content-Disposition"])
        seuil = json.dumps({"seuils": {"consigne_c": 6.0}})
        self.assertEqual(self.req("POST", "/api/sites/CF-2/seuils", seuil, h)[0], 403)
        self.assertEqual(self.req("POST", "/api/sites/CF-1/seuils", seuil, h)[0], 404)
        self.assertEqual(self.req("GET", "/api/fleet", headers=h)[0], 403)
        self.assertEqual(self.req("DELETE", "/api/state", headers=h)[0], 405)

    def test_csrf_and_origin_on_actions(self):
        h = self.login(HASSAN)
        body = json.dumps({"role": "gerant", "lang": "fr"})
        self.assertEqual(self.req("POST", "/api/sites/CF-1/lang", body, dict(h, **{"X-Bared-Token": "faux"}))[0], 403)
        self.assertEqual(self.req("POST", "/api/sites/CF-1/lang", body, dict(h, Origin="http://evil.example"))[0], 403)
        self.assertEqual(self.req("POST", "/api/sites/CF-1/lang", body,
                                  dict(h, **{"X-Bared-Token": self.token}))[0], 403)   # jeton d'avant connexion
        self.assertEqual(self.req("POST", "/api/sites/CF-1/lang", body, h)[0], 200)

    def test_logout(self):
        h = self.login(LAITERIE)
        self.assertEqual(self.req("GET", "/api/network", headers=h)[0], 200)
        s, hh, _ = self.req("POST", "/api/logout", "{}", h)
        self.assertIn("Max-Age=0", hh["Set-Cookie"])
        self.assertEqual(self.req("GET", "/api/network", headers=h)[0], 401)


class AdminHttpTests(unittest.TestCase):
    """Console /admin/ et routes /api/admin/* par HTTP (serveur à part : on y suspend des comptes)."""
    setUpClass = classmethod(HttpTests.setUpClass.__func__)
    tearDownClass = classmethod(HttpTests.tearDownClass.__func__)
    req = HttpTests.req
    login = HttpTests.login

    def test_console_served_with_strict_csp(self):
        s, h, body = self.req("GET", "/admin/")
        self.assertEqual(s, 200)
        csp = h["Content-Security-Policy"]
        self.assertIn("script-src 'self'", csp)
        self.assertNotIn("unsafe-inline", csp)
        self.assertIn(b'src="/admin/admin.js"', body)
        self.assertNotIn(b"<script>", body)                               # aucun script en ligne
        self.assertNotIn(b"style=", body)                                 # aucun style en ligne
        for p in ("/admin/admin.js", "/admin/admin.css"):
            self.assertEqual(self.req("GET", p)[0], 200, p)
        self.assertEqual(self.req("GET", "/admin")[1].get("Location"), "/admin/")
        self.assertIn(self.req("GET", "/admin/../server.py")[0], (401, 404))
        js = self.req("GET", "/admin/admin.js")[2]
        self.assertNotIn(b"innerHTML", js)                                # données insérées en texte seulement

    def test_admin_api_requires_admin(self):
        for p in ("/api/admin/overview", "/api/admin/users", "/api/admin/sites", "/api/admin/audit"):
            self.assertEqual(self.req("GET", p)[0], 401, p)
        h = self.login(AHMED)
        for p in ("/api/admin/overview", "/api/admin/users", "/api/admin/sites", "/api/admin/audit"):
            self.assertEqual(self.req("GET", p, headers=h)[0], 403, p)
        s, _, _ = self.req("POST", "/api/admin/users/212600000011/suspendre", "{}", h)
        self.assertEqual(s, 403)
        self.assertTrue(self.app.get_user(HASSAN)["actif"])

    def test_admin_suspends_and_csrf_is_required(self):
        h = self.login(ADMIN)
        s, _, b = self.req("GET", "/api/admin/overview", headers=h)
        self.assertEqual(s, 200, b)
        self.assertIn("alertes_ouvertes", json.loads(b))
        victim = self.login(FATIMA)
        self.assertEqual(self.req("GET", "/api/state", headers=victim)[0], 200)
        no_csrf = {k: v for k, v in h.items() if k != "X-Bared-Token"}
        s, _, _ = self.req("POST", "/api/admin/users/212600000013/suspendre", "{}", no_csrf)
        self.assertEqual(s, 403)
        s, _, b = self.req("POST", "/api/admin/users/212600000013/suspendre", "{}", h)
        self.assertEqual(s, 200, b)
        self.assertFalse(json.loads(b)["actif"])
        self.assertEqual(self.req("GET", "/api/state", headers=victim)[0], 401)   # session fermée
        s, _, b = self.req("POST", "/api/admin/users/212600000013/reactiver", "{}", h)
        self.assertTrue(json.loads(b)["actif"])
        self.assertEqual(self.req("POST", "/api/admin/users/2126000000/suspendre", "{}", h)[0], 404)
        self.assertEqual(self.req("POST", "/api/admin/users/212600000001/supprimer", "{}", h)[0], 409)
        s, _, b = self.req("GET", "/api/admin/audit?limit=5", headers=h)
        self.assertTrue(any("212600000013" in a["action"] for a in json.loads(b)))


if __name__ == "__main__":
    unittest.main()
