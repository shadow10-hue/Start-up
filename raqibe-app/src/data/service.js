// Raqibe · le service de données de l'application.
//
// C'est le seul endroit où l'on décide quel adaptateur tourne. Tout le reste
// de l'app importe `ds` depuis ici et ne sait pas d'où viennent les données.
//
// Les deux adaptateurs sont chargés en import dynamique : en mode « mock »,
// le navigateur ne télécharge jamais le code de l'adaptateur REST, et
// inversement.

import { creeDataService } from './DataService.js';
import { systemClock } from '../clock.js';

/**
 * Service partagé par toute l'application.
 *
 * Changer de source de données se fait par `?data=api` dans l'URL ou par
 * `globalThis.RAQIBE_DATA`, pas en modifiant du code.
 */
export const ds = creeDataService({
  clock: systemClock(),
  chargeMock: async () => {
    const { creeMockAdapter } = await import('./adapters/MockAdapter.js');
    return creeMockAdapter();
  },
  chargeApi: async () => {
    const { creeApiAdapter } = await import('./adapters/ApiAdapter.js');
    return creeApiAdapter();
  }
});
