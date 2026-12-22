"""How a model run is scored against a tide gauge. One place, tested
(validate/tests/test_scoring.py), used by every report.

Surge only: tides are not modelled, so the model is compared with the gauge's
non-tidal residual = measured level minus NOAA's harmonic tide prediction, both in
NAVD88. The residual's median over the run's first 12 hours (before the storm is
felt) is subtracted, which removes the datum offset and the seasonal sea level; the
model starts from rest at 0, so both series start near zero.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

BASELINE_HOURS = 12.0


def epoch(s: str) -> float:
    return float(np.datetime64(s.rstrip("Z")).astype("datetime64[s]").astype(float))


@dataclass
class GaugeScore:
    peak_obs: float
    peak_model: float
    low_obs: float
    low_model: float
    rmse: float
    peak_time_err_h: float
    low_time_err_h: float
    baseline: float
    n: int
    rms_obs: float  # the RMSE of predicting no surge at all, for comparison with rmse

    @property
    def peak_err(self) -> float:
        return self.peak_model - self.peak_obs

    @property
    def low_err(self) -> float:
        return self.low_model - self.low_obs


def residual(observed: list, predicted: list, t0: float, t1: float) -> np.ndarray:
    """(t since t0 in s, measured minus predicted) for every 6-minute time present in both."""
    pred = {t: v for t, v in predicted}
    rows = [(epoch(t) - t0, v - pred[t]) for t, v in observed if t in pred]
    a = np.array(rows, dtype=float).reshape(-1, 2)
    return a[(a[:, 0] >= 0) & (a[:, 0] <= t1 - t0)]


def score(observed: list, predicted: list, model_t: np.ndarray, model_eta: np.ndarray,
          t0: float, t1: float) -> GaugeScore | None:
    """Score one gauge. model_t: seconds since t0; model_eta: modelled surge at the gauge."""
    r = residual(observed, predicted, t0, t1)
    if len(r) < 10:
        return None
    early = r[r[:, 0] < BASELINE_HOURS * 3600, 1]
    base = float(np.median(early)) if len(early) else 0.0
    obs = r[:, 1] - base
    # the model starts at rest (0) at t0; its first output is after one interval
    mt = np.concatenate([[0.0], np.asarray(model_t, float)])
    me = np.concatenate([[0.0], np.asarray(model_eta, float)])
    mod = np.interp(r[:, 0], mt, me)
    i_po, i_pm = int(np.argmax(obs)), int(np.argmax(mod))
    i_lo, i_lm = int(np.argmin(obs)), int(np.argmin(mod))
    return GaugeScore(
        peak_obs=float(obs[i_po]), peak_model=float(mod[i_pm]),
        low_obs=float(obs[i_lo]), low_model=float(mod[i_lm]),
        rmse=float(np.sqrt(np.mean((mod - obs) ** 2))),
        peak_time_err_h=float((r[i_pm, 0] - r[i_po, 0]) / 3600),
        low_time_err_h=float((r[i_lm, 0] - r[i_lo, 0]) / 3600),
        baseline=base, n=len(r),
        rms_obs=float(np.sqrt(np.mean(obs ** 2))),
    )
