/**
 * Raqibe · mode connecte au serveur Raqibe (MVP/server.py).
 *
 * Fonctions pures : elles traduisent la reponse de /api/state en ce que
 * l'application affiche. Aucun appel reseau ici (voir index.html), donc
 * testable sous Node. Toute chaine venue du serveur reste du TEXTE :
 * l'affichage passe obligatoirement par esc().
 */

/** Heure du Maroc (UTC+1 fixe, comme le serveur et verify.py) : "jj/mm hh:mm". */
export const heureMaroc = (ts) => {
  if (typeof ts !== 'number' || !isFinite(ts)) return '—';
  const iso = new Date((ts + 3600) * 1000).toISOString();
  return iso.slice(8, 10) + '/' + iso.slice(5, 7) + ' ' + iso.slice(11, 16);
};

/** Seuls ces roles peuvent acquitter une alerte (meme regle que CAN["ack"] cote serveur). */
export const peutAcquitter = (user) => !!user && (user.role === 'gerant' || user.role === 'admin');

const STATUT = { agir: 'Agir maintenant', surveiller: 'À surveiller', frais: 'Dans la norme', inconnu: 'Pas encore de relevé' };
const ETAT_ALERTE = { 'ouverte': 'En attente de réponse', 'acquittée': 'Prise en charge', 'résolue': 'Résolue' };

/**
 * Resume de /api/state, site par site.
 * Les alertes resolues de plus de 24 h ne sont pas reprises (le journal complet reste sur le serveur).
 */
export const resume = (state) => {
  const devs = (state && Array.isArray(state.devices)) ? state.devices : [];
  const alerts = (state && Array.isArray(state.alerts)) ? state.alerts : [];
  const outbox = (state && Array.isArray(state.outbox)) ? state.outbox : [];
  return devs.map((d) => {
    const p = d.params || {}, last = d.last || null;
    const lo = typeof p.range_min_c === 'number' ? p.range_min_c : null;
    const hi = typeof p.range_max_c === 'number' ? p.range_max_c : null;
    const temp = last && typeof last.t1 === 'number' ? last.t1 : null;
    const ref = last ? last.ts : null;
    const mine = alerts.filter((a) => a.device === d.id && (a.status !== 'résolue' || (ref !== null && ref - (a.resolved_ts || 0) < 86400)));
    return {
      id: d.id, nom: d.name || d.id, lieu: d.site || '', profil: d.profile_nom || d.profile || '',
      statut: d.status || 'inconnu', statutTexte: STATUT[d.status] || STATUT.inconnu,
      temp, lo, hi, horsPlage: temp !== null && lo !== null && hi !== null && (temp < lo || temp > hi),
      secteur: last ? last.mains : null, porte: last ? last.door : null,
      vu: last ? heureMaroc(last.ts) : '—',
      alertes: mine.slice(0, 5).map((a) => ({
        id: a.id, titre: a.title || a.code, statut: a.status, etat: ETAT_ALERTE[a.status] || a.status,
        depuis: heureMaroc(a.raised_ts), par: a.ack_by || '',
        messages: outbox.filter((m) => m.alert_id === a.id).slice(0, 6).map((m) => ({
          a: m.person, role: m.role, texte: m.text || m.fr, langue: m.lang, repondu: !!m.replied, heure: heureMaroc(m.ts)
        }))
      }))
    };
  });
};

/** Code a 6 chiffres saisi par l'utilisateur : on n'envoie rien d'autre au serveur. */
export const codeValide = (c) => /^\d{6}$/.test(String(c || '').trim());
