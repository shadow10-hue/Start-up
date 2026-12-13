// Raqibe · tableau de bord. Aucune donnée n'est injectée en HTML : uniquement textContent / attributs.
"use strict";

const $ = (id) => document.getElementById(id);
const SVGNS = "http://www.w3.org/2000/svg";
const TITLES = { COUPURE: "coupure de courant", COMPRESSEUR_ARRET: "compresseur arrêté", REFUS_PROBABLE: "lot à risque de refus",
  SONDES_DESACCORD: "sondes en désaccord", OUVERTURE: "boîtier ouvert", REFROIDISSEMENT_LENT: "refroidissement trop lent",
  COMPRESSEUR_FATIGUE: "compresseur fatigué", TROU: "trou dans le journal" };
const ORDER = Object.keys(TITLES);
const COLORS = { frais: "#3532C4", surveiller: "#E5A823", agir: "#B9461F", inconnu: "#B8B2C9" };
let token = null;
let selected = new URLSearchParams(location.search).get("centre"); // ex. /?centre=CF-2
let lastState = null;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = String(text);
  return e;
}
function svg(tag, attrs) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, String(v));
  return e;
}
// heure du Maroc (UTC+1)
function hm(ts) { return new Date((ts + 3600) * 1000).toISOString().slice(11, 16); }
function dmhm(ts) { const d = new Date((ts + 3600) * 1000).toISOString(); return `${d.slice(8, 10)}/${d.slice(5, 7)} ${d.slice(11, 16)}`; }
function fmt1(x) { return Number(x).toFixed(1).replace(".", ","); }

async function api(path, opts) {
  const r = await fetch(path, Object.assign({ cache: "no-store" }, opts || {}));
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(body.error || r.status), { status: r.status });
  return body;
}

// ---------------------------------------------------------------- mosaïque
function starTile(color, critical) {
  const s = svg("svg", { viewBox: "0 0 40 40", "aria-hidden": "true" });
  const g = svg("g", { fill: color });
  g.append(svg("rect", { x: 7, y: 7, width: 26, height: 26 }),
           svg("rect", { x: 7, y: 7, width: 26, height: 26, transform: "rotate(45 20 20)" }));
  s.append(g);
  if (critical) {
    s.append(svg("path", { class: "crack", d: "M14 8 L20 18 L16 24 L23 32", stroke: "#FFFDF8",
      "stroke-width": 2.4, fill: "none", "stroke-linecap": "round" }));
  }
  return s;
}

let mosaicKey = "", alertsKey = "";
function renderMosaic(devs) {
  const key = JSON.stringify([selected, devs.map((d) => [d.id, d.status])]);
  if (key === mosaicKey) return;
  mosaicKey = key;
  const box = $("mosaic");
  box.replaceChildren();
  for (const d of devs) {
    const b = el("button", "tile" + (d.id === selected ? " sel" : ""));
    b.type = "button";
    b.setAttribute("aria-label", `${d.name}, état ${d.status}`);
    b.append(starTile(COLORS[d.status] || COLORS.inconnu, d.status === "agir"));
    const n = el("span", "tname", d.id);
    n.append(el("small", null, d.site));
    b.append(n);
    b.addEventListener("click", () => { selected = d.id; $("proof-res").textContent = ""; refresh(); });
    box.append(b);
  }
}

// ---------------------------------------------------------------- étoile + chiffres
function renderHero(d) {
  const fill = $("hero-fill");
  fill.setAttribute("class", "fill " + d.status);
  $("hero-site").textContent = `${d.name} · ${d.site}`;
  if (!d.last) {
    $("hero-temp").textContent = "—";
    $("hero-sub").textContent = "en attente de relevés";
    return;
  }
  const m = d.metrics || {};
  $("hero-temp").textContent = `${fmt1(m.temp)} °C`;
  let sub = "froid sous contrôle";
  if (m.remaining_h === 0) sub = "lot à risque de refus";
  else if (m.remaining_h !== null && m.remaining_h !== undefined) sub = m.remaining_h >= 24 ? "plus de 24 h avant refus" : `≈ ${fmt1(m.remaining_h)} h avant refus`;
  else if (d.active.length) sub = TITLES[ORDER.find((c) => d.active.includes(c))] || "alerte en cours";
  else if (m.batch_start && !m.batch_cooled) sub = "refroidissement du lot en cours";
  $("hero-sub").textContent = sub;
  $("clock").textContent = dmhm(d.last.ts);
}

function renderStats(d) {
  const m = d.metrics || {};
  const rem = $("m-remaining");
  const remCard = rem.parentElement;
  remCard.className = "stat";
  if (m.remaining_h === null || m.remaining_h === undefined) { rem.textContent = "—"; $("m-remaining-sub").textContent = "pas de compte à rebours"; }
  else {
    rem.textContent = m.remaining_h >= 24 ? "> 24 h" : `${fmt1(m.remaining_h)} h`;
    $("m-remaining-sub").textContent = "si rien n'est fait";
    remCard.classList.add(m.remaining_h < 4 ? "agir" : "surveiller");
  }
  $("m-growth").textContent = m.batch_start ? `${Math.round(100 * m.growth_used / m.budget)} %` : "—";
  const fat = m.fatigue_pct;
  const compCard = $("m-comp").parentElement;
  compCard.className = "stat" + (d.active.includes("COMPRESSEUR_FATIGUE") ? " surveiller" : "");
  $("m-comp").textContent = d.last ? (d.last.amps >= 500 ? "en marche" : "arrêté") : "—";
  $("m-comp").style.fontSize = "22px";
  $("m-comp-sub").textContent = fat === null || fat === undefined ? `${m.cycles || 0} cycle${(m.cycles || 0) > 1 ? "s" : ""} mesuré${(m.cycles || 0) > 1 ? "s" : ""}`
    : `cycles ${fat >= 0 ? "+" : ""}${fat} % vs référence`;
  $("m-batt").textContent = d.last ? `${d.last.batt} %` : "—";
  $("m-mains").textContent = d.last ? (d.last.mains ? "secteur présent" : "sur batterie (coupure)") : "—";
  $("m-mains").parentElement.className = "stat" + (d.last && !d.last.mains ? " agir" : "");
}

// ---------------------------------------------------------------- courbe
function renderChart(rows, params) {
  const c = $("chart");
  c.replaceChildren();
  const W = 720, H = 250, L = 34, R = 8, T = 10, B = 24;
  if (!rows.length) { const t = svg("text", { x: 300, y: 125, class: "ax" }); t.textContent = "aucun relevé"; c.append(t); return; }
  const t0 = rows[0].ts, t1 = rows[rows.length - 1].ts || t0 + 1;
  const temps = rows.flatMap((r) => [r.t1, r.t2]);
  const lo = Math.min(0, Math.floor(Math.min(...temps) / 5) * 5), hi = Math.max(10, Math.ceil(Math.max(...temps) / 5) * 5);
  const x = (ts) => L + (W - L - R) * (t1 === t0 ? 0 : (ts - t0) / (t1 - t0));
  const y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  for (let v = lo; v <= hi; v += 5) {
    c.append(svg("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid-l" }));
    const lab = svg("text", { x: 2, y: y(v) + 4, class: "ax" }); lab.textContent = `${v}°`; c.append(lab);
  }
  // bandes : coupure et compresseur en marche
  const bandH = 6;
  for (let i = 0; i < rows.length - 1; i++) {
    const a = rows[i], b = rows[i + 1], w = Math.max(0.5, x(b.ts) - x(a.ts));
    if (!a.mains) c.append(svg("rect", { x: x(a.ts), y: T, width: w, height: H - T - B, class: "cut" }));
    if (a.amps >= 500) c.append(svg("rect", { x: x(a.ts), y: H - B + 2, width: w, height: bandH, class: "comp" }));
  }
  c.append(svg("line", { x1: L, x2: W - R, y1: y(params.target_c), y2: y(params.target_c), class: "target" }));
  const tl = svg("text", { x: W - R - 70, y: y(params.target_c) - 5, class: "ax" }); tl.textContent = `consigne ${params.target_c} °C`; c.append(tl);
  const pts = (k) => rows.map((r) => `${x(r.ts).toFixed(1)},${y(r[k]).toFixed(1)}`).join(" ");
  c.append(svg("polyline", { points: pts("t2"), class: "l2" }), svg("polyline", { points: pts("t1"), class: "l1" }));
  const n = 6;
  for (let i = 0; i <= n; i++) {
    const ts = t0 + (t1 - t0) * i / n;
    const lab = svg("text", { x: Math.min(W - 40, x(ts) - 14), y: H - 2, class: "ax" }); lab.textContent = hm(Math.round(ts)); c.append(lab);
  }
}

// ---------------------------------------------------------------- alertes / messages / preuve
function renderAlerts(alerts) {
  const mine = alerts.filter((a) => a.device === selected).slice(0, 8);
  const key = JSON.stringify([selected, mine.map((a) => [a.id, a.status, a.level, a.resolved_ts])]);
  if (key === alertsKey) return;
  alertsKey = key;
  const ul = $("alerts");
  ul.replaceChildren();
  if (!mine.length) { ul.append(el("li", "empty", "Aucune alerte pour ce centre.")); return; }
  for (const a of mine) {
    const li = el("li", `alert ${a.severity}` + (a.status === "résolue" ? " done" : ""));
    li.append(el("span", "ico"));
    const t = el("div", "txt");
    t.append(el("b", null, a.title));
    const who = ["", "gérant prévenu", "gardien prévenu", "frigoriste appelé"][a.level] || "";
    let info = `${dmhm(a.raised_ts)} · ${a.status} · ${who}`;
    if (a.status === "résolue" && a.resolved_ts) info += ` · résolue à ${hm(a.resolved_ts)}`;
    t.append(el("span", null, info));
    li.append(t);
    if (a.status === "ouverte") {
      const b = el("button", null, "J'agis");
      b.type = "button";
      b.addEventListener("click", () => ack(a.id, b));
      li.append(b);
    }
    ul.append(li);
  }
}

async function ack(id, btn) {
  btn.disabled = true;
  try {
    await api(`/api/alerts/${encodeURIComponent(id)}/ack`, { method: "POST", headers: { "X-Bared-Token": token, "Content-Type": "application/json" }, body: "{}" });
  } catch (e) { btn.textContent = "refusé"; }
  refresh();
}

function renderOutbox(outbox, d) {
  const box = $("outbox");
  const mine = outbox.filter((m) => m.device === selected).slice(0, 12).reverse();
  box.replaceChildren();
  $("phone-to").textContent = d ? `${d.name} · ${d.gerant}` : "messages envoyés";
  if (!mine.length) { box.append(el("div", "empty", "Aucun message envoyé.")); $("hero-ar").textContent = ""; return; }
  for (const m of mine) {
    const div = el("div", `msg l${m.role === "gérant" ? 1 : m.role === "gardien" ? 2 : 3}`);
    const to = el("div", "to");
    to.append(el("span", null, `→ ${m.role} · ${m.person}`), el("span", null, hm(m.ts)));
    div.append(to);
    if (m.darija) div.append(el("div", "dar", `« ${m.darija} »`));
    div.append(el("div", "fr", m.fr));
    box.append(div);
  }
  box.scrollTop = box.scrollHeight;
  const lastDar = [...mine].reverse().find((m) => m.darija && m.role === "gérant");
  $("hero-ar").textContent = lastDar && d && d.status !== "frais" ? lastDar.darija.replace(/^Salam Si [^,]+, /, "").split(". ")[0] + "." : "";
}

function renderRejects(rejects) {
  const ul = $("rejects");
  ul.replaceChildren();
  if (!rejects.length) { ul.append(el("li", "empty", "Aucun relevé refusé.")); ul.lastChild.className = "empty"; return; }
  for (const r of rejects.slice(0, 6)) {
    const li = el("li", null, `${r.device}${r.seq ? " · n° " + r.seq : ""} : ${r.reason}`);
    li.append(el("span", null, new Date(r.received_at * 1000).toLocaleTimeString("fr-FR")));
    ul.append(li);
  }
}

async function verify() {
  const res = $("proof-res");
  res.className = "proof-res";
  res.textContent = "vérification…";
  try {
    const v = await api(`/api/verify?device=${encodeURIComponent(selected)}`);
    res.className = "proof-res " + (v.ok ? "ok" : "bad");
    res.textContent = v.ok ? `✓ ${v.count} relevés : signatures et chaînage intacts.`
      : `✗ Problème au relevé n° ${v.bad_seq} : ${v.reason}.`;
  } catch (e) { res.textContent = "vérification impossible"; }
}

// ---------------------------------------------------------------- boucle
async function refresh() {
  try {
    const st = await api("/api/state");
    lastState = st;
    $("conn").className = "pill ok";
    $("conn").textContent = "en direct";
    if (!st.devices.length) { $("hero-sub").textContent = "aucun boîtier enrôlé"; return; }
    if (!selected || !st.devices.some((d) => d.id === selected)) {
      const busy = st.devices.find((d) => d.status === "agir") || st.devices.find((d) => d.last) || st.devices[0];
      selected = busy.id;
    }
    const d = st.devices.find((x) => x.id === selected);
    renderMosaic(st.devices);
    renderHero(d);
    renderStats(d);
    renderAlerts(st.alerts);
    renderOutbox(st.outbox, d);
    renderRejects(st.rejects);
    $("chart-title").textContent = `Température · ${d.name}`;
    $("proof-count").textContent = d.last ? `${d.last.seq} relevés signés` : "—";
    $("btn-export").href = `/api/export?device=${encodeURIComponent(selected)}`;
    const rows = await api(`/api/readings?device=${encodeURIComponent(selected)}&limit=${d.id === "CF-1" ? 1500 : 400}`);
    renderChart(rows, st.params);
  } catch (e) {
    $("conn").className = "pill bad";
    $("conn").textContent = "serveur injoignable";
  }
}

async function start() {
  try { token = (await api("/api/session")).token; } catch (e) { token = ""; }
  $("btn-verify").addEventListener("click", verify);
  await refresh();
  setInterval(refresh, 1200);
}
document.addEventListener("DOMContentLoaded", start);
