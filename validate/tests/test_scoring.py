"""The scoring rules, on made-up gauges where the right answer is known, and against
the numbers the GPU runs printed (two independent implementations must agree)."""
import json
from pathlib import Path

import numpy as np
import pytest

from validate.scoring import epoch, residual, score

T0 = epoch("2024-09-25T00:00:00Z")


def gauge(hours, surge, tide, offset=0.0):
    """Synthetic 6-minute series: measured = tide + surge + offset, predicted = tide."""
    ts = [T0 + h * 3600 for h in hours]
    iso = [np.datetime_as_string(np.datetime64(int(t), "s"), unit="s") + "Z" for t in ts]
    obs = [(s, float(td + su + offset)) for s, td, su in zip(iso, tide, surge, strict=True)]
    pred = [(s, float(td)) for s, td in zip(iso, tide, strict=True)]
    return obs, pred


HOURS = np.arange(0, 48, 0.1)
TIDE = 0.4 * np.sin(2 * np.pi * HOURS / 12.42)
SURGE = 2.0 * np.exp(-((HOURS - 30) / 4) ** 2) - 0.8 * np.exp(-((HOURS - 40) / 3) ** 2)


def test_a_perfect_model_scores_zero_error_whatever_the_tide_and_datum():
    obs, pred = gauge(HOURS, SURGE, TIDE, offset=0.37)  # datum offset: removed by the baseline
    s = score(obs, pred, HOURS[1:] * 3600, SURGE[1:], T0, T0 + 48 * 3600)
    assert s.peak_obs == pytest.approx(2.0, abs=1e-3)
    assert s.peak_err == pytest.approx(0.0, abs=1e-6)
    assert s.low_err == pytest.approx(0.0, abs=1e-6)
    assert s.rmse < 1e-6
    assert s.peak_time_err_h == 0 and s.low_time_err_h == 0
    assert s.baseline == pytest.approx(0.37, abs=1e-6)
    assert s.rms_obs == pytest.approx(np.sqrt(np.mean(SURGE ** 2)), abs=1e-3)  # what "no surge" would score


def test_errors_have_the_right_sign_and_size():
    obs, pred = gauge(HOURS, SURGE, TIDE)
    late = np.interp(HOURS - 1.0, HOURS, SURGE) * 1.1  # 10% too high, an hour late
    s = score(obs, pred, HOURS * 3600, late, T0, T0 + 48 * 3600)
    assert s.peak_err == pytest.approx(0.2, abs=0.01)
    assert s.peak_time_err_h == pytest.approx(1.0, abs=0.11)
    assert s.low_err == pytest.approx(-0.08, abs=0.01)   # deeper low: model below measurement


def test_times_missing_from_the_prediction_are_skipped_not_guessed():
    obs, pred = gauge(HOURS, SURGE, TIDE)
    r = residual(obs, pred[::2], T0, T0 + 48 * 3600)
    assert len(r) == len(pred[::2])


def test_the_window_bounds_are_respected():
    obs, pred = gauge(HOURS, SURGE, TIDE)
    r = residual(obs, pred, T0 + 3600, T0 + 10 * 3600)
    assert r[0, 0] >= 0 and r[-1, 0] <= 9 * 3600


ROOT = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize("storm,start", [("helene-2024", "2024-09-25T00:00:00Z"), ("ian-2022", "2022-09-26T12:00:00Z")])
def test_python_scoring_agrees_with_what_the_gpu_runs_printed(storm, start):
    run_path = ROOT / "validate" / "out" / f"hindcast_gpu_{storm}_bay.json"
    gauges_path = ROOT / "data" / "out" / "gauges" / f"{storm}.json"
    if not run_path.exists() or not gauges_path.exists():
        pytest.skip("needs a stored run")
    run = json.loads(run_path.read_text())
    stations = {g["id"]: g for g in json.loads(gauges_path.read_text())["stations"]}
    t0 = epoch(start)
    t1 = t0 + run["times"][-1]
    for i, row in enumerate(run["gauges"]):
        g = stations[row["id"]]
        s = score(g["observed"], g["predicted"], np.array(run["times"]), np.array(run["series"][i]), t0, t1)
        assert s.peak_obs == pytest.approx(row["peakObs"], abs=2e-3)
        assert s.peak_model == pytest.approx(row["peakMod"], abs=2e-3)
        assert s.low_model == pytest.approx(row["lowMod"], abs=2e-3)
        assert s.rmse == pytest.approx(row["rmse"], abs=2e-3)
