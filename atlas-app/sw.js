/**
 * Raqibe · service worker.
 *
 * Raison d'etre : le produit promet de tenir quand le courant ou le reseau
 * saute. L'application doit donc se lancer hors ligne, pas seulement
 * s'installer sur l'ecran d'accueil.
 *
 * Strategie :
 *  - la coquille (HTML, module, icones) est mise en cache a l'installation ;
 *  - la navigation est servie par le reseau d'abord, avec repli sur le cache
 *    (on voit la derniere version en ligne, et la page s'ouvre hors ligne) ;
 *  - le reste est servi par le cache d'abord (rapide, et suffisant car ces
 *    fichiers changent avec la version).
 *
 * Changer VERSION a chaque livraison : les anciens caches sont effaces.
 */
const VERSION = 'raqibe-v4.2.0';

const SHELL = [
  './',
  './index.html',
  './src/escalade.js',
  './src/regles.js',
  './src/serveur.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // addAll echoue en bloc si une seule ressource manque : on tolere l'absence.
    await Promise.all(SHELL.map((u) => cache.add(u).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const noms = await caches.keys();
    await Promise.all(noms.filter((n) => n !== VERSION).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // On ne gere que notre propre origine : les polices Google passent au reseau.
  if (url.origin !== self.location.origin) return;
  // L'API du serveur Bared n'est JAMAIS mise en cache : donnees privees et toujours fraiches.
  if (url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const net = await fetch(req);
        const cache = await caches.open(VERSION);
        cache.put('./index.html', net.clone());
        return net;
      } catch (err) {
        return (await caches.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  e.respondWith((async () => {
    const hit = await caches.match(req);
    if (hit) return hit;
    try {
      const net = await fetch(req);
      if (net && net.ok && net.type === 'basic') {
        const cache = await caches.open(VERSION);
        cache.put(req, net.clone());
      }
      return net;
    } catch (err) {
      return Response.error();
    }
  })());
});
