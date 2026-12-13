// Raqibe · les 6 clients de démonstration, un par métier.
//
// Aucune donnée réelle : les entreprises sont fictives, les numéros suivent
// le format factice +212 6 00 00 00 xx, aucun ICE n'appartient à une société
// existante. Les villes sont réelles parce qu'elles situent le pilote, mais
// aucune adresse précise n'est donnée.

/**
 * Numéro factice imposé par le cahier des charges.
 * @param {number} n - 0 à 99
 * @returns {string}
 */
export const telFactice = (n) => `+212 6 00 00 00 ${String(n).padStart(2, '0')}`;

/**
 * Description des 6 clients. Le générateur en déduit les entités complètes.
 * `usure` et `usureDepuisJour` désignent l'équipement qui se dégrade.
 */
export const CLIENTS_DEMO = Object.freeze([
  {
    id: 'cli-lait-demo',
    nom: 'Coopérative laitière Tadla',
    metier: 'lait',
    ville: 'Souk Sebt',
    ice: '001234567000012',
    offre: 'reseau',
    site: { nom: 'Centre de collecte n° 2', ville: 'Souk Sebt' },
    // Le centre dont le compresseur se fatigue : c'est lui que l'onglet IA
    // doit pointer, avec une santé entre 55 et 70 (critère 7).
    //
    // 1,4 et non 1,3 : à 1,3 le score tombait pile sur 70, le bord exact du
    // critère, sans aucune marge. Plutôt que d'ajuster la notation pour
    // qu'elle tombe juste — ce qui reviendrait à truquer le calcul — on
    // dégrade franchement la machine, ce que le brief demande d'ailleurs
    // (« un centre qui se dégrade »). Le score obtenu est alors 57.
    usure: 1.4,
    usureDepuisJour: 14,
    equipe: [
      { prenom: 'Ahmed', role: 'gerant', tel: telFactice(11), langue: 'lat', fonction: 'Gérant du centre' },
      { prenom: 'Karim', role: 'gardien', tel: telFactice(12), langue: 'ar', fonction: 'Gardien de nuit' },
      { prenom: 'Hamid', role: 'frigoriste', tel: telFactice(13), langue: 'ar', fonction: 'Frigoriste' },
      { prenom: 'Laila', role: 'laiterie', tel: telFactice(14), langue: 'fr', fonction: 'Qualité laiterie' }
    ],
    // Les autres centres du réseau, vus depuis l'espace laiterie.
    autresSites: [
      { nom: 'Centre Ouled Ayad', ville: 'Ouled Ayad' },
      { nom: 'Centre Fkih Ben Salah', ville: 'Fkih Ben Salah' },
      { nom: 'Centre Beni Amir', ville: 'Beni Amir' },
      { nom: 'Centre Kasba Tadla', ville: 'Kasba Tadla' }
    ]
  },
  {
    id: 'cli-resto-demo',
    nom: 'Restaurant Dar Zitoun',
    metier: 'resto',
    ville: 'Casablanca',
    ice: '001234567000029',
    offre: 'preuve',
    site: { nom: 'Cuisine centrale', ville: 'Casablanca' },
    equipe: [
      { prenom: 'Youness', role: 'gerant', tel: telFactice(21), langue: 'fr', fonction: 'Propriétaire' },
      { prenom: 'Saïd', role: 'gardien', tel: telFactice(22), langue: 'ar', fonction: 'Chef de nuit' },
      { prenom: 'Hamid', role: 'frigoriste', tel: telFactice(23), langue: 'ar', fonction: 'Frigoriste' }
    ]
  },
  {
    id: 'cli-pharma-demo',
    nom: 'Pharmacie Al Amal',
    metier: 'pharma',
    ville: 'Rabat',
    ice: '001234567000036',
    offre: 'preuve',
    site: { nom: 'Officine', ville: 'Rabat' },
    equipe: [
      { prenom: 'Nadia', role: 'gerant', tel: telFactice(31), langue: 'fr', fonction: 'Pharmacienne titulaire' },
      { prenom: 'Omar', role: 'gardien', tel: telFactice(32), langue: 'fr', fonction: 'Pharmacien adjoint' },
      { prenom: 'Hamid', role: 'frigoriste', tel: telFactice(33), langue: 'ar', fonction: 'Frigoriste' }
    ]
  },
  {
    id: 'cli-commerce-demo',
    nom: 'Supérette Nour',
    metier: 'commerce',
    ville: 'Marrakech',
    ice: '001234567000043',
    offre: 'prediction',
    site: { nom: 'Magasin', ville: 'Marrakech' },
    // La vitrine n° 2 consomme plus que la n° 1 : rideau de nuit oublié.
    rideauOublie: true,
    equipe: [
      { prenom: 'Rachid', role: 'gerant', tel: telFactice(41), langue: 'lat', fonction: 'Responsable magasin' },
      { prenom: 'Fatima', role: 'gardien', tel: telFactice(42), langue: 'ar', fonction: 'Responsable de nuit' },
      { prenom: 'Hamid', role: 'frigoriste', tel: telFactice(43), langue: 'ar', fonction: 'Frigoriste' }
    ]
  },
  {
    id: 'cli-entrepot-demo',
    nom: 'Primeurs Souss Export',
    metier: 'entrepot',
    ville: 'Agadir',
    ice: '001234567000050',
    offre: 'preuve',
    site: { nom: 'Entrepôt de conditionnement', ville: 'Agadir' },
    equipe: [
      { prenom: 'Khalid', role: 'gerant', tel: telFactice(51), langue: 'fr', fonction: 'Responsable qualité' },
      { prenom: 'Mustapha', role: 'gardien', tel: telFactice(52), langue: 'ar', fonction: 'Gardien' },
      { prenom: 'Hamid', role: 'frigoriste', tel: telFactice(53), langue: 'ar', fonction: 'Frigoriste' }
    ]
  },
  {
    id: 'cli-camion-demo',
    nom: 'Transfrigo Tensift Sud',
    metier: 'camion',
    ville: 'Casablanca',
    ice: '001234567000067',
    offre: 'prediction',
    site: { nom: 'Dépôt de Casablanca', ville: 'Casablanca' },
    equipe: [
      { prenom: 'Abdellah', role: 'gerant', tel: telFactice(61), langue: 'lat', fonction: 'Exploitant' },
      { prenom: 'Brahim', role: 'gardien', tel: telFactice(62), langue: 'ar', fonction: 'Chauffeur' },
      { prenom: 'Hamid', role: 'frigoriste', tel: telFactice(63), langue: 'ar', fonction: 'Frigoriste' }
    ],
    tournee: [
      { nom: 'Dépôt', ville: 'Casablanca' },
      { nom: 'Client 1', ville: 'Settat' },
      { nom: 'Client 2', ville: 'Khouribga' },
      { nom: 'Client 3', ville: 'Béni Mellal' }
    ]
  }
]);

/**
 * Cohortes d'équipements semblables. L'excès d'énergie se mesure par rapport
 * à la médiane d'une cohorte, pas à un chiffre inventé.
 *
 * Le TYPE seul ne suffit pas à rendre deux équipements comparables : une
 * chambre froide de restaurant (6 000 L, 750 W) et une chambre d'entrepôt
 * (24 000 L, 2 200 W) sont toutes deux des « chambres », mais les mettre dans
 * la même cohorte donnait un excès de +178 % à l'entrepôt, qui ne consomme
 * pourtant rien d'anormal. La cohorte porte donc aussi une tranche de
 * capacité.
 */
const TRANCHES = Object.freeze([
  { max: 1000, nom: 'petit' },
  { max: 10000, nom: 'moyen' },
  { max: Infinity, nom: 'grand' }
]);

const LIBELLE_TYPE = Object.freeze({
  tank: 'tanks', chambre: 'chambres-froides', frigo: 'frigos-medicaments',
  congelateur: 'congelateurs', vitrine: 'vitrines-refrigerees',
  caisse: 'caisses-frigorifiques'
});

/**
 * Nom de la cohorte d'un équipement : son type et sa tranche de capacité.
 * @param {string} type
 * @param {number} volumeL
 * @returns {string}
 */
export const cohorteDe = (type, volumeL) => {
  const tranche = TRANCHES.find((t) => (volumeL ?? 0) <= t.max).nom;
  return `${LIBELLE_TYPE[type] ?? type}-${tranche}`;
};

/**
 * Taille des cohortes de comparaison. Ce sont des équipements simulés du même
 * type chez d'autres clients du pilote : ils donnent la médiane de référence.
 */
export const TAILLE_COHORTE = 12;

/** Premier numéro de boîtier attribué. */
export const PREMIER_BOITIER = 141;
