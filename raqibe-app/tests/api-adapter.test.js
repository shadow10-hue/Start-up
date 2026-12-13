// Raqibe · tests de l'adaptateur REST.
//
// Deux choses : que l'adaptateur parle bien les routes documentées, et —
// critère d'acceptation n° 6 — que le mode « api » donne exactement le même
// affichage que le mode « mock ».
//
// Le serveur n'est pas lancé ici : un fetch injecté répond à partir des
// mêmes fixtures. C'est plus rapide, déterministe, et ça teste l'adaptateur
// plutôt que le réseau. Le serveur réel est vérifié par mock-server/.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { creeApiAdapter, ROUTES } from '../src/data/adapters/ApiAdapter.js';
import { creeMockAdapter } from '../src/data/adapters/MockAdapter.js';
import { creeDataService } from '../src/data/DataService.js';
import { fixedClock } from '../src/clock.js';
import { contexteSite, etatEquipement, insights, rapportMois } from '../src/views/viewModel.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');
const lire = (c) => readFile(join(RACINE, c), 'utf8');
const HORLOGE = '2026-12-13T00:00:00Z';

/**
 * Faux serveur : répond aux routes REST à partir des fixtures, exactement
 * comme mock-server/server.py. Sert à prouver que l'adaptateur compose les
 * bonnes URL et lit correctement les réponses.
 */
const faitServeur = async () => {
  const table = async (n) => JSON.parse(await lire(`data/fixtures/${n}.json`));
  const T = {
    clients: await table('clients'), sites: await table('sites'),
    equipments: await table('equipments'), devices: await table('devices'),
    users: await table('users'), policies: await table('policies'),
    incidents: await table('incidents'), energy: await table('energy'),
    trips: await table('trips'), reports: await table('reports')
  };
  const cohortes = await table('cohortes');
  const { depack } = await import('../src/data/pack.js');
  const series = new Map();
  const serie = async (eq) => {
    if (!series.has(eq)) {
      try {
        series.set(eq, depack(JSON.parse(await lire(`data/fixtures/readings/${eq}.json`))));
      } catch { series.set(eq, []); }
    }
    return series.get(eq);
  };

  /** Journal des URL appelées, pour vérifier le routage. */
  const appels = [];

  const repond = (charge, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => charge
  });

  const faux = async (url) => {
    appels.push(url);
    const u = new URL(url, 'http://test.local');
    const p = u.pathname.replace(/^\/api/, '');
    const q = u.searchParams;
    const un = (t, k, v) => T[t].find((x) => x[k] === v);
    const tous = (t, k, v) => T[t].filter((x) => x[k] === v);
    let m;

    if ((m = p.match(/^\/clients\/([^/]+)$/))) {
      const c = un('clients', 'id', decodeURIComponent(m[1]));
      return c ? repond(c) : repond({}, 404);
    }
    if ((m = p.match(/^\/clients\/([^/]+)\/sites$/))) return repond(tous('sites', 'clientId', decodeURIComponent(m[1])));
    if ((m = p.match(/^\/clients\/([^/]+)\/team$/))) return repond(tous('users', 'clientId', decodeURIComponent(m[1])));
    if ((m = p.match(/^\/clients\/([^/]+)\/escalation$/))) {
      const x = un('policies', 'clientId', decodeURIComponent(m[1]));
      return x ? repond(x) : repond({}, 404);
    }
    if ((m = p.match(/^\/sites\/([^/]+)\/equipment$/))) return repond(tous('equipments', 'siteId', decodeURIComponent(m[1])));
    if ((m = p.match(/^\/sites\/([^/]+)\/report$/))) {
      const x = un('reports', 'siteId', decodeURIComponent(m[1]));
      return x ? repond(x) : repond({}, 404);
    }
    if ((m = p.match(/^\/equipment\/([^/]+)\/device$/))) {
      const x = un('devices', 'equipmentId', decodeURIComponent(m[1]));
      return x ? repond(x) : repond({}, 404);
    }
    if ((m = p.match(/^\/equipment\/([^/]+)\/energy$/))) return repond(tous('energy', 'equipmentId', decodeURIComponent(m[1])));
    if ((m = p.match(/^\/equipment\/([^/]+)\/trip$/))) {
      const x = un('trips', 'equipmentId', decodeURIComponent(m[1]));
      return x ? repond(x) : repond({}, 404);
    }
    if ((m = p.match(/^\/cohorts\/([^/]+)$/))) return repond(cohortes[decodeURIComponent(m[1])] ?? []);
    if ((m = p.match(/^\/equipment\/([^/]+)\/readings$/))) {
      let s = await serie(decodeURIComponent(m[1]));
      if (q.get('from')) { const d = Date.parse(q.get('from')); s = s.filter((r) => Date.parse(r.ts) >= d); }
      if (q.get('to')) { const d = Date.parse(q.get('to')); s = s.filter((r) => Date.parse(r.ts) <= d); }
      if (q.get('step')) s = s.filter((_, i) => i % Math.max(1, +q.get('step')) === 0);
      if (q.get('limit')) {
        const k = Math.max(0, +q.get('limit'));
        s = q.get('ordre') === 'desc' ? s.slice(-k).reverse() : s.slice(0, k);
      }
      return repond(s);
    }
    if (p === '/incidents') {
      let s = T.incidents;
      if (q.get('siteId')) {
        const ids = new Set(tous('equipments', 'siteId', q.get('siteId')).map((e) => e.id));
        s = s.filter((i) => ids.has(i.equipmentId));
      }
      if (q.get('equipmentId')) s = s.filter((i) => i.equipmentId === q.get('equipmentId'));
      return repond(s);
    }
    return repond({ erreur: 'introuvable' }, 404);
  };

  return { faux, appels };
};

let MOCK, API, mockAdapter, serveur;
before(async () => {
  mockAdapter = creeMockAdapter({ base: 'data/fixtures', lire });
  await mockAdapter.init();
  MOCK = creeDataService({ adapter: mockAdapter, clock: fixedClock(HORLOGE) });

  serveur = await faitServeur();
  const api = creeApiAdapter({ base: '/api', fetch: serveur.faux, clock: fixedClock(HORLOGE) });
  API = creeDataService({ adapter: api, clock: fixedClock(HORLOGE) });
});
after(() => { if (mockAdapter) mockAdapter.arrete(); });

describe('ROUTES', () => {
  test('encode les identifiants au lieu de les coller dans l\'URL', () => {
    // Arrange : un identifiant tordu ne doit pas pouvoir sortir du chemin.
    const sale = 'a/../b?x=1';

    // Act
    const route = ROUTES.client(sale);

    // Assert : ce qui protège, c'est que les séparateurs soient encodés —
    // un « .. » entre deux %2F ne remonte aucun dossier, et un « ? » encodé
    // n'ouvre pas de chaîne de requête.
    assert.ok(!route.slice('/clients/'.length).includes('/'), `chemin percé : ${route}`);
    assert.ok(!route.includes('?'), `paramètre injecté : ${route}`);
    assert.equal(route, '/clients/' + encodeURIComponent(sale));
  });

  test('un identifiant vide ne produit pas une route ambiguë', () => {
    // Un appel sans identifiant doit viser une route inexistante, pas la
    // liste complète.
    assert.equal(ROUTES.client(null), '/clients/');
    assert.equal(ROUTES.client(undefined), '/clients/');
  });

  test('couvre les six routes demandées par le brief', () => {
    // Assert
    assert.equal(ROUTES.site('s1'), '/sites/s1');
    assert.equal(ROUTES.readings('e1'), '/equipment/e1/readings');
    assert.equal(ROUTES.incidents(), '/incidents');
    assert.equal(ROUTES.ack('i1'), '/incidents/i1/ack');
    assert.equal(ROUTES.insights('e1'), '/ai/e1/insights');
    assert.equal(ROUTES.stream('s1'), '/stream/s1');
  });
});

describe('ApiAdapter · lecture', () => {
  test('lit un client par son identifiant', async () => {
    const c = await API.client('cli-lait-demo');
    assert.equal(c.id, 'cli-lait-demo');
  });

  test('rend null sur 404 au lieu de lever', async () => {
    // Un 404 veut dire « cette chose n'existe pas », pas « erreur ».
    assert.equal(await API.client('cli-inexistant'), null);
  });

  test('rend un tableau vide plutôt que null pour une liste', async () => {
    // Une vue qui fait .map() ne doit pas planter.
    assert.deepEqual(await API.sites('cli-inexistant'), []);
  });

  test('passe from et to en paramètres de requête', async () => {
    // Arrange
    const avant = serveur.appels.length;

    // Act
    await API.recents('eqp-lait-1', 60);

    // Assert : c'est au serveur de filtrer, pas au navigateur.
    const url = serveur.appels[avant];
    assert.match(url, /from=/);
    assert.match(url, /to=/);
  });

  test('demande un seul relevé pour le dernier, pas toute la série', async () => {
    // Arrange
    const avant = serveur.appels.length;

    // Act
    const r = await API.dernierReleve('eqp-lait-1');

    // Assert
    assert.match(serveur.appels[avant], /limit=1/);
    assert.match(serveur.appels[avant], /ordre=desc/);
    assert.equal(r.equipmentId, 'eqp-lait-1');
  });

  test('refuse un instant illisible plutôt que d\'envoyer n\'importe quoi', async () => {
    const api = creeApiAdapter({ base: '/api', fetch: serveur.faux });
    await assert.rejects(
      () => api.readings('eqp-lait-1', { from: 'pas une date' }),
      /Instant invalide/
    );
  });

  test('explique clairement qu\'un serveur est injoignable', async () => {
    // Arrange
    const mort = creeApiAdapter({
      base: '/api',
      fetch: async () => { throw new Error('ECONNREFUSED'); }
    });

    // Act & Assert
    await assert.rejects(() => mort.client('cli-lait-demo'), /Serveur injoignable/);
  });

  test('signale un statut inattendu', async () => {
    const casse = creeApiAdapter({
      base: '/api',
      fetch: async () => ({ ok: false, status: 500, json: async () => ({}) })
    });
    await assert.rejects(() => casse.client('x'), /a répondu 500/);
  });
});

describe('CRITÈRE 6 · mock et api donnent le même affichage', () => {
  /** Récolte tout ce qu'un écran afficherait, pour les deux modes. */
  const recolte = async (ds, cid, metier) => {
    const c = await contexteSite(ds, cid);
    const e = await etatEquipement(ds, c.equipement);
    const i = await insights(ds, c.equipement, { metier, site: c.site });
    const r = await rapportMois(ds, c.site.id);
    return {
      site: c.site.id,
      nbEquipements: c.equipements.length,
      temperatureC: e.temperatureC,
      plage: e.plage,
      horsPlage: e.horsPlage,
      pointsCourbe: e.courbe.length,
      minutesDepuisReleve: e.minutesDepuisReleve,
      sante: i.sante?.score ?? null,
      evitees: i.faussesAlertes.evitees,
      regleFixe: i.faussesAlertes.regleFixe,
      excesDhMois: i.energie?.excesDhMois ?? null,
      excesPct: i.energie?.excesPct ?? null,
      confiancePct: i.prevision?.confiancePct ?? null,
      dureeDeViePct: i.dureeDeVie?.consommePct ?? null,
      conformiteBrute: r.conformitePrincipalePct,
      conformiteHors: r.conformiteSecondairePct
    };
  };

  for (const [cid, metier] of [
    ['cli-lait-demo', 'lait'],
    ['cli-pharma-demo', 'pharma'],
    ['cli-camion-demo', 'camion'],
    ['cli-entrepot-demo', 'entrepot']
  ]) {
    test(`${metier} · tous les chiffres affichés sont identiques`, async () => {
      // Act
      const enMock = await recolte(MOCK, cid, metier);
      const enApi = await recolte(API, cid, metier);

      // Assert : y compris les calculs de src/ai/, qui tournent sur les
      // séries telles que chaque mode les a livrées.
      assert.deepEqual(enApi, enMock);
    });
  }

  test('le test comparerait vraiment quelque chose', async () => {
    // Un deepEqual sur deux objets vides passerait toujours.
    const r = await recolte(MOCK, 'cli-lait-demo', 'lait');
    assert.ok(Object.keys(r).length >= 15);
    assert.equal(typeof r.sante, 'number');
    assert.equal(typeof r.excesDhMois, 'number');
  });
});

describe('ApiAdapter · flux SSE', () => {
  test('partage un seul flux entre les abonnés d\'un site', () => {
    // Arrange : une connexion par écran saturerait le serveur.
    let ouverts = 0;
    class FauxSource {
      constructor() { ouverts += 1; }
      close() { ouverts -= 1; }
    }
    const api = creeApiAdapter({ base: '/api', fetch: serveur.faux, EventSource: FauxSource });

    // Act
    const off1 = api.subscribe('sit-lait-1', () => {});
    const off2 = api.subscribe('sit-lait-1', () => {});

    // Assert
    assert.equal(ouverts, 1);
    off1();
    assert.equal(ouverts, 1, 'le flux reste ouvert tant qu\'il reste un abonné');
    off2();
    assert.equal(ouverts, 0, 'le flux se ferme au dernier désabonnement');
  });

  test('distribue chaque relevé à tous les abonnés', () => {
    // Arrange
    let source = null;
    class FauxSource {
      constructor() { source = this; }
      close() {}
    }
    const api = creeApiAdapter({ base: '/api', fetch: serveur.faux, EventSource: FauxSource });
    const vus = [];
    api.subscribe('sit-lait-1', (r) => vus.push(['a', r.t1]));
    api.subscribe('sit-lait-1', (r) => vus.push(['b', r.t1]));

    // Act
    source.onmessage({ data: JSON.stringify({ t1: 3.4 }) });

    // Assert
    assert.deepEqual(vus, [['a', 3.4], ['b', 3.4]]);
  });

  test('un message illisible ne tue pas le flux', () => {
    // Arrange
    let source = null;
    class FauxSource {
      constructor() { source = this; }
      close() {}
    }
    const api = creeApiAdapter({ base: '/api', fetch: serveur.faux, EventSource: FauxSource });
    const vus = [];
    api.subscribe('sit-lait-1', (r) => vus.push(r.t1));

    // Act
    source.onmessage({ data: 'pas du json' });
    source.onmessage({ data: JSON.stringify({ t1: 2.9 }) });

    // Assert : le second message passe quand même.
    assert.deepEqual(vus, [2.9]);
  });

  test('explique clairement qu\'un navigateur ne sait pas lire le SSE', () => {
    const api = creeApiAdapter({ base: '/api', fetch: serveur.faux, EventSource: null });
    assert.throws(() => api.subscribe('sit-lait-1', () => {}), /flux SSE/);
  });
});

describe('service partagé · choix de l\'adaptateur', () => {
  test('choisit l\'adaptateur selon le mode, sans toucher au code', async () => {
    // Arrange : deux fabriques traçables.
    const appeles = [];
    const bidon = (nom) => async () => {
      appeles.push(nom);
      return { init: async () => {}, client: async () => ({ id: 'x' }) };
    };

    // Act : le mode par défaut est « mock ».
    const service = creeDataService({
      chargeMock: bidon('mock'),
      chargeApi: bidon('api')
    });
    await service.client('cli-lait-demo');

    // Assert : l'adaptateur REST n'est même pas chargé.
    assert.deepEqual(appeles, ['mock']);
  });

  test('dit clairement qu\'il manque une fabrique plutôt que d\'échouer sourdement', async () => {
    const sans = creeDataService({});
    await assert.rejects(() => sans.client('x'), /Aucun adaptateur fourni/);
  });
});
