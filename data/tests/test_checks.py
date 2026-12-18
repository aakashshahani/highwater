"""The data checks must actually fire: feed each one a broken file and see it caught."""
import base64
import json

import numpy as np
import pytest

import checks


@pytest.fixture
def out(tmp_path, monkeypatch):
    for sub in ("tracks", "gauges", "grids", "storms", "web"):
        (tmp_path / sub).mkdir()
    monkeypatch.setattr(checks, "OUT", tmp_path)
    checks.errors.clear()
    checks.warnings.clear()
    return tmp_path


def fix(time, lat=25.0, lon=-85.0, vmax=40.0, p=960.0, rmw=40000.0, radii=None):
    return {"time": time, "lat": lat, "lon": lon, "vmax_ms": vmax, "pmin_hpa": p, "rmw_m": rmw,
            "radii_m": radii or {"34": [300e3] * 4, "50": [150e3] * 4, "64": [80e3] * 4}}


def test_tracks_out_of_order_or_implausible_are_errors(out):
    (out / "tracks" / "x.json").write_text(json.dumps({"fixes": [
        fix("2024-09-25T06:00:00Z"), fix("2024-09-25T00:00:00Z", vmax=150.0),
        fix("2024-09-25T12:00:00Z", radii={"34": [100e3] * 4, "50": [200e3] * 4}),
    ]}))
    checks.check_tracks()
    text = " ".join(checks.errors)
    assert "not strictly increasing" in text and "max wind" in text and "not nested" in text


def gauge_file(out, obs, pred=None, datum="NAVD88"):
    t = [np.datetime_as_string(np.datetime64("2024-09-25T00:00") + np.timedelta64(6 * k, "m"), unit="s") + "Z"
         for k in range(len(obs))]
    pred = pred if pred is not None else [0.0] * len(obs)
    st = {"id": "1", "name": "test", "observed": list(zip(t, obs, strict=True)), "predicted": list(zip(t, pred, strict=True))}
    (out / "gauges" / "g.json").write_text(json.dumps({"datum": datum, "stations": [st]}))
    return t


def test_wrong_datum_impossible_levels_and_stuck_sensors_are_caught(out):
    obs = [0.1] * 40 + [9.0] + [0.2] * 10
    gauge_file(out, obs, datum="MLLW")
    checks.check_gauges()
    text = " ".join(checks.errors + checks.warnings)
    assert "datum" in text and "plausible" in text and "identical readings" in text


def test_a_gap_during_the_storm_is_flagged(out):
    obs = list(np.sin(np.arange(60) / 5.0))
    t = gauge_file(out, obs)
    d = json.loads((out / "gauges" / "g.json").read_text())
    d["stations"][0]["observed"] = d["stations"][0]["observed"][:20] + d["stations"][0]["observed"][40:]
    (out / "gauges" / "g.json").write_text(json.dumps(d))
    checks.check_gauges()
    assert any("gap" in w for w in checks.warnings), checks.warnings
    assert len(t) == 60


def test_grid_with_holes_or_flipped_rows_is_an_error(out):
    ny, nx = 4, 5
    lat, lon = np.meshgrid(np.linspace(28, 27, ny), np.linspace(-83, -82, nx), indexing="ij")  # rows north to south
    z = np.zeros((ny, nx), np.float32)
    z[1, 1] = np.nan
    meta = {"name": "t", "nx": nx, "ny": ny}
    np.savez(out / "grids" / "t.npz", z=z, lat=lat, lon=lon, meta=json.dumps(meta))
    checks.check_grids()
    text = " ".join(checks.errors)
    assert "without elevation" in text and "south to north" in text


def test_a_wind_table_that_rises_outward_is_an_error(out):
    n, pn = 2, 8
    prof = (np.ones((n, 4, pn)) * np.linspace(30, 5, pn)).astype(np.float32)
    prof[1, 2, 6] = 40.0
    a = {"t": [0, 3600], "rmw": [1.0, 1.0], "profile_r0": 1e3, "profile_r1": 1e6, "profile_n": pn,
         "profiles": base64.b64encode(prof.tobytes()).decode()}
    (out / "storms" / "s.json").write_text(json.dumps(a))
    checks.check_storm_assets()
    assert any("rises with distance" in e for e in checks.errors)


def test_a_wind_table_of_the_wrong_size_is_an_error_not_a_crash(out):
    a = {"t": [0, 3600], "rmw": [1.0, 1.0], "profile_r0": 1e3, "profile_r1": 1e6, "profile_n": 8,
         "profiles": base64.b64encode(np.ones(10, np.float32).tobytes()).decode()}
    (out / "storms" / "s.json").write_text(json.dumps(a))
    checks.check_storm_assets()
    assert any("wrong size" in e for e in checks.errors)
