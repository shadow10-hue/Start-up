#!/usr/bin/env node
// Raqibe · écrit les fixtures sur disque.
//   node scripts/generate.mjs [--graine=...] [--jours=30] [--pas=5]
//
// Deux exécutions avec la même graine produisent des fichiers identiques
// (critère d'acceptation n° 1) : le script affiche l'empreinte pour le
// vérifier d'un coup d'œil.

import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { construitJeu } from '../src/data/simulator/build.js';
import { chargeTousSchemas } from '../src/data/schemas.js';
import { valide } from '../src/data/validate.js';
import { SEED } from '../src/config.js';
import { pack } from '../src/data/pack.js';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..');
const SORTIE = join(RACINE, 'data', 'fixtures');

/** Lit --cle=valeur sur la ligne de commande. */
const arg = (cle, defaut) => {
  const t = process.argv.find((a) => a.startsWith(`--${cle}=`));
  return t ? t.split('=')[1] : defaut;
};

const ENTITE_DE = {
  clients: 'client', users: 'user', sites: 'site', equipments: 'equipment',
  devices: 'device', readings: 'reading', incidents: 'incident',
  policies: 'escalation-policy', energy: 'energy-daily', trips: 'trip', reports: 'report'
};

const main = async () => {
  const graine = arg('graine', SEED);
  const nbJours = Number(arg('jours', 30));
  const pasMin = Number(arg('pas', 5));

  process.stdout.write(`Raqibe · génération (graine « ${graine} », ${nbJours} j, pas ${pasMin} min)\n`);
  const jeu = construitJeu({ graine, nbJours, pasMin });

  // On ne publie rien qui ne valide pas son schéma.
  const schemas = await chargeTousSchemas((c) => readFile(join(RACINE, c), 'utf8'));
  let invalides = 0;
  for (const [cle, entite] of Object.entries(ENTITE_DE)) {
    for (const o of jeu[cle]) {
      const err = valide(schemas[entite], o);
      if (err.length > 0) {
        invalides++;
        if (invalides <= 5) process.stderr.write(`  ${cle} : ${err[0]}\n`);
      }
    }
  }
  if (invalides > 0) {
    process.stderr.write(`\nÉCHEC : ${invalides} objets invalides. Rien n'a été écrit.\n`);
    process.exit(1);
  }

  await mkdir(SORTIE, { recursive: true });
  await mkdir(join(SORTIE, 'readings'), { recursive: true });
  const ecrits = [];

  for (const cle of Object.keys(ENTITE_DE)) {
    if (cle === 'readings') continue;
    await writeFile(join(SORTIE, `${cle}.json`), JSON.stringify(jeu[cle], null, 2) + '\n', 'utf8');
    ecrits.push([cle, jeu[cle].length]);
  }

  // Les relevés sont découpés par équipement et compactés en colonnes :
  // l'app ne charge que la série dont elle a besoin, et chaque série pèse
  // environ 380 Ko au lieu de 1,8 Mo.
  const parEquipement = new Map();
  for (const r of jeu.readings) {
    const liste = parEquipement.get(r.equipmentId) || [];
    liste.push(r);
    parEquipement.set(r.equipmentId, liste);
  }
  for (const [eqId, liste] of parEquipement) {
    await writeFile(join(SORTIE, 'readings', `${eqId}.json`), JSON.stringify(pack(liste)) + '\n', 'utf8');
  }
  ecrits.push(['readings', jeu.readings.length]);
  await writeFile(join(SORTIE, 'cohortes.json'), JSON.stringify(jeu.cohortes, null, 2) + '\n', 'utf8');

  // Manifeste : graine, paramètres et empreinte, pour tracer la génération.
  const empreinte = createHash('sha256')
    .update(JSON.stringify(Object.keys(ENTITE_DE).map((c) => jeu[c])))
    .digest('hex');
  await writeFile(join(SORTIE, 'manifest.json'), JSON.stringify({
    graine, nbJours, pasMin, empreinte,
    // Pas d'horodatage de génération : il casserait la reproductibilité
    // octet pour octet exigée par le critère d'acceptation n° 1.
    volumes: Object.fromEntries(ecrits),
    series: [...parEquipement.keys()].sort()
  }, null, 2) + '\n', 'utf8');

  for (const [cle, n] of ecrits) process.stdout.write(`  ${cle.padEnd(12)} ${String(n).padStart(6)}\n`);
  process.stdout.write(`\nEmpreinte : ${empreinte}\n`);
};

main().catch((e) => {
  process.stderr.write(`Échec de la génération : ${e.message}\n`);
  process.exit(1);
});
