/**
 * Tests des regles par metier : porte ouverte et temps hors plage cumule.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SEUILS, seuilsDe, porteOuverteMin, horsPlageMin, evaluer } from '../src/regles.js';

const serie = (pas, valeurs) => valeurs.map((v, i) => Object.assign({ t: i * pas }, v));

test('porte fermee : 0 minute', () => {
  assert.equal(porteOuverteMin(serie(1, [{ door: false }, { door: false }]), 5), 0);
});

test('porte ouverte depuis le releve de la minute 3', () => {
  const r = serie(1, [{ door: false }, { door: false }, { door: false }, { door: true }, { door: true }]);
  assert.equal(porteOuverteMin(r, 9), 6);
});

test('une fermeture remet le compteur de porte a zero', () => {
  const r = serie(1, [{ door: true }, { door: true }, { door: false }, { door: true }]);
  assert.equal(porteOuverteMin(r, 4), 1);
});

test('hors plage : chaque releve compte jusqu au suivant', () => {
  // 3 releves toutes les 10 min : 5 °C (dans 2-8), 9 °C (hors), 10 °C (hors) ; now = 30
  const r = serie(10, [{ temp: 5 }, { temp: 9 }, { temp: 10 }]);
  assert.equal(horsPlageMin(r, 2, 8, 30), 20);
});

test('hors plage : seules les 24 dernieres heures comptent', () => {
  const r = [{ t: 0, temp: 12 }, { t: 60, temp: 5 }, { t: 1500, temp: 5 }];
  // a now = 1500, la fenetre commence a 60 : l'heure hors plage du debut est sortie
  assert.equal(horsPlageMin(r, 2, 8, 1500), 0);
  assert.equal(horsPlageMin(r, 2, 8, 1460), 40); // fenetre 20 -> 1460 : 40 min du releve a 12 °C
});

test('hors plage : un releve sans temperature (sonde absente) ne compte pas', () => {
  const r = serie(10, [{ temp: null }, { temp: 9 }]);
  assert.equal(horsPlageMin(r, 2, 8, 20), 10);
});

test('pharmacie : porte ouverte 2 min declenche l alerte, 1 min non', () => {
  const r = serie(1, [{ temp: 5, door: false }, { temp: 5, door: true }, { temp: 5, door: true }]);
  assert.deepEqual(evaluer('pharma', r, 2).map((x) => x.cle), []);
  assert.deepEqual(evaluer('pharma', r, 3), [{ cle: 'door', valeur: 2 }]);
});

test('pharmacie : 30 min hors de 2-8 °C sur 24 h declenche l alerte', () => {
  const r = serie(10, [{ temp: 5 }, { temp: 9 }, { temp: 9 }, { temp: 7 }]);
  const res = evaluer('pharma', r, 30);
  assert.deepEqual(res.find((x) => x.cle === 'oor'), undefined); // 20 min seulement
  const r2 = serie(10, [{ temp: 5 }, { temp: 9 }, { temp: 9 }, { temp: 9 }, { temp: 6 }]);
  assert.deepEqual(evaluer('pharma', r2, 40).find((x) => x.cle === 'oor'), { cle: 'oor', valeur: 30 });
});

test('lait : pas de regle porte ni hors plage cumulee (le serveur suit la courbe de collecte)', () => {
  const r = serie(10, [{ temp: 9, door: true }, { temp: 9, door: true }, { temp: 9, door: true }, { temp: 9, door: true }]);
  assert.deepEqual(evaluer('lait', r, 40).map((x) => x.cle), ['temp']);
});

test('les seuils reprennent ceux des profils du serveur', () => {
  assert.deepEqual([SEUILS.pharma.lo, SEUILS.pharma.hi, SEUILS.pharma.horsPlageMax, SEUILS.pharma.porteMax], [2, 8, 30, 2]);
  assert.equal(seuilsDe('inconnu'), SEUILS.lait);
});
