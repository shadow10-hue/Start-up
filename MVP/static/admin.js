// Raqibe · console d'administration de l'équipe.
// Sécurité : aucune donnée n'est insérée en HTML (textContent et attributs seulement) ; le jeton anti-CSRF
// reste en mémoire ; chaque action est vérifiée par le serveur (rôle admin) et inscrite au journal d'audit.
"use strict";

const $ = (id) => document.getElementById(id);
let TOKEN = "";
let ME = null;
let DATA = { users: [], orgs: [], sites: [], state: null, audit: [] };
let editing = null;          // téléphone du compte modifié, ou null pour une création
let editingOrg = null;
let currentSite = null;
let phone = "";

// ---------------------------------------------------------------- outils
function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined && text !== null) e.textContent = String(text);
  if (cls) e.className = cls;
  return e;
}
function tag(text, kind) { return el("span", text, "tag" + (kind ? " " + kind : "")); }
function btn(text, onClick, cls) {
  const b = el("button", text, "small" + (cls ? " " + cls : ""));
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}
function row(cells) {
  const tr = document.createElement("tr");
  for (const c of cells) {
    const td = document.createElement("td");
    if (c instanceof Node) td.appendChild(c);
    else if (c && c.node) { td.appendChild(c.node); if (c.cls) td.className = c.cls; }
    else td.textContent = c === null || c === undefined || c === "" ? "—" : String(c);
    tr.appendChild(td);
  }
  return tr;
}
function fill(tableId, rows, empty) {
  const tb = $(tableId).tBodies[0];
  tb.replaceChildren();
  if (!rows.length) {
    const tr = document.createElement("tr");
    const td = el("td", empty || "Rien à afficher.", "muted");
    td.colSpan = $(tableId).tHead ? $(tableId).tHead.rows[0].cells.length : 1;
    tr.appendChild(td);
    tb.appendChild(tr);
    return;
  }
  for (const r of rows) tb.appendChild(r);
}
function when(ts) {
  if (!ts) return "—";
  const d = new Date(ts * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function shortJson(s) {
  if (s === null || s === undefined) return "—";
  const t = typeof s === "string" ? s : JSON.stringify(s);
  return t.length > 120 ? t.slice(0, 117) + "…" : t;
}
let toastTimer;
function toast(text, err) {
  const t = $("toast");
  t.textContent = text;
  t.className = "toast" + (err ? " err" : "");
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
}

async function api(path) {
  const r = await fetch(path, { credentials: "same-origin" });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) { showLogin(); throw new Error("connexion requise"); }
  if (!r.ok) throw new Error(d.error || `erreur ${r.status}`);
  return d;
}
async function post(path, body) {
  const r = await fetch(path, {
    method: "POST", credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-Bared-Token": TOKEN },
    body: JSON.stringify(body || {}),
  });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "/api/login/verify") { showLogin(); throw new Error("connexion requise"); }
  if (!r.ok) throw new Error(d.error || `erreur ${r.status}`);
  return d;
}
const pathPhone = (p) => p.replace(/^\+/, "");

// ---------------------------------------------------------------- connexion
function showOnly(id) { for (const v of ["v-login", "v-denied", "v-app"]) $(v).hidden = v !== id; }
function showLogin() {
  ME = null;
  showOnly("v-login");
  $("f-phone").hidden = false;
  $("f-code").hidden = true;
}

async function boot() {
  const s = await fetch("/api/session", { credentials: "same-origin" }).then((r) => r.json());
  TOKEN = s.token;
  if (s.user && s.user.role === "admin") { ME = s.user; return startApp(); }
  if (s.user) { $("d-who").textContent = `${s.user.nom} (${s.user.role_nom})`; return showOnly("v-denied"); }
  showLogin();
  const demo = (s.demo_accounts || []).filter((a) => /admin/i.test(a.role));
  $("l-demo").hidden = !demo.length;
  const list = $("l-demo-list");
  list.replaceChildren();
  for (const a of demo) list.appendChild(btn(`${a.nom} · ${a.phone}`, () => { $("l-phone").value = a.phone; }, "ghost"));
}

$("f-phone").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  $("l-msg").className = "msg";
  try {
    phone = $("l-phone").value.trim();
    const d = await post("/api/login/start", { phone });
    $("l-msg").textContent = d.demo_sms ? `SMS simulé : ${d.demo_sms}` : d.message;
    $("f-phone").hidden = true;
    $("f-code").hidden = false;
    $("l-code").value = "";
    $("l-code").focus();
  } catch (e) { $("l-msg").textContent = e.message; $("l-msg").className = "msg err"; }
});
$("f-code").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    const d = await post("/api/login/verify", { phone, code: $("l-code").value.trim() });
    TOKEN = d.token;
    $("l-msg").textContent = "";
    if (d.user.role !== "admin") { $("d-who").textContent = `${d.user.nom} (${d.user.role_nom})`; return showOnly("v-denied"); }
    ME = d.user;
    startApp();
  } catch (e) { $("l-msg").textContent = e.message; $("l-msg").className = "msg err"; }
});
$("b-back").addEventListener("click", () => { $("f-code").hidden = true; $("f-phone").hidden = false; $("l-msg").textContent = ""; });
async function logout() { try { await post("/api/logout"); } catch (e) { /* déjà déconnecté */ } location.reload(); }
$("b-out").addEventListener("click", logout);
$("b-denied-out").addEventListener("click", logout);

// ---------------------------------------------------------------- navigation
let TAB = "overview";
const LOADERS = {};
function openTab(t) {
  TAB = t;
  for (const b of $("nav").querySelectorAll("button")) b.classList.toggle("on", b.dataset.tab === t);
  for (const s of document.querySelectorAll(".tab")) s.hidden = s.id !== "t-" + t;
  LOADERS[t]().catch((e) => toast(e.message, true));
}
$("nav").addEventListener("click", (ev) => { const b = ev.target.closest("button[data-tab]"); if (b) openTab(b.dataset.tab); });
document.addEventListener("click", (ev) => {
  if (ev.target.closest("[data-refresh]")) openTab(TAB);
  const c = ev.target.closest("[data-close]");
  if (c) $(c.dataset.close).hidden = true;
});
function startApp() {
  showOnly("v-app");
  $("me-name").textContent = `${ME.nom} · ${ME.phone}`;
  openTab("overview");
}
async function act(fn, ok) {
  try { await fn(); toast(ok); } catch (e) { toast(e.message, true); }
  openTab(TAB);
}

// ---------------------------------------------------------------- vue d'ensemble
LOADERS.overview = async () => {
  const [o, audit] = await Promise.all([api("/api/admin/overview"), api("/api/admin/audit?limit=8")]);
  const k = $("kpis");
  k.replaceChildren();
  const items = [
    ["Utilisateurs", o.utilisateurs], ["Suspendus", o.suspendus, o.suspendus > 0],
    ["Sessions actives", o.sessions_actives], ["Organisations", o.organisations], ["Sites", o.sites],
    ["Boîtiers", o.boitiers], ["Boîtiers muets", o.boitiers_muets, o.boitiers_muets > 0],
    ["Alertes en cours", o.alertes_ouvertes, o.alertes_ouvertes > 0], ["Relevés reçus", o.releves],
    ["Refusés (24 h)", o.releves_refuses_24h, o.releves_refuses_24h > 0], ["Messages (24 h)", o.messages_24h],
  ];
  for (const [label, val, warn] of items) {
    const d = el("div", null, "kpi" + (warn ? " warn" : ""));
    d.append(el("b", val), el("span", label));
    k.appendChild(d);
  }
  fill("ov-roles", Object.entries(o.par_role).map(([r, n]) => row([r, n])));
  const f = $("ov-audit");
  f.replaceChildren();
  for (const a of audit) {
    const li = el("li", a.action);
    li.appendChild(el("small", `${when(a.ts)} · ${a.actor}${a.device ? " · " + a.device : ""}`));
    f.appendChild(li);
  }
};

// ---------------------------------------------------------------- utilisateurs
async function loadRefs() {
  const [adm, sites] = await Promise.all([api("/api/admin"), api("/api/admin/sites")]);
  DATA.orgs = adm.organisations;
  DATA.sites = sites;
}
LOADERS.users = async () => {
  const [users] = await Promise.all([api("/api/admin/users"), loadRefs()]);
  DATA.users = users;
  renderUsers();
};
function renderUsers() {
  const q = $("u-search").value.trim().toLowerCase();
  const f = $("u-filter").value;
  const orgName = (id) => (DATA.orgs.find((o) => o.id === id) || {}).nom || id;
  const rows = DATA.users.filter((u) => {
    if (f === "suspendu" && u.actif) return false;
    if (f && f !== "suspendu" && u.role !== f) return false;
    return !q || u.nom.toLowerCase().includes(q) || u.phone.includes(q.replace(/\s/g, ""));
  }).map((u) => {
    const self = u.phone === ME.phone;
    const state = !u.actif ? tag("suspendu", "bad") : u.bloque_jusqua ? tag("bloqué (codes)", "warn") : tag("actif", "ok");
    const a = el("div");
    a.append(btn("Modifier", () => editUser(u), "ghost"));
    if (!self) {
      a.append(u.actif
        ? btn("Suspendre", () => confirm(`Suspendre ${u.nom} ? Ses sessions sont fermées et il ne peut plus se connecter.`)
          && act(() => post(`/api/admin/users/${pathPhone(u.phone)}/suspendre`), `${u.nom} est suspendu.`), "ghost")
        : btn("Réactiver", () => act(() => post(`/api/admin/users/${pathPhone(u.phone)}/reactiver`), `${u.nom} est réactivé.`), "ghost"));
      if (u.sessions) a.append(btn("Déconnecter", () => act(() => post(`/api/admin/users/${pathPhone(u.phone)}/deconnecter`), "Sessions fermées."), "ghost"));
      if (u.bloque_jusqua) a.append(btn("Débloquer", () => act(() => post(`/api/admin/users/${pathPhone(u.phone)}/debloquer`), "Connexion débloquée."), "ghost"));
      a.append(btn("Supprimer", () => confirm(`Supprimer définitivement le compte de ${u.nom} (${u.phone}) ? Le journal d'audit est conservé.`)
        && act(() => post(`/api/admin/users/${pathPhone(u.phone)}/supprimer`), "Compte supprimé."), "danger"));
    }
    return row([u.nom + (self ? " (vous)" : ""), u.phone, u.role_nom, u.org ? orgName(u.org) : "", (u.sites || []).join(", "),
      u.langue, state, u.sessions, { node: a, cls: "actions" }]);
  });
  fill("users-table", rows, "Aucun utilisateur ne correspond.");
}
$("u-search").addEventListener("input", renderUsers);
$("u-filter").addEventListener("change", renderUsers);

function userForm(u) {
  editing = u ? u.phone : null;
  $("fu-title").textContent = u ? `Modifier ${u.nom}` : "Nouvel utilisateur";
  $("fu-save").textContent = u ? "Enregistrer" : "Créer";
  $("fu-phone").value = u ? u.phone : "";
  $("fu-phone").disabled = !!u;
  $("fu-nom").value = u ? u.nom : "";
  $("fu-role").value = u ? u.role : "gerant";
  $("fu-role").disabled = !!u && u.phone === ME.phone;   // on ne retire pas son propre rôle admin
  $("fu-langue").value = u ? u.langue : "fr";
  const org = $("fu-org");
  org.replaceChildren(el("option", "— aucune —"));
  org.options[0].value = "";
  for (const o of DATA.orgs) { const op = el("option", o.nom); op.value = o.id; org.appendChild(op); }
  org.value = u && u.org ? u.org : "";
  syncTeamRole();
  const box = $("fu-sites");
  box.replaceChildren();
  for (const s of DATA.sites) {
    const l = el("label", null, "check");
    const c = document.createElement("input");
    c.type = "checkbox"; c.value = s.device; c.checked = !!(u && (u.sites || []).includes(s.device));
    l.append(c, document.createTextNode(`${s.device} · ${s.nom}`));
    box.appendChild(l);
  }
  $("f-user").hidden = false;
  $("fu-nom").focus();
}
// Le rôle admin (accès à cette console) est réservé à l'équipe Raqibe : le serveur le refuse ailleurs.
const TEAM_ORG = "bared";
function syncTeamRole() {
  const admin = $("fu-role").value === "admin";
  if (admin) $("fu-org").value = TEAM_ORG;
  $("fu-org").disabled = admin;
  $("fu-team-hint").hidden = !admin;
}
$("fu-role").addEventListener("change", syncTeamRole);
function editUser(u) { userForm(u); }
$("b-new-user").addEventListener("click", () => userForm(null));
$("f-user").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const body = {
    nom: $("fu-nom").value, role: $("fu-role").value, org: $("fu-org").value || null, langue: $("fu-langue").value,
    sites: [...$("fu-sites").querySelectorAll("input:checked")].map((c) => c.value),
  };
  try {
    if (editing) await post(`/api/admin/users/${pathPhone(editing)}/modifier`, body);
    else await post("/api/admin/users", { ...body, phone: $("fu-phone").value });
    $("f-user").hidden = true;
    toast(editing ? "Compte modifié." : "Compte créé. La personne se connecte avec un code SMS.");
    openTab("users");
  } catch (e) { toast(e.message, true); }
});

// ---------------------------------------------------------------- organisations
LOADERS.orgs = async () => {
  const [users] = await Promise.all([api("/api/admin/users"), loadRefs()]);
  fill("orgs-table", DATA.orgs.map((o) => row([
    { node: el("code", o.id) }, o.nom, o.type, o.offre, o.payeur,
    DATA.sites.filter((s) => s.org === o.id).length, users.filter((u) => u.org === o.id).length,
    { node: btn("Modifier", () => orgForm(o), "ghost"), cls: "actions" },
  ])), "Aucune organisation.");
};
function orgForm(o) {
  editingOrg = o ? o.id : null;
  $("fo-title").textContent = o ? `Modifier ${o.nom}` : "Nouvelle organisation";
  $("fo-save").textContent = o ? "Enregistrer" : "Créer";
  $("fo-id").value = o ? o.id : "";
  $("fo-id").disabled = !!o;
  $("fo-nom").value = o ? o.nom : "";
  $("fo-type").value = o ? o.type : "laiterie";
  $("fo-offre").value = o ? o.offre : "alerte";
  $("fo-payeur").value = o ? o.payeur : "";
  $("f-org").hidden = false;
}
$("b-new-org").addEventListener("click", () => orgForm(null));
$("f-org").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const body = { nom: $("fo-nom").value, type: $("fo-type").value, offre: $("fo-offre").value, payeur: $("fo-payeur").value };
  try {
    if (editingOrg) await post(`/api/admin/orgs/${encodeURIComponent(editingOrg)}/modifier`, body);
    else await post("/api/admin/orgs", { ...body, id: $("fo-id").value.trim() });
    $("f-org").hidden = true;
    toast(editingOrg ? "Organisation modifiée." : "Organisation créée.");
    openTab("orgs");
  } catch (e) { toast(e.message, true); }
});

// ---------------------------------------------------------------- sites
const ETAT = { ok: ["normal", "ok"], frais: ["normal", "ok"], surveiller: ["à surveiller", "warn"], agir: ["agir", "bad"], inconnu: ["inconnu", ""] };
LOADERS.sites = async () => {
  await loadRefs();
  fill("sites-table", DATA.sites.map((s) => {
    const e = ETAT[s.etat] || [s.etat, ""];
    return row([{ node: el("code", s.device) }, `${s.nom} · ${s.lieu}`, s.organisation, s.profile_nom, s.gerant,
      s.statut, tag(e[0], e[1]), when(s.dernier_releve), { node: btn("Gérer", () => openSite(s.device), "ghost"), cls: "actions" }]);
  }), "Aucun site.");
  if (currentSite) openSite(currentSite).catch(() => {});
};
const SEUIL_LABELS = {
  consigne_c: "Consigne (°C)", plage_min_c: "Plage minimale (°C)", plage_max_c: "Plage maximale (°C)",
  delai_refroidissement_h: "Délai de refroidissement (h)", hors_plage_max_min: "Hors plage max (min / 24 h)",
  porte_max_min: "Porte ouverte max (min)",
};
async function openSite(dev) {
  currentSite = dev;
  const d = await api(`/api/site?device=${encodeURIComponent(dev)}`);
  $("site-panel").hidden = false;
  $("sp-title").textContent = `${d.device} · ${d.nom} (${d.lieu}) · ${d.organisation}`;
  $("sp-profile").value = d.profile.id;
  const f = $("sp-seuils");
  f.replaceChildren();
  for (const [k, v] of Object.entries(d.seuils)) {
    const l = el("label", SEUIL_LABELS[k] || k);
    const i = document.createElement("input");
    i.type = "number"; i.step = "0.5"; i.name = k; i.value = v;
    l.appendChild(i);
    f.appendChild(l);
  }
  const save = el("button", "Enregistrer les seuils");
  save.type = "submit";
  f.appendChild(save);
  const c = $("sp-contacts");
  c.replaceChildren();
  const ROLE = { gerant: "gérant", gardien: "gardien", frigoriste: "frigoriste", pharmacien: "pharmacien", adjoint: "adjoint", laiterie: "laiterie" };
  for (const p of d.contacts) c.appendChild(el("li", `${p.nom} · ${ROLE[p.role] || p.role} · ${p.tel || "sans numéro"} · ${p.langue}`));
  $("sp-export").href = `/api/export?device=${encodeURIComponent(dev)}`;
  $("sp-report").href = `/rapport.html?device=${encodeURIComponent(dev)}`;
  $("sp-verify-res").textContent = "";
  const a = $("sp-audit");
  a.replaceChildren();
  for (const x of d.audit) {
    const li = el("li", `${x.action} : ${shortJson(x.avant)} → ${shortJson(x.apres)}`);
    li.appendChild(el("small", `${when(x.ts)} · ${x.actor}`));
    a.appendChild(li);
  }
}
$("sp-seuils").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const seuils = {};
  for (const i of $("sp-seuils").querySelectorAll("input")) seuils[i.name] = Number(i.value);
  try {
    const r = await post(`/api/sites/${encodeURIComponent(currentSite)}/seuils`, { seuils });
    toast(Object.keys(r.changes).length ? "Seuils enregistrés et inscrits dans la chaîne signée." : "Aucun changement.");
    openSite(currentSite);
  } catch (e) { toast(e.message, true); }
});
$("sp-profile-save").addEventListener("click", () => {
  if (!confirm("Changer le profil métier ? Les seuils reviennent à ceux du nouveau métier.")) return;
  act(() => post(`/api/sites/${encodeURIComponent(currentSite)}/profile`, { profile: $("sp-profile").value }), "Profil changé.");
});
$("sp-verify").addEventListener("click", async () => {
  try {
    const r = await api(`/api/verify?device=${encodeURIComponent(currentSite)}`);
    $("sp-verify-res").textContent = r.ok
      ? `Chaîne intacte : ${r.count} relevés et ${r.config_count} réglages vérifiés.`
      : `Chaîne rompue : ${r.reason || "inconnue"}${r.bad_seq ? " (relevé " + r.bad_seq + ")" : ""}.`;
    $("sp-verify-res").className = "msg" + (r.ok ? "" : " err");
  } catch (e) { toast(e.message, true); }
});

// ---------------------------------------------------------------- alertes
LOADERS.alerts = async () => {
  const st = await api("/api/state");
  DATA.state = st;
  const onlyOpen = $("a-open").checked;
  const rows = st.alerts.filter((a) => !onlyOpen || a.status === "ouverte" || a.status === "acquittée").map((a) => {
    const kind = a.status === "ouverte" ? "bad" : a.status === "acquittée" ? "warn" : "ok";
    const actions = el("div");
    if (a.status === "ouverte") actions.append(btn("Prendre en charge", () => act(() => post(`/api/alerts/${a.id}/ack`), "Alerte prise en charge."), "ghost"));
    if (a.status !== "résolue" && !a.cause) {
      actions.append(btn("Clôturer", () => {
        const cause = prompt("Cause de l'incident (ex. coupure de courant, porte, compresseur, fausse alerte) :");
        if (cause && cause.trim()) act(() => post(`/api/alerts/${a.id}/close`, { cause: cause.trim() }), "Intervention clôturée.");
      }, "ghost"));
    }
    return row([a.id, { node: el("code", a.device) }, a.title, a.level, when(a.raised_ts), tag(a.status, kind), a.ack_by, a.cause,
      { node: actions, cls: "actions" }]);
  });
  fill("alerts-table", rows, onlyOpen ? "Aucune alerte en cours." : "Aucune alerte.");
};
$("a-open").addEventListener("change", () => openTab("alerts"));

// ---------------------------------------------------------------- boîtiers
LOADERS.fleet = async () => {
  const rows = await api("/api/fleet");
  fill("fleet-table", rows.map((b) => row([{ node: el("code", b.device) }, b.site, b.statut, b.profil,
    b.batterie === null ? "" : b.batterie + " %", when(b.dernier_releve), b.muet ? tag("muet", "bad") : tag("actif", "ok"),
    b.version, b.releves])), "Aucun boîtier enrôlé.");
};

// ---------------------------------------------------------------- messages et refus
LOADERS.messages = async () => {
  const st = await api("/api/state");
  fill("out-table", st.outbox.map((m) => row([when(m.sent_at || m.ts), { node: el("code", m.device) },
    `${m.person} (${m.role})`, m.lang, { node: el("span", m.text || m.fr), cls: "msgtext" },
    m.replied ? tag("répondu", "ok") : ""])), "Aucun message.");
  fill("rej-table", st.rejects.map((r) => row([when(r.received_at), { node: el("code", r.device) }, r.seq, r.reason])),
    "Aucun relevé refusé.");
};

// ---------------------------------------------------------------- audit
LOADERS.audit = async () => {
  DATA.audit = await api("/api/admin/audit?limit=300");
  renderAudit();
};
function renderAudit() {
  const q = $("au-search").value.trim().toLowerCase();
  fill("audit-table", DATA.audit.filter((a) => !q || `${a.actor} ${a.action} ${a.device || ""}`.toLowerCase().includes(q))
    .map((a) => row([when(a.ts), a.actor, a.device, a.action, { node: el("code", shortJson(a.avant)) }, { node: el("code", shortJson(a.apres)) }])),
  "Aucune entrée.");
}
$("au-search").addEventListener("input", renderAudit);

boot().catch((e) => { showLogin(); $("l-msg").textContent = e.message; });
