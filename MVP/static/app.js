// Raqibe · application. Aucune donnée n'est injectée en HTML : uniquement textContent / attributs / value.
"use strict";

const $ = (id) => document.getElementById(id);
const SVGNS = "http://www.w3.org/2000/svg";
const TITLES = { COUPURE: "coupure de courant", COMPRESSEUR_ARRET: "compresseur arrêté", REFUS_PROBABLE: "lot à risque de refus",
  SONDES_DESACCORD: "sondes en désaccord", OUVERTURE: "boîtier ouvert", REFROIDISSEMENT_LENT: "refroidissement trop lent",
  COMPRESSEUR_FATIGUE: "compresseur fatigué", TROU: "trou dans le journal", HORS_PLAGE_CUMULEE: "trop longtemps hors plage",
  PORTE_OUVERTE: "porte restée ouverte" };
const ORDER = Object.keys(TITLES);
const COLORS = { frais: "#3532C4", surveiller: "#E5A823", agir: "#B9461F", inconnu: "#B8B2C9" };
const LANGS = { darija: "darija", fr: "français", en: "anglais" };
const ROLE_LABEL = { gerant: "gérant", gardien: "gardien", frigoriste: "frigoriste", pharmacien: "pharmacien", adjoint: "adjoint",
  chef_entrepot: "chef d'entrepôt", chauffeur: "chauffeur", transporteur: "transporteur" };
const SEUIL_LABEL = { consigne_c: "Consigne (°C)", delai_refroidissement_h: "Délai de refroidissement (h)", plage_min_c: "Plage minimale (°C)",
  plage_max_c: "Plage maximale (°C)", hors_plage_max_min: "Durée hors plage tolérée sur 24 h (min)", porte_max_min: "Porte ouverte tolérée (min)" };
const TABS = {
  gerant: [["sites", "Mes sites"], ["alertes", "Alertes"], ["reglages", "Réglages"], ["rapports", "Rapports et preuve"]],
  laiterie: [["sites", "Mes sites"], ["reseau", "Vue réseau"], ["alertes", "Alertes"], ["rapports", "Rapports et preuve"]],
  installateur: [["pose", "Assistant de pose"], ["sites", "Mes sites"], ["alertes", "Alertes"], ["reglages", "Réglages"]],
  admin: [["sites", "Mes sites"], ["alertes", "Alertes"], ["reglages", "Réglages"], ["rapports", "Rapports"], ["reseau", "Réseau"],
    ["parc", "Parc"], ["pose", "Pose"]],
};

let token = "", me = null, view = "sites", timer = null;
let selected = new URLSearchParams(location.search).get("centre");
let st = null;

// ---------------------------------------------------------------- utilitaires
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
function opt(value, label, sel) { const o = el("option", null, label); o.value = value; if (sel) o.selected = true; return o; }
// heure du Maroc (UTC+1)
function hm(ts) { return new Date((ts + 3600) * 1000).toISOString().slice(11, 16); }
function dmhm(ts) { const d = new Date((ts + 3600) * 1000).toISOString(); return `${d.slice(8, 10)}/${d.slice(5, 7)} ${d.slice(11, 16)}`; }
function fmt1(x) { return Number(x).toFixed(1).replace(".", ","); }
// heure du Maroc (UTC+1), comme le serveur et verify.py, quel que soit le fuseau du navigateur
function wall(t) { if (!t) return "—"; const d = new Date((t + 3600) * 1000).toISOString(); return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)} ${d.slice(11, 16)}`; }

async function api(path, opts) {
  const o = Object.assign({ cache: "no-store", credentials: "same-origin" }, opts || {});
  if (o.method && o.method !== "GET") o.headers = Object.assign({ "X-Bared-Token": token }, o.headers || {});
  if (o.json !== undefined) { o.body = JSON.stringify(o.json); o.headers["Content-Type"] = "application/json"; delete o.json; }
  const r = await fetch(path, o);
  const body = await r.json().catch(() => ({}));
  if (r.status === 401 && me) { me = null; showLogin(); }
  if (!r.ok) throw Object.assign(new Error(body.error || String(r.status)), { status: r.status });
  return body;
}
const post = (path, json) => api(path, { method: "POST", json: json || {} });
function say(id, text, ok) {
  const p = $(id);
  p.textContent = text;
  p.classList.remove("ok", "bad");
  if (ok !== undefined) p.classList.add(ok ? "ok" : "bad");
}

// ---------------------------------------------------------------- 1. connexion
let loginPhone = "";
function showLogin() {
  clearInterval(timer);
  $("app").hidden = true;
  $("login").hidden = false;
  $("f-phone").hidden = false;
  $("f-code").hidden = true;
}
async function loadSession() {
  const s = await api("/api/session");
  token = s.token;
  if (s.user) { me = s.user; return startApp(); }
  showLogin();
  if (s.demo && s.demo_accounts) {
    $("demo-box").hidden = false;
    const ul = $("demo-accounts");
    ul.replaceChildren();
    for (const a of s.demo_accounts) {
      const b = el("button", "account");
      b.type = "button";
      b.append(el("b", null, a.nom), el("span", null, a.role), el("small", null, a.phone));
      b.addEventListener("click", () => { $("in-phone").value = a.phone; $("f-phone").requestSubmit(); });
      const li = el("li"); li.append(b); ul.append(li);
    }
  }
}
$("f-phone").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  loginPhone = $("in-phone").value.trim();
  try {
    const r = await post("/api/login/start", { phone: loginPhone });
    say("login-msg", r.message);
    if (r.demo_sms) { $("demo-sms").hidden = false; $("demo-sms").textContent = r.demo_sms; }
    $("f-phone").hidden = true;
    $("f-code").hidden = false;
    $("in-code").value = "";
    $("in-code").focus();
  } catch (e) { say("login-msg", e.message, false); }
});
$("f-code").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    const r = await post("/api/login/verify", { phone: loginPhone, code: $("in-code").value.trim() });
    token = r.token;
    me = r.user;
    say("login-msg", "");
    $("demo-sms").hidden = true;
    startApp();
  } catch (e) { say("login-msg", e.message, false); }
});
$("btn-back").addEventListener("click", () => { $("f-code").hidden = true; $("f-phone").hidden = false; say("login-msg", ""); });
$("btn-logout").addEventListener("click", async () => {
  try { await post("/api/logout"); } catch (e) { /* déjà déconnecté */ }
  location.replace("/");
});

// ---------------------------------------------------------------- navigation
function startApp() {
  $("login").hidden = true;
  $("app").hidden = false;
  $("who").textContent = `${me.nom} · ${me.role_nom}`;
  const tabs = TABS[me.role] || [];
  const nav = $("tabs");
  nav.replaceChildren();
  for (const [id, label] of tabs) {
    const b = el("button", "tab", label);
    b.type = "button";
    b.dataset.view = id;
    b.addEventListener("click", () => show(id));
    nav.append(b);
  }
  show(tabs[0][0]);
  clearInterval(timer);
  timer = setInterval(() => tick(false), 1500);
}
function show(id) {
  view = id;
  for (const v of document.querySelectorAll(".view")) v.hidden = v.id !== `v-${id}`;
  for (const b of $("tabs").children) b.setAttribute("aria-current", b.dataset.view === id ? "page" : "false");
  tick(true);
}
async function tick(first) {
  try {
    if (view === "sites") await refreshSites();
    else if (view === "alertes") await refreshHistory();
    else if (first && view === "reglages") await loadSettings();
    else if (first && view === "rapports") await loadReports();
    else if (view === "pose") { if (first) await loadPose(); else await poseStatus(); }
    else if (view === "reseau") await loadNetwork();
    else if (view === "parc") { await loadFleet(); if (first) await loadAdmin(); }
    $("conn").className = "pill ok";
    $("conn").textContent = "en direct";
  } catch (e) {
    if (e.status === 401) return;
    $("conn").className = "pill bad";
    $("conn").textContent = e.status ? "erreur" : "serveur injoignable";
  }
}
function fillSiteSelect(sel, devs) {
  const keep = sel.value || selected;
  sel.replaceChildren(...devs.map((d) => opt(d.id, `${d.id} · ${d.name}`, d.id === keep)));
}

// ---------------------------------------------------------------- 2. mosaïque
function starTile(color, critical) {
  const s = svg("svg", { viewBox: "0 0 40 40", "aria-hidden": "true" });
  const g = svg("g", { fill: color });
  g.append(svg("rect", { x: 7, y: 7, width: 26, height: 26 }),
           svg("rect", { x: 7, y: 7, width: 26, height: 26, transform: "rotate(45 20 20)" }));
  s.append(g);
  if (critical) s.append(svg("path", { class: "crack", d: "M14 8 L20 18 L16 24 L23 32", stroke: "#FFFDF8", "stroke-width": 2.4, fill: "none", "stroke-linecap": "round" }));
  return s;
}
let mosaicKey = "", alertsKey = "", replyKey = "";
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
    b.addEventListener("click", () => { selected = d.id; $("proof-res").textContent = ""; $("reply-res").textContent = ""; refreshSites(); });
    box.append(b);
  }
}

// ---------------------------------------------------------------- 3. fiche site
function renderHero(d) {
  $("hero-fill").setAttribute("class", "fill " + d.status);
  $("hero-site").textContent = `${d.name} · ${d.site}`;
  if (!d.last) {
    $("hero-temp").textContent = "—";
    $("hero-sub").textContent = d.statut === "en_attente" ? "pose en attente" : "en attente de relevés";
    return;
  }
  const m = d.metrics || {};
  $("hero-temp").textContent = `${fmt1(m.temp)} °C`;
  let sub = d.params.modele === "ratkowsky" ? "froid sous contrôle" : `dans la plage ${fmt1(d.params.range_min_c)}–${fmt1(d.params.range_max_c)} °C`;
  if (m.remaining_h === 0) sub = "lot à risque de refus";
  else if (m.remaining_h !== null && m.remaining_h !== undefined) sub = m.remaining_h >= 24 ? "plus de 24 h avant refus" : `≈ ${fmt1(m.remaining_h)} h avant refus`;
  else if (d.active.length) sub = TITLES[ORDER.find((c) => d.active.includes(c))] || "alerte en cours";
  else if (m.batch_start && !m.batch_cooled) sub = "refroidissement du lot en cours";
  $("hero-sub").textContent = sub;
  $("clock").textContent = dmhm(d.last.ts);
}

function renderStats(d) {
  const m = d.metrics || {}, ratko = d.params.modele === "ratkowsky";
  const rem = $("m-remaining"), c1 = rem.parentElement, c2 = $("m-growth").parentElement;
  c1.className = "stat"; c2.className = "stat";
  if (ratko) {
    $("l-s1").textContent = "Temps avant refus";
    if (m.remaining_h === null || m.remaining_h === undefined) { rem.textContent = "—"; $("m-remaining-sub").textContent = "pas de compte à rebours"; }
    else {
      rem.textContent = m.remaining_h >= 24 ? "> 24 h" : `${fmt1(m.remaining_h)} h`;
      $("m-remaining-sub").textContent = "si rien n'est fait";
      c1.classList.add(m.remaining_h < 4 ? "agir" : "surveiller");
    }
    $("l-s2").textContent = "Croissance du lot";
    $("m-growth").textContent = m.batch_start ? `${Math.round(100 * m.growth_used / m.budget)} %` : "—";
    $("m-growth-sub").textContent = "du budget toléré (modèle illustratif)";
  } else {
    $("l-s1").textContent = "Hors plage (24 h)";
    rem.textContent = d.last ? `${m.out_of_range_min || 0} min` : "—";
    $("m-remaining-sub").textContent = `plage ${fmt1(d.params.range_min_c)}–${fmt1(d.params.range_max_c)} °C`;
    if (d.active.includes("HORS_PLAGE_CUMULEE")) c1.classList.add("agir");
    $("l-s2").textContent = "Porte";
    $("m-growth").textContent = d.last ? (d.last.door ? "ouverte" : "fermée") : "—";
    $("m-growth-sub").textContent = m.door_min ? `depuis ${m.door_min} min` : "contact de porte";
    if (d.active.includes("PORTE_OUVERTE")) c2.classList.add("agir");
  }
  const fat = m.fatigue_pct;
  $("m-comp").parentElement.className = "stat" + (d.active.includes("COMPRESSEUR_FATIGUE") ? " surveiller" : "");
  $("m-comp").textContent = !ratko ? "—" : d.last ? (d.last.amps >= 500 ? "en marche" : "arrêté") : "—";
  $("m-comp-sub").textContent = !ratko ? "non mesuré sur ce profil" : fat === null || fat === undefined
    ? `${m.cycles || 0} cycle${(m.cycles || 0) > 1 ? "s" : ""} mesuré${(m.cycles || 0) > 1 ? "s" : ""}` : `cycles ${fat >= 0 ? "+" : ""}${fat} % vs référence`;
  $("m-batt").textContent = d.last ? `${d.last.batt} %` : "—";
  $("m-mains").textContent = d.last ? (d.last.mains ? "secteur présent" : "sur batterie (coupure)") : "—";
  $("m-mains").parentElement.className = "stat" + (d.last && !d.last.mains ? " agir" : "");
}

function renderChart(rows, p) {
  const c = $("chart");
  c.replaceChildren();
  const W = 720, H = 250, L = 34, R = 8, T = 10, B = 24;
  if (!rows.length) { const t = svg("text", { x: 300, y: 125, class: "ax" }); t.textContent = "aucun relevé"; c.append(t); return; }
  const t0 = rows[0].ts, t1 = rows[rows.length - 1].ts || t0 + 1;
  const temps = rows.flatMap((r) => p.probes >= 2 ? [r.t1, r.t2] : [r.t1]);
  const lo = Math.min(0, Math.floor(Math.min(...temps) / 5) * 5), hi = Math.max(10, Math.ceil(Math.max(...temps) / 5) * 5);
  const x = (ts) => L + (W - L - R) * (t1 === t0 ? 0 : (ts - t0) / (t1 - t0));
  const y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  for (let v = lo; v <= hi; v += 5) {
    c.append(svg("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid-l" }));
    const lab = svg("text", { x: 2, y: y(v) + 4, class: "ax" }); lab.textContent = `${v}°`; c.append(lab);
  }
  if (p.modele !== "ratkowsky") c.append(svg("rect", { x: L, y: y(p.range_max_c), width: W - L - R, height: y(p.range_min_c) - y(p.range_max_c), class: "band" }));
  for (let i = 0; i < rows.length - 1; i++) {
    const a = rows[i], b = rows[i + 1], w = Math.max(0.5, x(b.ts) - x(a.ts));
    if (!a.mains) c.append(svg("rect", { x: x(a.ts), y: T, width: w, height: H - T - B, class: "cut" }));
    if (a.amps >= 500) c.append(svg("rect", { x: x(a.ts), y: H - B + 2, width: w, height: 6, class: "comp" }));
    if (a.door) c.append(svg("rect", { x: x(a.ts), y: H - B + 2, width: w, height: 6, class: "door" }));
  }
  c.append(svg("line", { x1: L, x2: W - R, y1: y(p.target_c), y2: y(p.target_c), class: "target" }));
  const tl = svg("text", { x: W - R - 70, y: y(p.target_c) - 5, class: "ax" }); tl.textContent = `consigne ${p.target_c} °C`; c.append(tl);
  const pts = (k) => rows.map((r) => `${x(r.ts).toFixed(1)},${y(r[k]).toFixed(1)}`).join(" ");
  if (p.probes >= 2) c.append(svg("polyline", { points: pts("t2"), class: "l2" }));
  c.append(svg("polyline", { points: pts("t1"), class: "l1" }));
  for (let i = 0; i <= 6; i++) {
    const ts = t0 + (t1 - t0) * i / 6;
    const lab = svg("text", { x: Math.min(W - 40, x(ts) - 14), y: H - 2, class: "ax" }); lab.textContent = hm(Math.round(ts)); c.append(lab);
  }
}

function canAck() { return me && (me.role === "gerant" || me.role === "admin"); }
function renderAlerts(alerts) {
  const mine = alerts.filter((a) => a.device === selected).slice(0, 8);
  const key = JSON.stringify([selected, mine.map((a) => [a.id, a.status, a.level, a.resolved_ts, a.ack_by])]);
  if (key === alertsKey) return;
  alertsKey = key;
  const ul = $("alerts");
  ul.replaceChildren();
  if (!mine.length) { ul.append(el("li", "empty", "Aucune alerte pour ce site.")); return; }
  for (const a of mine) ul.append(alertItem(a, true));
}
function alertItem(a, compact) {
  const li = el("li", `alert ${a.severity}` + (a.status === "résolue" ? " done" : ""));
  li.append(el("span", "ico"));
  const t = el("div", "txt");
  t.append(el("b", null, compact ? a.title : `${a.device} · ${a.title}`));
  let info = `${dmhm(a.raised_ts)} · ${a.status} · niveau ${a.level}`;
  if (a.ack_by) info += ` · pris en charge par ${a.ack_by}`;
  if (a.status === "résolue" && a.resolved_ts) info += ` · résolue à ${hm(a.resolved_ts)}`;
  t.append(el("span", null, info));
  if (a.cause) t.append(el("span", null, `Cause (installateur) : ${a.cause}`));
  li.append(t);
  if (a.status === "ouverte" && canAck()) {
    const b = el("button", null, "J'agis");
    b.type = "button";
    b.addEventListener("click", async () => {
      b.disabled = true;
      try { await post(`/api/alerts/${encodeURIComponent(a.id)}/ack`); } catch (e) { b.textContent = "refusé"; }
      alertsKey = ""; histKey = ""; tick(false);
    });
    li.append(b);
  }
  return li;
}

function levelClass(role) {
  if (role === "frigoriste" || role === "transporteur") return "l3";
  if (["gardien", "adjoint"].includes(role)) return "l2";
  return "l1";
}
function renderOutbox(outbox, d) {
  const box = $("outbox");
  const mine = outbox.filter((m) => m.device === selected).slice(0, 14).reverse();
  box.replaceChildren();
  $("phone-to").textContent = `${d.name} · messages envoyés`;
  if (!mine.length) { box.append(el("div", "empty", "Aucun message envoyé.")); $("hero-ar").textContent = ""; return; }
  for (const m of mine) {
    const div = el("div", `msg ${levelClass(m.role)}`);
    const to = el("div", "to");
    to.append(el("span", null, `→ ${m.role} · ${m.person} · ${LANGS[m.lang] || m.lang}`), el("span", null, hm(m.ts)));
    div.append(to);
    div.append(el("div", m.lang === "fr" ? "main" : "dar", m.text || m.fr));
    if (m.lang !== "fr") div.append(el("div", "fr", `Traduction : ${m.fr}`));
    if (m.replied) div.append(el("div", "replied", `✓ a répondu « 1 » à ${hm(m.reply_ts)}`));
    box.append(div);
  }
  box.scrollTop = box.scrollHeight;
  const first = [...mine].reverse().find((m) => m.lang === "darija" && m.role === "gérant");
  $("hero-ar").textContent = first && d.status !== "frais" ? first.text.replace(/^Salam [^,]+, /, "").split(". ")[0] + "." : "";
}

function renderReplyAndLangs(d, canEdit) {
  const key = JSON.stringify([selected, d.contacts]);
  if (key === replyKey) return;
  replyKey = key;
  $("reply-from").replaceChildren(...d.contacts.filter((c) => c.tel).map((c) => opt(c.tel, `${c.role_nom} · ${c.nom}`)));
  const list = $("lang-list");
  list.replaceChildren();
  $("langs").hidden = !d.contacts.length;
  d.contacts.forEach((c, i) => {
    const row = el("div", "lang-row");
    const id = `lang-${i}`;
    const l = el("label", null, `${c.role_nom} · ${c.nom}`);
    l.htmlFor = id;
    const s = el("select");
    s.id = id;
    s.disabled = !canEdit;
    for (const [k, v] of Object.entries(LANGS)) s.append(opt(k, v, k === c.langue));
    s.addEventListener("change", async () => {
      try { await post(`/api/sites/${encodeURIComponent(d.id)}/lang`, { role: c.role, lang: s.value }); replyKey = ""; }
      catch (e) { s.value = c.langue; say("reply-res", e.message, false); }
    });
    row.append(l, s);
    list.append(row);
  });
}
$("f-reply").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    const r = await post("/api/inbox", { from: $("reply-from").value, text: $("reply-text").value });
    say("reply-res", `Réponse reçue : ${r.effect}.`, r.effect === "alerte acquittée");
    alertsKey = ""; tick(false);
  } catch (e) { say("reply-res", e.message, false); }
});

function renderRejects(rejects) {
  const ul = $("rejects");
  ul.replaceChildren();
  if (!rejects.length) { ul.append(el("li", "empty", "Aucun relevé refusé.")); return; }
  for (const r of rejects.slice(0, 6)) {
    const li = el("li", null, `${r.device}${r.seq ? " · n° " + r.seq : ""} : ${r.reason}`);
    li.append(el("span", null, new Date((r.received_at + 3600) * 1000).toISOString().slice(11, 19)));
    ul.append(li);
  }
}

async function verify(dev, out) {
  say(out, "vérification…");
  try {
    const v = await api(`/api/verify?device=${encodeURIComponent(dev)}`);
    say(out, v.ok ? `✓ ${v.count} relevés et ${v.config_count} changement(s) de réglage : signatures et chaînage intacts.`
      : `✗ Problème au relevé n° ${v.bad_seq ?? "?"} : ${v.reason}.`, v.ok);
  } catch (e) { say(out, "vérification impossible", false); }
}
$("btn-verify").addEventListener("click", () => verify(selected, "proof-res"));

async function refreshSites() {
  st = await api("/api/state");
  if (!st.devices.length) { $("hero-sub").textContent = "aucun site visible"; return; }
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
  renderReplyAndLangs(d, ["gerant", "installateur", "admin"].includes(me.role));
  renderRejects(st.rejects);
  $("chart-title").textContent = `Température · ${d.name}`;
  $("profile-line").textContent = `Profil métier : ${d.profile_nom}${d.statut === "en_attente" ? " · pose en attente" : ""}`;
  $("key-b").hidden = d.params.probes < 2;
  $("esc-line").textContent = "escalade : " + d.contacts.map((c) => c.role_nom).join(" → ");
  $("proof-count").textContent = d.last ? `${d.last.seq} relevés signés` : "—";
  $("btn-export").href = `/api/export?device=${encodeURIComponent(selected)}`;
  const rows = await api(`/api/readings?device=${encodeURIComponent(selected)}&limit=${d.id === "CF-1" ? 1500 : 600}`);
  renderChart(rows, d.params);
}

// ---------------------------------------------------------------- 4. alertes et historique
let histKey = "";
async function refreshHistory() {
  st = await api("/api/state");
  const key = JSON.stringify([st.alerts.map((a) => [a.id, a.status, a.level, a.cause, a.ack_by]), st.outbox.length,
    st.outbox.filter((m) => m.replied).length]);
  if (key === histKey) return;
  histKey = key;
  const ul = $("alert-history");
  ul.replaceChildren();
  if (!st.alerts.length) { ul.append(el("li", "empty", "Aucune alerte.")); return; }
  for (const a of st.alerts.slice(0, 30)) {
    const li = el("li", "hist");
    const head = el("ul", "alerts");
    head.append(alertItem(a, false));
    li.append(head);
    const sent = st.outbox.filter((m) => m.alert_id === a.id).reverse();
    if (sent.length) {
      const wrap = el("div", "table-wrap");
      const tbl = el("table", "mini");
      const hr = el("tr");
      for (const h of ["Prévenu", "Langue", "Envoyé à", "Réponse"]) hr.append(el("th", null, h));
      tbl.append(hr);
      for (const m of sent) {
        const tr = el("tr");
        tr.append(el("td", null, `${m.role} · ${m.person}`), el("td", null, LANGS[m.lang] || m.lang), el("td", null, hm(m.ts)),
          el("td", null, m.replied ? `« 1 » à ${hm(m.reply_ts)}` : "—"));
        tbl.append(tr);
      }
      wrap.append(tbl);
      li.append(wrap);
    }
    if (me.role === "installateur" || me.role === "admin") {
      const f = el("form", "row close-form");
      const inp = el("input");
      inp.maxLength = 200;
      inp.placeholder = "cause (ex. disjoncteur, condenseur encrassé)";
      inp.setAttribute("aria-label", `Cause de l'incident ${a.id}`);
      const b = el("button", "light", a.cause ? "Modifier la cause" : "Clôturer l'intervention");
      b.type = "submit";
      f.append(inp, b);
      f.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        try { await post(`/api/alerts/${encodeURIComponent(a.id)}/close`, { cause: inp.value }); histKey = ""; refreshHistory(); }
        catch (e) { inp.setCustomValidity(e.message); inp.reportValidity(); inp.setCustomValidity(""); }
      });
      li.append(f);
    }
    ul.append(li);
  }
}

// ---------------------------------------------------------------- 5. réglages
async function loadSettings() {
  st = st || await api("/api/state");
  fillSiteSelect($("set-site"), st.devices);
  await renderSettings();
}
$("set-site").addEventListener("change", () => { selected = $("set-site").value; renderSettings(); });
function field(parent, id, label, value, attrs) {
  const l = el("label", null, label);
  l.htmlFor = id;
  const inp = el("input");
  inp.id = id;
  inp.value = value;
  Object.assign(inp, attrs || {});
  parent.append(l, inp);
  return inp;
}
async function renderSettings() {
  const dev = $("set-site").value;
  if (!dev) return;
  const s = await api(`/api/site?device=${encodeURIComponent(dev)}`);
  $("set-profile").textContent = `${s.nom} · ${s.lieu} · profil ${s.profile.nom} · ${s.organisation} (offre ${s.offre}). ${s.profile.a_verifier}`;
  const fc = $("f-contacts");
  fc.replaceChildren();
  s.contacts.forEach((c, i) => {
    const fs = el("fieldset");
    fs.dataset.role = c.role;
    fs.append(el("legend", null, `${i + 1}. ${ROLE_LABEL[c.role] || c.role}`));
    field(fs, `c-${i}-nom`, "Nom", c.nom, { maxLength: 60, disabled: !s.contacts_modifiables }).dataset.k = "nom";
    field(fs, `c-${i}-tel`, "Téléphone", c.tel, { type: "tel", disabled: !s.contacts_modifiables }).dataset.k = "tel";
    const l = el("label", null, "Langue des messages"); l.htmlFor = `c-${i}-lang`;
    const sel = el("select"); sel.id = `c-${i}-lang`; sel.dataset.k = "langue"; sel.disabled = !s.contacts_modifiables;
    for (const [k, v] of Object.entries(LANGS)) sel.append(opt(k, v, k === c.langue));
    fs.append(l, sel);
    fc.append(fs);
  });
  if (s.contacts_modifiables) { const b = el("button", null, "Enregistrer les contacts"); b.type = "submit"; fc.append(b); }
  const fsu = $("f-seuils");
  fsu.replaceChildren();
  $("lock-note").hidden = s.seuils_modifiables;
  for (const [k, v] of Object.entries(s.seuils)) {
    const inp = field(fsu, `s-${k}`, SEUIL_LABEL[k] || k, v, { type: "number", step: "0.1", readOnly: !s.seuils_modifiables });
    inp.dataset.k = k;
    if (!s.seuils_modifiables) inp.setAttribute("aria-describedby", "lock-note");
  }
  if (s.seuils_modifiables) { const b = el("button", null, "Enregistrer les seuils (signé dans le journal)"); b.type = "submit"; fsu.append(b); }
  $("seuils-note").textContent = `Escalade : ${s.escalade.join(" → ")}, toutes les ${s.escalade_min} min. Actions proposées : ${s.profile.actions.join(" ; ")}.`;
  const ul = $("audit");
  ul.replaceChildren();
  if (!s.audit.length) ul.append(el("li", "empty", "Aucun changement."));
  for (const a of s.audit) ul.append(el("li", null, `${wall(a.ts)} · ${a.actor} · ${a.action}${a.avant ? " · avant " + a.avant : ""}${a.apres ? " · après " + a.apres : ""}`));
}
$("f-contacts").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const contacts = [...$("f-contacts").querySelectorAll("fieldset")].map((fs) => {
    const c = { role: fs.dataset.role };
    for (const i of fs.querySelectorAll("[data-k]")) c[i.dataset.k] = i.value;
    return c;
  });
  try { await post(`/api/sites/${encodeURIComponent($("set-site").value)}/contacts`, { contacts }); replyKey = ""; say("seuils-note", "Contacts enregistrés.", true); await renderSettings(); }
  catch (e) { say("seuils-note", e.message, false); }
});
$("f-seuils").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const seuils = {};
  for (const i of $("f-seuils").querySelectorAll("[data-k]")) seuils[i.dataset.k] = Number(i.value);
  try { await post(`/api/sites/${encodeURIComponent($("set-site").value)}/seuils`, { seuils }); await renderSettings(); say("seuils-note", "Seuils enregistrés et signés dans le journal.", true); }
  catch (e) { say("seuils-note", e.message, false); }
});

// ---------------------------------------------------------------- 6. rapports et preuve
async function loadReports() {
  st = st || await api("/api/state");
  fillSiteSelect($("rep-site"), st.devices);
  syncReport();
}
function syncReport() { $("rep-export").href = `/api/export?device=${encodeURIComponent($("rep-site").value)}`; }
$("rep-site").addEventListener("change", syncReport);
$("f-report").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const q = new URLSearchParams({ device: $("rep-site").value });
  if ($("rep-month").value) q.set("month", $("rep-month").value);
  window.open(`/rapport.html?${q}`, "_blank", "noopener");
});
$("rep-verify").addEventListener("click", () => verify($("rep-site").value, "rep-res"));

// ---------------------------------------------------------------- 7. assistant de pose
let pose = null;
async function loadPose() {
  pose = await api("/api/install");
  const dev = $("p-device");
  const keep = dev.value;
  dev.replaceChildren(...pose.libres.map((d) => opt(d, `${d} · non posé`)), ...pose.en_attente.map((d) => opt(d, `${d} · pose en attente`)));
  if (keep && [...dev.options].some((o) => o.value === keep)) dev.value = keep;
  $("p-profile").replaceChildren(...pose.profils.map((p) => { const o = opt(p.id, p.nom + (p.disponible ? "" : " (configuration seulement)")); o.disabled = !p.disponible; return o; }));
  $("p-profile").value = "pharmacie";
  $("p-org").replaceChildren(...pose.organisations.map((o) => opt(o.id, `${o.nom} · offre ${o.offre}`)));
  $("p-consent-text").textContent = pose.consentement;
  renderPoseProfile();
  await poseStatus();
}
function renderPoseProfile() {
  const p = pose.profils.find((x) => x.id === $("p-profile").value);
  if (!p) return;
  $("p-profile-note").textContent = `Capteurs : ${p.capteurs.join(", ")}. ${p.a_verifier}`;
  $("p-placement").textContent = p.placement;
  document.querySelector(".placement .probe.b").hidden = !p.capteurs.includes("sonde_b");
  const box = $("p-contacts");
  const old = [...box.querySelectorAll("fieldset")].map((fs) => ({ nom: fs.querySelector("[data-k=nom]").value, tel: fs.querySelector("[data-k=tel]").value }));
  box.replaceChildren();
  p.escalade.forEach((role, i) => {
    const fs = el("fieldset", "contact");
    fs.dataset.role = role;
    fs.append(el("legend", null, `Contact ${i + 1} : ${ROLE_LABEL[role] || role}`));
    field(fs, `pc-${i}-nom`, "Nom", (old[i] || {}).nom || "", { maxLength: 60, required: true }).dataset.k = "nom";
    field(fs, `pc-${i}-tel`, "Téléphone", (old[i] || {}).tel || "", { type: "tel", required: true }).dataset.k = "tel";
    const l = el("label", null, "Langue des messages"); l.htmlFor = `pc-${i}-lang`;
    const s = el("select"); s.id = `pc-${i}-lang`; s.dataset.k = "langue";
    for (const [k, v] of Object.entries(LANGS)) s.append(opt(k, v));
    fs.append(l, s);
    box.append(fs);
  });
}
$("p-profile").addEventListener("change", renderPoseProfile);
$("p-device").addEventListener("change", poseStatus);
$("f-pose").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const contacts = [...$("p-contacts").querySelectorAll("fieldset")].map((fs) => {
    const c = { role: fs.dataset.role };
    for (const i of fs.querySelectorAll("[data-k]")) c[i.dataset.k] = i.value.trim();
    return c;
  });
  const body = { device: $("p-device").value, profile: $("p-profile").value, organisation: $("p-org").value,
    nom: $("p-nom").value, lieu: $("p-lieu").value, volume_l: parseInt($("p-volume").value, 10), contacts,
    urgence: { groupe: $("p-groupe").checked, secours: $("p-secours").checked, tel_laiterie: $("p-tel-l").value.trim() },
    certificat: $("p-cert").value.trim(), accord: $("p-accord").checked };
  try {
    await post("/api/install", body);
    pose = await api("/api/install");
    say("p-msg", "Pose enregistrée : en attente du test réel, de la photo et de l'accord.", true);
    await poseStatus();
  } catch (e) { say("p-msg", e.message, false); }
});
async function poseStatus() {
  const dev = $("p-device").value;
  if (!pose || !pose.en_attente.includes(dev)) { $("p-after").hidden = true; $("p-status").textContent = ""; return; }
  const s = await api(`/api/install/status?device=${encodeURIComponent(dev)}`);
  $("p-after").hidden = false;
  $("p-cmd").textContent = `python simulator.py test ${dev}`;
  const parts = [`statut : ${s.statut === "actif" ? "actif" : "en attente"}`, `test : ${s.test}`, `photo : ${s.photo ? "reçue" : "manquante"}`,
    `accord : ${s.accord ? "donné" : "manquant"}`];
  if (s.manque.length) parts.push(`manque : ${s.manque.join(", ")}`);
  $("p-status").textContent = parts.join(" · ");
}
$("p-test").addEventListener("click", async () => {
  try { await post(`/api/install/${encodeURIComponent($("p-device").value)}/test`); await poseStatus(); say("p-msg", "Test lancé : coupez le secteur maintenant (2 minutes).", true); }
  catch (e) { say("p-msg", e.message, false); }
});
$("p-photo").addEventListener("change", async () => {
  const f = $("p-photo").files[0];
  if (!f) return;
  if (f.size > 2 * 1024 * 1024) { say("p-msg", "Photo trop grande (2 Mo maximum).", false); return; }
  try {
    await api(`/api/install/${encodeURIComponent($("p-device").value)}/photo`, { method: "POST", body: f, headers: { "Content-Type": f.type } });
    await poseStatus();
    say("p-msg", "Photo du scellé enregistrée.", true);
  } catch (e) { say("p-msg", e.message, false); }
});
$("p-validate").addEventListener("click", async () => {
  try {
    await post(`/api/install/${encodeURIComponent($("p-device").value)}/validate`);
    say("p-msg", "Pose validée : le site est actif et son responsable a un compte.", true);
    await loadPose();
  } catch (e) { say("p-msg", e.message, false); }
});

// ---------------------------------------------------------------- 8. vue réseau
async function loadNetwork() {
  const rows = await api("/api/network");
  const tb = $("net-table").tBodies[0];
  tb.replaceChildren();
  for (const r of rows) {
    const tr = el("tr");
    const tdS = el("td"); tdS.append(el("b", null, r.device), el("span", "muted", ` ${r.nom} · ${r.lieu}`));
    const tdE = el("td"); tdE.append(el("span", `state ${r.status}`, r.status));
    tr.append(tdS, tdE, el("td", null, r.incidents_mois), el("td", null, r.alertes_mois),
      el("td", null, r.delai_reponse_min === null ? "—" : `${r.delai_reponse_min} min`),
      el("td", null, r.refroidissement_moyen_h === null ? "—" : `${fmt1(r.refroidissement_moyen_h)} h`));
    tb.append(tr);
  }
}

// ---------------------------------------------------------------- 9. parc + administration
async function loadFleet() {
  const rows = await api("/api/fleet");
  const tb = $("fleet-table").tBodies[0];
  tb.replaceChildren();
  for (const r of rows) {
    const tr = el("tr", r.muet ? "silent" : "");
    tr.append(el("td", null, r.device), el("td", null, r.site || "—"), el("td", null, r.statut), el("td", null, r.profil || "—"),
      el("td", null, r.batterie === null ? "—" : `${r.batterie} %`),
      el("td", null, r.dernier_releve ? wall(r.dernier_releve) + (r.muet ? " · muet" : "") : "jamais (muet)"),
      el("td", null, r.version), el("td", null, r.releves));
    tb.append(tr);
  }
}
async function loadAdmin() {
  const a = await api("/api/admin");
  $("u-org").replaceChildren(opt("", "—"), ...a.organisations.map((o) => opt(o.id, o.nom)));
}
$("f-org").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    await post("/api/admin/orgs", { id: $("o-id").value.trim(), nom: $("o-nom").value, type: $("o-type").value, offre: $("o-offre").value, payeur: $("o-payeur").value });
    say("adm-msg", "Organisation créée.", true);
    await loadAdmin();
  } catch (e) { say("adm-msg", e.message, false); }
});
$("f-user").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const sites = $("u-sites").value.split(",").map((s) => s.trim()).filter(Boolean);
  try {
    await post("/api/admin/users", { phone: $("u-phone").value, nom: $("u-nom").value, role: $("u-role").value, org: $("u-org").value || null, sites, langue: $("u-langue").value });
    say("adm-msg", "Utilisateur créé : il se connecte avec son numéro.", true);
  } catch (e) { say("adm-msg", e.message, false); }
});

document.addEventListener("DOMContentLoaded", () => { loadSession().catch(() => { showLogin(); say("login-msg", "Serveur injoignable.", false); }); });
