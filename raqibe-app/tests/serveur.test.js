/**
 * Tests du mode connecte : traduction de /api/state, droits, heure.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { heureMaroc, peutAcquitter, resume, codeValide } from '../src/serveur.js';

const ETAT = {
  devices: [{
    id: 'PH-1', name: 'Pharmacie Atlas', site: 'Beni Mellal', profile: 'pharmacie', profile_nom: 'Pharmacie', status: 'agir',
    last: { ts: 1765000000, t1: 9.4, mains: true, door: true },
    params: { range_min_c: 2, range_max_c: 8 }
  }, { id: 'CF-1', name: 'Centre 1', site: '', profile: 'lait', status: 'frais', last: null, params: {} }],
  alerts: [
    { id: 7, device: 'PH-1', code: 'PORTE_OUVERTE', title: 'Porte ouverte', status: 'ouverte', raised_ts: 1765000000 },
    { id: 3, device: 'PH-1', code: 'COUPURE', title: 'Coupure', status: 'résolue', raised_ts: 1764000000, resolved_ts: 1764000500 }
  ],
  outbox: [
    { alert_id: 7, person: 'Dr Salma', role: 'pharmacien', text: 'La porte est ouverte.', lang: 'fr', replied: 0, ts: 1765000000 },
    { alert_id: 3, person: 'X', role: 'adjoint', text: 'ancien', lang: 'fr', replied: 1, ts: 1764000000 }
  ]
};

test('heure du Maroc : UTC+1 fixe', () => {
  assert.equal(heureMaroc(0), '01/01 01:00');
  assert.equal(heureMaroc(null), '—');
});

test('seuls le gerant et l admin peuvent acquitter', () => {
  assert.equal(peutAcquitter({ role: 'gerant' }), true);
  assert.equal(peutAcquitter({ role: 'admin' }), true);
  assert.equal(peutAcquitter({ role: 'laiterie' }), false);
  assert.equal(peutAcquitter({ role: 'installateur' }), false);
  assert.equal(peutAcquitter(null), false);
});

test('resume : temperature, plage, porte et alertes du site', () => {
  const [ph, cf] = resume(ETAT);
  assert.equal(ph.temp, 9.4);
  assert.deepEqual([ph.lo, ph.hi, ph.horsPlage, ph.porte], [2, 8, true, true]);
  assert.equal(ph.statutTexte, 'Agir maintenant');
  assert.deepEqual(ph.alertes.map((a) => a.id), [7]); // la coupure resolue il y a plus de 24 h est ecartee
  assert.equal(ph.alertes[0].messages[0].a, 'Dr Salma');
  assert.equal(cf.temp, null);
  assert.equal(cf.statutTexte, 'Dans la norme');
  assert.deepEqual(cf.alertes, []);
});

test('resume tolere une reponse vide ou malformee', () => {
  assert.deepEqual(resume(null), []);
  assert.deepEqual(resume({ devices: 'x' }), []);
});

test('le code de connexion doit faire exactement 6 chiffres', () => {
  assert.equal(codeValide('481072'), true);
  assert.equal(codeValide(' 481072 '), true);
  assert.equal(codeValide('48107'), false);
  assert.equal(codeValide('48107a'), false);
});
