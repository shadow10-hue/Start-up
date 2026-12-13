// Raqibe · briques de rendu sans etat.
//
// Rien ici ne connait l'ecran courant : echappement HTML, stockage local et
// jeu d'icones. Tout le reste du code en depend, donc ce fichier n'importe
// personne.

/** Prefixe courant des cles locales. */
const PREFIXE = 'raqibe-';

/**
 * Anciens prefixes, du plus recent au plus ancien.
 *
 * La marque a change deux fois (Atlas, puis Raqib, puis Raqibe). Chaque
 * changement aurait fait perdre son compte et sa langue aux personnes ayant
 * deja installe le prototype. La liste grandit a chaque renommage : il ne
 * faut jamais en retirer une entree, seulement en ajouter une devant.
 */
const PREFIXES_HERITES = Object.freeze(['raqib-', 'atlas-']);

/**
 * Stockage local de l'app.
 *
 * `get` cherche sous le prefixe courant, puis sous chaque ancien prefixe
 * dans l'ordre ; la premiere valeur trouvee est recopiee sous le nom
 * courant, et l'ancienne cle est effacee.
 */
export const store = {
  get(k, d) {
    try {
      let v = localStorage.getItem(PREFIXE + k);
      if (v === null) {
        for (const vieux of PREFIXES_HERITES) {
          const herite = localStorage.getItem(vieux + k);
          if (herite === null) continue;
          localStorage.setItem(PREFIXE + k, herite);
          localStorage.removeItem(vieux + k);
          v = herite;
          break;
        }
        if (v === null) return d;
      }
      return JSON.parse(v);
    } catch (e) {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(PREFIXE + k, JSON.stringify(v));
    } catch (e) {}
  }
};
/* Echappe toute valeur inseree dans du HTML. Defini tot : tout ce qui
   suit en depend, y compris les toasts. */
export const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]));
export const P = {
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>', door: '<rect x="5" y="3" width="14" height="18" rx="1.5"/><circle cx="15" cy="12" r="1"/>',
  wrench: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/>', drop: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>',
  thermo: '<path d="M14 14.8V5a2 2 0 0 0-4 0v9.8a4 4 0 1 0 4 0z"/>', x: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>',
  home: '<path d="M3 11l9-7 9 7M5 10v10h14V10"/>', bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0"/>',
  doc: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h4"/>', sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  play: '<path d="M8 5l11 7-11 7z"/>', stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>', check: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>', lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  box: '<path d="M3 8l9-5 9 5v8l-9 5-9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>', truck: '<path d="M2 6h12v10H2zM14 10h4l3 3v3h-7"/><circle cx="6" cy="18" r="2"/><circle cx="17" cy="18" r="2"/>', tick: '<path d="m5 12 5 5 9-10"/>', phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
  chev: '<path d="m9 6 6 6-6 6"/>', warn: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17.5v.01"/>', bolt2: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>', signal: '<path d="M4 20v-3M9 20v-7M14 20v-11M19 20V5"/>', cal: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/>', globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>', users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 20a6.5 6.5 0 0 0-3-5.5"/>', out: '<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h11"/>', trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  flask: '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3"/>', back: '<path d="M15 18l-6-6 6-6"/>'
};
export const ic = (k, c) => '<svg class="ic ' + (c || '') + '" viewBox="0 0 24 24" aria-hidden="true">' + P[k] + '</svg>';
const LANGS = { ar: 'Darija · العربية', lat: 'Darija · latin', fr: 'Français', en: 'English' };
const SHORT = { ar: 'دارجة', lat: 'Darija', fr: 'FR', en: 'EN' };
