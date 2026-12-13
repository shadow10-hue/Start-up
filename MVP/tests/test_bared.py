"""Tests du MVP Raqibe :  python -m unittest discover -s tests -v"""
import http.client
import json
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from bared import protocol  # noqa: E402
from bared.rules import Engine  # noqa: E402
from bared.service import Bared, Rejected  # noqa: E402
from simulator import Tank  # noqa: E402

T0 = 1_797_000_000


class Device:
    def __init__(self, dev="CF-T"):
        self.dev, self.key = dev, protocol.new_private_key()
        self.seq, self.prev, self.ts = 0, protocol.GENESIS, T0

    def rec(self, t=4.0, amps=0, mains=True, lid=False, t2=None, dt=300, **over):
        self.ts += dt
        r = {"v": 1, "device": self.dev, "seq": self.seq + 1, "ts": self.ts, "t1": round(t * 10),
             "t2": round((t if t2 is None else t2) * 10), "amps": amps, "mains": mains, "lid": lid, "batt": 100,
             "prev": self.prev}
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
class HttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import server
        cls.tmp = Path(tempfile.mkdtemp())
        cls.d = Device()
        cls.app = make_app(cls.tmp, [cls.d])
        cls.token = "jeton-de-test"
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), server.make_handler(cls.app, cls.token, set()))
        cls.port = cls.srv.server_address[1]
        cls.host = f"127.0.0.1:{cls.port}"
        cls.srv.RequestHandlerClass = server.make_handler(cls.app, cls.token, {cls.host})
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

    def test_static_and_headers(self):
        s, h, body = self.req("GET", "/")
        self.assertEqual(s, 200)
        self.assertIn("default-src 'self'", h["Content-Security-Policy"])
        self.assertEqual(h["X-Content-Type-Options"], "nosniff")
        self.assertNotIn("Access-Control-Allow-Origin", h)
        for p in ("/../server.py", "/static/../server.py", "/data/devices.json", "/%2e%2e/server.py"):
            self.assertEqual(self.req("GET", p)[0], 404, p)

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

    def test_ack_requires_token_and_origin(self):
        self.assertEqual(self.req("POST", "/api/alerts/1/ack", "{}")[0], 403)
        self.assertEqual(self.req("POST", "/api/alerts/1/ack", "{}", {"X-Bared-Token": "faux"})[0], 403)
        self.assertEqual(self.req("POST", "/api/alerts/1/ack", "{}", {"X-Bared-Token": self.token,
                                                                      "Origin": "http://evil.example"})[0], 403)
        self.assertIn(self.req("POST", "/api/alerts/1/ack", "{}", {"X-Bared-Token": self.token,
                                                                   "Origin": f"http://{self.host}"})[0], (200, 409))

    def test_api_params(self):
        self.assertEqual(self.req("GET", "/api/readings?device=../x")[0], 404)
        self.assertEqual(self.req("GET", "/api/readings?device=CF-T&limit=abc")[0], 400)
        s, h, _ = self.req("GET", "/api/export?device=CF-T")
        self.assertEqual(s, 200)
        self.assertIn('filename="journal_CF-T.json"', h["Content-Disposition"])
        self.assertEqual(self.req("DELETE", "/api/state")[0], 405)


if __name__ == "__main__":
    unittest.main()
