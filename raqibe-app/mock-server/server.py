#!/usr/bin/env python3
"""Raqibe - serveur de developpement servant les fixtures sur les routes REST.

Pourquoi ce serveur existe
--------------------------
Le critere d'acceptation n° 6 demande que `RAQIBE_DATA=api`, avec ce serveur
en route, donne exactement le meme affichage que `RAQIBE_DATA=mock`. Ce
serveur sert donc les memes fixtures que MockAdapter, mais par HTTP, pour
prouver que l'interface ne depend plus de la provenance des donnees.

Ce n'est pas le backend de production. C'est le contrat que le vrai backend
devra honorer, ecrit sous forme executable.

Aucune dependance : bibliotheque standard de Python seulement, comme le reste
du projet.

Usage
-----
    python mock-server/server.py [--port 8787] [--fixtures data/fixtures]

Puis ouvrir l'app avec ?data=api, ou poser RAQIBE_DATA=api.
"""

import argparse
import json
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

# Pas de dependance sur l'emplacement d'ou on lance la commande.
RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Rythme du flux SSE : une seconde reelle = une minute simulee, comme le
# MockAdapter (REPLAY.secondesParMinute dans src/config.js).
SECONDES_PAR_MINUTE = 1.0


class Donnees:
    """Charge les fixtures une fois et repond aux questions de l'API.

    Les series de releves sont volumineuses (2,8 Mo au total) : elles sont
    chargees a la demande et gardees en memoire, pas relues a chaque appel.
    """

    def __init__(self, dossier):
        self.dossier = dossier
        self.tables = {}
        self.series = {}
        for nom in ('clients', 'sites', 'equipments', 'devices', 'users',
                    'policies', 'incidents', 'energy', 'trips', 'reports'):
            self.tables[nom] = self._lis(nom + '.json')
        self.cohortes = self._lis('cohortes.json')

    def _lis(self, fichier):
        chemin = os.path.join(self.dossier, fichier)
        with open(chemin, encoding='utf-8') as f:
            return json.load(f)

    def serie(self, equipment_id):
        """Releves d'un equipement, depackes depuis le format colonne."""
        if equipment_id in self.series:
            return self.series[equipment_id]
        # Un identifiant venant de l'URL ne doit jamais composer un chemin.
        if not re.fullmatch(r'[A-Za-z0-9_-]+', equipment_id or ''):
            return []
        chemin = os.path.join(self.dossier, 'readings', equipment_id + '.json')
        if not os.path.isfile(chemin):
            self.series[equipment_id] = []
            return []
        with open(chemin, encoding='utf-8') as f:
            self.series[equipment_id] = depack(json.load(f))
        return self.series[equipment_id]

    def un(self, table, **critere):
        for ligne in self.tables[table]:
            if all(ligne.get(k) == v for k, v in critere.items()):
                return ligne
        return None

    def tous(self, table, **critere):
        return [l for l in self.tables[table]
                if all(l.get(k) == v for k, v in critere.items())]


def depack(serie):
    """Reconstruit les releves depuis le format colonne de src/data/pack.js.

    Miroir exact de `depack` dans src/data/pack.js, ordre des champs compris :
    les deux modes doivent rendre le meme objet, sinon le critere n° 6
    (meme affichage en mock et en api) ne veut rien dire.
    """
    if not isinstance(serie, dict) or serie.get('v') != 1:
        raise ValueError('Serie compacte de version inconnue.')

    n = serie['n']
    t0 = _parse_iso(serie['t0'])
    ts_bruts = serie.get('ts')
    prev = serie.get('prev') or []
    sig = serie.get('sig')

    releves = []
    for i in range(n):
        r = {
            'deviceId': serie.get('deviceId'),
            'equipmentId': serie.get('equipmentId'),
            'seq': serie.get('seq0', 0) + i,
            'ts': ts_bruts[i] if ts_bruts else _iso(t0 + i * serie['pasMs']),
        }
        for champ, valeurs in serie['colonnes'].items():
            r[champ] = valeurs[i]
        r['prev'] = prev[i] if i < len(prev) else None
        r['sig'] = sig[i] if sig else None
        releves.append(r)
    return releves


def _parse_iso(s):
    """ISO 8601 en millisecondes depuis l'epoque, sans dependance externe."""
    from datetime import datetime, timezone
    d = datetime.fromisoformat(s.replace('Z', '+00:00'))
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return int(d.timestamp() * 1000)


def _iso(ms):
    from datetime import datetime, timezone
    d = datetime.fromtimestamp(ms / 1000, tz=timezone.utc)
    return d.strftime('%Y-%m-%dT%H:%M:%S.') + f'{d.microsecond // 1000:03d}Z'


def filtre_serie(serie, params):
    """Applique from, to, step et limit comme le fait MockAdapter.

    Les deux adaptateurs doivent filtrer pareil, sinon le meme ecran affiche
    deux courbes differentes selon le mode.
    """
    sortie = serie

    depuis = params.get('from', [None])[0]
    jusqua = params.get('to', [None])[0]
    if depuis:
        d = _parse_iso(depuis)
        sortie = [r for r in sortie if _parse_iso(r['ts']) >= d]
    if jusqua:
        j = _parse_iso(jusqua)
        sortie = [r for r in sortie if _parse_iso(r['ts']) <= j]

    pas = params.get('step', [None])[0]
    if pas:
        try:
            n = max(1, int(pas))
        except ValueError:
            n = 1
        sortie = sortie[::n]

    limite = params.get('limit', [None])[0]
    if limite:
        try:
            k = max(0, int(limite))
        except ValueError:
            k = 0
        # ordre=desc sert a demander le dernier releve sans tout tirer.
        if params.get('ordre', [''])[0] == 'desc':
            sortie = list(reversed(sortie[-k:])) if k else []
        else:
            sortie = sortie[:k]

    return sortie


class Handler(BaseHTTPRequestHandler):
    """Routes de l'API. Un seul endroit ou une URL est reconnue."""

    donnees = None
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        # Journal compact : une ligne par appel, sans le bruit par defaut.
        sys.stderr.write('  %s %s\n' % (self.command, self.path))

    # --- reponses ---------------------------------------------------------

    def _json(self, charge, code=200):
        corps = json.dumps(charge, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('content-type', 'application/json; charset=utf-8')
        self.send_header('content-length', str(len(corps)))
        self._cors()
        self.end_headers()
        self.wfile.write(corps)

    def _cors(self):
        # L'app est servie sur un autre port pendant le developpement.
        self.send_header('access-control-allow-origin', '*')
        self.send_header('access-control-allow-headers', 'content-type, accept')
        self.send_header('access-control-allow-methods', 'GET, POST, OPTIONS')

    def _absent(self):
        # 404 veut dire « cette chose n'existe pas », pas « erreur » :
        # l'adaptateur le traduit en null et l'interface sait l'afficher.
        self._json({'erreur': 'introuvable'}, 404)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header('content-length', '0')
        self.end_headers()

    # --- routage ----------------------------------------------------------

    def do_GET(self):
        u = urlparse(self.path)
        chemin = u.path
        params = parse_qs(u.query)
        d = self.donnees

        if not chemin.startswith('/api/'):
            return self._absent()
        reste = chemin[len('/api'):]

        m = re.fullmatch(r'/clients/([^/]+)', reste)
        if m:
            c = d.un('clients', id=_decode(m[1]))
            return self._json(c) if c else self._absent()

        m = re.fullmatch(r'/clients/([^/]+)/sites', reste)
        if m:
            return self._json(d.tous('sites', clientId=_decode(m[1])))

        m = re.fullmatch(r'/clients/([^/]+)/team', reste)
        if m:
            return self._json(d.tous('users', clientId=_decode(m[1])))

        m = re.fullmatch(r'/clients/([^/]+)/escalation', reste)
        if m:
            p = d.un('policies', clientId=_decode(m[1]))
            return self._json(p) if p else self._absent()

        m = re.fullmatch(r'/sites/([^/]+)', reste)
        if m:
            s = d.un('sites', id=_decode(m[1]))
            return self._json(s) if s else self._absent()

        m = re.fullmatch(r'/sites/([^/]+)/equipment', reste)
        if m:
            return self._json(d.tous('equipments', siteId=_decode(m[1])))

        m = re.fullmatch(r'/sites/([^/]+)/report', reste)
        if m:
            r = d.un('reports', siteId=_decode(m[1]))
            return self._json(r) if r else self._absent()

        m = re.fullmatch(r'/equipment/([^/]+)/device', reste)
        if m:
            dev = d.un('devices', equipmentId=_decode(m[1]))
            return self._json(dev) if dev else self._absent()

        m = re.fullmatch(r'/equipment/([^/]+)/readings', reste)
        if m:
            return self._json(filtre_serie(d.serie(_decode(m[1])), params))

        m = re.fullmatch(r'/equipment/([^/]+)/energy', reste)
        if m:
            return self._json(d.tous('energy', equipmentId=_decode(m[1])))

        m = re.fullmatch(r'/equipment/([^/]+)/trip', reste)
        if m:
            t = d.un('trips', equipmentId=_decode(m[1]))
            return self._json(t) if t else self._absent()

        m = re.fullmatch(r'/cohorts/([^/]+)', reste)
        if m:
            nom = _decode(m[1])
            return self._json(d.cohortes.get(nom, []))

        if reste == '/incidents':
            return self._json(self._incidents(params))

        m = re.fullmatch(r'/stream/([^/]+)', reste)
        if m:
            return self._flux(_decode(m[1]))

        if reste == '/sante':
            return self._json({'ok': True, 'mode': 'fixtures'})

        return self._absent()

    def _incidents(self, params):
        d = self.donnees
        sortie = d.tables['incidents']

        site = params.get('siteId', [None])[0]
        if site:
            ids = {e['id'] for e in d.tous('equipments', siteId=site)}
            sortie = [i for i in sortie if i['equipmentId'] in ids]

        eq = params.get('equipmentId', [None])[0]
        if eq:
            sortie = [i for i in sortie if i['equipmentId'] == eq]

        depuis = params.get('from', [None])[0]
        if depuis:
            seuil = _parse_iso(depuis)
            sortie = [i for i in sortie if _parse_iso(i['debut']) >= seuil]

        statut = params.get('statut', [None])[0]
        if statut:
            sortie = [i for i in sortie if i.get('statut') == statut]

        return sortie

    def _flux(self, site_id):
        """Flux SSE : rejoue les derniers releves du site, un par tick.

        Meme rythme que le MockAdapter pour que les deux modes avancent a la
        meme vitesse.
        """
        d = self.donnees
        equipements = d.tous('equipments', siteId=site_id)
        if not equipements:
            return self._absent()

        self.send_response(200)
        self.send_header('content-type', 'text/event-stream; charset=utf-8')
        self.send_header('cache-control', 'no-cache')
        self.send_header('connection', 'keep-alive')
        self._cors()
        self.end_headers()

        curseurs = {e['id']: 0 for e in equipements}
        try:
            while True:
                envoye = False
                for eq in equipements:
                    serie = d.serie(eq['id'])
                    i = curseurs[eq['id']]
                    if i < len(serie):
                        charge = json.dumps(serie[i], ensure_ascii=False)
                        self.wfile.write(('data: ' + charge + '\n\n').encode('utf-8'))
                        curseurs[eq['id']] = i + 1
                        envoye = True
                if not envoye:
                    # Fin de la serie : on garde la connexion vivante sans
                    # inventer de releve.
                    self.wfile.write(b': fin de serie\n\n')
                self.wfile.flush()
                time.sleep(SECONDES_PAR_MINUTE)
        except (BrokenPipeError, ConnectionResetError):
            # Le client a ferme l'onglet. Ce n'est pas une erreur.
            pass

    def do_POST(self):
        u = urlparse(self.path)
        reste = u.path[len('/api'):] if u.path.startswith('/api/') else None
        if reste is None:
            return self._absent()

        m = re.fullmatch(r'/incidents/([^/]+)/ack', reste)
        if m:
            inc = self.donnees.un('incidents', id=_decode(m[1]))
            if not inc:
                return self._absent()
            corps = self._corps()
            # Prise en charge enregistree en memoire : ce serveur ne persiste
            # rien, et il ne pretend pas le contraire.
            pris = dict(inc)
            pris['statut'] = 'pris_en_charge'
            pris['prisParUserId'] = corps.get('userId')
            for i, ligne in enumerate(self.donnees.tables['incidents']):
                if ligne['id'] == pris['id']:
                    self.donnees.tables['incidents'][i] = pris
                    break
            return self._json(pris)

        return self._absent()

    def _corps(self):
        taille = int(self.headers.get('content-length') or 0)
        if taille <= 0:
            return {}
        try:
            return json.loads(self.rfile.read(taille).decode('utf-8'))
        except (ValueError, UnicodeDecodeError):
            return {}


def _decode(v):
    from urllib.parse import unquote
    return unquote(v)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--port', type=int, default=8787)
    p.add_argument('--host', default='127.0.0.1')
    p.add_argument('--fixtures', default=os.path.join(RACINE, 'data', 'fixtures'))
    a = p.parse_args()

    if not os.path.isdir(a.fixtures):
        print('Fixtures introuvables : %s' % a.fixtures, file=sys.stderr)
        print('Lancez d\'abord : node scripts/generate.mjs', file=sys.stderr)
        return 1

    Handler.donnees = Donnees(a.fixtures)
    serveur = ThreadingHTTPServer((a.host, a.port), Handler)
    serveur.daemon_threads = True
    print('Raqibe · fixtures servies sur http://%s:%d/api' % (a.host, a.port))
    print('Ouvrez l\'app avec ?data=api pour comparer les deux modes.')
    try:
        serveur.serve_forever()
    except KeyboardInterrupt:
        print('\nArret.')
    finally:
        serveur.server_close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
