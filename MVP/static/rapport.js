// Raqibe · rapport mensuel imprimable. Données insérées avec textContent uniquement.
"use strict";
const $ = (id) => document.getElementById(id);
function row(tb, a, b) { const tr = document.createElement("tr"); for (const v of [a, b]) { const td = document.createElement("td"); td.textContent = String(v); tr.append(td); } tb.append(tr); }
function fmt1(x) { return Number(x).toFixed(1).replace(".", ","); }

async function main() {
  const q = new URLSearchParams(location.search);
  const p = new URLSearchParams({ device: q.get("device") || "" });
  if (q.get("month")) p.set("month", q.get("month"));
  const r = await fetch(`/api/report?${p}`, { cache: "no-store", credentials: "same-origin" });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { $("r-err").textContent = `Rapport indisponible : ${d.error || r.status}`; return; }
  const [y, m] = d.mois.split("-");
  const mois = new Date(Number(y), Number(m) - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  document.title = `Raqibe · rapport ${d.device} · ${mois}`;
  $("r-title").textContent = `Rapport de ${mois}`;
  $("r-sub").textContent = `${d.site} · ${d.lieu} · ${d.organisation} · profil ${d.profil} · ${d.releves} relevés signés`;
  $("k-alertes").textContent = d.alertes;
  $("k-alertes-sub").textContent = `dont ${d.incidents} incident(s) critique(s), ${d.messages_envoyes} message(s) envoyé(s)`;
  $("k-delai").textContent = d.delai_reponse_min === null ? "—" : `${d.delai_reponse_min} min`;
  $("k-litres").textContent = d.litres_concernes_estimation === null ? "non applicable" : `≈ ${d.litres_concernes_estimation.toLocaleString("fr-FR")} L`;
  $("k-preuve").textContent = d.preuve.ok ? "intacte" : "anomalie";
  $("k-preuve-sub").textContent = d.preuve.ok ? `${d.preuve.releves} relevés et ${d.preuve.reglages} réglage(s) vérifiés` : d.preuve.raison;
  const tt = $("t-types").tBodies[0];
  const types = Object.entries(d.par_type);
  if (!types.length) row(tt, "Aucune alerte ce mois-ci", "");
  for (const [k, v] of types) row(tt, k, v);
  const tr = $("t-resp").tBodies[0];
  const resp = Object.entries(d.repondants);
  if (!resp.length) row(tr, "Aucune prise en charge enregistrée", "");
  for (const [k, v] of resp) row(tr, k, `${v} fois`);
  $("r-comp").textContent = d.compresseur
    ? `${d.compresseur.cycles} cycles mesurés depuis la pose. Durée moyenne d'un cycle : ${fmt1(d.compresseur.debut_min)} min au début, ${fmt1(d.compresseur.recent_min)} min récemment (${d.compresseur.evolution_pct >= 0 ? "+" : ""}${d.compresseur.evolution_pct} %). Une hausse durable signale un compresseur qui s'use.`
    : "Pas encore assez de cycles mesurés (ou profil sans mesure du compresseur).";
  $("r-temp").textContent = d.temp_min === null ? "Aucun relevé ce mois-ci."
    : `Minimum ${fmt1(d.temp_min)} °C, maximum ${fmt1(d.temp_max)} °C.` + (d.refroidissement_moyen_h ? ` Refroidissement moyen d'un lot : ${fmt1(d.refroidissement_moyen_h)} h.` : "");
}
$("r-print").addEventListener("click", () => window.print());
main();
