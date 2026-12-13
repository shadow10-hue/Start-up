"""Démonstration des protections (RSSI) : chaque attaque doit être refusée ou détectée.

À lancer après au moins un scénario sur CF-2 (python simulator.py soir).

    python attaques.py            # attaques réseau, journal exporté falsifié, API sans session
    python attaques.py --base     # en plus : modifie un relevé directement dans la base du serveur
                                  # (le journal de démo est alors « abîmé » : faites ensuite un reset)
"""
import argparse
import copy
import json
import sqlite3
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

from bared import protocol
from simulator import DATA, KEYS, post

ROOT = Path(__file__).resolve().parent


def show(title, status, body, expect):
    ok = status in expect
    print(f"{'✓' if ok else '✗'} {title:<55} → {status} {body.get('error', '')}")
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:8765")
    ap.add_argument("--base", action="store_true")
    a = ap.parse_args()
    url = a.url.rstrip("/")

    st_path = KEYS / "CF-2.state.json"
    if not st_path.exists():
        sys.exit("Lancez d'abord « python simulator.py soir » pour avoir un journal sur CF-2.")
    st = json.loads(st_path.read_text())
    last = st["last_rec"]
    key = protocol.load_private((KEYS / "CF-2.pem").read_bytes())
    results = []

    # 1. rejeu d'un relevé déjà reçu
    results.append(show("1. Rejeu du dernier relevé (copie réseau)", *post(url + "/api/readings", last), {409}))

    # 2. relevé suivant dont on modifie la température après signature
    nxt = protocol.sign(dict(last, seq=last["seq"] + 1, ts=last["ts"] + 300, prev=st["prev"]), key)
    forged = dict(nxt, t1=35, t2=35)
    results.append(show("2. Température modifiée après signature (3,5 °C)", *post(url + "/api/readings", forged), {403}))

    # 3. relevé signé avec une autre clé (faux boîtier qui se fait passer pour CF-2)
    other = protocol.new_private_key()
    fake = protocol.sign(dict(last, seq=last["seq"] + 1, ts=last["ts"] + 300, prev=st["prev"]), other)
    results.append(show("3. Faux boîtier : bonne forme, mauvaise clé", *post(url + "/api/readings", fake), {403}))

    # 4. boîtier inconnu
    unk = protocol.sign(dict(last, device="CF-99", seq=1, prev=protocol.GENESIS), other)
    results.append(show("4. Boîtier non enrôlé", *post(url + "/api/readings", unk), {403}))

    # 5. trou : on saute un numéro (relevé supprimé en route)
    skip = protocol.sign(dict(last, seq=last["seq"] + 2, ts=last["ts"] + 600, prev=st["prev"]), key)
    results.append(show("5. Numéro sauté (relevé supprimé)", *post(url + "/api/readings", skip), {409}))

    # 6. format piégé : champ en trop, type faux, injection
    bad = dict(last, seq=last["seq"] + 1, extra="'; DROP TABLE readings; --")
    results.append(show("6. Champ inconnu / tentative d'injection", *post(url + "/api/readings", bad), {400}))
    bad2 = dict(last, seq=True)
    results.append(show("   Type invalide (booléen à la place d'un entier)", *post(url + "/api/readings", bad2), {400}))

    # 7. falsification d'un journal exporté, contrôlée par le vérificateur indépendant
    # l'export passe maintenant par une session ; ici on lit le journal comme le ferait l'exploitant
    from bared.service import Bared
    local = Bared(DATA / "bared.db", DATA / "devices.json")
    journal = local.journal("CF-2")
    out_ok = DATA / "journal_CF-2.json"
    out_bad = DATA / "journal_CF-2_falsifie.json"
    out_ok.write_text(json.dumps(journal, ensure_ascii=False), encoding="utf-8")
    bad_j = copy.deepcopy(journal)
    victim = min(len(bad_j["readings"]) - 1, 40)
    bad_j["readings"][victim]["t1"] = 38           # on « refroidit » le relevé n° victim+1 à 3,8 °C
    bad_j["readings"][victim]["t2"] = 38
    out_bad.write_text(json.dumps(bad_j, ensure_ascii=False), encoding="utf-8")
    print("\n7. Vérificateur indépendant (verify.py)")
    r1 = subprocess.run([sys.executable, str(ROOT / "verify.py"), str(out_ok)], capture_output=True, text=True,
                        encoding="utf-8")
    print("   journal d'origine  :", next(x for x in r1.stdout.splitlines() if x.startswith(("✓", "✗"))))
    r2 = subprocess.run([sys.executable, str(ROOT / "verify.py"), str(out_bad)], capture_output=True, text=True,
                        encoding="utf-8")
    print("   journal falsifié   :", next(x for x in r2.stdout.splitlines() if x.startswith(("✓", "✗"))))
    results.append(r1.returncode == 0 and r2.returncode == 1)

    if a.base:
        db = sqlite3.connect(str(DATA / "bared.db"))
        db.execute("UPDATE readings SET t1=36, t2=36 WHERE device='CF-2' AND seq=30")
        db.commit()
        db.close()
        v = local.verify("CF-2")
        print(f"\n9. Base modifiée par un initié (relevé n° 30) → vérification serveur : "
              f"{'intacte' if v['ok'] else 'détectée au n° ' + str(v['bad_seq']) + ' : ' + v['reason']}")
        results.append(not v["ok"])

    local.db.close()

    # 8. API sans session : refusée
    try:
        with urllib.request.urlopen(url + "/api/state", timeout=5) as r:
            st = r.status
    except urllib.error.HTTPError as e:
        st = e.code
    results.append(show("8. Lecture de l'API sans être connecté", st, {}, {401}))

    print(f"\n{sum(results)}/{len(results)} protections confirmées.")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
