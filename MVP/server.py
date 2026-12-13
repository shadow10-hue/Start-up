"""Serveur de démonstration Raqibe (bibliothèque standard + cryptography).

    python server.py                 # http://127.0.0.1:8765
    python server.py --demo          # affiche les comptes de démo et le code à l'écran de connexion
    python server.py --port 9000

Écoute uniquement sur 127.0.0.1 par défaut. --host 0.0.0.0 ne sert qu'à brancher un vrai
boîtier sur le réseau local de démonstration (pas de TLS dans ce MVP).

Sécurité :
- relevés (POST /api/readings) : authentifiés par la signature ECDSA de la puce du boîtier ;
- personnes : connexion par code à usage unique (pas de mot de passe), cookie de session
  HttpOnly + SameSite=Strict, jeton anti-CSRF et contrôle d'origine sur tous les autres POST ;
- chaque route vérifie le droit de voir le site (404 sinon) et le droit d'agir (403 sinon).
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import re
import secrets
import sys
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from bared import protocol
from bared.service import PHOTO_MAX, SESSION_TTL_S, ApiError, Bared

ROOT = Path(__file__).resolve().parent
STATIC = {  # liste blanche : aucun accès libre au disque
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/rapport.html": ("rapport.html", "text/html; charset=utf-8"),
    "/rapport.js": ("rapport.js", "text/javascript; charset=utf-8"),
    "/admin/": ("admin.html", "text/html; charset=utf-8"),            # console de l'équipe Raqibe
    "/admin/admin.js": ("admin.js", "text/javascript; charset=utf-8"),
    "/admin/admin.css": ("admin.css", "text/css; charset=utf-8"),
}
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; "
       "font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; "
       "frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
# Application mobile Raqibe (../raqibe-app), servie sur la même origine que l'API :
# le cookie SameSite=Strict et le jeton anti-CSRF fonctionnent sans CORS.
ATLAS = ROOT.parent / "raqibe-app"
_PNG = "image/png"
_JS = "text/javascript; charset=utf-8"
ATLAS_STATIC = {  # fichiers de premier niveau : liste blanche exacte
    "/raqibe/": ("index.html", "text/html; charset=utf-8"),
    "/raqibe/index.html": ("index.html", "text/html; charset=utf-8"),
    "/raqibe/sw.js": ("sw.js", _JS),
    "/raqibe/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json"),
}
# Modules, styles, images et données simulées de l'app : seulement ces dossiers, ces extensions,
# aucun segment caché ni « .. », et le chemin résolu doit rester dans raqibe-app/.
# Ni tests/, ni scripts/, ni mock-server/, ni package.json ne sont servis.
ATLAS_DIRS = {"src", "styles", "data", "icons", "logo"}
ATLAS_TYPES = {".js": _JS, ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
               ".png": _PNG, ".svg": "image/svg+xml"}
_SEG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")


def atlas_file(path: str):
    """(fichier, type) pour une adresse /raqibe/..., ou None si elle n'est pas autorisée."""
    if path in ATLAS_STATIC:
        name, ctype = ATLAS_STATIC[path]
        return ATLAS / name, ctype
    if not path.startswith("/raqibe/"):
        return None
    parts = path[len("/raqibe/"):].split("/")
    if len(parts) < 2 or len(parts) > 6 or parts[0] not in ATLAS_DIRS:
        return None
    if any(not _SEG_RE.match(x) or ".." in x for x in parts):
        return None
    ext = Path(parts[-1]).suffix.lower()
    if ext not in ATLAS_TYPES:
        return None
    root = ATLAS.resolve()
    f = (root / Path(*parts)).resolve()
    if not f.is_relative_to(root) or not f.is_file():
        return None
    return f, ATLAS_TYPES[ext]


_INLINE = {tag: re.compile(rf"<{tag}(?![^>]*\bsrc=)[^>]*>(.*?)</{tag}>", re.S) for tag in ("script", "style")}


def _hashes(html: str, tag: str) -> str:
    """Empreintes CSP des blocs en ligne : seul CE code exact peut s'exécuter (pas de 'unsafe-inline')."""
    out = []
    for block in _INLINE[tag].findall(html.replace("\r\n", "\n")):
        out.append("'sha256-" + base64.b64encode(hashlib.sha256(block.encode("utf-8")).digest()).decode() + "'")
    return " ".join(out)


def atlas_csp(html: str) -> str:
    """CSP de l'application Atlas : script en ligne autorisé par empreinte uniquement.
    Seule concession : les attributs style="..." (pas de JavaScript possible par ce biais)."""
    return ("default-src 'self'; script-src 'self' " + _hashes(html, "script") + "; "
            "style-src 'self' https://fonts.googleapis.com " + _hashes(html, "style") + "; "
            "style-src-attr 'unsafe-inline'; font-src https://fonts.gstatic.com; img-src 'self' data:; "
            "connect-src 'self'; worker-src 'self'; manifest-src 'self'; "
            "frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")


COOKIE = "bared_session"
JSON_MAX = 16 * 1024
ALERT_RE = re.compile(r"^/api/alerts/(\d{1,9})/(ack|close)$")
SITE_RE = re.compile(r"^/api/sites/([A-Za-z0-9_-]{1,32})/(contacts|lang|seuils|profile)$")
ADMIN_USER_RE = re.compile(r"^/api/admin/users/(212[5-7]\d{8})/(modifier|suspendre|reactiver|deconnecter|debloquer|supprimer)$")
ADMIN_ORG_RE = re.compile(r"^/api/admin/orgs/([a-z0-9-]{2,32})/modifier$")
INSTALL_RE = re.compile(r"^/api/install/([A-Za-z0-9_-]{1,32})/(test|photo|validate)$")

DEMO_ACCOUNTS = [  # numéros fictifs créés par « python simulator.py enroll »
    {"phone": "+212600000012", "nom": "Ahmed", "role": "gérant de CF-2 (darija)"},
    {"phone": "+212600000011", "nom": "Hassan", "role": "gérant de CF-1 (français)"},
    {"phone": "+212600000013", "nom": "Fatima", "role": "gérante de CF-3 (darija)"},
    {"phone": "+212600000014", "nom": "Dr Salma", "role": "pharmacienne, PH-1"},
    {"phone": "+212600000002", "nom": "Laiterie du Tadla", "role": "laiterie (CF-1, CF-2, CF-3)"},
    {"phone": "+212600000021", "nom": "Karim", "role": "installateur"},
    {"phone": "+212600000001", "nom": "Admin Raqibe", "role": "admin"},
    {"phone": "+212600000061", "nom": "Youssef AIT KARROUM", "role": "admin, CEO"},
    {"phone": "+212600000062", "nom": "Zine-Elabidine CHOUALI", "role": "admin, CTO"},
    {"phone": "+212600000063", "nom": "Chafiq BOOULGHALLAT", "role": "admin, RSSI"},
    {"phone": "+212600000064", "nom": "Saad eddine El JARIDA", "role": "admin, CMO"},
    {"phone": "+212600000065", "nom": "Ali AMAGOUN", "role": "admin, CFO"},
]


def make_handler(app: Bared, token: str, allowed_hosts: set[str], demo: bool = False):
    class Handler(BaseHTTPRequestHandler):
        server_version = "Raqibe-MVP"
        sys_version = ""

        # ---------- utilitaires ----------
        def log_message(self, fmt, *args):  # journal court, sans contenu de requête
            sys.stderr.write(f"{self.command} {urlsplit(self.path).path} -> {args[1] if len(args) > 1 else ''}\n")

        def _headers(self, status: int, ctype: str, length: int, extra: dict | None = None):
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(length))
            self.send_header("Content-Security-Policy", (extra or {}).pop("_csp", CSP))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Cache-Control", "no-store")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()

        def _json(self, status: int, obj, extra: dict | None = None):
            data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self._headers(status, "application/json; charset=utf-8", len(data), extra)
            self.wfile.write(data)

        def _host_ok(self) -> bool:
            # protège contre le « DNS rebinding » : seul l'hôte attendu est accepté
            return self.headers.get("Host", "") in allowed_hosts

        def _body(self, limit: int) -> bytes | None:
            try:
                n = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                return None
            if n < 0 or n > limit:
                return None
            return self.rfile.read(n)

        def _cookie_token(self) -> str | None:
            try:
                c = SimpleCookie(self.headers.get("Cookie", ""))
            except CookieError:
                return None
            return c[COOKIE].value if COOKIE in c else None

        def _session(self):
            return app.session(self._cookie_token())

        def _user(self) -> dict:
            s = self._session()
            if s is None:
                raise ApiError(401, "connexion requise")
            return s[0]

        def _csrf_ok(self) -> bool:
            # anti-CSRF : même origine + jeton (celui de la session, ou celui d'avant connexion)
            origin = self.headers.get("Origin")
            if origin is not None and urlsplit(origin).netloc not in allowed_hosts:
                return False
            s = self._session()
            expected = s[1] if s else token
            return secrets.compare_digest(self.headers.get("X-Bared-Token", ""), expected)

        # ---------- GET ----------
        def do_GET(self):
            if not self._host_ok():
                return self._json(421, {"error": "hôte refusé"})
            url = urlsplit(self.path)
            q = parse_qs(url.query)
            if url.path in STATIC:
                name, ctype = STATIC[url.path]
                data = (ROOT / "static" / name).read_bytes()
                self._headers(200, ctype, len(data))
                return self.wfile.write(data)
            if url.path == "/admin":
                self._headers(308, "text/plain; charset=utf-8", 0, {"Location": "/admin/"})
                return None
            if url.path == "/raqibe":
                self._headers(308, "text/plain; charset=utf-8", 0, {"Location": "/raqibe/"})
                return None
            found = atlas_file(url.path)
            if found is not None:
                f, ctype = found
                if not f.is_file():
                    return self._json(404, {"error": "introuvable"})
                data = f.read_bytes()
                extra = {"_csp": atlas_csp(data.decode("utf-8"))} if f.name == "index.html" else {}
                self._headers(200, ctype, len(data), extra)
                return self.wfile.write(data)
            dev = q.get("device", [""])[0]
            try:
                if url.path == "/api/session":
                    # lisible seulement par une page de la même origine (pas d'en-tête CORS)
                    s = self._session()
                    out = {"token": s[1] if s else token, "user": app.public_user(s[0]) if s else None,
                           "demo": demo}
                    if demo and not s:
                        out["demo_accounts"] = DEMO_ACCOUNTS
                    return self._json(200, out)
                user = self._user()
                if url.path == "/api/state":
                    return self._json(200, app.state(user))
                if url.path == "/api/network":
                    return self._json(200, app.network(user))
                if url.path == "/api/fleet":
                    return self._json(200, app.fleet(user))
                if url.path == "/api/install":
                    return self._json(200, app.install_list(user))
                if url.path == "/api/admin":
                    app.allow(user, "admin")
                    return self._json(200, {"organisations": app.orgs(), "utilisateurs": app.users()})
                if url.path == "/api/admin/overview":
                    return self._json(200, app.admin_overview(user))
                if url.path == "/api/admin/users":
                    return self._json(200, app.admin_users(user))
                if url.path == "/api/admin/sites":
                    return self._json(200, app.admin_sites(user))
                if url.path == "/api/admin/audit":
                    return self._json(200, app.audit_log(user, int(q.get("limit", ["200"])[0])))
                if url.path == "/api/install/status":
                    app.allow(user, "install")
                    if dev not in app.install_list(user)["en_attente"]:
                        app.require(user, dev)
                    return self._json(200, app.install_status(user, dev))
                if url.path in ("/api/readings", "/api/verify", "/api/export", "/api/site", "/api/report"):
                    app.require(user, dev)
                if url.path == "/api/readings":
                    return self._json(200, app.readings(dev, int(q.get("limit", ["400"])[0])))
                if url.path == "/api/verify":
                    return self._json(200, app.verify(dev))
                if url.path == "/api/site":
                    return self._json(200, app.site_detail(user, dev))
                if url.path == "/api/report":
                    app.allow(user, "report")
                    return self._json(200, app.report(dev, q.get("month", [None])[0] or None))
                if url.path == "/api/export":
                    safe = re.sub(r"[^A-Za-z0-9_-]", "", dev)
                    return self._json(200, app.journal(dev), {
                        "Content-Disposition": f'attachment; filename="journal_{safe}.json"'})
            except ApiError as e:
                return self._json(e.status, {"error": e.reason})
            except KeyError:
                return self._json(404, {"error": "introuvable"})
            except ValueError:
                return self._json(400, {"error": "paramètre invalide"})
            except Exception:
                sys.stderr.write("erreur interne\n")
                return self._json(500, {"error": "erreur interne"})
            return self._json(404, {"error": "introuvable"})

        # ---------- POST ----------
        def do_POST(self):
            if not self._host_ok():
                return self._json(421, {"error": "hôte refusé"})
            path = urlsplit(self.path).path

            if path == "/api/readings":
                # authentifié par la signature du boîtier, pas par session
                body = self._body(protocol.MAX_BODY)
                if body is None:
                    return self._json(413, {"error": "corps absent ou trop grand"})
                try:
                    return self._json(201, app.ingest(body))
                except ApiError as e:
                    return self._json(e.status, {"error": e.reason})
                except Exception:  # pas de détail interne renvoyé au client
                    sys.stderr.write("erreur interne pendant l'ingestion\n")
                    return self._json(500, {"error": "erreur interne"})

            m_inst = INSTALL_RE.match(path)
            is_photo = bool(m_inst and m_inst.group(2) == "photo")
            body = self._body(PHOTO_MAX + 1024 if is_photo else JSON_MAX)
            if body is None:
                return self._json(413, {"error": "corps absent ou trop grand"})
            if not self._csrf_ok():
                return self._json(403, {"error": "jeton ou origine refusés"})
            try:
                if is_photo:
                    user = self._user()
                    return self._json(200, app.install_photo(user, m_inst.group(1),
                                                             self.headers.get("Content-Type", ""), body))
                try:
                    data = json.loads(body.decode("utf-8") or "{}")
                except (UnicodeDecodeError, json.JSONDecodeError):
                    return self._json(400, {"error": "JSON invalide"})
                if not isinstance(data, dict):
                    return self._json(400, {"error": "objet JSON attendu"})

                if path == "/api/login/start":
                    res = app.login_start(data.get("phone"))
                    if res["code"]:
                        print(f"[SMS simulé] code Raqibe pour {res['phone']} : {res['code']} (valable 5 min)",
                              flush=True)
                    out = {"ok": True, "message": "Si ce numéro a un compte, un code à 6 chiffres vient d'être envoyé."}
                    if demo and res["code"]:
                        out["demo_sms"] = f"Raqibe : votre code est {res['code']}. Il expire dans 5 minutes."
                    return self._json(200, out)
                if path == "/api/login/verify":
                    tok, csrf, user = app.login_verify(data.get("phone"), data.get("code"))
                    cookie = f"{COOKIE}={tok}; HttpOnly; SameSite=Strict; Path=/; Max-Age={SESSION_TTL_S}"
                    return self._json(200, {"user": app.public_user(user), "token": csrf}, {"Set-Cookie": cookie})
                if path == "/api/logout":
                    app.logout(self._cookie_token())
                    return self._json(200, {"ok": True},
                                      {"Set-Cookie": f"{COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0"})

                user = self._user()
                m = ALERT_RE.match(path)
                if m:
                    if m.group(2) == "ack":
                        ok = app.ack(int(m.group(1)), f"{user['nom']} (bouton « J'agis »)", user=user)
                        return self._json(200 if ok else 409, {"ok": ok})
                    app.close_alert(user, int(m.group(1)), data.get("cause"))
                    return self._json(200, {"ok": True})
                if path == "/api/inbox":
                    return self._json(200, app.inbox(user, data.get("from"), data.get("text")))
                m = SITE_RE.match(path)
                if m:
                    dev, what = m.groups()
                    if what == "contacts":
                        return self._json(200, app.set_contacts(user, dev, data.get("contacts")))
                    if what == "lang":
                        return self._json(200, app.set_lang(user, dev, data.get("role"), data.get("lang")))
                    if what == "seuils":
                        return self._json(200, app.set_seuils(user, dev, data.get("seuils")))
                    return self._json(200, app.set_profile(user, dev, data.get("profile")))
                if path == "/api/install":
                    return self._json(200, app.install_save(user, data))
                if m_inst:
                    dev, what = m_inst.groups()
                    if what == "test":
                        return self._json(200, app.install_test(user, dev))
                    return self._json(200, app.install_validate(user, dev))
                if path == "/api/admin/orgs":
                    return self._json(201, app.create_org(user, data))
                if path == "/api/admin/users":
                    return self._json(201, app.create_user(user, data))
                m = ADMIN_USER_RE.match(path)
                if m:
                    phone, what = "+" + m.group(1), m.group(2)
                    if what == "modifier":
                        return self._json(200, app.update_user(user, phone, data))
                    if what in ("suspendre", "reactiver"):
                        return self._json(200, app.set_user_active(user, phone, what == "reactiver"))
                    if what == "deconnecter":
                        return self._json(200, app.revoke_sessions(user, phone))
                    if what == "debloquer":
                        return self._json(200, app.unlock_otp(user, phone))
                    return self._json(200, app.delete_user(user, phone))
                m = ADMIN_ORG_RE.match(path)
                if m:
                    return self._json(200, app.update_org(user, m.group(1), data))
            except ApiError as e:
                return self._json(e.status, {"error": e.reason})
            except Exception:
                sys.stderr.write("erreur interne\n")
                return self._json(500, {"error": "erreur interne"})
            return self._json(404, {"error": "introuvable"})

        def do_PUT(self):
            self._json(405, {"error": "méthode non autorisée"})

        do_DELETE = do_PATCH = do_PUT

    return Handler


def main():
    ap = argparse.ArgumentParser(description="Serveur de démonstration Raqibe")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--data", default=str(ROOT / "data"))
    ap.add_argument("--demo", action="store_true", help="affiche comptes et codes de démo à l'écran de connexion")
    args = ap.parse_args()

    data = Path(args.data)
    data.mkdir(exist_ok=True)
    app = Bared(data / "bared.db", data / "devices.json")
    token = secrets.token_urlsafe(24)
    hosts = {f"127.0.0.1:{args.port}", f"localhost:{args.port}"}
    if args.host not in ("127.0.0.1", "localhost"):
        hosts.add(f"{args.host}:{args.port}")
        print("ATTENTION : serveur exposé sur le réseau local, sans TLS (démo uniquement).")
    srv = ThreadingHTTPServer((args.host, args.port), make_handler(app, token, hosts, args.demo))
    srv.daemon_threads = True
    print(f"Raqibe MVP : http://127.0.0.1:{args.port}  ({len(app.devices)} boîtier(s) enrôlé(s))"
          + ("  · mode démo" if args.demo else ""))
    if args.demo:
        for a in DEMO_ACCOUNTS:
            print(f"   {a['phone']}  {a['nom']:<18} {a['role']}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
