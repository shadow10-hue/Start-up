"""Serveur de démonstration Raqibe (bibliothèque standard + cryptography).

    python server.py                 # http://127.0.0.1:8765
    python server.py --port 9000

Écoute uniquement sur 127.0.0.1 par défaut. --host 0.0.0.0 ne sert qu'à brancher un vrai
boîtier sur le réseau local de démonstration (pas de TLS dans ce MVP).
"""
from __future__ import annotations

import argparse
import json
import re
import secrets
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from bared import protocol
from bared.service import Bared, Rejected

ROOT = Path(__file__).resolve().parent
STATIC = {  # liste blanche : aucun accès libre au disque
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
}
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; "
       "font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; "
       "frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
ACK_RE = re.compile(r"^/api/alerts/(\d{1,9})/ack$")


def make_handler(app: Bared, token: str, allowed_hosts: set[str]):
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
            self.send_header("Content-Security-Policy", CSP)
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

        def _body(self) -> bytes | None:
            try:
                n = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                return None
            if n < 0 or n > protocol.MAX_BODY:
                return None
            return self.rfile.read(n)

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
            try:
                if url.path == "/api/session":
                    # lisible seulement par une page de la même origine (pas d'en-tête CORS)
                    return self._json(200, {"token": token})
                if url.path == "/api/state":
                    return self._json(200, app.state())
                dev = q.get("device", [""])[0]
                if url.path == "/api/readings":
                    return self._json(200, app.readings(dev, int(q.get("limit", ["400"])[0])))
                if url.path == "/api/verify":
                    return self._json(200, app.verify(dev))
                if url.path == "/api/export":
                    safe = re.sub(r"[^A-Za-z0-9_-]", "", dev)
                    return self._json(200, app.journal(dev), {
                        "Content-Disposition": f'attachment; filename="journal_{safe}.json"'})
            except KeyError:
                return self._json(404, {"error": "boîtier inconnu"})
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
            body = self._body()
            if body is None:
                return self._json(413, {"error": "corps absent ou trop grand"})

            if path == "/api/readings":
                # authentifié par la signature du boîtier, pas par session
                try:
                    return self._json(201, app.ingest(body))
                except Rejected as e:
                    return self._json(e.status, {"error": e.reason})
                except Exception:  # pas de détail interne renvoyé au client
                    sys.stderr.write("erreur interne pendant l'ingestion\n")
                    return self._json(500, {"error": "erreur interne"})

            m = ACK_RE.match(path)
            if m:
                # action d'opérateur : jeton de session + même origine (anti-CSRF)
                origin = self.headers.get("Origin")
                if origin is not None and urlsplit(origin).netloc not in allowed_hosts:
                    return self._json(403, {"error": "origine refusée"})
                if not secrets.compare_digest(self.headers.get("X-Bared-Token", ""), token):
                    return self._json(403, {"error": "jeton manquant ou invalide"})
                ok = app.ack(int(m.group(1)))
                return self._json(200 if ok else 409, {"ok": ok})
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
    args = ap.parse_args()

    data = Path(args.data)
    data.mkdir(exist_ok=True)
    app = Bared(data / "bared.db", data / "devices.json")
    token = secrets.token_urlsafe(24)
    hosts = {f"127.0.0.1:{args.port}", f"localhost:{args.port}"}
    if args.host not in ("127.0.0.1", "localhost"):
        hosts.add(f"{args.host}:{args.port}")
        print("ATTENTION : serveur exposé sur le réseau local, sans TLS (démo uniquement).")
    srv = ThreadingHTTPServer((args.host, args.port), make_handler(app, token, hosts))
    srv.daemon_threads = True
    print(f"Raqibe MVP : http://127.0.0.1:{args.port}  ({len(app.devices)} boîtier(s) enrôlé(s))")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
