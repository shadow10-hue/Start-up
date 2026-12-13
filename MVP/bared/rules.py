"""IA étape 1 (règles) et début de l'étape 2 (anomalies simples du compresseur).

Les seuils viennent du PROFIL MÉTIER du site (bared/profiles/*.json) : le code ne change pas
d'un client à l'autre, seul le profil change.

Le « temps avant refus » (profil lait) s'appuie sur le modèle de croissance bactérienne de
Ratkowsky (racine carrée) : sqrt(mu) = b (T - Tmin). La croissance est cumulée depuis l'arrivée
du lot, et le lot est jugé à risque de refus quand elle dépasse un budget (en log10).
Les paramètres sont ILLUSTRATIFS : ils doivent être calibrés avec la laiterie (tests de
réception réels) avant tout usage.
"""
from __future__ import annotations

import dataclasses
import json
import math
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path

PROFILES_DIR = Path(__file__).resolve().parent / "profiles"

LAIT_RULES = ("COUPURE", "COMPRESSEUR_ARRET", "REFUS_PROBABLE", "SONDES_DESACCORD", "OUVERTURE",
              "REFROIDISSEMENT_LENT", "COMPRESSEUR_FATIGUE", "TROU")
CRITICAL = ("COUPURE", "COMPRESSEUR_ARRET", "REFUS_PROBABLE", "SONDES_DESACCORD", "OUVERTURE",
            "HORS_PLAGE_CUMULEE", "PORTE_OUVERTE")
WARNING = ("REFROIDISSEMENT_LENT", "COMPRESSEUR_FATIGUE", "TROU")
CODES = CRITICAL + WARNING

# seuils modifiables (par l'installateur ou l'admin) : nom dans le profil → (attribut, min, max)
SEUILS = {
    "consigne_c": ("target_c", -30.0, 15.0),
    "delai_refroidissement_h": ("cool_deadline_h", 0.5, 12.0),
    "plage_min_c": ("range_min_c", -30.0, 15.0),
    "plage_max_c": ("range_max_c", -25.0, 25.0),
    "hors_plage_max_min": ("out_of_range_max_min", 5.0, 240.0),
    "porte_max_min": ("door_max_min", 1.0, 60.0),
}


@dataclass(frozen=True)
class Config:
    b: float = 0.045               # pente Ratkowsky ((1/h)^0.5 / °C), illustratif
    tmin: float = 2.0              # température minimale de croissance (°C), illustratif
    budget_log10: float = 0.6      # croissance tolérée avant refus probable, illustratif
    warm_c_per_h: float = 0.8      # réchauffement supposé du tank sans froid (à mesurer par tank)
    target_c: float = 4.0          # consigne de conservation
    cool_deadline_h: float = 4.0   # délai pour atteindre la consigne après l'arrivée du lait (à valider)
    probe_gap_c: float = 2.0       # désaccord toléré entre les deux sondes
    comp_on_ma: int = 500          # au-dessus : compresseur en marche
    comp_stop_min: float = 10.0    # compresseur arrêté alors qu'il faudrait refroidir
    gap_min: float = 15.0          # trou dans le journal
    fatigue_ratio: float = 1.30    # cycles 30 % plus longs que la référence
    batch_jump_c: float = 8.0      # saut de température = arrivée d'un nouveau lot
    ambient_c: float = 25.0        # plafond de la projection de réchauffement
    # --- profil métier ---
    profile: str = "lait"
    modele: str = "ratkowsky"      # "ratkowsky" (lots de lait) ou "plage" (frigo, entrepôt, camion)
    probes: int = 2
    range_min_c: float = 0.0
    range_max_c: float = 4.0
    out_of_range_max_min: float = 30.0   # durée cumulée hors plage tolérée sur 24 h
    door_max_min: float = 2.0            # porte ouverte tolérée
    escalate_min: float = 10.0
    escalation: tuple = ("gerant", "gardien", "frigoriste")
    rules: tuple = LAIT_RULES

    @classmethod
    def from_profile(cls, p: dict, seuils: dict | None = None) -> "Config":
        lo, hi = p["plage_c"]
        base = cls(
            profile=p["id"], modele=p.get("modele", "plage"), probes=int(p.get("sondes", 2)),
            target_c=float(p["consigne_c"]), cool_deadline_h=float(p["delai_refroidissement_h"]),
            range_min_c=float(lo), range_max_c=float(hi),
            out_of_range_max_min=float(p.get("hors_plage_max_min", 30)),
            door_max_min=float(p.get("porte_max_min", 2)),
            escalate_min=float(p.get("escalade_delai_min", 10)),
            escalation=tuple(p["escalade"]), rules=tuple(p["regles"]))
        return base.with_seuils(seuils or {})

    def with_seuils(self, seuils: dict) -> "Config":
        return dataclasses.replace(self, **{SEUILS[k][0]: float(v) for k, v in seuils.items() if k in SEUILS})

    def seuils(self) -> dict:
        return {k: getattr(self, attr) for k, (attr, _, _) in SEUILS.items()}


def load_profiles() -> dict[str, dict]:
    out = {}
    for f in sorted(PROFILES_DIR.glob("*.json")):
        p = json.loads(f.read_text(encoding="utf-8"))
        out[p["id"]] = p
    return out


PROFILES = load_profiles()


def config_for(profile_id: str, seuils: dict | None = None) -> Config:
    return Config.from_profile(PROFILES[profile_id], seuils)


def growth_rate_log10_per_h(temp_c: float, cfg: Config) -> float:
    if temp_c <= cfg.tmin:
        return 0.0
    mu = (cfg.b * (temp_c - cfg.tmin)) ** 2      # ln / h
    return mu / math.log(10)


@dataclass
class Engine:
    cfg: Config = field(default_factory=Config)
    last_ts: int | None = None
    last_temp: float | None = None
    batch_start: int | None = None
    batch_cooled: bool = False
    used: float = 0.0
    comp_on_since: int | None = None
    comp_off_since: int | None = None
    door_since: int | None = None
    cycles: list = field(default_factory=list)
    cool_times: list = field(default_factory=list)       # durées de refroidissement des lots (h)
    out_of_range: deque = field(default_factory=deque)   # (ts, minutes hors plage) sur 24 h
    history: deque = field(default_factory=lambda: deque(maxlen=12))
    cold_ok: bool = True
    metrics: dict = field(default_factory=dict)

    # ---------------------------------------------------------------
    def step(self, r: dict) -> dict[str, bool]:
        """Traite un relevé validé. Retourne l'état de chaque condition d'alerte du profil."""
        cfg = self.cfg
        ts = r["ts"]
        t1, t2 = r["t1"] / 10, r["t2"] / 10
        temp = max(t1, t2) if cfg.probes >= 2 else t1     # prudent si les sondes divergent
        comp_on = r["amps"] >= cfg.comp_on_ma
        door = bool(r.get("door", False))
        conds = dict.fromkeys(CODES, False)
        ratko = cfg.modele == "ratkowsky"

        gap_min = (ts - self.last_ts) / 60 if self.last_ts is not None else 0.0
        conds["TROU"] = gap_min > cfg.gap_min

        # durée hors plage : l'intervalle écoulé compte si la température précédente était hors plage
        if self.last_ts is not None and self.last_temp is not None:
            if not (cfg.range_min_c <= self.last_temp <= cfg.range_max_c):
                self.out_of_range.append((ts, (ts - self.last_ts) / 60))
        while self.out_of_range and self.out_of_range[0][0] <= ts - 86400:
            self.out_of_range.popleft()
        out_min = sum(m for _, m in self.out_of_range)

        # nouveau lot : saut brutal de température (lait chaud versé dans le tank)
        if ratko:
            if self.last_temp is None:
                if temp >= cfg.batch_jump_c:
                    self._new_batch(ts)
            elif temp - self.last_temp >= cfg.batch_jump_c:
                self._new_batch(ts)
            elif self.batch_start is not None and self.last_ts is not None:
                avg = (temp + self.last_temp) / 2
                self.used += growth_rate_log10_per_h(avg, cfg) * (ts - self.last_ts) / 3600

            if self.batch_start is not None and temp <= cfg.target_c:
                if not self.batch_cooled:
                    self.cool_times = (self.cool_times + [round((ts - self.batch_start) / 3600, 2)])[-50:]
                self.batch_cooled = True

        # compresseur : durées de marche (cycles de thermostat, lot déjà refroidi, secteur présent)
        if comp_on:
            self.comp_off_since = None
            if self.comp_on_since is None:
                self.comp_on_since = ts
        else:
            if self.comp_on_since is not None and r["mains"] and (self.batch_start is None or self.batch_cooled):
                self.cycles.append((ts - self.comp_on_since) / 60)
                self.cycles = self.cycles[-200:]
            self.comp_on_since = None
            if self.comp_off_since is None:
                self.comp_off_since = ts

        # porte du frigo / de la chambre froide
        if door:
            if self.door_since is None:
                self.door_since = ts
        else:
            self.door_since = None
        door_min = (ts - self.door_since) / 60 if self.door_since is not None else 0.0

        self.history.append((ts, temp))
        self.cold_ok = r["mains"] and (comp_on or temp <= cfg.target_c + 1.0)
        self.last_ts, self.last_temp = ts, temp

        # ---- conditions ----
        conds["COUPURE"] = not r["mains"]
        off_min = (ts - self.comp_off_since) / 60 if self.comp_off_since is not None else 0.0
        conds["COMPRESSEUR_ARRET"] = (r["mains"] and not comp_on and temp > cfg.target_c + 1.0
                                      and off_min >= cfg.comp_stop_min)
        conds["SONDES_DESACCORD"] = cfg.probes >= 2 and abs(t1 - t2) > cfg.probe_gap_c
        conds["OUVERTURE"] = r["lid"]
        batch_age_h = (ts - self.batch_start) / 3600 if self.batch_start is not None else 0.0
        conds["REFROIDISSEMENT_LENT"] = (self.batch_start is not None and not self.batch_cooled
                                         and batch_age_h > cfg.cool_deadline_h)
        conds["REFUS_PROBABLE"] = self.batch_start is not None and self.used >= cfg.budget_log10
        conds["HORS_PLAGE_CUMULEE"] = out_min >= cfg.out_of_range_max_min
        conds["PORTE_OUVERTE"] = door_min >= cfg.door_max_min

        fatigue_pct = None
        if len(self.cycles) >= 10:
            base = sum(self.cycles[:5]) / 5
            recent = sum(self.cycles[-5:]) / 5
            if base > 0:
                fatigue_pct = round((recent / base - 1) * 100)
                conds["COMPRESSEUR_FATIGUE"] = recent >= cfg.fatigue_ratio * base

        self.metrics = {
            "temp": round(temp, 1),
            "t1": t1, "t2": t2,
            "batch_start": self.batch_start,
            "batch_cooled": self.batch_cooled,
            "growth_used": round(self.used, 3),
            "budget": cfg.budget_log10,
            "remaining_h": self.remaining_hours() if ratko else None,
            "fatigue_pct": fatigue_pct,
            "cycles": len(self.cycles),
            "out_of_range_min": round(out_min),
            "door_min": round(door_min),
            "door": door,
        }
        return {c: conds[c] for c in cfg.rules}

    # ---------------------------------------------------------------
    def _new_batch(self, ts: int) -> None:
        self.batch_start, self.batch_cooled, self.used = ts, False, 0.0
        self.history.clear()

    def slope_c_per_h(self) -> float:
        if len(self.history) < 2:
            return 0.0
        (ta, xa), (tb, xb) = self.history[max(0, len(self.history) - 7)], self.history[-1]
        return 0.0 if tb == ta else (xb - xa) / ((tb - ta) / 3600)

    def remaining_hours(self) -> float | None:
        """Projection : heures avant que la croissance cumulée atteigne le budget.

        None si aucun lot n'est suivi ou si le lait est déjà à la consigne et stable.
        La température est extrapolée selon la pente des 30 dernières minutes,
        bornée entre la consigne et la température ambiante. Plafond : 24 h.
        """
        cfg = self.cfg
        if self.batch_start is None or self.last_temp is None:
            return None
        if self.used >= cfg.budget_log10:
            return 0.0
        slope = self.slope_c_per_h()
        if self.cold_ok:                        # le froid fonctionne : pas de compte à rebours,
            if self.last_temp <= cfg.target_c + 1.0 or slope <= 0.3:   # sauf si ça chauffe quand même
                return None
        else:                                   # plus de froid : le lait va se réchauffer
            slope = max(slope, cfg.warm_c_per_h)
        temp, used, step_h = self.last_temp, self.used, 5 / 60
        for i in range(1, int(24 / step_h) + 1):
            nxt = min(cfg.ambient_c, max(cfg.target_c, temp + slope * step_h))
            used += growth_rate_log10_per_h((temp + nxt) / 2, cfg) * step_h
            temp = nxt
            if used >= cfg.budget_log10:
                return round(i * step_h, 1)
        return 24.0

    def status(self, conds: dict[str, bool]) -> str:
        if any(conds.get(c) for c in CRITICAL):
            return "agir"
        if any(conds.get(c) for c in WARNING):
            return "surveiller"
        return "frais"
