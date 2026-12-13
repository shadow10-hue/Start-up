/**
 * Tests de la machine d'escalade Raqibe.
 * Lancer : node --test   (Node 18+, aucune dependance)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAIN, RELANCE_MIN, SUIVI_MIN,
  fresh, isOpen, pendingFor, startInc, press, plus10, fixTemp, closeInc, statusOf
} from '../src/escalade.js';

/** Avance de n pas de RELANCE_MIN minutes. */
const avance = (S, n) => Array.from({ length: n }).reduce((acc) => plus10(acc), S);
/** Destinataires des alertes envoyees, dans l'ordre. */
const alertes = (S) => S.ev.filter((e) => e.kind === 'alert').map((e) => e.to);

test('etat neuf : aucun incident, personne n\'est appele', () => {
  const S = fresh();
  assert.equal(isOpen(S), false);
  CHAIN.forEach((p) => assert.equal(pendingFor(S, p), false));
});

test('un incident demarre appelle le gerant en premier', () => {
  const S = startInc(fresh(), 'temp');
  assert.equal(isOpen(S), true);
  assert.equal(S.inc, 'temp');
  assert.deepEqual(alertes(S), ['gerant']);
  assert.equal(pendingFor(S, 'gerant'), true);
  assert.equal(pendingFor(S, 'gardien'), false);
});

test('boitier muet : la laiterie est prevenue des le depart', () => {
  const S = startInc(fresh(), 'mute');
  assert.deepEqual(alertes(S), ['gerant', 'laiterie']);
});

test('taper 1 prend l\'incident en charge et arrete les appels', () => {
  const S = press(startInc(fresh(), 'temp'), 'gerant', 1, 0);
  assert.equal(S.owner, 'gerant');
  assert.equal(pendingFor(S, 'gerant'), false);
});

test('taper 2 passe la main a la personne suivante', () => {
  const S = press(startInc(fresh(), 'temp'), 'gerant', 2, 0);
  assert.equal(S.owner, null);
  assert.deepEqual(alertes(S), ['gerant', 'gardien']);
  assert.equal(pendingFor(S, 'gardien'), true);
  assert.equal(S.ev.at(-1).pre, 'declined');
});

test('sans reponse, Raqibe descend la chaine echelon par echelon', () => {
  let S = startInc(fresh(), 'temp');
  assert.deepEqual(alertes(S), ['gerant']);
  S = plus10(S);
  assert.deepEqual(alertes(S), ['gerant', 'gardien']);
  S = plus10(S);
  assert.deepEqual(alertes(S), ['gerant', 'gardien', 'frigoriste']);
  S = plus10(S);
  assert.deepEqual(alertes(S), ['gerant', 'gardien', 'frigoriste', 'laiterie']);
  assert.equal(S.lvl, CHAIN.length - 1);
});

test('au bout de la chaine, Raqibe rappelle le gerant sans deborder', () => {
  const S = avance(startInc(fresh(), 'temp'), 5);
  assert.equal(S.lvl, CHAIN.length - 1, 'lvl ne depasse pas le dernier echelon');
  assert.equal(S.ev.at(-1).to, 'gerant');
  assert.equal(S.ev.at(-1).pre, 'nobody');
  assert.equal(pendingFor(S, 'gerant'), true, 'le gerant est rappele');
});

test('celui qui s\'en occupe est relance apres SUIVI_MIN minutes', () => {
  let S = press(startInc(fresh(), 'temp'), 'gerant', 1, 0);
  S = avance(S, SUIVI_MIN / RELANCE_MIN);
  const relance = S.ev.filter((e) => e.kind === 'relance');
  assert.equal(relance.length, 1);
  assert.equal(relance[0].to, 'gerant');
  assert.equal(pendingFor(S, 'gerant'), true);
  assert.ok(alertes(S).includes('gardien'), 'le suivant est prevenu en parallele');
  assert.equal(S.ev.at(-1).pre, 'stillbad');
});

test('avant SUIVI_MIN, pas de relance de celui qui s\'en occupe', () => {
  const S = plus10(press(startInc(fresh(), 'temp'), 'gerant', 1, 0));
  assert.equal(S.ev.filter((e) => e.kind === 'relance').length, 0);
});

test('taper 2 apres avoir pris l\'incident libere la place', () => {
  let S = press(startInc(fresh(), 'temp'), 'gerant', 1, 0);
  S = avance(S, SUIVI_MIN / RELANCE_MIN);
  S = press(S, 'gerant', 2, S.t);
  assert.equal(S.owner, null);
});

test('une personne non appelee ne peut pas repondre', () => {
  const S0 = startInc(fresh(), 'temp');
  const S1 = press(S0, 'frigoriste', 1, 0);
  assert.equal(S1, S0, 'l\'etat est renvoye tel quel');
  assert.equal(S1.owner, null);
});

test('temperature revenue : plus personne n\'est appele', () => {
  const S = fixTemp(startInc(fresh(), 'temp'), 0);
  assert.equal(S.fixed, true);
  CHAIN.forEach((p) => assert.equal(pendingFor(S, p), false));
});

test('une fois reglee, la temperature ne se re-regle pas', () => {
  const S1 = fixTemp(startInc(fresh(), 'temp'), 0);
  assert.equal(fixTemp(S1, 10), S1);
});

test('fermer sans cause est refuse', () => {
  const S = fixTemp(startInc(fresh(), 'temp'), 0);
  assert.equal(closeInc(S).closed, false);
});

test('fermer avec une cause signe et clot l\'incident', () => {
  const S = closeInc(Object.assign({}, fixTemp(startInc(fresh(), 'temp'), 0), { cause: 2 }), 30);
  assert.equal(S.closed, true);
  assert.equal(isOpen(S), false);
  assert.equal(S.ev.at(-1).kind, 'closed');
});

test('un incident ferme n\'escalade plus', () => {
  const S = closeInc(Object.assign({}, startInc(fresh(), 'temp'), { cause: 0 }), 0);
  assert.deepEqual(alertes(plus10(S)), alertes(S));
});

test('statusOf decrit chaque personne de la chaine', () => {
  let S = startInc(fresh(), 'temp');
  assert.equal(statusOf(S, 'gerant'), 'calling');
  assert.equal(statusOf(S, 'gardien'), 'waiting');

  S = press(S, 'gerant', 2, 0);
  assert.equal(statusOf(S, 'gerant'), 'declined');
  assert.equal(statusOf(S, 'gardien'), 'calling');

  S = press(S, 'gardien', 1, 0);
  assert.equal(statusOf(S, 'gardien'), 'own');
});

test('les fonctions ne mutent jamais l\'etat recu', () => {
  const S = startInc(fresh(), 'temp');
  const copie = JSON.stringify(S);
  plus10(S); press(S, 'gerant', 1, 0); fixTemp(S, 0); closeInc(S, 0);
  assert.equal(JSON.stringify(S), copie);
});

test('le journal ne contient que des evenements horodates et connus', () => {
  const S = avance(press(startInc(fresh(), 'temp'), 'gerant', 1, 0), 4);
  const kinds = new Set(['detect', 'alert', 'relance', 'reply', 'fixed', 'closed']);
  S.ev.forEach((e) => {
    assert.ok(kinds.has(e.kind), 'type connu : ' + e.kind);
    assert.equal(typeof e.at, 'number');
    assert.ok(e.at >= 0);
  });
});
