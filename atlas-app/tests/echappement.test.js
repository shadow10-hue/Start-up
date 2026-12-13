/**
 * Tests d'echappement HTML.
 *
 * Le prototype construit son interface par concatenation de chaines puis
 * innerHTML. Toute valeur qui vient de l'exterieur (saisie du client,
 * demain reponse du serveur) doit donc passer par esc() avant d'etre
 * inseree, sinon elle est interpretee comme du HTML.
 *
 * Ces tests chargent le vrai index.html dans un DOM minimal et verifient
 * qu'une charge utile ressort inerte.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RACINE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CHARGE = '<img src=x onerror=alert(1)>';

/** Charge le module de index.html dans un DOM simule et rend la main dessus. */
async function demarrer() {
  const html = fs.readFileSync(path.join(RACINE, 'index.html'), 'utf8');
  let js = html.split('<script type="module">')[1].split('</script>')[0];
  // Chaque module local de la page est importe par son chemin absolu.
  js = js.replace(/from '\.\/src\/([a-z]+\.js)';/g,
    (_, f) => 'from ' + JSON.stringify(pathToFileURL(path.join(RACINE, 'src', f)).href) + ';');
  // Points d'observation, ajoutes seulement pour le test.
  js = js.replace('window.__atlasTest = {',
    'window.__act = act; window.__app = () => $app.innerHTML; window.__layer = () => $layer.innerHTML; window.__atlasTest = {');

  const el = () => ({
    innerHTML: '', className: '', style: {}, dataset: {},
    classList: { add() {}, remove() {}, contains() { return false; } },
    addEventListener() {}, appendChild() {}, remove() {},
    setAttribute() {}, getAttribute() { return null; }
  });
  const app = el(), layer = el();
  const memoire = new Map();

  globalThis.localStorage = {
    getItem: (k) => (memoire.has(k) ? memoire.get(k) : null),
    setItem: (k, v) => memoire.set(k, String(v)),
    removeItem: (k) => memoire.delete(k)
  };
  globalThis.document = {
    getElementById: (id) => (id === 'app' ? app : layer),
    querySelector: () => null, createElement: () => el(),
    addEventListener() {}, body: { appendChild() {} }, head: { appendChild() {} }
  };
  globalThis.window = { addEventListener() {}, scrollTo() {}, speechSynthesis: null };
  Object.defineProperty(globalThis, 'navigator', { value: {}, writable: true, configurable: true });
  globalThis.setTimeout = () => 0;
  globalThis.clearTimeout = () => {};
  globalThis.setInterval = () => 0;
  globalThis.Image = class { set src(_) {} };

  await import('data:text/javascript;base64,' + Buffer.from(js, 'utf8').toString('base64'));
  return globalThis.window;
}

const W = await demarrer();

test('un toast n\'injecte pas de HTML', () => {
  W.__act('toast:' + CHARGE);
  const sortie = W.__layer();
  assert.ok(!sortie.includes('<img'), 'la balise ne doit pas etre rendue');
  assert.ok(sortie.includes('&lt;img'), 'elle doit apparaitre echappee');
});

test('esc() neutralise les cinq caracteres dangereux', async () => {
  // esc() est interne a la page : on le re-verifie via le toast, seul sink
  // ou une chaine arbitraire arrive telle quelle.
  W.__act('toast:' + '&<>"\'');
  const sortie = W.__layer();
  ['&amp;', '&lt;', '&gt;', '&quot;', '&#39;'].forEach((e) => {
    assert.ok(sortie.includes(e), 'doit contenir ' + e);
  });
});

test('un toast reste lisible pour du texte normal', () => {
  W.__act('toast:Demande envoyee au frigoriste.');
  assert.ok(W.__layer().includes('Demande envoyee au frigoriste.'));
});

test('mode connecte : les noms venus du serveur sont echappes', () => {
  const etat = {
    devices: [{ id: 'PH-1', name: CHARGE, site: CHARGE, profile_nom: CHARGE, status: 'agir',
      last: { ts: 1765000000, t1: 9.4, mains: false, door: true }, params: { range_min_c: 2, range_max_c: 8 } }],
    alerts: [{ id: 7, device: 'PH-1', title: CHARGE, status: 'ouverte', raised_ts: 1765000000, ack_by: CHARGE }],
    outbox: [{ alert_id: 7, person: CHARGE, role: CHARGE, text: CHARGE, lang: CHARGE, ts: 1765000000 }]
  };
  W.__atlasTest.srv({ ok: true, user: { nom: CHARGE, role: 'gerant', role_nom: CHARGE }, sites: W.__atlasTest.resume(etat) });
  W.__act('go:live');
  const sortie = W.__app();
  assert.ok(!sortie.includes('<img'), 'aucune balise injectee');
  assert.ok(sortie.includes('&lt;img'), 'le texte reste visible, echappe');
  assert.ok(sortie.includes('data-a="srvack:7"'), 'le gerant voit le bouton 1');
});

test('mode connecte : la laiterie ne voit pas le bouton d acquittement', () => {
  W.__atlasTest.srv({ user: { nom: 'Laiterie', role: 'laiterie', role_nom: 'laiterie' } });
  assert.ok(!W.__app().includes('srvack:'));
});

test('chaque ecran a chiffres inventes porte le bandeau valeurs simulees', () => {
  W.__atlasTest.srv({ user: null });
  const st = JSON.parse(W.__atlasTest.snap()); st.g = 'home'; W.__atlasTest.load(JSON.stringify(st));
  ['sol', 'ia', 'chat', 'net', 'pose', 'parc', 'mod:energie', 'mod:maintenance'].forEach((g) => {
    W.__act('go:' + g);
    assert.ok(W.__app().includes('Valeurs simulées'), g + ' doit porter le bandeau');
  });
});
