/**
 * Raqibe · machine d'escalade des alertes.
 *
 * Coeur metier du produit : qui est prevenu, dans quel ordre, et quand on
 * passe a la personne suivante. Fonctions pures, sans DOM ni etat global,
 * pour pouvoir etre testees seules (voir tests/escalade.test.js).
 *
 * Regle generale : sans reponse en RELANCE_MIN minutes, Raqibe appelle la
 * personne suivante de la chaine. Quelqu'un qui a pris l'alerte ("tape 1")
 * est relance au bout de RELANCE_MIN minutes si le probleme dure toujours.
 *
 * Toutes les fonctions renvoient un NOUVEL etat : rien n'est mute sur place.
 */

/** Ordre d'appel, du plus proche du tank au plus lointain. */
export const CHAIN = ['gerant', 'gardien', 'frigoriste', 'laiterie'];

/** Delai sans reponse avant de passer au suivant, et pas de la simulation. */
export const RELANCE_MIN = 10;

/** Delai apres lequel on relance la personne qui s'en occupe deja. */
export const SUIVI_MIN = 30;

/** Dernier echelon de la chaine. */
const DERNIER = CHAIN.length - 1;

/** Etat neuf : aucun incident en cours. */
export const fresh = () => ({
  inc: null,     // cle de l'incident en cours, ou null
  t: 0,          // minutes ecoulees depuis le debut de l'incident
  lvl: 0,        // echelon le plus loin atteint dans la chaine
  owner: null,   // qui a pris l'alerte en charge ("tape 1")
  ackT: 0,       // minute a laquelle owner a pris l'alerte
  fixed: false,  // temperature revenue dans la plage
  closed: false, // incident ferme et signe
  cause: null,   // index de la cause choisie a la fermeture
  saved: 0,      // litres sauves
  lost: 0,       // litres jetes
  ev: []         // journal des evenements, dans l'ordre
});

/** Un incident est ouvert tant qu'il n'est pas ferme. */
export const isOpen = (S) => !!S.inc && !S.closed;

/** Ajoute un evenement et renvoie un NOUVEAU journal. */
export const add = (ev, to, kind, at, extra) =>
  ev.concat([Object.assign({ to, kind, at }, extra || {})]);

/**
 * Cette personne doit-elle repondre maintenant ?
 *
 * Vrai si Raqibe l'a appelee (alerte ou relance) et qu'elle n'a pas encore
 * repondu a ce dernier appel. Une relance ne concerne que la personne qui
 * s'en occupe ; une alerte ne vaut que si personne n'a pris l'incident, ou
 * si elle a ete envoyee parce que ca n'avance pas ("stillbad").
 */
export const pendingFor = (S, who) => {
  if (!isOpen(S) || S.fixed) return false;
  let last = -1, reply = -1;
  S.ev.forEach((e, i) => {
    if (e.to === who && (e.kind === 'alert' || e.kind === 'relance')) last = i;
    if (e.kind === 'reply' && e.by === who) reply = i;
  });
  if (last < 0 || reply > last) return false;
  return S.ev[last].kind === 'relance'
    ? S.owner === who
    : (S.owner === null || S.ev[last].pre === 'stillbad');
};

/** Demarre un incident : le serveur detecte, puis le gerant est appele. */
export const startInc = (S, key, start) => {
  const at = start || 0;
  let ev = [{ to: 'serveur', kind: 'detect', at }];
  ev = add(ev, 'gerant', 'alert', at);
  // Boitier muet : la laiterie est prevenue tout de suite, le site est aveugle.
  if (key === 'mute') ev = add(ev, 'laiterie', 'alert', at);
  return Object.assign({}, fresh(), { inc: key, ev });
};

/**
 * Quelqu'un repond a l'appel : 1 = j'y vais, 2 = je ne peux pas.
 * Un 2 fait descendre d'un echelon dans la chaine.
 */
export const press = (S, who, key, at) => {
  if (!pendingFor(S, who)) return S;
  const ev = S.ev.concat([{ to: 'serveur', kind: 'reply', by: who, key, at }]);
  if (key === 1) return Object.assign({}, S, { ev, owner: who, ackT: S.t });

  const base = S.owner === who
    ? Math.max(S.lvl, CHAIN.indexOf(who))
    : CHAIN.indexOf(who);
  const nx = Math.min(DERNIER, base + 1);
  return Object.assign({}, S, {
    ev: add(ev, CHAIN[nx], 'alert', at, { pre: 'declined', by: who }),
    owner: S.owner === who ? null : S.owner,
    lvl: Math.max(S.lvl, nx)
  });
};

/**
 * Avance la simulation de RELANCE_MIN minutes.
 *
 * Personne n'a pris l'alerte -> on appelle l'echelon suivant, et si on est
 * au bout de la chaine on rappelle le gerant. Quelqu'un s'en occupe depuis
 * plus de SUIVI_MIN minutes -> on le relance et on previent le suivant.
 */
export const plus10 = (S) => {
  const t = S.t + RELANCE_MIN;
  if (!isOpen(S) || S.fixed) return Object.assign({}, S, { t });

  const at = t;
  let ev = S.ev;
  const upd = { t };

  if (S.owner === null) {
    if (S.lvl < DERNIER) {
      const nx = S.lvl + 1;
      ev = add(ev, CHAIN[nx], 'alert', at, { pre: 'noanswer', by: CHAIN[S.lvl] });
      upd.lvl = nx;
    } else {
      ev = add(ev, 'gerant', 'alert', at, { pre: 'nobody', by: 'gerant' });
    }
  } else if (t - S.ackT >= SUIVI_MIN) {
    ev = add(ev, S.owner, 'relance', at);
    const nx = Math.min(DERNIER, Math.max(S.lvl, CHAIN.indexOf(S.owner)) + 1);
    if (CHAIN[nx] !== S.owner) {
      ev = add(ev, CHAIN[nx], 'alert', at, { pre: 'stillbad', by: S.owner });
      upd.lvl = nx;
    }
    upd.ackT = t;
  }
  return Object.assign({}, S, upd, { ev });
};

/** La temperature est revenue dans la plage : reste a fermer l'incident. */
export const fixTemp = (S, at) => {
  if (!isOpen(S) || S.fixed) return S;
  return Object.assign({}, S, {
    fixed: true,
    ev: add(S.ev, S.owner || 'gerant', 'fixed', at === undefined ? S.t : at)
  });
};

/** Ferme et signe l'incident. Refuse tant que la cause n'est pas choisie. */
export const closeInc = (S, at) => {
  if (S.cause === null || S.cause === undefined) return S;
  return Object.assign({}, S, {
    closed: true,
    ev: S.ev.concat([{ to: 'serveur', kind: 'closed', at: at === undefined ? S.t : at }])
  });
};

/** Etat d'une personne dans la chaine, pour l'affichage. */
export const statusOf = (S, who) => {
  if (S.owner === who) return 'own';
  const r = [...S.ev].reverse().find((e) => e.kind === 'reply' && e.by === who);
  if (r && r.key === 2) return 'declined';
  if (pendingFor(S, who)) return 'calling';
  return S.ev.some((e) => e.to === who && e.kind === 'alert') ? 'told' : 'waiting';
};
