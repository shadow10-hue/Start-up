"""IA étape 1 (règles) et début de l'étape 2 (anomalies simples du compresseur).

Le « temps avant refus » s'appuie sur le modèle de croissance bactérienne de Ratkowsky
(racine carrée) : sqrt(mu) = b (T - Tmin). La croissance est cumulée depuis l'arrivée du lot,
et le lot est jugé à risque de refus quand elle dépasse un budget (en log10).
Les paramètres ci-dessous sont ILLUSTRATIFS : ils doivent être calibrés avec la laiterie
(tests de réception réels) avant tout usage.
"""
from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass, field


@dataclass(frozen=True)
class Config:
    b: float = 0.045               # pente Ratkowsky ((1/h)^0.5 / °C), illustratif
    tmin: float = 2.0              # température minimale de croissance (°C), illustratif
    budget_log10: float = 0.6      # croissance tolérée avant refus probable, illustratif
    warm_c_per_h: float = 0.8      # réchauffement supposé du tank sans froid (à mesurer par tank)
    target_c: float = 4.0          # consigne de conservation du lait
    cool_deadline_h: float = 4.0   # délai pour atteindre la consigne après l'arrivée du lait (à valider)
    probe_gap_c: float = 2.0       # désaccord toléré entre les deux sondes
    comp_on_ma: int = 500          # au-dessus : compresseur en marche
    comp_stop_min: float = 10.0    # compresseur arrêté alors qu'il faudrait refroidir
    gap_min: float = 15.0          # trou dans le journal
    fatigue_ratio: float = 1.30    # cycles 30 % plus longs que la référence
    batch_jump_c: float = 8.0      # saut de température = arrivée d'un nouveau lot
    ambient_c: float = 25.0        # plafond de la projection de réchauffement


CRITICAL = ("COUPURE", "COMPRESSEUR_ARRET", "REFUS_PROBABLE", "SONDES_DESACCORD", "OUVERTURE")
WARNING = ("REFROIDISSEMENT_LENT", "COMPRESSEUR_FATIGUE", "TROU")
CODES = CRITICAL + WARNING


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
    cycles: list = field(default_factory=list)
    history: deque = field(default_factory=lambda: deque(maxlen=12))
    cold_ok: bool = True
    metrics: dict = field(default_factory=dict)

    # ---------------------------------------------------------------
    def step(self, r: dict) -> dict[str, bool]:
        """Traite un relevé validé. Retourne l'état de chaque condition d'alerte."""
        cfg = self.cfg
        ts = r["ts"]
        t1, t2 = r["t1"] / 10, r["t2"] / 10
        temp = max(t1, t2)                      # prudent si les sondes divergent
        comp_on = r["amps"] >= cfg.comp_on_ma
        conds = dict.fromkeys(CODES, False)

        gap_min = (ts - self.last_ts) / 60 if self.last_ts is not None else 0.0
        conds["TROU"] = gap_min > cfg.gap_min

        # nouveau lot : saut brutal de température (lait chaud versé dans le tank)
        if self.last_temp is None:
            if temp >= cfg.batch_jump_c:
                self._new_batch(ts)
        elif temp - self.last_temp >= cfg.batch_jump_c:
            self._new_batch(ts)
        elif self.batch_start is not None and self.last_ts is not None:
            avg = (temp + self.last_temp) / 2
            self.used += growth_rate_log10_per_h(avg, cfg) * (ts - self.last_ts) / 3600

        if self.batch_start is not None and temp <= cfg.target_c:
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

        self.history.append((ts, temp))
        self.cold_ok = r["mains"] and (comp_on or temp <= cfg.target_c + 1.0)
        self.last_ts, self.last_temp = ts, temp

        # ---- conditions ----
        conds["COUPURE"] = not r["mains"]
        off_min = (ts - self.comp_off_since) / 60 if self.comp_off_since is not None else 0.0
        conds["COMPRESSEUR_ARRET"] = (r["mains"] and not comp_on and temp > cfg.target_c + 1.0
                                      and off_min >= cfg.comp_stop_min)
        conds["SONDES_DESACCORD"] = abs(t1 - t2) > cfg.probe_gap_c
        conds["OUVERTURE"] = r["lid"]
        batch_age_h = (ts - self.batch_start) / 3600 if self.batch_start is not None else 0.0
        conds["REFROIDISSEMENT_LENT"] = (self.batch_start is not None and not self.batch_cooled
                                         and batch_age_h > cfg.cool_deadline_h)
        conds["REFUS_PROBABLE"] = self.batch_start is not None and self.used >= cfg.budget_log10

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
            "remaining_h": self.remaining_hours(),
            "fatigue_pct": fatigue_pct,
            "cycles": len(self.cycles),
        }
        return conds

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
