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
  // Le module est charge depuis une data: URL, ou les chemins relatifs ne
  // se resolvent pas. On reecrit chaque import './...' en URL absolue, ce
  // qui marche quel que soit le nombre de modules importes par la page.
  js = js.replace(
    /from\s+'(\.\/[^']+)'/g,
    (_, rel) => 'from ' + JSON.stringify(pathToFileURL(path.join(RACINE, rel)).href)
  );
  // Points d'observation, ajoutes seulement pour le test.
  js = js.replace('window.__raqibeTest = {',
    'window.__act = act; window.__app = () => $app.innerHTML; window.__layer = () => $layer.innerHTML; window.__raqibeTest = {');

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
